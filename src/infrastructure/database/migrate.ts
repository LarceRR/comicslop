import 'dotenv/config';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Pool } from 'pg';

const MIGRATION_LOCK_ID = 732_841_205;
const MIGRATION_FILE_PATTERN = /^\d{4}_[a-z0-9_-]+\.sql$/i;

async function runMigrations(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('DATABASE_URL is required to run migrations');
  }

  const pool = new Pool({
    connectionString,
    application_name: 'comicslop-migrations',
    connectionTimeoutMillis: 5_000,
  });

  let client: Awaited<ReturnType<Pool['connect']>> | undefined;
  let lockAcquired = false;

  try {
    client = await pool.connect();
    await client.query('SELECT pg_advisory_lock($1::bigint)', [MIGRATION_LOCK_ID]);
    lockAcquired = true;

    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (' +
        'id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );

    const migrationDirectory = join(__dirname, 'migrations');
    const files = (await readdir(migrationDirectory))
      .filter((file) => MIGRATION_FILE_PATTERN.test(file))
      .sort();

    for (const file of files) {
      const id = basename(file, '.sql');
      const existing = await client.query(
        'SELECT id FROM schema_migrations WHERE id = $1',
        [id],
      );

      if (existing.rowCount) {
        process.stdout.write('Already applied: ' + id + '\n');
        continue;
      }

      const sql = await readFile(join(migrationDirectory, file), 'utf8');

      await client.query('BEGIN');

      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [id]);
        await client.query('COMMIT');
        process.stdout.write('Applied migration: ' + id + '\n');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }

    process.stdout.write('Database migrations are up to date.\n');
  } finally {
    if (client && lockAcquired) {
      await client.query('SELECT pg_advisory_unlock($1::bigint)', [
        MIGRATION_LOCK_ID,
      ]);
    }

    client?.release();
    await pool.end();
  }
}

runMigrations().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown migration error';
  process.stderr.write('Database migration failed: ' + message + '\n');
  process.exitCode = 1;
});
