const columnLimit = 160;
const slotLimit = 32_000;

export const tableScopes = ['Column', 'Row', 'Both'];
export const tableHeaderKeys = (headers) => headers?.map(({ key }) => key) ?? null;
export const tableHeaderChoices = (headers) => headers?.map(({ path, key }) => path ? { path } : key) ?? null;

export function tableHeaderLookup(cells) {
  const paths = new Map();
  const keys = new Map();
  for (const cell of cells) {
    if (cell.role !== 'TH') continue;
    paths.set(cell.path, cell);
    if (cell.identity) keys.set(cell.identity, keys.has(cell.identity) ? null : cell);
  }
  return ({ path, key }) => path ? paths.get(path) : keys.get(key);
}

export function layoutTaggedTable(rows) {
  const slots = rows.map(() => []);
  const cells = [];
  let columns = 0;
  let occupied = 0;
  for (const [row, { group, cells: entries }] of rows.entries()) {
    let column = 0;
    for (const cell of entries) {
      const { rowSpan, colSpan } = cell;
      if (rowSpan < 1 || colSpan < 1 || row + rowSpan > rows.length || rows[row + rowSpan - 1].group !== group) return null;
      while (slots[row][column]) column++;
      if (column + colSpan > columnLimit || occupied + rowSpan * colSpan > slotLimit) return null;
      const placed = { ...cell, row, column };
      for (let y = row; y < row + rowSpan; y++) {
        for (let x = column; x < column + colSpan; x++) {
          if (slots[y][x]) return null;
          slots[y][x] = placed;
          occupied++;
        }
      }
      cells.push(placed);
      column += colSpan;
      columns = Math.max(columns, column);
    }
  }
  if (!columns || occupied !== columns * rows.length) return null;
  return { rowCount: rows.length, columns, cells };
}

// The grid follows tag order, including documents laid out right to left.
export function taggedTableRelations(table, changed = table.cells) {
  const slots = Array.from({ length: table.rowCount }, () => []);
  const target = tableHeaderLookup(changed);
  let hasHeaders = false;
  for (const cell of changed) {
    hasHeaders ||= cell.role === 'TH';
    for (let y = cell.row; y < cell.row + cell.rowSpan; y++) {
      for (let x = cell.column; x < cell.column + cell.colSpan; x++) slots[y][x] = cell;
    }
  }

  const links = (cell) => (cell.headers ?? []).flatMap((reference) => {
    const header = target(reference);
    return header && header.path !== cell.path ? [header.path] : [];
  });

  function search(cell, axis, positions, start, add) {
    const across = axis === 'Row';
    for (let other = positions[0]; other < positions[0] + positions[1]; other++) {
      let found = false;
      let previous = null;
      for (let offset = start - 1; offset >= 0; offset--) {
        const item = across ? slots[other][offset] : slots[offset][other];
        if (!item || item === previous) continue;
        previous = item;
        if (item.role === 'TD') {
          if (found) break;
          continue;
        }
        if (item.scope !== axis && item.scope !== 'Both') continue;
        found = true;
        add(item.path);
        if (item.headers !== null) {
          for (const link of links(item)) if (link !== cell.path) add(link);
          break;
        }
      }
    }
  }

  return new Map(changed.map((cell) => {
    const assigned = links(cell);
    const unresolved = (cell.headers ?? []).filter((reference) => {
      const header = target(reference);
      return !header || header.path === cell.path;
    });
    const suggested = new Set();
    if (hasHeaders && (!assigned.length || cell.headers === null)) {
      const add = (path) => suggested.add(path);
      search(cell, 'Row', [cell.row, cell.rowSpan], cell.column, add);
      search(cell, 'Column', [cell.column, cell.colSpan], cell.row, add);
    }
    return [cell.path, {
      related: assigned.length ? [...new Set(assigned)] : [...suggested],
      assigned,
      unresolved,
      missing: cell.role === 'TD' && hasHeaders && !assigned.length && !suggested.size,
    }];
  }));
}

export function cellHeaderDraft(cell, patch) {
  const role = patch.role ?? cell.role;
  const scope = role === 'TD' ? null : 'scope' in patch ? patch.scope : cell.scope;
  return { role, scope, headers: 'headers' in patch ? patch.headers : cell.headers };
}
