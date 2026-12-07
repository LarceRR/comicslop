import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MediaStorageService } from './media-storage.service';

describe('MediaStorageService local driver', () => {
  let directory: string;
  let storage: MediaStorageService;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'comicslop-media-'));
    storage = new MediaStorageService({
      get: (key: string, fallback?: unknown) => {
        if (key === 'MEDIA_DRIVER') return 'local';
        if (key === 'MEDIA_LOCAL_DIR') return directory;
        return fallback;
      },
    } as never);
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('stores, retrieves and removes media by a stable relative key', async () => {
    const bytes = Buffer.from('local-image-fixture');
    const stored = await storage.put('content-1/slide-1.png', bytes, 'image/png');
    expect(stored.driver).toBe('local');
    expect(await storage.get(stored.key, 'local')).toEqual(bytes);
    await storage.remove(stored.key, 'local');
    await expect(readFile(join(directory, stored.key))).rejects.toThrow();
  });

  it('rejects storage path traversal', async () => {
    await expect(storage.put('../outside.png', Buffer.from('x'), 'image/png')).rejects.toThrow(
      'Invalid media storage key',
    );
  });
});
