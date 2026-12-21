export function describeDatabase(t, { tableCount, fieldCount, edgeCount, compositeCount }) {
  return [
    t('{count} 张表', '{count} tables', { count: tableCount }, '{count} table'),
    t('{count} 个字段', '{count} columns', { count: fieldCount }, '{count} column'),
    t('{count} 条关系', '{count} relationships', { count: edgeCount }, '{count} relationship'),
    ...(compositeCount ? [t('{count} 条多列关系', '{count} multi-column relationships',
      { count: compositeCount }, '{count} multi-column relationship')] : []),
  ].join(' · ');
}
