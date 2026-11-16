PRAGMA foreign_keys = ON;

ALTER TABLE imported_messages ADD COLUMN dedupe_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_imported_messages_user_dedupe
  ON imported_messages(user_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;
