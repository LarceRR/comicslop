ALTER TABLE generation_runs
  ADD COLUMN IF NOT EXISTS retry_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz;

CREATE INDEX IF NOT EXISTS generation_runs_retry_idx
  ON generation_runs (next_retry_at)
  WHERE status = 'failed' AND next_retry_at IS NOT NULL;
