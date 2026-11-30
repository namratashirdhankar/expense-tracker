-- Free-form transaction tags (e.g. #goa-trip). See apps/worker/src/tags.ts.
PRAGMA foreign_keys = ON;

-- One row per distinct tag per user. name is already normalized: lowercase letters/digits/'-'/'_', max 32 chars.
CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE(user_id, name)
);

-- Many-to-many link. Deleting a transaction or a tag removes its links.
CREATE TABLE IF NOT EXISTS transaction_tags (
  transaction_id TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  PRIMARY KEY (transaction_id, tag_id),
  FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE,
  FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
);

-- The primary key covers lookups by transaction; this one covers "transactions with tag X" and usage counts.
CREATE INDEX IF NOT EXISTS idx_transaction_tags_tag ON transaction_tags(tag_id);
