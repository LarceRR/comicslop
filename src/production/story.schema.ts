import { z } from 'zod';

export const comicCharacterSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(100),
  goal: z.string().min(8).max(500),
  traits: z.array(z.string().min(1).max(100)).min(1).max(8),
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

export const comicPanelSchema = z.object({
  order: z.number().int().min(1).max(10),
  location: z.string().min(1).max(160),
  time: z.string().min(1).max(80),
  actorIds: z.array(z.string().min(1).max(64)).min(1).max(10),
  action: z.string().min(12).max(1200),
  reaction: z.string().min(8).max(800),
  dialogue: z.array(z.string().max(500)).max(12),
  caption: z.string().max(400),
  cause: z.string().min(8).max(800),
  effect: z.string().min(8).max(800),
  transition: z.string().max(500),
  visibleObjects: z.array(z.string().min(1).max(100)).max(30),
  objectChanges: z.array(objectChangeSchema).max(30),
  interactions: z.array(interactionSchema).max(20),
  imagePrompt: z.string().min(12).max(2000),
  outcome: z.string().min(8).max(800),
});

export const comicStorySchema = z.object({
  title: z.string().min(1).max(180),
  caption: z.string().max(2200),
  premise: z.string().min(20).max(1200),
  characters: z.array(comicCharacterSchema).min(1).max(10),
  panels: z.array(comicPanelSchema).min(3).max(10),
});

export const reviewDiagnosticsSchema = z
  .array(
    z.object({
      code: z.string().min(1).max(80),
      severity: z.enum(['warning', 'blocking']),
      message: z.string().min(1).max(1000),
      panelOrder: z.number().int().min(1).max(10).optional(),
    }),
  )
  .max(50);

export type ComicStoryInput = z.input<typeof comicStorySchema>;
