import { expect, test } from '@playwright/test';
import { shake256 } from '@noble/hashes/sha3.js';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  decodePDFRawStream, defaultTextFieldAppearanceProvider, PDFArray, PDFDict, PDFDocument,
  PDFHexString, PDFName, PDFRawStream, PDFString, setDashPattern, StandardFonts,
} from 'pdf-lib';
import { signatureFixtures } from '../pdf-certificate-fixture.mjs';
import { staleFormAppearancePdf } from '../pdf-fixed-form-appearance-fixture.mjs';
import { calculatedFormPdf, fillableWorkOrderPdf, numericFormPdf } from '../pdf-fixture.mjs';
import { contentOperations } from '../../src/pdf/content-stream.js';
import { openQpdf } from '../../src/pdf/qpdf-engine.js';
import { editorPdfTool, unexpectedPdfRequests } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const controls = (page) => page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
const panel = (page) => page.getByRole('region', { name: 'Fill forms', exact: true });
const activePage = (page) => page.locator('.edit-page-list [aria-current=page]');
const field = (page, name) => controls(page).getByLabel(name, { exact: true });
const evidence = process.env.STRATA_FILL_EVIDENCE;

async function open(page) {
  const source = await fillableWorkOrderPdf();
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Local service request.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source),
  });
  await button(page, 'Fill form').click();
  await expect(field(page, 'Applicant')).toHaveValue('Initial draft');
  return source;
}

async function download(page, name, activate = () => button(page, 'Download PDF').click()) {
  const pending = page.waitForEvent('download');
  await activate();
  const output = await pending;
  const bytes = await readFile(await output.path());
  if (evidence && name) await writeFile(join(evidence, name), bytes);
  return PDFDocument.load(bytes);
}

async function discardEditedPdf(page) {
  await button(page, 'Close file').click();
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
  await button(discard, 'Discard changes').click();
}

async function capture(page, name) {
  if (evidence) await page.screenshot({ path: join(evidence, name), animations: 'disabled' });
}

test('undoes ordinary form appearances while keeping an earlier page edit', async ({ page }) => {
  const source = await readFile(new URL('../fixtures/pdf-document-properties/plain-classic.pdf', import.meta.url));
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Local inspection.pdf', mimeType: 'application/pdf', buffer: source });
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  await (await editorPdfTool(page, 'Organize pages')).click();
  await button(editor, 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await button(overview, 'Page 2').click();
  await button(overview, 'Rotate right').click();
  await expect(button(overview, 'Undo page operation')).toBeEnabled();
  await button(overview, 'Return to editing').click();
  await button(editor.locator('.edit-page-list'), 'Page 1').click();
  await (await editorPdfTool(page, 'Forms')).click();
  const input = panel(page).getByLabel('Project name', { exact: true });
  const apply = button(panel(page), 'Apply all fields');

  async function record(expected) {
    await expect(input).toHaveValue(expected);
    const pdf = await download(page);
    expect(pdf.getPages().map((sheet) => sheet.getRotation().angle)).toEqual([0, 90]);
    const field = pdf.getForm().getTextField('Project name');
    expect(field.getText()).toBe(expected);
    const stream = pdf.context.lookup(field.acroField.getWidgets()[0].getNormalAppearance(), PDFRawStream);
    return Buffer.from(decodePDFRawStream(stream).decode());
  }
  async function fill(value) {
    await input.fill(value);
    await apply.click();
    await expect(apply).toHaveCount(0);
  }
  const original = await record('Old value');
  await fill('Verified answer 017');
  const first = await record('Verified answer 017');
  await fill('Later answer 094');
  const latest = await record('Later answer 094');
  expect(latest).not.toEqual(first);

  await button(editor, 'Undo PDF edit').click();
  expect(await record('Verified answer 017')).toEqual(first);
  await button(editor, 'Redo PDF edit').click();
  expect(await record('Later answer 094')).toEqual(latest);
  await button(editor, 'Undo PDF edit').click();
  await expect(input).toHaveValue('Verified answer 017');
  await button(editor, 'Undo PDF edit').click();
  expect(await record('Old value')).toEqual(original);

  await button(editor, 'Undo PDF edit').click();
  const [base] = await Promise.all([page.waitForEvent('download'), button(editor, 'Download PDF').click()]);
  expect(await readFile(await base.path())).toEqual(source);
});

async function checkLinkedFormHistory(page, proof, attachmentBytes, lowerSize, upperSize, localizedValues) {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const name = PDFName.of;
  const label = 'Dispatch code';
  const inputPdf = await PDFDocument.load(await staleFormAppearancePdf({ pending: false }), { updateMetadata: false });
  const font = await inputPdf.embedFont(StandardFonts.Helvetica);
  const linked = inputPdf.getForm().getTextField(label);
  linked.setAlignment(2);
  linked.addToPage(inputPdf.getPage(1), { x: 34, y: 73, width: 236, height: 32, borderWidth: 0, font });
  linked.updateAppearances(font);
  linked.acroField.dict.delete(name('Q'));
  const attachment = shake256(new TextEncoder().encode('ordinary linked dispatch form fixture'), { dkLen: attachmentBytes });
  await inputPdf.attach(attachment, 'Dispatch evidence.bin', { mimeType: 'application/octet-stream' });
  const source = Buffer.from(await inputPdf.save({ useObjectStreams: false, updateFieldAppearances: false }));
  expect(source.byteLength).toBeGreaterThan(lowerSize);
  expect(source.byteLength).toBeLessThan(upperSize);
  if (evidence) await writeFile(proof.outputPath('linked-form-source.pdf'), source);
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles({ name: 'Linked dispatch form.pdf', mimeType: 'application/pdf', buffer: source });
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  await (await editorPdfTool(page, 'Organize pages')).click();
  await button(editor, 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await button(overview, 'Page 2').click();
  await button(overview, 'Rotate right').click();
  await expect(button(overview, 'Undo page operation')).toBeEnabled();
  await button(overview, 'Return to editing').click();
  await button(editor.locator('.edit-page-list'), 'Page 1').click();
  await (await editorPdfTool(page, 'Forms')).click();
  const input = panel(page).getByLabel(label, { exact: true });
  const apply = button(panel(page), 'Apply all fields');
  const fill = async (value) => {
    await input.fill(value);
    await apply.click();
    await expect(apply).toHaveCount(0, { timeout: localizedValues ? 22_000 : 5_000 });
  };

  async function record(stage, value) {
    await expect(input).toHaveValue(value);
    const [output] = await Promise.all([page.waitForEvent('download'), button(editor, 'Download PDF').click()]);
    const bytes = await readFile(await output.path());
    if (evidence) await writeFile(proof.outputPath(stage + '.pdf'), bytes);
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(pdf.getPages().map((sheet) => sheet.getRotation().angle)).toEqual([0, 90]);
    const form = pdf.getForm();
    const field = form.getTextField(label);
    expect(field.getText()).toBe(value);
    expect(String(form.acroForm.dict.get(name('Q')))).toBe('2');
    expect(field.acroField.dict.has(name('Q'))).toBe(false);
    expect(form.getTextField('Retained ID').getText()).toBe('00073');
    const widgets = field.acroField.getWidgets();
    const references = widgets.map((widget) => widget.getNormalAppearance());
    expect(references).toHaveLength(2);
    expect(new Set(references).size).toBe(2);
    return references.map((ref) => {
      const stream = pdf.context.lookup(ref, PDFRawStream);
      const content = new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode());
      if (localizedValues) {
        const fonts = stream.dict.lookup(name('Resources'), PDFDict).lookup(name('Font'), PDFDict);
        expect(fonts.values().some((fontRef) => pdf.context.lookup(fontRef, PDFDict).has(name('ToUnicode')))).toBe(true);
        return content;
      }
      const operators = [...contentOperations(content)];
      const text = operators.find(({ value }) => value === 'Tj').operands[0];
      const encoded = content.slice(text.at, text.end);
      const position = operators.find(({ value }) => value === 'Td').operands[0];
      const value = encoded.startsWith('<') ? PDFHexString.of(encoded.slice(1, -1)) : PDFString.of(encoded.slice(1, -1));
      return { value: value.decodeText(), x: Number(position.value) };
    });
  }

  await expect(input).toHaveValue('APPROVED-042');
  const [firstValue, secondValue] = localizedValues ?? ['FIRST-SHIFT-301', 'LATEST-004'];
  await fill(firstValue);
  const first = await record('linked-form-first', firstValue);
  await fill(secondValue);
  const second = await record('linked-form-second', secondValue);
  if (!localizedValues) {
    expect(first.every(({ x, value }) => x > 115 && value === firstValue)).toBe(true);
    expect(second.every(({ x, value }, index) => x > first[index].x && value === secondValue)).toBe(true);
  }

  await button(editor, 'Undo PDF edit').click();
  expect(await record('linked-form-undo', firstValue)).toEqual(first);
  await button(editor, 'Redo PDF edit').click();
  expect(await record('linked-form-redo', secondValue)).toEqual(second);
  await button(editor, 'Undo PDF edit').click();
  await expect(input).toHaveValue(firstValue);
  await button(editor, 'Undo PDF edit').click();
  await expect(input).toHaveValue('APPROVED-042');
  await button(editor, 'Undo PDF edit').click();
  const [original] = await Promise.all([page.waitForEvent('download'), button(editor, 'Download PDF').click()]);
  expect(await readFile(await original.path())).toEqual(source);
}

test('keeps a larger right-aligned linked form exact across native undo and redo', async ({ page }, proof) => {
  await checkLinkedFormHistory(page, proof, 1_310_720, 1024 * 1024, 2 * 1024 * 1024);
});

test('keeps a layered right-aligned linked form exact across native undo and redo', async ({ page }, proof) => {
  await checkLinkedFormHistory(page, proof, 2_110_000, 2 * 1024 * 1024, 3 * 1024 * 1024);
});

test('keeps Chinese and Japanese text visible through linked form undo and redo above 2 MiB', async ({ page }, proof) => {
  await checkLinkedFormHistory(page, proof, 2_122_000, 2 * 1024 * 1024, 3 * 1024 * 1024, ['収録完了-708', '档案核准-319']);
});

test('keeps document-default alignment through form apply, download and undo', async ({ page }, proof) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1920, height: 960 });
  const source = Buffer.from(await staleFormAppearancePdf({ pending: false, alignment: 'document' }));
  async function openForm(bytes) {
    await page.goto('./?lang=en');
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'Dispatch form.pdf', mimeType: 'application/pdf', buffer: bytes,
    });
    await button(page, 'Fill form').click();
    return field(page, 'Dispatch code');
  }
  async function saveForm(file) {
    const [output] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
    const bytes = await readFile(await output.path());
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath(file), bytes);
    return bytes;
  }
  const input = await openForm(source);
  await expect(input).toHaveValue('APPROVED-042');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('document-align-source.pdf'), source);
  await input.fill('EXPECTED-731');
  await button(panel(page), 'Apply all fields').click();
  await expect(button(panel(page), 'Apply all fields')).toHaveCount(0);
  const saved = await saveForm('document-align-saved.pdf');
  const pdf = await PDFDocument.load(saved, { updateMetadata: false });
  const form = pdf.getForm();
  const updated = form.getTextField('Dispatch code');
  expect(updated.getText()).toBe('EXPECTED-731');
  expect(form.getTextField('Retained ID').getText()).toBe('00073');
  expect(form.getTextField('Inspection note').getText()).toBe('Valve released 042');
  const stream = pdf.context.lookup(updated.acroField.getWidgets()[0].getNormalAppearance());
  expect(stream).toBeInstanceOf(PDFRawStream);
  const appearance = new TextDecoder().decode(decodePDFRawStream(stream).decode());
  const position = [...appearance.matchAll(/(-?\d+(?:\.\d+)?)\s+-?\d+(?:\.\d+)?\s+(?:Tm|Td)\b/gu)].at(-1);
  expect.soft(Number(position?.[1])).toBeGreaterThan(130);
  await button(page, 'Undo PDF edit').click();
  await expect(input).toHaveValue('APPROVED-042');
  expect(await saveForm('document-align-undo.pdf')).toEqual(source);
  await expect(await openForm(saved)).toHaveValue('EXPECTED-731');
});

test('restores aligned PDF defaults and preserves their positions through download, undo, redo and reopen', async ({ page }, proof) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  const edited = await PDFDocument.load(await staleFormAppearancePdf({ pending: false }), { updateMetadata: false });
  const name = PDFName.of;
  const originalForm = edited.getForm();
  originalForm.getTextField('Dispatch code').acroField.dict.set(name('DV'), PDFHexString.fromText('DEFAULT-384'));
  originalForm.getTextField('Retained ID').acroField.dict.set(name('DV'), PDFHexString.fromText('00154'));
  const source = Buffer.from(await edited.save({ useObjectStreams: false, updateFieldAppearances: false }));
  await writeFile(proof.outputPath('reset-alignment-source.pdf'), source);

  async function openForm(bytes) {
    await page.goto('./?lang=en');
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'Dispatch defaults.pdf', mimeType: 'application/pdf', buffer: bytes,
    });
    await button(page, 'Fill form').click();
  }
  async function save(name) {
    const pending = page.waitForEvent('download');
    await button(page, 'Download PDF').click();
    const output = proof.outputPath('reset-alignment-' + name + '.pdf');
    await (await pending).saveAs(output);
    return readFile(output);
  }
  function appearanceX(pdf, field) {
    const stream = pdf.context.lookup(field.acroField.getWidgets()[0].getNormalAppearance(), PDFRawStream);
    const program = new TextDecoder().decode(decodePDFRawStream(stream).decode());
    const position = [...program.matchAll(/(-?\d+(?:\.\d+)?)\s+-?\d+(?:\.\d+)?\s+Td\b/gu)].at(-1);
    return Number(position?.[1]);
  }

  await openForm(source);
  await expect(field(page, 'Dispatch code')).toHaveValue('APPROVED-042');
  await button(panel(page), 'Restore defaults').click();
  const review = page.getByRole('dialog', { name: 'Restore form defaults', exact: true });
  await expect(review.getByRole('checkbox', { name: 'Restore Dispatch code', exact: true })).toBeChecked();
  await expect(review.getByRole('checkbox', { name: 'Restore Retained ID', exact: true })).toBeChecked();
  await review.getByRole('checkbox', { name: 'Restore Inspection note', exact: true }).uncheck();
  await button(review, 'Apply reset').click();
  await expect(review).toHaveCount(0);
  await expect(field(page, 'Dispatch code')).toHaveValue('DEFAULT-384');
  const saved = await save('applied');
  const result = await PDFDocument.load(saved, { updateMetadata: false });
  const form = result.getForm();
  const text = form.getTextField('Dispatch code');
  expect(text.getText()).toBe('DEFAULT-384');
  expect(text.acroField.dict.get(name('DV')).decodeText()).toBe('DEFAULT-384');
  expect(text.acroField.dict.has(name('Q'))).toBe(false);
  expect(form.acroForm.dict.lookup(name('Q')).asNumber()).toBe(2);
  expect.soft(appearanceX(result, text)).toBeGreaterThan(130);
  const left = form.getTextField('Retained ID');
  expect(left.getText()).toBe('00154');
  expect(appearanceX(result, left)).toBe(0);
  expect(form.getTextField('Inspection note').getText()).toBe('Valve released 042');

  await button(page, 'Undo PDF edit').click();
  await expect(field(page, 'Dispatch code')).toHaveValue('APPROVED-042');
  expect(await save('undo')).toEqual(source);
  await button(page, 'Redo PDF edit').click();
  await expect(field(page, 'Dispatch code')).toHaveValue('DEFAULT-384');
  const redone = await PDFDocument.load(await save('redo'), { updateMetadata: false });
  expect(appearanceX(redone, redone.getForm().getTextField('Dispatch code'))).toBe(appearanceX(result, text));
  await openForm(saved);
  await expect(field(page, 'Dispatch code')).toHaveValue('DEFAULT-384');
  const reopened = await PDFDocument.load(await save('reopened'), { updateMetadata: false });
  expect(appearanceX(reopened, reopened.getForm().getTextField('Dispatch code'))).toBe(appearanceX(result, text));
});

for (const locale of [
  { id: 'fr', dir: 'ltr', fill: 'Remplir le formulaire', tools: 'Outils de modification du PDF', forms: 'Formulaires',
    pageFields: 'Champs à remplir sur la page', list: 'Liste des champs', scope: 'Afficher les champs',
    current: 'Page actuelle ({one})', linked: 'Pages {one} et {three}', required: '{one} champ obligatoire restant', count: '{two} champs modifiés',
    readOnly: 'Champ en lecture seule', pending: 'Saisies en attente d’application', apply: 'Appliquer tous les champs',
    changes: 'Modifications à télécharger', download: 'Télécharger le PDF' },
  { id: 'ar', dir: 'rtl', fill: 'تعبئة النموذج', tools: 'أدوات تحرير PDF', forms: 'النماذج',
    pageFields: 'الحقول القابلة للتعبئة في الصفحة', list: 'قائمة الحقول', scope: 'عرض الحقول',
    current: 'الصفحة الحالية ({one})', linked: 'الصفحات {one} و{three}', required: 'الحقول الإلزامية المتبقية ({one})', count: 'الحقول المعدّلة ({two})',
    readOnly: 'حقل للقراءة فقط', pending: 'إدخالات النموذج بانتظار التطبيق', apply: 'تطبيق جميع الحقول',
    changes: 'تغييرات بانتظار التنزيل', download: 'تنزيل PDF' },
]) {
  test('fills and applies a localized PDF form without changing its stored values in ' + locale.id, async ({ page }) => {
    const source = await fillableWorkOrderPdf();
    await page.goto('./?lang=' + locale.id);
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'Local service request.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source),
    });
    await button(page, locale.fill).click();
    await expect(page.locator('html')).toHaveAttribute('dir', locale.dir);
    const numbers = await page.evaluate((id) => {
      const number = new Intl.NumberFormat(id).format;
      return { one: number(1), two: number(2), three: number(3) };
    }, locale.id);
    const withNumbers = (label) => label.replace(/\{(one|two|three)\}/gu, (_, key) => numbers[key]);
    const toolbox = page.getByRole('navigation', { name: locale.tools, exact: true });
    await expect(button(toolbox, locale.forms)).toBeVisible();
    const overlay = page.getByRole('group', { name: locale.pageFields, exact: true });
    const applicant = overlay.getByLabel('Applicant', { exact: true });
    await expect(applicant).toHaveValue('Initial draft');
    await applicant.clear();
    await button(page, withNumbers(locale.required)).click();
    await expect(applicant).toBeFocused();
    await applicant.fill('Camille 00017');
    await overlay.getByLabel('Processing', { exact: true }).selectOption('Expedited');
    await expect(page.getByText(locale.pending, { exact: true })).toBeVisible();
    await expect(page.getByText(withNumbers(locale.count), { exact: true })).toBeVisible();
    await button(page, locale.list).click();
    const scope = page.getByRole('combobox', { name: locale.scope, exact: true });
    await expect(scope.locator('option[value=page]')).toHaveText(withNumbers(locale.current));
    await scope.selectOption('page');
    await expect(page.getByText(locale.readOnly, { exact: true })).toBeVisible();
    await expect(page.locator('.pdf-form-field').filter({ has: page.getByLabel('Applicant', { exact: true }) })
      .getByText(withNumbers(locale.linked), { exact: true })).toBeVisible();
    const followUp = page.locator('.pdf-form-field').getByRole('checkbox', { name: 'Needs follow-up', exact: true });
    await expect(followUp).not.toBeChecked();
    await followUp.check();

    await button(page, locale.apply).click();
    await expect(page.getByText(locale.changes, { exact: true })).toBeVisible();
    await expect(page.getByText(locale.pending, { exact: true })).toHaveCount(0);
    const pdf = await download(page, null, () => button(page, locale.download).click());
    const form = pdf.getForm();
    expect(form.getTextField('Applicant').getText()).toBe('Camille 00017');
    expect(form.getTextField('Applicant').acroField.getWidgets()).toHaveLength(2);
    expect(form.getDropdown('Processing').getSelected()).toEqual(['Expedited']);
    expect(form.getCheckBox('Needs follow-up').isChecked()).toBe(true);
    expect(form.getTextField('Case identifier').getText()).toBe('AUTO-017');
    expect(form.getTextField('Case identifier').isReadOnly()).toBe(true);
    expect(pdf.getPage(2).getRotation().angle).toBe(90);
  });
}

test('keeps the paper large and field drafts in reach while changing PDF tools', async ({ page }, run) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(10_000);
  const source = await open(page);
  await writeFile(run.outputPath('focus-source.pdf'), source);
  const toolbar = page.getByRole('navigation', { name: 'PDF editing tools', exact: true });
  const toggle = button(toolbar, 'Editing tools');
  const paper = page.locator('.edit-sheet');
  const applicant = field(page, 'Applicant');
  const draft = '林晓 · Room 204';
  await expect.poll(async () => (await paper.boundingBox())?.height).toBeGreaterThan(650);
  const desktop = await paper.boundingBox();
  await expect(button(toolbar, 'Edit text')).toBeVisible();
  await expect(button(page, 'Open file')).toBeVisible();
  await expect(button(page, 'Download PDF')).toBeVisible();
  await expect(button(toolbar, 'Design form')).toBeHidden();
  await page.screenshot({ path: run.outputPath('focus-desktop.png') });

  await applicant.fill(draft);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const other = button(toolbar.getByRole('group', { name: 'Fill and sign', exact: true }), 'Design form');
  await other.focus();
  const expanded = await paper.boundingBox();
  expect(Math.abs(expanded.height - desktop.height)).toBeLessThan(2);
  expect(Math.abs(expanded.y - desktop.y)).toBeLessThan(2);
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(applicant).toHaveValue(draft);

  await page.keyboard.press('Control+/');
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox', { name: 'Search PDF tools' }).fill('Replace original text');
  await expect(finder.getByRole('option', { name: 'Edit text' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(button(page, 'Find PDF tools')).toBeFocused();
  await page.setViewportSize({ width: 800, height: 820 });
  await expect(applicant).toHaveValue(draft);
  let tablet;
  await expect.poll(async () => {
    tablet = await paper.boundingBox();
    return Number.isFinite(tablet?.y);
  }).toBe(true);
  await expect(page.getByRole('complementary', { name: 'Edit page navigation' })).toBeHidden();
  await toggle.click();
  await expect(other).toBeVisible();
  await expect.poll(async () => {
    const bounds = await paper.boundingBox();
    return bounds ? Math.abs(bounds.y - tablet.y) : Infinity;
  }).toBeLessThan(2);
  await page.keyboard.press('Escape');
  await button(toolbar, 'Open page list').click();
  await button(page.locator('.edit-page-list'), 'Page 3').click();
  await expect(applicant).toHaveValue(draft);

  await toggle.click();
  await page.setViewportSize({ width: 320, height: 820 });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(applicant).toHaveValue(draft);
  await expect(page.locator('.language-picker summary')).toBeInViewport({ ratio: 1 });
  await expect(button(page, 'Open file')).toBeInViewport({ ratio: 1 });
  const workspaces = page.getByRole('navigation', { name: 'Workspaces', exact: true });
  const tools = workspaces.locator('.discovery-compact-nav > summary');
  await expect(tools).toBeInViewport({ ratio: 1 });
  await tools.press('Enter');
  for (const entrance of [workspaces.getByRole('link', { name: 'All tools', exact: true }), button(workspaces, 'Diagram Studio'),
    workspaces.getByRole('link', { name: 'LaTeX workbench', exact: true })]) {
    await expect(entrance).toBeInViewport({ ratio: 1 });
    await entrance.click({ trial: true });
  }
  await tools.press('Enter');
  await expect(button(workspaces, 'Diagram Studio')).toBeHidden();
  const navigation = await workspaces.boundingBox();
  const heading = await page.locator('.document-heading').boundingBox();
  expect(navigation.y + navigation.height).toBeLessThanOrEqual(heading.y);
  await button(page, 'Find PDF tools').click();
  await finder.getByRole('combobox', { name: 'Search PDF tools' }).fill('password');
  await expect(finder.getByRole('option', { name: 'PDF password protection' })).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  const zoom = page.getByLabel('Page zoom', { exact: true });
  await expect(zoom).toHaveValue('width');
  await zoom.selectOption('page');
  const narrow = await paper.boundingBox();
  await page.screenshot({ path: run.outputPath('focus-narrow.png') });
  await toggle.click();
  const design = button(toolbar, 'Design form');
  await expect(design).toBeInViewport();
  await page.screenshot({ path: run.outputPath('focus-tools-narrow.png') });
  await design.click();
  await button(page.getByRole('region', { name: 'Design fillable form' }), 'Try filling').click();
  await expect(applicant).toHaveValue(draft);
  await expect(zoom).toHaveValue('page');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  const pending = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  const downloaded = run.outputPath('focus-filled.pdf');
  await (await pending).saveAs(downloaded);
  const pdf = await PDFDocument.load(await readFile(downloaded), { updateMetadata: false });
  const form = pdf.getForm();
  expect(form.getTextField('Applicant').getText()).toBe(draft);
  expect(form.getTextField('Applicant').acroField.getWidgets()).toHaveLength(2);
  expect(form.getTextField('Case identifier').getText()).toBe('AUTO-017');
  expect(pdf.getPage(2).getRotation().angle).toBe(90);
  await writeFile(run.outputPath('focus-metrics.json'), JSON.stringify({ desktop, expanded, tablet, narrow }, null, 2));
});

test('recalculates both totals while filling and saves, undoes, redoes and resets them together', async ({ page }, run) => {
  test.setTimeout(80_000);
  const source = await calculatedFormPdf();
  await writeFile(run.outputPath('calculation-source.pdf'), source);
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Order totals.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source) });
  await button(page, 'Fill form').click();
  const units = field(page, 'Units');
  await units.click();
  await units.fill('12');
  const summary = panel(page).getByRole('region', { name: 'Calculated results', exact: true });
  await expect(summary.getByText('14.814,00 €', { exact: true })).toBeVisible();
  await expect(summary.getByText('14.816,75 €', { exact: true })).toBeVisible();
  const orderOutput = controls(page).locator('output[aria-label="Order total"]');
  await expect(orderOutput).toHaveText('14.816,75 €');
  await button(page.locator('.edit-page-list'), 'Page 2').click();
  await expect(orderOutput).toHaveText('14.816,75 €');
  await page.screenshot({ path: run.outputPath('calculation-linked-preview.png') });

  async function save(name) {
    const pending = page.waitForEvent('download');
    await button(page, 'Download PDF').click();
    const file = run.outputPath(name + '.pdf');
    await (await pending).saveAs(file);
    const bytes = await readFile(file);
    if (name === 'calculation-undone') expect(bytes).toEqual(Buffer.from(source));
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    const form = pdf.getForm();
    expect(form.getTextField('Order total').isReadOnly()).toBe(true);
    expect(form.getTextField('Order total').acroField.getWidgets()).toHaveLength(2);
    expect(pdf.getPage(1).getRotation().angle).toBe(90);
    expect(form.getTextField('Order reference').getText()).toBe('000071');
    return ['Units', 'Line subtotal', 'Order total'].map((name) => form.getTextField(name).getText());
  }

  expect(await save('calculation-edited')).toEqual(['12', '14814', '14816.75']);
  await expect(orderOutput).toHaveCount(0);
  await button(page, 'Undo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeEnabled();
  expect(await save('calculation-undone')).toEqual(['10', '12345', '12347.75']);
  await button(page, 'Redo PDF edit').click();
  await expect(button(page, 'Redo PDF edit')).toBeDisabled();
  expect(await save('calculation-redone')).toEqual(['12', '14814', '14816.75']);
  await button(panel(page), 'Restore defaults').click();
  const reset = page.getByRole('dialog', { name: 'Restore form defaults' });
  await expect(reset.getByRole('checkbox', { name: 'Restore Order total', exact: true })).toHaveCount(0);
  await expect(reset.getByRole('checkbox', { name: 'Restore Units', exact: true })).toBeChecked();
  const labels = await reset.locator('.form-reset-rows input:checked').evaluateAll((inputs) => inputs.map((input) => input.ariaLabel));
  for (const label of labels) {
    if (label !== 'Restore Units') await reset.getByRole('checkbox', { name: label, exact: true }).uncheck();
  }
  await expect(reset.getByRole('region', { name: 'Calculated results' })).toContainText('12.347,75 €');
  await button(reset, 'Apply reset').click();
  await expect(reset).toHaveCount(0);
  expect(await save('calculation-reset')).toEqual(['10', '12345', '12347.75']);
});

async function verifyDerivedResetTotal(page, proof, { borderWidth, alignment, key, expectedX, dash }) {
  await page.setViewportSize({ width: 1440, height: 960 });
  const input = await PDFDocument.load(await calculatedFormPdf(), { updateMetadata: false });
  if (dash) {
    const date = new Date('2024-01-01T00:00:00.000Z');
    input.setCreationDate(date);
    input.setModificationDate(date);
  }
  const name = PDFName.of;
  const inputForm = input.getForm();
  const font = await input.embedFont(StandardFonts.Helvetica);
  const units = inputForm.getTextField('Units');
  units.setText('12');
  units.setAlignment(0);
  units.updateAppearances(font);
  const subtotal = inputForm.getTextField('Line subtotal');
  subtotal.setText('14814');
  subtotal.setAlignment(alignment);
  const border = subtotal.acroField.getWidgets()[0].getOrCreateBorderStyle();
  border.setWidth(borderWidth);
  if (dash) {
    border.dict.set(name('S'), name('D'));
    border.dict.set(name('D'), input.context.obj(dash));
  }
  subtotal.updateAppearances(font, dash ? (field, widget, face) =>
    defaultTextFieldAppearanceProvider(field, widget, face).map((operator) =>
      operator.name === 'd' ? setDashPattern(dash, 0) : operator) : undefined);
  subtotal.acroField.dict.delete(name('Q'));
  subtotal.acroField.dict.lookup(name('AA')).delete(name('F'));
  const total = inputForm.getTextField('Order total');
  total.setText('14.816,75 €');
  total.setAlignment(0);
  total.updateAppearances(font);
  total.acroField.setValue(PDFHexString.fromText('14816.75'));
  inputForm.acroForm.dict.set(name('Q'), input.context.obj(alignment));
  const source = Buffer.from(await input.save({ useObjectStreams: false, updateFieldAppearances: false }));
  await writeFile(proof.outputPath(key + '-source.pdf'), source);

  async function openForm(bytes) {
    await page.goto('./?lang=en');
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'Calculated order.pdf', mimeType: 'application/pdf', buffer: bytes,
    });
    await button(page, 'Fill form').click();
  }
  async function save(slot) {
    const pending = page.waitForEvent('download');
    await button(page, 'Download PDF').click();
    const file = proof.outputPath(key + '-' + slot + '.pdf');
    await (await pending).saveAs(file);
    return readFile(file);
  }
  async function readTotal(bytes) {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    const form = pdf.getForm();
    const line = form.getTextField('Line subtotal');
    expect(line.isReadOnly()).toBe(true);
    expect(line.acroField.dict.has(name('Q'))).toBe(false);
    expect(form.acroForm.dict.lookup(name('Q')).asNumber()).toBe(alignment);
    expect(form.getTextField('Units').getText()).toBe('10');
    expect(line.getText()).toBe('12345');
    expect(form.getTextField('Order total').getText()).toBe('12347.75');
    expect(form.getTextField('Order reference').getText()).toBe('000071');
    const stream = pdf.context.lookup(line.acroField.getWidgets()[0].getNormalAppearance(), PDFRawStream);
    const program = new TextDecoder().decode(decodePDFRawStream(stream).decode());
    if (dash) {
      const style = line.acroField.getWidgets()[0].getBorderStyle().dict;
      expect(style.lookup(name('S')).asString()).toBe('/D');
      expect(style.lookup(name('D'), PDFArray).asArray().map((amount) => amount.asNumber())).toEqual(dash);
      const applied = program.match(/\[([^\]]+)\]\s*0\s+d\b/u);
      expect(applied?.[1].trim().split(/\s+/u).map(Number)).toEqual(dash);
    }
    const position = [...program.matchAll(/(-?\d+(?:\.\d+)?)\s+-?\d+(?:\.\d+)?\s+Td\b/gu)].at(-1);
    return { x: Number(position?.[1]), program };
  }
  await openForm(source);
  await expect(field(page, 'Units')).toHaveValue('12');
  await button(panel(page), 'Restore defaults').click();
  const review = page.getByRole('dialog', { name: 'Restore form defaults', exact: true });
  await expect(review.getByRole('checkbox', { name: 'Restore Line subtotal', exact: true })).toHaveCount(0);
  await button(review, 'Deselect all').click();
  await review.getByRole('checkbox', { name: 'Restore Units', exact: true }).check();
  await expect(review.getByRole('region', { name: 'Calculated results' })).toContainText('12345');
  await button(review, 'Apply reset').click();
  await expect(review).toHaveCount(0);
  await expect(field(page, 'Units')).toHaveValue('10');
  const saved = await save('applied');
  const written = await readTotal(saved);
  if (expectedX === undefined) expect.soft(written.x).toBeGreaterThan(100);
  else expect.soft(written.x).toBeCloseTo(expectedX, 2);
  await button(page, 'Undo PDF edit').click();
  await expect(field(page, 'Units')).toHaveValue('12');
  expect(await save('undo')).toEqual(source);
  await button(page, 'Redo PDF edit').click();
  await expect(field(page, 'Units')).toHaveValue('10');
  expect(await readTotal(await save('redo'))).toEqual(written);
  await openForm(saved);
  await expect(field(page, 'Units')).toHaveValue('10');
  expect(await readTotal(await save('reopened'))).toEqual(written);
}

test('keeps derived reset totals aligned after download, undo, redo and reopen', async ({ page }, proof) => {
  test.setTimeout(65_000);
  await verifyDerivedResetTotal(page, proof, { borderWidth: 0, alignment: 2, key: 'derived-reset' });
});

for (const variant of [
  { name: 'right', alignment: 2, expectedX: 109.16 },
  { name: 'center', alignment: 1, expectedX: 55.38 },
]) {
  test('keeps bordered PDF subtotal ' + variant.name + ' alignment through reset and history', async ({ page }, proof) => {
    test.setTimeout(65_000);
    await verifyDerivedResetTotal(page, proof, { ...variant, borderWidth: .8, key: 'border-' + variant.name + '-reset' });
  });
}

test('keeps dashed PDF subtotal aligned through reset and history', async ({ page }, proof) => {
  test.setTimeout(65_000);
  await verifyDerivedResetTotal(page, proof, {
    alignment: 2, borderWidth: .8, dash: [3, 2], expectedX: 109.16, key: 'dash-reset',
  });
});

test('recalculates a PDF24-authored order form and retains its original calculation actions', async ({ page }, run) => {
  const fixture = await readFile(new URL('../fixtures/pdf24-calculated-order.pdf', import.meta.url));
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'PDF24 order.pdf', mimeType: 'application/pdf', buffer: fixture });
  await button(page, 'Fill form').click();
  const units = field(page, 'Units');
  await units.click();
  await units.fill('12');
  const total = controls(page).locator('output[aria-label="Order total"]');
  await expect(total).toHaveText('14.816,75 €');
  await button(page.locator('.edit-page-list'), 'Page 2').click();
  await expect(total).toHaveText('14.816,75 €');
  const pending = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  const file = run.outputPath('pdf24-calculation-edited.pdf');
  await (await pending).saveAs(file);

  function calculationState(pdf) {
    const form = pdf.getForm();
    const targets = form.acroForm.dict.lookup(PDFName.of('CO')).asArray().map((ref) =>
      pdf.context.lookup(ref).lookup(PDFName.of('T')).decodeText());
    const actions = targets.map((name) => form.getTextField(name).acroField.dict.lookup(PDFName.of('AA'))
      .lookup(PDFName.of('C')).lookup(PDFName.of('JS')).decodeText());
    return { targets, actions };
  }

  const reopened = await PDFDocument.load(await readFile(file), { updateMetadata: false });
  const form = reopened.getForm();
  expect(['Units', 'Line subtotal', 'Order total'].map((name) => form.getTextField(name).getText())).toEqual(['12', '14814', '14816.75']);
  expect(calculationState(reopened)).toEqual(calculationState(await PDFDocument.load(fixture, { updateMetadata: false })));
});

test('recalculates permitted certified and fill-only totals and preserves locked totals', async ({ page }, run) => {
  test.setTimeout(90_000);

  async function open(name, bytes, encrypted = false) {
    await page.goto('./?lang=en');
    await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'application/pdf', buffer: bytes });
    if (encrypted) {
      await page.getByLabel('PDF password', { exact: true }).fill('calculation-test');
      await button(page, 'Unlock').click();
    }
    await button(page, 'Fill form').click();
  }
  async function changeUnits(value) {
    const control = field(page, 'Units');
    await control.click();
    await control.fill(value);
  }
  async function save(name) {
    const pending = page.waitForEvent('download');
    await button(page, 'Download PDF').click();
    const path = run.outputPath(name);
    await (await pending).saveAs(path);
    return readFile(path);
  }

  const certified = await readFile(new URL('certified-calculations.pdf', signatureFixtures));
  await open('Certified totals.pdf', certified);
  await changeUnits('12');
  const revised = await save('calculation-certified.pdf');
  expect(revised.subarray(0, certified.length)).toEqual(certified);
  const form = (await PDFDocument.load(revised, { updateMetadata: false })).getForm();
  expect(form.getTextField('Order total').getText()).toBe('14816.75');
  expect(form.getTextField('Order total').isReadOnly()).toBe(true);
  await button(page, 'Back to reading').click();
  await button(page, 'Verify PDF signatures').click();
  await expect(page.getByText('Later changes are permitted', { exact: true })).toBeVisible();
  await button(page.getByRole('dialog', { name: 'Verify PDF signatures', exact: true }), 'Close dialog').click();
  await discardEditedPdf(page);

  const encrypted = await readFile(new URL('../pdf-calculation-fill-only-fixture.pdf', import.meta.url));
  await open('Fill-only totals.pdf', encrypted, true);
  await changeUnits('12');
  const protectedCopy = await save('calculation-encrypted.pdf');
  await discardEditedPdf(page);
  await open('Filled protected copy.pdf', protectedCopy, true);
  await button(panel(page), 'Field list').click();
  await expect(panel(page).getByRole('textbox', { name: 'Order total', exact: true })).toHaveValue('14.816,75 €');

  const locked = await readFile(new URL('certified-locked-total.pdf', signatureFixtures));
  await open('Locked total.pdf', locked);
  await changeUnits('12');
  await button(panel(page), 'Apply all fields').click();
  await expect(panel(page).getByRole('alert')).toHaveText('Could not update “Order total”. The signature locks this result.');
  await expect(field(page, 'Units')).toHaveValue('12');
  await changeUnits('10');
  const discount = field(page, 'Discount rate');
  await discount.click();
  await discount.fill('20%');
  const lockedCopy = await save('calculation-locked.pdf');
  expect(lockedCopy.subarray(0, locked.length)).toEqual(locked);
  const saved = (await PDFDocument.load(lockedCopy, { updateMetadata: false })).getForm();
  expect(saved.getTextField('Discount rate').getText()).toBe('0.2');
  expect(saved.getTextField('Units').getText()).toBe('10');
  expect(saved.getTextField('Order total').getText()).toBe('12347.75');
});

test('validates native amounts and percentages and keeps both appearances through undo and redo', async ({ page }, run) => {
  test.setTimeout(70_000);
  const source = await numericFormPdf();
  await writeFile(run.outputPath('numeric-source.pdf'), source);
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Supply order.pdf', mimeType: 'application/pdf', buffer: Buffer.from(source) });
  await button(page, 'Fill form').click();
  const amount = field(page, 'Unit amount');
  const discount = field(page, 'Discount rate');
  await expect(amount).toHaveValue('1.234,50 €');
  await expect(discount).toHaveValue('12.5%');
  await amount.click();
  await amount.fill('6000');
  await discount.click();
  await discount.fill('17.55%');
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  await button(panel(page), 'Apply all fields').click();
  await expect(panel(page).getByRole('alert')).toHaveText('Adjust the value for “Unit amount”. Range -5000 to 5000.');
  await expect(discount).toHaveValue('17.6%');
  await amount.click();
  await amount.fill('(1.234,555 €)');
  await button(panel(page), 'Apply all fields').click();
  await expect(button(panel(page), 'Apply all fields')).toHaveCount(0);
  await expect(amount).toHaveValue('(1.234,56 €)');
  await button(page.locator('.edit-page-list'), 'Page 2').click();
  await expect(amount).toHaveValue('(1.234,56 €)');
  await page.screenshot({ path: run.outputPath('numeric-linked-page.png') });

  async function saved(name) {
    const pending = page.waitForEvent('download');
    await button(page, 'Download PDF').click();
    const path = run.outputPath(name + '.pdf');
    await (await pending).saveAs(path);
    const pdf = await PDFDocument.load(await readFile(path), { updateMetadata: false });
    const form = pdf.getForm();
    const value = form.getTextField('Unit amount');
    expect(pdf.getPage(1).getRotation().angle).toBe(90);
    expect(value.acroField.getWidgets()).toHaveLength(2);
    expect(form.getTextField('Order reference').getText()).toBe('000071');
    return [value.getText(), form.getTextField('Discount rate').getText()];
  }
  expect(await saved('numeric-edited')).toEqual(['-1234.555', '0.1755']);
  await button(page, 'Undo PDF edit').click();
  await expect(amount).toHaveValue('1.234,50 €');
  expect(await saved('numeric-undone')).toEqual(['1234.5', '0.125']);
  await button(page, 'Redo PDF edit').click();
  await expect(amount).toHaveValue('(1.234,56 €)');
  expect(await saved('numeric-redone')).toEqual(['-1234.555', '0.1755']);
  await button(panel(page), 'Field list').click();
  const listed = panel(page).getByRole('textbox', { name: 'Unit amount', exact: true });
  await listed.click();
  await expect(listed).toHaveValue('-1234,555');
  await listed.fill('1.004,987 €');
  const pending = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  const output = run.outputPath('numeric-from-draft.pdf');
  await (await pending).saveAs(output);
  expect((await PDFDocument.load(await readFile(output))).getForm().getTextField('Unit amount').getText()).toBe('1004.987');
  await listed.click();
  await listed.fill('2.104,98 €');
  await button(page.locator('.edit-page-list'), 'Page 1').click();
  await button(page, 'Editing tools').click();
  await button(page, 'Organize pages').click();
  await button(page, 'Rotate left').click();
  await expect(button(page, 'Rotate left')).toBeEnabled();
  const rotated = await download(page, null);
  expect(rotated.getPage(0).getRotation().angle).toBe(270);
  expect(rotated.getForm().getTextField('Unit amount').getText()).toBe('2104.98');
});

test('undoes an unapplied formatted answer using the right PDF state', async ({ page }, run) => {
  const source = Buffer.from(await numericFormPdf());
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Supply order.pdf', mimeType: 'application/pdf', buffer: source });
  await button(page, 'Fill form').click();
  const amount = field(page, 'Unit amount');
  const undo = button(page, 'Undo PDF edit');
  const redo = button(page, 'Redo PDF edit');
  await expect(amount).toHaveValue('1.234,50 €');

  async function save(name) {
    const [output] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
    const path = run.outputPath(name + '.pdf');
    await output.saveAs(path);
    return readFile(path);
  }

  await amount.click();
  await amount.fill('(1.234,555 €)');
  await undo.click();
  await expect(amount).toHaveValue('1.234,50 €');
  await expect(undo).toBeDisabled();
  await expect(redo).toBeEnabled();
  expect(await save('pending-undo-original')).toEqual(source);

  await redo.click();
  await expect(amount).toHaveValue('(1.234,56 €)');
  await save('pending-redo-formatted');
  await button(page.locator('.edit-page-list'), 'Page 2').click();
  await expect(amount).toHaveValue('(1.234,56 €)');
  await amount.click();
  await amount.fill('1.004,987 €');
  await undo.click();
  await expect(amount).toHaveValue('(1.234,56 €)');
  await expect(undo).toBeEnabled();
  await expect(redo).toBeEnabled();
  const restored = await PDFDocument.load(await save('pending-undo-formatted'), { updateMetadata: false });
  expect(restored.getForm().getTextField('Unit amount').getText()).toBe('-1234.555');
  expect(restored.getPage(1).getRotation().angle).toBe(90);
});

test('downloads a pending numeric answer from signed and fill-only PDFs', async ({ page }, run) => {
  test.setTimeout(75_000);
  const fixtures = [
    ['certified', new URL('numeric-certified-fill.pdf', signatureFixtures)],
    ['fill-only', new URL('../pdf-numeric-fill-only-fixture.pdf', import.meta.url)],
  ];
  const open = async (kind, bytes) => {
    await page.locator('input[type=file]').first().setInputFiles({ name: kind + '.pdf', mimeType: 'application/pdf', buffer: bytes });
    if (kind === 'fill-only') {
      await page.getByLabel('PDF password', { exact: true }).fill('numeric-form-test');
      await button(page, 'Unlock').click();
    }
    await button(page, 'Fill form').click();
  };
  for (const [kind, fixture] of fixtures) {
    await page.goto('./?lang=en');
    const source = await readFile(fixture);
    await open(kind, source);
    const amount = field(page, 'Unit amount');
    await amount.click();
    await amount.fill('(4.999,999 €)');
    const pending = page.waitForEvent('download');
    await button(page, 'Download PDF').click();
    const path = run.outputPath('numeric-' + kind + '-edited.pdf');
    await (await pending).saveAs(path);
    const bytes = await readFile(path);
    await expect(amount).toHaveValue('(5.000,00 €)');
    if (kind === 'certified') {
      expect(bytes.byteLength).toBeGreaterThan(source.byteLength);
      expect(bytes.subarray(0, source.byteLength)).toEqual(source);
      const form = (await PDFDocument.load(bytes, { updateMetadata: false })).getForm();
      expect(form.getTextField('Unit amount').getText()).toBe('-4999.999');
      expect(form.getTextField('Order reference').getText()).toBe('000071');
      await button(page, 'Back to reading').click();
      await button(page, 'Verify PDF signatures').click();
      await expect(page.getByText('Later changes are permitted', { exact: true })).toBeVisible();
      await button(page.getByRole('dialog', { name: 'Verify PDF signatures', exact: true }), 'Close dialog').click();
      await discardEditedPdf(page);
    } else {
      await discardEditedPdf(page);
      await open(kind, bytes);
      await expect(amount).toHaveValue('(5.000,00 €)');
      await amount.click();
      await expect(amount).toHaveValue('-4999,999');
    }
  }
});

test('retains an overlong answer on the page and in the list until the user corrects it', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  await open(page);
  const applicant = field(page, 'Applicant');
  const exact = '01234567890123456789012345678901';
  const warning = panel(page).getByRole('alert').filter({ hasText: 'Character limit 32' });
  let files = 0;
  page.on('download', () => { files++; });
  await applicant.fill(exact);
  await applicant.press('End');
  await applicant.pressSequentially('A');
  await expect(applicant).toHaveValue(exact + 'A');
  await expect(warning).toBeVisible();
  await applicant.press('Backspace');
  await expect(warning).toHaveCount(0);

  // Replace two selected characters with three. All following digits must survive.
  await applicant.evaluate(input => input.setSelectionRange(3, 5));
  await page.evaluate(() => navigator.clipboard.writeText('ABC'));
  await applicant.press('ControlOrMeta+v');
  const pasted = exact.slice(0, 3) + 'ABC' + exact.slice(5);
  await expect(applicant).toHaveValue(pasted);
  await expect(applicant).toHaveAttribute('aria-invalid', 'true');
  await button(panel(page), 'Field list').click();
  const entry = panel(page).getByRole('textbox', { name: 'Applicant', exact: true });
  await expect(entry).toHaveValue(pasted);
  await button(page, 'Download PDF').click();
  await expect(page.getByText(/exceeds 32 characters/).first()).toBeVisible();
  expect(files).toBe(0);
  await expect(entry).toHaveValue(pasted);
  await entry.fill(exact);
  await expect(warning).toHaveCount(0);
  const saved = (await download(page)).getForm().getTextField('Applicant');
  expect(saved.getMaxLength()).toBe(32);
  expect(saved.getText()).toBe(exact);
  expect(files).toBe(1);
});

test('preserves composed text and an overlong paste across form tools until corrected', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  await open(page);
  const applicant = field(page, 'Applicant');
  const prefix = '0123456789012345678901234567890';
  await applicant.fill(prefix);
  await applicant.press('End');
  const session = await context.newCDPSession(page);
  await session.send('Input.imeSetComposition', { text: '英国', selectionStart: 2, selectionEnd: 2 });
  await session.send('Input.insertText', { text: '英国' });
  await session.detach();
  await expect(applicant).toHaveValue(prefix + '英国');
  await expect(applicant).toHaveAttribute('aria-invalid', 'true');
  const long = 'x'.repeat(10000) + ' END';
  await page.evaluate(text => navigator.clipboard.writeText(text), long);
  await applicant.press('ControlOrMeta+a');
  await applicant.press('ControlOrMeta+v');
  await expect(applicant).toHaveValue(long);
  await button(page, 'Select').click();
  await button(page, 'Forms').click();
  await expect(applicant).toHaveValue(long);
  await applicant.fill('Jane Patel');
  await expect(applicant).not.toHaveAttribute('aria-invalid', 'true');
  expect((await download(page)).getForm().getTextField('Applicant').getText()).toBe('Jane Patel');
});

test('fills native controls in the PDF using authored Tab order across pages and a grouped undo', async ({ page }) => {
  const source = await open(page);
  await expect(field(page, 'Case identifier')).toHaveCount(0);
  await field(page, 'Applicant').clear();
  await button(panel(page), '1 required field left').click();
  await expect(field(page, 'Applicant')).toBeFocused();
  await field(page, 'Applicant').fill('Mira Chen');
  await field(page, 'Applicant').press('Tab');
  await expect(field(page, 'Processing')).toBeFocused();
  await field(page, 'Processing').selectOption('Expedited');
  await field(page, 'Processing').press('Tab');
  await expect(field(page, 'Needs follow-up')).toBeFocused();
  await field(page, 'Needs follow-up').press('Space');
  await expect(field(page, 'Needs follow-up')).toBeChecked();
  await field(page, 'Needs follow-up').press('Tab');
  await expect(activePage(page)).toHaveText('Page 3');
  await expect(field(page, 'Applicant')).toBeFocused();
  await expect(field(page, 'Applicant')).toHaveValue('Mira Chen');
  await field(page, 'Applicant').press('Shift+Tab');
  await expect(activePage(page)).toHaveText('Page 1');
  await expect(field(page, 'Needs follow-up')).toBeFocused();
  await field(page, 'Needs follow-up').press('Tab');
  await field(page, 'Applicant').press('Tab');
  await expect(field(page, 'Site access · Public')).toBeFocused();
  await field(page, 'Site access · Public').press('ArrowRight');
  await expect(field(page, 'Site access · Escorted')).toBeFocused();
  await expect(field(page, 'Site access · Escorted')).toBeChecked();
  await expect(field(page, 'Site access · Public')).not.toBeChecked();
  await field(page, 'Site access · Escorted').press('Tab');
  await expect(field(page, 'Visit notes')).toBeFocused();
  await field(page, 'Visit notes').fill('现场核对\n档案已更新');
  await field(page, 'Custom code').fill('RC-测试');
  await field(page, 'Dispatch areas').selectOption(['South', 'West']);
  await capture(page, 'form-filled-on-page.png');

  await button(panel(page), 'Field list').click();
  await expect(controls(page)).toHaveCount(1);
  await expect(field(page, 'Visit notes')).toHaveValue('现场核对\n档案已更新');
  await expect(field(page, 'Dispatch areas')).toHaveValues(['South', 'West']);
  await expect(panel(page).getByLabel('Case identifier', { exact: true })).toBeDisabled();
  await expect(panel(page).getByLabel('Visit notes', { exact: true })).toHaveValue('现场核对\n档案已更新');
  await expect(panel(page).getByLabel('Dispatch areas')).toHaveValues(['South', 'West']);
  await button(panel(page), 'Apply all fields').click();
  await expect(page.getByText('Applying changes…', { exact: true })).toBeHidden({ timeout: 20000 });
  await expect(button(panel(page), 'Apply all fields')).toHaveCount(0);
  await button(page, 'Undo PDF edit').click();
  await expect(panel(page).getByLabel('Applicant')).toHaveValue('Initial draft');
  await expect(panel(page).getByLabel('Processing')).toHaveValue('Standard');
  await expect(panel(page).getByLabel('Site access')).toHaveValue('Public');
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();
  await button(page, 'Redo PDF edit').click();
  await expect(panel(page).getByLabel('Applicant')).toHaveValue('Mira Chen');
  await expect(panel(page).getByLabel('Site access')).toHaveValue('Escorted');
  const pdf = await download(page, 'filled-from-page.pdf');
  const form = pdf.getForm();
  expect(form.getTextField('Case identifier').getText()).toBe('AUTO-017');
  expect(form.getTextField('Case identifier').isReadOnly()).toBe(true);
  expect(form.getTextField('Applicant').getText()).toBe('Mira Chen');
  expect(form.getTextField('Applicant').getMaxLength()).toBe(32);
  expect(form.getTextField('Applicant').acroField.getWidgets()).toHaveLength(2);
  expect(form.getCheckBox('Needs follow-up').isChecked()).toBe(true);
  expect(form.getDropdown('Processing').getSelected()).toEqual(['Expedited']);
  expect(form.getRadioGroup('Site access').getSelected()).toBe('Escorted');
  expect(form.getTextField('Visit notes').getText()).toBe('现场核对\n档案已更新');
  expect(form.getDropdown('Custom code').getSelected()).toEqual(['RC-测试']);
  expect(form.getOptionList('Dispatch areas').getSelected()).toEqual(['South', 'West']);
  expect(pdf.getPage(2).getRotation().angle).toBe(90);
  if (evidence) await writeFile(join(evidence, 'fillable-source.pdf'), source);
});

test('includes current fill drafts in shortcut download and in the copy reopened for reading', async ({ page, baseURL }) => {
  const unexpected = unexpectedPdfRequests(page, baseURL);
  await open(page);
  await field(page, 'Applicant').fill('Reversible draft');
  await button(page, 'Undo PDF edit').click();
  await expect(field(page, 'Applicant')).toHaveValue('Initial draft');
  await button(page, 'Redo PDF edit').click();
  await expect(field(page, 'Applicant')).toHaveValue('Reversible draft');
  await field(page, 'Applicant').fill('Keyboard handoff');
  const saved = await download(page, null, () => page.keyboard.press('Control+s'));
  expect(saved.getForm().getTextField('Applicant').getText()).toBe('Keyboard handoff');
  await expect(field(page, 'Applicant')).toHaveValue('Keyboard handoff');
  await field(page, 'Applicant').fill('Reading handoff');
  await button(page, 'Back to reading').click();
  await expect(button(page, 'Fill form')).toBeVisible({ timeout: 15_000 });
  await button(page, 'Fill form').click();
  await expect(field(page, 'Applicant')).toHaveValue('Reading handoff');
  await download(page, null);
  await discardEditedPdf(page);
  await expect.poll(() => page.workers().length).toBe(0);
  expect(unexpected).toEqual([]);
});

test('fills a protected field without requiring permission to change its style', async ({ page }) => {
  const source = await readFile(new URL('../pdf-fill-only-fixture.pdf', import.meta.url));
  const unlockAndOpen = async (buffer) => {
    await page.locator('input[type=file]').first().setInputFiles({ name: 'Restricted form.pdf', mimeType: 'application/pdf', buffer });
    await page.getByLabel('PDF password', { exact: true }).fill('form-fixture-fill');
    await button(page, 'Unlock').click();
    await button(page, 'Fill form').click();
    await button(page, 'Page 3').click();
    await expect(field(page, 'Visit notes')).toBeVisible();
  };
  await page.goto('./?lang=en');
  await unlockAndOpen(source);
  const notes = '现场核对\n档案已更新 🙂';
  await field(page, 'Visit notes').fill(notes);
  const [output] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  const notice = page.locator('.toast');
  await expect(notice).not.toContainText('The PDF font could not draw every character.');
  await expect(notice).toContainText('Download requested for Restricted form.edited.pdf. Check your browser downloads.');
  await expect(notice.locator('bdi')).toHaveText('Restricted form.edited.pdf');
  const bytes = await readFile(await output.path());
  if (evidence) await writeFile(join(evidence, 'fill-only-output.pdf'), bytes);
  await discardEditedPdf(page);
  await unlockAndOpen(bytes);
  await expect(field(page, 'Visit notes')).toHaveValue(notes);
});

test('undoes a second protected form write with matching saved appearances', async ({ page }, run) => {
  test.setTimeout(70_000);
  const password = 'form-fixture-fill';
  const label = 'Applicant';
  const source = await readFile(new URL('../pdf-fill-only-fixture.pdf', import.meta.url));
  const qpdf = await openQpdf(resolve('node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm'));
  const credential = `--password=${password}`;
  const input = field(page, label);
  const apply = button(panel(page), 'Apply all fields');

  async function unlockAndOpen(bytes) {
    await page.locator('input[type=file]').first().setInputFiles({ name: 'Protected inspection.pdf', mimeType: 'application/pdf', buffer: bytes });
    await page.getByLabel('PDF password', { exact: true }).fill(password);
    await button(page, 'Unlock').click();
    await button(page, 'Fill form').click();
  }
  async function fill(value) {
    await input.fill(value);
    await apply.click();
    await expect(apply).toHaveCount(0);
  }
  async function saved(name, expected) {
    await expect(input).toHaveValue(expected);
    const [output] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
    const path = run.outputPath(`${name}.pdf`);
    await output.saveAs(path);
    const bytes = await readFile(path);
    qpdf.FS.writeFile('/form.pdf', bytes);
    expect(qpdf.withDiagnostics(['--check', '/form.pdf']).status).toBe(2);
    expect(qpdf.withDiagnostics([credential, '--check', '--suppress-recovery', '/form.pdf'])).toEqual({ status: 0, stderr: '' });
    expect(qpdf.withDiagnostics([credential, '--decrypt', '/form.pdf', '/readback.pdf'])).toEqual({ status: 0, stderr: '' });
    const pdf = await PDFDocument.load(qpdf.FS.readFile('/readback.pdf'), { updateMetadata: false });
    const form = pdf.getForm();
    const selected = form.getTextField(label);
    expect(selected.getText()).toBe(expected);
    expect(form.getTextField('Case identifier').getText()).toBe('AUTO-017');
    expect(pdf.getPage(2).getRotation().angle).toBe(90);
    const appearances = selected.acroField.getWidgets().map((widget) => {
      const stream = pdf.context.lookup(widget.getNormalAppearance(), PDFRawStream);
      return Buffer.from(decodePDFRawStream(stream).decode());
    });
    expect(appearances).toHaveLength(2);
    return { bytes, appearances };
  }

  await page.goto('./?lang=en');
  await unlockAndOpen(source);
  await expect(input).toHaveValue('Initial draft');
  const firstValue = 'First reading 127';
  const secondValue = 'Later reading 256';
  await fill(firstValue);
  const first = await saved('protected-first', firstValue);
  await fill(secondValue);
  const second = await saved('protected-second', secondValue);
  expect(second.appearances).not.toEqual(first.appearances);

  await button(page, 'Undo PDF edit').click();
  const undone = await saved('protected-undone', firstValue);
  expect(undone.appearances).toEqual(first.appearances);
  await button(page, 'Redo PDF edit').click();
  expect((await saved('protected-redone', secondValue)).appearances).toEqual(second.appearances);

  await discardEditedPdf(page);
  await unlockAndOpen(undone.bytes);
  await expect(input).toHaveValue(firstValue);
  await button(page, 'Page 3').click();
  await expect(field(page, label)).toHaveValue(firstValue);
});

test.describe('touch layout', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test('opens direct filling, taps a page control and downloads the current value', async ({ page }) => {
    await open(page);
    await field(page, 'Applicant').tap();
    await expect(field(page, 'Applicant')).toBeFocused();
    await field(page, 'Applicant').fill('Touch entry');
    await field(page, 'Needs follow-up').tap();
    await expect(field(page, 'Needs follow-up')).toBeChecked();
    const verticalOverflow = await field(page, 'Applicant').evaluate((input) => {
      const box = input.getBoundingClientRect();
      const widget = input.closest('.page-form-field').getBoundingClientRect();
      return Math.max(widget.top - box.top, box.bottom - widget.bottom);
    });
    expect(verticalOverflow).toBeLessThan(.5);
    await capture(page, 'form-filled-touch.png');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    const result = await download(page, null);
    expect(result.getForm().getTextField('Applicant').getText()).toBe('Touch entry');
    expect(result.getForm().getCheckBox('Needs follow-up').isChecked()).toBe(true);
  });
});

test('fills a flat PDF on the page from the direct form entry without adding form fields', async ({ page }) => {
  const fixture = await PDFDocument.create();
  const original = fixture.addPage([595, 842]);
  original.drawText('Flat local form', { x: 50, y: 750 });
  await page.goto('./fill-pdf-en.html');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Flat local form.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await fixture.save()),
  });
  await expect(page.getByText('This PDF has no fillable fields', { exact: true })).toBeVisible();
  await button(page, 'Fill on the page').click();
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  await expect(editor.getByLabel('Page zoom')).toHaveValue('width');
  const added = 'Flat form saved locally';
  await editor.getByLabel('Text', { exact: true }).fill(added);
  await button(editor, 'Place in the middle').click();
  await expect(editor.locator('.edit-sheet').getByRole('button', { name: added })).toBeVisible();
  const saved = await download(page, 'flat-on-page.pdf');
  const annots = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  const annotation = annots.lookup(0, PDFDict);
  expect(annotation.lookup(PDFName.of('Subtype')).toString()).toBe('/FreeText');
  expect(annotation.lookup(PDFName.of('Contents')).decodeText()).toBe(added);
  expect(saved.getForm().getFields()).toHaveLength(0);
});
