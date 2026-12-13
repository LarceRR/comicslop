WITH defaults(name, description, category, prompt_text, variables) AS (
  VALUES
    (
      'Default story generation',
      'Baseline story structure and continuity instructions. Safe fallback for first-time setup.',
      'Story generation',
      $$Create an original short comic story as strict JSON.
Required JSON keys: title, caption, premise, characters, panels.
Use 3 to 10 panels. Character objects: id, name, goal, traits.
Each panel must have: order (1-based), location, time, actorIds, action, reaction, dialogue, caption, cause, effect, transition, visibleObjects, objectChanges, interactions, imagePrompt, outcome.
objectChanges contains objectId, change (introduced, removed, handed_over, consumed, recovered, used), explanation.
interactions contain kind (none, physical_contact, privacy, personal_data, intimate), consent (boolean), description.
Every action must have an understandable motivation, cause and consequence.
Explain every location/time transition with a concrete movement or event.
Keep visible object continuity: explicitly introduce, remove, transfer or consume objects.
Respect consent, privacy and personal boundaries. Do not depict non-consensual contact or privacy violations as acceptable.
Keep characters, clothing and props visually consistent across imagePrompt values.
Do not omit intermediate actions necessary to understand the plot.
Return only valid JSON with no Markdown fences.$$,
      '["brief"]'::jsonb
    ),
    (
      'Default story critique',
      'Checks causality, continuity and consent boundaries.',
      'Story critique',
      $$Review comic continuity. Return JSON with a diagnostics array; each diagnostic has code, severity (warning or blocking), message, and optional panelOrder. Focus on causal continuity, motivations, intermediate actions, spatial/time transitions, object continuity, consent/social boundaries and character reactions. Do not flag stylistic preferences.$$,
      '["story"]'::jsonb
    ),
    (
      'Default story revision',
      'Resolves blocking QA findings without changing the premise.',
      'Story revision',
      $$Revise the supplied story to resolve every blocking diagnostic while preserving its premise and characters. Maintain strict JSON structure and all required fields. Do not omit intermediate actions, causal transitions, object continuity, or consent context. Return only valid JSON with no Markdown fences.$$,
      '["story","diagnostics"]'::jsonb
    ),
    (
      'Default image generation',
      'Baseline image instruction that wraps each panel visual prompt.',
      'Image generation',
      $$Create a polished, high-quality comic illustration. Follow the supplied visual direction precisely. Maintain consistent characters, clothing, props, palette and rendering style across panels. No watermark, UI, borders, captions or lettering unless explicitly requested. Visual direction: {{image_prompt}}$$,
      '["image_prompt"]'::jsonb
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
