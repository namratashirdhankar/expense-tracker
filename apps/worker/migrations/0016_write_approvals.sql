-- Agent writes need a user confirmation. The Worker mints one row when the user approves a pending chat action,
-- bound to the user, the tool and a hash of the canonical arguments. /agent/tools consumes it in the same D1 batch
-- as the write, so an approval is short-lived and single-use.
CREATE TABLE write_approvals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  args_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  consumed_by TEXT
);

CREATE INDEX write_approvals_lookup ON write_approvals (user_id, tool, args_hash, consumed_at);
