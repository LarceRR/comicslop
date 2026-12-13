import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { OwnerModule } from '../owner/owner.module';
import { IMAGE_GENERATION_PROVIDER, TEXT_GENERATION_PROVIDER } from './production.types';
import {
  ReplicateImageGenerationProvider,
  ReplicateTextGenerationProvider,
} from './text-providers';
import { StoryQualityService } from './story-quality.service';

@Module({
  imports: [MediaModule, OwnerModule],
  providers: [
    StoryQualityService,
    ReplicateTextGenerationProvider,
    ReplicateImageGenerationProvider,
    { provide: TEXT_GENERATION_PROVIDER, useExisting: ReplicateTextGenerationProvider },
    { provide: IMAGE_GENERATION_PROVIDER, useExisting: ReplicateImageGenerationProvider },
  ],
  exports: [TEXT_GENERATION_PROVIDER, IMAGE_GENERATION_PROVIDER, StoryQualityService],
})
export class ProductionProvidersModule {}
