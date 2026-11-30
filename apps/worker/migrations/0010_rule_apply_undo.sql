-- Undo for merchant rule "Apply to others" (see applyRuleToOthers / undoRuleApplication in apps/worker/src/merchant-rules.ts).
-- Numbered 0010 (not 0009) so it never collides with 0009_tags.sql from the tags branch; D1 applies by filename order.
PRAGMA foreign_keys = ON;

-- One row per apply that changed at least one transaction.
-- category_id / subcategory_id: the values the apply wrote (undo only restores rows that still have them).
-- previous: JSON array of {id, category_id, subcategory_id, category_source} as they were before the apply.
-- rule_id is informational only (no foreign key): deleting the rule must not block or cascade the undo.
-- Undo is allowed for 10 minutes; rows are deleted by the daily scheduled cleanup after 1 day.
CREATE TABLE IF NOT EXISTS merchant_rule_applications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  rule_id TEXT,
  category_id TEXT,
  subcategory_id TEXT,
  previous TEXT NOT NULL,
  updated_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  undone_at TEXT,
  restored_count INTEGER,
  skipped_count INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_merchant_rule_applications_created ON merchant_rule_applications(created_at);
