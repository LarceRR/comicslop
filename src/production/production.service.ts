import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { MediaService } from '../media/media.service';
import { comicDraftSchema, comicStorySchema } from './story.schema';
import {
  DEFAULT_PIPELINE_SETTINGS,
  IMAGE_GENERATION_PROVIDER,
  PIPELINE_STAGE_IDS,
  TEXT_GENERATION_PROVIDER,
} from './production.types';
import type {
  ComicDraft,
  ComicIdea,
  GenerationPromptContext,
  ComicStory,
  EditorialReview,
  ImageGenerationProvider,
  PipelineStageId,
  PipelineStageSettings,
  ReviewDiagnostic,
  TextGenerationProvider,
  TextProviderId,
} from './production.types';
import { StoryQualityService } from './story-quality.service';
import { FicbookSourceProvider } from './ficbook-source.provider';
import { isFicbookWorkId, type FicbookImportedWork } from './ficbook-source.utils';

interface ScheduleSettingsRow {
  timezone: string;
  daily_quota: number;
  paused: boolean;
}

interface GenerationRunRow {
  id: string;
  request_key: string;
  quota_date: string;
  quota_consumed: boolean;
  status: string;
  current_stage: string;
  brief: string;
  text_provider: TextProviderId;
  text_model: string | null;
  input: Record<string, unknown> | null;
  idea: ComicIdea | null;
  story_draft: ComicDraft | null;
  editorial_review: EditorialReview | null;
  image_prompts: Array<{ order: number; prompt: string }> | null;
  story: ComicStory | null;
  diagnostics: ReviewDiagnostic[];
  images_approved: boolean;
  pause_requested: boolean;
  pause_reason: string | null;
  content_item_id: string | null;
  error_message: string | null;
  created_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  updated_at: Date | string;
  retry_count: number;
  next_retry_at: Date | string | null;
}

interface OutboxPayload {
  runId: string;
}

interface GenerationStageCallbacks {
  onRequest: (request: unknown) => Promise<void>;
  onRawResponse: (response: unknown) => Promise<void>;
  onExtractedResponse: (response: unknown) => Promise<void>;
}

const RUN_COLUMNS = `id, request_key, quota_date, quota_consumed, status, current_stage, brief,
  text_provider, text_model, input - 'storySourceText' AS input,
  idea, story_draft, editorial_review, image_prompts, story, diagnostics, images_approved,
  pause_requested, pause_reason, content_item_id, error_message, retry_count, next_retry_at,
  created_at, started_at, completed_at, updated_at`;
const RUN_COLUMNS_WITH_INPUT = RUN_COLUMNS.replace("input - 'storySourceText' AS input", 'input');

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function localDateKey(date: Date, timezone: string): string {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
  } catch {
    throw new BadRequestException('OWNER_TIMEZONE must be a valid IANA timezone');
  }
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return [values.get('year'), values.get('month'), values.get('day')].join('-');
}

function isRetryableGenerationFailure(error: unknown): boolean {
  if (error instanceof HttpException) {
    const status = error.getStatus();
    return status === HttpStatus.TOO_MANY_REQUESTS || status >= 500;
  }
  if (!(error instanceof Error)) return false;
  const message = error.message.toLowerCase();
  return error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    error.name === 'TypeError' ||
    /fetch failed|network|socket|econnreset|etimedout|timed out|(?:http|status)\s*429|\b5\d\d\b/.test(message);
}

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Unexpected generation failure';
  return message
    .replace(/(access_token|client_secret|api[_-]?key|authorization)=([^&\s]+)/gi, '$1=[REDACTED]')
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/\br8_[A-Za-z0-9_-]{10,}\b/g, '[REDACTED]')
    .slice(0, 500);
}

@Injectable()
export class ProductionService {
  constructor(
    @Inject(DATABASE_POOL) private readonly database: Pool,
    @Inject(TEXT_GENERATION_PROVIDER) private readonly textProvider: TextGenerationProvider,
    @Inject(IMAGE_GENERATION_PROVIDER) private readonly imageProvider: ImageGenerationProvider,
    @Inject(MediaService) private readonly media: MediaService,
    @Inject(StoryQualityService) private readonly quality: StoryQualityService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Optional() @Inject(FicbookSourceProvider) private readonly ficbook?: FicbookSourceProvider,
  ) {}

  async createRun(
    brief: string,
    idempotencyKey: string,
    scheduled = false,
    selection: { textProvider?: unknown; textModel?: unknown; storySource?: unknown } = {},
  ) {
    if (typeof brief !== 'string' || brief.trim().length < 10 || brief.trim().length > 5000) {
      throw new BadRequestException('Comic brief must contain between 10 and 5000 characters');
    }
    if (!idempotencyKey || idempotencyKey.length > 200 || !/^[a-zA-Z0-9._:-]+$/.test(idempotencyKey)) {
      throw new BadRequestException('A valid Idempotency-Key header is required');
    }
    const textProvider = selection.textProvider ?? 'openrouter';
    if (textProvider !== 'replicate' && textProvider !== 'openrouter') {
      throw new BadRequestException('Text provider must be replicate or openrouter');
    }
    const textModel = selection.textModel === undefined || selection.textModel === null
      ? null
      : typeof selection.textModel === 'string'
        ? selection.textModel.trim()
        : '';
    if (selection.textModel !== undefined && selection.textModel !== null && !textModel) {
      throw new BadRequestException('Text model must be a non-empty model ID');
    }
    if (textModel && textModel.length > 255) {
      throw new BadRequestException('Text model ID must not exceed 255 characters');
    }
    if (textProvider === 'openrouter' && textModel && !textModel.endsWith(':free')) {
      throw new BadRequestException('Only free OpenRouter models can be selected');
    }

    let storySource: { type: 'ficbook'; workId: string } | null = null;
    if (selection.storySource !== undefined && selection.storySource !== null) {
      if (
        !isRecord(selection.storySource) ||
        selection.storySource.type !== 'ficbook' ||
        !isFicbookWorkId(selection.storySource.workId)
      ) {
        throw new BadRequestException('storySource must contain type=ficbook and a valid Ficbook workId');
      }
      storySource = { type: 'ficbook', workId: selection.storySource.workId };
    }

    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const settings = await this.getScheduleSettings(client);
      if (settings.paused && scheduled) {
        await client.query('ROLLBACK');
        return { skipped: true, reason: 'schedule_paused' as const };
      }
      const quotaDate = localDateKey(new Date(), settings.timezone);
      const lockKey = 'comicslop-quota:' + settings.timezone + ':' + quotaDate;
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockKey]);

      const existing = await client.query<GenerationRunRow>(
        `SELECT ${RUN_COLUMNS} FROM generation_runs WHERE request_key = $1`,
        [idempotencyKey],
      );
      if (existing.rows[0]) {
        if (
          existing.rows[0].brief !== brief.trim() ||
          (!scheduled &&
            (existing.rows[0].text_provider !== textProvider ||
              existing.rows[0].text_model !== textModel))
        ) {
          throw new ConflictException('Idempotency-Key was already used with a different brief or generation settings');
        }
        const storedSource = isRecord(existing.rows[0].input?.storySource)
          ? existing.rows[0].input.storySource
          : null;
        const storedWorkId = storedSource && typeof storedSource.workId === 'string'
          ? storedSource.workId
          : null;
        if (storedWorkId !== (storySource?.workId ?? null)) {
          throw new ConflictException('Idempotency-Key was already used with a different story source');
        }
        await client.query('COMMIT');
        return { skipped: false, reused: true, run: this.serializeRun(existing.rows[0]) };
      }

      const count = await client.query<{ used: string }>(
        'SELECT count(*)::text AS used FROM generation_runs WHERE quota_date = $1 AND quota_consumed = true',
        [quotaDate],
      );
      const used = Number(count.rows[0]?.used ?? 0);
      if (used >= settings.daily_quota) {
        throw new HttpException({
          message: 'Daily comic generation quota reached',
          quotaDate,
          quota: settings.daily_quota,
          used,
        }, HttpStatus.TOO_MANY_REQUESTS);
      }

      const inserted = await client.query<GenerationRunRow>(
        `INSERT INTO generation_runs (request_key, quota_date, quota_consumed, status, current_stage, brief, input, text_provider, text_model)
         VALUES ($1, $2, true, 'queued', 'queued', $3, $4::jsonb, $5, $6) RETURNING ${RUN_COLUMNS}`,
        [
          idempotencyKey,
          quotaDate,
          brief.trim(),
          JSON.stringify({
            source: scheduled ? 'schedule' : storySource ? 'ficbook' : 'manual',
            ...(storySource ? { storySource } : {}),
          }),
          textProvider,
          textModel,
        ],
      );
      const run = inserted.rows[0];
      if (!run) throw new Error('Unable to create generation run');

      await client.query(
        "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('generation.run', $1, $2::jsonb)",
        [run.id, JSON.stringify({ runId: run.id } satisfies OutboxPayload)],
      );
      await this.audit(client, 'generation.created', run.id, {
        status: 'queued',
        source: scheduled ? 'schedule' : storySource ? 'ficbook' : 'manual',
        ...(storySource ? { storySource } : {}),
        textProvider,
        textModel,
      });
      await client.query('COMMIT');
      return {
        skipped: false,
        reused: false,
        quota: {
          date: quotaDate,
          limit: settings.daily_quota,
          used: used + 1,
          remaining: Math.max(0, settings.daily_quota - used - 1),
          timezone: settings.timezone,
        },
        run: this.serializeRun(run),
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async getPipelineSettings(): Promise<{ enabledStages: PipelineStageSettings; updatedAt: string | null }> {
    const result = await this.database.query<{ enabled_stages: Partial<PipelineStageSettings>; updated_at: Date | string }>(
      'SELECT enabled_stages, updated_at FROM generation_pipeline_settings WHERE singleton = true',
    );
    const row = result.rows[0];
    return {
      enabledStages: { ...DEFAULT_PIPELINE_SETTINGS, ...(row?.enabled_stages ?? {}) },
      updatedAt: row ? toIso(row.updated_at) : null,
    };
  }

  async updatePipelineSettings(input: unknown) {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw new BadRequestException('enabledStages must be an object');
    }
    const candidate = (input as Record<string, unknown>).enabledStages;
    if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
      throw new BadRequestException('enabledStages must contain the four pipeline stage toggles');
    }
    const next = { ...DEFAULT_PIPELINE_SETTINGS };
    for (const stage of PIPELINE_STAGE_IDS) {
      const value = (candidate as Record<string, unknown>)[stage];
      if (typeof value !== 'boolean') throw new BadRequestException('Every pipeline stage must be explicitly enabled or disabled: ' + stage);
      next[stage] = value;
    }
    const result = await this.database.query<{ enabled_stages: PipelineStageSettings; updated_at: Date | string }>(
      'INSERT INTO generation_pipeline_settings (singleton, enabled_stages) VALUES (true, $1::jsonb) ON CONFLICT (singleton) DO UPDATE SET enabled_stages = EXCLUDED.enabled_stages, updated_at = now() RETURNING enabled_stages, updated_at',
      [JSON.stringify(next)],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Pipeline settings could not be saved');
    await this.audit(this.database, 'generation.pipeline_settings_updated', 'global', { enabledStages: row.enabled_stages });
    return { enabledStages: { ...DEFAULT_PIPELINE_SETTINGS, ...row.enabled_stages }, updatedAt: toIso(row.updated_at) };
  }

  async requeueDueRetries(): Promise<void> {
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const selected = await client.query<{ id: string }>(
        "SELECT id FROM generation_runs WHERE status = 'failed' AND next_retry_at IS NOT NULL AND next_retry_at <= now() AND retry_count <= 3 ORDER BY next_retry_at LIMIT 25 FOR UPDATE SKIP LOCKED",
      );
      for (const row of selected.rows) {
        await client.query(
          "UPDATE generation_runs SET status = 'queued', quota_consumed = true, next_retry_at = NULL, updated_at = now() WHERE id = $1 AND status = 'failed'",
          [row.id],
        );
        await client.query(
          "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('generation.run', $1, $2::jsonb)",
          [row.id, JSON.stringify({ runId: row.id } satisfies OutboxPayload)],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async listRuns(limit = 50) {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100);
    const result = await this.database.query<GenerationRunRow>(
      `SELECT ${RUN_COLUMNS} FROM generation_runs ORDER BY created_at DESC LIMIT $1`,
      [safeLimit],
    );
    return result.rows.map((row) => this.serializeRun(row));
  }

  async getRun(runId: string) {
    const result = await this.database.query<GenerationRunRow>(
      `SELECT ${RUN_COLUMNS} FROM generation_runs WHERE id = $1`,
      [runId],
    );
    const run = result.rows[0];
    if (!run) throw new NotFoundException('Generation run was not found');
    const stages = await this.database.query(
      'SELECT id, stage, attempt, status, provider, model, input_metadata, output_metadata, error_message, started_at, finished_at FROM generation_stage_runs WHERE generation_run_id = $1 ORDER BY started_at ASC, id ASC',
      [runId],
    );
    return {
      ...this.serializeRun(run),
      stages: stages.rows.map((stage) => ({
        ...stage,
        started_at: toIso(stage.started_at as Date | string | null),
        finished_at: toIso(stage.finished_at as Date | string | null),
      })),
    };
  }

  async pauseRun(runId: string) {
    const result = await this.database.query<{ status: string }>(
      `UPDATE generation_runs
       SET status = CASE WHEN status IN ('queued', 'awaiting_approval') THEN 'paused' ELSE status END,
           pause_requested = true,
           pause_reason = 'user',
           updated_at = now()
       WHERE id = $1 AND status IN ('queued','running','awaiting_approval','paused')
       RETURNING status`,
      [runId],
    );
    if (!result.rows[0]) {
      const exists = await this.database.query('SELECT id FROM generation_runs WHERE id = $1', [runId]);
      if (!exists.rows[0]) throw new NotFoundException('Generation run was not found');
      throw new ConflictException('This generation can no longer be paused');
    }
    if (result.rows[0].status === 'paused') {
      await this.database.query("UPDATE generation_runs SET pause_requested = false WHERE id = $1", [runId]);
    }
    await this.audit(this.database, 'generation.updated', runId, { action: 'pause_requested' });
    return { runId, status: result.rows[0].status, pauseRequested: result.rows[0].status === 'running' };
  }

  async resumeRun(runId: string) {
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const selected = await client.query<GenerationRunRow>(
        `SELECT ${RUN_COLUMNS} FROM generation_runs WHERE id = $1 FOR UPDATE`,
        [runId],
      );
      const run = selected.rows[0];
      if (!run) throw new NotFoundException('Generation run was not found');
      if (run.status !== 'paused') throw new ConflictException('Only a paused generation can be resumed');
      const promptReady = Array.isArray(run.image_prompts) && run.image_prompts.length > 0 && Boolean(run.story);
      const nextStatus = promptReady && !run.images_approved ? 'awaiting_approval' : 'queued';
      await client.query(
        'UPDATE generation_runs SET status = $2, pause_requested = false, pause_reason = NULL, current_stage = $3, updated_at = now() WHERE id = $1',
        [runId, nextStatus, nextStatus === 'awaiting_approval' ? 'awaiting_approval' : 'queued'],
      );
      if (nextStatus === 'queued') {
        await client.query(
          "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('generation.run', $1, $2::jsonb)",
          [runId, JSON.stringify({ runId } satisfies OutboxPayload)],
        );
      }
      await this.audit(client, 'generation.updated', runId, { action: 'resume', status: nextStatus });
      await client.query('COMMIT');
      return { runId, status: nextStatus };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async approveRun(runId: string) {
    const settings = await this.getPipelineSettings();
    if (!settings.enabledStages.image_generation) {
      throw new ConflictException('Image generation is disabled in the pipeline settings');
    }
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const selected = await client.query<{ status: string; story: ComicStory | null; image_prompts: unknown[] | null }>(
        'SELECT status, story, image_prompts FROM generation_runs WHERE id = $1 FOR UPDATE',
        [runId],
      );
      const run = selected.rows[0];
      if (!run) throw new NotFoundException('Generation run was not found');
      if (run.status !== 'awaiting_approval' || !run.story || !Array.isArray(run.image_prompts) || run.image_prompts.length < 3) {
        throw new ConflictException('This run has no completed story awaiting image approval');
      }
      await client.query(
        "UPDATE generation_runs SET images_approved = true, status = 'queued', pause_reason = NULL, updated_at = now() WHERE id = $1",
        [runId],
      );
      await client.query(
        "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('generation.run', $1, $2::jsonb)",
        [runId, JSON.stringify({ runId } satisfies OutboxPayload)],
      );
      await this.audit(client, 'generation.updated', runId, { action: 'image_generation_approved' });
      await client.query('COMMIT');
      return { runId, status: 'queued', imagesApproved: true };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async retryRun(runId: string) {
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const selected = await client.query<{ id: string; status: string }>(
        'SELECT id, status FROM generation_runs WHERE id = $1 FOR UPDATE',
        [runId],
      );
      const run = selected.rows[0];
      if (!run) throw new NotFoundException('Generation run was not found');
      if (!['failed', 'qa_failed'].includes(run.status)) {
        throw new ConflictException('Only failed or editorially rejected runs can be retried');
      }
      await client.query(
        "UPDATE generation_runs SET status = 'queued', quota_consumed = true, retry_count = 0, next_retry_at = NULL, error_message = NULL, pause_requested = false, pause_reason = NULL, updated_at = now() WHERE id = $1",
        [runId],
      );
      await client.query(
        "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('generation.run', $1, $2::jsonb)",
        [runId, JSON.stringify({ runId } satisfies OutboxPayload)],
      );
      await this.audit(client, 'generation.updated', runId, { status: 'queued', action: 'retry' });
      await client.query('COMMIT');
      return { queued: true, runId };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async cancelRun(runId: string) {
    const result = await this.database.query<{ quota_consumed: boolean }>(
      "UPDATE generation_runs SET status = 'cancelled', quota_consumed = CASE WHEN started_at IS NULL THEN false ELSE quota_consumed END, pause_requested = false, updated_at = now(), completed_at = now() WHERE id = $1 AND ((status = 'queued' AND started_at IS NULL) OR status IN ('paused','awaiting_approval')) RETURNING quota_consumed",
      [runId],
    );
    if (result.rowCount) {
      const quotaReleased = result.rows[0]?.quota_consumed === false;
      await this.audit(this.database, 'generation.updated', runId, { status: 'cancelled', quotaReleased });
      return { cancelled: true, quotaReleased };
    }
    const exists = await this.database.query('SELECT status FROM generation_runs WHERE id = $1', [runId]);
    if (!exists.rows[0]) throw new NotFoundException('Generation run was not found');
    throw new ConflictException('A generation can only be cancelled before its first worker claim, while paused, or while awaiting approval');
  }

  async processRun(runId: string): Promise<void> {
    const claimed = await this.database.query<GenerationRunRow>(
      `UPDATE generation_runs SET status = 'running', next_retry_at = NULL, started_at = COALESCE(started_at, now()),
         pause_requested = false, updated_at = now()
       WHERE id = $1 AND status = 'queued' RETURNING ${RUN_COLUMNS_WITH_INPUT}`,
      [runId],
    );
    const run = claimed.rows[0];
    if (!run) return;

    const heartbeat = setInterval(() => {
      void this.database.query(
        "UPDATE generation_runs SET updated_at = now() WHERE id = $1 AND status = 'running'",
        [runId],
      ).catch(() => undefined);
    }, 30_000);
    heartbeat.unref();

    try {
      let enabled = (await this.getPipelineSettings()).enabledStages;
      let idea = run.idea;
      let draft = run.story_draft;
      let finalStory = run.story;

      if (!this.isEnabled(enabled, 'idea_generation')) {
        await this.pauseAt(runId, 'pipeline_disabled:idea_generation');
        return;
      }
      let sourceText: string | undefined;
      let sourceMetadata: GenerationPromptContext['storySource'];
      const sourceDescriptor = isRecord(run.input?.storySource) ? run.input.storySource : null;
      if (!idea && sourceDescriptor) {
        if (sourceDescriptor.type !== 'ficbook' || !isFicbookWorkId(sourceDescriptor.workId)) {
          throw new BadRequestException('Stored Ficbook source reference is invalid');
        }
        const storedText = run.input?.storySourceText;
        const storedMetadata = run.input?.storySourceMetadata;
        if (typeof storedText === 'string' && storedText.trim()) {
          sourceText = storedText;
          if (isRecord(storedMetadata) && storedMetadata.type === 'ficbook') {
            sourceMetadata = storedMetadata as unknown as NonNullable<GenerationPromptContext['storySource']>;
          }
        }

        if (!sourceText || !sourceMetadata) {
          const ficbookProvider = this.ficbook;
          if (!ficbookProvider) {
            throw new ServiceUnavailableException('Ficbook source provider is not available');
          }
          const workId = sourceDescriptor.workId;
          const imported = await this.runStage<FicbookImportedWork>(
            runId,
            'ficbook_source_import',
            'ficbook',
            { workId },
            async () => ficbookProvider.importWork(workId),
          );
          sourceText = imported.fullText;
          sourceMetadata = {
            type: 'ficbook',
            workId,
            title: imported.title,
            author: imported.author,
            fandoms: imported.fandoms,
            tags: imported.tags,
            chaptersCount: imported.chapters.length,
          };
          await this.database.query(
            'UPDATE generation_runs SET input = input || $2::jsonb, updated_at = now() WHERE id = $1',
            [runId, JSON.stringify({
              storySourceText: sourceText,
              storySourceMetadata: sourceMetadata,
            })],
          );
        }
      }

      if (!idea) {
        idea = await this.runStage(
          runId,
          'idea_generation',
          run.text_provider,
          { brief: run.brief },
          (callbacks) => this.textProvider.generateIdea(run.brief, {
            generationRunId: runId,
            stage: 'idea_generation',
            textProvider: run.text_provider,
            textModel: run.text_model,
            ...callbacks,
            ...(sourceText && sourceMetadata ? { sourceText, storySource: sourceMetadata } : {}),
          }),
          run.text_model,
        );
        await this.database.query('UPDATE generation_runs SET idea = $2::jsonb, updated_at = now() WHERE id = $1', [runId, JSON.stringify(idea)]);
        if (await this.pauseRequested(runId)) { await this.pauseAt(runId, 'user'); return; }
      }

      enabled = (await this.getPipelineSettings()).enabledStages;
      if (!this.isEnabled(enabled, 'story_development')) {
        await this.pauseAt(runId, 'pipeline_disabled:story_development');
        return;
      }
      if (!draft) {
        draft = await this.runStage(
          runId,
          'story_development',
          run.text_provider,
          { ideaTopic: idea.topic },
          (callbacks) => this.textProvider.developStory(idea as ComicIdea, {
            generationRunId: runId,
            stage: 'story_development',
            textProvider: run.text_provider,
            textModel: run.text_model,
            ...callbacks,
          }),
          run.text_model,
        );
        await this.database.query('UPDATE generation_runs SET story_draft = $2::jsonb, updated_at = now() WHERE id = $1', [runId, JSON.stringify(draft)]);
        if (await this.pauseRequested(runId)) { await this.pauseAt(runId, 'user'); return; }
      }

      enabled = (await this.getPipelineSettings()).enabledStages;
      if (!this.isEnabled(enabled, 'editorial_review')) {
        await this.pauseAt(runId, 'pipeline_disabled:editorial_review');
        return;
      }
      if (!finalStory) {
        let diagnostics: ReviewDiagnostic[] = this.quality.evaluate(draft);
        let approvedReview: EditorialReview | null = null;
        for (let iteration = 1; iteration <= 3; iteration += 1) {
          const review = await this.runStage(
            runId,
            'editorial_review_round_' + iteration,
            run.text_provider,
            { title: draft.title, diagnostics },
            (callbacks) => this.textProvider.reviewAndImproveStory(draft as ComicDraft, diagnostics, {
              generationRunId: runId,
              stage: 'editorial_review_round_' + iteration,
              textProvider: run.text_provider,
              textModel: run.text_model,
              ...callbacks,
            }),
            run.text_model,
          );
          draft = comicDraftSchema.parse(review.story);
          const deterministic = this.quality.evaluate(draft);
          diagnostics = this.combineDiagnostics(deterministic, review.diagnostics);
          const accepted = this.quality.meetsEditorialThreshold(review.scores, diagnostics);
          approvedReview = { ...review, story: draft, diagnostics };
          await this.database.query(
            'UPDATE generation_runs SET story_draft = $2::jsonb, editorial_review = $3::jsonb, diagnostics = $4::jsonb, updated_at = now() WHERE id = $1',
            [runId, JSON.stringify(draft), JSON.stringify(approvedReview), JSON.stringify(diagnostics)],
          );
          if (accepted) break;
          if (iteration === 3) {
            await this.database.query(
              "UPDATE generation_runs SET status = 'qa_failed', quota_consumed = false, current_stage = 'editorial_rejected', error_message = 'Story did not meet the editorial quality threshold after three review rounds.', updated_at = now() WHERE id = $1",
              [runId],
            );
            await this.audit(this.database, 'generation.qa_failed', runId, {
              title: draft.title,
              rounds: 3,
              scores: review.scores,
              diagnostics,
            });
            return;
          }
          if (await this.pauseRequested(runId)) { await this.pauseAt(runId, 'user'); return; }
        }
        if (!approvedReview || !this.quality.meetsEditorialThreshold(approvedReview.scores, diagnostics)) {
          await this.database.query(
            "UPDATE generation_runs SET status = 'qa_failed', quota_consumed = false, current_stage = 'editorial_rejected', updated_at = now() WHERE id = $1",
            [runId],
          );
          return;
        }

        const imagePrompts = await this.runStage(
          runId,
          'image_prompt_engineering',
          run.text_provider,
          { title: draft.title, slideCount: draft.slides.length },
          (callbacks) => this.textProvider.createImagePrompts(draft as ComicDraft, {
            generationRunId: runId,
            stage: 'image_prompt_engineering',
            textProvider: run.text_provider,
            textModel: run.text_model,
            ...callbacks,
          }),
          run.text_model,
        );
        finalStory = comicStorySchema.parse({
          ...draft,
          slides: draft.slides.map((slide) => ({
            ...slide,
            imagePrompt: imagePrompts.find((item) => item.order === slide.order)?.prompt ?? '',
          })),
        });
        if (finalStory.slides.some((slide) => !slide.imagePrompt)) {
          throw new Error('Prompt engineer did not return a prompt for every slide');
        }
        await this.database.query(
          "UPDATE generation_runs SET story = $2::jsonb, image_prompts = $3::jsonb, diagnostics = $4::jsonb, current_stage = 'awaiting_approval', updated_at = now() WHERE id = $1",
          [runId, JSON.stringify(finalStory), JSON.stringify(imagePrompts), JSON.stringify(diagnostics)],
        );
        if (await this.pauseRequested(runId)) { await this.pauseAt(runId, 'user'); return; }
      }

      enabled = (await this.getPipelineSettings()).enabledStages;
      if (!this.isEnabled(enabled, 'image_generation')) {
        await this.pauseAt(runId, 'pipeline_disabled:image_generation');
        return;
      }

      const approval = await this.database.query<{ images_approved: boolean; status: string }>(
        'SELECT images_approved, status FROM generation_runs WHERE id = $1',
        [runId],
      );
      if (!approval.rows[0]?.images_approved) {
        await this.database.query(
          "UPDATE generation_runs SET status = 'awaiting_approval', current_stage = 'awaiting_approval', updated_at = now() WHERE id = $1 AND status = 'running'",
          [runId],
        );
        await this.audit(this.database, 'generation.awaiting_approval', runId, { title: finalStory.title, slideCount: finalStory.slides.length });
        return;
      }

      const contentResult = await this.database.query<{ id: string }>(
        `INSERT INTO content_items (generation_run_id, title, caption, story, quality_report, status)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, 'draft')
         ON CONFLICT (generation_run_id) DO UPDATE SET title = EXCLUDED.title, caption = EXCLUDED.caption,
           story = EXCLUDED.story, quality_report = EXCLUDED.quality_report, updated_at = now()
         RETURNING id`,
        [runId, finalStory.title, finalStory.caption, JSON.stringify(finalStory), JSON.stringify({ diagnostics: run.diagnostics ?? [] })],
      );
      const contentId = contentResult.rows[0]?.id;
      if (!contentId) throw new Error('Unable to create the content item');
      await this.database.query('UPDATE generation_runs SET content_item_id = $2, updated_at = now() WHERE id = $1', [runId, contentId]);

      const existingAssets = await this.media.listSlides(contentId);
      const positions = new Set(existingAssets.map((asset) => asset.position));
      for (const slide of finalStory.slides.slice().sort((a, b) => a.order - b.order)) {
        if (positions.has(slide.order - 1)) continue;
        if (await this.pauseRequested(runId)) { await this.pauseAt(runId, 'user'); return; }
        const currentSettings = (await this.getPipelineSettings()).enabledStages;
        if (!this.isEnabled(currentSettings, 'image_generation')) {
          await this.pauseAt(runId, 'pipeline_disabled:image_generation');
          return;
        }
        const generated = await this.runStage(
          runId,
          'image_generation_slide_' + slide.order,
          'replicate',
          { slideOrder: slide.order, promptLength: slide.imagePrompt.length },
          () => this.imageProvider.generateImage(slide.imagePrompt, {
            generationRunId: runId,
            stage: 'image_generation_slide_' + slide.order,
          }),
        );
        await this.media.addSlide(contentId, slide.order - 1, generated.bytes.toString('base64'));
        positions.add(slide.order - 1);
        await this.database.query('UPDATE generation_runs SET current_stage = $2, updated_at = now() WHERE id = $1', [runId, 'image_generation_slide_' + slide.order]);
        if (await this.pauseRequested(runId)) { await this.pauseAt(runId, 'user'); return; }
      }

      const visualReport = await this.runStage(
        runId,
        'visual_qa',
        'internal',
        { expectedSlides: finalStory.slides.length },
        async () => {
          const slides = await this.media.listSlides(contentId);
          const actualPositions = slides.map((asset) => asset.position).sort((a, b) => a - b);
          const expectedPositions = finalStory.slides.map((slide) => slide.order - 1).sort((a, b) => a - b);
          if (JSON.stringify(actualPositions) !== JSON.stringify(expectedPositions)) {
            throw new Error('Visual QA failed: generated media does not match the ordered comic slides');
          }
          if (slides.some((slide) => slide.width !== 1008 || slide.height !== 1792 || slide.byteSize <= 0)) {
            throw new Error('Visual QA failed: every slide must be a valid 1008×1792 (9:16, approximately 1K) image');
          }
          return { slideCount: slides.length, dimensions: '1008x1792', complete: true };
        },
      );

      await this.database.query(
        "UPDATE content_items SET status = 'ready', quality_report = $2::jsonb, updated_at = now() WHERE id = $1",
        [contentId, JSON.stringify({ diagnostics: run.diagnostics ?? [], editorialReview: run.editorial_review, visual: visualReport })],
      );
      await this.database.query(
        "UPDATE generation_runs SET status = 'ready', current_stage = 'completed', completed_at = now(), updated_at = now(), error_message = NULL, pause_requested = false, pause_reason = NULL WHERE id = $1",
        [runId],
      );
      await this.audit(this.database, 'generation.completed', runId, { title: finalStory.title, contentId, slideCount: finalStory.slides.length });
    } catch (error) {
      const message = safeErrorMessage(error);
      const retryable = isRetryableGenerationFailure(error);
      const exponentialSeconds = Math.min(15 * 60, 15 * (2 ** run.retry_count));
      const delaySeconds = Math.min(15 * 60, exponentialSeconds + randomInt(0, Math.max(1, Math.ceil(exponentialSeconds * 0.25))));
      await this.database.query(
        "UPDATE generation_runs SET status = 'failed', quota_consumed = false, retry_count = CASE WHEN $2::boolean AND retry_count < 3 THEN retry_count + 1 ELSE retry_count END, next_retry_at = CASE WHEN $2::boolean AND retry_count < 3 THEN now() + ($3::text || ' seconds')::interval ELSE NULL END, error_message = $4, updated_at = now() WHERE id = $1 AND status = 'running'",
        [runId, retryable, String(delaySeconds), message],
      );
      await this.audit(this.database, 'generation.failed', runId, { error: message, retryable });
      throw error;
    } finally {
      clearInterval(heartbeat);
    }
  }

  private isEnabled(settings: PipelineStageSettings, stage: PipelineStageId): boolean {
    const index = PIPELINE_STAGE_IDS.indexOf(stage);
    return PIPELINE_STAGE_IDS.slice(0, index + 1).every((item) => settings[item]);
  }

  private async pauseRequested(runId: string): Promise<boolean> {
    const result = await this.database.query<{ pause_requested: boolean; status: string }>(
      'SELECT pause_requested, status FROM generation_runs WHERE id = $1',
      [runId],
    );
    return !result.rows[0] || result.rows[0].status !== 'running' || result.rows[0].pause_requested;
  }

  private async pauseAt(runId: string, reason: string): Promise<void> {
    await this.database.query(
      "UPDATE generation_runs SET status = 'paused', current_stage = 'paused', pause_requested = false, pause_reason = $2, updated_at = now() WHERE id = $1 AND status = 'running'",
      [runId, reason],
    );
    await this.audit(this.database, 'generation.updated', runId, { status: 'paused', reason });
  }

  private async getScheduleSettings(client: PoolClient): Promise<ScheduleSettingsRow> {
    const result = await client.query<ScheduleSettingsRow>(
      'SELECT timezone, daily_quota, paused FROM generation_schedule_settings WHERE singleton = true',
    );
    const row = result.rows[0];
    if (!row) {
      return {
        timezone: this.config.get<string>('OWNER_TIMEZONE', 'Europe/Amsterdam'),
        daily_quota: this.config.get<number>('DAILY_GENERATION_QUOTA', 4),
        paused: false,
      };
    }
    return row;
  }

  private async runStage<T>(
    runId: string,
    stage: string,
    provider: string,
    inputMetadata: unknown,
    operation: (callbacks: GenerationStageCallbacks) => Promise<T>,
    selectedModel?: string | null,
  ): Promise<T> {
    const attemptResult = await this.database.query<{ attempt: number }>(
      'SELECT COALESCE(MAX(attempt), 0) + 1 AS attempt FROM generation_stage_runs WHERE generation_run_id = $1 AND stage = $2',
      [runId, stage],
    );
    const attempt = Number(attemptResult.rows[0]?.attempt ?? 1);
    await this.database.query(
      "UPDATE generation_runs SET current_stage = $2, updated_at = now() WHERE id = $1 AND status = 'running'",
      [runId, stage],
    );
    const inserted = await this.database.query<{ id: string }>(
      "INSERT INTO generation_stage_runs (generation_run_id, stage, attempt, status, provider, input_metadata) VALUES ($1, $2, $3, 'started', $4, $5::jsonb) RETURNING id",
      [runId, stage, attempt, provider, JSON.stringify(inputMetadata ?? {})],
    );
    const stageId = inserted.rows[0]?.id;
    if (!stageId) throw new Error('Unable to record generation stage');
    await this.audit(this.database, 'generation.updated', runId, { stage, status: 'started' });
    let rawModelResponse: unknown;
    let hasRawModelResponse = false;
    let serverExtracted: unknown;
    let hasServerExtracted = false;
    let lastRawPersistedAt = Date.now();
    const callbacks: GenerationStageCallbacks = {
      onRequest: async (request) => {
        await this.database.query(
          "UPDATE generation_stage_runs SET input_metadata = input_metadata || $2::jsonb WHERE id = $1",
          [stageId, JSON.stringify({ modelRequest: request })],
        );
      },
      onRawResponse: async (response) => {
        rawModelResponse = response;
        hasRawModelResponse = true;
        if (Date.now() - lastRawPersistedAt < 750) return;
        lastRawPersistedAt = Date.now();
        await this.database.query(
          "UPDATE generation_stage_runs SET output_metadata = output_metadata || $2::jsonb WHERE id = $1",
          [stageId, JSON.stringify({ rawModelResponse })],
        );
      },
      onExtractedResponse: async (response) => {
        serverExtracted = response;
        hasServerExtracted = true;
        await this.database.query(
          "UPDATE generation_stage_runs SET output_metadata = output_metadata || $2::jsonb WHERE id = $1",
          [stageId, JSON.stringify({ serverExtracted })],
        );
      },
    };
    try {
      const output = await operation(callbacks);
      const execution = await this.database.query<{ model: string | null }>(
        'SELECT model FROM prompt_executions WHERE generation_run_id = $1 AND result_reference = $2 ORDER BY created_at DESC LIMIT 1',
        [runId, runId + ':' + stage],
      );
      const configuredModel = stage.startsWith('image_generation_')
        ? this.config.get<string>('REPLICATE_IMAGE_MODEL', 'kwaivgi/kling-v4-image')
        : selectedModel ?? (provider === 'openrouter'
          ? this.config.get<string>('OPENROUTER_TEXT_MODEL', 'meta-llama/llama-3.3-70b-instruct:free')
          : provider === 'replicate'
            ? this.config.get<string>('REPLICATE_TEXT_MODEL', 'ibm-granite/granite-3.1-8b-instruct')
            : null);
      const model = execution.rows[0]?.model ?? configuredModel;
      const outputMetadata = hasRawModelResponse || hasServerExtracted
        ? {
            ...(hasRawModelResponse ? { rawModelResponse } : {}),
            serverExtracted: hasServerExtracted ? serverExtracted : output,
          }
        : this.stageOutput(output);
      await this.database.query(
        "UPDATE generation_stage_runs SET status = 'completed', model = $2, output_metadata = $3::jsonb, finished_at = now() WHERE id = $1",
        [stageId, model, JSON.stringify(outputMetadata)],
      );
      await this.audit(this.database, 'generation.updated', runId, { stage, status: 'completed', output: this.stageOutput(output) });
      return output;
    } catch (error) {
      const outputMetadata: Record<string, unknown> = {};
      if (hasRawModelResponse) outputMetadata.rawModelResponse = rawModelResponse;
      if (hasServerExtracted) outputMetadata.serverExtracted = serverExtracted;
      if (isRecord(error) && Array.isArray(error.issues)) outputMetadata.validationErrors = error.issues;
      await this.database.query(
        "UPDATE generation_stage_runs SET status = 'failed', error_message = $2, output_metadata = $3::jsonb, finished_at = now() WHERE id = $1",
        [stageId, safeErrorMessage(error), JSON.stringify(outputMetadata)],
      );
      await this.audit(this.database, 'generation.updated', runId, {
        stage,
        status: 'failed',
        error: safeErrorMessage(error),
        output: outputMetadata,
      });
      throw error;
    }
  }

  private stageOutput(value: unknown): unknown {
    if (isRecord(value) && typeof value.fullText === 'string') {
      return {
        title: value.title,
        author: value.author,
        chapterCount: Array.isArray(value.chapters) ? value.chapters.length : 0,
        totalWords: value.totalWords,
        totalCharacters: value.totalCharacters,
        textPersistedOnRun: true,
      };
    }
    if (typeof value === 'object' && value !== null && 'title' in value && 'slides' in value) {
      const story = value as { title: string; slides: unknown[] };
      return { title: story.title, slideCount: story.slides.length };
    }
    if (typeof value === 'object' && value !== null && 'topic' in value) {
      return { topic: (value as { topic: string }).topic };
    }
    if (Array.isArray(value)) return { itemCount: value.length };
    if (typeof value === 'object' && value !== null && 'scores' in value) {
      return { scores: (value as { scores: unknown }).scores };
    }
    return value;
  }

  private combineDiagnostics(first: ReviewDiagnostic[], second: ReviewDiagnostic[]): ReviewDiagnostic[] {
    const unique = new Map<string, ReviewDiagnostic>();
    for (const diagnostic of [...first, ...second]) {
      const key = diagnostic.code + ':' + String(diagnostic.slideOrder ?? 0) + ':' + String(diagnostic.panelOrder ?? 0);
      const previous = unique.get(key);
      if (!previous || diagnostic.severity === 'blocking') unique.set(key, diagnostic);
    }
    return Array.from(unique.values());
  }

  private serializeRun(run: GenerationRunRow) {
    return {
      id: run.id,
      requestKey: run.request_key,
      textProvider: run.text_provider,
      textModel: run.text_model,
      storySource: isRecord(run.input?.storySource)
        ? {
            type: 'ficbook',
            workId: String(run.input.storySource.workId ?? ''),
            title: isRecord(run.input.storySourceMetadata) ? run.input.storySourceMetadata.title ?? null : null,
          }
        : null,
      quotaDate: run.quota_date,
      quotaConsumed: run.quota_consumed,
      status: run.status,
      currentStage: run.current_stage,
      brief: run.brief,
      idea: run.idea,
      storyDraft: run.story_draft,
      editorialReview: run.editorial_review,
      imagePrompts: run.image_prompts ?? [],
      story: run.story,
      diagnostics: run.diagnostics ?? [],
      imagesApproved: run.images_approved,
      pauseRequested: run.pause_requested,
      pauseReason: run.pause_reason,
      contentItemId: run.content_item_id,
      error: run.error_message,
      retryCount: run.retry_count,
      nextRetryAt: toIso(run.next_retry_at),
      createdAt: toIso(run.created_at),
      startedAt: toIso(run.started_at),
      completedAt: toIso(run.completed_at),
      updatedAt: toIso(run.updated_at),
    };
  }

  private async audit(client: Pool | PoolClient, eventType: string, runId: string, metadata: Record<string, unknown>) {
    await client.query(
      'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
      [eventType, 'generation_run', runId, JSON.stringify(metadata)],
    );
  }
}
