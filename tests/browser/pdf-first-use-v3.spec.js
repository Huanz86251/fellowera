import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });

async function fixture() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 2; ++index) doc.addPage([595, 842]).drawText('Paper form sample ' + (index + 1), { x: 40, y: 792, font });
  return Buffer.from(await doc.save());
}

async function open(page) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Paper form.pdf', mimeType: 'application/pdf', buffer: await fixture() });
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
}

async function margins(paper, parent) {
  return paper.evaluate((element, selector) => {
    const sheet = element.getBoundingClientRect();
    // A zoom change may replace the canvas between lookup and measurement.
    const stage = element.closest(selector)?.getBoundingClientRect();
    if (!stage) return { left: Infinity, right: Infinity };
    return { paper: sheet.width, left: sheet.left - stage.left, right: stage.right - sheet.right };
  }, parent);
}

test('fits the reader and editor widths at 1440 and 1920 pixels', async ({ page }, proof) => {
  await open(page);
  await page.getByLabel('PDF zoom', { exact: true }).selectOption('fit');
  const paper = page.locator('.pdf-sheet canvas').first();
  const measurements = [];
  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(async () => {
      const bounds = await margins(paper, '.pdf-stage');
      return Math.max(Math.abs(bounds.left), Math.abs(bounds.right));
    }).toBeLessThanOrEqual(40);
    measurements.push({ mode: 'reader', viewport: width, ...await margins(paper, '.pdf-stage') });
  }
  await button(page, 'Edit PDF').click();
  await page.getByLabel('Page zoom', { exact: true }).selectOption('width');
  const editPaper = page.locator('.edit-stage .edit-sheet').first();
  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(async () => {
      const bounds = await margins(editPaper, '.edit-stage');
      return Math.max(Math.abs(bounds.left), Math.abs(bounds.right));
    }).toBeLessThanOrEqual(40);
    measurements.push({ mode: 'editor', viewport: width, ...await margins(editPaper, '.edit-stage') });
  }
  await writeFile(proof.outputPath('fit-width-dimensions.json'), JSON.stringify(measurements, null, 2));
});

test('finds page tools, fills a flat form and reaches 44 pixel signature controls on a phone', async ({ browser, baseURL }, proof) => {
  test.setTimeout(55_000);
  const page = await browser.newPage({ baseURL, viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  try {
    await open(page);
    await page.getByLabel('PDF zoom', { exact: true }).selectOption('fit');
    await expect.poll(async () => (await margins(page.locator('.pdf-sheet canvas').first(), '.pdf-stage')).paper).toBeGreaterThanOrEqual(375 * .95);
    const fitted = await margins(page.locator('.pdf-sheet canvas').first(), '.pdf-stage');
    await page.screenshot({ path: proof.outputPath('reader-width-375.png') });
    await button(page, 'Edit PDF').tap();
    const toolbar = page.getByRole('navigation', { name: 'PDF editing tools' });
    const originalText = button(toolbar, 'Edit text');
    await expect(originalText).toHaveText('Edit text');
    await expect(button(toolbar, 'Add text')).toBeVisible();
    await button(toolbar, 'Editing tools').tap();
    const organize = toolbar.getByRole('group', { name: 'Organize pages' });
    await expect(button(organize, 'Page numbers')).toBeVisible();
    await expect(button(organize, 'Merge PDFs')).toBeVisible();
    const edit = toolbar.getByRole('group', { name: 'Edit', exact: true });
    await expect(button(edit, 'Add or edit PDF watermarks')).toBeVisible();
    await expect(button(organize, 'Crop PDF pages')).toBeVisible();
    const protection = toolbar.getByRole('group', { name: 'Protection and checks' });
    await expect(button(protection, 'Remove watermarks and clean up')).toBeVisible();
    await expect(button(toolbar, 'Compress PDF')).toBeVisible();
    await expect(button(protection, 'Redact')).toBeVisible();
    await expect(button(protection, 'Compare PDF versions')).toBeVisible();
    await button(toolbar, 'Editing tools').tap();
    await button(toolbar, 'Forms').tap();
    const form = page.getByRole('region', { name: 'Fill forms' });
    await expect(button(form, 'Design form')).toBeVisible();
    await button(form, 'Fill on the page').tap();
    await expect(button(toolbar, 'Add text')).toHaveAttribute('aria-pressed', 'true');
    const answer = 'Flat form answer';
    await page.getByRole('textbox', { name: 'Text', exact: true }).fill(answer);
    await button(page, 'Place in the middle').tap();
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').tap()]);
    const bytes = await readFile(await download.path());
    await writeFile(proof.outputPath('written-flat-form.pdf'), bytes);
    const filled = await PDFDocument.load(bytes);
    expect(filled.getForm().getFields()).toHaveLength(0);
    const [note] = filled.getPage(0).node.Annots().asArray().map((ref) => filled.context.lookup(ref));
    expect(note.lookup(PDFName.of('Subtype')).toString()).toBe('/FreeText');
    expect(note.lookup(PDFName.of('Contents')).decodeText()).toBe(answer);

    await button(toolbar, 'Sign').tap();
    const signing = page.getByRole('dialog', { name: 'Sign the PDF' });
    const controls = ['Draw', 'Type', 'Image', 'Polished', 'Original strokes', 'Close dialog'];
    const touchTargets = [];
    for (const name of controls) {
      const bounds = await button(signing, name).boundingBox();
      expect(bounds?.height).toBeGreaterThanOrEqual(44);
      expect(bounds?.width).toBeGreaterThanOrEqual(44);
      touchTargets.push({ name, width: bounds.width, height: bounds.height });
    }
    await page.screenshot({ path: proof.outputPath('signature-touch-375.png') });
    await button(signing, 'Close dialog').tap();
    await expect(signing).toHaveCount(0);
    await writeFile(proof.outputPath('touch-layout.json'), JSON.stringify({ viewport: 375, fitted, touchTargets }, null, 2));
  } finally { await page.close(); }
});

test('leaves room to read on a laptop and merges a working PDF without losing its edits', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  await button(page, 'Edit PDF').click();
  const toolbar = page.getByRole('navigation', { name: 'PDF editing tools' });
  const panel = page.getByRole('complementary', { name: 'Comments and markup' });
  const toggle = button(toolbar, 'Comments and markup');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false', { timeout: 40_000 });
  const stage = page.locator('.edit-stage');
  const fullWidth = (await stage.boundingBox()).width;
  await toggle.click();
  await expect(panel).toBeVisible();
  expect((await stage.boundingBox()).width).toBeLessThan(fullWidth);
  await button(panel, 'Collapse Comments and markup').click();
  await expect(toggle).toBeFocused();
  expect((await stage.boundingBox()).width).toBe(fullWidth);
  await expect(page.locator('.pdf-password-action > span')).toHaveText('Password');
  await button(toolbar, 'Organize pages').click();
  await button(page, 'Rotate right').click();
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  await button(toolbar, 'Editing tools').click();
  await button(toolbar, 'Merge PDFs').click();
  const intake = page.getByRole('dialog', { name: 'Merge PDFs', exact: true });
  await expect(intake.getByText('Add one more file to combine.', { exact: true })).toBeVisible();
  await intake.locator('input[type=file]').setInputFiles({ name: 'Appendix.pdf', mimeType: 'application/pdf', buffer: await fixture() });
  await button(intake, 'Review combined PDF').click();
  const preview = page.getByRole('dialog', { name: 'Review combined PDF', exact: true });
  await expect(preview.getByText('4 pages from 2 files')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), button(preview, 'Download combined PDF').click()]);
  const combined = await PDFDocument.load(await readFile(await download.path()));
  expect(combined.getPages().map((page) => page.getRotation().angle)).toEqual([90, 0, 0, 0]);
  await button(preview, 'Close dialog').click();
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
});
