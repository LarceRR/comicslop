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

    const migration = await pool.query(
      'SELECT id FROM schema_migrations WHERE id = $1',
      ['0001_create_system_settings'],
    );
    const table = await pool.query(
      "SELECT to_regclass('public.system_settings') AS table_name",
    );
    const columns = await pool.query(
      'SELECT column_name FROM information_schema.columns ' +
        "WHERE table_schema = 'public' AND table_name = 'system_settings'",
    );

    expect(migration.rowCount).toBe(1);
    expect(table.rows[0]?.table_name).toBe('system_settings');
    expect(columns.rows.map((row) => row.column_name)).not.toContain('workspace_id');
    expect(columns.rows.map((row) => row.column_name)).not.toContain('user_id');
  });

  it('persists owner-level JSON settings', async () => {
    if (!pool) {
      throw new Error('Database pool was not initialized');
    }

    testKey = 'integration.test.' + randomUUID();
    const value = { timezone: 'Europe/Amsterdam', dailyGenerationLimit: 4 };

    await pool.query(
      'INSERT INTO system_settings (key, value) VALUES ($1, $2::jsonb)',
      [testKey, JSON.stringify(value)],
    );

    const result = await pool.query(
      'SELECT key, value FROM system_settings WHERE key = $1',
      [testKey],
    );

    expect(result.rows[0]).toEqual({ key: testKey, value });
  });
});
