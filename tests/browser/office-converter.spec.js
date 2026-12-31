import { guardLocalConversions } from './converter-requests.js';
import { expect, test } from '@playwright/test';
import { BlobReader, BlobWriter, TextReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { readFile } from 'node:fs/promises';
import { Document, ExternalHyperlink, LevelFormat, Packer, Paragraph, TextRun } from 'docx';
import { PDFDocument, PDFName } from 'pdf-lib';
import { readNativePageBookmarks } from '../../src/pdf/page-extract-outline.js';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { utils, write } from 'xlsx';
import { packPresentation } from '../../src/diagram/presentation-package.js';
import { officeRoot } from '../../src/app/office/runtime.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const runtime = url => url.pathname.startsWith(officeRoot);
const officeMime = 'application/vnd.openxmlformats-officedocument.';

async function report() {
  const doc = new Document({ sections: [{ children: [
    new Paragraph({ children: [new TextRun({ text: 'Orchard survey', bold: true })] }),
    new Paragraph({ children: [new ExternalHyperlink({ link: 'https://example.invalid/field-notes',
      children: [new TextRun('Field notes')] })] }),
    new Paragraph({ text: 'Survey week 12', pageBreakBefore: true }),
  ] }] });
  return { name: 'private-field-study.docx', mimeType: officeMime + 'wordprocessingml.document', buffer: await Packer.toBuffer(doc) };
}

function budget() {
  const book = utils.book_new();
  const sheet = utils.aoa_to_sheet([
    ['Garden budget', 'Amount'], ['Tree guards', 60], ['Garden ties', 37.5],
    ['Total', { t: 'n', f: 'SUM(B2:B3)', v: 97.5, z: '0.00' }],
  ]);
  sheet['!cols'] = [{ wch: 24 }, { wch: 13 }];
  utils.book_append_sheet(book, sheet, 'Garden');
  return { name: 'private-garden.xlsx', mimeType: officeMime + 'spreadsheetml.sheet', buffer: write(book, { type: 'buffer', bookType: 'xlsx' }) };
}

async function briefing(headings = ['Field briefing', 'Next visit']) {
  const slides = headings.map((name, index) => ({
    name, images: [], links: [],
    objects: `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Heading"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="520000" y="420000"/><a:ext cx="6800000" cy="1200000"/></a:xfrm>
      <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="3200" lang="${index ? 'en-GB' : 'en-US'}"/><a:t>${name}</a:t></a:r></a:p></p:txBody></p:sp>`,
  }));
  const deck = await packPresentation({ title: 'Briefing', width: 12192000, height: 6858000, slides, images: [] },
    AbortSignal.timeout(5000));
  return { name: 'private-briefing.pptx', mimeType: officeMime + 'presentationml.presentation', buffer: Buffer.from(await deck.arrayBuffer()) };
}

async function openOffice(page, baseURL, path = '/office-to-pdf-en.html') {
  const downloads = [];
  const monitor = await guardLocalConversions(page, baseURL, /private-|Orchard|Garden/, url => {
    if (runtime(url)) downloads.push(url.pathname);
  });
  await page.goto(path);
  const pane = page.locator('.pdf-converter');
  await expect(button(pane, 'Choose an Office file')).toBeVisible();
  await expect(pane.getByRole('alert')).toHaveCount(0);
  return { pane, downloads, unexpected: await monitor() };
}

async function choose(page, pane, file) {
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(pane, 'Choose an Office file').click()]);
  await picker.setFiles(file);
}

async function downloadPdf(page, pane, name, archivePath) {
  const save = button(pane, archivePath ? 'Download PDF/A-2b' : 'Download PDF');
  await expect(save.or(pane.getByRole('alert'))).toBeVisible({ timeout: 120_000 });
  await expect(pane.getByRole('alert')).toHaveCount(0);
  await expect(pane.getByRole('link', { name: 'Preview PDF' })).toHaveAttribute('href', /^blob:/);
  const [download] = await Promise.all([page.waitForEvent('download'), save.click()]);
  expect(download.suggestedFilename()).toBe(name);
  if (archivePath) await download.saveAs(archivePath);
  return pdfText(download, archivePath);
}

async function pdfText(download, archivePath) {
  const task = getDocument({ data: new Uint8Array(await readFile(await download.path())) });
  try {
    const pdf = await task.promise;
    if (archivePath) {
      const { metadata } = await pdf.getMetadata();
      expect(metadata.get('pdfaid:part')).toBe('2');
      expect(metadata.get('pdfaid:conformance')).toBe('B');
    }
    const text = [];
    for (let index = 1; index <= pdf.numPages; index++) {
      const content = await (await pdf.getPage(index)).getTextContent();
      text.push(content.items.map(item => item.str).join(' ').replace(/\s+/g, ' '));
    }
    return text;
  } finally { await task.destroy(); }
}

test('loads LibreOffice only on conversion and preserves searchable DOCX page breaks', async ({ page, baseURL }) => {
  test.setTimeout(145_000);
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  await choose(page, pane, await report());
  await expect(button(pane, 'Convert to PDF')).toBeEnabled();
  expect(downloads).toEqual([]);
  await button(pane, 'Convert to PDF').click();
  const pages = await downloadPdf(page, pane, 'private-field-study.pdf');
  expect(pages).toEqual([expect.stringContaining('Orchard survey'), expect.stringContaining('Survey week 12')]);
  expect(downloads.length).toBeGreaterThan(0);
  expect(unexpected).toEqual([]);
  await button(pane, 'Remove file').click();
  await expect(button(pane, 'Choose an Office file')).toBeVisible();
  await expect(button(pane, 'Download PDF')).toHaveCount(0);
});

test('a workbook dropped on a phone prints its total locally', async ({ page, baseURL }) => {
  test.setTimeout(145_000);
  await page.setViewportSize({ width: 360, height: 800 });
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  const file = budget();
  await pane.evaluate((node, { name, mimeType, bytes }) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array(bytes)], name, { type: mimeType }));
    node.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  }, { name: file.name, mimeType: file.mimeType, bytes: [...file.buffer] });
  await expect(pane).toContainText(file.name);
  expect(downloads).toEqual([]);
  await button(pane, 'Convert to PDF').click();
  const prompt = pane.getByRole('dialog');
  await expect(prompt).toContainText('100 MB');
  await expect(prompt).toContainText('Wi-Fi');
  expect(downloads).toEqual([]);
  await button(prompt, 'Cancel').click();
  await expect(button(pane, 'Convert to PDF')).toBeEnabled();
  expect(downloads).toEqual([]);
  await button(pane, 'Convert to PDF').click();
  await button(prompt, 'Download and convert').click();
  const pages = await downloadPdf(page, pane, 'private-garden.pdf');
  expect(pages).toHaveLength(1);
  expect(pages[0]).toContain('Garden budget');
  expect(pages[0]).toMatch(/Total\s+97[.,]50/);
  expect(await pane.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  expect(unexpected).toEqual([]);
});

test('preserves PPTX slide order and text in the downloaded PDF', async ({ page, baseURL }) => {
  test.setTimeout(145_000);
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  await choose(page, pane, await briefing());
  expect(downloads).toEqual([]);
  await button(pane, 'Convert to PDF').click();
  const pages = await downloadPdf(page, pane, 'private-briefing.pdf');
  expect(pages).toEqual([expect.stringContaining('Field briefing'), expect.stringContaining('Next visit')]);
  expect(unexpected).toEqual([]);
});

test('exports a searchable multilingual Office archive and clears it when switching format', async ({ page, baseURL }, evidence) => {
  test.setTimeout(145_000);
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  const phrases = ['Garden glossary', 'Café, forêt, piñata', '春の庭に花が咲く', '봄 정원에 꽃이 핍니다', '春天的花园'];
  const children = phrases.map((text, index) => new Paragraph({
    children: [new TextRun({ text, font: index > 1 ? 'Noto Sans CJK SC' : 'Liberation Serif' })],
  }));
  children.push(new Paragraph({ children: [new TextRun({ text: 'Plan 📅  Bench ⌭ ⎓ ⏻ ␤', font: 'Arial' })] }));
  const doc = new Document({ sections: [{ children }] });
  await choose(page, pane, { name: 'private-glossary.docx', mimeType: officeMime + 'wordprocessingml.document',
    buffer: await Packer.toBuffer(doc) });
  await button(pane, 'PDF/A-2b').click();
  expect(downloads).toEqual([]);
  await button(pane, 'Create PDF/A-2b').click();
  const pages = await downloadPdf(page, pane, 'private-glossary-pdfa-2b.pdf', evidence.outputPath('glossary.pdf'));
  expect(pages).toHaveLength(1);
  for (const text of phrases) expect(pages[0]).toContain(text);
  // PDF content can be grouped by font. Check the actual left-to-right
  // positions, since the exporter can include every symbol but swap two.
  const task = getDocument({ data: new Uint8Array(await readFile(evidence.outputPath('glossary.pdf'))) });
  try {
    const pageOne = await (await task.promise).getPage(1);
    const { items } = await pageOne.getTextContent();
    const plan = items.find(item => item.str.trim() === 'Plan');
    const row = items.filter(item => item.transform[5] === plan.transform[5])
      .sort((a, b) => a.transform[4] - b.transform[4]);
    expect(row.map(item => item.str).join('').replace(/\s+/gu, '')).toBe('Plan📅Bench⌭⎓⏻␤');
  } finally { await task.destroy(); }
  await button(pane, 'PDF').click();
  await expect(button(pane, 'Download PDF/A-2b')).toHaveCount(0);
  await expect(button(pane, 'Convert to PDF')).toBeEnabled();
  expect(unexpected).toEqual([]);
});

test('rejects invalid files before downloading the engine and allows cancellation', async ({ page, baseURL }) => {
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  await choose(page, pane, { name: 'old.doc', mimeType: 'application/msword', buffer: Buffer.from('unsupported') });
  await expect(pane.getByRole('alert')).toContainText('Save the DOC file as DOCX');
  for (const ext of ['xls', 'ppt']) {
    await choose(page, pane, { name: 'old.' + ext, mimeType: 'application/octet-stream', buffer: Buffer.from('legacy') });
    await expect(pane.getByRole('alert')).toContainText('Save the ' + ext.toUpperCase() + ' file as ' + ext.toUpperCase() + 'X');
  }
  await choose(page, pane, { ...budget(), name: 'wrong.docx' });
  await button(pane, 'Convert to PDF').click();
  await expect(pane.getByRole('alert')).toContainText('could not be converted');
  expect(downloads).toEqual([]);
  await button(pane, 'Remove file').click();
  await choose(page, pane, await report());
  const downloading = page.waitForRequest(request => runtime(new URL(request.url())));
  await button(pane, 'Convert to PDF').click();
  await downloading;
  await button(pane, 'Cancel').click();
  await expect(button(pane, 'Convert to PDF')).toBeEnabled();
  await expect(pane.getByRole('alert')).toHaveCount(0);
  await expect(pane.getByRole('progressbar')).toHaveCount(0);
  expect(unexpected).toEqual([]);
});

test('a stalled Office engine stops the batch once and leaves each document ready for retry', async ({ page, baseURL }) => {
  const { pane, unexpected } = await openOffice(page, baseURL);
  await choose(page, pane, [await report(), budget()]);
  await page.evaluate(() => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const fetch = window.fetch;
    window.engineStarts = 0;
    let deadline;
    AbortSignal.timeout = ms => {
      if (ms !== 240000) return timeout(ms);
      deadline = new AbortController();
      return deadline.signal;
    };
    window.fetch = (url, options) => {
      if (String(url).endsWith('soffice.wasm-0.bin')) {
        window.engineStarts++;
        deadline.abort(new DOMException('Download timed out.', 'TimeoutError'));
        return Promise.reject(options.signal.reason);
      }
      return fetch(url, options);
    };
  });
  await button(pane, 'Convert to PDF').click();
  await expect(pane.getByRole('alert')).toHaveText('The local converter could not load. Check your connection and try again.');
  await expect(pane.locator('.office-entry')).toHaveCount(2);
  await expect(button(pane, 'Convert to PDF')).toBeEnabled();
  await expect(pane.getByRole('progressbar')).toHaveCount(0);
  expect(await page.evaluate(() => window.engineStarts)).toBe(1);
  expect(unexpected).toEqual([]);
});

test('keeps one readable download meter while Office assets are pending and resets it on cancel', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const { pane, unexpected } = await openOffice(page, baseURL);
  await choose(page, pane, await report());
  const held = new Set();
  const release = Promise.withResolvers();
  const origin = new URL(baseURL).origin;
  // Stall only same-origin runtime GETs. Anything else still goes through the privacy guard.
  await page.route(url => url.origin === origin && !url.search &&
    (runtime(url) || url.pathname.startsWith('/engines/pdf-edit/') || url.pathname.startsWith('/engines/office-fonts/')), async route => {
    const request = route.request();
    if (request.method() !== 'GET' || request.postData() || /private-|Orchard|Garden/.test(request.url())) return route.fallback();
    held.add(new URL(request.url()).pathname.split('/').pop());
    await release.promise;
    await route.abort();
  });
  try {
    const changes = await pane.evaluateHandle(root => {
      const labels = [];
      const observer = new MutationObserver(() => {
        const text = root.querySelector('.download-file')?.textContent;
        if (text && text !== labels.at(-1)?.text) labels.push({ text, time: performance.now() });
      });
      observer.observe(root, { childList: true, subtree: true, characterData: true });
      return { labels, observer };
    });
    await button(pane, 'Convert to PDF').click();
    await button(pane.getByRole('dialog'), 'Download and convert').click();
    const meter = pane.getByRole('progressbar');
    const name = pane.locator('.download-file');
    await expect.poll(() => held.size).toBeGreaterThan(1);
    await expect(meter).toHaveCount(1);
    await expect(name).toBeVisible();
    await expect(pane.locator('.download-bytes')).toHaveText(/^0 MB \/ \d+(?:\.\d+)? MB$/);
    await expect(meter).toHaveAttribute('aria-valuetext', /Elapsed [1-9]/);
    await expect(pane.getByText(/^Elapsed [2-9]/)).toBeVisible();
    const labels = await changes.evaluate(({ labels, observer }) => { observer.disconnect(); return labels; });
    expect(labels.length).toBeGreaterThan(0);
    for (const [index, { text, time }] of labels.entries()) {
      expect([...held].some(file => text.includes(file)), text).toBe(true);
      if (index) expect(time - labels[index - 1].time).toBeGreaterThanOrEqual(1900);
    }
    expect(await pane.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await button(pane, 'Cancel').click();
    await expect(meter).toHaveCount(0);
    await expect(name).toHaveCount(0);
    await expect(button(pane, 'Convert to PDF')).toBeEnabled();
    expect(unexpected).toEqual([]);
  } finally { release.resolve(); }
});

test('converts a reordered batch, disambiguates duplicate stems and merges in order', async ({ page, baseURL }) => {
  test.setTimeout(230_000);
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  await choose(page, pane, [
    await report(), { ...budget(), name: 'private-field-study.xlsx' }, { ...await briefing(), name: 'COMBINED.pptx' },
  ]);
  await button(pane, 'Move up private-field-study.xlsx').click();
  await expect(pane.getByRole('listitem').first()).toContainText('private-field-study.xlsx');
  const range = pane.getByRole('textbox', { name: 'Slide range' });
  await range.fill('zero');
  await expect(button(pane, 'Convert to PDF')).toBeDisabled();
  await range.fill('٢');
  expect(downloads).toEqual([]);
  await button(pane, 'Convert to PDF').click();
  const zip = button(pane, 'Download ZIP');
  await expect(zip.or(pane.getByRole('alert').first())).toBeVisible({ timeout: 200_000 });
  await expect(pane.getByRole('alert')).toHaveCount(0);
  await expect(button(pane, 'Download PDF')).toHaveCount(3);
  const parts = downloads.filter(path => path.endsWith('.bin'));
  expect(parts.length).toBeGreaterThan(0);
  expect(new Set(parts).size).toBe(parts.length);
  const [download] = await Promise.all([page.waitForEvent('download'), zip.click()]);
  const reader = new ZipReader(new BlobReader(new Blob([await readFile(await download.path())])));
  try {
    const entries = await reader.getEntries();
    const deck = await PDFDocument.load(await entries[2].getData(new Uint8ArrayWriter()));
    expect(deck.catalog.lookup(PDFName.of('Lang')).decodeText()).toBe('en-GB');
    expect(entries.map(entry => entry.filename)).toEqual([
      'private-field-study.pdf', 'private-field-study (2).pdf', 'COMBINED.pdf',
    ]);
  } finally { await reader.close(); }
  await button(pane, 'Merge PDFs').click();
  await expect(button(pane, 'Download combined PDF').or(pane.getByRole('alert').first())).toBeVisible({ timeout: 60_000 });
  await expect(pane.getByRole('alert')).toHaveCount(0);
  const [combined] = await Promise.all([page.waitForEvent('download'), button(pane, 'Download combined PDF').click()]);
  expect(combined.suggestedFilename()).toBe('combined (2).pdf');
  const text = await pdfText(combined);
  const packet = await PDFDocument.load(await readFile(await combined.path()));
  expect(packet.catalog.has(PDFName.of('StructTreeRoot'))).toBe(true);
  expect(readNativePageBookmarks(packet).map(({ title, pageNumber }) => [title, pageNumber])).toEqual([
    ['Garden', 1], ['Next visit', 4],
  ]);
  expect(text).toEqual(['Garden budget', 'Orchard survey', 'Survey week 12', 'Next visit'].map(label => expect.stringContaining(label)));
  await button(pane, 'PDF/A-2b').click();
  await expect(button(pane, 'Download combined PDF')).toHaveCount(0);
  await expect(button(pane, 'Download ZIP')).toHaveCount(0);
  expect(unexpected).toEqual([]);
});

test('rejects an oversize addition before starting Office and keeps the existing selection', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 380, height: 730 });
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  await choose(page, pane, budget());
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(pane, 'Add files').click()]);
  await picker.setFiles(Array.from({ length: 20 }, (_, index) => ({
    name: 'note-' + index + '.rtf', mimeType: 'application/rtf', buffer: Buffer.from('Example'),
  })));
  await expect(pane.getByRole('alert')).toContainText('Choose up to 20 files totaling no more than 200 MB');
  await expect(pane.getByRole('listitem')).toHaveCount(1);
  await expect(pane).toContainText('private-garden.xlsx');
  expect(downloads).toEqual([]);
  expect(unexpected).toEqual([]);
});

test('starts the dedicated Excel page in whole-sheet mode and supports print areas', async ({ page, baseURL }) => {
  const { pane, downloads, unexpected } = await openOffice(page, baseURL, '/excel-to-pdf-en.html');
  await choose(page, pane, budget());
  const fit = pane.getByRole('checkbox', { name: 'Fit each sheet to one page' });
  await expect(fit).toBeChecked();
  await expect(pane).toContainText('Hidden sheets and data outside print areas may be included.');
  await fit.uncheck();
  await expect(pane).not.toContainText('Hidden sheets and data outside print areas may be included.');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(pane, 'Add files').click()]);
  await picker.setFiles({ ...budget(), name: 'second.xlsx' });
  await expect(fit).not.toBeChecked();
  expect(downloads).toEqual([]);
  expect(unexpected).toEqual([]);
});

for (const fit of [false, true]) {
  test('sets PDF language from printed ODS cells with one page per sheet ' + (fit ? 'on' : 'off'), async ({ page, baseURL }, evidence) => {
    test.setTimeout(145_000);
    const { pane, unexpected } = await openOffice(page, baseURL);
    const mimeType = 'application/vnd.oasis.opendocument.spreadsheet';
    const ns = 'urn:oasis:names:tc:opendocument:xmlns:';
    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false, extendedTimestamp: false, dataDescriptor: false });
    await writer.add('mimetype', new TextReader(mimeType), { level: 0 });
    await writer.add('META-INF/manifest.xml', new TextReader(`<manifest:manifest xmlns:manifest="${ns}manifest:1.0">
      <manifest:file-entry manifest:full-path="/" manifest:media-type="${mimeType}"/>
      <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`));
    function row(lang, text, visibility = 'visible') {
      return `<t:table-row t:visibility="${visibility}"><t:table-cell t:style-name="${lang}" o:value-type="string">
        <text:p>${text}</text:p></t:table-cell></t:table-row>`;
    }
    const styles = [['es', 'ES'], ['de', 'DE'], ['fr', 'CA']].map(([lang, country]) =>
      `<s:style s:name="${lang}" s:family="table-cell"><s:text-properties fo:language="${lang}" fo:country="${country}"/></s:style>`);
    await writer.add('content.xml', new TextReader(`<o:document-content xmlns:o="${ns}office:1.0"
      xmlns:t="${ns}table:1.0" xmlns:text="${ns}text:1.0" xmlns:s="${ns}style:1.0" xmlns:fo="${ns}xsl-fo-compatible:1.0">
      <o:automatic-styles>${styles.join('')}</o:automatic-styles><o:body><o:spreadsheet>
      <t:table t:name="Draft" t:print="false"><t:table-column/>${row('es', 'Borrador')}</t:table>
      <t:table t:name="Review" t:print-ranges="Review.A2:Review.A3"><t:table-column/>
        ${row('es', 'Resumen')}${row('de', 'Entwurf', 'collapse')}${row('fr', 'Rapport')}
      </t:table>
      </o:spreadsheet></o:body></o:document-content>`));
    const buffer = Buffer.from(await (await writer.close()).arrayBuffer());
    await choose(page, pane, { name: 'private-briefing.ods', mimeType, buffer });
    await pane.getByRole('checkbox', { name: 'Fit each sheet to one page' }).setChecked(fit);
    await button(pane, 'Convert to PDF').click();
    const [download, pages] = await Promise.all([
      page.waitForEvent('download', { timeout: 120_000 }),
      downloadPdf(page, pane, 'private-briefing.pdf'),
    ]);
    await download.saveAs(evidence.outputPath('printed.pdf'));
    expect(pages.join(' ')).toContain('Rapport');
    expect(pages.join(' ')).not.toContain('Entwurf');
    expect(pages[0].includes('Borrador')).toBe(fit);
    expect(pages.join(' ').includes('Resumen')).toBe(fit);
    const pdf = await PDFDocument.load(await readFile(await download.path()));
    expect(pdf.catalog.get(PDFName.of('Lang')).decodeText()).toBe(fit ? 'es-ES' : 'fr-CA');
    expect(unexpected).toEqual([]);
  });
}

test('fits a wide spreadsheet on one page only by opt-in and explains the privacy trade-off', async ({ page, baseURL }) => {
  test.setTimeout(145_000);
  const { pane, unexpected } = await openOffice(page, baseURL);
  const book = utils.book_new();
  const sheet = utils.aoa_to_sheet([Array.from({ length: 20 }, (_, col) => 'Column ' + col)]);
  sheet['!cols'] = Array(20).fill({ wch: 18 });
  utils.book_append_sheet(book, sheet, 'Garden');
  await choose(page, pane, { ...budget(), buffer: write(book, { type: 'buffer', bookType: 'xlsx' }) });
  const fit = pane.getByRole('checkbox', { name: 'Fit each sheet to one page' });
  await expect(fit).not.toBeChecked();
  await fit.check();
  await expect(pane).toContainText('Hidden sheets and data outside print areas may be included.');
  await button(pane, 'Convert to PDF').click();
  const pages = await downloadPdf(page, pane, 'private-garden.pdf');
  expect(pages).toHaveLength(1);
  expect(pages[0]).toContain('Column 19');
  expect(unexpected).toEqual([]);
});

test('prints two slides per sheet without losing the odd final slide or enabling notes', async ({ page, baseURL }) => {
  test.setTimeout(145_000);
  const { pane, unexpected } = await openOffice(page, baseURL);
  await choose(page, pane, await briefing(['Field briefing', 'Next visit', 'Last slide']));
  const notes = pane.getByRole('checkbox', { name: 'Include speaker notes' });
  const handout = pane.getByRole('checkbox', { name: /Handout/ });
  await expect(handout).not.toBeChecked();
  await notes.check();
  await handout.check();
  await expect(notes).not.toBeChecked();
  await button(pane, 'Convert to PDF').click();
  const pages = await downloadPdf(page, pane, 'private-briefing-handout.pdf');
  expect(pages).toHaveLength(2);
  expect(pages[0]).toMatch(/Field briefing.*Next visit/);
  expect(pages[1]).toContain('Last slide');
  await button(pane, 'PDF/A-2b').click();
  await expect(handout).toHaveCount(0);
  await expect(notes).not.toBeChecked();
  expect(unexpected).toEqual([]);
});

test('catches reversed slide ranges before the batch starts and accepts local digits', async ({ page, baseURL }) => {
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  await choose(page, pane, await briefing());
  const range = pane.getByRole('textbox', { name: 'Slide range' });
  const convert = button(pane, 'Convert to PDF');
  for (const invalid of ['2-1', '１、３–２', '٣ − ١']) {
    await range.fill(invalid);
    await expect(range).toHaveAttribute('aria-invalid', 'true', { timeout: 2000 });
    await expect(convert).toBeDisabled();
  }
  for (const valid of ['١ – ٢', '１、２', '1-1', '']) {
    await range.fill(valid);
    await expect(convert).toBeEnabled();
  }
  expect(downloads).toEqual([]);
  expect(unexpected).toEqual([]);
});

test('stops before downloading Writer if it would wrap a Word list start', async ({ page, baseURL }) => {
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  const reference = 'census';
  const doc = new Document({
    numbering: { config: [{ reference, levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', start: 65536 }] }] },
    sections: [{ children: [new Paragraph({ text: 'Census row', numbering: { reference, level: 0 } })] }],
  });
  await choose(page, pane, { name: 'private-census.docx', mimeType: officeMime + 'wordprocessingml.document',
    buffer: await Packer.toBuffer(doc) });
  await button(pane, 'Convert to PDF').click();
  await expect(pane.getByText(/A list starts above 65,535.*convert the list numbers to text/u)).toBeVisible();
  await expect(button(pane, 'Download PDF')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await button(pane, 'Remove file').click();
  await expect(button(pane, 'Choose an Office file')).toBeVisible();
  expect(downloads).toEqual([]);
  expect(unexpected).toEqual([]);
});

test('identifies the ODT list start limit on a narrow screen before loading Writer', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const { pane, downloads, unexpected } = await openOffice(page, baseURL);
  const mimeType = 'application/vnd.oasis.opendocument.text';
  const ns = 'urn:oasis:names:tc:opendocument:xmlns:';
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await writer.add('mimetype', new TextReader(mimeType), { level: 0 });
  await writer.add('META-INF/manifest.xml', new TextReader(`<manifest xmlns="${ns}manifest:1.0"/>`));
  await writer.add('content.xml', new TextReader(`<o:document-content xmlns:o="${ns}office:1.0"
    xmlns:t="${ns}text:1.0" xmlns:s="${ns}style:1.0"><o:automatic-styles>
    <t:list-style s:name="Numbers"><t:list-level-style-number t:level="1" s:num-format="1"
      t:start-value="32768"/></t:list-style></o:automatic-styles>
    <o:body><o:text><t:list t:style-name="Numbers" t:continue-numbering="true"><t:list-item><t:p>Entry</t:p></t:list-item>
    </t:list></o:text></o:body></o:document-content>`));
  await choose(page, pane, { name: 'private-notes.odt', mimeType, buffer: Buffer.from(await (await writer.close()).arrayBuffer()) });
  await button(pane, 'Convert to PDF').click();
  const message = pane.getByRole('alert');
  await expect(message).toContainText(/A list starts above 32,767.*your ODT document/u);
  await expect(message).toBeInViewport();
  expect(await message.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  expect(downloads).toEqual([]);
  expect(unexpected).toEqual([]);
});
