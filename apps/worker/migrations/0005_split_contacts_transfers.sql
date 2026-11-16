PRAGMA foreign_keys = ON;

ALTER TABLE friends ADD COLUMN phone TEXT;
ALTER TABLE transactions ADD COLUMN paid_by_friend_id TEXT REFERENCES friends(id) ON DELETE SET NULL;
ALTER TABLE transactions ADD COLUMN transfer_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_paid_by_friend ON transactions(paid_by_friend_id);
CREATE INDEX IF NOT EXISTS idx_transactions_transfer_account ON transactions(transfer_account_id);
