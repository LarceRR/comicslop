import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { MediaService } from '../media/media.service';
import { SocialConnectionsService } from '../social/social-connections.service';
import type { SocialProvider } from '../social/social-connections.service';
import {
  InstagramPublicationAdapter,
  MockInstagramPublicationAdapter,
  MockVkPublicationAdapter,
  VkPublicationAdapter,
} from './platform-adapters';
import {
  PublicationAdapterError,
  type DeliveryStatus,
  type PlatformPublicationAdapter,
  type PublicationProvider,
  type PublicationRequest,
  type PublicationProgressCallback,
} from './publication.types';

interface DistributionRow {
  id: string;
  content_item_id: string;
  status: string;
  created_at: Date;
  updated_at: Date;
  content_title?: string;
  content_caption?: string;
  cover_asset_id?: string | null;
}

interface DeliveryRow {
  id: string;
  distribution_id: string;
  provider: PublicationProvider;
  status: DeliveryStatus;
  idempotency_key: string;
  retry_count: number;
  next_retry_at: Date | null;
  scheduled_at: Date | null;
  external_post_id: string | null;
  permalink: string | null;
  last_error: string | null;
  published_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface ContentRow {
  id: string;
  title: string;
  caption: string;
  story: unknown;
  status: string;
}

interface OutboxPayload {
  deliveryId: string;
}

const PROVIDERS: PublicationProvider[] = ['instagram', 'vk'];
const MAX_AUTOMATIC_RETRIES = 5;

function serializeDate(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : value;
}

function allowedTransition(from: DeliveryStatus, to: DeliveryStatus): boolean {
  const transitions: Record<DeliveryStatus, DeliveryStatus[]> = {
    ready: ['queued', 'cancelled', 'needs_reauth'],
    scheduled: ['queued', 'cancelled'],
    queued: ['publishing', 'cancelled', 'needs_reauth'],
    publishing: ['published', 'failed', 'needs_reauth', 'unknown'],
    published: [],
    failed: ['queued', 'cancelled'],
    needs_reauth: ['queued', 'cancelled'],
    unknown: ['published', 'queued'],
    cancelled: [],
  };
  return transitions[from].includes(to);
}

@Injectable()
export class PublicationService {
  private dispatchLock = false;

  constructor(
    @Inject(DATABASE_POOL) private readonly database: Pool,
    @Inject(MediaService) private readonly media: MediaService,
    @Inject(SocialConnectionsService) private readonly social: SocialConnectionsService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(MockVkPublicationAdapter) private readonly mockVk: MockVkPublicationAdapter,
    @Inject(MockInstagramPublicationAdapter)
    private readonly mockInstagram: MockInstagramPublicationAdapter,
    @Inject(VkPublicationAdapter) private readonly vk: VkPublicationAdapter,
    @Inject(InstagramPublicationAdapter) private readonly instagram: InstagramPublicationAdapter,
  ) {}

  get mode(): 'mock' | 'live' {
    return this.config.get<'mock' | 'live'>('SOCIAL_PROVIDER_MODE', 'mock');
  }

  async createForContent(contentId: string, options: { enqueue?: boolean } = {}) {
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const contentResult = await client.query<ContentRow>(
        'SELECT id, title, caption, story, status FROM content_items WHERE id = $1 FOR UPDATE',
        [contentId],
      );
      const content = contentResult.rows[0];
      if (!content) throw new NotFoundException('Content item was not found');
      const existing = await client.query<DistributionRow>(
        'SELECT id, content_item_id, status, created_at, updated_at FROM distributions WHERE content_item_id = $1',
        [contentId],
      );
      if (existing.rows[0]) {
        await client.query('COMMIT');
        return this.getDistribution(existing.rows[0].id);
      }
      if (content.status !== 'ready') {
        throw new ConflictException(
          'Only a content item that passed production QA can be distributed',
        );
      }

      const insertedDistribution = await client.query<DistributionRow>(
        "INSERT INTO distributions (content_item_id, status) VALUES ($1, 'pending') RETURNING id, content_item_id, status, created_at, updated_at",
        [contentId],
      );
      const distribution = insertedDistribution.rows[0];
      if (!distribution) throw new Error('Unable to create distribution');

      const preferences = await client.query<{ default_providers: string[] }>(
        'SELECT default_providers FROM owner_preferences WHERE singleton_id = 1',
      );
      const selectedProviders = (preferences.rows[0]?.default_providers ?? [...PROVIDERS]).filter(
        (provider): provider is SocialProvider => PROVIDERS.includes(provider as SocialProvider),
      );
      const destinationProviders = selectedProviders.length ? selectedProviders : [...PROVIDERS];
      const connections =
        this.mode === 'live'
          ? await this.getConnectedProviders(client)
          : new Set(destinationProviders);
      const connectedDestinationCount = destinationProviders.filter((provider) =>
        connections.has(provider),
      ).length;
      for (const provider of destinationProviders) {
        const isConnected = connections.has(provider);
        const status: DeliveryStatus = isConnected ? 'queued' : 'needs_reauth';
        const idempotencyKey = 'comicslop:' + distribution.id + ':' + provider;
        const inserted = await client.query<DeliveryRow>(
          'INSERT INTO publication_deliveries (distribution_id, provider, connection_provider, status, idempotency_key, last_error) VALUES ($1, $2, $2, $3, $4, $5) RETURNING id, distribution_id, provider, status, idempotency_key, retry_count, scheduled_at, next_retry_at, external_post_id, permalink, last_error, published_at, created_at, updated_at',
          [
            distribution.id,
            provider,
            status,
            idempotencyKey,
            isConnected
              ? null
              : 'Connect the owner ' + provider + ' destination before publishing.',
          ],
        );
        const delivery = inserted.rows[0];
        if (!delivery) throw new Error('Unable to create ' + provider + ' delivery');
        if (isConnected && options.enqueue !== false) {
          await client.query(
            "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('publication.delivery', $1, $2::jsonb)",
            [delivery.id, JSON.stringify({ deliveryId: delivery.id } satisfies OutboxPayload)],
          );
        }
      }
      await client.query(
        "UPDATE distributions SET status = CASE WHEN $2::integer > 0 THEN 'queued' ELSE 'awaiting_destinations' END, updated_at = now() WHERE id = $1",
        [distribution.id, connectedDestinationCount],
      );
      await client.query('COMMIT');
      return this.getDistribution(distribution.id);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async listDistributions(limit = 50) {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100);
    const result = await this.database.query<DistributionRow>(
      "SELECT d.id, d.content_item_id, d.status, d.created_at, d.updated_at, c.title AS content_title, c.caption AS content_caption, (SELECT m.id FROM media_assets m WHERE m.content_item_id = c.id AND m.status = 'ready' ORDER BY m.position ASC LIMIT 1) AS cover_asset_id FROM distributions d JOIN content_items c ON c.id = d.content_item_id ORDER BY d.created_at DESC LIMIT $1",
      [safeLimit],
    );
    return Promise.all(result.rows.map((row) => this.serializeDistribution(row)));
  }

  async getDistribution(distributionId: string) {
    const result = await this.database.query<DistributionRow>(
      "SELECT d.id, d.content_item_id, d.status, d.created_at, d.updated_at, c.title AS content_title, c.caption AS content_caption, (SELECT m.id FROM media_assets m WHERE m.content_item_id = c.id AND m.status = 'ready' ORDER BY m.position ASC LIMIT 1) AS cover_asset_id FROM distributions d JOIN content_items c ON c.id = d.content_item_id WHERE d.id = $1",
      [distributionId],
    );
    const distribution = result.rows[0];
    if (!distribution) throw new NotFoundException('Distribution was not found');
    return this.serializeDistribution(distribution);
  }

  async getDelivery(deliveryId: string) {
    const result = await this.database.query<DeliveryRow>(
      'SELECT id, distribution_id, provider, status, idempotency_key, retry_count, scheduled_at, next_retry_at, external_post_id, permalink, last_error, published_at, created_at, updated_at FROM publication_deliveries WHERE id = $1',
      [deliveryId],
    );
    const delivery = result.rows[0];
    if (!delivery) throw new NotFoundException('Publication delivery was not found');
    return this.serializeDelivery(delivery);
  }

  async processDelivery(
    deliveryId: string,
    onProgress?: PublicationProgressCallback,
  ): Promise<void> {
    const claimed = await this.database.query<DeliveryRow>(
      "UPDATE publication_deliveries SET status = 'publishing', updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING id, distribution_id, provider, status, idempotency_key, retry_count, scheduled_at, next_retry_at, external_post_id, permalink, last_error, published_at, created_at, updated_at",
      [deliveryId],
    );
    const delivery = claimed.rows[0];
    if (!delivery) return;

    const attemptResult = await this.database.query<{ attempt_number: number }>(
      'SELECT COALESCE(MAX(attempt_number), 0) + 1 AS attempt_number FROM publication_attempts WHERE delivery_id = $1',
      [deliveryId],
    );
    const attemptNumber = Number(attemptResult.rows[0]?.attempt_number ?? 1);
    const attempt = await this.database.query<{ id: string }>(
      "INSERT INTO publication_attempts (delivery_id, attempt_number, status) VALUES ($1, $2, 'started') RETURNING id",
      [deliveryId, attemptNumber],
    );
    const attemptId = attempt.rows[0]?.id;
    if (!attemptId) throw new Error('Unable to record publication attempt');

    try {
      const contentResult = await this.database.query<ContentRow>(
        'SELECT c.id, c.title, c.caption, c.story, c.status FROM content_items c JOIN distributions d ON d.content_item_id = c.id WHERE d.id = $1',
        [delivery.distribution_id],
      );
      const content = contentResult.rows[0];
      if (!content || content.status === 'draft' || content.status === 'archived') {
        throw new PublicationAdapterError(
          'Draft or archived content cannot be published',
          'permanent',
        );
      }

      let slides: PublicationRequest['media'];
      if (this.mode === 'mock') {
        const summaries = await this.media.listSlides(content.id);
        slides = summaries.map((slide) => ({
          id: slide.id,
          position: slide.position,
          mimeType: slide.mimeType,
          width: slide.width,
          height: slide.height,
          byteSize: slide.byteSize,
          publicUrl: '',
        }));
      } else {
        slides = await this.media.getPublicationSlides(content.id);
      }
      const request: PublicationRequest = {
        deliveryId,
        distributionId: delivery.distribution_id,
        contentItemId: content.id,
        idempotencyKey: delivery.idempotency_key,
        title: content.title,
        caption: content.caption,
        media: slides,
      };
      const adapter = this.getAdapter(delivery.provider);
      const validation = adapter.validate(request);
      if (validation.length) {
        throw new PublicationAdapterError(validation.join('; '), 'permanent', 'content_validation');
      }

      const credentials =
        this.mode === 'live'
          ? await this.social.getCredentials(delivery.provider as SocialProvider)
          : undefined;
      const result =
        this.mode === 'live'
          ? await this.withProviderRateLimit(delivery.provider, () =>
              adapter.publish(request, credentials, onProgress),
            )
          : await adapter.publish(request, credentials, onProgress);
      await this.database.query(
        "UPDATE publication_attempts SET status = 'succeeded', metadata = $2::jsonb, finished_at = now() WHERE id = $1",
        [attemptId, JSON.stringify(result.metadata)],
      );
      const transitioned = await this.transitionDelivery(delivery.id, 'published', {
        externalPostId: result.externalPostId,
        permalink: result.permalink,
        publishedAt: result.publishedAt,
        error: null,
        nextRetryAt: null,
        metadata: result.metadata,
      });
      if (!transitioned)
        throw new ConflictException('Publication delivery changed state during provider request');
      await this.database.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        [
          'publication.published',
          'publication_delivery',
          delivery.id,
          JSON.stringify({
            provider: delivery.provider,
            externalPostId: result.externalPostId,
            permalink: result.permalink,
          }),
        ],
      );
    } catch (error) {
      const failure = this.normalizeFailure(error);
      const retryable = failure.kind === 'retryable' && attemptNumber <= MAX_AUTOMATIC_RETRIES;
      const status: DeliveryStatus =
        failure.kind === 'ambiguous'
          ? 'unknown'
          : failure.kind === 'needs_reauth'
            ? 'needs_reauth'
            : 'failed';
      const nextRetryAt = retryable
        ? this.computeRetryAt(attemptNumber, failure.retryAfterSeconds)
        : null;
      await this.database.query(
        'UPDATE publication_attempts SET status = $2, provider_code = $3, provider_message = $4, metadata = $5::jsonb, finished_at = now() WHERE id = $1',
        [
          attemptId,
          failure.kind === 'ambiguous'
            ? 'ambiguous'
            : failure.kind === 'needs_reauth'
              ? 'needs_reauth'
              : retryable
                ? 'retryable_error'
                : 'permanent_error',
          failure.providerCode ?? null,
          failure.message.slice(0, 500),
          JSON.stringify(failure.metadata),
        ],
      );
      await this.transitionDelivery(delivery.id, status, {
        error: failure.message.slice(0, 500),
        nextRetryAt,
        retryCount: retryable ? delivery.retry_count + 1 : delivery.retry_count,
        metadata: {
          failureKind: failure.kind,
          retryable,
          providerCode: failure.providerCode ?? null,
          ...failure.metadata,
        },
      });
      const eventType =
        status === 'unknown'
          ? 'publication.unknown'
          : status === 'needs_reauth'
            ? 'publication.needs_reauth'
            : 'publication.failed';
      await this.database.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        [
          eventType,
          'publication_delivery',
          delivery.id,
          JSON.stringify({
            provider: delivery.provider,
            status,
            error: failure.message.slice(0, 500),
            retryable,
          }),
        ],
      );
    } finally {
      await this.refreshDistributionStatus(delivery.distribution_id);
    }
  }

  private async withProviderRateLimit<T>(
    provider: PublicationProvider,
    operation: () => Promise<T>,
  ): Promise<T> {
    const client = await this.database.connect();
    const lockKey = 'comicslop:provider-publish:' + provider;
    let locked = false;
    try {
      await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [lockKey]);
      locked = true;
      await client.query(
        'INSERT INTO publication_provider_limits (provider, last_started_at) VALUES ($1, NULL) ON CONFLICT (provider) DO NOTHING',
        [provider],
      );
      const slot = await client.query<{ last_started_at: Date | null }>(
        'SELECT last_started_at FROM publication_provider_limits WHERE provider = $1',
        [provider],
      );
      const lastStartedAt = slot.rows[0]?.last_started_at;
      if (lastStartedAt) {
        const remaining = 1_000 - (Date.now() - new Date(lastStartedAt).getTime());
        if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
      }
      await client.query(
        'UPDATE publication_provider_limits SET last_started_at = now() WHERE provider = $1',
        [provider],
      );
      return await operation();
    } finally {
      if (locked) {
        await client
          .query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [lockKey])
          .catch(() => undefined);
      }
      client.release();
    }
  }
  async recoverStalePublishing(): Promise<void> {
    const recovered = await this.database.query<{ id: string; distribution_id: string }>(
      "UPDATE publication_deliveries SET status = 'unknown', last_error = 'Worker stopped while the provider request was in progress. Verify the destination before retrying.', updated_at = now(), provider_metadata = provider_metadata || '{\"recoveredAfterWorkerInterruption\":true}'::jsonb WHERE status = 'publishing' AND updated_at < now() - interval '10 minutes' RETURNING id, distribution_id",
    );
    for (const row of recovered.rows) {
      await this.database.query(
        "UPDATE publication_attempts SET status = 'ambiguous', provider_message = COALESCE(provider_message, 'Worker interrupted during provider request; publication outcome is unknown.'), finished_at = COALESCE(finished_at, now()), metadata = metadata || '{\"recoveredAfterWorkerInterruption\":true}'::jsonb WHERE delivery_id = $1 AND attempt_number = (SELECT MAX(attempt_number) FROM publication_attempts WHERE delivery_id = $1)",
        [row.id],
      );
      await this.database.query(
        "INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ('publication.ambiguous_recovered', 'publication_delivery', $1, '{}'::jsonb)",
        [row.id],
      );
      await this.refreshDistributionStatus(row.distribution_id);
    }
  }

  async retryDelivery(deliveryId: string) {
    const current = await this.getDeliveryRow(deliveryId);
    if (current.status === 'unknown') {
      throw new ConflictException(
        'This publication has an ambiguous result and must be reconciled before retrying',
      );
    }
    if (current.status !== 'failed' && current.status !== 'needs_reauth') {
      throw new ConflictException(
        'Only failed or reauthorization-required deliveries can be retried',
      );
    }
    if (this.mode === 'live') {
      const credentials = await this.social.getCredentials(current.provider);
      if (!credentials.accessToken)
        throw new ConflictException('Reconnect the destination before retrying');
    }
    const ok = await this.transitionDelivery(current.id, 'queued', {
      error: null,
      nextRetryAt: null,
      retryCount: current.retry_count,
    });
    if (!ok) throw new ConflictException('Delivery cannot be queued from its current state');
    await this.enqueueDelivery(current.id);
    await this.refreshDistributionStatus(current.distribution_id);
    return this.getDelivery(current.id);
  }

  async reconcileDelivery(
    deliveryId: string,
    input: {
      outcome?: 'published' | 'not_published';
      externalPostId?: string;
      permalink?: string;
      note?: string;
    },
  ) {
    if (input.outcome !== 'published' && input.outcome !== 'not_published') {
      throw new BadRequestException('Outcome must be published or not_published');
    }
    const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) : '';
    if (
      input.outcome === 'published' &&
      (typeof input.externalPostId !== 'string' ||
        input.externalPostId.trim().length < 1 ||
        input.externalPostId.length > 200)
    ) {
      throw new BadRequestException('A provider post ID is required to confirm a published result');
    }
    if (input.outcome === 'not_published' && note.length < 10) {
      throw new BadRequestException(
        'Describe how you verified that the provider did not publish this delivery',
      );
    }
    if (input.permalink) {
      let url: URL;
      try {
        url = new URL(input.permalink);
      } catch {
        throw new BadRequestException('Permalink must be a valid HTTPS URL');
      }
      if (url.protocol !== 'https:' || url.username || url.password) {
        throw new BadRequestException(
          'Permalink must be a valid HTTPS URL without embedded credentials',
        );
      }
    }

    const client = await this.database.connect();
    let distributionId: string | undefined;
    try {
      await client.query('BEGIN');
      const status = input.outcome === 'published' ? 'published' : 'queued';
      const updated = await client.query<{ distribution_id: string }>(
        `UPDATE publication_deliveries SET status = $2, external_post_id = COALESCE($3, external_post_id), permalink = CASE WHEN $4::boolean THEN $5 ELSE permalink END, published_at = CASE WHEN $2 = 'published' THEN now() ELSE published_at END, last_error = NULL, next_retry_at = NULL, provider_metadata = provider_metadata || $6::jsonb, updated_at = now() WHERE id = $1 AND status = 'unknown' RETURNING distribution_id`,
        [
          deliveryId,
          status,
          input.externalPostId?.trim() ?? null,
          input.permalink !== undefined,
          input.permalink ?? null,
          JSON.stringify({
            manualReconciliation: {
              outcome: input.outcome,
              note,
              reconciledAt: new Date().toISOString(),
            },
          }),
        ],
      );
      distributionId = updated.rows[0]?.distribution_id;
      if (!distributionId) {
        const exists = await client.query<{ status: string }>(
          'SELECT status FROM publication_deliveries WHERE id = $1',
          [deliveryId],
        );
        if (!exists.rows[0]) throw new NotFoundException('Publication delivery was not found');
        throw new ConflictException('Only a delivery with an ambiguous result can be reconciled');
      }

      await client.query(
        'UPDATE publication_attempts SET status = $2, provider_message = $3, metadata = metadata || $4::jsonb, finished_at = COALESCE(finished_at, now()) WHERE delivery_id = $1 AND attempt_number = (SELECT MAX(attempt_number) FROM publication_attempts WHERE delivery_id = $1)',
        [
          deliveryId,
          input.outcome === 'published' ? 'succeeded' : 'permanent_error',
          input.outcome === 'published'
            ? 'Owner confirmed the post exists on the provider.'
            : 'Owner confirmed the provider did not publish the post.',
          JSON.stringify({ manualReconciliation: true, note }),
        ],
      );
      if (input.outcome === 'not_published') {
        await client.query(
          "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('publication.delivery', $1, $2::jsonb)",
          [deliveryId, JSON.stringify({ deliveryId } satisfies OutboxPayload)],
        );
      }
      await client.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1, $2, $3, $4::jsonb)',
        [
          'publication.reconciled',
          'publication_delivery',
          deliveryId,
          JSON.stringify({
            outcome: input.outcome,
            externalPostId: input.externalPostId ?? null,
            permalink: input.permalink ?? null,
            note,
          }),
        ],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }

    await this.refreshDistributionStatus(distributionId);
    return this.getDelivery(deliveryId);
  }

  async cancelDelivery(deliveryId: string) {
    const current = await this.getDeliveryRow(deliveryId);
    const ok = await this.transitionDelivery(current.id, 'cancelled', {
      error: 'Cancelled by owner',
    });
    if (!ok)
      throw new ConflictException('A delivery can only be cancelled before publishing starts');
    await this.refreshDistributionStatus(current.distribution_id);
    return this.getDelivery(current.id);
  }

  async scheduleDelivery(deliveryId: string, scheduledAt?: string) {
    if (typeof scheduledAt !== 'string') {
      throw new BadRequestException('scheduledAt is required');
    }
    const parsed = new Date(scheduledAt);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException('scheduledAt must be a valid ISO 8601 date');
    }
    if (parsed.getTime() <= Date.now()) {
      throw new BadRequestException('scheduledAt must be in the future');
    }
    const current = await this.getDeliveryRow(deliveryId);
    if (!['ready', 'scheduled', 'queued'].includes(current.status)) {
      throw new ConflictException('Only a ready or queued delivery can be scheduled');
    }
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const updated = await client.query<DeliveryRow>(
        "UPDATE publication_deliveries SET status = 'scheduled', scheduled_at = $2, last_error = NULL, next_retry_at = NULL, updated_at = now() WHERE id = $1 AND status IN ('ready','scheduled','queued') RETURNING id, distribution_id, provider, status, idempotency_key, retry_count, scheduled_at, next_retry_at, external_post_id, permalink, last_error, published_at, created_at, updated_at",
        [deliveryId, parsed.toISOString()],
      );
      if (!updated.rows[0])
        throw new ConflictException('Delivery changed before it could be scheduled');
      await client.query(
        "INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ('publication.scheduled', 'publication_delivery', $1, $2::jsonb)",
        [deliveryId, JSON.stringify({ scheduledAt: parsed.toISOString() })],
      );
      await client.query('COMMIT');
      await this.refreshDistributionStatus(current.distribution_id);
      return this.serializeDelivery(updated.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async publishDeliveryNow(deliveryId: string) {
    const current = await this.getDeliveryRow(deliveryId);
    if (current.status === 'published') {
      throw new ConflictException('This delivery has already been published');
    }
    if (!['ready', 'scheduled', 'queued', 'needs_reauth'].includes(current.status)) {
      throw new ConflictException('This delivery cannot be published from its current state');
    }
    if (current.status === 'needs_reauth' && this.mode === 'live') {
      const credentials = await this.social.getCredentials(current.provider);
      if (!credentials.accessToken)
        throw new ConflictException('Reconnect the destination before publishing');
    }
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const updated = await client.query<DeliveryRow>(
        "UPDATE publication_deliveries SET status = 'queued', scheduled_at = NULL, last_error = NULL, next_retry_at = NULL, updated_at = now() WHERE id = $1 AND status IN ('ready','scheduled','queued','needs_reauth') RETURNING id, distribution_id, provider, status, idempotency_key, retry_count, scheduled_at, next_retry_at, external_post_id, permalink, last_error, published_at, created_at, updated_at",
        [deliveryId],
      );
      if (!updated.rows[0])
        throw new ConflictException('Delivery changed before it could be queued');
      await client.query(
        "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('publication.delivery', $1, $2::jsonb)",
        [deliveryId, JSON.stringify({ deliveryId } satisfies OutboxPayload)],
      );
      await client.query(
        "INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ('publication.publish_now', 'publication_delivery', $1, '{}'::jsonb)",
        [deliveryId],
      );
      await client.query('COMMIT');
      await this.refreshDistributionStatus(current.distribution_id);
      return this.serializeDelivery(updated.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async requeueDueSchedules(): Promise<void> {
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const selected = await client.query<{ id: string; distribution_id: string }>(
        "SELECT id, distribution_id FROM publication_deliveries WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= now() ORDER BY scheduled_at LIMIT 25 FOR UPDATE SKIP LOCKED",
      );
      for (const row of selected.rows) {
        await client.query(
          "UPDATE publication_deliveries SET status = 'queued', scheduled_at = NULL, updated_at = now() WHERE id = $1 AND status = 'scheduled'",
          [row.id],
        );
        await client.query(
          "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('publication.delivery', $1, $2::jsonb)",
          [row.id, JSON.stringify({ deliveryId: row.id } satisfies OutboxPayload)],
        );
        await client.query(
          "INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ('publication.queue_started', 'publication_delivery', $1, '{}'::jsonb)",
          [row.id],
        );
      }
      await client.query('COMMIT');
      for (const row of selected.rows) await this.refreshDistributionStatus(row.distribution_id);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async requeueDueRetries(): Promise<void> {
    if (this.dispatchLock) return;
    this.dispatchLock = true;
    try {
      const client = await this.database.connect();
      let rows: Array<{ id: string; distribution_id: string }> = [];
      try {
        await client.query('BEGIN');
        const selected = await client.query<{ id: string; distribution_id: string }>(
          "SELECT id, distribution_id FROM publication_deliveries WHERE status = 'failed' AND next_retry_at IS NOT NULL AND next_retry_at <= now() ORDER BY next_retry_at LIMIT 25 FOR UPDATE SKIP LOCKED",
        );
        rows = selected.rows;
        for (const row of rows) {
          await client.query(
            "UPDATE publication_deliveries SET status = 'queued', next_retry_at = NULL, updated_at = now() WHERE id = $1",
            [row.id],
          );
          await client.query(
            "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('publication.delivery', $1, $2::jsonb)",
            [row.id, JSON.stringify({ deliveryId: row.id } satisfies OutboxPayload)],
          );
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
      for (const row of rows) await this.refreshDistributionStatus(row.distribution_id);
    } finally {
      this.dispatchLock = false;
    }
  }

  private async getDeliveryRow(deliveryId: string): Promise<DeliveryRow> {
    const result = await this.database.query<DeliveryRow>(
      'SELECT id, distribution_id, provider, status, idempotency_key, retry_count, scheduled_at, next_retry_at, external_post_id, permalink, last_error, published_at, created_at, updated_at FROM publication_deliveries WHERE id = $1',
      [deliveryId],
    );
    const delivery = result.rows[0];
    if (!delivery) throw new NotFoundException('Publication delivery was not found');
    return delivery;
  }

  private async getConnectedProviders(client: PoolClient): Promise<Set<PublicationProvider>> {
    const result = await client.query<{ provider: PublicationProvider }>(
      "SELECT provider FROM social_connections WHERE status = 'connected'",
    );
    return new Set(result.rows.map((row) => row.provider));
  }

  private getAdapter(provider: PublicationProvider): PlatformPublicationAdapter {
    if (this.mode === 'mock') {
      return provider === 'vk' ? this.mockVk : this.mockInstagram;
    }
    return provider === 'vk' ? this.vk : this.instagram;
  }

  private normalizeFailure(error: unknown): PublicationAdapterError {
    if (error instanceof PublicationAdapterError) return error;
    if (error instanceof HttpException) {
      const status = error.getStatus();
      if (status === 401 || status === 403) {
        return new PublicationAdapterError(error.message, 'needs_reauth', String(status));
      }
      if (status === 429 || status >= 500) {
        return new PublicationAdapterError(error.message, 'retryable', String(status));
      }
      return new PublicationAdapterError(error.message, 'permanent', String(status));
    }
    return new PublicationAdapterError(
      error instanceof Error ? error.message : 'Unexpected publication failure',
      'permanent',
    );
  }

  private computeRetryAt(attempt: number, retryAfterSeconds?: number): Date {
    const exponentialSeconds = Math.min(15 * 60, 15 * 2 ** Math.max(0, attempt - 1));
    const jitterSeconds = randomInt(0, Math.max(1, Math.ceil(exponentialSeconds * 0.25)));
    const delaySeconds = Math.max(exponentialSeconds + jitterSeconds, retryAfterSeconds ?? 0);
    return new Date(Date.now() + delaySeconds * 1000);
  }

  private async enqueueDelivery(deliveryId: string) {
    await this.database.query(
      "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('publication.delivery', $1, $2::jsonb)",
      [deliveryId, JSON.stringify({ deliveryId } satisfies OutboxPayload)],
    );
  }

  private async transitionDelivery(
    deliveryId: string,
    nextStatus: DeliveryStatus,
    updates: {
      externalPostId?: string;
      permalink?: string | null;
      publishedAt?: string;
      error?: string | null;
      nextRetryAt?: Date | null;
      retryCount?: number;
      metadata?: Record<string, unknown>;
    },
  ): Promise<boolean> {
    const current = await this.getDeliveryRow(deliveryId);
    if (current.status === nextStatus || !allowedTransition(current.status, nextStatus))
      return false;
    const updated = await this.database.query(
      'UPDATE publication_deliveries SET status = $2, external_post_id = COALESCE($3, external_post_id), permalink = CASE WHEN $4::boolean THEN $5 ELSE permalink END, published_at = COALESCE($6, published_at), last_error = $7, next_retry_at = $8, retry_count = COALESCE($9, retry_count), provider_metadata = provider_metadata || $10::jsonb, updated_at = now() WHERE id = $1 AND status = $11',
      [
        deliveryId,
        nextStatus,
        updates.externalPostId ?? null,
        updates.permalink !== undefined,
        updates.permalink ?? null,
        updates.publishedAt ?? null,
        updates.error ?? null,
        updates.nextRetryAt ?? null,
        updates.retryCount ?? null,
        JSON.stringify(updates.metadata ?? {}),
        current.status,
      ],
    );
    return Boolean(updated.rowCount);
  }

  private async refreshDistributionStatus(distributionId: string): Promise<void> {
    const result = await this.database.query<{ statuses: DeliveryStatus[] }>(
      'SELECT array_agg(status) AS statuses FROM publication_deliveries WHERE distribution_id = $1',
      [distributionId],
    );
    const statuses = result.rows[0]?.statuses ?? [];
    const published = statuses.filter((status) => status === 'published').length;
    const active = statuses.some((status) =>
      ['queued', 'scheduled', 'publishing', 'ready'].includes(status),
    );
    const unknown = statuses.some((status) => status === 'unknown');
    const failed = statuses.some((status) => ['failed', 'needs_reauth'].includes(status));
    const cancelled = statuses.length > 0 && statuses.every((status) => status === 'cancelled');
    let next = 'pending';
    if (cancelled) next = 'failed';
    else if (unknown) next = 'partial';
    else if (active) next = published > 0 ? 'publishing' : 'queued';
    else if (published === statuses.length && statuses.length > 0) next = 'published';
    else if (published > 0 && failed) next = 'partial';
    else if (failed)
      next = statuses.every((status) => status === 'needs_reauth')
        ? 'awaiting_destinations'
        : 'failed';
    await this.database.query(
      'UPDATE distributions SET status = $2, updated_at = now() WHERE id = $1',
      [distributionId, next],
    );

    const hasPublished = statuses.includes('published');
    const hasUnknown = statuses.includes('unknown');
    const hasActiveDelivery = statuses.some((status) =>
      ['ready', 'queued', 'scheduled', 'publishing'].includes(status),
    );
    const hasScheduledDelivery = statuses.includes('scheduled');
    const hasFailedDelivery = statuses.includes('failed');
    const allCancelled = statuses.length > 0 && statuses.every((status) => status === 'cancelled');
    let contentStatus: 'ready' | 'publishing' | 'published' | 'failed' = 'ready';
    if (hasUnknown || hasActiveDelivery) contentStatus = 'publishing';
    else if (hasPublished) contentStatus = 'published';
    else if (allCancelled || (hasFailedDelivery && !hasScheduledDelivery)) contentStatus = 'failed';

    await this.database.query(
      "UPDATE content_items SET status = $2, updated_at = now() WHERE id = (SELECT content_item_id FROM distributions WHERE id = $1) AND status NOT IN ('draft', 'archived')",
      [distributionId, contentStatus],
    );
  }

  private async serializeDistribution(row: DistributionRow) {
    const deliveries = await this.database.query<DeliveryRow>(
      'SELECT id, distribution_id, provider, status, idempotency_key, retry_count, scheduled_at, next_retry_at, external_post_id, permalink, last_error, published_at, created_at, updated_at FROM publication_deliveries WHERE distribution_id = $1 ORDER BY provider',
      [row.id],
    );
    return {
      id: row.id,
      contentItemId: row.content_item_id,
      contentTitle: row.content_title ?? null,
      contentCaption: row.content_caption ?? null,
      coverAssetId: row.cover_asset_id ?? null,
      status: row.status,
      createdAt: serializeDate(row.created_at),
      updatedAt: serializeDate(row.updated_at),
      deliveries: deliveries.rows.map((delivery) => this.serializeDelivery(delivery)),
    };
  }

  private serializeDelivery(row: DeliveryRow) {
    return {
      id: row.id,
      distributionId: row.distribution_id,
      provider: row.provider,
      status: row.status,
      retryCount: row.retry_count,
      nextRetryAt: serializeDate(row.next_retry_at),
      scheduledAt: serializeDate(row.scheduled_at),
      externalPostId: row.external_post_id,
      permalink: row.permalink,
      lastError: row.last_error,
      publishedAt: serializeDate(row.published_at),
      createdAt: serializeDate(row.created_at),
      updatedAt: serializeDate(row.updated_at),
    };
  }
}
