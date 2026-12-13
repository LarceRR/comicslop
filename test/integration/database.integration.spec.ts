import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { ConfigService } from '@nestjs/config';
import { ProductionService } from '../../src/production/production.service';

describe('PostgreSQL integration', () => {
  let pool: Pool | undefined;
  let testKey: string | undefined;

  beforeAll(async () => {
    const connectionString = process.env.DATABASE_URL;

    if (!connectionString) {
      throw new Error('DATABASE_URL is required for integration tests');
    }

    pool = new Pool({ connectionString, connectionTimeoutMillis: 5_000 });
    await pool.query('SELECT 1');
  });

  afterEach(async () => {
    if (pool && testKey) {
      await pool.query('DELETE FROM system_settings WHERE key = $1', [testKey]);
      testKey = undefined;
    }
  });

  afterAll(async () => {
    await pool?.end();
  });

  it('has the baseline migration recorded and the settings table available', async () => {
    if (!pool) {
      throw new Error('Database pool was not initialized');
    }

    const migrationIds = [
      '0001_create_system_settings',
      '0002_single_owner_platform',
      '0003_production_outbox',
      '0004_publication_resilience',
      '0005_generation_worker_recovery',
      '0006_media_storage_cleanup',
      '0007_publication_provider_limits',
    ];
    const migrations = await pool.query(
      'SELECT id FROM schema_migrations WHERE id = ANY($1::text[])',
      [migrationIds],
    );
    const tables = await pool.query(
      "SELECT name, to_regclass('public.' || name) AS table_name FROM unnest($1::text[]) AS items(name)",
      [
        [
          'system_settings',
          'owner_sessions',
          'oauth_states',
          'social_connections',
          'generation_runs',
          'generation_stage_runs',
          'content_items',
          'media_assets',
          'media_storage_intents',
          'distributions',
          'publication_deliveries',
          'publication_attempts',
          'job_outbox',
        ],
      ],
    );
    const forbidden = await pool.query(
      "SELECT name, to_regclass('public.' || name) AS table_name FROM unnest($1::text[]) AS items(name)",
      [['users', 'workspaces', 'workspace_members', 'invitations']],
    );

    expect(migrations.rows.map((row) => row.id).sort()).toEqual(migrationIds.slice().sort());
    expect(tables.rows.every((row) => row.table_name !== null)).toBe(true);
    expect(forbidden.rows.every((row) => row.table_name === null)).toBe(true);
  });

  it('reserves the daily quota atomically under concurrent requests and reuses an idempotency key', async () => {
    if (!pool) throw new Error('Database pool was not initialized');
    const original = await pool.query<{ timezone: string; daily_quota: number; paused: boolean }>(
      'SELECT timezone, daily_quota, paused FROM generation_schedule_settings WHERE singleton = true',
    );
    const previous = original.rows[0];
    if (!previous) throw new Error('Schedule settings row was not initialized');
    const prefix = 'quota-concurrency-' + randomUUID();
    const config = new ConfigService({});
    const service = new ProductionService(
      pool,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      config,
    );
    await pool.query(
      "UPDATE generation_schedule_settings SET timezone = 'UTC', daily_quota = 1, paused = false WHERE singleton = true",
    );
    try {
      const brief = 'Create one valid comic for the quota concurrency test.';
      const results = await Promise.allSettled([
        service.createRun(brief, prefix + '-a'),
        service.createRun(brief, prefix + '-b'),
      ]);
      const accepted = results.filter((result) => result.status === 'fulfilled');
      const rejected = results.filter((result) => result.status === 'rejected');
      expect(accepted).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      if (rejected[0]?.status === 'rejected') {
        expect(rejected[0].reason.getStatus()).toBe(429);
      }
      const acceptedRun = accepted[0];
      if (acceptedRun?.status !== 'fulfilled' || !acceptedRun.value.run)
        throw new Error('Expected one accepted generation');
      const acceptedRequestKey = acceptedRun.value.run.requestKey;
      const reused = await service.createRun(brief, acceptedRequestKey);
      expect(reused.reused).toBe(true);
      await expect(
        service.createRun(brief + ' with a different story', acceptedRequestKey),
      ).rejects.toMatchObject({ name: 'ConflictException' });
      const count = await pool.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM generation_runs WHERE request_key LIKE $1',
        [prefix + '%'],
      );
      expect(count.rows[0]?.count).toBe('1');
    } finally {
      await pool.query(
        'DELETE FROM job_outbox WHERE aggregate_id IN (SELECT id FROM generation_runs WHERE request_key LIKE $1)',
        [prefix + '%'],
      );
      await pool.query('DELETE FROM generation_runs WHERE request_key LIKE $1', [prefix + '%']);
      await pool.query(
        'UPDATE generation_schedule_settings SET timezone = $1, daily_quota = $2, paused = $3 WHERE singleton = true',
        [previous.timezone, previous.daily_quota, previous.paused],
      );
    }
  });

  it('releases quota only when a queued run is cancelled before its first worker claim', async () => {
    if (!pool) throw new Error('Database pool was not initialized');
    const original = await pool.query<{ timezone: string; daily_quota: number; paused: boolean }>(
      'SELECT timezone, daily_quota, paused FROM generation_schedule_settings WHERE singleton = true',
    );
    const previous = original.rows[0];
    if (!previous) throw new Error('Schedule settings row was not initialized');
    const prefix = 'quota-cancel-' + randomUUID();
    const service = new ProductionService(
      pool,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      new ConfigService({}),
    );
    await pool.query(
      "UPDATE generation_schedule_settings SET timezone = 'UTC', daily_quota = 1, paused = false WHERE singleton = true",
    );
    try {
      const first = await service.createRun(
        'A queued comic that is cancelled before start.',
        prefix + '-before-start',
      );
      if (!first.run) throw new Error('Expected queued run');
      await expect(service.cancelRun(first.run.id)).resolves.toMatchObject({
        cancelled: true,
        quotaReleased: true,
      });
      const second = await service.createRun(
        'A comic that is started and later retried.',
        prefix + '-after-start',
      );
      if (!second.run) throw new Error('Expected second queued run');
      await pool.query(
        "UPDATE generation_runs SET status = 'failed', started_at = now(), completed_at = now() WHERE id = $1",
        [second.run.id],
      );
      await service.retryRun(second.run.id);
      await expect(service.cancelRun(second.run.id)).rejects.toMatchObject({
        name: 'ConflictException',
      });
      const row = await pool.query<{ status: string; quota_consumed: boolean }>(
        'SELECT status, quota_consumed FROM generation_runs WHERE id = $1',
        [second.run.id],
      );
      expect(row.rows[0]).toEqual({ status: 'queued', quota_consumed: true });
    } finally {
      await pool.query(
        'DELETE FROM job_outbox WHERE aggregate_id IN (SELECT id FROM generation_runs WHERE request_key LIKE $1)',
        [prefix + '%'],
      );
      await pool.query('DELETE FROM generation_runs WHERE request_key LIKE $1', [prefix + '%']);
      await pool.query(
        'UPDATE generation_schedule_settings SET timezone = $1, daily_quota = $2, paused = $3 WHERE singleton = true',
        [previous.timezone, previous.daily_quota, previous.paused],
      );
    }
  });

  it('persists owner-level JSON settings', async () => {
    if (!pool) {
      throw new Error('Database pool was not initialized');
    }

    testKey = 'integration.test.' + randomUUID();
    const value = { timezone: 'Europe/Amsterdam', dailyGenerationLimit: 4 };

    await pool.query('INSERT INTO system_settings (key, value) VALUES ($1, $2::jsonb)', [
      testKey,
      JSON.stringify(value),
    ]);

    const result = await pool.query('SELECT key, value FROM system_settings WHERE key = $1', [
      testKey,
    ]);

    expect(result.rows[0]).toEqual({ key: testKey, value });
  });
});
