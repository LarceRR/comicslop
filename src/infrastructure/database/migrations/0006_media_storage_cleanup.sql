CREATE TABLE media_storage_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  content_item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  storage_driver text NOT NULL CHECK (storage_driver IN ('local', 'r2')),
  storage_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'deleting')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX media_storage_intents_cleanup_idx ON media_storage_intents (created_at) WHERE status = 'deleting';
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS media_assets_deleting_idx ON media_assets (updated_at) WHERE status = 'deleting';
