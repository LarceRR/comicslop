import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import sharp from 'sharp';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import Replicate from 'replicate';
import {
  comicDraftSchema,
  comicIdeaSchema,
  comicStorySchema,
  editorialReviewSchema,
  imagePromptsSchema,
} from './story.schema';
import type {
  ComicDraft,
  ComicIdea,
  GeneratedImage,
  GenerationPromptContext,
  ImageGenerationProvider,
  ReviewDiagnostic,
  TextGenerationProvider,
} from './production.types';
import { inspectImage } from '../media/media.service';

const IDEA_INSTRUCTIONS = [
  'You are a social-comic idea strategist.',
  'Invent one original, specific, human and emotionally resonant social-comic idea. Choose freely among everyday life, sadness, nostalgia, generational differences, family, friendship, injustice, social conflict, hurt, kindness, solidarity, or a hopeful moment.',
  'Avoid generic moralizing, cliches, rage bait, stereotypes and copied viral plots. Prefer a recognizable situation with a concrete human contradiction.',
  'Return strict JSON only with: topic, audience, emotionalTone, hook, conflict, coreMessage, sharePotential.',
  'Do not write slides or image prompts yet.',
].join(' ');

const STORY_INSTRUCTIONS = [
  'You are an experienced comic screenwriter.',
  'Expand the supplied idea into a complete, emotionally coherent comic of 3 to 6 slides. Every slide MUST contain exactly two panels: panel 1 is the upper panel and panel 2 is the lower panel.',
  'Return strict JSON only: title, caption, premise, intendedEmotion, characters, visualBible, slides.',
  'Every character must have id, name, goal, traits, appearance and clothing. Keep ids stable.',
  'visualBible must define artStyle, palette, mood, composition and renderingRules.',
  'Each slide has order and panels. Each panel has order (1 or 2), location, time, actorIds, action, reaction, dialogue (array of {speakerId,text}), caption, cause, effect, transition, visibleObjects, objectChanges, interactions, outcome, visualDescription.',
  'Make every event causally connected. Do not skip intermediate actions, motivations or object handoffs. Explain changes of place or time. Ensure every line of dialogue belongs to a character actually present.',
  'Build a compelling first-slide hook, progressive development, a believable turn and a satisfying ending. Keep the story drawable as exactly two clear images within each 9:16 slide.',
  'Do not include image prompts. Do not describe more than six slides. Return valid JSON without markdown fences.',
].join(' ');

const EDITOR_INSTRUCTIONS = [
  'You are the chief editor of a professional social-comic studio. Do not rubber-stamp a weak story.',
  'Audit the hook, story development, plot turn, cause and effect, logic, transitions, motivations, character consistency, object continuity, clarity of two-panel composition, natural dialogue and emotional ending.',
  'You MUST return a corrected complete story in the same schema even when the input is already strong. Improve weak elements, remove contradictions, fill missing causal links and rewrite unnatural dialogue.',
  'Score hook, storyDevelopment, plotTurn, logic, transitions, characterConsistency, ending and visualClarity from 0 to 10. A score of 8 means good and publishable; do not inflate scores.',
  'Return diagnostics with code, severity (warning or blocking), message, and optional slideOrder/panelOrder. Any unresolved logical break, missing motivation, unexplained transition, inconsistent character/object, malformed panel or weak hook/ending is blocking.',
  'Return strict JSON only: story, scores, diagnostics, editorialNotes. No markdown fences.',
].join(' ');

const IMAGE_PROMPT_INSTRUCTIONS = [
  'You are a senior comic storyboard artist and image-prompt engineer.',
  'Convert the approved story and visual bible into one self-contained image prompt for EACH slide. Return strict JSON only with slides: [{order,prompt}]. Do not change the story or invent events.',
  'Each prompt must instruct a single vertical 9:16 finished comic page containing EXACTLY TWO stacked panels: upper panel shows slide panel 1, lower panel shows slide panel 2. Make the horizontal division visually clear and keep both panels fully inside the image.',
  'Include precise art style, palette, mood, environment, lighting, character appearance and clothing, posture, facial expression, camera angle, composition, foreground/background, continuity with the previous slide, and exact speech balloon placement. Include the exact Russian dialogue and speaker association from the script; do not paraphrase dialogue.',
  'Describe the upper and lower panel separately, including the action and reaction. Reserve safe space for speech bubbles without obscuring faces or important action. No title card, no extra panels, no third strip, no watermark, no UI, no logo.',
  'Each prompt must be detailed, production-ready and self-contained. Return exactly as many prompts as there are slides, in contiguous order. Return valid JSON only.',
].join(' ');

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
    "INSERT INTO prompt_executions (prompt_id, version_id, generation_run_id, actual_prompt, model, input_variables, parameters, result_reference) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8) RETURNING id",
    [
      prompt.prompt_id,
      prompt.version_id,
      context?.generationRunId ?? null,
      actualPrompt,
      model,
      JSON.stringify(variables),
      JSON.stringify(parameters),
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
  if (Array.isArray(output) && output.every((part) => typeof part === 'string')) return output.join('');
  throw new Error('Replicate text model returned an unexpected output shape');
}

@Injectable()
export class ReplicateTextGenerationProvider implements TextGenerationProvider {
  private client?: Replicate;
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(DATABASE_POOL) private readonly database: Pool,
  ) {}

  async generateIdea(brief: string, context?: GenerationPromptContext): Promise<ComicIdea> {
    const content = await this.complete('Idea generation', IDEA_INSTRUCTIONS, 'Creative brief:\n' + brief, 1800, { brief }, context);
    return comicIdeaSchema.parse(extractJson(content));
  }

  async developStory(idea: ComicIdea, context?: GenerationPromptContext): Promise<ComicDraft> {
    const content = await this.complete('Story development', STORY_INSTRUCTIONS, 'Approved concept:\n' + JSON.stringify(idea), 7000, { idea }, context);
    return comicDraftSchema.parse(extractJson(content));
  }

  async reviewAndImproveStory(
    story: ComicDraft,
    diagnostics: ReviewDiagnostic[],
    context?: GenerationPromptContext,
  ) {
    const content = await this.complete(
      'Editorial review',
      EDITOR_INSTRUCTIONS,
      JSON.stringify({ story, previousDiagnostics: diagnostics }),
      8000,
      { story, diagnostics },
      context,
    );
    return editorialReviewSchema.parse(extractJson(content));
  }

  async createImagePrompts(story: ComicDraft, context?: GenerationPromptContext) {
    const content = await this.complete(
      'Image prompt engineering',
      IMAGE_PROMPT_INSTRUCTIONS,
      JSON.stringify(story),
      9000,
      { story },
      context,
    );
    const value = imagePromptsSchema.parse(extractJson(content));
    if (value.slides.length !== story.slides.length || value.slides.some((slide, index) => slide.order !== index + 1)) {
      throw new Error('Prompt engineer must return one ordered image prompt per comic slide');
    }
    return value.slides;
  }

  private async complete(
    category: string,
    fallbackInstructions: string,
    prompt: string,
    maxTokens: number,
    variables: Record<string, unknown>,
    context?: GenerationPromptContext,
  ): Promise<string> {
    const defaultModel = this.config.get<string>('REPLICATE_TEXT_MODEL', 'ibm-granite/granite-3.1-8b-instruct');
    const template = await activePrompt(this.database, category);
    const systemPrompt = template ? renderTemplate(template.prompt_text, variables) : fallbackInstructions;
    const model = (template?.model?.trim() || defaultModel) as Parameters<Replicate['run']>[0];
    const parameters = { temperature: 0.55, max_tokens: maxTokens, min_tokens: 0, top_p: 0.9, top_k: 50 };
    const actualPrompt = 'SYSTEM:\n' + systemPrompt + '\n\nUSER:\n' + prompt;
    const executionId = template
      ? await startPromptExecution(this.database, template, model, actualPrompt, variables, parameters, context)
      : undefined;
    const startedAt = Date.now();
    try {
      const output: unknown = await this.getClient().run(model, {
        input: { prompt: actualPrompt, ...parameters },
        wait: { mode: 'block', interval: 1_000, timeout: 240_000 },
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
    if (!token) throw new ServiceUnavailableException('REPLICATE_API_TOKEN is required to generate comic text.');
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
    const model = (this.config.get<string>('REPLICATE_IMAGE_MODEL', 'kwaivgi/kling-v4-image')) as Parameters<Replicate['run']>[0];
    const template = await activePrompt(this.database, 'Image generation');
    const imagePrompt = template ? renderTemplate(template.prompt_text, { image_prompt: prompt }) : prompt;
    const finalPrompt = imagePrompt.includes(prompt) ? imagePrompt : imagePrompt + '\n\nVisual direction: ' + prompt;
    const parameters = { result_type: 'single', num_images: 1, resolution: '2k', aspect_ratio: '9:16' };
    const executionId = template
      ? await startPromptExecution(this.database, template, model, finalPrompt, { image_prompt: prompt }, parameters, context)
      : undefined;
    const startedAt = Date.now();
    try {
      const output: unknown = await this.getClient().run(model, {
        input: { prompt: finalPrompt, ...parameters },
        wait: { mode: 'block', interval: 1_000, timeout: 300_000 },
      });
      const first = Array.isArray(output) ? output[0] : output;
      if (typeof first !== 'object' || first === null || !('blob' in first) || typeof first.blob !== 'function') {
        throw new Error('Kling returned no downloadable image file');
      }
      const blob = await (first.blob as () => Promise<Blob>)();
      const rawBytes = Buffer.from(await blob.arrayBuffer());
      const metadata = inspectImage(rawBytes);
      const bytes = await sharp(rawBytes)
        .resize(1024, 1792, { fit: 'cover', position: 'centre' })
        .png()
        .toBuffer();
      await finishPromptExecution(this.database, executionId, startedAt, 'completed');
      return { bytes, mimeType: 'image/png' };
    } catch (error) {
      await finishPromptExecution(this.database, executionId, startedAt, 'failed');
      throw error;
    }
  }

  private getClient(): Replicate {
    if (this.client) return this.client;
    const token = this.config.get<string>('REPLICATE_API_TOKEN');
    if (!token) throw new ServiceUnavailableException('REPLICATE_API_TOKEN is required to generate comic images.');
    this.client = new Replicate({ auth: token });
    return this.client;
  }
}
