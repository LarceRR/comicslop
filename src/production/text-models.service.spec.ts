import type { ConfigService } from '@nestjs/config';
import { TextModelsService } from './text-models.service';

function config(values: Record<string, string>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

describe('TextModelsService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('searches OpenRouter on the server and only returns free text models', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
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

    const page = await new TextModelsService(config({})).list('openrouter', 'gpt');

    expect(page.models).toEqual([{ id: 'vendor/free:free', name: 'Free model' }]);
    expect(page.nextPage).toBeNull();
    const requestedUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestedUrl.origin + requestedUrl.pathname).toBe('https://openrouter.ai/api/v1/models');
    expect(requestedUrl.searchParams.get('q')).toBe('gpt');
    expect(requestedUrl.searchParams.get('limit')).toBe('1000');
    expect(requestedUrl.searchParams.get('output_modalities')).toBe('text');
  });

  it('searches all public Replicate models instead of filtering only the current page', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        query: 'gpt-oss',
        models: [
          {
            model: { owner: 'openai', name: 'gpt-oss-20b' },
            metadata: { score: 0.99, tags: ['language-model'] },
          },
          {
            model: { owner: 'openai', name: 'gpt-oss-120b' },
            metadata: { score: 0.98, tags: ['language-model'] },
          },
        ],
      }),
    } as Response);

    const page = await new TextModelsService(config({ REPLICATE_API_TOKEN: 'test-token' }))
      .list('replicate', 'gpt-oss');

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

  it('accepts the older flat Replicate search response while the API rolls forward', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [{ owner: 'openai', name: 'gpt-oss-20b' }],
      }),
    } as Response);

    const page = await new TextModelsService(config({ REPLICATE_API_TOKEN: 'test-token' }))
      .list('replicate', 'gpt-oss');

    expect(page.models).toEqual([{ id: 'openai/gpt-oss-20b', name: 'openai/gpt-oss-20b' }]);
  });

  it('does not present a partial Replicate page as the complete catalogue', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    const page = await new TextModelsService(config({ REPLICATE_API_TOKEN: 'test-token' }))
      .list('replicate');

    expect(page).toEqual({ models: [], nextPage: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
