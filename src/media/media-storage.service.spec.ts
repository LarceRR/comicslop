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

  it.each(['../outside.png', '..\\outside.png', '/outside.png', 'C:\\outside.png', ''])(
    'rejects unsafe storage key %p',
    async (key) => {
      await expect(storage.put(key, Buffer.from('x'), 'image/png')).rejects.toThrow(
        'Invalid media storage key',
      );
    },
  );
});
describe('MediaStorageService R2 driver', () => {
  const configValues: Record<string, string> = {
    MEDIA_DRIVER: 'r2',
    R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
    R2_BUCKET: 'comicslop-test',
    R2_ACCESS_KEY_ID: 'test-access-id',
    R2_SECRET_ACCESS_KEY: 'test-secret-key',
    R2_REGION: 'auto',
    MEDIA_PUBLIC_BASE_URL: 'https://cdn.example.test',
  };
  const makeStorage = (values: Record<string, string> = configValues) =>
    new MediaStorageService({
      get: (key: string, fallback?: unknown) => values[key] ?? fallback,
    } as never);

  afterEach(() => jest.restoreAllMocks());

  it('signs object writes, reads bytes and treats a missing DELETE as already removed', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(Buffer.from('r2-object-bytes'), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const storage = makeStorage();
    await expect(
      storage.put('content-1/slide.jpg', Buffer.from('image-bytes'), 'image/jpeg'),
    ).resolves.toEqual({ key: 'content-1/slide.jpg', driver: 'r2' });
    const putOptions = fetchMock.mock.calls[0]?.[1];
    const headers = new Headers(putOptions?.headers);
    expect(headers.get('Authorization')).toContain('AWS4-HMAC-SHA256 Credential=test-access-id/');
    expect(headers.get('Authorization')).not.toContain('test-secret-key');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/comicslop-test/content-1/slide.jpg');
    await expect(storage.get('content-1/slide.jpg', 'r2')).resolves.toEqual(
      Buffer.from('r2-object-bytes'),
    );
    await expect(storage.remove('content-1/slide.jpg', 'r2')).resolves.toBeUndefined();
  });

  it('creates externally fetchable URLs without exposing the secret access key', async () => {
    const storage = makeStorage();
    await expect(storage.publicUrl('asset-1', 'content-1/slide 1.jpg', 'r2')).resolves.toBe(
      'https://cdn.example.test/content-1/slide%201.jpg',
    );
    const signedStorage = makeStorage({ ...configValues, MEDIA_PUBLIC_BASE_URL: '' });
    const url = new URL(await signedStorage.publicUrl('asset-1', 'content-1/slide.jpg', 'r2'));
    expect(url.protocol).toBe('https:');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('259200');
    expect(url.toString()).not.toContain('test-secret-key');
  });

  it('includes a safe S3 error code without returning the provider response body', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          '<Error><Code>SignatureDoesNotMatch</Code><Message>Request signature mismatch</Message></Error>',
          { status: 403 },
        ),
      );
    const storage = makeStorage();
    await expect(
      storage.put('content-1/slide.jpg', Buffer.from('bytes'), 'image/jpeg'),
    ).rejects.toThrow('R2 storage request failed with HTTP 403 (SignatureDoesNotMatch)');
  });

  it('surfaces object-storage outages so the durable upload intent can be retried', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('network unavailable'));
    const storage = makeStorage();
    await expect(
      storage.put('content-1/slide.jpg', Buffer.from('bytes'), 'image/jpeg'),
    ).rejects.toThrow('network unavailable');
  });
});
