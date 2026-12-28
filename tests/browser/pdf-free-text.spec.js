import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString, StandardFonts } from 'pdf-lib';
import { openQpdf } from '../../src/pdf/qpdf-engine.js';
import { pageImageFixture } from '../pdf-image-edit-fixture.mjs';
import { editablePdf } from '../pdf-fixture.mjs';
import { freeTextAppearancePdf, freeTextAppearancePhotoPdf, sharedFreeTextOriginal, sharedFreeTextUpdate } from '../pdf-free-text-appearance-fixture.mjs';
import { editorPdfTool } from './pdf-reader-tool.js';

const firstText = '资源恢复后添加 / Edited after recovery\n第二行须完整显示 / Second line stays visible\n末行结束 / Final line';
const button = (page, name) => page.getByRole('button', { name, exact: true });
const options = (page) => page.getByRole('complementary', { name: 'Edit options', exact: true });
const paper = (page) => page.locator('.edit-sheet');
const mark = (page, text) => paper(page).getByRole('button', { name: text.replace(/\n/g, ' '), exact: true });
const key = (name) => PDFName.of(name);

async function resizeSelectedAnnotation(page, dx, dy) {
  const handle = button(page, 'Resize selected object');
  await expect(handle).toBeEnabled();
  await handle.scrollIntoViewIfNeeded();
  await expect(handle).toBeInViewport();
  await handle.click({ trial: true });
  const visible = await handle.boundingBox();
  const x = visible.x + visible.width / 2;
  const y = visible.y + visible.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
  await expect(handle).toBeEnabled();
}

async function openEditor(page, bytes, second = false) {
  await page.getByLabel('Choose a local file').setInputFiles({ name: 'wrapped-text.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  if (second) await button(page, 'Next PDF page').click();
  await button(page, 'Edit PDF').click();
  await expect(paper(page).locator('img')).toBeVisible({ timeout: 15_000 });
}

async function downloadApplied(page, pending = []) {
  let action = button(page, 'Download PDF');
  if (pending.length) {
    await action.click();
    const dialog = page.getByRole('dialog', { name: 'Page annotations · Unsaved changes', exact: true });
    const drafts = dialog.locator('textarea[readonly]');
    await expect(drafts).toHaveCount(pending.length);
    expect(await drafts.evaluateAll((fields) => fields.map((field) => field.value).sort())).toEqual([...pending].sort());
    action = button(dialog, 'Download without these changes');
  }
  const [file] = await Promise.all([page.waitForEvent('download'), action.click()]);
  return file;
}

async function output(page, run, filename, pageIndex, contents, pending) {
  const download = await downloadApplied(page, pending);
  const path = run.outputPath(filename + '.pdf');
  await download.saveAs(path);
  const bytes = await readFile(path);
  const document = await PDFDocument.load(bytes);
  const target = document.getPage(pageIndex);
  const note = target.node.Annots().asArray().map((ref) => document.context.lookup(ref))
    .find((annotation) => annotation.lookup(key('Subtype')).toString() === '/FreeText');
  expect(note?.lookup(key('Contents')).decodeText().replace(/\r\n?/g, '\n')).toBe(contents);
  expect(note.lookup(key('F')).asNumber() & 4).toBe(4);
  expect(note.lookup(key('AP')).lookup(key('N')).getContentsSize()).toBeGreaterThan(0);
  const { x, y, width, height } = target.getCropBox();
  const [left, bottom, right, top] = note.lookup(key('Rect')).asArray().map((coordinate) => coordinate.asNumber());
  expect(left).toBeGreaterThanOrEqual(x - .1);
  expect(bottom).toBeGreaterThanOrEqual(y - .1);
  expect(right).toBeLessThanOrEqual(x + width + .1);
  expect(top).toBeLessThanOrEqual(y + height + .1);
  return { bytes, note, width: right - left, height: top - bottom };
}

async function freeTextWitness(bytes) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  return pdf.getPages().slice(0, 2).map((sheet) => {
    const note = sheet.node.Annots().lookup(0);
    const appearance = note.get(key('AP'));
    const normal = pdf.context.lookup(appearance).lookup(key('N'));
    return { contents: note.lookup(key('Contents')).decodeText(), rectangle: note.lookup(key('Rect')).toString(),
      appearance: appearance instanceof PDFRef ? String(appearance) : null,
      program: Buffer.from(decodePDFRawStream(normal).decode()) };
  });
}

test('fits a native mixed-language annotation on a rotated crop through placement, style, resize and reopen', async ({ page }, run) => {
  await page.goto('./?lang=en');
  await openEditor(page, await pageImageFixture(), true);
  await page.getByLabel('Page zoom', { exact: true }).selectOption('page');
  await button(page, 'Add text').click();
  await options(page).getByRole('textbox', { name: 'Text', exact: true }).fill(firstText);
  await button(page, 'Place in the middle').click();
  await expect(mark(page, firstText)).toBeVisible();
  const placed = await output(page, run, 'placed', 1, firstText);
  const resources = (await PDFDocument.load(placed.bytes)).catalog.lookup(key('AcroForm'));
  expect(resources.lookup(key('Fields'))?.size()).toBe(0);
  expect(placed.width).toBeGreaterThan(85);

  const edited = firstText + '\n编辑后保留 / Retain after updating';
  await options(page).getByRole('textbox', { name: 'Annotation text', exact: true }).fill(edited);
  await options(page).getByLabel('Font size', { exact: true }).fill('24');
  await options(page).getByLabel('Text color', { exact: true }).fill('#134b98');
  await options(page).getByRole('combobox', { name: 'Alignment', exact: true }).selectOption('center');
  await button(page, 'Update annotation').click();
  await expect(mark(page, edited)).toBeVisible();
  const restyled = await output(page, run, 'restyled', 1, edited);
  expect(restyled.width).toBeGreaterThan(placed.width);
  expect(restyled.note.lookup(key('Q')).asNumber()).toBe(1);
  expect(restyled.note.lookup(key('RC')).decodeText()).toContain('font-size:24.0pt');
  expect(restyled.note.lookup(key('RC')).decodeText()).toMatch(/#134b98/i);

  await resizeSelectedAnnotation(page, -40, 20);
  const resized = await output(page, run, 'resized', 1, edited);
  expect(resized.height).toBeLessThan(restyled.height);
  expect(resized.note.lookup(key('RC')).decodeText()).toContain('font-size:24.0pt');
  await button(page, 'Undo PDF edit').click();
  await expect(mark(page, edited)).toBeVisible();
  const undone = await output(page, run, 'undo-resize', 1, edited);
  expect(undone.height).toBeCloseTo(restyled.height, 1);
  await button(page, 'Redo PDF edit').click();
  await expect(mark(page, edited)).toBeVisible();
  const redone = await output(page, run, 'redo-resize', 1, edited);
  expect(redone.height).toBeCloseTo(resized.height, 1);

  await page.reload();
  await openEditor(page, redone.bytes, true);
  await mark(page, edited).click();
  const expanded = edited + '\n重新打开后修改 / Reopened and updated';
  await options(page).getByRole('textbox', { name: 'Annotation text', exact: true }).fill(expanded);
  await options(page).getByLabel('Font size', { exact: true }).fill('18');
  await button(page, 'Update annotation').click();
  await expect(mark(page, expanded)).toBeVisible();
  await output(page, run, 'reopened', 1, expanded);
});

test('updates one shared PDF text appearance and preserves its neighbor through undo and redo', async ({ page }, run) => {
  test.setTimeout(105_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const original = 'Initial site reading';
  const updated = 'Reviewed site reading';
  const peerDraft = 'Pending note from the second page';
  const fixture = await PDFDocument.create();
  const helvetica = await fixture.embedFont(StandardFonts.Helvetica);
  const appearance = fixture.context.flateStream('0 g BT /Helv 16 Tf 6 15 Td (' + original + ') Tj ET', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 244, 42], Resources: { Font: { Helv: helvetica.ref } },
  });
  const shared = fixture.context.register(fixture.context.obj({ N: fixture.context.register(appearance) }));
  for (const [index, title] of ['North inspection sheet', 'South inspection sheet'].entries()) {
    const sheet = fixture.addPage([500, 370]);
    sheet.drawText(title, { x: 47, y: 292, size: 20, font: helvetica });
    sheet.node.addAnnot(fixture.context.register(fixture.context.obj({ Type: 'Annot', Subtype: 'FreeText', P: sheet.ref,
      Rect: [47, 160, 291, 202], F: 4, Contents: PDFString.of(original), DA: PDFString.of('0 g /Helv 16 Tf'),
      NM: PDFString.of('inspection-note-' + index), AP: shared,
    })));
  }
  const input = Buffer.from(await fixture.save({ useObjectStreams: false }));
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  const field = () => options(page).getByRole('textbox', { name: 'Annotation text', exact: true });
  const jump = (number) => button(editor, 'Page ' + number).click();
  async function download(name, pending) {
    const copy = await downloadApplied(page, pending);
    const path = run.outputPath(name + '.pdf');
    await copy.saveAs(path);
    const bytes = await readFile(path);
    const document = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    const notes = document.getPages().map((sheet) => {
      const annotation = sheet.node.Annots().lookup(0);
      const stream = annotation.lookup(key('AP')).lookup(key('N'));
      return { name: annotation.lookup(key('NM')).decodeText(), contents: annotation.lookup(key('Contents')).decodeText(),
        appearance: Buffer.from(decodePDFRawStream(stream).decode()), rotation: sheet.getRotation().angle,
        rectangle: annotation.lookup(key('Rect')).toString(), appearanceBox: stream.dict.lookup(key('BBox')).toString() };
    });
    return { bytes, notes };
  }

  await page.goto('./?lang=en');
  await openEditor(page, input);
  await (await editorPdfTool(page, 'Organize pages')).click();
  await button(editor, 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await button(overview, 'Page 2').click();
  await button(overview, 'Rotate right').click();
  await expect(button(overview, 'Undo page operation')).toBeEnabled();
  await button(overview, 'Return to editing').click();
  const rotated = await download('before-update');
  expect(rotated.notes.map(({ rotation }) => rotation)).toEqual([0, 90]);

  await jump(2);
  await mark(page, original).click();
  await field().fill(peerDraft);
  await jump(1);
  await mark(page, original).click();
  await field().fill(updated);
  await resizeSelectedAnnotation(page, -60, 5);
  const resized = await download('after-resize', [updated, peerDraft]);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(resized.notes[0].contents).toBe(original);
  expect(resized.notes[0].rectangle).not.toEqual(rotated.notes[0].rectangle);
  expect(resized.notes[1]).toEqual(rotated.notes[1]);
  await expect(field()).toHaveValue(updated);
  await button(editor, 'Undo PDF edit').click();
  await mark(page, original).click();
  await expect(field()).toHaveValue(updated);

  const frame = await editor.evaluateHandle((workspace) => {
    let empty = 0;
    const observer = new MutationObserver(() => {
      if (!workspace.querySelector('.edit-sheet img')) empty++;
    });
    observer.observe(workspace, { childList: true, subtree: true });
    return { stop: () => { observer.disconnect(); return empty; } };
  });
  await button(options(page), 'Update annotation').click();
  await expect(mark(page, updated)).toBeVisible();
  expect(await frame.evaluate((watcher) => watcher.stop())).toBe(0);
  await frame.dispose();
  const edited = await download('after-update', [peerDraft]);
  expect(edited.notes[0].contents).toBe(updated);
  expect(edited.notes[0].appearance).not.toEqual(rotated.notes[0].appearance);
  expect(edited.notes[1]).toEqual(rotated.notes[1]);

  await jump(2);
  await mark(page, original).click();
  await expect(field()).toHaveValue(peerDraft);
  await button(editor, 'Undo PDF edit').click();
  await expect(button(editor, 'Page 2')).toHaveAttribute('aria-current', 'page');
  const undone = await download('after-undo', [peerDraft]);
  expect(undone.notes).toEqual(rotated.notes);
  await mark(page, original).click();
  await expect(field()).toHaveValue(peerDraft);

  await button(editor, 'Redo PDF edit').click();
  const redone = await download('after-redo', [peerDraft]);
  expect(redone.notes).toEqual(edited.notes);
  await mark(page, original).click();
  await expect(field()).toHaveValue(peerDraft);
  await button(options(page), 'Discard changes').click();

  await button(editor, 'Undo PDF edit').click();
  await button(editor, 'Undo PDF edit').click();
  expect((await download('after-prior-undo')).bytes).toEqual(input);
});

test('resizes an inline PDF text annotation without changing its peer or detaching its draft', async ({ page }, run) => {
  test.setTimeout(80_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const input = Buffer.from(await freeTextAppearancePdf({ mode: 'inline' }));
  const label = sharedFreeTextOriginal;
  const pending = 'Keep this text pending while resizing';
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  const field = () => options(page).getByRole('textbox', { name: 'Annotation text', exact: true });
  async function snapshot(name, drafts) {
    const { bytes } = await output(page, run, 'inline-' + name, 0, label, drafts);
    const document = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    const [target, peer, route] = document.getPages();
    const notes = [target, peer].map((sheet) => {
      const reference = sheet.node.Annots().get(0);
      const annotation = document.context.lookup(reference);
      const appearance = annotation.get(key('AP'));
      const normal = document.context.lookup(appearance).lookup(key('N'));
      return { reference: reference instanceof PDFRef ? String(reference) : null,
        appearance: appearance instanceof PDFRef ? String(appearance) : null,
        contents: annotation.lookup(key('Contents')).decodeText(), rectangle: annotation.lookup(key('Rect')).toString(),
        program: Buffer.from(decodePDFRawStream(normal).decode()) };
    });
    return { bytes, notes, rotation: route.getRotation().angle };
  }

  await page.goto('./?lang=en');
  await openEditor(page, input);
  await (await editorPdfTool(page, 'Organize pages')).click();
  await button(editor, 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await button(overview, 'Page 3').click();
  await button(overview, 'Rotate right').click();
  await button(overview, 'Return to editing').click();
  const before = await snapshot('before');
  expect(before.rotation).toBe(90);
  expect(before.notes[0].reference).toBeNull();
  expect(before.notes[0].appearance).toBe(before.notes[1].appearance);

  await button(editor, 'Page 1').click();
  await mark(page, label).click();
  await field().fill(pending);
  await resizeSelectedAnnotation(page, -70, 2);
  await expect(field()).toHaveValue(pending);
  const resized = await snapshot('resized', [pending]);
  expect(resized.rotation).toBe(90);
  expect(resized.notes[0].reference).toBeTruthy();
  expect(resized.notes[0].appearance).toBeNull();
  expect(resized.notes[0].rectangle).not.toEqual(before.notes[0].rectangle);
  expect(resized.notes[1]).toEqual(before.notes[1]);

  await button(editor, 'Undo PDF edit').click();
  await mark(page, label).click();
  await expect(field()).toHaveValue(pending);
  const undone = await snapshot('undo', [pending]);
  expect(undone.rotation).toBe(90);
  expect(undone.notes).toEqual(before.notes);

  await button(editor, 'Redo PDF edit').click();
  await mark(page, label).click();
  await expect(field()).toHaveValue(pending);
  const redone = await snapshot('redo', [pending]);
  expect(redone.notes).toEqual(resized.notes);
  await button(options(page), 'Discard changes').click();

  await button(editor, 'Undo PDF edit').click();
  await button(editor, 'Undo PDF edit').click();
  expect((await snapshot('prior-undo')).bytes).toEqual(input);
});

test('edits and undoes a shared FreeText appearance in a PDF larger than two MiB', async ({ page }, run) => {
  test.setTimeout(90_000);
  const input = Buffer.from(await freeTextAppearancePhotoPdf());
  const before = await freeTextWitness(input);
  expect(input.byteLength).toBeGreaterThan(2 * 1024 * 1024);
  expect(before[0].appearance).toBe(before[1].appearance);
  expect(before[0].appearance).toBeTruthy();
  await page.goto('./?lang=en');
  await openEditor(page, input);
  await mark(page, sharedFreeTextOriginal).click();
  await options(page).getByRole('textbox', { name: 'Annotation text', exact: true }).fill(sharedFreeTextUpdate);
  await button(options(page), 'Update annotation').click();
  await expect(mark(page, sharedFreeTextUpdate)).toBeVisible();
  const edited = await output(page, run, 'photo-shared-edit', 0, sharedFreeTextUpdate);
  const after = await freeTextWitness(edited.bytes);
  expect(after[0].appearance).toBeNull();
  expect(after[0].program).not.toEqual(before[0].program);
  expect(after[1]).toEqual(before[1]);
  await button(page, 'Undo PDF edit').click();
  await expect(mark(page, sharedFreeTextOriginal)).toBeVisible();
  const undone = await output(page, run, 'photo-shared-undo', 0, sharedFreeTextOriginal);
  expect(undone.bytes).toEqual(input);
  await button(page, 'Redo PDF edit').click();
  await expect(mark(page, sharedFreeTextUpdate)).toBeVisible();
  const redone = await output(page, run, 'photo-shared-redo', 0, sharedFreeTextUpdate);
  expect(await freeTextWitness(redone.bytes)).toEqual(after);
});

for (const mode of ['direct', 'inline-direct']) {
  test(`keeps the draft and the PDF when a text box has two page owners (${mode})`, async ({ page }, run) => {
    const input = Buffer.from(mode === 'direct' ?
      await freeTextAppearancePhotoPdf({ mode, repeatOwner: true, width: 1160, height: 920 }) :
      await freeTextAppearancePdf({ mode, repeatOwner: true }));
    await page.goto('./?lang=en');
    await openEditor(page, input);
    await mark(page, sharedFreeTextOriginal).click();
    const field = options(page).getByRole('textbox', { name: 'Annotation text', exact: true });
    await field.fill(sharedFreeTextUpdate);
    await button(options(page), 'Update annotation').click();
    await expect(page.getByRole('alert')).toHaveText('The text box could not be updated safely. Any typed text is kept in your draft.');
    await expect(field).toHaveValue(sharedFreeTextUpdate);
    await expect(button(page, 'Undo PDF edit')).toBeDisabled();
    const { bytes } = await output(page, run, 'unmodified-' + mode, 0, sharedFreeTextOriginal, [sharedFreeTextUpdate]);
    expect(bytes).toEqual(input);
    const records = await freeTextWitness(bytes);
    expect(records[1]).toEqual(records[0]);
  });
}

for (const mode of ['shared-dictionary', 'direct']) {
  test(`keeps a ${mode} FreeText appearance safe above the working-copy budget`, async ({ page }, run) => {
    test.setTimeout(90_000);
    const input = Buffer.from(await freeTextAppearancePhotoPdf({ mode, width: 1160, height: 920 }));
    const before = await freeTextWitness(input);
    expect(input.byteLength).toBeGreaterThan(3 * 1024 * 1024);
    await page.goto('./?lang=en');
    await openEditor(page, input);
    await mark(page, sharedFreeTextOriginal).click();
    const field = options(page).getByRole('textbox', { name: 'Annotation text', exact: true });
    await field.fill(sharedFreeTextUpdate);
    await button(options(page), 'Update annotation').click();
    if (mode === 'shared-dictionary') {
      await expect(page.getByRole('alert')).toContainText('the working copy must be 3 MiB or smaller. Any typed text is kept in your draft.');
      await expect(mark(page, sharedFreeTextOriginal)).toBeVisible();
      const refused = await output(page, run, 'photo-shared-over-budget', 0, sharedFreeTextOriginal, [sharedFreeTextUpdate]);
      expect(refused.bytes).toEqual(input);
      await expect(field).toHaveValue(sharedFreeTextUpdate);
      await expect(button(page, 'Undo PDF edit')).toBeDisabled();
      const languages = page.locator('.language-picker');
      await languages.locator('summary').click();
      await languages.getByRole('link', { name: 'Français', exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
      const french = page.getByRole('complementary', { name: 'Options de modification', exact: true });
      await button(french, 'Mettre à jour l’annotation').click();
      await expect(page.getByRole('alert')).toContainText('la copie de travail doit faire au plus 3 Mio. Le texte saisi reste dans votre brouillon.');
      await expect(french.getByRole('textbox', { name: 'Texte de l’annotation', exact: true })).toHaveValue(sharedFreeTextUpdate);
    } else {
      await expect(mark(page, sharedFreeTextUpdate)).toBeVisible();
      const edited = await output(page, run, 'photo-direct-over-budget-edit', 0, sharedFreeTextUpdate);
      const after = await freeTextWitness(edited.bytes);
      expect(after[1]).toEqual(before[1]);
      await button(page, 'Undo PDF edit').click();
      const undone = await output(page, run, 'photo-direct-over-budget-undo', 0, sharedFreeTextOriginal);
      expect(undone.bytes).toEqual(input);
    }
  });
}

for (const mode of ['shared-dictionary', 'direct']) {
  test(`keeps a ${mode} FreeText appearance intact in a password-protected PDF`, async ({ page }, run) => {
    test.setTimeout(85_000);
    const password = 'appearance-fixture';
    const source = await freeTextAppearancePhotoPdf({ mode, width: 1400, height: 1060 });
    const before = await freeTextWitness(source);
    const qpdf = await openQpdf(resolve('node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm'));
    qpdf.FS.writeFile('/plain.pdf', source);
    expect(qpdf.withDiagnostics(['--encrypt', password, 'fixture-owner', '256', '--modify=annotate', '--', '/plain.pdf', '/protected.pdf']))
      .toEqual({ status: 0, stderr: '' });
    const original = Buffer.from(qpdf.FS.readFile('/protected.pdf'));
    expect(original.byteLength).toBeGreaterThan(3 * 1024 * 1024);

    await page.goto('./?lang=en');
    await page.getByLabel('Choose a local file').setInputFiles({ name: 'Protected inspection.pdf', mimeType: 'application/pdf', buffer: original });
    await page.getByLabel('PDF password', { exact: true }).fill(password);
    await button(page, 'Unlock').click();
    await button(page, 'Edit PDF').click();
    await mark(page, sharedFreeTextOriginal).click();
    const draft = options(page).getByRole('textbox', { name: 'Annotation text', exact: true });
    await draft.fill(sharedFreeTextUpdate);
    await button(options(page), 'Update annotation').click();
    if (mode === 'shared-dictionary') {
      await expect(page.getByRole('alert')).toHaveText('The text box could not be updated safely. Any typed text is kept in your draft.');
      await expect(draft).toHaveValue(sharedFreeTextUpdate);
      await expect(button(page, 'Undo PDF edit')).toBeDisabled();
    } else {
      await expect(mark(page, sharedFreeTextUpdate)).toBeVisible();
    }
    async function downloadCopy(name) {
      const download = await downloadApplied(page, mode === 'shared-dictionary' ? [sharedFreeTextUpdate] : []);
      const path = run.outputPath(name + '.pdf');
      await download.saveAs(path);
      return readFile(path);
    }
    const bytes = await downloadCopy(`protected-${mode}`);
    qpdf.FS.writeFile('/download.pdf', bytes);
    expect(qpdf.withDiagnostics(['--check', '/download.pdf']).status).toBe(2);
    expect(qpdf.withDiagnostics([`--password=${password}`, '--check', '--suppress-recovery', '/download.pdf']))
      .toEqual({ status: 0, stderr: '' });
    expect(qpdf.withDiagnostics([`--password=${password}`, '--decrypt', '/download.pdf', '/readback.pdf']))
      .toEqual({ status: 0, stderr: '' });
    const after = await freeTextWitness(qpdf.FS.readFile('/readback.pdf'));
    expect(after[1].program).toEqual(before[1].program);

    if (mode === 'shared-dictionary') {
      expect(after[0].contents).toBe(sharedFreeTextOriginal);
      expect(bytes).toEqual(original);
    } else {
      expect(after[0].contents).toBe(sharedFreeTextUpdate);
      await button(page, 'Undo PDF edit').click();
      await expect(mark(page, sharedFreeTextOriginal)).toBeVisible();
      expect(await downloadCopy('protected-direct-undo')).toEqual(original);
    }
  });
}

test('downloads a resolvable AcroForm default font after resizing formless PDF text', async ({ page }, run) => {
  test.setTimeout(80_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const contents = 'Bay level 24';
  const source = await PDFDocument.create({ updateMetadata: false });
  const { context } = source;
  const font = await source.embedFont(StandardFonts.Helvetica);
  const sheet = source.addPage([540, 386]);
  sheet.drawText('Workshop route log', { font, size: 19, x: 50, y: 313 });
  const witness = source.addPage([516, 373]);
  witness.drawText('Keep this page unchanged', { font, size: 18, x: 49, y: 300 });
  const appearance = context.register(context.flateStream('0 g BT /Helv 15 Tf 5 19 Td (' + contents + ') Tj ET', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 222, 46], Resources: { Font: { Helv: font.ref } },
  }));
  sheet.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'FreeText', P: sheet.ref,
    Rect: [57, 150, 279, 196], F: 4, NM: PDFString.of('workshop-reference'),
    Contents: PDFString.of(contents), DA: PDFString.of('/Helv 15 Tf 0 g'), AP: { N: appearance },
  })));
  expect(source.catalog.has(key('AcroForm'))).toBe(false);
  const input = Buffer.from(await source.save({ useObjectStreams: false, updateFieldAppearances: false }));
  async function verifiedFont(bytes) {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    const form = pdf.catalog.lookup(key('AcroForm'), PDFDict);
    expect(form.lookup(key('Fields'), PDFArray).size()).toBe(0);
    const fonts = form.lookup(key('DR'), PDFDict).lookup(key('Font'), PDFDict);
    const helv = fonts.get(key('Helv'));
    expect(helv).toBeInstanceOf(PDFRef);
    expect(helv.objectNumber).toBeGreaterThan(0);
    const resolved = pdf.context.lookup(helv, PDFDict);
    expect(resolved.lookup(key('Type')).toString()).toBe('/Font');
    expect(resolved.lookup(key('Subtype')).toString()).toBe('/Type1');
    expect(resolved.lookup(key('BaseFont')).toString()).toBe('/Helvetica');
    expect(pdf.getPages().map(({ ref }) => String(ref))).toEqual([String(sheet.ref), String(witness.ref)]);
    return String(helv);
  }

  await page.goto('./?lang=en');
  await openEditor(page, input);
  await mark(page, contents).click();
  await resizeSelectedAnnotation(page, -70, 3);
  const resized = await output(page, run, 'formless-text-resized', 0, contents);
  expect(resized.width).toBeLessThan(222);
  const savedFont = await verifiedFont(resized.bytes);

  const reopened = await page.context().newPage();
  try {
    await reopened.goto('./?lang=en');
    await openEditor(reopened, resized.bytes);
    await mark(reopened, contents).click();
    await resizeSelectedAnnotation(reopened, -34, 4);
    const again = await output(reopened, run, 'formless-text-reopened', 0, contents);
    expect(again.width).toBeLessThan(resized.width);
    expect(await verifiedFont(again.bytes)).toBe(savedFont);
  } finally { await reopened.close(); }
});

test('fits the complete pasted text box and keeps the ending through an update and reopen', async ({ page }, run) => {
  test.setTimeout(75_000);
  const source = await PDFDocument.create();
  source.addPage([595, 842]).drawText('Harbour planning consultation', { x: 66, y: 805, size: 12 });
  await page.goto('./?lang=en');
  await openEditor(page, await source.save());
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
  const add = options(page).getByRole('textbox', { name: 'Text', exact: true });
  const edit = options(page).getByRole('textbox', { name: 'Annotation text', exact: true });
  const size = options(page).getByLabel('Font size', { exact: true });
  const paste = async (field, value) => {
    await page.evaluate((text) => navigator.clipboard.writeText(text), value);
    await field.focus();
    await field.press('Control+a');
    await field.press('Control+v');
    await expect(field).toHaveValue(value);
  };
  const wording = 'Check the Bristol quay licence. '.repeat(66);
  const draft = wording + 'Record 501';
  const revised = wording + 'Record 519';
  await button(page, 'Add text').click();
  await paste(add, draft);
  await size.fill('44');
  await button(page, 'Place in the middle').click();
  await expect(page.getByRole('alert')).toContainText('The full text will not fit on this page');
  await expect(add).toHaveValue(draft);
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();
  await size.fill('8');
  await button(page, 'Place in the middle').click();
  await expect(edit).toHaveValue(draft);
  await paste(edit, revised);
  await output(page, run, 'before-review', 0, draft, [revised]);
  await expect(edit).toHaveValue(revised);
  await button(page, 'Update annotation').click();
  await expect(mark(page, revised)).toBeVisible();
  const saved = await output(page, run, 'after-review', 0, revised);
  await page.goto('./?lang=en');
  await openEditor(page, saved.bytes);
  await mark(page, revised).click();
  await expect(edit).toHaveValue(revised);
});

test('keeps an oversized or unsupported draft and fits corrected text near the bottom edge', async ({ page }, run) => {
  await page.goto('./?lang=en');
  await openEditor(page, await editablePdf());
  await button(page, 'Add text').click();
  const input = options(page).getByRole('textbox', { name: 'Text', exact: true });
  const oversized = Array.from({ length: 8 }, () => 'Large line').join('\n');
  await input.fill(oversized);
  await options(page).getByLabel('Font size', { exact: true }).fill('96');
  await button(page, 'Place in the middle').click();
  await expect(options(page).getByRole('alert')).toContainText('The full text will not fit on this page');
  await expect(page.locator('.file-meta .edited-tag')).toHaveCount(0);
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();
  await button(page, 'Close file').click();
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await expect(discard).toBeVisible();
  await page.keyboard.press('Escape');
  await button(options(page), 'Dismiss').click();
  await expect(input).toBeFocused();
  await expect(options(page).getByRole('alert')).toHaveCount(0);
  await expect(input).toHaveValue(oversized);
  const missing = 'The font needs a fallback \u{10FFFF}';
  await input.fill(missing);
  await button(page, 'Place in the middle').click();
  await expect(page.getByRole('alert')).toContainText('\u{10FFFF}');
  await expect(input).toHaveValue(missing);

  const fixed = 'Fixed at the edge\nAll lines fit\nEnd of note';
  await input.fill(fixed);
  await options(page).getByLabel('Font size', { exact: true }).fill('18');
  const bounds = await paper(page).boundingBox();
  await paper(page).click({ position: { x: bounds.width * .91, y: bounds.height * .95 } });
  await expect(mark(page, fixed)).toBeVisible();
  const saved = await output(page, run, 'near-edge', 0, fixed);
  expect(saved.height).toBeGreaterThan(65);
});

test.describe('touch annotation controls', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('places and restyles a multiline note with the mobile toolbar and inspector', async ({ page }, run) => {
    await page.goto('./?lang=en');
    await openEditor(page, await editablePdf());
    await button(page, 'Editing tools').tap();
    await button(page, 'Add text').tap();
    const note = 'Contact the site coordinator\nBring the signed copy\nReview complete';
    await options(page).getByRole('textbox', { name: 'Text', exact: true }).fill(note);
    await button(page, 'Place in the middle').tap();
    await expect(mark(page, note)).toBeVisible();
    await options(page).getByRole('combobox', { name: 'Latin font', exact: true }).selectOption('courier');
    await options(page).getByRole('spinbutton', { name: 'Font size', exact: true }).fill('14');
    await button(page, 'Update annotation').tap();
    await expect(button(page, 'Update annotation')).toBeDisabled();
    const saved = await output(page, run, 'touch-edited', 0, note);
    expect(saved.note.lookup(key('RC')).decodeText()).toMatch(/font-family:[^;]*Courier/i);
    expect(saved.note.lookup(key('RC')).decodeText()).toContain('font-size:14.0pt');
  });
});
