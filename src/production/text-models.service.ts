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
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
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
    const response = await fetch(url, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      throw new ServiceUnavailableException(
        `Unable to search Replicate models (HTTP ${response.status})`,
      );
    }

    const body: unknown = await response.json();
    if (!isRecord(body) || !Array.isArray(body.results)) {
      throw new ServiceUnavailableException('Replicate returned an invalid model search result');
    }

    const models = body.results.flatMap((value): TextModel[] => {
      if (!isRecord(value) || typeof value.owner !== 'string' || typeof value.name !== 'string') {
        return [];
      }
      const id = `${value.owner}/${value.name}`;
      return [{ id, name: id }];
    });
    return { models, nextPage: null };
  }


}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isZeroPrice(value: unknown): boolean {
  return value === 0 || value === '0';
}
