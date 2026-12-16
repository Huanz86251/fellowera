import { SaxesParser } from 'saxes';
import { wordTableRows } from './wordManuscriptFormat.js';

const wordNamespaces = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);
const markupCompatibility = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const rowRevisions = new Set(['ins', 'del', 'moveFrom', 'moveTo']);
const twipsPerUnit = { mm: 1440 / 25.4, cm: 1440 / 2.54, in: 1440, pt: 20, pc: 240, pi: 240 };

function attribute(tag, name) {
  return Object.values(tag.attributes).find(({ uri, local }) => wordNamespaces.has(uri) && local === name)?.value;
}

function gridWidth(value = '') {
  const measure = /^(\d+(?:\.\d+)?)(mm|cm|in|pt|pc|pi)?$/.exec(value);
  if (!measure || !measure[2] && measure[1].includes('.')) return null;
  const width = Number(measure[1]) * (twipsPerUnit[measure[2]] ?? 1);
  return Number.isFinite(width) && width > 0 ? width : null;
}

export function readWordTableMetadata(xml) {
  const parser = new SaxesParser({ xmlns: true });
  const tables = [], stack = [];
  let stable = true;
  parser.on('doctype', () => { throw new Error('Word XML cannot contain a document type.'); });
  parser.on('opentag', (tag) => {
    if (stack.length >= 128) throw new Error('A Word XML part is nested too deeply.');
    const kind = wordNamespaces.has(tag.uri) ? tag.local : '';
    const parent = stack.at(-1);
    const conditional = parent?.conditional || rowRevisions.has(kind) ||
      (tag.uri === markupCompatibility && tag.local === 'AlternateContent');
    const frame = { kind, conditional, table: parent?.table, row: parent?.row ?? -1 };
    if (kind === 'tbl') {
      frame.table = { headers: [], grid: [], fixed: false, changed: false };
      frame.row = -1;
      tables.push(frame.table);
      if (conditional) stable = false;
    } else if (kind === 'tr' && frame.table) {
      frame.row = frame.table.headers.length;
      frame.table.headers.push(false);
      if (conditional) stable = false;
    } else if (frame.table && parent?.kind === 'tblPr' && stack.at(-2)?.kind === 'tbl') {
      if (kind === 'tblLayout') frame.table.fixed = attribute(tag, 'type') === 'fixed';
      if (kind === 'tblPrChange') frame.table.changed = true;
    } else if (frame.table && parent?.kind === 'tblGrid' && stack.at(-2)?.kind === 'tbl') {
      if (kind === 'gridCol') frame.table.grid.push(gridWidth(attribute(tag, 'w')));
      if (kind === 'tblGridChange') frame.table.changed = true;
    } else if (frame.row >= 0 && parent?.kind === 'trPr' && stack.at(-2)?.kind === 'tr') {
      if (rowRevisions.has(kind)) stable = false;
      if (kind === 'tblHeader') {
        const value = attribute(tag, 'val');
        frame.table.headers[frame.row] = value === undefined || ['true', 'on', '1'].includes(value);
      }
    }
    stack.push(frame);
  });
  parser.on('closetag', () => stack.pop());
  parser.write(xml).close();
  if (!stable) return null;
  return tables.map(({ headers, grid, fixed, changed }) => {
    const firstBody = headers.indexOf(false);
    const widths = fixed && !changed && grid.length && grid.every((width) => width !== null) ? grid : null;
    return { rows: headers.length, repeat: firstBody < 0 ? headers.length : firstBody, widths };
  });
}

export function applyWordTableMetadata(blocks, metadata) {
  const tables = [];
  function collect(value) {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value?.t) {
      if (value.t === 'Table') tables.push(value);
      collect(value.c);
    }
  }
  collect(blocks);
  // The reader groups a false tblHeader as a header and can omit Word's fixed grid widths.
  // Carry the original metadata only when it matches this version of the document.
  const aligned = metadata?.length === tables.length && tables.every((table, index) =>
    wordTableRows(table).length === metadata[index].rows);
  tables.forEach((table, index) => {
    const matched = aligned ? metadata[index] : null;
    table.wordHeaderRows = matched?.repeat ?? null;
    table.wordFixedWidths = matched?.widths?.length === table.c[2].length ? matched.widths : null;
  });
}
