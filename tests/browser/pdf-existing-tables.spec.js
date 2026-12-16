import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { inventoryForCorrection } from '../pdf-existing-table-fixture.mjs';
import { rotatedBorderlessTablePdf } from '../pdf-table-fixture.mjs';

const action = (root, name) => root.getByRole('button', { name, exact: true });
const cell = (root, address) => root.getByRole('textbox', { name: 'Cell ' + address, exact: true });

async function open(page, input) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Stock control.pdf', mimeType: 'application/pdf', buffer: Buffer.from(input) });
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible({ timeout: 15_000 });
}

async function corrections(page) {
  await action(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('edit existing table');
  await finder.getByRole('combobox').press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Edit an existing PDF table', exact: true });
  await expect(dialog.locator('.table-source-paper img')).toBeVisible({ timeout: 16_000 });
  return dialog;
}

async function save(page, path) {
  const [event] = await Promise.all([page.waitForEvent('download'), action(page, 'Download PDF').click()]);
  await event.saveAs(path);
  return readFile(path);
}

async function prepare(dialog, touch = false) {
  const preview = action(dialog, 'Preview corrections');
  if (touch) await preview.tap();
  else await preview.click();
  await expect(dialog.getByRole('region', { name: 'Compare table corrections', exact: true })).toBeVisible({ timeout: 18_000 });
  await expect(action(dialog, 'Apply corrections')).toBeEnabled({ timeout: 15_000 });
}

test('corrects multiple imported PDF tables in place, keeps pending fields and reopens the downloaded table', async ({ page, baseURL }, evidence) => {
  test.setTimeout(90_000);
  const source = await inventoryForCorrection(baseURL);
  await writeFile(evidence.outputPath('source.pdf'), source);
  const traffic = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol)) traffic.push([url.origin, request.method()]);
  });
  await open(page, source);
  await action(page, 'Fill form').click();
  await page.getByRole('textbox', { name: 'Control number', exact: true }).fill('00031');
  const dialog = await corrections(page);
  const table = dialog.getByRole('combobox', { name: 'Table on this page', exact: true });
  await expect(cell(dialog, 'A2')).toHaveValue('00007');
  await cell(dialog, 'A2').fill('00037');
  await cell(dialog, 'B2').fill('Valve kit\n按批次检验');
  await cell(dialog, 'C2').fill('19');
  await cell(dialog, 'D3').fill('29.75');
  await cell(dialog, 'E4').fill('');
  await expect(dialog.locator('.table-active-cell')).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('table-corrections.png'), animations: 'disabled' });
  await table.selectOption({ label: 'Table 2 · 3 × 3' });
  await expect(cell(dialog, 'B2')).toHaveValue('Wrong size');
  await cell(dialog, 'B2').fill('Width mismatch');
  await table.selectOption({ label: 'Table 1 · 4 × 5' });
  await expect(cell(dialog, 'A2')).toHaveValue('00037');
  await expect(dialog.getByRole('status')).toHaveText('6 cells changed');
  await prepare(dialog);
  await expect(dialog.getByRole('slider', { name: 'Original and corrected table divider' })).toBeVisible();
  await action(dialog, 'Back to cells').click();
  await expect(cell(dialog, 'D3')).toHaveValue('29.75');
  await prepare(dialog);
  await action(dialog, 'Apply corrections').click();
  await expect(dialog).toBeHidden({ timeout: 16_000 });
  await expect(page.getByText('Form entries pending', { exact: true })).toBeVisible();
  await action(page, 'Undo PDF edit').click();
  const prior = await corrections(page);
  await expect(cell(prior, 'A2')).toHaveValue('00007');
  await action(prior, 'Cancel').click();
  await action(page, 'Redo PDF edit').click();
  await expect(page.getByText('Form entries pending', { exact: true })).toBeVisible();
  const corrected = await save(page, evidence.outputPath('corrected.pdf'));
  const pdf = await PDFDocument.load(corrected);
  expect(pdf.getPageCount()).toBe(2);
  expect(pdf.getPage(0).node.Annots().size()).toBe(2);
  expect(pdf.getForm().getTextField('Control number').getText()).toBe('00031');
  await open(page, corrected);
  const reopened = await corrections(page);
  await expect(cell(reopened, 'A2')).toHaveValue('00037');
  await expect(cell(reopened, 'B2')).toHaveValue('Valve kit\n按批次检验');
  await expect(cell(reopened, 'D3')).toHaveValue('29.75');
  await expect(cell(reopened, 'E4')).toHaveValue('');
  await action(reopened, 'Cancel').click();
  await action(page, 'Close file').click();
  await expect(page.getByRole('heading', { name: 'Work with files in your browser', exact: true })).toBeVisible();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(traffic.filter(([origin, method]) => origin !== new URL(baseURL).origin || method !== 'GET')).toEqual([]);
});

test('frames a rotated borderless table by touch, recovers from text that cannot fit and applies a correction', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(75_000);
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const source = await rotatedBorderlessTablePdf();
    await writeFile(evidence.outputPath('rotated-source.pdf'), source);
    await open(page, source);
    const dialog = await corrections(page);
    await expect(dialog.getByText('No bordered table was found.', { exact: false })).toBeVisible();
    await action(dialog, 'Select area').tap();
    const paper = dialog.locator('.table-source-paper');
    await paper.scrollIntoViewIfNeeded();
    const box = await paper.boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const point = (x, y) => ({ x: box.x + x * box.width, y: box.y + y * box.height });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(.07, .20)] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(.96, .68)] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await expect(cell(dialog, 'A2')).toHaveValue('0042', { timeout: 16_000 });
    const long = 'too long for this narrow cell '.repeat(9);
    await cell(dialog, 'A2').selectText();
    await cell(dialog, 'A2').pressSequentially(long, { delay: 6 });
    const preview = action(dialog, 'Preview corrections');
    await preview.scrollIntoViewIfNeeded();
    expect(await preview.evaluate((element) => {
      const point = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(point.x + point.width / 2, point.bottom - 3));
    })).toBe(true);
    await preview.tap();
    await expect(dialog.getByRole('alert')).toContainText('does not fit cell A2');
    await expect(cell(dialog, 'A2')).toHaveValue(long);
    await cell(dialog, 'A2').fill('0009');
    await cell(dialog, 'B2').fill('阀体\nOutdoor rated');
    await page.screenshot({ path: evidence.outputPath('touch-correction.png'), animations: 'disabled' });
    await prepare(dialog, true);
    const apply = action(dialog, 'Apply corrections');
    await apply.scrollIntoViewIfNeeded();
    expect(await apply.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.bottom - 3));
    })).toBe(true);
    await apply.tap();
    await expect(dialog).toBeHidden({ timeout: 16_000 });
    const result = await save(page, evidence.outputPath('rotated-corrected.pdf'));
    const [out] = (await PDFDocument.load(result)).getPages();
    expect(out.getRotation().angle).toBe(90);
    expect(out.getCropBox()).toEqual({ x: 21, y: 34, width: 430, height: 510 });
  } finally { await page.close(); }
});
