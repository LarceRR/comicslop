import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { MediaStorageService } from '../src/media/media-storage.service';

const REQUIRED_SETTINGS = [
  'R2_ENDPOINT',
  'R2_BUCKET',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
] as const;

function safeFailureDetail(error: unknown): string {
  const name = error instanceof Error ? error.name : 'UnknownError';
  const message = error instanceof Error ? error.message : '';
  const safeMessage =
    /^(MEDIA_DRIVER must be set to r2|Missing R2 settings: [A-Z0-9_, ]+|R2 storage request failed with HTTP [0-9]{3}(?: \([A-Za-z0-9._-]{1,80}\))?|R2 presigned download returned HTTP [0-9]{3}|R2 direct download content checksum mismatch|R2 presigned download content checksum mismatch|R2 public media URL must use HTTPS)$/.test(
      message,
    );
  if (safeMessage) return message;
  if (message === 'fetch failed') {
    const cause = error instanceof Error ? error.cause : undefined;
    const causeCode = cause instanceof Error && 'code' in cause ? cause.code : undefined;
    const safeCauseCode =
      typeof causeCode === 'string' && /^[A-Z0-9_]{1,40}$/.test(causeCode)
        ? ' (' + causeCode + ')'
        : '';
    return 'fetch failed' + safeCauseCode;
  }
  return name;
}

async function main(): Promise<void> {
  const operation = { value: 'configuration' };
  try {
    const missing = REQUIRED_SETTINGS.filter((name) => !process.env[name]?.trim());
    if (process.env.MEDIA_DRIVER !== 'r2') {
      throw new Error('MEDIA_DRIVER must be set to r2');
    }
    if (missing.length) {
      throw new Error('Missing R2 settings: ' + missing.join(', '));
    }

    const storage = new MediaStorageService(new ConfigService());
    const id = randomUUID();
    const key = 'comicslop-smoke/' + id + '.txt';
    const payload = Buffer.from('comicslop-r2-smoke:' + id, 'utf8');
    let uploaded = false;
    operation.value = 'upload';

    try {
      await storage.put(key, payload, 'text/plain');
      uploaded = true;
      process.stdout.write('R2 upload: OK\n');

      operation.value = 'direct download';
      const downloaded = await storage.get(key, 'r2');
      if (!downloaded.equals(payload)) {
        throw new Error('R2 direct download content checksum mismatch');
      }
      process.stdout.write('R2 direct download: OK\n');

      operation.value = 'presigned HTTPS download';
      const publicUrl = new URL(await storage.publicUrl(id, key, 'r2'));
      if (publicUrl.protocol !== 'https:') {
        throw new Error('R2 public media URL must use HTTPS');
      }
      const response = await fetch(publicUrl, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) {
        throw new Error('R2 presigned download returned HTTP ' + String(response.status));
      }
      const publicBytes = Buffer.from(await response.arrayBuffer());
      if (!publicBytes.equals(payload)) {
        throw new Error('R2 presigned download content checksum mismatch');
      }
      process.stdout.write('R2 presigned HTTPS download: OK\n');
    } finally {
      if (uploaded) {
        operation.value = 'cleanup';
        await storage.remove(key, 'r2');
        process.stdout.write('R2 cleanup: OK\n');
      }
    }
  } catch (error: unknown) {
    process.stderr.write(
      'R2 smoke check failed during ' +
        operation.value +
        ': ' +
        safeFailureDetail(error) +
        '. No credentials were printed.\n',
    );
    process.exitCode = 1;
  }
}

void main();
