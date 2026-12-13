import { DeterministicTextGenerationProvider } from '../../test/fixtures/generation-providers';
import { StoryQualityService } from './story-quality.service';

describe('StoryQualityService', () => {
  const provider = new DeterministicTextGenerationProvider();
  const quality = new StoryQualityService();

  it('accepts a coherent story with explicit transitions and object continuity', async () => {
    const story = await provider.generateStory('A short, kind story');
    expect(quality.evaluate(story)).toEqual([]);
    expect(quality.isPublishable(quality.evaluate(story))).toBe(true);
  });

  it('flags unexplained location changes and missing object transfers', async () => {
    const story = await provider.generateStory('A short, kind story');
    story.panels = story.panels.map((panel, index) =>
      index === 2 ? { ...panel, transition: '', objectChanges: [] } : panel,
    );
    const diagnostics = quality.evaluate(story);
    expect(diagnostics.map((item) => item.code)).toContain('unexplained_transition');
    expect(diagnostics.map((item) => item.code)).toContain('unexplained_object_disappearance');
    expect(quality.isPublishable(diagnostics)).toBe(false);
  });

  it('blocks an interaction without consent', async () => {
    const story = await provider.generateStory('A short, kind story');
    story.panels = story.panels.map((panel, index) =>
      index === 1
        ? {
            ...panel,
            interactions: [
              { kind: 'physical_contact', consent: false, description: 'Unwanted contact' },
            ],
          }
        : panel,
    );
    expect(quality.evaluate(story).map((item) => item.code)).toContain(
      'consent_or_boundary_violation',
    );
  });
});
