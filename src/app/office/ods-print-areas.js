const maxColumn = 16384;
const maxRow = 1048576;

function coordinate(value, sheet) {
  const dot = value.lastIndexOf('.');
  if (dot > 0) {
    let name = value.slice(0, dot).replace(/^\$/u, '');
    if (name.startsWith("'") && name.endsWith("'")) name = name.slice(1, -1).replaceAll("''", "'");
    if (!sheet || name.toUpperCase() !== sheet.toUpperCase()) return;
  }
  const match = /^\$?([A-Za-z]{1,3})\$?([0-9]+)$/u.exec(value.slice(dot + 1));
  if (!match) return;
  let column = 0;
  for (const letter of match[1].toUpperCase()) column = column * 26 + letter.charCodeAt(0) - 64;
  const row = Number(match[2]);
  if (column <= maxColumn && row > 0 && row <= maxRow) return { column, row };
}

// Calc prints rectangles in declaration order. A quoted tab name can
// include spaces and escaped apostrophes. Keep half-open bounds and skip
// unsupported or foreign references without expanding rows or columns.
export function calcPrintAreas(value, sheet) {
  const areas = [];
  if (!value || value.length > 8192 || sheet?.length > 256) return areas;
  let quoted = false;
  let start = 0;
  for (let end = 0; end <= value.length; end++) {
    if (value[end] === "'") quoted = !quoted;
    if (quoted || (end < value.length && !/\s/u.test(value[end]))) continue;
    const token = value.slice(start, end);
    start = end + 1;
    if (!token) continue;
    const parts = token.split(':');
    if (parts.length > 2) continue;
    const from = coordinate(parts[0], sheet);
    const to = parts.length === 1 ? from : coordinate(parts[1], sheet);
    if (!from || !to) continue;
    if (areas.length === 64) return [];
    areas.push({
      left: Math.min(from.column, to.column) - 1, right: Math.max(from.column, to.column),
      top: Math.min(from.row, to.row) - 1, bottom: Math.max(from.row, to.row),
    });
  }
  return areas;
}
