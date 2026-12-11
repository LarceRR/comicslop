import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { comicDraftSchema } from '../../src/production/story.schema';
import type {
  ComicDraft,
  ComicIdea,
  GeneratedImage,
  ImageGenerationProvider,
  ReviewDiagnostic,
  TextGenerationProvider,
} from '../../src/production/production.types';

export class DeterministicTextGenerationProvider implements TextGenerationProvider {
  async generateIdea(brief: string): Promise<ComicIdea> {
    const seed = createHash('sha1').update(brief).digest('hex').slice(0, 6);
    return {
      topic: 'A misplaced brass clock brings two strangers together ' + seed,
      audience: 'People who value kindness and small everyday acts',
      emotionalTone: 'Warm, nostalgic and hopeful',
      hook: 'A stranger finds a clock with an inscription that seems to be addressed to someone who is no longer there.',
      conflict: 'The clock must be returned before the final train leaves, but its owner is nowhere to be seen.',
      coreMessage: 'Small acts of attention can restore something important to another person.',
      sharePotential: 'The familiar feeling of losing something meaningful and receiving unexpected kindness.',
    };
  }

  async developStory(idea: ComicIdea): Promise<ComicDraft> {
    const story = {
      title: 'The Lost Clock',
      caption: idea.coreMessage,
      premise: 'A careful station keeper helps a traveller return a misplaced brass clock before the final train leaves.',
      intendedEmotion: 'A quiet sense of warmth and nostalgia',
      characters: [
        { id: 'mira', name: 'Mira', goal: 'Return the misplaced brass clock to its owner before the final train departs.', traits: ['observant', 'patient'], appearance: 'Young adult with short dark hair and a thoughtful expression.', clothing: 'Mustard yellow scarf, charcoal coat and practical shoes.' },
        { id: 'keeper', name: 'The keeper', goal: 'Help identify the owner and make sure the clock is returned safely.', traits: ['kind', 'methodical'], appearance: 'Older station keeper with gentle eyes and a neat moustache.', clothing: 'Dark railway uniform, cap and brass name badge.' },
      ],
      visualBible: {
        artStyle: 'Expressive hand-drawn graphic-novel illustration with clean ink lines and subtle paper texture.',
        palette: ['warm amber', 'muted navy', 'cream', 'charcoal'],
        mood: 'Quiet, humane and nostalgic',
        composition: 'Vertical comic page with two clearly separated horizontal panels and readable silhouettes.',
        renderingRules: ['Keep character faces and clothing identical on every slide.', 'Keep the brass clock design consistent and clearly visible.'],
      },
      slides: [
        {
          order: 1,
          panels: [
            { order: 1, location: 'Quiet railway platform', time: 'Late afternoon', actorIds: ['mira'], action: 'Mira notices a brass clock resting beneath the platform bench and carefully picks it up.', reaction: 'She checks the empty platform and decides to find its owner.', dialogue: [{ speakerId: 'mira', text: 'Someone must be looking for this.' }], caption: 'An unexpected find.', cause: 'A small glint beneath the bench catches Mira attention.', effect: 'The clock is now in Mira hands and needs to be returned.', transition: '', visibleObjects: ['brass clock', 'platform bench'], objectChanges: [{ objectId: 'brass clock', change: 'introduced', explanation: 'Mira discovers the clock under the bench and picks it up.' }], interactions: [{ kind: 'none', consent: true, description: '' }], outcome: 'Mira decides to ask the station keeper for help.', visualDescription: 'Mira crouches beside the bench and picks up the brass pocket clock.' },
            { order: 2, location: 'Quiet railway platform', time: 'Late afternoon', actorIds: ['mira'], action: 'Mira turns the clock over and notices a small engraved name on its back.', reaction: 'Her expression softens and she decides the engraving may help find its owner.', dialogue: [{ speakerId: 'mira', text: 'There is a name on the back.' }], caption: '', cause: 'Having picked up the clock, Mira examines it closely.', effect: 'The engraving gives her a clue about who lost it.', transition: 'Mira remains beside the same bench and turns the clock in her hands.', visibleObjects: ['brass clock', 'platform bench'], objectChanges: [], interactions: [{ kind: 'none', consent: true, description: '' }], outcome: 'Mira heads to the station window to ask for help.', visualDescription: 'Close view of Mira holding the same pocket clock and reading its engraving.' },
          ],
        },
        {
          order: 2,
          panels: [
            { order: 1, location: 'Station window', time: 'Late afternoon', actorIds: ['mira', 'keeper'], action: 'Mira walks to the station window and shows the engraving to the keeper.', reaction: 'The keeper recognizes the initials and looks toward the gate.', dialogue: [{ speakerId: 'keeper', text: 'I know who this belongs to.' }], caption: 'A familiar engraving.', cause: 'Mira asks the keeper whether the initials are familiar.', effect: 'The keeper identifies the passenger who lost the clock.', transition: 'Mira crosses the platform to the nearby station window while keeping the clock in her hand.', visibleObjects: ['brass clock', 'station window'], objectChanges: [{ objectId: 'platform bench', change: 'removed', explanation: 'Mira has left the bench and moved to the station window.' }, { objectId: 'station window', change: 'introduced', explanation: 'The next scene moves to the station window where the keeper works.' }], interactions: [{ kind: 'none', consent: true, description: '' }], outcome: 'The keeper points Mira toward the passenger near the gate.', visualDescription: 'Mira shows the same pocket clock to the keeper at the station window.' },
            { order: 2, location: 'Station window', time: 'Late afternoon', actorIds: ['mira', 'keeper'], action: 'The keeper explains that a passenger asked about the clock only moments earlier.', reaction: 'Mira looks toward the gate with renewed urgency.', dialogue: [{ speakerId: 'mira', text: 'Then maybe I can still catch them.' }], caption: '', cause: 'The keeper recognizes the initials and remembers the passenger.', effect: 'Mira learns that the owner is still inside the station.', transition: 'The keeper points across the same concourse toward the exit gate.', visibleObjects: ['brass clock', 'station window'], objectChanges: [], interactions: [{ kind: 'none', consent: true, description: '' }], outcome: 'Mira and the keeper leave together for the gate.', visualDescription: 'The keeper points toward the gate as Mira holds the clock tightly.' },
          ],
        },
        {
          order: 3,
          panels: [
            { order: 1, location: 'Station exit gate', time: 'Late afternoon', actorIds: ['mira', 'keeper'], action: 'Mira and the keeper reach the exit gate where a worried passenger is checking their empty coat pocket.', reaction: 'Mira realizes the passenger must be the owner and steps closer.', dialogue: [{ speakerId: 'mira', text: 'Excuse me, did you lose this?' }], caption: 'Just in time.', cause: 'The keeper leads Mira to the gate where the passenger is waiting.', effect: 'Mira finds a likely owner before the final train leaves.', transition: 'Mira and the keeper walk from the station window to the nearby exit gate.', visibleObjects: ['brass clock', 'exit gate'], objectChanges: [{ objectId: 'station window', change: 'removed', explanation: 'The story has moved away from the station window to the exit gate.' }, { objectId: 'exit gate', change: 'introduced', explanation: 'The keeper and Mira arrive at the exit gate.' }], interactions: [{ kind: 'none', consent: true, description: '' }], outcome: 'The passenger recognizes the clock and reaches out to take it.', visualDescription: 'Mira holds out the brass clock to a worried passenger near the exit gate.' },
            { order: 2, location: 'Station exit gate', time: 'Late afternoon', actorIds: ['mira', 'keeper'], action: 'The passenger confirms the engraving and accepts the clock with visible relief.', reaction: 'Mira smiles quietly as the passenger thanks her.', dialogue: [{ speakerId: 'mira', text: 'I am glad it found its way back.' }], caption: 'Some things are worth bringing back.', cause: 'The passenger confirms the engraved initials and accepts the clock.', effect: 'The lost clock is safely returned to its owner.', transition: 'The three remain together beside the same exit gate.', visibleObjects: ['brass clock', 'exit gate'], objectChanges: [], interactions: [{ kind: 'none', consent: true, description: '' }], outcome: 'The passenger leaves with the clock and Mira returns to the platform knowing it reached its owner.', visualDescription: 'The relieved passenger holds the same clock while Mira and the keeper exchange a warm smile.' },
          ],
        },
      ],
    };
    return comicDraftSchema.parse(story);
  }

  async reviewAndImproveStory(story: ComicDraft): Promise<{
    story: ComicDraft;
    scores: { hook: number; storyDevelopment: number; plotTurn: number; logic: number; transitions: number; characterConsistency: number; ending: number; visualClarity: number };
    diagnostics: ReviewDiagnostic[];
    editorialNotes: string[];
  }> {
    return {
      story,
      scores: { hook: 9, storyDevelopment: 9, plotTurn: 9, logic: 10, transitions: 10, characterConsistency: 10, ending: 9, visualClarity: 9 },
      diagnostics: [],
      editorialNotes: ['The opening image establishes the object and the emotional question immediately.'],
    };
  }

  async createImagePrompts(story: ComicDraft) {
    return story.slides.map((slide) => ({
      order: slide.order,
      prompt: 'A production-ready vertical 9:16 two-panel comic page. Upper panel: ' + slide.panels[0].visualDescription + ' Lower panel: ' + slide.panels[1].visualDescription + ' Maintain the same visual bible, character design and warm palette. Include accurate speech balloons.',
    }));
  }
}

export class DeterministicImageGenerationProvider implements ImageGenerationProvider {
  async generateImage(): Promise<GeneratedImage> {
    const bytes = await sharp({ create: { width: 16, height: 9, channels: 3, background: { r: 245, g: 220, b: 180 } } }).resize(1024, 1792).png().toBuffer();
    return { bytes, mimeType: 'image/png' };
  }
}
