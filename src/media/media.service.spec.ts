import { BadRequestException } from '@nestjs/common';
import { MediaService, inspectImage } from './media.service';

describe('inspectImage', () => {
  it('reads dimensions from a PNG signature instead of trusting a filename', () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=',
      'base64',
    );
    expect(inspectImage(png)).toMatchObject({
      mimeType: 'image/png',
      width: 1,
      height: 1,
      extension: 'png',
    });
  });

  it('rejects arbitrary data and truncated image files', () => {
    expect(() => inspectImage(Buffer.from('not an image'))).toThrow(BadRequestException);
    expect(() => inspectImage(Buffer.from([137, 80, 78]))).toThrow(BadRequestException);
  });
});
describe('MediaService storage lifecycle', () => {
  it('records an upload intent before writing an object and clears it after the DB asset commit', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=', 'base64');
    const client = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ id: 'asset-1', position: 0, mime_type: 'image/png', width: 1, height: 1, byte_size: '68', checksum_sha256: 'sum' }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] }),
      release: jest.fn(),
    };
    const database = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [{ id: 'content-1' }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ id: 'intent-1' }] }),
      connect: jest.fn().mockResolvedValue(client),
    };
    const storage = { driver: 'local', put: jest.fn().mockResolvedValue({ key: 'content-1/slide.png', driver: 'local' }), remove: jest.fn() };
    const service = new MediaService(database as never, storage as never);
    const result = await service.addSlide('content-1', 0, png.toString('base64'));
    expect(result.id).toBe('asset-1');
    expect(storage.put).toHaveBeenCalledWith(expect.any(String), expect.any(Buffer), 'image/jpeg');
    expect(database.query.mock.calls[2]?.[0]).toContain('INSERT INTO media_storage_intents');
    expect(client.query).toHaveBeenCalledWith('DELETE FROM media_storage_intents WHERE id = $1', ['intent-1']);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it('retries orphan object and deleting-asset cleanup without serving deleting assets', async () => {
    const database = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [{ id: 'intent-1', storage_driver: 'local', storage_key: 'orphan.png' }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ id: 'asset-1', storage_driver: 'r2', storage_key: 'content/asset.png' }] })
        .mockResolvedValueOnce({ rows: [] }),
    };
    const storage = { driver: 'local', put: jest.fn(), remove: jest.fn().mockResolvedValue(undefined) };
    const service = new MediaService(database as never, storage as never);
    await expect(service.cleanupAbandonedStorage()).resolves.toEqual({ intents: 1, deletingAssets: 1 });
    expect(storage.remove).toHaveBeenNthCalledWith(1, 'orphan.png', 'local');
    expect(storage.remove).toHaveBeenNthCalledWith(2, 'content/asset.png', 'r2');
    expect(database.query.mock.calls[1]?.[0]).toContain("status = 'deleting'");
    expect(database.query.mock.calls[3]?.[0]).toContain("status = 'deleting'");
  });
});
