ALTER TABLE publication_deliveries
  ADD COLUMN IF NOT EXISTS retry_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz;

CREATE INDEX IF NOT EXISTS publication_deliveries_retry_idx
  ON publication_deliveries (next_retry_at)
  WHERE status = 'failed' AND next_retry_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS publication_attempts_delivery_idx
  ON publication_attempts (delivery_id, attempt_number DESC);
