import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { decodePDFRawStream, PDFDict, PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { revisionFixture } from '../pdf-revision-fixture.mjs';
import { editablePdf } from '../pdf-fixture.mjs';
import { readerPdfTool } from './pdf-reader-tool.js';

const button = (where, name) => where.getByRole('button', { name, exact: true });
const comparison = (page) => page.getByRole('dialog', { name: 'Compare PDF versions', exact: true });
const pdf = (name, buffer) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(buffer) });
const filter = (dialog) => dialog.getByLabel('Filter by change type', { exact: true });
const panel = (dialog) => dialog.getByRole('group', { name: 'Comparison view' });
const changes = (dialog) => dialog.getByRole('complementary', { name: 'Change list' });
const revisionSlot = (dialog, name) => dialog.getByRole('region', { name, exact: true });
const revisedFile = (dialog, name = 'Revised') => revisionSlot(dialog, name).locator('input[type=file]');

async function reportPageText(bytes, number = 1) {
  const reading = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
  try {
    const page = await (await reading.promise).getPage(number);
    return (await page.getTextContent()).items.map(({ str }) => str).join(' ');
  } finally {
    await reading.destroy();
  }
}

test('localizes Arabic page findings and exports the matched physical pages', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 1920, height: 960 });
  await page.goto('./compare-pdf-ar.html');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.getByLabel('اختر ملف PDF', { exact: true }).setInputFiles(pdf('earlier.pdf', await revisionFixture(false)));
  const dialog = page.getByRole('dialog', { name: 'مقارنة إصدارات PDF', exact: true });
  await expect(dialog).toHaveAttribute('dir', 'rtl');
  await revisedFile(dialog, 'الإصدار المعدّل').setInputFiles(pdf('revised.pdf', await revisionFixture(true)));
  await button(dialog, 'مقارنة الإصدارين').click();
  const list = dialog.getByRole('complementary', { name: 'قائمة التغييرات', exact: true });
  await expect(list).toBeVisible();
  const count = new Intl.NumberFormat('ar').format(5);
  await expect(dialog.getByRole('status').filter({ hasText: 'صفحات بها تغييرات' })).toHaveText('صفحات بها تغييرات: ' + count);
  await dialog.getByRole('combobox', { name: 'تصفية حسب نوع التغيير', exact: true }).selectOption('order');

  const search = dialog.getByRole('searchbox', { name: 'البحث برقم الصفحة أو النص المتغير', exact: true });
  const rows = list.locator('.revision-index-rows button');
  await search.fill('999');
  await expect(list.getByText('لا توجد صفحات تطابق هذا الفلتر.', { exact: true })).toBeVisible();
  const expected = ['الصفحة 3→الصفحة 2تغيير الترتيب', '—→الصفحة 3إضافة'];
  await search.fill('3');
  await expect(rows).toHaveText(expected);
  await search.fill('٣');
  await expect(rows).toHaveText(expected);
  await expect(rows.first().locator('.revision-index-pair [aria-hidden]')).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)');
  await rows.last().click();
  await expect(dialog.getByRole('img', { name: 'الإصدار المعدّل · الصفحة 3', exact: true })).toBeVisible();
  await button(dialog, 'تصدير التقرير').click();
  await dialog.getByRole('combobox', { name: 'نطاق التقرير', exact: true }).selectOption('filtered');
  await expect(dialog.getByRole('combobox', { name: 'نطاق التقرير', exact: true }).locator('option:checked')).toHaveText('التصفية الحالية');
  const [download] = await Promise.all([page.waitForEvent('download'), button(dialog, 'تنزيل تقرير PDF').click()]);
  const path = evidence.outputPath('comparison-arabic-page-three.pdf');
  await download.saveAs(path);
  const bytes = await readFile(path);
  const report = await PDFDocument.load(bytes, { updateMetadata: false });
  const outlines = report.catalog.lookup(PDFName.of('Outlines'), PDFDict);
  expect(outlines.lookup(PDFName.of('Count')).asNumber()).toBe(4);
  expect(report.getPage(0).node.Annots().size()).toBe(2);
  const text = await reportPageText(bytes);
  expect(text.replace(/\s+/gu, ' ')).toContain('ترتيب الصفحات · التصفية الحالية · نطاق التقرير');
  expect(text).not.toContain('[U+');
});

test('keeps the localized Thai filter as logical text in the shaped PDF report', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('./compare-pdf-th.html');
  await page.getByLabel('เลือก PDF', { exact: true }).setInputFiles(pdf('earlier.pdf', await revisionFixture(false)));
  const dialog = page.getByRole('dialog', { name: 'เปรียบเทียบเวอร์ชัน PDF', exact: true });
  await revisedFile(dialog, 'ฉบับแก้ไข').setInputFiles(pdf('revised.pdf', await revisionFixture(true)));
  await button(dialog, 'เปรียบเทียบเวอร์ชัน').click();
  const category = dialog.getByRole('combobox', { name: 'กรองตามประเภทการเปลี่ยนแปลง', exact: true });
  await category.selectOption('order');
  await expect(category.locator('option:checked')).toContainText('ลำดับหน้า');
  await dialog.getByRole('searchbox', { name: 'ค้นหาหน้าหรือข้อความที่เปลี่ยน', exact: true }).fill('๔');
  await expect(dialog.locator('.revision-index-rows button')).toHaveCount(1);
  await button(dialog, 'ส่งออกรายงาน').click();
  await dialog.getByRole('combobox', { name: 'ขอบเขตรายงาน', exact: true }).selectOption('filtered');
  const [download] = await Promise.all([page.waitForEvent('download'), button(dialog, 'ดาวน์โหลดรายงาน PDF').click()]);
  const path = evidence.outputPath('comparison-thai-page-four.pdf');
  await download.saveAs(path);
  const bytes = await readFile(path);
  const text = await reportPageText(bytes);
  // PDF.js reads the visual glyphs independently, including reordered combining marks.
  // Verify the logical Thai wording saved in the marked-content span.
  const report = await PDFDocument.load(bytes);
  const streams = report.getPage(0).node.Contents().asArray().map(ref =>
    Buffer.from(decodePDFRawStream(report.context.lookup(ref)).decode()).toString('latin1'));
  const wording = PDFHexString.fromText('ขอบเขตรายงาน · ผลตามตัวกรองที่ใช้ · ลำดับหน้า');
  expect(streams.join('\n')).toContain('/ActualText ' + wording);
  expect(text).not.toMatch(/\[U\+|shown using their Unicode code points/);
});

async function open(page, fixture, name = 'earlier.pdf') {
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles(pdf(name, fixture));
  await expect(button(page, 'Find PDF tools')).toBeVisible();
}

async function compare(dialog, fixture, name = 'revised.pdf') {
  await revisedFile(dialog).setInputFiles(pdf(name, fixture));
  await button(dialog, 'Compare versions').click();
  await expect(filter(dialog)).toBeVisible({ timeout: 15_000 });
}

test('keeps a scan that needs checking in the filtered All pages report', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await open(page, await revisionFixture(false, { scan: true }));
  await (await readerPdfTool(page, 'Compare PDF versions')).click();
  const dialog = comparison(page);
  await dialog.getByLabel('Include images and layout').uncheck();
  await compare(dialog, await revisionFixture(true, { scan: true }));
  await filter(dialog).selectOption('pages');
  await dialog.getByRole('searchbox', { name: 'Find page or changed text' }).fill('1');
  const pair = changes(dialog).getByRole('button');
  await expect(pair).toHaveCount(1);
  await expect(pair).toContainText('Needs checking');
  const note = dialog.getByText(/These pages have no selectable text/);
  const preview = dialog.getByRole('img', { name: 'Revised · page 1' });
  await expect(preview).toBeVisible();
  expect((await note.boundingBox()).y).toBeLessThan((await preview.boundingBox()).y);
  await button(dialog, 'Export report').click();
  await dialog.getByRole('combobox', { name: 'Report scope' }).selectOption('filtered');
  await expect(dialog.getByText('The report includes changes and pages that need checking.', { exact: true })).toBeVisible();
  await dialog.getByRole('checkbox', { name: 'Include page images' }).uncheck();
  const [download] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download report PDF').click()]);
  const path = evidence.outputPath('comparison-unchecked-scan.pdf');
  await download.saveAs(path);
  const bytes = await readFile(path);
  const text = await reportPageText(bytes);
  expect(text).toContain('Report scope · Current filter · All pages');
  expect(text).toMatch(/Needs checking 1/);
  const report = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(report.getPage(0).node.Annots().size()).toBe(1);
  expect(report.getPageCount()).toBe(2);
  expect(await reportPageText(bytes, 2)).toMatch(/Neither page has selectable text\. Appearance comparison was not selected\./);
});

test('locates and exports only the wording edit matched within a page', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await open(page, await revisionFixture(false));
  await (await readerPdfTool(page, 'Compare PDF versions')).click();
  const dialog = comparison(page);
  await compare(dialog, await revisionFixture(true));
  await filter(dialog).selectOption('text');
  await button(panel(dialog), 'Pages').click();
  await expect(dialog.getByRole('img', { name: 'Revised · page 1', exact: true })).toBeVisible();
  const query = dialog.getByRole('searchbox', { name: 'Find page or changed text' });
  await query.fill('sensor');
  await expect(dialog.locator('ins')).toHaveText('sensor');
  await expect(dialog.locator('del')).toHaveText('pump');
  await expect(button(dialog, 'Next change')).toBeDisabled();
  await button(dialog, 'Export report').click();
  await dialog.getByRole('combobox', { name: 'Report scope' }).selectOption('filtered');
  await dialog.getByRole('checkbox', { name: 'Include page images' }).uncheck();
  const [download] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download report PDF').click()]);
  const path = evidence.outputPath('comparison-sensor-excerpt.pdf');
  await download.saveAs(path);
  const bytes = await readFile(path);
  const detail = await reportPageText(bytes, 2);
  expect(detail).toContain('1 wording change');
  expect(detail).toMatch(/pump.*sensor/);
  expect(detail).not.toMatch(/22 November|3 December/);
  await button(dialog, 'Export report').click();
  await query.fill('１');
  await expect(dialog.locator('ins')).toHaveText('3 December');
  await button(dialog, 'Next change').click();
  await expect(dialog.locator('ins')).toHaveText('sensor');
  await filter(dialog).selectOption('changes');
  await query.fill('sensor');
  await expect(dialog.locator('ins')).toHaveText('sensor');
});

test('matches moved pages and skips an insertion while navigating distinct wording and graphic changes', async ({ page }) => {
  await open(page, await revisionFixture(false));
  const origin = new URL(page.url()).origin;
  const unexpected = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) unexpected.push(request.url());
  });
  // A short-lived reader worker can finish during comparison. Check identities
  // so its exit neither masks a leak nor fails an otherwise clean close.
  const readerWorkers = new Set(page.workers());
  await (await readerPdfTool(page, 'Compare PDF versions')).click();
  const dialog = comparison(page);
  await compare(dialog, await revisionFixture(true));
  await expect(dialog.getByText('5 pages with changes', { exact: true })).toBeVisible();
  await expect(dialog.locator('del')).toHaveText('22 November');
  await expect(dialog.locator('ins')).toHaveText('3 December');
  const titleTop = (await dialog.getByRole('heading', { name: 'Compare PDF versions' }).boundingBox()).y;
  await filter(dialog).selectOption('text');
  await button(dialog, 'Next change').click();
  await expect(dialog.locator('del')).toHaveText('pump');
  await expect(dialog.locator('ins')).toHaveText('sensor');
  await button(dialog, 'Previous change').click();
  await expect(dialog.locator('del')).toHaveText('22 November');
  await dialog.getByLabel('Find page or changed text').fill('december');
  await expect(changes(dialog).getByRole('button', { name: /Page 1.*Page 1.*Text/ })).toHaveCount(1);
  await dialog.getByLabel('Find page or changed text').clear();

  await filter(dialog).selectOption('order');
  await expect(changes(dialog).getByRole('button', { name: /Page 3.*Page 2.*Reordered/ })).toBeVisible();
  await expect(changes(dialog).getByRole('button', { name: /Page 2.*Page 4.*Reordered/ })).toBeVisible();
  await changes(dialog).getByRole('button', { name: /Page 3.*Added/ }).click();
  await expect(dialog.getByRole('img', { name: 'Revised · page 3', exact: true })).toBeVisible();
  await expect(dialog.getByText('No corresponding page in this version')).toBeVisible();

  await filter(dialog).selectOption('appearance');
  await changes(dialog).getByRole('button', { name: /Page 4.*Page 5.*Appearance/ }).click();
  await expect(dialog.getByRole('img', { name: 'Earlier · page 4', exact: true })).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Revised · page 5', exact: true })).toBeVisible();
  expect((await dialog.getByRole('heading', { name: 'Compare PDF versions' }).boundingBox()).y).toBeCloseTo(titleTop, 1);
  await expect(dialog.locator('.revision-region.current').first()).toBeVisible();
  await button(dialog, 'Slider').click();
  const divider = dialog.getByRole('slider', { name: 'Revision comparison divider' });
  await divider.press('End');
  await expect(divider).toHaveValue('100');
  await divider.press('Home');
  await expect(divider).toHaveValue('0');
  await dialog.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => page.workers().filter(worker => !readerWorkers.has(worker)).map(worker => worker.url())).toEqual([]);
  expect(unexpected).toEqual([]);
});

test('finds moved pages by local digits and keeps layout controls accurate on an inserted page', async ({ page }, run) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, await revisionFixture(false));
  await (await readerPdfTool(page, 'Compare PDF versions')).click();
  const dialog = comparison(page);
  await compare(dialog, await revisionFixture(true));
  await filter(dialog).selectOption('order');
  const index = changes(dialog);
  const moved = index.getByRole('button', { name: /Page 2.*Page 4.*Reordered/ });
  const query = dialog.getByLabel('Find page or changed text');
  for (const input of ['4', '٤', '４']) {
    await query.fill(input);
    await expect(index.locator('.revision-index-rows button')).toHaveCount(1);
    await expect(moved).toHaveAttribute('aria-current', 'true');
  }
  await query.fill('٤');
  await button(dialog, 'Export report').click();
  await dialog.getByRole('combobox', { name: 'Report scope', exact: true }).selectOption('filtered');
  const [report] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download report PDF').click()]);
  expect(report.suggestedFilename()).toBe('PDF-comparison-report.pdf');
  await report.saveAs(run.outputPath('localized-page-four.pdf'));
  await button(dialog, 'Export report').click();
  await query.clear();

  const slider = button(dialog, 'Slider');
  const separate = button(dialog, 'Separate pages');
  await moved.click();
  await slider.click();
  const divider = dialog.getByRole('slider', { name: 'Revision comparison divider', exact: true });
  await expect(divider).toBeVisible();
  await expect(slider).toHaveAttribute('aria-pressed', 'true');
  await index.getByRole('button', { name: /Page 3.*Added/ }).click();
  await expect(dialog.getByRole('img', { name: 'Revised · page 3', exact: true })).toBeVisible();
  await expect(dialog.getByText('No corresponding page in this version')).toBeVisible();
  await expect(divider).toHaveCount(0);
  await expect(slider).toBeDisabled();
  await expect(slider).toHaveAttribute('aria-pressed', 'false');
  await expect(separate).toHaveAttribute('aria-pressed', 'true');

  await moved.click();
  await expect(divider).toBeVisible();
  await expect(slider).toHaveAttribute('aria-pressed', 'true');
});

test('checks image-only revisions, different page sizes and manual pairing in a phone viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, await revisionFixture(false, { scan: true }));
  await (await readerPdfTool(page, 'Compare PDF versions')).click();
  const dialog = comparison(page);
  const includeAppearance = dialog.getByLabel('Include images and layout');
  await includeAppearance.uncheck();
  await compare(dialog, await revisionFixture(true, { scan: true }));
  await expect(dialog.getByText('Some pages need checking', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/These pages have no selectable text/)).toBeVisible();
  await button(dialog, 'Change files or page ranges').click();
  await includeAppearance.check();
  await button(dialog, 'Compare versions').click();
  await expect(dialog.getByText('1 page with changes', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Appearance change', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Revised · page 1', exact: true })).toBeVisible();
  const visible = dialog.getByRole('group', { name: 'Visible version' });
  await button(visible, 'Earlier · page 1').click();
  await expect(dialog.getByRole('img', { name: 'Earlier · page 1', exact: true })).toBeVisible();
  await dialog.getByText('Adjust page pairing', { exact: true }).click();
  await dialog.getByLabel('Revised page to pair').selectOption('');
  await button(dialog, 'Apply pairing').click();
  await expect(dialog.getByText('Removed page', { exact: true })).toBeVisible();
  await expect(dialog.getByText('2 pages with changes', { exact: true })).toBeVisible();
  await dialog.getByText('Adjust page pairing', { exact: true }).click();
  await dialog.getByLabel('Revised page to pair').selectOption('1');
  await button(dialog, 'Apply pairing').click();
  await expect(dialog.getByText('1 page with changes', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Earlier · page 1', exact: true })).toBeVisible();
  await button(visible, 'Revised · page 1').click();
  await expect(dialog.getByRole('img', { name: 'Revised · page 1', exact: true })).toBeVisible();

  await button(dialog, 'Change files or page ranges').click();
  await compare(dialog, await revisionFixture(true, { scan: true, sizeChanged: true }));
  await expect(dialog.getByText('Page size changed', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Page sizes differ. Review each page separately.')).toBeVisible();
  await expect(button(dialog, 'Slider')).toBeDisabled();
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
});

test('compares a working PDF with its unsaved changes and keeps editing available afterward', async ({ page }) => {
  const original = await editablePdf();
  await open(page, original, 'work-order.pdf');
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  await button(editor, 'Add text').click();
  await editor.getByRole('complementary', { name: 'Edit options' }).getByRole('textbox', { name: 'Text', exact: true }).fill('Inspection approved on site.');
  await button(editor, 'Place in the middle').click();
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
  await button(editor, 'Forms').click();
  await editor.getByRole('region', { name: 'Fill forms', exact: true }).getByLabel('Project name', { exact: true }).fill('New project value');
  await button(editor, 'Editing tools').click();
  await button(editor, 'Compare PDF versions').click();
  const dialog = comparison(page);
  await revisedFile(dialog).setInputFiles(pdf('work-order.pdf', original));
  await button(dialog, 'Swap versions').click();
  await dialog.getByLabel('Include images and layout').uncheck();
  await button(dialog, 'Compare versions').click();
  await expect(dialog.locator('ins')).toBeVisible();
  const reviewed = [await dialog.locator('ins').innerText()];
  for (let i = 0; i < 4 && await button(dialog, 'Next change').isEnabled(); i++) {
    await button(dialog, 'Next change').click();
    reviewed.push(await dialog.locator('ins').innerText());
  }
  expect(reviewed.join(' ')).toContain('Inspection approved on site.');
  expect(reviewed.join(' ')).toContain('New project');
  await expect(panel(dialog).getByRole('button', { name: 'Text', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await button(dialog, 'Close dialog').click();
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
});

test('recovers from bad and locked comparison inputs, validates ranges and cancels the local diff', async ({ page }) => {
  await open(page, await revisionFixture(false));
  await (await readerPdfTool(page, 'Compare PDF versions')).click();
  const dialog = comparison(page);
  await revisedFile(dialog).setInputFiles(pdf('broken.pdf', Buffer.from('%PDF-1.7\ninvalid content')));
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(button(dialog, 'Compare versions')).toBeDisabled();
  const locked = await readFile(new URL('../pdf-password-fixture.pdf', import.meta.url));
  await revisedFile(dialog).setInputFiles(pdf('locked.pdf', locked));
  const password = dialog.getByLabel('PDF password', { exact: true });
  await password.fill('unsubmitted-fixture-password');
  await revisedFile(dialog).setInputFiles(pdf('locked.pdf', locked));
  await expect(password).toHaveValue('');
  await password.fill('wrong-fixture-password');
  await button(dialog, 'Unlock').click();
  await expect(dialog.getByText('Incorrect password. Try again.')).toBeVisible();
  await dialog.getByLabel('PDF password', { exact: true }).fill('synthetic-fixture-reader');
  await button(dialog, 'Unlock').click();
  await expect(button(dialog, 'Compare versions')).toBeEnabled();
  const range = dialog.getByRole('textbox', { name: 'Page range Earlier', exact: true });
  await range.fill('1-50');
  await expect(range).toHaveAttribute('aria-invalid', 'true');
  await expect(button(dialog, 'Compare versions')).toBeDisabled();
  await range.fill('1');
  await expect(range).toHaveAttribute('aria-invalid', 'false');
  await revisedFile(dialog).setInputFiles(pdf('revised.pdf', await revisionFixture(true)));
  await dialog.getByRole('textbox', { name: 'Page range Revised', exact: true }).fill('1');
  let unblock;
  const waiting = new Promise((resolve) => { unblock = resolve; });
  const diffWorker = /\/revision\.worker(?:-[^/]+)?\.js(?:\?.*)?$/;
  await page.route(diffWorker, async (route) => {
    await waiting;
    await route.continue().catch(() => {});
  });
  try {
    await button(dialog, 'Compare versions').click();
    await expect(dialog.getByText('Matching pages…', { exact: true })).toBeVisible();
    await button(dialog, 'Cancel comparison').click();
    await expect(button(dialog, 'Compare versions')).toBeEnabled();
  } finally {
    unblock();
    await page.unroute(diffWorker);
  }
  await expect(dialog.getByRole('textbox', { name: 'Page range Earlier', exact: true })).toHaveValue('1');
  await button(dialog, 'Compare versions').click();
  await expect(dialog.locator('ins')).toBeVisible();
  await expect(changes(dialog).getByRole('button')).toHaveCount(1);
});

async function openComparisonPicker(page, files) {
  const entry = page.locator('.tool-page-actions');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(entry, 'Choose PDF').click()]);
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles(files);
}

test('opens both comparison PDFs in selection order, swaps them and forgets the revision on close', async ({ page }) => {
  await page.goto('./edit-pdf-text-en.html');
  const link = page.locator('.tool-related').getByRole('link', { name: 'Compare Two PDF Files Online', exact: true });
  await expect(link).toHaveAttribute('href', './compare-pdf-en.html');
  await link.click();
  await expect(page.locator('.tool-intro h1')).toHaveText('Compare Two PDF Files Online');
  await openComparisonPicker(page, [
    pdf('newer.pdf', await revisionFixture(true)), pdf('earlier.pdf', await revisionFixture(false)),
  ]);
  const dialog = comparison(page);
  const compare = button(dialog, 'Compare versions');
  await expect(compare).toBeEnabled();
  const earlier = revisionSlot(dialog, 'Earlier');
  const revised = revisionSlot(dialog, 'Revised');
  await expect(earlier.getByText('newer.pdf')).toBeVisible();
  await expect(revised.getByText('earlier.pdf')).toBeVisible();
  await button(dialog, 'Swap versions').click();
  await expect(earlier.getByText('earlier.pdf')).toBeVisible();
  await expect(revised.getByText('newer.pdf')).toBeVisible();
  await compare.click();
  await expect(dialog.getByText('5 pages with changes', { exact: true })).toBeVisible();
  await button(dialog, 'Close dialog').click();
  await (await readerPdfTool(page, 'Compare PDF versions')).click();
  await expect(earlier.getByText('newer.pdf')).toBeVisible();
  await expect(revised.getByRole('button', { name: 'Choose PDF Revised' })).toBeVisible();
  await expect(compare).toBeDisabled();
});

test('drops two comparison PDFs with the same name and keeps the two file contents distinct', async ({ page }) => {
  await page.goto('./compare-pdf-en.html');
  await expect(button(page.locator('.tool-page-actions'), 'Choose PDF')).toBeVisible();
  const versions = await Promise.all([false, true].map(async revised =>
    Buffer.from(await revisionFixture(revised)).toString('base64')));
  await page.locator('.tool-intro').evaluate((area, data) => {
    const transfer = new DataTransfer();
    for (const base64 of data) transfer.items.add(new File([
      Uint8Array.from(atob(base64), c => c.charCodeAt(0)),
    ], 'submission.pdf', { type: 'application/pdf' }));
    for (const type of ['dragenter', 'dragover', 'drop']) {
      area.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
    }
  }, versions);
  const dialog = comparison(page);
  await expect(revisionSlot(dialog, 'Earlier').getByText('5 pages')).toBeVisible();
  await expect(revisionSlot(dialog, 'Revised').getByText('6 pages')).toBeVisible();
  await button(dialog, 'Compare versions').click();
  await expect(dialog.getByText('5 pages with changes', { exact: true })).toBeVisible();
});

test('rejects excess comparison PDFs and retries a broken second file without losing the first', async ({ page }) => {
  await page.goto('./compare-pdf-en.html');
  const earlier = pdf('original.pdf', await revisionFixture(false));
  const edited = pdf('corrected.pdf', await revisionFixture(true));
  const wrong = pdf('wrong.pdf', Buffer.from('not a PDF'));
  await openComparisonPicker(page, [earlier, edited, wrong]);
  await expect(page.getByText('Choose one or two PDFs, or drop them here.', { exact: true })).toHaveCount(2);
  const dialog = comparison(page);
  await expect(dialog).toHaveCount(0);
  await openComparisonPicker(page, [earlier, wrong]);
  const revised = revisionSlot(dialog, 'Revised');
  await expect(revised.getByRole('alert')).toBeVisible();
  await expect(button(dialog, 'Compare versions')).toBeDisabled();
  const [retry] = await Promise.all([page.waitForEvent('filechooser'), button(revised, 'Choose PDF Revised').click()]);
  await retry.setFiles(edited);
  await expect(revisionSlot(dialog, 'Earlier').getByText('original.pdf')).toBeVisible();
  await expect(revised.getByText('corrected.pdf')).toBeVisible();
  await button(dialog, 'Compare versions').click();
  await expect(dialog.getByText('5 pages with changes', { exact: true })).toBeVisible();
});

test('opens a comparison pair with an encrypted revision and waits for that file to be unlocked', async ({ page }) => {
  await page.goto('./compare-pdf-en.html');
  const locked = await readFile(new URL('../pdf-password-fixture.pdf', import.meta.url));
  await openComparisonPicker(page, [pdf('original.pdf', await revisionFixture(false)), pdf('revision.pdf', locked)]);
  const dialog = comparison(page);
  const revised = revisionSlot(dialog, 'Revised');
  await expect(button(dialog, 'Compare versions')).toBeDisabled();
  const input = revised.getByLabel('PDF password', { exact: true });
  await input.fill('synthetic-fixture-reader');
  await button(revised, 'Unlock').click();
  await expect(button(dialog, 'Compare versions')).toBeEnabled();
  await expect(revisionSlot(dialog, 'Earlier').getByText('original.pdf')).toBeVisible();
});

test('accepts identical comparison PDFs without reporting a change and preserves the one-file path', async ({ page }) => {
  await page.goto('./compare-pdf-en.html');
  const same = pdf('draft.pdf', await revisionFixture(false));
  await openComparisonPicker(page, [same, same]);
  const dialog = comparison(page);
  await button(dialog, 'Compare versions').click();
  await expect(dialog.getByText('No changes found in the selected pages', { exact: true })).toBeVisible();
  await page.reload();
  await openComparisonPicker(page, [same]);
  await expect(revisionSlot(dialog, 'Earlier').getByText('draft.pdf')).toBeVisible();
  await expect(button(dialog, 'Compare versions')).toBeDisabled();
  await revisedFile(dialog).setInputFiles(pdf('revision.pdf', await revisionFixture(true)));
  await expect(button(dialog, 'Compare versions')).toBeEnabled();
});

test('keeps comparison pairs separate from the PDF viewer and the homepage combine dialog', async ({ page }) => {
  await page.goto('./pdf-viewer-en.html');
  const [single] = await Promise.all([page.waitForEvent('filechooser'), button(page.locator('.tool-page-actions'), 'Choose PDF').click()]);
  expect(single.isMultiple()).toBe(false);
  const first = pdf('first.pdf', await revisionFixture(false));
  await single.setFiles(first);
  await expect(button(page, 'Find PDF tools')).toBeVisible();
  await expect(comparison(page)).toHaveCount(0);
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles([first, pdf('second.pdf', await revisionFixture(true))]);
  await expect(page.getByRole('dialog', { name: 'Merge PDFs', exact: true })).toBeVisible();
  await expect(comparison(page)).toHaveCount(0);
});

test('guides a German reader through reselecting a rejected revision PDF', async ({ page }) => {
  await page.goto('./compare-pdf-de.html');
  const choose = async (trigger, name, fixture) => {
    const choosing = page.waitForEvent('filechooser');
    await trigger.press('Enter');
    await (await choosing).setFiles(pdf(name, fixture));
  };
  const filename = 'Servicebericht revidiert.pdf';
  const valid = await revisionFixture(true);
  await choose(button(page, 'PDF auswählen'), 'Servicebericht alt.pdf', await revisionFixture(false));
  const dialog = page.getByRole('dialog', { name: 'PDF-Versionen vergleichen', exact: true });
  const revised = revisionSlot(dialog, 'Überarbeitete Version');
  const earlierRange = dialog.getByRole('textbox', { name: 'Seitenbereich Frühere Version', exact: true });
  const revisedRange = dialog.getByRole('textbox', { name: 'Seitenbereich Überarbeitete Version', exact: true });
  const start = button(dialog, 'Versionen vergleichen');
  await choose(button(revised, 'PDF auswählen Überarbeitete Version'), filename, valid);
  await earlierRange.fill('1');
  await revisedRange.fill('1');
  await start.press('Enter');
  await expect(dialog.locator('ins')).toHaveText('3 December');
  await button(dialog, 'Dateien oder Seitenbereiche ändern').press('Enter');

  await choose(button(revised, 'Ersetzen Überarbeitete Version'), filename, Buffer.from('%PDF-1.7\nInvalid local comparison file'));
  const warning = revised.getByRole('alert');
  const message = 'Die Datei ist keine gültige, vollständige PDF-Datei. Wählen Sie eine andere PDF-Datei aus.';
  const retry = button(revised, 'PDF auswählen Überarbeitete Version');
  await expect(warning).toHaveText(message);
  await expect(revised.getByText(filename, { exact: true })).toBeVisible();
  await expect(retry).toHaveAccessibleDescription(message);
  await expect(earlierRange).toHaveValue('1');
  await expect(start).toBeDisabled();

  await choose(retry, filename, valid);
  await expect(warning).toBeHidden();
  await expect(earlierRange).toHaveValue('1');
  await revisedRange.fill('1');
  await start.press('Enter');
  await expect(dialog.locator('ins')).toHaveText('3 December');
});

test('keeps page 12 in a pasted PDF comparison range longer than 400 characters', async ({ page }, proof) => {
  async function version(word) {
    const document = await PDFDocument.create();
    for (let number = 1; number <= 12; number++) {
      const leaf = document.addPage([200, 140]);
      leaf.drawText('Inspection site ' + number, { x: 12, y: 102, size: 12 });
      leaf.drawText(number === 12 ? 'The approved ' + word + ' must remain in service.' : 'No maintenance outstanding.',
        { x: 12, y: 76, size: 7 });
    }
    return document.save();
  }
  const [earlier, revised] = await Promise.all([version('pump'), version('sensor')]);
  await page.goto('./compare-pdf-en.html');
  const [opening] = await Promise.all([page.waitForEvent('filechooser'),
    button(page.locator('.tool-page-actions'), 'Choose PDF').press('Enter')]);
  await opening.setFiles(pdf('earlier.pdf', earlier));
  const dialog = comparison(page);
  const cards = dialog.locator('.revision-file');
  await cards.nth(1).locator('input[type=file]').setInputFiles(pdf('revised.pdf', revised));
  const full = '1,' + ' '.repeat(397) + '12';
  for (const slot of [0, 1]) {
    const range = cards.nth(slot).getByRole('textbox');
    await range.focus();
    await page.keyboard.insertText(full);
  }
  await button(dialog, 'Compare versions').click();
  await filter(dialog).selectOption('text');
  const status = await dialog.locator('.revision-summary-status [role=status]').textContent();
  expect(status, 'Pasted page selection must include the changed physical page 12').not.toContain('No changes found');
  await expect(dialog.locator('ins')).toHaveText('sensor', { timeout: 4000 });
  await expect(dialog.locator('del')).toHaveText('pump');
  const matches = dialog.locator('.revision-index-rows button');
  await expect(matches).toHaveCount(1);
  await expect(matches.first()).toContainText('Page 12');
  await button(dialog, 'Export report').click();
  const [download] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download report PDF').click()]);
  await download.saveAs(proof.outputPath('comparison-page-12.pdf'));
});

test('localizes French PDF comparison and report waits through cancel and retry', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const earlierName = 'releve-avant.pdf';
  const revisedName = 'releve-revise.pdf';
  const earlier = pdf(earlierName, await revisionFixture(false));
  const revised = pdf(revisedName, await revisionFixture(true));
  const received = [];
  page.on('download', (download) => received.push(download.suggestedFilename()));

  await page.goto('./compare-pdf-fr.html');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    button(page.locator('.tool-page-actions'), 'Choisir un PDF').press('Enter'),
  ]);
  await chooser.setFiles(earlier);
  const dialog = page.getByRole('dialog', { name: 'Comparer des versions PDF', exact: true });
  await revisedFile(dialog, 'Version révisée').setInputFiles(revised);
  const startComparison = button(dialog, 'Comparer les versions');
  const progress = dialog.locator('.revision-progress');

  async function cancelWithWorkerPaused(pattern, start, label, cancelName, reportRows) {
    let intercepted = 0;
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const pause = async (route) => {
      intercepted++;
      await held;
      await route.continue().catch(() => {});
    };
    await page.route(pattern, pause);
    try {
      await start.click();
      await expect.poll(() => intercepted, { timeout: 15_000 }).toBeGreaterThan(0);
      await expect(progress.getByRole('status')).toHaveText(label);
      await expect(progress.getByRole('progressbar', { name: label, exact: true })).toBeVisible();
      if (reportRows !== undefined) {
        await expect(progress.locator(':scope > bdi[dir=ltr]')).toHaveText('0 / ' + reportRows);
      }
      await button(dialog, cancelName).click();
      await expect(progress).toHaveCount(0);
      await expect(start).toBeEnabled();
    } finally {
      release();
      await page.unroute(pattern, pause);
    }
    return intercepted;
  }

  const matching = await cancelWithWorkerPaused(
    /\/revision\.worker(?:-[^/]+)?\.js(?:\?.*)?$/,
    startComparison, 'Appariement des pages…', 'Annuler la comparaison',
  );
  await expect(revisionSlot(dialog, 'Version antérieure')).toContainText(earlierName);
  await expect(revisionSlot(dialog, 'Version révisée')).toContainText(revisedName);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await startComparison.click();
  const list = dialog.getByRole('complementary', { name: 'Liste des modifications', exact: true });
  await expect(list).toBeVisible({ timeout: 20_000 });
  await expect(dialog.locator('.revision-summary-status [role=status]'))
    .toHaveText('5 pages avec des changements');

  await button(dialog, 'Exporter le rapport').click();
  const startReport = button(dialog, 'Télécharger le rapport PDF');
  const reporting = await cancelWithWorkerPaused(
    /\/revision-report\.worker(?:-[^/]+)?\.js(?:\?.*)?$/,
    startReport, 'Création du rapport…', 'Annuler l’exportation', 5,
  );
  expect(received).toEqual([]);
  await expect(list).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 25_000 }),
    startReport.click(),
  ]);
  expect(download.suggestedFilename()).toBe('rapport-de-comparaison-PDF.pdf');
  const path = evidence.outputPath('comparison-fr-progress-retry.pdf');
  await download.saveAs(path);
  const bytes = await readFile(path);
  const report = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(report.getTitle()).toBe('Rapport de comparaison PDF');
  expect(report.getPageCount()).toBeGreaterThanOrEqual(3);
  expect(report.getPage(0).node.Annots().size()).toBe(5);
  const contents = await Promise.all(report.getPages().map((_, index) => reportPageText(bytes, index + 1)));
  expect(contents[0]).toContain(earlierName);
  expect(contents[0]).toContain(revisedName);
  const details = contents.slice(1).join(' ');
  expect(details).toContain('22 November');
  expect(details).toContain('3 December');
  expect(received).toHaveLength(1);
  await evidence.attach('french-revision-progress', {
    body: JSON.stringify({ matchingWorkerRequests: matching, reportWorkerRequests: reporting,
      successfulDownloads: received.length, reportBytes: bytes.length, reportPages: report.getPageCount() }),
    contentType: 'application/json',
  });
});
