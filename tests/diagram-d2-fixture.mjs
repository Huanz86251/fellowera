export const ledgerD2 = `direction: right

ledger: Ledger {
  "invoice.archive": Invoices {
    shape: sql_table
    id: int { constraint: primary_key }
    reviewer_id: int { constraint: foreign_key }
    approved_at: datetime
  }
  person: Reviewers {
    shape: sql_table
    id: int { constraint: primary_key }
    name: text { constraint: unique }
  }
}

ledger."invoice.archive".reviewer_id -> ledger.person.id: Reviewed by
ledger."invoice.archive".id -- ledger.person.name: Archived by
`;

export const layeredLedgerD2 = ledgerD2 + `
layers: {
  Evidence: {
    preparation: Dados
    review: 审核
    preparation -> review: Vérifier
  }
}
`;

export const invalidD2 = 'item: {\n  shape: shape-does-not-exist\n}';

export const sequenceD2 = `control: 审核台 {
  shape: sequence_diagram
  operator: 操作员
  reader: 读数台
  archive: Local archive
  reader.fetch
  operator -> reader.fetch: 打开记录
  reader.fetch -> archive: Read item 001
  found: 找到 {
    archive -> reader.fetch: 载入旧记录 { style.stroke-dash: 5 }
    operator.note: 核对后保存
    reader.fetch -> operator: 完成 { style.stroke-dash: 5 }
  }
  reader -> reader: Sync locally
}
`;

export const nestedSequenceD2 = `system: 外層 {
  style.stroke-dash: 4
  seq: Étude {
    shape: sequence_diagram
    "request panel": Requête
    "计时台": { style.stroke-dash: 5 }
    "request panel" -> "计时台".outer: Ouvrir
    "计时台".outer -> "计时台".outer.inner: 重试
    g: Vérifier {
      "计时台".outer.inner -> "request panel": Fin { style.stroke-dash: 5 }
      "request panel".note: 共享检查
    }
    "计时台".outer -> "request panel": Confirm
    "计时台" -> "计时台": Self
  }
  autre: Same board {
    shape: sequence_diagram
    "request panel": Requête
    "计时台"
    "request panel" -> "计时台": Second scope
  }
  seq -> autre: External scope
}
`;

export const longSequenceD2 = [
  'seq: Packet {', '  shape: sequence_diagram',
  ...Array.from({ length: 29 }, (_, index) => '  A -> B.activity: Message ' + index),
  '  B.activity -> A: Done', '}',
].join('\n');
