import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { hybridLink, hybridPdf } from '../pdf-hybrid-fixture.mjs';
import { noteRevisionSource } from '../pdf-note-revision-fixture.mjs';
import { editorPdfTool } from './pdf-reader-tool.js';

const historyTitle = 'Download with previous revisions';
const firstNote = 'First reviewed sticky note';
const secondNote = 'Second review Café 复核 😀';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const name = PDFName.of;

async function openReview(page, bytes) {
  page.setDefaultTimeout(15_000);
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'note-history.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
  await button(page, 'Edit PDF').click();
  const sheet = page.locator('.edit-sheet');
  await expect(sheet.locator('img')).toBeVisible();
  await (await editorPdfTool(page, 'Review')).click();
  await button(page, 'Page 2').click();
  await expect(sheet.getByAltText('Preview of page 2')).toBeVisible();
  return page.getByRole('region', { name: 'PDF review', exact: true });
}

async function postNote(page, review, contents, position = { x: 168, y: 100 }) {
  await button(review, 'Add sticky note').click();
  await page.locator('.edit-sheet').click({ position });
  await review.getByLabel('Note text').fill(contents);
  await button(review, 'Save note').click();
  await expect(review.getByRole('region', { name: 'Selected comment' })).toContainText(contents);
}

async function download(page, control, expectedName) {
  const [event] = await Promise.all([page.waitForEvent('download'), control.click()]);
  expect(event.suggestedFilename()).toBe(expectedName);
  return readFile(await event.path());
}

async function expectNotes(bytes, expected, hasHybridLink) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(pdf.getPages().map(({ node }) => node.Rotate()?.asNumber() ?? 0)).toEqual([90, 0]);
  expect(pdf.getForm().getTextField('Project name').getText()).toBe('Old value');
  const annotations = pdf.getPage(1).node.Annots()?.asArray() ?? [];
  const notes = annotations.map((ref) => pdf.context.lookup(ref, PDFDict))
    .filter((annot) => annot.get(name('Subtype')) === name('Text'));
  expect(notes.map((note) => note.get(name('Contents')).decodeText())).toEqual(expected);
  if (hasHybridLink) {
    const links = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref, PDFDict));
    expect(links.find((annot) => annot.get(name('Subtype')) === name('Link')).lookup(name('A'), PDFDict)
      .get(name('URI')).decodeText()).toBe(hybridLink);
  }
}

for (const kind of ['classic', 'stream', 'hybrid']) {
  test('downloads a verified sticky-note revision from a ' + kind + ' PDF', async ({ page }, proof) => {
    test.setTimeout(60_000);
    const hybrid = kind === 'hybrid';
    const source = hybrid ? await hybridPdf({ free: true, rotation: 90 }) : Buffer.from(await noteRevisionSource({ stream: kind === 'stream' }));
    const review = await openReview(page, source);
    const history = button(review, historyTitle);
    await expect(history).toHaveCount(0);
    await postNote(page, review, firstNote);
    await expect(history).toBeEnabled();
    await expect(review.getByText('This copy includes content from earlier PDF revisions.', { exact: true })).toBeVisible();
    await button(page, 'Undo PDF edit').click();
    await expect(history).toHaveCount(0);
    await expect(review.getByText(firstNote, { exact: true })).toHaveCount(0);
    await button(page, 'Redo PDF edit').click();
    await expect(history).toBeEnabled();

    const first = await download(page, history, 'note-history.revisions.pdf');
    expect(first.subarray(0, source.length)).toEqual(source);
    await expectNotes(first, [firstNote], hybrid);
    const ordinary = await download(page, button(page, 'Download PDF'), 'note-history.edited.pdf');
    expect(ordinary.subarray(0, source.length)).not.toEqual(source);
    await expectNotes(ordinary, [firstNote], hybrid);

    await postNote(page, review, 'A different current edit', { x: 232, y: 142 });
    await expect(history).toHaveCount(0);
    const next = await page.context().newPage();
    try {
      const reopened = await openReview(next, first);
      const nextHistory = button(reopened, historyTitle);
      await expect(nextHistory).toHaveCount(0);
      await postNote(next, reopened, secondNote, { x: 232, y: 142 });
      const second = await download(next, nextHistory, 'note-history.revisions.pdf');
      expect(second.subarray(0, first.length)).toEqual(first);
      await expectNotes(second, [firstNote, secondNote], hybrid);
      if (process.env.STRATA_SAVE_EVIDENCE) {
        await writeFile(proof.outputPath('source.pdf'), source);
        await writeFile(proof.outputPath('first-note.pdf'), first);
        await writeFile(proof.outputPath('second-note.pdf'), second);
        await writeFile(proof.outputPath('ordinary-note.pdf'), ordinary);
      }

      const comments = reopened.getByRole('group', { name: 'Comment list' });
      await comments.getByRole('button', { name: new RegExp(firstNote, 'u') }).click();
      const selected = reopened.getByRole('region', { name: 'Selected comment' });
      await button(selected, 'Edit comment').click();
      const text = selected.getByRole('textbox');
      await expect(text).toHaveValue(firstNote);
      await text.fill('Changed text of the original note');
      await button(selected, 'Save comment').click();
      await expect(comments.getByText('Changed text of the original note', { exact: true })).toBeVisible();
      await expect(nextHistory).toHaveCount(0);
    } finally { await next.close(); }
  });
}

test('keeps an ordinary sticky-note copy available when the prior PDF has redaction marks', async ({ page }) => {
  const source = await noteRevisionSource({ marked: true });
  const review = await openReview(page, source);
  await postNote(page, review, firstNote);
  const delivered = [];
  page.on('download', (event) => delivered.push(event.suggestedFilename()));
  let resumeVerification;
  const verificationGate = new Promise((resolve) => { resumeVerification = resolve; });
  await page.route('**/*revision-copy.worker*', async (route) => {
    await verificationGate;
    await route.continue();
  });
  const progress = page.getByRole('progressbar', { name: 'Verifying the PDF revision…' });
  try {
    await button(review, historyTitle).click();
    await expect(progress).toBeVisible();
    await expect(progress).not.toHaveAttribute('value');
    await expect(progress).not.toHaveAttribute('aria-valuetext');
    await expect(review).not.toContainText(/Estimating remaining time|Time remaining unavailable/u);
    const languagePicker = page.locator('.language-picker');
    await languagePicker.locator('summary').click();
    await languagePicker.getByRole('link', { name: '简体中文', exact: true }).click();
    await expect(page.getByRole('progressbar', { name: '正在核对 PDF 修订版…' })).toBeVisible();
    await languagePicker.locator('summary').click();
    await languagePicker.getByRole('link', { name: 'English', exact: true }).click();
    await expect(progress).toBeVisible();
  } finally { resumeVerification(); }
  await expect(page.getByText('Could not verify the revision copy. Your edits are still open.', { exact: true })).toBeVisible();
  await expect(progress).toHaveCount(0);
  expect(delivered).toEqual([]);
  await expect(review.getByRole('region', { name: 'Selected comment' })).toContainText(firstNote);
  const ordinary = await download(page, button(page, 'Download PDF'), 'note-history.edited.pdf');
  await expectNotes(ordinary, [firstNote]);
  expect(delivered).toEqual(['note-history.edited.pdf']);
});
