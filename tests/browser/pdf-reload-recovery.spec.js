import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { editablePdf, fillableWorkOrderPdf } from '../pdf-fixture.mjs';
import { editorPdfTool, readerPdfTool } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const editorOf = (page) => page.getByRole('region', { name: 'PDF editor', exact: true });
const physicalPage = (page) => button(page, 'Open page jump');
const editorImage = (page) => editorOf(page).locator('.edit-sheet img');

async function choosePdf(page, name, buffer) {
  await page.getByLabel('Choose a local file').setInputFiles({ name, mimeType: 'application/pdf', buffer });
}

function annotationReminder(page) {
  return page.getByRole('dialog', { name: 'Page annotations · Unsaved changes', exact: true });
}

async function downloadWithoutDrafts(page) {
  await button(editorOf(page), 'Download PDF').click();
  const dialog = annotationReminder(page);
  await expect(button(dialog, 'Keep editing')).toBeFocused();
  const [download] = await Promise.all([
    page.waitForEvent('download'), button(dialog, 'Download without these changes').click(),
  ]);
  return download;
}

function recoverySnapshot(page, includeBytes = false) {
  return page.evaluate(async (includeBytes) => {
    const marker = JSON.parse(sessionStorage.getItem('fellowera:document-refresh'));
    if (!marker || !(await indexedDB.databases()).some(({ name }) => name === marker.name)) return null;
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(marker.name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const store = db.transaction('document').objectStore('document');
      function load(key) {
        return new Promise((resolve, reject) => {
          const request = store.get(key);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      }
      const [state, working] = await Promise.all([load('state'), load('working')]);
      if (!state || state.id !== marker.id) return null;
      return { view: state.view, working: working instanceof File, dirty: state.dirty, current: state.version === marker.version,
        partial: Boolean(state.incomplete) || state.version !== marker.version,
        ...(includeBytes && working instanceof File && { bytes: Array.from(new Uint8Array(await working.arrayBuffer())) }) };
    } finally {
      db.close();
    }
  }, includeBytes);
}

async function recoveryState(page, expected) {
  await expect.poll(() => recoverySnapshot(page)).toMatchObject(expected);
}

async function reload(page, decision = 'accept') {
  const prompts = [];
  const respond = (dialog) => {
    prompts.push(dialog.type());
    return decision === 'dismiss' ? dialog.dismiss() : dialog.accept();
  };
  page.on('dialog', respond);
  try { await page.reload({ waitUntil: 'domcontentloaded', timeout: 8_000 }); }
  catch (issue) {
    if (decision !== 'dismiss' || !prompts.includes('beforeunload')) throw issue;
  } finally { page.off('dialog', respond); }
  return prompts;
}

test('reloads the confirmed PDF and its saved text draft after an edit stops replying', async ({ page }, proof) => {
  test.setTimeout(85_000);
  const original = 'Confirmed inspection note';
  const draft = 'Inspect the east stair';
  const workerEntry = /\/(?:assets\/worker-entry-[\w-]+\.js|@embedpdf\/engine\/src\/worker\/worker-entry\.ts)(?:\?|$)/u;
  await page.addInitScript(({ pattern, draft }) => {
    const Worker = window.Worker;
    const isEditor = new RegExp(pattern, 'u');
    window.Worker = class extends Worker {
      #editor;
      #heldJob;

      constructor(url, options) {
        super(url, options);
        this.#editor = isEditor.test(String(url));
        if (this.#editor) this.addEventListener('message', (event) => {
          if (this.#heldJob === undefined || event.data?.jobId !== this.#heldJob || event.data.kind !== 'resolve') return;
          event.stopImmediatePropagation();
          window.stalledPdfUpdateResolved = true;
        }, { capture: true });
      }

      postMessage(message, ...transfer) {
        if (this.#editor && window.holdPdfUpdate && message.kind === 'annotations.update' && message.patch?.contents === draft) {
          this.#heldJob = message.jobId;
          window.holdPdfUpdate = false;
        }
        super.postMessage(message, ...transfer);
      }
    };
  }, { pattern: workerEntry.source, draft });

  const editor = editorOf(page);
  const inspector = editor.getByRole('complementary', { name: 'Edit options', exact: true });
  const field = inspector.getByRole('textbox', { name: 'Annotation text', exact: true });
  const recover = button(editor, 'Reload PDF from recovery copy');
  const update = button(inspector, 'Update annotation');
  await page.goto('./?lang=en');
  await choosePdf(page, 'Stalled inspection edit.pdf', Buffer.from(await editablePdf()));
  await button(page, 'Next PDF page').click();
  await button(page, 'Edit PDF').click();
  await expect(editorImage(page)).toBeVisible();
  await button(editor, 'Add text').click();
  await inspector.getByLabel('Text', { exact: true }).fill(original);
  await button(editor, 'Place in the middle').click();
  await button(editor.locator('.edit-sheet'), original).click();
  await expect(recover).toHaveCount(0);
  await field.fill(draft);
  await recoveryState(page, { working: true, dirty: true, current: true, partial: false,
    view: { page: 2, annotationDrafts: [{ draft: { value: draft } }] } });
  const saved = Buffer.from((await recoverySnapshot(page, true)).bytes);

  const retired = page.workers().find((worker) => workerEntry.test(worker.url()));
  expect(retired).toBeDefined();
  await page.evaluate(() => { window.holdPdfUpdate = true; });
  await update.click();
  await expect.poll(() => page.evaluate(() => window.stalledPdfUpdateResolved)).toBe(true);
  const frame = await editorImage(page).boundingBox();
  expect(frame).not.toBeNull();
  await expect(recover).toBeVisible({ timeout: 12_000 });
  expect(await editorImage(page).boundingBox()).toEqual(frame);
  await expect(editor.getByText('Recent changes may be missing from the recovery copy.', { exact: true })).toBeVisible();

  async function requestReload(accept) {
    const prompted = page.waitForEvent('dialog');
    const click = recover.click();
    const prompt = await prompted;
    expect(prompt.type()).toBe('beforeunload');
    if (accept) {
      // The beforeunload prompt holds navigation until the user accepts.
      await Promise.all([page.waitForEvent('domcontentloaded'), prompt.accept(), click]);
    } else {
      await prompt.dismiss();
      await click;
    }
  }

  await requestReload(false);
  await expect(recover).toBeVisible();
  await expect(field).toHaveValue(draft);
  expect(page.workers()).toContain(retired);
  await requestReload(true);
  await expect(field).toHaveValue(draft);
  await expect.poll(() => page.workers().includes(retired)).toBe(false);
  await expect(recover).toHaveCount(0);
  const copy = await downloadWithoutDrafts(page);
  const recoveredPath = proof.outputPath('recovery-copy-after-held-edit.pdf');
  await copy.saveAs(recoveredPath);
  expect(await readFile(recoveredPath)).toEqual(saved);
  await expect(field).toHaveValue(draft);

  await update.click();
  await expect(button(editor.locator('.edit-sheet'), draft)).toBeVisible();
  const [edited] = await Promise.all([page.waitForEvent('download'), button(editor, 'Download PDF').click()]);
  const path = proof.outputPath('reapplied-after-recovery.pdf');
  await edited.saveAs(path);
  const reopened = await PDFDocument.load(await readFile(path), { updateMetadata: false, throwOnInvalidObject: true });
  expect(reopened.getPage(1).node.Annots().lookup(0).lookup(PDFName.of('Contents')).decodeText()).toBe(draft);
  expect(reopened.getForm().getTextField('Project name').getText()).toBe('Old value');
});

test('recovers PDF reading settings and the last applied native rotation in the current tab', async ({ page }) => {
  test.setTimeout(85_000);
  const source = await readFile(new URL('../fixtures/pdf-document-properties/plain-classic.pdf', import.meta.url));
  const original = await PDFDocument.load(source, { updateMetadata: false });
  expect(original.getPages().map((sheet) => sheet.getRotation().angle)).toEqual([0, 0]);
  await page.goto('./?lang=en');
  await choosePdf(page, 'Local inspection.pdf', source);
  await expect(physicalPage(page)).toHaveAttribute('data-page-count', '1 / 2');
  const layout = page.getByLabel('PDF page layout');
  const zoom = page.getByLabel('PDF zoom');
  await layout.selectOption('SinglePage');
  await zoom.selectOption('125');
  await button(page, 'Next PDF page').click();
  await recoveryState(page, { view: { page: 2, layout: 'SinglePage', zoom: '125' }, working: false, dirty: false, current: true });

  await page.evaluate(() => localStorage.setItem('fellowera.pdf.reader.layout', 'OneColumn'));
  await reload(page);
  await expect(physicalPage(page)).toHaveAttribute('data-page-count', '2 / 2');
  await expect(layout).toHaveValue('SinglePage');
  await expect(zoom).toHaveValue('125');
  await button(page, 'Edit PDF').click();
  const editor = editorOf(page);
  await expect(editorImage(page)).toBeVisible();
  await (await editorPdfTool(page, 'Organize pages')).click();
  await button(editor, 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await button(overview, 'Page 2').click();
  await button(overview, 'Rotate right').click();
  await expect(button(overview, 'Undo page operation')).toBeEnabled();
  await button(overview, 'Return to editing').click();
  await recoveryState(page, { view: { page: 2 }, working: true, dirty: true, current: true, partial: false });
  await button(editor, 'Undo PDF edit').click();
  await recoveryState(page, { view: { page: 2 }, working: false, dirty: false, current: true });
  await button(editor, 'Redo PDF edit').click();
  await recoveryState(page, { view: { page: 2, layout: 'SinglePage', zoom: '125' }, working: true, dirty: true, current: true });

  await reload(page);
  await expect(physicalPage(page)).toHaveAttribute('data-page-count', '2 / 2');
  await expect(layout).toHaveValue('SinglePage');
  await expect(zoom).toHaveValue('125');
  await expect(editor).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  const saved = await PDFDocument.load(await readFile(await download.path()), { updateMetadata: false });
  expect(saved.getPages().map((sheet) => sheet.getRotation().angle)).toEqual([0, 90]);
  expect(saved.getForm().getTextField('Project name').getText()).toBe(original.getForm().getTextField('Project name').getText());
  await button(page, 'Edit PDF').click();
  await expect(editorImage(page)).toBeVisible();
  await expect(button(editor, 'Undo PDF edit')).toBeDisabled();
});

test('keeps PDF reader magnification after editing and follows the editor-selected page', async ({ page }) => {
  test.setTimeout(85_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const source = await PDFDocument.create();
  for (const label of ['Cover', 'Inspection', 'Measurements']) {
    source.addPage([620, 840]).drawText(label, { x: 44, y: 740, size: 24 });
  }
  const editor = editorOf(page);
  const layout = page.getByLabel('PDF page layout');
  const zoom = page.getByLabel('PDF zoom');
  const stage = page.locator('.pdf-stage');
  const annotation = 'Reviewed on the second page';

  async function reading(number, size) {
    await expect(editor).toHaveCount(0);
    await expect(physicalPage(page)).toHaveAttribute('data-page-count', `${number} / 3`);
    await expect(layout).toHaveValue('SinglePage');
    await expect(zoom).toHaveValue('250');
    const paper = stage.locator(`[data-pdf-paper="${number}"] canvas`);
    await expect(paper).toBeVisible();
    await expect.poll(async () => {
      const { width, height } = await paper.boundingBox();
      return [Math.round(width), Math.round(height)];
    }).toEqual(size);
  }

  const scroll = () => stage.evaluate(({ scrollLeft, scrollTop }) => [scrollLeft, scrollTop]);

  await page.goto('./?lang=en');
  await choosePdf(page, 'Local inspection notes.pdf', Buffer.from(await source.save()));
  await layout.selectOption('SinglePage');
  await zoom.selectOption('250');
  await button(page, 'Next PDF page').click();
  await reading(2, [1550, 2100]);

  await button(page, 'Edit PDF').click();
  await expect(editorImage(page)).toBeVisible();
  await (await editorPdfTool(page, 'Add text')).click();
  await page.getByRole('complementary', { name: 'Edit options' }).getByLabel('Text', { exact: true }).fill(annotation);
  await button(editor, 'Place in the middle').click();
  await expect(button(editor.locator('.edit-sheet'), annotation)).toBeVisible();
  await button(editor, 'Back to reading').click();
  await reading(2, [1550, 2100]);

  await stage.evaluate((element) => element.scrollTo(140, 150));
  await expect.poll(scroll).toEqual([140, 150]);
  await button(page, 'Edit PDF').click();
  await expect(editorImage(page)).toBeVisible();
  await button(editor, 'Page 3').click();
  await (await editorPdfTool(page, 'Organize pages')).click();
  await button(editor, 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await button(overview, 'Page 3').click();
  await button(overview, 'Rotate right').click();
  await expect(button(overview, 'Undo page operation')).toBeEnabled();
  await button(overview, 'Return to editing').click();
  await expect(button(editor, 'Page 3')).toHaveAttribute('aria-current', 'page');
  await page.evaluate(() => localStorage.setItem('fellowera.pdf.reader.layout', 'OneColumn'));
  await button(editor, 'Back to reading').click();
  await reading(3, [2100, 1550]);
  await expect.poll(scroll).toEqual([0, 0]);
  await recoveryState(page, { view: { page: 3, layout: 'SinglePage', zoom: '250' }, working: true,
    dirty: true, current: true, partial: false });

  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  const saved = await PDFDocument.load(await readFile(await download.path()), { updateMetadata: false });
  const marks = saved.getPage(1).node.Annots().asArray().map((ref) => saved.context.lookup(ref));
  const savedText = marks.find((mark) => mark.lookup(PDFName.of('Subtype')).toString() === '/FreeText');
  expect(savedText?.lookup(PDFName.of('Contents')).decodeText()).toBe(annotation);
  expect(saved.getPage(2).getRotation().angle).toBe(90);
});

test('restores the applied native form value and reports a later unapplied draft after reload', async ({ page }) => {
  test.setTimeout(85_000);
  await page.goto('./?lang=en');
  await choosePdf(page, 'Local request.pdf', Buffer.from(await fillableWorkOrderPdf()));
  await button(page, 'Fill form').click();
  const editor = editorOf(page);
  const panel = page.getByRole('region', { name: 'Fill forms', exact: true });
  const input = editor.getByRole('group', { name: 'Fillable fields on the page', exact: true }).getByLabel('Applicant', { exact: true });
  await expect(input).toHaveValue('Initial draft');
  await input.fill('Discarded by reverting');
  await recoveryState(page, { working: false, partial: true });
  await input.fill('Initial draft');
  await recoveryState(page, { working: false, dirty: false, current: true, partial: false });
  await input.fill('Applied local value');
  await button(panel, 'Apply all fields').click();
  await expect(button(panel, 'Apply all fields')).toHaveCount(0);
  await recoveryState(page, { working: true, dirty: true, current: true, partial: false });

  await input.fill('Unapplied local value');
  await recoveryState(page, { working: true, dirty: true, partial: true });
  await reload(page);
  await expect(physicalPage(page)).toHaveAttribute('data-page-count', /^1 \/ /);
  await expect(page.getByText('The last recovery copy was opened. Recent changes may be missing.')).toBeVisible();
  await button(page, 'Fill form').click();
  await expect(input).toHaveValue('Applied local value');
  await expect(button(editor, 'Undo PDF edit')).toBeDisabled();
});

async function inspectionNotesPdf(original) {
  const pdf = await PDFDocument.create();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  for (const title of ['First inspection page', 'Second inspection page']) {
    const sheet = pdf.addPage([480, 340]);
    sheet.drawText(title, { x: 44, y: 280, size: 20, font: helvetica });
    const appearance = pdf.context.flateStream('0 g BT /Helv 16 Tf 4 14 Td (' + original + ') Tj ET', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 220, 40], Resources: { Font: { Helv: helvetica.ref } },
    });
    sheet.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'FreeText', P: sheet.ref,
      Rect: [44, 150, 264, 190], F: 4, Contents: PDFString.of(original), DA: PDFString.of('0 g /Helv 16 Tf'),
      AP: { N: pdf.context.register(appearance) },
    })));
  }
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

test('restores the complete pending PDF text box after a reload', async ({ page }) => {
  const original = 'Quay inspection';
  const draft = 'Recheck the access route. '.repeat(80) + 'Survey 619';
  await page.goto('./?lang=en');
  await choosePdf(page, 'Quay inspection.pdf', await inspectionNotesPdf(original));
  await button(page, 'Edit PDF').click();
  await expect(editorImage(page)).toBeVisible({ timeout: 15_000 });
  await button(editorOf(page).locator('.edit-sheet'), original).click();
  const input = editorOf(page).getByRole('textbox', { name: 'Annotation text', exact: true });
  await input.fill(draft);
  await recoveryState(page, { current: true, partial: false, view: { annotationDrafts: [{ draft: { value: draft } }] } });
  expect(await reload(page)).toEqual(['beforeunload']);
  await expect(input).toHaveValue(draft, { timeout: 15_000 });
  await button(editorOf(page), 'Discard changes').click();
  await expect(input).toHaveValue(original);
});

test('resumes each pending annotation from Download or Ctrl+S on the right PDF page', async ({ page }) => {
  const original = 'Draft inspection';
  await page.goto('./?lang=en');
  await choosePdf(page, 'Two notes.pdf', await inspectionNotesPdf(original));
  await button(page, 'Edit PDF').click();
  const editor = editorOf(page);
  const field = editor.getByRole('textbox', { name: 'Annotation text', exact: true });
  const select = () => button(editor.locator('.edit-sheet'), original).click();
  const reminder = annotationReminder(page);
  const downloads = [];
  page.on('download', (download) => downloads.push(download));
  await expect(editorImage(page)).toBeVisible({ timeout: 30_000 });
  await select();
  await field.fill('First pending change');
  await field.press('Control+s');
  await expect(button(reminder, 'Keep editing')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(field).toHaveValue('First pending change');
  await button(editor, 'Page 2').click();
  await select();
  await field.fill('Second pending change');
  await button(editor, 'Download PDF').click();
  await expect(button(reminder, 'Keep editing · Page 1')).toBeFocused();
  await expect(button(reminder, 'Keep editing · Page 2')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('First pending change');
  await button(editor, 'Discard changes').click();
  await field.press('Control+s');
  await expect(reminder.getByText('Page 2', { exact: true })).toBeVisible();
  await button(reminder, 'Keep editing').click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Second pending change');
  expect(downloads).toHaveLength(0);
});

test('keeps only the peer PDF annotation draft when the acknowledged update has no recovery copy yet', async ({ page }, proof) => {
  test.setTimeout(85_000);
  const original = 'Original checkpoint note';
  const draft = 'Recheck the gauge clearance';
  const input = await inspectionNotesPdf(original);
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (window.blockPdfCheckpoint && this.name === 'document' && key === 'state' && value?.mode === 'pdf') {
        window.interruptedPdfCheckpoints = (window.interruptedPdfCheckpoints ?? 0) + 1;
        throw new DOMException('Interrupted PDF checkpoint', 'AbortError');
      }
      return put.call(this, value, key);
    };
  });
  const editor = editorOf(page);
  const inspector = page.getByRole('complementary', { name: 'Edit options', exact: true });
  const field = inspector.getByRole('textbox', { name: 'Annotation text', exact: true });
  const note = (text) => button(editor.locator('.edit-sheet'), text);
  const partial = page.getByText('The last recovery copy was opened. Recent changes may be missing.', { exact: true });
  const draftItem = { draft: { value: draft } };
  await page.goto('./?lang=en');
  await choosePdf(page, 'Checkpoint inspection.pdf', input);
  await button(page, 'Edit PDF').click();
  await note(original).click();
  await field.fill(draft);
  await button(editor, 'Page 2').click();
  await note(original).click();
  await field.fill(draft);
  await recoveryState(page, { current: true, working: false, view: { page: 2, annotationDrafts: [draftItem, draftItem] } });

  await page.evaluate(() => { window.blockPdfCheckpoint = true; });
  await button(inspector, 'Update annotation').click();
  await expect(note(draft)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.interruptedPdfCheckpoints)).toBeGreaterThan(0);
  await recoveryState(page, { current: false, working: false, partial: true, view: { annotationDrafts: [draftItem, draftItem] } });
  expect(await reload(page)).toEqual(['beforeunload']);
  await expect(partial).toBeVisible();
  await expect(editorImage(page)).toBeVisible();
  await button(editor, 'Page 2').click();
  await note(original).click();
  await expect(field).toHaveValue(original);
  await button(editor, 'Page 1').click();
  await note(original).click();
  await expect(field).toHaveValue(draft);
  const copy = await downloadWithoutDrafts(page);
  const path = proof.outputPath('interrupted-checkpoint-original.pdf');
  await copy.saveAs(path);
  expect(await readFile(path)).toEqual(input);

  await page.evaluate(() => { window.blockPdfCheckpoint = true; });
  await button(inspector, 'Discard changes').click();
  await expect(field).toHaveValue(original);
  await expect.poll(() => page.evaluate(() => window.interruptedPdfCheckpoints)).toBeGreaterThan(0);
  await reload(page);
  await expect(partial).toBeVisible();
  await expect(editor).toHaveCount(0);
  await button(page, 'Edit PDF').click();
  await button(editor, 'Page 1').click();
  await note(original).click();
  await expect(field).toHaveValue(original);
});

test('guards existing PDF annotation drafts and keeps them on their own pages', async ({ page }, proof) => {
  test.setTimeout(85_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const original = 'Original inspection note';
  const edited = 'Confirm the north stair dimensions';
  const secondDraft = 'Recheck the door width';
  const input = await inspectionNotesPdf(original);
  const replacement = await PDFDocument.create();
  replacement.addPage([440, 320]).drawText('A different local PDF');
  const other = Buffer.from(await replacement.save());
  const editor = editorOf(page);
  const inspector = page.getByRole('complementary', { name: 'Edit options', exact: true });
  const field = inspector.getByRole('textbox', { name: 'Annotation text', exact: true });
  const unavailable = 'The original annotation is unavailable in this PDF version.';
  const detached = inspector.getByRole('region', { name: unavailable, exact: true });
  const unsaved = page.getByText('Unsaved changes', { exact: true });
  const back = button(editor, 'Back to reading');
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
  const keep = button(discard, 'Keep editing');
  const pickNote = (text = original) => button(editor.locator('.edit-sheet'), text).click();
  async function pdfDownload(filename, omitDrafts = false) {
    const download = omitDrafts ? await downloadWithoutDrafts(page) :
      (await Promise.all([page.waitForEvent('download'), button(editor, 'Download PDF').click()]))[0];
    const path = proof.outputPath(filename);
    await download.saveAs(path);
    return readFile(path);
  }
  async function annotations(bytes) {
    const saved = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    return saved.getPages().map((sheet) => sheet.node.Annots().lookup(0).lookup(PDFName.of('Contents')).decodeText());
  }

  await page.goto('./?lang=en');
  await choosePdf(page, 'Annotation inspection.pdf', input);
  await button(page, 'Edit PDF').click();
  await pickNote();
  await field.fill(edited);
  await expect(unsaved).toBeVisible();
  await recoveryState(page, { working: false, dirty: false, current: true, partial: false,
    view: { annotationDrafts: [{ draft: { value: edited } }] } });
  expect(await pdfDownload('before-annotation-update.pdf', true)).toEqual(input);
  await expect(field).toHaveValue(edited);
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (sessionStorage.getItem('test-interrupt-pdf-recovery') && this.name === 'document' && key === 'state' &&
          value?.view?.annotationDrafts?.length) throw new DOMException('Interrupted PDF recovery write', 'AbortError');
      return put.call(this, value, key);
    };
  });
  await page.evaluate(() => sessionStorage.setItem('test-interrupt-pdf-recovery', '1'));
  expect(await reload(page)).toEqual(['beforeunload']);
  await expect(field).toHaveValue(edited);
  await recoveryState(page, { working: false, dirty: false, current: true });
  await field.click();
  expect(await reload(page)).toEqual(['beforeunload']);
  await expect(field).toHaveValue(edited);
  await page.evaluate(() => sessionStorage.removeItem('test-interrupt-pdf-recovery'));
  expect(await pdfDownload('after-first-draft-reload.pdf', true)).toEqual(input);
  await recoveryState(page, { working: false, dirty: false, current: true, view: { annotationDrafts: [{ draft: { value: edited } }] } });
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'document' && key === 'state' && value?.view?.annotationDrafts?.length === 0) {
        throw new DOMException('Interrupted draft cleanup', 'AbortError');
      }
      return put.call(this, value, key);
    };
  });
  await button(inspector, 'Discard changes').click();
  await recoveryState(page, { working: false, dirty: false, current: false, partial: true,
    view: { annotationDrafts: [{ draft: { value: edited } }] } });
  expect(await reload(page)).toEqual([]);
  await expect(page.getByText('The last recovery copy was opened. Recent changes may be missing.', { exact: true })).toBeVisible();
  await button(page, 'Edit PDF').click();
  await pickNote();
  await expect(field).toHaveValue(original);
  await field.fill(edited);
  await back.click();
  await button(discard, 'Discard changes · Back to reading').click();
  await recoveryState(page, { working: false, dirty: false, current: true, partial: false, view: { annotationDrafts: [] } });
  expect(await reload(page)).toEqual([]);
  await button(page, 'Edit PDF').click();
  await pickNote();
  await expect(field).toHaveValue(original);
  await field.fill(edited);

  await (await editorPdfTool(page, 'Organize pages')).click();
  await button(editor, 'Page 2').click();
  await pickNote();
  await expect(field).toHaveValue(original);
  await field.fill(secondDraft);
  await button(inspector, 'Discard changes').click();
  await expect(field).toHaveValue(original);
  await expect(field).toBeFocused();
  await expect(unsaved).toBeVisible();
  await button(editor, 'Page 1').click();
  await pickNote();
  await expect(field).toHaveValue(edited);

  await (await readerPdfTool(page, 'Reader page labels')).click();
  const labels = page.getByRole('dialog', { name: 'Reader page labels', exact: true });
  await labels.getByLabel('First physical page', { exact: true }).fill('2');
  await labels.getByLabel('Last physical page', { exact: true }).fill('2');
  await labels.getByLabel('Label style').selectOption('prefix');
  await labels.getByLabel('Text', { exact: true }).fill('Inspection folio');
  await button(labels, 'Stage range').click();
  await button(labels, 'Apply to PDF').click();
  await expect(labels).toHaveCount(0);
  await pickNote();
  await expect(field).toHaveValue(edited);
  await button(editor, 'Undo PDF edit').click();
  await pickNote();
  await expect(field).toHaveValue(edited);

  const headerTitle = 'Headers, footers and page numbers';
  await (await readerPdfTool(page, headerTitle)).click();
  const headers = page.getByRole('dialog', { name: headerTitle, exact: true });
  await headers.getByLabel('Pages to label').fill('1');
  await headers.getByLabel('Header left').fill('Inspection heading');
  await button(headers, 'Preview changes').click();
  await button(headers, 'Apply to PDF').click();
  await expect(headers).toHaveCount(0);
  await pickNote();
  await expect(field).toHaveValue(edited);
  await button(editor, 'Undo PDF edit').click();
  await pickNote();
  await expect(field).toHaveValue(edited);

  await (await readerPdfTool(page, 'Resize PDF pages')).click();
  const resize = page.getByRole('dialog', { name: 'Resize PDF pages', exact: true });
  await resize.getByLabel('Pages to resize').selectOption('current');
  await resize.getByLabel('Paper size').selectOption('letter');
  await button(resize, 'Preview resized pages').click();
  await button(resize, 'Apply in editor').click();
  await expect(resize).toHaveCount(0);
  const detachedText = detached.getByRole('textbox', { name: 'Annotation text', exact: true });
  await expect(detachedText).toHaveAttribute('readonly', '');
  await expect(detachedText).toHaveValue(edited);
  await choosePdf(page, 'Other inspection.pdf', other);
  await expect(discard.getByText(unavailable)).toBeVisible();
  await keep.click();
  await expect(detachedText).toHaveValue(edited);
  await button(editor, 'Undo PDF edit').click();
  await expect(detached).toHaveCount(0);
  await pickNote();
  await expect(field).toHaveValue(edited);

  await back.click();
  await expect(keep).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(discard).toHaveCount(0);
  await expect(back).toBeFocused();
  await expect(field).toHaveValue(edited);
  await choosePdf(page, 'Other inspection.pdf', other);
  await expect(discard.getByText('Use Update annotation to apply the pending annotation changes before leaving.')).toBeVisible();
  await keep.click();
  await expect(field).toHaveValue(edited);
  expect(await reload(page, 'dismiss')).toEqual(['beforeunload']);
  await expect(field).toHaveValue(edited);

  await button(inspector, 'Update annotation').click();
  await expect(button(editor.locator('.edit-sheet'), edited)).toBeVisible();
  await recoveryState(page, { working: true, dirty: true, current: true, partial: false });
  expect(await annotations(await pdfDownload('applied-annotation.pdf'))).toEqual([edited, original]);
  await pickNote(edited);
  await field.fill('A later unapplied edit');
  await recoveryState(page, { working: true, dirty: true, current: true, partial: false,
    view: { annotationDrafts: [{ draft: { value: 'A later unapplied edit' } }] } });
  expect(await reload(page)).toEqual(['beforeunload']);
  await expect(field).toHaveValue('A later unapplied edit');
  expect(await annotations(await pdfDownload('recovered-annotation.pdf', true))).toEqual([edited, original]);
  await button(inspector, 'Discard changes').click();
  await expect(field).toHaveValue(edited);
  await recoveryState(page, { working: true, dirty: true, current: true, partial: false, view: { annotationDrafts: [] } });
  expect(await reload(page)).toEqual(['beforeunload']);
  await expect(button(page, 'Edit PDF')).toBeVisible();
  await button(page, 'Edit PDF').click();
  await pickNote(edited);
  await expect(field).toHaveValue(edited);

  await field.fill('Keep this draft on the first physical sheet');
  await (await editorPdfTool(page, 'Organize pages')).click();
  const organize = editor.getByRole('region', { name: 'Organize pages', exact: true });
  await button(organize, 'Move later').click();
  await recoveryState(page, { working: true, dirty: true, current: true, partial: false,
    view: { page: 2, annotationDrafts: [{ draft: { value: 'Keep this draft on the first physical sheet' } }] } });
  expect(await reload(page)).toEqual(['beforeunload']);
  await expect(field).toHaveValue('Keep this draft on the first physical sheet');
  expect(await annotations(await pdfDownload('reordered-annotation.pdf', true))).toEqual([original, edited]);

  await field.fill('Copy this text even if the annotation moved');
  await (await readerPdfTool(page, 'Resize PDF pages')).click();
  await resize.getByLabel('Pages to resize').selectOption('current');
  await resize.getByLabel('Paper size').selectOption('letter');
  await button(resize, 'Preview resized pages').click();
  await button(resize, 'Apply in editor').click();
  await expect(detachedText).toHaveValue('Copy this text even if the annotation moved');
  await recoveryState(page, { working: true, dirty: true, current: true, partial: false,
    view: { annotationDrafts: [{ draft: { value: 'Copy this text even if the annotation moved' } }] } });
  expect(await reload(page)).toEqual(['beforeunload']);
  await expect(detachedText).toHaveValue('Copy this text even if the annotation moved');
  await expect(detachedText).toHaveAttribute('readonly', '');
});

test('guards unapplied PDF redaction marks before replacement, close and reload', async ({ page }) => {
  test.setTimeout(85_000);
  const original = await PDFDocument.create();
  for (const text of ['Original first page', 'Marked area belongs to page two']) {
    original.addPage([480, 340]).drawText(text, { x: 48, y: 220, size: 18 });
  }
  const source = Buffer.from(await original.save());
  const replacement = await PDFDocument.create();
  replacement.addPage([480, 340]).drawText('Replacement PDF');
  const other = Buffer.from(await replacement.save());
  const editor = editorOf(page);
  const panel = editor.getByRole('region', { name: 'Redaction workspace', exact: true });
  const paper = editor.locator('.edit-sheet');
  const pending = page.getByText('Redaction marks pending', { exact: true });
  const unsaved = page.getByText('Unsaved changes', { exact: true });
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });

  async function markArea() {
    await button(panel, 'Mark an area').click();
    await expect(paper).toHaveClass(/mode-redaction-area/u);
    await expect(editorImage(page)).toBeVisible();
    const box = await paper.boundingBox();
    await page.mouse.move(box.x + box.width * .13, box.y + box.height * .29);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * .58, box.y + box.height * .40, { steps: 8 });
    await page.mouse.up();
    await expect(panel.getByText('1 mark · 1 page', { exact: true })).toBeVisible();
    await expect(unsaved).toBeVisible();
    await recoveryState(page, { view: { page: 2 }, working: false, dirty: false, current: true, partial: true });
  }

  await page.goto('./?lang=en');
  await choosePdf(page, 'Local redaction review.pdf', source);
  await button(page, 'Next PDF page').click();
  await expect(physicalPage(page)).toHaveAttribute('data-page-count', '2 / 2');
  await button(page, 'Edit PDF').click();
  await expect(editorImage(page)).toBeVisible();
  await (await editorPdfTool(page, 'Redact')).click();
  await markArea();

  await choosePdf(page, 'Replacement PDF.pdf', other);
  await expect(discard).toBeVisible();
  await button(discard, 'Keep editing').click();
  await expect(panel.getByText('1 mark · 1 page', { exact: true })).toBeVisible();
  expect(await reload(page, 'dismiss')).toEqual(['beforeunload']);
  await expect(panel.getByText('1 mark · 1 page', { exact: true })).toBeVisible();

  await button(editor, 'Back to reading').click();
  await expect(physicalPage(page)).toHaveAttribute('data-page-count', '2 / 2');
  await expect(pending).toBeVisible();
  await expect(unsaved).toBeVisible();
  await button(page, 'Close file').click();
  await expect(discard).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(discard).toHaveCount(0);
  await expect(pending).toBeVisible();

  await button(page, 'Edit PDF').click();
  await expect(panel.getByText('1 mark · 1 page', { exact: true })).toBeVisible();
  await button(panel, 'Clear marks').click();
  await expect(unsaved).toHaveCount(0);
  await recoveryState(page, { view: { page: 2 }, working: false, dirty: false, current: true, partial: false });
  await markArea();
  await button(editor, 'Back to reading').click();
  await expect(pending).toBeVisible();

  expect(await reload(page)).toEqual(['beforeunload']);
  await expect(physicalPage(page)).toHaveAttribute('data-page-count', '2 / 2');
  await expect(page.getByText('The last recovery copy was opened. Recent changes may be missing.', { exact: true })).toBeVisible();
  await expect(pending).toHaveCount(0);
  await expect(unsaved).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await download.path())).toEqual(source);
});
