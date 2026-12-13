CREATE TABLE IF NOT EXISTS owner_preferences (
  singleton_id smallint PRIMARY KEY DEFAULT 1 CHECK (singleton_id = 1),
  default_providers text[] NOT NULL DEFAULT ARRAY['instagram', 'vk']::text[],
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT owner_preferences_default_providers_nonempty CHECK (cardinality(default_providers) > 0),
  CONSTRAINT owner_preferences_default_providers_supported CHECK (default_providers <@ ARRAY['instagram', 'vk']::text[])
);

INSERT INTO owner_preferences (singleton_id, default_providers)
VALUES (1, ARRAY['instagram', 'vk']::text[])
ON CONFLICT (singleton_id) DO NOTHING;
