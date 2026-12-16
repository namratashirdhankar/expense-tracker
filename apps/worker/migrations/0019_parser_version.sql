-- Which version of the bank-email parser produced each import. Pending Review items from older versions are
-- re-read on the next Gmail sync (offers removed, merchant names improved).
ALTER TABLE imported_messages ADD COLUMN parser_version INTEGER NOT NULL DEFAULT 1;
