// A filtered sheet shows "visible / total", so the noun agrees with the total.
export function tableStatus({ t, locale, formatNumber }, visible, columns, total = visible) {
  const rows = visible === total ? total : formatNumber(visible) + ' / ' + formatNumber(total);
  // Localized status bars use fixed headings such as "Lignes 1 · Colonnes 2".
  if (!/^en(?:-|$)/u.test(locale)) {
    return t('{rows} 行 · {columns} 列', '{rows} rows · {columns} columns', { rows, columns });
  }
  return t('{count} 行', '{count} rows', { count: rows }, '{count} row', total) + ' · ' +
    t('{count} 列', '{count} columns', { count: columns }, '{count} column');
}

export function tableSize(t, rows, columns) {
  return t('{count} 行', '{count} rows', { count: rows }, '{count} row') + ' × ' +
    t('{count} 列', '{count} columns', { count: columns }, '{count} column');
}
