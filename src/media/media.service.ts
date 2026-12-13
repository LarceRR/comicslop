import { BadRequestException, Injectable, NotFoundException, Inject } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { Pool } from 'pg';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { MediaStorageService } from './media-storage.service';

export interface MediaAssetRecord {
  id: string;
  content_item_id: string;
  position: number;
  mime_type: string;
  width: number;
  height: number;
  byte_size: string;
  checksum_sha256: string;
  storage_driver: 'local' | 'r2';
  storage_key: string;
  status: string;
}

export interface ImageMetadata {
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  extension: 'png' | 'jpg';
}

export function inspectImage(buffer: Buffer): ImageMetadata {
  if (buffer.length < 24) throw new BadRequestException('Image file is truncated');
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buffer.subarray(0, 8).equals(pngSignature)) {
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    if (!width || !height || width > 10_000 || height > 10_000) {
      throw new BadRequestException('PNG dimensions are invalid or exceed 10000 pixels');
    }
    return { mimeType: 'image/png', width, height, extension: 'png' };
  }

  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buffer[offset + 1] ?? -1;
      const length = buffer.readUInt16BE(offset + 2);
      if (length < 2 || offset + 2 + length > buffer.length) break;
      if (
        [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(
          marker,
        )
      ) {
        const height = buffer.readUInt16BE(offset + 5);
        const width = buffer.readUInt16BE(offset + 7);
        if (!width || !height || width > 10_000 || height > 10_000) {
          throw new BadRequestException('JPEG dimensions are invalid or exceed 10000 pixels');
        }
        return { mimeType: 'image/jpeg', width, height, extension: 'jpg' };
      }
      offset += 2 + length;
    }
  }
  throw new BadRequestException('Only PNG and JPEG image files are supported');
}

@Injectable()
export class MediaService {
  constructor(
    @Inject(DATABASE_POOL) private readonly database: Pool,
    @Inject(MediaStorageService) private readonly storage: MediaStorageService,
  ) {}

  async addSlide(contentId: string, position: number, base64: string) {
    if (!Number.isInteger(position) || position < 0 || position > 49) {
      throw new BadRequestException('Slide position must be an integer between 0 and 49');
    }
    if (typeof base64 !== 'string' || base64.length > 21_000_000) {
      throw new BadRequestException('Image payload is invalid or too large');
    }
    let bytes: Buffer<ArrayBufferLike> = Buffer.from(base64, 'base64');
    if (!bytes.length || bytes.length > 15 * 1024 * 1024) {
      throw new BadRequestException('Images must be smaller than 15 MB');
    }
    let sourceMetadata: sharp.Metadata;
    try {
      sourceMetadata = await sharp(bytes, {
        failOn: 'error',
        limitInputPixels: 100_000_000,
      }).metadata();
    } catch {
      throw new BadRequestException('Image file is invalid or corrupted');
    }
    if (
      !['jpeg', 'png'].includes(sourceMetadata.format ?? '') ||
      !sourceMetadata.width ||
      !sourceMetadata.height ||
      sourceMetadata.width > 10_000 ||
      sourceMetadata.height > 10_000
    ) {
      throw new BadRequestException(
        'Only PNG/JPEG images up to 10000 pixels per side are supported',
      );
    }
    try {
      bytes = await sharp(bytes, { failOn: 'error', limitInputPixels: 100_000_000 })
        .rotate()
        .flatten({ background: { r: 255, g: 255, b: 255 } })
        .jpeg({ quality: 90 })
        .toBuffer();
    } catch {
      throw new BadRequestException('Image could not be normalized for social publishing');
    }
    if (bytes.length > 15 * 1024 * 1024) {
      throw new BadRequestException('Normalized image exceeds the 15 MB storage limit');
    }
    const metadata = inspectImage(bytes);
    const content = await this.database.query<{ id: string }>(
      'SELECT id FROM content_items WHERE id = $1',
      [contentId],
    );
    if (!content.rows[0]) throw new NotFoundException('Content item was not found');

    const existing = await this.database.query<{ id: string }>(
      'SELECT id FROM media_assets WHERE content_item_id = $1 AND position = $2',
      [contentId, position],
    );
    if (existing.rows[0]) throw new BadRequestException('A slide already exists at this position');

    const key = contentId + '/' + randomUUID() + '.' + metadata.extension;
    const intent = await this.database.query<{ id: string }>(
      'INSERT INTO media_storage_intents (content_item_id, storage_driver, storage_key) VALUES ($1, $2, $3) RETURNING id',
      [contentId, this.storage.driver, key],
    );
    const intentId = intent.rows[0]?.id;
    if (!intentId) throw new Error('Unable to register media storage intent');
    let stored: { key: string; driver: 'local' | 'r2' };
    try {
      stored = await this.storage.put(key, bytes, metadata.mimeType);
    } catch (error) {
      await this.database.query(
        "UPDATE media_storage_intents SET status = 'deleting' WHERE id = $1",
        [intentId],
      );
      throw error;
    }
    const checksum = createHash('sha256').update(bytes).digest('hex');
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query<MediaAssetRecord>(
        'INSERT INTO media_assets (content_item_id, position, mime_type, width, height, byte_size, checksum_sha256, storage_driver, storage_key) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, content_item_id, position, mime_type, width, height, byte_size, checksum_sha256, storage_driver, storage_key, status',
        [
          contentId,
          position,
          metadata.mimeType,
          metadata.width,
          metadata.height,
          bytes.length,
          checksum,
          stored.driver,
          stored.key,
        ],
      );
      const asset = inserted.rows[0];
      if (!asset) throw new Error('Unable to register uploaded media');
      await client.query('DELETE FROM media_storage_intents WHERE id = $1', [intentId]);
      await client.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        [
          'content.slide_added',
          'content',
          contentId,
          JSON.stringify({ assetId: asset.id, position: asset.position }),
        ],
      );
      await client.query('COMMIT');
      return {
        id: asset.id,
        position: asset.position,
        mimeType: asset.mime_type,
        width: asset.width,
        height: asset.height,
        byteSize: Number(asset.byte_size),
        checksumSha256: asset.checksum_sha256,
        previewPath: '/api/v1/media/assets/' + asset.id,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      await this.database.query(
        "UPDATE media_storage_intents SET status = 'deleting' WHERE id = $1",
        [intentId],
      );
      throw error;
    } finally {
      client.release();
    }
  }

  async duplicateSlides(
    sourceContentId: string,
    targetContentId: string,
  ): Promise<{ copied: number }> {
    const source = await this.database.query<MediaAssetRecord>(
      "SELECT id, content_item_id, position, mime_type, width, height, byte_size, checksum_sha256, storage_driver, storage_key, status FROM media_assets WHERE content_item_id = $1 AND status = 'ready' ORDER BY position ASC",
      [sourceContentId],
    );
    if (!source.rows.length) return { copied: 0 };

    const pending: Array<{
      intentId: string;
      key: string;
      driver: 'local' | 'r2';
      position: number;
      mimeType: string;
      width: number;
      height: number;
      bytes: Buffer;
    }> = [];

    try {
      for (const asset of source.rows) {
        const extension =
          asset.mime_type === 'image/png' ? 'png' : asset.mime_type === 'image/jpeg' ? 'jpg' : null;
        if (!extension)
          throw new BadRequestException('Unsupported source media type: ' + asset.mime_type);
        const bytes = await this.storage.get(asset.storage_key, asset.storage_driver);
        const key = targetContentId + '/' + randomUUID() + '.' + extension;
        const driver = this.storage.driver;
        const intent = await this.database.query<{ id: string }>(
          'INSERT INTO media_storage_intents (content_item_id, storage_driver, storage_key) VALUES ($1, $2, $3) RETURNING id',
          [targetContentId, driver, key],
        );
        const intentId = intent.rows[0]?.id;
        if (!intentId) throw new Error('Unable to register copied media storage intent');
        pending.push({
          intentId,
          key,
          driver,
          position: asset.position,
          mimeType: asset.mime_type,
          width: asset.width,
          height: asset.height,
          bytes,
        });
        await this.storage.put(key, bytes, asset.mime_type);
      }

      const client = await this.database.connect();
      try {
        await client.query('BEGIN');
        for (const asset of pending) {
          const checksum = createHash('sha256').update(asset.bytes).digest('hex');
          await client.query(
            'INSERT INTO media_assets (content_item_id, position, mime_type, width, height, byte_size, checksum_sha256, storage_driver, storage_key) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
            [
              targetContentId,
              asset.position,
              asset.mimeType,
              asset.width,
              asset.height,
              asset.bytes.length,
              checksum,
              asset.driver,
              asset.key,
            ],
          );
          await client.query('DELETE FROM media_storage_intents WHERE id = $1', [asset.intentId]);
        }
        await client.query('COMMIT');
        return { copied: pending.length };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      await Promise.all(
        pending.map((asset) =>
          this.database
            .query("UPDATE media_storage_intents SET status = 'deleting' WHERE id = $1", [
              asset.intentId,
            ])
            .catch(() => undefined),
        ),
      );
      throw error;
    }
  }

  async reorderSlides(contentId: string, assetIds: string[]) {
    if (
      !Array.isArray(assetIds) ||
      assetIds.length > 50 ||
      assetIds.some(
        (id) =>
          typeof id !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id),
      )
    ) {
      throw new BadRequestException('assetIds must be an array of up to 50 valid UUIDs');
    }
    if (new Set(assetIds).size !== assetIds.length) {
      throw new BadRequestException('assetIds must not contain duplicates');
    }

    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const content = await client.query('SELECT id FROM content_items WHERE id = $1 FOR UPDATE', [
        contentId,
      ]);
      if (!content.rows[0]) throw new NotFoundException('Content item was not found');

      const assets = await client.query<{ id: string }>(
        "SELECT id FROM media_assets WHERE content_item_id = $1 AND status = 'ready' ORDER BY position ASC FOR UPDATE",
        [contentId],
      );
      const currentIds = assets.rows.map((asset) => asset.id);
      if (
        currentIds.length !== assetIds.length ||
        currentIds.some((id) => !assetIds.includes(id))
      ) {
        throw new BadRequestException(
          'assetIds must contain every ready slide for this content exactly once',
        );
      }

      await client.query(
        "UPDATE media_assets SET position = position + 50 WHERE content_item_id = $1 AND status = 'ready'",
        [contentId],
      );
      for (let position = 0; position < assetIds.length; position += 1) {
        await client.query(
          "UPDATE media_assets SET position = $2 WHERE id = $1 AND content_item_id = $3 AND status = 'ready'",
          [assetIds[position], position, contentId],
        );
      }
      await client.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        ['content.slides_reordered', 'content', contentId, JSON.stringify({ assetIds })],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }

    return { slides: await this.listSlides(contentId) };
  }

  async listSlides(contentId: string) {
    const result = await this.database.query<MediaAssetRecord>(
      'SELECT id, content_item_id, position, mime_type, width, height, byte_size, checksum_sha256, storage_driver, storage_key, status FROM media_assets WHERE content_item_id = $1 ORDER BY position ASC',
      [contentId],
    );
    return Promise.all(
      result.rows.map(async (asset) => ({
        id: asset.id,
        position: asset.position,
        mimeType: asset.mime_type,
        width: asset.width,
        height: asset.height,
        byteSize: Number(asset.byte_size),
        checksumSha256: asset.checksum_sha256,
        status: asset.status,
        previewPath: '/api/v1/media/assets/' + asset.id,
      })),
    );
  }

  async removeSlide(assetId: string): Promise<void> {
    const result = await this.database.query<MediaAssetRecord>(
      "UPDATE media_assets SET status = 'deleting', updated_at = now() WHERE id = $1 AND status = 'ready' RETURNING id, content_item_id, position, mime_type, width, height, byte_size, checksum_sha256, storage_driver, storage_key, status",
      [assetId],
    );
    const asset = result.rows[0];
    if (!asset) throw new NotFoundException('Media asset was not found');
    await this.storage.remove(asset.storage_key, asset.storage_driver);
    await this.database.query("DELETE FROM media_assets WHERE id = $1 AND status = 'deleting'", [
      assetId,
    ]);
    await this.database.query(
      'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
      [
        'content.slide_removed',
        'content',
        asset.content_item_id,
        JSON.stringify({ assetId, position: asset.position }),
      ],
    );
  }

  async cleanupAbandonedStorage(): Promise<{ intents: number; deletingAssets: number }> {
    const intents = await this.database.query<{
      id: string;
      storage_driver: 'local' | 'r2';
      storage_key: string;
    }>(
      "SELECT i.id, i.storage_driver, i.storage_key FROM media_storage_intents i WHERE i.status IN ('pending', 'deleting') AND i.created_at < now() - interval '10 minutes' AND NOT EXISTS (SELECT 1 FROM media_assets a WHERE a.storage_key = i.storage_key) ORDER BY i.created_at LIMIT 50",
    );
    let removedIntents = 0;
    for (const intent of intents.rows) {
      await this.database.query(
        "UPDATE media_storage_intents SET status = 'deleting' WHERE id = $1",
        [intent.id],
      );
      try {
        await this.storage.remove(intent.storage_key, intent.storage_driver);
        await this.database.query('DELETE FROM media_storage_intents WHERE id = $1', [intent.id]);
        removedIntents += 1;
      } catch {
        // Preserve the intent so the next worker cycle can retry cleanup.
      }
    }
    const assets = await this.database.query<{
      id: string;
      storage_driver: 'local' | 'r2';
      storage_key: string;
    }>(
      "SELECT id, storage_driver, storage_key FROM media_assets WHERE status = 'deleting' AND updated_at < now() - interval '10 minutes' ORDER BY updated_at LIMIT 50",
    );
    let removedAssets = 0;
    for (const asset of assets.rows) {
      try {
        await this.storage.remove(asset.storage_key, asset.storage_driver);
        await this.database.query(
          "DELETE FROM media_assets WHERE id = $1 AND status = 'deleting'",
          [asset.id],
        );
        removedAssets += 1;
      } catch {
        // Keep the deleting row for retry; it is no longer served to clients.
      }
    }
    return { intents: removedIntents, deletingAssets: removedAssets };
  }
  async getPrivateAsset(assetId: string) {
    const result = await this.database.query<MediaAssetRecord>(
      "SELECT id, content_item_id, position, mime_type, width, height, byte_size, checksum_sha256, storage_driver, storage_key, status FROM media_assets WHERE id = $1 AND status = 'ready'",
      [assetId],
    );
    const asset = result.rows[0];
    if (!asset) throw new NotFoundException('Media asset was not found');
    return {
      bytes: await this.storage.get(asset.storage_key, asset.storage_driver),
      mimeType: asset.mime_type,
    };
  }

  async getPublicAsset(assetId: string, expires: number, signature: string) {
    if (!this.storage.verifyLocalUrl(assetId, expires, signature)) {
      throw new NotFoundException('Media URL is invalid or expired');
    }
    const result = await this.database.query<MediaAssetRecord>(
      "SELECT id, content_item_id, position, mime_type, width, height, byte_size, checksum_sha256, storage_driver, storage_key, status FROM media_assets WHERE id = $1 AND status = 'ready'",
      [assetId],
    );
    const asset = result.rows[0];
    if (!asset) throw new NotFoundException('Media asset was not found');
    return {
      bytes: await this.storage.get(asset.storage_key, asset.storage_driver),
      mimeType: asset.mime_type,
    };
  }

  async getPublicationSlides(contentId: string) {
    const result = await this.database.query<MediaAssetRecord>(
      "SELECT id, content_item_id, position, mime_type, width, height, byte_size, checksum_sha256, storage_driver, storage_key, status FROM media_assets WHERE content_item_id = $1 AND status = 'ready' ORDER BY position ASC",
      [contentId],
    );
    return Promise.all(
      result.rows.map(async (asset) => ({
        id: asset.id,
        position: asset.position,
        mimeType: asset.mime_type,
        width: asset.width,
        height: asset.height,
        byteSize: Number(asset.byte_size),
        bytes: await this.storage.get(asset.storage_key, asset.storage_driver),
        publicUrl: await this.storage.publicUrl(asset.id, asset.storage_key, asset.storage_driver),
      })),
    );
  }
}
