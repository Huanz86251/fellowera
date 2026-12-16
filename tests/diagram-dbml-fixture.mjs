export const ledgerDbml = [
  'Table ledger.accounts {',
  '  tenant varchar(12) [not null]',
  '  id integer [not null]',
  '  indexes {',
  '    (tenant, id) [pk]',
  '  }',
  '}',
  'Table ledger.entries {',
  '  id integer [pk]',
  '  tenant varchar(12) [not null]',
  '  account_id integer',
  "  note varchar(64) [note: '对账 · révision']",
  '}',
  'Ref entry_account: ledger.entries.(tenant, account_id) > ledger.accounts.(tenant, id) [delete: cascade]',
].join('\n');

export const aliasDbml = [
  'Table registre."客户" as customers {',
  '  "编号" integer [pk]',
  '}',
  'Table registre."détail" {',
  '  "客户号" integer [ref: - customers."编号"]',
  '  "上级" integer [ref: >? registre."détail"."客户号"]',
  '}',
].join('\n');

export const brokenDbml = ledgerDbml.replace('accounts.(tenant, id)', 'accounts.(tenant, missing)');
