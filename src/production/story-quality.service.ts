import { Injectable } from '@nestjs/common';
import type { ComicDraft, EditorialScoreCard, ReviewDiagnostic } from './production.types';

export const EDITORIAL_SCORE_THRESHOLD = 8;

@Injectable()
export class StoryQualityService {
  evaluate(story: ComicDraft): ReviewDiagnostic[] {
    const diagnostics: ReviewDiagnostic[] = [];
    const characters = new Map(story.characters.map((character) => [character.id, character]));
    const characterIds = new Set<string>();

    for (const character of story.characters) {
      if (characterIds.has(character.id)) {
        diagnostics.push({
          code: 'duplicate_character_id',
          severity: 'blocking',
          message: 'Character identifiers must be unique: ' + character.id,
        });
      }
      characterIds.add(character.id);
      if (character.goal.trim().length < 8 || character.appearance.trim().length < 8) {
        diagnostics.push({
          code: 'incomplete_character_profile',
          severity: 'blocking',
          message: 'Character ' + character.name + ' needs a clear motivation and visual appearance.',
        });
      }
    }

    story.slides.forEach((slide, index) => {
      if (slide.order !== index + 1) {
        diagnostics.push({
          code: 'slide_order_gap',
          severity: 'blocking',
          slideOrder: slide.order,
          message: 'Slides must be contiguous and ordered from 1.',
        });
      }
      if (slide.panels[0].order !== 1 || slide.panels[1].order !== 2) {
        diagnostics.push({
          code: 'panel_order_invalid',
          severity: 'blocking',
          slideOrder: slide.order,
          message: 'Every slide must contain upper panel 1 followed by lower panel 2.',
        });
      }
    });
    const panels = story.slides.flatMap((slide) => slide.panels.map((panel) => ({ slideOrder: slide.order, panel })));
    panels.forEach(({ slideOrder, panel }, index) => {
      for (const actorId of panel.actorIds) {
        if (!characters.has(actorId)) {
          diagnostics.push({
            code: 'unknown_character',
            severity: 'blocking',
            slideOrder,
            panelOrder: panel.order,
            message: 'Panel references unknown character ' + actorId + '.',
          });
        }
      }
      for (const line of panel.dialogue) {
        if (!characters.has(line.speakerId)) {
          diagnostics.push({
            code: 'unknown_dialogue_speaker',
            severity: 'blocking',
            slideOrder,
            panelOrder: panel.order,
            message: 'Dialogue references unknown speaker ' + line.speakerId + '.',
          });
        }
      }
      if (!panel.cause.trim() || !panel.effect.trim()) {
        diagnostics.push({
          code: 'missing_causal_link',
          severity: 'blocking',
          slideOrder,
          panelOrder: panel.order,
          message: 'Every panel must establish what caused the action and what changed because of it.',
        });
      }
      if (!panel.reaction.trim()) {
        diagnostics.push({
          code: 'missing_character_reaction',
          severity: 'warning',
          slideOrder,
          panelOrder: panel.order,
          message: 'The result of the action has no visible character reaction.',
        });
      }
      for (const interaction of panel.interactions) {
        if (interaction.kind !== 'none' && !interaction.consent) {
          diagnostics.push({
            code: 'consent_or_boundary_violation',
            severity: 'blocking',
            slideOrder,
            panelOrder: panel.order,
            message: 'The story contains ' + interaction.kind + ' without explicit consent or authorization.',
          });
        }
      }
      if (index > 0) {
        const previousEntry = panels[index - 1];
        if (!previousEntry) return;
        const previous = previousEntry.panel;
        const changedLocation = previous.location !== panel.location;
        const changedTime = previous.time !== panel.time;
        if ((changedLocation || changedTime) && panel.transition.trim().length < 12) {
          diagnostics.push({
            code: 'unexplained_transition',
            severity: 'blocking',
            slideOrder,
            panelOrder: panel.order,
            message: 'A location or time change needs an explicit action explaining how the characters got there.',
          });
        }
        const previousObjects = new Set(previous.visibleObjects);
        const currentObjects = new Set(panel.visibleObjects);
        const changes = new Map(panel.objectChanges.map((change) => [change.objectId, change]));
        for (const objectId of currentObjects) {
          if (!previousObjects.has(objectId) && changes.get(objectId)?.change !== 'introduced' &&
              changes.get(objectId)?.change !== 'recovered') {
            diagnostics.push({
              code: 'unexplained_object_appearance',
              severity: 'blocking',
              slideOrder,
              panelOrder: panel.order,
              message: 'Object "' + objectId + '" appeared without an introduction or recovery action.',
            });
          }
        }
        for (const objectId of previousObjects) {
          if (!currentObjects.has(objectId)) {
            const change = changes.get(objectId);
            if (!change || !['removed', 'handed_over', 'consumed'].includes(change.change)) {
              diagnostics.push({
                code: 'unexplained_object_disappearance',
                severity: 'blocking',
                slideOrder,
                panelOrder: panel.order,
                message: 'Object "' + objectId + '" disappeared without an action explaining its removal or transfer.',
              });
            }
          }
        }
      }
    });

    const finalPanel = panels[panels.length - 1]?.panel;
    if (finalPanel && finalPanel.outcome.trim().length < 8) {
      diagnostics.push({
        code: 'unresolved_ending',
        severity: 'blocking',
        slideOrder: story.slides[story.slides.length - 1]?.order,
        panelOrder: finalPanel.order,
        message: 'The final panel must show the outcome of the story conflict or goal.',
      });
    }
    return diagnostics;
  }

  isPublishable(diagnostics: ReviewDiagnostic[]): boolean {
    return !diagnostics.some((diagnostic) => diagnostic.severity === 'blocking');
  }

  meetsEditorialThreshold(scores: EditorialScoreCard, diagnostics: ReviewDiagnostic[]): boolean {
    const required: Array<keyof EditorialScoreCard> = ['hook', 'storyDevelopment', 'plotTurn', 'logic', 'transitions', 'characterConsistency', 'ending', 'visualClarity'];
    return required.every((key) => Number(scores[key]) >= EDITORIAL_SCORE_THRESHOLD) &&
      !diagnostics.some((diagnostic) => diagnostic.severity === 'blocking');
  }
}
