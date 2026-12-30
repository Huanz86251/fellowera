// One JSON line per case keeps generated data out of shell arguments.
import process from 'node:process';
import { createInterface } from 'node:readline';
import { atPath, canonicalPath, jsonPointer, parseJson, readPath } from '../../src/data/json.js';
import { openDocument } from '../../src/data/document.js';
import { inferSchemaSamples } from '../../src/data/schema-inference.js';
import { validateSchema } from '../../src/data/schema.js';
import { convertYamlJson } from '../../src/data/yaml-conversion.js';
import { delimitedCell, delimitedReader, delimitedRecord } from '../../src/shared/tabular.js';
import { preferredWebLocale, requestWebLocale, webLocale, webLocales } from '../../src/app/web-locales.js';
import { defaultOcrLanguage } from '../../src/pdf/ocr-languages.js';
import { parseBibliographyInput } from '../../src/latex/bibliographyImport.js';
import { readBibliography } from '../../src/latex/bibliographyMetadata.js';
import { calculate, calculationOperations, replayCarriedCalculation } from '../../src/evidence/calculation.js';
import { publicationSource } from '../../src/evidence/publication-sources.js';
import { clipboardTable, clipboardTableText } from '../../src/latex/clipboardTable.js';
import { markdownClipboard } from '../../src/latex/markdownPaste.js';
import { xmlPreview } from '../../src/reader/xml.js';
import { tableSize } from '../../src/shared/table-summary.js';
import { createTranslator } from '../../src/shared/translator.js';
import { normalizeDecimal } from '../../src/shared/locale-number.js';

function calculations({ left, right, display }) {
  const table = {
    id: 'T', documentId: 'sample', name: 'sample.xlsx', revision: 'one',
    sheet: { name: 'Sheet1', index: 0 }, range: 'A1:C2', left: 0,
    rows: [['Key', 'Left', 'Right'], ['item', left, right]].map((values, row) => ({
      row, cells: values.map((raw, col) => ({ raw, text: raw, type: row && col ? 'n' : 's' })),
    })),
  };
  return Object.fromEntries(calculationOperations.map(op => {
    const plan = {
      version: 1, sources: [{ id: 'T', keys: ['A'] }],
      inputs: ['B', 'C'].map(column => ({ id: column, source: 'T', column })),
      steps: [{ id: 'result', op, args: ['B', 'C'] }], output: 'result', display,
    };
    const [row] = calculate(plan, [table]).rows;
    if (!row.result) return [op, row.issues.map(issue => issue.code)];
    const record = publicationSource({ row }, null, (_zh, en) => en);
    const replay = replayCarriedCalculation(record);
    return [op, { ...row.result, replay: replay.status }];
  }));
}

async function moveAndReplay(source, mode, { from, target, placement }) {
  const doc = await openDocument(new File([source], mode === 'lines' ? 'rows.jsonl' : 'rows.json'), mode);
  const moved = await doc.edit({ ref: from, edit: { action: 'move', target, placement } });
  const edited = await doc.export().text();
  const undo = doc.undo().movedBranch;
  const restored = await doc.export().text();
  const redo = doc.redo().movedBranch;
  return { selected: moved.target, change: moved.info.movedBranch, edited, undo, restored, redo, replayed: await doc.export().text() };
}

async function pointerBatch(source, pointer) {
  const doc = await openDocument(new File([source], 'records.jsonl'), 'lines');
  const plan = await doc.prepareBatch({ scope: 'file', action: 'field', field: pointer, replacement: '"revised"' });
  const paths = plan.samples.map(({ row, path }) => [row, readPath(path)]);
  const before = await doc.export().text();
  doc.applyBatch({ token: plan.token });
  const edited = await doc.export().text();
  doc.undo();
  return { paths, before, edited, restored: await doc.export().text() };
}

function tableForms(locale, counts) {
  // A test catalogue exposes the actual selected categories without parsing translated words.
  const messages = {};
  for (const noun of ['rows', 'columns']) {
    for (const form of ['zero', 'one', 'two', 'few', 'many', 'other']) {
      messages['{count} ' + noun + ' [' + form + ']'] = form;
    }
  }
  const t = createTranslator({ locale, messages });
  return counts.map(([rows, columns]) => tableSize(t, rows, columns));
}

function convert({ kind, source, format, move, rows, separator, size, data, parts, pointer, schema, locale }) {
  switch (kind) {
    case 'calculations': return calculations(data);
    case 'cldrVersion': return Number.parseInt(process.versions.cldr, 10);
    case 'tableForms': return tableForms(locale, data);
    case 'locales': return webLocales.map(({ tag, dir }) => ({ tag, dir }));
    case 'languageAlias': {
      const { tag, dir } = webLocale(locale);
      return {
        tag, dir, model: defaultOcrLanguage(locale),
        browser: preferredWebLocale([locale, 'de']).tag,
        request: requestWebLocale('de;q=0.5, ' + locale).tag,
        explicit: requestWebLocale('de', locale).tag,
        excluded: requestWebLocale(locale + ';q=0, de').tag,
      };
    }
    case 'decimal': return normalizeDecimal(source, locale);
    case 'bibliography': {
      const { entries } = parseBibliographyInput('sample.' + format, new TextEncoder().encode(source));
      const bib = entries.map(({ prefix, key, suffix }) => prefix + key + suffix).join('\n');
      const { details } = readBibliography({ 'library.bib': bib });
      return { bib, preview: entries.map(entry => entry.details.author),
        reopened: entries.map(entry => details.get('library.bib').get(entry.key).author) };
    }
    case 'markdown': return markdownClipboard(source, true);
    case 'xml': {
      const formatted = xmlPreview(source);
      return [formatted, xmlPreview(formatted)];
    }
    case 'yaml': return convertYamlJson(source, format);
    case 'table-clipboard': {
      const text = clipboardTableText(rows);
      return { text, parsed: clipboardTable({ text }, true, { preserveBlanks: true }) };
    }
    case 'csv': {
      const parsed = [];
      const reader = delimitedReader(separator, cells => parsed.push(cells));
      for (let i = 0; i < source.length; i += size) reader.write(source.slice(i, i + size));
      reader.close();
      const encoded = rows.map(row => delimitedRecord(row.map(cell => delimitedCell(cell, separator)), separator)).join('');
      return { parsed, encoded };
    }
    case 'move': return moveAndReplay(source, format, move);
    case 'pointer-batch': return pointerBatch(source, pointer);
    case 'pointer': {
      const path = canonicalPath(data, readPath(pointer));
      return { path, resolved: atPath(data, path), encoded: jsonPointer(parts) };
    }
    case 'infer': return JSON.parse(inferSchemaSamples(rows.map(row => parseJson(row))));
    case 'schema': return validateSchema(JSON.stringify(data), JSON.stringify(schema)).valid;
    default: throw new Error('Unexpected test type');
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  try {
    console.log(JSON.stringify({ value: await convert(JSON.parse(line)) }));
  } catch (error) {
    if (!error.issue) throw error;
    console.log(JSON.stringify({ issue: error.issue }));
  }
}
