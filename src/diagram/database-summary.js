export function describeDatabase(t, { tableCount, fieldCount, edgeCount, compositeCount }) {
  const plural = (count, word, many = word + 's') => count + ' ' + (count === 1 ? word : many);
  return t(tableCount + ' 张表 · ' + fieldCount + ' 个字段 · ' + edgeCount + ' 条关系' +
    (compositeCount ? ' · ' + compositeCount + ' 条多列关系' : ''),
    [plural(tableCount, 'table'), plural(fieldCount, 'column'), plural(edgeCount, 'relationship'),
      ...(compositeCount ? [plural(compositeCount, 'multi-column relationship')] : [])].join(' · '));
}
