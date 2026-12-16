import { PDFArray, PDFDict, PDFName, PDFNull, PDFRef } from 'pdf-lib';
import { affineBounds, composeAffine, inverseAffine } from '../affine.js';
import { preflightTableAttributes, tableStringBytes } from '../preflight-table-attributes.js';
import { projectTagLayoutAttribute } from '../tagged-page-layout.js';
import { discardTagReferences, structureParentEntries, tagEntries, tagValue, writeStructureParents } from '../tagged-page-objects.js';
import { addGeneratedFormTags } from '../tagged-pages.js';
import { tableColumnsLimit, tableHeaderScope, tableRowsLimit } from './table-spec.js';

const name = PDFName.of;
const roles = new Set([name('TH'), name('TD')]);
const scopeKey = name('Scope');
const headersKey = name('Headers');
const bboxKey = name('BBox');

function requireTags(condition) {
  if (!condition) throw new Error('The placed table’s reading tags could not be verified. The PDF was left intact.');
}

function directAttributes(tag, owner, update, initial) {
  const { context } = tag;
  const entries = tagEntries(tag, 'A');
  let found = false;
  const result = entries.map((raw) => {
    const attr = context.lookup(raw);
    if (tagValue(attr, 'O') !== name(owner)) return raw;
    found = true;
    const next = update(attr);
    return next === attr ? raw : next;
  });
  if (!found && initial) {
    result.push(context.obj({ O: owner, ...initial }));
    const revision = tagValue(tag, 'R');
    if (revision?.asNumber?.() > 0) result.push(revision);
  }
  if (result.length !== entries.length || result.some((entry, index) => entry !== entries[index])) {
    tag.set(name('A'), context.obj(result));
  }
}

function writeBox(tag, box) {
  directAttributes(tag, 'Layout', (attr) => {
    const copy = attr.clone();
    copy.set(bboxKey, tag.context.obj(box));
    return copy;
  }, { BBox: box });
}

export function placedTableTree(pdf) {
  const root = tagValue(pdf.catalog, 'StructTreeRoot');
  if (!root) return null;
  requireTags(root instanceof PDFDict);
  return { root, parents: structureParentEntries(root) };
}

// Resolve the Table through the Form's parent key. IDs and wording may be changed independently by accessibility tools.
export function placedTableTags(tree, page, stream, form) {
  if (!form.has(name('StructParents'))) return null;
  const { context } = form;
  const key = tagValue(form, 'StructParents')?.asNumber?.();
  const slots = context.lookup(tree?.parents.get(key));
  requireTags(slots instanceof PDFArray && slots.size() <= tableRowsLimit * tableColumnsLimit);
  const first = slots.asArray().find((value) => value instanceof PDFRef);
  const row = tagValue(context.lookup(first), 'P');
  const ref = row?.get?.(name('P'));
  const tag = context.lookup(ref), owner = tagValue(tag, 'P');
  requireTags(ref instanceof PDFRef && tagValue(tag, 'S') === name('Table'));
  const ancestors = new Set([tag]);
  for (let child = tag, childRef = ref; child !== tree.root;) {
    const parent = tagValue(child, 'P');
    requireTags(parent instanceof PDFDict && !ancestors.has(parent) && ancestors.size < 128 &&
      tagEntries(parent, 'K').filter((value) => value === childRef).length === 1);
    ancestors.add(parent);
    childRef = child.get(name('P'));
    child = parent;
  }
  const rows = tagEntries(tag, 'K');
  requireTags(rows.length && rows.length <= tableRowsLimit);
  const seen = new Set([tag]);
  const marked = new Set();
  let width;
  const values = rows.map((rowRef) => {
    const row = context.lookup(rowRef);
    const cells = tagEntries(row, 'K');
    requireTags(rowRef instanceof PDFRef && tagValue(row, 'S') === name('TR') && tagValue(row, 'P') === tag &&
      !seen.has(row) && cells.length && cells.length <= tableColumnsLimit && (width === undefined || width === cells.length));
    width = cells.length;
    seen.add(row);
    return { ref: rowRef, tag: row, cells: cells.map((cellRef) => {
      const cell = context.lookup(cellRef);
      const role = tagValue(cell, 'S');
      const refs = tagEntries(cell, 'K');
      requireTags(cellRef instanceof PDFRef && roles.has(role) && tagValue(cell, 'P') === row && !seen.has(cell) && refs.length <= 1);
      seen.add(cell);
      let mcid;
      if (refs.length) {
        const mark = context.lookup(refs[0]);
        mcid = tagValue(mark, 'MCID')?.asNumber?.();
        requireTags(tagValue(mark, 'Type') === name('MCR') && mark.get(name('Pg')) === page.ref &&
          mark.get(name('Stm')) === stream && Number.isSafeInteger(mcid) && mcid >= 0 &&
          mcid < slots.size() && slots.get(mcid) === cellRef && !marked.has(mcid));
        marked.add(mcid);
      }
      return { ref: cellRef, tag: cell, role: role.decodeText(), mcid };
    }) };
  });
  requireTags(marked.size && slots.asArray().every((value, index) => marked.has(index) || value === PDFNull));
  return { ...tree, key, ref, tag, owner, rows: values, entries: seen, form };
}

function axisOrigins(indices, size, previous) {
  if (!indices) return Array.from({ length: size }, (_, index) => index < previous ? index : null);
  requireTags(Array.isArray(indices) && indices.length === size);
  const count = new Set(indices.filter((index) => index !== null)).size;
  requireTags(indices.every((index) => index === null || Number.isInteger(index) && index >= 0 && index < previous) &&
    indices.filter((index) => index !== null).length === count);
  return indices;
}

export function planPlacedTableTags(native, previous, design, origins) {
  const oldRows = previous?.rows ?? [];
  const oldWidth = oldRows[0]?.length ?? 0;
  const rowOrigins = axisOrigins(origins?.rowOrigins, design.rows.length, oldRows.length);
  const columnOrigins = axisOrigins(origins?.columnOrigins, design.rows[0].length, oldWidth);
  if (native) {
    requireTags(native.rows.length === oldRows.length && native.rows.every((row, r) =>
      row.cells.length === oldWidth && row.cells.every(({ mcid }, c) => mcid === undefined || mcid === r * oldWidth + c)));
  }
  const classes = tagValue(native?.root, 'ClassMap');
  const rows = design.rows.map((row, r) => {
    const oldRow = rowOrigins[r];
    return { entry: native?.rows[oldRow], cells: row.map((value, c) => {
      const oldColumn = columnOrigins[c];
      const entry = native?.rows[oldRow]?.cells[oldColumn];
      const before = entry && tableHeaderScope(previous, oldRow, oldColumn);
      const scope = tableHeaderScope(design, r, c);
      const changeScope = !entry || before !== scope;
      const role = !changeScope ? entry.role : scope ? 'TH' : 'TD';
      const attributes = entry && preflightTableAttributes(entry.tag, classes);
      requireTags(!attributes || attributes.rowSpan === 1 && attributes.colSpan === 1 && attributes.supported &&
        (!changeScope || !attributes.classScope));
      return { entry, scope, changeScope, role, attributes, changeText: entry && oldRows[oldRow][oldColumn] !== value };
    }) };
  });
  const kept = new Set([native?.tag]);
  for (const row of rows) {
    if (row.entry) kept.add(row.entry.tag);
    for (const cell of row.cells) if (cell.entry) kept.add(cell.entry.tag);
  }
  const removed = new Set(native ? [...native.entries].filter((entry) => !kept.has(entry)) : []);
  const retiredIds = new Set([...removed, ...rows.flatMap(({ cells }) => cells.flatMap(({ entry, role }) =>
    entry?.role === 'TH' && role !== 'TH' ? [entry.tag] : []))].map((entry) => tableStringBytes(tagValue(entry, 'ID'))).filter(Boolean));
  requireTags(!retiredIds.size || rows.every(({ cells }) => cells.every(({ attributes }) => !attributes?.classHeaders)));
  return { rows, removed, retiredIds, roles: rows.flatMap(({ cells }) => cells.map(({ role }) => role)) };
}

export function writePlacedTableTags(pdf, page, index, native, stream, matrix, cells, plan) {
  const { context } = pdf;
  const node = (entry, role, parent) => {
    const tag = entry?.tag ?? context.obj({ Type: 'StructElem', S: role });
    tag.set(name('Pg'), page.ref);
    if (parent) tag.set(name('P'), parent);
    return { tag, ref: entry?.ref ?? context.register(tag) };
  };
  function assemble(bind) {
    const table = node(native, 'Table');
    let offset = 0;
    const rowRefs = plan.rows.map(({ entry, cells: rowCells }) => {
      const row = node(entry, 'TR', table.ref);
      const refs = rowCells.map(({ entry, role, scope, changeScope, changeText }) => {
        const { tag, ref } = node(entry, role, row.ref);
        const { box, mcid } = cells[offset++];
        tag.set(name('S'), name(role));
        if (mcid !== undefined) tag.set(name('K'), bind(ref, mcid));
        else tag.delete(name('K'));
        if (changeText) for (const key of ['ActualText', 'E', 'Alt']) tag.delete(name(key));
        writeBox(tag, affineBounds(matrix, box));
        if (changeScope || plan.retiredIds.size) {
          directAttributes(tag, 'Table', (attr) => {
            const copy = attr.clone();
            if (changeScope) {
              if (scope) copy.set(scopeKey, name(scope));
              else copy.delete(scopeKey);
            }
            const headers = attr.lookup(headersKey);
            if (headers instanceof PDFArray && plan.retiredIds.size) {
              const kept = headers.asArray().filter((value) => !plan.retiredIds.has(tableStringBytes(context.lookup(value))));
              if (kept.length) copy.set(headersKey, context.obj(kept));
              else copy.delete(headersKey);
            }
            return copy;
          }, changeScope && scope ? { Scope: scope } : undefined);
        }
        return ref;
      });
      row.tag.set(name('K'), context.obj(refs));
      return row.ref;
    });
    table.tag.set(name('K'), context.obj(rowRefs));
    return table.ref;
  }
  if (!native) return addGeneratedFormTags(pdf, index, stream, assemble);
  const bindings = context.obj([]);
  assemble((owner, mcid) => {
    while (bindings.size() <= mcid) bindings.push(PDFNull);
    bindings.set(mcid, owner);
    return context.obj({ Type: 'MCR', Pg: page.ref, Stm: stream, MCID: mcid });
  });
  const key = name('StructParents');
  context.lookup(stream).dict.set(key, native.form.get(key));
  native.form.delete(key);
  native.parents.set(native.key, bindings);
  writeStructureParents(native.root, native.parents);
  discardTagReferences(native.root, plan.removed);
}

export function movePlacedTableTags(native, from, to) {
  const matrix = composeAffine(to, inverseAffine(from));
  for (const entry of native.entries) directAttributes(entry, 'Layout', (attr) => projectTagLayoutAttribute(attr, matrix));
}

export function removePlacedTableTags(native) {
  const { root, parents, owner, ref, entries, form, key } = native;
  owner.set(name('K'), root.context.obj(tagEntries(owner, 'K').filter((entry) => entry !== ref)));
  parents.delete(key);
  form.delete(name('StructParents'));
  writeStructureParents(root, parents);
  discardTagReferences(root, entries);
}
