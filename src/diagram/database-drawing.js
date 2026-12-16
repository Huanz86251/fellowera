import { entityBox } from './entity-rows.js';
import { layoutMermaidDrawing } from './mermaid-flow.js';
import { maxDiagramNote, maxDiagramObjects } from './model.js';

export const databaseTableKey = (schema, name) => JSON.stringify([schema ?? 'public', name]);
const qualified = (schema, name) => schema ? schema + '.' + name : name;
const cut = (text, limit) => text.length > limit ? text.slice(0, limit - 1).replace(/[\ud800-\udbff]$/, '') + '…' : text;

function columnSets(tables, references) {
  const columns = new Map(tables.map((table) => {
    const primaryIndexes = table.indexes.filter((index) => index.pk);
    const primary = new Set([...table.fields.filter((field) => field.pk).map((field) => field.name),
      ...primaryIndexes.flatMap((index) => index.columns.filter((column) => column.type === 'column').map((column) => column.value))]);
    return [databaseTableKey(table.schemaName, table.name), {
      primary, primaryIndexes, foreign: new Set(),
      fields: new Map(table.fields.map((field) => [field.name, field])),
    }];
  }));
  for (const reference of references) {
    if (reference.foreignSide === undefined) continue;
    const foreign = reference.endpoints[reference.foreignSide];
    const table = columns.get(databaseTableKey(foreign.schemaName, foreign.tableName));
    for (const field of foreign.fieldNames) table.foreign.add(field);
  }
  return columns;
}

function marker({ min, max }) {
  if (max === '*') return min === 0 ? 'er-zero-many' : 'er-one-many';
  return min === 0 ? 'er-zero-one' : 'er-exact-one';
}

function relationship(reference, columns, note) {
  const keys = reference.endpoints.map(({ schemaName, tableName }) => databaseTableKey(schemaName, tableName));
  const ends = reference.endpoints.map(({ cardinality }) => ({ ...cardinality }));
  const foreign = reference.foreignSide;
  if (foreign !== undefined) {
    const other = ends[1 - foreign];
    const { fields, primary } = columns.get(keys[foreign]);
    const nullable = reference.endpoints[foreign].fieldNames.map((name) => !primary.has(name) && !fields.get(name)?.not_null);
    if (other.max === 1 && (reference.matchFull ? nullable.every(Boolean) : nullable.some(Boolean))) other.min = 0;
  }
  return {
    from: keys[0], to: keys[1], label: note(reference.name ?? '', 160),
    startMarker: marker(ends[0]), endMarker: marker(ends[1]), weight: 2,
    strokeStyle: reference.inactive ? 'dash' : 'solid',
  };
}

function tableNode(table, columns, line, note) {
  const key = databaseTableKey(table.schemaName, table.name);
  const { primary, foreign, primaryIndexes } = columns.get(key);
  const name = qualified(table.schemaName, table.name);
  const label = note(name, 160);
  const detail = [table.note?.value, label !== name && name, table.alias && 'Alias: ' + table.alias,
    ...primaryIndexes.filter((index) => index.columns.length > 1)
      .map((index) => 'Primary key: ' + index.columns.map(({ value }) => value).join(', '))].filter(Boolean).join('\n');
  return {
    key, label, line, note: note(detail),
    fields: table.fields.map((field) => ({
      name: field.name, type: qualified(field.type.schemaName, field.type.type_name),
      keys: [primary.has(field.name) && 'PK', foreign.has(field.name) && 'FK', field.unique && 'UK',
        !primary.has(field.name) && !field.not_null && 'NULL'].filter(Boolean),
      comment: note(field.note?.value ?? '', maxDiagramNote - 512),
    })),
  };
}

export function planDatabaseDrawing({ tables, refs, notes = [] }, available, messages) {
  notes = notes.slice();
  if (!tables.length) return { issue: { code: messages.empty } };
  const fieldCount = tables.reduce((count, table) => count + table.fields.length, 0);
  if (tables.length + fieldCount + refs.length > available) return { issue: { code: messages.capacity } };
  let shortened = false;
  const note = (value, limit = maxDiagramNote) => {
    if (value.length > limit) shortened = true;
    return cut(value, limit);
  };
  const columns = columnSets(tables, refs);
  const nodes = tables.map((table, i) => tableNode(table, columns, table.line ?? i + 1, note));
  const edges = refs.map((ref) => relationship(ref, columns, note));
  const rowIds = new Map();
  const drawing = layoutMermaidDrawing({ nodes, groups: [], edges, direction: 'LR', notes }, (node, id, path, nextId) => {
    const built = entityBox(node, id, path, nextId);
    built.box.databaseTable = true;
    const rows = built.members.slice(1);
    rowIds.set(node.key, new Map(rows.map((row, index) => {
      row.databaseColumn = id;
      if (row.note) row.note = note(row.note);
      return [node.fields[index].name, row.id];
    })));
    return built;
  });
  if (drawing.issue) return { issue: { code: messages.bounds } };
  let index = 0;
  let compositeCount = 0;
  const objects = drawing.objects.map((item) => {
    if (item.kind !== 'edge') return item;
    const { endpoints, onDelete, onUpdate, name, note: description } = refs[index++];
    const maps = endpoints.map((end) => rowIds.get(databaseTableKey(end.schemaName, end.tableName)));
    const pairs = endpoints[0].fieldNames.map((column, i) => [maps[0].get(column), maps[1].get(endpoints[1].fieldNames[i])]);
    if (pairs.length > 1) compositeCount++;
    const detail = [name?.length > 160 && name, description?.value].filter(Boolean).join('\n');
    return { ...item, databaseRelation: { pairs, ...(onDelete && { onDelete }), ...(onUpdate && { onUpdate }),
      ...(detail && { note: note(detail) }) } };
  });
  if (shortened) notes.push({ code: messages.longText });
  return { ...drawing, objects, tableCount: tables.length, fieldCount, compositeCount };
}
