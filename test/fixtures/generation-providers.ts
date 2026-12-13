import { createHash } from 'node:crypto';
import { comicStorySchema } from '../../src/production/story.schema';
import type {
  ComicStory,
  GeneratedImage,
  ImageGenerationProvider,
  ReviewDiagnostic,
  TextGenerationProvider,
} from '../../src/production/production.types';

export class DeterministicTextGenerationProvider implements TextGenerationProvider {
  async generateStory(brief: string): Promise<ComicStory> {
    const seed = createHash('sha1').update(brief).digest('hex').slice(0, 6);
    return comicStorySchema.parse({
      title: 'The Lost Clock ' + seed,
      caption: brief.slice(0, 400),
      premise:
        'A careful station keeper helps a traveller return a misplaced brass clock before the final train leaves.',
      characters: [
        {
          id: 'mira',
          name: 'Mira',
          goal: 'Return the misplaced brass clock to the station keeper before the last train departs.',
          traits: ['observant', 'patient'],
        },
        {
          id: 'keeper',
          name: 'The keeper',
          goal: 'Recover the clock and keep the station ready for the final departure.',
          traits: ['kind', 'methodical'],
        },
      ],
      panels: [
        {
          order: 1,
          location: 'Quiet railway platform',
          time: 'Late afternoon',
          actorIds: ['mira'],
          action:
            'Mira notices a brass clock resting beneath the platform bench and carefully picks it up.',
          reaction: 'She checks the empty platform and decides to find its owner.',
          dialogue: ['Mira: Someone must be looking for this.'],
          caption: 'An unexpected find.',
          cause: 'A glint beneath the bench catches Mira attention.',
          effect: 'The clock is now in Mira hands and needs to be returned.',
          transition: '',
          visibleObjects: ['brass clock'],
          objectChanges: [
            {
              objectId: 'brass clock',
              change: 'introduced',
              explanation: 'Mira discovers the clock under the bench and picks it up.',
            },
          ],
          interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt:
            'Wide comic panel, railway platform in late afternoon, Mira with a mustard scarf finding a small brass pocket clock under a bench, consistent character design.',
          outcome: 'Mira decides to ask the station keeper for help.',
        },
        {
          order: 2,
          location: 'Quiet railway platform',
          time: 'Late afternoon',
          actorIds: ['mira', 'keeper'],
          action:
            'Mira walks to the station window and shows the clock to the keeper, who recognizes the engraved initials.',
          reaction:
            'The keeper relaxes and explains that a passenger left it behind moments earlier.',
          dialogue: ['Keeper: I know who this belongs to.'],
          caption: 'A familiar engraving.',
          cause: 'Mira asks the keeper whether the clock belongs to someone at the station.',
          effect: 'The initials identify the passenger who lost it.',
          transition:
            'Mira crosses the platform to the nearby station window while keeping the clock in her hand.',
          visibleObjects: ['brass clock'],
          objectChanges: [],
          interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt:
            'Wide comic panel at the same railway station window, Mira in the same mustard scarf showing the brass pocket clock to the station keeper, keep the same clock design.',
          outcome: 'The keeper points Mira toward the waiting passenger near the gate.',
        },
        {
          order: 3,
          location: 'Station exit gate',
          time: 'Late afternoon',
          actorIds: ['mira', 'keeper'],
          action:
            'The keeper accompanies Mira to the gate, where the passenger confirms the initials and accepts the clock.',
          reaction: 'The passenger smiles with relief as Mira waves goodbye.',
          dialogue: ['Passenger: I thought it was gone for good.'],
          caption: 'Back where it belongs.',
          cause: 'The keeper knows where the passenger is waiting and guides Mira to the gate.',
          effect: 'The clock returns to its owner before the final train.',
          transition:
            'Mira and the keeper walk together from the station window to the nearby exit gate.',
          visibleObjects: [],
          objectChanges: [
            {
              objectId: 'brass clock',
              change: 'handed_over',
              explanation:
                'Mira gives the clock to the passenger after the passenger confirms the engraved initials.',
            },
          ],
          interactions: [{ kind: 'none', consent: true, description: '' }],
          imagePrompt:
            'Wide comic panel by the station exit gate, Mira and keeper watch a relieved passenger holding the same brass pocket clock, consistent outfits and warm late-afternoon light.',
          outcome:
            'The passenger leaves with the clock and Mira returns to the platform knowing it reached its owner.',
        },
      ],
    });
  }

  async critiqueStory(): Promise<ReviewDiagnostic[]> {
    return [];
  }

  async reviseStory(story: ComicStory): Promise<ComicStory> {
    return story;
  }
}

const FIXTURE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3sAAAAASUVORK5CYII=',
  'base64',
);

export class DeterministicImageGenerationProvider implements ImageGenerationProvider {
  async generateImage(): Promise<GeneratedImage> {
    return { bytes: FIXTURE_PNG, mimeType: 'image/png' };
  }
}
