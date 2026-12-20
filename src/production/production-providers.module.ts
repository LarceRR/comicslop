import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { OwnerModule } from '../owner/owner.module';
import { IMAGE_GENERATION_PROVIDER, TEXT_GENERATION_PROVIDER } from './production.types';
import {
  ReplicateImageGenerationProvider,
  MultiProviderTextGenerationProvider,
} from './text-providers';
import { StoryQualityService } from './story-quality.service';
import { TextModelsService } from './text-models.service';

@Module({
  imports: [MediaModule, OwnerModule],
  providers: [
    StoryQualityService,
    TextModelsService,
    MultiProviderTextGenerationProvider,
    ReplicateImageGenerationProvider,
    { provide: TEXT_GENERATION_PROVIDER, useExisting: MultiProviderTextGenerationProvider },
    { provide: IMAGE_GENERATION_PROVIDER, useExisting: ReplicateImageGenerationProvider },
  ],
  exports: [TEXT_GENERATION_PROVIDER, IMAGE_GENERATION_PROVIDER, StoryQualityService, TextModelsService],
})
export class ProductionProvidersModule {}
