import type { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { ProductionService } from './production.service';
import type { TextGenerationProvider } from './production.types';

describe('ProductionService scheduled idempotency', () => {
  it('reuses an existing scheduled run with its stored provider and model', async () => {
    const existingRun = {
      id: 'existing-run',
      request_key: 'schedule:2026-12-13:1',
      quota_date: '2026-12-13',
      quota_consumed: true,
      status: 'queued',
      current_stage: 'queued',
      brief: 'A scheduled comic brief',
      text_provider: 'replicate',
      text_model: 'ibm-granite/granite-3.1-8b-instruct',
      idea: null,
      story_draft: null,
      editorial_review: null,
      image_prompts: [],
      story: null,
      diagnostics: [],
      images_approved: false,
      pause_requested: false,
      pause_reason: null,
      content_item_id: null,
      error_message: null,
      created_at: '2026-12-13T10:00:00.000Z',
      started_at: null,
      completed_at: null,
      updated_at: '2026-12-13T10:00:00.000Z',
      retry_count: 0,
      next_retry_at: null,
    };
    const client = {
      query: jest.fn(async (query: string) => {
        if (query.includes('SELECT timezone, daily_quota, paused')) {
          return { rows: [{ timezone: 'UTC', daily_quota: 4, paused: false }] };
        }
        if (query.includes('FROM generation_runs WHERE request_key')) {
          return { rows: [existingRun] };
        }
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    const pool = {
      connect: jest.fn().mockResolvedValue(client),
    } as unknown as Pool;
    const config = {
      get: (_key: string, fallback?: unknown) => fallback,
    } as unknown as ConfigService;
    const service = new ProductionService(
      pool,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      config,
    );

    const result = await service.createRun(
      existingRun.brief,
      existingRun.request_key,
      true,
    );

    expect(result).toEqual(expect.objectContaining({ reused: true }));
    expect(client.query).toHaveBeenCalledWith('COMMIT');
    expect(client.release).toHaveBeenCalled();
  });

  it('releases the reserved quota when a generation stage fails', async () => {
    const run = {
      id: 'run-id',
      request_key: 'request-key',
      quota_date: '2026-12-13',
      quota_consumed: true,
      status: 'running',
      current_stage: 'queued',
      brief: 'A generated comic brief',
      text_provider: 'openrouter',
      text_model: 'vendor/free:free',
      idea: null,
      story_draft: null,
      editorial_review: null,
      image_prompts: [],
      story: null,
      diagnostics: [],
      images_approved: false,
      pause_requested: false,
      pause_reason: null,
      content_item_id: null,
      error_message: null,
      created_at: '2026-12-13T10:00:00.000Z',
      started_at: '2026-12-13T10:00:00.000Z',
      completed_at: null,
      updated_at: '2026-12-13T10:00:00.000Z',
      retry_count: 0,
      next_retry_at: null,
    };
    const query = jest.fn(async (statement: string, _params?: unknown[]) => {
      void _params;
      if (statement.includes("SET status = 'running'")) return { rows: [run] };
      if (statement.includes('SELECT enabled_stages')) return { rows: [] };
      if (statement.includes('MAX(attempt)')) return { rows: [{ attempt: 1 }] };
      if (statement.includes('INSERT INTO generation_stage_runs')) return { rows: [{ id: 'stage-id' }] };
      return { rows: [], rowCount: 1 };
    });
    const database = { query } as unknown as Pool;
    const provider: TextGenerationProvider = {
      generateIdea: async (_brief, context) => {
        await context?.onRequest?.({ model: 'vendor/free:free', messages: [{ role: 'user', content: 'brief' }] });
        await context?.onRawResponse?.('The answer is below:\n```json\n{"invalid":true}\n```');
        await context?.onExtractedResponse?.({ invalid: true });
        const error = new Error('Model response failed validation') as Error & { issues: unknown[] };
        error.issues = [{ path: ['visualBible', 'palette'], message: 'Expected array, received string' }];
        throw error;
      },
      developStory: async () => {
        throw new Error('Unexpected story call');
      },
      reviewAndImproveStory: async () => {
        throw new Error('Unexpected review call');
      },
      createImagePrompts: async () => {
        throw new Error('Unexpected prompt call');
      },
    };
    const config = {
      get: (_key: string, fallback?: unknown) => fallback,
    } as unknown as ConfigService;
    const service = new ProductionService(
      database,
      provider,
      {} as never,
      {} as never,
      {} as never,
      config,
    );

    await expect(service.processRun('run-id')).rejects.toThrow('Model response failed validation');

    const failedRunUpdate = query.mock.calls.find(([statement]) =>
      statement.includes("UPDATE generation_runs SET status = 'failed'"),
    );
    const failedStageUpdate = query.mock.calls.find(([statement]) =>
      statement.includes("UPDATE generation_stage_runs SET status = 'failed'"),
    );
    const requestUpdate = query.mock.calls.find(([statement]) =>
      statement.includes('SET input_metadata = input_metadata ||'),
    );
    expect(failedRunUpdate?.[0]).toContain('quota_consumed = false');
    expect(JSON.parse(String(requestUpdate?.[1]?.[1]))).toEqual({
      modelRequest: { model: 'vendor/free:free', messages: [{ role: 'user', content: 'brief' }] },
    });
    expect(JSON.parse(String(failedStageUpdate?.[1]?.[2]))).toEqual({
      rawModelResponse: 'The answer is below:\n```json\n{"invalid":true}\n```',
      serverExtracted: { invalid: true },
      validationErrors: [{ path: ['visualBible', 'palette'], message: 'Expected array, received string' }],
    });
  });
});
