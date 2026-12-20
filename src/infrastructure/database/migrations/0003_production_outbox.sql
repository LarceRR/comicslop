CREATE TABLE generation_stage_runs (
  id bigserial PRIMARY KEY,
  generation_run_id uuid NOT NULL REFERENCES generation_runs(id) ON DELETE CASCADE,
  stage text NOT NULL,
  attempt integer NOT NULL CHECK (attempt > 0),
  status text NOT NULL CHECK (status IN ('started', 'completed', 'failed')),
  provider text,
  model text,
  input_metadata jsonb NOT NULL DEFAULT '{}',
  output_metadata jsonb NOT NULL DEFAULT '{}',
  error_message text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (generation_run_id, stage, attempt)
);
CREATE INDEX generation_stage_runs_history_idx ON generation_stage_runs (generation_run_id, started_at);

CREATE TABLE job_outbox (
  id bigserial PRIMARY KEY,
  event_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  payload jsonb NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  dispatched_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_outbox_pending_idx ON job_outbox (created_at) WHERE dispatched_at IS NULL;
