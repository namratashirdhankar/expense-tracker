PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  icon TEXT,
  kind TEXT NOT NULL DEFAULT 'expense',
  monthly_limit REAL,
  archived INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE(user_id, name)
);

CREATE TABLE IF NOT EXISTS subcategories (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL,
  monthly_limit REAL,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE,
  UNIQUE(category_id, name)
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  provider TEXT,
  masked_id TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE(user_id, name)
);

CREATE TABLE IF NOT EXISTS friends (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT,
  avatar_seed TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  type TEXT NOT NULL,
  review_status TEXT NOT NULL DEFAULT 'APPROVED',
  description TEXT NOT NULL,
  merchant TEXT,
  occurred_at TEXT NOT NULL,
  category_id TEXT,
  subcategory_id TEXT,
  account_id TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (category_id) REFERENCES categories(id),
  FOREIGN KEY (subcategory_id) REFERENCES subcategories(id),
  FOREIGN KEY (account_id) REFERENCES accounts(id)
);

CREATE TABLE IF NOT EXISTS transaction_splits (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  friend_id TEXT,
  label TEXT NOT NULL,
  amount REAL NOT NULL,
  is_user INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE,
  FOREIGN KEY (friend_id) REFERENCES friends(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS imported_messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'gmail',
  provider_message_id TEXT NOT NULL,
  sender TEXT,
  subject TEXT,
  confidence TEXT NOT NULL DEFAULT 'medium',
  transaction_id TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL,
  UNIQUE(user_id, provider, provider_message_id)
);

CREATE INDEX IF NOT EXISTS idx_transactions_user_date ON transactions(user_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_review ON transactions(user_id, review_status);
CREATE INDEX IF NOT EXISTS idx_splits_transaction ON transaction_splits(transaction_id);
CREATE INDEX IF NOT EXISTS idx_splits_friend ON transaction_splits(friend_id);

INSERT OR IGNORE INTO users (id, name, email) VALUES ('user-demo', 'Namrata', 'demo@expensepilot.app');

INSERT OR IGNORE INTO categories (id, user_id, name, icon, kind, monthly_limit) VALUES
 ('cat-food','user-demo','Food','🍔','expense',80000),
 ('cat-rent','user-demo','Rent','🏠','expense',NULL),
 ('cat-shopping','user-demo','Shopping','🛍️','expense',NULL),
 ('cat-travel','user-demo','Travel','✈️','expense',NULL),
 ('cat-bills','user-demo','Bills','💳','expense',NULL),
 ('cat-investment','user-demo','Investment','📈','expense',NULL),
 ('cat-salary','user-demo','Salary','💼','income',NULL);

INSERT OR IGNORE INTO subcategories (id, category_id, name) VALUES
 ('sub-dining','cat-food','Dining'),('sub-delivery','cat-food','Delivery'),('sub-groceries','cat-food','Groceries'),
 ('sub-clothing','cat-shopping','Clothing'),('sub-online','cat-shopping','Online'),
 ('sub-cab','cat-travel','Cab'),('sub-flight','cat-travel','Flight'),('sub-train','cat-travel','Train'),
 ('sub-credit-card','cat-bills','Credit Card'),('sub-utilities','cat-bills','Utilities'),
 ('sub-sip','cat-investment','SIP'),('sub-stocks','cat-investment','Stocks'),
 ('sub-salary','cat-salary','Salary');

INSERT OR IGNORE INTO accounts (id, user_id, name, type, provider, masked_id) VALUES
 ('acc-hdfc','user-demo','HDFC Diners','credit_card','HDFC','•••• 4821');

INSERT OR IGNORE INTO friends (id, user_id, name, avatar_seed) VALUES
 ('friend-shashank','user-demo','Shashank','Shashank'),
 ('friend-om','user-demo','Om','Om'),
 ('friend-rahul','user-demo','Rahul','Rahul'),
 ('friend-priya','user-demo','Priya','Priya');

INSERT OR IGNORE INTO transactions (id,user_id,amount,type,review_status,description,occurred_at,category_id,subcategory_id,created_at,updated_at) VALUES
 ('tx-salary','user-demo',203000,'INCOME','APPROVED','October Salary','2026-10-01T09:00:00Z','cat-salary','sub-salary','2026-10-01T09:00:00Z','2026-10-01T09:00:00Z');

INSERT OR IGNORE INTO transactions (id,user_id,amount,type,review_status,description,merchant,occurred_at,category_id,subcategory_id,account_id,created_at,updated_at) VALUES
 ('tx-toit','user-demo',2400,'FRIEND_EXPENSE','APPROVED','Dinner at Toit','TOIT','2026-10-04T14:00:00Z','cat-food','sub-dining','acc-hdfc','2026-10-04T14:00:00Z','2026-10-04T14:00:00Z'),
 ('tx-swiggy','user-demo',1240,'EXPENSE','PENDING','Swiggy','Swiggy','2026-10-04T12:00:00Z','cat-food','sub-delivery','acc-hdfc','2026-10-04T12:00:00Z','2026-10-04T12:00:00Z'),
 ('tx-amazon','user-demo',1999,'EXPENSE','PENDING','Amazon','Amazon','2026-10-03T12:00:00Z','cat-shopping','sub-online','acc-hdfc','2026-10-03T12:00:00Z','2026-10-03T12:00:00Z'),
 ('tx-uber','user-demo',320,'EXPENSE','PENDING','Uber','Uber','2026-10-02T12:00:00Z','cat-travel','sub-cab','acc-hdfc','2026-10-02T12:00:00Z','2026-10-02T12:00:00Z'),
 ('tx-zomato','user-demo',650,'EXPENSE','PENDING','Zomato','Zomato','2026-10-01T12:00:00Z','cat-food','sub-dining','acc-hdfc','2026-10-01T12:00:00Z','2026-10-01T12:00:00Z');

INSERT OR IGNORE INTO transaction_splits (id,transaction_id,friend_id,label,amount,is_user) VALUES
 ('split-me','tx-toit',NULL,'Me',800,1),
 ('split-shashank','tx-toit','friend-shashank','Shashank',800,0),
 ('split-om','tx-toit','friend-om','Om',800,0);

INSERT OR IGNORE INTO imported_messages (id,user_id,provider_message_id,sender,subject,confidence,transaction_id) VALUES
 ('msg-swiggy','user-demo','demo-0','alerts@bank.example','Transaction Swiggy','high','tx-swiggy'),
 ('msg-amazon','user-demo','demo-1','alerts@bank.example','Transaction Amazon','high','tx-amazon'),
 ('msg-uber','user-demo','demo-2','alerts@bank.example','Transaction Uber','high','tx-uber'),
 ('msg-zomato','user-demo','demo-3','alerts@bank.example','Transaction Zomato','high','tx-zomato');
