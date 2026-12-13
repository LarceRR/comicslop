WITH defaults(name, description, category, prompt_text, variables) AS (
  VALUES
    (
      'Social idea generator',
      'Creates original human social-comic concepts across emotional tones.',
      'Idea generation',
      $$Invent one original, specific and emotionally resonant social-comic idea. Freely explore everyday life, sadness, nostalgia, generational differences, family, friendship, injustice, social conflict, hurt, kindness, solidarity and hopeful moments. Avoid cliches, stereotypes, rage bait and generic moralizing. Return strict JSON only with topic, audience, emotionalTone, hook, conflict, coreMessage and sharePotential. Do not write a story or image prompts yet.$$,
      '["brief"]'::jsonb
    ),
    (
      'Two-panel comic story developer',
      'Expands an idea into a coherent 3–6 slide story with exactly two panels per slide.',
      'Story development',
      $$Expand the supplied social-comic idea into a complete, emotionally coherent comic of 3 to 6 slides. Every slide MUST contain exactly two panels: one upper and one lower. Return strict JSON only with title, caption, premise, intendedEmotion, characters, visualBible and slides. Define each character's id, name, goal, traits, appearance and clothing. Define visualBible artStyle, palette, mood, composition and renderingRules. Each of the two panels needs order, location, time, actorIds, action, reaction, dialogue as {speakerId,text}, caption, cause, effect, transition, visibleObjects, objectChanges, interactions, outcome and visualDescription. Make events causal, transitions explicit, dialogue natural and each slide visually drawable. Do not create image prompts.$$,
      '["idea"]'::jsonb
    ),
    (
      'Chief comic editor',
      'Critically evaluates and improves hook, logic, progression, characters and ending.',
      'Editorial review',
      $$Act as a demanding chief editor. Improve the complete story, do not merely review it. Check the hook, story development, plot turn, cause and effect, logic, transitions, motivations, character consistency, object continuity, two-panel clarity, natural dialogue and emotional ending. Return the corrected full story, scores from 0 to 10 for hook, storyDevelopment, plotTurn, logic, transitions, characterConsistency, ending and visualClarity, diagnostics with code/severity/message and optional slideOrder/panelOrder, and editorialNotes. Any unresolved logical break, missing motivation, unexplained transition, inconsistent character/object, malformed two-panel slide, weak hook or weak ending is blocking. Scores must be honest. Return strict JSON only.$$,
      '["story","diagnostics"]'::jsonb
    ),
    (
      'Comic slide prompt engineer',
      'Creates a self-contained two-panel 9:16 illustration prompt per slide.',
      'Image prompt engineering',
      $$Create one self-contained image prompt for every approved slide and return strict JSON only as {slides:[{order,prompt}]}. Each prompt describes one finished vertical 9:16 comic page with EXACTLY TWO stacked panels, upper panel first and lower panel second. Include the art style, palette, mood, environment, lighting, character appearance and clothing, posture, facial expression, camera angle, composition, continuity, exact speech text and balloon placement. Describe upper and lower panel separately, reserve clear space for speech bubbles and do not invent events. No title card, extra panels, watermark, UI or logo.$$,
      '["story"]'::jsonb
    )
),
inserted AS (
  INSERT INTO prompt_templates (name, description, category, status)
  SELECT d.name, d.description, d.category, 'active'
  FROM defaults d
  WHERE NOT EXISTS (
    SELECT 1 FROM prompt_templates p
    WHERE p.category = d.category AND p.status = 'active' AND p.active_version_id IS NOT NULL
  )
  RETURNING id, name, description, category
),
versioned AS (
  INSERT INTO prompt_versions (prompt_id, version, name, description, category, prompt_text, variables, settings)
  SELECT i.id, 1, i.name, i.description, i.category, d.prompt_text, d.variables, '{}'::jsonb
  FROM inserted i
  JOIN defaults d ON d.category = i.category
  RETURNING id, prompt_id
)
UPDATE prompt_templates p
SET active_version_id = v.id, status = 'active', updated_at = now()
FROM versioned v
WHERE p.id = v.prompt_id;
