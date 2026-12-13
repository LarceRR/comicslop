import 'dotenv/config';
import { Pool } from 'pg';
import { decryptJson, encryptJson, type EncryptedPayload } from '../security/crypto';

interface ConnectionRow {
  id: string;
  provider: string;
  encrypted_credentials: EncryptedPayload | null;
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  const oldKey = process.env.TOKEN_ENCRYPTION_KEY_OLD;
  const newKey = process.env.TOKEN_ENCRYPTION_KEY_NEW;
  if (!databaseUrl || !oldKey || !newKey) {
    throw new Error(
      'DATABASE_URL, TOKEN_ENCRYPTION_KEY_OLD and TOKEN_ENCRYPTION_KEY_NEW are required',
    );
  }
  const oldBytes = Buffer.from(oldKey, 'base64');
  const newBytes = Buffer.from(newKey, 'base64');
  if (oldBytes.length !== 32 || newBytes.length !== 32)
    throw new Error('Both encryption keys must decode to exactly 32 bytes');
  if (oldBytes.equals(newBytes)) throw new Error('Old and new encryption keys must be different');
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const client = await pool.connect();
  let rotated = 0;
  try {
    await client.query('BEGIN');
    const activePublications = await client.query<{ id: string }>(
      "SELECT id FROM publication_deliveries WHERE status = 'publishing' LIMIT 1 FOR UPDATE",
    );
    if (activePublications.rows.length) {
      throw new Error(
        'Resolve active publishing deliveries before rotating the media-signing/encryption key',
      );
    }
    const selected = await client.query<ConnectionRow>(
      "SELECT id, provider, encrypted_credentials FROM social_connections WHERE encrypted_credentials IS NOT NULL AND status <> 'disconnected' FOR UPDATE",
    );
    for (const row of selected.rows) {
      if (!row.encrypted_credentials) continue;
      const credentials = decryptJson<unknown>(row.encrypted_credentials, oldKey);
      const encrypted = encryptJson(credentials, newKey);
      await client.query(
        'UPDATE social_connections SET encrypted_credentials = $2::jsonb, updated_at = now() WHERE id = $1',
        [row.id, JSON.stringify(encrypted)],
      );
      await client.query(
        "INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ('social.token_key_rotated', 'social_connection', $1, $2::jsonb)",
        [
          row.id,
          JSON.stringify({
            provider: row.provider,
            algorithm: encrypted.algorithm,
            version: encrypted.version,
          }),
        ],
      );
      rotated += 1;
    }
    await client.query('COMMIT');
    process.stdout.write(
      'Rotated ' +
        String(rotated) +
        ' social connection credential record(s). Update TOKEN_ENCRYPTION_KEY before restarting the app.\\n',
    );
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    (error instanceof Error ? error.message : 'Credential key rotation failed') + '\n',
  );
  process.exitCode = 1;
});
