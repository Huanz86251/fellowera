import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import { reviewHandoffPdf } from '../pdf-review-copy-fixture.mjs';
import { editorPdfTool } from './pdf-reader-tool.js';

const evidence = process.env.STRATA_REVIEW_COPY_EVIDENCE;
const button = (root, name) => root.getByRole('button', { name, exact: true });
const dialogOf = (page) => page.getByRole('dialog', { name: 'Create review copy', exact: true });
const load = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const name = PDFName.of;
const annotations = (page) => (page.node.Annots()?.asArray() ?? []).map((ref) => page.node.context.lookup(ref));
const hasWorker = (page) => page.workers().some((worker) => /\/review-copy\.worker(?:-[\w-]+)?\.js$/.test(new URL(worker.url()).pathname));

async function open(page, bytes, filename = 'Review material.pdf') {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: filename, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
}

async function shareReview(page) {
  await button(page, 'Share PDF').click();
  await button(page.getByRole('dialog', { name: 'Share this PDF', exact: true }), 'Create review copy').click();
  return dialogOf(page);
}

async function download(page, dialog) {
  const pending = page.waitForEvent('download');
  await button(dialog, 'Download review copy').click();
  const file = await pending;
  expect(file.suggestedFilename()).toMatch(/\.review-copy\.pdf$/i);
  return readFile(await file.path());
}

test('fixes selected marks and signatures, preserves live fields and takes the recipient back from a searchable summary', async ({ page }) => {
  const bytes = await reviewHandoffPdf({ unicode: true });
  const requests = [];
  const origin = new URL(test.info().project.use.baseURL).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) requests.push(url.href);
  });
  await open(page, bytes);
  const dialog = await shareReview(page);
  await dialog.getByRole('checkbox', { name: 'Pencil line', exact: true }).uncheck();
  await expect(dialog.getByRole('checkbox', { name: 'Handwritten signature', exact: true })).toBeChecked();
  await button(dialog, 'Prepare review copy').click();
  await expect(dialog.getByText('Fixed marks (2) · Summary pages (1)', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Review copy page 1', exact: true })).toBeVisible();
  if (evidence) await page.screenshot({ path: join(evidence, 'review-copy-dialog.png'), animations: 'disabled' });
  await button(dialog, 'View review summary').click();
  await expect(dialog.getByRole('img', { name: 'Review summary page 1', exact: true })).toBeVisible();
  if (evidence) await page.screenshot({ path: join(evidence, 'review-copy-summary.png'), animations: 'disabled' });
  const output = await download(page, dialog);
  expect(await hasWorker(page)).toBe(true);
  await button(dialog, 'Close').click();
  await expect.poll(() => hasWorker(page)).toBe(false);
  const pdf = await load(output);
  expect(pdf.getPageCount()).toBe(4);
  expect(pdf.getForm().getFields()).toHaveLength(8);
  expect(pdf.getForm().getTextField('Applicant').getText()).toBe('Initial draft');
  expect(annotations(pdf.getPage(0)).every((item) => item.lookup(name('Subtype')) === name('Widget'))).toBe(true);
  expect(annotations(pdf.getPage(2)).some((item) => item.lookup(name('Subtype')) === name('Stamp'))).toBe(false);
  expect(annotations(pdf.getPage(3))[0].lookup(name('Dest')).get(0)).toEqual(pdf.getPage(0).ref);
  if (evidence) {
    await writeFile(join(evidence, 'review-source.pdf'), bytes);
    await writeFile(join(evidence, 'review-output.pdf'), output);
  }
  await open(page, output, 'Review material.review-copy.pdf');
  await button(page, 'Next PDF page').click();
  await expect(page.locator('a.pdf-link-overlay')).toHaveAttribute('href', 'https://example.org/review-handoff');
  await button(page, 'Next PDF page').click();
  await button(page, 'Next PDF page').click();
  const pageJump = button(page, 'Open page jump');
  await expect(pageJump).toBeVisible();
  await expect(pageJump).toHaveAttribute('data-page-count', '4 / 4');
  await page.locator('button.pdf-link-overlay').first().click();
  await expect(pageJump).toHaveAttribute('data-page-count', '1 / 4');
  await button(page, 'Find text in PDF').click();
  await page.getByLabel('Find PDF text').fill('核对完成');
  await button(page, 'Search').click();
  await expect(page.getByText('1 matching page', { exact: true })).toBeVisible();
  await button(page, 'Fill form').click();
  const fields = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  await expect(fields.getByLabel('Applicant', { exact: true })).toHaveValue('Initial draft');
  expect(requests).toEqual([]);
});

test('makes a summary-only copy from the narrow viewport and keeps the original review references', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const bytes = await reviewHandoffPdf({ extra: 10 });
  await open(page, bytes);
  const dialog = await shareReview(page);
  const currentPage = dialog.getByRole('checkbox', { name: 'Current page only', exact: true });
  await currentPage.check();
  await expect(dialog.getByRole('checkbox', { name: 'Pencil line', exact: true })).toHaveCount(0);
  await currentPage.uncheck();
  await button(dialog, 'Next marks page').click();
  await expect(dialog.getByRole('checkbox', { name: 'Handwritten signature', exact: true })).toBeVisible();
  const search = dialog.getByRole('searchbox', { name: 'Find marks', exact: true });
  await search.fill('Proof mark 10');
  await expect(dialog.getByRole('checkbox', { name: 'Proof mark 10', exact: true })).toBeVisible();
  await search.fill('  PROOF   mark　１０  ');
  await expect(dialog.getByRole('checkbox', { name: 'Proof mark 10', exact: true })).toBeVisible();
  await button(dialog, 'Clear selection').click();
  await dialog.getByRole('checkbox', { name: 'Include all readable discussions', exact: true }).check();
  await button(dialog, 'Prepare review copy').click();
  await expect(dialog.getByText('Fixed marks (0) · Summary pages (1)', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Review summary page 1', exact: true })).toBeVisible();
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  if (evidence) await page.screenshot({ path: join(evidence, 'review-copy-narrow.png'), animations: 'disabled' });
  const pdf = await load(await download(page, dialog));
  const source = await load(bytes);
  for (let index = 0; index < 3; index += 1) {
    expect(pdf.getPage(index).node.Annots()?.asArray()).toEqual(source.getPage(index).node.Annots()?.asArray());
  }
  expect(annotations(pdf.getPage(3))).toHaveLength(2);
});

test('includes a newly written editor note and can fix screen-only ink without a saved appearance', async ({ page }) => {
  await open(page, await reviewHandoffPdf());
  await button(page, 'Edit PDF').click();
  await (await editorPdfTool(page, 'Review')).click();
  const review = page.getByRole('region', { name: 'PDF review', exact: true });
  await button(review, 'Add sticky note').click();
  await page.locator('.edit-sheet').click({ position: { x: 185, y: 90 } });
  await review.getByLabel('Note text').fill('Confirm newest review note 619');
  await button(review, 'Save note').click();
  await expect(review.getByRole('region', { name: 'Selected comment' })).toContainText('Confirm newest review note 619');
  await button(review, 'Create review copy').click();
  const dialog = dialogOf(page);
  await button(dialog, 'Clear selection').click();
  await dialog.getByRole('checkbox', { name: 'Pencil line', exact: true }).check();
  await expect(dialog.getByText('Selected screen-only marks will also appear when the copy is printed.')).toBeVisible();
  await dialog.getByRole('checkbox', { name: 'Include all readable discussions', exact: true }).check();
  await button(dialog, 'Prepare review copy').click();
  await expect(dialog.getByText('Fixed marks (1) · Summary pages (1)', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Review copy page 2', exact: true })).toBeVisible();
  const output = await download(page, dialog);
  if (evidence) await writeFile(join(evidence, 'working-review-output.pdf'), output);
  const pdf = await load(output);
  expect(annotations(pdf.getPage(1)).some((item) => item.lookup(name('Subtype')) === name('Ink'))).toBe(false);
  await open(page, output);
  await button(page, 'Find').click();
  await page.getByLabel('Find PDF text').fill('Confirm newest review note 619');
  await button(page, 'Search').click();
  await expect(page.getByText('1 matching page', { exact: true })).toBeVisible();
});

test('keeps a signed PDF in its original form when opening review delivery', async ({ page }) => {
  const fixture = await load(await reviewHandoffPdf());
  const { context } = fixture;
  const signature = context.register(context.obj({ Type: 'Sig', ByteRange: [0, 8, 50, 10] }));
  fixture.catalog.set(name('Perms'), context.obj({ DocMDP: signature }));
  await open(page, await fixture.save({ updateFieldAppearances: false }));
  const dialog = await shareReview(page);
  await expect(dialog.getByRole('status')).toContainText('Keep the original PDF to preserve its digital signature.');
  await expect(button(dialog, 'Prepare review copy')).toHaveCount(0);
  await expect.poll(() => hasWorker(page)).toBe(true);
  await button(dialog, 'Close').click();
  await expect.poll(() => hasWorker(page)).toBe(false);
});
