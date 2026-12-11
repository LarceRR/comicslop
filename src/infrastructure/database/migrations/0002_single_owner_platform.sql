CREATE TABLE owner_sessions (
  token_hash text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT owner_sessions_hash_length CHECK (length(token_hash) = 64)
);
CREATE INDEX owner_sessions_expiry_idx ON owner_sessions (expires_at) WHERE revoked_at IS NULL;

CREATE TABLE oauth_states (
  state_hash text PRIMARY KEY,
  provider text NOT NULL CHECK (provider IN ('vk', 'instagram')),
  owner_session_hash text NOT NULL REFERENCES owner_sessions(token_hash) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  replace_existing boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE social_connections (
  provider text PRIMARY KEY CHECK (provider IN ('vk', 'instagram')),
  external_id text NOT NULL,
  display_name text NOT NULL,
  granted_scopes text[] NOT NULL DEFAULT '{}',
  encrypted_credentials jsonb NOT NULL,
  token_expires_at timestamptz,
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'needs_reauth', 'disconnected', 'error')),
  connected_at timestamptz NOT NULL DEFAULT now(),
  last_validated_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_events (
  id bigserial PRIMARY KEY,
  event_type text NOT NULL,
  subject_type text NOT NULL,
  subject_id text,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_created_at_idx ON audit_events (created_at DESC);

CREATE TABLE generation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_key text NOT NULL UNIQUE,
  quota_date date NOT NULL,
  quota_consumed boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'qa_failed', 'ready', 'failed', 'cancelled')),
  current_stage text NOT NULL DEFAULT 'queued',
  brief text NOT NULL,
  input jsonb NOT NULL DEFAULT '{}',
  story jsonb,
  diagnostics jsonb NOT NULL DEFAULT '[]',
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX generation_runs_quota_idx ON generation_runs (quota_date) WHERE quota_consumed = true;
CREATE INDEX generation_runs_status_idx ON generation_runs (status, created_at DESC);

CREATE TABLE content_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  generation_run_id uuid UNIQUE REFERENCES generation_runs(id) ON DELETE SET NULL,
  title text NOT NULL,
  caption text NOT NULL DEFAULT '',
  story jsonb NOT NULL,
  quality_report jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ready', 'publishing', 'published', 'failed', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX content_items_status_idx ON content_items (status, created_at DESC);

CREATE TABLE media_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  content_item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position >= 0),
  mime_type text NOT NULL,
  width integer NOT NULL CHECK (width > 0),
  height integer NOT NULL CHECK (height > 0),
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  checksum_sha256 text NOT NULL,
  storage_driver text NOT NULL CHECK (storage_driver IN ('local', 'r2')),
  storage_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'missing', 'deleting')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (content_item_id, position)
);
CREATE INDEX media_assets_content_order_idx ON media_assets (content_item_id, position);

CREATE TABLE distributions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  content_item_id uuid NOT NULL UNIQUE REFERENCES content_items(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'queued', 'publishing', 'published', 'partial', 'failed', 'awaiting_destinations')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE publication_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  distribution_id uuid NOT NULL REFERENCES distributions(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('vk', 'instagram')),
  connection_provider text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('ready', 'scheduled', 'queued', 'publishing', 'published', 'failed', 'needs_reauth', 'unknown', 'cancelled')),
  idempotency_key text NOT NULL UNIQUE,
  scheduled_at timestamptz,
  external_post_id text,
  permalink text,
  provider_metadata jsonb NOT NULL DEFAULT '{}',
  published_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (distribution_id, provider)
);
CREATE INDEX publication_deliveries_due_idx ON publication_deliveries (status, scheduled_at);

CREATE TABLE publication_attempts (
  id bigserial PRIMARY KEY,
  delivery_id uuid NOT NULL REFERENCES publication_deliveries(id) ON DELETE CASCADE,
  attempt_number integer NOT NULL,
  status text NOT NULL CHECK (status IN ('started', 'succeeded', 'retryable_error', 'permanent_error', 'needs_reauth', 'ambiguous')),
  provider_code text,
  provider_message text,
  metadata jsonb NOT NULL DEFAULT '{}',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (delivery_id, attempt_number)
);

CREATE TABLE generation_schedule_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  timezone text NOT NULL DEFAULT 'Europe/Amsterdam',
  active_days integer[] NOT NULL DEFAULT ARRAY[1,2,3,4,5,6,7],
  window_start time NOT NULL DEFAULT '09:00',
  window_end time NOT NULL DEFAULT '21:00',
  daily_quota integer NOT NULL DEFAULT 4 CHECK (daily_quota BETWEEN 1 AND 24),
  paused boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (window_end > window_start)
);
INSERT INTO generation_schedule_settings (singleton) VALUES (true) ON CONFLICT DO NOTHING;
