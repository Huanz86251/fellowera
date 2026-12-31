import { editorPdfTool, readerPdfTool, unexpectedPdfRequests } from './pdf-reader-tool.js';
import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { fillableWorkOrderPdf } from '../pdf-fixture.mjs';
import { delayClipboardPermission } from '../fixtures/clipboard-permission.mjs';
import { hybridLink, hybridPdf } from '../pdf-hybrid-fixture.mjs';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const protection = (page) => page.getByRole('dialog', { name: 'PDF password protection', exact: true });
const evidence = process.env.STRATA_PROTECTION_EVIDENCE;
const opener = 'Synthetic opening 2026!';
const owner = 'Synthetic permissions 2026!';

async function sourcePdf(signed = false) {
  const pdf = await PDFDocument.load(await fillableWorkOrderPdf(), { updateMetadata: false });
  pdf.setTitle('Harbor service handoff - synthetic fixture');
  pdf.getForm().getTextField('Applicant').setText('Synthetic owner control');
  const first = pdf.getPage(0);
  first.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [40, 650, 120, 670],
    A: { S: 'URI', URI: PDFString.of('https://example.org/harbor') } })));
  const outline = pdf.context.obj({ Type: 'Outlines', Count: 1 });
  const outlineRef = pdf.context.register(outline);
  const bookmark = pdf.context.register(pdf.context.obj({ Title: PDFString.of('Service form'), Parent: outlineRef, Dest: [first.ref, 'Fit'] }));
  outline.set(PDFName.of('First'), bookmark);
  outline.set(PDFName.of('Last'), bookmark);
  pdf.catalog.set(PDFName.of('Outlines'), outlineRef);
  if (signed) {
    const marker = pdf.context.register(pdf.context.obj({ Type: 'Sig', ByteRange: [0, 120, 180, 80] }));
    pdf.catalog.set(PDFName.of('Perms'), pdf.context.obj({ DocMDP: marker }));
  }
  await pdf.attach(new TextEncoder().encode('Fixture attachment - sample receipt.'), 'receipt.txt', { mimeType: 'text/plain' });
  return Buffer.from(await pdf.save());
}

async function file(page, bytes, name = 'Handoff.pdf') {
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'application/pdf', buffer: bytes });
}

async function pageReady(page) {
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible({ timeout: 10_000 });
}

async function unlock(page, password) {
  await page.getByLabel('PDF password', { exact: true }).fill(password);
  await button(page, 'Unlock').click();
}

async function openProtection(page) {
  await (await readerPdfTool(page, 'PDF password protection')).click();
  return protection(page);
}

async function configure(panel, { open = opener, admin = owner, print = 'full', edit = 'all', copy = true } = {}) {
  const requirement = panel.getByRole('checkbox', { name: 'Require a password to open the PDF' });
  if (open) {
    await panel.getByLabel('Opening password', { exact: true }).fill(open);
    await panel.getByLabel('Confirm opening password', { exact: true }).fill(open);
    await panel.getByText('View or set the permissions password', { exact: true }).click();
  } else await requirement.uncheck();
  await panel.getByLabel('Permissions password', { exact: true }).fill(admin);
  await panel.getByLabel('Printing', { exact: true }).selectOption(print);
  await panel.getByLabel('Editing', { exact: true }).selectOption(edit);
  await panel.getByRole('checkbox', { name: 'Allow copying and extracting content', exact: true }).setChecked(copy);
}

async function saveCopy(page, panel, name, unlocked = false) {
  const heading = unlocked ? 'Unlocked copy is ready' : 'Protected copy is verified';
  await expect(panel.getByRole('heading', { name: heading, exact: true })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => page.workers().some((worker) => /protection[.-]worker/.test(worker.url()))).toBe(false);
  const [download] = await Promise.all([page.waitForEvent('download'), button(panel, 'Download PDF copy').click()]);
  const bytes = await readFile(await download.path());
  if (evidence) await writeFile(join(evidence, name), bytes);
  return { bytes, filename: download.suggestedFilename() };
}

test('PDF clipboard retries stop when a permissions password is replaced or dismissed', async ({ page }) => {
  await page.goto('./?lang=en');
  await file(page, await sourcePdf());
  const panel = await openProtection(page);
  await panel.getByRole('checkbox', { name: 'Require a password to open the PDF' }).uncheck();
  await panel.getByRole('checkbox', { name: 'Allow copying and extracting content' }).uncheck();
  for (const action of ['Back to settings', 'Close dialog']) {
    await button(panel, 'Prepare protected copy').click();
    const copy = button(panel, 'Copy permissions password');
    await expect(copy).toBeVisible({ timeout: 15_000 });
    const deny = await delayClipboardPermission(page, () => copy.click());
    await button(panel, action).click();
    await expect(copy).toBeHidden();
    expect(await deny()).toBe(0);
  }
});

test('encrypts a PDF locally and honors the recipient opening and filling permissions', async ({ page, baseURL }) => {
  const requests = unexpectedPdfRequests(page, baseURL);
  const logs = [];
  page.on('console', (entry) => logs.push(entry.text()));
  await page.goto('./?lang=en');
  const input = await sourcePdf();
  await file(page, input);
  await pageReady(page);
  const panel = await openProtection(page);
  await configure(panel, { print: 'low', edit: 'forms', copy: false });
  await panel.getByLabel('Confirm opening password', { exact: true }).fill('Different synthetic password');
  await button(panel, 'Prepare protected copy').click();
  await expect(panel.getByRole('alert')).toHaveText('The two opening passwords differ.');
  await panel.getByLabel('Confirm opening password', { exact: true }).fill(opener);
  await button(panel, 'Prepare protected copy').click();
  const result = await saveCopy(page, panel, 'protected.pdf');
  expect(result.filename).toBe('Handoff.protected.pdf');
  expect(result.bytes.includes('Synthetic owner control')).toBe(false);
  expect(result.bytes.includes('Fixture attachment - sample receipt.')).toBe(false);
  if (evidence) {
    await writeFile(join(evidence, 'source.pdf'), input);
    await page.screenshot({ path: join(evidence, 'protected-result.png'), animations: 'disabled' });
  }
  await button(panel, 'Close dialog').click();
  const [original] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await original.path())).toEqual(input);
  await file(page, result.bytes, result.filename);
  await unlock(page, 'Incorrect synthetic password');
  await expect(page.getByRole('alert')).toContainText('Incorrect password');
  await unlock(page, opener);
  await pageReady(page);
  await expect(button(page, 'Print PDF')).toBeEnabled();
  await expect(button(page, 'Edit PDF')).toBeDisabled();
  await button(page, 'Page details').click();
  await expect(button(page, 'Copy page text')).toBeDisabled();
  await expect(button(page, 'Export text')).toBeDisabled();
  await expect(await readerPdfTool(page, 'PDF to Excel')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('.pdf-copy-restricted')).toBeVisible();
  await button(page, 'Fill form').click();
  const fields = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  await expect(fields.getByLabel('Applicant', { exact: true })).toHaveValue('Synthetic owner control');
  await button(page, 'Editing tools').click();
  await expect(button(page, 'Organize pages')).toHaveCount(0);
  await expect(button(page, 'Add text')).toHaveCount(0);
  await button(page, 'Editing tools').click();
  await expect(page.locator('.edit-page-card').first()).toHaveAttribute('draggable', 'false');
  await fields.getByLabel('Applicant', { exact: true }).fill('Recipient form value');
  const [filled] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  const filledBytes = await readFile(await filled.path());
  if (evidence) await writeFile(join(evidence, 'protected-filled.pdf'), filledBytes);
  expect(filledBytes.includes('Recipient form value')).toBe(false);
  await button(page, 'Close file').click();
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
  await expect(discard).toBeVisible();
  await button(discard, 'Discard changes').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(requests).toEqual([]);
  expect(logs.some((entry) => entry.includes(opener) || entry.includes(owner))).toBe(false);
});

for (const [name, free] of [['sparse table', false], ['free entry', true]])
test('retains compressed links when adding PDF password protection from a ' + name, async ({ page }) => {
  test.setTimeout(60_000);
  const original = await hybridPdf({ free });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('./?lang=en');
  await file(page, original);
  await pageReady(page);
  const panel = await openProtection(page);
  await configure(panel, { print: 'low', edit: 'forms', copy: false });
  await button(panel, 'Prepare protected copy').click();
  const saved = await saveCopy(page, panel, 'hybrid-' + (free ? 'free' : 'sparse') + '-protected.pdf');
  expect(saved.bytes.subarray(0, original.length)).not.toEqual(original);
  expect(saved.bytes.includes(hybridLink)).toBe(false);
  await button(panel, 'Close dialog').click();
  const [untouched] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await untouched.path())).toEqual(original);

  await file(page, saved.bytes, saved.filename);
  await unlock(page, opener);
  await pageReady(page);
  await expect(page.locator('a.pdf-link-overlay[href="' + hybridLink + '"]')).toBeVisible();
  const opened = getDocument({ data: Uint8Array.from(saved.bytes), password: owner, verbosity: 0 });
  try {
    const result = await opened.promise;
    expect(result.numPages).toBe(2);
    expect((await result.getFieldObjects()).get('Project name').find(({ type }) => type === 'text').value).toBe('Old value');
    expect((await result.getAttachments()).get('reference.bin').filename).toBe('reference.bin');
    expect(Array.from(await result.getAttachmentContent('reference.bin'))).toEqual([10, 20, 30, 40]);
  } finally { await opened.destroy(); }
});

test('requires the permissions password to change or remove existing protection', async ({ page }) => {
  test.setTimeout(55_000);
  await page.goto('./?lang=en');
  await file(page, await sourcePdf());
  const panel = await openProtection(page);
  await configure(panel);
  await button(panel, 'Prepare protected copy').click();
  const protectedFile = await saveCopy(page, panel, 'initial-protection.pdf');
  await button(panel, 'Close dialog').click();
  await file(page, protectedFile.bytes);
  await unlock(page, opener);
  await pageReady(page);
  const rewrite = await readerPdfTool(page, 'Add or edit PDF watermarks');
  await expect(rewrite).toHaveAttribute('aria-disabled', 'true');
  await expect(rewrite).toContainText('This tool requires an unencrypted PDF copy');
  await page.keyboard.press('Escape');
  await openProtection(page);
  await panel.getByLabel('Current permissions password', { exact: true }).fill(opener);
  await button(panel, 'Remove protection').click();
  await button(panel, 'Prepare unlocked copy').click();
  await expect(panel.getByRole('alert')).toContainText('This password opens the PDF.');
  await expect(button(panel, 'Download PDF copy')).toHaveCount(0);
  await button(panel, 'Change protection').click();
  await configure(panel, { open: 'Different opening 2026!', admin: 'Different permissions 2026!', print: 'none', edit: 'none', copy: false });
  await button(panel, 'Prepare protected copy').click();
  await expect(panel.getByRole('alert')).toContainText('This password opens the PDF.');
  await panel.getByLabel('Current permissions password', { exact: true }).fill(owner);
  await button(panel, 'Prepare protected copy').click();
  const replaced = await saveCopy(page, panel, 'changed-protection.pdf');
  await button(panel, 'Close dialog').click();
  await file(page, replaced.bytes);
  await unlock(page, opener);
  await expect(page.getByRole('alert')).toContainText('Incorrect password');
  await unlock(page, 'Different opening 2026!');
  await pageReady(page);
  await expect(button(page, 'Print PDF')).toBeDisabled();
  const extraction = await readerPdfTool(page, 'PDF to Word');
  await expect(extraction).toHaveAttribute('aria-disabled', 'true');
  await expect(extraction).toContainText('Restricted by this PDF’s permissions');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+p');
  await expect(page.locator('iframe.native-print-frame')).toHaveCount(0);
  await button(page, 'Remove PDF password').click();
  await expect(button(panel, 'Remove protection')).toHaveAttribute('aria-pressed', 'true');
  await panel.getByLabel('Current permissions password', { exact: true }).fill('Incorrect synthetic password');
  await button(panel, 'Prepare unlocked copy').click();
  await expect(panel.getByRole('alert')).toContainText('The password cannot open this file');
  await panel.getByLabel('Current permissions password', { exact: true }).fill('Different permissions 2026!');
  await button(panel, 'Prepare unlocked copy').click();
  const unlocked = await saveCopy(page, panel, 'unlocked.pdf', true);
  expect(unlocked.filename).toBe('Handoff.unprotected.pdf');
  expect((await PDFDocument.load(unlocked.bytes)).isEncrypted).toBe(false);
  await button(panel, 'Close dialog').click();
  await file(page, unlocked.bytes, unlocked.filename);
  await pageReady(page);
  await expect(button(page, 'Edit PDF')).toBeEnabled();
  await expect(button(page, 'Print PDF')).toBeEnabled();
});

test('protects the working copy including a pending form value and a Chinese annotation', async ({ page }) => {
  await page.goto('./?lang=en');
  await file(page, await sourcePdf());
  await button(page, 'Edit PDF').click();
  await button(page, 'Add text').click();
  const sidebar = page.getByRole('complementary', { name: 'Edit options' });
  await sidebar.getByLabel('Text', { exact: true }).fill('现场交付备注 / handoff');
  await button(page, 'Place in the middle').click();
  await expect(page.locator('.edit-sheet').getByRole('button', { name: '现场交付备注 / handoff' })).toBeVisible();
  await button(page, 'Forms').click();
  await button(page, 'Fill on page').click();
  const fields = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  await fields.getByLabel('Applicant', { exact: true }).fill('本机工作副本');
  const panel = await openProtection(page);
  await configure(panel, { open: '交付-2026-示例', admin: '管理-2026-示例' });
  await button(panel, 'Prepare protected copy').click();
  const protectedFile = await saveCopy(page, panel, 'working-protected.pdf');
  expect(protectedFile.filename).toBe('Handoff.edited.protected.pdf');
  await button(panel, 'Close dialog').click();
  await expect(fields.getByLabel('Applicant', { exact: true })).toHaveValue('本机工作副本');
  const fresh = await page.context().newPage();
  try {
    await fresh.goto('./?lang=en');
    await file(fresh, protectedFile.bytes, protectedFile.filename);
    await unlock(fresh, '交付-2026-示例');
    await pageReady(fresh);
    await button(fresh, 'Fill form').click();
    await expect(fresh.getByRole('group', { name: 'Fillable fields on the page', exact: true }).getByLabel('Applicant', { exact: true })).toHaveValue('本机工作副本');
  } finally { await fresh.close(); }
});

test('opens a permission-only PDF directly and exposes only the permitted page actions', async ({ page }) => {
  await page.goto('./?lang=en');
  await file(page, await sourcePdf());
  const panel = await openProtection(page);
  await configure(panel, { open: '', edit: 'pages', print: 'none', copy: false });
  await button(panel, 'Prepare protected copy').click();
  const result = await saveCopy(page, panel, 'permission-only.pdf');
  await expect(panel.getByText('Opens without a password')).toBeVisible();
  await button(panel, 'Close dialog').click();
  await file(page, result.bytes);
  await pageReady(page);
  await expect(page.getByRole('dialog', { name: 'Unlock PDF' })).toHaveCount(0);
  await expect(button(page, 'Fill form')).toHaveCount(0);
  await expect(button(page, 'Print PDF')).toBeDisabled();
  await button(page, 'Edit PDF').click();
  await expect(button(page, 'Add text')).toHaveCount(0);
  if (!await button(page, 'Extract this page').isVisible()) await (await editorPdfTool(page, 'Organize pages')).click();
  await expect(button(page, 'Extract this page')).toBeDisabled();
  await button(page, 'Rotate right').click();
  await expect(button(page, 'Undo PDF edit')).toBeEnabled();
  await button(page, 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await expect(button(overview, 'Download selected')).toBeDisabled();
  await button(overview, 'Close dialog').click();
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  if (evidence) await writeFile(join(evidence, 'permission-only-rotated.pdf'), await readFile(await download.path()));
});

test('keeps a file with a digital signature marker available as an original', async ({ page }) => {
  await page.goto('./?lang=en');
  const input = await sourcePdf(true);
  await file(page, input, 'Signed control.pdf');
  const panel = await openProtection(page);
  await expect(panel.getByRole('alert')).toContainText('This PDF has a digital signature.');
  await expect(button(panel, 'Prepare protected copy')).toHaveCount(0);
  await button(panel, 'Close dialog').click();
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await download.path())).toEqual(input);
});
