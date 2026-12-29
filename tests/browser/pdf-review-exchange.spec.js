import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { continuedReview, externalXfdf, reorderedReviewPlacementPdf, reviewExchangePdf,
  reviewInteriorColorPdf, reviewPlacementComment, reviewPlacementId, reviewPlacementPdf } from '../pdf-review-exchange-fixture.mjs';
import { editorPdfTool } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const exchange = (page) => page.getByRole('dialog', { name: 'Import or export comments', exact: true });
const editor = (page) => page.getByRole('region', { name: 'PDF editor', exact: true });
const name = PDFName.of;

async function open(page, bytes, filename) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: filename, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
}

async function openExchange(scope, page) {
  await button(scope, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  const query = finder.getByRole('combobox');
  await query.fill('import comments');
  await query.press('Enter');
  await expect(exchange(page)).toBeVisible();
  await expect(button(exchange(page), 'Choose XFDF file')).toBeVisible();
  return exchange(page);
}

async function choose(dialog, text, filename = 'Review return.xfdf') {
  await dialog.locator('input[type=file]').setInputFiles({ name: filename, mimeType: 'application/vnd.adobe.xfdf', buffer: Buffer.from(text) });
  await expect(dialog.getByRole('heading', { name: filename })).toBeFocused();
}

async function capture(page, action, path) {
  const pending = page.waitForEvent('download');
  await action.click();
  const file = await pending;
  await file.saveAs(path);
  return readFile(path);
}

function dictionary(pdf, page, nm) {
  const array = pdf.getPage(page).node.lookup(name('Annots'), PDFArray);
  for (const ref of array?.asArray() ?? []) {
    const object = pdf.context.lookup(ref, PDFDict);
    if (object.lookup(name('NM'))?.decodeText?.() === nm) return { ref, object };
  }
  return {};
}

async function reviewPageDetails(bytes) {
  const task = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
  try {
    const pdf = await task.promise;
    const content = await (await pdf.getPage(2)).getTextContent();
    return { fingerprints: pdf.fingerprints, heading: content.items.map(({ str }) => str).join('') };
  } finally { await task.destroy(); }
}

test('reviews and applies XFDF threads with a rotated crop, native replies, preserved draft and one undo', async ({ page }, evidence) => {
  const source = await reviewExchangePdf();
  const origin = new URL(test.info().project.use.baseURL).origin;
  const outside = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:/.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
  });
  await open(page, source, 'Shift report.pdf');
  await button(page, 'Fill form').click();
  const workbench = editor(page);
  await workbench.getByLabel('Packet reference', { exact: true }).fill('S-009');
  const dialog = await openExchange(workbench, page);
  await choose(dialog, continuedReview);
  await expect(dialog.getByText('7 ready · 1 already present · 4 to review', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Already in this PDF', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Unsupported comment type', { exact: true })).toBeVisible();
  await dialog.getByRole('searchbox', { name: 'Search comments' }).fill('核对原文');
  await dialog.getByRole('button', { name: /核对原文/ }).click();
  await expect(dialog.getByRole('img', { name: 'Page 2', exact: true })).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Comment location', exact: true })).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('import-reviewed.png'), animations: 'disabled' });
  const highlight = dialog.getByRole('checkbox', { name: 'Select 核对原文', exact: true });
  await highlight.uncheck();
  await expect(dialog.getByText('5 selected')).toBeVisible();
  await highlight.check();
  await expect(dialog.getByText('7 selected')).toBeVisible();
  await button(dialog, 'Apply selected comments').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(button(workbench, 'Undo PDF edit')).toBeEnabled();
  await expect(workbench.getByLabel('Packet reference', { exact: true })).toHaveValue('S-009');
  await button(workbench, 'Undo PDF edit').click();
  await expect(button(workbench, 'Redo PDF edit')).toBeEnabled();
  await expect(workbench.getByLabel('Packet reference', { exact: true })).toHaveValue('S-009');
  await button(workbench, 'Redo PDF edit').click();
  await expect(workbench.getByLabel('Packet reference', { exact: true })).toHaveValue('S-009');
  await expect(button(workbench, 'Redo PDF edit')).toBeDisabled();
  await openExchange(workbench, page);
  await choose(dialog, continuedReview, 'Same review again.xfdf');
  await expect(dialog.getByText('0 ready · 8 already present · 4 to review', { exact: true })).toBeVisible();
  await expect(button(dialog, 'Apply selected comments')).toBeDisabled();
  await button(dialog, 'Export').click();
  await expect(dialog.getByRole('button', { name: /已有讨论/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /核对原文/ })).toBeVisible();
  const xfdf = await capture(page, button(dialog, 'Download XFDF'), evidence.outputPath('strata-review.xfdf'));
  expect(xfdf.toString()).toContain('inreplyto="original-note"');
  expect(xfdf.toString()).toContain('北区复查完成');
  expect(xfdf.toString()).toContain('核对原文');
  expect(xfdf.toString()).not.toContain('external-content');
  await button(dialog, 'Close dialog').click();
  const output = await capture(page, button(workbench, 'Download PDF'), evidence.outputPath('strata-reviewed.pdf'));
  await writeFile(evidence.outputPath('shift-report-source.pdf'), source);
  const pdf = await PDFDocument.load(output, { updateMetadata: false });
  const { ref: parent } = dictionary(pdf, 1, 'original-note');
  const { object: reply } = dictionary(pdf, 1, 'added-reply');
  expect(reply.get(name('IRT'))).toEqual(parent);
  expect(reply.lookup(name('T')).decodeText()).toBe('陈雨');
  expect(reply.lookup(name('Contents')).decodeText()).toBe('北区复查完成');
  const state = dictionary(pdf, 1, 'added-state').object;
  expect(state.lookup(name('State')).decodeText().toLowerCase()).toBe('completed');
  expect(state.get(name('IRT'))).toEqual(parent);
  const { ref: mark, object: highlightObject } = dictionary(pdf, 1, 'added-mark');
  expect(highlightObject.lookup(name('QuadPoints'), PDFArray).size()).toBe(8);
  expect(dictionary(pdf, 1, 'mark-reply').object.get(name('IRT'))).toEqual(mark);
  expect(pdf.getPage(1).getRotation().angle).toBe(90);
  expect(pdf.getForm().getTextField('Packet reference').getText()).toBe('S-009');
  await button(workbench, 'Back to reading').click();
  await button(page, 'Close file').click();
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
  await expect(workbench).toHaveCount(0);
  await expect(discard).toBeVisible();
  await button(discard, 'Discard changes').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(outside).toEqual([]);
});

test('blocks a mismatched comment file until its placement is confirmed at 390 pixels', async ({ browser, baseURL }, evidence) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      let stoppedFirstRead = false;
      window.Worker = class extends NativeWorker {
        constructor(url, options) {
          super(url, options);
          const filename = new URL(url, location.href).pathname;
          this.hold = /\/review-data\.worker(?:-[\w-]+)?\.js$/u.test(filename) && !stoppedFirstRead;
          if (this.hold) stoppedFirstRead = true;
        }
        postMessage(...args) { if (!this.hold) super.postMessage(...args); }
      };
    });
    await open(page, await reviewExchangePdf(), 'Shift report.pdf');
    const dialog = await openExchange(page, page);
    await button(dialog, 'Paste XFDF').tap();
    const textbox = dialog.getByRole('textbox', { name: 'XFDF text', exact: true });
    await expect(textbox).toBeFocused();
    const note = '<text page="1" rect="140,200,160,220" name="on-touch"><contents>Touch review</contents></text>';
    const text = externalXfdf(note, 'bcaad199766132b2184acd11a17be5cd');
    await textbox.fill(text);
    await button(dialog, 'Review comments file').tap();
    const workerIsPresent = () => page.workers().some((worker) => /\/review-data\.worker(?:-[\w-]+)?\.js$/u.test(new URL(worker.url()).pathname));
    await expect.poll(workerIsPresent).toBe(true);
    await button(dialog, 'Stop reading').tap();
    await expect.poll(workerIsPresent).toBe(false);
    await expect(textbox).toHaveValue(text);
    await button(dialog, 'Review comments file').tap();
    const confirmed = dialog.getByRole('checkbox', { name: /The PDF identifiers differ/ });
    await expect(confirmed).toBeVisible();
    await expect(button(dialog, 'Apply selected comments')).toBeDisabled();
    await expect(dialog.getByRole('img', { name: 'Comment location', exact: true })).toBeVisible();
    await expect.poll(() => dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThan(2);
    await confirmed.check();
    await page.screenshot({ path: evidence.outputPath('touch-reviewed.png'), animations: 'disabled' });
    await button(dialog, 'Apply selected comments').tap();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    const output = await capture(page, button(editor(page), 'Download PDF'), evidence.outputPath('strata-touch.pdf'));
    expect(dictionary(await PDFDocument.load(output), 1, 'on-touch').object.lookup(name('Contents')).decodeText()).toBe('Touch review');
  } finally { await page.close(); }
});

test('writes a permitted review into one certified incremental revision', async ({ page }, evidence) => {
  const source = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-review.pdf', import.meta.url));
  await open(page, source, 'Certified review.pdf');
  await expect(page.getByText('Signed PDF · Fill fields and add comments, then save a new revision', { exact: true })).toBeVisible({ timeout: 20_000 });
  const dialog = await openExchange(page, page);
  const note = externalXfdf('<text page="0" rect="120,190,140,210" name="transferred-certified-note" title="外部审阅者" ' +
    'creationdate="D:20250711095743Z"><contents>复核签署附件</contents></text>', '');
  await choose(dialog, note);
  await button(dialog, 'Apply selected comments').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await openExchange(editor(page), page);
  const reply = externalXfdf('<text page="0" rect="120,190,140,210" name="follow-up-certified-note" ' +
    'inreplyto="transferred-certified-note" title="复核人"><contents>确认附件无误</contents></text>', '');
  await choose(dialog, reply, 'Second reviewer.xfdf');
  await button(dialog, 'Apply selected comments').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  const output = await capture(page, button(editor(page), 'Download PDF'), evidence.outputPath('strata-certified-reviewed.pdf'));
  expect(output.subarray(0, source.length)).toEqual(source);
  const pdf = await PDFDocument.load(output);
  const { ref, object } = dictionary(pdf, 0, 'transferred-certified-note');
  expect(object.lookup(name('T')).decodeText()).toBe('外部审阅者');
  expect(object.lookup(name('Contents')).decodeText()).toBe('复核签署附件');
  expect(dictionary(pdf, 0, 'follow-up-certified-note').object.get(name('IRT'))).toEqual(ref);
  await button(editor(page), 'Back to reading').click();
  await button(page, 'Verify PDF signatures').click();
  const verification = page.getByRole('dialog', { name: 'Verify PDF signatures', exact: true });
  await expect(verification.getByText('Signed content verified')).toBeVisible();
  await expect(verification.getByText('1 later revision detected.')).toBeVisible();
  await expect(verification.getByText('Later changes are permitted', { exact: true })).toBeVisible();
});

test('requires placement confirmation for XFDF from another saved revision of the same PDF', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const source = await reviewPlacementPdf();
  const reordered = await reorderedReviewPlacementPdf(source);
  expect(await reviewPageDetails(source)).toEqual({ fingerprints: [reviewPlacementId, null], heading: 'QA Methods' });
  const sibling = await reviewPageDetails(reordered);
  expect(sibling.heading).toBe('QA Results');
  expect(sibling.fingerprints[0]).toBe(reviewPlacementId);
  expect(sibling.fingerprints[1]).toMatch(/^[0-9a-f]{32}$/u);
  expect(sibling.fingerprints[1]).not.toBe(reviewPlacementId);
  await open(page, reordered, 'Experiment report.pdf');
  const dialog = await openExchange(page, page);
  await choose(dialog, externalXfdf(reviewPlacementComment, reviewPlacementId));
  const apply = button(dialog, 'Apply selected comments');
  const confirm = dialog.getByRole('checkbox', { name: /The PDF identifiers differ/ });
  await expect(confirm).toBeVisible();
  await expect(confirm).not.toBeChecked();
  await expect(apply).toBeDisabled();
  await expect(dialog.getByRole('img', { name: 'Comment location' })).toBeVisible();
  await confirm.check();
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(dialog).toBeHidden();
  const bytes = await capture(page, button(editor(page), 'Download PDF'), evidence.outputPath('confirmed-reordered.pdf'));
  const saved = await PDFDocument.load(bytes);
  const installed = dictionary(saved, 1, 'sampler-check-01').object;
  expect(installed.get(name('P'))).toEqual(saved.getPage(1).ref);
  expect(installed.lookup(name('Contents')).decodeText()).toBe('Check the sampling method on this sheet.');
  expect(await reviewPageDetails(bytes).then(({ heading }) => heading)).toBe('QA Results');
});

test('rechecks moved XFDF placements and exports unsaved placements without a stale PDF ID', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 1920, height: 960 });
  const source = await reviewPlacementPdf();
  const incoming = externalXfdf(reviewPlacementComment, reviewPlacementId);
  const legacy = externalXfdf('<text page="0" name="cover-check" rect="60,345,80,365"><contents>Check the cover</contents></text>', '');
  const mismatch = /The PDF identifiers differ|Page placement may have changed/;
  await open(page, source, 'Experiment report.pdf');
  let dialog = await openExchange(page, page);
  await choose(dialog, incoming);
  await expect(dialog.getByRole('checkbox', { name: mismatch })).toHaveCount(0);
  await button(dialog, 'Apply selected comments').click();
  await expect(dialog).toBeHidden();

  const workbench = editor(page);
  dialog = await openExchange(workbench, page);
  await choose(dialog, legacy);
  await expect(button(dialog, 'Apply selected comments')).toBeEnabled();
  await expect(dialog.getByRole('checkbox', { name: mismatch })).toHaveCount(0);
  await button(dialog, 'Close dialog').click();
  await (await editorPdfTool(page, 'Organize pages')).click();
  const rail = workbench.getByRole('complementary', { name: 'Edit page navigation' });
  await button(rail, 'Page 2').click();
  await button(workbench, 'Move later').click();
  await expect(button(rail, 'Page 3')).toHaveAttribute('aria-current', 'page');

  dialog = await openExchange(workbench, page);
  await choose(dialog, legacy);
  await expect(button(dialog, 'Apply selected comments')).toBeEnabled();
  await expect(dialog.getByRole('checkbox', { name: mismatch })).toHaveCount(0);
  await choose(dialog, incoming);
  const changedPlacement = dialog.getByRole('checkbox', { name: /Page placement may have changed/ });
  await expect(changedPlacement).toBeVisible();
  await expect(button(dialog, 'Apply selected comments')).toBeDisabled();
  await changedPlacement.check();
  await expect(button(dialog, 'Apply selected comments')).toBeEnabled();
  await choose(dialog, incoming, 'Reopened review.xfdf');
  await expect(changedPlacement).not.toBeChecked();
  await expect(button(dialog, 'Apply selected comments')).toBeDisabled();
  await button(dialog, 'Export').click();
  const xfdf = await capture(page, button(dialog, 'Download XFDF'), evidence.outputPath('unsaved-placement.xfdf'));
  expect(xfdf.toString()).toContain('<?fellowera-review-placement check?>');
  expect(xfdf.toString()).not.toContain('<ids');
  expect(xfdf.toString()).toContain('page="2"');
  expect(xfdf.toString()).toContain('name="sampler-check-01"');

  await open(page, source, 'Experiment report.pdf');
  dialog = await openExchange(page, page);
  await choose(dialog, xfdf, 'Unsaved placement.xfdf');
  await expect(changedPlacement).toBeVisible();
  await expect(button(dialog, 'Apply selected comments')).toBeDisabled();
});

test('keeps replies on the matching PDF drawing marks during XFDF exchange', async ({ page }, evidence) => {
  const reviewer = await reviewInteriorColorPdf({ reviewer: true });
  const recipient = await reviewInteriorColorPdf();
  const title = 'Pressure stencil.pdf';
  await open(page, reviewer, title);
  let dialog = await openExchange(page, page);
  await button(dialog, 'Export').click();
  const exported = await capture(page, button(dialog, 'Download XFDF'), evidence.outputPath('reviewer.xfdf'));
  const rows = exported.toString();
  expect(rows).toContain('interiorcolor="#26cc33"');
  expect(rows).toContain('inreplyto="stencil-focus-148"');
  expect(rows).toContain('inreplyto="calibration-peer-014"');

  await open(page, recipient, title);
  dialog = await openExchange(page, page);
  await choose(dialog, exported, 'Pressure stencil - comments.xfdf');
  await expect(dialog.getByText('1 ready · 1 already present · 2 to review', { exact: true })).toBeVisible();
  const row = (text) => dialog.getByRole('listitem').filter({ hasText: text });
  await expect(row('Upper flange clearance').getByText('Same name, different comment', { exact: true })).toBeVisible();
  await expect(row('Only approve the green revision').getByText('Reply has no matching parent', { exact: true })).toBeVisible();
  await expect(row('Second gauge clearance').getByText('Already in this PDF', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: 'Select Only approve the green revision', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('checkbox', { name: 'Select Gauge physically verified', exact: true })).toBeChecked();
  await expect(dialog.getByRole('img', { name: 'Page 2', exact: true })).toBeVisible();
  await button(dialog, 'Apply selected comments').click();
  await expect(dialog).toBeHidden();

  const workbench = editor(page);
  await expect(button(workbench, 'Undo PDF edit')).toBeEnabled();
  const edited = await capture(page, button(workbench, 'Download PDF'), evidence.outputPath('recipient-edited.pdf'));
  const pdf = await PDFDocument.load(edited, { updateMetadata: false });
  expect(pdf.getPage(1).getRotation().angle).toBe(90);
  expect(pdf.getPage(1).getCropBox()).toEqual({ x: 16, y: 24, width: 338, height: 316 });
  expect(dictionary(pdf, 1, 'reply-for-green-stencil').object).toBeUndefined();
  const { ref: blue } = dictionary(pdf, 1, 'calibration-peer-014');
  const { object: blueReply } = dictionary(pdf, 1, 'reply-for-peer');
  expect(blueReply.get(name('IRT'))).toEqual(blue);
  expect(blueReply.lookup(name('Contents')).decodeText()).toBe('Gauge physically verified');
  const red = dictionary(pdf, 1, 'stencil-focus-148').object.lookup(name('IC'), PDFArray);
  expect(red.asArray().map((value) => value.asNumber())).toEqual([0.9, 0.15, 0.1]);

  await button(workbench, 'Undo PDF edit').click();
  await expect(button(workbench, 'Redo PDF edit')).toBeEnabled();
  const undone = await capture(page, button(workbench, 'Download PDF'), evidence.outputPath('recipient-undo.pdf'));
  expect(undone.equals(Buffer.from(recipient))).toBe(true);

  await open(page, edited, 'Reviewed pressure stencil.pdf');
  dialog = await openExchange(page, page);
  await button(dialog, 'Export').click();
  await expect(row('Second gauge clearance').getByText('2 discussion items', { exact: true })).toBeVisible();
  await expect(row('Upper flange clearance').getByText('2 discussion items', { exact: true })).toHaveCount(0);
});

test('keeps whole characters in comment previews and selects by the visible caption', async ({ page }) => {
  const prefix = 'draft '.repeat(22) + 'A';
  const full = prefix + '👩‍🔬 notes';
  await open(page, await reviewExchangePdf(), 'Review.pdf');
  await button(page, 'Fill form').click();
  const dialog = await openExchange(editor(page), page);
  await choose(dialog, continuedReview.replace('核对原文', full));
  await dialog.getByRole('searchbox', { name: 'Search comments' }).fill(full);
  await expect(dialog.getByRole('checkbox', { name: 'Select ' + prefix + '…', exact: true })).toBeVisible();
  await expect(dialog.locator('.exchange-row-top strong')).toHaveText(prefix + '…');
});
