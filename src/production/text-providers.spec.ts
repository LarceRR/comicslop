import Replicate from 'replicate';
import sharp from 'sharp';
import type { ConfigService } from '@nestjs/config';
import { ReplicateImageGenerationProvider, ReplicateTextGenerationProvider } from './text-providers';

jest.mock('replicate', () => ({ __esModule: true, default: jest.fn() }));

const replicateConstructor = Replicate as unknown as jest.MockedClass<typeof Replicate>;
const run = jest.fn();
const database = () => ({ query: jest.fn().mockResolvedValue({ rows: [] }) });

function config(values: Record<string, string>): ConfigService {
  return { get: (key: string, fallback?: string) => values[key] ?? fallback } as unknown as ConfigService;
}

describe('Replicate generation providers', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    run.mockReset();
    replicateConstructor.mockImplementation(() => ({ run } as unknown as Replicate));
  });

  it('uses the configured text model and parses a social idea JSON object', async () => {
    run.mockResolvedValue(['{"topic":"A difficult everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}']);
    const provider = new ReplicateTextGenerationProvider(config({
      REPLICATE_API_TOKEN: 'test-token',
      REPLICATE_TEXT_MODEL: 'ibm-granite/granite-3.1-8b-instruct',
    }), database() as never);
    const idea = await provider.generateIdea('Create a social comic');
    expect(idea.topic).toBe('A difficult everyday choice');
    expect(replicateConstructor).toHaveBeenCalledWith({ auth: 'test-token' });
    expect(run).toHaveBeenCalledWith('ibm-granite/granite-3.1-8b-instruct', expect.objectContaining({
      input: expect.objectContaining({ prompt: expect.stringContaining('USER:\nCreative brief:'), max_tokens: 1800 }),
    }));
  });

  it('fails clearly when the Replicate token is missing', async () => {
    const provider = new ReplicateTextGenerationProvider(config({}), database() as never);
    await expect(provider.generateIdea('Create a social comic')).rejects.toThrow('REPLICATE_API_TOKEN is required');
    expect(replicateConstructor).not.toHaveBeenCalled();
  });

  it('requests one Kling image at 2K in 9:16, then downsizes to 1024×1792', async () => {
    const png = await sharp({ create: { width: 16, height: 9, channels: 3, background: { r: 245, g: 220, b: 180 } } }).png().toBuffer();
    const pngBuffer = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer;
    run.mockResolvedValue([{ blob: async () => new Blob([pngBuffer], { type: 'image/png' }) }]);
    const provider = new ReplicateImageGenerationProvider(config({
      REPLICATE_API_TOKEN: 'test-token',
      REPLICATE_IMAGE_MODEL: 'kwaivgi/kling-v4-image',
    }), database() as never);
    const result = await provider.generateImage('A test two-panel comic slide');
    const metadata = await sharp(result.bytes).metadata();
    expect(result.mimeType).toBe('image/png');
    expect(metadata.width).toBe(1008);
    expect(metadata.height).toBe(1792);
    expect(run).toHaveBeenCalledWith('kwaivgi/kling-v4-image', expect.objectContaining({
      input: { prompt: 'A test two-panel comic slide', result_type: 'single', num_images: 1, resolution: '2k', aspect_ratio: '9:16' },
    }));
  });
});
