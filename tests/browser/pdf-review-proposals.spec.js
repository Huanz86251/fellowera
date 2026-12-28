import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { reviewProposalPdf, reviewQuote } from '../pdf-review-proposal-fixture.mjs';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const review = (page) => page.getByRole('region', { name: 'PDF review', exact: true });
const thread = (page) => review(page).getByRole('region', { name: 'Selected comment', exact: true });
const preview = (page) => page.getByRole('dialog', { name: 'Preview suggested replacement', exact: true });
const lists = (page) => review(page).getByRole('group', { name: 'Comment list', exact: true });

async function open(page, bytes, action = 'Edit PDF') {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Amounts under review.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await button(page, action).click();
  await expect(page.locator('.edit-sheet img')).toBeVisible({ timeout: 16_000 });
}

async function chooseTool(page, name) {
  const action = button(page, name);
  if (!await action.isVisible()) await button(page, 'Editing tools').click();
  await action.click();
}

async function startSuggestion(page, pageNumber, occurrence) {
  const panel = review(page);
  if (pageNumber > 1) {
    const rail = page.getByRole('complementary', { name: 'Edit page navigation' });
    if (!await rail.isVisible()) await button(page, 'Open page list').click();
    await button(rail, 'Page ' + pageNumber).click();
  }
  await button(panel, 'Mark text').click();
  await button(panel, 'Find text on this page').click();
  await panel.getByRole('textbox', { name: 'Text to find' }).fill(reviewQuote);
  await button(panel, 'Find').click();
  await button(panel, 'Page ' + pageNumber + ' · ' + reviewQuote).nth(occurrence).click();
  await button(panel, 'Suggest a replacement').click();
}

async function mark(page, pageNumber, occurrence, suggested) {
  await startSuggestion(page, pageNumber, occurrence);
  const panel = review(page);
  await panel.getByRole('textbox', { name: 'Suggested text' }).fill(suggested);
  await button(panel, 'Post suggestion').click();
  await expect(thread(page).getByText(suggested, { exact: true })).toBeVisible();
}

async function save(page, action, path) {
  const pending = page.waitForEvent('download');
  await action.click();
  const file = await pending;
  await file.saveAs(path);
  return readFile(path);
}

function pageAnnotations(pdf, pageIndex, subtype) {
  const property = PDFName.of;
  return pdf.getPage(pageIndex).node.Annots().asArray().map((ref) => ({ ref, dict: pdf.context.lookup(ref) }))
    .filter(({ dict }) => dict.lookup(property('Subtype')) === property(subtype));
}

async function paste(page, field, text) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await field.focus();
  await field.press('Control+a');
  await field.press('Control+v');
  await expect(field).toHaveValue(text);
}

test('keeps the complete pasted note, reply and comment edit in the PDF thread', async ({ page }, evidence) => {
  test.setTimeout(60_000);
  await open(page, await reviewProposalPdf());
  await chooseTool(page, 'Review');
  const panel = review(page);
  const selected = thread(page);
  await button(panel, 'Add sticky note').click();
  await page.locator('.edit-sheet').click({ position: { x: 112, y: 162 } });
  const field = panel.getByRole('textbox', { name: 'Note text' });
  await field.fill('  \n ');
  await expect(button(panel, 'Save note')).toBeDisabled();
  const prefix = ('  Bristol review\n\n' + 'Check the harbour licence. '.repeat(80)).slice(0, 1999);
  const note = prefix + 'e\u0301\nEnd of record  \n';
  await paste(page, field, note);
  await button(panel, 'Save note').click();
  await button(selected, 'Edit comment').click();
  const comment = selected.getByRole('textbox', { name: 'Comment', exact: true });
  await expect(comment).toHaveValue(note);
  const amended = note + 'Updated on review.';
  await paste(page, comment, amended);
  await button(selected, 'Save comment').click();
  await expect(lists(page).getByRole('button').filter({ hasText: 'Updated on review.' })).toHaveCount(1);
  await button(selected, 'Reply').click();
  const reply = prefix + '🧭\nApproved  \n';
  await paste(page, selected.getByRole('textbox', { name: 'Reply text' }), reply);
  await button(selected, 'Post reply').click();
  await expect(selected.locator('summary')).toContainText('Approved');
  const file = await save(page, button(page, 'Download PDF'), evidence.outputPath('discussion.pdf'));
  const pdf = await PDFDocument.load(file);
  const notes = pageAnnotations(pdf, 0, 'Text');
  expect(notes).toHaveLength(2);
  const [root, response] = notes;
  expect(response.dict.get(PDFName.of('IRT'))).toEqual(root.ref);
  expect(notes.map(({ dict }) => dict.lookup(PDFName.of('Contents')).decodeText().replace(/\r\n?/gu, '\n'))).toEqual([amended, reply]);
});

test('keeps oversized suggested wording visible until it can be posted in full', async ({ page }) => {
  await open(page, await reviewProposalPdf());
  await chooseTool(page, 'Review');
  await startSuggestion(page, 1, 0);
  const panel = review(page);
  const field = panel.getByRole('textbox', { name: 'Suggested text' });
  const post = button(panel, 'Post suggestion');
  for (const text of ['A'.repeat(1199) + '🧭', 'One\n'.repeat(8) + 'Nine']) {
    await paste(page, field, text);
    await expect(field).toHaveAccessibleDescription('Choose fewer lines or enter less text for one edit.');
    await expect(post).toBeDisabled();
    await expect(button(page, 'Undo PDF edit')).toBeDisabled();
  }
  await field.fill('Review amount 400');
  await expect(field).toHaveAccessibleDescription('');
  await post.click();
  await expect(thread(page).getByText('Review amount 400', { exact: true })).toBeVisible();
});

test('posts a proposal for the second identical phrase, applies a real preview and retains the discussion', async ({ page }, evidence) => {
  test.setTimeout(60_000);
  const source = await reviewProposalPdf();
  const outside = [];
  const origin = new URL(test.info().project.use.baseURL).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:/.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await writeFile(evidence.outputPath('source.pdf'), source);
  await open(page, source, 'Fill form');
  await page.getByRole('textbox', { name: 'Record code', exact: true }).fill('00035');
  await chooseTool(page, 'Review');
  await mark(page, 1, 1, 'Review amount 360');
  await expect(page.getByText('Form entries pending', { exact: true })).toBeVisible();
  await button(thread(page), 'Reply').click();
  await thread(page).getByRole('textbox', { name: 'Reply text' }).fill('Adjusted against the signed invoice.');
  await button(thread(page), 'Post reply').click();
  const reply = thread(page).locator('summary').filter({ hasText: 'Adjusted against the signed invoice.' });
  await expect(reply).toBeVisible();
  await expect(thread(page).getByRole('textbox', { name: 'Reply text' })).toHaveCount(0);
  await chooseTool(page, 'Forms');
  await page.getByRole('textbox', { name: 'Record code', exact: true }).fill('00036');
  await chooseTool(page, 'Review');
  await lists(page).getByRole('button', { name: /Review amount 360/u }).click();
  await button(thread(page), 'Preview and apply').click();
  const dialog = preview(page);
  await expect(dialog.getByRole('img', { name: 'Edited page 1', exact: true })).toBeVisible({ timeout: 16_000 });
  await page.screenshot({ path: evidence.outputPath('comparison.png'), animations: 'disabled' });
  await button(dialog, 'Back to editing').click();
  await expect(reply).toBeVisible();
  await expect(page.getByText('Form entries pending', { exact: true })).toBeVisible();
  await button(thread(page), 'Preview and apply').click();
  await button(dialog, 'Apply suggestion').click({ timeout: 16_000 });
  await expect(thread(page).getByText('Accepted', { exact: true })).toBeVisible();
  await expect(reply).toBeVisible();
  await expect(page.getByText('Form entries pending', { exact: true })).toBeVisible();
  await button(page, 'Undo PDF edit').click();
  await lists(page).getByRole('button', { name: /Review amount 360/u }).click();
  await expect(button(thread(page), 'Preview and apply')).toBeVisible();
  await button(page, 'Redo PDF edit').click();
  await lists(page).getByRole('button', { name: /Review amount 360/u }).click();
  await expect(thread(page).getByText('Accepted', { exact: true })).toBeVisible();
  await expect(button(thread(page), 'Preview and apply')).toHaveCount(0);
  const output = await save(page, button(page, 'Download PDF'), evidence.outputPath('accepted.pdf'));
  const pdf = await PDFDocument.load(output, { updateMetadata: false });
  expect(pdf.getForm().getTextField('Record code').getText()).toBe('00036');
  const [caret] = pageAnnotations(pdf, 0, 'Caret');
  const [strike] = pageAnnotations(pdf, 0, 'StrikeOut');
  const notes = pageAnnotations(pdf, 0, 'Text');
  const value = (dict, name) => dict.lookup(PDFName.of(name));
  expect(value(strike.dict, 'RT')).toBe(PDFName.of('Group'));
  expect(strike.dict.get(PDFName.of('IRT'))).toEqual(caret.ref);
  expect(value(strike.dict, 'QuadPoints').asArray()[1].asNumber()).toBeLessThan(330);
  expect(value(strike.dict, 'Contents').decodeText()).toBe(reviewQuote);
  expect(value(caret.dict, 'Contents').decodeText()).toBe('Review amount 360');
  expect([caret, strike].map(({ dict }) => value(dict, 'F').asNumber() & 36)).toEqual([32, 32]);
  expect(notes.every(({ dict }) => dict.get(PDFName.of('IRT')) === caret.ref)).toBe(true);
  expect(notes.some(({ dict }) => value(dict, 'State')?.decodeText?.().toLowerCase() === 'accepted')).toBe(true);
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Reviewed amounts.pdf', mimeType: 'application/pdf', buffer: output });
  await button(page, 'Reading').click();
  await expect(page.getByRole('article')).toContainText('Review amount 420');
  await expect(page.getByRole('article')).toContainText('Review amount 360');
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(outside).toEqual([]);
});

test('saves and reopens a rotated Chinese suggestion and declines it with one undo', async ({ page }, evidence) => {
  test.setTimeout(60_000);
  const source = await reviewProposalPdf();
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, source);
  await chooseTool(page, 'Review');
  await mark(page, 2, 0, '审阅金额 360');
  const pending = await save(page, button(page, 'Download PDF'), evidence.outputPath('rotated-pending.pdf'));
  await open(page, pending);
  await chooseTool(page, 'Review');
  await lists(page).getByRole('button', { name: /审阅金额 360/u }).click();
  await button(thread(page), 'Decline suggestion').click();
  await expect(thread(page).getByText('Declined', { exact: true })).toBeVisible();
  await save(page, button(page, 'Download PDF'), evidence.outputPath('rotated-declined.pdf'));
  await button(page, 'Undo PDF edit').click();
  await lists(page).getByRole('button', { name: /审阅金额 360/u }).click();
  await button(thread(page), 'Preview and apply').click();
  const dialog = preview(page);
  await expect(dialog.getByRole('img', { name: 'Edited page 2', exact: true })).toBeVisible({ timeout: 16_000 });
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: evidence.outputPath('rotated-comparison.png'), animations: 'disabled' });
  await button(dialog, 'Apply suggestion').click();
  await expect(thread(page).getByText('Accepted', { exact: true })).toBeVisible();
  const output = await save(page, button(page, 'Download PDF'), evidence.outputPath('rotated-accepted.pdf'));
  const [before, after] = await Promise.all([PDFDocument.load(source), PDFDocument.load(output)]);
  expect(after.getPage(1).getRotation().angle).toBe(270);
  expect(after.getPage(1).getCropBox()).toEqual(before.getPage(1).getCropBox());
});

test('exchanges an anchored suggestion in XFDF and refuses an outdated or clipped selection', async ({ page }, evidence) => {
  test.setTimeout(70_000);
  const source = await reviewProposalPdf();
  await open(page, source);
  await chooseTool(page, 'Review');
  await mark(page, 1, 1, 'Review amount 360');
  const exchange = page.getByRole('dialog', { name: 'Import or export comments', exact: true });
  await button(review(page), 'Import or export comments').click();
  await button(exchange, 'Export').click();
  const xfdf = await save(page, button(exchange, 'Download XFDF'), evidence.outputPath('suggestion.xfdf'));
  expect(xfdf.toString()).toContain('IT="StrikeOutTextEdit"');
  expect(xfdf.toString()).toContain('replytype="Group"');
  await open(page, source);
  await chooseTool(page, 'Review');
  await button(review(page), 'Import or export comments').click();
  await exchange.locator('input[type=file]').setInputFiles({
    name: 'Portable suggestion.xfdf', mimeType: 'application/vnd.adobe.xfdf', buffer: xfdf,
  });
  await expect(exchange.getByText('2 selected', { exact: true })).toBeVisible();
  const mismatch = exchange.getByRole('checkbox', { name: /The PDF identifiers differ/u });
  if (await mismatch.isVisible()) await mismatch.check();
  await button(exchange, 'Apply selected comments').click();
  await expect(exchange).toBeHidden();
  await lists(page).getByRole('button', { name: /Review amount 360/u }).click();
  await expect(button(thread(page), 'Preview and apply')).toBeEnabled();

  await chooseTool(page, 'Edit text');
  const replace = page.getByRole('region', { name: 'Replace text on the page', exact: true });
  await replace.getByLabel('Find original text').fill(reviewQuote);
  await button(replace, 'Find').click();
  await button(replace, 'Page 1 · ' + reviewQuote).nth(1).click();
  await replace.getByRole('textbox', { name: 'Replacement text', exact: true }).fill('Review amount 430');
  await button(replace, 'Replace this match').click();
  await button(page.getByRole('dialog', { name: 'Preview changes to original text' }), 'Confirm replacement').click({ timeout: 16_000 });
  await chooseTool(page, 'Review');
  await lists(page).getByRole('button', { name: /Review amount 360/u }).click();
  await button(thread(page), 'Preview and apply').click();
  await expect(review(page).getByRole('alert')).toContainText('The suggested text or its position has changed.');
  await expect(preview(page)).toHaveCount(0);

  await open(page, await reviewProposalPdf({ croppedText: true }));
  await chooseTool(page, 'Review');
  await button(page.getByRole('complementary', { name: 'Edit page navigation' }), 'Page 2').click();
  await button(review(page), 'Mark text').click();
  await button(review(page), 'Find text on this page').click();
  await review(page).getByRole('textbox', { name: 'Text to find' }).fill(reviewQuote);
  await button(review(page), 'Find').click();
  await button(review(page), 'Page 2 · ' + reviewQuote).click();
  await expect(button(review(page), 'Suggest a replacement')).toBeDisabled();
  await expect(review(page).getByText('Choose up to eight fully visible horizontal lines in one paragraph.')).toBeVisible();
});

async function repeatedComments() {
  const pdf = await PDFDocument.create();
  for (const index of [1, 2]) {
    const page = pdf.addPage([480, 620]);
    page.drawText('Harbour schedule ' + index, { x: 64, y: 525 });
    const item = pdf.context.obj({
      Type: 'Annot', Subtype: 'Text', Rect: [120 + index * 20, 400, 140 + index * 20, 420], F: 4,
      NM: PDFHexString.fromText('harbour-' + index), Contents: PDFHexString.fromText('Check the renewal date.'),
    });
    page.node.addAnnot(pdf.context.register(item));
  }
  return pdf.save();
}

test('returns to the correct comment and unsent reply after changing pages and tools', async ({ page }, evidence) => {
  test.setTimeout(75_000);
  const input = Buffer.from(await repeatedComments());
  const downloads = [];
  page.on('download', (file) => downloads.push(file));
  await open(page, input);
  await chooseTool(page, 'Review');
  const selected = thread(page);
  const comments = lists(page).getByRole('button');
  const reply = selected.getByRole('textbox', { name: 'Reply text' });
  const comment = selected.getByRole('textbox', { name: 'Comment', exact: true });
  const wording = 'Check the April licence instead.';
  const response = '  The new date is 11 April.\nConfirmed by Bristol.  ';
  await comments.nth(1).click();
  await button(selected, 'Edit comment').click();
  await comment.fill(wording);
  await button(selected, 'Reply').click();
  await paste(page, reply, response);
  await comments.first().click();
  await button(selected, 'Reply').click();
  await expect(reply).toHaveValue('');
  await expect(selected.getByText('Check the renewal date.', { exact: true })).toBeVisible();
  await comments.nth(1).click();
  await expect(reply).toHaveValue(response);
  await expect(comment).toHaveValue(wording);
  await button(page, 'Select').click();
  await page.keyboard.press('Control+s');
  const dialog = page.getByRole('dialog', { name: 'Review · Unsaved changes' });
  await expect(dialog.getByRole('textbox', { name: 'Comment', exact: true })).toHaveValue(wording);
  await expect(dialog.getByRole('textbox', { name: 'Reply text' })).toHaveValue(response);
  expect(downloads).toHaveLength(0);
  const skipped = await save(page, button(dialog, 'Download without these changes'), evidence.outputPath('skipped.pdf'));
  expect(skipped).toEqual(input);
  await button(page, 'Download PDF').click();
  await button(dialog, 'Keep editing · Page 2 · Comment').click();
  await expect(comment).toBeFocused();
  await button(selected, 'Save comment').click();
  await expect(comments.nth(1)).toContainText(wording);
  await button(page, 'Download PDF').click();
  await expect(dialog.getByRole('textbox')).toHaveCount(1);
  await button(dialog, 'Keep editing').click();
  await expect(reply).toBeFocused();
  await expect(reply).toHaveValue(response);
  await button(selected, 'Post reply').click();
  await expect(selected.locator('summary')).toContainText('Confirmed by Bristol.');
  const saved = await PDFDocument.load(await save(page, button(page, 'Download PDF'), evidence.outputPath('posted.pdf')));
  const notes = (index) => pageAnnotations(saved, index, 'Text');
  const text = ({ dict }) => dict.lookup(PDFName.of('Contents')).decodeText().replace(/\r\n?/gu, '\n');
  expect(notes(0).map(text)).toEqual(['Check the renewal date.']);
  expect(notes(1).map(text)).toEqual([wording, response]);
  expect(notes(1)[1].dict.get(PDFName.of('IRT'))).toEqual(notes(1)[0].ref);
  expect(downloads).toHaveLength(2);
});

test('keeps edits to a posted reply through review copy and cancels new drafts explicitly', async ({ page }) => {
  test.setTimeout(70_000);
  await open(page, await repeatedComments());
  await chooseTool(page, 'Review');
  await lists(page).getByRole('button').first().click();
  const selected = thread(page);
  const response = selected.getByRole('textbox', { name: 'Reply text' });
  await button(selected, 'Reply').click();
  await response.fill('Recheck on Tuesday.');
  await button(selected, 'Post reply').click();
  const summary = selected.locator('summary');
  await summary.click();
  const edit = selected.locator('details').getByRole('textbox', { name: 'Comment' });
  await edit.fill('Recheck on Monday.');
  await button(review(page), 'Create review copy').click();
  const guard = page.getByRole('dialog', { name: 'Review · Unsaved changes' });
  await expect(guard).toHaveAccessibleDescription('Create review copy');
  await expect(guard.getByRole('textbox')).toHaveValue('Recheck on Monday.');
  await page.keyboard.press('Escape');
  await button(page, 'Select').click();
  await button(page, 'Back to reading').click();
  const leave = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await expect(leave.getByRole('textbox')).toHaveValue('Recheck on Monday.');
  await button(leave, 'Keep editing').click();
  await expect(edit).toBeFocused();
  await button(selected.locator('details'), 'Save comment').click();
  await expect(summary).toContainText('Recheck on Monday.');
  await button(selected, 'Reply').click();
  await response.fill('Not for delivery');
  await button(selected, 'Cancel reply').click();
  await button(selected, 'Reply').click();
  await expect(response).toHaveValue('');
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  const saved = await PDFDocument.load(await readFile(await file.path()));
  expect(pageAnnotations(saved, 0, 'Text').map(({ dict }) => dict.lookup(PDFName.of('Contents')).decodeText()))
    .toEqual(['Check the renewal date.', 'Recheck on Monday.']);
});
