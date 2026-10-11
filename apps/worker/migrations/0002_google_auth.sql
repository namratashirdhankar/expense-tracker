PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS user_auth (
  user_id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  picture_url TEXT,
  refresh_token_ciphertext TEXT,
  refresh_token_iv TEXT,
  gmail_history_id TEXT,
  gmail_connected_at TEXT,
  last_sync_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

-- Remove the old seeded demo profile and all data attached to it.
DELETE FROM users WHERE id = 'user-demo' OR email = 'demo@expensepilot.app';
