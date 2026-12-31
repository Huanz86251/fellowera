import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { detectableFormPdf } from '../pdf-fixture.mjs';
import { editorPdfTool } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const detection = (page) => page.getByRole('region', { name: 'Form field detection', exact: true });
const filling = (page) => page.getByRole('region', { name: 'Fill forms', exact: true });
const evidence = process.env.STRATA_FORM_EVIDENCE;

async function openDetection(page, bytes) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Local work order.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await button(page, 'Edit PDF').click();
  await (await editorPdfTool(page, 'Design form')).click();
  await button(page, 'Detect form fields').click();
  await expect(button(detection(page), 'Find fields')).toBeEnabled();
}

async function download(page, filename) {
  const pending = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  const event = await pending;
  const bytes = await readFile(await event.path());
  if (evidence && filename) await writeFile(join(evidence, filename), bytes);
  return PDFDocument.load(bytes);
}

async function capture(page, filename) {
  if (evidence) await page.screenshot({ path: join(evidence, filename), animations: 'disabled' });
}

async function fill(input, value, kind = 'text') {
  if (kind === 'text') await input.fill(value);
  else if (kind === 'check') await input.check();
  else await input.selectOption(value);
  await button(input.locator('xpath=ancestor::form'), 'Apply').click();
  if (kind === 'check') await expect(input).toBeChecked();
  else await expect(input).toHaveValue(value);
}

async function makeRaster(page) {
  const data = await page.evaluate(() => {
    const canvas = window.document.createElement('canvas');
    canvas.width = 1000; canvas.height = 1300;
    const ink = canvas.getContext('2d');
    ink.fillStyle = '#fafafa';
    ink.fillRect(0, 0, 1000, 1300);
    ink.fillStyle = '#1e2c27';
    ink.strokeStyle = '#23382d';
    ink.lineWidth = 2;
    ink.font = '36px Arial';
    ink.fillText('Site arrival worksheet', 75, 94);
    ink.font = '22px Arial';
    ink.fillText('Contact name:', 75, 231);
    ink.beginPath(); ink.moveTo(310, 234); ink.lineTo(903, 234); ink.stroke();
    ink.strokeRect(75, 341, 25, 25);
    ink.fillText('Notify by email', 122, 362);
    ink.fillText('Site notes', 75, 497);
    ink.strokeRect(75, 519, 828, 185);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const document = await PDFDocument.create();
  const image = await document.embedPng(Buffer.from(data, 'base64'));
  document.addPage([500, 650]).drawImage(image, { x: 0, y: 0, width: 500, height: 650 });
  return document.save();
}

test('reviews, adjusts and applies detected native fields as one undoable change across rotated pages', async ({ page }) => {
  const source = await detectableFormPdf({ existing: true });
  await openDetection(page, source);
  const panel = detection(page);
  await panel.getByLabel('Pages to check').selectOption('all');
  await button(panel, 'Find fields').click();
  await expect(panel.getByText('13 of 13 fields selected')).toBeVisible();
  await expect(panel.getByRole('checkbox', { name: 'Include Record ID', exact: true })).toHaveCount(0);
  await expect(page.locator('.detected-widget')).toHaveCount(7);
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();
  await capture(page, 'detected-fields-review.png');

  await button(page.locator('.edit-sheet'), 'Contact name').click();
  const detectedName = panel.getByLabel('Detected field name');
  await detectedName.fill('Record ID');
  await button(panel, 'Add 13 fields').click();
  await expect(panel.getByRole('alert')).toContainText('already in use');
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();
  await detectedName.fill('Site contact');
  await panel.getByLabel('Required').check();
  await button(panel, 'Back to field list').click();
  await panel.getByRole('checkbox', { name: 'Include Email address', exact: true }).uncheck();
  await button(panel, 'Next page with fields').click();
  await expect(page.locator('.edit-page-list [aria-current=page]')).toHaveText('Page 2');
  await expect(panel.getByText('Record ID (2)', { exact: true })).toBeVisible();
  await panel.getByText('Access level (2)', { exact: true }).click();
  await panel.getByLabel('Choice 2').fill('Guided');
  await capture(page, 'detected-radio-choices.png');
  await button(panel, 'Add 12 fields').click();
  await expect(button(page, 'Detect form fields')).toBeEnabled();
  const designed = page.getByLabel('Form fields on this page');
  await expect(designed.getByText('Access level · Guided')).toBeVisible();
  await button(page, 'Undo PDF edit').click();
  await expect(designed.getByText('Access level · Guided')).toHaveCount(0);
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();
  await button(page, 'Redo PDF edit').click();
  await expect(designed.getByText('Access level · Guided')).toBeVisible();

  const blank = await download(page, 'native-detected-blank.pdf');
  const initial = blank.getForm();
  expect(initial.getFields()).toHaveLength(13);
  expect(initial.getTextField('Record ID').getText()).toBe('EXISTING-31');
  expect(initial.getTextField('Site contact').isRequired()).toBe(true);
  expect(initial.getFieldMaybe('Email address')).toBeUndefined();
  expect(initial.getTextField('Site notes (2)').isMultiline()).toBe(true);
  expect(initial.getRadioGroup('Access level (2)').getOptions()).toEqual(['Standard', 'Guided']);
  expect(blank.getPage(1).getRotation().angle).toBe(90);
  expect(blank.getPage(1).getCropBox()).toEqual({ x: 15, y: 21, width: 780, height: 580 });

  await button(page, 'Try filling').click();
  await filling(page).getByLabel('Show fields').selectOption('page');
  await expect(filling(page).getByLabel('Contact name', { exact: true })).toHaveCount(1);
  const notes = filling(page).getByLabel('Site notes', { exact: true });
  await notes.fill('First line\nSecond line');
  await fill(filling(page).getByLabel('Contact name', { exact: true }), '现场联系人');
  await expect(notes).toHaveValue('First line\nSecond line');
  await button(notes.locator('xpath=ancestor::form'), 'Apply').click();
  await fill(filling(page).getByLabel('Access level', { exact: true }), 'Standard', 'select');
  await fill(filling(page).getByLabel('Access level', { exact: true }), 'Guided', 'select');
  const saved = await download(page, 'native-detected-filled.pdf');
  const fields = saved.getForm();
  expect(fields.getTextField('Record ID').getText()).toBe('EXISTING-31');
  expect(fields.getTextField('Contact name (2)').getText()).toBe('现场联系人');
  expect(fields.getTextField('Site contact').getText()).toBeUndefined();
  expect(fields.getTextField('Site notes (2)').getText()).toBe('First line\nSecond line');
  expect(fields.getRadioGroup('Access level (2)').getSelected()).toBe('Guided');
  if (evidence) await writeFile(join(evidence, 'native-detected-source.pdf'), source);
});

test('cancels local scanned-label OCR, retries, and exports fillable fields from an image-only page', async ({ page }) => {
  test.setTimeout(60_000);
  const source = await makeRaster(page);
  const requests = [];
  page.on('request', (request) => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
  await openDetection(page, source);
  const panel = detection(page);
  const baseline = page.workers().length;
  let unblock;
  const gate = new Promise((resolve) => { unblock = resolve; });
  let loading;
  const held = new Promise((resolve) => { loading = resolve; });
  await page.route('**/engines/ocr/eng.traineddata.gz', async (route) => {
    loading();
    await gate;
    await route.continue().catch(() => {});
  });
  try {
    await button(panel, 'Find fields').click();
    await held;
    await expect(panel.getByText(/Reading labels on scanned page 1/)).toBeVisible();
    await expect(panel.locator('.download-file')).toContainText('eng.traineddata.gz');
    await button(panel, 'Cancel detection').click();
    await expect(button(panel, 'Find fields')).toBeEnabled();
    await expect(button(page, 'Undo PDF edit')).toBeDisabled();
    await expect.poll(() => page.workers().length).toBe(baseline);
  } finally {
    unblock();
    await page.unroute('**/engines/ocr/eng.traineddata.gz');
  }

  await button(panel, 'Find fields').click();
  await expect(panel.getByText('3 of 3 fields selected')).toBeVisible();
  await expect(panel.getByRole('checkbox', { name: 'Include Contact name' })).toBeChecked();
  await expect(panel.getByRole('checkbox', { name: 'Include Notify by email' })).toBeChecked();
  await expect(panel.getByRole('checkbox', { name: 'Include Site notes' })).toBeChecked();
  await button(panel, 'Add 3 fields').click();
  await button(page, 'Try filling').click();
  await fill(filling(page).getByLabel('Contact name', { exact: true }), 'Scanned control');
  await fill(filling(page).getByLabel(/Notify by email/), true, 'check');
  const saved = await download(page, 'scan-detected-filled.pdf');
  expect(saved.getForm().getTextField('Contact name').getText()).toBe('Scanned control');
  expect(saved.getForm().getCheckBox('Notify by email').isChecked()).toBe(true);
  expect(saved.getForm().getTextField('Site notes').isMultiline()).toBe(true);
  if (evidence) await writeFile(join(evidence, 'scan-detected-source.pdf'), source);
  await button(page, 'Close file').click();
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
  await button(discard, 'Discard changes').click();
  // OCR closes immediately. The shared PDF parser has a 15-second idle lease.
  await expect.poll(() => page.workers().some(worker => worker.url().includes('/engines/ocr/'))).toBe(false);
  await expect.poll(() => page.workers().length, { timeout: 20_000 }).toBe(0);
  expect(requests.every((url) => new URL(url).origin === new URL(page.url()).origin)).toBe(true);
});

test.describe('on a touch viewport', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test('selects a page range and changes the field type before export', async ({ page }) => {
    await openDetection(page, await detectableFormPdf());
    const panel = detection(page);
    await panel.getByLabel('Pages to check').selectOption('range');
    const range = panel.getByRole('textbox', { name: 'Page range', exact: true });
    await range.fill('9');
    await expect(button(panel, 'Find fields')).toBeDisabled();
    await range.fill('２');
    await button(panel, 'Find fields').tap();
    await expect(panel.getByLabel('Review page')).toHaveValue('2');
    await expect(panel.getByText('7 of 7 fields selected')).toBeVisible();
    await panel.getByText('Email address', { exact: true }).tap();
    await panel.getByLabel('Detected field type').selectOption('multiline');
    await expect(panel.getByLabel('Detected field type')).toBeVisible();
    await capture(page, 'detected-fields-touch.png');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await button(panel, 'Add 7 fields').tap();
    await expect(button(page, 'Detect form fields')).toBeVisible();
    const saved = await download(page);
    expect(saved.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
    expect(saved.getForm().getTextField('Email address').isMultiline()).toBe(true);
  });
});
