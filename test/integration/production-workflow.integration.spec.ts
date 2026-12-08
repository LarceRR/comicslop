import { ConfigService } from '@nestjs/config';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { MediaService } from '../../src/media/media.service';
import { MediaStorageService } from '../../src/media/media-storage.service';
import { MockImageGenerationProvider, MockTextGenerationProvider } from '../../src/production/text-providers';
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

  it('generates, validates, stores and mock-cross-posts one comic without external credentials', async () => {
    if (!pool) throw new Error('Database pool was not initialized');
    const requestKey = 'integration-e2e-' + randomUUID();
    const config = new ConfigService({
      OWNER_TIMEZONE: 'Europe/Amsterdam',
      DAILY_GENERATION_QUOTA: 4,
      TEXT_PROVIDER: 'mock',
      IMAGE_PROVIDER: 'mock',
      SOCIAL_PROVIDER_MODE: 'mock',
      MEDIA_DRIVER: 'local',
      MEDIA_LOCAL_DIR: directory,
    });
    const storage = new MediaStorageService(config);
    const media = new MediaService(pool, storage);
    const social = new SocialConnectionsService(pool, config);
    const mockVk = new MockVkPublicationAdapter();
    const mockInstagram = new MockInstagramPublicationAdapter();
    const publication = new PublicationService(
      pool, media, social, config, mockVk, mockInstagram,
      new VkPublicationAdapter(config), new InstagramPublicationAdapter(config),
    );
    const production = new ProductionService(
      pool, new MockTextGenerationProvider(), new MockImageGenerationProvider(),
      media, publication, new StoryQualityService(), config,
    );

    try {
      const accepted = await production.createRun(
        'Create a coherent short comic with a clear emotional arc and consistent props.',
        requestKey,
      );
      if (!accepted.run) throw new Error('Expected an accepted generation run');
      const runId = accepted.run.id;
      await production.processRun(runId);

      const run = await production.getRun(runId);
      expect(run.status).toBe('ready');
      expect(run.diagnostics).toEqual([]);

      const content = await pool.query<{ id: string; status: string }>(
        'SELECT id, status FROM content_items WHERE generation_run_id = $1',
        [runId],
      );
      expect(content.rows[0]?.status).toBe('ready');
      const assets = await pool.query<{ position: number; mime_type: string }>(
        'SELECT position, mime_type FROM media_assets WHERE content_item_id = $1 ORDER BY position',
        [content.rows[0]?.id],
      );
      expect(assets.rows.map((asset) => asset.position)).toEqual([0, 1, 2]);
      expect(assets.rows.every((asset) => asset.mime_type === 'image/jpeg')).toBe(true);

      const distributions = await publication.listDistributions(10);
      const distribution = distributions.find((item) => item.contentItemId === content.rows[0]?.id);
      expect(distribution?.deliveries.map((delivery) => delivery.provider).sort()).toEqual(['instagram', 'vk']);
      for (const delivery of distribution?.deliveries ?? []) {
        await publication.processDelivery(delivery.id);
      }
      const completed = await publication.getDistribution(distribution!.id);
      expect(completed.status).toBe('published');
      expect(completed.deliveries.every((delivery) => delivery.status === 'published')).toBe(true);
      expect(completed.deliveries.every((delivery) => delivery.externalPostId?.startsWith('mock-'))).toBe(true);
    } finally {
      await pool.query(
        'DELETE FROM job_outbox WHERE aggregate_id IN (' +
          'SELECT id FROM generation_runs WHERE request_key = $1 UNION ' +
          'SELECT pd.id FROM publication_deliveries pd ' +
          'JOIN distributions d ON d.id = pd.distribution_id ' +
          'JOIN content_items c ON c.id = d.content_item_id ' +
          'JOIN generation_runs g ON g.id = c.generation_run_id WHERE g.request_key = $1' +
        ')',
        [requestKey],
      );
      await pool.query('DELETE FROM content_items WHERE generation_run_id IN (SELECT id FROM generation_runs WHERE request_key = $1)', [requestKey]);
      await pool.query('DELETE FROM generation_runs WHERE request_key = $1', [requestKey]);
    }
  }, 60_000);
});
