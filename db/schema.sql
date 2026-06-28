-- Expense Tracker initial PostgreSQL schema. Mirrors migration 1710000000000.
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  name varchar(120) NOT NULL,
  email varchar(255) NOT NULL UNIQUE,
  password_hash varchar(255) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL,
  limit_amount numeric(12,2),
  is_default boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, name),
  CHECK (limit_amount IS NULL OR limit_amount >= 0)
);

CREATE TABLE tags (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL,
  limit_amount numeric(12,2),
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, name),
  CHECK (limit_amount IS NULL OR limit_amount >= 0)
);

CREATE TABLE sources (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL,
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, name)
);

CREATE TABLE expenses (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expense_date date NOT NULL,
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  category_id uuid NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  tag_id uuid REFERENCES tags(id) ON DELETE SET NULL,
  source_id uuid NOT NULL REFERENCES sources(id) ON DELETE RESTRICT,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reminder_preferences (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  daily_time time NOT NULL DEFAULT '20:00',
  timezone varchar(80) NOT NULL DEFAULT 'UTC',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX categories_one_default_per_user_idx ON categories (user_id) WHERE is_default = true;

CREATE OR REPLACE FUNCTION remap_expenses_to_default_category()
RETURNS trigger AS $$
DECLARE
  default_category_id uuid;
BEGIN
  SELECT id INTO default_category_id
  FROM categories
  WHERE user_id = OLD.user_id
    AND is_default = true
    AND id <> OLD.id
  LIMIT 1;

  IF default_category_id IS NULL THEN
    RAISE EXCEPTION 'Cannot delete category % without another default category for user %', OLD.id, OLD.user_id;
  END IF;

  UPDATE expenses
  SET category_id = default_category_id,
      updated_at = now()
  WHERE user_id = OLD.user_id
    AND category_id = OLD.id;

  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER categories_remap_expenses_before_delete
BEFORE DELETE ON categories
FOR EACH ROW
EXECUTE FUNCTION remap_expenses_to_default_category();

CREATE VIEW category_monthly_limit_analysis AS
SELECT
  c.user_id,
  c.id AS category_id,
  c.name AS category_name,
  c.limit_amount,
  date_trunc('month', e.expense_date)::date AS month,
  COALESCE(SUM(e.amount), 0)::numeric(12,2) AS spent_amount,
  CASE
    WHEN c.limit_amount IS NULL THEN NULL
    ELSE (c.limit_amount - COALESCE(SUM(e.amount), 0))::numeric(12,2)
  END AS remaining_amount,
  CASE
    WHEN c.limit_amount IS NULL OR c.limit_amount = 0 THEN NULL
    ELSE ROUND((COALESCE(SUM(e.amount), 0) / c.limit_amount) * 100, 2)
  END AS used_percent
FROM categories c
LEFT JOIN expenses e ON e.category_id = c.id AND e.user_id = c.user_id
GROUP BY c.user_id, c.id, c.name, c.limit_amount, date_trunc('month', e.expense_date);

CREATE INDEX expenses_user_date_idx ON expenses (user_id, expense_date);
CREATE INDEX expenses_user_category_idx ON expenses (user_id, category_id);
CREATE INDEX expenses_user_tag_idx ON expenses (user_id, tag_id);
CREATE INDEX expenses_user_source_idx ON expenses (user_id, source_id);
