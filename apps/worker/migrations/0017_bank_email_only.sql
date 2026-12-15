-- Only bank email belongs in ExpensePilot. Earlier Gmail importers also picked up newsletters, shopping receipts and
-- mutual-fund mail. This removes the transactions those emails created that are still PENDING in Review (approved
-- ones are left for the user to delete), keeps each source email as 'ignored' (id only) so it is never imported
-- again, and hides the "<SENDER> alerts" accounts that are left with no transactions.
-- The bank-domain list mirrors BANK_DOMAIN in apps/worker/src/main.ts.

CREATE TABLE bank_sender_patterns (pattern TEXT PRIMARY KEY);
INSERT INTO bank_sender_patterns (pattern) VALUES
    ('%@hdfcbank.%'),
    ('%.hdfcbank.%'),
    ('%@axisbank.%'),
    ('%.axisbank.%'),
    ('%@axis.bank.%'),
    ('%.axis.bank.%'),
    ('%@canarabank.%'),
    ('%.canarabank.%'),
    ('%@icicibank.%'),
    ('%.icicibank.%'),
    ('%@sbi.%'),
    ('%.sbi.%'),
    ('%@onlinesbi.%'),
    ('%.onlinesbi.%'),
    ('%@kotak.%'),
    ('%.kotak.%'),
    ('%@kotakbank.%'),
    ('%.kotakbank.%'),
    ('%@idfcfirstbank.%'),
    ('%.idfcfirstbank.%'),
    ('%@idfcbank.%'),
    ('%.idfcbank.%'),
    ('%@indusind.%'),
    ('%.indusind.%'),
    ('%@yesbank.%'),
    ('%.yesbank.%'),
    ('%@bankofbaroda.%'),
    ('%.bankofbaroda.%'),
    ('%@bobfinancial.%'),
    ('%.bobfinancial.%'),
    ('%@pnb.%'),
    ('%.pnb.%'),
    ('%@pnbindia.%'),
    ('%.pnbindia.%'),
    ('%@unionbankofindia.%'),
    ('%.unionbankofindia.%'),
    ('%@unionbank.%'),
    ('%.unionbank.%'),
    ('%@federalbank.%'),
    ('%.federalbank.%'),
    ('%@rblbank.%'),
    ('%.rblbank.%'),
    ('%@aubank.%'),
    ('%.aubank.%'),
    ('%@americanexpress.%'),
    ('%.americanexpress.%'),
    ('%@aexp.%'),
    ('%.aexp.%'),
    ('%@dinersclub.%'),
    ('%.dinersclub.%'),
    ('%@citi.%'),
    ('%.citi.%'),
    ('%@citibank.%'),
    ('%.citibank.%'),
    ('%@hsbc.%'),
    ('%.hsbc.%'),
    ('%@dbs.%'),
    ('%.dbs.%'),
    ('%@bankofmaharashtra.%'),
    ('%.bankofmaharashtra.%'),
    ('%@mahabank.%'),
    ('%.mahabank.%'),
    ('%@sbmbank.%'),
    ('%.sbmbank.%'),
    ('%@idbibank.%'),
    ('%.idbibank.%'),
    ('%@indianbank.%'),
    ('%.indianbank.%'),
    ('%@centralbankofindia.%'),
    ('%.centralbankofindia.%'),
    ('%@iob.%'),
    ('%.iob.%'),
    ('%@ucobank.%'),
    ('%.ucobank.%'),
    ('%@bandhanbank.%'),
    ('%.bandhanbank.%'),
    ('%@equitasbank.%'),
    ('%.equitasbank.%'),
    ('%@ujjivansfb.%'),
    ('%.ujjivansfb.%'),
    ('%@dcbbank.%'),
    ('%.dcbbank.%'),
    ('%@kvb.%'),
    ('%.kvb.%'),
    ('%@karnatakabank.%'),
    ('%.karnatakabank.%'),
    ('%@southindianbank.%'),
    ('%.southindianbank.%'),
    ('%@jkbank.%'),
    ('%.jkbank.%'),
    ('%@csb.%'),
    ('%.csb.%'),
    ('%@tmb.%'),
    ('%.tmb.%'),
    ('%.bank.in%'),
    ('%@sc.com%'),
    ('%.sc.com%');

DELETE FROM transactions
WHERE review_status = 'PENDING'
  AND id IN (
    SELECT m.transaction_id FROM imported_messages m
    WHERE m.provider = 'gmail' AND m.transaction_id IS NOT NULL AND m.sender IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM bank_sender_patterns p WHERE lower(m.sender) LIKE p.pattern)
  );

UPDATE imported_messages
SET confidence = 'ignored', sender = NULL, subject = NULL
WHERE id IN (
  SELECT m.id FROM imported_messages m
  WHERE m.provider = 'gmail' AND m.transaction_id IS NULL AND m.sender IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM bank_sender_patterns p WHERE lower(m.sender) LIKE p.pattern)
);

UPDATE accounts
SET active = 0
WHERE type = 'email_import' AND active = 1
  AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.account_id = accounts.id OR t.transfer_account_id = accounts.id);

DROP TABLE bank_sender_patterns;
