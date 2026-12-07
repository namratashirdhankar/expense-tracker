-- Shared-agent writes use optimistic versions and durable idempotency receipts.
ALTER TABLE transactions ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

-- Existing Review, merchant-rule and manual writers also invalidate pending approvals.
CREATE TRIGGER transactions_bump_version AFTER UPDATE ON transactions
WHEN NEW.version = OLD.version
BEGIN
  UPDATE transactions SET version = OLD.version + 1 WHERE id = NEW.id;
END;

CREATE TABLE agent_transaction_operations (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  status INTEGER NOT NULL DEFAULT 0,
  result TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, operation_id)
);
