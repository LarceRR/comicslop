import {
  InstagramPublicationAdapter,
  MockInstagramPublicationAdapter,
  VkPublicationAdapter,
} from './platform-adapters';
import type { PublicationProgressEvent, PublicationRequest } from './publication.types';

function response(
  payload: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });
}

function request(mediaCount = 1): PublicationRequest {
  return {
    deliveryId: 'delivery-1',
    distributionId: 'distribution-1',
    contentItemId: 'content-1',
    idempotencyKey: 'comicslop:distribution-1:vk',
    title: 'A short comic',
    caption: 'An original comic post',
    media: Array.from({ length: mediaCount }, (_, index) => ({
      id: 'asset-' + String(index + 1),
      position: index,
      mimeType: 'image/jpeg',
      width: 1080,
      height: 1080,
      byteSize: 64,
      publicUrl: 'https://media.example.test/slide-' + String(index + 1) + '.jpg',
      bytes: Buffer.from('fixture-image-' + String(index + 1)),
    })),
  };
}

describe('platform publication adapters', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('uploads ordered slides and sends one VK community post with a stable GUID', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock
      .mockResolvedValueOnce(
        response({ response: { upload_url: 'https://upload.vk.test/photos' } }),
      )
      .mockResolvedValueOnce(response({ server: 7, photo: 'uploaded-photo', hash: 'upload-hash' }))
      .mockResolvedValueOnce(
        response({ response: [{ id: 501, owner_id: -1234, access_key: 'secret-key' }] }),
      )
      .mockResolvedValueOnce(response({ response: { post_id: 902 } }));

    const adapter = new VkPublicationAdapter({
      get: (key: string) => (key === 'VK_API_VERSION' ? '5.199' : undefined),
    } as never);
    const result = await adapter.publish(request(), {
      accessToken: 'owner-user-token',
      externalId: '1234',
    });

    expect(result.externalPostId).toBe('902');
    expect(result.permalink).toBe('https://vk.com/wall-1234_902');
    expect(fetchMock).toHaveBeenCalledTimes(4);

    const wallCall = fetchMock.mock.calls[3];
    if (!wallCall) throw new Error('Expected the final VK wall.post request');
    expect(String(wallCall[0])).toContain('/method/wall.post');
    const wallBody = wallCall[1]?.body as URLSearchParams;
    expect(wallBody.get('owner_id')).toBe('-1234');
    expect(wallBody.get('from_group')).toBe('1');
    expect(wallBody.get('guid')).toBe('comicslop:distribution-1:vk');
    expect(wallBody.get('attachments')).toBe('photo-1234_501_secret-key');
  });

  it('preserves provider Retry-After metadata for rate-limited VK requests', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock.mockResolvedValueOnce(
      response({ error: { error_code: 6, error_msg: 'Too many requests' } }, 429, {
        'Retry-After': '3',
      }),
    );
    const adapter = new VkPublicationAdapter({ get: () => '5.199' } as never);
    await expect(
      adapter.publish(request(), { accessToken: 'owner-user-token', externalId: '1234' }),
    ).rejects.toMatchObject({ kind: 'retryable', retryAfterSeconds: 3 });
  });

  it('marks a VK wall timeout as ambiguous instead of retryable', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock
      .mockResolvedValueOnce(
        response({ response: { upload_url: 'https://upload.vk.test/photos' } }),
      )
      .mockResolvedValueOnce(response({ server: 7, photo: 'uploaded-photo', hash: 'upload-hash' }))
      .mockResolvedValueOnce(response({ response: [{ id: 501, owner_id: -1234 }] }))
      .mockRejectedValueOnce(new Error('socket closed after request submission'));

    const adapter = new VkPublicationAdapter({
      get: () => '5.199',
    } as never);

    await expect(
      adapter.publish(request(), {
        accessToken: 'owner-user-token',
        externalId: '1234',
      }),
    ).rejects.toMatchObject({ kind: 'ambiguous', providerCode: 'wall_post_timeout' });
  });

  it('validates Instagram public media URLs and supported aspect ratios', () => {
    const adapter = new InstagramPublicationAdapter({
      get: () => 'v27.0',
    } as never);
    const invalid = request();
    invalid.media[0] = {
      ...invalid.media[0]!,
      publicUrl: 'http://localhost/private.jpg',
      width: 3000,
      height: 500,
    };
    invalid.media[0] = { ...invalid.media[0]!, mimeType: 'image/png' };
    const errors = adapter.validate(invalid);
    expect(errors.some((item) => item.includes('HTTPS'))).toBe(true);
    expect(errors.some((item) => item.includes('format'))).toBe(true);
    expect(errors.some((item) => item.includes('aspect ratio'))).toBe(true);
  });

  it('publishes against the account ID supplied by the owner OAuth connection', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock
      .mockResolvedValueOnce(response({ id: 'container-1' }))
      .mockResolvedValueOnce(response({ status_code: 'FINISHED', status: 'Finished' }))
      .mockResolvedValueOnce(
        response({ id: 'instagram-post-1', permalink: 'https://instagram.test/p/post-1' }),
      );

    jest.useFakeTimers();

    const adapter = new InstagramPublicationAdapter({
      get: (key: string) => (key === 'META_GRAPH_API_VERSION' ? 'v27.0' : undefined),
    } as never);
    const pending = adapter.publish(request(), {
      accessToken: 'instagram-owner-token',
      externalId: '17841400000000000',
    });
    await jest.advanceTimersByTimeAsync(3_000);
    const result = await pending;

    expect(result.externalPostId).toBe('instagram-post-1');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      'https://graph.facebook.com/v27.0/17841400000000000/media',
    );
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain(
      'https://graph.facebook.com/v27.0/17841400000000000/media_publish',
    );
  });

  it('reports real Meta container states and confirmed completion progress for carousel publishing', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock
      .mockResolvedValueOnce(response({ id: 'child-1' }))
      .mockResolvedValueOnce(
        response({ status_code: 'IN_PROGRESS', status: 'Processing first slide' }),
      )
      .mockResolvedValueOnce(response({ status_code: 'FINISHED', status: 'First slide is ready' }))
      .mockResolvedValueOnce(response({ id: 'child-2' }))
      .mockResolvedValueOnce(response({ status_code: 'FINISHED', status: 'Second slide is ready' }))
      .mockResolvedValueOnce(response({ id: 'carousel-1' }))
      .mockResolvedValueOnce(response({ status_code: 'FINISHED', status: 'Carousel is ready' }))
      .mockResolvedValueOnce(response({ id: 'instagram-post-progress' }));

    jest.useFakeTimers();

    const events: PublicationProgressEvent[] = [];
    const adapter = new InstagramPublicationAdapter({
      get: (key: string) => (key === 'META_GRAPH_API_VERSION' ? 'v27.0' : undefined),
    } as never);
    const pending = adapter.publish(
      request(2),
      { accessToken: 'instagram-owner-token', externalId: '17841400000000000' },
      (event) => events.push(event),
    );
    await jest.advanceTimersByTimeAsync(12_000);
    const result = await pending;

    expect(result.externalPostId).toBe('instagram-post-progress');
    expect(
      events.some(
        (event) =>
          event.phase === 'processing' &&
          event.item === 'slide' &&
          event.index === 1 &&
          event.status === 'IN_PROGRESS',
      ),
    ).toBe(true);
    expect(
      events
        .filter((event) => event.phase === 'container_ready')
        .map((event) => event.completedContainers),
    ).toEqual([1, 2, 3]);
    expect(
      events.some(
        (event) =>
          event.phase === 'processing' && event.item === 'carousel' && event.status === 'FINISHED',
      ),
    ).toBe(true);
    expect(events.at(-2)?.phase).toBe('publishing');
    expect(events.at(-1)?.phase).toBe('published');
  });

  it('marks an Instagram media_publish transport timeout as ambiguous', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock
      .mockResolvedValueOnce(response({ id: 'container-timeout' }))
      .mockResolvedValueOnce(response({ status_code: 'FINISHED', status: 'Finished' }))
      .mockRejectedValueOnce(new Error('socket closed after publish submission'));
    jest.useFakeTimers();
    const adapter = new InstagramPublicationAdapter({ get: () => 'v27.0' } as never);
    const pending = adapter.publish(request(), {
      accessToken: 'instagram-owner-token',
      externalId: '17841400000000000',
    });
    const rejection = expect(pending).rejects.toMatchObject({
      kind: 'ambiguous',
      providerCode: 'transport',
    });
    await jest.advanceTimersByTimeAsync(3_000);
    await rejection;
  });

  it('marks a malformed successful Instagram publish response as ambiguous', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock
      .mockResolvedValueOnce(response({ id: 'container-invalid' }))
      .mockResolvedValueOnce(response({ status_code: 'FINISHED', status: 'Finished' }))
      .mockResolvedValueOnce(new Response('not-json', { status: 200 }));
    jest.useFakeTimers();
    const adapter = new InstagramPublicationAdapter({ get: () => 'v27.0' } as never);
    const pending = adapter.publish(request(), {
      accessToken: 'instagram-owner-token',
      externalId: '17841400000000000',
    });
    const rejection = expect(pending).rejects.toMatchObject({
      kind: 'ambiguous',
      providerCode: 'invalid_response',
    });
    await jest.advanceTimersByTimeAsync(3_000);
    await rejection;
  });

  it('keeps mock Instagram publishing independent from network access', async () => {
    const adapter = new MockInstagramPublicationAdapter();
    const result = await adapter.publish(request());
    expect(result.externalPostId).toBe('mock-instagram-delivery-1');
  });
});
