ALTER TABLE generation_runs
  ADD COLUMN idea jsonb,
  ADD COLUMN story_draft jsonb,
  ADD COLUMN editorial_review jsonb,
  ADD COLUMN image_prompts jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN images_approved boolean NOT NULL DEFAULT false,
  ADD COLUMN pause_requested boolean NOT NULL DEFAULT false,
  ADD COLUMN pause_reason text,
  ADD COLUMN content_item_id uuid REFERENCES content_items(id) ON DELETE SET NULL;

ALTER TABLE generation_runs DROP CONSTRAINT IF EXISTS generation_runs_status_check;
ALTER TABLE generation_runs
  ADD CONSTRAINT generation_runs_status_check
  CHECK (status IN ('queued', 'running', 'paused', 'awaiting_approval', 'qa_failed', 'ready', 'failed', 'cancelled'));

CREATE INDEX generation_runs_content_item_idx ON generation_runs(content_item_id) WHERE content_item_id IS NOT NULL;
CREATE INDEX generation_runs_pipeline_status_idx ON generation_runs(status, updated_at DESC);

CREATE TABLE generation_pipeline_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled_stages jsonb NOT NULL DEFAULT '{"idea_generation":true,"story_development":true,"editorial_review":true,"image_generation":true}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO generation_pipeline_settings(singleton)
VALUES (true)
ON CONFLICT (singleton) DO NOTHING;

ALTER TABLE content_items
  ADD COLUMN rating smallint CHECK (rating BETWEEN 1 AND 5),
  ADD COLUMN rating_feedback text;
