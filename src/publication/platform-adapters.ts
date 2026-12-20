import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  PlatformCapabilities,
  PlatformPublicationAdapter,
  PublicationRequest,
  PublicationResult,
  PlatformCredentials,
  PublicationProgressCallback,
  PublicationProgressEvent,
} from './publication.types';
import { PublicationAdapterError, type PublicationProvider } from './publication.types';

interface VkApiError {
  error_code?: number;
  error_msg?: string;
}
interface VkResponse<T> {
  response?: T;
  error?: VkApiError;
}
interface VkUploadServer {
  upload_url?: string;
}
interface VkUploadedPhoto {
  server?: number;
  photo?: string;
  hash?: string;
}
interface VkSavedPhoto {
  id?: number;
  owner_id?: number;
  access_key?: string;
}
interface VkWallPost {
  post_id?: number;
}
interface InstagramApiError {
  message?: string;
  type?: string;
  code?: number;
  error_subcode?: number;
}
interface InstagramApiResponse {
  id?: string;
  username?: string;
  user_id?: string | number;
  status_code?: string;
  status?: string;
  permalink?: string;
  error?: InstagramApiError;
}

function safeProviderMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
      .replace(/access_token=[^&\s]+/gi, 'access_token=[REDACTED]')
      .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
      .slice(0, 500);
  }
  return 'Provider request failed';
}

function parseRetryAfter(response: Response): number | undefined {
  const value = response.headers.get('retry-after');
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return undefined;
  return Math.max(0, Math.ceil((timestamp - Date.now()) / 1000));
}

function classifyHttpFailure(
  status: number,
  message: string,
  retryAfterSeconds?: number,
): PublicationAdapterError {
  if (status === 401 || status === 403) {
    return new PublicationAdapterError(message, 'needs_reauth', String(status));
  }
  if (status === 408 || status === 425 || status === 429 || status >= 500) {
    return new PublicationAdapterError(message, 'retryable', String(status), retryAfterSeconds);
  }
  return new PublicationAdapterError(message, 'permanent', String(status));
}

async function parseVkResponse<T>(response: Response): Promise<T> {
  let payload: VkResponse<T>;
  try {
    payload = (await response.json()) as VkResponse<T>;
  } catch {
    throw classifyHttpFailure(
      response.status || 502,
      'VK returned an invalid response',
      parseRetryAfter(response),
    );
  }
  if (!response.ok)
    throw classifyHttpFailure(
      response.status,
      'VK HTTP ' + String(response.status),
      parseRetryAfter(response),
    );
  if (payload.error) {
    const code = payload.error.error_code ?? 0;
    const message = payload.error.error_msg ?? 'VK API error';
    if (code === 5 || code === 27 || code === 28 || code === 7) {
      throw new PublicationAdapterError(message, 'needs_reauth', String(code));
    }
    if (code === 6 || code === 9 || code === 10 || code === 1) {
      throw new PublicationAdapterError(message, 'retryable', String(code));
    }
    throw new PublicationAdapterError(message, 'permanent', String(code));
  }
  if (payload.response === undefined || payload.response === null) {
    throw new PublicationAdapterError('VK response did not contain a result', 'retryable');
  }
  return payload.response;
}

@Injectable()
export class MockVkPublicationAdapter implements PlatformPublicationAdapter {
  readonly provider: PublicationProvider = 'vk';
  readonly capabilities: PlatformCapabilities = {
    imageMimeTypes: ['image/png', 'image/jpeg'],
    minimumImages: 1,
    maximumImages: 50,
    supportsCarousel: false,
    requiresPublicMediaUrls: false,
  };

  validate(request: PublicationRequest): string[] {
    return request.media.length < 1 ? ['VK post requires at least one image'] : [];
  }

  async publish(request: PublicationRequest): Promise<PublicationResult> {
    return {
      externalPostId: 'mock-vk-' + request.deliveryId,
      permalink: 'https://vk.example.test/wall/mock-' + request.deliveryId,
      publishedAt: new Date().toISOString(),
      metadata: { provider: 'mock', imageCount: request.media.length },
    };
  }
}

@Injectable()
export class MockInstagramPublicationAdapter implements PlatformPublicationAdapter {
  readonly provider: PublicationProvider = 'instagram';
  readonly capabilities: PlatformCapabilities = {
    imageMimeTypes: ['image/jpeg'],
    minimumImages: 1,
    maximumImages: 10,
    supportsCarousel: true,
    requiresPublicMediaUrls: false,
  };

  validate(request: PublicationRequest): string[] {
    if (request.media.length < 1) return ['Instagram post requires at least one image'];
    if (request.media.length > 10) return ['Instagram carousel is limited to 10 images'];
    return [];
  }

  async publish(request: PublicationRequest): Promise<PublicationResult> {
    return {
      externalPostId: 'mock-instagram-' + request.deliveryId,
      permalink: 'https://instagram.example.test/p/mock-' + request.deliveryId,
      publishedAt: new Date().toISOString(),
      metadata: { provider: 'mock', imageCount: request.media.length },
    };
  }
}

@Injectable()
export class VkPublicationAdapter implements PlatformPublicationAdapter {
  readonly provider: PublicationProvider = 'vk';
  readonly capabilities: PlatformCapabilities = {
    imageMimeTypes: ['image/png', 'image/jpeg'],
    minimumImages: 1,
    maximumImages: 50,
    supportsCarousel: false,
    requiresPublicMediaUrls: false,
  };

  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  validate(request: PublicationRequest): string[] {
    const issues: string[] = [];
    if (!request.media.length) issues.push('VK post requires at least one image');
    if (request.media.length > this.capabilities.maximumImages) {
      issues.push('VK post exceeds configured photo attachment capacity');
    }
    for (const image of request.media) {
      if (!this.capabilities.imageMimeTypes.includes(image.mimeType)) {
        issues.push('Unsupported VK image format at slide ' + String(image.position + 1));
      }
      if (!image.bytes?.length)
        issues.push('VK image bytes are missing at slide ' + String(image.position + 1));
    }
    return issues;
  }

  async publish(
    request: PublicationRequest,
    credentials?: PlatformCredentials,
  ): Promise<PublicationResult> {
    const accessToken = credentials?.accessToken;
    if (!accessToken)
      throw new PublicationAdapterError('VK access token is unavailable', 'needs_reauth');
    const groupId = credentials.externalId ?? this.config.get<string>('VK_GROUP_ID');
    if (!groupId || !/^\d+$/.test(groupId)) {
      throw new PublicationAdapterError('VK_GROUP_ID must be a numeric community ID', 'permanent');
    }
    const version = this.config.get<string>('VK_API_VERSION', '5.199');
    const attachments: string[] = [];

    for (const media of request.media.slice().sort((a, b) => a.position - b.position)) {
      const uploadServer = await this.callVk<VkUploadServer>(
        'photos.getWallUploadServer',
        { group_id: groupId, v: version },
        accessToken,
      );
      if (!uploadServer.upload_url) {
        throw new PublicationAdapterError('VK did not return a photo upload URL', 'retryable');
      }
      if (!media.bytes) {
        throw new PublicationAdapterError(
          'VK source image is not available in memory',
          'permanent',
        );
      }

      let uploadResponse: Response;
      try {
        const form = new FormData();
        form.append(
          'photo',
          new Blob([media.bytes as unknown as BlobPart], { type: media.mimeType }),
          'comic-slide-' +
            String(media.position + 1) +
            (media.mimeType === 'image/png' ? '.png' : '.jpg'),
        );
        uploadResponse = await fetch(uploadServer.upload_url, {
          method: 'POST',
          body: form,
          signal: AbortSignal.timeout(90_000),
        });
      } catch (error) {
        throw new PublicationAdapterError(safeProviderMessage(error), 'retryable', 'transport');
      }
      if (!uploadResponse.ok) {
        throw classifyHttpFailure(uploadResponse.status, 'VK photo upload failed');
      }
      let uploaded: VkUploadedPhoto;
      try {
        uploaded = (await uploadResponse.json()) as VkUploadedPhoto;
      } catch {
        throw new PublicationAdapterError('VK photo upload returned invalid JSON', 'retryable');
      }
      if (!uploaded.photo || uploaded.server === undefined || !uploaded.hash) {
        throw new PublicationAdapterError('VK photo upload response is incomplete', 'retryable');
      }

      const saved = await this.callVk<VkSavedPhoto[]>(
        'photos.saveWallPhoto',
        {
          group_id: groupId,
          photo: uploaded.photo,
          server: String(uploaded.server),
          hash: uploaded.hash,
          v: version,
        },
        accessToken,
      );
      const photo = saved[0];
      if (!photo?.id || !photo.owner_id) {
        throw new PublicationAdapterError(
          'VK did not return the saved photo identifier',
          'retryable',
        );
      }
      attachments.push(
        'photo' +
          String(photo.owner_id) +
          '_' +
          String(photo.id) +
          (photo.access_key ? '_' + photo.access_key : ''),
      );
    }

    const form = new URLSearchParams({
      owner_id: '-' + groupId,
      from_group: '1',
      message: request.caption || request.title,
      attachments: attachments.join(','),
      guid: request.idempotencyKey,
      v: version,
      access_token: accessToken,
    });
    let response: Response;
    try {
      response = await fetch('https://api.vk.com/method/wall.post', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new PublicationAdapterError(
        safeProviderMessage(error),
        'ambiguous',
        'wall_post_timeout',
        undefined,
        {
          guid: request.idempotencyKey,
        },
      );
    }
    let result: VkWallPost;
    try {
      result = await parseVkResponse<VkWallPost>(response);
    } catch (error) {
      if (
        error instanceof PublicationAdapterError &&
        error.kind === 'retryable' &&
        Number(error.providerCode) >= 500
      ) {
        throw new PublicationAdapterError(
          error.message,
          'ambiguous',
          'wall_post_http_5xx',
          undefined,
          { guid: request.idempotencyKey },
        );
      }
      throw error;
    }
    if (!result.post_id) {
      throw new PublicationAdapterError(
        'VK wall.post did not return post_id',
        'ambiguous',
        'missing_post_id',
        undefined,
        {
          guid: request.idempotencyKey,
        },
      );
    }
    return {
      externalPostId: String(result.post_id),
      permalink: 'https://vk.com/wall-' + groupId + '_' + String(result.post_id),
      publishedAt: new Date().toISOString(),
      metadata: { groupId, attachmentCount: attachments.length, guid: request.idempotencyKey },
    };
  }

  private async callVk<T>(
    method: string,
    parameters: Record<string, string>,
    accessToken: string,
  ): Promise<T> {
    const body = new URLSearchParams({ ...parameters, access_token: accessToken });
    let response: Response;
    try {
      response = await fetch('https://api.vk.com/method/' + method, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new PublicationAdapterError(safeProviderMessage(error), 'retryable');
    }
    return parseVkResponse<T>(response);
  }
}

@Injectable()
export class InstagramPublicationAdapter implements PlatformPublicationAdapter {
  readonly provider: PublicationProvider = 'instagram';
  readonly capabilities: PlatformCapabilities = {
    imageMimeTypes: ['image/jpeg'],
    minimumImages: 1,
    maximumImages: 10,
    supportsCarousel: true,
    requiresPublicMediaUrls: true,
  };

  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  validate(request: PublicationRequest): string[] {
    const issues: string[] = [];
    if (!request.media.length) issues.push('Instagram post requires at least one image');
    if (request.media.length > this.capabilities.maximumImages) {
      issues.push('Instagram carousel exceeds the current configured limit of 10 images');
    }
    for (const image of request.media) {
      if (!this.capabilities.imageMimeTypes.includes(image.mimeType)) {
        issues.push('Unsupported Instagram image format at slide ' + String(image.position + 1));
      }
      if (!image.publicUrl || !image.publicUrl.startsWith('https://')) {
        issues.push('Instagram requires an externally accessible HTTPS URL for every slide');
      }
      const ratio = image.width / image.height;
      if (ratio < 0.8 || ratio > 1.91) {
        issues.push(
          'Instagram image aspect ratio is outside the supported 4:5–1.91:1 range at slide ' +
            String(image.position + 1),
        );
      }
    }
    return issues;
  }

  async publish(
    request: PublicationRequest,
    credentials?: PlatformCredentials,
    onProgress?: PublicationProgressCallback,
  ): Promise<PublicationResult> {
    const accessToken = credentials?.accessToken;
    if (!accessToken)
      throw new PublicationAdapterError('Instagram access token is unavailable', 'needs_reauth');
    const accountId = credentials.externalId;
    if (!accountId)
      throw new PublicationAdapterError('Connected Instagram account ID is missing', 'permanent');
    const baseUrl =
      'https://graph.facebook.com/' + this.config.get<string>('META_GRAPH_API_VERSION', 'v27.0');
    const orderedMedia = request.media.slice().sort((a, b) => a.position - b.position);
    const totalMedia = orderedMedia.length;
    const isCarousel = totalMedia > 1;
    const totalContainers = isCarousel ? totalMedia + 1 : 1;
    let completedContainers = 0;
    const report = (event: PublicationProgressEvent): void => {
      try {
        onProgress?.(event);
      } catch {
        // Progress reporting must never interrupt a provider publication.
      }
    };
    const reportProcessing = (
      item: 'slide' | 'carousel' | 'single',
      index: number,
      containerId: string,
    ) =>
      this.waitForContainer(baseUrl, containerId, accessToken, (status) => {
        report({
          phase: 'processing',
          item,
          index,
          totalMedia,
          completedContainers,
          totalContainers,
          status,
        });
      });

    if (totalMedia === 1) {
      const image = orderedMedia[0];
      if (!image) throw new PublicationAdapterError('Instagram media is missing', 'permanent');
      const container = await this.createContainer(baseUrl, accountId, accessToken, {
        image_url: image.publicUrl,
        caption: request.caption || request.title,
      });
      report({
        phase: 'container_created',
        item: 'single',
        index: 1,
        totalMedia,
        completedContainers,
        totalContainers,
      });
      await reportProcessing('single', 1, container);
      completedContainers += 1;
      report({
        phase: 'container_ready',
        item: 'single',
        index: 1,
        totalMedia,
        completedContainers,
        totalContainers,
        status: 'FINISHED',
      });
      report({
        phase: 'publishing',
        item: 'single',
        index: 1,
        totalMedia,
        completedContainers,
        totalContainers,
      });
      const published = await this.publishContainer(baseUrl, accountId, accessToken, container);
      report({
        phase: 'published',
        item: 'single',
        index: 1,
        totalMedia,
        completedContainers,
        totalContainers,
      });
      return {
        externalPostId: published.id,
        permalink: published.permalink ?? null,
        publishedAt: new Date().toISOString(),
        metadata: { containerId: container, mediaCount: 1 },
      };
    }

    const childIds: string[] = [];
    for (let index = 0; index < orderedMedia.length; index += 1) {
      const image = orderedMedia[index];
      if (!image)
        throw new PublicationAdapterError(
          'Instagram slide is missing at position ' + String(index + 1),
          'permanent',
        );
      const childId = await this.createContainer(baseUrl, accountId, accessToken, {
        image_url: image.publicUrl,
        is_carousel_item: 'true',
      });
      report({
        phase: 'container_created',
        item: 'slide',
        index: index + 1,
        totalMedia,
        completedContainers,
        totalContainers,
      });
      await reportProcessing('slide', index + 1, childId);
      completedContainers += 1;
      childIds.push(childId);
      report({
        phase: 'container_ready',
        item: 'slide',
        index: index + 1,
        totalMedia,
        completedContainers,
        totalContainers,
        status: 'FINISHED',
      });
    }

    const carouselId = await this.createContainer(baseUrl, accountId, accessToken, {
      media_type: 'CAROUSEL',
      children: childIds.join(','),
      caption: request.caption || request.title,
    });
    report({
      phase: 'container_created',
      item: 'carousel',
      index: 0,
      totalMedia,
      completedContainers,
      totalContainers,
    });
    await reportProcessing('carousel', 0, carouselId);
    completedContainers += 1;
    report({
      phase: 'container_ready',
      item: 'carousel',
      index: 0,
      totalMedia,
      completedContainers,
      totalContainers,
      status: 'FINISHED',
    });
    report({
      phase: 'publishing',
      item: 'carousel',
      index: 0,
      totalMedia,
      completedContainers,
      totalContainers,
    });
    const published = await this.publishContainer(baseUrl, accountId, accessToken, carouselId);
    report({
      phase: 'published',
      item: 'carousel',
      index: 0,
      totalMedia,
      completedContainers,
      totalContainers,
    });
    return {
      externalPostId: published.id,
      permalink: published.permalink ?? null,
      publishedAt: new Date().toISOString(),
      metadata: {
        containerId: carouselId,
        childContainerIds: childIds,
        mediaCount: childIds.length,
      },
    };
  }

  private async createContainer(
    baseUrl: string,
    accountId: string,
    accessToken: string,
    parameters: Record<string, string>,
  ): Promise<string> {
    const form = new URLSearchParams({ ...parameters, access_token: accessToken });
    const result = await this.instagramRequest<InstagramApiResponse>(
      baseUrl + '/' + encodeURIComponent(accountId) + '/media',
      'POST',
      form,
    );
    if (!result.id)
      throw new PublicationAdapterError('Instagram did not return a container ID', 'retryable');
    return result.id;
  }

  private async waitForContainer(
    baseUrl: string,
    containerId: string,
    accessToken: string,
    onStatus?: (status: string) => void,
  ): Promise<void> {
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      const url = new URL(baseUrl + '/' + encodeURIComponent(containerId));
      url.searchParams.set('fields', 'status_code,status');
      url.searchParams.set('access_token', accessToken);
      const result = await this.instagramRequest<InstagramApiResponse>(url.toString(), 'GET');
      const status = result.status_code ?? 'UNKNOWN';
      onStatus?.(status);
      if (status === 'FINISHED') return;
      if (status === 'ERROR' || status === 'EXPIRED') {
        throw new PublicationAdapterError(
          result.status ?? 'Instagram media container failed',
          'permanent',
          status,
        );
      }
    }
    throw new PublicationAdapterError(
      'Instagram media processing timed out before publish',
      'retryable',
    );
  }

  private async publishContainer(
    baseUrl: string,
    accountId: string,
    accessToken: string,
    containerId: string,
  ): Promise<{ id: string; permalink?: string }> {
    const form = new URLSearchParams({ creation_id: containerId, access_token: accessToken });
    let published: InstagramApiResponse;
    try {
      published = await this.instagramRequest<InstagramApiResponse>(
        baseUrl + '/' + encodeURIComponent(accountId) + '/media_publish',
        'POST',
        form,
      );
    } catch (error) {
      if (
        error instanceof PublicationAdapterError &&
        error.kind === 'retryable' &&
        (error.providerCode === 'transport' ||
          error.providerCode === 'invalid_response' ||
          Number(error.providerCode) >= 500)
      ) {
        throw new PublicationAdapterError(
          error.message,
          'ambiguous',
          error.providerCode ?? 'media_publish_uncertain',
          error.retryAfterSeconds,
          { containerId },
        );
      }
      throw error;
    }
    if (!published.id) {
      throw new PublicationAdapterError(
        'Instagram media_publish did not return a media ID',
        'ambiguous',
        'missing_media_id',
        undefined,
        {
          containerId,
        },
      );
    }
    return { id: published.id, permalink: published.permalink };
  }

  private async instagramRequest<T>(
    url: string,
    method: 'GET' | 'POST',
    form?: URLSearchParams,
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : undefined,
        body: form,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new PublicationAdapterError(safeProviderMessage(error), 'retryable', 'transport');
    }
    let payload: InstagramApiResponse;
    try {
      payload = (await response.json()) as InstagramApiResponse;
    } catch {
      const ambiguousResponse = response.ok || response.status >= 500;
      throw new PublicationAdapterError(
        'Instagram returned an invalid response',
        ambiguousResponse ? 'retryable' : 'permanent',
        ambiguousResponse ? 'invalid_response' : String(response.status),
      );
    }
    if (!response.ok || payload.error) {
      const error = payload.error;
      const code = error?.code;
      const message = error?.message ?? 'Instagram API request failed';
      if (code === 190 || response.status === 401 || response.status === 403) {
        throw new PublicationAdapterError(message, 'needs_reauth', String(code ?? response.status));
      }
      if (
        code === 4 ||
        code === 17 ||
        code === 32 ||
        code === 80002 ||
        response.status === 429 ||
        response.status >= 500
      ) {
        throw new PublicationAdapterError(
          message,
          'retryable',
          String(code ?? response.status),
          parseRetryAfter(response),
        );
      }
      throw new PublicationAdapterError(message, 'permanent', String(code ?? response.status));
    }
    return payload as T;
  }
}
