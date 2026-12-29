import { expectCandidateKeys } from './composition-keys.js';
import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName, PDFString, StandardFonts, beginText, degrees, endText, moveText, setFontAndSize, showText } from 'pdf-lib';
import { TextWriter, Uint8ArrayReader, ZipReader } from '@zip.js/zip.js';
import { embedCjkFont } from '../../src/pdf/font.js';
import { replacementPng } from '../pdf-image-edit-fixture.mjs';
import { choiceFormPdf, editablePdf, numericFormPdf } from '../pdf-fixture.mjs';
import { fixedListPdf } from '../pdf-fixed-list-fixture.mjs';
import { makeFieldDescriptionFixture } from '../pdf-preflight-fixture.mjs';
import { linkedWordTablePdf, mixedWordTablePdf, rotatedBorderlessTablePdf, rotatedPartialWordLinksPdf, ruledMergeControlsPdf, scannedWordReviewPdf, scanTablePdf, suggestedTablesPdf } from '../pdf-table-fixture.mjs';
import { wordTaggedListPdf, wordTaggedTablePdf } from '../pdf-word-tagged-fixture.mjs';
import { wordCjkListScanPdf, wordVisualListPdf, wordVisualListScanPdf } from '../pdf-list-layout-fixture.mjs';
import { rasterTextPages } from './scan-fixture.js';
import { editorPdfTool, readerPdfTool } from './pdf-reader-tool.js';

const button = (where, name) => where.getByRole('button', { name, exact: true });
const wordDialog = (page) => page.getByRole('dialog', { name: 'PDF to Word', exact: true });
const preview = (dialog) => dialog.getByRole('article', { name: 'Word content preview' });
const wordTables = (page) => page.getByRole('dialog', { name: 'Review Word tables', exact: true });
const copyName = 'Inspection-handover.pdf';

async function mixedPdf(page) {
  const pdf = await PDFDocument.create();
  const normal = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const cjk = await embedCjkFont(pdf, new AbortController().signal, page.url());
  const paper = pdf.addPage([595, 842]);
  const next = pdf.addPage([595, 842]);
  const [scan] = await rasterTextPages(page, [['Field inspection notes', 'Delivery approved on 3 December', '检验结果已通过']]);
  next.drawImage(await pdf.embedPng(scan), { x: 0, y: 0, width: 595, height: 842 });
  const text = (value, x, y, size = 11, font = normal) => paper.drawText(value, { x, y, size, font });
  text('Inspection handover', 48, 777, 25, bold);
  const left = ['Scope and approvals', 'Pump station handover', 'Valve access has been released.',
    'Attach the isolation certificate.', 'Record the spool serial number.', 'Read the field notes.'];
  const right = ['Measurements and follow-up', 'Service pressure verified.', 'Retain the inspection worksheet.',
    'Forward the signed handover.', 'Open the maintenance checklist.', 'Secure the release record.'];
  [left, right].forEach((lines, column) => lines.forEach((line, i) => text(line, column ? 310 : 48, 725 - i * 24, i ? 11 : 16, i ? normal : bold)));
  const link = (value, x, y, target, font = normal) => pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link',
    Rect: [x, y - 2, x + font.widthOfTextAtSize(value, 11), y + 10], Border: [0, 0, 0], ...target }));
  const annotations = [
    link(left[5], 48, 605, { Dest: [next.ref, PDFName.of('Fit')] }),
    link(right[4], 310, 629, { A: { S: 'URI', URI: PDFString.of('https://example.com/checklist') } }),
    link('城北泵站', 187, 502, { A: { S: 'URI', URI: PDFString.of('https://example.com/site') } }, cjk),
  ];
  paper.node.set(PDFName.of('Annots'), pdf.context.obj(annotations));
  function table(y, rows) {
    const columns = [48, 178, 416, 548];
    const bottom = y - rows.length * 29;
    for (const x of columns) paper.drawLine({ start: { x, y }, end: { x, y: bottom } });
    for (let i = 0; i <= rows.length; i++) paper.drawLine({ start: { x: 48, y: y - i * 29 }, end: { x: 548, y: y - i * 29 } });
    rows.forEach((row, i) => row.forEach((cell, j) => text(cell, columns[j] + 9, y - 18 - i * 29, 11, /\p{Script=Han}/u.test(cell) ? cjk : normal)));
  }
  table(549, [['Reference', 'Location', 'Qty'], ['00007', '城北泵站', '12'], ['00012', '东侧阀门', '3']]);
  table(414, [['Group', 'Purpose', 'Qty'], ['A-01', 'Service spares', '5']]);
  paper.drawImage(await pdf.embedPng(replacementPng), { x: 125, y: 156, width: 170, height: 100 });
  return pdf.save();
}

async function openPdf(page, bytes, name = copyName) {
  await page.getByLabel('Choose a local file').setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
}

async function parts(bytes) {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(bytes)));
  try {
    const entries = await reader.getEntries();
    const extract = (name) => entries.find(({ filename }) => filename === name).getData(new TextWriter());
    return { xml: await extract('word/document.xml'), links: await extract('word/_rels/document.xml.rels'),
      numbering: await extract('word/numbering.xml'),
      images: entries.filter(({ filename }) => /^word\/media\/.+\.png$/u.test(filename)).length };
  } finally { await reader.close(); }
}

function numberedParagraphs(xml) {
  return [...xml.matchAll(/<w:p>(.*?)<\/w:p>/gu)].flatMap(([, paragraph]) => {
    const number = /<w:numPr><w:ilvl w:val="([0-9]+)"\/><w:numId w:val="([0-9]+)"\/><\/w:numPr>/u.exec(paragraph);
    if (!number) return [];
    const text = [...paragraph.matchAll(/<w:t(?: [^>]+)?>([^<]*)<\/w:t>/gu)].map(([, value]) => value).join('');
    return [{ level: Number(number[1]), id: number[2], text }];
  });
}

test('preserves all nine equally sized chapters in the downloaded Word outline', async ({ page }, proof) => {
  test.setTimeout(65_000);
  await page.goto('./?lang=en');
  const pdf = await PDFDocument.create();
  const titleFont = await pdf.embedFont(StandardFonts.HelveticaBold);
  const normal = await pdf.embedFont(StandardFonts.Helvetica);
  const chapters = Array.from({ length: 9 }, (_, index) => `Chapter ${index + 1} - page ${index + 1}`);
  for (const chapter of chapters) {
    const sheet = pdf.addPage([580, 720]);
    sheet.drawText(chapter, { x: 44, y: 670, size: 22, font: titleFont });
    for (let row = 0; row < 4; row++) sheet.drawText('This sample preserves the chapter and its paragraph order.',
      { x: 44, y: 606 - row * 27, size: 11, font: normal });
  }
  const source = await pdf.save();
  await openPdf(page, source, 'Chapter report.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  await button(word, 'Convert and preview').click();
  await expect(preview(word).getByRole('heading', { name: chapters[0] })).toBeVisible({ timeout: 32_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), button(word, 'Download Word').click()]);
  const output = await readFile(await download.path());
  const { xml } = await parts(output);
  const headings = [...xml.matchAll(/<w:p>([^]*?)<\/w:p>/gu)].flatMap(([, paragraph]) =>
    /<w:pStyle w:val="Heading1"\/>/u.test(paragraph) ?
      [...paragraph.matchAll(/<w:t(?: [^>]+)?>([^<]*)<\/w:t>/gu)].map(([, heading]) => heading) : []);
  expect(headings).toEqual(chapters);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath('chapter-report-source.pdf'), source);
    await writeFile(proof.outputPath('chapter-report-result.docx'), output);
  }
});

test('rebuilds untagged nested lists across pages and keeps headings, identifiers and table cells intact', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  const base = new URL(page.url()).origin;
  const unexpected = [];
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== base || request.method() !== 'GET')) unexpected.push(request.url());
  });
  const input = await wordVisualListPdf();
  await openPdf(page, input, 'Equipment release checklist.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  const paper = preview(word);
  const infer = word.getByLabel('Rebuild lists from page layout', { exact: true });
  await expect(infer).toBeChecked();
  await word.getByLabel('Keep source page breaks').check();
  await button(word, 'Convert and preview').click();
  const lists = paper.getByRole('list');
  await expect(lists).toHaveCount(3);
  await expect(lists.first()).toHaveAttribute('start', '4');
  await expect(paper.getByText('before returning the permit to the site lead.', { exact: false })).toBeVisible();
  await expect(paper.getByText('(a)', { exact: true })).toHaveCount(2);
  await expect(paper.getByRole('link', { name: 'Open the inspection log' })).toHaveAttribute('href', 'https://example.org/inspection-log');
  expect(await paper.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  if (process.env.STRATA_SAVE_EVIDENCE) await paper.screenshot({ path: evidence.outputPath('visual-checklist-preview.png') });

  await word.getByLabel('Preview page').selectOption('2');
  await expect(lists).toHaveCount(2);
  await expect(lists.first()).toHaveAttribute('start', '7');
  await expect(paper.getByRole('heading', { name: '1. Equipment overview', exact: true })).toBeVisible();
  await expect(paper.getByRole('heading', { name: '2. Safety sign-off', exact: true })).toBeVisible();
  await expect(paper.getByText('00047 is the original catalogue identifier.', { exact: true })).toBeVisible();
  const table = paper.getByRole('table', { name: 'Editable table' });
  await expect(table.getByRole('cell', { name: '1.', exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: '2.', exact: true })).toBeVisible();
  await button(word, 'Show original PDF').click();
  await expect(word.getByRole('img', { name: 'Original PDF page 2' })).toBeVisible();
  await button(word, 'Show Word preview').click();
  await expect(lists.first()).toHaveAttribute('start', '7');

  const downloadWord = button(word, 'Download Word');
  const [savedWord] = await Promise.all([page.waitForEvent('download'), downloadWord.press('Enter')]);
  expect(savedWord.suggestedFilename()).toBe('Equipment release checklist.docx');
  const output = await readFile(await savedWord.path());
  await expect(downloadWord).toBeFocused();
  const notice = word.getByRole('status').filter({
    hasText: 'Download requested for Equipment release checklist.docx. Check your browser downloads.',
  });
  await expect(notice).toBeVisible();
  await expect(notice.locator('bdi')).toHaveText('Equipment release checklist.docx');
  const exported = await parts(output);
  const rows = numberedParagraphs(exported.xml);
  expect(rows.map(({ level }) => level)).toEqual([0, 1, 1, 0, 1, 1, 0, 0, 0, 0, 0]);
  expect(rows[0].text).toBe('Secure the isolation point and attach the completed verification sheet before returning the permit to the site lead.');
  expect(rows.slice(6, 9).map(({ text }) => text)).toEqual(['File the approved sheet', 'Verify the closeout', 'Archive the work order']);
  expect(new Set(rows.slice(0, 9).map(({ id }) => id)).size).toBe(1);
  expect(rows[9].id).toBe(rows[10].id);
  expect(rows[9].id).not.toBe(rows[0].id);
  expect(exported.numbering).toMatch(/<w:start w:val="4"\/><w:numFmt w:val="decimal"\/>/u);
  expect(exported.numbering).toContain('<w:lvlText w:val="(%2)"/>');
  expect([...exported.xml.matchAll(/<w:p>(.*?)<\/w:p>/gu)].some(([, paragraph]) =>
    /<w:pStyle w:val="Heading[12]"\/>/u.test(paragraph) && paragraph.includes('1.') && paragraph.includes('Equipment overview'))).toBe(true);
  expect(exported.xml).toContain('00047');
  expect(exported.xml).toContain('<w:br w:type="page"/>');
  expect(exported.links).toContain('https://example.org/inspection-log');

  await button(word, 'Change conversion settings').click();
  await infer.uncheck();
  await button(word, 'Convert and preview').click();
  await expect(paper.getByText(/4\. Secure the isolation point/u)).toBeVisible();
  await expect(lists).toHaveCount(0);
  await expect(notice).toHaveCount(0);
  const literal = await download(page, word);
  expect(numberedParagraphs((await parts(literal)).xml)).toHaveLength(0);
  await button(word, 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(unexpected).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('visual-checklist.pdf'), input);
    await writeFile(evidence.outputPath('visual-checklist.docx'), output);
    await writeFile(evidence.outputPath('visual-checklist-literal.docx'), literal);
  }
});

test('restores native lists from scanned pages and keeps continued numbering after reviewing a rotated table', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  const origin = new URL(page.url()).origin;
  const unexpected = [];
  let ocrStarts = 0;
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) unexpected.push(request.url());
  });
  page.on('worker', (worker) => {
    if (new URL(worker.url()).pathname.endsWith('/engines/ocr/worker.min.js')) ocrStarts++;
  });
  const input = await wordVisualListScanPdf();
  await openPdf(page, input, 'Scanned equipment release checklist.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  const paper = preview(word);
  await word.getByLabel('Keep source page breaks').check();
  await button(word, 'Convert and preview').click();
  await expect(paper.getByRole('list')).toHaveCount(3, { timeout: 25_000 });
  await expect(paper.getByRole('list').first()).toHaveAttribute('start', '4');
  await expect(paper.getByText('(a)', { exact: true })).toHaveCount(2);
  await expect(paper.getByText(/before returning the permit to the site lead/u)).toBeVisible();
  expect(await paper.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  expect(ocrStarts).toBe(1);

  await word.getByLabel('Preview page').selectOption('2');
  await expect(paper.getByRole('list').first()).toHaveAttribute('start', '7');
  await expect(paper.locator('ul li')).toHaveCount(2);
  await expect(paper.getByRole('heading', { name: '1. Equipment overview', exact: true })).toBeVisible();
  await expect(paper.getByText(/00047 is the original catalogue identifier/u)).toBeVisible();
  const table = paper.getByRole('table', { name: 'Editable table' });
  await expect(table.getByRole('cell', { name: '1.', exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: '2.', exact: true })).toBeVisible();
  await button(word, 'Show original PDF').click();
  await expect(word.getByRole('img', { name: 'Original PDF page 2' })).toBeVisible();
  await button(word, 'Show Word preview').click();
  await button(word, 'Review scanned tables').click();
  const review = wordTables(page);
  await review.getByRole('button', { name: /Review detected table 1/u }).click();
  const releaseCell = review.getByRole('textbox', { name: 'Cell B3', exact: true });
  await expect(releaseCell).toHaveValue('Release record');
  await releaseCell.fill('Verified release record');
  await button(review, 'Apply to Word').click();
  await expect(table.getByRole('cell', { name: 'Verified release record', exact: true })).toBeVisible();
  await expect(paper.getByRole('list').first()).toHaveAttribute('start', '7');
  expect(ocrStarts).toBe(1);

  const output = await download(page, word);
  const exported = await parts(output);
  const numbered = numberedParagraphs(exported.xml);
  expect(numbered.map(({ level }) => level)).toEqual([0, 1, 1, 0, 1, 1, 0, 0, 0, 0, 0]);
  expect(new Set(numbered.slice(0, 9).map(({ id }) => id)).size).toBe(1);
  expect(numbered.slice(7, 9).map(({ text }) => text)).toEqual(['Verify the closeout', 'Archive the work order']);
  expect(exported.numbering).toContain('<w:start w:val="4"/><w:numFmt w:val="decimal"/>');
  expect(exported.numbering).toContain('<w:lvlText w:val="(%2)"/>');
  expect(exported.xml).toContain('Verified release record');
  expect(exported.xml).toContain('00047');
  if (process.env.STRATA_SAVE_EVIDENCE) await paper.screenshot({ path: evidence.outputPath('scan-list-preview.png') });

  await button(word, 'Change conversion settings').click();
  await word.getByLabel('Rebuild lists from page layout').uncheck();
  await button(word, 'Convert and preview').click();
  await word.getByLabel('Preview page').selectOption('2');
  await expect(paper.getByRole('list')).toHaveCount(0);
  await expect(paper.getByText(/7\. Verify the closeout/u)).toBeVisible();
  await expect(table.getByRole('cell', { name: 'Verified release record', exact: true })).toBeVisible();
  const literal = await download(page, word);
  expect(numberedParagraphs((await parts(literal)).xml)).toHaveLength(0);
  await button(word, 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(unexpected).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('scan-list-checklist.pdf'), input);
    await writeFile(evidence.outputPath('scan-list-checklist.docx'), output);
    await writeFile(evidence.outputPath('scan-list-literal.docx'), literal);
  }
});

test('recovers scanned Chinese enumeration marks and preserves printed periods, quotes and decimals', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  const origin = new URL(page.url()).origin;
  const unexpected = [];
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) unexpected.push(request.url());
  });
  const input = await wordCjkListScanPdf(page);
  await openPdf(page, input, 'Chinese equipment checklists.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  const paper = preview(word);
  await word.getByLabel('Recognition language').selectOption('chi_sim+eng');
  await word.getByLabel('Keep source page breaks').check();
  await button(word, 'Convert and preview').click();
  await expect(paper.getByRole('list')).toHaveCount(1, { timeout: 28_000 });
  await expect(paper.locator('.word-preview-list-label')).toHaveText(['1、', '2、', '3、']);
  await expect(paper.getByText('核对批次编号，保留原件。', { exact: true })).toBeVisible();
  const pages = word.getByLabel('Preview page');
  await pages.selectOption('2');
  await expect(paper.getByRole('list')).toHaveCount(0);
  await expect(paper).toContainText(/2\.\s*核对批次编号/u);
  await expect(paper).toContainText(/3、\s*填写检查结果/u);
  await expect(paper).toContainText('00047');
  await expect(paper).toContainText('12.50');
  await pages.selectOption('3');
  await expect(paper.locator('.word-preview-list-label')).toHaveText(['1、', '2、', '3、']);
  await expect(paper.getByText(/”\s*核对批次编号/u)).toBeVisible();
  await pages.selectOption('4');
  await expect(paper.getByRole('list')).toHaveCount(0);
  const grid = paper.getByRole('table');
  await expect(grid).toContainText('00047');
  await expect(grid).toContainText('12.50');
  await expect(grid.getByRole('columnheader').first()).toHaveText('序号');
  const cells = await grid.getByRole('cell').allTextContents();
  expect(cells.filter((_, index) => index % 2 === 0)).toEqual(['1.', '2.', '3.']);
  await pages.selectOption('5');
  await expect(paper.locator('.word-preview-list-label')).toHaveText(['1、', '2、', '3、']);
  await expect(paper.getByText('“核对批次编号，保留原件。', { exact: true })).toBeVisible();
  const wordBytes = await download(page, word);
  const exported = await parts(wordBytes);
  const numbered = numberedParagraphs(exported.xml);
  expect(numbered.slice(0, 3).map(({ text }) => text)).toEqual([
    '检查入库数量，确认记录。', '核对批次编号，保留原件。', '填写检查结果，提交报告。',
  ]);
  expect(new Set(numbered.slice(0, 3).map(({ id }) => id)).size).toBe(1);
  expect(exported.numbering).toContain('<w:lvlText w:val="%1、"/>');
  expect(exported.xml).toContain('12.50');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await pages.selectOption('1');
    await paper.screenshot({ path: evidence.outputPath('cjk-list-preview.png') });
    await writeFile(evidence.outputPath('cjk-checklists.pdf'), input);
    await writeFile(evidence.outputPath('cjk-checklists.docx'), wordBytes);
  }
  await button(word, 'Change conversion settings').click();
  await word.getByLabel('Pages to convert').fill('1,4');
  await word.getByLabel('Rebuild lists from page layout').uncheck();
  await button(word, 'Convert and preview').click();
  await expect(paper.getByRole('list')).toHaveCount(0);
  await expect(paper).toContainText(/2[.、]\s*核对批次编号，保留原件。/u);
  await pages.selectOption('4');
  expect(await grid.getByRole('cell').allTextContents()).toEqual(cells);
  await button(word, 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(unexpected).toEqual([]);
});

test('exports editable nested Word lists and resumes the source numbering when selecting pages', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  const base = new URL(page.url()).origin;
  const unexpected = [];
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== base || request.method() !== 'GET')) unexpected.push(request.url());
  });
  const input = await wordTaggedListPdf();
  await openPdf(page, input, 'Reopening checklist.pdf');
  async function convert(range) {
    await (await readerPdfTool(page, 'PDF to Word')).click();
    const dialog = wordDialog(page);
    await dialog.getByRole('textbox', { name: /Pages to convert/u }).fill(range);
    await dialog.getByLabel('Keep source page breaks').check();
    await button(dialog, 'Convert and preview').click();
    await expect(preview(dialog).getByRole('list').first()).toBeVisible();
    return dialog;
  }
  const word = await convert('2-3');
  const paper = preview(word);
  const primary = paper.getByRole('list').first();
  await expect(primary).toHaveAttribute('start', '5');
  await expect(primary.getByRole('list')).toHaveCount(1);
  await expect(primary.getByText('V.', { exact: true })).toBeVisible();
  await expect(primary.getByText('(a)', { exact: true })).toBeVisible();
  await expect(primary.getByRole('link', { name: 'Open the readings', exact: true })).toHaveAttribute('href', 'https://example.org/readings');
  expect(await paper.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  if (process.env.STRATA_SAVE_EVIDENCE) await paper.screenshot({ path: evidence.outputPath('nested-word-list.png') });
  await word.getByLabel('Preview page').selectOption('3');
  await expect(paper.getByRole('list').first()).toHaveAttribute('start', '6');
  await expect(paper.getByRole('list')).toHaveCount(2);
  await expect(paper.getByText(/00047.*Keep the literal identifier/u)).toBeVisible();
  await expect(word.getByText('Some list labels are kept as text. Check them against the original page.', { exact: true })).toBeVisible();
  await expect(paper.getByText('Stable wording after the list.', { exact: true })).toBeVisible();

  const continuous = await download(page, word);
  const { xml, links, numbering } = await parts(continuous);
  const rows = numberedParagraphs(xml);
  expect(rows.map(({ level, text }) => [level, text])).toEqual([
    [0, 'Inspect the fan'], [1, 'Measure the clearance'], [1, 'Open the readings'], [0, 'File the summary'], [0, 'Retain this loose note.'],
  ]);
  expect(new Set(rows.slice(0, 4).map(({ id }) => id)).size).toBe(1);
  expect(rows[4].id).not.toBe(rows[0].id);
  expect(numbering).toMatch(/<w:start w:val="5"\/><w:numFmt w:val="upperRoman"\/>/u);
  expect(numbering).toMatch(/<w:numFmt w:val="lowerLetter"\/>[^]*?<w:lvlText w:val="\(%2\)"\/>/u);
  expect(links).toContain('https://example.org/readings');
  expect(xml).toContain('00047');
  expect(xml).toContain('<w:br w:type="page"/>');
  expect(xml).not.toContain('Check the site');

  await button(word, 'Close dialog').click();
  const separate = await convert('1,3');
  const skipped = await download(page, separate);
  const skippedParts = await parts(skipped);
  const top = numberedParagraphs(skippedParts.xml).filter(({ level, text }) => level === 0 && !text.startsWith('Retain'));
  expect(top.map(({ text }) => text)).toEqual(['Check the site', 'File the summary']);
  expect(top[0].id).not.toBe(top[1].id);
  expect(skippedParts.numbering).toMatch(/<w:start w:val="4"\/><w:numFmt w:val="upperRoman"\/>/u);
  expect(skippedParts.numbering).toMatch(/<w:start w:val="6"\/><w:numFmt w:val="upperRoman"\/>/u);

  await button(separate, 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(unexpected).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('tagged-checklist.pdf'), input);
    await writeFile(evidence.outputPath('tagged-checklist-pages-2-3.docx'), continuous);
    await writeFile(evidence.outputPath('tagged-checklist-pages-1-and-3.docx'), skipped);
  }
});

async function download(page, dialog) {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 25_000 }), button(dialog, 'Download Word').click()]);
  expect(download.suggestedFilename()).toMatch(/\.docx$/u);
  return readFile(await download.path());
}

for (const nativeCaption of [false, true]) {
  const kind = nativeCaption ? 'mixed' : 'image-only';
  test(`checks unread ink in Word on a rotated ${kind} page`, async ({ page }, evidence) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('./?lang=en');
    const input = await wordCjkListScanPdf(page, { extendedGrid: true, interruptedDivider: true, nativeCaption });
    await openPdf(page, input, 'Faint equipment checklist.pdf');
    await (await readerPdfTool(page, 'PDF to Word')).click();
    const word = wordDialog(page);
    await word.getByLabel('Pages to convert').fill('4');
    await word.getByLabel('Recognition language').selectOption('chi_sim+eng');
    await button(word, 'Convert and preview').click();
    const notice = word.getByText(/Some table cells need a scan check/u);
    await expect(notice).toBeVisible({ timeout: 28_000 });
    await button(word, nativeCaption ? 'Review tables' : 'Review scanned tables').click();
    const review = wordTables(page);
    await review.getByRole('button', { name: /Review (detected|scanned) table 1/u }).click();
    const unread = review.getByRole('textbox', { name: 'Cell A2', exact: true });
    await expect(unread).toHaveValue('');
    await expect(unread).toHaveAttribute('placeholder', 'Check scan');
    await expect(review.getByRole('textbox', { name: 'Cell A5', exact: true })).not.toHaveAttribute('placeholder');
    await expect(review.getByRole('textbox', { name: 'Cell A6', exact: true })).not.toHaveAttribute('placeholder');
    await button(review, 'Next cell to check').click();
    await expect(unread).toBeFocused();
    const mark = review.locator('.table-active-ink');
    await button(review, 'Show on PDF').click();
    await expect(review.getByRole('region', { name: 'Source PDF page' })).toBeFocused();
    await expect(mark).toBeInViewport({ ratio: .9 });
    if (process.env.STRATA_SAVE_EVIDENCE) await review.screenshot({ path: evidence.outputPath('unread-ink-word.png') });

    await unread.fill('1.');
    if (nativeCaption) {
      const wrapped = review.getByRole('textbox', { name: 'Cell B4', exact: true });
      // Editing A2 must not erase the two lines already recognized in B4.
      await expect(wrapped).toHaveValue('保留原件\n留待归档');
    }
    await button(review, 'Apply to Word').click();
    await expect(notice).toHaveCount(0);
    await expect(preview(word).getByRole('cell', { name: '1.', exact: true })).toBeVisible();
    await expect(preview(word).getByRole('cell', { name: '003', exact: true })).toBeVisible();
    const output = await download(page, word);
    const { xml } = await parts(output);
    expect(xml.match(/<w:tbl>/gu)).toHaveLength(1);
    expect(xml.match(/<w:tr>/gu)).toHaveLength(7);
    for (const value of ['1.', '2.', '3.', '00047', '12.50', '003']) expect(xml).toContain(value);
    expect(xml).toMatch(/保留原件[^]*?<w:br\s*\/>[^]*?留待归档/u);
    if (nativeCaption) expect(xml).toContain('Native inspection footer');
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(evidence.outputPath('unread-ink.pdf'), input);
      await writeFile(evidence.outputPath('unread-ink.docx'), output);
    }
    await button(word, 'Close dialog').click();
    await button(page, 'Close file').click();
    await expect.poll(() => page.workers().length).toBe(0);
  });
}

test('corrects an uncertain scan word in the actual Word output without recognizing again', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  const input = await wordCjkListScanPdf(page);
  await openPdf(page, input, 'Chinese OCR word correction.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  await word.getByLabel('Pages to convert').fill('2');
  await word.getByLabel('Recognition language').selectOption('chi_sim+eng');
  let recognitionWorkers = 0;
  page.on('worker', (worker) => { if (worker.url().endsWith('/engines/ocr/worker.min.js')) recognitionWorkers++; });
  await button(word, 'Convert and preview').click();
  const open = button(word, 'Review scan text');
  await expect(open).toBeEnabled({ timeout: 28_000 });
  await expect(preview(word).getByRole('heading', { name: '设备检查清单', exact: true })).toBeVisible();
  await expect(preview(word).getByText('批次 00047。测量值 12.50。', { exact: true })).toBeVisible();
  await expect(preview(word)).toContainText('核对批次编号，保留原件。');
  const hasExtraGlyph = (await preview(word).innerText()).includes('提和交报告');
  const originalWorkers = recognitionWorkers;
  expect(originalWorkers).toBeGreaterThan(0);

  async function editWord() {
    await open.click();
    const review = page.getByRole('dialog', { name: 'Review scan text', exact: true });
    await expect(review.getByRole('checkbox', { name: /Only uncertain words/u })).toBeChecked();
    await review.getByRole('textbox', { name: 'Find recognized text' }).fill('编号');
    await button(review, 'Review word 编号').click();
    const corrected = review.getByRole('textbox', { name: 'Correct recognized word' });
    await expect(corrected).toBeFocused();
    await expect(review.getByRole('img', { name: 'Original scan area on PDF page 2' })).toBeVisible();
    // Some rasterizers add a low-confidence extra glyph. Correct it as well,
    // then verify the entire exported paragraph below.
    if (hasExtraGlyph) {
      await review.getByRole('textbox', { name: 'Find recognized text' }).fill('和');
      await button(review, 'Review word 和').click();
      await corrected.clear();
      await review.getByRole('textbox', { name: 'Find recognized text' }).fill('编号');
      await button(review, 'Review word 编号').click();
    }
    await corrected.fill('代号');
    return review;
  }

  await button(await editWord(), 'Cancel').click();
  await expect(open).toBeFocused();
  await expect(preview(word)).toContainText('核对批次编号，保留原件。');
  const review = await editWord();
  if (process.env.STRATA_SAVE_EVIDENCE) await review.screenshot({ path: evidence.outputPath('scan-word-review.png') });
  await button(review, 'Apply to Word').click();
  await expect(open).toBeFocused();
  await expect(preview(word)).toContainText('批次 00047。测量值 12.50。');
  await expect(preview(word)).toContainText('核对批次代号，保留原件。');
  expect(recognitionWorkers).toBe(originalWorkers);
  await open.click();
  const reopened = page.getByRole('dialog', { name: 'Review scan text', exact: true });
  await reopened.getByRole('textbox', { name: 'Find recognized text' }).fill('编号');
  await button(reopened, 'Review word 编号').click();
  await expect(reopened.getByRole('textbox', { name: 'Correct recognized word' })).toHaveValue('代号');
  await button(reopened, 'Cancel').click();
  await button(word, 'Change conversion settings').click();
  await button(word, 'Convert and preview').click();
  await expect(open).toBeEnabled({ timeout: 28_000 });
  await expect(preview(word)).toContainText('批次 00047。测量值 12.50。');
  await expect(preview(word)).toContainText('核对批次代号，保留原件。');
  expect(recognitionWorkers).toBeGreaterThan(originalWorkers);
  const output = await download(page, word);
  const { xml } = await parts(output);
  const body = [...xml.matchAll(/<w:p>(.*?)<\/w:p>/gu)].slice(1).map(([, paragraph]) => ({
    heading: paragraph.includes('<w:pStyle w:val="Heading1"/>'),
    numbered: paragraph.includes('<w:numPr>'),
    text: [...paragraph.matchAll(/<w:t(?: [^>]+)?>([^<]*)<\/w:t>/gu)].map(([, value]) => value).join(''),
  }));
  expect(body).toEqual([
    { heading: true, numbered: false, text: '设备检查清单' },
    { heading: false, numbered: false, text: '1、检查入库数量，确认记录。' },
    { heading: false, numbered: false, text: '2. 核对批次代号，保留原件。' },
    { heading: false, numbered: false, text: '3、填写检查结果，提交报告。' },
    { heading: false, numbered: false, text: '批次 00047。测量值 12.50。' },
  ]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('scan-word-source.pdf'), input);
    await writeFile(evidence.outputPath('scan-word-corrected.docx'), output);
  }
  await button(word, 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

test('keeps a filtered scan correction attached to the selected word during typing', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  const source = await wordCjkListScanPdf(page);
  await openPdf(page, source, 'Repeated word on a scanned checklist.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  await word.getByLabel('Pages to convert').fill('2');
  await word.getByLabel('Recognition language').selectOption('chi_sim+eng');
  await button(word, 'Convert and preview').click();
  const open = button(word, 'Review scan text');
  await expect(open).toBeEnabled({ timeout: 28_000 });
  const review = page.getByRole('dialog', { name: 'Review scan text', exact: true });
  const query = review.getByRole('textbox', { name: 'Find recognized text' });
  const correction = review.getByRole('textbox', { name: 'Correct recognized word' });
  await open.click();
  await query.fill('编号');
  await button(review, 'Review word 编号').click();
  await correction.fill('核对');
  await button(review, 'Apply to Word').click();
  await open.click();
  await review.getByRole('checkbox', { name: /Only uncertain words/u }).uncheck();
  await query.fill('核对');
  await expect(button(review, 'Review word 核对')).toBeVisible();
  await button(review, 'Review word 编号').click();
  await correction.press('Control+a');
  await page.keyboard.insertText('代');
  await expect(correction).toBeFocused();
  await expect(correction).toHaveValue('代');
  await expect(button(review, 'Review word 编号')).toHaveAttribute('aria-current', 'true');
  await page.keyboard.insertText('号');
  await expect(correction).toHaveValue('代号');
  await button(review, 'Previous recognized word').click();
  await expect(correction).toHaveValue('核对');
  await expect(button(review, 'Review word 编号')).toHaveCount(0);
  await expect(query).toHaveValue('核对');
  await button(review, 'Apply to Word').click();
  await expect(open).toBeFocused();
  const output = await download(page, word);
  const { xml } = await parts(output);
  const text = [...xml.matchAll(/<w:t(?: [^>]+)?>([^<]*)<\/w:t>/gu)].map(([, value]) => value).join('');
  expect(text).toContain('核对批次代号，保留原件。');
  expect(text).toContain('批次 00047。测量值 12.50。');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('scan-filter-source.pdf'), source);
    await writeFile(evidence.outputPath('scan-filter-word.docx'), output);
  }
  await button(word, 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

test('applies a missed scan glyph without changing neighboring cells in Word', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  const input = await wordCjkListScanPdf(page, { extendedGrid: true, interruptedDivider: true, missedGlyph: true, nativeCaption: true });
  await openPdf(page, input, 'Checklist with a missed glyph.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  await word.getByLabel('Pages to convert').fill('4');
  await word.getByLabel('Recognition language').selectOption('chi_sim+eng');
  await button(word, 'Convert and preview').click();
  await expect(word.getByText(/Some table cells need a scan check/u)).toBeVisible({ timeout: 28_000 });
  await button(word, 'Review tables').click();
  const review = wordTables(page);
  await review.getByRole('button', { name: /Review scanned table 1/u }).click();
  const wrapped = review.getByRole('textbox', { name: 'Cell B4', exact: true });
  const missingGlyph = '留原件\n留待归档';
  const original = await wrapped.inputValue();
  expect([missingGlyph, '件\n相\n留待归档']).toContain(original);
  await wrapped.focus();
  const suggestion = review.getByRole('group', { name: 'Suggested cell text' });
  await expect(suggestion.locator('mark')).toHaveText(original === missingGlyph ? '保' : '保留原件');
  await button(review, 'Show on PDF').click();
  await expect(review.locator('.table-active-ink')).toBeInViewport({ ratio: .9 });
  if (process.env.STRATA_SAVE_EVIDENCE) await review.screenshot({ path: evidence.outputPath('missed-glyph-word.png') });
  await button(review, 'Use suggested text').click();
  await expect(wrapped).toBeFocused();
  await expect(wrapped).toHaveValue('保留原件\n留待归档');
  await expect(suggestion).toHaveCount(0);
  await button(review, 'Apply to Word').click();
  const output = await download(page, word);
  const { xml } = await parts(output);
  expect(xml.match(/<w:tbl>/gu)).toHaveLength(1);
  expect(xml.match(/<w:tr>/gu)).toHaveLength(7);
  for (const value of ['Native inspection footer', '00047', '12.50', '003']) expect(xml).toContain(value);
  expect(xml).toMatch(/保留原件[^]*?<w:br\s*\/>[^]*?留待归档/u);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('missed-glyph-mixed.pdf'), input);
    await writeFile(evidence.outputPath('missed-glyph.docx'), output);
  }
  await button(word, 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

async function selectTable(page, dialog, [left, top, right, bottom]) {
  await dialog.getByRole('img', { name: /for selection and review/u }).waitFor();
  const { x, y, width, height } = await dialog.locator('.table-source-paper').boundingBox();
  await page.mouse.move(x + left * width, y + top * height);
  await page.mouse.down();
  await page.mouse.move(x + right * width, y + bottom * height, { steps: 10 });
  await page.mouse.up();
  await button(dialog, 'Read selected area').click();
}

test('reviews a borderless rotated table and keeps surrounding wording and other pages in Word', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const origin = new URL(page.url()).origin;
  const unexpected = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) unexpected.push(request.url());
  });
  const pdf = await PDFDocument.load(await rotatedBorderlessTablePdf());
  pdf.addPage([260, 300]).drawText('Keep the next page.', { x: 24, y: 200, size: 14 });
  const sheet = pdf.getPage(0);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const corners = ['Valve housing', 'Outdoor rated'].map((text, i) => {
    const x = 187 + i * 16;
    return [x - 11, 211, x + 3, 211 + font.widthOfTextAtSize(text, 14)];
  });
  const [upper, lower] = corners;
  sheet.node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link',
    Rect: [upper[0], upper[1], lower[2], Math.max(upper[3], lower[3])], Border: [0, 0, 0],
    QuadPoints: corners.flatMap(([left, bottom, right, top]) => [left, bottom, right, bottom, right, top, left, top]),
    A: { S: 'URI', URI: PDFString.of('https://example.org/valve') },
  }))]));
  await openPdf(page, await pdf.save(), 'Borderless register.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  await button(word, 'Convert and preview').click();
  await expect(preview(word)).toContainText('Side note outside the selection');
  await expect(preview(word).getByRole('table')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await button(word, 'Select table areas').click();
  const review = wordTables(page);
  await button(review, 'Find tables on this page').click();
  await expect(review.getByRole('button', { name: /^Review suggested table.*Code/u })).toHaveCount(1);
  await selectTable(page, review, [.07, .20, .96, .68]);
  await expect(review.getByRole('textbox', { name: 'Cell B2', exact: true })).toHaveValue('Valve housing\nOutdoor rated');
  await expect(review.getByRole('textbox', { name: 'Cell A2', exact: true })).toHaveValue('0042');
  await review.getByText('Adjust column guides', { exact: true }).click();
  await review.getByLabel('Guide 1 (%)', { exact: true }).fill('22');
  await button(review, 'Apply guides').click();
  await review.getByRole('textbox', { name: 'Cell B2', exact: true }).fill('Valve housing\n室外核对');
  expect(await review.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('reviewed-register-phone.png') });
  await button(review, 'Apply to Word').click();
  await expect(button(word, 'Edit table areas')).toBeFocused();
  await expect(preview(word).getByRole('cell', { name: /Valve housing.*室外核对/su })).toBeVisible();
  await expect(preview(word).getByRole('table').getByRole('link', { name: 'Valve housing 室外核对' }))
    .toHaveAttribute('href', 'https://example.org/valve');
  await expect(preview(word).getByText('Side note outside the selection')).toBeVisible();
  expect((await preview(word).innerText()).match(/0042/gu)).toHaveLength(1);
  await word.getByLabel('Preview page').selectOption('2');
  await expect(preview(word)).toContainText('Keep the next page.');
  await word.getByLabel('Preview page').selectOption('1');
  await button(word, 'Edit table areas').click();
  const editedCell = review.getByRole('textbox', { name: 'Cell B2', exact: true });
  await expect(editedCell).toHaveValue('Valve housing\n室外核对');
  await editedCell.fill('Do not keep this draft');
  await button(review, 'Back to Word preview').click();
  const result = await download(page, word);
  const { xml, links } = await parts(result);
  expect(xml.match(/<w:tbl>/gu)).toHaveLength(1);
  expect(xml).toMatch(/Unrelated title[\s\S]*<w:tbl>[\s\S]*0042[\s\S]*Valve housing[\s\S]*<w:br\/>[\s\S]*室外核对[\s\S]*<\/w:tbl>[\s\S]*Side note outside the selection[\s\S]*Keep the next page\./u);
  expect(xml).not.toContain('Do not keep this draft');
  expect(xml).not.toContain('Outdoor rated');
  expect(xml.match(/<w:hyperlink\b[^>]*>[\s\S]*?<\/w:hyperlink>/gu)).toHaveLength(1);
  expect(links).toContain('https://example.org/valve');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('reviewed-borderless-register.docx'), result);
    await writeFile(evidence.outputPath('source-borderless-register.pdf'), await pdf.save());
  }
  await button(word, 'Edit table areas').click();
  await button(review, 'Remove this area').click();
  await button(review, 'Apply to Word').click();
  await expect(preview(word)).toContainText('Outdoor rated');
  await expect(preview(word).getByRole('table')).toHaveCount(0);
  await button(word, 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(unexpected).toEqual([]);
});

test.describe('touch table review', () => {
  test.use({ viewport: { width: 320, height: 820 }, hasTouch: true, isMobile: true });

  test('reads and applies a Word table on the first tap after dragging the source area', async ({ page }) => {
    await page.goto('./?lang=en');
    await openPdf(page, await rotatedBorderlessTablePdf(), 'Touch register.pdf');
    await (await readerPdfTool(page, 'PDF to Word', { touch: true })).tap();
    const word = wordDialog(page);
    await button(word, 'Convert and preview').tap();
    await button(word, 'Select table areas').tap();
    const review = wordTables(page);
    const image = review.getByRole('img', { name: /for selection and review/u });
    await image.evaluate((element) => element.decode());
    const paper = review.locator('.table-source-paper');
    await paper.scrollIntoViewIfNeeded();
    const { x, y, width, height } = await paper.boundingBox();
    const point = (left, top) => ({ x: x + left * width, y: y + top * height });
    const input = await page.context().newCDPSession(page);
    try {
      await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(.07, .20)] });
      await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(.52, .44)] });
      await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(.96, .68)] });
      await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(review.locator('.table-selection')).toBeVisible();
      await button(review, 'Read selected area').tap();
      await expect(review.getByRole('textbox', { name: 'Cell B2', exact: true })).toHaveValue('Valve housing\nOutdoor rated');
      await button(review, 'Apply to Word').tap();
      await expect(preview(word).getByRole('cell', { name: '0042', exact: true })).toBeVisible();
    } finally { await input.detach(); }
  });
});

test('suggests independent table areas and converts only reviewed tables into Word', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const requests = [];
  const origin = new URL(page.url()).origin;
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) requests.push(request.url());
  });
  const source = await suggestedTablesPdf();
  await openPdf(page, source, 'Handover tables.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  const content = preview(word);
  const review = wordTables(page);
  const candidates = review.getByRole('region', { name: 'Suggested tables' });
  async function findAreas(number) {
    await word.getByLabel('Preview page').selectOption(String(number));
    await button(word, 'Select table areas').click();
    await button(review, 'Find tables on this page').click();
  }
  await button(word, 'Convert and preview').click();
  await expect(content.getByRole('table')).toHaveCount(0);
  await findAreas(1);
  await expect(candidates.getByRole('button', { name: /^Review suggested table/u })).toHaveCount(2);
  await expect(review.locator('.table-selection-suggestion')).toHaveCount(2);
  await expect(button(review, 'Apply to Word')).toBeDisabled();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('word-table-suggestions.png') });
  await candidates.getByRole('button', { name: /^Review suggested table 1.*Code/u }).click();
  await expect(review.getByRole('textbox', { name: 'Cell A2', exact: true })).toHaveValue('0042');
  await expect(review.getByRole('textbox', { name: 'Cell B4', exact: true })).toHaveValue('Tube holder\nOutdoor rated');
  await review.getByRole('textbox', { name: 'Cell B2', exact: true }).fill('Valve housing\u2028Checked\n已检验');
  await button(review, 'Apply to Word').click();
  await expect(content.getByRole('table')).toHaveCount(1);
  await expect(content.getByRole('cell').filter({ hasText: 'Checked' })).toHaveJSProperty('textContent', 'Valve housing\nChecked\n已检验');
  await expect(content.getByText('Retain this note below the first table.')).toBeVisible();
  await expect(content).toContainText('North crew');
  await findAreas(2);
  await expect(candidates.getByRole('button', { name: /^Review suggested table/u })).toHaveCount(2);
  await button(candidates, 'Review all suggestions').click();
  await expect(review.getByRole('textbox', { name: 'Cell A2', exact: true })).toHaveValue('0007');
  await button(review, 'Apply to Word').click();
  await expect(content.getByRole('table')).toHaveCount(2);
  await expect(content.getByRole('cell', { name: '0091', exact: true })).toBeVisible();
  await findAreas(3);
  await expect(review.getByText('No clear table areas found. You can draw an area.', { exact: true })).toBeVisible();
  await expect(review.locator('.table-selection-suggestion')).toHaveCount(0);
  await button(review, 'Back to Word preview').click();
  await expect(content.getByRole('table')).toHaveCount(0);
  const result = await download(page, word);
  const { xml } = await parts(result);
  expect(xml.match(/<w:tbl>/gu)).toHaveLength(3);
  expect(xml).toMatch(/Handover report[\s\S]*<w:tbl>[\s\S]*0042[\s\S]*Valve housing[\s\S]*<w:br\/>[\s\S]*Checked[\s\S]*<w:br\/>[\s\S]*已检验[\s\S]*Tube holder[\s\S]*Outdoor rated[\s\S]*<\/w:tbl>[\s\S]*Retain this note/u);
  expect(xml).toContain('Two columns of body text');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('suggested-tables.docx'), result);
    await writeFile(evidence.outputPath('suggested-table-source.pdf'), source);
  }
  await button(word, 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(requests).toEqual([]);
});

test('preserves exact external and internal links inside reviewed Word cells', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const source = await linkedWordTablePdf();
  const unexpected = [];
  const origin = new URL(page.url()).origin;
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) unexpected.push(request.url());
  });
  await openPdf(page, source, 'Linked register.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  const content = preview(word);
  await word.getByLabel('Pages to convert').fill('1-2');
  await button(word, 'Convert and preview').click();
  await expect(content.getByRole('link', { name: 'Public checklist', exact: true })).toHaveAttribute('href', 'https://example.org/checklist');
  await button(word, 'Select table areas').click();
  const review = wordTables(page);
  await button(review, 'Find tables on this page').click();
  await review.getByRole('button', { name: /^Review suggested table 1/u }).click();
  await review.getByRole('textbox', { name: 'Cell B2', exact: true }).fill('Public checklist (approved)');
  await review.getByRole('textbox', { name: 'Cell B3', exact: true }).fill('查看检验步骤');
  await button(review, 'Apply to Word').click();
  const table = content.getByRole('table', { name: 'Editable table' });
  await expect(table.getByRole('cell', { name: '0042', exact: true })).toBeVisible();
  const checklist = table.getByRole('cell', { name: 'Public checklist (approved)', exact: true });
  await expect(checklist.getByRole('link', { name: 'Public checklist', exact: true })).toHaveAttribute('href', 'https://example.org/checklist');
  await expect(table.getByRole('link', { name: 'Email a reviewer', exact: true })).toHaveAttribute('href', 'mailto:qa@example.org');
  await expect(table.getByRole('cell', { name: 'Shared wording' }).getByRole('link')).toHaveCount(0);
  await expect(table.getByRole('cell', { name: 'Appendix entry' }).getByRole('button')).toHaveCount(0);
  await expect(content.getByRole('link', { name: 'https://example.org/east', exact: true })).toBeVisible();
  await expect(content.getByRole('link', { name: 'https://example.org/west', exact: true })).toBeVisible();
  await expect(content.getByRole('link', { name: 'https://example.org/checklist', exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  const steps = button(table, '查看检验步骤');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('linked-word-cells-phone.png') });
  await steps.press('Enter');
  await expect(word.getByLabel('Preview page')).toHaveValue('2');
  await expect(word.getByRole('heading', { name: 'Review the Word content' })).toBeFocused();
  await expect(content.getByText('Inspection instructions')).toBeVisible();
  const result = await download(page, word);
  const { xml, links } = await parts(result);
  const grid = xml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/u)?.[0];
  expect(grid).toMatch(/<w:hyperlink\b[^>]*>(?:(?!<\/w:hyperlink>).)*Public checklist(?:(?!<\/w:hyperlink>).)*<\/w:hyperlink>[\s\S]*?\(approved\)/u);
  expect(grid).toMatch(/<w:hyperlink\b[^>]*w:anchor="source_page_2"[^>]*>[^<]*(?:<[^>]*>)*查看检验步骤/u);
  expect(grid).toContain('Email a reviewer');
  expect(grid.match(/<w:hyperlink\b/gu)).toHaveLength(3);
  expect(xml).toContain('w:name="source_page_2"');
  expect(xml).not.toContain('source_page_3');
  expect(links).toContain('mailto:qa@example.org');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('linked-word-source.pdf'), source);
    await writeFile(evidence.outputPath('linked-word-cells.docx'), result);
  }
  await word.getByLabel('Preview page').selectOption('1');
  await button(word, 'Edit table areas').click();
  await button(review, 'Remove row 2').click();
  await button(review, 'Apply to Word').click();
  await expect(table.getByRole('cell', { name: '0042', exact: true })).toHaveCount(0);
  await expect(button(table, '查看检验步骤')).toBeVisible();
  await expect(content.getByRole('link', { name: 'https://example.org/checklist', exact: true })).toBeVisible();
  await button(word, 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(unexpected).toEqual([]);
});

test('matches exact words in rotated ruled Word cells and stops the glyph reader on cancel', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const source = await rotatedPartialWordLinksPdf(page.url());
  await openPdf(page, source, 'Rotated link register.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  const content = preview(word);
  const glyphWorker = (worker) => /\/replacement\.worker-[^/]+\.js(?:$|\?)/u.test(worker.url());
  const wasm = /\/assets\/embedpdf-[^/]+\.wasm(?:\.gz)?(?:$|\?)/u;
  let started, release;
  const arrived = new Promise((ready) => { started = ready; });
  const hold = new Promise((ready) => { release = ready; });
  await page.route(wasm, async (route) => { started(); await hold; await route.continue().catch(() => {}); });
  try {
    await button(word, 'Convert and preview').click();
    await arrived;
    expect(page.workers().some(glyphWorker)).toBe(true);
    await button(word, 'Cancel').click();
    await expect.poll(() => page.workers().some(glyphWorker)).toBe(false);
    await expect(button(word, 'Convert and preview')).toBeEnabled();
  } finally { release(); await page.unroute(wasm); }
  await button(word, 'Convert and preview').click();
  await expect(content.getByRole('link', { name: 'safety checklist', exact: true })).toHaveAttribute('href', 'https://example.org/safety');
  const table = content.getByRole('table', { name: 'Editable table' });
  await expect(table.getByRole('cell', { name: '0042', exact: true })).toBeVisible();
  const linkedCell = table.getByRole('cell', { name: /先看\s*验收记录\s*再确认/u });
  await expect(linkedCell.getByRole('button', { name: '验收记录', exact: true })).toBeVisible();
  const drafts = table.getByRole('link', { name: 'draft', exact: true });
  await expect(drafts).toHaveCount(2);
  await expect(drafts.first()).toHaveAttribute('href', 'https://example.org/first');
  await expect(drafts.last()).toHaveAttribute('href', 'https://example.org/second');
  await expect(table.getByRole('cell', { name: 'Use shared wording to continue' }).getByRole('link')).toHaveCount(0);
  for (const address of ['https://example.org/overlap-a', 'https://example.org/overlap-b']) {
    await expect(content.getByRole('link', { name: address, exact: true })).toBeVisible();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('partial-links-phone.png') });
  await linkedCell.getByRole('button', { name: '验收记录', exact: true }).press('Enter');
  await expect(word.getByLabel('Preview page')).toHaveValue('2');
  await expect(content.getByText('Final inspection procedure')).toBeVisible();
  const result = await download(page, word);
  const { xml, links } = await parts(result);
  const grid = xml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/u)?.[0];
  expect(grid.match(/<w:hyperlink\b/gu)).toHaveLength(3);
  expect(grid).toMatch(/先看[\s\S]*<w:hyperlink\b[^>]*w:anchor="source_page_2"[^>]*>[\s\S]*验收记录[\s\S]*<\/w:hyperlink>[\s\S]*再确认/u);
  expect(links).toContain('https://example.org/second');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('rotated-partial-links-source.pdf'), source);
    await writeFile(evidence.outputPath('rotated-partial-links.docx'), result);
  }
  await button(word, 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

test('merges and splits a borderless Word table without losing a blank cell or literal identifiers', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const source = await wordTaggedTablePdf({ tagged: false });
  await openPdf(page, source, 'Harbor register without tags.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  const content = preview(word);
  await button(word, 'Convert and preview').click();
  await expect(content.getByText('Harbor Inspection Summary')).toBeVisible();
  await expect(content.getByRole('table')).toHaveCount(0);
  await button(word, 'Select table areas').click();
  const review = wordTables(page);
  await selectTable(page, review, [.085, .19, .9, .33]);
  await expect(review.getByRole('textbox', { name: 'Cell C3', exact: true })).toHaveValue('');
  const range = review.getByRole('textbox', { name: 'Cell range to merge' });
  await button(review, 'Merge cells').click();
  await expect(range).toBeFocused();
  await button(review, 'Select C1').click();
  await button(review, 'Select B1').click();
  await expect(button(review, 'Select B1')).toHaveAttribute('aria-pressed', 'true');
  await expect(review.locator('.table-active-cell')).toBeVisible();
  await button(review, 'Merge selected cells').click();
  await expect(review.getByText('Merged B1:C1', { exact: true })).toBeVisible();
  await expect(button(review, 'Merge cells')).toBeFocused();
  await button(review, 'Merge cells').click();
  await range.fill('A2:A3');
  await expectCandidateKeys(range, { key: 'Enter' });
  await expect(range).toHaveValue('A2:A3');
  await range.press('Enter');
  await expect(review.getByText('Merged A2:A3', { exact: true })).toBeVisible();
  await button(review, 'Merge cells').click();
  await range.fill('A1:B2');
  await expect(button(review, 'Merge selected cells')).toBeDisabled();
  await expect(review.getByText('Select several cells and include the full area of any existing merge.')).toBeVisible();
  await range.fill('A1:Z9');
  await expect(range).toHaveAttribute('aria-invalid', 'true');
  await button(review, 'Cancel merge selection').click();
  await button(review, 'Apply to Word').click();
  const table = content.getByRole('table', { name: 'Editable table' });
  const reading = table.getByRole('columnheader', { name: 'Readings', exact: true });
  const north = table.getByRole('cell', { name: 'North quay', exact: true });
  await expect(reading).toHaveAttribute('colspan', '2');
  await expect(north).toHaveAttribute('rowspan', '2');
  const row = table.getByRole('row', { name: '00105', exact: true });
  await expect(row.getByRole('cell')).toHaveCount(2);
  await expect(row.getByRole('cell').last()).toBeEmpty();
  await expect(content.getByText('Inspector notes remain editable after the table.')).toBeVisible();
  const merged = await download(page, word);
  const mergedXml = (await parts(merged)).xml;
  expect(mergedXml).toContain('<w:gridSpan w:val="2"/>');
  expect(mergedXml).toContain('<w:vMerge w:val="continue"/>');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await page.screenshot({ path: evidence.outputPath('harbor-merge-preview.png') });
    await writeFile(evidence.outputPath('harbor-merged-source.pdf'), source);
    await writeFile(evidence.outputPath('harbor-merged.docx'), merged);
  }
  await button(word, 'Edit table areas').click();
  await review.getByRole('textbox', { name: 'Cell A3', exact: true }).focus();
  await button(review, 'Split A2:A3').click();
  await expect(review.getByRole('textbox', { name: 'Cell A2', exact: true })).toHaveValue('North quay');
  await expect(review.getByRole('textbox', { name: 'Cell A3', exact: true })).toHaveValue('');
  await button(review, 'Back to Word preview').click();
  await expect(north).toHaveAttribute('rowspan', '2');
  await button(word, 'Edit table areas').click();
  await review.getByRole('textbox', { name: 'Cell A3', exact: true }).focus();
  await button(review, 'Split A2:A3').click();
  await review.getByRole('textbox', { name: 'Cell C1', exact: true }).focus();
  await button(review, 'Split B1:C1').click();
  await button(review, 'Apply to Word').click();
  await expect(table.locator('[rowspan],[colspan]')).toHaveCount(0);
  const split = await download(page, word);
  expect((await parts(split)).xml).not.toMatch(/<w:(gridSpan|vMerge)\b/u);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('harbor-split.docx'), split);
});

test('reviews missing table dividers without merging dotted, pale or damaged controls', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const source = await ruledMergeControlsPdf();
  await openPdf(page, source, 'Divider inspection.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  const content = preview(word);
  await button(word, 'Convert and preview').click();
  await expect(content).toContainText('Missing divider inspection');
  await expect(content.getByRole('table')).toHaveCount(0);
  await button(word, 'Select table areas').click();
  const review = wordTables(page);
  const choices = review.getByRole('region', { name: 'Suggested merges' });
  const detected = review.getByRole('button', { name: /^Review detected table 1/u });
  const widthHint = button(choices, 'Review suggested merge B1:C1');
  const heightHint = button(choices, 'Review suggested merge A2:A3');
  await detected.click();
  await expect(choices.getByRole('button')).toHaveCount(2);
  await heightHint.click();
  await expect(review.getByRole('textbox', { name: 'Cell range to merge' })).toHaveValue('A2:A3');
  await expect(review.locator('.table-active-cell')).toBeVisible();
  await expect(review.locator('.table-guide-horizontal')).toHaveCount(0);
  await button(review, 'Keep cells separate').click();
  await expect(heightHint).toHaveCount(0);
  await widthHint.click();
  const confirm = button(review, 'Merge selected cells');
  await expect(confirm).toBeFocused();
  await expect(button(review, 'Select C1')).toHaveAttribute('aria-pressed', 'true');
  await expect(review.getByText(/Marked text crosses a column guide/u)).toHaveCount(0);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('highlighted-ruled-merge.png') });
  await confirm.click();
  await expect(review.getByText(/Marked text crosses a column guide/u)).toHaveCount(0);
  await button(review, 'Apply to Word').click();
  const table = content.getByRole('table', { name: 'Editable table' });
  await expect(table.getByRole('columnheader', { name: 'Readings and methods' })).toHaveAttribute('colspan', '2');
  await expect(table.locator('[rowspan]')).toHaveCount(0);

  await button(word, 'Edit table areas').click();
  await expect(choices).toHaveCount(0);
  await button(review, 'Merge cells').click();
  await review.getByRole('textbox', { name: 'Cell range to merge' }).fill('A2:A3');
  await confirm.click();
  await button(review, 'Apply to Word').click();
  await expect(table.getByRole('cell', { name: 'North quay' })).toHaveAttribute('rowspan', '2');
  const blank = table.getByRole('row', { name: '00105', exact: true }).getByRole('cell').last();
  await expect(blank).toBeEmpty();

  for (const [index, title] of ['Dotted', 'Pale', 'Damaged'].entries()) {
    await word.getByLabel('Preview page').selectOption(String(index + 2));
    await expect(content).toContainText(title + ' divider inspection');
    await button(word, 'Select table areas').click();
    if (title === 'Pale') await selectTable(page, review, [.07, .16, .93, .38]);
    else await detected.click();
    await expect(review.getByRole('textbox', { name: 'Cell C1', exact: true })).toHaveValue('');
    await expect(choices).toHaveCount(0);
    await button(review, 'Back to Word preview').click();
  }
  const docx = await download(page, word);
  const { xml } = await parts(docx);
  expect(xml.match(/<w:tbl>/gu)).toHaveLength(4);
  expect(xml.match(/<w:gridSpan w:val="2"\/>/gu)).toHaveLength(1);
  expect(xml.match(/<w:vMerge w:val="continue"\/>/gu)).toHaveLength(1);
  expect(xml.match(/00105/gu)).toHaveLength(4);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('reviewed-divider-source.pdf'), source);
    await writeFile(evidence.outputPath('reviewed-divider-controls.docx'), docx);
  }
  await button(word, 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

test.describe('Touch Word merge', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('accepts one suggested two-dimensional range on a rotated page and keeps its three links', async ({ page }, evidence) => {
    await page.goto('./?lang=en');
    const source = await rotatedPartialWordLinksPdf(page.url(), { merged: true });
    await openPdf(page, source, 'Rotated table with missing dividers.pdf');
    await (await readerPdfTool(page, 'PDF to Word', { touch: true })).tap();
    const word = wordDialog(page);
    await button(word, 'Convert and preview').tap();
    await expect(preview(word)).toContainText('See safety checklist before start');
    await button(word, 'Select table areas').tap();
    const review = wordTables(page);
    await review.getByRole('button', { name: /^Review detected table 1/u }).tap();
    const candidate = button(review, 'Review suggested merge A2:B3');
    await expect(candidate).toBeVisible();
    await candidate.tap();
    await expect(review.getByRole('textbox', { name: 'Cell range to merge' })).toHaveValue('A2:B3');
    await expect(button(review, 'Select B3')).toHaveAttribute('aria-pressed', 'true');
    await expect(review.locator('.table-active-cell')).toBeVisible();
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('rotated-suggestion-touch.png') });
    await button(review, 'Merge selected cells').tap();
    await button(review, 'Apply to Word').tap();
    const cell = preview(word).locator('td[colspan="2"][rowspan="2"]');
    const links = cell.getByRole('link', { name: 'draft', exact: true });
    await expect(links.nth(0)).toHaveAttribute('href', 'https://example.org/first');
    await expect(links.nth(1)).toHaveAttribute('href', 'https://example.org/second');
    await button(cell, '验收记录').tap();
    await expect(word.getByLabel('Preview page')).toHaveValue('2');
    const docx = await download(page, word);
    const { xml } = await parts(docx);
    expect(xml.match(/<w:gridSpan w:val="2"\/>/gu)).toHaveLength(2);
    expect(xml).toContain('<w:vMerge w:val="continue"/>');
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(evidence.outputPath('rotated-suggestion-source.pdf'), source);
      await writeFile(evidence.outputPath('rotated-suggestion.docx'), docx);
    }
    await button(word, 'Close dialog').tap();
    await button(page, 'Close file').tap();
    await expect.poll(() => page.workers().length).toBe(0);
  });

  test('reviews a detected grid and preserves its independent links in a two-dimensional merge', async ({ page }, evidence) => {
    await page.goto('./?lang=en');
    const source = await rotatedPartialWordLinksPdf(page.url());
    const origin = new URL(page.url()).origin;
    const unexpected = [];
    page.on('request', (request) => {
      if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) unexpected.push(request.url());
    });
    await openPdf(page, source, 'Rotated register for merging.pdf');
    await (await readerPdfTool(page, 'PDF to Word', { touch: true })).tap();
    const word = wordDialog(page);
    await button(word, 'Convert and preview').tap();
    const table = preview(word).getByRole('table', { name: 'Editable table' });
    const count = table.getByRole('columnheader', { name: 'Count', exact: true });
    await expect(count).toBeVisible();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await count.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return new Set([...range.getClientRects()].map((rect) => rect.y)).size;
      })).toBe(1);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await button(word, 'Select table areas').tap();
    const review = wordTables(page);
    await review.getByRole('button', { name: /^Review detected table 1/u }).tap();
    await expect(review.getByRole('textbox', { name: 'Cell A2', exact: true })).toHaveValue('0042');
    await button(review, 'Merge cells').tap();
    await button(review, 'Select A2').tap();
    await button(review, 'Select B3').tap();
    await button(review, 'Merge selected cells').tap();
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('rotated-merge-review.png') });
    await button(review, 'Apply to Word').tap();
    const merged = table.locator('td[colspan="2"][rowspan="2"]');
    await expect(merged).toContainText('0042');
    await expect(merged).toContainText('9345');
    await expect(merged.getByRole('link', { name: 'draft', exact: true }).first()).toHaveAttribute('href', 'https://example.org/first');
    await expect(merged.getByRole('link', { name: 'draft', exact: true }).last()).toHaveAttribute('href', 'https://example.org/second');
    await expect(table.getByRole('cell', { name: '14', exact: true })).toBeVisible();
    await expect(table.getByRole('cell', { name: '8', exact: true })).toBeVisible();
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('rotated-merge-phone.png') });
    await button(merged, '验收记录').tap();
    await expect(word.getByLabel('Preview page')).toHaveValue('2');
    const docx = await download(page, word);
    const { xml, links } = await parts(docx);
    const grid = xml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/u)?.[0];
    expect(grid).toContain('<w:vMerge w:val="continue"/>');
    expect(grid.match(/<w:gridSpan w:val="2"\/>/gu)).toHaveLength(2);
    expect(grid.match(/<w:hyperlink\b/gu)).toHaveLength(3);
    expect(links).toContain('https://example.org/second');
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await writeFile(evidence.outputPath('rotated-merge-source.pdf'), source);
      await writeFile(evidence.outputPath('rotated-merge.docx'), docx);
    }
    await button(word, 'Close dialog').tap();
    await button(page, 'Close file').tap();
    await expect.poll(() => page.workers().length).toBe(0);
    expect(unexpected).toEqual([]);
  });
});

test('adds separate reviewed areas in the editor and protects the existing tagged table', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const pdf = await PDFDocument.load(await wordTaggedTablePdf());
  const sheet = pdf.getPage(0);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const tables = [
    { y: 426, rows: [['ID', 'Result', 'Units'], ['00310', 'Local check', '5'], ['00324', 'Field check', '7']] },
    { y: 267, rows: [['A015', 'Log item', '8'], ['A026', 'Extra item', '9'], ['A035', 'Remove from export', '5']] },
  ];
  for (const { y, rows } of tables) rows.forEach((row, index) => row.forEach((text, col) =>
    sheet.drawText(text, { x: [65, 238, 463][col], y: y - index * 23, size: 12, font })));
  await openPdf(page, await pdf.save(), 'Harbor work register.pdf');
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  await (await editorPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  await button(word, 'Convert and preview').click();
  const content = preview(word);
  await expect(content.getByRole('table')).toHaveCount(1);
  await button(word, 'Select table areas').click();
  const review = wordTables(page);
  await selectTable(page, review, [.08, .182, .92, .323]);
  await button(review, 'Apply to Word').click();
  await expect(review.getByRole('alert')).toContainText('overlaps a table that is already included');
  await button(review, 'Back to Word preview').click();
  await expect(content.getByRole('columnheader', { name: 'Readings' })).toHaveAttribute('colspan', '2');
  await button(word, 'Select table areas').click();
  await selectTable(page, review, [.09, .444, .89, .531]);
  await expect(review.getByRole('textbox', { name: 'Cell A2', exact: true })).toHaveValue('00310');
  await button(review, 'Add table area').click();
  await selectTable(page, review, [.09, .639, .89, .738]);
  await expect(review.getByRole('textbox', { name: 'Cell A1', exact: true })).toHaveValue('A015');
  await review.getByLabel('First row is a header').uncheck();
  await button(review, 'Remove row 3').click();
  await review.getByLabel('Table to review').selectOption({ label: 'Table 1 · 3 × 3' });
  await expect(review.getByRole('textbox', { name: 'Cell A2', exact: true })).toHaveValue('00310');
  await button(review, 'Apply to Word').click();
  await expect(content.getByRole('table')).toHaveCount(3);
  await expect(content.getByRole('rowheader', { name: 'North quay' })).toHaveAttribute('rowspan', '2');
  await expect(content.getByRole('table').last().getByRole('cell', { name: 'A015' })).toBeVisible();
  await expect(content.getByText('Remove from export')).toHaveCount(0);
  await expect(content.getByRole('link', { name: 'Inspection brief' })).toHaveAttribute('href', 'https://example.org/inspection');
  const result = await download(page, word);
  const { xml } = await parts(result);
  expect(xml.match(/<w:tbl>/gu)).toHaveLength(3);
  expect(xml.match(/<w:tblHeader\/>/gu)).toHaveLength(2);
  expect(xml).not.toContain('Remove from export');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('reviewed-and-tagged-tables.docx'), result);
});

test('reconstructs a borderless tagged table with native merges and readable surrounding paragraphs', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const origin = new URL(page.url()).origin;
  const unexpected = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) unexpected.push(request.url());
  });
  await openPdf(page, await wordTaggedTablePdf(), 'Harbor-tagged.pdf');
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('PDF to Word');
  await finder.getByRole('combobox').press('Enter');
  const dialog = wordDialog(page);
  await button(dialog, 'Convert and preview').click();
  const table = preview(dialog).getByRole('table', { name: 'Editable table' });
  await expect(table).toBeVisible({ timeout: 20_000 });
  await expect(table.getByRole('columnheader', { name: 'Readings' })).toHaveAttribute('colspan', '2');
  await expect(table.getByRole('rowheader', { name: 'North quay' })).toHaveAttribute('rowspan', '2');
  await expect(table.getByRole('row').nth(2).getByRole('cell').last()).toBeEmpty();
  await expect(table.getByRole('cell', { name: '00105', exact: true })).toBeVisible();
  const text = await preview(dialog).innerText();
  expect(text.indexOf('morning equipment checks.')).toBeGreaterThan(-1);
  expect(text.indexOf('morning equipment checks.')).toBeLessThan(text.indexOf('North quay'));
  expect(text.indexOf('North quay')).toBeLessThan(text.indexOf('Inspector notes remain editable'));
  expect(text.match(/North quay/gu)).toHaveLength(1);
  await expect(preview(dialog).getByRole('link', { name: 'Inspection brief' }))
    .toHaveAttribute('href', 'https://example.org/inspection');
  await button(dialog, 'Show original PDF').click();
  await expect(dialog.getByRole('img', { name: 'Original PDF page 1' })).toBeVisible();
  await button(dialog, 'Show Word preview').click();
  await expect(table).toBeVisible();
  const result = await download(page, dialog);
  const { xml, links } = await parts(result);
  expect(xml.match(/<w:tbl>/gu)).toHaveLength(1);
  expect(xml).toContain('<w:gridSpan w:val="2"/>');
  expect(xml).toContain('<w:vMerge w:val="restart"/>');
  expect(xml).toContain('<w:vMerge w:val="continue"/>');
  expect(xml).toMatch(/morning equipment checks\.[\s\S]*<w:tbl>[\s\S]*00105[\s\S]*<\/w:tbl>[\s\S]*Inspector notes remain editable/u);
  expect(links).toContain('https://example.org/inspection');
  expect(unexpected).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('editable-harbor-table.docx'), result);
});

test('converts a bilingual report with two grids, original image, links and a scan into editable Word', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const origin = new URL(page.url()).origin;
  const unexpected = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) unexpected.push(request.url());
  });
  await openPdf(page, await mixedPdf(page));
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const dialog = wordDialog(page);
  await dialog.getByLabel('Recognition language').selectOption('chi_sim+eng');
  await button(dialog, 'Convert and preview').click();
  await expect(preview(dialog).getByRole('table')).toHaveCount(2);
  await expect(preview(dialog).getByRole('cell', { name: '00007', exact: true })).toBeVisible();
  await expect(preview(dialog).getByRole('cell', { name: '城北泵站', exact: true })).toBeVisible();
  await expect(preview(dialog).getByRole('table').first().getByRole('link', { name: '城北泵站', exact: true }))
    .toHaveAttribute('href', 'https://example.com/site');
  await expect(preview(dialog).getByRole('link', { name: 'Open the maintenance checklist.' })).toHaveAttribute('href', 'https://example.com/checklist');
  await expect(preview(dialog).getByRole('img', { name: 'Image from PDF page 1' })).toBeVisible();
  const reading = await preview(dialog).innerText();
  expect(reading.indexOf('Record the spool serial number.')).toBeLessThan(reading.indexOf('Measurements and follow-up'));
  expect(reading.indexOf('Secure the release record.')).toBeLessThan(reading.indexOf('Reference'));
  await button(preview(dialog), 'Read the field notes.').click();
  await expect(dialog.getByLabel('Preview page')).toHaveValue('2');
  await expect(preview(dialog).getByText(/检验结果已通过/)).toBeVisible();
  await button(dialog, 'Show original PDF').click();
  await expect(dialog.getByRole('img', { name: 'Original PDF page 2' })).toBeVisible();
  const result = await download(page, dialog);
  const { xml, links, images } = await parts(result);
  expect(xml.match(/<w:tbl>/gu)).toHaveLength(2);
  expect(xml).toContain('检验结果已通过');
  expect(xml).toContain('Text recognized from PDF page 2');
  expect(xml).toContain('w:anchor="source_page_2"');
  expect(links).toContain('https://example.com/checklist');
  expect(links).toContain('https://example.com/site');
  expect(images).toBe(1);
  expect(unexpected).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('editable-inspection.docx'), result);
});

test('reviews a cropped rotated scan and exports corrected Word cells and original spans', async ({ page }, evidence) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(source, options) {
        const asset = new URL(source, location.href);
        super(source, options);
        if (!asset.pathname.endsWith('/engines/ocr/worker.min.js')) return;
        this.addEventListener('message', ({ data }) => {
          if (data.action !== 'recognize' || data.status !== 'resolve') return;
          // Exercise uncertain-cell navigation with real OCR text and positions.
          for (const block of data.data.blocks ?? []) for (const paragraph of block.paragraphs ?? []) {
            for (const line of paragraph.lines ?? []) for (const word of line.words ?? []) {
              if (word.text.trim() === '00105') word.confidence = 50;
            }
          }
        });
      }
    };
  });
  await page.goto('./?lang=en');
  const source = await scannedWordReviewPdf(page);
  let ocrStarts = 0;
  const unexpected = [];
  const origin = new URL(page.url()).origin;
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) unexpected.push(request.url());
  });
  page.on('worker', (worker) => {
    if (new URL(worker.url()).pathname.endsWith('/engines/ocr/worker.min.js')) ocrStarts++;
  });
  await openPdf(page, source, 'Field scan register.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  await word.getByLabel('Keep source page breaks').check();
  await button(word, 'Convert and preview').click();
  await expect(preview(word).getByText('Field scan register', { exact: true })).toBeVisible({ timeout: 25_000 });
  await expect(preview(word).getByText('00105', { exact: true })).toBeVisible();
  await expect(preview(word).getByRole('table')).toHaveCount(0);
  expect(ocrStarts).toBe(1);
  await button(word, 'Review scanned tables').click();
  const review = wordTables(page);
  await review.getByRole('button', { name: /Review detected table 1/u }).click();
  const corrected = review.getByRole('textbox', { name: 'Cell B3', exact: true });
  await expect(corrected).toHaveValue('00105');
  await button(review, 'Next cell to check').click();
  await expect(corrected).toBeFocused();
  await expect(review.locator('.table-active-cell')).toBeVisible();
  await corrected.fill('00106');
  await expect(button(review, 'Next cell to check')).toHaveCount(0);
  for (const range of ['B1:C1', 'A2:A3']) {
    await button(review, 'Review suggested merge ' + range).click();
    await button(review, 'Merge selected cells').click();
  }
  await expect(review.getByRole('textbox', { name: 'Cell C3', exact: true })).toHaveValue('');
  await button(review, 'Apply to Word').click();
  await expect(button(word, 'Review scanned tables')).toBeFocused();
  await expect(preview(word).getByRole('columnheader', { name: 'Readings', exact: true })).toHaveAttribute('colspan', '2');
  await expect(preview(word).getByRole('cell', { name: 'North quay', exact: true })).toHaveAttribute('rowspan', '2');
  await expect(preview(word).getByText('Keep the independent blank reading.', { exact: true })).toBeVisible();
  expect(ocrStarts).toBe(1);
  await button(word, 'Review scanned tables').click();
  await expect(corrected).toHaveValue('00106');
  await corrected.fill('00999');
  await button(review, 'Back to Word preview').click();
  await expect(preview(word).getByRole('cell', { name: '00106', exact: true })).toBeVisible();
  await word.getByLabel('Preview page').selectOption('2');
  await expect(preview(word).getByText('Native control page remains unchanged.', { exact: true })).toBeVisible();
  const output = await download(page, word);
  const { xml } = await parts(output);
  expect(xml.match(/<w:tbl>/gu)).toHaveLength(1);
  expect(xml.match(/<w:tr>/gu)).toHaveLength(4);
  expect(xml).toMatch(/w:gridSpan w:val="2"/u);
  expect(xml).toMatch(/w:vMerge w:val="restart"/u);
  for (const value of ['00047', '00106', '00236']) expect(xml).toContain(value);
  for (const rejected of ['00105', '00999']) expect(xml).not.toContain(rejected);
  expect(xml).toContain('Native control page remains unchanged.');
  expect(unexpected).toEqual([]);
  await button(word, 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('rotated-scanned-register.pdf'), source);
    await writeFile(evidence.outputPath('reviewed-scan-register.docx'), output);
  }
});

test('reviews a scanned table on a rotated mixed page while retaining native text, link and artwork', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const source = await mixedWordTablePdf(page);
  let ocr = 0;
  const origin = new URL(page.url()).origin;
  const unexpected = [];
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) unexpected.push(request.url());
  });
  page.on('worker', (worker) => { if (worker.url().endsWith('/engines/ocr/worker.min.js')) ocr++; });
  await openPdf(page, source, 'Mixed scan register.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  await button(word, 'Convert and preview').click();
  const content = preview(word);
  const tables = content.getByRole('table');
  await expect(tables).toHaveCount(2, { timeout: 25_000 });
  await expect(tables.first().getByRole('cell', { name: '00047', exact: true })).toBeVisible();
  await expect(tables.last().getByRole('cell', { name: 'A117', exact: true })).toBeVisible();
  await expect(content.getByRole('link', { name: 'Open the inventory record' })).toHaveAttribute('href', 'https://example.org/warehouse');
  await expect(content.getByText('SIGNED-493', { exact: true })).toHaveCount(1);
  await expect(content.getByRole('img').first()).toBeVisible();
  expect(ocr).toBe(1);
  await button(word, 'Review tables').click();
  const review = wordTables(page);
  await review.getByRole('button', { name: /Review scanned table \d/u }).click();
  const first = review.getByRole('textbox', { name: 'Cell A2', exact: true });
  await expect(first).toHaveValue('A117');
  await first.fill('A119');
  await expect(review.getByRole('textbox', { name: 'Cell C3', exact: true })).toHaveValue('');
  await button(review, 'Apply to Word').click();
  await expect(tables.last().getByRole('cell', { name: 'A119', exact: true })).toBeVisible();
  expect(ocr).toBe(1);
  const scanOption = word.getByLabel('Recognize text on scanned pages and tables');
  await button(word, 'Change conversion settings').click();
  await scanOption.uncheck();
  await button(word, 'Convert and preview').click();
  await expect(tables).toHaveCount(1);
  await expect(content.getByRole('img')).toHaveCount(1);
  expect(ocr).toBe(1);
  await button(word, 'Change conversion settings').click();
  await scanOption.check();
  await button(word, 'Convert and preview').click();
  await expect(tables.last().getByRole('cell', { name: 'A119', exact: true })).toBeVisible();
  const result = await download(page, word);
  const { xml, links, images } = await parts(result);
  expect(xml.match(/<w:tbl>/gu)).toHaveLength(2);
  expect(xml.match(/SIGNED-493/gu)).toHaveLength(1);
  expect(xml).toContain('The native closing note stays editable.');
  expect(xml).toContain('A119');
  expect(xml).not.toContain('A117');
  expect(links).toContain('https://example.org/warehouse');
  expect(images).toBe(2);
  expect(unexpected).toEqual([]);
  await button(word, 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('mixed-scanned-register.pdf'), source);
    await writeFile(evidence.outputPath('reviewed-mixed-register.docx'), result);
  }
});

test('recognizes a manually selected borderless scan without losing the mixed page draft after Stop', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const input = await mixedWordTablePdf(page, false);
  await openPdf(page, input, 'Borderless mixed scan.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  await button(word, 'Convert and preview').click();
  await expect(preview(word).getByRole('table')).toHaveCount(1);
  await button(word, 'Select table areas').click();
  const review = wordTables(page);
  await review.getByText('Fine-tune the area by percentage', { exact: true }).click();
  for (const [label, value] of [['Left', '14'], ['Top', '49'], ['Width', '71'], ['Height', '24']]) {
    const field = review.getByLabel(label + ' (%)', { exact: true });
    await field.fill(value);
    await field.press('Tab');
  }
  const recognize = button(review, 'Recognize table in selected scan');
  let entered;
  let release;
  const started = new Promise((resolve) => { entered = resolve; });
  const holding = new Promise((resolve) => { release = resolve; });
  const model = /\/eng\.traineddata\.gz$/u;
  await page.route(model, async (route) => { entered(); await holding; await route.continue().catch(() => {}); });
  try {
    await recognize.click();
    await started;
    await button(review, 'Stop').click();
    await expect(recognize).toBeEnabled();
    await expect(review.getByLabel('Width (%)', { exact: true })).toHaveValue('71');
    await expect.poll(() => page.workers().some((worker) => worker.url().includes('/engines/ocr/worker'))).toBe(false);
  } finally { release(); await page.unroute(model); }
  await recognize.click();
  const code = review.getByRole('textbox', { name: 'Cell A2', exact: true });
  await expect(code).toHaveValue('A117', { timeout: 20_000 });
  await code.fill('A115');
  await button(review, 'Apply to Word').click();
  const tables = preview(word).getByRole('table');
  await expect(tables).toHaveCount(2);
  await expect(tables.last().getByRole('cell', { name: 'A115', exact: true })).toBeVisible();
  await expect(preview(word).getByText('SIGNED-493', { exact: true })).toHaveCount(1);
  const output = await download(page, word);
  const { xml, links } = await parts(output);
  expect(xml.match(/<w:tbl>/gu)).toHaveLength(2);
  expect(xml).toContain('A115');
  expect(xml).not.toContain('A117');
  expect(links).toContain('https://example.org/warehouse');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('mixed-borderless-register.pdf'), input);
    await writeFile(evidence.outputPath('reviewed-borderless-mixed.docx'), output);
  }
});

test('cancels OCR on a phone, then converts a scanned grid and retains an unreadable original page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  await openPdf(page, await scanTablePdf(page));
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const dialog = wordDialog(page);
  let entered;
  let release;
  const requestStarted = new Promise((resolve) => { entered = resolve; });
  const hold = new Promise((resolve) => { release = resolve; });
  const model = /\/eng\.traineddata\.gz$/u;
  await page.route(model, async (route) => { entered(); await hold; await route.continue().catch(() => {}); });
  try {
    await button(dialog, 'Convert and preview').click();
    await requestStarted;
    await expect(dialog.locator('.download-file')).toContainText('eng.traineddata.gz');
    await button(dialog, 'Cancel').click();
    await expect(button(dialog, 'Convert and preview')).toBeEnabled();
    await expect.poll(() => page.workers().some((worker) => /\/engines\/ocr\/worker/.test(worker.url()))).toBe(false);
  } finally { release(); await page.unroute(model); }
  await dialog.getByLabel('Keep source page breaks').check();
  await button(dialog, 'Convert and preview').click();
  await expect(preview(dialog).getByRole('table')).toBeVisible({ timeout: 19_000 });
  await expect(preview(dialog).getByRole('cell', { name: 'A117', exact: true })).toBeVisible();
  await dialog.getByLabel('Preview page').selectOption('2');
  await expect(preview(dialog).getByRole('img', { name: 'Image from PDF page 2' })).toBeVisible();
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  const { xml, images } = await parts(await download(page, dialog));
  expect(xml).toContain('<w:tbl>');
  expect(xml).toContain('A117');
  expect(xml).toContain('<w:br w:type="page"/>');
  expect(images).toBe(1);
});

test('exports the working PDF from the editor after an unsaved text edit', async ({ page }) => {
  await page.goto('./?lang=en');
  await openPdf(page, await editablePdf());
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  await button(editor, 'Add text').click();
  await editor.getByRole('complementary', { name: 'Edit options' }).getByRole('textbox', { name: 'Text', exact: true }).fill('Save the accepted inspection in Word.');
  await button(editor, 'Place in the middle').click();
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
  await (await editorPdfTool(page, 'PDF to Word')).click();
  const dialog = wordDialog(page);
  await button(dialog, 'Convert and preview').click();
  await expect(preview(dialog).getByText('Save the accepted inspection in Word.')).toBeVisible();
  expect((await parts(await download(page, dialog))).xml).toContain('Save the accepted inspection in Word.');
  await button(dialog, 'Close dialog').click();
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
});

async function wordChoiceValuesPdf() {
  const pdf = await PDFDocument.load(await choiceFormPdf());
  const form = pdf.getForm();
  const period = form.getDropdown('Service window');
  period.acroField.setOptions([
    { value: PDFString.of('AM'), display: PDFString.of('Morning') },
    { value: PDFString.of('PM-02-EXPORT'), display: PDFString.of('Afternoon') },
    { value: PDFString.of('EV'), display: PDFString.of('Evening') },
  ]);
  period.acroField.dict.set(PDFName.of('V'), PDFString.of('PM-02-EXPORT'));
  const reference = form.createDropdown('Dispatch reference');
  reference.setOptions(['Scheduled entry']);
  reference.enableEditing();
  reference.select('Manual review 041');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  reference.addToPage(pdf.getPage(0), { x: 38, y: 306, width: 245, height: 25, font });
  return pdf.save({ updateFieldAppearances: false });
}

test('exports the selected PDF choice label and keeps a custom combo value in Word', async ({ page }) => {
  await page.goto('./pdf-to-word-en.html');
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles({
    name: 'Service intake.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await wordChoiceValuesPdf()),
  });
  const dialog = wordDialog(page);
  await dialog.getByLabel('Pages to convert').fill('1');
  await button(dialog, 'Convert and preview').click();
  const paper = preview(dialog);
  await expect(paper.getByText(/Service window\s+Afternoon/u)).toBeVisible();
  await expect(paper.getByText(/Dispatch reference\s+Manual review 041/u)).toBeVisible();
  await expect(paper.getByText('PM-02-EXPORT', { exact: false })).toHaveCount(0);

  const { xml } = await parts(await download(page, dialog));
  const values = [...xml.matchAll(/<w:t(?: [^>]+)?>([^<]*)<\/w:t>/gu)].map(([, text]) => text);
  expect(values).toEqual(expect.arrayContaining(['Afternoon', 'Manual review 041']));
  expect(values).not.toContain('PM-02-EXPORT');
  expect(values).not.toContain('Scheduled entry');
});

test('uses selected PDF list labels in Reading and Word', async ({ page }) => {
  const selectedLabel = 'South bay, Supervisor pickup';
  const source = await fixedListPdf(['North bay', 'South bay', 'Supervisor pickup'], {
    selected: [1, 2], codes: ['BAY-14', 'BAY-14', 'PICK-09'], missing: false,
  });
  await page.goto('./?lang=en');
  await openPdf(page, source, 'Dispatch points.pdf');
  await button(page, 'Reading').click();
  const reading = page.getByRole('article', { name: 'Reading text page 1', exact: true });
  await expect(reading).toContainText(selectedLabel);
  await expect(reading).not.toContainText('North bay');
  const textTool = await readerPdfTool(page, 'Export PDF text');
  const [textDownload] = await Promise.all([page.waitForEvent('download'), textTool.click()]);
  const text = await readFile(await textDownload.path(), 'utf8');
  expect(text).toContain(`Approved operations\n${selectedLabel}`);
  expect(text).not.toContain('BAY-14');

  await (await readerPdfTool(page, 'PDF to Word')).click();
  const dialog = wordDialog(page);
  await button(dialog, 'Convert and preview').click();
  await expect(preview(dialog)).toContainText(selectedLabel);
  const { xml } = await parts(await download(page, dialog));
  expect(xml).toContain(`>${selectedLabel}</w:t>`);
  expect(xml).not.toContain('North bay');
  expect(xml).not.toContain('BAY-14');
  await button(dialog, 'Close dialog').click();

  await (await readerPdfTool(page, 'Form data')).click();
  const form = page.getByRole('dialog', { name: 'Form data', exact: true });
  await button(form, 'Export values').click();
  const [formDownload] = await Promise.all([page.waitForEvent('download'), button(form, 'Download JSON').click()]);
  const values = JSON.parse(await readFile(await formDownload.path(), 'utf8'));
  expect(values).toEqual({ 'Approved operations': ['BAY-14', 'PICK-09'], 'Editable ID': '00074' });
});

test('exports a verified locale-independent currency and percentage from a PDF to Word', async ({ page }) => {
  await page.goto('./pdf-to-word-en.html');
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles({
    name: 'Supply order.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await numericFormPdf()),
  });
  const dialog = wordDialog(page);
  await dialog.getByLabel('Pages to convert').fill('1');
  await button(dialog, 'Convert and preview').click();
  const paper = preview(dialog);
  await expect(paper).toContainText('1.234,50 €');
  await expect(paper).toContainText('12.5%');
  const { xml } = await parts(await download(page, dialog));
  expect(xml).toContain('>1.234,50 €</w:t>');
  expect(xml).toContain('>12.5%</w:t>');
  expect(xml).toContain('>000071</w:t>');
});

test('keeps a radio selection on its own source page in Word', async ({ page }) => {
  await page.goto('./pdf-to-word-en.html');
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles({
    name: 'Dispatch routing.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await makeFieldDescriptionFixture()),
  });
  const dialog = wordDialog(page);
  await dialog.getByLabel('Pages to convert').fill('2');
  await button(dialog, 'Convert and preview').click();
  const paper = preview(dialog);
  await expect(paper).toContainText('00189');
  await expect(paper).not.toContainText('Regional placement prompt');
  const { xml } = await parts(await download(page, dialog));
  expect(xml).toContain('>00189</w:t>');
  expect(xml).not.toMatch(/<w:t(?: [^>]*)?>Local<\/w:t>/u);
});

test('keeps a repeated-export radio answer on its selected source page', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const first = pdf.addPage([455, 325]);
  const second = pdf.addPage([455, 325]);
  first.drawText('Dispatch desk initial review', { x: 53, y: 248 });
  second.drawText('Supervisor review station', { x: 53, y: 248 });
  const radio = pdf.getForm().createRadioGroup('Handover authorization');
  radio.addOptionToPage('APPROVED', first, { x: 52, y: 192, width: 22, height: 22 });
  radio.addOptionToPage('APPROVED', second, { x: 52, y: 192, width: 22, height: 22 });
  const [unchecked, checked] = radio.acroField.getWidgets();
  const selected = checked.getOnValue();
  expect(unchecked.getOnValue()).not.toBe(selected);
  radio.acroField.setValue(selected);
  expect(radio.getOptions()).toEqual(['APPROVED', 'APPROVED']);
  expect(unchecked.getAppearanceState().toString()).toBe('/Off');
  expect(checked.getAppearanceState()).toBe(selected);

  await page.goto('./pdf-to-word-en.html');
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles({
    name: 'Dispatch authorization.pdf', mimeType: 'application/pdf',
    buffer: Buffer.from(await pdf.save({ updateFieldAppearances: false })),
  });
  const dialog = wordDialog(page);
  await dialog.getByLabel('Pages to convert').fill('1-2');
  await dialog.getByLabel('Keep source page breaks').check();
  await button(dialog, 'Convert and preview').click();
  const paper = preview(dialog);
  const choosePage = dialog.getByLabel('Preview page');
  await choosePage.selectOption('1');
  await expect(paper).toContainText('Dispatch desk initial review');
  await expect(paper).not.toContainText('Handover authorization');
  await choosePage.selectOption('2');
  await expect(paper.getByText(/Handover authorization\s+APPROVED/u)).toBeVisible();

  const { xml } = await parts(await download(page, dialog));
  const pageOne = xml.indexOf('w:name="source_page_1"');
  const pageTwo = xml.indexOf('w:name="source_page_2"');
  expect(pageOne).toBeGreaterThan(-1);
  expect(pageTwo).toBeGreaterThan(pageOne);
  expect(xml.slice(pageOne, pageTwo)).not.toContain('>APPROVED</w:t>');
  expect(xml.slice(pageTwo)).toContain('>APPROVED</w:t>');
});

test('omits hidden PDF notes from Reading and Word delivery', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([440, 360]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  sheet.drawText('Outgoing signoff record', { x: 45, y: 290, size: 16, font });
  const visible = 'Visible handover note';
  const hidden = 'Discarded review marker';
  const printOnly = 'Print routing marker';
  for (const [text, flags, y] of [[visible, 4, 240], [hidden, 6, 190], [printOnly, 36, 140]]) {
    const appearance = pdf.context.register(pdf.context.formXObject([
      beginText(), setFontAndSize('NoteFont', 10), moveText(3, 8), showText(font.encodeText(text)), endText(),
    ], { BBox: [0, 0, 205, 23], Resources: { Font: { NoteFont: font.ref } } }));
    sheet.node.addAnnot(pdf.context.register(pdf.context.obj({
      Type: 'Annot', Subtype: 'FreeText', Rect: [45, y, 250, y + 23], P: sheet.ref,
      F: flags, Contents: PDFString.of(text), DA: PDFString.of('/NoteFont 10 Tf 0 g'), AP: { N: appearance },
    })));
  }
  await page.goto('./?lang=en');
  await openPdf(page, await pdf.save({ updateFieldAppearances: false }), 'Dispatch handover.pdf');
  await button(page, 'Reading').click();
  const reading = page.getByRole('article', { name: 'Reading text page 1' });
  await expect(reading).toContainText(visible);
  await expect(reading).not.toContainText(hidden);
  await expect(reading).not.toContainText(printOnly);

  const textTool = await readerPdfTool(page, 'Export PDF text');
  const [textDownload] = await Promise.all([page.waitForEvent('download'), textTool.click()]);
  const extracted = await readFile(await textDownload.path(), 'utf8');
  expect(extracted).toContain(visible);
  expect(extracted).not.toContain(hidden);
  expect(extracted).not.toContain(printOnly);

  await (await readerPdfTool(page, 'PDF to Word')).click();
  const dialog = wordDialog(page);
  await button(dialog, 'Convert and preview').click();
  const paper = preview(dialog);
  await expect(paper).toContainText(visible);
  await expect(paper).not.toContainText(hidden);
  await expect(paper).not.toContainText(printOnly);
  const { xml } = await parts(await download(page, dialog));
  expect(xml).toContain(`>${visible}</w:t>`);
  expect(xml).not.toContain(hidden);
  expect(xml).not.toContain(printOnly);
});

test('keeps wholly cropped form controls out of rendered page text', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const first = pdf.addPage([460, 570]);
  const second = pdf.addPage([460, 570]);
  first.drawText('Pump handover', { x: 65, y: 460 });
  second.drawText('Inspection slip', { x: 105, y: 420 });
  second.setCropBox(40, 60, 300, 450);
  second.setRotation(degrees(270));
  second.node.set(PDFName.of('UserUnit'), pdf.context.obj(1.25));
  const form = pdf.getForm();
  const route = form.createTextField('Dispatch route');
  route.setText('R-0071');
  route.addToPage(first, { x: 70, y: 390, width: 105, height: 26 });
  route.addToPage(second, { x: 366, y: 385, width: 72, height: 26 });
  const outside = form.createTextField('Archive override');
  outside.setText('H-3228');
  outside.addToPage(second, { x: 366, y: 262, width: 72, height: 26 });
  const edge = form.createTextField('Marginal contact');
  edge.setText('E-0452');
  edge.addToPage(second, { x: 37, y: 200, width: 118, height: 26 });
  const source = Buffer.from(await pdf.save());

  await page.goto('./?lang=en');
  await openPdf(page, source, 'Cropped form packet.pdf');
  const [copy] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await copy.path())).toEqual(source);
  await button(page, 'Reading').click();
  await expect(page.getByRole('article', { name: 'Reading text page 1' })).toContainText('R-0071');
  await button(page, 'Next PDF page').click();
  const reading = page.getByRole('article', { name: 'Reading text page 2' });
  const outsideText = /R-0071|H-3228|Dispatch route|Archive override/u;
  await expect(reading).toContainText('E-0452');
  await expect(reading).not.toContainText(outsideText);

  const text = await readerPdfTool(page, 'Export PDF text');
  const [exported] = await Promise.all([page.waitForEvent('download'), text.click()]);
  const plain = await readFile(await exported.path(), 'utf8');
  const [cover, slip] = plain.split(/\n\nPage 2\n/u);
  expect(cover).toContain('R-0071');
  expect(slip).toContain('E-0452');
  expect(slip).not.toMatch(outsideText);

  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  await word.getByLabel('Pages to convert').fill('1-2');
  await button(word, 'Convert and preview').click();
  await word.getByLabel('Preview page').selectOption('2');
  await expect(preview(word)).toContainText('E-0452');
  const { xml } = await parts(await download(page, word));
  const firstPage = xml.indexOf('w:name="source_page_1"');
  const secondPage = xml.indexOf('w:name="source_page_2"');
  expect(firstPage).toBeGreaterThan(-1);
  expect(secondPage).toBeGreaterThan(firstPage);
  expect(xml.slice(firstPage, secondPage)).toContain('>R-0071</w:t>');
  expect(xml.slice(secondPage)).toContain('>E-0452</w:t>');
  expect(xml.slice(secondPage)).not.toMatch(outsideText);
});

test('honors an opened PDF copy restriction in the Word entry point', async ({ page }) => {
  await page.goto('./?lang=en');
  await openPdf(page, await readFile(new URL('../pdf-password-fixture.pdf', import.meta.url)), 'Restricted.pdf');
  await page.getByLabel('PDF password').fill('synthetic-fixture-reader');
  await button(page.getByRole('dialog', { name: 'Unlock PDF', exact: true }), 'Unlock').click();
  await expect(await readerPdfTool(page, 'PDF to Word')).toBeDisabled();
});

test('uses authored ActualText clusters for the Word preview and downloaded multilingual text', async ({ page }) => {
  test.setTimeout(75_000);
  await page.goto('./?lang=en');
  const pdf = await PDFDocument.create();
  const face = await pdf.embedFont(StandardFonts.Helvetica);
  const sheet = pdf.addPage([500, 670]);
  const font = sheet.node.newFontDictionary('Body', face.ref);
  const cluster = (text, x, y) => {
    const hex = Buffer.from(text, 'utf16le').swap16().toString('hex');
    return '/Span << /ActualText <FEFF' + hex + '> >> BDC\nBT ' + font +
      ' 16 Tf 1 0 0 1 ' + x + ' ' + y + ' Tm (xx) Tj ET\nEMC\n';
  };
  // Stand-ins model the missing glyph mappings of a subset font.
  // Multiple marks map to one grapheme in some scripts.
  const source = [
    cluster('收', 50, 610), cluster('入', 66, 610), cluster('रा', 50, 560), cluster('जस्व', 66, 560),
    '/ReversedChars BMC\n', cluster('د', 50, 500), cluster('م', 66, 500), cluster('آ', 82, 500), cluster('در', 98, 500), 'EMC\n',
    cluster('ราย', 50, 450), cluster('ได้', 66, 450),
  ].join('');
  sheet.node.addContentStream(pdf.context.register(pdf.context.flateStream(source)));
  await openPdf(page, await pdf.save(), 'Clusters.pdf');
  await (await readerPdfTool(page, 'PDF to Word')).click();
  const word = wordDialog(page);
  await button(word, 'Convert and preview').click();
  const expected = ['收入', 'राजस्व', 'درآمد', 'รายได้'];
  for (const phrase of expected) await expect(preview(word)).toContainText(phrase, { timeout: 30_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), button(word, 'Download Word').click()]);
  const { xml } = await parts(await readFile(await download.path()));
  for (const phrase of expected) expect(xml).toContain(phrase);
  expect(xml).toContain('<w:rtl/>');
});
