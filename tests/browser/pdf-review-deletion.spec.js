import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { reviewDeletionNames, reviewDeletionPdf } from '../pdf-review-deletion-fixture.mjs';
import { editorPdfTool, unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (parent, name) => parent.getByRole('button', { name, exact: true });
const key = PDFName.of;
const title = reviewDeletionNames;

async function open(page, bytes, filename) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: filename, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await button(page, 'Edit PDF').click();
  await expect(page.locator('.edit-sheet').locator('img')).toBeVisible({ timeout: 15_000 });
}

async function openThread(page) {
  const review = page.getByRole('region', { name: 'PDF review', exact: true });
  if (!await review.isVisible()) await (await editorPdfTool(page, 'Review')).click();
  await review.getByRole('group', { name: 'Comment list' }).getByRole('button', { name: /Check layout before approval/u }).click();
  return review.getByRole('region', { name: 'Selected comment', exact: true });
}

const reply = (thread, contents) => thread.locator('summary').filter({ hasText: contents }).locator('..');

async function download(page, path) {
  const event = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  const file = await event;
  await file.saveAs(path);
  return readFile(path);
}

test('keeps a protected reply branch and reverses one writable sibling deletion', async ({ page, baseURL }, proof) => {
  test.setTimeout(65_000);
  const source = await reviewDeletionPdf('state');
  const requests = unexpectedPdfRequests(page, baseURL);
  const explanation = 'A linked annotation is locked or read-only.';
  await writeFile(proof.outputPath('source.pdf'), source);
  await open(page, source, 'Review branches.pdf');
  let thread = await openThread(page);
  await expect(button(thread, 'Delete thread')).toBeDisabled();
  await expect(button(thread, 'Edit comment')).toBeEnabled();
  await expect(thread.getByText(explanation, { exact: true })).toBeVisible();
  await reply(thread, title.reply).locator('summary').click();
  await expect(button(reply(thread, title.reply), 'Delete reply')).toBeDisabled();
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();

  await (await editorPdfTool(page, 'Remove watermarks and clean up')).click();
  await button(page.locator('.edit-sheet'), title.root).press('Enter');
  await expect(button(page, 'Remove this mark')).toBeDisabled();
  await expect(page.getByText(explanation, { exact: true })).toBeVisible();
  expect(await download(page, proof.outputPath('refused.pdf'))).toEqual(Buffer.from(source));

  thread = await openThread(page);
  const sibling = reply(thread, title.sibling);
  await sibling.locator('summary').click();
  await expect(button(sibling, 'Delete reply')).toBeEnabled();
  await button(sibling, 'Delete reply').click();
  await expect(sibling).toHaveCount(0);
  await expect(reply(thread, title.reply)).toBeVisible();
  await button(page, 'Undo PDF edit').click();
  thread = await openThread(page);
  await expect(reply(thread, title.sibling)).toBeVisible();
  const undone = await download(page, proof.outputPath('undo.pdf'));
  expect(undone).toEqual(Buffer.from(source));

  await button(page, 'Redo PDF edit').click();
  thread = await openThread(page);
  await expect(reply(thread, title.sibling)).toHaveCount(0);
  const saved = await download(page, proof.outputPath('saved.pdf'));
  const pdf = await PDFDocument.load(saved, { updateMetadata: false, throwOnInvalidObject: true });
  const first = pdf.getPage(0);
  const marks = new Map(first.node.Annots().asArray().map((ref) => {
    const annot = pdf.context.lookup(ref);
    return [annot.lookup(key('NM'))?.decodeText(), { ref, annot }];
  }));
  const state = marks.get('review-delete-state').annot;
  expect(state.get(key('IRT'))).toEqual(marks.get('review-delete-reply').ref);
  expect(state.lookup(key('F')).asNumber() & 64).toBe(64);
  expect(marks.has('review-delete-sibling')).toBe(false);
  expect(pdf.getForm().getTextField('Applicant').getText()).toBe('Initial draft');
  await open(page, saved, 'Reopened review branches.pdf');
  thread = await openThread(page);
  await expect(button(thread, 'Delete thread')).toBeDisabled();
  await expect(reply(thread, title.reply)).toBeVisible();
  await expect(reply(thread, title.sibling)).toHaveCount(0);
  expect(requests).toEqual([]);
});
