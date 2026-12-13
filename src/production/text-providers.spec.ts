import Replicate from 'replicate';
import sharp from 'sharp';
import type { ConfigService } from '@nestjs/config';
import { MultiProviderTextGenerationProvider, ReplicateImageGenerationProvider } from './text-providers';

jest.mock('replicate', () => ({ __esModule: true, default: jest.fn() }));

const replicateConstructor = Replicate as unknown as jest.MockedClass<typeof Replicate>;
const run = jest.fn();
const predictionCreate = jest.fn();
const modelGet = jest.fn();
const wait = jest.fn();
const database = () => ({ query: jest.fn().mockResolvedValue({ rows: [] }) });

const gptOssInputSchema = {
  components: {
    schemas: {
      Input: {
        type: 'object',
        properties: {
          prompt: { type: 'string' },
          max_tokens: { type: 'integer', minimum: 1, maximum: 2048 },
          temperature: { type: 'number', minimum: 0, maximum: 2 },
          top_p: { type: 'number', minimum: 0, maximum: 1 },
          presence_penalty: { type: 'number' },
          frequency_penalty: { type: 'number' },
        },
      },
    },
  },
};

function config(values: Record<string, string>): ConfigService {
  return { get: (key: string, fallback?: string) => values[key] ?? fallback } as unknown as ConfigService;
}

function replicateStreamResponse(events: Array<{ event: string; data: string }>): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(new TextEncoder().encode(`event: ${event.event}\ndata: ${event.data}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function openRouterStreamResponse(events: unknown[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
      }
      controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  return { ok: true, body } as Response;
}

describe('Replicate generation providers', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    run.mockReset();
    predictionCreate.mockReset();
    modelGet.mockReset();
    modelGet.mockResolvedValue({
      is_official: true,
      latest_version: { id: 'resolved-model-version', openapi_schema: gptOssInputSchema },
    });
    wait.mockReset();
    replicateConstructor.mockImplementation(() => ({
      run,
      fetch: globalThis.fetch,
      models: { get: modelGet },
      predictions: { create: predictionCreate },
      wait,
    } as unknown as Replicate));
  });

  it('streams Replicate text when the created prediction exposes an SSE URL', async () => {
    const rawResponse = '{"topic":"A difficult everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}';
    const firstChunk = rawResponse.slice(0, 48);
    const secondChunk = rawResponse.slice(48);
    const prediction = {
      id: 'prediction-streaming',
      status: 'processing',
      urls: { get: 'https://api.replicate.com/v1/predictions/prediction-streaming', stream: 'https://streaming.api.replicate.com/v1/predictions/prediction-streaming' },
    };
    predictionCreate.mockResolvedValue(prediction);
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(replicateStreamResponse([
      { event: 'output', data: firstChunk },
      { event: 'output', data: secondChunk },
      { event: 'done', data: '{"status":"succeeded"}' },
    ]));
    const provider = new MultiProviderTextGenerationProvider(config({
      REPLICATE_API_TOKEN: 'test-token',
      REPLICATE_TEXT_MODEL: 'openai/gpt-oss-20b',
    }), database() as never);
    const onRawResponse = jest.fn();
    const onRequest = jest.fn();

    try {
      const idea = await provider.generateIdea('Create a social comic', {
        generationRunId: 'run-id',
        stage: 'idea_generation',
        textProvider: 'replicate',
        textModel: 'openai/gpt-oss-20b',
        onRequest,
        onRawResponse,
      });

      expect(idea.topic).toBe('A difficult everyday choice');
      expect(onRawResponse).toHaveBeenNthCalledWith(1, firstChunk);
      expect(onRawResponse).toHaveBeenCalledWith(firstChunk + secondChunk);
      expect(onRawResponse).toHaveBeenLastCalledWith(rawResponse);
      expect(onRequest).toHaveBeenCalledWith(expect.objectContaining({
        model: 'openai/gpt-oss-20b',
        input: expect.objectContaining({
          prompt: expect.stringContaining('USER:\\nCreative brief:'),
          max_tokens: 1800,
          temperature: 0.55,
          top_p: 0.9,
        }),
      }));
      expect(modelGet).toHaveBeenCalledWith('openai', 'gpt-oss-20b', {
        signal: expect.any(AbortSignal),
      });
      expect(predictionCreate).toHaveBeenCalledWith(expect.objectContaining({
        model: 'openai/gpt-oss-20b',
        input: expect.objectContaining({
          prompt: expect.stringContaining('USER:\nCreative brief:'),
          max_tokens: 1800,
          temperature: 0.55,
          top_p: 0.9,
        }),
        signal: expect.any(AbortSignal),
      }));
      const sentInput = predictionCreate.mock.calls[0]?.[0]?.input as Record<string, unknown>;
      expect(sentInput).not.toHaveProperty('min_tokens');
      expect(sentInput).not.toHaveProperty('top_k');
      expect(fetchMock).toHaveBeenCalledWith(prediction.urls.stream, expect.objectContaining({
        headers: { Accept: 'text/event-stream' },
        signal: expect.any(AbortSignal),
      }));
      expect(fetchMock.mock.calls[0]?.[1]?.headers).not.toHaveProperty('Authorization');
      expect(wait).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
      expect(replicateConstructor).toHaveBeenCalledWith({ auth: 'test-token' });
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('rejects a Replicate stream whose done event reports a prediction error', async () => {
    const prediction = {
      id: 'prediction-stream-error',
      status: 'processing',
      urls: { get: 'https://api.replicate.com/v1/predictions/prediction-stream-error', stream: 'https://streaming.api.replicate.com/v1/predictions/prediction-stream-error' },
    };
    predictionCreate.mockResolvedValue(prediction);
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(replicateStreamResponse([
      { event: 'output', data: '{"partial":true}' },
      { event: 'error', data: '{"detail":"User not found."}' },
      { event: 'done', data: '{"reason":"error"}' },
    ]));
    const provider = new MultiProviderTextGenerationProvider(config({
      REPLICATE_API_TOKEN: 'test-token',
    }), database() as never);

    try {
      await expect(provider.generateIdea('Create a social comic', {
        generationRunId: 'run-id',
        stage: 'idea_generation',
        textProvider: 'replicate',
        textModel: 'openai/gpt-oss-20b',
      })).rejects.toThrow('Replicate output stream error: User not found.');
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('waits for the same Replicate prediction when a model does not expose a stream URL', async () => {
    const rawResponse = '{"topic":"A difficult everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}';
    const prediction = {
      id: 'prediction-no-stream',
      status: 'processing',
      urls: { get: 'https://api.replicate.com/v1/predictions/prediction-no-stream' },
    };
    predictionCreate.mockResolvedValue(prediction);
    wait.mockResolvedValue({ ...prediction, status: 'succeeded', output: [rawResponse] });
    const provider = new MultiProviderTextGenerationProvider(config({
      REPLICATE_API_TOKEN: 'test-token',
      REPLICATE_TEXT_MODEL: 'openai/gpt-oss-20b',
    }), database() as never);
    const onRawResponse = jest.fn();

    const idea = await provider.generateIdea('Create a social comic', {
      generationRunId: 'run-id',
      stage: 'idea_generation',
      textProvider: 'replicate',
      textModel: 'openai/gpt-oss-20b',
      onRawResponse,
    });

    expect(idea.topic).toBe('A difficult everyday choice');
    expect(wait).toHaveBeenCalledWith(prediction, { interval: 1000 });
    expect(predictionCreate).toHaveBeenCalledWith(expect.objectContaining({
      model: 'openai/gpt-oss-20b',
      input: expect.objectContaining({ prompt: expect.stringContaining('USER:\nCreative brief:') }),
    }));
    expect(predictionCreate).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(onRawResponse).toHaveBeenCalledWith(rawResponse);
  });

  it('resolves community models to a published version and only sends schema-supported inputs', async () => {
    const rawResponse = '{"topic":"A difficult everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}';
    const prediction = {
      id: 'community-model-prediction',
      status: 'processing',
      urls: { get: 'https://api.replicate.com/v1/predictions/community-model-prediction' },
    };
    modelGet.mockResolvedValue({
      is_official: false,
      latest_version: {
        id: 'community-model-version',
        openapi_schema: {
          components: {
            schemas: {
              Input: {
                properties: {
                  prompt: { type: 'string' },
                  max_new_tokens: { type: 'integer', minimum: 1, maximum: 4096 },
                  temperature: { type: 'number', minimum: 0, maximum: 1 },
                  top_k: { type: 'integer', minimum: 1, maximum: 100 },
                },
              },
            },
          },
        },
      },
    });
    predictionCreate.mockResolvedValue(prediction);
    wait.mockResolvedValue({ ...prediction, status: 'succeeded', output: [rawResponse] });
    const provider = new MultiProviderTextGenerationProvider(config({
      REPLICATE_API_TOKEN: 'test-token',
    }), database() as never);

    const idea = await provider.generateIdea('Create a social comic', {
      generationRunId: 'run-id',
      stage: 'idea_generation',
      textProvider: 'replicate',
      textModel: 'community/prompt-writer',
    });

    expect(idea.topic).toBe('A difficult everyday choice');
    expect(predictionCreate).toHaveBeenCalledWith(expect.objectContaining({
      version: 'community-model-version',
      input: expect.objectContaining({
        prompt: expect.stringContaining('USER:\\nCreative brief:'),
        max_new_tokens: 1800,
        temperature: 0.55,
        top_k: 50,
      }),
    }));
    expect(predictionCreate.mock.calls[0]?.[0]).not.toHaveProperty('model');
    expect(wait).toHaveBeenCalledWith(prediction, { interval: 1000 });
  });

  it('supports an explicitly selected community model version', async () => {
    const selectedVersion = 'a'.repeat(64);
    const prediction = {
      id: 'explicit-version-prediction',
      status: 'processing',
      urls: { get: 'https://api.replicate.com/v1/predictions/explicit-version-prediction' },
    };
    predictionCreate.mockResolvedValue(prediction);
    wait.mockResolvedValue({
      ...prediction,
      status: 'succeeded',
      output: ['{"topic":"Versioned model","audience":"Adults","emotionalTone":"Hopeful","hook":"A clear hook.","conflict":"A clear conflict.","coreMessage":"A clear message.","sharePotential":"A clear share potential."}'],
    });
    const provider = new MultiProviderTextGenerationProvider(config({
      REPLICATE_API_TOKEN: 'test-token',
    }), database() as never);

    const idea = await provider.generateIdea('Create a social comic', {
      generationRunId: 'run-id',
      stage: 'idea_generation',
      textProvider: 'replicate',
      textModel: `community/prompt-writer:${selectedVersion}`,
    });

    expect(idea.topic).toBe('Versioned model');
    expect(predictionCreate).toHaveBeenCalledWith(expect.objectContaining({
      version: selectedVersion,
      input: expect.objectContaining({ prompt: expect.any(String) }),
    }));
  });

  it('fails clearly when the Replicate token is missing', async () => {
    const provider = new MultiProviderTextGenerationProvider(config({}), database() as never);
    await expect(provider.generateIdea('Create a social comic')).rejects.toThrow('REPLICATE_API_TOKEN is required');
    expect(replicateConstructor).not.toHaveBeenCalled();
  });

  it('uses the selected free OpenRouter model and parses its chat completion', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ...openRouterStreamResponse([{
        choices: [{
          delta: {
            content: '{"topic":"A difficult everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}',
          },
        }],
      }]),
    } as Response);
    const provider = new MultiProviderTextGenerationProvider(config({
      OPENROUTER_API_KEY: 'test-openrouter-key',
    }), database() as never);

    try {
      const idea = await provider.generateIdea('Create a social comic', {
        generationRunId: 'run-id',
        stage: 'idea_generation',
        textProvider: 'openrouter',
        textModel: 'meta-llama/llama-3.3-70b-instruct:free',
      });

      expect(idea.topic).toBe('A difficult everyday choice');
      expect(fetchMock).toHaveBeenCalledWith(
        'https://openrouter.ai/api/v1/chat/completions',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({ Authorization: 'Bearer test-openrouter-key' }),
          body: expect.stringContaining('"model":"meta-llama/llama-3.3-70b-instruct:free"'),
        }),
      );
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual(expect.objectContaining({ stream: true }));
      expect(replicateConstructor).not.toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('extracts JSON from prose and markdown in OpenRouter text content parts', async () => {
    const rawResponse = 'Here is the requested result:\n```json\n{"topic":"A difficult everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}\n```';
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ...openRouterStreamResponse([
        { choices: [{ delta: { content: 'Here is the requested result:\n```json\n{"topic":"A difficult ' } }] },
        { choices: [{ delta: { content: 'everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}\n```' } }] },
      ]),
    } as Response);
    const provider = new MultiProviderTextGenerationProvider(config({
      OPENROUTER_API_KEY: 'test-openrouter-key',
    }), database() as never);
    const onRawResponse = jest.fn();

    try {
      const idea = await provider.generateIdea('Create a social comic', {
        generationRunId: 'run-id',
        stage: 'idea_generation',
        textProvider: 'openrouter',
        textModel: 'meta-llama/llama-3.3-70b-instruct:free',
        onRawResponse,
      });

      expect(idea.topic).toBe('A difficult everyday choice');
      expect(onRawResponse.mock.calls[0]?.[0]).toBe('Here is the requested result:\n```json\n{"topic":"A difficult ');
      expect(onRawResponse).toHaveBeenLastCalledWith(rawResponse);
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('keeps streamed non-text OpenRouter deltas instead of reporting a null output shape', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ...openRouterStreamResponse([
        { choices: [{ delta: { role: 'assistant' } }] },
        { choices: [{ delta: { content: null, tool_calls: [{ index: 0, function: { name: 'finish', arguments: '{}' } }] } }] },
      ]),
    } as Response);
    const provider = new MultiProviderTextGenerationProvider(config({
      OPENROUTER_API_KEY: 'test-openrouter-key',
    }), database() as never);
    const onRawResponse = jest.fn();

    try {
      await expect(provider.generateIdea('Create a social comic', {
        generationRunId: 'run-id',
        stage: 'idea_generation',
        textProvider: 'openrouter',
        textModel: 'meta-llama/llama-3.3-70b-instruct:free',
        onRawResponse,
      })).rejects.toThrow('OpenRouter stream ended without textual message content');
      expect(onRawResponse.mock.calls.at(-1)?.[0]).toContain('"tool_calls"');
      expect(onRawResponse.mock.calls.at(-1)?.[0]).not.toBeNull();
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('rejects paid OpenRouter models before making a provider request', async () => {
    const provider = new MultiProviderTextGenerationProvider(config({
      OPENROUTER_API_KEY: 'test-openrouter-key',
    }), database() as never);

    await expect(provider.generateIdea('Create a social comic', {
      generationRunId: 'run-id',
      stage: 'idea_generation',
      textProvider: 'openrouter',
      textModel: 'meta-llama/llama-3.3-70b-instruct',
    })).rejects.toThrow('only allows free models');
  });

  it('requests one Kling image at 2K in 9:16, then downsizes to 1008×1792', async () => {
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
      wait: { mode: 'block', timeout: 60 },
    }));
  });
});
