import type { ConfigService } from '@nestjs/config';
import { TextModelsService } from './text-models.service';

function config(values: Record<string, string>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

describe('TextModelsService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('only returns OpenRouter models explicitly marked free with zero prompt and completion pricing', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          { id: 'vendor/free:free', name: 'Free model', pricing: { prompt: '0', completion: '0' } },
          { id: 'vendor/paid:free', name: 'Paid alias', pricing: { prompt: '0.01', completion: '0' } },
          { id: 'vendor/unknown:free', name: 'Unknown price', pricing: { prompt: null, completion: '0' } },
          { id: 'vendor/paid', name: 'Paid model', pricing: { prompt: '0', completion: '0' } },
        ],
      }),
    } as Response);
    const page = await new TextModelsService(config({})).list('openrouter');
    expect(page.models).toEqual([{ id: 'vendor/free:free', name: 'Free model' }]);
    expect(page.nextPage).toBeNull();
  });

  it('searches all public Replicate models instead of filtering only the current page', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [
          { owner: 'openai', name: 'gpt-oss-20b' },
          { owner: 'openai', name: 'gpt-oss-120b' },
        ],
      }),
    } as Response);

    const page = await new TextModelsService(config({ REPLICATE_API_TOKEN: 'test-token' }))
      .list('replicate', undefined, 'gpt-oss');

    expect(page.models.map((model) => model.id)).toEqual([
      'openai/gpt-oss-20b',
      'openai/gpt-oss-120b',
    ]);
    expect(page.nextPage).toBeNull();
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'https://api.replicate.com/v1/search?query=gpt-oss&limit=50',
    );
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual(expect.objectContaining({
      Authorization: 'Bearer test-token',
    }));
  });

  it('returns the first Replicate page immediately with its continuation URL', async () => {
    const fetchMock = jest.spyOn(global, 'fetch')
      .mockResolvedValue({
        ok: true,
        json: async () => ({
          results: [{ owner: 'first-owner', name: 'first-model' }],
          next: 'https://api.replicate.com/v1/models?cursor=next-page-cursor',
        }),
      } as Response);

    const page = await new TextModelsService(config({ REPLICATE_API_TOKEN: 'test-token' }))
      .list('replicate');

    expect(page.models.map((model) => model.id)).toEqual(['first-owner/first-model']);
    expect(page.nextPage).toBe('https://api.replicate.com/v1/models?cursor=next-page-cursor');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual(expect.objectContaining({
      Authorization: 'Bearer test-token',
    }));
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://api.replicate.com/v1/models');
  });
});
