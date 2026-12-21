import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { editablePdf, redactionPrivacyPdf } from '../pdf-fixture.mjs';
import { editorPdfTool } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const name = PDFName.of;
const evidence = process.env.STRATA_REDACTION_EVIDENCE;

async function open(page, data, filename) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: filename, mimeType: 'application/pdf', buffer: Buffer.from(data) });
  await button(page, 'Edit PDF').click();
  await expect(page.locator('.edit-sheet img')).toBeVisible();
  await (await editorPdfTool(page, 'Redact')).click();
  return page.getByRole('region', { name: 'Redaction workspace', exact: true });
}

async function find(panel, query, count) {
  await panel.getByLabel('Words or phrases to find').fill(query);
  await button(panel, 'Find matches').click();
  await expect(panel.getByText(count + (count === 1 ? ' match' : ' matches'), { exact: true })).toBeVisible({ timeout: 12_000 });
}

async function markArea(page, panel, from, to) {
  await button(panel, 'Mark an area').click();
  const sheet = page.locator('.edit-sheet');
  await expect(sheet).toHaveClass(/mode-redaction-area/);
  await expect(sheet.locator('img')).toBeVisible();
  const bounds = await sheet.boundingBox();
  await page.mouse.move(bounds.x + bounds.width * from.x, bounds.y + bounds.height * from.y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * to.x, bounds.y + bounds.height * to.y, { steps: 8 });
  await page.mouse.up();
}

async function textPages(bytes, numbers) {
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
  try {
    const pdf = await task.promise;
    return await Promise.all(numbers.map(async (number) => {
      const { items } = await (await pdf.getPage(number)).getTextContent();
      return items.map(({ str }) => str).join(' ').replace(/\s+/gu, ' ').trim();
    }));
  } finally { await task.destroy(); }
}

async function download(page, dialog, filename, evidenceName = filename) {
  const [saved] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download redacted PDF').click()]);
  expect(saved.suggestedFilename()).toBe(filename);
  const bytes = await readFile(await saved.path());
  if (evidence) await writeFile(join(evidence, evidenceName), bytes);
  return bytes;
}

async function digitalFixture() {
  const pdf = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  pdf.setTitle('Workshop private metadata');
  const metadata = (value) => pdf.context.register(pdf.context.flateStream(
    '<proof>' + value + '</proof>', { Type: name('Metadata'), Subtype: name('XML') }));
  pdf.catalog.set(name('Metadata'), metadata('ROOT-XMP-0526'));
  pdf.getPage(1).node.set(name('Metadata'), metadata('AFFECTED-PAGE-XMP-0526'));
  const untouched = pdf.addPage([400, 300]);
  untouched.drawText('Unchanged third page', { x: 28, y: 230, size: 20 });
  untouched.node.set(name('Metadata'), metadata('PAGE-XMP-0526'));
  await pdf.attach(new TextEncoder().encode('ATTACHMENT-0526'), 'workshop-note.txt');
  pdf.getPage(0).drawText('CASE-128 private', { x: 24, y: 316, size: 16 });
  pdf.getPage(0).drawText('CASE-128 public', { x: 24, y: 274, size: 16 });
  pdf.getPage(0).node.addAnnot(pdf.context.register(pdf.context.obj({
    Type: name('Annot'), Subtype: name('Text'), Rect: [306, 149, 325, 168], Contents: PDFString.of('KEEP-REVIEW-0526'),
  })));
  const next = pdf.getPage(1);
  next.drawText('BOX-773', { x: 122, y: 132, size: 20 });
  const field = pdf.getForm().createTextField('Removable reference');
  field.setText('FIELD-773');
  field.addToPage(next, { x: 123, y: 100, width: 105, height: 20 });
  next.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type: name('Annot'), Subtype: name('Text'), Rect: [103, 145, 121, 163], Contents: PDFString.of('NOTE-773'),
  })));
  const template = pdf.context.register(pdf.context.flateStream('<template><text>BOX-773 old form content</text></template>'));
  pdf.catalog.lookup(name('AcroForm'), PDFDict).set(name('XFA'), pdf.context.obj([PDFString.of('template'), template]));
  return pdf.save({ updateFieldAppearances: false });
}

test('flags partial IDs and finds whole codes on request without changing accent-insensitive names', async ({ page }) => {
  const document = await PDFDocument.create();
  const sheet = document.addPage([520, 640]);
  sheet.drawText('INV-04100   INV-0410   X-INV-04101   INV-04110', { x: 32, y: 520, size: 16 });
  sheet.drawText('José Álvarez', { x: 32, y: 470, size: 16 });
  const panel = await open(page, await document.save(), 'invoices.pdf');
  await find(panel, 'INV-0410\nJose Alvarez', 4);
  const rows = panel.locator('.redaction-matches');
  await expect(rows.locator('mark')).toHaveText(['INV-0410', 'INV-0410', 'INV-0410', 'José Álvarez']);
  await expect(rows.locator('.redaction-warning')).toHaveCount(2);
  await rows.getByRole('checkbox').first().check();
  await expect(panel.locator('.redaction-queue')).toContainText('Part of a longer ID');
  await button(panel, 'Clear marks').click();
  await panel.getByRole('button', { name: /Find full IDs/u }).click();
  await expect(rows.locator('mark')).toHaveText(['INV-04100', 'INV-0410', 'X-INV-04101', 'José Álvarez']);
  await expect(rows.locator('.redaction-warning')).toHaveCount(0);
  await expect(rows.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await button(panel, 'Mark all matches').click();
  await button(panel, 'Review redacted copy').click();
  const review = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  await button(review, 'Generate preview').click();
  const bytes = await download(page, review, 'invoices.redacted.pdf');
  expect(await textPages(bytes, [1])).toEqual(['INV-04110']);
});

test('pastes a long redaction list without marking a cut-off prefix or missing its last entry', async ({ page }) => {
  test.setTimeout(70_000);
  const codes = Array.from({ length: 235 }, (_, i) => 'BH-A-2026-' + String(i + 1).padStart(6, '0'));
  const list = [...codes, 'BRF-7048', 'TAIL-8664'].join('\n');
  // The former 4,000-character boundary left BRF-7, also found in the unrelated BRF-7186.
  expect(list.slice(0, 4000)).toMatch(/\nBRF-7$/);
  const pdf = await PDFDocument.create();
  for (const code of [codes[0], 'BRF-7048', 'BRF-7186', 'TAIL-8664', 'PRIOR-5434']) {
    const sheet = pdf.addPage([500, 650]);
    sheet.drawText('Bath concession register', { x: 45, y: 570, size: 20 });
    sheet.drawText(code, { x: 45, y: 471, size: 16 });
  }
  const panel = await open(page, await pdf.save(), 'Bath register.pdf');
  await find(panel, 'PRIOR-5434', 1);
  await button(panel, 'Mark all matches').click();
  const input = panel.getByLabel('Words or phrases to find');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
  await page.evaluate((text) => navigator.clipboard.writeText(text), list);
  await input.press('Control+a');
  await input.press('Control+v');
  await expect(input).toHaveValue(list);
  await button(panel, 'Find matches').click();
  await expect(panel.getByText('3 matches', { exact: true })).toBeVisible({ timeout: 12_000 });
  await expect(panel.getByRole('checkbox', { name: 'Mark BRF-7048 · Page 2', exact: true })).toBeVisible();
  await expect(panel.getByRole('checkbox', { name: 'Mark TAIL-8664 · Page 4', exact: true })).toBeVisible();
  await button(panel, 'Mark all matches').click();
  await expect(panel.getByText('4 marks · 4 pages', { exact: true })).toBeVisible();
  await button(panel, 'Review redacted copy').click();
  const review = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  await button(review, 'Generate preview').click();
  const bytes = await download(page, review, 'Bath register.redacted.pdf');
  const pages = await textPages(bytes, [1, 2, 3, 4, 5]);
  const heading = 'Bath concession register';
  expect(pages).toEqual([heading, heading, heading + ' BRF-7186', heading, heading]);
});

test('narrows redaction by accents without losing an earlier mark or the page filter', async ({ page }) => {
  const document = await PDFDocument.create();
  for (const [index, name] of ['Café', 'Cafe', 'CAFÉ', 'CAFE'].entries()) {
    const sheet = document.addPage([520, 640]);
    sheet.drawText(name + '    Quay', { x: 62, y: 552, size: 21 });
    sheet.drawText('Berth-' + (index + 1), { x: 62, y: 458, size: 16 });
  }
  const panel = await open(page, await document.save(), 'tenants.pdf');
  await panel.getByText('Search options', { exact: true }).click();
  const option = (name) => panel.getByRole('checkbox', { name, exact: true });
  const ignore = option('Ignore accents');
  const regular = option('Regular expressions');
  const filter = panel.getByLabel('Filter by pages');
  const mark = button(panel, 'Mark all matches');
  await expect(ignore).toBeChecked();
  await find(panel, 'Berth-4', 1);
  await mark.click();
  await find(panel, 'Cafe', 4);
  await filter.fill('1-2');
  await expect(panel.getByText('2 matches', { exact: true })).toBeVisible();
  await ignore.focus();
  await page.keyboard.press('Space');
  await expect(ignore).toBeFocused();
  await expect(mark).toHaveCount(0);
  await expect(panel.getByText('1 mark · 1 page', { exact: true })).toBeVisible();
  await find(panel, 'Cafe', 1);
  await expect(filter).toHaveValue('1-2');
  await expect(option('Mark Cafe · Page 2')).not.toBeChecked();
  await regular.check();
  await expect(ignore).toHaveCount(0);
  await expect(option('Ignore OCR spacing')).toHaveCount(0);
  await find(panel, 'Berth-[1-4]', 2);
  await regular.uncheck();
  await expect(ignore).not.toBeChecked();
  await find(panel, 'Cafe\u0301', 1);
  await expect(option('Mark Café · Page 1')).not.toBeChecked();
  await find(panel, 'Cafe', 1);
  await mark.click();
  await expect(panel.getByText('2 marks · 2 pages', { exact: true })).toBeVisible();
  await button(panel, 'Review redacted copy').click();
  const dialog = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  await button(dialog, 'Generate preview').click();
  await expect(button(dialog, 'Download redacted PDF')).toBeEnabled({ timeout: 15_000 });
  const redacted = await download(page, dialog, 'tenants.redacted.pdf');
  const [one, two, three, four] = await textPages(redacted, [1, 2, 3, 4]);
  expect(one).toContain('Café');
  expect(two).not.toContain('Cafe');
  expect(two).toContain('Quay');
  expect(three).toContain('CAFÉ');
  expect(four).toContain('CAFE');
  expect(four).not.toContain('Berth-4');
});

test('reviews chosen search results and manual areas, rejects spillover, and keeps the source open', async ({ page }) => {
  test.setTimeout(70_000);
  const source = await digitalFixture();
  const panel = await open(page, source, 'work-order.pdf');
  await find(panel, 'CASE-128', 2);
  await panel.getByLabel('New mark margin (pt)').fill('54');
  await panel.getByRole('checkbox', { name: 'Mark CASE-128 · Page 1', exact: true }).first().check();
  const header = page.locator('.edit-header');
  await (await editorPdfTool(page, 'Add text')).click();
  await expect(panel).toHaveCount(0);
  await expect(header.getByText('Redaction marks pending', { exact: true })).toBeVisible();
  await expect(button(header, 'Download PDF')).toHaveCount(0);
  await button(header, 'Share source PDF').click();
  const share = page.getByRole('dialog', { name: 'Share source PDF', exact: true });
  await expect(share.getByText('Redaction marks pending', { exact: true })).toBeVisible();
  await expect(button(share, 'Download file')).toHaveAccessibleDescription(/This working copy still contains the content marked for redaction\./u);
  await expect(button(share, 'Download file')).toBeEnabled();
  const dialog = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  const properties = dialog.getByRole('checkbox', { name: 'Remove document properties and XMP', exact: true });
  const attachments = dialog.getByRole('checkbox', { name: 'Remove embedded and associated files', exact: true });
  await button(share, 'Check PDF privacy').click();
  await expect(dialog).toBeVisible();
  await button(dialog, 'Cancel').click();
  await button(header, 'Share source PDF').click();
  await expect(button(share, 'Download file')).toHaveAccessibleDescription(/still contains the content marked for redaction/u);
  await button(share, 'Review redacted copy').click();
  await expect(properties).toBeChecked();
  await expect(attachments).toBeChecked();
  await button(dialog, 'Generate preview').click();
  await expect(dialog.getByRole('alert')).toContainText('Text removal could not be verified on page 1');
  await expect(button(dialog, 'Download redacted PDF')).toHaveCount(0);
  await button(dialog, 'Cancel').click();
  await (await editorPdfTool(page, 'Redact')).click();
  await panel.getByLabel('Selected mark margin (pt)').fill('0');
  await button(page, 'Page 2').click();
  await expect(page.locator('.edit-sheet').getByRole('img', { name: 'Preview of page 2', exact: true })).toBeVisible();
  await markArea(page, panel, { x: .25, y: .45 }, { x: .58, y: .71 });
  await expect(panel.getByText('2 marks · 2 pages', { exact: true })).toBeVisible();
  await (await editorPdfTool(page, 'Add text')).click();
  await expect(panel).toHaveCount(0);
  await button(header, 'Review redacted copy').click();
  await button(dialog, 'Generate preview').click();
  await expect(dialog.getByRole('img', { name: 'Redacted page 1', exact: true })).toBeVisible();
  await expect(dialog.getByText('Document properties and XMP · Verified clear', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Embedded and associated files · Verified clear', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Use Check PDF privacy to review other hidden information.', { exact: true })).toBeVisible();
  await expect(dialog.getByText('The copy removes the embedded XFA template and data.', { exact: false })).toBeVisible();
  await dialog.getByLabel('Preview affected page').selectOption({ label: 'Page 2' });
  await expect(dialog.getByRole('img', { name: 'Redacted page 2', exact: true })).toBeVisible();
  if (evidence) await page.screenshot({ path: join(evidence, 'redaction-privacy-verified.png'), animations: 'disabled' });
  const exported = await download(page, dialog, 'work-order.redacted.pdf', 'work-order.cleared.pdf');
  const [first, second] = await textPages(exported, [1, 2]);
  expect(first).toContain('CASE-128 public');
  expect(first).not.toContain('CASE-128 private');
  expect(second).toContain('Second page');
  expect(second).not.toContain('BOX-773');
  const pdf = await PDFDocument.load(exported, { updateMetadata: false });
  expect(pdf.catalog.lookup(name('AcroForm'), PDFDict).has(name('XFA'))).toBe(false);
  expect(pdf.getForm().getTextField('Project name').getText()).toBe('Old value');
  expect(pdf.getForm().getFieldMaybe('Removable reference')).toBeUndefined();
  expect(pdf.getPage(1).node.Annots()?.size() ?? 0).toBe(0);
  expect(pdf.getPage(0).getRotation().angle).toBe(0);
  expect(pdf.getTitle()).toBeUndefined();
  expect(pdf.catalog.has(name('Metadata'))).toBe(false);
  expect(pdf.getPage(1).node.has(name('Metadata'))).toBe(false);
  expect(pdf.getPage(2).node.has(name('Metadata'))).toBe(false);
  expect(pdf.catalog.lookupMaybe(name('Names'), PDFDict)?.has(name('EmbeddedFiles'))).not.toBe(true);
  const notes = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref));
  expect(notes.some((annotation) => annotation.lookup(name('Contents'))?.decodeText?.() === 'KEEP-REVIEW-0526')).toBe(true);

  await button(dialog, 'Change copy settings').click();
  await expect(properties).toBeChecked();
  await expect(attachments).toBeChecked();
  await properties.uncheck();
  await attachments.uncheck();
  await button(dialog, 'Generate preview').click();
  await expect(dialog.getByRole('img', { name: 'Redacted page 1', exact: true })).toBeVisible();
  await expect(dialog.getByText('Document properties and XMP · Present in the copy', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Embedded and associated files · Present in the copy', { exact: true })).toBeVisible();
  if (evidence) await page.screenshot({ path: join(evidence, 'redaction-privacy-retained.png'), animations: 'disabled' });
  const retained = await download(page, dialog, 'work-order.redacted.pdf', 'work-order.retained.pdf');
  const kept = await PDFDocument.load(retained, { updateMetadata: false });
  expect(kept.getTitle()).toBe('Workshop private metadata');
  const xmp = (dictionary) => new TextDecoder().decode(decodePDFRawStream(dictionary.lookup(name('Metadata'), PDFRawStream)).decode());
  expect(xmp(kept.catalog)).toContain('ROOT-XMP-0526');
  // A native rewrite can discard metadata from a page where an area was erased.
  expect(xmp(kept.getPage(2).node)).toContain('PAGE-XMP-0526');
  expect(kept.catalog.lookup(name('Names'), PDFDict).has(name('EmbeddedFiles'))).toBe(true);
  const embedded = kept.context.enumerateIndirectObjects().filter(([, object]) =>
    object instanceof PDFRawStream && object.dict.get(name('Type')) === name('EmbeddedFile'));
  expect(embedded.map(([, stream]) => new TextDecoder().decode(decodePDFRawStream(stream).decode()))).toEqual(['ATTACHMENT-0526']);
  const [retainedFirst, untouched] = await textPages(retained, [1, 3]);
  expect(retainedFirst).not.toContain('CASE-128 private');
  expect(untouched).toContain('Unchanged third page');
  await button(dialog, 'Change copy settings').click();
  await expect(properties).not.toBeChecked();
  await expect(attachments).not.toBeChecked();
  await button(dialog, 'Cancel').click();
  await (await editorPdfTool(page, 'Redact')).click();
  await expect(panel.getByText('2 marks · 2 pages', { exact: true })).toBeVisible();
  await button(page, 'Back to reading').click();
  const [original] = await Promise.all([page.waitForEvent('download'), button(page, 'Download source file').click()]);
  const originalBytes = await readFile(await original.path());
  expect(originalBytes).toEqual(Buffer.from(source));
  if (evidence) await writeFile(join(evidence, 'work-order.original.pdf'), originalBytes);
  await button(page, 'Find').click();
  await page.getByLabel('Find PDF text').fill('CASE-128 private');
  await button(page, 'Search').click();
  await expect(page.getByRole('button', { name: /Page 1.*CASE-128 private/ })).toBeVisible();
});

test('keeps pending form answers and marks through a failed preview and a corrected redacted copy', async ({ page }) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const panel = await open(page, await digitalFixture(), 'Unapplied form answers.pdf');
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  const field = editor.getByRole('region', { name: 'Fill forms', exact: true })
    .getByRole('textbox', { name: 'Project name', exact: true });
  const answer = 'Draft service name';
  await (await editorPdfTool(page, 'Forms')).click();
  await expect(field).toHaveValue('Old value');
  await field.fill(answer);
  await expect(button(editor, 'Apply all fields')).toBeEnabled();
  await (await editorPdfTool(page, 'Redact')).click();
  await find(panel, answer, 0);
  await expect(panel.locator('.redaction-other')).toContainText('Form fields');
  await find(panel, 'CASE-128 private', 1);
  await panel.getByLabel('New mark margin (pt)').fill('54');
  await panel.locator('.redaction-matches .redaction-row').getByRole('checkbox').check();
  await expect(panel.getByText('1 mark · 1 page', { exact: true })).toBeVisible();

  const review = button(editor.locator('.edit-header'), 'Review redacted copy');
  const dialog = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  await review.click();
  await button(dialog, 'Generate preview').click();
  await expect(dialog.getByRole('alert')).toContainText('Text removal could not be verified on page 1');
  await expect(button(dialog, 'Download redacted PDF')).toHaveCount(0);
  await button(dialog, 'Cancel').click();
  await expect(panel.getByText('1 mark · 1 page', { exact: true })).toBeVisible();
  await (await editorPdfTool(page, 'Forms')).click();
  await expect(field).toHaveValue(answer);
  await expect(button(editor, 'Apply all fields')).toBeEnabled();

  await (await editorPdfTool(page, 'Redact')).click();
  await panel.getByLabel('Selected mark margin (pt)').fill('0');
  await review.click();
  await button(dialog, 'Generate preview').click();
  await expect(dialog.getByRole('img', { name: 'Redacted page 1', exact: true })).toBeVisible();
  const output = await download(page, dialog, 'Unapplied form answers.redacted.pdf', 'unapplied-form-redaction.pdf');
  await expect(page.locator('.toast')).toContainText('Download requested for Unapplied form answers.redacted.pdf.');
  const [first] = await textPages(output, [1]);
  expect(first).toContain('CASE-128 public');
  expect(first).not.toContain('CASE-128 private');
  const pdf = await PDFDocument.load(output, { updateMetadata: false });
  expect(pdf.getForm().getTextField('Project name').getText()).toBe(answer);
  await button(dialog, 'Back to marks').click();
  await expect(panel.getByText('1 mark · 1 page', { exact: true })).toBeVisible();
  await (await editorPdfTool(page, 'Forms')).click();
  await expect(field).toHaveValue(answer);
  await expect(button(editor, 'Apply all fields')).toBeEnabled();
});

test('reviews pending marks before source sharing can apply form answers or text', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const panel = await open(page, await digitalFixture(), 'Quay inspection.pdf');
  const header = page.locator('.edit-header');
  const form = page.getByRole('region', { name: 'Fill forms', exact: true });
  const field = form.getByRole('textbox', { name: 'Project name', exact: true });
  const review = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  const downloads = [];
  page.on('download', (saved) => downloads.push(saved.suggestedFilename()));
  async function checkReview() {
    await expect(review).toBeVisible();
    await expect(button(page, 'Download file')).toHaveCount(0);
    await button(review, 'Cancel').click();
    await expect(header.getByText('Redaction marks pending', { exact: true })).toBeVisible();
    expect(downloads).toEqual([]);
  }

  await (await editorPdfTool(page, 'Forms')).click();
  await field.fill('Bristol Quay');
  await (await editorPdfTool(page, 'Redact')).click();
  await find(panel, 'CASE-128 private', 1);
  await button(panel, 'Mark all matches').click();
  await button(header, 'Share source PDF').click();
  await checkReview();
  await (await editorPdfTool(page, 'Add text')).click();
  const text = page.getByRole('complementary', { name: 'Edit options' }).getByRole('textbox', { name: 'Text', exact: true });
  await text.fill('Unplaced label');
  await button(page, 'Place in the middle').click();
  await checkReview();
  await expect(text).toHaveValue('Unplaced label');
  await (await editorPdfTool(page, 'Forms')).click();
  await expect(field).toHaveValue('Bristol Quay');
  await field.fill('Bristol Quay West');
  await button(page, 'Apply all fields').click();
  await checkReview();
  await page.keyboard.press('Control+p');
  await checkReview();
  await expect(field).toHaveValue('Bristol Quay West');
  await (await editorPdfTool(page, 'Redact')).click();
  await expect(panel.getByText('1 mark · 1 page', { exact: true })).toBeVisible();
  await page.keyboard.press('Control+s');
  await button(review, 'Generate preview').click();
  const output = await download(page, review, 'Quay inspection.redacted.pdf');
  expect(downloads).toEqual(['Quay inspection.redacted.pdf']);
  const [first] = await textPages(output, [1]);
  expect(first).toContain('CASE-128 public');
  expect(first).not.toContain('CASE-128 private');
  const pdf = await PDFDocument.load(output, { updateMetadata: false });
  expect(pdf.getForm().getTextField('Project name').getText()).toBe('Bristol Quay West');
  expect(pdf.getPage(0).node.Annots().asArray().map((ref) =>
    pdf.context.lookup(ref).lookup(name('Contents'))?.decodeText?.())).not.toContain('Unplaced label');
});

test('retries redaction page previews without regenerating the copy and downloads after the selected image loads', async ({ page }) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const panel = await open(page, await digitalFixture(), 'Review pages.pdf');
  await find(panel, 'CASE-128 private\nBOX-773', 2);
  await button(panel, 'Mark all matches').click();
  await expect(panel.getByText('2 marks · 2 pages', { exact: true })).toBeVisible();
  await button(panel, 'Review redacted copy').click();
  const dialog = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  const picker = dialog.getByRole('combobox', { name: 'Preview affected page', exact: true });
  const downloadButton = button(dialog, 'Download redacted PDF');
  const retry = button(dialog, 'Retry preview');
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function (...args) {
      if (this.type !== 'application/pdf' || this instanceof File) return read.apply(this, args);
      Blob.prototype.arrayBuffer = read;
      return Promise.reject(new Error('Preview reader could not open the generated PDF'));
    };
  });
  await button(dialog, 'Generate preview').click();
  await expect(dialog.getByRole('alert')).toHaveText('Preview reader could not open the generated PDF');
  await expect(downloadButton).toBeDisabled();
  await picker.selectOption({ label: 'Page 2' });
  await expect(dialog.getByRole('alert')).toHaveText('Preview reader could not open the generated PDF');
  await expect(downloadButton).toBeDisabled();

  await page.evaluate(() => {
    const create = URL.createObjectURL;
    URL.createObjectURL = function (object) {
      if (object.type !== 'image/png') return create.call(this, object);
      URL.createObjectURL = create;
      return create.call(this, new Blob(['unreadable image'], { type: 'image/png' }));
    };
  });
  await retry.click();
  await expect(dialog.getByRole('alert')).toHaveText('This page could not be rendered.');
  await expect(downloadButton).toBeDisabled();
  await expect(dialog.getByRole('img')).toHaveCount(0);

  await retry.click();
  async function expectLoaded(number) {
    const image = dialog.getByRole('img', { name: 'Redacted page ' + number, exact: true });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((element) => element.complete && element.naturalWidth > 0)).toBe(true);
    await expect(downloadButton).toBeEnabled();
    return image.getAttribute('src');
  }
  const secondPreview = await expectLoaded(2);
  await picker.selectOption({ label: 'Page 1' });
  expect(await expectLoaded(1)).not.toBe(secondPreview);
  await picker.selectOption({ label: 'Page 2' });
  await expectLoaded(2);
  const output = await download(page, dialog, 'Review pages.redacted.pdf', 'page-preview-recovered.pdf');
  const [first, second, third] = await textPages(output, [1, 2, 3]);
  expect(first).toContain('CASE-128 public');
  expect(first).not.toContain('CASE-128 private');
  expect(second).not.toContain('BOX-773');
  expect(third).toContain('Unchanged third page');
  await button(dialog, 'Back to marks').click();
  await expect(panel.getByText('2 marks · 2 pages', { exact: true })).toBeVisible();
});

test('resumes an unreviewed redaction draft on the same original and keeps a replacement PDF clear', async ({ page }) => {
  test.setTimeout(80_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const source = await digitalFixture();
  const panel = await open(page, source, 'Draft review.pdf');
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });

  await find(panel, 'CASE-128 private', 1);
  await panel.getByRole('checkbox', { name: 'Mark CASE-128 private · Page 1', exact: true }).check();
  await button(page, 'Page 2').click();
  await markArea(page, panel, { x: .8, y: .08 }, { x: .92, y: .16 });
  await expect(panel.getByText('2 marks · 2 pages', { exact: true })).toBeVisible();

  await button(editor, 'Back to reading').click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByText('Redaction marks pending', { exact: true })).toBeVisible();
  await expect(button(page, 'Print · Source PDF')).toBeVisible();
  const downloads = [];
  page.on('download', (file) => downloads.push(file.suggestedFilename()));
  await page.keyboard.press('Control+s');
  const warning = page.getByRole('dialog', { name: 'Redaction marks pending', exact: true });
  await expect(button(warning, 'Cancel')).toBeFocused();
  const confirmSource = button(warning, 'Download source file');
  await expect(confirmSource).toHaveAccessibleDescription(/still contains the content marked for redaction/u);
  await page.keyboard.press('Escape');
  await expect(warning).toHaveCount(0);
  await page.keyboard.press('Meta+s');
  await expect(warning).toBeVisible();
  expect(downloads).toHaveLength(0);
  const [confirmed] = await Promise.all([page.waitForEvent('download'), confirmSource.click()]);
  expect(await readFile(await confirmed.path())).toEqual(Buffer.from(source));
  await expect(warning).toHaveCount(0);
  await expect(page.getByText('Redaction marks pending', { exact: true })).toBeVisible();
  await button(page, 'Share source PDF').click();
  const sharing = page.getByRole('dialog', { name: 'Share source PDF', exact: true });
  await expect(button(sharing, 'Download file')).toHaveAccessibleDescription(/working copy still contains the content marked for redaction/u);
  await button(sharing, 'Close').click();
  const [original] = await Promise.all([page.waitForEvent('download'), button(page, 'Download source file').click()]);
  expect(await readFile(await original.path())).toEqual(Buffer.from(source));
  await button(page, 'Edit PDF').click();
  await expect(panel.getByText('2 marks · 2 pages', { exact: true })).toBeVisible();
  await expect(panel.locator('.redaction-list')).toContainText('CASE-128 private');
  await button(page, 'Page 2').click();
  await markArea(page, panel, { x: .8, y: .23 }, { x: .92, y: .31 });
  await expect(panel.getByText('3 marks · 2 pages', { exact: true })).toBeVisible();
  await button(panel, 'Remove this mark').last().click();
  await expect(panel.getByText('2 marks · 2 pages', { exact: true })).toBeVisible();

  await button(editor.locator('.edit-header'), 'Review redacted copy').click();
  const dialog = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  await button(dialog, 'Generate preview').click();
  await expect(dialog.getByRole('img', { name: 'Redacted page 1', exact: true })).toBeVisible();
  const exported = await download(page, dialog, 'Draft review.redacted.pdf', 'resumed-redaction.pdf');
  const [first, second] = await textPages(exported, [1, 2]);
  expect(first).toContain('CASE-128 public');
  expect(first).not.toContain('CASE-128 private');
  expect(second).toContain('BOX-773');

  await button(dialog, 'Change copy settings').click();
  await button(dialog, 'Cancel').click();
  await button(panel, 'Clear marks').click();
  await button(editor, 'Back to reading').click();
  await expect(button(page, 'Download this PDF')).toBeVisible();
  await button(page, 'Edit PDF').click();
  await (await editorPdfTool(page, 'Redact')).click();
  await expect(panel.getByText('0 marks · 0 pages', { exact: true })).toBeVisible();

  await find(panel, 'CASE-128 private', 1);
  await panel.getByRole('checkbox', { name: 'Mark CASE-128 private · Page 1', exact: true }).check();
  await button(editor, 'Back to reading').click();
  await expect(button(page, 'Download source file')).toBeVisible();
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Replacement PDF.pdf', mimeType: 'application/pdf',
    buffer: Buffer.from(await editablePdf()) });
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
  await expect(discard).toBeVisible();
  await button(discard, 'Discard changes').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Replacement PDF', exact: true })).toBeVisible();
  await expect(button(page, 'Download this PDF')).toBeVisible();
  await button(page, 'Edit PDF').click();
  await (await editorPdfTool(page, 'Redact')).click();
  await expect(panel.getByText('0 marks · 0 pages', { exact: true })).toBeVisible();
  if (evidence) await writeFile(join(evidence, 'resumed-original.pdf'), source);
});

test('restores redaction marks after undo to the original and keeps a changed snapshot separate', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const source = await digitalFixture();
  const panel = await open(page, source, 'Undo review.pdf');
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });

  async function rotateFirstPage() {
    await (await editorPdfTool(page, 'Organize pages')).click();
    await button(editor, 'Page overview').click();
    await button(overview, 'Page 1').click();
    await button(overview, 'Rotate right').click();
    await expect(button(overview, 'Undo page operation')).toBeEnabled();
    await button(overview, 'Return to editing').click();
  }
  async function markPrivateText() {
    await (await editorPdfTool(page, 'Redact')).click();
    await find(panel, 'CASE-128 private', 1);
    await panel.getByRole('checkbox', { name: 'Mark CASE-128 private · Page 1', exact: true }).check();
    await expect(panel.getByText('1 mark · 1 page', { exact: true })).toBeVisible();
  }
  async function downloadFrom(scope, label) {
    const [saved] = await Promise.all([page.waitForEvent('download'), button(scope, label).click()]);
    return readFile(await saved.path());
  }

  await rotateFirstPage();
  const rotated = await PDFDocument.load(await downloadFrom(editor, 'Download PDF'), { updateMetadata: false });
  expect(rotated.getPage(0).getRotation().angle).toBe(90);
  await button(editor, 'Undo PDF edit').click();
  await expect(button(editor, 'Redo PDF edit')).toBeEnabled();
  await markPrivateText();
  await button(editor, 'Back to reading').click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByText('Redaction marks pending', { exact: true })).toBeVisible();
  const original = await downloadFrom(page, 'Download source file');
  expect(original).toEqual(Buffer.from(source));
  await button(page, 'Edit PDF').click();
  await expect(panel.getByText('1 mark · 1 page', { exact: true })).toBeVisible();

  await button(editor.locator('.edit-header'), 'Review redacted copy').click();
  const review = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  await button(review, 'Generate preview').click();
  await expect(review.getByRole('img', { name: 'Redacted page 1', exact: true })).toBeVisible();
  const output = await download(page, review, 'Undo review.redacted.pdf', 'undo-resumed-redaction.pdf');
  const [first, second] = await textPages(output, [1, 2]);
  expect(first).toContain('CASE-128 public');
  expect(first).not.toContain('CASE-128 private');
  expect(second).toContain('BOX-773');
  const redacted = await PDFDocument.load(output, { updateMetadata: false });
  expect(redacted.getPage(0).getRotation().angle).toBe(0);
  if (evidence) await writeFile(join(evidence, 'undo-resumed-original.pdf'), original);

  await button(review, 'Change copy settings').click();
  await button(review, 'Cancel').click();
  await button(panel, 'Clear marks').click();
  await rotateFirstPage();
  await markPrivateText();
  const backToReading = button(editor, 'Back to reading');
  const leaveMarks = page.getByRole('dialog', { name: 'Redaction marks pending', exact: true });
  await backToReading.click();
  await expect(leaveMarks.getByText('This working copy still contains the content marked for redaction.')).toBeVisible();
  await expect(button(leaveMarks, 'Keep editing')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(leaveMarks).toHaveCount(0);
  await expect(backToReading).toBeFocused();
  await expect(panel.getByText('1 mark · 1 page', { exact: true })).toBeVisible();
  await backToReading.click();
  await button(leaveMarks, 'Clear marks · Back to reading').click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByText('Redaction marks pending', { exact: true })).toHaveCount(0);
  const changed = await downloadFrom(page, 'Download this PDF');
  const changedPdf = await PDFDocument.load(changed, { updateMetadata: false });
  expect(changedPdf.getPage(0).getRotation().angle).toBe(90);
  const [changedText] = await textPages(changed, [1]);
  expect(changedText).toContain('CASE-128 private');
  await button(page, 'Edit PDF').click();
  await (await editorPdfTool(page, 'Redact')).click();
  await expect(panel.getByText('0 marks · 0 pages', { exact: true })).toBeVisible();
  if (evidence) await writeFile(join(evidence, 'undo-separate-edited.pdf'), changed);
});

function imageStreams(document) {
  return document.context.enumerateIndirectObjects()
    .map(([, value]) => value)
    .filter((value) => value instanceof PDFRawStream && value.dict.get(name('Subtype')) === name('Image'))
    .map((value) => Buffer.from(value.getContents()));
}

test('redacts scan pixels and OCR text across rotated pages while preserving other content', async ({ page, baseURL }) => {
  const original = await readFile(new URL('../pdf-redaction-fixture.pdf', import.meta.url));
  const requests = [];
  const accountSession = 'https://api.fellowera.com/api/latex/auth/session?include=account-profile';
  await page.route(accountSession, (route) => route.abort());
  page.on('request', (request) => {
    const url = request.url();
    const method = request.method();
    if (url === accountSession && method === 'GET' && request.postData() === null) return;
    if (/^https?:/.test(url)) requests.push([url, method]);
  });
  const panel = await open(page, original, 'field-inspection.pdf');
  await find(panel, 'Harbor clearance report\n现场验收记录\nHarbor route approved', 3);
  await button(panel, 'Use scan margin for new marks').click();
  await panel.getByLabel('Filter by pages').fill('4');
  await expect(panel.getByText('2 matches', { exact: true })).toBeVisible();
  await button(panel, 'Mark all matches').click();
  await panel.getByLabel('Filter by pages').fill('2');
  await expect(panel.getByText('1 match', { exact: true })).toBeVisible();
  await button(panel, 'Mark all matches').click();
  await expect(panel.getByText('3 marks · 2 pages', { exact: true })).toBeVisible();
  await button(panel, 'Review redacted copy').click();
  const dialog = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  await expect(dialog.getByRole('checkbox', { name: 'Remove document properties and XMP', exact: true })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Remove embedded and associated files', exact: true })).toBeChecked();
  await button(dialog, 'Generate preview').click();
  await expect(dialog.getByRole('img', { name: 'Redacted page 2', exact: true })).toBeVisible();
  await dialog.getByLabel('Preview affected page').selectOption({ label: 'Page 4' });
  await expect(dialog.getByRole('img', { name: 'Redacted page 4', exact: true })).toBeVisible();
  const exported = await download(page, dialog, 'field-inspection.redacted.pdf');
  const [cover, english, chinese] = await textPages(exported, [1, 2, 4]);
  expect(cover).toContain('Original typed cover');
  expect(english).toContain('Field inspection register');
  expect(english).not.toContain('Harbor clearance report');
  expect(chinese.replaceAll(' ', '')).toContain('设备运行正常');
  expect(chinese.replaceAll(' ', '')).not.toContain('现场验收记录');
  expect(chinese).not.toContain('Harbor route approved');
  const before = await PDFDocument.load(original, { updateMetadata: false });
  const after = await PDFDocument.load(exported, { updateMetadata: false });
  expect(after.getForm().getTextField('Tracking ID').getText()).toBe('KEEP-045');
  expect(after.getPage(3).getRotation().angle).toBe(90);
  expect(after.getPage(3).getCropBox()).toEqual(before.getPage(3).getCropBox());
  expect(after.getTitle()).toBeUndefined();
  const names = after.catalog.lookupMaybe(name('Names'), PDFDict);
  expect(names?.has(name('EmbeddedFiles'))).not.toBe(true);
  const finalImages = imageStreams(after);
  expect(finalImages).toHaveLength(2);
  expect(imageStreams(before).every((original) => finalImages.every((image) => !image.equals(original)))).toBe(true);
  await button(dialog, 'Back to marks').click();
  await button(page, 'Close file').click();
  await button(page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true }), 'Discard changes').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(requests.filter(([url, method]) => new URL(url).origin !== new URL(baseURL).origin || method !== 'GET')).toEqual([]);
});

test('reaches later search batches and filters results by page on a phone viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  const pdf = await PDFDocument.create();
  for (let index = 1; index <= 55; index += 1) {
    const entry = pdf.addPage([320, 460]);
    if ([2, 49, 55].includes(index)) entry.drawText('DOC-0' + String(index).padStart(3, '0'), { x: 32, y: 388, size: 16 });
  }
  const panel = await open(page, await pdf.save(), 'long-index.pdf');
  await panel.getByText('Search options', { exact: true }).click();
  await panel.getByRole('checkbox', { name: 'Regular expressions', exact: true }).check();
  await find(panel, 'DOC-[0-9]{4}', 3);
  await panel.getByLabel('Filter by pages').fill('54-55');
  await expect(panel.getByText('1 match', { exact: true })).toBeVisible();
  await button(panel, 'Mark all matches').click();
  await expect(page.locator('.redaction-zones [data-active]')).toHaveCount(1);
  await expect(page.locator('.edit-sheet img')).toHaveAttribute('alt', 'Preview of page 55');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await button(panel, 'Review redacted copy').click();
  const dialog = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  await button(dialog, 'Generate preview').click();
  await expect(dialog.getByRole('img', { name: 'Redacted page 55', exact: true })).toBeVisible();
  await expect(button(dialog, 'Download redacted PDF')).toBeInViewport();
});

test('keeps redaction and its reviewed download usable on a narrow desktop', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('./redact-pdf-en.html');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'compact-redaction.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await digitalFixture()),
  });

  const toolbar = page.getByRole('navigation', { name: 'PDF editing tools', exact: true });
  const toggle = button(toolbar, 'Editing tools');
  const redaction = button(toolbar, 'Redact');
  const otherTool = button(toolbar, 'Select');
  await expect(toolbar).toBeVisible({ timeout: 20_000 });
  await expect(redaction).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.edit-sheet img')).toBeVisible();
  await expect(toggle).toBeVisible();
  await expect(otherTool).toBeHidden();
  expect((await toolbar.boundingBox()).height).toBeLessThan(64);
  const stage = await page.locator('.edit-stage').boundingBox();
  expect(stage.height).toBeGreaterThan(180);
  expect(stage.width).toBeGreaterThan(420);
  expect((await page.locator('.edit-sheet img').boundingBox()).width).toBeGreaterThan(400);

  await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  await expect(otherTool).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();

  const panel = page.getByRole('region', { name: 'Redaction workspace', exact: true });
  await find(panel, 'CASE-128 private', 1);
  await panel.getByRole('checkbox', { name: 'Mark CASE-128 private · Page 1', exact: true }).check();
  const review = button(page.locator('.edit-header'), 'Review redacted copy');
  await expect(review).toBeInViewport({ ratio: 1 });
  await review.click();
  const preview = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  await button(preview, 'Generate preview').click();
  await expect(preview.getByRole('img', { name: 'Redacted page 1', exact: true })).toBeVisible();
  const save = button(preview, 'Download redacted PDF');
  await expect(save).toBeInViewport({ ratio: 1 });
  const paper = preview.locator('.redaction-proof');
  await preview.getByRole('combobox', { name: 'Preview affected page' }).focus();
  await page.keyboard.press('Tab');
  await expect(paper).toBeFocused();
  await page.keyboard.press('End');
  await expect.poll(() => paper.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
  await expect(save).toBeInViewport({ ratio: 1 });
  const [first, second] = await textPages(await download(page, preview, 'compact-redaction.redacted.pdf'), [1, 2]);
  expect(first).toContain('CASE-128 public');
  expect(first).not.toContain('CASE-128 private');
  expect(second).toContain('Second page');
});

test('scrolls the short touch editor to the paper and inspector with enlarged text', async ({ browser, browserName, baseURL }) => {
  test.skip(browserName !== 'chromium', 'Uses Chromium touch scroll gestures.');
  const context = await browser.newContext({ baseURL, locale: 'ar-SA', viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await page.goto('./redact-pdf-ar.html');
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'touch-redaction.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await digitalFixture()),
    });
    const editor = page.locator('.pdf-editor');
    const workspace = page.locator('.workspace');
    const paper = page.locator('.edit-sheet img');
    await expect.poll(() => paper.evaluateAll((images) => images[0]?.naturalWidth ?? 0)).toBeGreaterThan(0);
    await page.evaluate(() => document.fonts.ready);
    await page.locator('html').evaluate((root) => { root.style.textSizeAdjust = '200%'; });
    const shortcut = page.locator('.statusbar button');
    await expect(shortcut).toHaveCSS('font-size', '22px');

    const input = await context.newCDPSession(page);
    async function swipe(x, y, distance) {
      const point = (top) => [{ x, y: top, id: 1 }];
      await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(y) });
      for (let step = 1; step <= 12; step++) {
        await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(y - distance * step / 12) });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
      }
      await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await workspace.evaluate(async (element) => {
        const inspector = element.querySelector('.edit-inspector');
        let previous = '';
        let unchanged = 0;
        while (unchanged < 8) {
          await new Promise(resolve => requestAnimationFrame(resolve));
          const position = `${element.scrollTop}/${inspector.scrollTop}`;
          unchanged = position === previous ? unchanged + 1 : 0;
          previous = position;
        }
      });
    }
    await swipe(3, 518, 266);
    await expect.poll(() => workspace.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect.poll(() => paper.evaluate((image) => {
      const page = image.getBoundingClientRect();
      const stage = image.closest('.edit-stage').getBoundingClientRect();
      const surface = image.closest('.workspace').getBoundingClientRect();
      return Math.min(page.bottom, stage.bottom, surface.bottom) - Math.max(page.top, stage.top, surface.top);
    })).toBeGreaterThan(100);

    await swipe(3, 518, 266);
    await expect.poll(() => workspace.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThan(8);
    const inspector = await page.locator('.edit-inspector').boundingBox();
    await swipe(inspector.x + inspector.width / 2, inspector.y + inspector.height - 16, 150);
    const search = page.locator('.redaction-search textarea');
    const targetPoint = () => search.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const x = box.x + 10;
      const y = box.y + 15;
      return { x, y, hit: element.contains(document.elementFromPoint(x, y)) };
    });
    await expect.poll(async () => (await targetPoint()).hit).toBe(true);
    const target = await targetPoint();
    await page.touchscreen.tap(target.x, target.y);
    await expect(search).toBeFocused();
    expect(await editor.evaluate((node) => node.scrollTop)).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

    await shortcut.press('Enter');
    const shortcuts = page.getByRole('dialog', { name: 'اختصارات لوحة المفاتيح', exact: true });
    await expect(shortcuts).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(shortcuts).toHaveCount(0);
    await expect(shortcut).toBeFocused();
  } finally { await context.close(); }
});

test('keeps separate clipboard rows out of a redaction interval and preserves existing marks', async ({ page, baseURL }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  const source = await PDFDocument.create();
  for (let i = 1; i <= 5; i++) {
    const sheet = source.addPage([440, 620]);
    sheet.drawText('Quay', { x: 72, y: 500, size: 20 });
    sheet.drawText('Permit-' + i, { x: 72, y: 360, size: 20 });
  }
  const panel = await open(page, await source.save(), 'Permit list.pdf');
  const mark = button(panel, 'Mark all matches');
  await find(panel, 'Permit-1', 1);
  await mark.click();
  await find(panel, 'Quay', 5);
  const range = panel.getByLabel('Filter by pages');
  async function paste(text) {
    await range.press('ControlOrMeta+a');
    await page.evaluate(value => navigator.clipboard.writeText(value), text);
    await range.press('ControlOrMeta+v');
  }
  await paste('2-\n5');
  await expect(panel.getByText('4 matches', { exact: true })).toBeVisible();
  await paste('2\n-5');
  await expect(range).toHaveValue('2,-5');
  await expect(range).toHaveAttribute('aria-invalid', 'true');
  await expect(mark).toBeDisabled();
  await expect(panel.getByText('Enter a valid range, such as 1, 3-5.')).toBeVisible();
  await expect(panel.getByText('1 mark · 1 page', { exact: true })).toBeVisible();
  await paste('2\n5');
  await expect(range).toHaveValue('2,5');
  await expect(panel.getByText('2 matches', { exact: true })).toBeVisible();
  await mark.click();
  await expect(panel.getByText('3 marks · 3 pages', { exact: true })).toBeVisible();
  await button(panel, 'Review redacted copy').click();
  const review = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  await button(review, 'Generate preview').click();
  await expect(button(review, 'Download redacted PDF')).toBeEnabled({ timeout: 15_000 });
  const bytes = await download(page, review, 'Permit list.redacted.pdf');
  expect(await textPages(bytes, [1, 2, 3, 4, 5])).toEqual(['Quay', 'Permit-2', 'Quay Permit-3', 'Quay Permit-4', 'Permit-5']);
});

test('redacts outside page text and rechecks the serialized fields, links, notes and titles', async ({ page }) => {
  const panel = await open(page, await redactionPrivacyPdf(), 'duplicates.pdf');
  await find(panel, 'Quorvane Telbisk', 2);
  for (const item of ['Bookmarks', 'External link addresses', 'Form fields', 'Review notes and replies']) {
    await expect(panel.locator('.redaction-other')).toContainText(item);
  }
  await button(panel, 'Mark all matches').click();
  await button(panel, 'Review redacted copy').click();
  const dialog = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  await button(dialog, 'Generate preview').click();
  await expect(dialog.getByText('Remaining matches outside page text · 0')).toBeVisible();
  const bytes = await download(page, dialog, 'duplicates.redacted.pdf');
  const copy = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(copy.getForm().getFields().map((field) => field.getName())).toEqual(['reference']);
  expect(copy.getForm().getTextField('reference').getText()).toBe('Public record');
  const visible = await textPages(bytes, [1, 2]);
  expect(visible[0]).toContain('Public statement');
  expect(visible.join(' ')).not.toMatch(/Quorvane|Telbisk/iu);
  const objects = copy.context.enumerateIndirectObjects().map(([, value]) => value instanceof PDFRawStream
    ? Buffer.from(decodePDFRawStream(value).decode()).toString('latin1') : String(value)).join('\n');
  expect(objects).not.toMatch(/quorvane|telbisk|51756f7276616e65|00510075006f007200760061006e0065/iu);
});

test('finds a name held only outside page text and blocks a retained copy in metadata', async ({ page }) => {
  const panel = await open(page, await redactionPrivacyPdf({ body: false, author: true }), 'form.pdf');
  await find(panel, 'Quorvane Telbisk', 0);
  await expect(panel.locator('.redaction-other')).toContainText('Form fields');
  await button(panel, 'Review redacted copy').click();
  const dialog = page.getByRole('dialog', { name: 'Review redacted copy', exact: true });
  const metadata = dialog.getByRole('checkbox', { name: 'Remove document properties and XMP' });
  await metadata.uncheck();
  await button(dialog, 'Generate preview').click();
  await expect(dialog.getByRole('alert')).toContainText('Matches remain. Download blocked.');
  await expect(dialog.getByRole('alert')).toContainText('Document properties and XMP');
  await expect(button(dialog, 'Download redacted PDF')).toHaveCount(0);
  await metadata.check();
  await button(dialog, 'Generate preview').click();
  const bytes = await download(page, dialog, 'form.redacted.pdf');
  const copy = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(copy.getAuthor()).toBeUndefined();
  expect(copy.getForm().getFields().map((field) => field.getName())).toEqual(['reference']);
});
