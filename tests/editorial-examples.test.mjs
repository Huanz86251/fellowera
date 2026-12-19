import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import json from '../src/app/guides/json.js';
import latex from '../src/app/guides/latex.js';
import localized from '../src/app/guides/localized.js';
import organize from '../src/app/guides/pdf-organize.js';
import sheets from '../src/app/guides/sheets.js';
import { atPath, formatJson, jsonPointer, parseDocumentJson, readPath } from '../src/data/json.js';
import { validateSchema } from '../src/data/schema.js';
import { bibliographyKeys } from '../src/latex/bibtexEntries.js';
import { findTemplate } from '../src/latex/templates.js';
import { pageSelection } from '../src/pdf/delivery.js';
import { locateText } from '../src/pdf/layout.js';
import { readDelimited, sniffDelimiter } from '../src/shared/tabular.js';
import { csvExcelCell } from '../src/spreadsheet/conversion-types.js';

const locales = ['pt-br', 'ja', 'de', 'nl', 'vi'];
const example = guide => guide.sections.find(section => section.example).example;
const rows = guide => guide.sections.find(section => section.comparison).comparison.rows;

test('the citation guide connects the new book to the Research article template', () => {
  const guide = latex['latex-citations'];
  const { files } = findTemplate('paper');
  const [[chapter, cite], [bib, entry], [main, command]] = rows(guide);
  assert.ok(files[chapter].includes('\\cite{example}'));
  assert.ok(files[main].includes(command));
  assert.equal(command, '\\bibliography{' + bib.slice(0, -4) + '}');
  assert.ok(example(guide).startsWith(entry));
  const [{ key }] = bibliographyKeys(example(guide));
  assert.equal(cite, '\\cite{' + key + '}');
  assert.ok(bibliographyKeys(files[bib]).every(record => record.key !== key));
});

test('the JSON formatter keeps the example number tokens and flags the repeated status key', () => {
  const [line, repeated] = json['json-formatter'].sections.filter(s => s.example).map(s => s.example);
  const formatted = formatJson(parseDocumentJson(line).value, 2);
  assert.ok(formatted.includes('9007199254740993'));
  assert.ok(formatted.includes('1.20e-3'));
  assert.ok(formatted.includes('"North  Pier"'));
  assert.equal(formatJson(parseDocumentJson(formatted).value), line);
  const { value, duplicateKeys } = parseDocumentJson(repeated);
  assert.equal(duplicateKeys.key, 'status');
  assert.equal(value.status, 'sent');
});

test('the JSON viewer examples reach the same values through the documented paths', () => {
  const [parcels, escaped] = json['json-viewer'].sections.filter(s => s.example).map(s => parseDocumentJson(s.example).value);
  const path = readPath('$.parcels[1].status');
  assert.equal(atPath(parcels, path), 'held');
  assert.equal(jsonPointer(path), '/parcels/1/status');
  assert.equal(jsonPointer(['tax/rate', '~net']), '/tax~1rate/~0net');
  assert.equal(formatJson(atPath(escaped, readPath('/tax~1rate/~0net'))), '0.2');
});

test('the booking schema reports the four outcomes shown in the validator guide', () => {
  const guide = json['json-validator'];
  const reports = rows(guide).map(([text]) => validateSchema(text, example(guide)));
  assert.deepEqual(reports.map(report => report.valid), [false, false, false, true]);
  assert.deepEqual(reports.slice(0, 3).map(report => report.errors[0].keyword), ['type', 'minimum', 'required']);
});

function readRows(text) {
  const result = [];
  readDelimited(text, sniffDelimiter(text), row => result.push(row));
  return result;
}
const number = (raw, decimal) => csvExcelCell({ raw, type: 's' }, decimal);

test('the downloadable CSV has the addresses, codes and quantities used in the Excel checks', async () => {
  const guide = sheets['csv-to-excel'];
  const raw = await readFile(new URL('../public/' + guide.sample.file, import.meta.url), 'utf8');
  assert.equal(raw.trimEnd(), example(guide));
  const [, first, second] = readRows(raw);
  assert.equal(first[0], '0017');
  assert.equal(first[1], 'Flat 2, Mill Lane');
  assert.equal(first[1].length, 17);
  assert.equal(second[0], '17');
  assert.equal(Number(number(first[4], '.').raw) + Number(number(second[4], '.').raw), 15);
});

test('localized CSV examples keep leading zeros and give the stated totals', () => {
  const totals = { 'pt-br': 30, ja: 7, de: 10, nl: 7, vi: 30 };
  for (const locale of locales) {
    const [header, ...data] = readRows(example(localized[locale]['csv-to-excel']));
    const decimal = locale === 'ja' ? '.' : ',';
    assert.match(data[0][0], /^0\d+$/u);
    assert.equal(number(data[0][0], decimal), null, locale);
    const sum = data.reduce((sum, row) => {
      assert.equal(row.length, header.length, locale);
      return sum + Number(number(row.at(-1), decimal).raw);
    }, 0);
    assert.equal(sum, totals[locale], locale);
  }
});

test('the documented PDF search options match the first two rows and exclude the third', () => {
  const terms = { 'pt-br': 'Joao', ja: 'AB-120', de: 'RE-2407', nl: 'NL-5082', vi: 'HS-0048' };
  for (const locale of locales) {
    const lines = example(localized[locale]['search-pdf']).split('\n');
    const options = locale === 'pt-br' ? { ignoreAccents: true, wholeWord: true } : { ignoreWhitespace: true };
    assert.deepEqual(lines.map(line => Boolean(locateText(line, terms[locale], options))), [true, true, false], locale);
  }
});

test('the reversed scan example pairs the sheet fronts with the right backs', () => {
  const backs = pageSelection('3, 2, 1', 3);
  const expected = backs.map((back, i) => ['Front ' + (i + 1) + ' with back ' + back, (2 * i + 1) + ' and ' + (2 * i + 2)]);
  assert.deepEqual(rows(organize['merge-pdf']).map(row => row.slice(1)), expected);
  assert.deepEqual(pageSelection('1-2, 6', 11), [1, 2, 6]);
});

test('localized guides name controls that appear in each language', async () => {
  const actions = {
    'compress-pdf': ['Balanced', 'Prepare preview', 'Download compressed PDF'],
    'pdf-to-word': ['Pages to convert', 'Convert and preview', 'Show original PDF', 'Download Word'],
    'search-pdf': ['Ignore spaces'],
    'csv-to-excel': ['Download export'],
  };
  for (const locale of locales) {
    const { messages } = JSON.parse(await readFile(new URL('../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
    for (const [tool, keys] of Object.entries(actions)) {
      const guide = localized[locale][tool];
      const text = [...guide.sections.flatMap(({ paragraphs, steps = [] }) => [...paragraphs, ...steps]), ...guide.faq.flat()].join(' ');
      for (const key of keys) assert.ok(messages[key] && text.includes(messages[key]), [locale, tool, key].join(' '));
      for (const { comparison } of guide.sections) {
        if (comparison) assert.ok(comparison.rows.every(row => row.length === comparison.columns.length));
      }
    }
  }
});
