CREATE TABLE agent_drafts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  amount REAL NOT NULL,
  description TEXT NOT NULL,
  category_id TEXT REFERENCES categories(id),
  created_at TEXT NOT NULL,
  confirmed_at TEXT
);
CREATE INDEX agent_drafts_user ON agent_drafts(user_id, created_at);
CREATE TABLE agent_audit (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  draft_id TEXT NOT NULL REFERENCES agent_drafts(id),
  action TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(draft_id, action)
);
