// Exercise runtime labels that are passed to t() through data rather than inline literals.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { jsonlColumnExportStep, latexReviewGuide, pdfTextExportStep, webCopyWithMessages } from '../../src/app/tool-copy.js';
import { webLocales } from '../../src/app/web-locales.js';
import { diagramTemplates, templateCategories } from '../../src/diagram/templates.js';
import { pdfToolGroups, pdfToolLabel, readerEditorTools } from '../../src/pdf/tool-catalog.js';
import { excelCsvExample, samples } from '../../src/shared/samples.js';
import { createTranslator } from '../../src/shared/translator.js';

const labels = [
  ...samples.concat(excelCsvExample).map(({ zh, en }) => [zh, en]),
  ...templateCategories.map(([, zh, en]) => [zh, en]),
  ...diagramTemplates.flatMap(({ name, description }) => [name, description]),
  ...Object.values(pdfToolGroups),
  latexReviewGuide,
];
const missing = new Map();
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
  // Include replacement syntax and non-ASCII paths to detect dropped or reinterpreted values.
  check(...pdfTextExportStep, { tools: '$&/Tools', export: '$1/Export', ocr: 'OCR 🧪', related: 'Related…' });
  check(...jsonlColumnExportStep, { columns: 'Columns 🧪', field: 'east.東京', location: '#4/📈', pointer: '/price/$&' });
}
assert.deepEqual(Object.fromEntries(missing), {}, 'Missing dynamic translations');
console.log('Checked', labels.length + readerEditorTools.length + 2, 'runtime labels and templates across', webLocales.length, 'locales.');
