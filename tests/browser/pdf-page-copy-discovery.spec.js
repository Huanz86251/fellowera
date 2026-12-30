import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { linkedCopyPdf, resetCopyPdf, resetCopyNamedButton } from '../pdf-page-copy-fixture.mjs';
import { inheritedPageTreePdf } from '../pdf-page-reorder-fixture.mjs';
import { openQpdf } from '../../src/pdf/qpdf-engine.js';
import { qpdfObjectEdits, qpdfObjectKey } from '../../src/pdf/qpdf-json.js';
import { protectionArgs } from '../../src/pdf/protection.js';
import { calculatedFormPdf } from '../pdf-fixture.mjs';
import { layeredExtractionPdf } from '../pdf-page-extract-layer-fixture.mjs';
import { editorPdfTool, unexpectedPdfRequests } from './pdf-reader-tool.js';

const task = 'copy-pages-within-one-pdf';
const button = (scope, title) => scope.getByRole('button', { name: title, exact: true });
const asPdf = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const readPdf = (bytes) => PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });

async function save(page, label, path) {
  const pending = page.waitForEvent('download');
  await button(page, label).click();
  await (await pending).saveAs(path);
  return readFile(path);
}

async function verifyCopy(bytes, original) {
  const [before, after] = await Promise.all([readPdf(original), readPdf(bytes)]);
  const pages = after.getPages();
  const refs = pages.map(({ ref }) => ref.objectNumber);
  expect(refs).toHaveLength(6);
  expect(new Set(refs).size).toBe(6);
  expect([refs[0], ...refs.slice(3)]).toEqual(before.getPages().map(({ ref }) => ref.objectNumber));
  expect(pages[2].getRotation().angle).toBe(90);
  expect(pages[2].getCropBox()).toEqual(pages[4].getCropBox());
  const parents = pages.map(({ node }) => node.lookup(PDFName.of('StructParents')).asNumber());
  expect(new Set(parents).size).toBe(6);
  expect([parents[0], ...parents.slice(3)]).toEqual([0, 1, 2, 3]);
  expect(after.getForm().getTextField('Case ID').getText()).toBe('CASE-142');
  expect(after.getForm().getTextField('Case ID_2').getText()).toBe('CASE-142');
  const loading = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const pdf = await loading.promise;
    const destination = async (value) => pdf.getPageIndex((typeof value === 'string' ? await pdf.getDestination(value) : value)[0]);
    const links = async (index) => (await (await pdf.getPage(index)).getAnnotations()).filter(({ dest }) => dest).map(({ dest }) => dest);
    const [forward, named] = await links(2);
    const [back, notSelected] = await links(3);
    expect(await destination(forward)).toBe(2);
    expect(named).toBe('tail');
    expect(await destination(named)).toBe(5);
    expect(await destination(back)).toBe(1);
    expect(back.slice(1)).toEqual([{ name: 'XYZ' }, 30, 370, 1]);
    expect(await destination(notSelected)).toBe(3);
    expect(await destination((await pdf.getOutline())[0].dest)).toBe(5);
    const roles = (tree) => [tree?.role, ...(tree?.children ?? []).flatMap(roles)];
    for (const index of [2, 3]) expect(roles(await (await pdf.getPage(index)).getStructTree())).toContain('H1');
  } finally { await loading.destroy(); }
}

for (const locale of ['ar', 'fr']) {
  test(`copies pages to an original position from the ${locale} guide at 320 pixels`, async ({ browser, baseURL }, proof) => {
    test.setTimeout(90_000);
    const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
    const { messages, tools } = JSON.parse(await readFile(new URL(`../../src/app/locales/${locale}.json`, import.meta.url), 'utf8'));
    const t = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (token, name) => values[name] ?? token);
    const number = new Intl.NumberFormat(locale).format;
    const transfers = unexpectedPdfRequests(page, baseURL);
    try {
      await page.goto(toolHref(task, locale));
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[task][0]);
      const original = await linkedCopyPdf();
      await writeFile(proof.outputPath(`${locale}-original.pdf`), original);
      await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles(asPdf('Copy control.pdf', original));
      const overview = page.getByRole('dialog', { name: t('Page overview'), exact: true });
      const start = button(overview, t('Copy selected pages'));
      const range = overview.getByRole('textbox', { name: t('Page range to select'), exact: true });
      await expect(overview).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
      await expect(start).toBeDisabled();
      await expect(range).toHaveAttribute('dir', 'ltr');
      await range.fill(locale === 'ar' ? '٣،١' : '3,1');
      await button(overview, t('Select range')).tap();
      await expect(overview.locator('.page-organizer-selection-status bdo')).toHaveText([1, 3].map(number).join(', '));
      await range.fill(locale === 'ar' ? '٩' : '9');
      await expect(start).toBeDisabled();
      await range.clear();
      await start.tap();
      const dialog = page.getByRole('dialog', { name: t('Copy selected pages'), exact: true });
      const target = dialog.getByRole('textbox', { name: t('Copy before original page'), exact: true });
      await expect(target).toBeFocused();
      await expect(target).toHaveValue(number(4));
      await button(dialog, t('Cancel')).tap();
      await expect(start).toBeFocused();
      await expect(button(overview, t('Undo page operation'))).toBeDisabled();
      await start.tap();
      await button(dialog, t('Use end')).tap();
      await expect(dialog.getByRole('status')).toHaveText(t('At the end of the document'));
      const apply = button(dialog, t('Copy pages'));
      await target.fill(locale === 'ar' ? '٢٫٥' : '2.5');
      await expect(apply).toBeDisabled();
      await target.fill(locale === 'ar' ? '٢' : '2');
      await expect(dialog.getByRole('status')).toHaveText(t('Before original page {page}', { page: number(2) }));
      expect((await target.boundingBox()).height).toBeGreaterThanOrEqual(44);
      expect((await apply.boundingBox()).height).toBeGreaterThanOrEqual(44);
      expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: proof.outputPath(`${locale}-copy-320.png`) });
      await target.press('Enter');
      await expect(dialog).toHaveCount(0, { timeout: 25_000 });
      const physical = (n) => button(overview, t('Page {page}', { page: number(n) }));
      await expect(physical(2)).toBeFocused();
      await expect(physical(2)).toHaveAttribute('aria-pressed', 'true');
      await expect(physical(3)).toHaveAttribute('aria-pressed', 'true');
      await expect(physical(1)).toHaveAttribute('aria-pressed', 'false');
      await button(overview, t('Return to editing')).tap();
      const download = t('Download PDF');
      await verifyCopy(await save(page, download, proof.outputPath(`${locale}-copied.pdf`)), original);
      await button(page, t('Undo PDF edit')).tap();
      expect(await save(page, download, proof.outputPath(`${locale}-undo.pdf`))).toEqual(Buffer.from(original));
      await button(page, t('Redo PDF edit')).tap();
      await verifyCopy(await save(page, download, proof.outputPath(`${locale}-redone.pdf`)), original);
      expect(transfers).toEqual([]);
    } finally { await page.close(); }
  });
}

test('protects a certified original from the copy PDF guide', async ({ page }) => {
  const original = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref(task, 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(asPdf('Certified PDF.pdf', original));
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: 'Page overview', exact: true })).toHaveCount(0);
  const pending = page.waitForEvent('download');
  await button(page, 'Download this PDF').click();
  expect(await readFile(await (await pending).path())).toEqual(original);
});

const calculationOrder = (pdf) => (pdf.getForm().acroForm.dict.lookup(PDFName.of('CO'))?.asArray() ?? [])
  .map((ref) => pdf.context.lookup(ref).lookup(PDFName.of('T')).decodeText());

function calculationScript(form, field) {
  const action = form.getTextField(field).acroField.dict.lookup(PDFName.of('AA')).lookup(PDFName.of('C'));
  expect(action.lookup(PDFName.of('S'))).toBe(PDFName.of('JavaScript'));
  return action.lookup(PDFName.of('JS')).decodeText();
}

for (const [order, declared] of Object.entries({ missing: [], partial: ['Order total'], complete: ['Line subtotal', 'Order total'] })) {
  test(`keeps copied calculations independent with ${order} native calculation order`, async ({ page, baseURL }, proof) => {
    test.setTimeout(75_000);
    await page.setViewportSize({ width: 1440, height: 960 });
    let original = await calculatedFormPdf({ order: order === 'complete' ? 'authored' : 'absent' });
    const source = await readPdf(original);
    const sourceForm = source.getForm();
    if (order === 'partial') {
      sourceForm.acroForm.dict.set(PDFName.of('CO'), source.context.obj([sourceForm.getTextField('Order total').ref]));
      original = await source.save({ useObjectStreams: false, updateFieldAppearances: false });
    }
    expect(sourceForm.acroForm.dict.has(PDFName.of('CO'))).toBe(declared.length > 0);
    expect(calculationOrder(source)).toEqual(declared);
    await writeFile(proof.outputPath('calculated-source.pdf'), original);

    const transfers = unexpectedPdfRequests(page, baseURL);
    await page.goto(toolHref(task, 'en'));
    await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(asPdf('Calculated invoice.pdf', original));
    const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
    await overview.getByRole('textbox', { name: 'Page range to select', exact: true }).fill('1-2');
    await button(overview, 'Select range').click();
    await button(overview, 'Copy selected pages').click();
    const position = page.getByRole('dialog', { name: 'Copy selected pages', exact: true });
    await button(position, 'Use end').click();
    await button(position, 'Copy pages').click();
    await expect(overview.locator('.page-overview-pick')).toHaveCount(4, { timeout: 30_000 });
    await button(overview, 'Return to editing').click();

    await button(page, 'Forms').click();
    await button(page, 'Fill on page').click();
    const pageList = page.locator('.edit-page-list');
    const fields = page.getByRole('group', { name: 'Fillable fields on the page', exact: true });
    await button(pageList, 'Page 3').click();
    const copiedUnits = fields.getByLabel('Units_2', { exact: true });
    await expect(copiedUnits).toHaveValue('10');
    await copiedUnits.click();
    await copiedUnits.fill('4');
    await expect(fields.locator('output[aria-label="Line subtotal_2"]')).toHaveText('4.938,00 €');
    const copiedTotal = fields.locator('output[aria-label="Order total_2"]');
    await expect(copiedTotal).toHaveText('4.940,75 €');
    await button(pageList, 'Page 4').click();
    await expect(copiedTotal).toHaveText('4.940,75 €');
    await button(pageList, 'Page 1').click();
    await expect(fields.getByLabel('Units', { exact: true })).toHaveValue('10');
    await expect(fields.locator('output')).toHaveCount(0);

    const downloaded = await save(page, 'Download PDF', proof.outputPath('calculated-copy.pdf'));
    const reopened = await readPdf(downloaded);
    expect(reopened.getPageCount()).toBe(4);
    const form = reopened.getForm();
    const names = ['Units', 'Line subtotal', 'Order total'];
    const copiedName = (name) => `${name}_2`;
    expect(names.map((name) => form.getTextField(name).getText())).toEqual(['10', '12345', '12347.75']);
    expect(names.map((name) => form.getTextField(copiedName(name)).getText())).toEqual(['4', '4938', '4940.75']);
    for (const name of ['Line subtotal', 'Order total']) expect(calculationScript(form, name)).toBe(calculationScript(sourceForm, name));
    expect(calculationScript(form, 'Line subtotal_2')).toBe('AFSimple_Calculate("PRD", new Array("Unit amount_2", "Units_2"));');
    expect(calculationScript(form, 'Order total_2')).toBe('AFSimple_Calculate("SUM", new Array("Line subtotal_2", "Delivery charge_2"));');
    expect(form.getTextField('Order total_2').acroField.getWidgets()).toHaveLength(2);
    const nativeOrder = calculationOrder(reopened);
    expect(nativeOrder.filter((name) => !name.endsWith('_2'))).toEqual(declared);
    expect(nativeOrder.filter((name) => name.endsWith('_2'))).toEqual(declared.map(copiedName));
    expect(transfers).toEqual([]);
  });
}

for (const plain of [false, true]) {
  test(`keeps copied reset scope in a ${plain ? 'plain' : 'tagged and labeled'} PDF`, async ({ page }, proof) => {
    test.setTimeout(75_000);
    await page.setViewportSize({ width: plain ? 1440 : 1920, height: 960 });
    let original = await resetCopyPdf({ plain });
    const labels = ['Cover', 'Field notes', 'Evidence exhibit', 'Appendix'];
    if (!plain) {
      const pdf = await readPdf(original);
      pdf.catalog.set(PDFName.of('PageLabels'), pdf.context.obj({
        Nums: labels.flatMap((label, index) => [index, { P: PDFString.of(label) }]),
      }));
      original = await pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
    }
    await writeFile(proof.outputPath('source.pdf'), original);
    await page.goto(toolHref(task, 'en'));
    await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(asPdf('Reset control.pdf', original));
    const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
    await overview.getByRole('textbox', { name: 'Page range to select', exact: true }).fill('1,3');
    await button(overview, 'Select range').click();
    await button(overview, 'Copy selected pages').click();
    const position = page.getByRole('dialog', { name: 'Copy selected pages', exact: true });
    await position.getByRole('textbox', { name: 'Copy before original page', exact: true }).fill('2');
    await button(position, 'Copy pages').click();
    await expect(overview.locator('.page-overview-pick')).toHaveCount(6, { timeout: 30_000 });
    await button(overview, 'Return to editing').click();
    const copied = await save(page, 'Download PDF', proof.outputPath('copied.pdf'));
    if (!plain) {
      const loading = getDocument({ data: new Uint8Array(copied), verbosity: 0 });
      try {
        expect(await (await loading.promise).getPageLabels()).toEqual([
          'Cover', 'Cover', 'Evidence exhibit', 'Field notes', 'Evidence exhibit', 'Appendix',
        ]);
      } finally { await loading.destroy(); }
    }
    await button(page, 'Forms').click();
    await button(page, 'Fill on page').click();
    await page.locator('.edit-page-list').getByRole('button', { name: /^Page 2(?: |$)/u }).click();
    await button(page.locator('.edit-sheet'), resetCopyNamedButton).click();
    const reset = page.getByRole('dialog', { name: 'Restore form defaults', exact: true });
    await expect(reset.getByRole('checkbox', { name: 'Restore Case ID_3', exact: true })).toBeChecked();
    await expect(reset.getByRole('checkbox')).toHaveCount(1);
    await button(reset, 'Apply reset').click();
    await expect(reset).toBeHidden();
    const restored = await readPdf(await save(page, 'Download PDF', proof.outputPath('reset.pdf')));
    expect(['Case ID', 'Case ID_2', 'Case ID_3'].map(name => restored.getForm().getTextField(name).getText())).toEqual([
      'CASE-142', 'KEEP-999', 'CASE-000',
    ]);
    await button(page, 'Undo PDF edit').click();
    const undoReset = await save(page, 'Download PDF', proof.outputPath('undo-reset.pdf'));
    // The engine may regenerate the second trailer ID when exporting the same revision.
    const compareRevision = (bytes) => bytes.toString('latin1').replace(/(\/ID\[\s*<[\da-f]+>\s*)<[\da-f]+>(\s*\])/iu, '$1<revision>$2');
    expect(compareRevision(undoReset)).toBe(compareRevision(copied));
    await button(page, 'Undo PDF edit').click();
    expect(await save(page, 'Download PDF', proof.outputPath('undo-copy.pdf'))).toEqual(Buffer.from(original));
  });
}

test('copies selected PDF pages to an explicit position from both Japanese desktop finders', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  const { messages, searchTerms } = JSON.parse(await readFile(new URL('../../src/app/locales/ja.json', import.meta.url), 'utf8'));
  const t = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (token, name) => values[name] ?? token);
  const original = await linkedCopyPdf();
  await writeFile(evidence.outputPath('japanese-desktop-copy-source.pdf'), original);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(toolHref('pdf-viewer', 'ja'));
  await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles(asPdf('Copy control.pdf', original));
  const finder = button(page, t('Find PDF tools'));
  const options = page.getByRole('listbox', { name: t('Matching PDF tools'), exact: true });
  const query = page.getByRole('combobox', { name: t('Search PDF tools'), exact: true });
  const overview = page.getByRole('dialog', { name: t('Page overview'), exact: true });
  const start = button(overview, t('Copy selected pages'));
  for (const [index, term] of searchTerms[task].entries()) {
    await finder.click();
    await query.fill(term);
    const first = options.getByRole('option').first();
    await expect(first).toHaveAttribute('id', /-copy-pages$/u);
    await expect(first).toHaveAttribute('aria-disabled', 'false');
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await query.press('Enter');
    await expect(button(overview, t('Select multiple pages'))).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
    await expect(start).toBeInViewport();
    await expect(start).toBeDisabled();
    if (index === 0) {
      await button(overview, t('Return to editing')).click();
      await expect(page.getByRole('region', { name: t('PDF editor'), exact: true })).toBeVisible();
      await expect(finder).toBeFocused();
    }
  }
  const range = overview.getByRole('textbox', { name: t('Page range to select'), exact: true });
  await range.fill('3,1');
  await button(overview, t('Select range')).click();
  await start.click();
  const position = page.getByRole('dialog', { name: t('Copy selected pages'), exact: true });
  const target = position.getByRole('textbox', { name: t('Copy before original page'), exact: true });
  await expect(target).toBeFocused();
  await target.fill('2');
  await expect(position.getByRole('status')).toHaveText(t('Before original page {page}', { page: '2' }));
  expect(await position.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: evidence.outputPath('japanese-desktop-copy-position.png') });
  await target.press('Enter');
  await expect(overview.locator('.page-overview-pick')).toHaveCount(6, { timeout: 25_000 });
  await button(overview, t('Return to editing')).click();
  await verifyCopy(await save(page, t('Download PDF'), evidence.outputPath('japanese-desktop-copy-result.pdf')), original);
});

const layerCopyUser = 'Layer copy browser reader';
const layerCopyOwner = 'Layer copy browser owner';
const layerCopyWasm = fileURLToPath(new URL('../../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));

async function protectedCopyInput(qpdf, actions) {
  const pdf = await readPdf(await layeredExtractionPdf({ unsupported: true }));
  if (actions) {
    const name = PDFName.of;
    const alternate = pdf.catalog.lookup(name('OCProperties')).lookup(name('D')).lookup(name('OFF')).get(0);
    const toggle = { S: 'SetOCGState', State: [name('Toggle'), alternate] };
    for (const [page, action] of [
      [pdf.getPage(0), toggle],
      [pdf.getPage(2), { S: 'Named', N: 'NextPage', Next: [toggle] }],
    ]) {
      page.node.addAnnot(pdf.context.register(pdf.context.obj({
        Type: 'Annot', Subtype: 'Link', Rect: [24, 30, 180, 60], Border: [0, 0, 0], A: action,
      })));
    }
  }
  const original = await pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
  const source = '/original-copy-test.pdf';
  const output = '/protected-copy-test.pdf';
  qpdf.FS.writeFile(source, original);
  expect(qpdf.withDiagnostics([...protectionArgs({
    openPassword: layerCopyUser, ownerPassword: layerCopyOwner, print: 'full', edit: 'pages', copy: false,
  }), source, output])).toEqual({ status: 0, stderr: '' });
  return Buffer.from(qpdf.FS.readFile(output));
}

async function unlockLayerCopy(page, name, bytes, password, count) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles(asPdf(name, bytes));
  const entry = page.getByRole('dialog', { name: 'Unlock PDF', exact: true });
  await entry.getByLabel('PDF password').fill(password);
  await button(entry, 'Unlock').click();
  await expect(entry).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator('.pdf-location-count')).toHaveText(new RegExp('of ' + count + '$'));
}

async function layerCopyOrganizer(page) {
  await button(page, 'Edit PDF').click();
  await (await editorPdfTool(page, 'Organize pages')).click();
  await button(page, 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await expect(overview).toBeVisible();
  return overview;
}

async function duplicateLayerPage(overview, position) {
  const more = button(overview, 'More page actions');
  if (await more.isVisible()) await more.click();
  await overview.getByRole('textbox', { name: 'Page range to select', exact: true }).fill(String(position));
  await button(overview, 'Select range').click();
  await button(overview, 'Duplicate selected').click();
}

function layerCopyAudit(qpdf, bytes, password) {
  const filename = '/copy-readback.pdf';
  qpdf.FS.writeFile(filename, bytes);
  expect(qpdf.withDiagnostics([filename, '--password=' + password,
    '--suppress-password-recovery', '--suppress-recovery', '--check'])).toEqual({ status: 0, stderr: '' });
  const reader = qpdfObjectEdits(qpdf, bytes, { password, strictRead: true });
  const { pages, encrypt } = reader.readPageAudit();
  expect(encrypt.parameters.R).toBe(6);
  expect(encrypt[password === layerCopyUser ? 'userpasswordmatched' : 'ownerpasswordmatched']).toBe(true);
  const [, objects] = reader.read();
  const value = (ref) => objects[qpdfObjectKey(ref)].value;
  const trailer = objects.trailer.value;
  return {
    pages: pages.map(({ object }) => object), page: (index) => value(pages[index].object), value,
    crypto: { dict: value(trailer['/Encrypt']), capabilities: encrypt.capabilities, id: trailer['/ID'][0] },
    groupRefs: value(trailer['/Root'])['/OCProperties']['/OCGs'],
  };
}

const layerPixels = (canvas) => canvas.evaluate((element) => {
  const ctx = element.getContext('2d');
  // Probe the two actual swatches, away from the label's antialiased glyphs.
  // The fixture's 90° rotation maps PDF (x, y) to (y, x) relative to the crop.
  const sx = element.width / 540, sy = element.height / 445;
  function count(x, y, width, height, matches) {
    if (!sx || !sy) return 0;
    const left = Math.floor((y - 28) * sx), top = Math.floor((x - 17) * sy);
    const right = Math.ceil((y + height - 28) * sx), bottom = Math.ceil((x + width - 17) * sy);
    const { data } = ctx.getImageData(left, top, right - left, bottom - top);
    let pixels = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (matches(data[index], data[index + 1], data[index + 2])) pixels++;
    }
    return pixels;
  }
  return {
    operating: count(45, 370, 110, 45, (r, g, b) => g > r + 50 && g > b + 50),
    alternate: count(170, 365, 90, 60, (r, g, b) => r > g + 50 && r > b + 50),
  };
});

test('keeps a protected layered page editable after an authorized quick copy', async ({ page, baseURL }, proof) => {
  test.setTimeout(65_000);
  const qpdf = await openQpdf(layerCopyWasm);
  const original = await protectedCopyInput(qpdf, false);
  const outside = unexpectedPdfRequests(page, baseURL);
  await unlockLayerCopy(page, 'protected-artwork.pdf', original, layerCopyUser, 3);
  const source = await save(page, 'Download this PDF', proof.outputPath('original.pdf'));
  expect(source).toEqual(original);
  const before = layerCopyAudit(qpdf, source, layerCopyUser);
  expect(before.crypto.capabilities).toMatchObject({ modifyassembly: true, extract: false });

  const overview = await layerCopyOrganizer(page);
  await duplicateLayerPage(overview, 2);
  await expect(overview.locator('.page-overview-pick')).toHaveCount(4, { timeout: 22_000 });
  await button(overview, 'Return to editing').click();
  const copied = await save(page, 'Download PDF', proof.outputPath('copied.pdf'));
  await button(page, 'Undo PDF edit').click();
  expect(await save(page, 'Download PDF', proof.outputPath('undo.pdf'))).toEqual(original);
  await button(page, 'Redo PDF edit').click();
  const redone = await save(page, 'Download PDF', proof.outputPath('redo.pdf'));

  for (const bytes of [copied, redone]) {
    const after = layerCopyAudit(qpdf, bytes, layerCopyOwner);
    expect(after.crypto).toEqual(before.crypto);
    expect(after.pages).toHaveLength(4);
    expect(new Set(after.pages).size).toBe(4);
    expect(after.pages.filter((_, index) => index !== 2)).toEqual(before.pages);
    for (const key of ['/Rotate', '/CropBox']) expect(after.page(2)[key]).toEqual(before.page(1)[key]);
    expect(after.page(2)['/Resources']['/Properties']).toEqual(before.page(1)['/Resources']['/Properties']);
  }

  await unlockLayerCopy(page, 'reopened-protected.pdf', copied, layerCopyOwner, 4);
  const location = page.locator('.pdf-location-count');
  const opened = Number.parseInt((await location.textContent()).split(' ')[1], 10);
  for (let index = opened; index !== 3;) {
    const forward = index < 3;
    await button(page, forward ? 'Next PDF page' : 'Previous PDF page').click();
    index += forward ? 1 : -1;
    await expect(location).toHaveText('Page ' + index + ' of 4');
  }
  const canvas = page.locator('[data-pdf-paper="3"] canvas').first();
  await expect(canvas).toBeVisible();
  await button(page, 'Layers').click();
  const alternate = page.getByRole('checkbox', { name: 'Alternate layout', exact: true });
  await expect(alternate).not.toBeChecked();
  async function expectLayers(shown) {
    let pixels;
    await expect(async () => {
      pixels = await layerPixels(canvas);
      expect(pixels.operating).toBeGreaterThan(1000);
      if (shown) expect(pixels.alternate).toBeGreaterThan(1000);
      else expect(pixels.alternate).toBe(0);
    }).toPass({ timeout: 5000 });
    return pixels.alternate;
  }
  await expectLayers(false);
  await alternate.check();
  const visible = await expectLayers(true);
  await alternate.uncheck();
  await expectLayers(false);
  await page.screenshot({ path: proof.outputPath('reopened.png') });
  expect(outside).toEqual([]);
  await writeFile(proof.outputPath('browser-readback.json'), JSON.stringify({
    originalPages: before.pages, copiedPages: layerCopyAudit(qpdf, copied, layerCopyUser).pages,
    permissions: before.crypto.capabilities, copiedVisibleRedPixels: visible, outside,
  }, null, 2) + '\n');
});

test('keeps a protected direct layer action and refuses a chained quick copy atomically', async ({ page, baseURL }, proof) => {
  test.setTimeout(65_000);
  const qpdf = await openQpdf(layerCopyWasm);
  const original = await protectedCopyInput(qpdf, true);
  const outside = unexpectedPdfRequests(page, baseURL);
  await unlockLayerCopy(page, 'protected-actions.pdf', original, layerCopyUser, 3);
  expect(await save(page, 'Download this PDF', proof.outputPath('original.pdf'))).toEqual(original);
  const before = layerCopyAudit(qpdf, original, layerCopyUser);

  const overview = await layerCopyOrganizer(page);
  await duplicateLayerPage(overview, 3);
  await expect(overview.getByRole('alert')).toHaveText('Could not verify which PDF layers should be visible in the copy.');
  await expect(overview.locator('.page-overview-pick')).toHaveCount(3);
  await expect(button(overview, 'Undo page operation')).toBeDisabled();
  await button(overview, 'Return to editing').click();
  expect(await save(page, 'Download PDF', proof.outputPath('refused.pdf'))).toEqual(original);

  await button(page, 'Page overview').click();
  await duplicateLayerPage(overview, 1);
  await expect(overview.locator('.page-overview-pick')).toHaveCount(4, { timeout: 22_000 });
  await button(overview, 'Return to editing').click();
  const copied = await save(page, 'Download PDF', proof.outputPath('copied.pdf'));
  const after = layerCopyAudit(qpdf, copied, layerCopyUser);
  expect(after.crypto).toEqual(before.crypto);
  expect(after.pages.filter((_, index) => index !== 1)).toEqual(before.pages);
  const state = (audit, index) => audit.value(audit.page(index)['/Annots'][0])['/A']['/State'];
  expect(state(after, 1)).toEqual(state(before, 0));
  expect(after.groupRefs).toContain(state(after, 1)[1]);

  const loading = getDocument({ data: Uint8Array.from(copied), password: layerCopyOwner, verbosity: 0 });
  try {
    const document = await loading.promise;
    const config = await document.getOptionalContentConfig({ intent: 'display' });
    const [link] = (await (await document.getPage(2)).getAnnotations()).filter(({ subtype }) => subtype === 'Link');
    const group = config.getOrder().find((id) => config.getGroup(id)?.name === 'Alternate layout');
    expect(config.getGroup(group).visible).toBe(false);
    config.setOCGState(link.setOCGState);
    expect(config.getGroup(group).visible).toBe(true);
  } finally { await loading.destroy(); }
  expect(outside).toEqual([]);
});

test('preserves the crop origin across page branches and restores the original with one undo', { tag: '@file-compat' }, async ({ page }, proof) => {
  const doc = await readPdf(await inheritedPageTreePdf());
  // Keep the ordinary copy path. Page labels would already require a separate repair.
  doc.catalog.delete(PDFName.of('PageLabels'));
  doc.getPage(3).node.Parent().delete(PDFName.of('CropBox'));
  doc.getPage(3).setMediaBox(12, 18, 302, 417);
  const original = await doc.save({ updateFieldAppearances: false });
  await page.goto(toolHref(task, 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(asPdf('Offset pages.pdf', original));
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await overview.getByRole('textbox', { name: 'Page range to select', exact: true }).fill('4');
  await button(overview, 'Select range').click();
  await button(overview, 'Copy selected pages').click();
  const position = page.getByRole('dialog', { name: 'Copy selected pages', exact: true });
  await position.getByRole('textbox', { name: 'Copy before original page', exact: true }).fill('2');
  await button(position, 'Copy pages').click();
  await expect(overview.locator('.page-overview-pick')).toHaveCount(5, { timeout: 30_000 });
  await button(overview, 'Return to editing').click();
  const copy = await readPdf(await save(page, 'Download PDF', proof.outputPath('offset-copy.pdf')));
  expect(copy.getPages().map(sheet => sheet.getCropBox())).toEqual([0, 3, 1, 2, 3].map(i => doc.getPage(i).getCropBox()));
  await button(page, 'Undo PDF edit').click();
  expect(await save(page, 'Download PDF', proof.outputPath('undo.pdf'))).toEqual(Buffer.from(original));
});
