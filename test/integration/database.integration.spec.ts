import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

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
    ];
    const migrations = await pool.query('SELECT id FROM schema_migrations WHERE id = ANY($1::text[])', [migrationIds]);
    const tables = await pool.query(
      'SELECT name, to_regclass(\'public.\' || name) AS table_name FROM unnest($1::text[]) AS name',
      [['system_settings', 'owner_sessions', 'oauth_states', 'social_connections', 'generation_runs', 'generation_stage_runs', 'content_items', 'media_assets', 'media_storage_intents', 'distributions', 'publication_deliveries', 'publication_attempts', 'job_outbox']],
    );
    const forbidden = await pool.query(
      'SELECT name, to_regclass(\'public.\' || name) AS table_name FROM unnest($1::text[]) AS name',
      [['users', 'workspaces', 'workspace_members', 'invitations']],
    );

    expect(migrations.rows.map((row) => row.id).sort()).toEqual(migrationIds.slice().sort());
    expect(tables.rows.every((row) => row.table_name !== null)).toBe(true);
    expect(forbidden.rows.every((row) => row.table_name === null)).toBe(true);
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
