import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { editablePdf } from '../pdf-fixture.mjs';
import { protectedPageReorderPdf, protectedReorderPassword } from '../pdf-protected-page-reorder-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const saveTitle = 'Save PDF to a file';

async function findPdfTool(page, scope, name, option = name, translate = (label) => label) {
  await button(scope, translate('Find PDF tools')).click();
  const finder = page.getByRole('dialog', { name: translate('Find a PDF tool'), exact: true });
  await finder.getByRole('combobox').fill(name);
  return finder.getByRole('option', { name: option, exact: true });
}

async function downloadPdf(page, control) {
  const [saved] = await Promise.all([page.waitForEvent('download'), control.click()]);
  return readFile(await saved.path());
}

async function watchSaveFrames(stage) {
  return stage.evaluateHandle((element) => {
    const frames = [];
    let frame;
    function sample() {
      const { x, y, width, height } = element.getBoundingClientRect();
      const image = element.querySelector('.edit-sheet > img');
      const paper = image?.getBoundingClientRect();
      frames.push({ x, y, width, height, scrollTop: element.scrollTop, scrollLeft: element.scrollLeft,
        painted: Boolean(image?.naturalWidth && paper?.width && paper.height),
        progress: Boolean(element.closest('.pdf-editor').querySelector('.pdf-file-save-progress progress')) });
      frame = requestAnimationFrame(sample);
    }
    sample();
    return () => { cancelAnimationFrame(frame); return frames; };
  });
}

async function installSaveProbe(page) {
  await page.addInitScript(() => {
    const state = window.pdfSaveProof = { mode: 'deny', choices: [], opened: 0, finished: [], bytes: [], progress: [] };
    const observe = () => {
      const progress = document.querySelector('.pdf-file-save-progress progress');
      if (progress) state.progress.push({ label: progress.getAttribute('aria-label'), value: progress.getAttribute('value') });
    };
    new MutationObserver(observe).observe(document, { attributes: true, childList: true, subtree: true });
    window.showSaveFilePicker = async (options) => {
      const mode = state.mode;
      state.choices.push({ options, active: navigator.userActivation.isActive, mode });
      if (mode === 'deny' || mode === 'cancel') throw new DOMException('Synthetic picker result', mode === 'deny' ? 'NotAllowedError' : 'AbortError');
      if (mode === 'hold') await new Promise((resolve) => { state.choose = resolve; });
      return { async createWritable() {
        state.opened++;
        const chunks = [];
        return new WritableStream({
          async write(chunk) {
            if (mode === 'abort-write') throw new DOMException('Synthetic interrupted write', 'AbortError');
            if (mode === 'hold' && !chunks.length) await new Promise((resolve) => { state.write = resolve; });
            chunks.push(Array.from(chunk));
          },
          async close() {
            state.finished.push(mode);
            if (mode === 'fail-close') throw new DOMException('Synthetic storage quota reached', 'QuotaExceededError');
            if (mode === 'hold') await new Promise((resolve) => { state.close = resolve; });
            state.bytes = chunks.flat();
          },
        });
      } };
    };
  });
}

test('saves the current PDF with reader shortcuts before and after a page edit', async ({ page }) => {
  const pdf = await PDFDocument.create();
  for (const caption of ['Bristol ferry', 'Receipt']) pdf.addPage([400, 600]).drawText(caption, { x: 40, y: 450 });
  const source = Buffer.from(await pdf.save());
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Ferry.pdf', mimeType: 'application/pdf', buffer: source });
  const save = button(page, 'Download this PDF');
  await expect(save).toHaveAttribute('aria-keyshortcuts', 'Control+s Meta+s');
  const downloads = [];
  page.on('download', (file) => downloads.push(file.suggestedFilename()));
  async function shortcut(key) {
    const [file] = await Promise.all([page.waitForEvent('download'), page.keyboard.press(key)]);
    return readFile(await file.path());
  }
  expect(await shortcut('Control+s')).toEqual(source);
  await (await findPdfTool(page, page, 'Organize pages', 'Organize pages Opens editor')).click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await button(overview, 'Page 2').click();
  await button(overview, 'Rotate right').click();
  await expect(button(overview, 'Undo page operation')).toBeEnabled();
  await button(overview, 'Return to editing').click();
  await button(page, 'Back to reading').click();
  await expect(save).toBeVisible();
  const edited = await shortcut('Control+s');
  expect((await PDFDocument.load(edited)).getPages().map((sheet) => sheet.getRotation().angle)).toEqual([0, 90]);
  expect(await shortcut('Meta+s')).toEqual(edited);
  expect(await downloadPdf(page, save)).toEqual(edited);
  expect(downloads).toEqual(['Ferry.pdf', 'Ferry.edited.pdf', 'Ferry.edited.pdf', 'Ferry.edited.pdf']);
});

test('chooses a PDF destination during the gesture and keeps edits until the file closes', async ({ page }, proof) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  await installSaveProbe(page);
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles({ name: 'Native.EDITED.PDF', mimeType: 'application/pdf', buffer: Buffer.from(await editablePdf()) });
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  await expect(editor.locator('.edit-sheet img')).toBeVisible();
  await button(editor, 'Forms').click();
  const field = editor.getByRole('region', { name: 'Fill forms' }).getByLabel('Project name', { exact: true });
  await field.fill('Native file confirmed');
  const openSaveTool = () => findPdfTool(page, editor, saveTitle);
  const choose = async (mode) => {
    await page.evaluate((next) => { window.pdfSaveProof.mode = next; }, mode);
    await (await openSaveTool()).click();
  };
  const denied = page.getByText('Could not save the PDF to a file. Your edits are still open.', { exact: true });
  const pending = editor.getByText('Form entries pending', { exact: true });
  const unconfirmed = editor.getByText('Changes to download', { exact: true });
  const confirmed = page.getByText('Saved PDF to the selected file.', { exact: true });
  await expect(pending).toBeVisible();
  await choose('deny');
  await expect(denied).toBeVisible();
  await choose('cancel');
  await expect(pending).toBeVisible();
  await expect(field).toHaveValue('Native file confirmed');
  expect(await page.evaluate(() => window.pdfSaveProof.opened)).toBe(0);

  await choose('abort-write');
  await expect(denied).toBeVisible();
  await expect(unconfirmed).toBeVisible();
  await choose('fail-close');
  await expect(denied).toBeVisible();
  await expect(unconfirmed).toBeVisible();
  await expect(confirmed).toHaveCount(0);
  expect(await page.evaluate(() => window.pdfSaveProof.bytes)).toEqual([]);

  async function ordinaryDownload() {
    const bytes = await downloadPdf(page, button(editor, 'Download PDF'));
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(pdf.getForm().getTextField('Project name').getText()).toBe('Native file confirmed');
  }
  await ordinaryDownload();
  await expect(unconfirmed).toBeVisible();

  const stage = editor.locator('.edit-stage');
  await expect(stage.locator('.edit-sheet')).toHaveAttribute('aria-busy', 'false');
  const frames = await watchSaveFrames(stage);
  await choose('hold');
  const preparing = editor.getByRole('progressbar', { name: 'Creating the PDF…' });
  await expect.poll(() => page.evaluate(() => Boolean(window.pdfSaveProof.choose))).toBe(true);
  await expect(preparing).toHaveCount(0);
  await page.evaluate(() => window.pdfSaveProof.choose());
  const writing = editor.getByRole('progressbar', { name: 'Saving PDF to a file…' });
  await expect(writing).toHaveAttribute('value', '0');
  await expect(writing).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.evaluate(() => Boolean(window.pdfSaveProof.write))).toBe(true);
  await page.evaluate(() => window.pdfSaveProof.write());
  await expect(writing).toHaveAttribute('value', '1');
  await expect.poll(() => page.evaluate(() => Boolean(window.pdfSaveProof.close))).toBe(true);
  await expect(confirmed).toHaveCount(0);
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  await page.evaluate(() => window.pdfSaveProof.close());
  await expect(confirmed).toBeVisible();
  await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
  const observed = await frames.evaluate((stop) => stop());
  await frames.dispose();
  await proof.attach('PDF file-save frames', { body: JSON.stringify(observed), contentType: 'application/json' });
  expect(observed.some(({ progress }) => progress)).toBe(true);
  expect(observed.every(({ painted }) => painted)).toBe(true);
  const [before] = observed;
  for (const property of ['x', 'y', 'width', 'height', 'scrollTop', 'scrollLeft']) {
    expect(Math.max(...observed.map((frame) => Math.abs(frame[property] - before[property]))), property).toBeLessThanOrEqual(1);
  }
  const receipt = await page.evaluate(() => {
    const { choices, opened, finished, bytes, progress } = window.pdfSaveProof;
    return { secure: isSecureContext, choices, opened, finished, bytes, progress };
  });
  expect(receipt.secure).toBe(true);
  expect(receipt.opened).toBe(3);
  expect(receipt.finished).toEqual(['fail-close', 'hold']);
  expect(receipt.choices).toHaveLength(5);
  expect(receipt.choices.every(({ active }) => active)).toBe(true);
  expect(receipt.progress.some(({ label, value }) => label === 'Creating the PDF…' && value === null)).toBe(true);
  for (const { options } of receipt.choices) expect(options).toEqual({ suggestedName: 'Native.EDITED.copy.pdf', excludeAcceptAllOption: true,
    types: [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }] });
  const actual = new Uint8Array(receipt.bytes);
  expect((await PDFDocument.load(actual)).getForm().getTextField('Project name').getText()).toBe('Native file confirmed');

  await page.evaluate(() => { window.showSaveFilePicker = undefined; });
  await expect(await openSaveTool()).toHaveCount(0);
  await page.keyboard.press('Escape');
  await ordinaryDownload();
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('verified-native-file.pdf'), actual);
});

test('keeps the French wide PDF toolbar and page stable during native save', async ({ page }, proof) => {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/fr.json', import.meta.url)));
  const t = (label) => messages[label] ?? label;
  await installSaveProbe(page);
  await page.setViewportSize({ width: 1798, height: 900 });
  await page.goto('./?lang=fr');
  const source = Buffer.from(await editablePdf());
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Contrôle.pdf', mimeType: 'application/pdf', buffer: source });
  await button(page, t('Edit PDF')).click();
  const editor = page.getByRole('region', { name: t('PDF editor'), exact: true });
  const stage = editor.locator('.edit-stage');
  await expect(stage.locator('.edit-sheet')).toHaveAttribute('aria-busy', 'false');
  await expect(editor).toHaveJSProperty('clientWidth', 1760);
  const geometry = () => editor.evaluate((element) => [...element.querySelectorAll('.edit-header button, .edit-stage')].map((node) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return [x, y, width, height];
  }));
  const before = await geometry();
  await page.evaluate(() => { window.pdfSaveProof.mode = 'hold'; });
  const title = t(saveTitle);
  await (await findPdfTool(page, editor, title, title, t)).click();
  await expect.poll(() => page.evaluate(() => Boolean(window.pdfSaveProof.choose))).toBe(true);
  const choosing = await geometry();
  await page.evaluate(() => window.pdfSaveProof.choose());
  await expect.poll(() => page.evaluate(() => Boolean(window.pdfSaveProof.write))).toBe(true);
  const writing = await geometry();
  await page.evaluate(() => window.pdfSaveProof.write());
  await expect.poll(() => page.evaluate(() => Boolean(window.pdfSaveProof.close))).toBe(true);
  await page.evaluate(() => window.pdfSaveProof.close());
  await expect(page.getByText(t('Saved PDF to the selected file.'), { exact: true })).toBeVisible();
  const saved = await geometry();
  await proof.attach('French file-save bounds', { body: JSON.stringify({ before, choosing, writing, saved }), contentType: 'application/json' });
  expect(choosing).toEqual(before);
  expect(writing).toEqual(before);
  expect(saved).toEqual(before);
  expect(Buffer.from(await page.evaluate(() => window.pdfSaveProof.bytes))).toEqual(source);
});

test('serializes a protected PDF reader native save and keeps its view stable', async ({ page }, proof) => {
  test.setTimeout(75_000);
  const temporary = await mkdtemp(join(tmpdir(), 'strata-reader-native-save-'));
  try {
    const name = 'Protected plant walk.pdf';
    const input = join(temporary, name);
    const bytes = Buffer.from(await protectedPageReorderPdf());
    // Put valid whitespace before startxref so the real file crosses the native picker threshold.
    const terminal = bytes.lastIndexOf('startxref');
    expect(terminal).toBeGreaterThan(0);
    const target = await open(input, 'w');
    const digest = createHash('sha256');
    try {
      const padding = Buffer.alloc(1024 * 1024, ' ');
      for (const part of [bytes.subarray(0, terminal), ...Array(129).fill(padding), Buffer.from('\n'), bytes.subarray(terminal)]) {
        await target.write(part);
        digest.update(part);
      }
    } finally { await target.close(); }
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.addInitScript(() => {
      const proof = window.readerFileSave = { choices: [], committed: false };
      window.showSaveFilePicker = async (options) => {
        proof.choices.push({ name: options.suggestedName, active: navigator.userActivation.isActive });
        if (proof.choices.length > 1) throw new DOMException('Picker canceled', 'AbortError');
        const folder = await navigator.storage.getDirectory();
        const handle = await folder.getFileHandle('reader-save-proof.pdf', { create: true });
        proof.output = () => handle.getFile();
        return { async createWritable() {
          const writer = (await handle.createWritable()).getWriter();
          let chunks = 0;
          return new WritableStream({
            async write(chunk) {
              if (++chunks === 1) {
                await new Promise((resolve) => { proof.release = resolve; });
                await new Promise((resolve) => setTimeout(resolve, 400));
              }
              if (chunks === 2) await new Promise((resolve) => { proof.resume = resolve; });
              await writer.write(chunk);
            },
            async close() {
              await new Promise((resolve) => { proof.flush = resolve; });
              await writer.close();
              proof.committed = true;
            },
            abort: (reason) => writer.abort(reason),
          });
        } };
      };
    });
    await page.goto('./?lang=en');
    await page.getByLabel('Choose a local file', { exact: true }).setInputFiles(input);
    const unlock = page.getByRole('dialog', { name: 'Unlock PDF', exact: true });
    await unlock.getByLabel('PDF password', { exact: true }).fill(protectedReorderPassword);
    await button(unlock, 'Unlock').press('Enter');
    await expect(unlock).toHaveCount(0);
    await page.getByLabel('PDF page layout', { exact: true }).selectOption('SinglePage');
    const location = page.locator('.pdf-location-target');
    await expect(location).toHaveAttribute('data-page-count', '2 / 4');
    await button(page, 'Next PDF page').click();
    await page.getByLabel('PDF zoom', { exact: true }).selectOption('250');
    const stage = page.locator('.pdf-stage');
    await expect(stage.getByLabel('PDF page 3', { exact: true }).locator('canvas')).toBeVisible();
    await stage.evaluate((element) => element.scrollTo(71, 165));
    const save = button(page, 'Download this PDF');
    await save.focus();
    const monitor = await stage.evaluateHandle((element) => {
      const frames = [];
      let request;
      function sample() {
        const paper = element.querySelector('.pdf-sheet'), canvas = paper?.querySelector('canvas');
        const stage = element.getBoundingClientRect(), picture = canvas?.getBoundingClientRect();
        frames.push({ page: paper?.dataset.pdfPaper, raster: Boolean(canvas?.width && canvas.height),
          stage: [stage.x, stage.y, stage.width, stage.height], picture: picture && [picture.x, picture.y, picture.width, picture.height],
          scroll: [element.scrollLeft, element.scrollTop], focus: document.activeElement?.getAttribute('aria-label') });
        request = requestAnimationFrame(sample);
      }
      sample();
      return () => { cancelAnimationFrame(request); return frames; };
    });
    const choices = () => page.evaluate(() => window.readerFileSave.choices.length);
    await page.keyboard.down('Enter');
    await expect.poll(() => page.evaluate(() => Boolean(window.readerFileSave.release))).toBe(true);
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.keyboard.press('Enter');
    expect(await choices()).toBe(1);
    await expect(save).toBeDisabled();
    const progress = page.getByRole('progressbar', { name: 'Saving PDF to a file…', exact: true });
    await expect(progress).toBeVisible();
    await expect(progress).toHaveAttribute('value', '0');
    await page.evaluate(() => window.readerFileSave.release());
    await expect.poll(() => page.evaluate(() => Boolean(window.readerFileSave.resume))).toBe(true);
    await expect.poll(() => progress.evaluate((meter) => meter.value)).toBeGreaterThan(0);
    await expect(progress).toHaveAttribute('aria-valuetext', /About .+ remaining/u);
    await page.evaluate(() => window.readerFileSave.resume());
    await expect.poll(() => page.evaluate(() => Boolean(window.readerFileSave.flush))).toBe(true);
    await expect(progress).toHaveAttribute('value', '1');
    await expect(page.getByText('Downloaded PDF.', { exact: true })).toHaveCount(0);
    await page.evaluate(() => window.readerFileSave.flush());
    await expect.poll(() => page.evaluate(() => window.readerFileSave.committed), { timeout: 25_000 }).toBe(true);
    await expect(page.getByText('Downloaded PDF.', { exact: true })).toBeVisible();
    await expect(progress).toHaveCount(0);
    await expect(save).toBeEnabled();
    await expect(save).toBeFocused();
    const frames = await monitor.evaluate((stop) => stop());
    await monitor.dispose();
    await proof.attach('Protected reader native save frames', { body: JSON.stringify(frames), contentType: 'application/json' });
    expect(frames.length).toBeGreaterThan(5);
    const [before] = frames;
    for (const frame of frames) expect(frame).toMatchObject({ page: '3', raster: true, stage: before.stage,
      picture: before.picture, scroll: [71, 165], focus: 'Download this PDF' });

    await page.keyboard.press('Enter');
    await expect.poll(choices).toBe(2);
    await expect(save).toBeEnabled();
    await expect(progress).toHaveCount(0);
    const written = await page.evaluate(async () => {
      const state = window.readerFileSave;
      const copy = await state.output();
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await copy.arrayBuffer()));
      return { hash: Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join(''), choices: state.choices, committed: state.committed };
    });
    expect(written).toEqual({ hash: digest.digest('hex'), choices: [{ name, active: true }, { name, active: true }], committed: true });
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('keeps the original PDF available in editing and reading after saving over its source file', async ({ page }, proof) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  const source = Buffer.from(await editablePdf());
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').evaluate(async (input, bytes) => {
    const storage = await navigator.storage.getDirectory();
    const handle = await storage.getFileHandle('Opened source.pdf', { create: true });
    const writer = await handle.createWritable();
    await writer.write(new Uint8Array(bytes));
    await writer.close();
    const file = await handle.getFile();
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    window.pdfOverwriteProof = { handle, active: false };
    window.showSaveFilePicker = async () => {
      window.pdfOverwriteProof.active = navigator.userActivation.isActive;
      return handle;
    };
  }, [...source]);
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  const readingPage = page.locator('.pdf-location-target');
  const diskBytes = async () => Buffer.from(await page.evaluate(async () => {
    const file = await window.pdfOverwriteProof.handle.getFile();
    return Array.from(new Uint8Array(await file.arrayBuffer()));
  }));
  async function rotate(physicalPage) {
    await (await findPdfTool(page, page, 'Organize pages', 'Organize pages Opens editor')).click();
    await button(overview, `Page ${physicalPage}`).click();
    await button(overview, 'Rotate right').click();
    await expect(button(overview, 'Undo page operation')).toBeEnabled();
    await button(overview, 'Return to editing').click();
    await expect(editor.getByText('Changes to download', { exact: true })).toBeVisible();
  }
  async function verifyOutput(bytes, rotations) {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(pdf.getPages().map((page) => page.getRotation().angle)).toEqual(rotations);
    expect(pdf.getForm().getTextField('Project name').getText()).toBe('Old value');
  }

  await expect(readingPage).toHaveAttribute('data-page-count', '1 / 2');
  await page.getByRole('combobox', { name: 'PDF page layout', exact: true }).selectOption('SinglePage');
  await rotate(1);
  await (await findPdfTool(page, editor, saveTitle)).click();
  await expect(page.getByText('Saved PDF to the selected file.', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.pdfOverwriteProof.active)).toBe(true);
  const written = await diskBytes();
  await verifyOutput(written, [90, 0]);

  await button(editor, 'Undo PDF edit').click();
  await expect(button(editor, 'Redo PDF edit')).toBeEnabled();
  const undo = await downloadPdf(page, button(editor, 'Download PDF'));
  expect(undo).toEqual(source);
  await button(editor, 'Back to reading').click();
  await expect(editor).toHaveCount(0);
  await expect(readingPage).toHaveAttribute('data-page-count', '1 / 2');
  await button(page, 'Next PDF page').click();
  await expect(readingPage).toHaveAttribute('data-page-count', '2 / 2');
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
  const reading = await downloadPdf(page, button(page, 'Download this PDF'));
  expect(reading).toEqual(source);

  await rotate(2);
  const next = await downloadPdf(page, button(editor, 'Download PDF'));
  await verifyOutput(next, [0, 90]);
  expect(await diskBytes()).toEqual(written);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await Promise.all(Object.entries({ source, written, undo, reading, next }).map(([name, bytes]) =>
      writeFile(proof.outputPath(`same-source-${name}.pdf`), bytes)));
  }
});
