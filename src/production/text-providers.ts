import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { comicStorySchema, reviewDiagnosticsSchema } from './story.schema';
import Replicate from 'replicate';
import type {
  ComicStory,
  GeneratedImage,
  GenerationPromptContext,
  ImageGenerationProvider,
  ReviewDiagnostic,
  TextGenerationProvider,
} from './production.types';
import { inspectImage } from '../media/media.service';

export const STORY_PROMPT_VERSION = 'comic-story-v1';

const STORY_INSTRUCTIONS = [
  'Create an original short comic story as strict JSON.',
  'Required JSON keys: title, caption, premise, characters, panels.',
  'Use 3 to 10 panels. Character objects: id, name, goal, traits.',
  'Each panel must have: order (1-based), location, time, actorIds, action, reaction, dialogue, caption, cause, effect, transition, visibleObjects, objectChanges, interactions, imagePrompt, outcome.',
  'objectChanges contains objectId, change (introduced, removed, handed_over, consumed, recovered, used), explanation.',
  'interactions contain kind (none, physical_contact, privacy, personal_data, intimate), consent (boolean), description.',
  'Every action must have an understandable motivation, cause and consequence.',
  'Explain every location/time transition with a concrete movement or event.',
  'Keep visible object continuity: explicitly introduce, remove, transfer or consume objects.',
  'Respect consent, privacy and personal boundaries. Do not depict non-consensual contact or privacy violations as acceptable.',
  'Keep characters, clothing and props visually consistent across imagePrompt values.',
  'Do not omit intermediate actions necessary to understand the plot.',
].join(' ');

const CRITIQUE_INSTRUCTIONS =
  'Review comic continuity. Return JSON with a diagnostics array; each diagnostic has code, severity (warning or blocking), message, and optional panelOrder. Focus on causal continuity, motivations, intermediate actions, spatial/time transitions, object continuity, consent/social boundaries and character reactions. Do not flag stylistic preferences.';
const REVISION_INSTRUCTIONS =
  STORY_INSTRUCTIONS +
  ' Revise the supplied story to resolve every blocking diagnostic while preserving its premise and characters.';

interface ActivePromptRow {
  prompt_id: string;
  version_id: string;
  prompt_text: string;
  model: string | null;
}

function renderTemplate(template: string, variables: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const value = variables[key];
    if (value === undefined || value === null) return '';
    return typeof value === 'string' ? value : JSON.stringify(value);
  });
}

async function activePrompt(database: Pool, category: string): Promise<ActivePromptRow | null> {
  const result = await database.query<ActivePromptRow>(
    "SELECT p.id AS prompt_id, v.id AS version_id, v.prompt_text, COALESCE(v.model, p.model) AS model FROM prompt_templates p JOIN prompt_versions v ON v.id = p.active_version_id WHERE p.category = $1 AND p.status = 'active' ORDER BY p.updated_at DESC, v.version DESC LIMIT 1",
    [category],
  );
  return result.rows[0] ?? null;
}

async function startPromptExecution(
  database: Pool,
  prompt: ActivePromptRow,
  model: string,
  actualPrompt: string,
  variables: Record<string, unknown>,
  parameters: Record<string, unknown>,
  context?: GenerationPromptContext,
): Promise<string> {
  const result = await database.query<{ id: string }>(
    'INSERT INTO prompt_executions (prompt_id, version_id, generation_run_id, actual_prompt, model, input_variables, parameters, result_reference) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8) RETURNING id',
    [
      prompt.prompt_id,
      prompt.version_id,
      context?.generationRunId ?? null,
      actualPrompt,
      model,
      JSON.stringify(variables),
      JSON.stringify({ ...parameters, outcome: 'running' }),
      context ? context.generationRunId + ':' + context.stage : null,
    ],
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error('Unable to persist the prompt execution snapshot');
  await database.query(
    'UPDATE prompt_templates SET usage_count = usage_count + 1, updated_at = now() WHERE id = $1',
    [prompt.prompt_id],
  );
  return id;
}

async function finishPromptExecution(
  database: Pool,
  executionId: string | undefined,
  startedAt: number,
  outcome: 'completed' | 'failed',
): Promise<void> {
  if (!executionId) return;
  await database.query(
    'UPDATE prompt_executions SET duration_ms = $2, parameters = parameters || $3::jsonb WHERE id = $1',
    [executionId, Math.max(0, Date.now() - startedAt), JSON.stringify({ outcome })],
  );
}

function extractJson(content: string): unknown {
  let cleaned = content.trim();
  const marker = String.fromCharCode(96).repeat(3);
  if (cleaned.startsWith(marker)) {
    const lineBreak = cleaned.indexOf('\n');
    cleaned = lineBreak >= 0 ? cleaned.slice(lineBreak + 1) : cleaned.slice(marker.length);
  }
  if (cleaned.endsWith(marker)) cleaned = cleaned.slice(0, -marker.length);
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Text provider did not return a JSON object');
  return JSON.parse(cleaned.slice(start, end + 1)) as unknown;
}

function outputText(output: unknown): string {
  if (typeof output === 'string') return output;
  if (Array.isArray(output) && output.every((part) => typeof part === 'string'))
    return output.join('');
  throw new Error('Replicate text model returned an unexpected output shape');
}

@Injectable()
export class ReplicateTextGenerationProvider implements TextGenerationProvider {
  private client?: Replicate;
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(DATABASE_POOL) private readonly database: Pool,
  ) {}

  async generateStory(brief: string, context?: GenerationPromptContext): Promise<ComicStory> {
    const content = await this.complete(
      'Story generation',
      STORY_INSTRUCTIONS,
      'Comic brief:\n' + brief,
      4096,
      { brief },
      context,
    );
    return comicStorySchema.parse(extractJson(content));
  }

  async critiqueStory(
    story: ComicStory,
    context?: GenerationPromptContext,
  ): Promise<ReviewDiagnostic[]> {
    const content = await this.complete(
      'Story critique',
      CRITIQUE_INSTRUCTIONS,
      JSON.stringify(story),
      2048,
      { story },
      context,
    );
    const value = extractJson(content);
    if (typeof value !== 'object' || value === null || !('diagnostics' in value)) {
      throw new Error('Replicate critic returned no diagnostics array');
    }
    return reviewDiagnosticsSchema.parse(value.diagnostics);
  }

  async reviseStory(
    story: ComicStory,
    diagnostics: ReviewDiagnostic[],
    context?: GenerationPromptContext,
  ): Promise<ComicStory> {
    const content = await this.complete(
      'Story revision',
      REVISION_INSTRUCTIONS,
      JSON.stringify({ story, diagnostics }),
      4096,
      { story, diagnostics },
      context,
    );
    return comicStorySchema.parse(extractJson(content));
  }

  private async complete(
    category: string,
    fallbackInstructions: string,
    prompt: string,
    maxTokens: number,
    variables: Record<string, unknown>,
    context?: GenerationPromptContext,
  ): Promise<string> {
    const defaultModel = this.config.get<string>(
      'REPLICATE_TEXT_MODEL',
      'ibm-granite/granite-3.1-8b-instruct',
    );
    const template = await activePrompt(this.database, category);
    const systemPrompt = template
      ? renderTemplate(template.prompt_text, variables)
      : fallbackInstructions;
    const model = (template?.model?.trim() || defaultModel) as Parameters<Replicate['run']>[0];
    const parameters = {
      temperature: 0.6,
      max_tokens: maxTokens,
      min_tokens: 0,
      top_p: 0.9,
      top_k: 50,
    };
    const actualPrompt = 'SYSTEM:\n' + systemPrompt + '\n\nUSER:\n' + prompt;
    const executionId = template
      ? await startPromptExecution(
          this.database,
          template,
          model,
          actualPrompt,
          variables,
          parameters,
          context,
        )
      : undefined;
    const startedAt = Date.now();
    try {
      const output: unknown = await this.getClient().run(model, {
        input: { prompt: actualPrompt, ...parameters },
        wait: { mode: 'block', interval: 1_000, timeout: 180_000 },
      });
      await finishPromptExecution(this.database, executionId, startedAt, 'completed');
      return outputText(output);
    } catch (error) {
      await finishPromptExecution(this.database, executionId, startedAt, 'failed');
      throw error;
    }
  }

  private getClient(): Replicate {
    if (this.client) return this.client;
    const token = this.config.get<string>('REPLICATE_API_TOKEN');
    if (!token)
      throw new ServiceUnavailableException(
        'REPLICATE_API_TOKEN is required to generate comic text. Add it to the application environment.',
      );
    this.client = new Replicate({ auth: token });
    return this.client;
  }
}

@Injectable()
export class ReplicateImageGenerationProvider implements ImageGenerationProvider {
  private client?: Replicate;
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(DATABASE_POOL) private readonly database: Pool,
  ) {}

  async generateImage(prompt: string, context?: GenerationPromptContext): Promise<GeneratedImage> {
    const defaultModel = this.config.get<string>('REPLICATE_IMAGE_MODEL', 'kwaivgi/kling-v4-image');
    const template = await activePrompt(this.database, 'Image generation');
    const imagePrompt = template
      ? renderTemplate(template.prompt_text, { image_prompt: prompt })
      : prompt;
    const finalPrompt = imagePrompt.includes(prompt)
      ? imagePrompt
      : imagePrompt + '\n\nVisual prompt: ' + prompt;
    const model = (template?.model?.trim() || defaultModel) as Parameters<Replicate['run']>[0];
    const resolution = this.config.get<'2k'>('REPLICATE_IMAGE_RESOLUTION', '2k');
    const aspectRatio = this.config.get<string>('REPLICATE_IMAGE_ASPECT_RATIO', 'auto');
    const parameters = {
      result_type: 'single',
      num_images: 1,
      resolution,
      aspect_ratio: aspectRatio,
    };
    const executionId = template
      ? await startPromptExecution(
          this.database,
          template,
          model,
          finalPrompt,
          { image_prompt: prompt },
          parameters,
          context,
        )
      : undefined;
    const startedAt = Date.now();
    try {
      const output: unknown = await this.getClient().run(model, {
        input: { prompt: finalPrompt, ...parameters },
        wait: { mode: 'block', interval: 1_000, timeout: 300_000 },
      });
      const first = Array.isArray(output) ? output[0] : output;
      if (
        typeof first !== 'object' ||
        first === null ||
        !('blob' in first) ||
        typeof first.blob !== 'function'
      ) {
        throw new Error('Kling returned no downloadable image file');
      }
      const blob = await first.blob();
      const bytes = Buffer.from(await blob.arrayBuffer());
      const metadata = inspectImage(bytes);
      await finishPromptExecution(this.database, executionId, startedAt, 'completed');
      return { bytes, mimeType: metadata.mimeType };
    } catch (error) {
      await finishPromptExecution(this.database, executionId, startedAt, 'failed');
      throw error;
    }
  }

  private getClient(): Replicate {
    if (this.client) return this.client;
    const token = this.config.get<string>('REPLICATE_API_TOKEN');
    if (!token)
      throw new ServiceUnavailableException(
        'REPLICATE_API_TOKEN is required to generate comic images. Add it to the application environment.',
      );
    this.client = new Replicate({ auth: token });
    return this.client;
  }
}
