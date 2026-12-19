import { PDFName, PDFRef, PDFString } from 'pdf-lib';
import { buildPdfTree, pdfTreePairs } from './pdf-object-graph.js';
import { readPreflightOrder } from './preflight-order.js';
import { layoutTagWidth, preflightTagPlaces } from './preflight-tag-targets.js';
import { preflightTableAttributes, tableAttributeEdit, tableIdentifier, tableStringBytes } from './preflight-table-attributes.js';
import { layoutTaggedTable, tableHeaderKeys, tableHeaderLookup, tableScopes, taggedTableRelations } from './preflight-table-grid.js';
import { tagValue } from './tagged-page-objects.js';

const rowGroups = new Set(['THead', 'TBody', 'TFoot']);
const cellRoles = new Set(['TH', 'TD']);
const reviewCellLimit = 3200;
const identifierKey = PDFName.of('ID');
const indexKey = PDFName.of('IDTree');

function tableRows(node) {
  const result = [];
  for (const item of node.children) {
    if (item.role === 'Caption') continue;
    if (item.role === 'TR') result.push({ group: node.path, row: item });
    else if (rowGroups.has(item.role) && item.owned && item.children.every(({ role }) => role === 'TR')) {
      for (const row of item.children) result.push({ group: item.path, row });
    } else return null;
  }
  return result;
}

function tableTags(tree) {
  const nodes = [];
  const ids = new Map();
  let supported = Boolean(tree.id);
  function visit(node) {
    if (!node?.tag) return;
    if (node.tag.has(identifierKey)) {
      const identity = tableIdentifier(tagValue(node.tag, 'ID'))?.key;
      if (!identity || !node.id || !node.owned || ids.has(identity)) supported = false;
      if (identity) ids.set(identity, ids.has(identity) ? null : node);
    }
    if (node.role === 'Table') nodes.push(node);
    for (const child of node.children) visit(child);
  }
  visit(tree);
  return { nodes, ids, supported };
}

function indexedTags(pdf, root, ids, supported) {
  const hasTree = root.tag.has(indexKey);
  if (!hasTree) return { root, ids, indexed: ids, hasTree, supported };
  const tree = tagValue(root.tag, 'IDTree');
  const indexed = new Map();
  supported &&= Boolean(tree);
  for (const [key, ref] of pdfTreePairs(tree, 'Names', 120_000)) {
    const identity = tableIdentifier(key)?.key;
    const node = ids.get(identity);
    const matches = node && !indexed.has(identity) && node.tag === pdf.context.lookup(ref);
    if (!matches || !(ref instanceof PDFRef)) supported = false;
    if (identity) indexed.set(identity, matches ? node : null);
  }
  return { root, ids, indexed, hasTree, supported };
}

function readTables(pdf, pages, includeWidths = false, tree = readPreflightOrder(pdf, pages)) {
  if (!tree.root) return { tables: [], partial: tree.partial };
  const { nodes, ids, supported } = tableTags(tree.root);
  if (!nodes.length) return { tables: [], partial: tree.partial };
  let partial = tree.partial;
  let identifiers;
  try { identifiers = indexedTags(pdf, tree.root, ids, supported && !tree.partial); }
  catch { partial = true; identifiers = { indexed: new Map(), supported: false }; }
  const classMap = tagValue(tree.root.tag, 'ClassMap');
  const tables = [];
  for (const [index, node] of nodes.entries()) {
    const rows = tableRows(node);
    if (!rows?.length || rows.length > reviewCellLimit || rows.some(({ row }) => !row.children.length ||
      !row.children.every(({ role }) => cellRoles.has(role)))) {
      partial = true;
      continue;
    }
    const grid = layoutTaggedTable(rows.map(({ group, row }) => ({ group, cells: row.children.map((cell) => {
      const attribute = preflightTableAttributes(cell.tag, classMap);
      const rawId = tagValue(cell.tag, 'ID');
      const identity = tableIdentifier(rawId);
      const identityBytes = tableStringBytes(rawId);
      const placed = preflightTagPlaces(cell);
      const readable = Boolean(!tree.partial && node.owned && node.standard && row.owned && cell.standard && cell.valid);
      const editable = Boolean(readable && cell.id && attribute.supported && (!cell.tag.has(identifierKey) || identityBytes !== null));
      return { ...attribute, id: cell.id, path: cell.path, role: cell.role, title: cell.title,
        page: placed[0]?.page ?? cell.first, places: placed, bounds: cell.bounds, layoutPage: cell.page,
        ...(includeWidths && { declaredWidth: layoutTagWidth(cell.tag) }),
        identity: identity && identifiers.indexed.get(identity.key)?.tag === cell.tag ? identity.key : null,
        identityLabel: identity?.label, identityBytes,
        standardRole: cell.displayRole === cell.role,
        readable, editable, canAssignIdentifier: editable && identifiers.supported && !cell.tag.has(identifierKey) };
    }) })));
    if (!grid) { partial = true; continue; }
    const cellPages = [...new Set(grid.cells.flatMap((item) =>
      item.places.length ? item.places.map(({ page }) => page) : item.page ? [item.page] : []))].sort((a, b) => a - b);
    tables.push({ ...grid, path: node.path, id: node.id, number: index + 1, title: node.title, pages: cellPages });
  }
  return { tables, partial, identifiers };
}

export function readTaggedTableStructure(pdf, scope, order) {
  const { tables, partial } = readTables(pdf, pdf.getPages(), true, order);
  const records = [];
  let remaining = reviewCellLimit;
  let incomplete = partial;
  for (const table of tables) {
    if (!table.pages.some((page) => scope.has(page))) continue;
    if (table.cells.length > remaining || table.cells.some((cell) => !cell.readable)) {
      incomplete = true;
      continue;
    }
    remaining -= table.cells.length;
    records.push({ columns: table.columns, rowCount: table.rowCount, pages: table.pages,
      cells: table.cells.map(({ role, scope, row, column, rowSpan, colSpan, page, places, bounds, layoutPage, declaredWidth }) =>
        ({ role, scope, row, column, rowSpan, colSpan, page, places, bounds, layoutPage, declaredWidth })) });
  }
  return { records, partial: incomplete };
}

function cellInScope(cell, range) {
  return cell.places.some(({ page }) => range.has(page)) || range.has(cell.page);
}

export function collectPreflightTables(pdf, pages, { scope, review }) {
  let inventory;
  try { inventory = readTables(pdf, pages); }
  catch { inventory = { tables: [], partial: true }; }
  const { tables, partial } = inventory;
  const records = [];
  const reviewPages = new Set();
  const issuePages = new Set();
  let missing = 0;
  let unresolved = 0;
  let tableCount = 0;
  let displayed = 0;
  let overflow = false;
  for (const table of tables) {
    const inScope = table.pages.filter((page) => scope.has(page));
    if (!inScope.length) continue;
    tableCount++;
    for (const page of inScope) reviewPages.add(page);
    const relations = taggedTableRelations(table);
    for (const cell of table.cells) {
      if (!cellInScope(cell, scope)) continue;
      const issue = relations.get(cell.path);
      if (issue.missing) missing++;
      if (issue.unresolved.length || cell.invalidScope) unresolved++;
      if (issue.missing || issue.unresolved.length || cell.invalidScope) {
        for (const page of cell.places.length ? cell.places.map((entry) => entry.page) : [cell.page]) {
          if (scope.has(page)) issuePages.add(page);
        }
      }
    }
    if (!review) continue;
    if (displayed + table.cells.length > reviewCellLimit) { overflow = true; continue; }
    displayed += table.cells.length;
    records.push({ ...table, cells: table.cells.map(({ attributePlan, supported, identityBytes, readable, ...cell }) => cell) });
  }
  const sorted = (set) => [...set].sort((a, b) => a - b);
  return { records, tableCount, missing, unresolved, pages: sorted(reviewPages), issuePages: sorted(issuePages), partial, overflow };
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function inventoryState(inventory, targets = new Map(), created = new Map()) {
  return inventory.tables.map((table) => [table.path, table.pages, table.cells.map((cell) => {
    const selection = targets.get(cell.path);
    const identity = created.get(cell.path)?.key;
    const locations = cell.places.map(({ page, marks, rectangles }) =>
      [page, marks.map(({ mcid, form }) => [mcid, form]), rectangles]);
    return [cell.path, cell.row, cell.column, cell.rowSpan, cell.colSpan, selection?.role ?? cell.role,
      selection?.scopeChanged ? selection.scope : cell.scope, selection?.scopeChanged ? false : cell.invalidScope,
      selection?.headersChanged ? selection.headers : tableHeaderKeys(cell.headers), identity ?? cell.identity, identity ?? cell.identityBytes,
      cell.page, locations, cell.title];
  })]);
}

function selectedChanges(inventory, changes) {
  const tables = new Map(inventory.tables.map((table) => [table.path, table]));
  const targets = new Map();
  const created = new Map();
  let nextIdentifier = 1;

  function identifierFor(cell) {
    if (cell.identity) return cell.identity;
    if (!cell.canAssignIdentifier) throw new Error('The selected table header cannot receive an identifier.');
    if (!created.has(cell.path)) {
      let key;
      do { key = tableStringBytes(PDFString.of(`FellowEra table header ${nextIdentifier++}`)); }
      while (inventory.identifiers.ids.has(key));
      created.set(cell.path, { key, cell });
    }
    return created.get(cell.path).key;
  }
  for (const { table: tablePath, path, id, role, scope, headers } of changes) {
    const table = tables.get(tablePath);
    const cell = table?.cells.find((item) => item.path === path);
    if (!cell?.editable || !id || cell.id !== id || targets.has(path) || !cellRoles.has(role) ||
      role !== cell.role && !cell.standardRole || scope !== null && !tableScopes.includes(scope) ||
      role === 'TD' && scope !== null ||
      headers !== null && (!Array.isArray(headers) || headers.length > 160)) {
      throw new Error('A selected table cell no longer matches the reviewed document.');
    }
    const scopeChanged = scope !== cell.scope || cell.invalidScope && Boolean(scope);
    const headersChanged = !same(headers, tableHeaderKeys(cell.headers));
    if (!scopeChanged && !headersChanged && role === cell.role ||
      scopeChanged && scope === null && cell.classScope ||
      headersChanged && headers === null && cell.classHeaders) throw new Error('The table change cannot be applied to this cell.');
    targets.set(path, { table, cell, role, scope, headers, scopeChanged, headersChanged });
  }
  for (const table of new Set([...targets.values()].map((item) => item.table))) {
    const current = table.cells.map((cell) => {
      const choice = targets.get(cell.path);
      return { ...cell, role: choice?.role ?? cell.role, selected: choice };
    });
    const findHeader = tableHeaderLookup(current);
    for (const cell of current) {
      const choice = cell.selected;
      if (!choice?.headersChanged || choice.headers === null) continue;
      choice.headers = choice.headers.map((reference) => {
        const header = findHeader(typeof reference === 'string' ? { key: reference } : { path: reference?.path });
        if (!header || header.path === cell.path) throw new Error('A referenced table header cannot be resolved.');
        return identifierFor(header);
      });
      if (new Set(choice.headers).size !== choice.headers.length) throw new Error('A table header is selected twice.');
    }
    const identities = new Map(current.flatMap((cell) => {
      const identity = created.get(cell.path)?.key ?? cell.identity;
      return identity && cell.role === 'TH' ? [[identity, cell]] : [];
    }));
    const links = (cell) => cell.selected ? cell.selected.headers : tableHeaderKeys(cell.headers);
    for (const cell of current) {
      const choice = cell.selected;
      if (choice?.headersChanged && choice.headers) {
        const visited = new Set();
        const pending = [...choice.headers];
        while (pending.length) {
          const key = pending.pop();
          if (visited.has(key)) continue;
          visited.add(key);
          const target = identities.get(key);
          if (target?.path === cell.path) throw new Error('The selected header links create a cycle.');
          if (target) pending.push(...(links(target) ?? []));
        }
      }
      if (choice?.role === 'TD' && cell.identity && choice.cell.role === 'TH' && current.some((other) =>
        links(other)?.includes(cell.identity))) {
        throw new Error('Another cell still refers to the selected header.');
      }
    }
  }
  return { targets, created };
}

function identifierEntries(entries, created) {
  const indexed = [...entries, ...[...created.values()].map(({ key, cell }) => [key, cell])];
  return indexed.sort(([left], [right]) => left < right ? -1 : Number(left > right));
}

function identifierState(identifiers, created = new Map()) {
  if (!identifiers?.supported) return null;
  const paths = (entries) => identifierEntries(entries, created).map(([key, cell]) => [key, cell.path]);
  return [identifiers.hasTree || created.size > 0, paths(identifiers.indexed), paths(identifiers.ids)];
}

function identifierPatches(identifiers, created) {
  if (!created.size) return [];
  const pairs = identifierEntries(identifiers.indexed, created).map(([key, cell]) => ['b:' + key, cell.id]);
  const index = { id: identifiers.root.id, update(previous, read, addObject) {
    const tree = buildPdfTree('Names', pairs, (value) => addObject(Object.fromEntries(
      Object.entries(value).map(([name, entry]) => ['/' + name, entry]))));
    return { ...previous, '/IDTree': tree };
  } };
  const tags = [...created.values()].map(({ key, cell }) => ({
    id: cell.id, update: (previous) => ({ ...previous, '/ID': 'b:' + key }),
  }));
  return [...tags, index];
}

function tablePatches(targets) {
  return [...targets.values()].map(({ cell, role, scope, headers, scopeChanged, headersChanged }) => {
    const plan = cell.attributePlan;
    const reads = [plan.array ? plan.object : undefined, ...plan.direct.filter(({ table }) => table).map(({ ref }) => ref)].filter(Boolean);
    return { id: cell.id, reads, update(previous, read) {
      const next = { ...previous };
      // QPDF's Unicode representation can change the original byte encoding of an ID.
      if (cell.identityBytes !== null && /^(?:u|b):/u.test(next['/ID'])) next['/ID'] = 'b:' + cell.identityBytes;
      if (role !== cell.role) next['/S'] = '/' + role;
      const fields = {};
      if (scopeChanged) fields['/Scope'] = scope ? '/' + scope : undefined;
      if (headersChanged) fields['/Headers'] = headers?.map((key) => 'b:' + key);
      if (scopeChanged || headersChanged) {
        const attributes = tableAttributeEdit(previous, read, plan, fields);
        if (attributes) next['/A'] = attributes;
        else delete next['/A'];
      }
      return next;
    } };
  });
}

export function planTableHeaders(pdf, pages, changes) {
  const before = readTables(pdf, pages);
  const { targets, created } = selectedChanges(before, changes);
  const incoming = inventoryState(before);
  const expected = inventoryState(before, targets, created);
  const sourceIds = created.size ? identifierState(before.identifiers) : null;
  const expectedIds = created.size ? identifierState(before.identifiers, created) : null;
  return {
    edits: [...tablePatches(targets), ...identifierPatches(before.identifiers, created)],
    relocate(copy, copyPages) {
      const inspected = readTables(copy, copyPages);
      if (!same(inventoryState(inspected), incoming) || sourceIds && !same(identifierState(inspected.identifiers), sourceIds)) return null;
      const relocated = changes.map((change) => ({
        ...change, id: inspected.tables.find(({ path }) => path === change.table)?.cells.find(({ path }) => path === change.path)?.id,
      }));
      const remapped = selectedChanges(inspected, relocated);
      return [...tablePatches(remapped.targets), ...identifierPatches(inspected.identifiers, remapped.created)];
    },
    verify(copy, copyPages) {
      const inspected = readTables(copy, copyPages);
      return same(inventoryState(inspected), expected) && (!expectedIds || same(identifierState(inspected.identifiers), expectedIds));
    },
  };
}
