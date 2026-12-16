import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { degrees, PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { editorPdfTool, readerPdfTool, unexpectedPdfRequests } from './pdf-reader-tool.js';

function expectMergedSignature(pdf) {
  const fields = pdf.catalog.lookup(PDFName.of('AcroForm')).lookup(PDFName.of('Fields')).asArray();
  const ref = fields.find((candidate) => pdf.context.lookup(candidate).get(PDFName.of('FT')) === PDFName.of('Sig'));
  expect(ref).toBeTruthy();
  const field = pdf.context.lookup(ref);
  expect(field.get(PDFName.of('Subtype'))).toBe(PDFName.of('Widget'));
  expect(field.get(PDFName.of('V'))).toBeTruthy();
  expect(pdf.getPages().some((page) => page.node.Annots()?.asArray().includes(ref))).toBe(true);
}

const fixtures = new URL('../fixtures/pdf-signing/', import.meta.url);
const fixture = (name) => readFile(new URL(name, fixtures));
const button = (root, name) => root.getByRole('button', { name, exact: true });
const certificate = (page) => page.getByRole('dialog', { name: 'Sign PDF with a certificate', exact: true });
const placement = (page) => page.getByRole('region', { name: 'Choose signature placement', exact: true });
const editor = (page) => page.getByRole('region', { name: 'PDF editor', exact: true });

async function open(page, filename, bytes) {
  await page.locator('input[type=file]').first().setInputFiles({ name: filename, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(page.getByRole('heading', { name: filename.replace(/\.pdf$/i, ''), exact: true, level: 1 })).toBeVisible();
}

async function unlock(dialog, file, password) {
  await dialog.getByLabel('Certificate file (P12 or PFX)').setInputFiles(fileURLToPath(new URL(file, fixtures)));
  await dialog.getByLabel('Certificate password').fill(password);
  await button(dialog, 'Unlock certificate').click();
}

async function downloaded(page, dialog, name) {
  await expect(dialog.getByText('New signature verified on this device', { exact: true })).toBeVisible({ timeout: 16000 });
  const [download] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download signed PDF').click()]);
  expect(download.suggestedFilename()).toBe(name);
  return readFile(await download.path());
}

async function signatureMetadata(bytes) {
  const task = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
  try { return await (await task.promise).getSignatures(); }
  finally { await task.destroy(); }
}

async function evidenceCopy(evidence, name, bytes) {
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath(name), bytes);
}

test('signs two existing fields in succession, keeping the first certification and signatures', async ({ page }, evidence) => {
  test.setTimeout(60_000);
  const source = await fixture('two-signature-fields.pdf');
  await page.goto('./?lang=en');
  const unrelated = unexpectedPdfRequests(page, evidence.project.use.baseURL);
  await open(page, 'Inspection approvals.pdf', source);
  await (await readerPdfTool(page, 'Sign with a certificate')).click();
  await placement(page).getByRole('button', { name: /Local test signature/ }).click();
  await button(placement(page), 'Choose certificate').click();
  const dialog = certificate(page);
  await unlock(dialog, 'benchmark-signing-identity.p12', 'wrong password');
  await expect(dialog.getByText(/The password did not match/)).toBeVisible();
  await expect(dialog.getByLabel('Certificate password')).toHaveValue('');
  await dialog.getByLabel('Certificate password').fill('specimen-cert-420');
  await button(dialog, 'Unlock certificate').click();
  await expect(dialog.getByText('Strata Lab Approver', { exact: true })).toBeVisible();
  await dialog.getByLabel('Signature permissions').selectOption('2');
  await dialog.getByLabel('Signing reason (optional)').fill('Approved inspection handover');
  await button(dialog, 'Sign PDF').click();
  const first = await downloaded(page, dialog, 'Inspection approvals.signed.pdf');
  expect(first.subarray(0, source.length)).toEqual(source);
  expect((await PDFDocument.load(first)).catalog.get(PDFName.of('Version'))).toBe(PDFName.of('1.7'));
  const [earlier] = await signatureMetadata(first);
  expect(earlier.subFilter).toBe('ETSI.CAdES.detached');
  expect(earlier.coversWholeDocument).toBe(true);
  expect(earlier.reason).toBe('Approved inspection handover');
  await evidenceCopy(evidence, 'signing-source.pdf', source);
  await evidenceCopy(evidence, 'first-certification.pdf', first);

  await button(dialog, 'Open signed PDF').click();
  await expect(page.getByRole('heading', { name: 'Inspection approvals.signed', exact: true, level: 1 })).toBeVisible();
  await (await readerPdfTool(page, 'Sign with a certificate')).click();
  await placement(page).getByRole('button', { name: /Second approval/ }).click();
  await button(placement(page), 'Choose certificate').click();
  await unlock(dialog, 'unicode-ec-identity.p12', '现场 Pass 26');
  await expect(dialog.getByText('林薇', { exact: true })).toBeVisible();
  await expect(dialog.getByLabel('Signature permissions')).toHaveCount(0);
  await button(dialog, 'Sign PDF').click();
  const second = await downloaded(page, dialog, 'Inspection approvals.signed.pdf');
  expect(second.subarray(0, first.length)).toEqual(first);
  const signatures = await signatureMetadata(second);
  expect(signatures).toHaveLength(2);
  expect(signatures.map(({ fieldName, signerName }) => [fieldName, signerName])).toEqual([
    ['Second approval', '林薇'], ['Local test signature', 'Strata Lab Approver'],
  ]);
  await evidenceCopy(evidence, 'both-signatures.pdf', second);
  await button(dialog, 'Open signed PDF').click();
  await button(page, 'Verify PDF signatures').click();
  const verification = page.getByRole('dialog', { name: 'Verify PDF signatures', exact: true });
  await expect(verification.getByText('Signed content verified')).toHaveCount(2);
  await expect(verification.getByText('1 later revision detected.')).toBeVisible();
  const originalSigner = verification.getByRole('article', { name: 'Strata Lab Approver', exact: true });
  await expect(originalSigner.getByText('Later changes are permitted', { exact: true })).toBeVisible();
  const change = originalSigner.getByRole('listitem').filter({ hasText: 'Second approval' });
  await expect(change.getByText('林薇', { exact: true })).toBeVisible();
  await button(change, 'Locate Second approval, Page 2').click();
  const location = page.getByRole('dialog', { name: 'Current PDF · Page 2', exact: true });
  await expect(location.locator('.pdf-signature-location')).toBeVisible();
  await button(location, 'Back to signature review').click();
  await expect(change).toBeVisible();
  expect(unrelated).toEqual([]);
});

test('places a visible certificate signature on a rotated page with a nonzero crop box', async ({ page }, evidence) => {
  const pdf = await PDFDocument.load(await fixture('handover-without-signature.pdf'));
  pdf.getPage(1).setRotation(degrees(90));
  pdf.getPage(1).setCropBox(42, 80, 528, 610);
  const source = await pdf.save();
  await page.goto('./?lang=en');
  await open(page, 'Rotated handover.pdf', source);
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  const search = finder.getByRole('combobox');
  await search.fill('sign with a p12 certificate');
  await expect(finder.getByRole('option', { name: /Sign with a certificate/ })).toBeVisible();
  await search.press('Enter');
  await button(editor(page), 'Page 2').click();
  await button(placement(page), 'Place a signature box').click();
  await button(editor(page), 'Place in the middle').click();
  await button(placement(page), 'Choose certificate').click();
  const dialog = certificate(page);
  await unlock(dialog, 'unicode-ec-identity.p12', '现场 Pass 26');
  await expect(dialog.getByText('林薇', { exact: true })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('signature-identity.png') });
  await button(dialog, 'Sign PDF').click();
  const signed = await downloaded(page, dialog, 'Rotated handover.signed.pdf');
  expect(signed.subarray(0, source.length)).toEqual(Buffer.from(source));
  const [proof] = await signatureMetadata(signed);
  expect(proof.signerName).toBe('林薇');
  const output = await PDFDocument.load(signed);
  expectMergedSignature(output);
  expect(output.getPage(1).getRotation().angle).toBe(90);
  expect(output.getPage(1).getCropBox()).toEqual({ x: 42, y: 80, width: 528, height: 610 });
  await evidenceCopy(evidence, 'rotated-source.pdf', source);
  await evidenceCopy(evidence, 'rotated-signed.pdf', signed);
  await button(dialog, 'Open signed PDF').click();
  await button(page, 'Verify PDF signatures').click();
  const verification = page.getByRole('dialog', { name: 'Verify PDF signatures', exact: true });
  await button(verification, 'Locate 林薇, Page 2').click();
  const location = page.getByRole('dialog', { name: 'Current PDF · Page 2', exact: true });
  const overlay = location.locator('.pdf-signature-location');
  await expect(overlay).toBeVisible();
  const box = await overlay.boundingBox();
  expect(box.width).toBeGreaterThan(box.height * 2.8);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('review-rotated-signature-location.png') });
});

test('explains an expired identity, clears it, and signs without a page mark using a legacy PFX', async ({ page }, evidence) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const source = await fixture('handover-without-signature.pdf');
  await page.goto('./?lang=en');
  await open(page, 'Local draft.pdf', source);
  await (await readerPdfTool(page, 'Sign with a certificate')).click();
  await button(placement(page), 'Sign without a visible mark').click();
  await button(placement(page), 'Choose certificate').click();
  const dialog = certificate(page);
  await unlock(dialog, 'expired-identity.p12', 'specimen-cert-420');
  await expect(dialog.getByText(/This signing certificate has expired/)).toBeVisible();
  await expect(button(dialog, 'Sign PDF')).toBeDisabled();
  await button(dialog, 'Close dialog').click();
  await expect.poll(() => page.workers().filter((worker) => /certificate-signer/.test(worker.url())).length).toBe(0);
  await button(placement(page), 'Choose certificate').click();
  await unlock(dialog, 'legacy-signing-identity.pfx', 'specimen-cert-420');
  await expect(dialog.getByText('Strata Lab Approver', { exact: true })).toBeVisible();
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await button(dialog, 'Sign PDF').click();
  const signed = await downloaded(page, dialog, 'Local draft.signed.pdf');
  expect(signed.subarray(0, source.length)).toEqual(source);
  expect((await PDFDocument.load(signed)).catalog.get(PDFName.of('Version'))).toBe(PDFName.of('1.7'));
  expectMergedSignature(await PDFDocument.load(signed));
  expect(await signatureMetadata(signed)).toHaveLength(1);
  await evidenceCopy(evidence, 'invisible-source.pdf', source);
  await evidenceCopy(evidence, 'invisible-signed.pdf', signed);
});

test('includes unapplied form values when signing an editing copy', async ({ page }) => {
  await page.goto('./?lang=en');
  await open(page, 'Working handover.pdf', await fixture('two-signature-fields.pdf'));
  await button(page, 'Fill form').click();
  const form = editor(page).getByRole('group', { name: 'Fillable fields on the page' });
  await form.getByLabel('Inspection site', { exact: true }).fill('Dock 17');
  await (await editorPdfTool(page, 'Sign with a certificate')).click();
  await placement(page).getByRole('button', { name: /Local test signature/ }).click();
  await button(placement(page), 'Choose certificate').click();
  const dialog = certificate(page);
  await unlock(dialog, 'benchmark-signing-identity.p12', 'specimen-cert-420');
  await expect(dialog.getByText('Strata Lab Approver', { exact: true })).toBeVisible();
  await button(dialog, 'Sign PDF').click();
  const signed = await downloaded(page, dialog, 'Working handover.signed.pdf');
  expect((await PDFDocument.load(signed)).getForm().getTextField('Site').getText()).toBe('Dock 17');
  expect(await signatureMetadata(signed)).toHaveLength(1);
});
