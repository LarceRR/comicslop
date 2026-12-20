ALTER TABLE generation_runs
  ADD COLUMN text_provider text NOT NULL DEFAULT 'replicate'
    CHECK (text_provider IN ('replicate', 'openrouter')),
  ADD COLUMN text_model text;

ALTER TABLE generation_runs
  ALTER COLUMN text_provider SET DEFAULT 'openrouter';
