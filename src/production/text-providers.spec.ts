import Replicate from 'replicate';
import type { ConfigService } from '@nestjs/config';
import {
  ReplicateImageGenerationProvider,
  ReplicateTextGenerationProvider,
} from './text-providers';
import type { ComicStory } from './production.types';

jest.mock('replicate', () => ({ __esModule: true, default: jest.fn() }));

const replicateConstructor = Replicate as unknown as jest.MockedClass<typeof Replicate>;
const run = jest.fn();
const database = () => ({ query: jest.fn().mockResolvedValue({ rows: [] }) });

function config(values: Record<string, string>): ConfigService {
  return {
    get: (key: string, fallback?: string) => values[key] ?? fallback,
  } as unknown as ConfigService;
}

describe('Replicate generation providers', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    run.mockReset();
    replicateConstructor.mockImplementation(() => ({ run }) as unknown as Replicate);
  });

  it('uses the configured text model and parses its array output', async () => {
    run.mockResolvedValue(['{"diagnostics":[]}']);
    const provider = new ReplicateTextGenerationProvider(
      config({
        REPLICATE_API_TOKEN: 'test-token',
        REPLICATE_TEXT_MODEL: 'ibm-granite/granite-3.1-8b-instruct',
      }),
      database() as never,
    );
    await expect(provider.critiqueStory({} as ComicStory)).resolves.toEqual([]);
    expect(replicateConstructor).toHaveBeenCalledWith({ auth: 'test-token' });
    expect(run).toHaveBeenCalledWith(
      'ibm-granite/granite-3.1-8b-instruct',
      expect.objectContaining({
        input: expect.objectContaining({
          prompt: expect.stringContaining('USER:\n{}'),
          max_tokens: 2048,
        }),
      }),
    );
  });

  it('fails clearly when the Replicate token is missing', async () => {
    const provider = new ReplicateTextGenerationProvider(config({}), database() as never);
    await expect(provider.critiqueStory({} as ComicStory)).rejects.toThrow(
      'REPLICATE_API_TOKEN is required',
    );
    expect(replicateConstructor).not.toHaveBeenCalled();
  });

  it('requests exactly one Kling image at 2K and downloads the returned file', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=',
      'base64',
    );
    const pngBuffer = png.buffer.slice(
      png.byteOffset,
      png.byteOffset + png.byteLength,
    ) as ArrayBuffer;
    run.mockResolvedValue([{ blob: async () => new Blob([pngBuffer], { type: 'image/png' }) }]);
    const provider = new ReplicateImageGenerationProvider(
      config({
        REPLICATE_API_TOKEN: 'test-token',
        REPLICATE_IMAGE_MODEL: 'kwaivgi/kling-v4-image',
        REPLICATE_IMAGE_RESOLUTION: '2k',
        REPLICATE_IMAGE_ASPECT_RATIO: 'auto',
      }),
      database() as never,
    );
    const result = await provider.generateImage('A test comic panel');
    expect(result.mimeType).toBe('image/png');
    expect(result.bytes).toEqual(png);
    expect(run).toHaveBeenCalledWith(
      'kwaivgi/kling-v4-image',
      expect.objectContaining({
        input: {
          prompt: 'A test comic panel',
          result_type: 'single',
          num_images: 1,
          resolution: '2k',
          aspect_ratio: 'auto',
        },
      }),
    );
  });
});
