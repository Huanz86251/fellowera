import { Compiler, DEFAULT_ENTRY, MemoryProjectLayout, parseCardinality } from '@dbml/parse';
import { planDatabaseDrawing } from './database-drawing.js';
import { maxDiagramObjects } from './model.js';

const messages = { empty: 'dbmlEmpty', capacity: 'dbmlCapacity', bounds: 'dbmlBounds', longText: 'dbmlLongText' };

function relationship(reference) {
  const endpoints = reference.endpoints.map((end) => ({ ...end, cardinality: parseCardinality(end.relation) }));
  const many = endpoints.map(({ cardinality }) => cardinality.max === '*');
  return { ...reference, endpoints, ...(!many.every(Boolean) && { foreignSide: many[0] ? 0 : 1 }) };
}

export function planDbmlDrawing(source, available = maxDiagramObjects) {
  const layout = new MemoryProjectLayout();
  layout.setSource(DEFAULT_ENTRY, source);
  const report = new Compiler(layout).interpretFile(DEFAULT_ENTRY);
  const error = report.getErrors()[0];
  if (error) {
    const line = source.slice(0, error.start).split(/\r\n?|\n/).length;
    return { issue: { code: 'dbmlSyntax', line } };
  }
  const { tables, refs, notes: standalone, tableGroups, records, deps, diagramViews, enums } = report.getValue();
  const details = standalone.length || tableGroups.length || records.length || deps.length || diagramViews.length || enums.length ||
    tables.some((table) => table.checks.length || table.indexes.some((entry) => !entry.pk) ||
      table.fields.some((field) => field.dbdefault || field.increment || field.checks.length));
  const notes = details ? [{ code: 'dbmlDetails' }] : [];
  return planDatabaseDrawing({ tables, refs: refs.map(relationship), notes }, available, messages);
}
