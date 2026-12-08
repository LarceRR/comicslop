CREATE TABLE publication_provider_limits (
  provider text PRIMARY KEY CHECK (provider IN ('vk', 'instagram')),
  last_started_at timestamptz
);
