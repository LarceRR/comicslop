import type { z } from 'zod';
import type { comicStorySchema, reviewDiagnosticsSchema } from './story.schema';

export type ComicStory = z.infer<typeof comicStorySchema>;
export type ReviewDiagnostic = z.infer<typeof reviewDiagnosticsSchema>[number];

export interface GeneratedImage {
  bytes: Buffer;
  mimeType: 'image/png' | 'image/jpeg';
}

export interface GenerationPromptContext {
  generationRunId: string;
  stage: string;
}

export interface TextGenerationProvider {
  generateStory(brief: string, context?: GenerationPromptContext): Promise<ComicStory>;
  critiqueStory(story: ComicStory, context?: GenerationPromptContext): Promise<ReviewDiagnostic[]>;
  reviseStory(
    story: ComicStory,
    diagnostics: ReviewDiagnostic[],
    context?: GenerationPromptContext,
  ): Promise<ComicStory>;
}

export interface ImageGenerationProvider {
  generateImage(prompt: string, context?: GenerationPromptContext): Promise<GeneratedImage>;
}

export const TEXT_GENERATION_PROVIDER = Symbol('TEXT_GENERATION_PROVIDER');
export const IMAGE_GENERATION_PROVIDER = Symbol('IMAGE_GENERATION_PROVIDER');
