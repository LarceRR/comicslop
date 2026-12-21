import { z } from 'zod';

export const comicIdeaSchema = z.object({
  topic: z.string().min(8).max(300),
  audience: z.string().min(3).max(300),
  emotionalTone: z.string().min(3).max(120),
  hook: z.string().min(12).max(800),
  conflict: z.string().min(12).max(1000),
  coreMessage: z.string().min(8).max(800),
  sharePotential: z.string().min(8).max(800),
  sourceSummary: z.string().max(8000).optional(),
});

export const comicIdeaSourceSchema = comicIdeaSchema.extend({
  sourceSummary: z.string().min(80).max(8000),
});

export const comicCharacterSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(100),
  goal: z.string().min(8).max(500),
  traits: z.array(z.string().min(1).max(100)).min(1).max(8),
  appearance: z.string().min(8).max(1000),
  clothing: z.string().min(3).max(500),
});

export const objectChangeSchema = z.object({
  objectId: z.string().min(1).max(100),
  change: z.enum(['introduced', 'removed', 'handed_over', 'consumed', 'recovered', 'used']),
  explanation: z.string().min(8).max(500),
});

export const interactionSchema = z.object({
  kind: z.enum(['none', 'physical_contact', 'privacy', 'personal_data', 'intimate']),
  consent: z.boolean(),
  description: z.string().max(500),
});

export const comicDialogueSchema = z.object({
  speakerId: z.string().min(1).max(64),
  text: z.string().min(1).max(500),
});

export const comicPanelSchema = z.object({
  order: z.number().int().min(1).max(2),
  location: z.string().min(1).max(160),
  time: z.string().min(1).max(80),
  actorIds: z.array(z.string().min(1).max(64)).min(1).max(10),
  action: z.string().min(12).max(1200),
  reaction: z.string().min(8).max(800),
  dialogue: z.array(comicDialogueSchema).max(12),
  caption: z.string().max(400),
  cause: z.string().min(8).max(800),
  effect: z.string().min(8).max(800),
  transition: z.string().max(500),
  visibleObjects: z.array(z.string().min(1).max(100)).max(30),
  objectChanges: z.array(objectChangeSchema).max(30),
  interactions: z.array(interactionSchema).max(20),
  outcome: z.string().min(8).max(800),
  visualDescription: z.string().min(12).max(1600),
});

export const comicSlideSchema = z.object({
  order: z.number().int().min(1).max(6),
  panels: z.tuple([comicPanelSchema, comicPanelSchema]),
});

export const visualBibleSchema = z.object({
  artStyle: z.string().min(12).max(1200),
  palette: z.array(z.string().min(2).max(80)).min(3).max(10),
  mood: z.string().min(8).max(500),
  composition: z.string().min(8).max(800),
  renderingRules: z.array(z.string().min(5).max(400)).min(2).max(12),
});

export const comicDraftSchema = z.object({
  title: z.string().min(1).max(180),
  caption: z.string().min(1).max(2200),
  premise: z.string().min(20).max(1600),
  intendedEmotion: z.string().min(3).max(160),
  characters: z.array(comicCharacterSchema).min(1).max(10),
  visualBible: visualBibleSchema,
  slides: z.array(comicSlideSchema).min(3).max(6),
});

export const comicStorySchema = comicDraftSchema.extend({
  slides: z.array(comicSlideSchema.extend({
    imagePrompt: z.string().min(100).max(12000),
  })).min(3).max(6),
});

export const reviewDiagnosticsSchema = z.array(z.object({
  code: z.string().min(1).max(80),
  severity: z.enum(['warning', 'blocking']),
  message: z.string().min(1).max(1000),
  slideOrder: z.number().int().min(1).max(6).optional(),
  panelOrder: z.number().int().min(1).max(2).optional(),
})).max(80);

export const editorialScoresSchema = z.object({
  hook: z.number().min(0).max(10),
  storyDevelopment: z.number().min(0).max(10),
  plotTurn: z.number().min(0).max(10),
  logic: z.number().min(0).max(10),
  transitions: z.number().min(0).max(10),
  characterConsistency: z.number().min(0).max(10),
  ending: z.number().min(0).max(10),
  visualClarity: z.number().min(0).max(10),
});

export const editorialReviewSchema = z.object({
  story: comicDraftSchema,
  scores: editorialScoresSchema,
  diagnostics: reviewDiagnosticsSchema,
  editorialNotes: z.array(z.string().min(3).max(800)).max(30),
});

export const imagePromptsSchema = z.object({
  slides: z.array(z.object({
    order: z.number().int().min(1).max(6),
    prompt: z.string().min(100).max(12000),
  })).min(3).max(6),
});

export type ComicIdeaInput = z.input<typeof comicIdeaSchema>;
export type ComicDraftInput = z.input<typeof comicDraftSchema>;
