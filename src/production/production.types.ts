import type { z } from 'zod';
import type {
  comicDraftSchema,
  comicIdeaSchema,
  comicStorySchema,
  editorialReviewSchema,
  editorialScoresSchema,
  reviewDiagnosticsSchema,
} from './story.schema';

export type ComicIdea = z.infer<typeof comicIdeaSchema>;
export type ComicDraft = z.infer<typeof comicDraftSchema>;
export type ComicStory = z.infer<typeof comicStorySchema>;
export type EditorialReview = z.infer<typeof editorialReviewSchema>;
export type ReviewDiagnostic = z.infer<typeof reviewDiagnosticsSchema>[number];

export interface GeneratedImage {
  bytes: Buffer;
  mimeType: 'image/png' | 'image/jpeg';
}

export interface FicbookStorySourceContext {
  type: 'ficbook';
  workId: string;
  title: string;
  author: string | null;
  fandoms: string[];
  tags: string[];
  chaptersCount?: number;
}

export interface GenerationPromptContext {
  storySource?: FicbookStorySourceContext;
  sourceText?: string;
  additionalSystemInstructions?: string;
  generationRunId: string;
  stage: string;
  textProvider?: TextProviderId;
  textModel?: string | null;
  onRequest?: (request: unknown) => void | Promise<void>;
  onRawResponse?: (response: unknown) => void | Promise<void>;
  onExtractedResponse?: (response: unknown) => void | Promise<void>;
}

export type TextProviderId = 'replicate' | 'openrouter';

export interface TextGenerationProvider {
  generateIdea(brief: string, context?: GenerationPromptContext): Promise<ComicIdea>;
  developStory(idea: ComicIdea, context?: GenerationPromptContext): Promise<ComicDraft>;
  reviewAndImproveStory(
    story: ComicDraft,
    diagnostics: ReviewDiagnostic[],
    context?: GenerationPromptContext,
  ): Promise<EditorialReview>;
  createImagePrompts(story: ComicDraft, context?: GenerationPromptContext): Promise<Array<{ order: number; prompt: string }>>;
}

export interface ImageGenerationProvider {
  generateImage(prompt: string, context?: GenerationPromptContext): Promise<GeneratedImage>;
}

export const TEXT_GENERATION_PROVIDER = Symbol('TEXT_GENERATION_PROVIDER');
export const IMAGE_GENERATION_PROVIDER = Symbol('IMAGE_GENERATION_PROVIDER');

export const PIPELINE_STAGE_IDS = [
  'idea_generation',
  'story_development',
  'editorial_review',
  'image_generation',
] as const;

export type PipelineStageId = typeof PIPELINE_STAGE_IDS[number];
export type PipelineStageSettings = Record<PipelineStageId, boolean>;

export const DEFAULT_PIPELINE_SETTINGS: PipelineStageSettings = {
  idea_generation: true,
  story_development: true,
  editorial_review: true,
  image_generation: true,
};

export type EditorialScoreCard = z.infer<typeof editorialScoresSchema>;
