-- Merchant rules and merchant-name normalization (see apps/worker/src/merchant.ts and merchant-rules.ts).
PRAGMA foreign_keys = ON;

-- One rule per merchant per user: "transactions from <merchant_key> belong in <category>/<subcategory>".
CREATE TABLE IF NOT EXISTS merchant_rules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  merchant_key TEXT NOT NULL,
  merchant_name TEXT NOT NULL,
  category_id TEXT NOT NULL,
  subcategory_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE,
  FOREIGN KEY (subcategory_id) REFERENCES subcategories(id) ON DELETE SET NULL,
  UNIQUE(user_id, merchant_key)
);

-- merchant_raw: the original bank/UPI/card text (never rewritten). merchant keeps the display name.
-- merchant_key: normalized lowercase key used to match rules. NULL on rows created before this migration;
--   they are filled lazily by ensureMerchantKeys (existing merchant/description values are not rewritten).
-- category_source: 'rule' when the category was pre-filled by a merchant rule, 'user' when set in Review.
ALTER TABLE transactions ADD COLUMN merchant_raw TEXT;
ALTER TABLE transactions ADD COLUMN merchant_key TEXT;
ALTER TABLE transactions ADD COLUMN category_source TEXT;

CREATE INDEX IF NOT EXISTS idx_transactions_user_merchant_key ON transactions(user_id, merchant_key);
