import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { embeddedFileOffsetFixture } from '../pdf-embedded-file-xref-fixture.mjs';
import { makePreflightFixture, sampleClaims } from '../pdf-preflight-fixture.mjs';
import { inspectPdfProperties } from '../../src/pdf/document-properties.js';
import { appendPdfRevision } from '../../src/pdf/edit/incremental-revision.js';
import { readPdfXmp } from '../../src/pdf/pdf-xmp.js';
import { editorPdfTool } from './pdf-reader-tool.js';

const key = PDFName.of;
const inputName = 'Dispatch handover.pdf';
const title = '交付清单 & <Version> 📄';
const button = (root, name) => root.getByRole('button', { name, exact: true });
const tool = (page) => page.getByRole('dialog', { name: 'Edit document properties' });
const finder = (page) => page.getByRole('dialog', { name: 'Find a PDF tool' });

async function source() {
  const pdf = await PDFDocument.load(await makePreflightFixture(), { updateMetadata: false });
  pdf.setTitle('Dispatch record');
  pdf.setAuthor('Records team');
  pdf.catalog.delete(key('Lang'));
  pdf.catalog.set(key('ViewerPreferences'), pdf.context.obj({ FitWindow: true }));
  const xml = sampleClaims().replace(/<dc:title>[\s\S]*?<\/dc:title>/, '');
  pdf.catalog.set(key('Metadata'), pdf.context.register(pdf.context.stream(xml, { Type: 'Metadata', Subtype: 'XML' })));
  return pdf.save({ updateFieldAppearances: false });
}

async function open(page, bytes) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: inputName, mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
  await expect(page.getByRole('heading', { name: 'Dispatch handover', exact: true, level: 1 })).toBeVisible();
}

async function download(page, dialog) {
  const [saved] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download corrected copy').click()]);
  return { saved, bytes: await readFile(await saved.path()) };
}

function originalDownload(page) {
  return button(page, 'Download original ' + inputName).or(button(page, 'Download this PDF'));
}

test('fixes document properties from a scoped delivery check, reviews a local copy and returns to the same finding', async ({ page }, evidence) => {
  const original = await source();
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, original);
  const origin = new URL(page.url()).origin;
  const outside = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) outside.push(request.url());
  });
  await button(page, 'Share PDF').click();
  await button(page.getByRole('dialog', { name: 'Share this PDF' }), 'Check PDF delivery').click();
  const checks = page.getByRole('dialog', { name: 'Check PDF delivery' });
  await expect(checks.getByText('PDF/UA-1 · Local check')).toBeVisible();
  await checks.getByLabel('Pages to check').fill('2');
  await button(checks, 'Check pages').click();
  await expect(checks.getByText('Pages checked · 2 (1 of 2)')).toBeVisible();
  const repair = button(checks, 'Fix primary language');
  await repair.click();
  const dialog = tool(page);
  const language = dialog.getByLabel('Primary language', { exact: true });
  const displayTitle = dialog.getByRole('checkbox', { name: 'Display the document title in PDF readers' });
  await expect(language).toBeFocused();
  await language.fill('en_US');
  await expect(dialog.getByRole('alert')).toContainText('Enter a language code');
  await language.fill('zh-hans');
  await button(dialog, 'Review corrected copy').click();
  const result = dialog.getByRole('region', { name: 'Verified changes' });
  await expect(result).toContainText('zh-Hans');
  await expect(result).toBeFocused();
  await expect(result).not.toContainText('Document title');
  await dialog.getByRole('textbox', { name: 'Document title', exact: true }).fill(title);
  await displayTitle.check();
  await button(dialog, 'Review corrected copy').click();
  await expect(result).toContainText(title);
  await expect(result).toContainText('Show title');
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('properties-mobile.png') });
  await page.evaluate(() => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download !== 'Dispatch handover.properties.pdf') return click.call(this);
      HTMLAnchorElement.prototype.click = click;
      URL.revokeObjectURL(this.href);
      this.remove();
      throw new DOMException('Synthetic download failure', 'NotAllowedError');
    };
  });
  await button(dialog, 'Download corrected copy').press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText('The copy could not be saved. Try again.');
  await expect(result).toContainText(title);
  const { saved, bytes } = await download(page, dialog);
  expect(saved.suggestedFilename()).toBe('Dispatch handover.properties.pdf');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  const notice = dialog.getByRole('status').filter({ hasText: 'Download requested for' });
  await expect(notice).toBeVisible();
  await expect(notice).toHaveText('Download requested for Dispatch handover.properties.pdf. Check your browser downloads.');
  await expect(notice.locator('bdi')).toHaveText('Dispatch handover.properties.pdf');
  const facts = await inspectPdfProperties(bytes);
  expect(facts).toMatchObject({ title, legacyTitle: title, language: 'zh-Hans', displayTitle: true, pages: 2 });
  const copy = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(copy.getAuthor()).toBe('Records team');
  expect(copy.catalog.lookup(key('ViewerPreferences')).lookup(key('FitWindow')).asBoolean()).toBe(true);
  expect(readPdfXmp(copy.catalog).profiles.access).toEqual({ part: ['1'] });
  if (process.env.STRATA_SAVE_EVIDENCE) await saved.saveAs(evidence.outputPath('Dispatch handover.properties.pdf'));
  await button(dialog, 'Close').click();
  await expect(repair).toBeFocused();
  await expect(checks.getByLabel('Pages to check')).toHaveValue('2');
  await button(checks, 'Close dialog').click();
  const [unchanged] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await unchanged.path())).toEqual(Buffer.from(original));
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(outside).toEqual([]);
});

test('uses the editor working snapshot and retains its edit history', async ({ page }) => {
  await open(page, await source());
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor' });
  await button(editor, 'Organize pages').click();
  await button(editor, 'Page overview').click();
  const organizer = page.getByRole('dialog', { name: 'Page overview' });
  await button(organizer, 'Rotate right').click();
  await expect(button(organizer, 'Undo page operation')).toBeEnabled();
  await button(organizer, 'Close dialog').click();
  await button(editor, 'Find PDF tools').click();
  const search = finder(page).getByRole('combobox');
  await search.fill('change document title');
  await expect(finder(page).getByRole('option', { name: /Edit document properties/ })).toBeVisible();
  await search.press('Enter');
  const dialog = tool(page);
  await dialog.getByRole('textbox', { name: 'Document title', exact: true }).fill('Rotated handover');
  await button(dialog, 'Review corrected copy').click();
  const { bytes } = await download(page, dialog);
  const saved = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(saved.getPage(0).getRotation().angle).toBe(90);
  expect(saved.getTitle()).toBe('Rotated handover');
  await button(dialog, 'Close').click();
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
  await expect.poll(() => page.workers().filter((worker) => /document-properties\.worker/.test(worker.url())).length).toBe(0);
});

test('checks and downloads a source with surplus cross-reference entries', async ({ page }, evidence) => {
  const pdf = await PDFDocument.load(await source(), { updateMetadata: false });
  const original = Buffer.from(await pdf.save({ useObjectStreams: false, updateFieldAppearances: false }));
  const beginTrailer = original.lastIndexOf('trailer');
  const trailer = original.toString('latin1', beginTrailer).replace(/(\/Size )\d+/u, (_, prefix) => prefix + '1000');
  const input = Buffer.concat([original.subarray(0, beginTrailer), Buffer.from(trailer, 'latin1')]);
  await open(page, input);
  await button(page, 'Find PDF tools').click();
  await finder(page).getByRole('combobox').fill('Edit document properties');
  await finder(page).getByRole('option', { name: /Edit document properties/ }).click();
  const dialog = tool(page);
  const field = dialog.getByRole('textbox', { name: 'Document title', exact: true });
  await field.fill(title);
  await button(dialog, 'Review corrected copy').click();
  await expect(dialog.getByRole('region', { name: 'Verified changes' })).toContainText(title);
  const { bytes, saved } = await download(page, dialog);
  const checked = await inspectPdfProperties(bytes);
  expect(checked).toMatchObject({ title, legacyTitle: title, pages: 2 });
  expect((await PDFDocument.load(bytes, { updateMetadata: false })).getAuthor()).toBe('Records team');
  if (process.env.STRATA_SAVE_EVIDENCE) await saved.saveAs(evidence.outputPath('xref-surplus.properties.pdf'));
  await button(dialog, 'Close').click();
  const [previous] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await previous.path())).toEqual(input);
});

test('prepares verified properties copies for classic and packed cross-reference offsets and keeps originals', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const cases = ['offset-plain-classic', 'offset-packed-stream', 'ambiguous-packed-stream'];
  for (const name of cases) {
    const repairable = name !== 'ambiguous-packed-stream';
    const fixture = await readFile(new URL('../fixtures/pdf-document-properties/' +
      (repairable ? name : 'offset-packed-stream') + '.pdf', import.meta.url));
    const originalFooter = fixture.subarray(fixture.lastIndexOf('startxref'));
    const input = repairable ? fixture : Buffer.concat([fixture, Buffer.from('\n'), originalFooter]);
    await open(page, input);
    await button(page, 'Find PDF tools').click();
    await finder(page).getByRole('combobox').fill('Edit document properties');
    await finder(page).getByRole('option', { name: /Edit document properties/ }).click();
    const dialog = tool(page);
    const field = dialog.getByRole('textbox', { name: 'Document title', exact: true });
    await field.fill(title);
    await button(dialog, 'Review corrected copy').click();
    if (repairable) {
      await expect(dialog.getByRole('region', { name: 'Verified changes' })).toContainText(title);
      const { bytes, saved } = await download(page, dialog);
      const copy = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
      expect(copy.getTitle()).toBe(title);
      expect(copy.getForm().getTextField('Project name').getText()).toBe('Old value');
      expect(copy.getPages().map((entry) => entry.getSize())).toEqual([{ width: 320, height: 440 }, { width: 400, height: 300 }]);
      if (process.env.STRATA_SAVE_EVIDENCE) await saved.saveAs(evidence.outputPath(name + '.properties.pdf'));
    } else {
      await expect(dialog.getByRole('alert')).toHaveText('The updated copy could not be verified. Try again or check the source file.');
      await expect(field).toHaveValue(title);
      await expect(button(dialog, 'Download corrected copy')).toHaveCount(0);
    }
    await button(dialog, 'Close').click();
    const [original] = await Promise.all([page.waitForEvent('download'), originalDownload(page).click()]);
    expect(await readFile(await original.path())).toEqual(input);
  }
});

for (const [name, width, variant] of [
  ['plain-classic', 1440], ['predictor12-pdfcraft', 1920], ['plain-classic', 1440, 'cr'],
  ['plain-classic', 1440, 'bom'], ['predictor12-qpdf', 1920, 'bom'],
]) {
  const example = variant === 'cr' ? 'classic with a padded CR footer' : variant === 'bom' ? 'BOM-prefixed ' + name : name;
  test(`downloads a verified properties copy for a late cross-reference offset in ${example}`, async ({ page }, evidence) => {
    await page.setViewportSize({ width, height: 1000 });
    const source = await readFile(new URL(`../fixtures/pdf-document-properties/${name}.pdf`, import.meta.url));
    const prefix = variant === 'bom' ? Buffer.from([0xef, 0xbb, 0xbf]) : null;
    const healthy = prefix && Buffer.concat([prefix, source]);
    const footer = /\nstartxref\r?\n(\d+)\r?\n%%EOF[\r\n]*$/u.exec(source.toString('latin1'));
    expect(footer).not.toBeNull();
    const late = String(Number(footer[1]) + 16);
    expect(late).toHaveLength(footer[1].length);
    source.write(late, footer.index + footer[0].indexOf(footer[1]), 'ascii');
    const input = variant === 'cr' ? Buffer.concat([source.subarray(0, footer.index),
      Buffer.from(`\rstartxref\r \t${late}\t \r%%EOF\r\t\r`)]) : prefix ? Buffer.concat([prefix, source]) : source;
    await open(page, input);
    if (healthy) {
      await expect(page.getByText('Opened a repaired PDF copy.', { exact: true })).toBeVisible();
      await expect(button(page, 'Open page jump')).toContainText('Page 1 of 2');
      const repaired = await download(page, page);
      expect(repaired.bytes).toEqual(healthy);
      if (process.env.STRATA_SAVE_EVIDENCE) await repaired.saved.saveAs(evidence.outputPath(name + '-bom-reader-repaired.pdf'));
    }
    const origin = new URL(page.url()).origin;
    const outside = [];
    page.on('request', (request) => {
      if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) outside.push(request.url());
    });
    await button(page, 'Find PDF tools').click();
    await finder(page).getByRole('combobox').fill('Edit document properties');
    await finder(page).getByRole('option', { name: /Edit document properties/ }).click();
    const dialog = tool(page);
    await dialog.getByRole('textbox', { name: 'Document title', exact: true }).fill(title);
    await button(dialog, 'Review corrected copy').click();
    await expect(dialog.getByRole('region', { name: 'Verified changes' })).toContainText(title);
    const { saved, bytes } = await download(page, dialog);
    const copy = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    expect(copy.getTitle()).toBe(title);
    expect(copy.getPageCount()).toBe(2);
    expect(copy.getForm().getTextField('Project name').getText()).toBe('Old value');
    if (process.env.STRATA_SAVE_EVIDENCE) {
      const artifact = variant === 'cr' ? 'plain-classic-padded-cr' : prefix ? name + '-bom' : name;
      await saved.saveAs(evidence.outputPath(`${artifact}-late.properties.pdf`));
    }
    await button(dialog, 'Close').click();
    const [original] = await Promise.all([page.waitForEvent('download'), originalDownload(page).click()]);
    expect(await readFile(await original.path())).toEqual(input);
    if (prefix && process.env.STRATA_SAVE_EVIDENCE) await original.saveAs(evidence.outputPath(name + '-bom-displaced.pdf'));
    expect(outside).toEqual([]);
  });
}

for (const [name, width, options] of [
  ['a classic xref table', 1440, {}],
  ['a primary xref stream', 1920, { packed: true }],
  ['classic tables in the host and appendix', 1920, { appendixPacked: false }],
]) {
  test(`opens the repaired two-page host with a stored PDF appendix and ${name}`, async ({ page, baseURL }, proof) => {
    await page.setViewportSize({ width, height: 960 });
    const { bytes: input, appendix } = await embeddedFileOffsetFixture(options);
    const healthy = Buffer.from(input);
    const engineRequests = [], outside = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith('/qpdf.wasm')) engineRequests.push(url.pathname);
      if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) outside.push(url.href);
    });
    if (!options.packed) {
      await open(page, healthy);
      await expect(button(page, 'Open page jump')).toContainText('Page 1 of 2');
      await expect(page.getByText('Opened a repaired PDF copy.', { exact: true })).toHaveCount(0);
      expect(engineRequests).toEqual([]);
    }
    const footer = /\nstartxref\r?\n(\d+)\r?\n%%EOF[\r\n]*$/u.exec(input.toString('latin1'));
    const displaced = String(Number(footer[1]) + 16);
    expect(displaced).toHaveLength(footer[1].length);
    input.write(displaced, footer.index + footer[0].indexOf(footer[1]), 'ascii');
    await writeFile(proof.outputPath('displaced.pdf'), input);
    await open(page, input);
    await expect(page.getByText('Opened a repaired PDF copy.', { exact: true })).toBeVisible();
    await expect(button(page, 'Open page jump')).toContainText('Page 1 of 2');
    await button(page, 'Reading').click();
    await expect(page.getByRole('article', { name: 'Reading text page 1' })).toContainText('Inspection binder');
    await button(page, 'Next PDF page').click();
    await expect(page.getByRole('article', { name: 'Reading text page 2' })).toContainText('Original summary');
    const [repaired] = await Promise.all([page.waitForEvent('download'), button(page, 'Download corrected copy').click()]);
    expect(repaired.suggestedFilename()).toBe('Dispatch handover.repaired.pdf');
    const repairedBytes = await readFile(await repaired.path());
    expect(repairedBytes).toEqual(healthy);
    await writeFile(proof.outputPath('reader-repaired.pdf'), repairedBytes);
    await button(page, 'Find PDF tools').click();
    await finder(page).getByRole('combobox').fill('Edit document properties');
    await finder(page).getByRole('option', { name: /Edit document properties/u }).click();
    const dialog = tool(page);
    await dialog.getByRole('textbox', { name: 'Document title', exact: true }).fill(title);
    await button(dialog, 'Review corrected copy').click();
    await expect(dialog.getByRole('region', { name: 'Verified changes' })).toContainText(title);
    const { saved, bytes } = await download(page, dialog);
    await saved.saveAs(proof.outputPath('corrected.pdf'));
    const copy = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    expect(copy.getTitle()).toBe(title);
    expect(copy.getPageCount()).toBe(2);
    expect(copy.getForm().getTextField('Reference').getText()).toBe('REF-074');
    const names = copy.catalog.lookup(key('Names'), PDFDict).lookup(key('EmbeddedFiles'), PDFDict).lookup(key('Names'), PDFArray);
    const stream = names.lookup(1, PDFDict).lookup(key('EF'), PDFDict).lookup(key('F'), PDFRawStream);
    expect(Buffer.from(stream.getContents())).toEqual(Buffer.from(appendix));
    await button(dialog, 'Close').click();
    const [original] = await Promise.all([page.waitForEvent('download'), button(page, 'Download original ' + inputName).click()]);
    expect(await readFile(await original.path())).toEqual(input);
    expect(outside).toEqual([]);
  });
}

test('opens and downloads a repaired classic PDF with one earlier rotation', async ({ page }, proof) => {
  test.setTimeout(60_000);
  const source = await readFile(new URL('../fixtures/pdf-document-properties/plain-classic.pdf', import.meta.url));
  const pdf = await PDFDocument.load(source, { updateMetadata: false });
  const sheet = pdf.getPage(1);
  sheet.setRotation(degrees(270));
  const expected = Buffer.from(appendPdfRevision(source, pdf.context, [[sheet.ref, sheet.node]]));
  const displace = (bytes) => {
    const input = Buffer.from(bytes);
    const footer = /\nstartxref\n(\d+)\n%%EOF\n?$/u.exec(input.toString('latin1'));
    expect(footer).not.toBeNull();
    const displaced = String(Number(footer[1]) + 16);
    expect(displaced).toHaveLength(footer[1].length);
    input.write(displaced, footer.index + footer[0].indexOf(footer[1]), 'ascii');
    return input;
  };
  const input = displace(expected);

  await open(page, input);
  await expect(page.getByText('Opened a repaired PDF copy.', { exact: true })).toBeVisible();
  const repaired = await download(page, page);
  expect(repaired.saved.suggestedFilename()).toBe('Dispatch handover.repaired.pdf');
  expect(repaired.bytes).toEqual(expected);
  expect(repaired.bytes.subarray(0, source.length)).toEqual(source);
  const [original] = await Promise.all([page.waitForEvent('download'), originalDownload(page).click()]);
  expect(await readFile(await original.path())).toEqual(input);

  await button(page, 'Find PDF tools').click();
  await finder(page).getByRole('combobox').fill('Edit document properties');
  await finder(page).getByRole('option', { name: /Edit document properties/u }).click();
  const dialog = tool(page);
  await dialog.getByRole('textbox', { name: 'Document title', exact: true }).fill(title);
  await button(dialog, 'Review corrected copy').click();
  await expect(dialog.getByRole('region', { name: 'Verified changes' })).toContainText(title);
  const { saved, bytes } = await download(page, dialog);
  const updated = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  expect(updated.getTitle()).toBe(title);
  expect(updated.getPages().map((entry) => entry.getRotation().angle)).toEqual([0, 270]);
  expect(updated.getForm().getTextField('Project name').getText()).toBe('Old value');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await repaired.saved.saveAs(proof.outputPath('classic-rotation-repaired.pdf'));
    await original.saveAs(proof.outputPath('classic-rotation-displaced.pdf'));
    await saved.saveAs(proof.outputPath('classic-rotation-properties.pdf'));
  }
  await open(page, bytes);
  await expect(page.getByText('Opened a repaired PDF copy.', { exact: true })).toHaveCount(0);
  await expect(button(page, 'Open page jump')).toContainText('Page 1 of 2');

  const prior = await PDFDocument.load(expected, { updateMetadata: false });
  const rotated = prior.getPage(1);
  rotated.setRotation(degrees(180));
  const extraRevision = displace(appendPdfRevision(expected, prior.context, [[rotated.ref, rotated.node]]));
  await open(page, extraRevision);
  await expect(page.getByText('Opened a repaired PDF copy.', { exact: true })).toHaveCount(0);
  await expect(button(page, 'Download corrected copy')).toHaveCount(0);
  const [unchanged] = await Promise.all([page.waitForEvent('download'), originalDownload(page).click()]);
  expect(await readFile(await unchanged.path())).toEqual(extraRevision);
  if (process.env.STRATA_SAVE_EVIDENCE) await unchanged.saveAs(proof.outputPath('classic-three-revisions-unchanged.pdf'));
});

for (const [direction, shift] of [['early', -16], ['late', 16]]) {
  test(`reopens a repaired PDF stream and saves the next verified revision (${direction})`, async ({ page }, proof) => {
    test.setTimeout(65_000);
    const source = await readFile(new URL('../fixtures/pdf-document-properties/predictor12-pdfcraft.pdf', import.meta.url));
    const pdf = await PDFDocument.load(source, { updateMetadata: false });
    const second = pdf.getPage(1);
    second.setRotation(degrees(270));
    const expected = Buffer.from(appendPdfRevision(source, pdf.context, [[second.ref, second.node]]));
    const input = Buffer.from(expected);
    const footer = /\nstartxref\n(\d+)\n%%EOF\n?$/u.exec(input.toString('latin1'));
    expect(footer).not.toBeNull();
    const displaced = String(Number(footer[1]) + shift);
    expect(displaced).toHaveLength(footer[1].length);
    input.write(displaced, footer.index + footer[0].indexOf(footer[1]), 'ascii');

    await open(page, input);
    await expect(page.getByText('Opened a repaired PDF copy.', { exact: true })).toBeVisible();
    const repaired = await download(page, page);
    expect(repaired.bytes).toEqual(expected);
    const save = async (trigger, artifact) => {
      const [event] = await Promise.all([page.waitForEvent('download'), trigger.click()]);
      if (process.env.STRATA_SAVE_EVIDENCE) await event.saveAs(proof.outputPath(direction + '-' + artifact + '.pdf'));
      return readFile(await event.path());
    };
    expect(await save(originalDownload(page), 'original')).toEqual(input);
    if (process.env.STRATA_SAVE_EVIDENCE) await repaired.saved.saveAs(proof.outputPath(direction + '-repaired.pdf'));

    await button(page, 'Edit PDF').click();
    await (await editorPdfTool(page, 'Organize pages')).click();
    const panel = page.getByRole('region', { name: 'Organize pages', exact: true });
    await button(panel, 'Rotate right').click();
    const ordinary = await save(button(page, 'Download PDF'), 'ordinary');
    const history = await save(button(panel, 'Download with previous revisions'), 'history');
    expect(history.subarray(0, expected.length)).toEqual(expected);
    expect(history.subarray(expected.length).toString('latin1')).toContain('/Prev ' + footer[1]);
    for (const bytes of [ordinary, history]) {
      const reopened = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
      expect(reopened.getPages().map((item) => item.getRotation().angle)).toEqual([90, 270]);
      expect(reopened.getForm().getTextField('Project name').getText()).toBe('Old value');
    }
    await button(page, 'Undo PDF edit').click();
    expect(await save(button(page, 'Download PDF'), 'undo')).toEqual(expected);
    await open(page, history);
    await expect(page.getByText('Opened a repaired PDF copy.', { exact: true })).toHaveCount(0);
    await expect(button(page, 'Open page jump')).toContainText('Page 1 of 2');
  });
}

test('shows the default XMP title when the PDF has no Info title', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([360, 208]);
  pdf.context.trailerInfo.Info = undefined;
  const alternative = '<rdf:li xml:lang="fr-CA">Consignes locales</rdf:li>';
  const xml = sampleClaims().replace('<rdf:li xml:lang="x-default">', alternative + '<rdf:li xml:lang="x-default">');
  pdf.catalog.set(key('Metadata'), pdf.context.register(pdf.context.stream(xml, { Type: 'Metadata', Subtype: 'XML' })));
  const bytes = Buffer.from(await pdf.save({ useObjectStreams: false }));
  bytes.write('%PDF-2.0', 0, 'ascii');

  await open(page, bytes);
  await button(page, 'Page details').click();
  const detailsTitle = page.getByRole('complementary', { name: 'Document details' }).locator('.pdf-title');
  await expect(detailsTitle).toHaveText('Dispatch handover');

  pdf.setTitle('Legacy dispatch title');
  await open(page, await pdf.save({ useObjectStreams: false }));
  await button(page, 'Page details').click();
  await expect(detailsTitle).toHaveText('Legacy dispatch title');
});
