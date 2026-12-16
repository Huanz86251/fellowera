export const ledgerSql = [
  'CREATE SCHEMA ledger;',
  'CREATE TABLE ledger.accounts (',
  '  tenant varchar(12) NOT NULL,',
  '  id integer NOT NULL,',
  '  PRIMARY KEY (tenant, id)',
  ');',
  'CREATE TABLE ledger.entries (',
  '  id integer PRIMARY KEY,',
  '  tenant varchar(12) NOT NULL,',
  '  account_id integer,',
  '  note varchar(64)',
  ');',
  'ALTER TABLE ONLY ledger.entries',
  '  ADD CONSTRAINT entry_account FOREIGN KEY (tenant, account_id)',
  '  REFERENCES ledger.accounts (tenant, id) ON DELETE CASCADE;',
  "COMMENT ON TABLE ledger.accounts IS '简要台账';",
  "COMMENT ON COLUMN ledger.entries.note IS '对账 · révision';",
  "COMMENT ON CONSTRAINT entry_account ON ledger.entries IS 'Keep both keys';",
].join('\n');

export const pgDumpSql = [
  '-- A synthetic schema-only dump · 😀',
  '\\restrict Fixture281',
  "SELECT pg_catalog.set_config('search_path', '', false);",
  'SET statement_timeout = 0;',
  ledgerSql,
  '\\unrestrict Fixture281',
  '-- End of synthetic dump',
].join('\n');

export const brokenSql = ['-- 原始行 · 😀', 'CREATE TABLE broken (', '  id integer,', ');'].join('\n');
