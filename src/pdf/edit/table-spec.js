export const tableRowsLimit = 12;
export const tableColumnsLimit = 8;
export const tableCellLimit = 160;
export const tableFontSizes = [9, 11, 13, 15, 17, 20];

export function tableSpec(value) {
  const { rows, header, headerColumn = false, color, fontSize } = value ?? {};
  if (!Array.isArray(rows) || !rows.length || rows.length > tableRowsLimit || !Array.isArray(rows[0]) ||
      rows[0].length < 1 || rows[0].length > tableColumnsLimit || typeof header !== 'boolean' ||
      typeof headerColumn !== 'boolean' || typeof color !== 'string' || !/^#[\da-f]{6}$/iu.test(color) || !tableFontSizes.includes(fontSize)) return null;
  const width = rows[0].length;
  if (rows.some((row) => !Array.isArray(row) || row.length !== width ||
      row.some((cell) => typeof cell !== 'string' || cell.length > tableCellLimit ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(cell)))) return null;
  const cells = rows.map((row) => row.map((cell) => cell.replace(/\r\n?/gu, '\n')));
  if (!cells.some((row) => row.some((cell) => cell.trim()))) return null;
  return { rows: cells, header, headerColumn, color, fontSize };
}

export function tableHeaderScope({ header, headerColumn }, row, column) {
  const columnHeader = header && row === 0;
  const rowHeader = headerColumn && column === 0;
  return columnHeader ? (rowHeader ? 'Both' : 'Column') : rowHeader ? 'Row' : undefined;
}
