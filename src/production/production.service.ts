import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { MediaService } from '../media/media.service';
import { PublicationService } from '../publication/publication.service';
import { comicStorySchema } from './story.schema';
import { IMAGE_GENERATION_PROVIDER, TEXT_GENERATION_PROVIDER } from './production.types';
import type {
  ComicStory,
  ImageGenerationProvider,
  ReviewDiagnostic,
  TextGenerationProvider,
} from './production.types';
import { StoryQualityService } from './story-quality.service';

interface ScheduleSettingsRow {
  timezone: string;
  daily_quota: number;
  paused: boolean;
}

interface GenerationRunRow {
  id: string;
  request_key: string;
  quota_date: string;
  quota_consumed: boolean;
  status: string;
  current_stage: string;
  brief: string;
  story: ComicStory | null;
  diagnostics: ReviewDiagnostic[];
  error_message: string | null;
  created_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
  updated_at: Date;
  retry_count: number;
  next_retry_at: Date | null;
}

interface OutboxPayload {
  runId: string;
}

function localDateKey(date: Date, timezone: string): string {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
  } catch {
    throw new BadRequestException('OWNER_TIMEZONE must be a valid IANA timezone');
  }
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return [values.get('year'), values.get('month'), values.get('day')].join('-');
}

function isRetryableGenerationFailure(error: unknown): boolean {
  if (error instanceof HttpException) {
    const status = error.getStatus();
    return status === HttpStatus.TOO_MANY_REQUESTS || status >= 500;
  }
  if (!(error instanceof Error)) return false;
  const message = error.message.toLowerCase();
  return (
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    error.name === 'TypeError' ||
    /fetch failed|network|socket|econnreset|etimedout|timed out|(?:http|status)\s*429|\b5\d\d\b/.test(
      message,
    )
  );
}

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Unexpected generation failure';
  return message
    .replace(/(access_token|client_secret|api[_-]?key|authorization)=([^&\s]+)/gi, '$1=[REDACTED]')
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/\br8_[A-Za-z0-9_-]{10,}\b/g, '[REDACTED]')
    .slice(0, 500);
}

@Injectable()
export class ProductionService {
  constructor(
    @Inject(DATABASE_POOL) private readonly database: Pool,
    @Inject(TEXT_GENERATION_PROVIDER) private readonly textProvider: TextGenerationProvider,
    @Inject(IMAGE_GENERATION_PROVIDER) private readonly imageProvider: ImageGenerationProvider,
    @Inject(MediaService) private readonly media: MediaService,
    @Inject(PublicationService) private readonly publication: PublicationService,
    @Inject(StoryQualityService) private readonly quality: StoryQualityService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async createRun(brief: string, idempotencyKey: string, scheduled = false) {
    if (typeof brief !== 'string' || brief.trim().length < 10 || brief.trim().length > 5000) {
      throw new BadRequestException('Comic brief must contain between 10 and 5000 characters');
    }
    if (
      !idempotencyKey ||
      idempotencyKey.length > 200 ||
      !/^[a-zA-Z0-9._:-]+$/.test(idempotencyKey)
    ) {
      throw new BadRequestException('A valid Idempotency-Key header is required');
    }

    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const settings = await this.getScheduleSettings(client);
      if (settings.paused && scheduled) {
        await client.query('ROLLBACK');
        return { skipped: true, reason: 'schedule_paused' as const };
      }
      const quotaDate = localDateKey(new Date(), settings.timezone);
      const lockKey = 'comicslop-quota:' + settings.timezone + ':' + quotaDate;
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockKey]);

      const existing = await client.query<GenerationRunRow>(
        'SELECT id, request_key, quota_date, quota_consumed, status, current_stage, brief, story, diagnostics, error_message, retry_count, next_retry_at, created_at, started_at, completed_at, updated_at FROM generation_runs WHERE request_key = $1',
        [idempotencyKey],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].brief !== brief.trim()) {
          throw new ConflictException(
            'Idempotency-Key was already used with a different comic brief',
          );
        }
        await client.query('COMMIT');
        return { skipped: false, reused: true, run: this.serializeRun(existing.rows[0]) };
      }

      const count = await client.query<{ used: string }>(
        'SELECT count(*)::text AS used FROM generation_runs WHERE quota_date = $1 AND quota_consumed = true',
        [quotaDate],
      );
      const used = Number(count.rows[0]?.used ?? 0);
      if (used >= settings.daily_quota) {
        throw new HttpException(
          {
            message: 'Daily comic generation quota reached',
            quotaDate,
            quota: settings.daily_quota,
            used,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      const inserted = await client.query<GenerationRunRow>(
        "INSERT INTO generation_runs (request_key, quota_date, quota_consumed, status, current_stage, brief, input) VALUES ($1, $2, true, 'queued', 'queued', $3, $4::jsonb) RETURNING id, request_key, quota_date, quota_consumed, status, current_stage, brief, story, diagnostics, error_message, retry_count, next_retry_at, created_at, started_at, completed_at, updated_at",
        [
          idempotencyKey,
          quotaDate,
          brief.trim(),
          JSON.stringify({ source: scheduled ? 'schedule' : 'manual' }),
        ],
      );
      const run = inserted.rows[0];
      if (!run) throw new Error('Unable to create generation run');

      await client.query(
        "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('generation.run', $1, $2::jsonb)",
        [run.id, JSON.stringify({ runId: run.id } satisfies OutboxPayload)],
      );
      await client.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        [
          'generation.created',
          'generation_run',
          run.id,
          JSON.stringify({ status: 'queued', source: scheduled ? 'schedule' : 'manual' }),
        ],
      );
      await client.query('COMMIT');
      return {
        skipped: false,
        reused: false,
        quota: {
          date: quotaDate,
          limit: settings.daily_quota,
          used: used + 1,
          remaining: Math.max(0, settings.daily_quota - used - 1),
          timezone: settings.timezone,
        },
        run: this.serializeRun(run),
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async requeueDueRetries(): Promise<void> {
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const selected = await client.query<{ id: string }>(
        "SELECT id FROM generation_runs WHERE status = 'failed' AND next_retry_at IS NOT NULL AND next_retry_at <= now() AND retry_count <= 3 ORDER BY next_retry_at LIMIT 25 FOR UPDATE SKIP LOCKED",
      );
      for (const row of selected.rows) {
        await client.query(
          "UPDATE generation_runs SET status = 'queued', next_retry_at = NULL, updated_at = now() WHERE id = $1 AND status = 'failed'",
          [row.id],
        );
        await client.query(
          "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('generation.run', $1, $2::jsonb)",
          [row.id, JSON.stringify({ runId: row.id } satisfies OutboxPayload)],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async listRuns(limit = 50) {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100);
    const result = await this.database.query<GenerationRunRow>(
      'SELECT id, request_key, quota_date, quota_consumed, status, current_stage, brief, story, diagnostics, error_message, retry_count, next_retry_at, created_at, started_at, completed_at, updated_at FROM generation_runs ORDER BY created_at DESC LIMIT $1',
      [safeLimit],
    );
    return result.rows.map((row) => this.serializeRun(row));
  }

  async getRun(runId: string) {
    const result = await this.database.query<GenerationRunRow>(
      'SELECT id, request_key, quota_date, quota_consumed, status, current_stage, brief, story, diagnostics, error_message, retry_count, next_retry_at, created_at, started_at, completed_at, updated_at FROM generation_runs WHERE id = $1',
      [runId],
    );
    const run = result.rows[0];
    if (!run) throw new NotFoundException('Generation run was not found');
    const stages = await this.database.query(
      'SELECT id, stage, attempt, status, provider, model, input_metadata, output_metadata, error_message, started_at, finished_at FROM generation_stage_runs WHERE generation_run_id = $1 ORDER BY started_at ASC, id ASC',
      [runId],
    );
    return {
      ...this.serializeRun(run),
      stages: stages.rows.map((stage) => ({
        ...stage,
        started_at:
          stage.started_at instanceof Date ? stage.started_at.toISOString() : stage.started_at,
        finished_at:
          stage.finished_at instanceof Date ? stage.finished_at.toISOString() : stage.finished_at,
      })),
    };
  }

  async retryRun(runId: string) {
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const selected = await client.query<{ id: string; status: string }>(
        'SELECT id, status FROM generation_runs WHERE id = $1 FOR UPDATE',
        [runId],
      );
      const run = selected.rows[0];
      if (!run) throw new NotFoundException('Generation run was not found');
      if (!['failed', 'qa_failed'].includes(run.status)) {
        throw new ConflictException('Only failed or QA-blocked runs can be retried');
      }
      await client.query(
        "UPDATE generation_runs SET status = 'queued', retry_count = 0, next_retry_at = NULL, error_message = NULL, updated_at = now() WHERE id = $1",
        [runId],
      );
      await client.query(
        "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('generation.run', $1, $2::jsonb)",
        [runId, JSON.stringify({ runId } satisfies OutboxPayload)],
      );
      await client.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        [
          'generation.updated',
          'generation_run',
          runId,
          JSON.stringify({ status: 'queued', action: 'retry' }),
        ],
      );
      await client.query('COMMIT');
      return { queued: true, runId };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async cancelRun(runId: string) {
    const result = await this.database.query(
      "UPDATE generation_runs SET status = 'cancelled', quota_consumed = false, updated_at = now(), completed_at = now() WHERE id = $1 AND status = 'queued' AND started_at IS NULL",
      [runId],
    );
    if (result.rowCount) {
      await this.database.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        ['generation.updated', 'generation_run', runId, JSON.stringify({ status: 'cancelled' })],
      );
      return { cancelled: true, quotaReleased: true };
    }
    const exists = await this.database.query<{ status: string }>(
      'SELECT status FROM generation_runs WHERE id = $1',
      [runId],
    );
    if (!exists.rows[0]) throw new NotFoundException('Generation run was not found');
    throw new ConflictException('A generation can only be cancelled before a worker starts it');
  }

  async processRun(runId: string): Promise<void> {
    const claimed = await this.database.query<GenerationRunRow>(
      "UPDATE generation_runs SET status = 'running', next_retry_at = NULL, started_at = COALESCE(started_at, now()), updated_at = now() WHERE id = $1 AND status = 'queued' RETURNING id, request_key, quota_date, quota_consumed, status, current_stage, brief, story, diagnostics, error_message, retry_count, next_retry_at, created_at, started_at, completed_at, updated_at",
      [runId],
    );
    const run = claimed.rows[0];
    if (!run) return;

    try {
      let story = run.story ? comicStorySchema.parse(run.story) : null;
      if (!story) {
        story = await this.runStage(run.id, 'story_draft', 'replicate', { brief: run.brief }, () =>
          this.textProvider.generateStory(run.brief, {
            generationRunId: run.id,
            stage: 'story_draft',
          }),
        );
        await this.saveStory(run.id, story, []);
      }

      const diagnostics = await this.runStage(
        run.id,
        'story_critique',
        'replicate',
        { storyTitle: story.title },
        async () => {
          const deterministic = this.quality.evaluate(story as ComicStory);
          const modelReview = await this.textProvider.critiqueStory(story as ComicStory, {
            generationRunId: run.id,
            stage: 'story_critique',
          });
          return this.combineDiagnostics(deterministic, modelReview);
        },
      );
      let finalStory = story;
      let finalDiagnostics = diagnostics;

      if (!this.quality.isPublishable(finalDiagnostics)) {
        const revised = await this.runStage(
          run.id,
          'story_revision',
          'replicate',
          { diagnostics: finalDiagnostics },
          () =>
            this.textProvider.reviseStory(finalStory, finalDiagnostics, {
              generationRunId: run.id,
              stage: 'story_revision',
            }),
        );
        finalStory = revised;
        finalDiagnostics = await this.runStage(
          run.id,
          'story_recheck',
          'replicate',
          { storyTitle: finalStory.title },
          async () =>
            this.combineDiagnostics(
              this.quality.evaluate(finalStory),
              await this.textProvider.critiqueStory(finalStory, {
                generationRunId: run.id,
                stage: 'story_recheck',
              }),
            ),
        );
        await this.saveStory(run.id, finalStory, finalDiagnostics);
      }

      if (!this.quality.isPublishable(finalDiagnostics)) {
        await this.database.query(
          "UPDATE generation_runs SET status = 'qa_failed', current_stage = 'qa_failed', diagnostics = $2::jsonb, updated_at = now() WHERE id = $1",
          [run.id, JSON.stringify(finalDiagnostics)],
        );
        return;
      }

      const contentResult = await this.database.query<{ id: string }>(
        "INSERT INTO content_items (generation_run_id, title, caption, story, quality_report, status) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, 'draft') ON CONFLICT (generation_run_id) DO UPDATE SET title = EXCLUDED.title, caption = EXCLUDED.caption, story = EXCLUDED.story, quality_report = EXCLUDED.quality_report, updated_at = now() RETURNING id",
        [
          run.id,
          finalStory.title,
          finalStory.caption,
          JSON.stringify(finalStory),
          JSON.stringify({ diagnostics: finalDiagnostics }),
        ],
      );
      const contentId = contentResult.rows[0]?.id;
      if (!contentId) throw new Error('Unable to create the content item');

      await this.runStage(
        run.id,
        'image_generation',
        'replicate',
        { panelCount: finalStory.panels.length },
        async () => {
          const existing = await this.media.listSlides(contentId);
          const positions = new Set(existing.map((asset) => asset.position));
          const orderedPanels = finalStory.panels.slice().sort((a, b) => a.order - b.order);
          for (const panel of orderedPanels) {
            const position = panel.order - 1;
            if (positions.has(position)) continue;
            const generated = await this.imageProvider.generateImage(panel.imagePrompt, {
              generationRunId: run.id,
              stage: 'image_generation',
            });
            await this.media.addSlide(contentId, position, generated.bytes.toString('base64'));
            positions.add(position);
          }
          return { generatedSlides: positions.size };
        },
      );

      const visualReport = await this.runStage(
        run.id,
        'visual_qa',
        'internal',
        { expectedSlides: finalStory.panels.length },
        async () => {
          const slides = await this.media.listSlides(contentId);
          const actualPositions = slides.map((slide) => slide.position).sort((a, b) => a - b);
          const expectedPositions = finalStory.panels
            .slice()
            .sort((a, b) => a.order - b.order)
            .map((panel) => panel.order - 1);
          if (JSON.stringify(actualPositions) !== JSON.stringify(expectedPositions)) {
            throw new Error(
              'Visual QA failed: generated media does not match the ordered story panels',
            );
          }
          if (
            slides.some((slide) => slide.width <= 0 || slide.height <= 0 || slide.byteSize <= 0)
          ) {
            throw new Error('Visual QA failed: an image has invalid dimensions or size');
          }
          return { slideCount: slides.length, complete: true };
        },
      );

      await this.database.query(
        "UPDATE content_items SET status = 'ready', quality_report = $2::jsonb, updated_at = now() WHERE id = $1",
        [contentId, JSON.stringify({ diagnostics: finalDiagnostics, visual: visualReport })],
      );
      await this.runStage(run.id, 'distribution', 'internal', { contentId }, () =>
        this.publication.createForContent(contentId),
      );
      await this.database.query(
        "UPDATE generation_runs SET status = 'ready', current_stage = 'completed', story = $2::jsonb, diagnostics = $3::jsonb, completed_at = now(), updated_at = now(), error_message = NULL WHERE id = $1",
        [run.id, JSON.stringify(finalStory), JSON.stringify(finalDiagnostics)],
      );
      await this.database.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        [
          'generation.completed',
          'generation_run',
          run.id,
          JSON.stringify({ title: finalStory.title, contentId }),
        ],
      );
    } catch (error) {
      const message = safeErrorMessage(error);
      const retryable = isRetryableGenerationFailure(error);
      const exponentialSeconds = Math.min(15 * 60, 15 * 2 ** run.retry_count);
      const delaySeconds = Math.min(
        15 * 60,
        exponentialSeconds + randomInt(0, Math.max(1, Math.ceil(exponentialSeconds * 0.25))),
      );
      await this.database.query(
        "UPDATE generation_runs SET status = 'failed', retry_count = CASE WHEN $2::boolean AND retry_count < 3 THEN retry_count + 1 ELSE retry_count END, next_retry_at = CASE WHEN $2::boolean AND retry_count < 3 THEN now() + ($3::text || ' seconds')::interval ELSE NULL END, error_message = $4, updated_at = now() WHERE id = $1",
        [run.id, retryable, String(delaySeconds), message],
      );
      await this.database.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        [
          'generation.failed',
          'generation_run',
          run.id,
          JSON.stringify({ error: message, retryable }),
        ],
      );
      throw error;
    }
  }

  private async getScheduleSettings(client: PoolClient): Promise<ScheduleSettingsRow> {
    const result = await client.query<ScheduleSettingsRow>(
      'SELECT timezone, daily_quota, paused FROM generation_schedule_settings WHERE singleton = true',
    );
    const row = result.rows[0];
    if (!row) {
      return {
        timezone: this.config.get<string>('OWNER_TIMEZONE', 'Europe/Amsterdam'),
        daily_quota: this.config.get<number>('DAILY_GENERATION_QUOTA', 4),
        paused: false,
      };
    }
    return row;
  }

  private async saveStory(runId: string, story: ComicStory, diagnostics: ReviewDiagnostic[]) {
    await this.database.query(
      "UPDATE generation_runs SET story = $2::jsonb, diagnostics = $3::jsonb, current_stage = 'story_ready', updated_at = now() WHERE id = $1",
      [runId, JSON.stringify(story), JSON.stringify(diagnostics)],
    );
  }

  private async runStage<T>(
    runId: string,
    stage: string,
    provider: string,
    inputMetadata: unknown,
    operation: () => Promise<T>,
  ): Promise<T> {
    const attemptResult = await this.database.query<{ attempt: number }>(
      'SELECT COALESCE(MAX(attempt), 0) + 1 AS attempt FROM generation_stage_runs WHERE generation_run_id = $1 AND stage = $2',
      [runId, stage],
    );
    const attempt = Number(attemptResult.rows[0]?.attempt ?? 1);
    await this.database.query(
      "UPDATE generation_runs SET current_stage = $2, updated_at = now() WHERE id = $1 AND status = 'running'",
      [runId, stage],
    );
    const inserted = await this.database.query<{ id: string }>(
      "INSERT INTO generation_stage_runs (generation_run_id, stage, attempt, status, provider, input_metadata) VALUES ($1, $2, $3, 'started', $4, $5::jsonb) RETURNING id",
      [runId, stage, attempt, provider, JSON.stringify(inputMetadata ?? {})],
    );
    const stageId = inserted.rows[0]?.id;
    if (!stageId) throw new Error('Unable to record generation stage');
    await this.database.query(
      'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
      ['generation.updated', 'generation_run', runId, JSON.stringify({ stage, status: 'started' })],
    );
    try {
      const output = await operation();
      await this.database.query(
        "UPDATE generation_stage_runs SET status = 'completed', output_metadata = $2::jsonb, finished_at = now() WHERE id = $1",
        [stageId, JSON.stringify(this.stageOutput(output))],
      );
      await this.database.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        [
          'generation.updated',
          'generation_run',
          runId,
          JSON.stringify({ stage, status: 'completed', output: this.stageOutput(output) }),
        ],
      );
      return output;
    } catch (error) {
      await this.database.query(
        "UPDATE generation_stage_runs SET status = 'failed', error_message = $2, finished_at = now() WHERE id = $1",
        [stageId, safeErrorMessage(error)],
      );
      await this.database.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        [
          'generation.updated',
          'generation_run',
          runId,
          JSON.stringify({ stage, status: 'failed', error: safeErrorMessage(error) }),
        ],
      );
      throw error;
    }
  }

  private stageOutput(value: unknown): unknown {
    if (typeof value === 'object' && value !== null && 'title' in value && 'panels' in value) {
      const story = value as ComicStory;
      return { title: story.title, panelCount: story.panels.length };
    }
    if (Array.isArray(value)) return { diagnosticCount: value.length };
    return value;
  }

  private combineDiagnostics(
    first: ReviewDiagnostic[],
    second: ReviewDiagnostic[],
  ): ReviewDiagnostic[] {
    const unique = new Map<string, ReviewDiagnostic>();
    for (const diagnostic of [...first, ...second]) {
      const key = diagnostic.code + ':' + String(diagnostic.panelOrder ?? 0);
      const previous = unique.get(key);
      if (!previous || diagnostic.severity === 'blocking') unique.set(key, diagnostic);
    }
    return Array.from(unique.values());
  }

  private serializeRun(run: GenerationRunRow) {
    return {
      id: run.id,
      requestKey: run.request_key,
      quotaDate: run.quota_date,
      quotaConsumed: run.quota_consumed,
      status: run.status,
      currentStage: run.current_stage,
      brief: run.brief,
      story: run.story,
      diagnostics: run.diagnostics ?? [],
      error: run.error_message,
      retryCount: run.retry_count,
      nextRetryAt: run.next_retry_at?.toISOString() ?? null,
      createdAt: run.created_at instanceof Date ? run.created_at.toISOString() : run.created_at,
      startedAt: run.started_at?.toISOString() ?? null,
      completedAt: run.completed_at?.toISOString() ?? null,
      updatedAt: run.updated_at.toISOString(),
    };
  }
}
