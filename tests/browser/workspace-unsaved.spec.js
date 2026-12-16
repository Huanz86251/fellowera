import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { Workbook } from '../../src/spreadsheet/book.js';
import { fillableWorkOrderPdf } from '../pdf-fixture.mjs';
import { stockTablePdf } from '../pdf-table-fixture.mjs';
import { readerPdfTool } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const unsaved = (page) => page.getByText('Unsaved changes', { exact: true });
const reload = (page) => page.reload({ waitUntil: 'domcontentloaded', timeout: 8_000 });

async function waitForRefreshCopy(page) {
  await expect.poll(() => page.evaluate(async () => {
    const intent = JSON.parse(sessionStorage.getItem('fellowera:document-refresh'));
    if (!intent || !(await indexedDB.databases()).some(({ name }) => name === intent.name)) return false;
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open(intent.name);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    try {
      const state = await new Promise((resolve, reject) => {
        const request = database.transaction('document').objectStore('document').get('state');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
      });
      return state?.version === intent.version;
    } finally { database.close(); }
  })).toBe(true);
}

async function open(page, name, bytes, mimeType = 'application/pdf') {
  await page.getByLabel('Choose a local file').setInputFiles({ name, mimeType, buffer: Buffer.from(bytes) });
}

async function leave(page, navigate, decision = 'dismiss') {
  const dialogs = [];
  const respond = async (dialog) => {
    dialogs.push(dialog.type());
    if (decision === 'accept') await dialog.accept();
    else await dialog.dismiss();
  };
  page.on('dialog', respond);
  try { await navigate(); }
  catch (error) {
    if (decision !== 'dismiss' || !dialogs.includes('beforeunload')) throw error;
  } finally { page.off('dialog', respond); }
  return dialogs;
}

test('keeps a PDF annotation and reload guard after downloads from editing and reading', async ({ page }) => {
  await page.goto('./?lang=en');
  await open(page, 'Reviewed service order.pdf', await fillableWorkOrderPdf());
  await button(page, 'Edit PDF').click();
  const paper = page.locator('.edit-sheet');
  await expect(paper.locator('img')).toBeVisible({ timeout: 15_000 });
  const text = 'Check the delivery date';
  await button(page, 'Add text').click();
  await page.getByRole('complementary', { name: 'Edit options' }).getByLabel('Text', { exact: true }).fill(text);
  await button(page, 'Place in the middle').click();
  await expect(unsaved(page)).toBeVisible();
  expect(await leave(page, () => reload(page))).toEqual(['beforeunload']);
  await expect(button(paper, text)).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  expect(download.suggestedFilename()).toBe('Reviewed service order.edited.pdf');
  expect(await download.failure()).toBeNull();
  await expect(page.getByText('Download requested for Reviewed service order.edited.pdf. Check your browser downloads.', { exact: true })).toBeVisible();
  await expect(unsaved(page)).toBeVisible();
  expect(await leave(page, () => reload(page))).toEqual(['beforeunload']);
  await expect(button(paper, text)).toBeVisible();

  await button(page, 'Back to reading').click();
  await expect(paper).toHaveCount(0);
  await expect(unsaved(page)).toBeVisible();
  const [readerDownload] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(readerDownload.suggestedFilename()).toBe(download.suggestedFilename());
  expect(await readerDownload.failure()).toBeNull();
  await expect(unsaved(page)).toBeVisible();
  await waitForRefreshCopy(page);
  expect(await leave(page, () => reload(page), 'accept')).toEqual(['beforeunload']);
  await expect(page.getByRole('heading', { name: 'Reviewed service order', exact: true })).toBeVisible();
  await expect(unsaved(page)).toBeVisible();
  await button(page, 'Edit PDF').click();
  await expect(button(paper, text)).toBeVisible();
});

test('keeps a typed PDF field through canceled navigation and clears the session when leaving is confirmed', async ({ page }) => {
  await page.goto('./?lang=en');
  await open(page, 'Service order.pdf', await fillableWorkOrderPdf());
  await button(page, 'Fill form').click();
  const applicant = page.getByRole('group', { name: 'Fillable fields on the page' }).getByLabel('Applicant', { exact: true });
  await expect(applicant).toHaveValue('Initial draft');
  await applicant.fill('林晓 · 0042');
  await expect(unsaved(page)).toBeVisible();
  const destination = new URL(page.url());
  destination.searchParams.set('return', '1');
  const navigate = () => page.goto(destination.href, { waitUntil: 'domcontentloaded', timeout: 8_000 });
  expect(await leave(page, navigate)).toEqual(['beforeunload']);
  await expect(applicant).toHaveValue('林晓 · 0042');
  expect(await leave(page, navigate, 'accept')).toEqual(['beforeunload']);
  await expect(page).toHaveURL(destination.href);
  await expect(page.locator('.discovery-scroll').getByRole('heading', { level: 1 })).toBeVisible();
  await expect(unsaved(page)).toHaveCount(0);
  await expect.poll(() => page.workers().length).toBe(0);
});

test('protects unsaved workbook edits when the user has returned to the source PDF', async ({ page }) => {
  await page.goto('./?lang=en');
  await open(page, 'Table source.pdf', await stockTablePdf(page.url()));
  await (await readerPdfTool(page, 'PDF to Excel')).click();
  const extraction = page.getByRole('dialog', { name: 'PDF to Excel', exact: true });
  await button(extraction, 'Extract and review').click();
  await expect(extraction.getByRole('heading', { name: 'Review the extracted cells' })).toBeVisible();
  await button(extraction, 'Open in spreadsheet').click();
  const cell = page.locator('[data-cell="B3"]');
  await expect(cell).toBeVisible();
  const original = await cell.textContent();
  await cell.dblclick();
  await page.getByLabel('Cell value').fill('Counted offline');
  await button(page, 'Apply cell edit').click();
  await expect(unsaved(page)).toBeVisible();
  await button(page, 'Back to PDF').click();
  await expect(extraction).toBeVisible();
  await expect(unsaved(page)).toHaveCount(0);
  expect(await leave(page, () => reload(page))).toEqual(['beforeunload']);
  await button(extraction, 'Return to workbook').click();
  await expect(cell).toHaveText('Counted offline');
  await button(page, 'Undo edit').click();
  await expect(cell).toHaveText(original);
  await expect(unsaved(page)).toHaveCount(0);

  await cell.click();
  await page.keyboard.press('x');
  const draft = page.getByRole('textbox', { name: 'Edit cell B3', exact: true });
  await draft.fill('Pending worksheet value');
  await button(page, 'Back to PDF').click();
  expect(await leave(page, () => reload(page))).toEqual(['beforeunload']);
  await button(extraction, 'Return to workbook').click();
  await expect(draft).toHaveValue('Pending worksheet value');

  await button(page, 'Close workbook').click();
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
  await button(discard, 'Keep editing').click();
  await expect(draft).toHaveValue('Pending worksheet value');

  const [copy] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
  const bytes = await readFile(await copy.path());
  const { book } = await Workbook.open(new File([bytes], copy.suggestedFilename()));
  expect(book.value({ row: 2, col: 1 }).text).toBe('Pending worksheet value');
  await expect(draft).toHaveCount(0);
});

test('warns after a JSONL edit and releases the reload guard after undo', async ({ page }) => {
  await page.goto('./?lang=en');
  await open(page, 'Record changes.jsonl', '{"id":1}\n{"id":2}', 'application/x-ndjson');
  await page.getByRole('button', { name: /Record 2/ }).click();
  const tree = page.getByLabel('JSON tree');
  const inspector = page.getByRole('complementary', { name: 'Selected content' });
  await button(tree, 'id').click();
  await button(inspector, 'Edit').click();
  await page.getByLabel('Number', { exact: true }).fill('7');
  await button(page, 'Apply edit').click();
  await expect(unsaved(page)).toBeVisible();
  expect(await leave(page, () => reload(page))).toContain('beforeunload');
  await expect(button(page, 'Undo edit')).toBeEnabled();
  await button(page, 'Undo edit').click();
  await expect(unsaved(page)).toHaveCount(0);
  await waitForRefreshCopy(page);
  expect(await leave(page, () => reload(page))).toEqual([]);
  await expect(page.getByRole('heading', { name: 'Record changes', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Document content' }).locator('.reader-location'))
    .toContainText('Record 2');
  await button(tree, 'id').click();
  await expect(inspector.getByText('2', { exact: true })).toBeVisible();
  await expect(unsaved(page)).toHaveCount(0);
});
