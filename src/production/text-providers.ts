import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { comicStorySchema, reviewDiagnosticsSchema } from './story.schema';
import Replicate from 'replicate';
import type {
  ComicStory,
  GeneratedImage,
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
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateStory(brief: string): Promise<ComicStory> {
    const content = await this.complete(STORY_INSTRUCTIONS, 'Comic brief:\n' + brief, 4096);
    return comicStorySchema.parse(extractJson(content));
  }

  async critiqueStory(story: ComicStory): Promise<ReviewDiagnostic[]> {
    const content = await this.complete(
      'Review comic continuity. Return JSON with a diagnostics array; each diagnostic has code, severity (warning or blocking), message, and optional panelOrder. Focus on causal continuity, motivations, intermediate actions, spatial/time transitions, object continuity, consent/social boundaries and character reactions. Do not flag stylistic preferences.',
      JSON.stringify(story), 2048,
    );
    const value = extractJson(content);
    if (typeof value !== 'object' || value === null || !('diagnostics' in value)) {
      throw new Error('Replicate critic returned no diagnostics array');
    }
    return reviewDiagnosticsSchema.parse(value.diagnostics);
  }

  async reviseStory(story: ComicStory, diagnostics: ReviewDiagnostic[]): Promise<ComicStory> {
    const content = await this.complete(
      STORY_INSTRUCTIONS + ' Revise the supplied story to resolve every blocking diagnostic while preserving its premise and characters.',
      JSON.stringify({ story, diagnostics }), 4096,
    );
    return comicStorySchema.parse(extractJson(content));
  }

  private async complete(systemPrompt: string, prompt: string, maxTokens: number): Promise<string> {
    const model = this.config.get<string>('REPLICATE_TEXT_MODEL', 'ibm-granite/granite-3.1-8b-instruct') as Parameters<Replicate['run']>[0];
    const output: unknown = await this.getClient().run(model, {
      input: { prompt, system_prompt: systemPrompt, temperature: 0.6, max_tokens: maxTokens, min_tokens: 0, top_p: 0.9, top_k: 50 },
      wait: { mode: 'block', interval: 1_000, timeout: 180_000 },
    });
    return outputText(output);
  }

  private getClient(): Replicate {
    if (this.client) return this.client;
    const token = this.config.get<string>('REPLICATE_API_TOKEN');
    if (!token) throw new ServiceUnavailableException('REPLICATE_API_TOKEN is required to generate comic text. Add it to the application environment.');
    this.client = new Replicate({ auth: token });
    return this.client;
  }
}

@Injectable()
export class ReplicateImageGenerationProvider implements ImageGenerationProvider {
  private client?: Replicate;
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateImage(prompt: string): Promise<GeneratedImage> {
    const model = this.config.get<string>('REPLICATE_IMAGE_MODEL', 'kwaivgi/kling-v4-image') as Parameters<Replicate['run']>[0];
    const resolution = this.config.get<'2k'>('REPLICATE_IMAGE_RESOLUTION', '2k');
    const aspectRatio = this.config.get<string>('REPLICATE_IMAGE_ASPECT_RATIO', 'auto');
    const output: unknown = await this.getClient().run(model, {
      input: { prompt, result_type: 'single', num_images: 1, resolution, aspect_ratio: aspectRatio },
      wait: { mode: 'block', interval: 1_000, timeout: 300_000 },
    });
    const first = Array.isArray(output) ? output[0] : output;
    if (typeof first !== 'object' || first === null || !('blob' in first) || typeof first.blob !== 'function') {
      throw new Error('Kling returned no downloadable image file');
    }
    const blob = await first.blob();
    const bytes = Buffer.from(await blob.arrayBuffer());
    const metadata = inspectImage(bytes);
    return { bytes, mimeType: metadata.mimeType };
  }

  private getClient(): Replicate {
    if (this.client) return this.client;
    const token = this.config.get<string>('REPLICATE_API_TOKEN');
    if (!token) throw new ServiceUnavailableException('REPLICATE_API_TOKEN is required to generate comic images. Add it to the application environment.');
    this.client = new Replicate({ auth: token });
    return this.client;
  }
}

