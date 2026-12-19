import { expect, test } from '@playwright/test';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { contentText, pageContentStreams } from '../../src/pdf/content-stream.js';
import { firstSourceLine, originalParagraphPdf, originalTextPdf, paragraphDraft, rotatedParagraphDraft, rotatedSource,
  secondSourceLine } from '../pdf-replacement-fixture.mjs';
import { clippedReplacementPdf, clippedReplacementText, clippedRunRect, clippedSourceText } from '../pdf-replacement-source-clip-fixture.mjs';

const evidence = process.env.STRATA_REPLACEMENT_EVIDENCE;
const button = (root, name) => root.getByRole('button', { name, exact: true });
const tool = (page) => page.getByRole('region', { name: 'Replace text on the page', exact: true });
const preview = (page) => page.getByRole('dialog', { name: 'Preview changes to original text', exact: true });
const input = (page) => tool(page).getByRole('textbox', { name: 'Replacement text', exact: true });
const formNotice = (dialog) => dialog.getByRole('status').filter({
  hasText: 'The preview shows saved form values. Your unsaved entries are kept in the editor.',
});

async function open(page, bytes, edit = true) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Service notice.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  if (edit) {
    await button(page, 'Edit PDF').click();
    await expect(page.locator('.edit-sheet img')).toBeVisible({ timeout: 16_000 });
  }
}

async function chooseTool(page, title) {
  const action = button(page, title);
  if (!await action.isVisible()) await button(page, 'Editing tools').click();
  await action.click();
}

async function find(page, phrase, number) {
  await tool(page).getByLabel('Find original text').fill(phrase);
  await button(tool(page), 'Find').click();
  await button(tool(page), `Page ${number} · ${phrase}`).click();
}

async function editText(page, value) {
  await input(page).fill(value);
  await button(tool(page), 'Replace this match').click();
  return preview(page);
}

const pendingEdits = (page) => page.getByRole('dialog', { name: 'Text edit pending', exact: true });

async function omitPendingText(page) {
  const pending = pendingEdits(page);
  await expect(pending).toHaveAccessibleDescription('Download PDF');
  const [file] = await Promise.all([
    page.waitForEvent('download'), button(pending, 'Download without these changes').click(),
  ]);
  return readFile(await file.path());
}

async function savedPdf(page) {
  const pending = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  return readFile(await (await pending).path());
}

test('previews and exports manual formatting on one chosen line, then undoes it', async ({ page }) => {
  test.setTimeout(75_000);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  const sheet = pdf.addPage([540, 580]);
  sheet.setCropBox(24, 37, 490, 500);
  sheet.drawText('January record: 14.2%', { x: 68, y: 320, font, size: 18 });
  sheet.drawText('Control record: 14.2%', { x: 68, y: 212, font, size: 18 });
  sheet.drawLine({ start: { x: 260, y: 306 }, end: { x: 260, y: 364 }, thickness: .6 });
  const source = await pdf.save();
  await open(page, source);
  await chooseTool(page, 'Replace original text');
  const panel = tool(page);
  const locate = async () => {
    await panel.getByLabel('Find original text').fill('14.2%');
    await button(panel, 'Find').click();
    await expect(panel.locator('.replace-results button')).toHaveCount(2);
    await panel.locator('.replace-results button').first().click();
  };
  await locate();
  await button(panel, 'Red').click();
  await expect(panel.getByLabel('Text color')).toHaveValue('#ff0000');
  await button(panel, 'Bold').click();
  await button(panel, 'Italic').click();
  await panel.getByLabel('Font family').selectOption('sans');
  const size = panel.getByLabel('Font size (pt)');
  await size.fill('49');
  const action = button(panel, 'Preview text formatting');
  await expect(action).toBeDisabled();
  await expect(input(page)).not.toBeEditable();
  await size.fill('48');
  await action.click();
  const dialog = page.getByRole('dialog', { name: 'Preview text formatting' });
  await expect(dialog.getByRole('alert')).toContainText('overlap nearby page content', { timeout: 15_000 });
  await expect(button(dialog, 'Confirm formatting')).toHaveCount(0);
  await button(dialog, 'Back to editing').click();
  await expect(button(panel, 'Bold')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(panel, 'Red')).toHaveAttribute('aria-pressed', 'true');
  await size.fill('٢١');
  await action.click();
  await expect(dialog).toContainText('Times-Roman · 18 pt');
  await expect(dialog).toContainText('Helvetica-BoldOblique · 21 pt');
  await expect(dialog).toContainText('#FF0000');
  await button(dialog, 'Confirm formatting').click();
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  const edited = await savedPdf(page);
  const copy = await PDFDocument.load(edited);
  expect(contentText(pageContentStreams(copy.getPage(0)))).toContain('1 0 0 rg');
  expect(copy.getPage(0).getCropBox()).toEqual(sheet.getCropBox());
  const fonts = copy.getPage(0).node.Resources().lookup(PDFName.of('Font'));
  expect(fonts.entries().some(([, ref]) => copy.context.lookup(ref).get(PDFName.of('BaseFont')).toString() === '/Helvetica-BoldOblique')).toBe(true);
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  expect(await savedPdf(page)).toEqual(Buffer.from(source));
  await open(page, edited);
  await chooseTool(page, 'Replace original text');
  await locate();
  await button(panel, 'Regular').click();
  await button(panel, 'Upright').click();
  await button(page, 'Download PDF').click();
  await expect(dialog).toContainText('Helvetica-BoldOblique · 21 pt');
  await expect(dialog).toContainText('Helvetica · 21 pt');
  const [download] = await Promise.all([
    page.waitForEvent('download'), button(dialog, 'Confirm formatting · Download PDF').click(),
  ]);
  const restored = await PDFDocument.load(await readFile(await download.path()));
  expect(restored.getPage(0).getCropBox()).toEqual(sheet.getCropBox());
});

test('changes the color alone and reads the saved fill back from the downloaded PDF', async ({ page }) => {
  test.setTimeout(75_000);
  const panel = tool(page);
  const dialog = page.getByRole('dialog', { name: 'Preview text formatting' });
  const previewColor = async (bytes, color) => {
    await open(page, bytes);
    await chooseTool(page, 'Replace original text');
    await find(page, 'Service continuity notice', 1);
    await panel.getByLabel('Text color').fill(color);
    await button(panel, 'Preview text formatting').click();
    await expect(dialog).toContainText(color.toUpperCase(), { timeout: 15_000 });
  };
  await previewColor(await originalTextPdf(), '#246abc');
  await expect(dialog).toContainText('#000000');
  await button(dialog, 'Confirm formatting').click();
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  await previewColor(await savedPdf(page), '#ab6219');
  await expect(dialog).toContainText('#246ABC');
  await expect(dialog.getByText('Helvetica-Bold · 23 pt')).toHaveCount(2);
});

test('keeps a pending style separate from wording edits and supports reset on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, await originalTextPdf());
  await chooseTool(page, 'Replace original text');
  const panel = tool(page);
  await button(panel, 'Whole paragraph').click();
  await find(page, 'Service continuity notice', 1);
  await button(panel, 'Format selected text').click();
  await expect(input(page)).toHaveValue('Service continuity notice');
  await panel.getByLabel('Text color').fill('#246abc');
  await expect(panel).toContainText('#246ABC');
  await button(panel, 'Italic').click();
  await panel.getByLabel('Font size (pt)').fill('19.5');
  await find(page, 'A17', 1);
  await expect(panel).toContainText('Italic · 19.5 pt');
  await button(panel, 'Resume text edit').click();
  await expect(panel.getByLabel('Font size (pt)')).toHaveValue('19.5');
  await expect(panel.getByLabel('Text color')).toHaveValue('#246abc');
  await button(panel, 'Original').click();
  await expect(panel).not.toContainText('#246ABC');
  await expect(button(panel, 'Italic')).toHaveAttribute('aria-pressed', 'true');
  expect(await panel.locator('.source-text-format').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await button(panel, 'Reset').click();
  await expect(input(page)).toBeEditable();
  await input(page).fill('Existing notice');
  await expect(button(panel, 'Bold')).toHaveCount(0);
  await expect(button(panel, 'Replace this match')).toBeEnabled();
  await expect(button(panel, 'Preview text formatting')).toHaveCount(0);
});

test('uses the entire reference in Find, text marks and single replacement and preserves oversized drafts', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([1191, 842]);
  const lines = [
    'When the harbour office requests renewal of this licence, the applicant must include proof of insurance and the most recent inspection certificate.',
    'Please retain the harbour receipt and check the reference against the original entry before signing the schedule for berth ',
  ];
  for (const [index, berth] of ['BS-1541', 'BS-1542'].entries()) {
    sheet.drawText(lines[0], { x: 60, y: 710 - index * 160, size: 11 });
    sheet.drawText(lines[1] + berth, { x: 60, y: 690 - index * 160, size: 11 });
  }
  const target = lines.join(' ') + 'BS-1542';
  const bytes = await pdf.save();
  await open(page, bytes);
  await page.keyboard.press('Control+f');
  const bar = page.locator('.edit-content-find');
  const query = bar.getByRole('textbox');
  await query.fill(target);
  await expect(query).toHaveValue(target);
  await query.press('Enter');
  await expect(bar.getByRole('status')).toHaveText('1 / 1');
  await query.press('Escape');
  await page.keyboard.press('h');
  await button(page, 'Find text on this page').click();
  const mark = page.getByRole('textbox', { name: 'Text to find', exact: true });
  await mark.fill(target);
  await expect(mark).toHaveValue(target);
  await mark.press('Enter');
  await expect(page.locator('.review-composer .replace-results button')).toHaveCount(1);
  await chooseTool(page, 'Replace original text');
  const field = tool(page).getByLabel('Find original text');
  await field.fill(target);
  await expect(field).toHaveValue(target);
  await field.press('Enter');
  const matches = tool(page).locator('.replace-results button');
  await expect(matches).toHaveCount(1);
  await matches.click();
  await expect(input(page)).toHaveValue(/berth BS-1542$/);
  const longDraft = 'A'.repeat(1200) + 'Z';
  const dialog = await editText(page, longDraft);
  await expect(dialog.getByRole('alert')).toContainText('Choose fewer lines or enter less text for one edit.');
  await button(dialog, 'Back to editing').click();
  await expect(input(page)).toHaveValue(longDraft);
  await editText(page, 'Renewed berth BS-1543');
  await button(dialog, 'Confirm replacement').click();
  await expect(dialog).toHaveCount(0);
  await button(page, 'Undo PDF edit').click();
  expect(await savedPdf(page)).toEqual(Buffer.from(bytes));
});

test('distinguishes accented trading names before replacing one source match', async ({ page }) => {
  const pdf = await PDFDocument.create();
  for (const text of ['Café Riverside', 'Cafe Market', 'CAFE Abbey']) {
    pdf.addPage([520, 650]).drawText(text, { x: 66, y: 558, size: 20 });
  }
  const source = await pdf.save();
  await open(page, source);
  await page.keyboard.press('Control+f');
  const broad = button(page.locator('.edit-content-find'), 'Ignore accents');
  await broad.click();
  await expect(broad).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await chooseTool(page, 'Replace original text');
  const field = tool(page).getByLabel('Find original text');
  const results = tool(page).locator('.replace-results button');
  await field.fill('Cafe\u0301');
  await button(tool(page), 'Find').click();
  await expect(results).toHaveCount(1);
  await expect(results.first()).toHaveAccessibleName('Page 1 · Café');
  await field.fill('Cafe');
  await button(tool(page), 'Find').click();
  await expect(results).toHaveCount(2);
  await expect(results.first()).toHaveAccessibleName('Page 2 · Cafe');
  await expect(results.last()).toHaveAccessibleName('Page 3 · CAFE');
  await results.first().click();
  await expect(input(page)).toHaveValue('Cafe');
  const dialog = await editText(page, 'Pier');
  await button(dialog, 'Confirm replacement').click();
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  const updated = await savedPdf(page);
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  expect(await savedPdf(page)).toEqual(Buffer.from(source));
  await open(page, updated);
  await chooseTool(page, 'Replace original text');
  await find(page, 'Pier', 2);
  await expect(input(page)).toHaveValue('Pier');
  await find(page, 'Café', 1);
  await expect(input(page)).toHaveValue('Café');
});

test('blocks a replacement that would leave a detached accent on the new word', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([520, 650]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const size = 22, x = 82, y = 540;
  sheet.drawText('Cafe    Dock Gate', { x, y, font, size });
  // This accent is painted over the final e in a separate operation after the rest of the line.
  sheet.drawText('´', { x: x + font.widthOfTextAtSize('Caf', size), y, font, size });
  const source = await pdf.save();
  await open(page, source);
  await chooseTool(page, 'Replace original text');
  await find(page, 'Cafe', 1);
  const dialog = await editText(page, 'Pier');
  await expect(dialog).toContainText('The surrounding text would change.', { timeout: 15000 });
  await expect(button(dialog, 'Confirm replacement')).toHaveCount(0);
  await button(dialog, 'Back to editing').click();
  await expect(input(page)).toHaveValue('Pier');
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();
  await input(page).fill('Cafe');
  expect(await savedPdf(page)).toEqual(Buffer.from(source));
});

test('edits two source lines by dragging and keeps nearby graphics, a link and a form', async ({ page }) => {
  const bytes = await originalTextPdf();
  const outside = unexpectedPdfRequests(page, test.info().project.use.baseURL);
  await open(page, bytes);
  await chooseTool(page, 'Replace original text');
  await expect(tool(page).getByText('Click a line, drag across lines in one paragraph, or find the text you want to change.')).toBeVisible();
  const sheet = page.locator('.edit-sheet.mode-replace-text');
  await expect(sheet.getByRole('img')).toBeVisible();
  const rect = await sheet.boundingBox();
  const dragPoint = (x, y) => [rect.x + x / 600 * rect.width, rect.y + y / 720 * rect.height];
  await page.mouse.move(...dragPoint(60, 154));
  await page.mouse.down();
  await page.mouse.move(...dragPoint(250, 175), { steps: 12 });
  await page.mouse.up();
  await expect(input(page)).toHaveValue(firstSourceLine + '\n' + secondSourceLine);
  const dialog = await editText(page, 'North gate opens Monday.\n新许可编号 A26。');
  const edited = dialog.getByRole('img', { name: 'Edited page 1', exact: true });
  await expect(edited).toBeVisible({ timeout: 14_000 });
  await expect(dialog.getByRole('slider')).toHaveValue('0');
  expect(await edited.evaluate((image) => image.width / image.height)).toBeGreaterThan(2);
  if (evidence) await page.screenshot({ path: join(evidence, 'replacement-preview.png'), animations: 'disabled' });
  await button(dialog, 'Show full page').click();
  await expect.poll(() => edited.evaluate((image) => image.width / image.height)).toBeLessThan(1);
  await expect(formNotice(dialog)).toHaveCount(0);
  await button(dialog, 'Show edited area').click();
  await button(dialog, 'Confirm replacement').click();
  await expect(page.getByText('The page text has been replaced.', { exact: true })).toBeVisible();
  const output = await savedPdf(page);
  const pdf = await PDFDocument.load(output);
  expect(pdf.getForm().getTextField('Filed by').getText()).toBe('Desk A');
  const name = PDFName.of;
  const link = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref))
    .find((item) => item.lookup(name('Subtype')) === name('Link'));
  expect(link.lookup(name('A')).lookup(name('URI')).decodeText()).toBe('https://example.org/permit-info');
  if (evidence) {
    await writeFile(join(evidence, 'replacement-source.pdf'), bytes);
    await writeFile(join(evidence, 'replacement-upright.pdf'), output);
  }
  await open(page, output, false);
  await button(page, 'Reading').click();
  await expect(page.getByRole('article')).toContainText('新许可编号 A26。');
  await expect(page.getByRole('article')).not.toContainText('North intake');
  expect(outside).toEqual([]);
});

test('keeps original text inside its clipping rectangle after download', async ({ page }, proof) => {
  test.setTimeout(80_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const source = Buffer.from(await clippedReplacementPdf());
  await open(page, source);
  await chooseTool(page, 'Replace original text');
  await find(page, clippedSourceText, 1);
  const dialog = await editText(page, clippedReplacementText);
  const confirm = button(dialog, 'Confirm replacement');
  await expect(confirm).toBeEnabled({ timeout: 25_000 });
  await confirm.click();
  await expect(page.getByText('The page text has been replaced.', { exact: true })).toBeVisible();
  const saved = await savedPdf(page);
  await button(page, 'Undo PDF edit').click();
  const undo = await savedPdf(page);
  expect(undo).toEqual(source);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await Promise.all([
      writeFile(proof.outputPath('replacement-clip-source.pdf'), source),
      writeFile(proof.outputPath('replacement-clip-saved.pdf'), saved),
      writeFile(proof.outputPath('replacement-clip-undo.pdf'), undo),
    ]);
  }

  await open(page, saved, false);
  const painted = page.locator('.pdf-sheet canvas').first();
  await expect(painted).toBeVisible();
  const ink = () => painted.evaluate((canvas, rect) => {
    const scaleX = canvas.width / 420;
    const scaleY = canvas.height / 530;
    const [left, bottom, width, height] = rect;
    const y = Math.floor((530 - bottom - height - 2) * scaleY);
    const rows = Math.ceil((height + 4) * scaleY);
    const context = canvas.getContext('2d');
    function tally(x, end) {
      const first = Math.ceil(x * scaleX);
      const { data } = context.getImageData(first, y, Math.floor(end * scaleX) - first, rows);
      let blue = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 120 && data[i + 2] - Math.max(data[i], data[i + 1]) > 40) blue += 1;
      }
      return blue;
    }
    return { inside: tally(left, left + width - 2), beyondRight: tally(left + width + 2, left + width + 44) };
  }, clippedRunRect);
  await expect.poll(async () => (await ink()).inside).toBeGreaterThan(15);
  expect((await ink()).beyondRight).toBe(0);
  const pdf = await PDFDocument.load(saved, { updateMetadata: false });
  expect(pdf.getForm().getTextField('Retained ID').getText()).toBe('QR-442');
  await button(page, 'Reading').click();
  await expect(page.getByRole('article')).toContainText(clippedReplacementText);
  await expect(page.getByRole('article')).not.toContainText(clippedSourceText);
});

test('reviews the visible replacement before downloading and exports only the chosen version', async ({ page }) => {
  const source = await originalTextPdf();
  const downloads = [];
  page.on('download', (file) => downloads.push(file));
  await open(page, source);
  await chooseTool(page, 'Replace original text');
  await find(page, 'North intake', 1);
  await input(page).fill('West gate');
  await input(page).press('Control+s');
  const dialog = preview(page);
  const confirm = button(dialog, 'Confirm replacement · Download PDF');
  await expect(confirm).toBeEnabled({ timeout: 16000 });
  expect(downloads).toHaveLength(0);
  await button(dialog, 'Back to editing').click();
  await expect(input(page)).toHaveValue('West gate');
  await button(page, 'Download PDF').click();
  const [original] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download without this edit').click()]);
  expect(await readFile(await original.path())).toEqual(Buffer.from(source));
  await expect(input(page)).toHaveValue('West gate');
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();

  await input(page).press('Meta+s');
  await expect(confirm).toBeEnabled({ timeout: 16000 });
  const [edited] = await Promise.all([page.waitForEvent('download'), confirm.press('Enter')]);
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  expect(await savedPdf(page)).toEqual(Buffer.from(source));
  expect(downloads).toHaveLength(3);
  await open(page, await readFile(await edited.path()), false);
  await button(page, 'Reading').click();
  await expect(page.getByRole('article')).toContainText('West gate');
  await expect(page.getByRole('article')).not.toContainText('North intake');
});

test('checks note and text drafts separately before exporting PDF pages as JPEG', async ({ page }) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, await originalTextPdf());
  await chooseTool(page, 'Replace original text');
  await find(page, 'A17', 1);
  await input(page).fill('B24');
  await chooseTool(page, 'Review');
  const review = page.getByRole('region', { name: 'PDF review' });
  await button(review, 'Add sticky note').click();
  await page.locator('.edit-sheet[aria-busy=false]').click({ position: { x: 150, y: 130 } });
  await review.getByLabel('Note text', { exact: true }).fill('Call before posting');
  const note = page.getByRole('dialog', { name: 'Unposted sticky note on page 1.', exact: true });
  const pending = pendingEdits(page);
  const images = page.getByRole('dialog', { name: 'PDF to images', exact: true });
  const askForJpeg = async () => {
    await button(page, 'Find PDF tools').click();
    const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
    await finder.getByRole('combobox').fill('PDF to JPG');
    await finder.getByRole('option', { name: /^PDF to images/u }).click();
    await expect(note).toHaveAccessibleDescription('PDF to images');
    await expect(button(note, 'Back to note')).toBeFocused();
    await expect(note.getByRole('textbox')).toHaveValue('Call before posting');
    await button(note, 'Continue without this note').click();
    await expect(pending).toHaveAccessibleDescription('PDF to images');
    await expect(button(pending, 'Resume text edit')).toBeFocused();
    await expect(pending.getByRole('textbox')).toHaveValue('B24');
    await expect(images).toHaveCount(0);
  };
  await askForJpeg();
  await button(pending, 'Continue without these changes').click();
  await expect(images.getByLabel('Image format')).toHaveValue('jpg');
  await button(images, 'Close dialog').click();
  await askForJpeg();
  await button(pending, 'Resume text edit').click();
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue('B24');
});

test('reviews pending original text across pages before sharing, printing or compressing', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, await originalTextPdf());
  await chooseTool(page, 'Replace original text');
  await find(page, 'A17', 2);
  await input(page).fill('B25');
  const pending = pendingEdits(page);
  const downloads = [];
  page.on('download', (event) => downloads.push(event));
  await input(page).press('Control+p');
  await expect(button(pending, 'Resume text edit')).toBeFocused();
  await expect(pending.getByText('Print PDF', { exact: true })).toBeVisible();
  await expect(pending).toHaveAccessibleDescription('Print PDF');
  await expect(page.locator('iframe.native-print-frame')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(input(page)).toHaveValue('B25');
  await find(page, 'A17', 1);
  await input(page).fill('B24');
  await input(page).press('Control+s');
  await expect(pending).toHaveAccessibleDescription('Download PDF');
  await expect(pending.getByRole('textbox')).toHaveCount(2);
  await expect(button(pending, 'Resume text edit · Page 1')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(input(page)).toHaveValue('B24');
  await button(page, 'Compress PDF').click();
  await expect(pending.getByText('Compress PDF', { exact: true })).toBeVisible();
  await expect(pending).toHaveAccessibleDescription('Compress PDF');
  await expect(button(pending, 'Resume text edit · Page 1')).toBeFocused();
  await button(pending, 'Resume text edit · Page 2').click();
  await expect(input(page)).toHaveValue('B25');
  await expect(page.locator('.edit-sheet img')).toHaveAttribute('alt', 'Preview of page 2');
  await button(page, 'Forms').click();
  await button(page, 'Share PDF').click();
  const share = page.getByRole('dialog', { name: 'Share this PDF', exact: true });
  await expect(share).toHaveCount(0);
  await expect(pending.getByText('Share PDF', { exact: true })).toBeVisible();
  await expect(pending).toHaveAccessibleDescription('Share PDF');
  await button(pending, 'Resume text edit · Page 1').click();
  await expect(page.locator('.edit-sheet img')).toHaveAttribute('alt', 'Preview of page 1');
  await expect(input(page)).toHaveValue('B24');
  await expect(input(page)).toBeFocused();
  expect(downloads).toHaveLength(0);
  await button(tool(page), 'Replace this match').click();
  await button(preview(page), 'Confirm replacement').click({ timeout: 20_000 });
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  await button(page, 'Share PDF').click();
  await expect(pending.getByRole('textbox', { name: 'Replacement text', exact: true })).toHaveValue('B25');
  await expect(pending.getByText('Page 2', { exact: true })).toBeVisible();
  await button(pending, 'Continue without these changes').click();
  await expect(button(share, 'Download file')).toBeEnabled();
  await button(share, 'Close').click();
  await button(page, 'Share PDF').click();
  await button(pending, 'Resume text edit').click();
  await expect(input(page)).toHaveValue('B25');
  expect(downloads).toHaveLength(0);
});

test('retains more than twenty original text drafts while paging through the download reminder', async ({ page }) => {
  test.setTimeout(90_000);
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([420, 650]);
  const values = Array.from({ length: 25 }, (_, index) => 'Bay ' + (index + 1));
  values.forEach((_, index) => sheet.drawText('North gate', { x: 44, y: 606 - index * 23, size: 13 }));
  const source = await pdf.save();
  await open(page, source);
  await chooseTool(page, 'Replace original text');
  await tool(page).getByLabel('Find original text').fill('North gate');
  await button(tool(page), 'Find').click();
  const matches = button(tool(page), 'Page 1 · North gate');
  await expect(matches).toHaveCount(values.length);
  for (const [index, value] of values.entries()) {
    await matches.nth(index).click();
    await expect(input(page)).toHaveValue('North gate');
    await input(page).fill(value);
  }
  await input(page).press('Control+s');
  const pending = pendingEdits(page);
  const drafts = pending.getByRole('textbox', { name: 'Replacement text', exact: true });
  const resume = button(pending, 'Resume text edit · Page 1');
  const next = button(pending, 'Next items page');
  await expect(pending.getByText('1–12 of 25 items', { exact: true })).toBeVisible();
  const review = async (count) => {
    await expect(drafts).toHaveCount(count);
    await expect(resume.first()).toBeFocused();
    return drafts.evaluateAll((nodes) => nodes.map((node) => node.value));
  };
  const newest = await review(12);
  await next.press('Enter');
  const middle = await review(12);
  await next.click();
  await expect(next).toBeDisabled();
  const oldest = await review(1);
  expect([...newest, ...middle, ...oldest]).toEqual([...values].reverse());
  await button(pending, 'Previous items page').click();
  await expect(drafts.first()).toHaveValue('Bay 13');
  expect(await omitPendingText(page)).toEqual(Buffer.from(source));
  await button(page, 'Download PDF').click();
  const group = pending.getByLabel('Page number for items');
  await group.fill('3');
  await group.press('Enter');
  await expect(drafts).toHaveCount(1);
  await resume.press('Enter');
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue('Bay 1');
  await input(page).fill('North gate');
  await page.keyboard.press('Control+s');
  await expect(pending.getByText('1–12 of 24 items', { exact: true })).toBeVisible();
  await next.click();
  await expect(drafts.last()).toHaveValue('Bay 2');
});

test('resumes independent replacements after earlier text shrinks on the same page and across pages', async ({ page }) => {
  await open(page, await originalTextPdf());
  await chooseTool(page, 'Replace original text');
  await find(page, 'A17', 2);
  await input(page).fill('B25');
  await find(page, 'A17', 1);
  await input(page).fill('B24');
  await find(page, 'North intake', 1);
  const dialog = await editText(page, 'West');
  await button(dialog, 'Confirm replacement').click({ timeout: 16_000 });

  const resume = button(page, 'Resume text edit');
  for (const [number, value] of [[1, 'B24'], [2, 'B25']]) {
    await resume.click();
    await expect(page.locator('.edit-sheet img')).toHaveAttribute('alt', 'Preview of page ' + number);
    await expect(input(page)).toHaveValue(value);
    await button(tool(page), 'Replace this match').click();
    await button(dialog, 'Confirm replacement').click({ timeout: 16_000 });
  }
  await expect(input(page)).toHaveCount(0);
  await expect(resume).toHaveCount(0);
  await find(page, 'B25', 2);
  await expect(input(page)).toHaveValue('B25');
  await find(page, 'B24', 1);
  await expect(input(page)).toHaveValue('B24');
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  await expect(resume).toHaveCount(0);
  await find(page, 'A17', 2);
  await expect(input(page)).toHaveValue('A17');
});

test('keeps overlapping replacement wording for copying without binding it to changed text', async ({ page }) => {
  await open(page, await originalTextPdf());
  await chooseTool(page, 'Replace original text');
  await find(page, 'North intake', 1);
  await input(page).fill('Wine desk');
  await find(page, 'North', 1);
  const dialog = await editText(page, 'West');
  await button(dialog, 'Confirm replacement').click({ timeout: 16_000 });
  const copy = page.getByRole('textbox', { name: 'Text edit pending · Page 1', exact: true });
  await expect(copy).toHaveValue('Wine desk');
  await expect(copy).not.toBeEditable();
  await expect(button(page, 'Resume text edit')).toHaveCount(0);
  await expect(input(page)).toHaveCount(0);
  await button(page, 'Download PDF').click();
  const pending = pendingEdits(page);
  await expect(pending.getByRole('textbox')).toHaveValue('Wine desk');
  await expect(button(pending, 'Resume text edit')).toHaveCount(0);
  const output = await omitPendingText(page);
  await expect(copy).toHaveValue('Wine desk');
  await button(page, 'Discard changes').click();
  await expect(copy).toHaveCount(0);
  await open(page, output, false);
  await button(page, 'Reading').click();
  const body = page.getByRole('article');
  await expect(body).toContainText(/West\s+intake/);
  await expect(body).not.toContainText('Wine desk');
});

async function startFormAndTextDraft(page) {
  await open(page, await originalTextPdf());
  await chooseTool(page, 'Forms');
  await page.locator('.edit-inspector').getByRole('textbox', { name: 'Filed by', exact: true }).fill('Desk B');
  await expect(page.getByText('Form entries pending', { exact: true })).toBeVisible();
  await chooseTool(page, 'Replace original text');
  await find(page, 'North intake', 1);
  await input(page).fill('West gate');
}

async function draftReplyAndReplacement(page, duplicate = false) {
  test.setTimeout(65_000);
  const pdf = await PDFDocument.create();
  const first = pdf.addPage([460, 600]), second = pdf.addPage([460, 600]);
  first.drawText('Permit A17 valid', { x: 50, y: 450, size: 16 });
  second.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [185, 400, 209, 424],
    Contents: PDFString.of('Check the time'), F: 4,
  })));
  if (duplicate) second.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [310, 200, 334, 224],
    Contents: PDFString.of('Check the time'), F: 4,
  })));
  const source = Buffer.from(await pdf.save());
  await open(page, source);
  await chooseTool(page, 'Replace original text');
  await find(page, 'A17', 1);
  await input(page).fill('B62');
  await chooseTool(page, 'Review');
  await page.getByRole('group', { name: 'Comment list', exact: true }).getByRole('button').first().click();
  const thread = page.getByRole('region', { name: 'Selected comment', exact: true });
  await button(thread, 'Reply').click();
  await thread.getByRole('textbox', { name: 'Reply text' }).fill('Check at noon');
  return { source, thread };
}

test('keeps a hidden text edit when posting a reply on another PDF page', async ({ page }) => {
  const { thread } = await draftReplyAndReplacement(page);
  await button(thread, 'Post reply').click();
  await expect(thread.locator('summary')).toContainText('Check at noon');
  await page.keyboard.press('Control+s');
  const text = pendingEdits(page);
  await expect(text.getByRole('textbox')).toHaveValue('B62');
  await button(text, 'Resume text edit').click();
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue('B62');
});

test('keeps the reply attached to its unchanged comment when the page text is confirmed first', async ({ page }) => {
  const { thread } = await draftReplyAndReplacement(page, true);
  await button(page, 'Resume text edit').click();
  await button(tool(page), 'Replace this match').click();
  await button(preview(page), 'Confirm replacement').click({ timeout: 16_000 });
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  await button(page, 'Download PDF').click();
  const review = page.getByRole('dialog', { name: 'Review · Unsaved changes', exact: true });
  await expect(review).toContainText('Page 2');
  await button(review, 'Keep editing').click();
  const reply = thread.getByRole('textbox', { name: 'Reply text' });
  await expect(reply).toBeFocused();
  await expect(reply).toHaveValue('Check at noon');
  await button(thread, 'Post reply').click();
  await expect(thread.locator('summary')).toContainText('Check at noon');
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  const pdf = await PDFDocument.load(await readFile(await file.path()));
  const marks = pdf.getPage(1).node.Annots().asArray().map((ref) => pdf.context.lookup(ref));
  const posted = marks.find((note) => note.lookup(PDFName.of('Contents'))?.decodeText() === 'Check at noon');
  const root = posted.lookup(PDFName.of('IRT'));
  expect(root.lookup(PDFName.of('Contents')).decodeText()).toBe('Check the time');
  expect(root.lookup(PDFName.of('Rect')).get(0).asNumber()).toBe(185);
});

test('never moves an unsent reply to another comment with the same wording', async ({ page }) => {
  const { thread } = await draftReplyAndReplacement(page, true);
  await button(thread, 'Delete thread').click();
  await expect(thread).toHaveCount(0);
  await chooseTool(page, 'Replace original text');
  await find(page, 'A17', 1);
  const dialog = await editText(page, 'B62');
  await button(dialog, 'Confirm replacement').click({ timeout: 16_000 });
  await button(page, 'Download PDF').click();
  const review = page.getByRole('dialog', { name: 'Review · Unsaved changes', exact: true });
  await expect(review).toContainText('The original annotation is unavailable in this PDF version.');
  await expect(review.getByRole('textbox')).toHaveValue('Check at noon');
  await expect(button(review, 'Keep editing')).toHaveCount(0);
});

test('keeps the replacement action stationary and both drafts available across pages', async ({ page }) => {
  await open(page, await originalTextPdf());
  await chooseTool(page, 'Replace original text');
  await find(page, 'A17', 1);
  await input(page).fill('B24');
  await find(page, 'A17', 2);
  await expect(input(page)).toHaveValue('A17');
  await expect(button(page, 'Resume text edit')).toBeVisible();
  const action = button(tool(page), 'Replace this match');
  const before = await action.boundingBox();
  await input(page).fill('B25');
  const resume = button(tool(page), 'Resume text edit');
  await expect(resume).toBeVisible();
  expect((await action.boundingBox()).y).toBeCloseTo(before.y, 0);
  await resume.click();
  await expect(input(page)).toHaveValue('B24');
  await resume.click();
  await expect(input(page)).toHaveValue('B25');
});

test('shows the original wording before leaving a PDF with a reply and a hidden text edit', async ({ page }) => {
  const { source } = await draftReplyAndReplacement(page);
  const leave = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
  const text = pendingEdits(page);
  const discard = 'Discard changes · Back to reading';
  async function reviewBeforeLeaving() {
    await button(page, 'Back to reading').click();
    await expect(leave.getByRole('textbox')).toHaveValue('Check at noon');
    await expect(leave).toContainText('Text edit pending');
    await expect(button(leave, discard)).toHaveCount(0);
    await button(leave, 'Continue without these changes').click();
    await expect(text).toHaveAccessibleDescription('Back to reading');
    await expect(text).toContainText('Page 1');
    await expect(text).toContainText('A17');
    await expect(text.getByRole('textbox')).toHaveValue('B62');
    await expect(button(text, 'Resume text edit')).toBeFocused();
  }
  await reviewBeforeLeaving();
  await page.keyboard.press('Escape');
  await reviewBeforeLeaving();
  await button(text, 'Resume text edit').click();
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue('B62');
  await reviewBeforeLeaving();
  await button(text, discard).click();
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await file.path())).toEqual(source);
});

test('resumes an off-page text draft after saving only the form and warns before leaving', async ({ page }) => {
  await startFormAndTextDraft(page);
  await button(page, 'Page 2').click();
  const resume = button(page, 'Resume text edit');
  await expect(resume).toBeVisible();
  await expect(input(page)).toHaveCount(0);
  await button(page, 'Back to reading').click();
  const leave = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await expect(leave).toContainText('Text edit pending');
  await button(leave, 'Keep editing').click();

  const pending = pendingEdits(page);
  await button(page, 'Download PDF').click();
  await expect(button(pending, 'Resume text edit')).toBeFocused();
  await expect(pending.getByRole('textbox')).toHaveValue('West gate');
  await page.keyboard.press('Escape');
  await expect(page.getByText('Form entries pending', { exact: true })).toBeVisible();
  await page.keyboard.press('Control+s');
  const formCopy = await omitPendingText(page);
  expect((await PDFDocument.load(formCopy)).getForm().getTextField('Filed by').getText()).toBe('Desk B');
  await expect(page.locator('.edit-sheet img')).toHaveAttribute('alt', 'Preview of page 2');
  await expect(resume).toBeVisible();
  await page.keyboard.press('Meta+s');
  await button(pending, 'Resume text edit').press('Enter');
  await expect(page.locator('.edit-sheet img')).toHaveAttribute('alt', 'Preview of page 1');
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue('West gate');
  await input(page).fill('North intake');
  await button(page, 'Page 2').click();
  await expect(resume).toHaveCount(0);
  await open(page, formCopy, false);
  await button(page, 'Reading').click();
  await expect(page.getByRole('article')).toContainText('North intake');
  await expect(page.getByRole('article')).not.toContainText('West gate');
});

test('waits for a decision on hidden text before choosing a file and warns again after picker cancellation', async ({ page }) => {
  await page.addInitScript(() => {
    window.pickerGestures = [];
    window.showSaveFilePicker = async () => {
      window.pickerGestures.push(navigator.userActivation.isActive);
      throw new DOMException('Test cancellation', 'AbortError');
    };
  });
  await startFormAndTextDraft(page);
  await button(page, 'Page 2').click();
  const pending = pendingEdits(page);
  const title = 'Save PDF to a file';
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill(title);
  await finder.getByRole('option', { name: title, exact: true }).click();
  await expect(pending).toHaveAccessibleDescription(title);
  expect(await page.evaluate(() => window.pickerGestures)).toEqual([]);
  await button(pending, 'Save without these changes').click();
  await expect.poll(() => page.evaluate(() => window.pickerGestures)).toEqual([true]);
  await expect(page.getByText('Form entries pending', { exact: true })).toBeVisible();
  await button(page, 'Download PDF').click();
  await expect(pending).toHaveAccessibleDescription('Download PDF');
  await button(pending, 'Resume text edit').click();
  await expect(input(page)).toHaveValue('West gate');
});

test('keeps the text draft when saving form values without the visible edit and clears it after confirmation', async ({ page }) => {
  await startFormAndTextDraft(page);
  await input(page).press('Control+s');
  const [skipped] = await Promise.all([
    page.waitForEvent('download'), button(preview(page), 'Download without this edit').click(),
  ]);
  const formCopy = await readFile(await skipped.path());
  expect((await PDFDocument.load(formCopy)).getForm().getTextField('Filed by').getText()).toBe('Desk B');
  await expect(input(page)).toHaveValue('West gate');
  await input(page).press('Control+s');
  const [edited] = await Promise.all([
    page.waitForEvent('download'), button(preview(page), 'Confirm replacement · Download PDF').click({ timeout: 16_000 }),
  ]);
  const result = await readFile(await edited.path());
  expect((await PDFDocument.load(result)).getForm().getTextField('Filed by').getText()).toBe('Desk B');
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  await expect(button(page, 'Resume text edit')).toHaveCount(0);
  await find(page, 'North intake', 1);
  await expect(input(page)).toHaveValue('North intake');
  await open(page, result, false);
  await button(page, 'Reading').click();
  await expect(page.getByRole('article')).toContainText('West gate');
  await expect(page.getByRole('article')).not.toContainText('North intake');
});

test('keeps a pending form entry through preview, text edit, undo and redo', async ({ page }, proof) => {
  const source = await originalTextPdf();
  await open(page, source);
  await chooseTool(page, 'Forms');
  const field = page.locator('.edit-inspector').getByRole('textbox', { name: 'Filed by', exact: true });
  await field.fill('Desk B');
  const pendingForm = page.getByText('Form entries pending', { exact: true });
  await expect(pendingForm).toBeVisible();

  await chooseTool(page, 'Replace original text');
  await find(page, 'North intake', 1);
  let dialog = await editText(page, 'West gate');
  await expect(button(dialog, 'Confirm replacement')).toBeEnabled({ timeout: 16_000 });
  await expect(formNotice(dialog)).toHaveCount(0);
  await button(dialog, 'Show full page').click();
  await expect(formNotice(dialog)).toBeVisible();
  await button(dialog, 'Show edited area').click();
  await expect(formNotice(dialog)).toHaveCount(0);
  await button(dialog, 'Back to editing').click();
  await expect(pendingForm).toBeVisible({ timeout: 5_000 });
  await expect(input(page)).toHaveValue('West gate');

  await chooseTool(page, 'Forms');
  await expect(tool(page)).toHaveCount(0);
  await expect(field).toHaveValue('Desk B');
  await expect(pendingForm).toBeVisible();

  await chooseTool(page, 'Replace original text');
  const originalSearch = tool(page).getByLabel('Find original text');
  const originalMatch = button(tool(page), 'Page 1 · North intake');
  await expect(originalSearch).toHaveValue('North intake');
  await expect(input(page)).toHaveCount(0);
  await originalMatch.click();
  await expect(input(page)).toHaveValue('West gate');

  await button(tool(page), 'Replace this match').click();
  dialog = preview(page);
  await expect(button(dialog, 'Confirm replacement')).toBeEnabled({ timeout: 16_000 });
  await button(dialog, 'Confirm replacement').press('Enter');
  await expect(page.getByText('The page text has been replaced.', { exact: true })).toBeVisible();
  await expect(originalSearch).toBeFocused();
  await expect(originalSearch).toHaveValue('');
  await expect(originalMatch).toHaveCount(0);
  await expect(pendingForm).toBeVisible();

  await button(page, 'Undo PDF edit').click();
  await find(page, 'North intake', 1);
  await expect(input(page)).toHaveValue('North intake');
  await expect(pendingForm).toBeVisible();
  await button(page, 'Redo PDF edit').click();
  await expect(pendingForm).toBeVisible();
  const output = await savedPdf(page);
  expect((await PDFDocument.load(output)).getForm().getTextField('Filed by').getText()).toBe('Desk B');
  await writeFile(proof.outputPath('pending-form-source.pdf'), source);
  await writeFile(proof.outputPath('pending-form-edited.pdf'), output);
  await open(page, output, false);
  await button(page, 'Reading').click();
  await expect(page.getByRole('article')).toContainText('West gate');
  await expect(page.getByRole('article')).not.toContainText('North intake');
});

test('finds a multiline match on a cropped and rotated page and returns from an oversized draft', async ({ page }) => {
  const bytes = await originalTextPdf();
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, bytes);
  await chooseTool(page, 'Replace original text');
  await find(page, rotatedSource, 2);
  const long = 'Extended wording '.repeat(31).trim();
  const failed = await editText(page, long);
  await expect(failed.getByRole('alert')).toContainText('The new text does not fit these lines.');
  await expect(button(failed, 'Confirm replacement')).toHaveCount(0);
  await button(failed, 'Back to editing').click();
  await expect(input(page)).toHaveValue(long);
  const dialog = await editText(page, '许可重新签发。\nKeep the east gate open.');
  await expect(dialog.getByRole('img', { name: 'Edited page 2', exact: true })).toBeVisible({ timeout: 14_000 });
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  if (evidence) await page.screenshot({ path: join(evidence, 'replacement-narrow.png'), animations: 'disabled' });
  await button(dialog, 'Confirm replacement').click();
  const output = await savedPdf(page);
  const [before, after] = await Promise.all([PDFDocument.load(bytes), PDFDocument.load(output)]);
  expect(after.getPage(1).getRotation().angle).toBe(90);
  expect(after.getPage(1).getCropBox()).toEqual(before.getPage(1).getCropBox());
  if (evidence) await writeFile(join(evidence, 'replacement-rotated.pdf'), output);
  await button(page, 'Back to reading').click();
  await button(page, 'Reading').click();
  await expect(page.getByRole('article')).toContainText('许可重新签发。');
  await expect(page.getByRole('article')).toContainText('Adjacent rotation control.');
});

test('undoes and redoes a content rewrite alongside ordinary editable annotations', async ({ page }) => {
  await open(page, await originalTextPdf());
  await chooseTool(page, 'Replace original text');
  await find(page, 'North intake', 1);
  const dialog = await editText(page, 'West gate');
  await expect(dialog.getByRole('img', { name: 'Edited page 1', exact: true })).toBeVisible({ timeout: 14_000 });
  await button(dialog, 'Confirm replacement').click();
  await chooseTool(page, 'Add text');
  await page.getByRole('complementary', { name: 'Edit options' }).getByLabel('Text', { exact: true }).fill('After rewrite control');
  await button(page, 'Place in the middle').click();
  const canvasText = button(page.locator('.edit-sheet'), 'After rewrite control');
  await expect(canvasText).toBeVisible();
  await button(page, 'Undo PDF edit').click();
  await expect(canvasText).toHaveCount(0);
  await button(page, 'Undo PDF edit').click();
  await chooseTool(page, 'Replace original text');
  await page.keyboard.press('Escape');
  await expect(tool(page)).toHaveCount(0);
  await chooseTool(page, 'Replace original text');
  await find(page, 'North intake', 1);
  await expect(input(page)).toHaveValue('North intake');
  await button(page, 'Redo PDF edit').click();
  await button(page, 'Redo PDF edit').click();
  await chooseTool(page, 'Select');
  await expect(canvasText).toBeVisible();
  const output = await savedPdf(page);
  await open(page, output, false);
  await button(page, 'Reading').click();
  await expect(page.getByRole('article')).toContainText('West gate');
  await expect(page.getByRole('article')).not.toContainText('North intake');
});

const paragraphInput = (page) => tool(page).getByRole('textbox', { name: 'Paragraph text', exact: true });
const paragraphPreview = (page) => page.getByRole('dialog', { name: 'Preview paragraph edit', exact: true });

test('reflows an original paragraph across interleaved columns and keeps the other column and pending form', async ({ page, baseURL }, proof) => {
  test.setTimeout(75_000);
  const source = await originalParagraphPdf();
  const foreign = unexpectedPdfRequests(page, baseURL);
  await open(page, source);
  await chooseTool(page, 'Forms');
  await page.locator('.edit-inspector').getByRole('textbox', { name: 'Dispatcher', exact: true }).fill('Desk C');
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('edit a paragraph');
  await finder.getByRole('combobox').press('Enter');
  await button(tool(page), 'Whole paragraph').click();
  const sheet = page.locator('.edit-sheet.mode-replace-paragraph');
  const clickLine = (x, y) => sheet.click({ position: { x, y } });
  const box = await sheet.boundingBox();
  await clickLine(78 / 600 * box.width, 154 / 720 * box.height);
  await expect(paragraphInput(page)).toHaveValue(firstSourceLine + ' Lock the west gate at 18:00.');
  await expect(sheet.locator('.review-text-selection polygon')).toHaveCount(2);
  await expect(paragraphInput(page)).toBeFocused();
  await page.mouse.move(box.x + 78 / 600 * box.width, box.y + 154 / 720 * box.height);
  await page.mouse.down();
  await page.mouse.move(box.x + 198 / 600 * box.width, box.y + 154 / 720 * box.height, { steps: 8 });
  await page.mouse.up();
  await expect(paragraphInput(page)).toHaveValue(firstSourceLine);
  await expect(sheet.locator('.review-text-selection polygon')).toHaveCount(1);
  await clickLine(78 / 600 * box.width, 154 / 720 * box.height);
  await expect(paragraphInput(page)).toHaveValue(firstSourceLine + ' Lock the west gate at 18:00.');
  const longDraft = 'A'.repeat(4000) + 'Z';
  await paragraphInput(page).fill(longDraft);
  await paragraphInput(page).press('Control+Enter');
  await expect(paragraphPreview(page).getByRole('alert')).toContainText('Choose fewer lines or enter less text for one edit.');
  await button(paragraphPreview(page), 'Back to editing').click();
  await expect(paragraphInput(page)).toHaveValue(longDraft);
  await paragraphInput(page).fill(paragraphDraft);
  await clickLine(398 / 600 * box.width, 154 / 720 * box.height);
  await expect(paragraphInput(page)).toHaveValue('Independent right column. Control code 00037.');
  await clickLine(78 / 600 * box.width, 154 / 720 * box.height);
  await expect(paragraphInput(page)).toHaveValue(paragraphDraft);
  await paragraphInput(page).press('Control+Enter');
  const dialog = paragraphPreview(page);
  await expect(dialog.getByText(/lines at the original 14 pt size/u)).toBeVisible({ timeout: 18_000 });
  await button(dialog, 'Show full page').click();
  await expect(formNotice(dialog)).toBeVisible();
  await expect(button(dialog, 'Apply paragraph edit')).toBeEnabled({ timeout: 18_000 });
  await page.screenshot({ path: proof.outputPath('paragraph-preview.png'), animations: 'disabled' });
  await button(dialog, 'Apply paragraph edit').click();
  await expect(page.getByText('The page text has been replaced.', { exact: true })).toBeVisible();
  await expect(page.getByText('Form entries pending', { exact: true })).toBeVisible();
  await button(page, 'Undo PDF edit').click();
  await find(page, 'North intake stays open', 1);
  await expect(paragraphInput(page)).toHaveValue(firstSourceLine + ' Lock the west gate at 18:00.');
  await button(page, 'Redo PDF edit').click();
  await expect(page.getByText('Form entries pending', { exact: true })).toBeVisible();
  const output = await savedPdf(page);
  await writeFile(proof.outputPath('paragraph-source.pdf'), source);
  await writeFile(proof.outputPath('paragraph-edited.pdf'), output);
  expect((await PDFDocument.load(output)).getForm().getTextField('Dispatcher').getText()).toBe('Desk C');
  await open(page, output, false);
  await button(page, 'Reading').click();
  await expect(page.getByRole('article')).toContainText('before releasing the gate.');
  await expect(page.getByRole('article')).toContainText('Independent right column.');
  expect(foreign).toEqual([]);
});

test('guards a thin rule below the rotated paragraph and applies a narrower right-aligned edit by touch', async ({ browser, baseURL }, proof) => {
  test.setTimeout(75_000);
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const source = await originalParagraphPdf();
    await open(page, source);
    await chooseTool(page, 'Replace original text');
    await button(tool(page), 'Whole paragraph').tap();
    await find(page, 'Rotated intake stays open', 2);
    await expect(paragraphInput(page)).toHaveValue('Rotated intake stays open through Friday. Lock the north gate at 19:00.');
    const long = 'First line\nSecond line\nThird line\nFourth line\nFifth line';
    await paragraphInput(page).fill(long);
    await button(tool(page), 'Preview paragraph').tap();
    const dialog = paragraphPreview(page);
    await expect(dialog.getByRole('alert')).toContainText('The new lines would overlap other page content.');
    await expect(button(dialog, 'Apply paragraph edit')).toHaveCount(0);
    await button(dialog, 'Back to editing').tap();
    await expect(paragraphInput(page)).toHaveValue(long);
    await paragraphInput(page).fill(rotatedParagraphDraft);
    await tool(page).getByRole('combobox', { name: 'Alignment', exact: true }).selectOption('right');
    await tool(page).getByRole('slider', { name: 'Original paragraph width', exact: true }).fill('80');
    await button(tool(page), 'Preview paragraph').tap();
    await expect(dialog.getByText(/3 lines at the original 17.5 pt size/u)).toBeVisible({ timeout: 18_000 });
    const apply = button(dialog, 'Apply paragraph edit');
    await expect(apply).toBeEnabled({ timeout: 18_000 });
    await apply.scrollIntoViewIfNeeded();
    expect(await apply.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.bottom - 3));
    })).toBe(true);
    await page.screenshot({ path: proof.outputPath('paragraph-touch-preview.png'), animations: 'disabled' });
    await apply.tap();
    await expect(dialog).toBeHidden();
    const output = await savedPdf(page);
    await writeFile(proof.outputPath('paragraph-rotated.pdf'), output);
    const native = (await PDFDocument.load(output)).getPage(1);
    expect(native.getRotation().angle).toBe(90);
    expect(native.getCropBox()).toEqual({ x: 22, y: 34, width: 451, height: 530 });
    expect(native.node.lookup(PDFName.of('UserUnit')).asNumber()).toBe(1.25);
  } finally { await page.close(); }
});

test('edits a tagged Chromium print, preflights missing glyphs and retains the original reading tree', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The browser print fixture requires Chromium PDF output.');
  test.setTimeout(90_000);
  const old = 'Quarterly office expenses increased to 12.5% on Monday.';
  const revised = old.replace('12.5', '15.0');
  await page.setContent('<!doctype html><html lang="en"><body style="font:24px serif">' +
    '<h2>Office Department</h2><p>' + old + '</p><p>Actual 15.0% rate</p></body></html>');
  const printed = await page.pdf({ tagged: true, format: 'Letter' });
  await open(page, printed);
  await chooseTool(page, 'Replace original text');
  await find(page, old, 1);
  await input(page).fill(old + '\u{10fffe}');
  await expect(tool(page).getByText(/The PDF font cannot draw/u)).toBeVisible({ timeout: 1000 });
  await expect(button(tool(page), 'Replace this match')).toBeDisabled();
  const dialog = await editText(page, revised);
  await expect(dialog.getByText('The original reading tags were preserved.')).toBeVisible({ timeout: 16_000 });
  await button(dialog, 'Confirm replacement').click();
  const saved = await savedPdf(page);
  const { reviewReplacementTags } = await import('../../src/pdf/edit/tagged-text.js');
  const tags = reviewReplacementTags(await PDFDocument.load(printed));
  expect(tags.forPage(0).size).toBeGreaterThanOrEqual(3);
  await tags.verify(saved, [0]);
  await find(page, revised, 1);
  await expect(input(page)).toHaveValue(revised);
});
