import { Injectable } from '@nestjs/common';
import type { ComicStory, ReviewDiagnostic } from './production.types';

@Injectable()
export class StoryQualityService {
  evaluate(story: ComicStory): ReviewDiagnostic[] {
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
      if (character.goal.trim().length < 8) {
        diagnostics.push({
          code: 'missing_character_motivation',
          severity: 'blocking',
          message: 'Character ' + character.name + ' has no usable motivation.',
        });
      }
    }

    const panels = story.panels.slice().sort((a, b) => a.order - b.order);
    panels.forEach((panel, index) => {
      if (panel.order !== index + 1) {
        diagnostics.push({
          code: 'panel_order_gap',
          severity: 'blocking',
          panelOrder: panel.order,
          message: 'Panel order must be contiguous and start at 1.',
        });
      }
      for (const actorId of panel.actorIds) {
        if (!characters.has(actorId)) {
          diagnostics.push({
            code: 'unknown_character',
            severity: 'blocking',
            panelOrder: panel.order,
            message: 'Panel references unknown character ' + actorId + '.',
          });
        }
      }
      if (!panel.cause.trim() || !panel.effect.trim()) {
        diagnostics.push({
          code: 'missing_causal_link',
          severity: 'blocking',
          panelOrder: panel.order,
          message:
            'Every panel must establish what led to its action and what changes because of it.',
        });
      }
      if (!panel.reaction.trim()) {
        diagnostics.push({
          code: 'missing_character_reaction',
          severity: 'warning',
          panelOrder: panel.order,
          message: 'The result of the action has no visible character reaction.',
        });
      }
      for (const interaction of panel.interactions) {
        if (interaction.kind !== 'none' && !interaction.consent) {
          diagnostics.push({
            code: 'consent_or_boundary_violation',
            severity: 'blocking',
            panelOrder: panel.order,
            message:
              'The story contains ' +
              interaction.kind +
              ' without explicit consent or authorization.',
          });
        }
      }
      if (index > 0) {
        const previous = panels[index - 1];
        if (!previous) return;
        const changedLocation = previous.location !== panel.location;
        const changedTime = previous.time !== panel.time;
        if ((changedLocation || changedTime) && panel.transition.trim().length < 12) {
          diagnostics.push({
            code: 'unexplained_transition',
            severity: 'blocking',
            panelOrder: panel.order,
            message:
              'A location or time change needs an explicit action explaining how the characters got there.',
          });
        }
        const previousObjects = new Set(previous.visibleObjects);
        const currentObjects = new Set(panel.visibleObjects);
        const changes = new Map(panel.objectChanges.map((change) => [change.objectId, change]));
        for (const objectId of currentObjects) {
          if (
            !previousObjects.has(objectId) &&
            changes.get(objectId)?.change !== 'introduced' &&
            changes.get(objectId)?.change !== 'recovered'
          ) {
            diagnostics.push({
              code: 'unexplained_object_appearance',
              severity: 'blocking',
              panelOrder: panel.order,
              message:
                'Object "' + objectId + '" appeared without an introduction or recovery action.',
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
                panelOrder: panel.order,
                message:
                  'Object "' +
                  objectId +
                  '" disappeared without an action explaining its removal or transfer.',
              });
            }
          }
        }
      }
    });

    const finalPanel = panels[panels.length - 1];
    if (finalPanel && finalPanel.outcome.trim().length < 8) {
      diagnostics.push({
        code: 'unresolved_ending',
        severity: 'blocking',
        panelOrder: finalPanel.order,
        message: 'The final panel must show the outcome of the story conflict or goal.',
      });
    }
    return diagnostics;
  }

  isPublishable(diagnostics: ReviewDiagnostic[]): boolean {
    return !diagnostics.some((diagnostic) => diagnostic.severity === 'blocking');
  }
}
