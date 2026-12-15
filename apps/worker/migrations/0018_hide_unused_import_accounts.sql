-- Hide "<SENDER> alerts" accounts that no transaction uses any more (e.g. after deleting the last approved
-- non-bank import). The DELETE /transactions/:id route now does this as it goes; this catches the existing ones.
UPDATE accounts
SET active = 0
WHERE type = 'email_import' AND active = 1
  AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.account_id = accounts.id OR t.transfer_account_id = accounts.id);
