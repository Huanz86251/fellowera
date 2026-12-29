// Exercise runtime labels that are passed to t() through data rather than inline literals.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { jsonlColumnExportStep, latexReviewGuide, pdfTextExportStep, webCopyWithMessages } from '../../src/app/tool-copy.js';
import { webLocales } from '../../src/app/web-locales.js';
import { describeDatabase, describeEr } from '../../src/diagram/database-summary.js';
import { describeSequence } from '../../src/diagram/sequence-messages.js';
import { diagramTemplates, templateCategories } from '../../src/diagram/templates.js';
import { pdfToolGroups, pdfToolLabel, readerEditorTools } from '../../src/pdf/tool-catalog.js';
import { excelCsvExample, samples } from '../../src/shared/samples.js';
import { tableSize, tableStatus } from '../../src/shared/table-summary.js';
import { createTranslator } from '../../src/shared/translator.js';

const labels = [
  ...samples.concat(excelCsvExample).map(({ zh, en }) => [zh, en]),
  ...templateCategories.map(([, zh, en]) => [zh, en]),
  ...diagramTemplates.flatMap(({ name, description }) => [name, description]),
  ...Object.values(pdfToolGroups),
  latexReviewGuide,
];
const missing = new Map();
const counts = [0, 1, 2, 3, 5, 11, 21, 22, 1234];
// A valid count alone cannot distinguish collapsed branches from an unrelated
// translation. Check terminology in locales with previously misleading labels.
const foldedTerms = {
  de: /eingeklappt/iu, 'es-es': /contraíd|plegad/iu, 'es-ar': /contraíd|plegad/iu,
  fr: /repli|masqu/iu, hi: /छिप|संकुचित/u, ja: /折りたた|折り畳/u,
  ko: /접힘|접힌|접었/u, pl: /zwini|ukryt/iu, ru: /св[её]рнут|скрыт/iu, uk: /згорнут|прихован/iu,
};
// Worksheet review and database diagrams share this label. A column of data
// should never be described as a newspaper article, a post or a page.
const columnTerms = {
  'zh-hant': /欄/u, ja: /列/u, ko: /열/u, vi: /cột/u, 'ms-my': /lajur/u,
  hi: /कॉलम/u, he: /עמוד(?:ה|ות)/u,
};
let mapCounts = 0;
let summaries = 0;
for (const { id, tag, base } of webLocales) {
  const url = new URL('../../src/app/locales/' + id + '.json', import.meta.url);
  const messages = id === base ? undefined : (await webCopyWithMessages(id, JSON.parse(await readFile(url, 'utf8')))).messages;
  const t = createTranslator({ locale: tag, messages, inlineChinese: id === 'zh' });
  function check(zh, en, values) {
    if (messages && !Object.hasOwn(messages, en)) {
      if (!missing.has(en)) missing.set(en, []);
      missing.get(en).push(id);
    }
    const rendered = t(zh, en, values);
    const where = id + ' / ' + en;
    assert.ok(rendered.trim(), where);
    if (!messages && !values) assert.equal(rendered, id === 'zh' ? zh : en, where);
    assert.doesNotMatch(rendered, /\{[a-z]+\}/u, where);
    for (const token of Object.values(values ?? {})) assert.equal(rendered.split(token).length, 2, where + ' / ' + token);
    return rendered;
  }

  for (const label of labels) check(...label);
  for (const tool of readerEditorTools) pdfToolLabel(tool, check);
  // A single translated example can hide English fallback at every other size.
  const { format } = new Intl.NumberFormat(tag);
  function countLabel(zh, en, values, singular) {
    for (const key of [en, singular]) {
      assert.ok(key?.includes('{count}'), id + ' / ' + en);
      if (messages) assert.ok(Object.hasOwn(messages, key), id + ' / ' + key);
    }
    return t(zh, en, values, singular);
  }
  for (const [i, a] of counts.entries()) {
    const b = counts[(i + 1) % counts.length];
    const c = counts[(i + 2) % counts.length];
    for (const summary of [
      describeSequence(countLabel, { nodeCount: a, edgeCount: b, fragmentCount: c }),
      describeEr(countLabel, { nodeCount: a, fieldCount: b, edgeCount: c }),
    ]) {
      assert.doesNotMatch(summary, /\{[a-z]+\}/u);
      const parts = summary.split(' · ');
      assert.equal(parts.length, 3, id + ' / ' + summary);
      [a, b, c].forEach((value, index) => assert.equal(parts[index].split(format(value)).length, 2, id + ' / ' + summary));
      summaries++;
    }
  }
  for (const count of counts) {
    const dimensions = tableSize(t, count, 1);
    const status = tableStatus({ t, locale: tag, formatNumber: format }, count, 1, 12345);
    assert.ok(status.includes(format(count) + ' / ' + format(12345)), id + ' / ' + status);
    assert.ok(dimensions.startsWith(t('{count} 行', '{count} rows', { count }, '{count} row') + ' × '), id);
    const insert = t('放入画布 · {count} 张', 'Insert {count} sheets', { count }, 'Insert {count} sheet');
    assert.ok(insert.includes(format(count)), id + ' / ' + insert);
    assert.doesNotMatch(insert, / · [^·]+ \p{N}+$/u, id);
    const database = describeDatabase(t, { tableCount: 1, fieldCount: count, edgeCount: 0 });
    const column = database.split(' · ')[1];
    assert.equal(column.split(format(count)).length, 2, id + ' / ' + database);
    if (columnTerms[id]) assert.match(column, columnTerms[id], id + ' / ' + column);
    if (id === 'ta' && count === 1) assert.equal(column, format(count) + ' நெடுவரிசை');
    const labels = [
      t('{count} 个主题', '{count} topics', { count }, '{count} topic'),
      t(' · {count} 条交叉连线', ' · {count} cross-links', { count }, ' · {count} cross-link'),
      t(' · {count} 个已折叠', ' · {count} folded away', { count }),
    ];
    for (const [index, label] of labels.entries()) {
      const where = id + ' / ' + label;
      assert.equal(label.split(format(count)).length, 2, where);
      if (index) assert.ok(label.startsWith(' · '), where);
      if (messages) assert.doesNotMatch(label, /cross-links?|folded away|[{}■�]/u, where);
    }
    if (foldedTerms[id]) assert.match(labels[2], foldedTerms[id], id);
    mapCounts++;
  }
  for (const [key, message] of Object.entries(messages ?? {})) {
    if (key.startsWith(' · ') && key.includes('{')) assert.doesNotMatch(message, /[■�]/u, id + ' / ' + key);
  }
  // Include replacement syntax and non-ASCII paths to detect dropped or reinterpreted values.
  check(...pdfTextExportStep, { tools: '$&/Tools', export: '$1/Export', ocr: 'OCR 🧪', related: 'Related…' });
  check(...jsonlColumnExportStep, { columns: 'Columns 🧪', field: 'east.東京', location: '#4/📈', pointer: '/price/$&' });
}
assert.deepEqual(Object.fromEntries(missing), {}, 'Missing dynamic translations');
console.log('Checked', labels.length + readerEditorTools.length + 2, 'runtime labels and templates across', webLocales.length, 'locales.');
console.log('Checked', summaries, 'diagram summaries with independent counts.');
console.log('Checked', counts.length * webLocales.length, 'worksheet previews, filtered totals and insert counts.');
console.log('Checked', mapCounts, 'mind map count combinations, including localized folding terms.');
