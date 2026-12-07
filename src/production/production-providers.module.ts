import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MediaModule } from '../media/media.module';
import { OwnerModule } from '../owner/owner.module';
import { IMAGE_GENERATION_PROVIDER, TEXT_GENERATION_PROVIDER } from './production.types';
import {
  MockImageGenerationProvider,
  MockTextGenerationProvider,
  QwenImageGenerationProvider,
  QwenTextGenerationProvider,
} from './text-providers';
import { StoryQualityService } from './story-quality.service';

@Module({
  imports: [MediaModule, OwnerModule],
  providers: [
    StoryQualityService,
    MockTextGenerationProvider,
    QwenTextGenerationProvider,
    MockImageGenerationProvider,
    QwenImageGenerationProvider,
    {
      provide: TEXT_GENERATION_PROVIDER,
      inject: [ConfigService, MockTextGenerationProvider, QwenTextGenerationProvider],
      useFactory: (config: ConfigService, mock: MockTextGenerationProvider, qwen: QwenTextGenerationProvider) =>
        config.get<string>('TEXT_PROVIDER', 'mock') === 'qwen' ? qwen : mock,
    },
    {
      provide: IMAGE_GENERATION_PROVIDER,
      inject: [ConfigService, MockImageGenerationProvider, QwenImageGenerationProvider],
      useFactory: (config: ConfigService, mock: MockImageGenerationProvider, qwen: QwenImageGenerationProvider) =>
        config.get<string>('IMAGE_PROVIDER', 'mock') === 'qwen' ? qwen : mock,
    },
  ],
  exports: [TEXT_GENERATION_PROVIDER, IMAGE_GENERATION_PROVIDER, StoryQualityService],
})
export class ProductionProvidersModule {}
