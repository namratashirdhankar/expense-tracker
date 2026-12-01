-- Retention for the expense assistant: agent_drafts are deleted after 1 day, agent_audit rows after 90 days
-- (see cleanupAgentData in apps/worker/src/agent.ts, run by the daily Cron Trigger).
--
-- 0006 declared agent_audit.draft_id REFERENCES agent_drafts(id). D1 enforces foreign keys, so deleting a
-- 1-day-old draft that still has (up to 90-day-old) audit rows would fail. Recreate agent_audit without that
-- foreign key: draft_id stays as a plain identifier (for confirmed drafts it is also the transaction ID).
CREATE TABLE agent_audit_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  draft_id TEXT NOT NULL,
  action TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(draft_id, action)
);
INSERT INTO agent_audit_new (id, user_id, draft_id, action, created_at)
  SELECT id, user_id, draft_id, action, created_at FROM agent_audit;
DROP TABLE agent_audit;
ALTER TABLE agent_audit_new RENAME TO agent_audit;

CREATE INDEX agent_audit_created ON agent_audit(created_at);
CREATE INDEX agent_drafts_created ON agent_drafts(created_at);
