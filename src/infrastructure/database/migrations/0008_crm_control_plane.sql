CREATE TABLE prompt_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  category text NOT NULL,
  model text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  active_version_id uuid,
  usage_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE prompt_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prompt_id uuid NOT NULL REFERENCES prompt_templates(id) ON DELETE CASCADE,
  version integer NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  category text NOT NULL,
  prompt_text text NOT NULL,
  model text,
  variables jsonb NOT NULL DEFAULT '[]',
  settings jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (prompt_id, version)
);

ALTER TABLE prompt_templates
  ADD CONSTRAINT prompt_templates_active_version_fk
  FOREIGN KEY (active_version_id) REFERENCES prompt_versions(id) ON DELETE SET NULL;

CREATE TABLE prompt_executions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prompt_id uuid NOT NULL REFERENCES prompt_templates(id) ON DELETE CASCADE,
  version_id uuid REFERENCES prompt_versions(id) ON DELETE SET NULL,
  generation_run_id uuid REFERENCES generation_runs(id) ON DELETE SET NULL,
  actual_prompt text NOT NULL,
  model text,
  input_variables jsonb NOT NULL DEFAULT '{}',
  parameters jsonb NOT NULL DEFAULT '{}',
  result_reference text,
  token_usage jsonb,
  cost jsonb,
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX prompt_executions_prompt_idx ON prompt_executions(prompt_id, created_at DESC);

CREATE TABLE content_change_history (
  id bigserial PRIMARY KEY,
  content_item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  change_type text NOT NULL,
  before_data jsonb NOT NULL DEFAULT '{}',
  after_data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX content_change_history_content_idx ON content_change_history(content_item_id, created_at DESC);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  link text,
  read_at timestamptz,
  dedupe_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_unread_idx ON notifications(created_at DESC) WHERE read_at IS NULL;
