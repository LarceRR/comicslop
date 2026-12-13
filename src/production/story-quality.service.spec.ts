import { DeterministicTextGenerationProvider } from '../../test/fixtures/generation-providers';
import { StoryQualityService } from './story-quality.service';

describe('StoryQualityService', () => {
  const provider = new DeterministicTextGenerationProvider();
  const quality = new StoryQualityService();

  it('accepts a coherent 3–6 slide story with exactly two panels per slide', async () => {
    const idea = await provider.generateIdea('A short, kind story');
    const story = await provider.developStory(idea);
    expect(story.slides).toHaveLength(3);
    expect(story.slides.every((slide) => slide.panels.length === 2)).toBe(true);
    expect(quality.evaluate(story)).toEqual([]);
  });

  it('flags unexplained location changes and missing object transfers', async () => {
    const idea = await provider.generateIdea('A short, kind story');
    const story = await provider.developStory(idea);
    const previous = story.slides[0]!;
    const changed = story.slides[1]!;
    story.slides[1] = {
      ...changed,
      panels: [
        { ...changed.panels[0], location: 'Unexpected place', transition: '', visibleObjects: [] },
        { ...changed.panels[1], visibleObjects: [] },
      ],
    };
    const diagnostics = quality.evaluate(story);
    expect(diagnostics.map((item) => item.code)).toContain('unexplained_transition');
    expect(diagnostics.map((item) => item.code)).toContain('unexplained_object_disappearance');
    expect(quality.isPublishable(diagnostics)).toBe(false);
    expect(previous.panels).toHaveLength(2);
  });

  it('blocks an interaction without consent', async () => {
    const idea = await provider.generateIdea('A short, kind story');
    const story = await provider.developStory(idea);
    const first = story.slides[0]!;
    story.slides[0] = {
      ...first,
      panels: [
        first.panels[0],
        { ...first.panels[1], interactions: [{ kind: 'physical_contact', consent: false, description: 'Unwanted contact' }] },
      ],
    };
    expect(quality.evaluate(story).map((item) => item.code)).toContain('consent_or_boundary_violation');
  });

  it('requires every editorial dimension to score at least eight and no blocking diagnostics', async () => {
    const scores = { hook: 8, storyDevelopment: 8, plotTurn: 8, logic: 8, transitions: 8, characterConsistency: 8, ending: 8, visualClarity: 8 };
    expect(quality.meetsEditorialThreshold(scores, [])).toBe(true);
    expect(quality.meetsEditorialThreshold({ ...scores, hook: 7 }, [])).toBe(false);
    expect(quality.meetsEditorialThreshold(scores, [{ code: 'broken_logic', severity: 'blocking', message: 'A cause is missing.' }])).toBe(false);
  });
});
