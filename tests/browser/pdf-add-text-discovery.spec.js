import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { toolHref } from '../../src/app/web-locales.js';
import { editablePdf } from '../pdf-fixture.mjs';
import { editorPdfTool, unexpectedPdfRequests } from './pdf-reader-tool.js';

const task = 'add-text-to-pdf';
const button = (root, name) => root.getByRole('button', { name, exact: true });
const upload = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const key = PDFName.of;

test('opens the Arabic typing entry, keeps unsupported text and saves a printable text box', async ({ browser, baseURL }, evidence) => {
  const { messages, tools } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url)));
  const text = (id) => messages[id];
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 740 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    const outside = unexpectedPdfRequests(page, baseURL);
    await page.goto(toolHref('pdf-editor', 'ar'));
    const entry = page.locator('.tool-related').getByRole('link', { name: tools[task][0], exact: true });
    await expect(entry).toHaveAttribute('href', toolHref(task, 'ar'));
    await entry.tap();
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page.locator('.tool-page-actions'), text('Choose PDF')).tap()]);
    expect(picker.isMultiple()).toBe(false);
    const source = await editablePdf();
    await picker.setFiles(upload('Site notes.pdf', source));
    const inspector = page.getByRole('complementary', { name: text('Edit options'), exact: true });
    const input = inspector.getByRole('textbox', { name: text('Text'), exact: true });
    const font = inspector.getByRole('spinbutton', { name: text('Font size'), exact: true });
    await expect(inspector.getByRole('heading', { name: text('Text to add') })).toBeVisible();
    await expect(input).toHaveValue('');
    await expect(input).toHaveAttribute('dir', 'auto');
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBe(320);
    await font.press('Control+a');
    await font.pressSequentially('14');
    await expect(font).toHaveValue('14');
    await expect(font).toHaveAttribute('aria-valuenow', '14');
    await font.press('Control+a');
    await font.pressSequentially('١٦');
    await expect(font).toHaveAttribute('aria-valuenow', '16');
    await page.screenshot({ path: evidence.outputPath('arabic-add-text-320.png') });

    const unsupported = 'مرحبا بالعالم \u{10ffff}';
    await input.fill(unsupported);
    await expect.poll(() => input.evaluate((element) => getComputedStyle(element).direction)).toBe('rtl');
    await button(page, text('Place in the middle')).tap();
    const [warning, suffix] = text('The PDF font cannot draw “{characters}”.').split('{characters}');
    await expect(page.getByRole('alert')).toContainText(warning.trim());
    if (suffix.trim()) await expect(page.getByRole('alert')).toContainText(suffix.trim());
    await expect(input).toHaveValue(unsupported);

    const content = 'مرحبا بالعالم / 現場メモ / Łódź';
    await input.fill(content);
    await button(page, text('Place in the middle')).tap();
    await expect(page.locator('.edit-sheet').getByRole('button', { name: content, exact: true })).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, text('Download PDF')).tap()]);
    const output = evidence.outputPath('arabic-interface-mixed-text.pdf');
    await download.saveAs(output);
    const pdf = await PDFDocument.load(await readFile(output), { updateMetadata: false, throwOnInvalidObject: true });
    const note = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref))
      .find((item) => String(item.lookup(key('Subtype'))) === '/FreeText');
    expect(note.lookup(key('Contents')).decodeText()).toBe(content);
    const fonts = note.lookup(key('AP')).lookup(key('N')).dict.lookup(key('Resources')).lookup(key('Font'));
    const names = fonts.values().map((ref) => String(pdf.context.lookup(ref).lookup(key('BaseFont')))).join(' ');
    expect(names).toContain('NotoSansArabic');
    expect(names).toContain('NotoSansCJKsc');
    expect(names).not.toContain('LastResort');
    expect(note.lookup(key('F')).asNumber() & 4).toBe(4);
    expect(note.lookup(key('AP')).lookup(key('N')).getContentsSize()).toBeGreaterThan(0);
    expect(note.lookup(key('RC')).decodeText()).toMatch(/font-size:16(?:\.0)?pt/u);
    await font.press('Control+a');
    await font.pressSequentially('100');
    await expect(font).toHaveAttribute('aria-invalid', 'true');
    await font.press('Enter');
    await expect(font).toHaveAttribute('aria-valuenow', '96');
    await expect(button(inspector, text('Update annotation'))).toBeEnabled();
    await font.press('ArrowDown');
    await expect(font).toHaveAttribute('aria-valuenow', '95');
    await font.fill('16');

    const [replacement] = await Promise.all([page.waitForEvent('filechooser'), button(page, text('Open file')).tap()]);
    expect(replacement.isMultiple()).toBe(true);
    await replacement.setFiles(upload('New site notes.pdf', source));
    const discard = page.getByRole('dialog', { name: text('Discard unsaved changes?'), exact: true });
    await expect(discard.or(input)).toBeVisible();
    if (await discard.isVisible()) await button(discard, text('Discard changes')).tap();
    await expect(input).toHaveValue('');
    await expect(page).toHaveURL(new URL(toolHref(task, 'ar'), baseURL).href);
    expect(outside).toEqual([]);
  } finally { await context.close(); }
});

test('focuses the desktop text draft and keeps it when the same tool is selected again', async ({ page }) => {
  await page.goto(toolHref(task, 'en'));
  await page.locator('input[type=file]').first().setInputFiles(upload('Sample.pdf', await editablePdf()));
  const inspector = page.getByRole('complementary', { name: 'Edit options' });
  const draft = inspector.getByRole('textbox', { name: 'Text', exact: true });
  await expect(draft).toBeFocused();
  await draft.fill('Please keep this draft');
  await button(page, 'Add text').click();
  await expect(draft).toHaveValue('Please keep this draft');
  await expect(draft).toBeFocused();
});

test('keeps unplaced text and styles across tools until placement or discard, scoped to one PDF', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(toolHref(task, 'en'));
  await page.locator('input[type=file]').first().setInputFiles(upload('Sample.pdf', await editablePdf()));
  const inspector = page.getByRole('complementary', { name: 'Edit options' });
  const draft = inspector.getByRole('textbox', { name: 'Text', exact: true });
  const font = inspector.getByRole('spinbutton', { name: 'Font size' });
  const discard = button(inspector, 'Discard draft');
  const addText = button(page, 'Add text');
  const enter = async (value) => {
    await draft.fill(value);
    await font.fill('26');
    await font.press('Enter');
    await button(page, 'Select').click();
  };
  const expectClean = async () => {
    await expect(draft).toBeFocused();
    await expect(draft).toHaveValue('');
    await expect(font).toHaveAttribute('aria-valuenow', '18');
    await expect(discard).toBeDisabled();
  };
  await enter('Unplaced');
  await page.keyboard.press('t');
  await expect(draft).toHaveValue('Unplaced');
  await expect(font).toHaveAttribute('aria-valuenow', '26');
  await discard.press('Enter');
  await expectClean();
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();
  await enter('Placed');
  await addText.click();
  await expect(draft).toHaveValue('Placed');
  await button(page, 'Place in the middle').click();
  await expect(button(page.locator('.edit-sheet'), 'Placed')).toBeVisible();
  await addText.click();
  await expectClean();
  await enter('Only in the original');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open file').click()]);
  const other = await PDFDocument.create();
  other.addPage([400, 500]);
  await chooser.setFiles(upload('Other.pdf', await other.save()));
  const overwrite = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
  await expect(overwrite.or(draft)).toBeVisible();
  if (await overwrite.isVisible()) await button(overwrite, 'Discard changes').click();
  await expectClean();
});

test('keeps a certified PDF readable when its signature prohibits adding text', async ({ page }) => {
  const source = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref(task, 'en'));
  await page.locator('input[type=file]').first().setInputFiles(upload('Certified original.pdf', source));
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('complementary', { name: 'Edit options' })).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await download.path())).toEqual(source);
});

test('inserts a local date from tool search and cancels a second date without losing pending text', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2024, 1, 29, 12));
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(upload('Receipt.pdf', await editablePdf()));
  await expect(button(page, 'Edit PDF')).toBeVisible();
  await page.keyboard.press('Control+/');
  const tools = page.getByRole('dialog', { name: 'Find a PDF tool' });
  await tools.getByRole('combobox').fill('Insert date');
  await expect(tools.getByRole('option').first()).toHaveAttribute('id', /-insert-date$/u);
  await page.keyboard.press('Enter');
  const inspector = page.getByRole('complementary', { name: 'Edit options' });
  const draft = inspector.getByRole('textbox', { name: 'Text', exact: true });
  await expect(draft).toHaveValue('02/29/2024', { timeout: 18_000 });
  await expect(draft).toBeFocused();
  await inspector.getByRole('combobox', { name: 'Date format' }).selectOption('2024-02-29');
  await expect(draft).toHaveValue('2024-02-29');
  await draft.fill('29 Feb 2024');
  await button(page, 'Place in the middle').press('Enter');
  await expect(button(page.locator('.edit-sheet'), '29 Feb 2024')).toBeVisible();

  await button(page, 'Add text').click();
  await draft.fill('Other details');
  await button(page, 'Sign').press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Sign the PDF' });
  await button(dialog, 'Insert date').press('Enter');
  await expect(draft).toHaveValue('02/29/2024');
  await expect(draft).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(draft).toHaveValue('Other details');
  await expect(draft).toBeFocused();
  await button(page, 'Download PDF').click();
  const pending = page.getByRole('dialog', { name: 'Add text · Unsaved changes' });
  await expect(pending.getByRole('textbox')).toHaveValue('Other details');
  const [download] = await Promise.all([
    page.waitForEvent('download'), button(pending, 'Download without these changes').click(),
  ]);
  await expect(draft).toHaveValue('Other details');
  const pdf = await PDFDocument.load(await readFile(await download.path()));
  const dates = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref))
    .filter((note) => String(note.lookup(key('Subtype'))) === '/FreeText');
  expect(dates.map((note) => note.lookup(key('Contents')).decodeText())).toEqual(['29 Feb 2024']);
  expect(dates[0].lookup(key('F')).asNumber() & 4).toBe(4);
});

test('warns about unplaced text on save and return to reading, then keeps focus for placement', async ({ page }) => {
  test.setTimeout(65_000);
  const downloads = [];
  page.on('download', (file) => downloads.push(file));
  await page.goto('./?lang=en');
  const source = Buffer.from(await editablePdf());
  await page.locator('input[type=file]').first().setInputFiles(upload('Licence.pdf', source));
  await button(page, 'Edit PDF').click({ timeout: 25_000 });
  await expect(page.locator('.edit-sheet[aria-busy=false]')).toBeVisible({ timeout: 25_000 });
  await (await editorPdfTool(page, 'Add text')).click();
  const inspector = page.getByRole('complementary', { name: 'Edit options' });
  const draft = inspector.getByRole('textbox', { name: 'Text', exact: true });
  const message = 'This text has not been placed on the page.';
  const wording = 'Licence renewal\nHarbour office';
  await draft.fill('   ');
  const [blank] = await Promise.all([page.waitForEvent('download'), draft.press('Control+s')]);
  expect(await readFile(await blank.path())).toEqual(source);
  await draft.fill(wording);
  await draft.press('Control+s');
  const reminder = page.getByRole('dialog', { name: 'Add text · Unsaved changes' });
  await expect(reminder).toHaveAccessibleDescription(message);
  await expect(reminder.getByRole('textbox', { name: message })).toHaveValue(wording);
  await expect(reminder.getByRole('textbox')).not.toBeEditable();
  await expect(button(reminder, 'Keep editing')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(reminder).toHaveCount(0);
  await button(page, 'Select').click();
  await button(page, 'Back to reading').click();
  const leave = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await expect(leave).toHaveAccessibleDescription(message);
  await expect(button(leave, 'Keep editing')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(wording);
  expect(downloads).toHaveLength(1);
  await button(page, 'Place in the middle').click();
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  const [placed] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  const pdf = await PDFDocument.load(await readFile(await placed.path()));
  const text = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref))
    .filter((note) => String(note.lookup(key('Subtype'))) === '/FreeText');
  expect(text.map((note) => note.lookup(key('Contents')).decodeText().replace(/\r\n?/gu, '\n'))).toEqual([wording]);
  expect(downloads).toHaveLength(2);
});

test('reviews a sticky note and unplaced text separately before downloading', async ({ page }) => {
  test.setTimeout(65_000);
  const source = Buffer.from(await editablePdf());
  const downloads = [];
  page.on('download', (file) => downloads.push(file));
  await page.goto(toolHref(task, 'en'));
  await page.locator('input[type=file]').first().setInputFiles(upload('Terms.pdf', source));
  const sheet = page.locator('.edit-sheet[aria-busy=false]');
  await expect(sheet).toBeVisible({ timeout: 25_000 });
  const draft = page.getByRole('complementary', { name: 'Edit options' }).getByRole('textbox', { name: 'Text', exact: true });
  await draft.fill('Review due in April');
  await (await editorPdfTool(page, 'Review')).click();
  const review = page.getByRole('region', { name: 'PDF review' });
  await button(review, 'Add sticky note').click();
  await sheet.click({ position: { x: 164, y: 139 } });
  await review.getByRole('textbox', { name: 'Note text' }).fill('Check the figures');
  const note = page.getByRole('dialog', { name: 'Unposted sticky note on page 1.' });
  const reminder = page.getByRole('dialog', { name: 'Add text · Unsaved changes' });
  for (let attempt = 0; attempt < 2; attempt++) {
    await button(page, 'Download PDF').click();
    await expect(note.getByRole('textbox')).toHaveValue('Check the figures');
    await button(note, 'Download without this note').click();
    await expect(reminder.getByRole('textbox')).toHaveValue('Review due in April');
    expect(downloads).toHaveLength(attempt);
    if (!attempt) {
      const [skipped] = await Promise.all([
        page.waitForEvent('download'), button(reminder, 'Download without these changes').click(),
      ]);
      expect(await readFile(await skipped.path())).toEqual(source);
    } else {
      await button(reminder, 'Keep editing').click();
      await expect(draft).toBeFocused();
      await expect(draft).toHaveValue('Review due in April');
    }
  }
});
