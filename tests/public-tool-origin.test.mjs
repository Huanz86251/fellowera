import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfigFromFile } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { guideChapters } from '../src/app/guide-links.js';
import localizedGuides from '../src/app/guides/localized.js';
import { toolPages } from '../src/app/tool-pages.js';
import { baseToolCopy, searchPublicToolPages, validateToolCopy, webCopyWithMessages } from '../src/app/tool-copy.js';
import { canonicalToolHref, latexWorkbenchHref, latexPackageReportFilename, latexPackageReportLocales, publicLatexPath, searchResultHref, toolHref, webLocales } from '../src/app/web-locales.js';
import entryBrowserCopy from '../latex/entry-browser-copy.json' with { type: 'json' };
import entryFailureCopy from '../latex/entry-failure-copy.json' with { type: 'json' };
import previewStatusCopy from '../src/latex/preview-status-copy.json' with { type: 'json' };
import projectSearchCopy from '../src/latex/project-search-copy.json' with { type: 'json' };
import { publicLatexCopy } from '../src/latex/public-entry.js';
import { latexShortcutText } from '../src/latex/shortcuts.js';
import { findPdfTools } from '../src/pdf/tool-catalog.js';
import { pdfFontPlan } from '../src/pdf/pdf-script-fonts.js';
import { learningPaths } from '../src/latex/lesson-slugs.js';
import { learningHtml, learningPages } from '../tools/latex-learn.mjs';
import learnLabels from '../src/app/learn-labels.json' with { type: 'json' };
import { isIndexableTool, toolUpdated } from '../tools/search-index.js';
import pdfStart from '../src/app/guides/pdf-start.js';
import diagramStart from '../src/app/guides/diagram-start.js';
import { localizationReport } from '../tools/localization-report.mjs';

test('translated exercises reuse the seven canonical English lessons without scripts', async () => {
  assert.deepEqual(Object.keys(learnLabels).sort(), webLocales.map(locale => locale.id).sort());
  assert.equal(learnLabels.en, 'Learn LaTeX');
  const cases = {
    'first-document': ['Swifts above Mill Bridge', 'sunset', '\\section{Next visit}'],
    equations: ['\\frac{6}{12}', '\\eqref{eq:ride}', '(3)'],
    'figures-tables': ['{lrrrr}', 'counts.png', '\\ref{fig:means}'],
    references: ['reading.bib', '\\cite{anscombe1973}', '[2]'],
    troubleshooting: ['Missing $ inserted', '20\\%', '\\ref{sec:calculations}'],
    templates: ['sections/readings.tex', '10.5', '1.02', 'pendulum-master.zip'],
    'ai-review': ['Library bike racks', 'Selected projects', 'suggest', 'Compile selected changes'],
  };
  for (const page of learningPages) {
    const html = await learningHtml(page, 'https://fellowera.com/');
    assert.ok(html.includes('<html lang="en">'));
    assert.ok(html.includes('href="https://fellowera.com/' + page.path + '">'));
    assert.doesNotMatch(html, /<script(?! type="application\/ld\+json">)/iu);
    for (const lang of ['zh-Hans', 'ja', 'es']) {
      const start = '<details name="reading-guide" lang="' + lang + '">';
      const section = html.split(start)[1]?.split('</details>')[0];
      assert.ok(section && !section.includes('undefined'), page.path + lang);
      if (!page.slug) {
        for (const slug of Object.keys(cases)) assert.ok(section.includes('href="' + slug + '/"'), slug);
        continue;
      }
      assert.ok(section.split('<li>').length >= 4);
      for (const term of cases[page.slug]) assert.ok(section.includes(term), page.path + lang + term);
      assert.ok(section.includes('<code>'));
    }
  }
});

const configFile = fileURLToPath(new URL('../vite.config.js', import.meta.url));
const template = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const latexTemplate = await readFile(new URL('../latex/index.html', import.meta.url), 'utf8');
const apex = 'https://fellowera.com/';
const otherHost = 'https://preview.example.test/';
const indexNowKey = '7886758b52d970cd82229184580774d1';
const sitemapPaths = [null, ...Object.keys(toolPages)].flatMap((id) => webLocales.map((locale) => canonicalToolHref(id, locale.id)));

async function publicPages({ site, release = '0', privatePreview = '0', publicAccount = '0' }) {
  const { STRATA_SITE_URL: previousSite, STRATA_PUBLIC_RELEASE: previousRelease,
    STRATA_LATEX_ACCOUNT_PREVIEW: previousPreview, STRATA_LATEX_ACCOUNT_API_ORIGIN: previousApi,
    FELLOWERA_PUBLIC_ACCOUNT: previousPublicAccount } = process.env;
  const env = {
    STRATA_SITE_URL: [site, previousSite],
    STRATA_PUBLIC_RELEASE: [release, previousRelease],
    STRATA_LATEX_ACCOUNT_PREVIEW: [privatePreview, previousPreview],
    STRATA_LATEX_ACCOUNT_API_ORIGIN: [undefined, previousApi],
    FELLOWERA_PUBLIC_ACCOUNT: [publicAccount, previousPublicAccount],
  };
  function setEnv(index) {
    for (const [name, values] of Object.entries(env)) {
      const value = values[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  setEnv(0);
  try {
    const { config } = await loadConfigFromFile({ command: 'build', mode: 'production' }, configFile, undefined, 'silent', undefined, 'runner');
    const plugin = config.plugins.find(({ name }) => name === 'strata-public-tool-pages');
    const { html: workbenchTemplate, tags: workbenchTags } = await plugin.transformIndexHtml(latexTemplate, { path: '/latex/index.html' });
    const policy = config.plugins.find(({ name }) => name === 'document-content-policy').transformIndexHtml.handler;
    const [latexPolicy] = await policy(latexTemplate, { path: '/latex/index.html' });
    const [sitePolicy] = await policy(template, { path: '/index.html' });
    const script = /<script id="latex-entry-bootstrap">([\s\S]*?)<\/script>/u.exec(workbenchTemplate)?.[1];
    assert.ok(script);
    const pin = "'sha256-" + createHash('sha256').update(script).digest('base64') + "'";
    const scriptsAllowed = (tag) => tag.attrs.content.split(';').find(directive => directive.trim().startsWith('script-src '));
    assert.ok(scriptsAllowed(latexPolicy).split(' ').includes(pin));
    assert.doesNotMatch(scriptsAllowed(latexPolicy), /unsafe-inline/u);
    assert.doesNotMatch(scriptsAllowed(sitePolicy), /sha256|unsafe-inline/u);
    const bundle = { 'index.html': { source: template }, 'latex/index.html': { source: workbenchTemplate } };
    const files = new Map();
    await plugin.generateBundle.handler.call({ emitFile: ({ fileName, source }) => files.set(fileName, source) }, null, bundle);
    files.set('index.html', bundle['index.html'].source);
    return { files, workbenchTags, workbenchTemplate, workbenchHtml: bundle['latex/index.html'].source, definitions: plugin.config()?.define };
  } finally { setEnv(1); }
}

const names = (files) => [...(files.get('sitemap.xml') ?? '').matchAll(/<loc>([^<]+)<\/loc>/gu)].map(([, url]) => url);

async function copyFor(locale) {
  return locale.id === locale.base ? baseToolCopy(locale.id) : validateToolCopy(locale.id,
    JSON.parse(await readFile(new URL('../src/app/locales/' + locale.id + '.json', import.meta.url), 'utf8')));
}

test('bare file formats open the matching input tool across all public languages', async () => {
  const tasks = [
    ['pdf-viewer', 'PDF', '.pdf'], ['excel-viewer', 'xlsx', '.XLSM', 'Excel'],
    ['json-viewer', 'JSON'], ['jsonl-viewer', '.jsonl', 'ndjson', 'ldjson', 'JSONLines'],
    ['csv-viewer', 'TSV', 'CSV'], ['image-converter', 'JPEG', 'JPG', 'WebP', 'png'],
    ['diagram-editor', 'SVG', 'DXF', 'graphml', 'Mermaid', '.mmd', '.graphmlz', '.drawio', '.vsdx'], ['latex-workbench', '.tex'],
    ['office-to-pdf', 'docx'], ['csv-to-excel', 'csv to xlsx'], ['excel-to-csv', 'xlsx to csv'],
    ['pdf-to-png', 'PDF to PNG'], ['pdf-to-jpg', 'PDF to JPG'],
  ];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    for (const [tool, ...queries] of tasks) {
      for (const q of queries) assert.equal(searchPublicToolPages(q, copy).results[0]?.id, tool, locale.id + ' ' + q);
    }
    assert.equal(searchPublicToolPages('.xls', copy).unsupported, 'legacy-workbook');
    assert.equal(searchPublicToolPages('ODS', copy).results[0]?.id, 'office-to-pdf');
  }
});

test('local converters are discoverable in every language without changing existing file and reverse lookups', async () => {
  const tasks = [
    ['office-to-pdf', 'Office', 'Word document to PDF', 'XLSX → PDF', 'PDF from PowerPoint', '.pptx', 'DOCX 转 PDF', 'WordからPDFに変換', 'DOCX to PDF/A', 'PDF/A-2b from Excel'],
    ['pdf-to-pdfa', 'PDF/A', 'PDF to PDF/A-2b', 'PDF 转 PDF/A', 'PDF/A-2b'],
    ['yaml-json', '.yml', 'YAML', 'JSON to YAML', 'YAML → JSON', 'JSON 转 YAML', 'YAMLからJSONに変換'],
  ];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const first = query => searchPublicToolPages(query, copy).results[0]?.id;
    for (const [tool, ...queries] of tasks) {
      for (const q of [copy.tools[tool][0], ...queries]) assert.equal(first(q), tool, locale.id + ' ' + q);
      assert.equal(isIndexableTool(tool, locale.id), locale.id === 'en');
    }
    for (const q of ['PDF to Word', 'PDF to Excel', 'PDF to PPTX', 'XLS to PDF', 'XLSX to PDF/A-1a', 'Excel to PDF form', 'export a selected Excel range to PDF']) {
      assert.notEqual(first(q), 'office-to-pdf', locale.id + ' ' + q);
    }
    for (const q of ['PDF/A-1a', 'PDF/A to PDF', 'PDF accessibility']) assert.notEqual(first(q), 'pdf-to-pdfa', q);
  }
});

test('JSON Lines conversions open the reader for the input in every language', async () => {
  const tasks = [
    ['jsonl-viewer', 'NDJSON to CSV', 'JSON Lines to CSV', 'JSONL to XLSX', 'convert an NDJSON file to JSON',
      'CSV from LDJSON', 'JSONL → CSV', 'XLSX ← NDJSON', 'JSONL 转 CSV', 'JSONLからCSVに変換', 'تحويل JSONL إلى CSV',
      'convertir JSONL en CSV', 'converter NDJSON para XLSX', 'JSONL을 CSV로 변환'],
    ['csv-viewer', 'CSV to NDJSON', 'TSV to JSONL', 'JSON Lines from CSV'],
    ['excel-viewer', 'XLSX to JSONL', 'Excel to NDJSON'],
    ['json-viewer', 'JSON to JSONL', 'NDJSON from JSON'],
  ];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    for (const [reader, ...queries] of tasks) {
      for (const query of queries) assert.equal(searchPublicToolPages(query, copy).results[0]?.id, reader, locale.id + ' ' + query);
    }
  }
  const english = baseToolCopy('en');
  for (const query of ['JSONL to TSV', 'CSV ↔ JSONL', 'JSONL to CSV to Excel', 'JSONL to CSV without BOM']) {
    assert.equal(searchPublicToolPages(query, english).results.length, 0, query);
  }
});

test('audits the app messages supplied by the runtime copy owners', async () => {
  const { locales } = await localizationReport(undefined, 'app');
  for (const { id } of webLocales) {
    const { translated, literalKeys } = locales[id].app;
    assert.equal(translated, literalKeys, id);
  }
  const guidance = 'Use {action} to apply the pending annotation changes before leaving.';
  const detached = 'The original annotation is unavailable in this PDF version.';
  for (const locale of webLocales.filter(({ id, base }) => id !== base)) {
    const { messages } = await copyFor(locale);
    assert.notEqual(messages[guidance], guidance, locale.id);
    assert.deepEqual(messages[guidance]?.match(/\{\w+\}/gu), ['{action}'], locale.id);
    assert.ok(messages['Update annotation']?.trim(), locale.id);
    assert.ok(messages[detached]?.trim(), locale.id);
    assert.notEqual(messages[detached], detached, locale.id);
  }
});

test('routes source text edits, recurring replacements, lookups and new text boxes separately', async () => {
  for (const [locale, edit, batch, find, add] of [
    ['en', 'Edit existing text in PDF online free', 'Replace the old postcode on every page of a PDF', 'Find a date in a PDF', 'Add a text box to a PDF'],
    ['es-es', 'Cambiar texto de un PDF', 'Buscar y sustituir una palabra en todo el PDF', 'Buscar una palabra en el PDF', 'Añadir texto a un PDF'],
    ['es-ar', 'Reemplazar texto en PDF', 'Reemplazar un nombre en todas las páginas del PDF', 'Encontrar una frase dentro de un PDF', 'Agregar texto al PDF'],
    ['nl', 'Tekst in een pdf wijzigen', 'Een woord zoeken en vervangen in een pdf', 'Een woord opzoeken in een PDF', 'Hoe zet ik een tekstvak in een PDF?'],
    ['he', 'עריכת טקסט בקובץ PDF', 'חיפוש והחלפה של מילה בכל קובץ ה-PDF', 'חיפוש טקסט ב-PDF', 'הוספת שורת טקסט לקובץ PDF'],
  ]) {
    const copy = await copyFor(webLocales.find(entry => entry.id === locale));
    for (const [query, target] of [[edit, 'edit-pdf-text'], [batch, 'batch-replace-pdf-text'], [find, 'search-pdf'], [add, 'add-text-to-pdf']]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, target, query);
    }
  }
  const copy = baseToolCopy('en');
  for (const query of ['add a fillable text field to PDF', 'add PDF form fields for text']) {
    assert.ok(searchPublicToolPages(query, copy).results.every(item => item.id !== 'add-text-to-pdf'), query);
  }
  for (const request of ['replace repeated text across PDF pages', 'update a postcode across PDF pages']) {
    assert.equal(searchPublicToolPages(request, copy).results[0]?.id, 'batch-replace-pdf-text', request);
  }
  const named = { ...copy, searchTerms: { ...copy.searchTerms, 'batch-replace-pdf-text': ['Replace an address in a PDF'] } };
  assert.equal(searchPublicToolPages('Replace an address in a PDF', named).results[0]?.id, 'batch-replace-pdf-text');
  assert.equal(searchPublicToolPages('Replace an address in a PDF', copy).results[0]?.id, 'edit-pdf-text');
  for (const query of ['search multiple PDF files', 'compare two PDF versions', 'copy text from PDF to Word', 'replace an image in PDF',
    'add page numbers in PDF', 'replace all images in a PDF', 'insert text watermark on PDF', 'search scanned PDF for text']) {
    const result = searchPublicToolPages(query, copy).results[0]?.id;
    assert.ok(!['search-pdf', 'edit-pdf-text', 'batch-replace-pdf-text', 'add-text-to-pdf'].includes(result), query);
  }
});

test('names the PDF source edit and cross-page review controls in every language', async () => {
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    for (const [tool, labels] of [
      ['edit-pdf-text', ['find', 'text', 'replace', 'confirm', 'download']],
      ['batch-replace-pdf-text', ['find', 'with', 'matches', 'preview', 'apply', 'download']],
    ]) {
      const guide = copy.tools[tool].slice(2).join(' ');
      assert.deepEqual([...guide.matchAll(/\{(\w+)\}/gu)].map(match => match[1]), labels, locale.id + ' ' + tool);
    }
    if (locale.id !== locale.base) {
      for (const key of ['Find original text', 'Replacement text', 'Replace this match', 'Confirm replacement', 'Download PDF',
        'Replace with', 'Find matches', 'Preview selected replacements', 'Apply selected replacements']) {
        assert.ok(copy.messages[key]?.trim(), locale.id + ' ' + key);
      }
    }
  }
});

test('distinguishes PDF comparison from merging files or checking other formats', async () => {
  for (const [id, compare, other] of [
    ['en', ['compare two PDF files for differences', 'Check two PDFs for layout differences', 'Download a comparison report for two PDFs'],
      ['Compare a Word document with a PDF', 'check PDF', 'compare two JSON files', 'compare signed version to current PDF']],
    ['nl', ["Verschillen tussen twee pdf's naast elkaar bekijken", 'Tekstverschillen tussen twee pdf-bestanden vinden'],
      ["Twee pdf's samenvoegen", 'Een pdf met een Word-bestand vergelijken']],
    ['de', ['zwei PDF-Dateien vergleichen und Änderungen markieren', 'Textänderungen zwischen zwei PDF-Versionen anzeigen'],
      ['Zwei PDFs zusammenfügen', 'Unterschiede zwischen zwei Excel-Tabellen finden']],
  ]) {
    const copy = await copyFor(webLocales.find(locale => locale.id === id));
    const first = query => searchPublicToolPages(query, copy).results[0]?.id;
    for (const query of compare) assert.equal(first(query), 'compare-pdf', query);
    for (const query of other) assert.notEqual(first(query), 'compare-pdf', query);
  }
});

test('names the second PDF slot and report actions in every comparison guide', async () => {
  for (const source of ['pdf-viewer', 'pdf-editor', 'edit-pdf-text', 'batch-replace-pdf-text']) {
    assert.equal(toolPages[source].related.filter(id => id === 'compare-pdf').length, 1, source);
    assert.ok(toolPages['compare-pdf'].related.includes(source), source);
  }
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [, , start, review, save] = copy.tools['compare-pdf'];
    assert.match(start, /\{revised\}.+\{compare\}/u, locale.id);
    assert.ok(review.trim().length > 0, locale.id);
    assert.match(save, /\{report\}.+\{download\}/u, locale.id);
    if (locale.id !== locale.base) {
      for (const key of ['Revised', 'Compare versions', 'Export report', 'Download report PDF']) {
        assert.ok(copy.messages[key]?.trim(), locale.id + ' ' + key);
      }
    }
  }
});

test('routes page rendering, embedded images and photos to PDF separately', async () => {
  for (const [id, png, jpg, photo, embedded, other] of [
    ['en', 'Save a page of my PDF as a PNG', 'Export each PDF page as a JPEG',
      'Make a PDF from photos', 'Extract an embedded image from a PDF', 'save each PDF page as a separate PDF'],
    ['de', 'Eine Seite aus einem PDF als PNG speichern', 'Alle Seiten einer PDF einzeln als JPG exportieren',
      'PNG in PDF umwandeln', 'Eingebettete Bilder aus einer PDF extrahieren', 'JPG in PNG umwandeln'],
    ['th', 'แปลงหน้า PDF เป็น PNG', 'แปลง PDF ทุกหน้าเป็น JPG แยกไฟล์',
      'รวมรูปหลายรูปเป็น PDF', 'ดึงเฉพาะรูปที่ฝังอยู่ใน PDF', 'แปลง PNG เป็น JPG'],
  ]) {
    const copy = await copyFor(webLocales.find(locale => locale.id === id));
    const directions = [[png, 'pdf-to-png'], [jpg, 'pdf-to-jpg'], [photo, 'jpg-to-pdf'], [embedded, 'extract-images-from-pdf']];
    for (const [query, target] of directions) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, target, id + ' ' + query);
    }
    const first = searchPublicToolPages(other, copy).results[0]?.id;
    assert.ok(!directions.some(([, target]) => first === target), id + ' ' + other);
  }
  const english = baseToolCopy('en');
  for (const query of ['Save page 2 of a PDF as a JPG', 'PDF to JPEG one file per page']) {
    assert.equal(searchPublicToolPages(query, english).results[0]?.id, 'pdf-to-jpg', query);
  }
  for (const query of ['Add a photo to an existing PDF', 'Convert PDF to JPG or PNG', 'Save PDF as WebP']) {
    assert.ok(!['pdf-to-jpg', 'pdf-to-png', 'jpg-to-pdf'].includes(searchPublicToolPages(query, english).results[0]?.id), query);
  }
});

test('names the local photo formats in every localized JPG to PDF landing page', async () => {
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [, description, start] = copy.tools['jpg-to-pdf'];
    for (const format of ['JPG', 'PNG', 'TIFF', 'WebP', 'AVIF']) {
      assert.ok(description.includes(format) && start.includes(format), locale.id + ' ' + format);
    }
    assert.ok(start.includes('JPEG'), locale.id);
  }
});

test('finds localized JPEG and IEEE template searches without reversing their intent', async () => {
  const queries = [
    ['fr', 'PDF en JPEG', 'pdf-to-jpg'],
    ['de', 'PDF in JPEG umwandeln', 'pdf-to-jpg'],
    ['ja', 'PDFをJPEGに変換', 'pdf-to-jpg'],
    ['zh-hant', 'PDF 轉 JPEG', 'pdf-to-jpg'],
    ['ar', 'قالب LaTeX IEEE بعمودين', 'latex-templates'],
    ['es-es', 'plantilla LaTeX IEEE de dos columnas', 'latex-templates'],
    ['ja', 'IEEE 2段組 LaTeX テンプレート', 'latex-templates'],
    ['pt-br', 'modelo LaTeX IEEE de duas colunas', 'latex-templates'],
  ];
  for (const [id, query, expected] of queries) {
    const copy = await copyFor(webLocales.find(locale => locale.id === id));
    assert.equal(searchPublicToolPages(query, copy).results[0]?.id, expected, `${id}: ${query}`);
  }
});

test('names the current redaction destination in each PDF editor crop instruction', async () => {
  for (const locale of webLocales) {
    const { tools } = await copyFor(locale);
    assert.ok(tools['pdf-editor'][5].includes(tools['redact-pdf'][0]), locale.id);
  }
});

test('loads the public page generator with the default Vite build loader', async () => {
  const { config } = await loadConfigFromFile({ command: 'build', mode: 'production' }, configFile);
  assert.ok(config.plugins.some(({ name }) => name === 'strata-public-tool-pages'));
});

test('finds the reviewed localized public search aliases', async () => {
  const aliases = JSON.parse(await readFile(new URL('../tools/localization-home-search-aliases.json', import.meta.url), 'utf8'));
  for (const [id, tools] of Object.entries(aliases)) {
    const copy = await copyFor(webLocales.find(locale => locale.id === id));
    for (const [expected, queries] of Object.entries(tools)) {
      for (const query of queries) {
        assert.ok(copy.searchTerms[expected]?.includes(query), `${id}: ${query}`);
        assert.equal(searchPublicToolPages(query, copy).results[0]?.id, expected, `${id}: ${query}`);
      }
    }
  }
});

test('keeps the English public task map current and each translated heading searchable', async () => {
  const guide = await readFile(new URL('../docs/ORGANIC_DISCOVERY.md', import.meta.url), 'utf8');
  const section = guide.split('## Canonical task and query map')[1]?.split(/^## /mu)[0] ?? '';
  const mapped = [...section.matchAll(/^\| \[[^\]]+\]\((https:\/\/fellowera\.com\/[-a-z0-9]+-en\.html)\)/gmu)]
    .map(([, target]) => target);
  const expected = Object.keys(toolPages).map(id => new URL(canonicalToolHref(id, 'en'), apex).href);
  assert.deepEqual(mapped.sort(), expected.sort());
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    for (const id of Object.keys(toolPages)) {
      const [title] = copy.tools[id];
      const [first, next] = searchPublicToolPages(title, copy).results;
      assert.equal(first?.id, id, locale.id + ' ' + title);
      assert.notEqual(first.score, next?.score, locale.id + ' ' + title);
    }
  }
});

test('separates PDF review, page duplication, images, bookmarks and printed contents', () => {
  const first = query => searchPublicToolPages(query, baseToolCopy('en')).results[0]?.id;
  assert.equal(first('How can I check for repeated pages in my PDF?'), 'remove-duplicate-pdf-pages');
  assert.equal(first('find blank pages in a scanned PDF'), 'remove-blank-pdf-pages');
  assert.equal(first('put a picture on an existing PDF page'), 'add-image-to-pdf');
  assert.equal(first('create a linked table of contents from PDF bookmarks'), 'add-pdf-table-of-contents');
  assert.equal(first('bookmark a PDF page'), 'add-pdf-bookmarks');
  for (const phrase of ['copy a PDF page', 'duplicate PDF pages', 'insert a blank page in a PDF',
    'remove duplicate pages from pdf automatically', 'add image to pdf as new page',
    'extract an image from a PDF', 'pdf table of contents not clickable', 'remove PDF bookmarks']) {
    assert.ok(!['add-image-to-pdf', 'remove-duplicate-pdf-pages', 'remove-blank-pdf-pages',
      'add-pdf-bookmarks', 'add-pdf-table-of-contents'].includes(first(phrase)), phrase);
  }
});

test('uses PDF as the source when exporting a Word document in English and Japanese', async () => {
  const en = baseToolCopy('en');
  const ja = await copyFor(webLocales.find(locale => locale.id === 'ja'));
  for (const [copy, requests, otherTasks] of [
    [en, ['Turn a PDF into a Word document', 'Editable Word file from this PDF', 'Save a PDF as a .docx file'],
      ['Word document to PDF', 'create PDF from Word', 'convert PDF to Excel', 'PDF to Word without losing formatting']],
    [ja, ['ＰＤＦをWord文書に変える', 'PDFから編集できるワードファイルを作る', 'Word形式でPDFを保存したい'],
      ['WordからPDFに変換', 'PDFをパワポにしたい', 'PDFをWordに変換 日本語OCR']],
  ]) {
    for (const phrase of requests) assert.equal(searchPublicToolPages(phrase, copy).results[0]?.id, 'pdf-to-word', phrase);
    for (const phrase of otherTasks) assert.notEqual(searchPublicToolPages(phrase, copy).results[0]?.id, 'pdf-to-word', phrase);
    const [, description, review, scan] = copy.tools['pdf-to-word'];
    assert.match(description, /DOCX/u);
    assert.match(review, /layout|レイアウト/u);
    assert.ok(scan.includes(copy.messages['Download Word'] ?? 'Download Word'));
    assert.match(scan, /second language|言語/u);
  }
  assert.doesNotMatch(ja.tools['pdf-to-word'][3], /読み取れません/u);
});

test('matches local PDF size requests without redirecting other file and page tasks', async () => {
  for (const [locale, single, different] of [
    ['en', 'Reduce the size of a PDF file', 'Resize PDF pages to A4'],
    ['fa', 'کاهش حجم پی دی اف آنلاین', 'ادغام چند فایل PDF'],
    ['uk', 'Як зменшити розмір файлу ПДФ', 'Зменшити файл'],
    ['fil-ph', 'Paano paliitin ang PDF file', 'Pagsamahin ang dalawang PDF'],
    ['ms-my', 'Cara kecilkan saiz fail PDF', 'Gabungkan beberapa fail PDF'],
    ['hi', 'पीडीएफ का साइज कैसे कम करें', 'फोटो को PDF में बदलें'],
    ['bn', 'পিডিএফ ফাইলের সাইজ কমানোর উপায়', 'দুটি PDF ফাইল একসাথে জোড়া দিন'],
    ['ur', 'پی ڈی ایف فائل کا سائز کیسے کم کریں', 'تصویر کو PDF میں تبدیل کریں'],
    ['sw', 'Jinsi ya kupunguza ukubwa wa PDF', 'Unganisha faili mbili za PDF'],
    ['ta', 'ஒரு PDF கோப்பைச் சுருக்கவும்', 'இரண்டு PDF கோப்புகளை ஒன்றாக இணைக்கவும்'],
  ]) {
    const copy = await copyFor(webLocales.find(entry => entry.id === locale));
    const result = searchPublicToolPages(single, copy);
    assert.equal(result.results[0]?.id, 'compress-pdf', single);
    assert.equal(result.fragment, undefined);
    assert.notEqual(searchPublicToolPages(different, copy).results[0]?.id, 'compress-pdf', different);
  }
  for (const [locale, input, target] of [
    ['ms-my', 'Kecilkan saiz PDF kepada 2MB', '#max=2MB'],
    ['hi', 'PDF size kaise kam kare ५०० KB', '#max=500KB'],
    ['ur', 'PDF ka size kam kare ۲۵۰ KB', '#max=250KB'],
  ]) {
    const copy = await copyFor(webLocales.find(entry => entry.id === locale));
    const result = searchPublicToolPages(input, copy);
    assert.equal(result.results[0]?.id, 'compress-pdf');
    assert.equal(result.fragment, target);
    assert.equal(searchPublicToolPages(input + ' 300 KB', copy).fragment, undefined);
  }
});

test('keeps a batch of smaller PDFs distinct from one compressed PDF and merging', async () => {
  for (const [id, single, batch, other] of [
    ['en', 'Compress one PDF file', 'Bulk compress PDF online', 'Merge and compress multiple PDF files into one'],
    ['pt-br', 'Reduzir o tamanho de um único PDF', 'Comprimir vários PDFs de uma vez sem juntar', 'Comprimir vários PDF em um só'],
    ['vi', 'Giảm dung lượng file PDF', 'Nén nhiều file PDF cùng lúc mà không gộp', 'Nén nhiều file PDF thành 1'],
    ['es-es', 'Hacer que un PDF pese menos', 'Comprimir varios PDF para enviar por correo', 'Comprimir varios PDF en uno'],
    ['fr', 'Alléger un PDF', 'Compresser plusieurs PDF sans les fusionner', 'Compresser plusieurs PDF en un seul'],
    ['de', 'Eine PDF verkleinern', 'Mehrere PDF gleichzeitig komprimieren', 'Mehrere PDF zusammenfügen und komprimieren'],
  ]) {
    const copy = await copyFor(webLocales.find(locale => locale.id === id));
    const first = query => searchPublicToolPages(query, copy).results[0]?.id;
    assert.equal(first(single), 'compress-pdf', single);
    assert.equal(first(batch), 'batch-compress-pdf', batch);
    assert.notEqual(first(other), 'batch-compress-pdf', other);
    assert.notEqual(first('bulk compress PDF to 500 KB'), 'batch-compress-pdf');
  }
});

test('distinguishes single PDF compression, multi-file compression and page operations', async () => {
  for (const [copy, single, batch, otherTasks] of [
    [baseToolCopy('en'), ['compress a PDF file online', 'Reduce the file size of this PDF', 'Make a PDF smaller for uploading'],
      ['Compress several PDF files at once', 'Bulk PDF compression', 'Shrink three PDFs together'],
      ['Split a PDF into several files', 'Compress a Word file', 'Reduce the number of pages in my PDF']],
    [await copyFor(webLocales.find(locale => locale.id === 'ja')), ['このPDFの容量を小さくしたい', 'PDF 1ファイルだけ圧縮'],
      ['複数のPDFをまとめて軽くしたい', 'PDFファイルを10個一括圧縮'],
      ['PDFをA4サイズに縮小印刷', '複数のPDFを一つにまとめる', 'Wordファイルの容量を減らす']],
  ]) {
    for (const phrase of single) {
      const { results } = searchPublicToolPages(phrase, copy);
      assert.equal(results[0]?.id, 'compress-pdf', phrase);
      assert.ok(!results.some(({ id }) => id === 'batch-compress-pdf'), phrase);
    }
    for (const phrase of batch) assert.equal(searchPublicToolPages(phrase, copy).results[0]?.id, 'batch-compress-pdf', phrase);
    for (const phrase of otherTasks) {
      const [first] = searchPublicToolPages(phrase, copy).results;
      assert.ok(!['compress-pdf', 'batch-compress-pdf'].includes(first?.id), phrase);
    }
  }
});

test('uses file descriptions and counts without reversing the requested output', async () => {
  const english = baseToolCopy('en');
  const japanese = await copyFor(webLocales.find(locale => locale.id === 'ja'));
  for (const [phrase, target] of [
    ['Convert my PDF CV to Word', 'pdf-to-word'], ['Word version of a PDF', 'pdf-to-word'],
    ['DOCX copy of this PDF invoice', 'pdf-to-word'], ['Reduce PDF size for email', 'compress-pdf'],
    ['Make several PDFs smaller at once', 'batch-compress-pdf'],
  ]) assert.equal(searchPublicToolPages(phrase, english).results[0]?.id, target, phrase);
  assert.equal(searchPublicToolPages('このPDFをもっと軽くしたい', japanese).results[0]?.id, 'compress-pdf');
  assert.equal(searchPublicToolPages('PDFを数個まとめて圧縮する', japanese).results[0]?.id, 'batch-compress-pdf');
  for (const [copy, phrases] of [
    [english, ['PDF version of my Word CV', 'make PDF pages smaller', 'combine several PDFs', 'invoice PDF to Excel']],
    [japanese, ['複数のPDFを結合する', 'PDFのページ数を減らす', 'ワード文書をPDFに変換']],
  ]) {
    for (const phrase of phrases) {
      const [first] = searchPublicToolPages(phrase, copy).results;
      assert.ok(!['pdf-to-word', 'compress-pdf', 'batch-compress-pdf'].includes(first?.id), phrase);
    }
  }
});

test('separates joining PDFs into one document from stacking pages and compressing each file', async () => {
  for (const [id, join, other] of [
    ['en', ['Join PDF files together', 'Make one PDF from multiple PDF documents', 'Add another PDF to the first'],
      ['put two PDF pages on one sheet', 'combine photos into a PDF', 'compress multiple PDFs']],
    ['pl', ['Połącz PDF-y w jeden plik', 'Łączenie PDF', 'Scal kilka plików PDF'],
      ['dwie strony PDF na jednej kartce', 'zmniejsz rozmiar plików PDF']],
    ['it', ['Unisci due PDF in un solo documento', 'Come mettere insieme più file PDF?'],
      ['due pagine PDF su un solo foglio', 'comprimere due PDF']],
    ['th', ['รวมไฟล์ PDF หลายไฟล์เป็นไฟล์เดียว', 'วิธีรวม PDF เข้าด้วยกัน'],
      ['รวม PDF เป็นหน้าเดียว', 'รวมไฟล์ PDF เป็น JPG', 'ลดขนาด PDF หลายไฟล์']],
  ]) {
    const copy = await copyFor(webLocales.find(locale => locale.id === id));
    const first = query => searchPublicToolPages(query, copy).results[0]?.id;
    for (const query of join) assert.equal(first(query), 'merge-pdf', query);
    for (const query of other) assert.notEqual(first(query), 'merge-pdf', query);
  }
});

test('shows the combined PDF review step before the final download in every language', async () => {
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [, , , step] = copy.tools['merge-pdf'];
    assert.ok(step.indexOf('{review}') >= 0 && step.indexOf('{download}') > step.indexOf('{review}'), locale.id);
    if (locale.id === locale.base) continue;
    for (const label of ['Review combined PDF', 'Download combined PDF']) assert.ok(copy.messages[label], locale.id + ' ' + label);
  }
});

test('finds the LaTeX workbench in every directory without replacing specific guides', async () => {
  const localNames = {
    en: 'online LaTeX compiler without login', zh: 'LaTeX 在线编辑器', 'zh-hant': 'LaTeX 線上編輯器',
    fr: 'éditeur LaTeX en ligne', 'es-es': 'editor de texto LaTeX online', 'es-ar': 'compilador LaTeX online',
    'pt-pt': 'editor de LaTeX', 'pt-br': 'editor LaTeX online grátis', vi: 'trình soạn thảo LaTeX',
    'fil-ph': 'online LaTeX editor', 'ms-my': 'Editor LaTeX', ar: 'محرر LaTeX',
    de: 'LaTeX-Editor online kostenlos', it: 'editor LaTeX online', ja: 'LaTeX エディター',
    ko: 'LaTeX 편집기', hi: 'LaTeX एडिटर', id: 'Editor LaTeX gratis', ru: 'редактор LaTeX',
    th: 'โปรแกรมแก้ไข LaTeX', tr: 'LaTeX editörü', nl: 'online LaTeX editor zonder inloggen',
    pl: 'edytor LaTeX', uk: 'редактор LaTeX', bn: 'LaTeX এডিটর', fa: 'ویرایشگر LaTeX',
    ur: 'LaTeX ایڈیٹر', he: 'עורך LaTeX', sw: 'Kihariri cha LaTeX', ta: 'LaTeX திருத்தி',
  };
  for (const locale of webLocales) {
    const { id } = locale;
    const copy = await copyFor(locale);
    const label = copy.messages['Open LaTeX workbench'] ?? (id === 'zh' ? '打开 LaTeX 工作台' : 'Open LaTeX workbench');
    const title = copy.messages['LaTeX workbench'] ?? (id === 'zh' ? 'LaTeX 工作台' : 'LaTeX workbench');
    for (const query of [label, title, localNames[id], 'latex', 'latex editor', 'latex compiler']) {
      const { results } = searchPublicToolPages(query, copy, label);
      assert.equal(results[0]?.id, 'latex-workbench', id + ' ' + query);
      assert.equal(results[0].name, label);
      assert.ok(results.length <= 8);
      assert.equal(searchResultHref(results[0].id, id, './latex/'), './latex/?lang=' + id);
      assert.equal(searchResultHref(results[0].id, id, apex + 'latex/'), apex + publicLatexPath(id));
    }
    for (const [name] of Object.entries(toolPages).filter(([, page]) => page.group === 'latex')) {
      const heading = copy.tools[name][0];
      const first = searchPublicToolPages(heading, copy).results[0];
      assert.equal(first?.id, name, id + ' ' + heading);
      assert.equal(searchResultHref(name, id), toolHref(name, id));
    }
  }
});

test('keeps specific LaTeX requests and unrelated editors out of the workbench shortcut', () => {
  const copy = baseToolCopy('en');
  for (const query of ['LaTeX math editor', 'LaTeX to PDF', 'latex to word', 'latex citation editor',
    'IEEE LaTeX template', 'PDF editor', 'insert a PDF in LaTeX', 'import Word into LaTeX',
    'latex gloves', 'latex paint', 'download latex for Windows']) {
    assert.ok(!searchPublicToolPages(query, copy).results.some(item => item.id === 'latex-workbench'), query);
  }
});

test('opens the registered destination for each sampled search completion', async () => {
  const registry = await readFile(new URL('../docs/SEARCH_LANDING_TARGETS.tsv', import.meta.url), 'utf8');
  const [header, ...rows] = registry.trim().split(/\r?\n/u).map(row => row.split('\t'));
  const samples = rows.map(row => Object.fromEntries(header.map((key, index) => [key, row[index]])))
    .filter(row => row.basis === 'completion');
  assert.ok(samples.length);
  for (const { locale, phrase, canonical_path: path } of samples) {
    const copy = await copyFor(webLocales.find(entry => entry.id === locale));
    const first = searchPublicToolPages(phrase, copy).results[0];
    assert.ok(first, locale + ' ' + phrase);
    assert.equal(new URL(searchResultHref(first.id, locale, apex + 'latex/'), apex).pathname, path, locale + ' ' + phrase);
  }
});

test('reports effective locale coverage and every known site of an inline message', async () => {
  const report = await localizationReport('de', undefined, { details: true });
  const totals = report.totals.de;
  const sections = Object.values(report.locales.de);
  assert.ok(totals.literalKeys < sections.reduce((sum, section) => sum + section.literalKeys, 0));
  assert.equal(totals.literalKeys, Object.values(totals.resolvedFrom).reduce((sum, count) => sum + count, 0));
  assert.ok(totals.resolvedFrom.supplemental > 0);
  assert.equal(totals.translated + totals.resolvedFrom.fallback, totals.literalKeys);
  assert.equal(totals.missing.length, totals.resolvedFrom.fallback);

  const { locales } = await localizationReport('de', 'latex');
  const coverage = locales.de.latex;
  const compiler = coverage.sameAsEnglishKeys.find(({ key }) => key === 'Compiler');
  assert.equal(compiler?.from, 'catalog');
  assert.ok(compiler.uses.length > 1);
  assert.ok(compiler.uses.some(({ file, chinese }) => file.startsWith('src/latex/ProjectImportDialog.jsx:') && chinese === '编译器'));
  assert.equal(coverage.missing.length, coverage.resolvedFrom.fallback);
  for (const { file, uses } of coverage.missing) {
    assert.equal(uses[0].file, file);
    for (const use of uses) {
      assert.match(use.file, /^src\/latex\/.+:\d+$/u);
      assert.match(use.chinese, /\p{Script=Han}/u);
    }
  }
  assert.equal(coverage.unresolvedCalls, coverage.unresolved.length);
});

test('provides localized editor startup failures for all LaTeX entries', () => {
  assert.deepEqual(Object.keys(entryBrowserCopy).sort(), webLocales.map(({ id }) => id).sort());
  assert.deepEqual(Object.keys(entryFailureCopy).sort(), webLocales.map(({ id }) => id).sort());
  for (const { id } of webLocales) {
    assert.ok(entryFailureCopy[id]?.includes('LaTeX'), id);
    assert.match(entryBrowserCopy[id], /Safari.*16\.4|16\.4.*Safari/u, id);
    if (id !== 'en') assert.notEqual(entryBrowserCopy[id], entryBrowserCopy.en, id);
    if (id !== 'en') assert.notEqual(entryFailureCopy[id], entryFailureCopy.en, id);
  }
});

test('resolves the reported LaTeX editing controls in the six target languages', async () => {
  const keys = [
    'Review repair options', 'Drafts on this device', 'Open or import a project', 'Rename project', 'Current project name',
    'Compile once to see the log.', 'Open compilation log', 'Bold selection', 'Emphasize selection',
    'Version type', 'Named versions', 'Recovery points', 'Name a version to keep a review draft or milestone.',
    'Successful builds and autosaved recovery points will appear here.', 'Version name', 'Example: Review draft',
    'Save current version',
  ];
  for (const id of ['de', 'fr', 'ja', 'es-es', 'pt-br', 'zh-hant']) {
    const { messages } = await webCopyWithMessages(id, copyFor(webLocales.find((locale) => locale.id === id)));
    for (const key of keys) {
      const text = messages[key];
      assert.ok(text?.trim() && text.isWellFormed(), id + ' · ' + key);
      assert.notEqual(text, key, id + ' · ' + key);
    }
    assert.notEqual(messages['Bold selection'], messages['Emphasize selection'], id);
    assert.notEqual(messages['Named versions'], messages['Recovery points'], id);
    assert.notEqual(messages['Open ZIP / .tex'], 'Open ZIP / .tex', id);
    assert.notEqual(messages['Supported LaTeX packages'], 'Supported LaTeX packages', id);
    assert.ok(previewStatusCopy[id][2].trim(), id);
    assert.notEqual(previewStatusCopy[id][2], previewStatusCopy.en[2], id);
  }
});

test('localizes everyday LaTeX workbench menus in the six priority locales', async () => {
  const keys = ['Workbench menus', 'Undo', 'Redo', 'Insert 2 × 2 table', 'Insert two columns',
    'Insert 2 × 2 content layout', 'Insert text', 'Insert formula'];
  const expected = {
    de: ['Rückgängig machen', 'Wiederholen', '2 × 2-Tabelle einfügen', 'Im Projekt suchen', 'PDF-Kurzvorschau'],
    'es-es': ['Deshacer', 'Rehacer', 'Insertar tabla de 2 × 2', 'Buscar en el proyecto', 'Vista rápida del PDF'],
    fr: ['Annuler', 'Rétablir', 'Insérer un tableau 2 × 2', 'Rechercher dans le projet', 'Aperçu rapide du PDF'],
    ja: ['元に戻す', 'やり直す', '2 × 2 の表を挿入', 'プロジェクト内で検索', 'PDF を簡易表示'],
    'pt-br': ['Desfazer', 'Refazer', 'Inserir tabela 2 × 2', 'Localizar no projeto', 'Visualização rápida do PDF'],
    'zh-hant': ['復原', '重做', '插入 2 × 2 表格', '在專案中尋找', '就地查看 PDF'],
  };
  const scope = 'src/latex/Workbench.jsx';
  const { locales: audit } = await localizationReport(undefined, scope, { details: true });
  for (const [id, labels] of Object.entries(expected)) {
    const { messages } = await webCopyWithMessages(id, copyFor(webLocales.find(locale => locale.id === id)));
    const missing = new Set(audit[id][scope].missing.map(({ key }) => key));
    for (const key of keys) {
      assert.ok(messages[key]?.trim() && messages[key].isWellFormed() && !missing.has(key), id + ' · ' + key);
      assert.notEqual(messages[key], key, id + ' · ' + key);
    }
    assert.deepEqual([messages.Undo, messages.Redo, messages['Insert 2 × 2 table'], projectSearchCopy[id]['Find in project'],
      latexShortcutText(id, 'Peek at PDF')], labels, id);
    assert.match(messages['Insert 2 × 2 content layout'], /2 × 2/u, id);
    assert.notEqual(messages['Insert 2 × 2 content layout'], messages['Insert 2 × 2 table'], id);
  }
});

test('covers the LaTeX project intake dialog in all supported locales', async () => {
  const scope = 'src/latex/ProjectImportDialog.jsx';
  const { locales } = await localizationReport(undefined, scope);
  assert.equal(Object.keys(locales).length, webLocales.length);
  for (const [id, areas] of Object.entries(locales)) {
    const coverage = areas[scope];
    assert.equal(coverage.unresolvedCalls, 0, id);
    assert.equal(coverage.translated, coverage.literalKeys, id);
    assert.ok(coverage.literalKeys >= 29, id);
  }
});

test('localizes the LaTeX reference picker and citation link confirmation', async () => {
  const scope = 'src/latex/ReferenceDialog.jsx';
  const choices = ['Figure', 'Table', 'Equation', 'Section', 'Other label', 'Reference number', 'Page number',
    'Equation number in parentheses', 'Name and number', 'Name and number (capitalized)', 'Not compiled yet',
    'Source changed; verify again', 'PDF ready; references need verification', 'Current build has duplicate keys',
    'Verified against the current build'];
  const templates = ['Added {count} to ', '{count} match', '{count} matches', 'page {page}', 'Recorded number {number}',
    'Review {count} compiled definitions', '{count} selected', 'Remove {key}', 'Insert {count} and compile'];
  const placeholders = (text) => text.match(/\{[a-z]+\}/gu) ?? [];
  for (const id of ['de', 'es-es', 'fr', 'ja', 'pt-br', 'zh-hant']) {
    const { locales } = await localizationReport(id, scope);
    const coverage = locales[id][scope];
    assert.deepEqual(coverage.missing, [], id);
    assert.ok(coverage.literalKeys >= 96, id);
    const { messages } = await webCopyWithMessages(id, copyFor(webLocales.find((locale) => locale.id === id)));
    for (const key of [...choices, ...templates]) {
      const text = messages[key];
      const context = id + ' · ' + key;
      assert.ok(text?.trim() && text.isWellFormed(), context);
      assert.deepEqual(placeholders(text), placeholders(key), context);
      if (id !== 'fr' || !['Figure', 'Section', 'page {page}'].includes(key)) assert.notEqual(text, key, context);
    }
  }
});

test('localizes the shared LaTeX task evidence, sharing status and connection attribution labels', async () => {
  const keys = [
    'Task evidence at submission',
    'The task’s latest reads for the proposal’s base version were saved at submission. Any AI assistant authorized for this task may have made those reads.',
    'Task evidence for this proposal',
    'These task receipts match the proposal’s base version and were recorded by submission. Any AI assistant authorized for this task may have made those reads.',
    'This preview reconstructs the recorded text from the verified version in this browser.',
    'This text comes from the proposal’s saved base version.',
    'The submitting client reported {name} ({version}).',
    'Task authorization',
    'Project authorization',
    'Submitted using',
    'Prepared under',
    'This evidence is no longer shared.',
    'Keep this tab open to preserve AI task drafts and unconfirmed actions.',
  ];
  const placeholders = (text) => (text.match(/\{\w+\}/gu) ?? []).sort();
  for (const locale of webLocales.filter(({ id, base }) => id !== base)) {
    const { messages } = await copyFor(locale);
    for (const key of keys) {
      const text = messages[key];
      const context = locale.id + ' · ' + key;
      assert.ok(text?.trim(), context);
      assert.notEqual(text, key, context);
      assert.deepEqual(placeholders(text), placeholders(key), context);
    }
  }
});

test('covers the Japanese and Traditional Chinese Word download dialogs', async () => {
  const scope = 'src/pdf/PdfWordDialog.jsx';
  for (const locale of ['ja', 'zh-hant']) {
    const { locales } = await localizationReport(locale, scope);
    const coverage = locales[locale][scope];
    assert.equal(coverage.unresolvedCalls, 0, locale);
    assert.deepEqual(coverage.missing, [], locale);
  }
});

test('finds localized Mermaid-to-SVG and draw.io-to-PowerPoint workflows in Diagram Studio', async () => {
  const queries = [
    ['en', 'convert a Mermaid flowchart to SVG'],
    ['de', 'Mermaid-Flussdiagramm als SVG exportieren'],
    ['ja', 'MermaidのフローチャートをSVGに変換'],
    ['ja', 'MermaidをSVGに変換'],
    ['es-es', 'exportar un diagrama de flujo Mermaid a SVG'],
    ['pt-br', 'converter Mermaid em SVG'],
    ['pt-pt', 'converter Mermaid para SVG'],
    ['ar', 'تحويل Mermaid إلى SVG'],
    ['de', 'draw.io in PowerPoint umwandeln'],
    ['ja', 'draw.ioをPowerPointに変換'],
    ['pt-br', 'converter draw.io em PowerPoint editável'],
  ];
  assert.equal(toolPages['diagram-editor'].input, 'diagram');
  for (const [id, query] of queries) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    const [first] = searchPublicToolPages(query, copy).results;
    assert.equal(first?.id, 'diagram-editor', id + ' ' + query);
    assert.equal(canonicalToolHref(first.id, id), './diagram-editor-' + id + '.html');
  }
  const neighboringQueries = [
    ['pt-br', 'converter PDF para PNG', ['pdf-to-png']],
    ['pt-br', 'PNG para PDF', ['jpg-to-pdf', 'pdf-to-png']],
    ['pt-pt', 'compilar um ZIP LaTeX para PDF', ['latex-zip-to-pdf']],
    ['pt-pt', 'Conversor de imagens', ['image-converter']],
    ['ja', 'WebPをPNGに変換', ['image-converter']],
    ['ar', 'تحويل JPG إلى PDF', ['jpg-to-pdf', 'pdf-to-jpg']],
  ];
  for (const [id, query, expected] of neighboringQueries) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), expected, id + ' ' + query);
  }
  for (const id of ['de', 'ja', 'pt-br']) {
    const { messages } = await copyFor(webLocales.find((locale) => locale.id === id));
    for (const label of ['Open draw.io drawing', 'Open as new drawing', 'Download PPTX']) {
      assert.ok(messages[label]?.trim(), id + ' ' + label);
      assert.notEqual(messages[label], label, id + ' ' + label);
    }
  }
});

test('finds Dutch GraphML to SVG conversion in the existing Diagram Studio guide', async () => {
  const diagram = 'diagram-editor';
  const query = 'GraphML naar SVG omzetten';
  const copy = await copyFor(webLocales.find(({ id }) => id === 'nl'));
  assert.equal(toolPages[diagram].input, 'diagram');
  assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [diagram]);
  assert.equal(canonicalToolHref(diagram, 'nl'), './diagram-editor-nl.html');

  const previous = { ...copy, searchTerms: { ...copy.searchTerms,
    [diagram]: copy.searchTerms[diagram].filter((term) => term !== query) } };
  for (const [control, destination] of [
    [copy.tools[diagram][0], diagram],
    ['diagrameditor', diagram],
    [copy.tools['image-converter'][0], 'image-converter'],
    ['PDF naar PNG', 'pdf-to-png'],
    ['SVG naar GraphML omzetten', undefined],
    ['Mermaid naar SVG', undefined],
  ]) {
    const result = searchPublicToolPages(control, copy);
    assert.equal(result.results[0]?.id, destination, control);
    assert.deepEqual(result, searchPublicToolPages(control, previous), control);
  }
});

test('finds localized PNG and WebP conversion queries in the existing image converter', async () => {
  const queries = [
    ['en', 'WebP to PNG'],
    ['de', 'WebP in PNG umwandeln'],
    ['ja', 'WebPをPNGに変換'],
    ['ja', 'PNGをWebPに変換'],
    ['ar', 'تحويل WebP إلى PNG'],
  ];
  assert.equal(toolPages['image-converter'].input, 'image');
  for (const [id, query] of queries) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    const [first] = searchPublicToolPages(query, copy).results;
    assert.equal(first?.id, 'image-converter', id + ' ' + query);
    assert.equal(canonicalToolHref(first.id, id), './image-converter-' + id + '.html');
  }
});

test('finds XLSM viewing without diverting the localized Excel and CSV converters', async () => {
  const viewer = 'excel-viewer';
  assert.equal(toolPages[viewer].input, 'excel');
  for (const [id, query] of [
    ['pt-br', 'abrir arquivo XLSM online'],
    ['pt-pt', 'abrir ficheiro XLSM no navegador'],
    ['ja', 'XLSMファイルを開く'],
  ]) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [viewer], query);
    assert.equal(canonicalToolHref(viewer, id), './excel-viewer-' + id + '.html');
    const previous = { ...copy, searchTerms: { ...copy.searchTerms, [viewer]: copy.searchTerms[viewer].filter((term) => term !== query) } };
    for (const task of [viewer, 'excel-to-csv', 'csv-to-excel']) {
      const title = copy.tools[task][0];
      const ranked = searchPublicToolPages(title, copy);
      assert.equal(ranked.results[0]?.id, task, title);
      assert.deepEqual(ranked, searchPublicToolPages(title, previous), title);
    }
  }
});

test('finds localized CSV to PDF queries in the existing table viewer', async () => {
  const queries = [
    ['en', 'CSV to PDF'],
    ['fr', 'convertir un fichier CSV en PDF'],
    ['ja', 'CSVをPDFに変換'],
    ['pt-br', 'converter CSV em PDF'],
    ['pl', 'CSV do PDF'],
    ['pl', 'konwersja CSV do PDF'],
    ['zh', 'CSV 转 PDF'],
    ['zh', 'CSV转PDF'],
    ['zh-hant', 'CSV 轉 PDF'],
    ['zh-hant', 'CSV轉PDF'],
  ];
  assert.equal(toolPages['csv-viewer'].input, 'csv');
  assert.ok(toolPages['csv-viewer'].exportFormats.includes('PDF'));
  for (const [id, query] of queries) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    const [first, ...neighbors] = searchPublicToolPages(query, copy).results;
    assert.equal(first?.id, 'csv-viewer', id + ' ' + query);
    assert.deepEqual(neighbors, [], id + ' ' + query);
    const suffix = id === 'zh' ? '' : '-' + id;
    assert.equal(canonicalToolHref(first.id, id), './csv-viewer' + suffix + '.html');
  }
});

test('finds semicolon-delimited CSV viewing from German search', async () => {
  const viewer = 'csv-viewer';
  const query = 'CSV mit Semikolon öffnen';
  const copy = await copyFor(webLocales.find((locale) => locale.id === 'de'));
  assert.equal(toolPages[viewer].input, 'csv');
  assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [viewer]);
  assert.equal(canonicalToolHref(viewer, 'de'), './csv-viewer-de.html');

  const previous = { ...copy, searchTerms: { ...copy.searchTerms, [viewer]: copy.searchTerms[viewer].filter((term) => term !== query) } };
  for (const [control, destination] of [
    [copy.tools[viewer][0], viewer],
    ['CSV in Excel umwandeln', 'csv-to-excel'],
    ['Excel-Arbeitsblatt als CSV speichern', 'excel-to-csv'],
  ]) {
    const ranked = searchPublicToolPages(control, copy);
    assert.equal(ranked.results[0]?.id, destination, control);
    assert.deepEqual(ranked, searchPublicToolPages(control, previous), control);
  }
});

test('finds Spanish semicolon CSV conversion in the existing Excel guide', async () => {
  const guide = 'csv-to-excel';
  const phrases = ['convertir un CSV separado por punto y coma a Excel', 'convertir CSV con separador de punto y coma a XLSX'];
  const copy = await copyFor(webLocales.find(({ id }) => id === 'es-es'));
  assert.equal(toolPages[guide].action, 'workbook-export-xlsx');
  assert.equal(canonicalToolHref(guide, 'es-es'), './csv-to-excel-es-es.html');
  for (const phrase of phrases) assert.deepEqual(searchPublicToolPages(phrase, copy).results.map(({ id }) => id), [guide]);
  const previous = { ...copy, searchTerms: { ...copy.searchTerms,
    [guide]: copy.searchTerms[guide].filter((phrase) => !phrases.includes(phrase)) } };
  for (const name of [copy.tools[guide][0], copy.tools['csv-viewer'][0], copy.tools['excel-to-csv'][0], 'abrir un CSV separado por punto y coma']) {
    assert.deepEqual(searchPublicToolPages(name, copy), searchPublicToolPages(name, previous), name);
  }
});

test('finds French DXF to SVG conversion in the existing Diagram Studio guide', async () => {
  const guide = 'diagram-editor';
  const copy = await copyFor(webLocales.find(({ id }) => id === 'fr'));
  assert.equal(toolPages[guide].input, 'diagram');
  assert.equal(canonicalToolHref(guide, 'fr'), './diagram-editor-fr.html');
  for (const query of ['Convertir un fichier DXF en SVG', 'Convertir DXF en SVG', 'Conversion DXF en SVG']) {
    assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [guide]);
  }
  assert.equal(copy.messages['Open DXF drawing'], 'Ouvrir un dessin DXF');
  assert.equal(copy.messages['Open as new drawing'], 'Ouvrir dans un nouveau dessin');
  const previous = { ...copy, searchTerms: { ...copy.searchTerms, [guide]: [] } };
  for (const query of [copy.tools[guide][0], 'Convertir un fichier SVG en DXF', 'Convertir DXF en PNG', 'Convertir un PDF en PNG']) {
    assert.deepEqual(searchPublicToolPages(query, copy), searchPublicToolPages(query, previous), query);
  }
});

test('finds Arabic filtered CSV export from the public directory', async () => {
  const viewer = 'csv-viewer';
  const query = 'تصفية ملف CSV وتصدير النتائج';
  const copy = await copyFor(webLocales.find(({ id }) => id === 'ar'));
  assert.equal(toolPages[viewer].input, 'csv');
  assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [viewer]);
  assert.equal(canonicalToolHref(viewer, 'ar'), './csv-viewer-ar.html');

  const previous = { ...copy, searchTerms: { ...copy.searchTerms, [viewer]: copy.searchTerms[viewer].filter((term) => term !== query) } };
  for (const [control, destination] of [
    [copy.tools[viewer][0], viewer],
    ['تحويل CSV إلى Excel', 'csv-to-excel'],
    ['تحويل Excel إلى CSV', 'excel-to-csv'],
    ['CSV → XLSX', 'csv-to-excel'],
    [copy.tools['jsonl-viewer'][0], 'jsonl-viewer'],
    ['حذف صفوف CSV', undefined],
    ['تصدير CSV إلى PDF', undefined],
  ]) {
    const result = searchPublicToolPages(control, copy);
    assert.equal(result.results[0]?.id, destination, control);
    assert.deepEqual(result, searchPublicToolPages(control, previous), control);
  }
});

test('finds Japanese CSV to tab-separated TSV in the existing table viewer', async () => {
  const viewer = 'csv-viewer', query = 'CSVをタブ区切りに変換';
  const copy = await copyFor(webLocales.find(({ id }) => id === 'ja'));
  assert.equal(toolPages[viewer].input, 'csv');
  assert.ok(toolPages[viewer].exportFormats.includes('TSV'));
  assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [viewer]);
  assert.equal(canonicalToolHref(viewer, 'ja'), './csv-viewer-ja.html');

  const previous = { ...copy, searchTerms: { ...copy.searchTerms,
    [viewer]: copy.searchTerms[viewer].filter((term) => term !== query) } };
  assert.deepEqual(searchPublicToolPages(query, previous).results, []);
  for (const [control, task] of [
    ['CSV を Excel に変換', 'csv-to-excel'],
    ['Excel を CSV に変換', 'excel-to-csv'],
    ['TSVをExcelに変換', 'csv-to-excel'],
    ['JSONLを絞り込んでCSVに出力', 'jsonl-viewer'],
    ['CSVをPDFに変換', viewer],
    ['TSVをCSVに変換', undefined],
  ]) {
    const current = searchPublicToolPages(control, copy);
    assert.equal(current.results[0]?.id, task, control);
    assert.deepEqual(current, searchPublicToolPages(control, previous), control);
  }
});

test('finds the existing TSV to JSON workflow in Italian', async () => {
  const viewer = 'csv-viewer';
  const query = 'convertire TSV in JSON';
  const copy = await copyFor(webLocales.find(({ id }) => id === 'it'));
  assert.equal(toolPages[viewer].input, 'csv');
  assert.ok(toolPages[viewer].exportFormats.includes('JSON'));
  assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [viewer]);
  assert.equal(canonicalToolHref(viewer, 'it'), './csv-viewer-it.html');

  const previous = { ...copy, searchTerms: { ...copy.searchTerms,
    [viewer]: copy.searchTerms[viewer].filter((term) => term !== query) } };
  for (const [control, destination] of [
    [copy.tools[viewer][0], viewer],
    ['convertire CSV in Excel', 'csv-to-excel'],
    ['convertire Excel in CSV', 'excel-to-csv'],
    ['CSV → XLSX', 'csv-to-excel'],
    ['confrontare due file JSON', 'json-diff'],
    [copy.tools['jsonl-viewer'][0], 'jsonl-viewer'],
    ['convertire JSON in TSV', undefined],
    ['convertire TSV in XLSX', 'csv-to-excel'],
  ]) {
    const result = searchPublicToolPages(control, copy);
    assert.equal(result.results[0]?.id, destination, control);
    assert.deepEqual(result, searchPublicToolPages(control, previous), control);
  }
});

test('finds localized JSON and JSONL conversion in the requested direction', async () => {
  const fromJson = 'json-viewer';
  const fromLines = 'jsonl-viewer';
  assert.equal(toolPages[fromJson].input, 'json');
  assert.ok(toolPages[fromJson].exportFormats.includes('JSONL'));
  assert.equal(toolPages[fromLines].input, 'lines');
  assert.ok(toolPages[fromLines].exportFormats.includes('JSON'));
  for (const [id, forward, reverse] of [
    ['en', 'JSON to JSONL', 'JSONL to JSON'],
    ['fr', 'JSON en JSONL', 'JSONL en JSON'],
    ['es-es', 'JSON a JSONL', 'JSONL a JSON'],
  ]) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    const [first, second] = searchPublicToolPages(forward, copy).results;
    assert.equal(first?.id, fromJson, forward);
    assert.equal(second?.id, fromLines, forward);
    assert.equal(canonicalToolHref(first.id, id), './json-viewer-' + id + '.html');
    assert.equal(searchPublicToolPages(reverse, copy).results[0]?.id, fromLines, reverse);
    const previous = { ...copy, searchTerms: { ...copy.searchTerms } };
    delete previous.searchTerms[fromJson];
    for (const control of [reverse, 'json viewer', 'jsonl viewer', copy.tools[fromJson][0], copy.tools[fromLines][0]]) {
      assert.deepEqual(searchPublicToolPages(control, copy), searchPublicToolPages(control, previous), id + ' ' + control);
    }
  }
  assert.equal(baseToolCopy('zh').searchTerms[fromJson], undefined);

  const korean = await copyFor(webLocales.find((locale) => locale.id === 'ko'));
  const query = 'NDJSON을 JSON 배열로 변환';
  const matches = searchPublicToolPages(query, korean).results;
  assert.deepEqual(matches.map(({ id }) => id), [fromLines]);
  assert.equal(canonicalToolHref(fromLines, 'ko'), './jsonl-viewer-ko.html');
  const before = { ...korean, searchTerms: { ...korean.searchTerms,
    [fromLines]: korean.searchTerms[fromLines].filter((term) => term !== query) } };
  for (const control of ['NDJSON', 'NDJSON to JSON', 'JSONL 파일을 엑셀로 변환', 'JSON 배열을 NDJSON으로 변환']) {
    assert.deepEqual(searchPublicToolPages(control, korean), searchPublicToolPages(control, before), control);
  }
});

test('finds Japanese top-level bookmark splitting from the public directory', async () => {
  const guide = 'split-pdf';
  const query = 'PDFを最上位のしおりで分割';
  const copy = await copyFor(webLocales.find(({ id }) => id === 'ja'));
  assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [guide]);
  assert.equal(canonicalToolHref(guide, 'ja'), './split-pdf-ja.html');
  assert.equal(toolPages[guide].action, 'split-pages');

  const previous = { ...copy, searchTerms: { ...copy.searchTerms,
    [guide]: copy.searchTerms[guide].filter((term) => term !== query) } };
  for (const [control, destination] of [
    ['PDFをページ数で分割', guide],
    ['PDF から特定のページを抽出', 'extract-pdf-pages'],
    ['PDF の指定ページを削除して保存', 'delete-pdf-pages'],
    ['小冊子印刷用にPDFのページを並べ替える', 'create-pdf-booklet'],
    ['PDFをJPGに変換', 'pdf-to-jpg'],
  ]) {
    const result = searchPublicToolPages(control, copy);
    assert.equal(result.results[0]?.id, destination, control);
    assert.deepEqual(result, searchPublicToolPages(control, previous), control);
  }
});

test('uses localized page extraction phrases without changing title, slug or partial matches', async () => {
  const extraction = 'extract-pdf-pages';
  const actions = ['extract-pages', 'split-pages', 'organize-pages', 'image-export', 'attachments'].map((id) => ({ id }));
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const translate = (zh, en) => copy.messages[en] ?? (locale.base === 'zh' ? zh : en);
    const exact = { 'extract-pages': copy.searchTerms[extraction] };
    for (const term of copy.searchTerms[extraction]) {
      const result = searchPublicToolPages(term, copy).results[0];
      assert.equal(result?.id, extraction, locale.id + ' ' + term);
      assert.equal(result.name, copy.tools[extraction][0], locale.id + ' ' + term);
      assert.equal(findPdfTools(actions, term, undefined, translate, exact)[0]?.id, 'extract-pages', locale.id + ' ' + term);
    }
    const withoutTerms = { ...copy, searchTerms: {} };
    const controls = new Set(['', '…', 'pdf', 'extrac', 'split pd', 'merge PDF',
      ...Object.entries(copy.tools).flatMap(([id, [title]]) => [id, title])]);
    for (const input of controls) {
      assert.deepEqual(searchPublicToolPages(input, copy), searchPublicToolPages(input, withoutTerms), locale.id + ' ' + input);
    }
    assert.equal(searchPublicToolPages(copy.tools['split-pdf'][0], copy).results[0].id, 'split-pdf');
    for (const input of ['split by bookmarks', 'delete selected pages', ...copy.searchTerms[extraction].map((term) => term + ' extra words')]) {
      assert.deepEqual(findPdfTools(actions, input, undefined, translate, exact), findPdfTools(actions, input, undefined, translate), locale.id + ' ' + input);
    }
  }
  assert.equal(searchPublicToolPages('  SAVE—SELECTED PAGES!  ', baseToolCopy('en')).results[0].id, extraction);
});

test('separates adding a password from authorized removal in every language', async () => {
  const protection = 'unlock-pdf';
  assert.equal(toolPages[protection].action, 'remove-protection');
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const { [protection]: removalTerms, ...previousTerms } = copy.searchTerms;
    assert.ok(removalTerms.length >= 2, locale.id);
    for (const term of removalTerms) {
      const match = searchPublicToolPages(term, copy).results[0];
      assert.equal(match?.id, protection, locale.id + ' ' + term);
      assert.equal(match.name, copy.tools[protection][0]);
    }
    const withoutRemoval = { ...copy, searchTerms: previousTerms };
    const controls = new Set(['pdf', 'prot', 'encrypt PDF', 'without password', ...Object.values(previousTerms).flat(),
      ...Object.entries(copy.tools).flatMap(([id, [title]]) => [id, title])]);
    for (const input of controls) {
      assert.deepEqual(searchPublicToolPages(input, copy), searchPublicToolPages(input, withoutRemoval), locale.id + ' ' + input);
    }
    const label = (en, zh) => copy.messages[en] ?? (locale.id === 'zh' ? zh : en);
    const opening = copy.tools['protect-pdf'][3];
    const remove = copy.tools[protection][3];
    for (const term of copy.searchTerms['protect-pdf']) {
      assert.equal(searchPublicToolPages(term, copy).results[0]?.id, 'protect-pdf', locale.id + ' ' + term);
    }
    assert.ok(opening.includes(label('Require a password to open the PDF', '打开 PDF 时要求密码')), locale.id);
    for (const [en, zh] of [['Remove protection', '移除保护'], ['Current permissions password', '当前管理密码'],
      ['Prepare unlocked copy', '生成无保护副本'], ['Download PDF copy', '下载 PDF 副本']]) {
      assert.ok(remove.includes(label(en, zh)), locale.id + ' ' + en);
      if (locale.id !== locale.base) assert.notEqual(copy.messages[en], undefined, locale.id + ' ' + en);
    }
  }
});

test('finds the Brazilian Portuguese query for adding a PDF opening password', async () => {
  const copy = await copyFor(webLocales.find(({ id }) => id === 'pt-br'));
  const task = 'protect-pdf', query = 'colocar senha no PDF';
  assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [task]);
  assert.equal(canonicalToolHref(task, 'pt-br'), './protect-pdf-pt-br.html');
  assert.equal(toolPages[task].action, 'protection');
  const prior = { ...copy, searchTerms: { ...copy.searchTerms,
    [task]: copy.searchTerms[task].filter((term) => term !== query) } };
  assert.equal(searchPublicToolPages(query, prior).results[0]?.id, task);
  for (const input of ['Proteger PDF com senha', 'remover senha de PDF', 'desbloquear PDF', copy.tools['sign-pdf'][0]]) {
    assert.deepEqual(searchPublicToolPages(input, copy), searchPublicToolPages(input, prior), input);
  }
});

test('finds the localized PDF opening settings without redirecting adjacent tasks', async () => {
  const task = 'pdf-opening-view';
  assert.equal(toolPages[task].action, 'opening-view');
  assert.equal(toolPages[task].input, 'pdf');
  assert.deepEqual(toolPages[task].related, ['pdf-viewer', 'organize-pdf', 'pdf-document-title', 'pdf-page-labels']);
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const { [task]: preferences, ...previousTerms } = copy.searchTerms;
    assert.ok(preferences.length, locale.id);
    if (locale.id === 'nl') {
      const query = 'PDF op een bepaalde pagina laten openen';
      assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [task]);
      assert.equal(canonicalToolHref(task, locale.id), './pdf-opening-view-nl.html');
      const withoutNamedPage = { ...copy, searchTerms: { ...previousTerms,
        [task]: preferences.filter((term) => term !== query) } };
      assert.deepEqual(searchPublicToolPages(query, withoutNamedPage).results, []);
    }
    for (const phrase of preferences) {
      assert.equal(searchPublicToolPages(phrase, copy).results[0]?.id, task, locale.id + ' ' + phrase);
    }
    for (const [id, [title]] of Object.entries(copy.tools)) {
      assert.equal(searchPublicToolPages(title, copy).results[0]?.id, id, locale.id + ' ' + title);
    }
    for (const [id, aliases] of Object.entries(previousTerms)) {
      for (const phrase of aliases) assert.equal(searchPublicToolPages(phrase, copy).results[0]?.id, id, locale.id + ' ' + phrase);
    }
    const label = (en, zh) => copy.messages[en] ?? (locale.id === 'zh' ? zh : en);
    const [, , page, settings] = copy.tools[task];
    assert.ok(page.includes(label('Opening view', '打开视图')), locale.id);
    assert.ok(page.includes(label('Starting page', '起始页')), locale.id);
    for (const [en, zh] of [['Opening magnification', '打开时的缩放'], ['Page layout', '页面排列'],
      ['Review corrected copy', '核对修改后的副本'], ['Download corrected copy', '下载修改后的副本']]) {
      assert.ok(settings.includes(label(en, zh)), locale.id + ' ' + en);
    }
  }
});

test('finds the embedded PDF title while preserving neighboring tasks', async () => {
  const task = 'pdf-document-title';
  assert.equal(toolPages[task].input, 'pdf');
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'document-properties'), [task]);
  assert.deepEqual(toolPages[task].related, ['pdf-viewer', 'pdf-opening-view', 'remove-pdf-metadata']);
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const { [task]: phrases, ...previousTerms } = copy.searchTerms;
    const { [task]: [, , enter, settings], ...previousTools } = copy.tools;
    assert.ok(phrases.length > 0, locale.id);
    const previous = { ...copy, searchTerms: previousTerms };
    for (const phrase of phrases) {
      assert.equal(searchPublicToolPages(phrase, copy).results[0]?.id, task, locale.id + ' ' + phrase);
    }
    for (const input of new Set([...Object.values(previousTerms).flat(),
      ...Object.entries(previousTools).flatMap(([id, [title]]) => [id, title]),
      'rename PDF file', 'pdf initial view', 'remove PDF metadata', 'edit PDF author and keywords', 'edit existing PDF text'])) {
      const ranked = searchPublicToolPages(input, copy);
      assert.deepEqual(ranked, searchPublicToolPages(input, previous), locale.id + ' ' + input);
      assert.ok(ranked.results.every(({ id }) => id !== task), locale.id + ' ' + input);
    }
    const label = (en, zh) => copy.messages[en] ?? (locale.id === 'zh' ? zh : en);
    assert.ok(enter.includes(label('Title and language', '标题和语言')), locale.id);
    assert.ok(enter.includes(label('Document title', '文档标题')), locale.id);
    for (const [en, zh] of [['Display the document title in PDF readers', '阅读器显示文档标题'],
      ['Review corrected copy', '核对修改后的副本'], ['Download corrected copy', '下载修改后的副本']]) {
      assert.ok(settings.includes(label(en, zh)), locale.id + ' ' + en);
      if (locale.id !== locale.base) assert.ok(copy.messages[en], locale.id + ' ' + en);
    }
  }
});

test('finds the native PDF page-label task without diverting printed numbering or page actions', async () => {
  const task = 'pdf-page-labels';
  assert.equal(toolPages[task].input, 'pdf');
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'page-labels'), [task]);
  assert.deepEqual(toolPages[task].related, ['pdf-viewer', 'pdf-opening-view', 'organize-pdf', 'add-page-numbers-to-pdf']);
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const { [task]: phrases, ...existingTerms } = copy.searchTerms;
    const { [task]: [, , range, stage], ...existingTools } = copy.tools;
    const withoutPhrases = { ...copy, searchTerms: existingTerms };
    assert.ok(phrases.length >= 2 && phrases.length <= 3, locale.id);
    for (const phrase of phrases) {
      assert.equal(searchPublicToolPages(phrase, copy).results[0]?.id, task, locale.id + ' ' + phrase);
    }
    for (const query of new Set([...Object.values(existingTerms).flat(),
      ...Object.entries(existingTools).flatMap(([id, [title]]) => [id, title]),
      'add page numbers', 'page header and footer', 'set PDF opening page', 'reorder PDF pages', 'add Bates numbers'])) {
      const found = searchPublicToolPages(query, copy);
      assert.deepEqual(found, searchPublicToolPages(query, withoutPhrases), locale.id + ' ' + query);
      assert.ok(found.results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
    const key = (en, zh) => copy.messages[en] ?? (locale.id === 'zh' ? zh : en);
    for (const [en, zh] of [['Reader page labels', '阅读器页码标签'],
      ['First physical page', '实际起始页'], ['Last physical page', '实际结束页']]) {
      assert.ok(range.includes(key(en, zh)), locale.id + ' ' + en);
      if (locale.id !== locale.base) assert.ok(copy.messages[en], locale.id + ' ' + en);
    }
    for (const [en, zh] of [['Label style', '页标样式'], ['Stage range', '暂存此范围'], ['Download labelled PDF copy', '下载 PDF 副本']]) {
      assert.ok(stage.includes(key(en, zh)), locale.id + ' ' + en);
      if (locale.id !== locale.base) assert.ok(copy.messages[en], locale.id + ' ' + en);
    }
  }
});

test('finds printed page numbers while preserving reader labels and other page searches', async () => {
  const task = 'add-page-numbers-to-pdf';
  const marketQueries = {
    de: "Seitenzahlen in PDF einfügen",
    fr: "numéroter les pages d’un PDF",
    ja: "PDFにページ番号を挿入",
    'pt-br': "numerar páginas de um PDF",
    'es-es': "numerar un PDF desde la tercera página",
  };
  const actions = ['running-labels', 'page-labels', 'batch-numbering', 'watermark', 'organize-pages'].map((id) => ({ id }));
  assert.equal(toolPages[task].input, 'pdf');
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'running-labels'), [task]);
  assert.deepEqual(toolPages[task].related, ['pdf-editor', 'pdf-page-labels', 'pdf-bates-numbering']);
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const { [task]: terms, ...priorTerms } = copy.searchTerms;
    const { [task]: [, , choose, print], ...priorTools } = copy.tools;
    const marketQuery = marketQueries[locale.id];
    assert.ok(terms.length >= 2 && terms.length <= (marketQuery ? 4 : 3), locale.id);
    if (marketQuery) assert.ok(terms.includes(marketQuery), locale.id + ' ' + marketQuery);
    const translate = (zh, en) => copy.messages[en] ?? (locale.id === 'zh' ? zh : en);
    for (const q of terms) {
      assert.equal(searchPublicToolPages(q, copy).results[0]?.id, task, locale.id + ' ' + q);
      assert.equal(findPdfTools(actions, q, undefined, translate, { 'running-labels': terms })[0]?.id,
        'running-labels', locale.id + ' ' + q);
    }
    const previous = { ...copy, searchTerms: priorTerms };
    for (const q of new Set([...Object.values(priorTerms).flat(),
      ...Object.entries(priorTools).flatMap(([id, [title]]) => [id, title]),
      'change PDF page labels', 'set PDF opening page', 'reorder PDF pages', 'Bates numbering multiple PDFs'])) {
      const found = searchPublicToolPages(q, copy);
      assert.deepEqual(found, searchPublicToolPages(q, previous), locale.id + ' ' + q);
      assert.ok(found.results.every(({ id }) => id !== task), locale.id + ' ' + q);
    }
    for (const q of copy.searchTerms['pdf-page-labels']) {
      assert.equal(searchPublicToolPages(q, copy).results[0]?.id, 'pdf-page-labels', locale.id + ' ' + q);
    }
    const check = (step, en, zh) => {
      const label = copy.messages[en] ?? (locale.id === 'zh' ? zh : en);
      assert.ok(step.includes(label), locale.id + ' ' + en);
      if (locale.id !== locale.base) assert.ok(copy.messages[en], locale.id + ' ' + en);
    };
    check(choose, 'Headers, footers and page numbers', '页眉、页脚与页码');
    check(choose, 'Skip cover', '跳过封面');
    for (const [en, zh] of [['Footer text', '页脚文字'], ['Page number', '页码'], ['Starting number', '起始数字'],
      ['Preview changes', '预览修改'], ['Download PDF copy', '下载 PDF 副本']]) check(print, en, zh);
  }
});

test('finds Bates numbering across files without rerouting single-PDF and batch-compression tasks', async () => {
  const task = 'pdf-bates-numbering';
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].input === 'batch-numbering'), [task]);
  assert.equal(toolPages[task].action, undefined);
  assert.deepEqual(toolPages[task].related, ['add-page-numbers-to-pdf', 'pdf-page-labels']);
  assert.equal(toolPages['add-page-numbers-to-pdf'].action, 'running-labels');
  assert.equal(toolPages['pdf-page-labels'].action, 'page-labels');
  assert.equal(toolPages['batch-compress-pdf'].input, 'batch-compress');
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const { [task]: queries, ...searchTerms } = copy.searchTerms;
    const { [task]: [, , choose, number], ...tools } = copy.tools;
    const previous = { ...copy, searchTerms };
    assert.ok(queries.length >= 2 && queries.length <= 3, locale.id);
    for (const query of queries) {
      const ranked = searchPublicToolPages(query, copy);
      assert.equal(ranked.results[0]?.id, task, locale.id + ' ' + query);
      assert.ok(searchPublicToolPages(query, previous).results.every(({ id }) => id === task), locale.id + ' ' + query);
    }
    for (const query of new Set([...Object.values(searchTerms).flat(),
      ...Object.entries(tools).flatMap(([id, [title]]) => [id, title]),
      'add PDF footer page numbers', 'add page numbers', 'change PDF page labels', 'set PDF opening page',
      'reorder PDF pages', 'batch compress PDF', 'add numbers to PDF'])) {
      const ranked = searchPublicToolPages(query, copy);
      assert.deepEqual(ranked, searchPublicToolPages(query, previous), locale.id + ' ' + query);
      assert.ok(ranked.results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
    const checkLabel = (step, en, zh) => {
      const label = copy.messages[en] ?? (locale.id === 'zh' ? zh : en);
      assert.ok(step.includes(label), locale.id + ' ' + en);
      if (locale.id !== locale.base) assert.ok(copy.messages[en], locale.id + ' ' + en);
    };
    checkLabel(choose, 'File order', '文件顺序');
    for (const [en, zh] of [['Prefix', '前缀'], ['Starting number', '起始数字'],
      ['Prepare and preview', '生成并预览'], ['Download ZIP', '下载 PDF 整包']]) checkLabel(number, en, zh);
  }
});

test('finds common localized PDF editor queries and preserves existing task rankings', async () => {
  const task = 'pdf-editor';
  assert.equal(toolPages[task].action, 'edit');
  assert.equal(toolPages[task].input, 'pdf');
  const neighbors = ['edit-pdf-text', 'batch-replace-pdf-text', 'redact-pdf', 'fill-pdf', 'pdf-bates-numbering'];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const { [task]: queries, ...searchTerms } = copy.searchTerms;
    const previous = { ...copy, searchTerms };
    assert.ok(queries?.length, locale.id);
    for (const query of queries) {
      assert.ok(searchPublicToolPages(query, previous).results.every(({ id }) => id === task), locale.id + ' ' + query);
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const query of new Set([...Object.values(searchTerms).flat(),
      ...Object.entries(copy.tools).flatMap(([id, [title]]) => [id, title]),
      'edit PDF online', 'free PDF editor', 'edit existing PDF text', 'annotate PDF', 'PDF annotation',
      'redact PDF', 'fill PDF form', 'add page numbers', 'Bates numbering multiple PDFs'])) {
      assert.deepEqual(searchPublicToolPages(query, copy), searchPublicToolPages(query, previous), locale.id + ' ' + query);
    }
    for (const id of neighbors) {
      const [title] = copy.tools[id];
      assert.equal(searchPublicToolPages(title, copy).results[0]?.id, id, locale.id + ' ' + title);
    }
  }
});

test('finds localized PDF size reduction and one-output merging on the existing tools', async () => {
  const compress = 'compress-pdf', merge = 'merge-pdf', batch = 'batch-compress-pdf';
  assert.equal(toolPages[compress].input, 'pdf');
  assert.equal(toolPages[compress].action, 'compress');
  assert.equal(toolPages[merge].input, 'merge');
  assert.equal(toolPages[batch].input, 'batch-compress');
  const formerlyBatch = new Map([['ar', 'ضغط ملف PDF'], ['nl', 'PDF comprimeren'], ['pt-br', 'compactar PDF'], ['ja', 'PDF 圧縮 オンライン']]);
  const mergeByGrammar = new Set([
    'combine PDFs into one file', 'unire più PDF in un unico file', 'unire PDF gratis',
    'รวม PDF หลายไฟล์เป็นไฟล์เดียว', 'połącz kilka PDF w jeden plik', 'łączenie PDF za darmo',
  ]);
  const singleByGrammar = new Set([
    'réduire la taille d’un PDF', 'reducir el tamaño de un PDF', 'PDF-Dateigröße reduzieren', 'PDF kostenlos verkleinern',
    'reduzir o tamanho de um ficheiro PDF', 'reduzir tamanho do PDF', 'comprimir PDF gratuitamente',
    'compactar PDF', 'reduzir tamanho do arquivo PDF', 'diminuir tamanho do PDF', 'giảm dung lượng tệp PDF',
    'reduce PDF file size', 'reduce PDF file size online free',
    'make my PDF smaller', 'shrink a PDF for email', 'PDF too big to email', 'reduce size of scanned PDF',
    'PDF 容量を減らす', 'PDFを圧縮', 'PDFを軽くする', 'PDFの容量を減らす', 'PDF 容量 小さくする', 'PDF 圧縮方法',
    'PDF 圧縮 オンライン', 'PDF オンライン圧縮', 'PDF ファイル 圧縮', 'PDF オンライン 圧縮ツール',
    'PDF オンライン 圧縮 無料', 'PDF 圧縮ツール', 'PDF 圧縮 オンライン無料',
  ]);
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const { [compress]: singleQueries, [merge]: mergeQueries, ...searchTerms } = copy.searchTerms;
    const previous = { ...copy, searchTerms };
    assert.ok(singleQueries?.length >= 1, locale.id);
    assert.ok(mergeQueries?.length >= 1, locale.id);
    if (formerlyBatch.has(locale.id)) assert.ok(singleQueries.includes(formerlyBatch.get(locale.id)), locale.id);
    if (locale.id === 'ja') {
      for (const query of ['画質を落とさずにPDFを圧縮', '画像の解像度を変えずにPDFを圧縮']) {
        assert.ok(singleQueries.includes(query), query);
      }
      assert.equal(copy.messages['Preserve images'], '画像を保持');
      assert.ok(copy.tools[compress][2].includes('「画像を保持」'));
      assert.ok(searchPublicToolPages('PDF/A-1', copy).results.every(({ id }) => id !== compress));
    }
    for (const [task, queries] of [[compress, singleQueries], [merge, mergeQueries]]) {
      for (const query of queries) {
        const before = searchPublicToolPages(query, previous).results;
        if (singleByGrammar.has(query)) assert.equal(before[0]?.id, compress, query);
        else if (mergeByGrammar.has(query)) assert.deepEqual(before.map(({ id }) => id), [merge], query);
        else if (query === formerlyBatch.get(locale.id)) assert.ok([task, batch].includes(before[0]?.id), locale.id + ' ' + query);
        else if (before.length) assert.equal(before[0].id, task, locale.id + ' ' + query);
        assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
      }
    }
    for (const query of new Set([...Object.values(searchTerms).flat(),
      ...Object.entries(copy.tools).flatMap(([id, [title]]) => [id, title]),
      'compress multiple PDFs', 'batch compress PDFs to ZIP', 'merge PDF and images into one PDF',
      'compress PDF to a target size', 'extract selected PDF pages', 'split a PDF'])) {
      assert.deepEqual(searchPublicToolPages(query, copy), searchPublicToolPages(query, previous), locale.id + ' ' + query);
    }
  }
});

test('carries only a requested decimal file-size ceiling to single-PDF compression', () => {
  const copy = baseToolCopy('en');
  for (const [phrase, fragment] of [
    ['compress pdf to 500kb', '#max=500KB'], ['reduce PDF to under 1.5 MB', '#max=1.5MB'],
    ['shrink my pdf below 1,500 KB', '#max=1500KB'], ['compress PDF to 1\u202f500\u00a0KB', '#max=1500KB'],
    ['compress PDF to .5 MB', '#max=0.5MB'], ['PDFを５００KB以下に圧縮', '#max=500KB'],
    ['стиснути PDF до 1,5 МБ', '#max=1.5MB'], ['PDF 压缩到 500 KB', '#max=500KB'],
    ['compress pdf to 1 B', '#max=1B'], ['compress pdf to 0.001 KB', '#max=0.001KB'],
  ]) {
    const result = searchPublicToolPages(phrase, copy);
    assert.equal(result.results[0]?.id, 'compress-pdf', phrase);
    assert.equal(result.fragment, fragment, phrase);
  }
  for (const value of ['-5KB', '0B', '2.5B', '1.0001MB', '1,2 KB', '2500000000000 MB']) {
    const result = searchPublicToolPages('compress PDF to ' + value, copy);
    assert.equal(result.unsupported, 'invalid-size', value);
    assert.equal(result.results.length, 0);
    assert.equal(result.fragment, undefined);
  }
  for (const phrase of ['batch compress PDFs under 500 KB each', 'compress PDF guaranteed under 100 KB',
    'compress PDF to 3 GB', 'compress PDF to 500KB and email it', 'compress PDF to 500KB or 1MB']) {
    const result = searchPublicToolPages(phrase, copy);
    assert.equal(result.fragment, undefined, phrase);
    assert.notEqual(result.results[0]?.id, 'compress-pdf', phrase);
  }
  assert.equal(searchPublicToolPages('compress PDF to a target size', copy).results[0]?.id, 'compress-pdf');
  assert.equal(searchPublicToolPages('shrink several PDFs at once', copy).results[0]?.id, 'batch-compress-pdf');
});

test('finds batch PDF compression and ZIP download without diverting nearby tasks', async () => {
  const task = 'batch-compress-pdf';
  const matchedByGrammar = new Set([
    'bulk PDF compressor', 'compress two PDFs separately', 'compresser plusieurs PDF à la fois',
    'comprimir varios PDF a la vez', 'comprimir muchos PDF juntos', 'mehrere PDFs gleichzeitig verkleinern',
    'comprimir vários ficheiros PDF de uma vez', 'compactar vários PDFs de uma vez', 'nén nhiều tệp PDF cùng lúc',
    'compress multiple PDFs', 'shrink several PDFs at once', 'reduce size of multiple PDF files', 'compress a batch of scanned PDFs',
    '複数のPDFをまとめて圧縮', 'PDF一括圧縮',
  ]);
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].input === 'batch-compress'), [task]);
  const existingMultiFile = new Map([
    ['th', 'บีบอัด PDF หลายไฟล์พร้อมกัน'], ['ur', 'کئی PDF ایک ساتھ کمپریس کریں'],
    ['ta', 'பல PDF கோப்புகளை ஒரே நேரத்தில் சுருக்க'],
  ]);
  const archiveOnly = new Map([
    ['zh', 'PDF 转 ZIP'], ['es-es', 'convertir PDF a ZIP'], ['nl', 'PDF’s naar ZIP'],
    ['pt-br', 'compactar arquivos em ZIP'], ['ar', 'تحويل PDF إلى ZIP'],
  ]);
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const { [task]: queries, ...searchTerms } = copy.searchTerms;
    const previous = { ...copy, searchTerms };
    const alreadyMatches = existingMultiFile.get(locale.id);
    const extras = { en: 6, ja: 1, uk: 2 }[locale.id] ?? 0;
    assert.equal(queries.length, (alreadyMatches ? 1 : 2) + extras, locale.id);
    assert.equal(queries.filter(query => query.includes('ZIP')).length, ['en', 'uk'].includes(locale.id) ? 2 : 1, locale.id);
    for (const query of queries) {
      const fallback = searchPublicToolPages(query, previous).results;
      if (matchedByGrammar.has(query)) assert.equal(fallback[0]?.id, task, query);
      else assert.deepEqual(fallback, [], locale.id + ' ' + query);
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    if (alreadyMatches) assert.equal(searchPublicToolPages(alreadyMatches, previous).results[0]?.id, task, locale.id);
    for (const query of new Set([...Object.values(searchTerms).flat(),
      ...Object.entries(copy.tools).flatMap(([id, [title]]) => [id, title]),
      'zip PDF files', 'PDF to ZIP', 'compress PDF to a target size', 'extract selected PDF pages',
      'split a PDF', 'split PDF by file size', 'merge PDF and images into one PDF', 'Bates numbering multiple PDFs',
      ...[alreadyMatches, archiveOnly.get(locale.id)].filter(Boolean)])) {
      assert.deepEqual(searchPublicToolPages(query, copy), searchPublicToolPages(query, previous), locale.id + ' ' + query);
    }
    const checkbox = copy.messages['Include kept originals in the ZIP'] ??
      (locale.id === 'zh' ? '在 ZIP 中包含保留的原件' : 'Include kept originals in the ZIP');
    assert.ok(copy.tools[task][3].includes(checkbox), locale.id);
  }
});

test('finds the localized form-field flattening task with its own reader action', async () => {
  const task = 'flatten-pdf-form-fields';
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'fixed-form'), [task]);
  assert.deepEqual([toolPages[task].group, toolPages[task].input], ['pdf', 'pdf']);
  assert.equal(toolPages['fill-pdf'].action, 'forms');
  assert.equal(toolPages['sign-pdf'].action, 'signature');
  assert.equal(toolPages['pdf-editor'].action, 'edit');
  assert.deepEqual(toolPages[task].related, ['fill-pdf', 'pdf-editor', 'pdf-viewer', 'flatten-pdf-annotations']);
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const queries = copy.searchTerms[task];
    assert.equal(queries.length, locale.id === 'fr' ? 3 : 2, locale.id);
    if (locale.id === 'fr') assert.ok(queries.includes('aplatir les champs de formulaire PDF'));
    for (const query of [copy.tools[task][0], ...queries]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighboring of ['fill-pdf', 'pdf-editor', 'sign-pdf', 'protect-pdf', 'pdf-viewer', 'pdf-page-labels']) {
      assert.equal(searchPublicToolPages(copy.tools[neighboring][0], copy).results[0]?.id, neighboring, locale.id + ' ' + neighboring);
    }
    const [,, settings, review] = copy.tools[task];
    assert.ok(settings.includes('AcroForm') && settings.includes('XFA'), locale.id);
    for (const [en, zh] of [['Prepare fixed copy', '生成固定副本'], ['Download fixed copy', '下载固定副本']]) {
      assert.ok(review.includes(copy.messages[en] ?? (locale.id === 'zh' ? zh : en)), locale.id + ' ' + en);
    }
  }
});

test('finds the native spreadsheet batch-fill task in every localized catalog', async () => {
  const task = 'fill-pdf-from-spreadsheet';
  const localControls = [
    'Choose PDF template', 'Choose worksheet file', 'Range (first row has column names)', 'Field mapping',
    'Review copies', 'Preview this PDF', 'Download PDF ZIP',
    'Could not read the worksheet. Check the file and selected range.',
  ];
  const placeholders = [
    'Match field {field}', 'Include row {row}', 'Row {row}', 'Fields for row {row}', '{count} to review',
    '{count} selected · {attention} need review', 'Generating {current} of {total}', 'Downloaded {count} PDFs.',
  ];
  const params = (text) => [...text.matchAll(/\{\w+\}/gu)].map(([key]) => key).sort();
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'batch-fill'), [task]);
  assert.deepEqual([toolPages[task].group, toolPages[task].input], ['pdf', 'pdf']);
  assert.ok(toolPages['fill-pdf'].related.includes(task));
  assert.equal(toolPages['fill-pdf'].action, 'forms');
  assert.equal(toolPages['flatten-pdf-form-fields'].action, 'fixed-form');
  assert.equal(toolPages['pdf-to-excel'].action, 'table-extract');
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [title, detail, intake, review] = copy.tools[task];
    assert.ok(intake.includes('AcroForm') && review.includes('ZIP') && review.includes('CSV'), locale.id);
    assert.ok(['XLSX', 'CSV', 'TSV'].every((format) => detail.includes(format)), locale.id);
    assert.ok(copy.searchTerms[task].length >= 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighboring of ['fill-pdf', 'flatten-pdf-form-fields', 'pdf-to-excel', 'excel-viewer', 'merge-pdf']) {
      assert.equal(searchPublicToolPages(copy.tools[neighboring][0], copy).results[0]?.id, neighboring, locale.id);
    }
    assert.equal(searchPublicToolPages('fill PDF form', copy).results[0]?.id, 'fill-pdf', locale.id);
    for (const query of ['fill PDF form', 'PDF to Excel', 'collect form responses']) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
    if (locale.id === locale.base) continue;
    for (const key of [...localControls, ...placeholders]) {
      const value = copy.messages[key];
      assert.ok(value && value !== key, locale.id + ' ' + key);
      assert.deepEqual(params(value), params(key), locale.id + ' ' + key);
    }
  }
});

test('finds localized PDF form response export without diverting table or batch fill', async () => {
  const task = 'pdf-form-responses-to-excel';
  const controls = [
    'Choose response files', 'No exportable fields', 'Opening password required', 'PDF restricts extraction',
    'Read responses', 'Preview workbook', 'Download Excel', 'Include a field status sheet',
    '{count} filled', '{count} values unavailable', 'Include {name}', 'Retry {name}', 'Move up {name}', 'Move down {name}',
    'Remove {name}', 'Export field {field}', 'Reading {current} of {total}', '{count} included · {attention} need attention',
  ];
  const placeholders = (text) => [...text.matchAll(/\{\w+\}/gu)].map(([key]) => key).sort();
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'form-responses'), [task]);
  assert.deepEqual([toolPages[task].group, toolPages[task].input], ['pdf', 'form-responses']);
  assert.equal(toolPages['fill-pdf'].action, 'forms');
  assert.equal(toolPages['pdf-to-excel'].action, 'table-extract');
  assert.equal(toolPages['fill-pdf-from-spreadsheet'].action, 'batch-fill');
  for (const parent of ['fill-pdf', 'pdf-to-excel']) assert.ok(toolPages[parent].related.includes(task), parent);
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const message = (en, zh) => copy.messages[en] ?? (locale.id === 'zh' ? zh : en);
    const [title, description, intake, review] = copy.tools[task];
    for (const format of ['XFDF', 'JSON', 'XLSX']) assert.ok(description.includes(format), locale.id);
    assert.ok(intake.includes('AcroForm') && intake.includes(message('Read responses', '读取响应')), locale.id);
    assert.ok(review.includes(message('Preview workbook', '预览工作簿')) && review.includes(message('Download Excel', '下载 Excel')), locale.id);
    assert.equal(copy.searchTerms[task].length, 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighboring of ['fill-pdf', 'pdf-to-excel', 'fill-pdf-from-spreadsheet', 'flatten-pdf-form-fields', 'merge-pdf']) {
      assert.equal(searchPublicToolPages(copy.tools[neighboring][0], copy).results[0]?.id, neighboring, locale.id);
    }
    for (const query of ['fill PDF form', 'PDF to Excel', 'merge PDF', 'fill PDF forms from Excel']) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
    const workbookName = message('PDF form responses.xlsx', 'PDF 表单响应.xlsx');
    assert.match(workbookName, /\.xlsx$/u, locale.id);
    const sheets = [message('Responses', '表单响应'), message('Field status', '字段状态')];
    assert.equal(new Set(sheets.map((name) => name.toLowerCase())).size, 2, locale.id);
    for (const sheet of sheets) {
      assert.ok(sheet.length > 0 && sheet.length <= 31, locale.id);
      assert.doesNotMatch(sheet, /[\\/*?:\[\]]|^'|'$/u, locale.id);
    }
    if (locale.id === locale.base) continue;
    for (const key of [...controls, 'Responses', 'Field status', 'PDF form responses.xlsx']) {
      assert.ok(copy.messages[key] && copy.messages[key] !== key, locale.id + ' ' + key);
      assert.deepEqual(placeholders(copy.messages[key]), placeholders(key), locale.id + ' ' + key);
    }
  }
});

test('finds localized embedded PDF attachment downloads without diverting pages, images or editing', async () => {
  const task = 'extract-pdf-attachments';
  const neighbors = ['pdf-viewer', 'extract-pdf-pages', 'pdf-to-png', 'pdf-to-jpg', 'split-pdf', 'pdf-editor'];
  const controls = ['Search names or descriptions', 'Attachment location', 'Download ZIP', 'Download file',
    'Pinned on page {page}', 'Packing {current} of {total}', 'Preparing ZIP…', 'Select {name}', 'Download {name}',
    '{count} selected', '{count} hidden by filters', 'Go to page {page}', 'First page · {count} pages',
    'Could not download the attachment.', 'Could not create the attachment ZIP.'];
  const placeholders = (text) => [...text.matchAll(/\{\w+\}/gu)].map(([key]) => key).sort();
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'attachments'), [task]);
  assert.deepEqual([toolPages[task].group, toolPages[task].input], ['pdf', 'pdf']);
  assert.ok(toolPages['pdf-viewer'].related.includes(task));
  const polish = await copyFor(webLocales.find(({ id }) => id === 'pl'));
  for (const query of ['Wyodrębnij załączniki z pliku PDF', 'Wyodrębnij załączniki z PDF',
    'Pobierz załączniki z pliku PDF', 'wyodrebnij załączniki z pliku .PDF!']) {
    assert.deepEqual(searchPublicToolPages(query, polish).results.map(({ id }) => id), [task], query);
  }
  for (const query of ['Dodaj załącznik do PDF', 'Dołącz plik do dokumentu .PDF!']) {
    assert.equal(searchPublicToolPages(query, polish).results[0]?.id, 'attach-files-to-pdf', query);
  }
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const message = (en, zh) => copy.messages[en] ?? (locale.id === 'zh' ? zh : en);
    const [title, description, open, download] = copy.tools[task];
    assert.ok(description.includes('PDF') && description.includes('ZIP'), locale.id);
    assert.ok(open.includes(message('PDF attachments', 'PDF 附件')), locale.id);
    assert.ok(download.includes(message('Download file', '下载文件')), locale.id);
    assert.ok(download.includes(message('Download ZIP', '下载 ZIP')), locale.id);
    assert.ok(copy.searchTerms[task].length >= 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighboring of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighboring][0], copy).results[0]?.id, neighboring, locale.id);
    }
    for (const query of ['extract PDF pages', 'extract images from PDF', 'add attachment to PDF', 'attach a file']) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
    if (locale.id === locale.base) continue;
    for (const key of controls) {
      assert.ok(copy.messages[key] && copy.messages[key] !== key, locale.id + ' ' + key);
      assert.deepEqual(placeholders(copy.messages[key]), placeholders(key), locale.id + ' ' + key);
    }
  }
});

test('finds localized PDF watermark authoring without diverting other page edits', async () => {
  const task = 'add-watermark-to-pdf';
  const qualified = new Map([
    ['pt-br', 'adicionar marca-d’água de texto em um PDF'],
    ['it', 'inserire una filigrana di testo in un file PDF'],
    ['nl', 'een tekstwatermerk aan een PDF toevoegen'],
    ['ar', 'إضافة شعار كعلامة مائية إلى ملف PDF'],
  ]);
  const actions = ['watermark', 'marks', 'image', 'page-images', 'running-labels', 'redaction', 'protection']
    .map((id) => ({ id }));
  const controls = ['Watermark settings', 'Page scope', 'Custom range', 'Page parity', 'Physical page numbers',
    'Over page content', 'Position on the page', 'Preview watermark', 'Download PDF', 'Use an image instead',
    'The local watermark font cannot draw one or more characters. Edit the text or use an image.',
    'Original page {page}', 'Watermark position, {x}% across and {y}% down',
    'Page {page} · Drag the pin or use the arrow keys', '{count} of {total} pages selected',
    'Pages changed: {count}', 'Pages with a watermark resized to fit: {count}'];
  const placeholders = (text) => Array.from(text.matchAll(/\{[a-z]+\}/gu), ([key]) => key).sort();
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'watermark'), [task]);
  assert.deepEqual([toolPages[task].group, toolPages[task].input], ['pdf', 'pdf']);
  assert.ok(toolPages['pdf-editor'].related.includes(task));
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const message = (en, zh) => copy.messages[en] ?? (locale.id === 'zh' ? zh : en);
    const [title, description, open, select] = copy.tools[task];
    assert.ok(description.includes('PDF'), locale.id);
    for (const text of ['128 MiB', 'XFA', message('Text', '文字'), message('Image', '图片')]) {
      assert.ok(open.includes(text), locale.id + ' ' + text);
    }
    for (const text of [message('Page scope', '页范围'), message('Preview watermark', '预览水印结果'), message('Download PDF', '下载 PDF')]) {
      assert.ok(select.includes(text), locale.id + ' ' + text);
    }
    const terms = copy.searchTerms[task];
    assert.ok(terms.length >= 2, locale.id);
    const exact = qualified.get(locale.id);
    if (exact) assert.deepEqual(searchPublicToolPages(exact, copy).results.map(({ id }) => id), [task], locale.id);
    for (const query of [title, ...terms]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    const t = (zh, en) => message(en, zh);
    const exactActionTerms = { watermark: terms };
    for (const query of terms) {
      assert.equal(findPdfTools(actions, query, 'edit', t, exactActionTerms)[0]?.id, 'watermark', locale.id + ' ' + query);
    }
    assert.equal(findPdfTools(actions, 'remove watermark', undefined, t, exactActionTerms)[0]?.id, 'marks', locale.id);
    for (const neighbor of ['pdf-editor', 'redact-pdf', 'add-page-numbers-to-pdf', 'pdf-page-labels', 'pdf-to-png']) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id);
    }
    for (const query of ['remove watermark from PDF', 'add a page stamp to PDF', 'redact sensitive text from PDF', 'insert an image into PDF']) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
    if (locale.id === locale.base) continue;
    const watermark = copy.messages.DRAFT;
    assert.ok(watermark?.trim() && watermark !== 'DRAFT', locale.id);
    assert.deepEqual(pdfFontPlan(watermark, { embedded: true }).missing, [], locale.id + ' ' + watermark);
    for (const key of controls) {
      assert.ok(copy.messages[key] && copy.messages[key] !== key, locale.id + ' ' + key);
      assert.deepEqual(placeholders(copy.messages[key]), placeholders(key), locale.id + ' ' + key);
    }
  }
});

test('finds saved page rotation and keeps the adjacent PDF tasks distinct', async () => {
  const task = 'rotate-pdf';
  const neighbors = ['organize-pdf', 'pdf-viewer', 'pdf-editor', 'extract-pdf-pages', 'crop-pdf',
    'split-pdf', 'add-page-numbers-to-pdf', 'pdf-page-labels', 'add-watermark-to-pdf'];
  assert.deepEqual([toolPages[task].group, toolPages[task].input, toolPages[task].action], ['pdf', 'pdf', 'rotate-pages']);
  assert.equal(toolPages['organize-pdf'].action, 'organize-pages');
  assert.ok(toolPages[task].related.includes('organize-pdf'));
  assert.ok(toolPages['organize-pdf'].related.includes(task));
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const label = (en, zh) => copy.messages[en] ?? (locale.id === 'zh' ? zh : en);
    const [title, description, choose, finish] = copy.tools[task];
    assert.ok(description.includes('90°'), locale.id);
    assert.ok(choose.includes('128 MiB') && choose.includes(label('Page overview', '页面总览')), locale.id);
    for (const control of [label('Rotate left', '左转'), label('Rotate right', '右转'),
      label('Done', '完成'), label('Download PDF', '下载 PDF')]) {
      assert.ok(finish.includes(control), locale.id + ' ' + control);
    }
    assert.equal(copy.searchTerms[task].length, 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    for (const query of ['rotate PDF view', 'reorder PDF pages', 'delete PDF pages', 'deskew scanned PDF']) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
    if (locale.id === locale.base) continue;
    for (const key of ['Rotate left', 'Rotate right', 'Undo page operation', 'Redo page operation', 'Select by page number', 'Select range']) {
      assert.ok(copy.messages[key] && copy.messages[key] !== key, locale.id + ' ' + key);
    }
    if (locale.id === 'de') {
      assert.deepEqual([copy.messages['Share PDF'], copy.messages['Share this PDF'], copy.messages['Split PDF']],
        ['PDF weitergeben', 'Diese PDF weitergeben', 'PDF teilen']);
    }
  }
});

test('finds physical PDF paper sizes and names the actual resize controls', async () => {
  const task = 'resize-pdf-pages';
  const neighbors = ['organize-pdf', 'crop-pdf', 'compress-pdf', 'pdf-opening-view', 'pdf-viewer', 'rotate-pdf'];
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'page-size'), [task]);
  assert.deepEqual([toolPages[task].group, toolPages[task].input, toolPages[task].exactSearch], ['pdf', 'pdf', true]);
  assert.deepEqual(toolPages[task].related, ['organize-pdf', 'crop-pdf', 'compress-pdf']);
  assert.ok(toolPages['organize-pdf'].related.includes(task));
  assert.ok(toolPages['crop-pdf'].related.includes(task));
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const label = (en, zh) => {
      if (locale.id === locale.base) return locale.id === 'zh' ? zh : en;
      assert.ok(copy.messages[en] && copy.messages[en] !== en, locale.id + ' ' + en);
      return copy.messages[en];
    };
    const [title, description, choose, finish] = copy.tools[task];
    assert.ok(title.includes('A4'), locale.id);
    assert.match(description, /A4[\s\S]+Lett(?:er|re)/u, locale.id);
    assert.ok(choose.includes('128 MiB') && choose.includes('XFA'), locale.id);
    for (const control of [label('Pages to resize', '应用范围'), label('Paper size', '纸张大小')]) {
      assert.ok(choose.includes(control), locale.id + ' ' + control);
    }
    for (const control of [label('Preview resized pages', '预览调整结果'), label('Download resized PDF', '下载调整后的 PDF')]) {
      assert.ok(finish.includes(control), locale.id + ' ' + control);
    }
    const searchTerms = copy.searchTerms[task];
    if (locale.id === 'pl') {
      assert.deepEqual(searchTerms, [
        'zmień rozmiar stron PDF na A4', 'zmień format stron PDF na Letter', 'dopasuj PDF do formatu A4',
      ]);
    } else if (locale.id === 'ja') {
      assert.deepEqual(searchTerms, [
        'PDF 用紙サイズを A4 に変更', 'PDF ページサイズをレターに変更', 'PDFのページサイズをA4に揃える',
      ]);
    } else {
      assert.equal(searchTerms.length, 2, locale.id);
    }
    for (const query of [title, ...searchTerms]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    const resize = searchPublicToolPages('resize PDF', copy);
    assert.equal(resize.choose, true);
    assert.deepEqual(resize.results.map(({ id }) => id), [task, 'compress-pdf']);
    for (const query of ['compress PDF to 200 KB', 'crop white PDF margins', 'change PDF opening zoom',
      'print PDF fit to A4', 'PDF/X', 'PDF bleed box']) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
  }
});

test('finds manual PDF page deletion with the existing confirmation and undo controls', async () => {
  const task = 'delete-pdf-pages';
  const neighbors = ['organize-pdf', 'rotate-pdf', 'crop-pdf', 'resize-pdf-pages', 'redact-pdf', 'pdf-editor',
    'extract-pdf-pages', 'split-pdf', 'extract-pdf-attachments'];
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'delete-pages'), [task]);
  assert.deepEqual([toolPages[task].group, toolPages[task].input, toolPages[task].exactSearch], ['pdf', 'pdf', true]);
  assert.deepEqual(toolPages[task].related, ['organize-pdf', 'extract-pdf-pages', 'split-pdf', 'redact-pdf', 'remove-blank-pdf-pages', 'remove-duplicate-pdf-pages']);
  for (const neighbor of ['organize-pdf', 'extract-pdf-pages']) assert.ok(toolPages[neighbor].related.includes(task));
  const commands = [['Delete pages', '删除页面'], ['Confirm deletion', '确认删除'], ['Undo page operation', '撤销页面操作'],
    ['Done', '完成'], ['Download PDF', '下载 PDF']];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const label = (en, zh) => {
      if (locale.id === locale.base) return locale.id === 'zh' ? zh : en;
      assert.ok(copy.messages[en] && copy.messages[en] !== en, locale.id + ' ' + en);
      return copy.messages[en];
    };
    const [title, , choose, finish] = copy.tools[task];
    assert.ok(choose.includes('128 MiB') && choose.includes(label('Page overview', '页面总览')), locale.id);
    for (const command of commands) assert.ok(finish.includes(label(...command)), locale.id + ' ' + command[0]);
    assert.equal(copy.searchTerms[task].length, 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    for (const query of ['delete PDF file', 'remove blank PDF pages', 'remove duplicate PDF pages', 'extract selected PDF pages',
      'split PDF into multiple files', 'redact PDF text', 'crop white PDF margins', 'remove PDF metadata']) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
  }
  assert.match(baseToolCopy('en').tools[task][2], /leave at least one page/u);
  assert.match(baseToolCopy('zh').tools[task][2], /至少保留一页/u);
});

test('finds a new printable PDF text box while preserving existing text, forms and review intents', async () => {
  const task = 'add-text-to-pdf';
  const page = toolPages[task];
  assert.deepEqual([page.group, page.input, page.action, page.exactSearch], ['pdf', 'pdf', 'text', true]);
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'text'), [task]);
  const neighbors = ['pdf-editor', 'edit-pdf-text', 'fill-pdf', 'add-watermark-to-pdf', 'sign-pdf'];
  assert.deepEqual(page.related, neighbors.slice(0, 4));
  assert.ok(toolPages['pdf-editor'].related.includes(task));
  assert.ok(toolPages['edit-pdf-text'].related.includes(task));
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const label = (en, zh) => locale.id === locale.base ? (locale.id === 'zh' ? zh : en) : copy.messages[en];
    const [title, , enter, place] = copy.tools[task];
    assert.ok(enter.includes('128 MiB'), locale.id);
    for (const [step, en, zh] of [
      [enter, 'Text', '文字'], [place, 'Place in the middle', '放在页面中间'], [place, 'Download PDF', '下载 PDF'],
    ]) {
      const control = label(en, zh);
      assert.ok(control && step.includes(control), locale.id + ' ' + en);
    }
    assert.equal(copy.searchTerms[task].length, 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    const priorTitlesAndSlugs = Object.entries(copy.tools).filter(([id]) => id !== task).flatMap(([id, [name]]) => [id, name]);
    const priorTerms = Object.entries(copy.searchTerms).filter(([id]) => id !== task).flatMap(([, terms]) => terms);
    assert.equal(searchPublicToolPages('type on a PDF', copy).results[0]?.id, task, locale.id);
    const otherIntents = ['replace existing PDF text', 'fill in a PDF form', 'add fillable text fields to PDF',
      'add a sticky note to a PDF', 'add a text watermark to PDF', 'send a PDF for signature'];
    for (const query of new Set([...priorTitlesAndSlugs, ...priorTerms, ...otherIntents])) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
  }
  assert.match(baseToolCopy('en').tools[task][1], /printable text box[^.]+\. Keep the original text intact/u);
  assert.match(baseToolCopy('en').tools[task][3], /editable in compatible PDF editors/u);
  assert.match(baseToolCopy('zh').tools[task][4], /如果 PDF 字体无法绘制某些字符，输入的内容仍会保留/u);
});

test('finds localized PDF attachment authoring without diverting attachment extraction or page tasks', async () => {
  const task = 'attach-files-to-pdf';
  const page = toolPages[task];
  assert.deepEqual([page.group, page.input, page.action, page.exactSearch], ['pdf', 'pdf', 'attachment-add', true]);
  assert.equal(toolPages['extract-pdf-attachments'].action, 'attachments');
  assert.deepEqual(page.related, ['pdf-editor', 'extract-pdf-attachments']);
  for (const incoming of page.related) assert.ok(toolPages[incoming].related.includes(task));
  const neighbors = ['extract-pdf-attachments', 'extract-pdf-pages', 'pdf-to-png', 'pdf-to-jpg', 'merge-pdf',
    'pdf-editor', 'add-text-to-pdf', 'redact-pdf'];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const label = (en, zh) => locale.id === locale.base ? (locale.id === 'zh' ? zh : en) : copy.messages[en];
    const [title, , host, files, save] = copy.tools[task];
    assert.match(host, /128 MiB/u, locale.id);
    assert.match(files, /64 MiB[\s\S]*160 MiB/u, locale.id);
    for (const [step, en, zh] of [
      [files, 'Attach to document', '附在文档中'], [files, 'Pin to a page', '放在页面上'],
      [files, 'Choose files', '选择文件'], [save, 'Attach files', '附加文件'],
      [save, 'Place attachment', '放置附件'], [save, 'Download PDF', '下载 PDF'],
    ]) {
      const command = label(en, zh);
      assert.ok(command && step.includes(command), locale.id + ' ' + en);
    }
    assert.equal(copy.searchTerms[task].length, 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    const priorTitlesAndSlugs = Object.entries(copy.tools).filter(([id]) => id !== task).flatMap(([id, [name]]) => [id, name]);
    const priorTerms = Object.entries(copy.searchTerms).filter(([id]) => id !== task).flatMap(([, terms]) => terms);
    const otherIntents = ['extract PDF attachments', 'insert PDF pages', 'attach a PDF to email', 'add an image to a PDF',
      'remove embedded attachments', 'link to a web page in a PDF', 'combine PDFs'];
    for (const query of new Set([...priorTitlesAndSlugs, ...priorTerms, ...otherIntents])) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
  }
  assert.match(baseToolCopy('en').tools[task][2], /without a digital signature[\s\S]+permission to edit[\s\S]+permission to add annotations/u);
  assert.match(baseToolCopy('en').tools[task][3], /32 files[\s\S]+page pin holds one file/u);
});

test('finds localized in-place PDF image replacement and preserves adjacent image tasks', async () => {
  const task = 'replace-image-in-pdf';
  const qualified = new Map([
    ['de', 'Bild in PDF austauschen'],
    ['fr', 'remplacer une image dans un fichier PDF'],
    ['es-es', 'reemplazar una imagen en un archivo PDF'],
    ['ja', 'PDFの画像を差し替える'],
  ]);
  const page = toolPages[task];
  assert.deepEqual([page.group, page.input, page.action, page.exactSearch], ['pdf', 'pdf', 'page-images', true]);
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'page-images'), [task]);
  const imageInsertion = 'add-image-to-pdf';
  assert.deepEqual(page.related, ['pdf-editor', imageInsertion, 'pdf-to-png', 'pdf-to-jpg']);
  assert.ok(toolPages[imageInsertion].related.includes(task));
  assert.ok(toolPages['pdf-editor'].related.includes(task));
  const neighbors = ['pdf-editor', imageInsertion, 'pdf-to-png', 'pdf-to-jpg', 'image-converter', 'ocr-pdf', 'add-watermark-to-pdf',
    'add-text-to-pdf', 'attach-files-to-pdf'];
  const actions = ['page-images', 'image', 'image-export', 'embedded-images', 'replace-pages', 'photo-correct', 'watermark']
    .map((id) => ({ id }));
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const label = (en, zh) => locale.id === locale.base ? (locale.id === 'zh' ? zh : en) : copy.messages[en];
    const [title, , host, replacement, output] = copy.tools[task];
    assert.match(host, /64 MiB/u, locale.id);
    for (const token of ['30 MiB', 'PNG', 'JPG', 'WebP', 'AVIF']) assert.ok(replacement.includes(token), locale.id + ' ' + token);
    for (const [step, en, zh] of [
      [host, 'Edit page images', '编辑原图'], [replacement, 'Replace in place', '原位换图'],
      [replacement, 'Choose an image', '选择图片'], [replacement, 'Apply replacement', '在原位替换'],
      [output, 'Download PDF', '下载 PDF'],
    ]) {
      const command = label(en, zh);
      assert.ok(command && step.includes(command), locale.id + ' ' + en);
    }
    const terms = copy.searchTerms[task];
    const extra = qualified.get(locale.id);
    assert.equal(terms.length, extra ? 3 : 2, locale.id);
    if (extra) assert.equal(terms.at(-1), extra, locale.id);
    for (const query of [title, ...terms]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    const t = (zh, en) => label(en, zh);
    for (const query of terms) {
      assert.equal(findPdfTools(actions, query, undefined, t, { 'page-images': terms })[0]?.id, 'page-images',
        locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    const priorTitlesAndSlugs = Object.entries(copy.tools).filter(([id]) => id !== task).flatMap(([id, [name]]) => [id, name]);
    const priorTerms = Object.entries(copy.searchTerms).filter(([id]) => id !== task).flatMap(([, terms]) => terms);
    const otherIntents = ['add a picture to PDF', 'extract original images from PDF', 'PDF to PNG', 'export PDF pages as JPG',
      'enhance a scanned PDF', 'replace a scanned PDF page', 'remove PDF image watermark'];
    for (const query of new Set([...priorTitlesAndSlugs, ...priorTerms, ...otherIntents])) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
  }
  assert.match(baseToolCopy('en').tools[task][2], /allows editing, without encryption or a digital signature/u);
  assert.match(baseToolCopy('en').tools[task][4], /Grouped, clipped or inline graphics/u);
});

test('finds localized small-angle PDF straightening and preserves neighboring PDF tasks', async () => {
  const task = 'straighten-pdf';
  const page = toolPages[task];
  assert.deepEqual([page.group, page.input, page.action, page.exactSearch], ['pdf', 'pdf', 'straighten', true]);
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'straighten'), [task]);
  assert.ok(toolPages['pdf-editor'].related.includes(task));
  const labels = [
    ['Pages to straighten', '校正哪些页'], ['Detect tilt on selected pages', '自动估算所选页角度'],
    ['Correction angle (°)', '校正角度（°）'], ['Alignment guides', '对齐参考线'],
    ['Review straightened copy', '核对校正副本'], ['Download straightened PDF', '下载校正 PDF'],
  ];
  const neighbors = ['organize-pdf', 'rotate-pdf', 'ocr-pdf', 'replace-image-in-pdf', 'crop-pdf', 'pdf-editor'];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [title, , ...steps] = copy.tools[task];
    const label = (en, zh) => locale.id === locale.base ? (locale.id === 'zh' ? zh : en) : copy.messages[en];
    for (const [en, zh] of labels) assert.ok(label(en, zh) && steps.some((step) => step.includes(label(en, zh))), locale.id + ' ' + en);
    assert.equal(copy.searchTerms[task].length, 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    const previousSearch = Object.entries(copy.searchTerms).filter(([id]) => id !== task).flatMap(([, terms]) => terms);
    const previousNames = Object.entries(copy.tools).filter(([id]) => id !== task).flatMap(([id, [name]]) => [id, name]);
    for (const query of new Set([...previousSearch, ...previousNames])) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
  }
});

test('finds localized scanned spread splitting and preserves neighboring PDF tasks', async () => {
  const task = 'split-pdf-spreads';
  const page = toolPages[task];
  assert.deepEqual([page.group, page.input, page.action, page.exactSearch], ['pdf', 'pdf', 'spread-split', true]);
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'spread-split'), [task]);
  assert.ok(toolPages['split-pdf'].related.includes(task));
  const labels = [
    ['Pages to split', '拆分哪些页'], ['Keep first page', '封面保持完整'], ['Cut direction', '切线方向'],
    ['Reading order', '先读哪一半'], ['Find cut lines', '建议切线'], ['Cut position on this page', '本页切线位置'],
    ['Review split PDF', '核对拆分结果'], ['Download split PDF', '下载拆分 PDF'],
  ];
  const neighbors = ['split-pdf', 'extract-pdf-pages', 'crop-pdf', 'straighten-pdf', 'rotate-pdf', 'ocr-pdf'];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [title, , ...steps] = copy.tools[task];
    const label = (en, zh) => locale.id === locale.base ? (locale.id === 'zh' ? zh : en) : copy.messages[en];
    for (const [en, zh] of labels) assert.ok(label(en, zh) && steps.some((step) => step.includes(label(en, zh))), locale.id + ' ' + en);
    assert.ok(copy.searchTerms[task].length >= 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    const previousSearch = Object.entries(copy.searchTerms).filter(([id]) => id !== task).flatMap(([, terms]) => terms);
    const previousNames = Object.entries(copy.tools).filter(([id]) => id !== task).flatMap(([id, [name]]) => [id, name]);
    for (const query of new Set([...previousSearch, ...previousNames])) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
  }
});

test('finds localized blank-page review without redirecting ordinary page removal', async () => {
  const task = 'remove-blank-pdf-pages';
  const page = toolPages[task];
  assert.deepEqual([page.group, page.input, page.action, page.exactSearch], ['pdf', 'pdf', 'blank-pages', true]);
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'blank-pages'), [task]);
  const labels = [['Pages to check', '检查范围'], ['Undo page operation', '撤销页面操作'], ['Done', '完成'], ['Download PDF', '下载 PDF']];
  const neighbors = ['organize-pdf', 'delete-pdf-pages', 'extract-pdf-pages', 'crop-pdf', 'split-pdf-spreads'];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [title, , ...steps] = copy.tools[task];
    const label = (en, zh) => locale.id === locale.base ? (locale.id === 'zh' ? zh : en) : copy.messages[en];
    for (const [en, zh] of labels) assert.ok(label(en, zh) && steps.some((step) => step.includes(label(en, zh))), locale.id + ' ' + en);
    assert.equal(copy.searchTerms[task].length, 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    const previousSearch = Object.entries(copy.searchTerms).filter(([id]) => id !== task).flatMap(([, terms]) => terms);
    const previousNames = Object.entries(copy.tools).filter(([id]) => id !== task).flatMap(([id, [name]]) => [id, name]);
    for (const query of new Set([...previousSearch, ...previousNames])) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
  }
});

test('finds localized repeated-page review separately from copying and ordinary deletion', async () => {
  const task = 'remove-duplicate-pdf-pages';
  const page = toolPages[task];
  assert.deepEqual([page.group, page.input, page.action, page.exactSearch], ['pdf', 'pdf', 'duplicate-pages', true]);
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'duplicate-pages'), [task]);
  const labels = [['Pages to check', '检查范围'], ['Find repeated pages', '开始检查'], ['Compare copies', '对比副本'],
    ['Prefer first', '优先保留第一份'], ['Prefer last', '优先保留最后一份'], ['Undo page operation', '撤销页面操作'],
    ['Done', '完成'], ['Return to editing', '返回编辑'], ['Download PDF', '下载 PDF']];
  const neighbors = ['organize-pdf', 'delete-pdf-pages', 'remove-blank-pdf-pages', 'merge-pdf', 'crop-pdf'];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [title, , ...steps] = copy.tools[task];
    const label = (en, zh) => locale.id === locale.base ? (locale.id === 'zh' ? zh : en) : copy.messages[en];
    for (const [en, zh] of labels) assert.ok(label(en, zh) && steps.some((step) => step.includes(label(en, zh))), locale.id + ' ' + en);
    assert.equal(copy.searchTerms[task].length, 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    for (const query of ['Duplicate', 'Duplicate selected', 'copy a PDF page', 'combine PDF files', 'remove blank PDF pages']) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
  }
});

test('finds localized page replacement separately from editing, insertion and merging', async () => {
  const task = 'replace-pdf-pages';
  const page = toolPages[task];
  assert.deepEqual([page.group, page.input, page.action, page.exactSearch], ['pdf', 'pdf', 'replace-pages', true]);
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'replace-pages'), [task]);
  const labels = [['Page overview', '页面总览'], ['Replace pages', '替换页面'], ['Add source PDFs', '添加来源 PDF'],
    ['Page pairing', '页面配对'], ['Keep source reading structure', '保留来源阅读结构'],
    ['Done', '完成'], ['Return to editing', '返回编辑'], ['Download PDF', '下载 PDF']];
  const neighbors = ['pdf-editor', 'organize-pdf', 'delete-pdf-pages', 'merge-pdf', 'replace-image-in-pdf'];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [title, , ...steps] = copy.tools[task];
    const label = (en, zh) => locale.id === locale.base ? (locale.id === 'zh' ? zh : en) : copy.messages[en];
    for (const [en, zh] of labels) assert.ok(label(en, zh) && steps.some((step) => step.includes(label(en, zh))), locale.id + ' ' + en);
    assert.equal(copy.searchTerms[task].length, 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    for (const query of ['insert PDF pages', 'copy a PDF page', 'combine PDF files', 'remove blank PDF pages', 'replace PDF text']) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
  }
});

test('finds localized PDF page insertion separately from combining and replacement', async () => {
  const task = 'insert-pdf-pages';
  const page = toolPages[task];
  assert.deepEqual([page.group, page.input, page.action, page.exactSearch], ['pdf', 'pdf', 'insert-pages', true]);
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'insert-pages'), [task]);
  const labels = [['Add source PDFs', '添加来源 PDF'], ['Source page range', '来源页码范围'], ['Select by range', '按页码选择'],
    ['Insert before page', '插入到第几页前'], ['Use end', '移到末尾'], ['Bookmarks in the result', '结果中的书签'],
    ['Insert pages only', '只插入页面'], ['Done', '完成'], ['Return to editing', '返回编辑'], ['Download PDF', '下载 PDF']];
  const neighbors = ['pdf-editor', 'organize-pdf', 'replace-pdf-pages', 'merge-pdf', 'extract-pdf-pages'];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [title, , ...steps] = copy.tools[task];
    const label = (en, zh) => locale.id === locale.base ? (locale.id === 'zh' ? zh : en) : copy.messages[en];
    for (const [en, zh] of labels) assert.ok(label(en, zh) && steps.some((step) => step.includes(label(en, zh))), locale.id + ' ' + en);
    assert.equal(copy.searchTerms[task].length, 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    for (const query of ['insert blank page', 'merge PDF files', 'replace PDF pages', 'add page numbers to a PDF', 'add an image to a PDF']) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
  }
});

test('finds same-document positioned page copy separately from repeated-page cleanup', async () => {
  const task = 'copy-pages-within-one-pdf';
  const page = toolPages[task];
  assert.deepEqual([page.group, page.input, page.action, page.exactSearch], ['pdf', 'pdf', 'copy-pages', true]);
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'copy-pages'), [task]);
  const labels = [['Page overview', '页面总览'], ['Page range to select', '选择的页码范围'], ['Select range', '选择页码'],
    ['Copy selected pages', '复制所选页面'], ['Copy before original page', '复制到原第几页前'], ['Use end', '移到末尾'],
    ['Copy pages', '复制页面'], ['Done', '完成'], ['Return to editing', '返回编辑'], ['Download PDF', '下载 PDF']];
  const neighbors = ['pdf-editor', 'organize-pdf', 'remove-duplicate-pdf-pages', 'insert-pdf-pages', 'replace-pdf-pages', 'extract-pdf-pages'];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [title, , ...steps] = copy.tools[task];
    const label = (en, zh) => locale.id === locale.base ? (locale.id === 'zh' ? zh : en) : copy.messages[en];
    for (const [en, zh] of labels) assert.ok(label(en, zh) && steps.some((step) => step.includes(label(en, zh))), locale.id + ' ' + en);
    assert.equal(copy.searchTerms[task].length, 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    for (const query of ['duplicate PDF pages', 'remove repeated pages', 'insert pages from another PDF', 'replace PDF pages', 'move PDF pages']) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
  }
});

test('finds local PDF metadata removal separately from redaction or title editing', async () => {
  const task = 'remove-pdf-metadata';
  const page = toolPages[task];
  assert.deepEqual([page.group, page.input, page.action, page.exactSearch], ['pdf', 'pdf', 'privacy-metadata', true]);
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'privacy-metadata'), [task]);
  const labels = [['Document properties and XMP', '文档属性与 XMP'], ['Prepare reviewed copy', '生成并核对副本'],
    ['Source PDF', '原文件'], ['Reviewed copy', '清理副本'], ['Download reviewed PDF', '下载清理后的 PDF']];
  const neighbors = ['pdf-editor', 'pdf-document-title', 'redact-pdf', 'extract-pdf-attachments', 'attach-files-to-pdf'];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [title, , ...steps] = copy.tools[task];
    const label = (en, zh) => locale.id === locale.base ? (locale.id === 'zh' ? zh : en) : copy.messages[en];
    for (const [en, zh] of labels) assert.ok(label(en, zh) && steps.some((step) => step.includes(label(en, zh))), locale.id + ' ' + en);
    const terms = copy.searchTerms[task];
    assert.equal(terms.length, locale.id === 'pl' ? 3 : 2, locale.id);
    if (locale.id === 'pl') {
      assert.equal(terms.at(-1), 'usuń metadane z pliku PDF');
      for (const query of ['usuń metadane z pliku PDF', 'USUN METADANE Z PLIKU PDF!']) {
        assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [task], query);
      }
    }
    for (const query of [title, ...terms]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    for (const query of ['sanitize all hidden information', 'redact private PDF text', 'edit PDF document title', 'extract embedded files from PDF']) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
  }
});

test('finds selected PDF annotation flattening without disturbing form flattening or redaction', async () => {
  const task = 'flatten-pdf-annotations';
  const qualified = new Map([
    ['de', 'PDF-Anmerkungen verflachen'],
    ['fr', 'aplatir les annotations d’un fichier PDF'],
    ['ja', 'PDFの注釈をページコンテンツに統合'],
    ['es-es', 'acoplar las anotaciones de un PDF'],
  ]);
  const actions = ['review-copy', 'fixed-form', 'review', 'review-exchange', 'redaction', 'print']
    .map((id) => ({ id }));
  const page = toolPages[task];
  assert.deepEqual([page.group, page.input, page.action, page.exactSearch], ['pdf', 'pdf', 'review-copy', true]);
  assert.deepEqual(Object.keys(toolPages).filter((id) => toolPages[id].action === 'review-copy'), [task]);
  const labels = [['Prepare review copy', '生成审阅副本'], ['Review copy comparison', '审阅副本对照'],
    ['Keep affected discussions interactive and continue', '保留受影响的讨论并继续'], ['Download review copy', '下载审阅副本']];
  const neighbors = ['pdf-editor', 'flatten-pdf-form-fields', 'redact-pdf', 'sign-pdf', 'remove-pdf-metadata'];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [title, , ...steps] = copy.tools[task];
    const label = (en, zh) => locale.id === locale.base ? (locale.id === 'zh' ? zh : en) : copy.messages[en];
    for (const [en, zh] of labels) assert.ok(label(en, zh) && steps.some((step) => step.includes(label(en, zh))), locale.id + ' ' + en);
    const terms = copy.searchTerms[task];
    const exact = qualified.get(locale.id);
    assert.equal(terms.length, exact ? 3 : 2, locale.id);
    if (exact) {
      assert.equal(terms.at(-1), exact, locale.id);
      assert.deepEqual(searchPublicToolPages(exact, copy).results.map(({ id }) => id), [task], locale.id);
    }
    for (const query of [title, ...terms]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    const t = (zh, en) => label(en, zh) ?? en;
    const bindings = { 'review-copy': terms, 'fixed-form': copy.searchTerms['flatten-pdf-form-fields'] };
    for (const query of terms) {
      assert.equal(findPdfTools(actions, query, 'export', t, bindings)[0]?.id, 'review-copy', locale.id + ' ' + query);
    }
    assert.equal(findPdfTools(actions, 'flatten PDF form fields', undefined, t, bindings)[0]?.id, 'fixed-form', locale.id);
    assert.equal(findPdfTools(actions, 'export XFDF review comments', undefined, t, bindings)[0]?.id, 'review-exchange', locale.id);
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    for (const query of ['flatten PDF fields', 'redact PDF text', 'remove PDF comments', 'export XFDF review comments']) {
      assert.ok(searchPublicToolPages(query, copy).results.every(({ id }) => id !== task), locale.id + ' ' + query);
    }
  }
});

test('finds the direct native bookmark task without taking over adjacent PDF workflows', async () => {
  const task = 'add-pdf-bookmarks';
  assert.deepEqual([toolPages[task].group, toolPages[task].input, toolPages[task].action, toolPages[task].exactSearch],
    ['pdf', 'pdf', 'bookmarks', true]);
  for (const entry of ['pdf-viewer', 'pdf-editor']) {
    assert.ok(toolPages[entry].related.includes(task), entry);
  }
  const labels = [['Bookmarks', '书签'], ['Add bookmark', '添加书签'], ['Bookmark title', '书签名称'],
    ['Destination', '跳转到'], ['A page in this PDF', '指定页面'], ['Download PDF', '下载 PDF']];
  const neighbors = ['pdf-editor', 'pdf-page-labels', 'pdf-opening-view', 'split-pdf', 'extract-pdf-attachments'];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [title, , ...steps] = copy.tools[task];
    for (const [en, zh] of labels) {
      const label = locale.id === locale.base ? (locale.id === 'zh' ? zh : en) : copy.messages[en];
      assert.ok(label && steps.some((step) => step.includes(label)), locale.id + ' ' + en);
    }
    assert.equal(copy.searchTerms[task].length, 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
  }
});

test('finds PDF image insertion separately from replacement and page images', async () => {
  const task = 'add-image-to-pdf';
  const entry = toolPages[task];
  assert.deepEqual([entry.group, entry.input, entry.action, entry.exactSearch], ['pdf', 'pdf', 'image', true]);
  for (const id of ['pdf-editor', 'replace-image-in-pdf']) assert.ok(toolPages[id].related.includes(task), id);
  const labels = [['Choose an image', '选择图片'], ['Place on the page', '去页面上放置'],
    ['Place in the middle', '放在页面中间'], ['Download PDF', '下载 PDF']];
  const neighbors = ['replace-image-in-pdf', 'pdf-to-png', 'pdf-to-jpg', 'pdf-editor', 'add-watermark-to-pdf', 'add-text-to-pdf'];
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [title, , ...steps] = copy.tools[task];
    for (const [en, zh] of labels) {
      const label = locale.id === locale.base ? (locale.id === 'zh' ? zh : en) : copy.messages[en];
      assert.ok(label && steps.some((step) => step.includes(label)), locale.id + ' ' + en);
    }
    assert.equal(copy.searchTerms[task].length, 2, locale.id);
    for (const query of [title, ...copy.searchTerms[task]]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
    for (const intent of ['extract embedded images from PDF', 'convert PDF pages to PNG', 'replace existing image', 'JPEG to PDF']) {
      assert.ok(searchPublicToolPages(intent, copy).results.every(({ id }) => id !== task), locale.id + ' ' + intent);
    }
  }
});

test('finds embedded JPEG and transparent PNG extraction separately from whole pages, insertion and attachments', async () => {
  const task = 'extract-images-from-pdf';
  const entry = toolPages[task];
  assert.deepEqual([entry.group, entry.input, entry.action, entry.exactSearch], ['pdf', 'pdf', 'embedded-images', true]);
  for (const id of ['pdf-viewer', 'pdf-to-jpg']) assert.ok(toolPages[id].related.includes(task), id);
  const labels = [['Physical page to check', '要检查的实际页码'], ['Go', '跳转'],
    ['Images on this page', '本页图片'], ['Download JPEG', '下载 JPEG'], ['Download PNG', '下载 PNG']];
  const finderTerms = [
    ['从 PDF 提取内嵌 JPEG 图片|单独保存 PDF 中的 JPEG 图片', 'extract stored JPEG from PDF|save one embedded JPEG from PDF'],
    ['从 PDF 提取内嵌图片为透明 PNG|保存一张 PDF 内嵌图片并保留透明度',
      'extract an embedded image as transparent PNG|save one embedded image as a PNG with transparency'],
  ];
  const neighbors = ['add-image-to-pdf', 'replace-image-in-pdf', 'pdf-to-png', 'pdf-to-jpg', 'extract-pdf-attachments'];
  const tools = ['embedded-images', 'image-export', 'attachments', 'image', 'page-images'].map((id) => ({ id }));
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [title, , ...steps] = copy.tools[task];
    const t = (zh, en) => copy.messages[en] ?? (locale.base === 'zh' ? zh : en);
    for (const [en, zh] of labels) assert.ok(steps.some((step) => step.includes(t(zh, en))), locale.id + ' ' + en);
    const qualified = finderTerms.flatMap((pair) => t(...pair).split('|'));
    assert.equal(new Set(qualified).size, 4, locale.id);
    assert.equal(searchPublicToolPages(title, copy).results[0]?.id, task, locale.id);
    for (const query of copy.searchTerms[task]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const query of qualified) {
      assert.ok(copy.searchTerms[task].includes(query), locale.id + ' ' + query);
      assert.equal(findPdfTools(tools, query, undefined, t)[0]?.id, 'embedded-images', locale.id + ' ' + query);
    }
    for (const neighbor of neighbors) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
  }
});

test('finds localized booklet imposition and names the existing sheet controls', async () => {
  const task = 'create-pdf-booklet';
  const entry = toolPages[task];
  assert.deepEqual([entry.group, entry.input, entry.action, entry.exactSearch], ['pdf', 'pdf', 'booklet', true]);
  const labels = [['页码范围', 'Page range'], ['纸张大小', 'Paper size'], ['装订方向', 'Binding'],
    ['生成小册子', 'Prepare booklet'], ['下载 PDF', 'Download PDF']];
  const neighbors = ['print', 'organize-pages', 'split-pages', 'extract-pages', 'spread-split', 'booklet'].map((id) => ({ id }));
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [title, , ...steps] = copy.tools[task];
    const t = (zh, en) => copy.messages[en] ?? (locale.base === 'zh' ? zh : en);
    const terms = copy.searchTerms[task];
    for (const pair of labels) assert.ok(steps.some((step) => step.includes(t(...pair))), locale.id + ' ' + pair[1]);
    for (const query of [title, ...terms]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, task, locale.id + ' ' + query);
    }
    for (const query of terms) {
      assert.equal(findPdfTools(neighbors, query, undefined, t, { booklet: terms })[0]?.id, 'booklet', locale.id + ' ' + query);
    }
    for (const neighbor of ['organize-pdf', 'split-pdf', 'extract-pdf-pages', 'split-pdf-spreads']) {
      assert.equal(searchPublicToolPages(copy.tools[neighbor][0], copy).results[0]?.id, neighbor, locale.id + ' ' + neighbor);
    }
  }
});

test('finds the existing PDF to TXT tool for local selectable-text queries', async () => {
  const guide = 'pdf-to-text';
  const queries = {
    de: 'PDF-Text als TXT speichern',
    ja: 'PDFのテキストをTXTで保存',
    'pt-br': 'extrair texto de PDF para TXT',
    'es-es': 'extraer texto de un PDF a TXT',
  };
  assert.equal(toolPages[guide].input, 'pdf');
  assert.equal(toolPages[guide].action, 'export-text');

  for (const [id, query] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [guide], id + ' ' + query);
  }
});

test('finds the existing JSONL viewer for Excel conversion queries', async () => {
  const guide = 'jsonl-viewer';
  const queries = {
    zh: 'JSONL 转 Excel',
    'zh-hant': '將 NDJSON 轉成 Excel',
    ko: 'JSONL 파일을 엑셀로 변환',
    fr: 'convertir NDJSON en Excel',
    'pt-br': 'converter arquivo JSONL para Excel',
  };
  assert.equal(toolPages[guide].input, 'lines');
  assert.ok(toolPages[guide].exportFormats.includes('XLSX'));

  for (const [id, query] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [guide], id + ' ' + query);
  }

  const french = await copyFor(webLocales.find(({ id }) => id === 'fr'));
  for (const [query, expected] of [
    ['convertir un fichier CSV en Excel', ['csv-to-excel', 'excel-to-csv']],
    ['JSON en JSONL', ['json-viewer', guide]],
    ['convertir Excel en CSV', ['excel-to-csv', 'csv-to-excel']],
  ]) {
    assert.deepEqual(searchPublicToolPages(query, french).results.map(({ id }) => id), expected, query);
  }
});

test('finds the existing JSONL viewer for filtered CSV export queries', async () => {
  const guide = 'jsonl-viewer';
  const queries = {
    en: 'export filtered JSONL rows to CSV',
    zh: '筛选 JSONL 后导出 CSV',
    ja: 'JSONLを絞り込んでCSVに出力',
    'pt-br': 'exportar registros JSONL filtrados para CSV',
  };
  assert.equal(toolPages[guide].input, 'lines');
  assert.ok(toolPages[guide].exportFormats.includes('CSV'));

  for (const [id, query] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [guide], id + ' ' + query);
  }
});

test('finds the existing CSV to Excel guide for TSV conversion queries', async () => {
  const guide = 'csv-to-excel';
  const queries = {
    en: 'TSV to Excel',
    de: 'TSV in XLSX umwandeln',
    ja: 'TSVをExcelに変換',
    'zh-hant': 'TSV 轉 Excel',
    'pt-br': 'converter TSV para Excel',
    'es-es': 'convertir TSV a Excel',
    'th': 'แปลง TSV เป็น XLSX',
  };
  assert.equal(toolPages[guide].input, 'csv');
  assert.equal(toolPages[guide].action, 'workbook-export-xlsx');

  for (const [id, query] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [guide], id + ' ' + query);
  }
});

test('finds the Excel to CSV guide for local single-worksheet queries', async () => {
  const guide = 'excel-to-csv';
  const queries = {
    de: 'Excel-Arbeitsblatt als CSV speichern',
    ja: 'ExcelのワークシートをCSVで保存',
    fr: 'enregistrer une feuille Excel au format CSV',
    'zh-hant': '將 Excel 工作表另存成 CSV',
  };
  assert.equal(toolPages[guide].input, 'excel');
  assert.equal(toolPages[guide].action, 'workbook-export-csv');

  for (const [id, query] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [guide], id + ' ' + query);
  }
});

test('finds the Excel and CSV converters in the requested direction across locales', async () => {
  const directions = [
    ['fr', [
      'convertir Excel en CSV',
      'Excel en CSV',
      'convertir XLSX en CSV',
      'Excel vers CSV',
    ], [
      'convertir un fichier CSV en Excel',
      'convertir un fichier CSV en XLSX',
      'CSV vers Excel',
    ]],
    ['en', ['XLSX to CSV'], ['CSV to XLSX']],
    ['es-es', ['XLSX a CSV'], ['CSV a XLSX']],
    ['pt-br', ['XLSX para CSV'], ['CSV para XLSX']],
    ['zh-hant', ['XLSX 轉 CSV', 'XLSX轉CSV'], ['CSV 轉 XLSX', 'CSV轉XLSX']],
    ['id', ['Excel ke CSV', 'EXCEL KE CSV'], ['CSV ke Excel']],
  ];
  assert.equal(toolPages['excel-to-csv'].input, 'excel');
  assert.equal(toolPages['excel-to-csv'].action, 'workbook-export-csv');
  assert.equal(toolPages['csv-to-excel'].input, 'csv');
  assert.equal(toolPages['csv-to-excel'].action, 'workbook-export-xlsx');

  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const ranks = (input) => searchPublicToolPages(input, copy).results.map(({ id, score }) => [id, score]);
    const bare = [['csv-to-excel', 3], ['excel-to-csv', 3]];
    for (const [source, target, first, second] of [
      ['XLSX', 'CSV', 'excel-to-csv', 'csv-to-excel'],
      ['CSV', 'XLSX', 'csv-to-excel', 'excel-to-csv'],
    ]) {
      for (const input of [
        source + ' → ' + target, source.toLowerCase() + '→' + target.toLowerCase(), source + ' -> ' + target, source + ' ' + target,
      ]) {
        assert.deepEqual(ranks(input), [[first, 1], [second, 3]], locale.id + ' ' + input);
      }
      assert.deepEqual(ranks(source + ' ↔ ' + target), bare, locale.id);
    }
  }

  for (const [localeId, toCsv, toXlsx] of directions) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === localeId));
    for (const [id, queries] of [['excel-to-csv', toCsv], ['csv-to-excel', toXlsx]]) {
      for (const query of queries) {
        const [first] = searchPublicToolPages(query, copy).results;
        assert.equal(first?.id, id, localeId + ' ' + query);
        assert.equal(canonicalToolHref(first.id, localeId), './' + id + '-' + localeId + '.html');
      }
    }
  }
});

test('keeps localised worksheet directions separate from unavailable CSV and workbook formats', async () => {
  for (const [locale, input, output, unsupported] of [
    ['en', 'semicolon separated CSV to XLSX', 'Excel to CSV keep date format', 'Excel to semicolon delimited CSV'],
    ['de', 'CSV in Excel mit führenden Nullen', 'XLSM als CSV speichern', 'Excel als CSV mit Semikolon speichern'],
    ['es-es', 'pasar de CSV a Excel', 'guardar Excel como CSV', 'Excel a CSV separado por punto y coma'],
    ['nl', 'TSV naar Excel', 'XLSX naar CSV UTF-8', 'Excel naar CSV in Windows-1252'],
    ['pt-br', 'CSV para Excel sem perder zeros à esquerda', 'converter planilha para CSV', 'converter Excel em CSV separado por ponto e vírgula'],
  ]) {
    const copy = await copyFor(webLocales.find(({ id }) => id === locale));
    const first = (input) => searchPublicToolPages(input, copy).results[0]?.id;
    assert.equal(first(input), 'csv-to-excel', input);
    assert.equal(first(output), 'excel-to-csv', output);
    assert.equal(first(unsupported), undefined, unsupported);
    assert.match(copy.tools['excel-to-csv'][2], /\.xlsm/u);
  }
  for (const [query, reason] of [
    ['XLS naar CSV', 'legacy-workbook'], ['convertir XLS a CSV', 'legacy-workbook'],
    ['ODS in CSV umwandeln', 'legacy-workbook'], ['CSV in XLS umwandeln', 'unsupported-output'],
    ['CSV a XLS', 'unsupported-output'], ['CSV to XLSM', 'unsupported-output'], ['TSV to ODS', 'unsupported-output'],
  ]) {
    const result = searchPublicToolPages(query, baseToolCopy('en'));
    assert.deepEqual(result.results, [], query);
    assert.equal(result.unsupported, reason, query);
  }
});

test('keeps each worksheet guide aligned with the values and export controls in that language', async () => {
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [, description, source, action] = copy.tools['excel-to-csv'];
    const tr = (en, zh) => copy.messages[en] ?? (locale.id === 'zh' ? zh : en);
    assert.match(description, /utf-8/iu, locale.id);
    for (const type of ['xlsx', 'xlsm', 'ods']) assert.ok(source.toLowerCase().includes(type), locale.id + ' ' + type);
    for (const label of [tr('Raw values', '原始值'), tr('Displayed values', '显示值'), tr('Cell values', '单元格值'),
      tr('Export table', '导出表格'), '00017']) assert.ok(action.includes(label), locale.id + ' ' + label);
  }
});

test('routes single worksheet requests and declines unsupported exports across scripts', async () => {
  for (const [locale, toCsv, toExcel, unsupported] of [
    ['en', 'export an Excel worksheet as a UTF-8 CSV', 'create an XLSX from a TSV', 'export xlsx to csv with the live formulae intact'],
    ['fr', 'obtenir un CSV à partir d’un fichier XLSX', 'passer d’un CSV à un classeur Excel', 'convertir directement un fichier ODS en CSV'],
    ['it', 'convertire excel in csv online', 'da TSV a XLSX', 'esportare da Excel in CSV con punto e virgola'],
    ['vi', 'chuyển file Excel sang CSV UTF 8', 'chuyển đổi CSV sang Excel online', 'chuyển trực tiếp tệp XLS cũ sang CSV'],
    ['ar', 'تحويل ملف اكسل الى CSV UTF 8', 'تحويل CSV إلى جدول Excel', 'تحويل ملف CSV إلى صيغة XLS القديمة'],
    ['ja', 'ExcelのシートをCSVで保存', 'CSVをエクセルに変換する方法', 'Excelの全シートを一括でCSVに書き出す'],
    ['ko', '엑셀 CSV 로 변환', 'CSV 파일 엑셀 변환', '엑셀에서 세미콜론으로 구분된 CSV로 내보내기'],
    ['th', 'แปลง ไฟล์ Excel เป็น CSV ฟรี', 'แปลง CSV เป็น Excel ออนไลน์', 'ส่งออกทุกชีตใน Excel เป็นไฟล์ CSV แยกกันในครั้งเดียว'],
  ]) {
    const copy = await copyFor(webLocales.find(({ id }) => id === locale));
    const first = (query) => searchPublicToolPages(query, copy).results[0]?.id;
    assert.equal(first(toCsv), 'excel-to-csv', toCsv);
    assert.equal(first(toExcel), 'csv-to-excel', toExcel);
    assert.equal(first(unsupported), undefined, unsupported);
  }
});

test('interprets reverse arrows and leaves symmetric worksheet searches open to a choice', async () => {
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const ranked = value => searchPublicToolPages(value, copy).results;
    for (const arrow of ['←', '<-']) {
      assert.equal(ranked('XLSX ' + arrow + ' CSV')[0]?.id, 'csv-to-excel', locale.id);
      assert.equal(ranked('CSV ' + arrow + ' XLSX')[0]?.id, 'excel-to-csv', locale.id);
    }
    for (const arrow of ['↔', '<->', '/', '⇄']) {
      const [first, second] = ranked('XLSX ' + arrow + ' CSV');
      assert.deepEqual([first.id, second.id].sort(), ['csv-to-excel', 'excel-to-csv'], locale.id);
      assert.equal(first.score, second.score, locale.id);
    }
  }
});

test('keeps output-first worksheet wording and unsupported modifiers distinct across scripts', async () => {
  for (const [locale, toExcel, toCsv, invalid] of [
    ['en', 'How can I save a CSV as an XLSX without installing Excel?', 'download a CSV of one Excel tab', 'export Excel to CSV without BOM'],
    ['it', 'come faccio a salvare un CSV come file Excel?', 'creare un CSV UTF-8 da Excel', 'Excel in CSV con punto e virgola'],
    ['fr', 'créer un classeur Excel à partir d’un fichier TSV', 'enregistrer un tableau Excel au format CSV UTF-8', 'télécharger un CSV séparé par des points-virgules depuis Excel'],
    ['ar', 'من CSV إلى XLSX', 'ملف CSV من ورقة واحدة في إكسل', 'من Excel إلى TSV'],
    ['th', 'ทำไฟล์ XLSX จาก CSV', 'XLSX เป็น CSV', 'แปลงไฟล์ ODS เป็น CSV โดยตรง'],
    ['ja', 'セミコロン区切りのCSVをExcel形式で保存したい', 'XLSXからCSVを作る', 'マクロを実行してからXLSMをCSVに変換'],
    ['ko', 'TSV 파일로 엑셀 통합 문서 만들기', '엑셀에서 한 시트만 CSV로 내보내기', 'CSV를 매크로 사용 통합 문서 XLSM으로 저장'],
    ['vi', 'tạo bảng tính Excel từ tệp TSV', 'đổi file Excel sang CSV không cần cài phần mềm', 'xuất Excel ra CSV dùng dấu chấm phẩy'],
  ]) {
    const copy = await copyFor(webLocales.find(({ id }) => id === locale));
    const first = input => searchPublicToolPages(input, copy).results[0]?.id;
    assert.equal(first(toExcel), 'csv-to-excel', toExcel);
    assert.equal(first(toCsv), 'excel-to-csv', toCsv);
    assert.equal(first(invalid), undefined, invalid);
  }
});

test('keeps a sheet reference distinct from an output-first CSV request', () => {
  const copy = baseToolCopy('en');
  const first = input => searchPublicToolPages(input, copy).results[0]?.id;
  for (const input of ['Make an XLSX out of a TSV', 'Import CSV into Excel with product codes as text',
    'CSV to xlsx with leading zeroes intact']) assert.equal(first(input), 'csv-to-excel', input);
  for (const input of ['Extract a single tab from XLSX as CSV', 'Get a CSV out of an Excel spreadsheet',
    'Convert Excel to CSV using displayed values']) assert.equal(first(input), 'excel-to-csv', input);
  for (const input of ['Save all worksheets in an XLSX as individual CSVs', 'Export XLSX as semicolon-delimited CSV',
    'Run Excel macros before saving as CSV', 'Save Excel as tab-delimited CSV', 'CSV to an XLSM workbook',
    'Convert CSV into an XLSX using PowerShell']) assert.equal(first(input), undefined, input);
});

test('opens the right worksheet input for an explicit conversion and gives a recovery step for .xls', async () => {
  const en = baseToolCopy('en');
  const first = (query, copy = en) => searchPublicToolPages(query, copy).results[0]?.id;
  for (const query of ['convert Excel to CSV', 'xlsx file to CSV online', 'save a spreadsheet as CSV', 'CSV from Excel',
    'Excel→CSV', 'xlsx2csv', 'xlxs to csv', 'convert Excel to CSV UTF-8 (comma delimited)', 'XLSX to CSV format']) assert.equal(first(query), 'excel-to-csv', query);
  for (const query of ['convert .csv into an Excel spreadsheet', 'Excel from CSV', 'TSV to XLSX', 'csv2excel',
    'CSV→XLXS']) assert.equal(first(query), 'csv-to-excel', query);
  for (const query of ['.xls to CSV', 'convert ods to csv']) {
    const result = searchPublicToolPages(query, en);
    assert.equal(result.unsupported, 'legacy-workbook');
    assert.deepEqual(result.results, []);
  }
  assert.equal(first('csv to xls'), undefined);
  assert.equal(first('UTF-8 CSV to Excel'), 'csv-to-excel');
  assert.equal(first('Excel to CSV UTF-8 without BOM'), undefined);
  assert.equal(first('Excel to semicolon-delimited CSV'), undefined);
  for (const [locale, forward, reverse] of [
    ['id', 'ubah CSV ke Excel', 'XLSX ke CSV'],
    ['pt-br', 'CSV para Excel', 'Excel para CSV'],
    ['pt-pt', 'CSV para XLSX', 'Excel em CSV'],
  ]) {
    const copy = await copyFor(webLocales.find(({ id }) => id === locale));
    assert.equal(first(forward, copy), 'csv-to-excel');
    assert.equal(first(reverse, copy), 'excel-to-csv');
  }
});

test('distinguishes finding a word in one PDF from replacement and OCR', () => {
  const copy = baseToolCopy('en');
  const first = (query) => searchPublicToolPages(query, copy).results[0]?.id;
  for (const query of ['find in PDF', 'PDF word search', 'search for a phrase in a PDF', 'Ctrl+F PDF']) {
    assert.equal(first(query), 'search-pdf', query);
  }
  assert.equal(first('find and replace text in a pdf'), 'batch-replace-pdf-text');
  assert.equal(first('make a scanned PDF searchable'), 'ocr-pdf');
  assert.equal(first('search multiple pdf files'), undefined);
  assert.equal(first('search PDFs'), undefined);
  assert.equal(searchPublicToolPages('search PDFs', copy).unsupported, 'multiple-pdfs');
  assert.equal(first('compare two PDFs'), 'compare-pdf');
});

test('opens the reader from its own translated find label and separates scan, edit and multi-file requests', async () => {
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const label = copy.messages['Find PDF text'] ?? (locale.id === 'zh' ? '搜索 PDF 文字' : 'Find PDF text');
    assert.equal(searchPublicToolPages(label, copy).results[0]?.id, 'search-pdf', locale.id + ' ' + label);
  }
  for (const [locale, phrase, multi, replace, scan] of [
    ['en', 'find an invoice number in a PDF', 'search two PDFs at once', 'find and replace a word in PDF', 'search a scanned PDF'],
    ['ja', 'PDF内検索', '複数のPDFを検索', 'PDF 検索と置換', '画像PDF 文字認識'],
    ['pt-pt', 'localizar texto num PDF', 'pesquisar em vários PDF', 'procurar e substituir no PDF', 'pesquisar num PDF digitalizado'],
    ['pl', 'znajdź tekst w PDF', 'szukaj w wielu plikach PDF', 'znajdź i zamień w PDF', 'przeszukiwalny PDF'],
  ]) {
    const copy = await copyFor(webLocales.find(entry => entry.id === locale));
    const first = query => searchPublicToolPages(query, copy).results[0]?.id;
    assert.equal(first(phrase), 'search-pdf', phrase);
    assert.equal(first(replace), 'batch-replace-pdf-text', replace);
    assert.equal(first(scan), 'ocr-pdf', scan);
    assert.deepEqual(searchPublicToolPages(multi, copy), { active: true, results: [], unsupported: 'multiple-pdfs' }, multi);
  }
  const first = query => searchPublicToolPages(query, baseToolCopy('en')).results[0]?.id;
  assert.equal(first('search all pages of a PDF'), 'search-pdf');
  assert.equal(first('extract text from PDF'), 'pdf-to-text');
  assert.notEqual(first('cannot select text in a PDF'), 'ocr-pdf');
});

test('finds Excel cell-range CSV export in European Portuguese', async () => {
  const converter = 'excel-to-csv';
  const query = 'exportar um intervalo de células do Excel para CSV';
  const copy = await copyFor(webLocales.find(({ id }) => id === 'pt-pt'));
  assert.equal(toolPages[converter].input, 'excel');
  assert.equal(toolPages[converter].action, 'workbook-export-csv');
  assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [converter]);
  assert.equal(canonicalToolHref(converter, 'pt-pt'), './excel-to-csv-pt-pt.html');

  const previous = { ...copy, searchTerms: { ...copy.searchTerms,
    [converter]: copy.searchTerms[converter].filter((term) => term !== query) } };
  for (const [control, destination] of [
    [copy.tools[converter][0], converter],
    [copy.tools['csv-to-excel'][0], 'csv-to-excel'],
    ['XLSX → CSV', converter],
    ['CSV → XLSX', 'csv-to-excel'],
    [copy.tools['excel-viewer'][0], 'excel-viewer'],
    ['abrir ficheiro XLSM no navegador', 'excel-viewer'],
    ['exportar um intervalo do Excel para PDF', undefined],
  ]) {
    const result = searchPublicToolPages(control, copy);
    assert.equal(result.results[0]?.id, destination, control);
    assert.deepEqual(result, searchPublicToolPages(control, previous), control);
  }
});

test('finds the existing Excel viewer for selected-cell PDF export queries', async () => {
  const guide = 'excel-viewer';
  const queries = {
    en: 'export a selected Excel range to PDF',
    de: 'Excel-Zellbereich als PDF speichern',
    ja: 'Excelの選択範囲をPDFに保存',
    'es-ar': 'guardar un rango de celdas de Excel como PDF',
  };
  assert.equal(toolPages[guide].input, 'excel');
  assert.ok(toolPages[guide].exportFormats.includes('PDF'));

  for (const [id, query] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [guide], id + ' ' + query);
  }
});

test('finds the existing JSON validator for syntax repair queries', async () => {
  const guide = 'json-validator';
  const queries = {
    en: 'repair invalid JSON',
    zh: '修复 JSON 语法错误',
    ja: 'JSONの構文エラーを修正',
    ko: 'JSON 구문 오류 수정',
  };
  assert.equal(toolPages[guide].input, 'json');
  assert.equal(toolPages[guide].action, 'schema');

  for (const [id, query] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [guide], id + ' ' + query);
  }
});

test('finds the JSON Schema draft generator for example-data queries', async () => {
  const guide = 'json-schema-generator';
  const queries = {
    en: ['JSON to JSON Schema', 'generate JSON Schema from example'],
    de: ['JSON in JSON Schema umwandeln', 'JSON-Schema aus JSON-Beispiel generieren'],
    fr: ['générer un schéma JSON à partir d’un fichier JSON', 'créer un schéma JSON à partir de données JSON'],
    ja: ['JSONからJSON Schemaを生成', 'JSONのサンプルからJSON Schemaを生成'],
    nl: ['JSON-schema genereren uit JSON', ' JSON‑SCHEMA GENEREREN UIT JSON? '],
  };
  assert.equal(toolPages[guide].input, 'json');
  assert.equal(toolPages[guide].action, 'schema-generate');

  const dutch = await copyFor(webLocales.find(({ id }) => id === 'nl'));
  const dutchResults = (query) => searchPublicToolPages(query, dutch).results.map(({ id }) => id);
  assert.deepEqual(dutchResults('JSON-schema genereren uit JSON'), [guide]);
  assert.deepEqual(dutchResults('JSON-schema valideren'), ['json-validator']);
  assert.deepEqual(dutchResults('JSON-voorbeeld genereren vanuit een JSON-schema'), []);

  for (const [id, terms] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    for (const query of terms) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, id + ' ' + query);
    }
  }
});

test('finds the existing JSON formatter for pretty-print and compact queries', async () => {
  const guide = 'json-formatter';
  const queries = {
    en: ['pretty print JSON', 'minify a JSON file'],
    de: ['JSON-Datei formatieren', 'JSON minifizieren'],
    fr: ['formater un fichier JSON', 'minifier un fichier JSON'],
    ja: ['JSONを整形', 'JSONをミニファイ'],
    ru: ['сжать JSON в одну строку', 'СЖАТЬ JSON В ОДНУ СТРОКУ'],
  };
  assert.equal(toolPages[guide].input, 'json');
  assert.equal(toolPages[guide].action, 'format-json');

  for (const [id, terms] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    for (const query of terms) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, id + ' ' + query);
    }
  }
});

test('finds the existing JSON comparison guide for qualified locale queries', async () => {
  const guide = 'json-diff';
  const queries = {
    en: ['compare two JSON files', 'compare JSON files ignoring object key order'],
    de: ['zwei JSON-Dateien vergleichen', 'JSON-Dateien vergleichen und Schlüsselreihenfolge ignorieren'],
    fr: ['comparer deux fichiers JSON', 'comparer des JSON sans tenir compte de l’ordre des clés'],
    ja: ['2つのJSONファイルを比較', 'JSONのキーの順番を無視して比較'],
    zh: ['对比两个 JSON 文件', '忽略键顺序对比 JSON 文件'],
    'zh-hant': ['比較兩個 JSON 檔案', '忽略物件鍵順序比對 JSON'],
    'es-es': ['comparar dos ficheros JSON', 'comparar JSON sin tener en cuenta el orden de las claves'],
    'es-ar': ['comparar dos archivos JSON', 'comparar archivos JSON sin importar el orden de las claves'],
    'pt-pt': ['comparar dois ficheiros JSON', 'comparar JSON sem ter em conta a ordem das chaves'],
    'pt-br': ['comparar dois arquivos JSON', 'comparar JSON ignorando a ordem das chaves'],
    ar: ['مقارنة ملفي JSON', 'مقارنة JSON مع تجاهل ترتيب مفاتيح الكائنات'],
    ko: ['두 JSON 파일 비교', 'JSON 객체 키 순서 무시하고 비교'],
  };
  assert.equal(toolPages[guide].input, 'json');
  assert.equal(toolPages[guide].action, 'diff');

  for (const [id, terms] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    for (const query of terms) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, id + ' ' + query);
    }
  }
});

test('finds the existing LaTeX templates guide for IEEE two-column queries', async () => {
  const guide = 'latex-templates';
  const queries = {
    en: 'IEEE two-column LaTeX template',
    zh: 'IEEE 双栏 LaTeX 模板',
    de: 'zweispaltige IEEE-LaTeX-Vorlage',
    ja: 'IEEEの2段組LaTeXテンプレート',
  };
  assert.equal(toolPages[guide].input, guide);
  assert.equal(toolPages[guide].workbenchView, 'templates');

  for (const [id, query] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [guide], id + ' ' + query);
  }
});

test('finds the existing LaTeX Word import guide for DOCX template queries', async () => {
  const guide = 'latex-word-import';
  const queries = {
    en: 'import DOCX into a LaTeX template',
    de: 'DOCX in eine LaTeX-Vorlage importieren',
    ja: 'DOCX原稿をLaTeXテンプレートに読み込む',
  };
  assert.equal(toolPages[guide].input, guide);
  assert.equal(toolPages[guide].group, 'latex');

  for (const [id, query] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [guide], id + ' ' + query);
  }
});

test('finds the existing LaTeX citation guide for BibTeX queries', async () => {
  const guide = 'latex-citations';
  const queries = {
    en: ['import a BibTeX bibliography into LaTeX', 'cite a BibTeX reference in LaTeX'],
    de: ['BibTeX-Datei in LaTeX importieren', 'BibTeX-Quelle in LaTeX zitieren'],
    fr: ['importer un fichier BibTeX dans LaTeX', 'citer une référence BibTeX dans LaTeX'],
    ja: ['LaTeXにBibTeXファイルを読み込む', 'LaTeXでBibTeXの文献を引用'],
  };
  assert.equal(toolPages[guide].input, guide);
  assert.equal(toolPages[guide].group, 'latex');

  for (const [id, terms] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    for (const query of terms) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, id + ' ' + query);
    }
  }
});

test('distinguishes a PDF appendix from figures, page numbers and converting LaTeX to PDF', async () => {
  const guide = 'latex-pdf-appendix';
  for (const [id, include, other] of [
    ['en', ['How can I include selected PDF pages in LaTeX?', 'Insert a PDF into my LaTeX file'],
      ['PDF to LaTeX', 'LaTeX to PDF', 'include pdf in latex as figure', 'latex include pdf page number', 'add PDF pages to Word']],
    ['fr', ['Comment inclure des pages d’un PDF dans LaTeX ?', 'Intégrer un PDF en annexe dans LaTeX'],
      ['compiler LaTeX en PDF', 'ajouter une image dans LaTeX', 'ajouter un PDF dans Word']],
    ['de', ['Wie kann ich PDF-Seiten in LaTeX einfügen?', 'LaTeX Anhang PDF einbinden'],
      ['PDF als Bild in LaTeX einbinden', 'LaTeX als PDF speichern', 'PDF in Word einfügen']],
  ]) {
    const copy = await copyFor(webLocales.find(locale => locale.id === id));
    const first = query => searchPublicToolPages(query, copy).results[0]?.id;
    for (const query of include) assert.equal(first(query), guide, query);
    for (const query of other) assert.notEqual(first(query), guide, query);
  }
});

test('names the appendix controls in each guide and keeps the input and LaTeX example in sync', async () => {
  for (const locale of webLocales) {
    const copy = await copyFor(locale);
    const [, , start, insert, finish] = copy.tools['latex-pdf-appendix'];
    for (const [step, terms] of [
      [start, ['.tex', '{settings}', 'pdfLaTeX', '{add}', 'appendix.pdf']],
      [insert, ['{pages}', '2,1', '{append}', '\\usepackage{pdfpages}', '\\includepdf[pages={2,1}]{appendix.pdf}']],
      [finish, ['{compile}', '{pdf}', '{source}']],
    ]) {
      for (const term of terms) assert.ok(step.includes(term), locale.id + ' ' + term);
    }
  }
});

test('finds the existing LaTeX PDF appendix guide for selected-page queries', async () => {
  const guide = 'latex-pdf-appendix';
  const queries = {
    en: 'include specific PDF pages in LaTeX',
    de: 'einzelne PDF-Seiten in LaTeX einbinden',
    fr: 'insérer certaines pages d’un PDF dans LaTeX',
    ja: 'LaTeXでPDFの指定ページを挿入',
  };
  assert.equal(toolPages[guide].input, guide);

  for (const [id, query] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [guide], id);
  }
});

test('finds the existing LaTeX ZIP compile guide for qualified locale queries', async () => {
  const guide = 'latex-zip-to-pdf';
  const queries = {
    en: ['compile a LaTeX ZIP project to PDF', 'compile a LaTeX ZIP with images and bibliography'],
    de: ['LaTeX-ZIP-Projekt als PDF kompilieren', 'LaTeX-ZIP mit Bildern und Bibliografie kompilieren'],
    fr: ['compiler un projet LaTeX ZIP en PDF', 'compiler un ZIP LaTeX avec les images et la bibliographie'],
    ja: ['LaTeXのZIPプロジェクトをPDFにコンパイル', '画像と参考文献を含むLaTeXのZIPをコンパイル'],
    'pt-br': ['converter um arquivo .tex em PDF'],
  };
  assert.equal(toolPages[guide].input, guide);
  assert.equal(toolPages[guide].workbenchView, 'projects');

  for (const [id, terms] of Object.entries(queries)) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    for (const term of terms) assert.ok(copy.searchTerms[guide].includes(term), id + ' ' + term);
    const { [guide]: archiveTerms, ...otherTerms } = copy.searchTerms;
    const prior = { ...copy, searchTerms: otherTerms };
    for (const query of archiveTerms) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, query);
    }
    const controls = ['', ...['latex-templates', 'latex-word-import', 'latex-citations', 'latex-pdf-appendix',
      'json-diff', 'resize-pdf-pages'].map((neighbor) => copy.tools[neighbor][0]),
      ...terms.map((query) => query + ' extra words')];
    if (id === 'pt-br') {
      const query = terms[0];
      assert.deepEqual(searchPublicToolPages(query, prior).results, []);
      assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [guide]);
      assert.equal(canonicalToolHref(guide, id), './latex-zip-to-pdf-pt-br.html');
      controls.push('converter PDF em um arquivo .tex', 'converter um arquivo TXT em PDF');
    }
    for (const query of controls) {
      assert.deepEqual(searchPublicToolPages(query, copy), searchPublicToolPages(query, prior), id + ' ' + query);
    }
  }
  for (const [id, queries] of Object.entries({
    'pt-br': ['compilar LaTeX grátis'],
    'pt-pt': ['compilar LaTeX gratuitamente'],
    'ms-my': ['kompil LaTeX percuma'],
    fa: ['تبدیل LaTeX به PDF', 'کامپایل رایگان LaTeX'],
  })) {
    const copy = await copyFor(webLocales.find((locale) => locale.id === id));
    for (const query of queries) assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, id + ' ' + query);
  }
});

test('apex tool pages and the public LaTeX workbench use the apex origin', async () => {
  const config = { site: apex, release: '1' };
  const { files, definitions, workbenchHtml, workbenchTags } = await publicPages(config);
  const account = await publicPages({ ...config, publicAccount: '1' });
  const workbenchBase = apex + 'latex/';
  const editorUrl = (id) => new URL(publicLatexPath(id), apex).href;
  const publicPaths = [null, ...Object.keys(toolPages)].flatMap(id => webLocales
    .filter(locale => isIndexableTool(id, locale.id)).map(locale => new URL(canonicalToolHref(id, locale.id), apex).href));
  const formatPaths = ['word-to-pdf','excel-to-pdf','powerpoint-to-pdf'].map(slug => apex + slug + '-en.html');
  const converterGuides = [...formatPaths, ...['office-to-pdf', 'pdf-to-pdfa', 'yaml-json'].map(slug => apex + slug + '-en.html')];
  for (const url of converterGuides) {
    const html = files.get(url.slice(apex.length));
    assert.doesNotMatch(html, /noindex/iu);
    assert.ok(html.includes('data-index-languages="en"'), url);
    assert.ok(html.includes('<link rel="canonical" href="' + url + '">'), url);
    const peers = [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/gu)];
    assert.deepEqual(peers.map(([, language, href]) => [language, href]), [['en', url], ['x-default', url]], url);
    assert.equal(isIndexableTool(url.slice(apex.length, -8), 'en'), true);
    for (const map of ['sitemap.xml', 'sitemap-priority.xml']) {
      assert.ok(files.get(map).includes('<loc>' + url + '</loc>'), url);
    }
  }
  for (const url of formatPaths) {
    const html = files.get(url.slice(apex.length));
    assert.ok(html.includes('data-office-edition="' + url.slice(apex.length, -8) + '"'), url);
    assert.ok(html.includes('<link rel="canonical" href="' + url + '">'), url);
    assert.ok(html.includes('data-tool="office-to-pdf"'), url);
  }
  assert.equal(publicPaths.length, 310);
  for (const language of ['de', 'ja', 'nl', 'pt-br', 'vi']) {
    for (const tool of ['compress-pdf', 'pdf-to-word', 'csv-to-excel', 'search-pdf']) {
      const url = new URL(canonicalToolHref(tool, language), apex).href;
      assert.ok(publicPaths.includes(url), url);
      assert.ok(files.get('sitemap-' + language + '.xml').includes('<loc>' + url + '</loc><lastmod>2026-12-19</lastmod>'), url);
    }
  }
  for (const tool of ['pdf-editor', 'json-diff']) {
    const url = new URL(canonicalToolHref(tool, 'en'), apex).href;
    const updated = tool === 'pdf-editor' ? '2026-12-20' : '2026-12-19';
    assert.ok(files.get('sitemap.xml').includes('<loc>' + url + '</loc><lastmod>' + updated + '</lastmod>'), url);
  }
  assert.equal(names(files).length, 363);
  assert.deepEqual(names(files), [...publicPaths, ...formatPaths,
    editorUrl('en'), apex + 'privacy/', apex + 'support/', apex + 'terms/', apex + 'latex-mcp/', ...learningPaths.map(path => apex + path), ...webLocales.filter(({ id }) => id !== 'en').map(({ id }) => editorUrl(id)),
    ...latexPackageReportLocales.map(({ id }) => apex + latexPackageReportFilename(id))]);
  assert.equal(account.files.get('sitemap.xml'), files.get('sitemap.xml'));
  for (const route of ['support', 'terms', 'privacy']) {
    const page = files.get(route + '/index.html');
    assert.ok(page.includes('<link rel="canonical" href="' + apex + route + '/">'));
    assert.ok(page.includes('href="../' + route + '/" aria-current="page"'));
    assert.doesNotMatch(page, /<script\b|\bnoindex\b|strata:info-/iu);
    for (const { id } of webLocales) {
      assert.ok(files.get(id === 'en' ? 'index.html' : id + '.html').includes('href="./' + route + '/"'), id + ' home ' + route);
      assert.ok((id === 'en' ? workbenchHtml : files.get(publicLatexPath(id))).includes('href="../' + route + '/"'), id + ' LaTeX ' + route);
    }
  }
  const guide = files.get('latex-mcp/index.html');
  const guideUrl = apex + 'latex-mcp/';
  assert.deepEqual([...files.keys()].filter(name => name.startsWith('latex-mcp')), ['latex-mcp/index.html']);
  const head = guide.split('</head>')[0];
  const metadataTags = html => html.match(/<(?:link|meta) [^>]*>|<title>[^<]+<\/title>/gu);
  assert.deepEqual(metadataTags(account.files.get('latex-mcp/index.html')), metadataTags(head));
  assert.match(head, /<html lang="en"/u);
  assert.deepEqual(head.match(/<link rel="canonical"[^>]*>/gu), ['<link rel="canonical" href="' + guideUrl + '">']);
  // Index and follow are the defaults. There are no language editions of this page.
  assert.doesNotMatch(head, /<meta [^>]*name="(?:robots|googlebot|bingbot)"|hreflang=|og:locale:alternate/iu);
  const guideTitle = head.match(/<title>([^<]+)<\/title>/u)[1];
  const guideSummary = head.match(/<meta name="description" content="([^"]+)">/u)[1];
  assert.ok(guideTitle.length <= 65 && guideSummary.length >= 120 && guideSummary.length <= 155);
  for (const term of ['LaTeX', 'MCP', 'Claude', 'ChatGPT', 'Cursor']) {
    assert.ok(guideTitle.includes(term) && guideSummary.includes(term), term);
  }
  assert.ok(head.includes('<meta property="og:url" content="' + guideUrl + '">'));
  assert.ok(head.includes('<meta property="og:locale" content="en_US">'));
  for (const [key, value] of [['title', guideTitle], ['description', guideSummary]]) {
    assert.ok(head.includes(`<meta property="og:${key}" content="${value}">`));
    assert.ok(head.includes(`<meta name="twitter:${key}" content="${value}">`));
  }
  const enhancement = '<script defer src="../media/fellowera-mcp-guide.js"></script>';
  assert.ok(guide.includes(enhancement));
  assert.doesNotMatch(guide.replace(enhancement, ''), /<script\b|\bnoindex\b|strata:(?:info-|mcp-)/iu);
  for (const client of ['claude', 'chatgpt', 'grok', 'claude-code', 'codex', 'vscode', 'cursor', 'gemini',
    'grok-build', 'mistral', 'perplexity', 'windsurf', 'antigravity', 'other']) {
    assert.ok(guide.includes('href="#' + client + '"'), client);
    assert.equal(guide.split(' id="' + client + '"').length, 2, client);
  }
  const manual = files.get('support/index.html');
  assert.ok(manual.includes('href="../latex-mcp/"'));
  assert.doesNotMatch(manual, /<script\b|strata:(?:manual-|info-)|\bnoindex\b/iu);
  assert.ok(files.get('sitemap-en.xml').includes('<loc>' + apex + 'support/</loc><lastmod>2026-12-26</lastmod>'));
  assert.ok(guide.includes('href="../support/"'));
  for (const { id, path } of guideChapters) {
    const target = id === 'connect' ? '../latex-mcp/#connect' : '#' + id;
    assert.ok(manual.includes('href="' + target + '"'), target);
    assert.ok(guide.includes('href="../' + path + '"'), path);
    assert.equal(manual.split(' id="' + id + '"').length, 2, id);
  }
  assert.ok(guide.includes('https://api.fellowera.com/mcp'));
  assert.ok(guide.includes('<h2 id="tools">'));
  assert.ok(guide.includes('<code>list_projects</code>'));
  assert.ok(guide.includes('<code>edit_project_files</code>'));
  for (const { id } of webLocales) {
    const home = files.get(id === 'en' ? 'index.html' : id + '.html');
    assert.match(home, /<a href="\.\/latex-mcp\/" hrefLang="en" lang="en">/iu, id + ' home MCP guide');
    const editor = id === 'en' ? workbenchHtml : files.get(publicLatexPath(id));
    assert.ok(editor.includes('href="../latex-mcp/" lang="en" hreflang="en"'), id + ' MCP guide');
  }
  const policy = files.get('privacy/index.html');
  assert.match(policy, /<h1[^>]*>FellowEra Privacy Policy<\/h1>/u);
  assert.match(policy, /<link rel="canonical" href="https:\/\/fellowera\.com\/privacy\/">/u);
  assert.doesNotMatch(policy, /<script\b|\bnoindex\b/iu);
  assert.match(files.get('index.html'), /href="\.\/privacy\/"[^>]*>Privacy Policy<\/a>/u);
  assert.match(workbenchHtml, /href="\.\.\/privacy\/"[^>]*>Privacy Policy<\/a>/u);
  for (const [id, label] of [['zh', '隐私政策'], ['zh-hant', '隱私權政策']]) {
    assert.ok(files.get(id + '.html').includes('<a class="home-privacy-link" href="./privacy/" hrefLang="en">' + label + '</a>'), id);
    assert.ok(files.get(publicLatexPath(id)).includes('<a href="../privacy/" hreflang="en">' + label + '</a>'), id);
  }
  assert.match(files.get('robots.txt'), /^Sitemap: https:\/\/fellowera\.com\/sitemap\.xml$/mu);
  assert.equal(files.get(indexNowKey + '.txt'), indexNowKey);
  assert.equal(definitions.__STRATA_PUBLIC_LATEX_WORKBENCH__, JSON.stringify(apex + 'latex/'));
  assert.equal(definitions.__STRATA_PUBLIC_SITE_NAME__, JSON.stringify('fellowera.com'));
  assert.deepEqual(workbenchTags, []);
  const shareImage = apex + 'social/fellowera-share.jpg';
  assert.ok(workbenchHtml.includes('<p>Edit and compile on your device, then download the PDF or source ZIP, all without signing in.</p>'));
  assert.ok(account.workbenchHtml.includes('Sign in to manage your online projects.</p>'));
  const localizedResources = /<div data-nosnippet>([\s\S]*?)<\/div>/u.exec(workbenchHtml)?.[0];
  assert.ok(localizedResources);
  assert.doesNotMatch(localizedResources, /<p\b/u);
  const entryBootstrap = /<script id="latex-entry-bootstrap">[\s\S]*?<\/script>/u.exec(workbenchHtml)?.[0];
  assert.ok(entryBootstrap);
  assert.doesNotMatch(workbenchHtml.replace(localizedResources, '').replace(entryBootstrap, ''), /\p{Script=Han}/u);
  assert.match(workbenchHtml, /<meta property="og:site_name" content="fellowera\.com">/u);
  assert.match(workbenchHtml, /<a href="\.\.\/">[^<]+<\/a>/u);
  assert.doesNotMatch(localizedResources, /Simplified Chinese resources/u);
  assert.match(localizedResources, /href="\.\.\/latex\/editor-zh\.html" lang="zh-CN"/u);
  assert.match(files.get('index.html'), /"name":"FellowEra","alternateName":"fellowera\.com","url":"https:\/\/fellowera\.com\/"/u);
  assert.equal(files.get('en.html'), files.get('index.html'));
  const cohorts = [...files.get('sitemap-index.xml').matchAll(/<loc>([^<]+)<\/loc>/gu)].map(([, url]) => url.slice(apex.length));
  assert.equal(cohorts.length, webLocales.length + 1);
  const urls = file => [...files.get(file).matchAll(/<loc>([^<]+)<\/loc>/gu)].map(([, url]) => url);
  assert.deepEqual(cohorts.flatMap(urls).sort(), names(files).sort());
  assert.equal([...files.get('sitemap.xml').matchAll(/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/gu)].length, 363);
  for (const [key, html] of [...account.files, ['latex/index.html', account.workbenchHtml]]) {
    if (!key.endsWith('.html')) continue;
    for (const [tag] of html.matchAll(/<a\b[^>]*href="[^"]*(?:\?|&amp;)(?:view|lesson)=[^"]*"[^>]*>/gu)) {
      assert.match(tag, /rel="[^"]*\bnofollow\b/u, key + ' ' + tag);
    }
    assert.doesNotMatch(html, /<span role="status"[^>]*>[^<]+<\/span>/u, key);
  }
  const focus = urls('sitemap-priority.xml');
  assert.equal(focus.length, 48);
  assert.ok(urls('sitemap-en.xml').includes(apex + 'unlock-pdf-en.html'));
  assert.ok(focus.includes(apex + 'latex-mcp/'));
  assert.ok(files.get('index.html').includes('href="./learn/latex/"'));
  assert.ok(files.get('index.html').includes('https://github.com/Huanz86251/fellowera'));
  assert.ok(!files.get('index.html').includes(apex + 'latex/?lang=en'));
  assert.ok(files.get('support/index.html').includes('id="local-processing"'));
  for (const [language, tools] of Object.entries(localizedGuides)) {
    for (const [id, guide] of Object.entries(tools)) {
      const filename = canonicalToolHref(id, language).slice(2);
      const page = files.get(filename);
      assert.ok(page.includes('data-guide="' + id + '" data-language="' + language + '"'), filename);
      assert.ok(page.includes('<h2>' + guide.labels.faq + '</h2>'), filename);
      assert.ok(page.includes(guide.title.slice(0, 10)), filename);
      assert.ok(!page.includes('Frequently asked questions'), filename);
      for (const slug of guide.related) assert.ok(page.includes('href="' + canonicalToolHref(slug, language) + '"'), filename);
      assert.ok(files.get('sitemap-' + language + '.xml').includes('<loc>' + apex + filename +
        '</loc><lastmod>' + toolUpdated(id, guide) + '</lastmod>'), filename);
    }
  }
  for (const url of focus) {
    const newWorkflow = [apex, apex + 'batch-compress-pdf-en.html', apex + 'latex/', apex + 'latex-word-import-en.html', ...converterGuides.filter(path => !path.endsWith('yaml-json-en.html'))].includes(url);
    const revised = url === apex + 'yaml-json-en.html' ||
      /\/(?:latex-citations|json-viewer|json-formatter|json-validator|json-diff|compress-pdf|merge-pdf|pdf-to-word|csv-to-excel)-en\.html$/u.test(url);
    const updated = url === apex + 'flatten-pdf-form-fields-en.html' ? '2026-12-29' :
      [apex + 'latex-mcp/', apex + 'learn/latex/ai-review/'].includes(url) ? '2026-12-26' :
      url.startsWith(apex + 'learn/latex/') ? '2026-12-21' :
      newWorkflow ? '2026-12-20' : revised ? '2026-12-19' :
      /\/(?:latex-[\w-]+|excel-viewer|jsonl-viewer)-en\.html$/u.test(url)
      ? '2026-12-17' : '2026-12-16';
    assert.ok(files.get('sitemap-priority.xml').includes('<loc>' + url + '</loc><lastmod>' + updated + '</lastmod>'), url);
  }
  for (const path of learningPaths) {
    const html = files.get(path + 'index.html');
    assert.ok(focus.includes(apex + path));
    assert.ok(html.includes('<link rel="canonical" href="' + apex + path + '">'));
    assert.doesNotMatch(html, /noindex|<script(?! type="application\/ld\+json">)/iu);
    const scripts = [...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/gu)];
    assert.equal(scripts.length, 1);
    const [crumbs, resource] = JSON.parse(scripts[0][1])['@graph'];
    assert.equal(crumbs['@type'], 'BreadcrumbList');
    assert.equal(crumbs.itemListElement.at(-1).item, apex + path);
    assert.equal(resource.url, apex + path);
    assert.equal(resource.dateModified, path === 'learn/latex/ai-review/' ? '2026-12-26' : '2026-12-21');
    if (path === 'learn/latex/') {
      assert.equal(resource['@type'], 'CollectionPage');
      assert.deepEqual(resource.hasPart.map(item => item.url), learningPaths.slice(1).map(item => apex + item));
      continue;
    }
    assert.equal(crumbs.itemListElement.length, 3);
    assert.equal(resource['@type'], 'LearningResource');
    assert.match(resource.timeRequired, /^PT\d+M$/u);
    assert.equal(resource.isPartOf['@id'], apex + learningPaths[0]);
    const slug = path.split('/')[2];
    assert.ok(files.get('learn/latex/index.html').includes('href="' + slug + '/"'));
    assert.ok(html.includes('href="../../../latex/?lesson=' + slug + '"'));
    assert.match(html, /href="project.zip"/u);
    assert.match(html, /href="example.pdf"/u);
    assert.match(html, /<details>/u);
  }
  const titles = new Set(), descriptions = new Set();
  for (const url of focus.filter(url => url !== apex && url !== apex + 'latex-mcp/' && !url.startsWith(apex + 'learn/latex/'))) {
    const page = url === apex + 'latex/' ? workbenchHtml : files.get(url.slice(apex.length));
    const article = page.match(/<article class="reading-guide"[^>]*>([\s\S]*?)<\/article>/u)?.[1];
    assert.ok(article && article.match(/<h2>/gu).length >= 5 && article.includes('<summary>'), url);
    const image = article.match(/<img src="([^"]+)" width="(\d+)" height="(\d+)" alt="([^"]+)" loading="lazy"/u);
    assert.ok(image && image[4].length > 20, url);
    const path = new URL(image[1], url).pathname;
    assert.ok(path.startsWith('/images/guides/'), url);
    const bytes = await readFile(new URL('../public' + path, import.meta.url));
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
    assert.ok(bytes.length < 150000, path);
    assert.ok(article.includes('support/#local-processing'), url);
    const count = article.replace(/<[^>]+>/gu, ' ').trim().split(/\s+/u).length;
    assert.ok(count >= (url.endsWith('/latex/') ? 700 : 420), url + ' ' + count);
    const title = page.match(/<title>([^<]+)<\/title>/u)[1];
    const description = page.match(/<meta name="description" content="([^"]+)"/u)[1];
    assert.ok(title.length <= 65 && description.length >= 120 && description.length <= 155, url);
    titles.add(title); descriptions.add(description);
  }
  assert.deepEqual([titles.size, descriptions.size], [38, 38]);
  for (const html of files.values()) assert.doesNotMatch(html, /href="\.\.?\/en\.html[?#"]/u);
  assert.match(files.get('pdf-editor-en.html'), /<h1>Free Online PDF Editor<\/h1>/u);
  assert.match(files.get('pdf-editor.html'), /<h1>免费在线 PDF 编辑器<\/h1>/u);
  for (const locale of webLocales) {
    const { heading, summary, access, scriptsRequired } = publicLatexCopy(locale.id);
    const editor = locale.id === 'en' ? workbenchHtml : files.get(publicLatexPath(locale.id));
    if (latexPackageReportLocales.includes(locale)) {
      const file = latexPackageReportFilename(locale.id);
      const report = files.get(file);
      assert.ok(editor.includes(`href="../${file}"`), locale.id);
      assert.ok(report.includes(`href="./${publicLatexPath(locale.id)}"`), locale.id);
      assert.ok(report.includes(`<link rel="canonical" href="${apex}${file}">`), locale.id);
      assert.doesNotMatch(report, /noindex/iu);
    } else assert.doesNotMatch(editor, /href="\.\.\/latex-package-compatibility/u);
    if (['de', 'zh', 'ja', 'nl', 'es-es', 'pt-br'].includes(locale.id)) {
      assert.ok(editor.includes('id="latex-quick-guide" data-language="' + locale.id + '"'));
      assert.ok(editor.includes('The mean is $ (12+16)/2=14 $.'));
      assert.ok(editor.includes('(12 + 18)/2 = 15'));
    }
    assert.ok(editor.includes(entryBootstrap), locale.id);
    assert.ok(editor.includes(`<html lang="${locale.tag}" dir="${locale.dir}">`), locale.id);
    if (locale.id === 'en') assert.match(editor, /<title>Online LaTeX Editor .*No Sign-up .*FellowEra<\/title>/u);
    else assert.ok(editor.includes(`<title>${heading} | FellowEra</title>`), locale.id);
    assert.ok(editor.includes(`<h1 id="latex-entry-title">${heading}</h1>`), locale.id);
    const application = JSON.parse(editor.match(/<script type="application\/ld\+json">([^<]+)<\/script>/u)[1])['@graph'][0];
    assert.deepEqual([application.description, application.url, application.inLanguage],
      [summary, editorUrl(locale.id), locale.tag]);
    assert.ok(editor.includes(`<link rel="canonical" href="${editorUrl(locale.id)}">`));
    assert.ok(editor.includes(`<meta property="og:image" content="${shareImage}">`));
    assert.ok(editor.includes(`<meta property="og:url" content="${editorUrl(locale.id)}">`));
    assert.ok(editor.includes('<meta name="twitter:card" content="summary_large_image">'));
    const text = editor.replaceAll('&#39;', "'");
    const accountEditor = (locale.id === 'en' ? account.workbenchHtml : account.files.get(publicLatexPath(locale.id))).replaceAll('&#39;', "'");
    const accountAccess = publicLatexCopy(locale.id, { accountEnabled: true }).access;
    assert.ok(accountAccess.startsWith(access + ' ') && accountAccess.length > access.length + 1, locale.id);
    const scriptNotice = '<noscript><p>' + scriptsRequired + '</p></noscript>';
    assert.ok(text.includes('<p>' + access + '</p>'), locale.id);
    assert.ok(text.includes(scriptNotice), locale.id + ' must show the JavaScript notice only when scripts are disabled');
    assert.ok(!text.replace(scriptNotice, '').includes(scriptsRequired), locale.id);
    assert.ok(accountEditor.includes('<p>' + accountAccess + '</p>'), locale.id);
    assert.equal(accountEditor.replace(accountAccess, access), text, locale.id);
    for (const alternate of webLocales) {
      assert.ok(editor.includes(`<link rel="alternate" hreflang="${alternate.searchTag}" href="${editorUrl(alternate.id)}">`));
    }
    assert.ok(editor.includes(`<link rel="alternate" hreflang="x-default" href="${editorUrl('en')}">`));
    const zipGuide = files.get(canonicalToolHref('latex-zip-to-pdf', locale.id).slice(2));
    const { messages, tools } = await copyFor(locale);
    const searchGuide = files.get(canonicalToolHref('search-pdf', locale.id).slice(2));
    const searchHelp = searchGuide.split('class="pdf-search-guide"')[1]?.split('</section>')[0];
    assert.ok(searchHelp?.includes('href="' + toolHref('ocr-pdf', locale.id) + '"'), locale.id);
    for (const key of ['Ctrl+F', '⌘F', 'F3', 'Shift+F3']) assert.ok(searchHelp.includes('>' + key + '</kbd>'), locale.id);
    const languages = new Intl.DisplayNames(locale.tag, { type: 'language' });
    for (const name of [
      messages.English ?? (locale.id === 'zh' ? '英语' : 'English'),
      messages['Simplified Chinese + English'] ?? (locale.id === 'zh' ? '简体中文和英语' : 'Simplified Chinese + English'),
      languages.of('fr'), languages.of('es'),
    ]) assert.ok(searchHelp.includes(renderToStaticMarkup(name)), locale.id + ' ' + name);
    const scanGuide = files.get(canonicalToolHref('ocr-pdf', locale.id).slice(2));
    const [, , requirements, recognize, download] = tools['ocr-pdf'];
    assert.ok(requirements.includes('128 MiB'), locale.id);
    assert.ok(scanGuide.includes(renderToStaticMarkup(createElement('li', null, requirements))), locale.id);
    for (const [step, token, label, chinese] of [
      [recognize, '{recognize}', 'Recognize scanned text', '识别扫描文字'],
      [download, '{download}', 'Download searchable PDF', '下载可搜索 PDF'],
    ]) {
      const action = messages[label] ?? (locale.id === 'zh' ? chinese : label);
      assert.deepEqual(step.match(/\{[a-z]+\}/gu), [token], locale.id);
      const rendered = renderToStaticMarkup(createElement('li', null, step.replace(token, () => action)));
      assert.ok(scanGuide.includes(rendered), locale.id + ' ' + token);
    }
    const compileStep = tools['latex-zip-to-pdf'][4];
    const log = messages['Raw log'] ?? (locale.id === 'zh' ? '查看原始日志' : 'Raw log');
    const diagnostics = messages['English diagnostics'] ?? (locale.id === 'zh' ? '英文诊断' : 'English diagnostics');
    assert.deepEqual(compileStep.match(/\{[a-z]+\}/gu)?.sort(), ['{diagnostics}', '{log}'], locale.id);
    const renderedStep = renderToStaticMarkup(createElement('li', null,
      compileStep.replace('{log}', () => log).replace('{diagnostics}', () => diagnostics)));
    const instructions = /<section class="tool-instructions"[\s\S]*?<\/section>/u.exec(zipGuide)?.[0];
    assert.ok(instructions?.includes(renderedStep), locale.id);

    const launch = latexWorkbenchHref(locale.id, undefined, workbenchBase);
    const home = files.get(toolHref(null, locale.id).slice(2) || 'index.html');
    assert.ok(home.includes(`href="${launch}"`));
    const booklet = toolHref('create-pdf-booklet', locale.id);
    const bookletHtml = files.get(booklet.slice(2));
    assert.ok(home.includes(`href="${booklet}"`), locale.id);
    assert.ok(files.get(toolHref('pdf-viewer', locale.id).slice(2)).includes(`href="${booklet}"`), locale.id);
    assert.ok(bookletHtml.includes(`<html lang="${locale.tag}" dir="${locale.dir}">`), locale.id);
    const bookletSchema = JSON.parse(bookletHtml.match(/<script type="application\/ld\+json">([^<]+)<\/script>/u)[1])['@graph'][0];
    assert.deepEqual([bookletSchema.url, bookletSchema.inLanguage, bookletSchema.isAccessibleForFree],
      [new URL(booklet, apex).href, locale.tag, true]);
    const fixed = toolHref('flatten-pdf-form-fields', locale.id);
    const fill = toolHref('fill-pdf', locale.id);
    assert.ok(home.includes(`href="${fixed}"`), locale.id);
    assert.ok(files.get(fill.slice(2)).includes(`href="${fixed}"`), locale.id);
    const fixedHtml = files.get(fixed.slice(2));
    if (locale.id === 'en') assert.ok(fixedHtml.includes('print-only, FellowEra leaves the whole field in the form'));
    assert.ok(fixedHtml.includes(`href="${fill}"`), locale.id);
    const fixedSchema = JSON.parse(fixedHtml.match(/<script type="application\/ld\+json">([^<]+)<\/script>/u)[1])['@graph'];
    assert.deepEqual(fixedSchema.map((entry) => entry['@type']), ['WebApplication', 'BreadcrumbList']);
    assert.equal(fixedSchema[0].url, new URL(fixed, apex).href);
    assert.equal(fixedSchema[0].inLanguage, locale.tag);
    assert.equal(fixedSchema[0].isAccessibleForFree, true);
    const resize = toolHref('resize-pdf-pages', locale.id);
    const resizeHtml = files.get(resize.slice(2));
    const resizeUrl = new URL(resize, apex).href;
    const resizeSchema = JSON.parse(resizeHtml.match(/<script type="application\/ld\+json">([^<]+)<\/script>/u)[1])['@graph'][0];
    assert.ok(resizeHtml.includes(`<html lang="${locale.tag}" dir="${locale.dir}">`), locale.id);
    assert.deepEqual([resizeSchema.url, resizeSchema.inLanguage, resizeSchema.isAccessibleForFree], [resizeUrl, locale.tag, true]);
    assert.ok(home.includes(`href="${resize}"`), locale.id);
    for (const neighbor of ['organize-pdf', 'crop-pdf', 'compress-pdf']) {
      const path = toolHref(neighbor, locale.id);
      assert.ok(resizeHtml.includes(`href="${path}"`), locale.id + ' ' + neighbor);
      if (neighbor !== 'compress-pdf') assert.ok(files.get(path.slice(2)).includes(`href="${resize}"`), locale.id + ' ' + neighbor);
    }
    const deletion = toolHref('delete-pdf-pages', locale.id);
    const deletionHtml = files.get(deletion.slice(2));
    const deletionSchema = JSON.parse(deletionHtml.match(/<script type="application\/ld\+json">([^<]+)<\/script>/u)[1])['@graph'][0];
    assert.ok(deletionHtml.includes(`<html lang="${locale.tag}" dir="${locale.dir}">`), locale.id);
    assert.deepEqual([deletionSchema.url, deletionSchema.inLanguage, deletionSchema.isAccessibleForFree],
      [new URL(deletion, apex).href, locale.tag, true]);
    assert.ok(home.includes(`href="${deletion}"`), locale.id);
    for (const neighbor of ['organize-pdf', 'extract-pdf-pages', 'split-pdf', 'redact-pdf']) {
      const path = toolHref(neighbor, locale.id);
      assert.ok(deletionHtml.includes(`href="${path}"`), locale.id + ' ' + neighbor);
      if (neighbor === 'organize-pdf' || neighbor === 'extract-pdf-pages') {
        assert.ok(files.get(path.slice(2)).includes(`href="${deletion}"`), locale.id + ' ' + neighbor);
      }
    }
    const quickActions = /<ul class="home-task-actions">([\s\S]*?)<\/ul>/u.exec(home)?.[1];
    assert.ok(quickActions?.includes(`href="${launch}"`));
    assert.ok(quickActions.includes(`href="${toolHref('pdf-editor', locale.id)}"`));
    for (const [id, { group, workbenchView }] of Object.entries(toolPages)) {
      const path = canonicalToolHref(id, locale.id).slice(2);
      const html = files.get(path);
      assert.ok(html.includes(`<link rel="canonical" href="${apex + path}">`));
      assert.ok(home.includes(`href="${toolHref(id, locale.id)}"`), path);
      const listed = isIndexableTool(id, locale.id);
      assert.equal(html.includes('<meta name="robots" content="noindex, follow">'), !listed, path);
      const peers = webLocales.filter(lang => isIndexableTool(id, lang.id));
      const alternates = [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/gu)]
        .map(([, tag, url]) => [tag, url]);
      assert.deepEqual(alternates, listed ? [
        ...peers.map(lang => [lang.searchTag, new URL(canonicalToolHref(id, lang.id), apex).href]),
        ['x-default', new URL(canonicalToolHref(id, 'en'), apex).href],
      ] : [], path);
      const walkthroughs = { 'pdf-editor': pdfStart, 'diagram-editor': diagramStart }[id];
      if (walkthroughs) {
        const example = walkthroughs[locale.id];
        assert.equal(example.steps.length, 3);
        for (const text of [example.heading, ...example.steps, example.result, example.example].filter(Boolean)) {
          assert.ok(html.includes(renderToStaticMarkup(text)), path);
        }
      }
      assert.ok(html.includes('<meta property="og:site_name" content="fellowera.com">'));
      assert.ok(html.includes(`<meta property="og:url" content="${apex + path}">`));
      assert.ok(html.includes(`<meta property="og:image" content="${shareImage}">`));
      assert.ok(html.includes(`href="${toolHref(null, locale.id)}#tool-directory-title"`));
      if (group === 'latex') {
        const target = latexWorkbenchHref(locale.id, workbenchView, workbenchBase).replaceAll('&', '&amp;');
        assert.ok(html.includes(`class="button primary" href="${target}"`));
      }
    }
  }
});

test('ordinary builds and private previews preserve the LaTeX entry without production discovery markers', async () => {
  for (const config of [{site:otherHost, release:'1'}, {}, {site:apex}, {site:apex, privatePreview:'1'}]) {
    const { files, definitions, workbenchHtml, workbenchTags, workbenchTemplate } = await publicPages(config);
    assert.equal(workbenchHtml, workbenchTemplate);
    assert.match(workbenchHtml, /<script id="latex-entry-bootstrap">/u);
    assert.ok(workbenchHtml.includes('<title>LaTeX Workbench | FellowEra</title>'));
    assert.ok(workbenchHtml.includes('<noscript><p lang="en">' + publicLatexCopy('en').scriptsRequired + '</p></noscript>'));
    const guide = files.get('latex-templates-ja.html');
    assert.ok(guide.includes('class="button primary" href="./latex/?lang=ja&amp;view=templates" rel="nofollow"'));
    assert.ok(guide.includes('<meta property="og:site_name" content="fellowera.com">'));
    assert.equal(definitions, undefined);
    assert.equal(files.has(indexNowKey + '.txt'), false);
    if (config.site && !config.privatePreview) {
      assert.deepEqual(names(files), [...sitemapPaths, 'word-to-pdf-en.html', 'excel-to-pdf-en.html', 'powerpoint-to-pdf-en.html', 'latex/', 'privacy/', 'support/', 'terms/', 'latex-mcp/', ...learningPaths].map((path) => new URL(path, config.site).href));
      assert.equal(workbenchTags[0].attrs.href, config.site + 'latex/');
    } else {
      assert.equal(files.has('sitemap.xml'), false);
      if (config.privatePreview) assert.deepEqual(workbenchTags[0].attrs, { name: 'robots', content: 'noindex' });
      else assert.deepEqual(workbenchTags, []);
    }
  }
});
