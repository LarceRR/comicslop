import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import sharp from 'sharp';
import { MediaService } from '../src/media/media.service';
import { MediaStorageService } from '../src/media/media-storage.service';
import {
  InstagramPublicationAdapter,
  MockInstagramPublicationAdapter,
  MockVkPublicationAdapter,
  VkPublicationAdapter,
} from '../src/publication/platform-adapters';
import { PublicationService } from '../src/publication/publication.service';
import type { PublicationProgressEvent } from '../src/publication/publication.types';
import { SocialConnectionsService } from '../src/social/social-connections.service';

const EXPECTED_INSTAGRAM_ACCOUNT_ID = '17841435054516084';
const EXPECTED_INSTAGRAM_USERNAME = 'comicslop';
const SLIDE_COUNT = 5;
const WIDTH = 1080;
const HEIGHT = 1350;

interface InstagramAccountResponse {
  id?: string;
  username?: string;
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    fbtrace_id?: string;
    error_user_title?: string;
    error_user_msg?: string;
  };
}

const progressStartedAt = Date.now();
let lastProgressLine = '';

function renderProgress(percent: number, label: string): void {
  const safePercent = Math.max(0, Math.min(100, Math.round(percent)));
  const width = 24;
  const filled = Math.round((safePercent / 100) * width);
  const bar = '█'.repeat(filled) + '░'.repeat(width - filled);
  const elapsed = ((Date.now() - progressStartedAt) / 1_000).toFixed(1);
  const line =
    '[' +
    bar +
    '] ' +
    String(safePercent).padStart(3, ' ') +
    '%  ' +
    label +
    '  (' +
    elapsed +
    's)';
  if (process.stdout.isTTY) {
    process.stdout.write('\r\x1b[2K' + line);
  } else if (line !== lastProgressLine) {
    console.log(line);
  }
  lastProgressLine = line;
}

function finishProgress(): void {
  if (process.stdout.isTTY && lastProgressLine) process.stdout.write('\n');
}

function publicationProgressPercent(event: PublicationProgressEvent): number {
  if (event.phase === 'published') return 100;
  if (event.phase === 'publishing') return 95;
  const total = Math.max(1, event.totalContainers);
  return 30 + Math.round((event.completedContainers / total) * 60);
}

function publicationProgressLabel(event: PublicationProgressEvent): string {
  const itemLabel =
    event.item === 'slide'
      ? 'slide ' + String(event.index) + '/' + String(event.totalMedia)
      : event.item === 'carousel'
        ? 'carousel'
        : 'single image';
  if (event.phase === 'container_created') return 'Meta created container: ' + itemLabel;
  if (event.phase === 'processing')
    return 'Meta processing ' + itemLabel + ': ' + (event.status ?? 'UNKNOWN');
  if (event.phase === 'container_ready') return 'Meta ready: ' + itemLabel;
  if (event.phase === 'publishing') return 'Publishing to @comicslop';
  return 'Published to @comicslop';
}

interface DeliverySummary {
  id: string;
  provider: string;
  status: string;
  lastError?: string | null;
  permalink?: string | null;
  externalPostId?: string | null;
}

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Unexpected smoke-test failure';
  const cause = error instanceof Error ? error.cause : undefined;
  const causeCode = cause instanceof Error && 'code' in cause ? cause.code : undefined;
  const suffix =
    typeof causeCode === 'string' && /^[A-Z0-9_]{1,40}$/.test(causeCode)
      ? ' (' + causeCode + ')'
      : '';
  return (message + suffix)
    .replace(/access_token=[^&\s]+/gi, 'access_token=[REDACTED]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .slice(0, 500);
}

async function validateInstagramAccount(
  accountId: string,
  accessToken: string,
  apiVersion: string,
): Promise<string> {
  const url = new URL(
    'https://graph.facebook.com/' + apiVersion + '/' + encodeURIComponent(accountId),
  );
  url.searchParams.set('fields', 'id,username');
  url.searchParams.set('access_token', accessToken);

  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const payload = (await response.json().catch(() => null)) as InstagramAccountResponse | null;
  if (!response.ok || !payload || payload.error) {
    const metaError = payload?.error;
    const diagnostics = [
      metaError?.type ? 'type=' + metaError.type : undefined,
      typeof metaError?.code === 'number' ? 'code=' + String(metaError.code) : undefined,
      typeof metaError?.error_subcode === 'number'
        ? 'subcode=' + String(metaError.error_subcode)
        : undefined,
      metaError?.fbtrace_id ? 'fbtrace_id=' + metaError.fbtrace_id : undefined,
      !response.ok ? 'HTTP=' + String(response.status) : undefined,
    ].filter((value): value is string => Boolean(value));
    const detail = [
      metaError?.message ?? 'HTTP ' + String(response.status),
      ...diagnostics,
      metaError?.error_user_title,
      metaError?.error_user_msg,
    ].filter((value): value is string => Boolean(value)).join(' | ');
    throw new Error('Instagram Graph API account validation failed: ' + detail);
  }
  if (payload.id !== accountId) {
    throw new Error('Meta returned an unexpected Instagram account ID');
  }
  const username = payload.username?.toLowerCase();
  if (username !== EXPECTED_INSTAGRAM_USERNAME) {
    throw new Error('Connected Instagram username does not match the expected @comicslop account');
  }
  return '@' + payload.username;
}

async function createTestJpeg(position: number): Promise<Buffer> {
  const index = String(position + 1).padStart(2, '0');
  const svg = [
    '<svg width="' + WIDTH + '" height="' + HEIGHT + '" xmlns="http://www.w3.org/2000/svg">',
    '<rect x="64" y="64" width="952" height="1222" fill="#171717" stroke="#FFAE00" stroke-width="8"/>',
    '<rect x="64" y="980" width="952" height="306" fill="#242424"/>',
    '<text x="112" y="190" font-family="Arial, sans-serif" font-size="46" font-weight="700" fill="#FFFFFF">COMICSLOP</text>',
    '<text x="112" y="560" font-family="Arial, sans-serif" font-size="76" font-weight="700" fill="#FFAE00">INSTAGRAM</text>',
    '<text x="112" y="650" font-family="Arial, sans-serif" font-size="76" font-weight="700" fill="#FFAE00">API TEST</text>',
    '<text x="112" y="1100" font-family="Arial, sans-serif" font-size="44" fill="#FFFFFF">STATIC TEST IMAGE</text>',
    '<text x="112" y="1190" font-family="Arial, sans-serif" font-size="42" fill="#FFAE00">' +
      index +
      ' / 05</text>',
    '</svg>',
  ].join('');

  return sharp({
    create: {
      width: WIDTH,
      height: HEIGHT,
      channels: 3,
      background: { r: 23, g: 23, b: 23 },
    },
  })
    .composite([{ input: Buffer.from(svg) }])
    .jpeg({ quality: 90 })
    .toBuffer();
}

async function main(): Promise<void> {
  const config = new ConfigService();
  const databaseUrl = process.env.DATABASE_URL;
  const tokenEncryptionKey = process.env.TOKEN_ENCRYPTION_KEY;
  if (!databaseUrl) throw new Error('DATABASE_URL is missing');
  if (!tokenEncryptionKey) throw new Error('TOKEN_ENCRYPTION_KEY is missing');

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 2,
    connectionTimeoutMillis: 5_000,
    application_name: 'comicslop-instagram-smoke-test',
  });

  let contentId: string | undefined;
  let distributionCreated = false;
  const uploadedAssetIds: string[] = [];
  let mediaService: MediaService | undefined;

  try {
    const social = new SocialConnectionsService(pool, config);
    const credentials = await social.getCredentials('instagram');
    if (credentials.externalId !== EXPECTED_INSTAGRAM_ACCOUNT_ID) {
      throw new Error('Connected Instagram account ID is not the expected @comicslop destination');
    }

    const apiVersion = config.get<string>('META_GRAPH_API_VERSION', 'v27.0');
    const username = await validateInstagramAccount(
      credentials.externalId,
      credentials.accessToken,
      apiVersion,
    );
    await pool.query(
      "UPDATE social_connections SET last_validated_at = now(), updated_at = now() WHERE provider = 'instagram' AND external_id = $1 AND status = 'connected'",
      [credentials.externalId],
    );

    console.log('PASS Instagram Graph API token validation: ' + username);
    console.log('PASS Connected account ID: ' + credentials.externalId);
    renderProgress(5, 'Instagram account validated');

    if (!process.argv.includes('--confirm-publish')) {
      finishProgress();
      console.log('Preflight only: no media uploaded and no post published.');
      console.log(
        'To publish the five-slide test carousel, run: npm run instagram:smoke -- --confirm-publish',
      );
      return;
    }

    if (config.get<string>('SOCIAL_PROVIDER_MODE', 'mock') !== 'live') {
      throw new Error(
        'Set SOCIAL_PROVIDER_MODE=live in .env and restart the API before publishing',
      );
    }
    if (config.get<string>('MEDIA_DRIVER', 'local') !== 'r2') {
      throw new Error('Instagram smoke publishing requires MEDIA_DRIVER=r2');
    }
    if ((process.env.GENERATION_SCHEDULER_ENABLED ?? 'true').toLowerCase() !== 'false') {
      throw new Error(
        'Set GENERATION_SCHEDULER_ENABLED=false in .env and restart the API to prevent scheduled Replicate generation during this test',
      );
    }

    const connected = await pool.query<{ provider: string }>(
      "SELECT provider FROM social_connections WHERE status = 'connected'",
    );
    const connectedProviders = connected.rows.map((row) => row.provider);
    if (connectedProviders.some((provider) => provider !== 'instagram')) {
      throw new Error(
        'Safety check: disconnect other live destinations before this Instagram-only test',
      );
    }

    const mediaStorage = new MediaStorageService(config);
    const media = new MediaService(pool, mediaStorage);
    mediaService = media;
    const publication = new PublicationService(
      pool,
      media,
      social,
      config,
      new MockVkPublicationAdapter(),
      new MockInstagramPublicationAdapter(),
      new VkPublicationAdapter(config),
      new InstagramPublicationAdapter(config),
    );

    const marker = randomUUID().slice(0, 8);
    const title = 'Comicslop Instagram API smoke test ' + marker;
    const caption = 'Comicslop API smoke test. Five static test slides. Temporary technical post.';
    const content = await pool.query<{ id: string }>(
      "INSERT INTO content_items (title, caption, story, quality_report, status) VALUES ($1, $2, $3::jsonb, $4::jsonb, 'ready') RETURNING id",
      [
        title,
        caption,
        JSON.stringify({ smokeTest: true, slideCount: SLIDE_COUNT, marker }),
        JSON.stringify({
          smokeTest: true,
          diagnostics: [],
          visual: { slideCount: SLIDE_COUNT, complete: true },
        }),
      ],
    );
    contentId = content.rows[0]?.id;
    if (!contentId) throw new Error('Could not create the temporary test content item');

    for (let position = 0; position < SLIDE_COUNT; position += 1) {
      const bytes = await createTestJpeg(position);
      const asset = await media.addSlide(contentId, position, bytes.toString('base64'));
      uploadedAssetIds.push(asset.id);
      renderProgress(
        5 + ((position + 1) / SLIDE_COUNT) * 15,
        'R2 uploaded slide ' + String(position + 1) + '/' + String(SLIDE_COUNT),
      );
    }

    renderProgress(20, 'Preparing signed R2 URLs');
    let publicationSlides: Awaited<ReturnType<MediaService['getPublicationSlides']>>;
    try {
      publicationSlides = await media.getPublicationSlides(contentId);
    } catch (error) {
      throw new Error('R2 asset read or presigned URL creation failed: ' + safeErrorMessage(error));
    }
    renderProgress(20, 'Loaded ' + String(publicationSlides.length) + ' JPEGs from R2');
    if (publicationSlides.length !== SLIDE_COUNT) {
      throw new Error('R2 preflight expected exactly five publication images');
    }
    for (let slideIndex = 0; slideIndex < publicationSlides.length; slideIndex += 1) {
      const slide = publicationSlides[slideIndex];
      if (!slide) throw new Error('R2 publication slide is missing at index ' + String(slideIndex));
      if (slide.mimeType !== 'image/jpeg' || !slide.publicUrl.startsWith('https://')) {
        throw new Error('R2 preflight found a slide without JPEG format and an HTTPS URL');
      }
      let response: Response;
      try {
        response = await fetch(slide.publicUrl, { signal: AbortSignal.timeout(20_000) });
      } catch (error) {
        throw new Error(
          'R2 public HTTPS fetch failed for slide ' +
            String(slide.position + 1) +
            ': ' +
            safeErrorMessage(error),
        );
      }
      if (!response.ok) {
        throw new Error(
          'R2 public media URL returned HTTP ' +
            String(response.status) +
            ' for slide ' +
            String(slide.position + 1),
        );
      }
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength < 100) {
        throw new Error(
          'R2 public media URL returned an empty image for slide ' + String(slide.position + 1),
        );
      }
      renderProgress(
        20 + ((slideIndex + 1) / SLIDE_COUNT) * 10,
        'R2 public URL verified ' + String(slideIndex + 1) + '/' + String(SLIDE_COUNT),
      );
    }
    renderProgress(30, 'All five public R2 JPEG URLs verified');

    const distribution = await publication.createForContent(contentId, { enqueue: false });
    distributionCreated = true;
    const instagramDelivery = (distribution.deliveries as DeliverySummary[]).find(
      (delivery) => delivery.provider === 'instagram',
    );
    if (!instagramDelivery || instagramDelivery.status !== 'queued') {
      throw new Error(
        'Instagram delivery was not queued: ' + (instagramDelivery?.status ?? 'missing'),
      );
    }
    const vkDelivery = (distribution.deliveries as DeliverySummary[]).find(
      (delivery) => delivery.provider === 'vk',
    );
    if (vkDelivery && vkDelivery.status !== 'needs_reauth') {
      throw new Error('Safety check: VK delivery unexpectedly entered ' + vkDelivery.status);
    }

    renderProgress(30, 'Starting Meta media processing');
    await publication.processDelivery(instagramDelivery.id, (event) => {
      renderProgress(publicationProgressPercent(event), publicationProgressLabel(event));
    });

    const deadline = Date.now() + 240_000;
    let delivery = (await publication.getDelivery(instagramDelivery.id)) as DeliverySummary;
    while (
      !['published', 'failed', 'needs_reauth', 'unknown', 'cancelled'].includes(delivery.status)
    ) {
      if (Date.now() >= deadline) {
        throw new Error(
          'Instagram publish is still processing. Distribution ID: ' + distribution.id,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      delivery = (await publication.getDelivery(instagramDelivery.id)) as DeliverySummary;
    }

    if (delivery.status !== 'published') {
      throw new Error(
        'Instagram test delivery ended with status ' +
          delivery.status +
          (delivery.lastError ? ': ' + delivery.lastError : '') +
          '. Distribution ID: ' +
          distribution.id,
      );
    }

    renderProgress(100, 'Instagram carousel published');
    finishProgress();
    console.log('SUCCESS: Instagram test carousel published.');
    console.log('Permalink: ' + (delivery.permalink ?? 'not returned by Meta'));
    console.log('Post ID: ' + (delivery.externalPostId ?? 'not returned'));
    console.log('Distribution ID: ' + distribution.id);
    console.log('The test post is public. Delete it manually from Instagram when finished.');
  } catch (error) {
    finishProgress();
    if (contentId && !distributionCreated) {
      for (const assetId of uploadedAssetIds) {
        if (mediaService) await mediaService.removeSlide(assetId).catch(() => undefined);
      }
      await pool
        .query('DELETE FROM content_items WHERE id = $1', [contentId])
        .catch(() => undefined);
    }
    throw new Error(safeErrorMessage(error));
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error('Instagram smoke test failed: ' + safeErrorMessage(error));
  process.exitCode = 1;
});
