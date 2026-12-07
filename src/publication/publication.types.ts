export type PublicationProvider = 'vk' | 'instagram';
export type DeliveryStatus =
  | 'ready'
  | 'scheduled'
  | 'queued'
  | 'publishing'
  | 'published'
  | 'failed'
  | 'needs_reauth'
  | 'unknown'
  | 'cancelled';

export interface PublicationMedia {
  id: string;
  position: number;
  mimeType: string;
  width: number;
  height: number;
  byteSize: number;
  publicUrl: string;
  bytes?: Buffer;
}

export interface PublicationRequest {
  deliveryId: string;
  distributionId: string;
  contentItemId: string;
  idempotencyKey: string;
  title: string;
  caption: string;
  media: PublicationMedia[];
}

export interface PublicationResult {
  externalPostId: string;
  permalink: string | null;
  publishedAt: string;
  metadata: Record<string, unknown>;
}

export interface PlatformCapabilities {
  imageMimeTypes: string[];
  maximumImages: number;
  minimumImages: number;
  supportsCarousel: boolean;
  requiresPublicMediaUrls: boolean;
}

export interface PlatformCredentials {
  accessToken: string;
  externalId?: string;
}

export interface PlatformPublicationAdapter {
  readonly provider: PublicationProvider;
  readonly capabilities: PlatformCapabilities;
  validate(request: PublicationRequest): string[];
  publish(request: PublicationRequest, credentials?: PlatformCredentials): Promise<PublicationResult>;
}

export type PublicationFailureKind = 'retryable' | 'permanent' | 'needs_reauth' | 'ambiguous';

export class PublicationAdapterError extends Error {
  constructor(
    message: string,
    readonly kind: PublicationFailureKind,
    readonly providerCode?: string,
    readonly retryAfterSeconds?: number,
    readonly metadata: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'PublicationAdapterError';
  }
}
