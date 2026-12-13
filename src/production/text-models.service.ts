import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface TextModel {
  id: string;
  name: string;
}

export interface TextModelPage {
  models: TextModel[];
  nextPage: string | null;
}

@Injectable()
export class TextModelsService {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async list(provider: 'replicate' | 'openrouter', search?: string): Promise<TextModelPage> {
    const query = search?.trim();
    if (provider === 'replicate') {
      return query
        ? this.searchReplicateModels(query)
        : { models: [], nextPage: null };
    }
    return { models: await this.openRouterModels(query), nextPage: null };
  }

  private async openRouterModels(search?: string): Promise<TextModel[]> {
    const url = new URL('https://openrouter.ai/api/v1/models');
    url.searchParams.set('output_modalities', 'text');
    url.searchParams.set('limit', '1000');
    if (search) url.searchParams.set('q', search);
    const response = await fetchExternalApi(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    }, 'OpenRouter');
    if (!response.ok) {
      throw new ServiceUnavailableException(
        `Unable to load OpenRouter models (HTTP ${response.status})`,
      );
    }

    const body: unknown = await response.json();
    if (!isRecord(body) || !Array.isArray(body.data)) {
      throw new ServiceUnavailableException('OpenRouter returned an invalid model catalog');
    }

    const models = body.data.flatMap((item): TextModel[] => {
      if (!isRecord(item) || typeof item.id !== 'string' || !item.id.endsWith(':free')) return [];
      if (!isRecord(item.pricing)) return [];
      if (!isZeroPrice(item.pricing.prompt) || !isZeroPrice(item.pricing.completion)) return [];
      return [{ id: item.id, name: typeof item.name === 'string' ? item.name : item.id }];
    });

    const configuredModel = this.config.get<string>('OPENROUTER_TEXT_MODEL');
    return models.sort((first, second) => {
      if (first.id === configuredModel) return -1;
      if (second.id === configuredModel) return 1;
      return first.name.localeCompare(second.name);
    });
  }

  private async searchReplicateModels(query: string): Promise<TextModelPage> {
    const token = this.config.get<string>('REPLICATE_API_TOKEN');
    if (!token) throw new ServiceUnavailableException('REPLICATE_API_TOKEN is required to search Replicate models.');

    const url = new URL('https://api.replicate.com/v1/search');
    url.searchParams.set('query', query);
    url.searchParams.set('limit', '50');
    const response = await fetchExternalApi(url, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    }, 'Replicate');
    if (!response.ok) {
      throw new ServiceUnavailableException(
        `Unable to search Replicate models (HTTP ${response.status})`,
      );
    }

    const body: unknown = await response.json();
    if (!isRecord(body)) {
      throw new ServiceUnavailableException('Replicate returned an invalid model search result');
    }

    // The current /v1/search response wraps each model in { model, metadata }.
    // Keep support for the older flat { results: [{ owner, name }] } shape too.
    const entries = Array.isArray(body.models)
      ? body.models
      : Array.isArray(body.results)
        ? body.results
        : null;
    if (!entries) {
      throw new ServiceUnavailableException('Replicate returned an invalid model search result');
    }

    const models = entries.flatMap((entry): TextModel[] => {
      const model = isRecord(entry) && isRecord(entry.model) ? entry.model : entry;
      if (!isRecord(model) || typeof model.owner !== 'string' || typeof model.name !== 'string') {
        return [];
      }
      const id = `${model.owner}/${model.name}`;
      return [{ id, name: id }];
    });
    return { models, nextPage: null };
  }
}

async function fetchExternalApi(url: URL, init: RequestInit, provider: string): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    const reason = error instanceof Error && error.name === 'TimeoutError'
      ? 'connection timed out'
      : 'network connection failed';
    throw new ServiceUnavailableException(
      `Unable to reach ${provider} API: ${reason}. Check backend outbound network or proxy settings.`,
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isZeroPrice(value: unknown): boolean {
  return value === 0 || value === '0';
}
