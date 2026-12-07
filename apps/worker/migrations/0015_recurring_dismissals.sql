-- Recurring payment detection: merchants the user marked as "not a recurring payment" (false positives).
-- Detection itself is computed on the fly from transactions; only dismissals are stored.
CREATE TABLE IF NOT EXISTS recurring_dismissals (
  user_id TEXT NOT NULL,
  merchant_key TEXT NOT NULL,
  merchant_name TEXT,
  dismissed_at TEXT NOT NULL,
  PRIMARY KEY (user_id, merchant_key),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
