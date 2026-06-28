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
  UNIQUE (id, user_id),
  CHECK (limit_amount IS NULL OR limit_amount >= 0)
);

CREATE TABLE tags (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id uuid NOT NULL,
  name varchar(100) NOT NULL,
  limit_amount numeric(12,2),
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, category_id, name),
  UNIQUE (id, user_id),
  CHECK (limit_amount IS NULL OR limit_amount >= 0),
  FOREIGN KEY (category_id, user_id) REFERENCES categories(id, user_id) ON DELETE RESTRICT
);

CREATE TABLE sources (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL,
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, name),
  UNIQUE (id, user_id)
);

CREATE TABLE expenses (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expense_date date NOT NULL DEFAULT CURRENT_DATE,
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  category_id uuid NOT NULL,
  tag_id uuid NOT NULL,
  source_id uuid,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (category_id, user_id) REFERENCES categories(id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tag_id, user_id) REFERENCES tags(id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (source_id, user_id) REFERENCES sources(id, user_id) ON DELETE SET NULL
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
CREATE INDEX tags_user_category_idx ON tags (user_id, category_id);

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

  UPDATE tags
  SET category_id = default_category_id,
      updated_at = now()
  WHERE user_id = OLD.user_id
    AND category_id = OLD.id;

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

CREATE OR REPLACE FUNCTION set_expense_category_from_tag()
RETURNS trigger AS $$
DECLARE
  linked_category_id uuid;
BEGIN
  SELECT category_id INTO linked_category_id
  FROM tags
  WHERE id = NEW.tag_id
    AND user_id = NEW.user_id
    AND archived = false;

  IF linked_category_id IS NULL THEN
    RAISE EXCEPTION 'Invalid subcategory/tag % for user %', NEW.tag_id, NEW.user_id;
  END IF;

  NEW.category_id = linked_category_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER expenses_set_category_from_tag_before_write
BEFORE INSERT OR UPDATE OF tag_id ON expenses
FOR EACH ROW
EXECUTE FUNCTION set_expense_category_from_tag();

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
