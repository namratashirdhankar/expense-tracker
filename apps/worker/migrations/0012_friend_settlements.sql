-- Friend settlements: a payment that settles (all or part of) an outstanding friend balance.
-- direction 'received' = the friend paid the user (reduces what they owe the user);
-- direction 'paid'     = the user paid the friend (reduces what the user owes them).
CREATE TABLE IF NOT EXISTS friend_settlements (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  friend_id TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  direction TEXT NOT NULL CHECK (direction IN ('received', 'paid')),
  note TEXT,
  settled_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (friend_id) REFERENCES friends(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_friend_settlements_friend ON friend_settlements (user_id, friend_id, settled_at);
