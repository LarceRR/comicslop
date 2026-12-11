import { ConfigService } from '@nestjs/config';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { MediaService } from '../../src/media/media.service';
import { MediaStorageService } from '../../src/media/media-storage.service';
import { DeterministicImageGenerationProvider, DeterministicTextGenerationProvider } from '../fixtures/generation-providers';
import { ProductionService } from '../../src/production/production.service';
import { StoryQualityService } from '../../src/production/story-quality.service';
import { PublicationService } from '../../src/publication/publication.service';
import {
  InstagramPublicationAdapter,
  MockInstagramPublicationAdapter,
  MockVkPublicationAdapter,
  VkPublicationAdapter,
} from '../../src/publication/platform-adapters';
import { SocialConnectionsService } from '../../src/social/social-connections.service';

describe('single-owner comic workflow integration', () => {
  let pool: Pool | undefined;
  let directory: string;

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for integration tests');
    pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5_000 });
    await pool.query('SELECT 1');
    directory = await mkdtemp(join(tmpdir(), 'comicslop-e2e-'));
  });

  afterAll(async () => {
    await pool?.end();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('holds reviewed stories for approval, generates slides only after approval, then explicitly queues publication', async () => {
    if (!pool) throw new Error('Database pool was not initialized');
    const requestPrefix = 'integration-e2e-' + randomUUID();
    const config = new ConfigService({
      OWNER_TIMEZONE: 'Europe/Amsterdam',
      DAILY_GENERATION_QUOTA: 4,
      SOCIAL_PROVIDER_MODE: 'mock',
      MEDIA_DRIVER: 'local',
      MEDIA_LOCAL_DIR: directory,
    });
    const storage = new MediaStorageService(config);
    const media = new MediaService(pool, storage);
    const social = new SocialConnectionsService(pool, config);
    const publication = new PublicationService(
      pool, media, social, config, new MockVkPublicationAdapter(), new MockInstagramPublicationAdapter(),
      new VkPublicationAdapter(config), new InstagramPublicationAdapter(config),
    );
    const production = new ProductionService(
      pool, new DeterministicTextGenerationProvider(), new DeterministicImageGenerationProvider(),
      media, new StoryQualityService(), config,
    );
    try {
      const runIds: string[] = [];
      const quotaUsage: number[] = [];
      for (let index = 0; index < 4; index += 1) {
        const accepted = await production.createRun(
          'Create a coherent short comic with a clear emotional arc and consistent props. Variation ' + String(index + 1),
          requestPrefix + '-' + String(index),
        );
        if (!accepted.run) throw new Error('Expected an accepted generation run');
        runIds.push(accepted.run.id);
        quotaUsage.push(accepted.quota?.used ?? 0);
      }
      expect(quotaUsage).toEqual([1, 2, 3, 4]);
      for (const runId of runIds) await production.processRun(runId);

      const awaitingRuns = await Promise.all(runIds.map((runId) => production.getRun(runId)));
      expect(awaitingRuns.every((run) => run.status === 'awaiting_approval')).toBe(true);
      expect(awaitingRuns.every((run) => run.idea && run.storyDraft && run.editorialReview && run.imagePrompts.length === 3)).toBe(true);
      expect(awaitingRuns.every((run) => (run.story as { slides: unknown[] }).slides.length === 3)).toBe(true);
      const beforeApproval = await pool.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM content_items WHERE generation_run_id = ANY($1::uuid[])',
        [runIds],
      );
      expect(Number(beforeApproval.rows[0]?.count ?? 0)).toBe(0);

      for (const runId of runIds) {
        await production.approveRun(runId);
        await production.processRun(runId);
      }

      const runs = await Promise.all(runIds.map((runId) => production.getRun(runId)));
      expect(runs.every((run) => run.status === 'ready' && run.diagnostics.length === 0)).toBe(true);
      const content = await pool.query<{ id: string; status: string; generation_run_id: string }>(
        'SELECT id, status, generation_run_id FROM content_items WHERE generation_run_id = ANY($1::uuid[]) ORDER BY generation_run_id',
        [runIds],
      );
      expect(content.rows).toHaveLength(4);
      expect(content.rows.every((item) => item.status === 'ready')).toBe(true);
      const contentIds = content.rows.map((item) => item.id);
      const autoDistributions = (await publication.listDistributions(50)).filter((item) => contentIds.includes(item.contentItemId));
      expect(autoDistributions).toHaveLength(0);
      const assets = await pool.query<{ content_item_id: string; position: number; mime_type: string }>(
        'SELECT content_item_id, position, mime_type FROM media_assets WHERE content_item_id = ANY($1::uuid[]) ORDER BY content_item_id, position',
        [contentIds],
      );
      expect(assets.rows).toHaveLength(12);
      expect(assets.rows.every((asset) => asset.mime_type === 'image/jpeg')).toBe(true);
      for (const contentId of contentIds) {
        expect(assets.rows.filter((asset) => asset.content_item_id === contentId).map((asset) => asset.position)).toEqual([0, 1, 2]);
      }

      const contentSet = new Set(contentIds);
      for (const contentId of contentIds) await publication.createForContent(contentId);
      const distributions = (await publication.listDistributions(50)).filter((item) => contentSet.has(item.contentItemId));
      expect(distributions).toHaveLength(4);
      const deliveries = distributions.flatMap((item) => item.deliveries);
      expect(deliveries).toHaveLength(8);
      expect(deliveries.filter((item) => item.provider === 'vk')).toHaveLength(4);
      expect(deliveries.filter((item) => item.provider === 'instagram')).toHaveLength(4);
      for (const delivery of deliveries) await publication.processDelivery(delivery.id);
      const completed = await Promise.all(distributions.map((item) => publication.getDistribution(item.id)));
      expect(completed.every((item) => item.status === 'published')).toBe(true);
      expect(completed.flatMap((item) => item.deliveries).every((item) => item.status === 'published')).toBe(true);
      expect(completed.flatMap((item) => item.deliveries).every((item) => item.externalPostId?.startsWith('mock-'))).toBe(true);
    } finally {
      await pool.query(
        'DELETE FROM job_outbox WHERE aggregate_id IN (' +
          'SELECT id FROM generation_runs WHERE request_key LIKE $1 UNION ' +
          'SELECT pd.id FROM publication_deliveries pd ' +
          'JOIN distributions d ON d.id = pd.distribution_id ' +
          'JOIN content_items c ON c.id = d.content_item_id ' +
          'JOIN generation_runs g ON g.id = c.generation_run_id WHERE g.request_key LIKE $1' +
        ')',
        [requestPrefix + '%'],
      );
      await pool.query('DELETE FROM content_items WHERE generation_run_id IN (SELECT id FROM generation_runs WHERE request_key LIKE $1)', [requestPrefix + '%']);
      await pool.query('DELETE FROM generation_runs WHERE request_key LIKE $1', [requestPrefix + '%']);
    }
  }, 60_000);
});
