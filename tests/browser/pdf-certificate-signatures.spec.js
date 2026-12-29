import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { checkRevisionStructure } from '../../src/pdf/edit/revision-copy.js';
import { openQpdf } from '../../src/pdf/qpdf-engine.js';
import { signatureFixtures, tamperedApproval } from '../pdf-certificate-fixture.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { readerPdfTool, unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const signatureDialog = (page) => page.getByRole('dialog', { name: 'Verify PDF signatures', exact: true });
const signer = (dialog, name) => dialog.getByRole('article', { name, exact: true });
const reportButton = (dialog) => button(dialog, 'Download PDF verification report');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex').toUpperCase();
const fixture = (name) => readFile(new URL(name, signatureFixtures));
const editor = (page) => page.getByRole('region', { name: 'PDF editor', exact: true });
const form = (page) => editor(page).getByRole('region', { name: 'Fill forms', exact: true });

async function openFile(page, name, bytes) {
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(page.getByRole('heading', { name: name.replace(/\.pdf$/i, ''), exact: true, level: 1 })).toBeVisible();
  await expect(button(page, 'Find PDF tools')).toBeVisible();
}

async function captureDownload(page, action) {
  const [download] = await Promise.all([page.waitForEvent('download'), action.click()]);
  return readFile(await download.path());
}

async function readReport(bytes) {
  const loader = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
  try {
    const pdf = await loader.promise;
    const text = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const { items } = await (await pdf.getPage(i)).getTextContent();
      text.push(items.map((item) => item.str).join(' '));
    }
    return { text: text.join(' '), headings: (await pdf.getOutline()).map(({ title }) => title) };
  } finally { await loader.destroy(); }
}

const certificateQueries = [
  ["en", "verify PDF digital signature online", "compare signed version to current PDF"],
  ["zh", "检查PDF证书签名是否有效", "比较已签名版本和当前 PDF"],
  ["de", "digitale Signatur in einer PDF validieren", "signierte PDF-Version mit aktueller Version vergleichen"],
  ["fr", "vérifier la signature numérique d’un PDF", "comparer la version signée avec la version actuelle du PDF"],
  ["ja", "PDFのデジタル署名を検証", "署名後にPDFが変更されたか確認"],
  ["es-es", "validar la firma digital de un PDF", "comparar la versión firmada con la versión actual del PDF"],
  ["pt-br", "validar a assinatura digital de um PDF", "comparar a versão assinada com a versão atual do PDF"],
  ["zh-hant", "驗證 PDF 數位簽章", "比較 PDF 已簽署版本與目前版本"],
];

for (const [locale, verify, compare] of certificateQueries) {
  test('opens the existing signed revision review from exact Finder queries (' + locale + ')', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: ['de', 'ja'].includes(locale) ? 1920 : 1440, height: 1000 });
    const messages = locale === 'en' || locale === 'zh' ? {} :
      JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8')).messages;
    const t = (zh, en) => messages[en] ?? (locale === 'zh' ? zh : en);
    const unexpected = unexpectedPdfRequests(page, baseURL);
    const current = await fixture('reviewed.pdf');
    await page.goto(toolHref('pdf-viewer', locale));
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'Dispatch review.pdf', mimeType: 'application/pdf', buffer: current,
    });

    const reviewTitle = t('验证 PDF 签名', 'Verify PDF signatures');
    const finderTitle = t('查找 PDF 工具', 'Find a PDF tool');
    await button(page, t('查找 PDF 工具', 'Find PDF tools')).click();
    const finder = page.getByRole('dialog', { name: finderTitle, exact: true });
    const input = finder.getByRole('combobox');
    for (const term of [verify, compare]) {
      await input.fill(term);
      const first = finder.getByRole('option').first();
      await expect(first).toHaveAccessibleName(reviewTitle);
      await expect(first).toHaveAttribute('aria-selected', 'true');
    }
    await input.press('Enter');

    const dialog = page.getByRole('dialog', { name: reviewTitle, exact: true });
    const early = signer(dialog, 'Maya Chen');
    const recent = signer(dialog, 'Jon Reyes');
    const verified = t('签名完整性已验证', 'Signed content verified');
    await expect(early.getByText(verified, { exact: true })).toBeVisible();
    await expect(recent.getByText(verified, { exact: true })).toBeVisible();
    await expect(recent.getByText(t('签署人身份待确认。', 'Signer identity is unconfirmed.'), { exact: true })).toBeVisible();
    expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    const download = button(early, t('下载签署版本', 'Download signed revision'));
    expect(await captureDownload(page, download)).toEqual(await fixture('approved.pdf'));
    await button(early, t('对比签署版本', 'Compare signed revision')).click();
    const comparison = page.getByRole('dialog', { name: t('比较 PDF 版本', 'Compare PDF versions'), exact: true });
    await expect(comparison).toBeVisible();
    await button(comparison, t('开始对比', 'Compare versions')).click();
    await expect(comparison.getByText(/Review note added after signing/).first()).toBeVisible();
    await button(comparison, t('关闭窗口', 'Close dialog')).click();
    await button(dialog, t('关闭窗口', 'Close dialog')).click();
    expect(await captureDownload(page, button(page, t('下载这个 PDF', 'Download this PDF')))).toEqual(current);
    expect(unexpected).toEqual([]);
  });
}

for (const locale of ['de', 'ja']) {
  test('exports a localized signature report with readable text and bookmarks (' + locale + ')', async ({ page, baseURL }) => {
    test.setTimeout(60_000);
    const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
    const unexpected = unexpectedPdfRequests(page, baseURL);
    const current = await fixture('reviewed.pdf');
    await page.setViewportSize({ width: 1920, height: 1000 });
    await page.goto(toolHref('pdf-viewer', locale));
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'Dispatch review.pdf', mimeType: 'application/pdf', buffer: current,
    });
    const verify = messages['Verify PDF signatures'];
    await button(page, verify).click();
    const dialog = page.getByRole('dialog', { name: verify, exact: true });
    const bytes = await captureDownload(page, button(dialog, messages['Download PDF verification report']));
    const { text, headings } = await readReport(bytes);
    const title = messages['PDF signature verification report'];
    expect((await PDFDocument.load(bytes)).getTitle()).toBe(title);
    expect(headings).toEqual([
      messages['Verification overview'], messages['Findings by signature'],
      ...['Jon Reyes', 'Maya Chen'].map((name, i) => messages['Signature {number}'].replace('{number}', i + 1) + ' · ' + name),
    ]);
    // PDF.js can split CJK text into separate runs around Latin glyphs.
    const body = text.replace(/\s+/gu, '');
    for (const key of [
      'PDF signature verification report', 'Local check time (UTC)', 'Source file size', 'Current file SHA-256',
      '{checked} of {total} signatures checked', 'Form values and comment text are omitted.', 'Signed content verified',
      'Signed revision SHA-256', 'Certificate validity (UTC)', 'Signer certificate SHA-256',
    ]) {
      const translated = messages[key].replace(/\{(?:checked|total)\}/gu, '2');
      expect(body).toContain(translated.replace(/\s+/gu, ''));
      expect(body).not.toContain(key.replace(/\s+/gu, ''));
    }
    expect(body).not.toMatch(/\{(?:number|checked|total|size)\}|Reviewnoteaddedaftersigning/u);
    expect(body).toContain(sha256(current));
    expect(body).toContain(sha256(await fixture('approved.pdf')));
    expect(unexpected).toEqual([]);
  });
}

test('verifies two local signatures, compares the signed revision, and downloads the original signed bytes', async ({ page, baseURL }, evidence) => {
  const expected = await fixture('approved.pdf');
  const current = await fixture('reviewed.pdf');
  const unexpected = unexpectedPdfRequests(page, baseURL);
  await page.goto('./?lang=en');
  await openFile(page, 'Dispatch review.pdf', current);
  await button(page, 'Verify PDF signatures').click();
  const dialog = signatureDialog(page);
  const early = signer(dialog, 'Maya Chen');
  const recent = signer(dialog, 'Jon Reyes');
  await expect(early.getByText('Signed content verified')).toBeVisible();
  await expect(early.getByText('1 later revision detected.')).toBeVisible();
  await expect(recent.getByText('The signature covers the current revision.')).toBeVisible();
  await expect(recent.getByText(/identity is unconfirmed/)).toBeVisible();
  const signed = await captureDownload(page, button(early, 'Download signed revision'));
  expect(signed).toEqual(expected);
  const report = await captureDownload(page, reportButton(dialog));
  const reportContent = await readReport(report);
  expect(reportContent.text).toContain(sha256(signed));
  expect(reportContent.text).toContain(sha256(current));
  expect(reportContent.headings.filter((title) => title.startsWith('Signature '))).toHaveLength(2);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('signed-revision.pdf'), signed);
    await writeFile(evidence.outputPath('multiple-signatures-report.pdf'), report);
    await page.screenshot({ path: evidence.outputPath('signed-revisions.png') });
  }

  await button(early, 'Compare signed revision').click();
  const compare = page.getByRole('dialog', { name: 'Compare PDF versions', exact: true });
  await expect(compare.getByText('Dispatch review-signed-revision.pdf', { exact: true })).toBeVisible();
  await button(compare, 'Compare versions').click();
  await expect(compare.getByText(/Review note added after signing/).first()).toBeVisible();
  await button(compare, 'Close dialog').click();
  await expect(early.getByText('1 later revision detected.')).toBeVisible();
  await button(dialog, 'Close dialog').click();
  expect(await captureDownload(page, button(page, 'Download this PDF'))).toEqual(current);
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(unexpected).toEqual([]);
});

test('cancels a delayed verifier and applies a separately chosen trust root on a narrow screen', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  await openFile(page, 'Signed approval.pdf', await fixture('approved.pdf'));
  const worker = /signature-verification\.worker(?:[.-]|\?)/;
  let enter;
  let finish;
  const requested = new Promise((resolve) => { enter = resolve; });
  const hold = new Promise((resolve) => { finish = resolve; });
  await page.route(worker, async (route) => { enter(); await hold; await route.continue().catch(() => {}); });
  const dialog = signatureDialog(page);
  try {
    await (await readerPdfTool(page, 'Verify PDF signatures')).click();
    await requested;
    await button(dialog, 'Cancel').click();
    await expect(dialog.getByText('Check cancelled.')).toBeVisible();
  } finally { finish(); await page.unroute(worker); }
  await button(dialog, 'Verify again').click();
  const result = signer(dialog, 'Maya Chen');
  await expect(result.getByText(/identity is unconfirmed/)).toBeVisible();

  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(dialog, 'Choose trusted certificates').click()]);
  await chooser.setFiles(fileURLToPath(new URL('trusted-root.pem', signatureFixtures)));
  const trust = dialog.getByRole('region', { name: 'Certificate trust for this check' });
  await expect(trust.getByText('Strata Test Root', { exact: true })).toBeVisible();
  await expect(result.getByText(/identity is unconfirmed/)).toBeVisible();
  await button(dialog, 'Check with these certificates').click();
  await expect(result.getByText('Certificate chain reaches a root you chose')).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('trusted-mobile.png') });
  await result.getByText('Signature and certificate details').click();
  await expect(result.getByText('SHA-256 fingerprint')).toBeVisible();
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await button(dialog, 'Clear selected certificates').click();
  await expect(result.getByText(/identity is unconfirmed/)).toBeVisible();
  await button(dialog, 'Close dialog').click();
  await expect.poll(() => page.workers().filter((worker) => /signature-verification/.test(worker.url())).length).toBe(0);
});

test('keeps the signature close button in place as the later revision review arrives', async ({ page }) => {
  const asset = /\/(?:assets\/signed-review-[\w-]+\.js|src\/pdf\/signed-review\.js)(?:\?.*)?$/u;
  const requested = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route(asset, async (route) => {
    requested.resolve();
    await release.promise;
    await route.continue();
  });
  const dialog = signatureDialog(page);
  try {
    await page.goto('./?lang=en');
    await openFile(page, 'Dispatch review.pdf', await fixture('reviewed.pdf'));
    await button(page, 'Verify PDF signatures').click();
    await expect(dialog.getByText('Signed content verified', { exact: true })).toHaveCount(2);
    await requested.promise;
    const reviewing = dialog.getByText('Reviewing later revisions and signature locations on this device…');
    await expect(reviewing).toBeVisible();
    const close = button(dialog, 'Close dialog');
    const before = await close.boundingBox();
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    try {
      release.resolve();
      await expect(reviewing).toHaveCount(0);
      const after = await close.boundingBox();
      expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
    } finally { await page.mouse.up(); }
    await expect(dialog).toHaveCount(0);
  } finally { release.resolve(); }
});

test('cancels and retries a failed-signature report and clears the result when a different document opens', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  await openFile(page, 'Changed approval.pdf', await tamperedApproval());
  await button(page, 'Verify PDF signatures').click();
  const dialog = signatureDialog(page);
  await expect(dialog.getByText('The signed content has changed.')).toBeVisible();
  await expect(button(dialog, 'Download signed revision')).toHaveCount(0);
  const worker = /signature-report\.worker(?:[.-]|\?)/;
  let entered;
  let release;
  const requested = new Promise((resolve) => { entered = resolve; });
  const hold = new Promise((resolve) => { release = resolve; });
  await page.route(worker, async (route) => { entered(); await hold; await route.continue().catch(() => {}); });
  try {
    await reportButton(dialog).click();
    await requested;
    await button(dialog, 'Cancel').click();
    await expect(dialog.getByText('Report cancelled.')).toBeVisible();
  } finally { release(); await page.unroute(worker); }
  const report = await captureDownload(page, reportButton(dialog));
  const { text } = await readReport(report);
  expect(text).toContain('The signed content has changed.');
  expect(text).toContain('Signature check failed');
  expect(text).not.toContain('Signed revision SHA-256 ');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('tampered-signature-report.pdf'), report);
  await expect.poll(() => page.workers().filter((current) => /signature-report/.test(current.url())).length).toBe(0);
  await button(dialog, 'Close dialog').click();
  const plain = await PDFDocument.create();
  plain.addPage().drawText('Unsigned local file');
  await openFile(page, 'Unsigned.pdf', await plain.save());
  await (await readerPdfTool(page, 'Verify PDF signatures')).click();
  await expect(dialog.getByText('No certificate signatures were read from the PDF’s form fields.')).toBeVisible();
  await expect(dialog.getByText('The signed content has changed.')).toHaveCount(0);
  await expect(reportButton(dialog)).toHaveCount(0);
});

test('saves only certified form values, keeps locked fields, and allows a second local revision', async ({ page, baseURL }, evidence) => {
  test.setTimeout(60_000);
  const initial = await fixture('certified-fill.pdf');
  const qpdf = await openQpdf(fileURLToPath(new URL('../../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));
  const foreign = unexpectedPdfRequests(page, baseURL);
  await page.goto('./?lang=en');
  await openFile(page, 'Certified handover.pdf', initial);
  await expect(page.getByText('Certified PDF · Fill fields and save a new revision')).toBeVisible({ timeout: 20_000 });
  await button(page, 'Fill form').click();
  await button(editor(page), 'Editing tools').click();
  await expect(button(editor(page), 'Review')).toHaveCount(0);
  await expect(button(editor(page), 'Organize pages')).toHaveCount(0);
  await button(editor(page), 'Editing tools').click();
  const scope = form(page);
  await button(scope, 'Field list').click();
  await expect(scope.getByLabel('Locked reference', { exact: true })).toBeDisabled();
  await expect(scope.getByText('Locked by a signature')).toBeVisible();
  await scope.getByLabel('Inspection site', { exact: true }).fill('Bay 17');
  await scope.getByLabel('Inspection confirmed').check();
  await scope.getByLabel('Priority', { exact: true }).selectOption('Urgent');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('certified-form-editor.png') });
  const revised = await captureDownload(page, button(editor(page), 'Download PDF'));
  expect(revised.subarray(0, initial.length)).toEqual(initial);
  checkRevisionStructure(qpdf, revised);
  const pdf = await PDFDocument.load(revised, { updateMetadata: false });
  const fields = pdf.getForm();
  expect(fields.getTextField('Site').getText()).toBe('Bay 17');
  expect(fields.getTextField('Reference').getText()).toBe('APP-081');
  expect(fields.getCheckBox('Confirmed').isChecked()).toBe(true);
  expect(fields.getDropdown('Priority').getSelected()).toEqual(['Urgent']);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('certified-filled.pdf'), revised);

  await button(editor(page), 'Back to reading').click();
  await expect(page.getByText('Certified PDF · Fill fields and save a new revision')).toBeVisible({ timeout: 20_000 });
  await button(page, 'Verify PDF signatures').click();
  const verify = signatureDialog(page);
  await expect(verify.getByText('Signed content verified')).toBeVisible();
  await expect(verify.getByText('1 later revision detected.')).toBeVisible();
  await button(verify, 'Close dialog').click();
  await button(page, 'Fill form').click();
  const sheet = editor(page).getByRole('group', { name: 'Fillable fields on the page' });
  await expect(sheet.getByLabel('Inspection site')).toHaveValue('Bay 17');
  await sheet.getByLabel('Inspection site').fill('北侧机房');
  await button(editor(page), 'Find PDF tools').click();
  const tools = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  const query = tools.getByRole('combobox');
  await query.fill('verify original PDF signatures');
  await expect(tools.getByRole('option', { name: /Verify original PDF signatures/ })).toBeVisible();
  await query.fill('compare signed version to current PDF');
  const firstMatch = tools.getByRole('option').first();
  await expect(firstMatch).toHaveAccessibleName('Verify original PDF signatures');
  await expect(firstMatch).toHaveAttribute('aria-selected', 'true');
  await query.press('Enter');
  await expect(verify.getByText('Later changes are permitted', { exact: true })).toBeVisible();
  await expect(verify.getByText('北侧机房', { exact: true })).toHaveCount(0);
  await button(verify, 'Locate Inspection site, Page 1').click();
  const originalLocation = page.getByRole('dialog', { name: 'Current PDF · Page 1', exact: true });
  await expect(originalLocation.locator('.pdf-signature-location')).toBeVisible();
  await button(originalLocation, 'Back to signature review').click();
  await button(verify, 'Close dialog').click();
  await expect(sheet.getByLabel('Inspection site')).toHaveValue('北侧机房');
  const second = await captureDownload(page, button(editor(page), 'Download PDF'));
  expect(second.subarray(0, revised.length)).toEqual(revised);
  checkRevisionStructure(qpdf, second);
  expect((await PDFDocument.load(second)).getForm().getTextField('Site').getText()).toBe('北侧机房');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('certified-filled-second.pdf'), second);
  await button(editor(page), 'Back to reading').click();
  await button(page, 'Verify PDF signatures').click();
  await expect(verify.getByText('Later changes are permitted', { exact: true })).toBeVisible();
  await verify.getByText('Review changes by revision', { exact: true }).click();
  const timeline = verify.locator('.signature-change-review');
  await expect(timeline.getByText('File revision 2')).toBeVisible();
  await expect(timeline.getByText('File revision 3')).toBeVisible();
  await expect(timeline.getByText('北侧机房', { exact: true })).toBeVisible();
  const recentField = timeline.locator('.signature-change-revision').last();
  await expect(recentField.getByText('Bay 17', { exact: true })).toBeVisible();
  const locate = button(recentField, 'Locate Inspection site, Page 1');
  await locate.click();
  const location = page.getByRole('dialog', { name: 'Current PDF · Page 1', exact: true });
  await expect(location.locator('.pdf-signature-location')).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('review-field-location.png') });
  await button(location, 'Back to signature review').click();
  await expect(recentField.getByText('北侧机房', { exact: true })).toBeVisible();
  await expect(locate).toBeFocused();
  const values = verify.getByRole('checkbox', { name: 'Include form values and comment text' });
  await expect(values).not.toBeChecked();
  const privateReport = await captureDownload(page, reportButton(verify));
  const privateText = (await readReport(privateReport)).text;
  expect(privateText).toContain('Later changes are permitted');
  expect(privateText).toContain('Inspection site');
  expect(privateText).not.toContain('北侧机房');
  expect(privateText).not.toContain('Bay 17');
  await values.check();
  const completeReport = await captureDownload(page, reportButton(verify));
  const fullText = (await readReport(completeReport)).text;
  expect(fullText).toContain('北侧机房');
  expect(fullText).toContain('Bay 17');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('form-report-private.pdf'), privateReport);
    await writeFile(evidence.outputPath('form-report-with-values.pdf'), completeReport);
  }
  expect(foreign).toEqual([]);
});

test('adds a native review note to a certified PDF and reopens the incremental result', async ({ page }, evidence) => {
  const initial = await fixture('certified-review.pdf');
  await page.goto('./?lang=en');
  await openFile(page, 'Certified review.pdf', initial);
  await expect(page.getByText('Signed PDF · Fill fields and add comments, then save a new revision')).toBeVisible({ timeout: 20_000 });
  await button(page, 'Edit PDF').click();
  const active = editor(page);
  const comments = active.getByRole('region', { name: 'PDF review', exact: true });
  await expect(active.locator('.edit-sheet img')).toBeVisible();
  await expect(comments).toBeHidden();
  await button(active, 'Editing tools').click();
  await button(active, 'Highlight area').click();
  await page.keyboard.press('Escape');
  await expect(comments).toBeHidden();
  await button(active, 'Find PDF tools').click();
  const tools = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  const search = tools.getByRole('combobox');
  await search.fill('add a comment');
  await search.press('Enter');
  await expect(comments).toBeVisible();
  await button(active, 'Page 2').click();
  await button(comments, 'Add sticky note').click();
  await active.locator('.edit-sheet').click({ position: { x: 186, y: 200 } });
  const note = 'Confirm the pressure reading.';
  await comments.getByLabel('Note text').fill(note);
  await button(comments, 'Save note').click();
  await expect(comments.getByRole('region', { name: 'Selected comment' })).toContainText(note);
  const revised = await captureDownload(page, button(active, 'Download PDF'));
  expect(revised.subarray(0, initial.length)).toEqual(initial);
  const pdf = await PDFDocument.load(revised);
  const annots = pdf.getPage(1).node.lookup(PDFName.of('Annots'), PDFArray);
  const recorded = annots.asArray().map((ref) => pdf.context.lookup(ref, PDFDict));
  expect(recorded.some((entry) => entry.get(PDFName.of('Subtype')) === PDFName.of('Text') &&
    entry.get(PDFName.of('Contents')).decodeText() === note)).toBe(true);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('certified-reviewed.pdf'), revised);
    await page.screenshot({ path: evidence.outputPath('certified-review-editor.png') });
  }
  await button(active, 'Back to reading').click();
  await expect(page.getByText('Signed PDF · Fill fields and add comments, then save a new revision')).toBeVisible({ timeout: 20_000 });
  await button(page, 'Verify PDF signatures').click();
  await expect(signatureDialog(page).getByText('Signed content verified')).toBeVisible();
  await expect(signatureDialog(page).getByText('1 later revision detected.')).toBeVisible();
  await expect(signatureDialog(page).getByText('Later changes are permitted', { exact: true })).toBeVisible();
  await expect(signatureDialog(page).getByText(note, { exact: true })).toBeVisible();
  await button(signatureDialog(page), 'Locate Comment added, Page 2').click();
  const location = page.getByRole('dialog', { name: 'Current PDF · Page 2', exact: true });
  await expect(location.locator('.pdf-signature-location')).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('review-annotation-location.png') });
  await button(location, 'Back to signature review').click();
  await button(signatureDialog(page), 'Close dialog').click();
  await button(page, 'Close file').click();
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
  await button(discard, 'Discard changes').click();
  await openFile(page, 'Locked forms with review.pdf', await fixture('certified-review-all-fields-locked.pdf'));
  await expect(page.getByText('Signed PDF · Add comments and save a new revision')).toBeVisible({ timeout: 20_000 });
  await expect(button(page, 'Fill form')).toHaveCount(0);
  await expect(button(page, 'Edit PDF')).toBeEnabled();
});

test('keeps a no-change certification and a disallowed earlier page revision read-only', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const fixed = await fixture('certified-no-changes.pdf');
  await openFile(page, 'Certified original.pdf', fixed);
  await expect(page.getByText('The certifying signer did not allow changes')).toBeVisible();
  await expect(button(page, 'Edit PDF')).toBeDisabled();
  await expect(button(page, 'Fill form')).toHaveCount(0);
  expect(await captureDownload(page, button(page, 'Download this PDF'))).toEqual(fixed);
  const changed = await fixture('certified-review-page-changed.pdf');
  await page.setViewportSize({ width: 390, height: 844 });
  await openFile(page, 'Previously rotated.pdf', changed);
  await expect(page.getByText('Earlier revisions could not be confirmed against the signature permissions')).toBeVisible();
  await expect(button(page, 'Edit PDF')).toBeDisabled();
  await (await readerPdfTool(page, 'Verify PDF signatures')).click();
  await expect(signatureDialog(page).getByText('Signed content verified')).toBeVisible();
  await expect(signatureDialog(page).getByText('1 later revision detected.')).toBeVisible();
  await expect(signatureDialog(page).getByText('Later changes exceed signature permissions', { exact: true })).toBeVisible();
  const rotation = signatureDialog(page).getByRole('listitem').filter({ hasText: 'Page rotation changed' });
  await expect(rotation.getByText('0°', { exact: true })).toBeVisible();
  await expect(rotation.getByText('90°', { exact: true })).toBeVisible();
  await button(rotation, 'Locate Page rotation changed, Page 1').click();
  const location = page.getByRole('dialog', { name: 'Current PDF · Page 1', exact: true });
  const canvas = location.locator('.pdf-sheet canvas');
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box.width).toBeGreaterThan(box.height);
  expect(await location.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('review-prohibited-mobile.png') });
  await button(location, 'Back to signature review').click();
  expect(await captureDownload(page, button(signatureDialog(page), 'Download signed revision'))).toEqual(await fixture('certified-review.pdf'));
  const report = await captureDownload(page, reportButton(signatureDialog(page)));
  const { text } = await readReport(report);
  expect(text).toContain('Later changes exceed signature permissions');
  expect(text).toContain('Page rotation changed');
  expect(text).toContain('After · 90°');
  expect(text).toContain(sha256(changed));
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('prohibited-rotation-report.pdf'), report);
    await page.screenshot({ path: evidence.outputPath('report-action-mobile.png') });
  }
});
