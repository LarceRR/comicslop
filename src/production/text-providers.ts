import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { comicStorySchema, reviewDiagnosticsSchema } from './story.schema';
import type {
  ComicStory,
  GeneratedImage,
  ImageGenerationProvider,
  ReviewDiagnostic,
  TextGenerationProvider,
} from './production.types';
import { inspectImage } from '../media/media.service';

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
  const marker = String.fromCharCode(96).repeat(3);
  const cleaned = content.trim()
    .replace(new RegExp('^' + marker + '(?:json)?' + String.fromCharCode(92) + 's*', 'i'), '')
    .replace(new RegExp(String.fromCharCode(92) + 's*' + marker + '
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Text provider did not return a JSON object');
  return JSON.parse(cleaned.slice(start, end + 1)) as unknown;
}

async function chatCompletion(config: ConfigService, system: string, prompt: string): Promise<string> {
  const apiKey = config.get<string>('QWEN_API_KEY');
  const baseUrl = config.get<string>('QWEN_TEXT_BASE_URL');
  if (!apiKey || !baseUrl) {
    throw new ServiceUnavailableException('Qwen text provider is selected but QWEN_API_KEY or QWEN_TEXT_BASE_URL is missing');
  }
  const endpoint = baseUrl.endsWith('/chat/completions')
    ? baseUrl
    : baseUrl.replace(new RegExp('/ + '/chat/completions';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: config.get<string>('QWEN_TEXT_MODEL', 'qwen-plus'),
      temperature: 0.6,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const result: unknown = await response.json();
  if (!response.ok) throw new Error('Qwen text request failed with HTTP ' + String(response.status));
  if (typeof result !== 'object' || result === null || !('choices' in result) || !Array.isArray(result.choices)) {
    throw new Error('Qwen text response has an unexpected shape');
  }
  const first: unknown = result.choices[0];
  if (typeof first !== 'object' || first === null || !('message' in first) ||
      typeof first.message !== 'object' || first.message === null ||
      !('content' in first.message) || typeof first.message.content !== 'string') {
    throw new Error('Qwen text response did not contain message content');
  }
  return first.message.content;
}

@Injectable()
export class MockTextGenerationProvider implements TextGenerationProvider {
  async generateStory(brief: string): Promise<ComicStory> {
    const seed = createHash('sha1').update(brief).digest('hex').slice(0, 6);
    return comicStorySchema.parse({
      title: 'The Lost Clock ' + seed,
      caption: brief.slice(0, 400),
      premise: 'A careful station keeper helps a traveller return a misplaced brass clock before the final train leaves.',
      characters: [
        { id: 'mira', name: 'Mira', goal: 'Return the misplaced brass clock to the station keeper before the last train departs.', traits: ['observant', 'patient'] },
        { id: 'keeper', name: 'The keeper', goal: 'Recover the clock and keep the station ready for the final departure.', traits: ['kind', 'methodical'] },
      ],
      panels: [
        {
          order: 1, location: 'Quiet railway platform', time: 'Late afternoon',
          actorIds: ['mira'], action: 'Mira notices a brass clock resting beneath the platform bench and carefully picks it up.',
          reaction: 'She checks the empty platform and decides to find its owner.',
          dialogue: ['Mira: Someone must be looking for this.'], caption: 'An unexpected find.',
          cause: 'A glint beneath the bench catches Mira attention.', effect: 'The clock is now in Mira hands and needs to be returned.',
          transition: '', visibleObjects: ['brass clock'], objectChanges: [
            { objectId: 'brass clock', change: 'introduced', explanation: 'Mira discovers the clock under the bench and picks it up.' },
          ], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel, railway platform in late afternoon, Mira with a mustard scarf finding a small brass pocket clock under a bench, consistent character design.',
          outcome: 'Mira decides to ask the station keeper for help.',
        },
        {
          order: 2, location: 'Quiet railway platform', time: 'Late afternoon',
          actorIds: ['mira', 'keeper'], action: 'Mira walks to the station window and shows the clock to the keeper, who recognizes the engraved initials.',
          reaction: 'The keeper relaxes and explains that a passenger left it behind moments earlier.',
          dialogue: ['Keeper: I know who this belongs to.'], caption: 'A familiar engraving.',
          cause: 'Mira asks the keeper whether the clock belongs to someone at the station.', effect: 'The initials identify the passenger who lost it.',
          transition: 'Mira crosses the platform to the nearby station window while keeping the clock in her hand.',
          visibleObjects: ['brass clock'], objectChanges: [], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel at the same railway station window, Mira in the same mustard scarf showing the brass pocket clock to the station keeper, keep the same clock design.',
          outcome: 'The keeper points Mira toward the waiting passenger near the gate.',
        },
        {
          order: 3, location: 'Station exit gate', time: 'Late afternoon',
          actorIds: ['mira', 'keeper'], action: 'The keeper accompanies Mira to the gate, where the passenger confirms the initials and accepts the clock.',
          reaction: 'The passenger smiles with relief as Mira waves goodbye.',
          dialogue: ['Passenger: I thought it was gone for good.'], caption: 'Back where it belongs.',
          cause: 'The keeper knows where the passenger is waiting and guides Mira to the gate.', effect: 'The clock returns to its owner before the final train.',
          transition: 'Mira and the keeper walk together from the station window to the nearby exit gate.',
          visibleObjects: [], objectChanges: [
            { objectId: 'brass clock', change: 'handed_over', explanation: 'Mira gives the clock to the passenger after the passenger confirms the engraved initials.' },
          ], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel by the station exit gate, Mira and keeper watch a relieved passenger holding the same brass pocket clock, consistent outfits and warm late-afternoon light.',
          outcome: 'The passenger leaves with the clock and Mira returns to the platform knowing it reached its owner.',
        },
      ],
    });
  }

  async critiqueStory(): Promise<ReviewDiagnostic[]> {
    return [];
  }

  async reviseStory(story: ComicStory): Promise<ComicStory> {
    return story;
  }
}

@Injectable()
export class QwenTextGenerationProvider implements TextGenerationProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateStory(brief: string): Promise<ComicStory> {
    const content = await chatCompletion(this.config, STORY_INSTRUCTIONS, 'Comic brief:\\n' + brief);
    return comicStorySchema.parse(extractJson(content));
  }

  async critiqueStory(story: ComicStory): Promise<ReviewDiagnostic[]> {
    const content = await chatCompletion(
      this.config,
      'Review comic continuity. Return JSON with a diagnostics array; each diagnostic has code, severity (warning or blocking), message, and optional panelOrder. Focus on causal continuity, motivations, intermediate actions, spatial/time transitions, object continuity, consent/social boundaries and character reactions. Do not flag stylistic preferences.',
      JSON.stringify(story),
    );
    const value = extractJson(content);
    if (typeof value !== 'object' || value === null || !('diagnostics' in value)) {
      throw new Error('Qwen critic returned no diagnostics array');
    }
    return reviewDiagnosticsSchema.parse(value.diagnostics);
  }

  async reviseStory(story: ComicStory, diagnostics: ReviewDiagnostic[]): Promise<ComicStory> {
    const content = await chatCompletion(
      this.config,
      STORY_INSTRUCTIONS + ' Revise the supplied story to resolve every blocking diagnostic while preserving its premise and characters.',
      JSON.stringify({ story, diagnostics }),
    );
    return comicStorySchema.parse(extractJson(content));
  }
}

const MOCK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=',
  'base64',
);

@Injectable()
export class MockImageGenerationProvider implements ImageGenerationProvider {
  async generateImage(_prompt: string): Promise<GeneratedImage> {
    return { bytes: MOCK_PNG, mimeType: 'image/png' };
  }
}

interface DashScopeGenerationResponse {
  output?: { task_id?: string; task_status?: string };
  message?: string;
}
interface DashScopeTaskResponse {
  output?: {
    task_status?: string;
    results?: Array<{ url?: string }>;
    message?: string;
  };
  message?: string;
}

@Injectable()
export class QwenImageGenerationProvider implements ImageGenerationProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateImage(prompt: string): Promise<GeneratedImage> {
    const apiKey = this.config.get<string>('QWEN_API_KEY');
    const endpoint = this.config.get<string>('QWEN_IMAGE_ENDPOINT');
    if (!apiKey || !endpoint) {
      throw new ServiceUnavailableException('Qwen image provider is selected but QWEN_API_KEY or QWEN_IMAGE_ENDPOINT is missing');
    }
    const generation = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-DashScope-Async': 'enable',
      },
      body: JSON.stringify({
        model: this.config.get<string>('QWEN_IMAGE_MODEL', 'qwen-image-3.0'),
        input: { prompt },
        parameters: { size: '1024*1024', n: 1 },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const initial = await this.parseResponse<DashScopeGenerationResponse>(generation);
    const taskId = initial.output?.task_id;
    if (!taskId) throw new Error(initial.message ?? 'Qwen image API did not return a task ID');

    const tasksEndpoint = this.config.get<string>('QWEN_IMAGE_TASKS_ENDPOINT');
    const taskUrl = tasksEndpoint
      ? tasksEndpoint.replace(new RegExp('/ + '/' + encodeURIComponent(taskId)
      : new URL('/api/v1/tasks/' + encodeURIComponent(taskId), new URL(endpoint)).toString();
    const deadline = Date.now() + 180_000;
    let imageUrl: string | undefined;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      const poll = await fetch(taskUrl, {
        headers: { Authorization: 'Bearer ' + apiKey },
        signal: AbortSignal.timeout(20_000),
      });
      const result = await this.parseResponse<DashScopeTaskResponse>(poll);
      const status = result.output?.task_status;
      if (status === 'SUCCEEDED') {
        imageUrl = result.output?.results?.[0]?.url;
        break;
      }
      if (status === 'FAILED' || status === 'CANCELED') {
        throw new Error(result.output?.message ?? 'Qwen image task failed');
      }
    }
    if (!imageUrl) throw new Error('Qwen image generation timed out');
    const imageResponse = await fetch(imageUrl, { signal: AbortSignal.timeout(30_000) });
    if (!imageResponse.ok) throw new Error('Could not download Qwen generated image');
    const bytes = Buffer.from(await imageResponse.arrayBuffer());
    const metadata = inspectImage(bytes);
    return { bytes, mimeType: metadata.mimeType };
  }

  private async parseResponse<T>(response: Response): Promise<T> {
    const data: unknown = await response.json();
    if (!response.ok) throw new Error('Qwen image API failed with HTTP ' + String(response.status));
    return data as T;
  }
}
), '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Text provider did not return a JSON object');
  return JSON.parse(cleaned.slice(start, end + 1)) as unknown;
}

async function chatCompletion(config: ConfigService, system: string, prompt: string): Promise<string> {
  const apiKey = config.get<string>('QWEN_API_KEY');
  const baseUrl = config.get<string>('QWEN_TEXT_BASE_URL');
  if (!apiKey || !baseUrl) {
    throw new ServiceUnavailableException('Qwen text provider is selected but QWEN_API_KEY or QWEN_TEXT_BASE_URL is missing');
  }
  const endpoint = baseUrl.endsWith('/chat/completions')
    ? baseUrl
    : baseUrl.replace(/\\/$/, '') + '/chat/completions';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: config.get<string>('QWEN_TEXT_MODEL', 'qwen-plus'),
      temperature: 0.6,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const result: unknown = await response.json();
  if (!response.ok) throw new Error('Qwen text request failed with HTTP ' + String(response.status));
  if (typeof result !== 'object' || result === null || !('choices' in result) || !Array.isArray(result.choices)) {
    throw new Error('Qwen text response has an unexpected shape');
  }
  const first: unknown = result.choices[0];
  if (typeof first !== 'object' || first === null || !('message' in first) ||
      typeof first.message !== 'object' || first.message === null ||
      !('content' in first.message) || typeof first.message.content !== 'string') {
    throw new Error('Qwen text response did not contain message content');
  }
  return first.message.content;
}

@Injectable()
export class MockTextGenerationProvider implements TextGenerationProvider {
  async generateStory(brief: string): Promise<ComicStory> {
    const seed = createHash('sha1').update(brief).digest('hex').slice(0, 6);
    return comicStorySchema.parse({
      title: 'The Lost Clock ' + seed,
      caption: brief.slice(0, 400),
      premise: 'A careful station keeper helps a traveller return a misplaced brass clock before the final train leaves.',
      characters: [
        { id: 'mira', name: 'Mira', goal: 'Return the misplaced brass clock to the station keeper before the last train departs.', traits: ['observant', 'patient'] },
        { id: 'keeper', name: 'The keeper', goal: 'Recover the clock and keep the station ready for the final departure.', traits: ['kind', 'methodical'] },
      ],
      panels: [
        {
          order: 1, location: 'Quiet railway platform', time: 'Late afternoon',
          actorIds: ['mira'], action: 'Mira notices a brass clock resting beneath the platform bench and carefully picks it up.',
          reaction: 'She checks the empty platform and decides to find its owner.',
          dialogue: ['Mira: Someone must be looking for this.'], caption: 'An unexpected find.',
          cause: 'A glint beneath the bench catches Mira attention.', effect: 'The clock is now in Mira hands and needs to be returned.',
          transition: '', visibleObjects: ['brass clock'], objectChanges: [
            { objectId: 'brass clock', change: 'introduced', explanation: 'Mira discovers the clock under the bench and picks it up.' },
          ], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel, railway platform in late afternoon, Mira with a mustard scarf finding a small brass pocket clock under a bench, consistent character design.',
          outcome: 'Mira decides to ask the station keeper for help.',
        },
        {
          order: 2, location: 'Quiet railway platform', time: 'Late afternoon',
          actorIds: ['mira', 'keeper'], action: 'Mira walks to the station window and shows the clock to the keeper, who recognizes the engraved initials.',
          reaction: 'The keeper relaxes and explains that a passenger left it behind moments earlier.',
          dialogue: ['Keeper: I know who this belongs to.'], caption: 'A familiar engraving.',
          cause: 'Mira asks the keeper whether the clock belongs to someone at the station.', effect: 'The initials identify the passenger who lost it.',
          transition: 'Mira crosses the platform to the nearby station window while keeping the clock in her hand.',
          visibleObjects: ['brass clock'], objectChanges: [], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel at the same railway station window, Mira in the same mustard scarf showing the brass pocket clock to the station keeper, keep the same clock design.',
          outcome: 'The keeper points Mira toward the waiting passenger near the gate.',
        },
        {
          order: 3, location: 'Station exit gate', time: 'Late afternoon',
          actorIds: ['mira', 'keeper'], action: 'The keeper accompanies Mira to the gate, where the passenger confirms the initials and accepts the clock.',
          reaction: 'The passenger smiles with relief as Mira waves goodbye.',
          dialogue: ['Passenger: I thought it was gone for good.'], caption: 'Back where it belongs.',
          cause: 'The keeper knows where the passenger is waiting and guides Mira to the gate.', effect: 'The clock returns to its owner before the final train.',
          transition: 'Mira and the keeper walk together from the station window to the nearby exit gate.',
          visibleObjects: [], objectChanges: [
            { objectId: 'brass clock', change: 'handed_over', explanation: 'Mira gives the clock to the passenger after the passenger confirms the engraved initials.' },
          ], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel by the station exit gate, Mira and keeper watch a relieved passenger holding the same brass pocket clock, consistent outfits and warm late-afternoon light.',
          outcome: 'The passenger leaves with the clock and Mira returns to the platform knowing it reached its owner.',
        },
      ],
    });
  }

  async critiqueStory(): Promise<ReviewDiagnostic[]> {
    return [];
  }

  async reviseStory(story: ComicStory): Promise<ComicStory> {
    return story;
  }
}

@Injectable()
export class QwenTextGenerationProvider implements TextGenerationProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateStory(brief: string): Promise<ComicStory> {
    const content = await chatCompletion(this.config, STORY_INSTRUCTIONS, 'Comic brief:\\n' + brief);
    return comicStorySchema.parse(extractJson(content));
  }

  async critiqueStory(story: ComicStory): Promise<ReviewDiagnostic[]> {
    const content = await chatCompletion(
      this.config,
      'Review comic continuity. Return JSON with a diagnostics array; each diagnostic has code, severity (warning or blocking), message, and optional panelOrder. Focus on causal continuity, motivations, intermediate actions, spatial/time transitions, object continuity, consent/social boundaries and character reactions. Do not flag stylistic preferences.',
      JSON.stringify(story),
    );
    const value = extractJson(content);
    if (typeof value !== 'object' || value === null || !('diagnostics' in value)) {
      throw new Error('Qwen critic returned no diagnostics array');
    }
    return reviewDiagnosticsSchema.parse(value.diagnostics);
  }

  async reviseStory(story: ComicStory, diagnostics: ReviewDiagnostic[]): Promise<ComicStory> {
    const content = await chatCompletion(
      this.config,
      STORY_INSTRUCTIONS + ' Revise the supplied story to resolve every blocking diagnostic while preserving its premise and characters.',
      JSON.stringify({ story, diagnostics }),
    );
    return comicStorySchema.parse(extractJson(content));
  }
}

const MOCK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=',
  'base64',
);

@Injectable()
export class MockImageGenerationProvider implements ImageGenerationProvider {
  async generateImage(_prompt: string): Promise<GeneratedImage> {
    return { bytes: MOCK_PNG, mimeType: 'image/png' };
  }
}

interface DashScopeGenerationResponse {
  output?: { task_id?: string; task_status?: string };
  message?: string;
}
interface DashScopeTaskResponse {
  output?: {
    task_status?: string;
    results?: Array<{ url?: string }>;
    message?: string;
  };
  message?: string;
}

@Injectable()
export class QwenImageGenerationProvider implements ImageGenerationProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateImage(prompt: string): Promise<GeneratedImage> {
    const apiKey = this.config.get<string>('QWEN_API_KEY');
    const endpoint = this.config.get<string>('QWEN_IMAGE_ENDPOINT');
    if (!apiKey || !endpoint) {
      throw new ServiceUnavailableException('Qwen image provider is selected but QWEN_API_KEY or QWEN_IMAGE_ENDPOINT is missing');
    }
    const generation = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-DashScope-Async': 'enable',
      },
      body: JSON.stringify({
        model: this.config.get<string>('QWEN_IMAGE_MODEL', 'qwen-image-3.0'),
        input: { prompt },
        parameters: { size: '1024*1024', n: 1 },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const initial = await this.parseResponse<DashScopeGenerationResponse>(generation);
    const taskId = initial.output?.task_id;
    if (!taskId) throw new Error(initial.message ?? 'Qwen image API did not return a task ID');

    const tasksEndpoint = this.config.get<string>('QWEN_IMAGE_TASKS_ENDPOINT');
    const taskUrl = tasksEndpoint
      ? tasksEndpoint.replace(/\\/$/, '') + '/' + encodeURIComponent(taskId)
      : new URL('/api/v1/tasks/' + encodeURIComponent(taskId), new URL(endpoint)).toString();
    const deadline = Date.now() + 180_000;
    let imageUrl: string | undefined;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      const poll = await fetch(taskUrl, {
        headers: { Authorization: 'Bearer ' + apiKey },
        signal: AbortSignal.timeout(20_000),
      });
      const result = await this.parseResponse<DashScopeTaskResponse>(poll);
      const status = result.output?.task_status;
      if (status === 'SUCCEEDED') {
        imageUrl = result.output?.results?.[0]?.url;
        break;
      }
      if (status === 'FAILED' || status === 'CANCELED') {
        throw new Error(result.output?.message ?? 'Qwen image task failed');
      }
    }
    if (!imageUrl) throw new Error('Qwen image generation timed out');
    const imageResponse = await fetch(imageUrl, { signal: AbortSignal.timeout(30_000) });
    if (!imageResponse.ok) throw new Error('Could not download Qwen generated image');
    const bytes = Buffer.from(await imageResponse.arrayBuffer());
    const metadata = inspectImage(bytes);
    return { bytes, mimeType: metadata.mimeType };
  }

  private async parseResponse<T>(response: Response): Promise<T> {
    const data: unknown = await response.json();
    if (!response.ok) throw new Error('Qwen image API failed with HTTP ' + String(response.status));
    return data as T;
  }
}
), '') + '/chat/completions';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: config.get<string>('QWEN_TEXT_MODEL', 'qwen-plus'),
      temperature: 0.6,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const result: unknown = await response.json();
  if (!response.ok) throw new Error('Qwen text request failed with HTTP ' + String(response.status));
  if (typeof result !== 'object' || result === null || !('choices' in result) || !Array.isArray(result.choices)) {
    throw new Error('Qwen text response has an unexpected shape');
  }
  const first: unknown = result.choices[0];
  if (typeof first !== 'object' || first === null || !('message' in first) ||
      typeof first.message !== 'object' || first.message === null ||
      !('content' in first.message) || typeof first.message.content !== 'string') {
    throw new Error('Qwen text response did not contain message content');
  }
  return first.message.content;
}

@Injectable()
export class MockTextGenerationProvider implements TextGenerationProvider {
  async generateStory(brief: string): Promise<ComicStory> {
    const seed = createHash('sha1').update(brief).digest('hex').slice(0, 6);
    return comicStorySchema.parse({
      title: 'The Lost Clock ' + seed,
      caption: brief.slice(0, 400),
      premise: 'A careful station keeper helps a traveller return a misplaced brass clock before the final train leaves.',
      characters: [
        { id: 'mira', name: 'Mira', goal: 'Return the misplaced brass clock to the station keeper before the last train departs.', traits: ['observant', 'patient'] },
        { id: 'keeper', name: 'The keeper', goal: 'Recover the clock and keep the station ready for the final departure.', traits: ['kind', 'methodical'] },
      ],
      panels: [
        {
          order: 1, location: 'Quiet railway platform', time: 'Late afternoon',
          actorIds: ['mira'], action: 'Mira notices a brass clock resting beneath the platform bench and carefully picks it up.',
          reaction: 'She checks the empty platform and decides to find its owner.',
          dialogue: ['Mira: Someone must be looking for this.'], caption: 'An unexpected find.',
          cause: 'A glint beneath the bench catches Mira attention.', effect: 'The clock is now in Mira hands and needs to be returned.',
          transition: '', visibleObjects: ['brass clock'], objectChanges: [
            { objectId: 'brass clock', change: 'introduced', explanation: 'Mira discovers the clock under the bench and picks it up.' },
          ], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel, railway platform in late afternoon, Mira with a mustard scarf finding a small brass pocket clock under a bench, consistent character design.',
          outcome: 'Mira decides to ask the station keeper for help.',
        },
        {
          order: 2, location: 'Quiet railway platform', time: 'Late afternoon',
          actorIds: ['mira', 'keeper'], action: 'Mira walks to the station window and shows the clock to the keeper, who recognizes the engraved initials.',
          reaction: 'The keeper relaxes and explains that a passenger left it behind moments earlier.',
          dialogue: ['Keeper: I know who this belongs to.'], caption: 'A familiar engraving.',
          cause: 'Mira asks the keeper whether the clock belongs to someone at the station.', effect: 'The initials identify the passenger who lost it.',
          transition: 'Mira crosses the platform to the nearby station window while keeping the clock in her hand.',
          visibleObjects: ['brass clock'], objectChanges: [], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel at the same railway station window, Mira in the same mustard scarf showing the brass pocket clock to the station keeper, keep the same clock design.',
          outcome: 'The keeper points Mira toward the waiting passenger near the gate.',
        },
        {
          order: 3, location: 'Station exit gate', time: 'Late afternoon',
          actorIds: ['mira', 'keeper'], action: 'The keeper accompanies Mira to the gate, where the passenger confirms the initials and accepts the clock.',
          reaction: 'The passenger smiles with relief as Mira waves goodbye.',
          dialogue: ['Passenger: I thought it was gone for good.'], caption: 'Back where it belongs.',
          cause: 'The keeper knows where the passenger is waiting and guides Mira to the gate.', effect: 'The clock returns to its owner before the final train.',
          transition: 'Mira and the keeper walk together from the station window to the nearby exit gate.',
          visibleObjects: [], objectChanges: [
            { objectId: 'brass clock', change: 'handed_over', explanation: 'Mira gives the clock to the passenger after the passenger confirms the engraved initials.' },
          ], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel by the station exit gate, Mira and keeper watch a relieved passenger holding the same brass pocket clock, consistent outfits and warm late-afternoon light.',
          outcome: 'The passenger leaves with the clock and Mira returns to the platform knowing it reached its owner.',
        },
      ],
    });
  }

  async critiqueStory(): Promise<ReviewDiagnostic[]> {
    return [];
  }

  async reviseStory(story: ComicStory): Promise<ComicStory> {
    return story;
  }
}

@Injectable()
export class QwenTextGenerationProvider implements TextGenerationProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateStory(brief: string): Promise<ComicStory> {
    const content = await chatCompletion(this.config, STORY_INSTRUCTIONS, 'Comic brief:\\n' + brief);
    return comicStorySchema.parse(extractJson(content));
  }

  async critiqueStory(story: ComicStory): Promise<ReviewDiagnostic[]> {
    const content = await chatCompletion(
      this.config,
      'Review comic continuity. Return JSON with a diagnostics array; each diagnostic has code, severity (warning or blocking), message, and optional panelOrder. Focus on causal continuity, motivations, intermediate actions, spatial/time transitions, object continuity, consent/social boundaries and character reactions. Do not flag stylistic preferences.',
      JSON.stringify(story),
    );
    const value = extractJson(content);
    if (typeof value !== 'object' || value === null || !('diagnostics' in value)) {
      throw new Error('Qwen critic returned no diagnostics array');
    }
    return reviewDiagnosticsSchema.parse(value.diagnostics);
  }

  async reviseStory(story: ComicStory, diagnostics: ReviewDiagnostic[]): Promise<ComicStory> {
    const content = await chatCompletion(
      this.config,
      STORY_INSTRUCTIONS + ' Revise the supplied story to resolve every blocking diagnostic while preserving its premise and characters.',
      JSON.stringify({ story, diagnostics }),
    );
    return comicStorySchema.parse(extractJson(content));
  }
}

const MOCK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=',
  'base64',
);

@Injectable()
export class MockImageGenerationProvider implements ImageGenerationProvider {
  async generateImage(_prompt: string): Promise<GeneratedImage> {
    return { bytes: MOCK_PNG, mimeType: 'image/png' };
  }
}

interface DashScopeGenerationResponse {
  output?: { task_id?: string; task_status?: string };
  message?: string;
}
interface DashScopeTaskResponse {
  output?: {
    task_status?: string;
    results?: Array<{ url?: string }>;
    message?: string;
  };
  message?: string;
}

@Injectable()
export class QwenImageGenerationProvider implements ImageGenerationProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateImage(prompt: string): Promise<GeneratedImage> {
    const apiKey = this.config.get<string>('QWEN_API_KEY');
    const endpoint = this.config.get<string>('QWEN_IMAGE_ENDPOINT');
    if (!apiKey || !endpoint) {
      throw new ServiceUnavailableException('Qwen image provider is selected but QWEN_API_KEY or QWEN_IMAGE_ENDPOINT is missing');
    }
    const generation = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-DashScope-Async': 'enable',
      },
      body: JSON.stringify({
        model: this.config.get<string>('QWEN_IMAGE_MODEL', 'qwen-image-3.0'),
        input: { prompt },
        parameters: { size: '1024*1024', n: 1 },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const initial = await this.parseResponse<DashScopeGenerationResponse>(generation);
    const taskId = initial.output?.task_id;
    if (!taskId) throw new Error(initial.message ?? 'Qwen image API did not return a task ID');

    const tasksEndpoint = this.config.get<string>('QWEN_IMAGE_TASKS_ENDPOINT');
    const taskUrl = tasksEndpoint
      ? tasksEndpoint.replace(/\\/$/, '') + '/' + encodeURIComponent(taskId)
      : new URL('/api/v1/tasks/' + encodeURIComponent(taskId), new URL(endpoint)).toString();
    const deadline = Date.now() + 180_000;
    let imageUrl: string | undefined;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      const poll = await fetch(taskUrl, {
        headers: { Authorization: 'Bearer ' + apiKey },
        signal: AbortSignal.timeout(20_000),
      });
      const result = await this.parseResponse<DashScopeTaskResponse>(poll);
      const status = result.output?.task_status;
      if (status === 'SUCCEEDED') {
        imageUrl = result.output?.results?.[0]?.url;
        break;
      }
      if (status === 'FAILED' || status === 'CANCELED') {
        throw new Error(result.output?.message ?? 'Qwen image task failed');
      }
    }
    if (!imageUrl) throw new Error('Qwen image generation timed out');
    const imageResponse = await fetch(imageUrl, { signal: AbortSignal.timeout(30_000) });
    if (!imageResponse.ok) throw new Error('Could not download Qwen generated image');
    const bytes = Buffer.from(await imageResponse.arrayBuffer());
    const metadata = inspectImage(bytes);
    return { bytes, mimeType: metadata.mimeType };
  }

  private async parseResponse<T>(response: Response): Promise<T> {
    const data: unknown = await response.json();
    if (!response.ok) throw new Error('Qwen image API failed with HTTP ' + String(response.status));
    return data as T;
  }
}
), '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Text provider did not return a JSON object');
  return JSON.parse(cleaned.slice(start, end + 1)) as unknown;
}

async function chatCompletion(config: ConfigService, system: string, prompt: string): Promise<string> {
  const apiKey = config.get<string>('QWEN_API_KEY');
  const baseUrl = config.get<string>('QWEN_TEXT_BASE_URL');
  if (!apiKey || !baseUrl) {
    throw new ServiceUnavailableException('Qwen text provider is selected but QWEN_API_KEY or QWEN_TEXT_BASE_URL is missing');
  }
  const endpoint = baseUrl.endsWith('/chat/completions')
    ? baseUrl
    : baseUrl.replace(/\\/$/, '') + '/chat/completions';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: config.get<string>('QWEN_TEXT_MODEL', 'qwen-plus'),
      temperature: 0.6,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const result: unknown = await response.json();
  if (!response.ok) throw new Error('Qwen text request failed with HTTP ' + String(response.status));
  if (typeof result !== 'object' || result === null || !('choices' in result) || !Array.isArray(result.choices)) {
    throw new Error('Qwen text response has an unexpected shape');
  }
  const first: unknown = result.choices[0];
  if (typeof first !== 'object' || first === null || !('message' in first) ||
      typeof first.message !== 'object' || first.message === null ||
      !('content' in first.message) || typeof first.message.content !== 'string') {
    throw new Error('Qwen text response did not contain message content');
  }
  return first.message.content;
}

@Injectable()
export class MockTextGenerationProvider implements TextGenerationProvider {
  async generateStory(brief: string): Promise<ComicStory> {
    const seed = createHash('sha1').update(brief).digest('hex').slice(0, 6);
    return comicStorySchema.parse({
      title: 'The Lost Clock ' + seed,
      caption: brief.slice(0, 400),
      premise: 'A careful station keeper helps a traveller return a misplaced brass clock before the final train leaves.',
      characters: [
        { id: 'mira', name: 'Mira', goal: 'Return the misplaced brass clock to the station keeper before the last train departs.', traits: ['observant', 'patient'] },
        { id: 'keeper', name: 'The keeper', goal: 'Recover the clock and keep the station ready for the final departure.', traits: ['kind', 'methodical'] },
      ],
      panels: [
        {
          order: 1, location: 'Quiet railway platform', time: 'Late afternoon',
          actorIds: ['mira'], action: 'Mira notices a brass clock resting beneath the platform bench and carefully picks it up.',
          reaction: 'She checks the empty platform and decides to find its owner.',
          dialogue: ['Mira: Someone must be looking for this.'], caption: 'An unexpected find.',
          cause: 'A glint beneath the bench catches Mira attention.', effect: 'The clock is now in Mira hands and needs to be returned.',
          transition: '', visibleObjects: ['brass clock'], objectChanges: [
            { objectId: 'brass clock', change: 'introduced', explanation: 'Mira discovers the clock under the bench and picks it up.' },
          ], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel, railway platform in late afternoon, Mira with a mustard scarf finding a small brass pocket clock under a bench, consistent character design.',
          outcome: 'Mira decides to ask the station keeper for help.',
        },
        {
          order: 2, location: 'Quiet railway platform', time: 'Late afternoon',
          actorIds: ['mira', 'keeper'], action: 'Mira walks to the station window and shows the clock to the keeper, who recognizes the engraved initials.',
          reaction: 'The keeper relaxes and explains that a passenger left it behind moments earlier.',
          dialogue: ['Keeper: I know who this belongs to.'], caption: 'A familiar engraving.',
          cause: 'Mira asks the keeper whether the clock belongs to someone at the station.', effect: 'The initials identify the passenger who lost it.',
          transition: 'Mira crosses the platform to the nearby station window while keeping the clock in her hand.',
          visibleObjects: ['brass clock'], objectChanges: [], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel at the same railway station window, Mira in the same mustard scarf showing the brass pocket clock to the station keeper, keep the same clock design.',
          outcome: 'The keeper points Mira toward the waiting passenger near the gate.',
        },
        {
          order: 3, location: 'Station exit gate', time: 'Late afternoon',
          actorIds: ['mira', 'keeper'], action: 'The keeper accompanies Mira to the gate, where the passenger confirms the initials and accepts the clock.',
          reaction: 'The passenger smiles with relief as Mira waves goodbye.',
          dialogue: ['Passenger: I thought it was gone for good.'], caption: 'Back where it belongs.',
          cause: 'The keeper knows where the passenger is waiting and guides Mira to the gate.', effect: 'The clock returns to its owner before the final train.',
          transition: 'Mira and the keeper walk together from the station window to the nearby exit gate.',
          visibleObjects: [], objectChanges: [
            { objectId: 'brass clock', change: 'handed_over', explanation: 'Mira gives the clock to the passenger after the passenger confirms the engraved initials.' },
          ], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel by the station exit gate, Mira and keeper watch a relieved passenger holding the same brass pocket clock, consistent outfits and warm late-afternoon light.',
          outcome: 'The passenger leaves with the clock and Mira returns to the platform knowing it reached its owner.',
        },
      ],
    });
  }

  async critiqueStory(): Promise<ReviewDiagnostic[]> {
    return [];
  }

  async reviseStory(story: ComicStory): Promise<ComicStory> {
    return story;
  }
}

@Injectable()
export class QwenTextGenerationProvider implements TextGenerationProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateStory(brief: string): Promise<ComicStory> {
    const content = await chatCompletion(this.config, STORY_INSTRUCTIONS, 'Comic brief:\\n' + brief);
    return comicStorySchema.parse(extractJson(content));
  }

  async critiqueStory(story: ComicStory): Promise<ReviewDiagnostic[]> {
    const content = await chatCompletion(
      this.config,
      'Review comic continuity. Return JSON with a diagnostics array; each diagnostic has code, severity (warning or blocking), message, and optional panelOrder. Focus on causal continuity, motivations, intermediate actions, spatial/time transitions, object continuity, consent/social boundaries and character reactions. Do not flag stylistic preferences.',
      JSON.stringify(story),
    );
    const value = extractJson(content);
    if (typeof value !== 'object' || value === null || !('diagnostics' in value)) {
      throw new Error('Qwen critic returned no diagnostics array');
    }
    return reviewDiagnosticsSchema.parse(value.diagnostics);
  }

  async reviseStory(story: ComicStory, diagnostics: ReviewDiagnostic[]): Promise<ComicStory> {
    const content = await chatCompletion(
      this.config,
      STORY_INSTRUCTIONS + ' Revise the supplied story to resolve every blocking diagnostic while preserving its premise and characters.',
      JSON.stringify({ story, diagnostics }),
    );
    return comicStorySchema.parse(extractJson(content));
  }
}

const MOCK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=',
  'base64',
);

@Injectable()
export class MockImageGenerationProvider implements ImageGenerationProvider {
  async generateImage(_prompt: string): Promise<GeneratedImage> {
    return { bytes: MOCK_PNG, mimeType: 'image/png' };
  }
}

interface DashScopeGenerationResponse {
  output?: { task_id?: string; task_status?: string };
  message?: string;
}
interface DashScopeTaskResponse {
  output?: {
    task_status?: string;
    results?: Array<{ url?: string }>;
    message?: string;
  };
  message?: string;
}

@Injectable()
export class QwenImageGenerationProvider implements ImageGenerationProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateImage(prompt: string): Promise<GeneratedImage> {
    const apiKey = this.config.get<string>('QWEN_API_KEY');
    const endpoint = this.config.get<string>('QWEN_IMAGE_ENDPOINT');
    if (!apiKey || !endpoint) {
      throw new ServiceUnavailableException('Qwen image provider is selected but QWEN_API_KEY or QWEN_IMAGE_ENDPOINT is missing');
    }
    const generation = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-DashScope-Async': 'enable',
      },
      body: JSON.stringify({
        model: this.config.get<string>('QWEN_IMAGE_MODEL', 'qwen-image-3.0'),
        input: { prompt },
        parameters: { size: '1024*1024', n: 1 },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const initial = await this.parseResponse<DashScopeGenerationResponse>(generation);
    const taskId = initial.output?.task_id;
    if (!taskId) throw new Error(initial.message ?? 'Qwen image API did not return a task ID');

    const tasksEndpoint = this.config.get<string>('QWEN_IMAGE_TASKS_ENDPOINT');
    const taskUrl = tasksEndpoint
      ? tasksEndpoint.replace(/\\/$/, '') + '/' + encodeURIComponent(taskId)
      : new URL('/api/v1/tasks/' + encodeURIComponent(taskId), new URL(endpoint)).toString();
    const deadline = Date.now() + 180_000;
    let imageUrl: string | undefined;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      const poll = await fetch(taskUrl, {
        headers: { Authorization: 'Bearer ' + apiKey },
        signal: AbortSignal.timeout(20_000),
      });
      const result = await this.parseResponse<DashScopeTaskResponse>(poll);
      const status = result.output?.task_status;
      if (status === 'SUCCEEDED') {
        imageUrl = result.output?.results?.[0]?.url;
        break;
      }
      if (status === 'FAILED' || status === 'CANCELED') {
        throw new Error(result.output?.message ?? 'Qwen image task failed');
      }
    }
    if (!imageUrl) throw new Error('Qwen image generation timed out');
    const imageResponse = await fetch(imageUrl, { signal: AbortSignal.timeout(30_000) });
    if (!imageResponse.ok) throw new Error('Could not download Qwen generated image');
    const bytes = Buffer.from(await imageResponse.arrayBuffer());
    const metadata = inspectImage(bytes);
    return { bytes, mimeType: metadata.mimeType };
  }

  private async parseResponse<T>(response: Response): Promise<T> {
    const data: unknown = await response.json();
    if (!response.ok) throw new Error('Qwen image API failed with HTTP ' + String(response.status));
    return data as T;
  }
}
), '') + '/' + encodeURIComponent(taskId)
      : new URL('/api/v1/tasks/' + encodeURIComponent(taskId), new URL(endpoint)).toString();
    const deadline = Date.now() + 180_000;
    let imageUrl: string | undefined;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      const poll = await fetch(taskUrl, {
        headers: { Authorization: 'Bearer ' + apiKey },
        signal: AbortSignal.timeout(20_000),
      });
      const result = await this.parseResponse<DashScopeTaskResponse>(poll);
      const status = result.output?.task_status;
      if (status === 'SUCCEEDED') {
        imageUrl = result.output?.results?.[0]?.url;
        break;
      }
      if (status === 'FAILED' || status === 'CANCELED') {
        throw new Error(result.output?.message ?? 'Qwen image task failed');
      }
    }
    if (!imageUrl) throw new Error('Qwen image generation timed out');
    const imageResponse = await fetch(imageUrl, { signal: AbortSignal.timeout(30_000) });
    if (!imageResponse.ok) throw new Error('Could not download Qwen generated image');
    const bytes = Buffer.from(await imageResponse.arrayBuffer());
    const metadata = inspectImage(bytes);
    return { bytes, mimeType: metadata.mimeType };
  }

  private async parseResponse<T>(response: Response): Promise<T> {
    const data: unknown = await response.json();
    if (!response.ok) throw new Error('Qwen image API failed with HTTP ' + String(response.status));
    return data as T;
  }
}
), '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Text provider did not return a JSON object');
  return JSON.parse(cleaned.slice(start, end + 1)) as unknown;
}

async function chatCompletion(config: ConfigService, system: string, prompt: string): Promise<string> {
  const apiKey = config.get<string>('QWEN_API_KEY');
  const baseUrl = config.get<string>('QWEN_TEXT_BASE_URL');
  if (!apiKey || !baseUrl) {
    throw new ServiceUnavailableException('Qwen text provider is selected but QWEN_API_KEY or QWEN_TEXT_BASE_URL is missing');
  }
  const endpoint = baseUrl.endsWith('/chat/completions')
    ? baseUrl
    : baseUrl.replace(/\\/$/, '') + '/chat/completions';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: config.get<string>('QWEN_TEXT_MODEL', 'qwen-plus'),
      temperature: 0.6,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const result: unknown = await response.json();
  if (!response.ok) throw new Error('Qwen text request failed with HTTP ' + String(response.status));
  if (typeof result !== 'object' || result === null || !('choices' in result) || !Array.isArray(result.choices)) {
    throw new Error('Qwen text response has an unexpected shape');
  }
  const first: unknown = result.choices[0];
  if (typeof first !== 'object' || first === null || !('message' in first) ||
      typeof first.message !== 'object' || first.message === null ||
      !('content' in first.message) || typeof first.message.content !== 'string') {
    throw new Error('Qwen text response did not contain message content');
  }
  return first.message.content;
}

@Injectable()
export class MockTextGenerationProvider implements TextGenerationProvider {
  async generateStory(brief: string): Promise<ComicStory> {
    const seed = createHash('sha1').update(brief).digest('hex').slice(0, 6);
    return comicStorySchema.parse({
      title: 'The Lost Clock ' + seed,
      caption: brief.slice(0, 400),
      premise: 'A careful station keeper helps a traveller return a misplaced brass clock before the final train leaves.',
      characters: [
        { id: 'mira', name: 'Mira', goal: 'Return the misplaced brass clock to the station keeper before the last train departs.', traits: ['observant', 'patient'] },
        { id: 'keeper', name: 'The keeper', goal: 'Recover the clock and keep the station ready for the final departure.', traits: ['kind', 'methodical'] },
      ],
      panels: [
        {
          order: 1, location: 'Quiet railway platform', time: 'Late afternoon',
          actorIds: ['mira'], action: 'Mira notices a brass clock resting beneath the platform bench and carefully picks it up.',
          reaction: 'She checks the empty platform and decides to find its owner.',
          dialogue: ['Mira: Someone must be looking for this.'], caption: 'An unexpected find.',
          cause: 'A glint beneath the bench catches Mira attention.', effect: 'The clock is now in Mira hands and needs to be returned.',
          transition: '', visibleObjects: ['brass clock'], objectChanges: [
            { objectId: 'brass clock', change: 'introduced', explanation: 'Mira discovers the clock under the bench and picks it up.' },
          ], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel, railway platform in late afternoon, Mira with a mustard scarf finding a small brass pocket clock under a bench, consistent character design.',
          outcome: 'Mira decides to ask the station keeper for help.',
        },
        {
          order: 2, location: 'Quiet railway platform', time: 'Late afternoon',
          actorIds: ['mira', 'keeper'], action: 'Mira walks to the station window and shows the clock to the keeper, who recognizes the engraved initials.',
          reaction: 'The keeper relaxes and explains that a passenger left it behind moments earlier.',
          dialogue: ['Keeper: I know who this belongs to.'], caption: 'A familiar engraving.',
          cause: 'Mira asks the keeper whether the clock belongs to someone at the station.', effect: 'The initials identify the passenger who lost it.',
          transition: 'Mira crosses the platform to the nearby station window while keeping the clock in her hand.',
          visibleObjects: ['brass clock'], objectChanges: [], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel at the same railway station window, Mira in the same mustard scarf showing the brass pocket clock to the station keeper, keep the same clock design.',
          outcome: 'The keeper points Mira toward the waiting passenger near the gate.',
        },
        {
          order: 3, location: 'Station exit gate', time: 'Late afternoon',
          actorIds: ['mira', 'keeper'], action: 'The keeper accompanies Mira to the gate, where the passenger confirms the initials and accepts the clock.',
          reaction: 'The passenger smiles with relief as Mira waves goodbye.',
          dialogue: ['Passenger: I thought it was gone for good.'], caption: 'Back where it belongs.',
          cause: 'The keeper knows where the passenger is waiting and guides Mira to the gate.', effect: 'The clock returns to its owner before the final train.',
          transition: 'Mira and the keeper walk together from the station window to the nearby exit gate.',
          visibleObjects: [], objectChanges: [
            { objectId: 'brass clock', change: 'handed_over', explanation: 'Mira gives the clock to the passenger after the passenger confirms the engraved initials.' },
          ], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel by the station exit gate, Mira and keeper watch a relieved passenger holding the same brass pocket clock, consistent outfits and warm late-afternoon light.',
          outcome: 'The passenger leaves with the clock and Mira returns to the platform knowing it reached its owner.',
        },
      ],
    });
  }

  async critiqueStory(): Promise<ReviewDiagnostic[]> {
    return [];
  }

  async reviseStory(story: ComicStory): Promise<ComicStory> {
    return story;
  }
}

@Injectable()
export class QwenTextGenerationProvider implements TextGenerationProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateStory(brief: string): Promise<ComicStory> {
    const content = await chatCompletion(this.config, STORY_INSTRUCTIONS, 'Comic brief:\\n' + brief);
    return comicStorySchema.parse(extractJson(content));
  }

  async critiqueStory(story: ComicStory): Promise<ReviewDiagnostic[]> {
    const content = await chatCompletion(
      this.config,
      'Review comic continuity. Return JSON with a diagnostics array; each diagnostic has code, severity (warning or blocking), message, and optional panelOrder. Focus on causal continuity, motivations, intermediate actions, spatial/time transitions, object continuity, consent/social boundaries and character reactions. Do not flag stylistic preferences.',
      JSON.stringify(story),
    );
    const value = extractJson(content);
    if (typeof value !== 'object' || value === null || !('diagnostics' in value)) {
      throw new Error('Qwen critic returned no diagnostics array');
    }
    return reviewDiagnosticsSchema.parse(value.diagnostics);
  }

  async reviseStory(story: ComicStory, diagnostics: ReviewDiagnostic[]): Promise<ComicStory> {
    const content = await chatCompletion(
      this.config,
      STORY_INSTRUCTIONS + ' Revise the supplied story to resolve every blocking diagnostic while preserving its premise and characters.',
      JSON.stringify({ story, diagnostics }),
    );
    return comicStorySchema.parse(extractJson(content));
  }
}

const MOCK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=',
  'base64',
);

@Injectable()
export class MockImageGenerationProvider implements ImageGenerationProvider {
  async generateImage(_prompt: string): Promise<GeneratedImage> {
    return { bytes: MOCK_PNG, mimeType: 'image/png' };
  }
}

interface DashScopeGenerationResponse {
  output?: { task_id?: string; task_status?: string };
  message?: string;
}
interface DashScopeTaskResponse {
  output?: {
    task_status?: string;
    results?: Array<{ url?: string }>;
    message?: string;
  };
  message?: string;
}

@Injectable()
export class QwenImageGenerationProvider implements ImageGenerationProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateImage(prompt: string): Promise<GeneratedImage> {
    const apiKey = this.config.get<string>('QWEN_API_KEY');
    const endpoint = this.config.get<string>('QWEN_IMAGE_ENDPOINT');
    if (!apiKey || !endpoint) {
      throw new ServiceUnavailableException('Qwen image provider is selected but QWEN_API_KEY or QWEN_IMAGE_ENDPOINT is missing');
    }
    const generation = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-DashScope-Async': 'enable',
      },
      body: JSON.stringify({
        model: this.config.get<string>('QWEN_IMAGE_MODEL', 'qwen-image-3.0'),
        input: { prompt },
        parameters: { size: '1024*1024', n: 1 },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const initial = await this.parseResponse<DashScopeGenerationResponse>(generation);
    const taskId = initial.output?.task_id;
    if (!taskId) throw new Error(initial.message ?? 'Qwen image API did not return a task ID');

    const tasksEndpoint = this.config.get<string>('QWEN_IMAGE_TASKS_ENDPOINT');
    const taskUrl = tasksEndpoint
      ? tasksEndpoint.replace(/\\/$/, '') + '/' + encodeURIComponent(taskId)
      : new URL('/api/v1/tasks/' + encodeURIComponent(taskId), new URL(endpoint)).toString();
    const deadline = Date.now() + 180_000;
    let imageUrl: string | undefined;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      const poll = await fetch(taskUrl, {
        headers: { Authorization: 'Bearer ' + apiKey },
        signal: AbortSignal.timeout(20_000),
      });
      const result = await this.parseResponse<DashScopeTaskResponse>(poll);
      const status = result.output?.task_status;
      if (status === 'SUCCEEDED') {
        imageUrl = result.output?.results?.[0]?.url;
        break;
      }
      if (status === 'FAILED' || status === 'CANCELED') {
        throw new Error(result.output?.message ?? 'Qwen image task failed');
      }
    }
    if (!imageUrl) throw new Error('Qwen image generation timed out');
    const imageResponse = await fetch(imageUrl, { signal: AbortSignal.timeout(30_000) });
    if (!imageResponse.ok) throw new Error('Could not download Qwen generated image');
    const bytes = Buffer.from(await imageResponse.arrayBuffer());
    const metadata = inspectImage(bytes);
    return { bytes, mimeType: metadata.mimeType };
  }

  private async parseResponse<T>(response: Response): Promise<T> {
    const data: unknown = await response.json();
    if (!response.ok) throw new Error('Qwen image API failed with HTTP ' + String(response.status));
    return data as T;
  }
}
), '') + '/chat/completions';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: config.get<string>('QWEN_TEXT_MODEL', 'qwen-plus'),
      temperature: 0.6,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const result: unknown = await response.json();
  if (!response.ok) throw new Error('Qwen text request failed with HTTP ' + String(response.status));
  if (typeof result !== 'object' || result === null || !('choices' in result) || !Array.isArray(result.choices)) {
    throw new Error('Qwen text response has an unexpected shape');
  }
  const first: unknown = result.choices[0];
  if (typeof first !== 'object' || first === null || !('message' in first) ||
      typeof first.message !== 'object' || first.message === null ||
      !('content' in first.message) || typeof first.message.content !== 'string') {
    throw new Error('Qwen text response did not contain message content');
  }
  return first.message.content;
}

@Injectable()
export class MockTextGenerationProvider implements TextGenerationProvider {
  async generateStory(brief: string): Promise<ComicStory> {
    const seed = createHash('sha1').update(brief).digest('hex').slice(0, 6);
    return comicStorySchema.parse({
      title: 'The Lost Clock ' + seed,
      caption: brief.slice(0, 400),
      premise: 'A careful station keeper helps a traveller return a misplaced brass clock before the final train leaves.',
      characters: [
        { id: 'mira', name: 'Mira', goal: 'Return the misplaced brass clock to the station keeper before the last train departs.', traits: ['observant', 'patient'] },
        { id: 'keeper', name: 'The keeper', goal: 'Recover the clock and keep the station ready for the final departure.', traits: ['kind', 'methodical'] },
      ],
      panels: [
        {
          order: 1, location: 'Quiet railway platform', time: 'Late afternoon',
          actorIds: ['mira'], action: 'Mira notices a brass clock resting beneath the platform bench and carefully picks it up.',
          reaction: 'She checks the empty platform and decides to find its owner.',
          dialogue: ['Mira: Someone must be looking for this.'], caption: 'An unexpected find.',
          cause: 'A glint beneath the bench catches Mira attention.', effect: 'The clock is now in Mira hands and needs to be returned.',
          transition: '', visibleObjects: ['brass clock'], objectChanges: [
            { objectId: 'brass clock', change: 'introduced', explanation: 'Mira discovers the clock under the bench and picks it up.' },
          ], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel, railway platform in late afternoon, Mira with a mustard scarf finding a small brass pocket clock under a bench, consistent character design.',
          outcome: 'Mira decides to ask the station keeper for help.',
        },
        {
          order: 2, location: 'Quiet railway platform', time: 'Late afternoon',
          actorIds: ['mira', 'keeper'], action: 'Mira walks to the station window and shows the clock to the keeper, who recognizes the engraved initials.',
          reaction: 'The keeper relaxes and explains that a passenger left it behind moments earlier.',
          dialogue: ['Keeper: I know who this belongs to.'], caption: 'A familiar engraving.',
          cause: 'Mira asks the keeper whether the clock belongs to someone at the station.', effect: 'The initials identify the passenger who lost it.',
          transition: 'Mira crosses the platform to the nearby station window while keeping the clock in her hand.',
          visibleObjects: ['brass clock'], objectChanges: [], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel at the same railway station window, Mira in the same mustard scarf showing the brass pocket clock to the station keeper, keep the same clock design.',
          outcome: 'The keeper points Mira toward the waiting passenger near the gate.',
        },
        {
          order: 3, location: 'Station exit gate', time: 'Late afternoon',
          actorIds: ['mira', 'keeper'], action: 'The keeper accompanies Mira to the gate, where the passenger confirms the initials and accepts the clock.',
          reaction: 'The passenger smiles with relief as Mira waves goodbye.',
          dialogue: ['Passenger: I thought it was gone for good.'], caption: 'Back where it belongs.',
          cause: 'The keeper knows where the passenger is waiting and guides Mira to the gate.', effect: 'The clock returns to its owner before the final train.',
          transition: 'Mira and the keeper walk together from the station window to the nearby exit gate.',
          visibleObjects: [], objectChanges: [
            { objectId: 'brass clock', change: 'handed_over', explanation: 'Mira gives the clock to the passenger after the passenger confirms the engraved initials.' },
          ], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel by the station exit gate, Mira and keeper watch a relieved passenger holding the same brass pocket clock, consistent outfits and warm late-afternoon light.',
          outcome: 'The passenger leaves with the clock and Mira returns to the platform knowing it reached its owner.',
        },
      ],
    });
  }

  async critiqueStory(): Promise<ReviewDiagnostic[]> {
    return [];
  }

  async reviseStory(story: ComicStory): Promise<ComicStory> {
    return story;
  }
}

@Injectable()
export class QwenTextGenerationProvider implements TextGenerationProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateStory(brief: string): Promise<ComicStory> {
    const content = await chatCompletion(this.config, STORY_INSTRUCTIONS, 'Comic brief:\\n' + brief);
    return comicStorySchema.parse(extractJson(content));
  }

  async critiqueStory(story: ComicStory): Promise<ReviewDiagnostic[]> {
    const content = await chatCompletion(
      this.config,
      'Review comic continuity. Return JSON with a diagnostics array; each diagnostic has code, severity (warning or blocking), message, and optional panelOrder. Focus on causal continuity, motivations, intermediate actions, spatial/time transitions, object continuity, consent/social boundaries and character reactions. Do not flag stylistic preferences.',
      JSON.stringify(story),
    );
    const value = extractJson(content);
    if (typeof value !== 'object' || value === null || !('diagnostics' in value)) {
      throw new Error('Qwen critic returned no diagnostics array');
    }
    return reviewDiagnosticsSchema.parse(value.diagnostics);
  }

  async reviseStory(story: ComicStory, diagnostics: ReviewDiagnostic[]): Promise<ComicStory> {
    const content = await chatCompletion(
      this.config,
      STORY_INSTRUCTIONS + ' Revise the supplied story to resolve every blocking diagnostic while preserving its premise and characters.',
      JSON.stringify({ story, diagnostics }),
    );
    return comicStorySchema.parse(extractJson(content));
  }
}

const MOCK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=',
  'base64',
);

@Injectable()
export class MockImageGenerationProvider implements ImageGenerationProvider {
  async generateImage(_prompt: string): Promise<GeneratedImage> {
    return { bytes: MOCK_PNG, mimeType: 'image/png' };
  }
}

interface DashScopeGenerationResponse {
  output?: { task_id?: string; task_status?: string };
  message?: string;
}
interface DashScopeTaskResponse {
  output?: {
    task_status?: string;
    results?: Array<{ url?: string }>;
    message?: string;
  };
  message?: string;
}

@Injectable()
export class QwenImageGenerationProvider implements ImageGenerationProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateImage(prompt: string): Promise<GeneratedImage> {
    const apiKey = this.config.get<string>('QWEN_API_KEY');
    const endpoint = this.config.get<string>('QWEN_IMAGE_ENDPOINT');
    if (!apiKey || !endpoint) {
      throw new ServiceUnavailableException('Qwen image provider is selected but QWEN_API_KEY or QWEN_IMAGE_ENDPOINT is missing');
    }
    const generation = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-DashScope-Async': 'enable',
      },
      body: JSON.stringify({
        model: this.config.get<string>('QWEN_IMAGE_MODEL', 'qwen-image-3.0'),
        input: { prompt },
        parameters: { size: '1024*1024', n: 1 },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const initial = await this.parseResponse<DashScopeGenerationResponse>(generation);
    const taskId = initial.output?.task_id;
    if (!taskId) throw new Error(initial.message ?? 'Qwen image API did not return a task ID');

    const tasksEndpoint = this.config.get<string>('QWEN_IMAGE_TASKS_ENDPOINT');
    const taskUrl = tasksEndpoint
      ? tasksEndpoint.replace(/\\/$/, '') + '/' + encodeURIComponent(taskId)
      : new URL('/api/v1/tasks/' + encodeURIComponent(taskId), new URL(endpoint)).toString();
    const deadline = Date.now() + 180_000;
    let imageUrl: string | undefined;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      const poll = await fetch(taskUrl, {
        headers: { Authorization: 'Bearer ' + apiKey },
        signal: AbortSignal.timeout(20_000),
      });
      const result = await this.parseResponse<DashScopeTaskResponse>(poll);
      const status = result.output?.task_status;
      if (status === 'SUCCEEDED') {
        imageUrl = result.output?.results?.[0]?.url;
        break;
      }
      if (status === 'FAILED' || status === 'CANCELED') {
        throw new Error(result.output?.message ?? 'Qwen image task failed');
      }
    }
    if (!imageUrl) throw new Error('Qwen image generation timed out');
    const imageResponse = await fetch(imageUrl, { signal: AbortSignal.timeout(30_000) });
    if (!imageResponse.ok) throw new Error('Could not download Qwen generated image');
    const bytes = Buffer.from(await imageResponse.arrayBuffer());
    const metadata = inspectImage(bytes);
    return { bytes, mimeType: metadata.mimeType };
  }

  private async parseResponse<T>(response: Response): Promise<T> {
    const data: unknown = await response.json();
    if (!response.ok) throw new Error('Qwen image API failed with HTTP ' + String(response.status));
    return data as T;
  }
}
), '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Text provider did not return a JSON object');
  return JSON.parse(cleaned.slice(start, end + 1)) as unknown;
}

async function chatCompletion(config: ConfigService, system: string, prompt: string): Promise<string> {
  const apiKey = config.get<string>('QWEN_API_KEY');
  const baseUrl = config.get<string>('QWEN_TEXT_BASE_URL');
  if (!apiKey || !baseUrl) {
    throw new ServiceUnavailableException('Qwen text provider is selected but QWEN_API_KEY or QWEN_TEXT_BASE_URL is missing');
  }
  const endpoint = baseUrl.endsWith('/chat/completions')
    ? baseUrl
    : baseUrl.replace(/\\/$/, '') + '/chat/completions';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: config.get<string>('QWEN_TEXT_MODEL', 'qwen-plus'),
      temperature: 0.6,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const result: unknown = await response.json();
  if (!response.ok) throw new Error('Qwen text request failed with HTTP ' + String(response.status));
  if (typeof result !== 'object' || result === null || !('choices' in result) || !Array.isArray(result.choices)) {
    throw new Error('Qwen text response has an unexpected shape');
  }
  const first: unknown = result.choices[0];
  if (typeof first !== 'object' || first === null || !('message' in first) ||
      typeof first.message !== 'object' || first.message === null ||
      !('content' in first.message) || typeof first.message.content !== 'string') {
    throw new Error('Qwen text response did not contain message content');
  }
  return first.message.content;
}

@Injectable()
export class MockTextGenerationProvider implements TextGenerationProvider {
  async generateStory(brief: string): Promise<ComicStory> {
    const seed = createHash('sha1').update(brief).digest('hex').slice(0, 6);
    return comicStorySchema.parse({
      title: 'The Lost Clock ' + seed,
      caption: brief.slice(0, 400),
      premise: 'A careful station keeper helps a traveller return a misplaced brass clock before the final train leaves.',
      characters: [
        { id: 'mira', name: 'Mira', goal: 'Return the misplaced brass clock to the station keeper before the last train departs.', traits: ['observant', 'patient'] },
        { id: 'keeper', name: 'The keeper', goal: 'Recover the clock and keep the station ready for the final departure.', traits: ['kind', 'methodical'] },
      ],
      panels: [
        {
          order: 1, location: 'Quiet railway platform', time: 'Late afternoon',
          actorIds: ['mira'], action: 'Mira notices a brass clock resting beneath the platform bench and carefully picks it up.',
          reaction: 'She checks the empty platform and decides to find its owner.',
          dialogue: ['Mira: Someone must be looking for this.'], caption: 'An unexpected find.',
          cause: 'A glint beneath the bench catches Mira attention.', effect: 'The clock is now in Mira hands and needs to be returned.',
          transition: '', visibleObjects: ['brass clock'], objectChanges: [
            { objectId: 'brass clock', change: 'introduced', explanation: 'Mira discovers the clock under the bench and picks it up.' },
          ], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel, railway platform in late afternoon, Mira with a mustard scarf finding a small brass pocket clock under a bench, consistent character design.',
          outcome: 'Mira decides to ask the station keeper for help.',
        },
        {
          order: 2, location: 'Quiet railway platform', time: 'Late afternoon',
          actorIds: ['mira', 'keeper'], action: 'Mira walks to the station window and shows the clock to the keeper, who recognizes the engraved initials.',
          reaction: 'The keeper relaxes and explains that a passenger left it behind moments earlier.',
          dialogue: ['Keeper: I know who this belongs to.'], caption: 'A familiar engraving.',
          cause: 'Mira asks the keeper whether the clock belongs to someone at the station.', effect: 'The initials identify the passenger who lost it.',
          transition: 'Mira crosses the platform to the nearby station window while keeping the clock in her hand.',
          visibleObjects: ['brass clock'], objectChanges: [], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel at the same railway station window, Mira in the same mustard scarf showing the brass pocket clock to the station keeper, keep the same clock design.',
          outcome: 'The keeper points Mira toward the waiting passenger near the gate.',
        },
        {
          order: 3, location: 'Station exit gate', time: 'Late afternoon',
          actorIds: ['mira', 'keeper'], action: 'The keeper accompanies Mira to the gate, where the passenger confirms the initials and accepts the clock.',
          reaction: 'The passenger smiles with relief as Mira waves goodbye.',
          dialogue: ['Passenger: I thought it was gone for good.'], caption: 'Back where it belongs.',
          cause: 'The keeper knows where the passenger is waiting and guides Mira to the gate.', effect: 'The clock returns to its owner before the final train.',
          transition: 'Mira and the keeper walk together from the station window to the nearby exit gate.',
          visibleObjects: [], objectChanges: [
            { objectId: 'brass clock', change: 'handed_over', explanation: 'Mira gives the clock to the passenger after the passenger confirms the engraved initials.' },
          ], interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt: 'Wide comic panel by the station exit gate, Mira and keeper watch a relieved passenger holding the same brass pocket clock, consistent outfits and warm late-afternoon light.',
          outcome: 'The passenger leaves with the clock and Mira returns to the platform knowing it reached its owner.',
        },
      ],
    });
  }

  async critiqueStory(): Promise<ReviewDiagnostic[]> {
    return [];
  }

  async reviseStory(story: ComicStory): Promise<ComicStory> {
    return story;
  }
}

@Injectable()
export class QwenTextGenerationProvider implements TextGenerationProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateStory(brief: string): Promise<ComicStory> {
    const content = await chatCompletion(this.config, STORY_INSTRUCTIONS, 'Comic brief:\\n' + brief);
    return comicStorySchema.parse(extractJson(content));
  }

  async critiqueStory(story: ComicStory): Promise<ReviewDiagnostic[]> {
    const content = await chatCompletion(
      this.config,
      'Review comic continuity. Return JSON with a diagnostics array; each diagnostic has code, severity (warning or blocking), message, and optional panelOrder. Focus on causal continuity, motivations, intermediate actions, spatial/time transitions, object continuity, consent/social boundaries and character reactions. Do not flag stylistic preferences.',
      JSON.stringify(story),
    );
    const value = extractJson(content);
    if (typeof value !== 'object' || value === null || !('diagnostics' in value)) {
      throw new Error('Qwen critic returned no diagnostics array');
    }
    return reviewDiagnosticsSchema.parse(value.diagnostics);
  }

  async reviseStory(story: ComicStory, diagnostics: ReviewDiagnostic[]): Promise<ComicStory> {
    const content = await chatCompletion(
      this.config,
      STORY_INSTRUCTIONS + ' Revise the supplied story to resolve every blocking diagnostic while preserving its premise and characters.',
      JSON.stringify({ story, diagnostics }),
    );
    return comicStorySchema.parse(extractJson(content));
  }
}

const MOCK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=',
  'base64',
);

@Injectable()
export class MockImageGenerationProvider implements ImageGenerationProvider {
  async generateImage(_prompt: string): Promise<GeneratedImage> {
    return { bytes: MOCK_PNG, mimeType: 'image/png' };
  }
}

interface DashScopeGenerationResponse {
  output?: { task_id?: string; task_status?: string };
  message?: string;
}
interface DashScopeTaskResponse {
  output?: {
    task_status?: string;
    results?: Array<{ url?: string }>;
    message?: string;
  };
  message?: string;
}

@Injectable()
export class QwenImageGenerationProvider implements ImageGenerationProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async generateImage(prompt: string): Promise<GeneratedImage> {
    const apiKey = this.config.get<string>('QWEN_API_KEY');
    const endpoint = this.config.get<string>('QWEN_IMAGE_ENDPOINT');
    if (!apiKey || !endpoint) {
      throw new ServiceUnavailableException('Qwen image provider is selected but QWEN_API_KEY or QWEN_IMAGE_ENDPOINT is missing');
    }
    const generation = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        'X-DashScope-Async': 'enable',
      },
      body: JSON.stringify({
        model: this.config.get<string>('QWEN_IMAGE_MODEL', 'qwen-image-3.0'),
        input: { prompt },
        parameters: { size: '1024*1024', n: 1 },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const initial = await this.parseResponse<DashScopeGenerationResponse>(generation);
    const taskId = initial.output?.task_id;
    if (!taskId) throw new Error(initial.message ?? 'Qwen image API did not return a task ID');

    const tasksEndpoint = this.config.get<string>('QWEN_IMAGE_TASKS_ENDPOINT');
    const taskUrl = tasksEndpoint
      ? tasksEndpoint.replace(/\\/$/, '') + '/' + encodeURIComponent(taskId)
      : new URL('/api/v1/tasks/' + encodeURIComponent(taskId), new URL(endpoint)).toString();
    const deadline = Date.now() + 180_000;
    let imageUrl: string | undefined;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      const poll = await fetch(taskUrl, {
        headers: { Authorization: 'Bearer ' + apiKey },
        signal: AbortSignal.timeout(20_000),
      });
      const result = await this.parseResponse<DashScopeTaskResponse>(poll);
      const status = result.output?.task_status;
      if (status === 'SUCCEEDED') {
        imageUrl = result.output?.results?.[0]?.url;
        break;
      }
      if (status === 'FAILED' || status === 'CANCELED') {
        throw new Error(result.output?.message ?? 'Qwen image task failed');
      }
    }
    if (!imageUrl) throw new Error('Qwen image generation timed out');
    const imageResponse = await fetch(imageUrl, { signal: AbortSignal.timeout(30_000) });
    if (!imageResponse.ok) throw new Error('Could not download Qwen generated image');
    const bytes = Buffer.from(await imageResponse.arrayBuffer());
    const metadata = inspectImage(bytes);
    return { bytes, mimeType: metadata.mimeType };
  }

  private async parseResponse<T>(response: Response): Promise<T> {
    const data: unknown = await response.json();
    if (!response.ok) throw new Error('Qwen image API failed with HTTP ' + String(response.status));
    return data as T;
  }
}
