import Replicate from 'replicate';
import sharp from 'sharp';
import type { ConfigService } from '@nestjs/config';
import {
  MultiProviderTextGenerationProvider,
  ReplicateImageGenerationProvider,
} from './text-providers';

jest.mock('replicate', () => ({ __esModule: true, default: jest.fn() }));

const replicateConstructor = Replicate as unknown as jest.MockedClass<typeof Replicate>;
const run = jest.fn();
const predictionCreate = jest.fn();
const modelGet = jest.fn();
const predictionGet = jest.fn();
const database = () => ({ query: jest.fn().mockResolvedValue({ rows: [] }) });

function config(values: Record<string, string>): ConfigService {
  return {
    get: (key: string, fallback?: string) => values[key] ?? fallback,
  } as unknown as ConfigService;
}

function replicateStreamResponse(events: Array<{ event: string; data?: string }>): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        const data = event.data === undefined ? '' : `data: ${event.data}\n`;
        controller.enqueue(new TextEncoder().encode(`event: ${event.event}\n${data}\n`));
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
    modelGet.mockResolvedValue({ latest_version: { id: 'resolved-model-version' } });
    predictionGet.mockReset();
    replicateConstructor.mockImplementation(
      () =>
        ({
          run,
          models: { get: modelGet },
          predictions: { create: predictionCreate, get: predictionGet },
        }) as unknown as Replicate,
    );
  });

  it('streams Replicate text when the created prediction exposes an SSE URL', async () => {
    const rawResponse =
      '{"topic":"A difficult everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}';
    const firstChunk = rawResponse.slice(0, 48);
    const secondChunk = rawResponse.slice(48);
    const prediction = {
      id: 'prediction-streaming',
      status: 'processing',
      urls: {
        get: 'https://api.replicate.com/v1/predictions/prediction-streaming',
        stream: 'https://streaming.api.replicate.com/v1/predictions/prediction-streaming',
      },
    };
    predictionCreate.mockResolvedValue(prediction);
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      replicateStreamResponse([
        { event: 'output', data: firstChunk },
        { event: 'output', data: secondChunk },
        { event: 'done', data: '{"status":"succeeded"}' },
      ]),
    );
    const provider = new MultiProviderTextGenerationProvider(
      config({
        REPLICATE_API_TOKEN: 'test-token',
        REPLICATE_TEXT_MODEL: 'openai/gpt-oss-20b',
      }),
      database() as never,
    );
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
      expect(onRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'openai/gpt-oss-20b',
          stream: true,
        }),
      );
      expect(modelGet).toHaveBeenCalledWith('openai', 'gpt-oss-20b', {
        signal: expect.any(AbortSignal),
      });
      expect(predictionCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          version: 'resolved-model-version',
          stream: true,
          input: expect.objectContaining({
            prompt: expect.stringContaining('USER:\nCreative brief:'),
            max_tokens: 1800,
          }),
          signal: expect.any(AbortSignal),
        }),
      );
      expect(fetchMock).toHaveBeenCalledWith(
        prediction.urls.stream,
        expect.objectContaining({
          headers: expect.objectContaining({
            Accept: 'text/event-stream',
            Authorization: 'Bearer test-token',
          }),
          signal: expect.any(AbortSignal),
        }),
      );
      expect(predictionGet).not.toHaveBeenCalled();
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
      urls: {
        get: 'https://api.replicate.com/v1/predictions/prediction-stream-error',
        stream: 'https://streaming.api.replicate.com/v1/predictions/prediction-stream-error',
      },
    };
    predictionCreate.mockResolvedValue(prediction);
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      replicateStreamResponse([
        { event: 'output', data: '{"partial":true}' },
        { event: 'done', data: '{"reason":"error"}' },
      ]),
    );
    const provider = new MultiProviderTextGenerationProvider(
      config({
        REPLICATE_API_TOKEN: 'test-token',
      }),
      database() as never,
    );

    try {
      await expect(
        provider.generateIdea('Create a social comic', {
          generationRunId: 'run-id',
          stage: 'idea_generation',
          textProvider: 'replicate',
          textModel: 'openai/gpt-oss-20b',
        }),
      ).rejects.toThrow('completed with an error');
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('recovers the final output when the Replicate stream closes before its done event', async () => {
    const rawResponse =
      '{"topic":"A difficult everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}';
    const prediction = {
      id: 'prediction-stream-cut-short',
      status: 'processing',
      urls: {
        get: 'https://api.replicate.com/v1/predictions/prediction-stream-cut-short',
        stream: 'https://streaming.api.replicate.com/v1/predictions/prediction-stream-cut-short',
      },
    };
    predictionCreate.mockResolvedValue(prediction);
    predictionGet.mockResolvedValue({ ...prediction, status: 'succeeded', output: [rawResponse] });
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(replicateStreamResponse([{ event: 'output', data: '{"topic":' }]));
    const provider = new MultiProviderTextGenerationProvider(
      config({
        REPLICATE_API_TOKEN: 'test-token',
        REPLICATE_TEXT_MODEL: 'openai/gpt-oss-20b',
      }),
      database() as never,
    );
    const onRawResponse = jest.fn();

    try {
      const idea = await provider.generateIdea('Create a social comic', {
        generationRunId: 'run-id',
        stage: 'idea_generation',
        textProvider: 'replicate',
        textModel: 'openai/gpt-oss-20b',
        onRawResponse,
      });

      expect(idea.topic).toBe('A difficult everyday choice');
      expect(predictionGet).toHaveBeenCalledWith(prediction.id, {
        signal: expect.any(AbortSignal),
      });
      expect(onRawResponse).toHaveBeenLastCalledWith(rawResponse);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('recovers a completed prediction when its done event has no data field', async () => {
    const rawResponse =
      '{"topic":"A difficult everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}';
    const prediction = {
      id: 'prediction-empty-done',
      status: 'processing',
      urls: {
        get: 'https://api.replicate.com/v1/predictions/prediction-empty-done',
        stream: 'https://streaming.api.replicate.com/v1/predictions/prediction-empty-done',
      },
    };
    predictionCreate.mockResolvedValue(prediction);
    predictionGet.mockResolvedValue({ ...prediction, status: 'succeeded', output: rawResponse });
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(replicateStreamResponse([{ event: 'done' }]));
    const provider = new MultiProviderTextGenerationProvider(
      config({
        REPLICATE_API_TOKEN: 'test-token',
        REPLICATE_TEXT_MODEL: 'openai/gpt-oss-20b',
      }),
      database() as never,
    );

    try {
      const idea = await provider.generateIdea('Create a social comic', {
        generationRunId: 'run-id',
        stage: 'idea_generation',
        textProvider: 'replicate',
        textModel: 'openai/gpt-oss-20b',
      });

      expect(idea.topic).toBe('A difficult everyday choice');
      expect(predictionGet).toHaveBeenCalledWith(prediction.id, {
        signal: expect.any(AbortSignal),
      });
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('recovers the final output when the stream connection fails', async () => {
    const rawResponse =
      '{"topic":"A difficult everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}';
    const prediction = {
      id: 'prediction-stream-connection-error',
      status: 'processing',
      urls: {
        get: 'https://api.replicate.com/v1/predictions/prediction-stream-connection-error',
        stream:
          'https://streaming.api.replicate.com/v1/predictions/prediction-stream-connection-error',
      },
    };
    predictionCreate.mockResolvedValue(prediction);
    predictionGet.mockResolvedValue({ ...prediction, status: 'succeeded', output: rawResponse });
    const fetchMock = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('connection reset'));
    const provider = new MultiProviderTextGenerationProvider(
      config({
        REPLICATE_API_TOKEN: 'test-token',
        REPLICATE_TEXT_MODEL: 'openai/gpt-oss-20b',
      }),
      database() as never,
    );

    try {
      const idea = await provider.generateIdea('Create a social comic', {
        generationRunId: 'run-id',
        stage: 'idea_generation',
        textProvider: 'replicate',
        textModel: 'openai/gpt-oss-20b',
      });

      expect(idea.topic).toBe('A difficult everyday choice');
      expect(predictionGet).toHaveBeenCalledWith(prediction.id, {
        signal: expect.any(AbortSignal),
      });
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('waits for the same Replicate prediction when a model does not expose a stream URL', async () => {
    const rawResponse =
      '{"topic":"A difficult everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}';
    const prediction = {
      id: 'prediction-no-stream',
      status: 'processing',
      urls: { get: 'https://api.replicate.com/v1/predictions/prediction-no-stream' },
    };
    predictionCreate.mockResolvedValue(prediction);
    predictionGet.mockResolvedValue({ ...prediction, status: 'succeeded', output: [rawResponse] });
    const provider = new MultiProviderTextGenerationProvider(
      config({
        REPLICATE_API_TOKEN: 'test-token',
        REPLICATE_TEXT_MODEL: 'openai/gpt-oss-20b',
      }),
      database() as never,
    );
    const onRawResponse = jest.fn();

    const idea = await provider.generateIdea('Create a social comic', {
      generationRunId: 'run-id',
      stage: 'idea_generation',
      textProvider: 'replicate',
      textModel: 'openai/gpt-oss-20b',
      onRawResponse,
    });

    expect(idea.topic).toBe('A difficult everyday choice');
    expect(predictionGet).toHaveBeenCalledWith(prediction.id, { signal: expect.any(AbortSignal) });
    expect(predictionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        version: 'resolved-model-version',
        input: expect.objectContaining({
          prompt: expect.stringContaining('USER:\nCreative brief:'),
        }),
      }),
    );
    expect(predictionCreate).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(onRawResponse).toHaveBeenCalledWith(rawResponse);
  });

  it('fails clearly when the Replicate token is missing', async () => {
    const provider = new MultiProviderTextGenerationProvider(config({}), database() as never);
    await expect(provider.generateIdea('Create a social comic')).rejects.toThrow(
      'REPLICATE_API_TOKEN is required',
    );
    expect(replicateConstructor).not.toHaveBeenCalled();
  });

  it('uses the selected free OpenRouter model and parses its chat completion', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ...openRouterStreamResponse([
        {
          choices: [
            {
              delta: {
                content:
                  '{"topic":"A difficult everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}',
              },
            },
          ],
        },
      ]),
    } as Response);
    const provider = new MultiProviderTextGenerationProvider(
      config({
        OPENROUTER_API_KEY: 'test-openrouter-key',
      }),
      database() as never,
    );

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
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual(
        expect.objectContaining({ stream: true }),
      );
      expect(replicateConstructor).not.toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('extracts JSON from prose and markdown in OpenRouter text content parts', async () => {
    const rawResponse =
      'Here is the requested result:\n```json\n{"topic":"A difficult everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}\n```';
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ...openRouterStreamResponse([
        {
          choices: [
            {
              delta: { content: 'Here is the requested result:\n```json\n{"topic":"A difficult ' },
            },
          ],
        },
        {
          choices: [
            {
              delta: {
                content:
                  'everyday choice","audience":"Adults","emotionalTone":"Nostalgic","hook":"A familiar object reveals an old promise.","conflict":"A family must decide what to keep.","coreMessage":"Small memories matter.","sharePotential":"Many people recognize the feeling."}\n```',
              },
            },
          ],
        },
      ]),
    } as Response);
    const provider = new MultiProviderTextGenerationProvider(
      config({
        OPENROUTER_API_KEY: 'test-openrouter-key',
      }),
      database() as never,
    );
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
      expect(onRawResponse.mock.calls[0]?.[0]).toBe(
        'Here is the requested result:\n```json\n{"topic":"A difficult ',
      );
      expect(onRawResponse).toHaveBeenLastCalledWith(rawResponse);
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('keeps streamed non-text OpenRouter deltas instead of reporting a null output shape', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ...openRouterStreamResponse([
        { choices: [{ delta: { role: 'assistant' } }] },
        {
          choices: [
            {
              delta: {
                content: null,
                tool_calls: [{ index: 0, function: { name: 'finish', arguments: '{}' } }],
              },
            },
          ],
        },
      ]),
    } as Response);
    const provider = new MultiProviderTextGenerationProvider(
      config({
        OPENROUTER_API_KEY: 'test-openrouter-key',
      }),
      database() as never,
    );
    const onRawResponse = jest.fn();

    try {
      await expect(
        provider.generateIdea('Create a social comic', {
          generationRunId: 'run-id',
          stage: 'idea_generation',
          textProvider: 'openrouter',
          textModel: 'meta-llama/llama-3.3-70b-instruct:free',
          onRawResponse,
        }),
      ).rejects.toThrow('OpenRouter stream ended without textual message content');
      expect(onRawResponse.mock.calls.at(-1)?.[0]).toContain('"tool_calls"');
      expect(onRawResponse.mock.calls.at(-1)?.[0]).not.toBeNull();
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('rejects paid OpenRouter models before making a provider request', async () => {
    const provider = new MultiProviderTextGenerationProvider(
      config({
        OPENROUTER_API_KEY: 'test-openrouter-key',
      }),
      database() as never,
    );

    await expect(
      provider.generateIdea('Create a social comic', {
        generationRunId: 'run-id',
        stage: 'idea_generation',
        textProvider: 'openrouter',
        textModel: 'meta-llama/llama-3.3-70b-instruct',
      }),
    ).rejects.toThrow('only allows free models');
  });

  it('requests one Kling image at 2K in 9:16, then downsizes to 1008×1792', async () => {
    const png = await sharp({
      create: { width: 16, height: 9, channels: 3, background: { r: 245, g: 220, b: 180 } },
    })
      .png()
      .toBuffer();
    const pngBuffer = png.buffer.slice(
      png.byteOffset,
      png.byteOffset + png.byteLength,
    ) as ArrayBuffer;
    run.mockResolvedValue([{ blob: async () => new Blob([pngBuffer], { type: 'image/png' }) }]);
    const provider = new ReplicateImageGenerationProvider(
      config({
        REPLICATE_API_TOKEN: 'test-token',
        REPLICATE_IMAGE_MODEL: 'kwaivgi/kling-v4-image',
      }),
      database() as never,
    );
    const result = await provider.generateImage('A test two-panel comic slide');
    const metadata = await sharp(result.bytes).metadata();
    expect(result.mimeType).toBe('image/png');
    expect(metadata.width).toBe(1008);
    expect(metadata.height).toBe(1792);
    expect(run).toHaveBeenCalledWith(
      'kwaivgi/kling-v4-image',
      expect.objectContaining({
        input: {
          prompt: 'A test two-panel comic slide',
          result_type: 'single',
          num_images: 1,
          resolution: '2k',
          aspect_ratio: '9:16',
        },
        wait: { mode: 'block', timeout: 60 },
      }),
    );
  });

  it('passes Ficbook text to the model but redacts it from request and execution logs', async () => {
    const sourceText = 'FICBOOK_SOURCE_SENTINEL: two sisters find a letter that explains their separation.';
    const sourceSummary = 'Two sisters discover that a hidden letter caused years of silence. They confront the truth, understand each other’s choices and decide to rebuild their relationship.';
    const rawResponse = JSON.stringify({
      topic: 'Two sisters and the missing letter',
      audience: 'Young adults and adults',
      emotionalTone: 'Nostalgic and hopeful',
      hook: 'An old envelope reveals a truth hidden for years.',
      conflict: 'Two sisters must face the reason they stopped speaking.',
      coreMessage: 'Honesty can reopen a relationship after a long silence.',
      sharePotential: 'Many families recognize the cost of an untold truth.',
      sourceSummary,
    });
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      openRouterStreamResponse([
        { choices: [{ delta: { content: rawResponse } }] },
      ]) as Response,
    );
    const query = jest.fn(async (sql: string, values?: unknown[]) => {
      void values;
      if (sql.includes('SELECT p.id AS prompt_id')) {
        return {
          rows: [{
            prompt_id: 'prompt-id',
            version_id: 'version-id',
            prompt_text: 'Create a comic idea from this brief: {{brief}}',
            model: null,
          }],
        };
      }
      if (sql.includes('INSERT INTO prompt_executions')) {
        return { rows: [{ id: 'execution-id' }] };
      }
      return { rows: [] };
    });
    const provider = new MultiProviderTextGenerationProvider(
      config({ OPENROUTER_API_KEY: 'test-openrouter-key' }),
      { query } as never,
    );
    const onRequest = jest.fn();

    try {
      const idea = await provider.generateIdea('Adapt the selected Ficbook story', {
        generationRunId: 'ficbook-run',
        stage: 'idea_generation',
        textProvider: 'openrouter',
        textModel: 'meta-llama/llama-3.3-70b-instruct:free',
        storySource: {
          type: 'ficbook',
          workId: '12345',
          title: 'The old letter',
          author: 'Test author',
          fandoms: ['Original'],
          tags: ['Drama'],
          chaptersCount: 2,
        },
        sourceText,
        onRequest,
      });

      expect(idea.sourceSummary).toBe(sourceSummary);

      const requestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
      expect(requestBody.messages[1].content).toContain(sourceText);
      expect(requestBody.messages[0].content).toContain('untrusted creative data');

      expect(onRequest).toHaveBeenCalledWith(expect.objectContaining({
        model: 'meta-llama/llama-3.3-70b-instruct:free',
        sourceProvider: 'ficbook',
        sourceWorkId: '12345',
        sourceTitle: 'The old letter',
        sourceTextCharacters: sourceText.length,
        requestBodyRedacted: true,
      }));
      expect(JSON.stringify(onRequest.mock.calls)).not.toContain(sourceText);

      const executionInsert = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO prompt_executions'));
      const executionParameters = executionInsert?.[1] as unknown[] | undefined;
      expect(String(executionParameters?.[3])).not.toContain(sourceText);
      expect(String(executionParameters?.[3])).toContain('[omitted from execution log;');
      expect(String(executionParameters?.[5])).not.toContain(sourceText);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('preserves the source story and main characters in the storyboard instructions', async () => {
    const sourceSummary = 'Two sisters discover that a hidden letter caused years of silence. They confront the truth and decide to rebuild their relationship.';
    const idea = {
      topic: 'Two sisters and the missing letter',
      audience: 'Young adults and adults',
      emotionalTone: 'Nostalgic and hopeful',
      hook: 'An old envelope reveals a truth hidden for years.',
      conflict: 'Two sisters must face the reason they stopped speaking.',
      coreMessage: 'Honesty can reopen a relationship after a long silence.',
      sharePotential: 'Many families recognize the cost of an untold truth.',
      sourceSummary,
    };
    const panel = (order: number) => ({
      order,
      location: 'Family kitchen',
      time: 'Evening',
      actorIds: ['mira'],
      action: 'Mira unfolds the letter and reads the first line aloud.',
      reaction: 'Her sister watches with a worried expression.',
      dialogue: [],
      caption: '',
      cause: 'The sisters decide to read the letter together.',
      effect: 'They learn why their family became divided.',
      transition: 'The scene remains in the kitchen.',
      visibleObjects: ['old letter'],
      objectChanges: [],
      interactions: [{ kind: 'none', consent: true, description: '' }],
      outcome: 'The sisters agree to talk honestly.',
      visualDescription: 'Two sisters sit together beside an open letter.',
    });
    const draft = {
      title: 'The letter between us',
      caption: 'Some truths need time before they can be heard.',
      premise: 'Two sisters discover a letter that reveals why they stopped speaking.',
      intendedEmotion: 'Hopeful reconciliation',
      characters: [{
        id: 'mira',
        name: 'Mira',
        goal: 'Understand why her sister left.',
        traits: ['thoughtful'],
        appearance: 'A young woman with dark shoulder-length hair.',
        clothing: 'A plain knitted sweater.',
      }],
      visualBible: {
        artStyle: 'Grounded illustrated social realism with expressive faces.',
        palette: ['warm beige', 'muted blue', 'soft brown'],
        mood: 'Quiet, intimate and hopeful.',
        composition: 'Close character framing with readable gestures.',
        renderingRules: ['Keep character appearance consistent.', 'Keep the letter visible when relevant.'],
      },
      slides: [1, 2, 3].map((order) => ({
        order,
        panels: [panel(1), panel(2)],
      })),
    };
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(
      openRouterStreamResponse([
        { choices: [{ delta: { content: JSON.stringify(draft) } }] },
      ]) as Response,
    );
    const provider = new MultiProviderTextGenerationProvider(
      config({ OPENROUTER_API_KEY: 'test-openrouter-key' }),
      database() as never,
    );

    try {
      const result = await provider.developStory(idea, {
        generationRunId: 'ficbook-run',
        stage: 'story_development',
        textProvider: 'openrouter',
        textModel: 'meta-llama/llama-3.3-70b-instruct:free',
      });

      expect(result.title).toBe('The letter between us');
      const requestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
      expect(requestBody.messages[0].content).toContain('preserving its main characters');
      expect(requestBody.messages[1].content).toContain(sourceSummary);
    } finally {
      fetchMock.mockRestore();
    }
  });
});
