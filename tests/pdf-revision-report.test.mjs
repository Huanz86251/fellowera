import { webLocales } from '../src/app/web-locales.js';
import { readFile } from 'node:fs/promises';
import { revisionReportLabels } from '../src/pdf/revision-report-labels.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pageRangeText, reportFindings, reviewItems } from '../src/pdf/revision-findings.js';
import { createRevisionReport } from '../src/pdf/revision-report.js';

const wording = { total: 1, changes: [{ lead: 'Delivery: ', before: '22 November', after: '3 December', tail: '.' }] };
const appearance = { total: 1, regions: [{ x: .2, y: .3, width: .18, height: .075 }] };
const results = [
  { earlier: 1, revised: 1, text: wording, appearance },
  { earlier: 4, revised: 6, reordered: true },
  { earlier: null, revised: 4 },
  { earlier: 5, revised: 5, textPartial: true, method: 'position' },
  { earlier: 7, revised: 7 },
];
const view = { scope: 'filtered', filter: 'text', query: 'November', textAllowed: true };

test('projects one comparison scope and removes source wording when extraction is restricted', () => {
  const selected = reportFindings(results, view);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].text, wording);
  assert.equal(selected[0].appearance, null);
  assert.equal(reportFindings(results, { ...view, query: 'March' }).length, 0);
  const all = reportFindings(results, { ...view, scope: 'all' });
  assert.deepEqual(all.map(({ earlier, revised, order }) => [earlier, revised, order]),
    [[1, 1, null], [4, 6, 'reordered'], [null, 4, 'added'], [5, 5, null]]);
  assert.equal(all[3].partialText, true);
  const unchecked = reportFindings(results, { ...view, filter: 'pages', query: '5' });
  assert.deepEqual(unchecked, [all[3]]);
  assert.deepEqual(reportFindings(results, { ...view, filter: 'pages', query: '7' }), []);
  assert.deepEqual(reportFindings(results, { ...view, filter: 'changes', query: '5' }), []);
  const restricted = reportFindings(results, { ...view, scope: 'all', textAllowed: false });
  assert(restricted.every(({ text, partialText }) => !text && !partialText));
  assert.equal(restricted[0].appearance, appearance);
  assert.equal(pageRangeText([1, 2, 3, 5, 6, 9]), '1-3, 5-6, 9');
});

test('uses matched wording indices while keeping physical page context available', () => {
  const edit = { lead: 'Check the ', before: 'pump', after: 'sensor', tail: '.' };
  const pair = { earlier: 1, revised: 4, text: { total: 2, changes: [...wording.changes, edit] }, appearance };
  assert.deepEqual(reviewItems(pair, 'text', 'sensor'), [{ kind: 'text', index: 1 }]);
  assert.deepEqual(reviewItems(pair, 'text', '４'), [{ kind: 'text', index: 0 }, { kind: 'text', index: 1 }]);
  assert.deepEqual(reviewItems(pair, 'appearance', 'sensor'), [{ kind: 'visual', index: 0 }]);
  assert.deepEqual(reviewItems(pair, 'text', 'not present'), []);
  const scoped = { ...view, query: 'sensor' };
  assert.deepEqual(reportFindings([pair], scoped)[0].text, { total: 1, changes: [edit] });
  const allChanges = reportFindings([pair], { ...scoped, filter: 'changes' })[0];
  assert.deepEqual(allChanges.text.changes, [edit]);
  assert.equal(allChanges.appearance, appearance);
  assert.equal(reportFindings([pair], { ...scoped, filter: 'pages' })[0].text, pair.text);
  assert.equal(reportFindings([pair], { ...scoped, query: '４' })[0].text, pair.text);
});

test('records the selected French or Spanish OCR model in the exported comparison report', async () => {
  for (const [language, name] of [['fra', 'French'], ['spa', 'Spanish']]) {
    const report = await createRevisionReport({
      rows: [], names: ['earlier.pdf', 'revised.pdf'], selection: { earlier: [1], revised: [1] },
      scope: 'all', filterLabel: 'All changes', options: { text: true, ocr: { mode: 'missing', language } }, language: 'en',
    }, new AbortController().signal);
    const reading = getDocument({ data: await report.finish(), useSystemFonts: true });
    try {
      const overview = await (await reading.promise).getPage(1);
      const words = (await overview.getTextContent()).items.map(({ str }) => str).join(' ');
      assert.ok(words.includes(`Recognition language was ${name}.`));
    } finally {
      await reading.destroy();
    }
  }
});

test('keeps every index link on its page across a long report and targets real report pages', async () => {
  const rows = Array.from({ length: 38 }, (_, i) => ({
    earlier: i + 1, revised: i + 2, text: wording, order: i % 2 === 0 ? 'reordered' : null,
  }));
  const model = { rows, names: ['earlier.pdf', 'revised.pdf'], selection: { earlier: [1, 2, 3], revised: [1, 2, 3, 4] },
    scope: 'all', filterLabel: 'All changes', options: { text: true, appearance: false }, language: 'en' };
  const report = await createRevisionReport(model, new AbortController().signal);
  for (const row of rows) await report.append(null);
  const pdf = await PDFDocument.load(await report.finish());
  const pages = pdf.getPages();
  assert(pages.length > 4);
  const refs = new Map(pages.map((page, i) => [page.ref.toString(), i]));
  const links = pages.flatMap((page, number) => {
    const annotations = page.node.Annots()?.asArray() ?? [];
    return annotations.map((entry) => {
      const link = pdf.context.lookup(entry, PDFDict);
      const dest = link.lookup(PDFName.of('Dest'), PDFArray);
      const rectangle = link.lookup(PDFName.of('Rect'), PDFArray).asArray().map((n) => n.asNumber());
      assert(rectangle[0] < rectangle[2] && rectangle[1] < rectangle[3] && rectangle[1] >= 0 && rectangle[3] <= page.getHeight());
      assert.equal(dest.get(1).toString(), '/XYZ');
      const target = refs.get(dest.get(0).toString());
      assert(Number.isInteger(target) && target !== number);
      return { number, target };
    });
  });
  assert.equal(links.filter(({ number, target }) => target > number).length, rows.length);
  assert.equal(links.filter(({ number, target }) => target < number).length, rows.length);
  const outline = pdf.catalog.lookup(PDFName.of('Outlines'), PDFDict);
  assert.equal(outline.get(PDFName.of('Count')).asNumber(), rows.length + 2);
});

test('localises all comparison report labels and bookmarks without translating source text', async () => {
  for (const [id, title, overview, index] of [
    ['de', 'PDF-Vergleichsbericht', 'Vergleich im Überblick', 'Ergebnisverzeichnis'],
    ['nl', 'Vergelijkingsrapport voor PDF’s', 'Overzicht van de vergelijking', 'Overzicht van de bevindingen'],
    ['fr', 'Rapport de comparaison PDF', 'Vue d’ensemble', 'Index des résultats'],
    ['es-es', 'Informe de comparación de PDF', 'Resumen de la comparación', 'Índice de resultados'],
    ['es-ar', 'Informe de comparación de PDF', 'Resumen de la comparación', 'Índice de hallazgos'],
    ['pt-pt', 'Relatório de comparação de PDF', 'Resumo da comparação', 'Índice de resultados'],
    ['pt-br', 'Relatório de comparação de PDFs', 'Visão geral da comparação', 'Índice de resultados'],
  ]) {
    const { messages } = JSON.parse(await readFile(new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8'));
    const labels = revisionReportLabels((_, key) => {
      const text = messages[key];
      assert.ok(text?.trim(), id + ' ' + key);
      assert.equal(text.split('%').length, key.split('%').length, key);
      return text;
    });
    const names = ['Contract 22 November.pdf', 'Contract 3 December.pdf'];
    const report = await createRevisionReport({
      rows: [{ earlier: 1, revised: 2, text: wording }], names, selection: { earlier: [1], revised: [2] },
      scope: 'all', options: { text: true, appearance: false }, language: 'en', labels,
    }, new AbortController().signal);
    await report.append([{ pages: { earlier: 1, revised: 2 } }]);
    const reading = getDocument({ data: await report.finish(), useSystemFonts: true });
    try {
      const doc = await reading.promise;
      const { info } = await doc.getMetadata();
      assert.equal(info.Title, title);
      assert.equal(info.Creator, 'FellowEra');
      const outline = await doc.getOutline();
      assert.deepEqual(outline.map(item => item.title), [
        overview, index, labels.earlierPage.replace('%', '1') + '  /  ' + labels.revisedPage.replace('%', '2'),
      ]);
      const pages = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const { items } = await page.getTextContent();
        pages.push(items.map(({ str }) => str).join(' '));
        if (i === 2) {
          const missing = items.filter(item => item.str === labels.imageFailure);
          assert.equal(missing.length, 2, id);
          // Each message should leave at least the same inset on the right as on the left.
          const [left, right] = missing;
          const maxWidth = page.view[2] - right.transform[4] - left.transform[4];
          assert.ok(missing.every(item => item.width <= maxWidth), id + ' ' + labels.imageFailure);
        }
      }
      for (const name of names) assert.ok(pages[0].includes(name));
      const detail = pages.slice(1).join(' ');
      for (const term of [labels.back, '22 November', '3 December']) assert.ok(detail.includes(term), term);
    } finally {
      await reading.destroy();
    }
  }
});

test('reports keep their selected language when fonts change within a line', async (context) => {
  context.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.origin, 'https://local.example');
    assert.match(url.pathname, /^\/engines\/pdf-edit\/Noto[\w-]+\.(?:otf|ttf)$/u);
    return new Response(await readFile('public' + url.pathname));
  });
  for (const { id, tag, base, dir } of webLocales) {
    const messages = id === base ? {} : JSON.parse(await readFile(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')).messages;
    const labels = revisionReportLabels((zh, en) => {
      const label = id === 'zh' ? zh : id === 'en' ? en : messages[en];
      assert.ok(label?.trim(), id + ' ' + en);
      assert.equal(label.split('%').length, en.split('%').length, id + ' ' + en);
      return label;
    });
    const report = await createRevisionReport({
      rows: [{ earlier: 1, revised: 2, text: wording }], names: ['Before.pdf', 'After.pdf'],
      selection: { earlier: [1], revised: [2] }, scope: 'all', options: { text: true, appearance: false },
      language: base, locale: tag, direction: dir, labels,
    }, new AbortController().signal, 'https://local.example/');
    await report.append([{ pages: { earlier: 1, revised: 2 } }]);
    const reading = getDocument({ data: await report.finish(), verbosity: 0 });
    try {
      const doc = await reading.promise;
      assert.equal((await doc.getMetadata()).info.Title, labels.title, id);
      assert.equal((await doc.getOutline())[0].title, labels.overview, id);
      const page = await doc.getPage(1);
      const text = (await page.getTextContent()).items.map(item => item.str).join('');
      assert.doesNotMatch(text, /\[U\+[0-9A-F]+\]/u, id);
      assert.ok(text.includes('Before.pdf'), id);
    } finally { await reading.destroy(); }
  }
});

test('revision filtering and exported findings match folded queries without rewriting the text', () => {
  const street = { lead: 'Die ', before: 'Straße', after: 'Allee', tail: '.' };
  const row = { earlier: 1, revised: 1, text: { total: 2, changes: [street, ...wording.changes] } };
  assert.deepEqual(reviewItems(row, 'text', 'strasse'), [{ kind: 'text', index: 0 }]);
  const report = reportFindings([row], { scope: 'filtered', filter: 'text', query: 'STRASSE', textAllowed: true });
  assert.deepEqual(report.map(({ text }) => text.changes), [[street]]);
  assert.deepEqual(reviewItems(row, 'text', 'unrelated'), []);
});
