import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { makeExcel } from '../../src/spreadsheet/ooxml.js';
import { editablePdf, fillableWorkOrderPdf } from '../pdf-fixture.mjs';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const picker = (page) => page.getByLabel('Choose a local file');
const pdfInput = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const editSheet = (page) => page.locator('.edit-sheet');
const retryEditor = (page) => button(page, 'Retry opening editor');
const editorWorker = /\/assets\/worker-entry-[\w-]+\.js(?:\?|$)/;

async function expectLocalPdfRoundTrip(page) {
  const bytes = Buffer.from(await editablePdf());
  await page.goto('./?lang=en');
  await picker(page).setInputFiles(pdfInput('Local review.pdf', bytes));
  const paper = page.locator('[data-pdf-paper="1"]');
  await expect(paper.locator('.textLayer')).toContainText('Keep this line', { timeout: 15_000 });
  await expect(paper.locator('canvas').first()).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await download.path())).toEqual(bytes);
}

test('opens and downloads a local PDF when the browser has no Worker constructor', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, 'Worker', { value: undefined }); });
  await expectLocalPdfRoundTrip(page);
});

test('opens and downloads a local PDF when the host allows only same-origin workers', async ({ page }) => {
  await page.route('**/?lang=en', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': "worker-src 'self'" } });
  });
  await expectLocalPdfRoundTrip(page);
});

async function faultAsset(page, pattern) {
  let restored = false;
  const requests = [];
  await page.route(pattern, (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    if (!restored) return route.abort('connectionrefused');
    return route.continue();
  });
  return { restore: () => { restored = true; }, requests };
}

test('retries the numbering stylesheet while retaining the open PDF edit and prepared copy', async ({ page }, run) => {
  test.setTimeout(65_000);
  const fault = await faultAsset(page, /\/assets\/BatchNumberingDialog-[\w-]+\.css(?:\?|$)/);
  await page.goto('./?lang=en');
  await picker(page).setInputFiles(pdfInput('Review revisions.pdf', await editablePdf()));
  await button(page, 'Edit PDF').click();
  await expect(editSheet(page).locator('img')).toBeVisible();
  await button(page, 'Add text').click();
  await page.getByRole('complementary', { name: 'Edit options' }).getByLabel('Text', { exact: true }).fill('Keep the editing copy');
  await button(page, 'Place in the middle').click();
  await expect(editSheet(page).getByRole('button', { name: 'Keep the editing copy' })).toBeVisible();
  await button(page, 'Find PDF tools').click();
  await page.getByRole('combobox', { name: 'Search PDF tools' }).fill('Bates numbering');
  await page.getByRole('option', { name: /^Number multiple PDFs/u }).click();
  const tool = page.getByRole('dialog', { name: 'Number multiple PDFs', exact: true });
  await expect(button(tool, 'Retry')).toBeVisible();
  await expect(editSheet(page)).toBeVisible();
  fault.restore();
  await button(tool, 'Retry').click();
  await tool.getByLabel('Prefix', { exact: true }).fill('REV-');
  await button(tool, 'Prepare and preview').click();
  await expect(tool.getByRole('img', { name: 'Numbered page 1' })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), button(tool, 'Download this PDF').click()]);
  const path = run.outputPath('recovered-numbering.pdf');
  await download.saveAs(path);
  const saved = await PDFDocument.load(await readFile(path));
  const notes = saved.getPage(0).node.Annots().asArray().map((ref) => saved.context.lookup(ref));
  expect(notes.some((note) => note.lookup(PDFName.of('Contents'))?.decodeText?.() === 'Keep the editing copy')).toBe(true);
  expect(fault.requests.some((url) => url.searchParams.has('strata-retry'))).toBe(true);
  await button(tool, 'Close dialog').click();
  await expect(editSheet(page).getByRole('button', { name: 'Keep the editing copy' })).toBeVisible();
});

test('keeps the current PDF page available and writes a native annotation after the stylesheet retry', async ({ page }, run) => {
  const fault = await faultAsset(page, /\/assets\/Editor-[\w-]+\.css(?:\?|$)/);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto('./?lang=en');
  const source = await fillableWorkOrderPdf();
  await picker(page).setInputFiles(pdfInput('local-control.pdf', source));
  await button(page, 'Next PDF page').click();
  await button(page, 'Edit PDF').click();
  await expect(retryEditor(page)).toBeVisible();
  await expect(button(page, 'Open page jump')).toHaveAttribute('data-page-count', '2 / 3');
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
  await expect(editSheet(page)).toHaveCount(0);
  fault.restore();
  await retryEditor(page).click();
  await expect(editSheet(page).locator('img')).toBeVisible();
  expect(fault.requests.some((url) => url.searchParams.has('strata-retry'))).toBe(true);
  const text = '资源恢复后添加 / Edited after recovery';
  await button(page, 'Add text').click();
  await page.getByRole('complementary', { name: 'Edit options' }).getByLabel('Text', { exact: true }).fill(text);
  await button(page, 'Place in the middle').click();
  await expect(editSheet(page).getByRole('button', { name: text })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  const path = run.outputPath('after-recovery.pdf');
  await download.saveAs(path);
  const saved = await PDFDocument.load(await readFile(path));
  const notes = saved.getPage(1).node.Annots().asArray().map((ref) => saved.context.lookup(ref));
  const added = notes.find((note) => note.lookup(PDFName.of('Contents'))?.decodeText?.() === text);
  expect(added?.lookup(PDFName.of('Subtype')).toString()).toBe('/FreeText');
  expect(added?.has(PDFName.of('AP'))).toBe(true);
  expect(saved.getForm().getTextField('Case identifier').getText()).toBe('AUTO-017');
  expect(pageErrors).toEqual([]);
});

test('retries the editor JavaScript entry after the browser caches a failed fetch', async ({ page }) => {
  const fault = await faultAsset(page, /\/assets\/Editor-[\w-]+\.js(?:\?|$)/);
  await page.goto('./?lang=en');
  await picker(page).setInputFiles(pdfInput('entry-fault.pdf', await editablePdf()));
  await button(page, 'Edit PDF').click();
  await expect(retryEditor(page)).toBeVisible();
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
  fault.restore();
  await retryEditor(page).click();
  await expect(editSheet(page).locator('img')).toBeVisible();
  expect(fault.requests.some((url) => url.searchParams.has('strata-retry'))).toBe(true);
});

test('retries a local editing engine failure with the requested form tool', async ({ page }) => {
  const fault = await faultAsset(page, editorWorker);
  await page.goto('./?lang=en');
  await picker(page).setInputFiles(pdfInput('engine-fault.pdf', await fillableWorkOrderPdf()));
  await button(page, 'Fill form').click();
  await expect(retryEditor(page)).toBeVisible();
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
  fault.restore();
  await retryEditor(page).click();
  const fields = page.getByRole('group', { name: 'Fillable fields on the page' });
  await fields.getByLabel('Applicant', { exact: true }).fill('Preserved tool selection');
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  const saved = await PDFDocument.load(await readFile(await download.path()));
  expect(saved.getForm().getTextField('Applicant').getText()).toBe('Preserved tool selection');
  expect(fault.requests).toHaveLength(2);
});

test('a truncated editor gzip response falls back once and opens the selected form', async ({ page }) => {
  const requests = [];
  await page.route(/\/assets\/embedpdf-[\w-]+\.wasm(?:\.gz)?$/u, route => {
    const packed = route.request().url().endsWith('.gz');
    requests.push(packed ? 'gzip' : 'raw');
    return packed ? route.fulfill({ status: 200, contentType: 'application/gzip',
      body: Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]) }) : route.continue();
  });
  await page.goto('./?lang=en');
  await picker(page).setInputFiles(pdfInput('truncated-engine.pdf', await fillableWorkOrderPdf()));
  await button(page, 'Fill form').click();
  const fields = page.getByRole('group', { name: 'Fillable fields on the page' });
  await fields.getByLabel('Applicant', { exact: true }).fill('Recovered');
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  const saved = await PDFDocument.load(await readFile(await download.path()));
  expect(saved.getForm().getTextField('Applicant').getText()).toBe('Recovered');
  expect(requests).toEqual(['gzip', 'raw']);
});

test('opens the editor while a cold runtime download advances past twenty seconds', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Uses Chromium network timing and throttling');
  test.setTimeout(65_000);
  await page.goto('./?lang=en');
  await picker(page).setInputFiles(pdfInput('slow-runtime.pdf', await fillableWorkOrderPdf()));
  await button(page, 'Next PDF page').click();
  const network = await context.newCDPSession(page);
  await network.send('Network.enable');
  await network.send('Network.setCacheDisabled', { cacheDisabled: true });
  await network.send('Network.setBypassServiceWorker', { bypass: true });
  // Exercise the original-size fallback even when the production build also ships gzip.
  await page.route(/\/assets\/embedpdf-[\w-]+\.wasm\.gz$/u, route => route.abort());
  const asset = /\/(?:assets\/embedpdf-[\w-]+|node_modules\/@embedpdf\/engine-runtime-wasm32\/lib\/embedpdf)\.wasm$/u;
  let runtime;
  const chunks = [];
  network.on('Network.requestWillBeSent', ({ request, requestId }) => {
    if (asset.test(new URL(request.url).pathname)) runtime = requestId;
  });
  network.on('Network.dataReceived', ({ requestId, timestamp, dataLength }) => {
    if (requestId === runtime && dataLength > 0) chunks.push(timestamp);
  });
  try {
    const paths = ['./assets/embedpdf-*.wasm', './node_modules/@embedpdf/engine-runtime-wasm32/lib/embedpdf.wasm?no-inline'];
    await network.send('Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: paths.map(path => ({
      urlPattern: new URL(path, page.url()).href, latency: 80, downloadThroughput: 375_000, uploadThroughput: -1,
    })) });
    await button(page, 'Edit PDF').click();
    const notice = page.getByRole('complementary', { name: 'Open PDF editor', exact: true });
    await expect(notice.locator('.download-file')).toHaveText(/Downloading .*embedpdf(?:-[\w-]+)?\.wasm/u, { timeout: 10_000 });
    await expect(notice.locator('.download-bytes')).toHaveText(/\d.* \/ \d+(?:\.\d+)? MB/u);
    await expect(notice.getByRole('progressbar')).toHaveAttribute('aria-valuetext', /%.*remaining/u);
    const readerRetry = retryEditor(page);
    const preview = editSheet(page).locator('img').first();
    await expect(readerRetry.or(preview).first()).toBeVisible({ timeout: 45_000 });
    await expect(readerRetry).toHaveCount(0);
    await expect(preview).toBeVisible();
    expect(chunks.length).toBeGreaterThan(8);
    expect(chunks.at(-1) - chunks[0]).toBeGreaterThan(20);
    await button(page, 'Back to reading').click();
    await expect(button(page, 'Open page jump')).toHaveAttribute('data-page-count', '2 / 3');
  } finally { await network.detach(); }
});

test('names the PDF editing engine while it loads in French', async ({ page }, proof) => {
  const runtime = /\/(?:assets\/embedpdf-[\w-]+|node_modules\/@embedpdf\/engine-runtime-wasm32\/lib\/embedpdf)\.wasm(?:\.gz)?(?:\?|$)/u;
  const engineRequest = (request) => runtime.test(request.url()) && request.resourceType() === 'fetch';
  const release = Promise.withResolvers();
  await page.route(runtime, async (route) => {
    if (engineRequest(route.request())) await release.promise;
    await route.continue();
  });
  try {
    await page.goto('./?lang=fr');
    await page.getByLabel('Choisir un fichier local').setInputFiles(pdfInput('runtime-fr.pdf', await fillableWorkOrderPdf()));
    await button(page, 'Page PDF suivante').click();
    const [request] = await Promise.all([page.waitForRequest(engineRequest), button(page, 'Modifier le PDF').click()]);
    const notice = page.getByRole('complementary', { name: 'Ouvrir l’éditeur PDF', exact: true });
    const caption = 'Chargement du moteur d’édition PDF…';
    await expect(notice.getByRole('status')).toHaveText(caption);
    const runtimeName = new URL(request.url()).pathname.split('/').pop();
    await expect(notice.locator('.download-file')).toContainText(runtimeName);
    await expect(notice.locator('.download-file')).not.toContainText('runtime-fr.pdf');
    const progress = notice.getByRole('progressbar', { name: caption });
    await expect(progress).toHaveAttribute('aria-valuetext', /^Temps écoulé \d+\s*s$/u);
    const firstElapsed = await progress.getAttribute('aria-valuetext');
    await expect.poll(() => progress.getAttribute('aria-valuetext')).not.toBe(firstElapsed);
    await expect(progress).toHaveAttribute('aria-valuetext', /^Temps écoulé \d+\s*s$/u);
    await expect(progress).not.toHaveAttribute('value');
    await proof.attach('held editor engine progress', { contentType: 'application/json', body: JSON.stringify({
      caption, firstElapsed, elapsed: await progress.getAttribute('aria-valuetext'),
      value: await progress.getAttribute('value'), request: new URL(request.url()).pathname,
    }) });
    await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
    release.resolve();
    await expect(editSheet(page).locator('img').first()).toBeVisible({ timeout: 15_000 });
    await expect(notice).toBeHidden();
    await button(page, 'Revenir à la lecture').click();
    await expect(button(page, 'Aller à la page')).toHaveAttribute('data-page-count', '2 / 3');
    await button(page, 'Modifier le PDF').click();
    await expect(editSheet(page).locator('img').first()).toBeVisible();
  } finally { release.resolve(); }
});

test('canceling editor startup retires the first worker before opening another editor', async ({ page }) => {
  const held = Promise.withResolvers();
  let requests = 0;
  await page.addInitScript((pattern) => {
    const Worker = window.Worker;
    const isEditor = new RegExp(pattern, 'u');
    window.retiredEditorWorkers = 0;
    window.Worker = class extends Worker {
      #editor;

      constructor(url, options) {
        super(url, options);
        this.#editor = isEditor.test(String(url));
      }

      terminate() {
        if (this.#editor) window.retiredEditorWorkers++;
        return super.terminate();
      }
    };
  }, editorWorker.source);
  await page.route(editorWorker, async (route) => {
    if (++requests === 1) {
      await held.promise;
      await route.continue().catch(() => {}); // The first request may already be canceled.
    } else await route.continue();
  });
  try {
    await page.goto('./?lang=en');
    await picker(page).setInputFiles(pdfInput('cancel-start.pdf', await fillableWorkOrderPdf()));
    await Promise.all([page.waitForRequest(editorWorker), button(page, 'Edit PDF').click()]);
    await button(page, 'Cancel opening editor').click();
    await expect.poll(() => page.evaluate(() => window.retiredEditorWorkers)).toBe(1);
    await button(page, 'Next PDF page').click();
    await expect(button(page, 'Open page jump')).toHaveAttribute('data-page-count', '2 / 3');
    await expect(editSheet(page)).toHaveCount(0);
    await expect.poll(() => page.workers().map((worker) => worker.url()).filter((url) => editorWorker.test(url))).toEqual([]);
    await button(page, 'Edit PDF').click();
    await expect(editSheet(page).locator('img')).toBeVisible();
    expect(requests).toBe(2);
    held.resolve();
  } finally { held.resolve(); }
});

test('retires the editor worker when canceling after a PDF has opened', async ({ page }, proof) => {
  const localEditorWorker = /\/(?:assets\/worker-entry-[\w-]+\.js|@embedpdf\/engine\/src\/worker\/worker-entry\.ts)(?:\?|$)/u;
  await page.addInitScript((pattern) => {
    const Worker = window.Worker;
    const isEditor = new RegExp(pattern, 'u');
    window.Worker = class extends Worker {
      #editor;

      constructor(url, options) {
        super(url, options);
        this.#editor = isEditor.test(String(url));
      }

      postMessage(message, ...transfer) {
        // Withhold one font request after the real worker has opened the document.
        if (this.#editor && message.kind === 'document.fonts.list' && !window.pdfFontInventoryHeld) {
          window.pdfFontInventoryHeld = true;
          return;
        }
        super.postMessage(message, ...transfer);
      }
    };
  }, localEditorWorker.source);

  const input = Buffer.from(await editablePdf());
  await page.goto('./?lang=en');
  await picker(page).setInputFiles(pdfInput('Confirmed inspection copy.pdf', input));
  await button(page, 'Next PDF page').click();
  const launched = page.waitForEvent('worker', (worker) => localEditorWorker.test(worker.url()));
  await button(page, 'Edit PDF').click();
  const stalled = await launched;
  await expect.poll(() => page.evaluate(() => window.pdfFontInventoryHeld)).toBe(true);
  await button(page, 'Cancel opening editor').click();
  await expect(button(page, 'Open page jump')).toHaveAttribute('data-page-count', '2 / 2');
  await expect(editSheet(page)).toHaveCount(0);
  await expect.poll(() => page.workers().includes(stalled), { timeout: 4_000 }).toBe(false);

  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await download.path())).toEqual(input);
  await button(page, 'Edit PDF').click();
  await expect(editSheet(page).locator('img')).toBeVisible();
  await button(page, 'Add text').click();
  const options = page.getByRole('complementary', { name: 'Edit options' });
  await options.getByLabel('Text', { exact: true }).fill('Review after retry');
  await button(page, 'Place in the middle').click();
  await expect(button(editSheet(page), 'Review after retry')).toBeVisible();
  const [edited] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  const path = proof.outputPath('after-worker-retry.pdf');
  await edited.saveAs(path);
  const reopened = await PDFDocument.load(await readFile(path), { throwOnInvalidObject: true });
  expect(reopened.getForm().getTextField('Project name').getText()).toBe('Old value');
  expect(reopened.getPage(1).node.Annots().asArray().some((ref) =>
    reopened.context.lookup(ref).lookup(PDFName.of('Contents'))?.decodeText() === 'Review after retry')).toBe(true);
});

test('keeps PDF open progress continuous and the reader steady during editor startup', async ({ page }) => {
  const worker = /\/assets\/pdf\.worker-[\w-]+\.m?js(?:\?|$)/u;
  const runtime = /\/assets\/embedpdf-[\w-]+\.wasm(?:\.gz)?(?:\?|$)/u;
  const finishReader = Promise.withResolvers(), finishRuntime = Promise.withResolvers();
  // The reader can preload its script while the file stream is still held.
  // Capture the first matching request even when it precedes the phase change.
  const readerStarted = Promise.withResolvers();
  await page.route(worker, async (route) => {
    readerStarted.resolve();
    await finishReader.promise;
    await route.continue().catch(() => {});
  });
  await page.route(runtime, async (route) => { await finishRuntime.promise; await route.continue().catch(() => {}); });
  await page.addInitScript(() => {
    const stream = File.prototype.stream;
    window.openingTraceReleases = {};
    File.prototype.stream = function () {
      const input = stream.call(this);
      if (!['Opening trace.pdf', 'Replacement trace.pdf'].includes(this.name) || window.openingTraceReleases[this.name]) return input;
      const waiting = new Promise((resolve) => { window.openingTraceReleases[this.name] = resolve; });
      return input.pipeThrough(new TransformStream({
        async transform(chunk, output) { await waiting; output.enqueue(chunk); },
      }));
    };
  });
  const bytes = Buffer.from(await editablePdf());
  try {
    await page.goto('./?lang=en');
    await picker(page).setInputFiles(pdfInput('Opening trace.pdf', bytes));
    const intake = page.locator('.open-progress');
    const progress = intake.getByRole('progressbar', { name: 'File reading progress', exact: true });
    await expect(intake.getByRole('status')).toHaveText('Reading the PDF…');
    await expect(progress).toHaveAttribute('aria-valuetext', /Elapsed 1/u);
    await progress.evaluate((node) => { window.openingMeter = node; });
    await Promise.all([readerStarted.promise, page.evaluate(() => window.openingTraceReleases['Opening trace.pdf']())]);
    await expect(intake.getByRole('status')).toHaveText('Opening document');
    expect(await progress.evaluate((node) => node === window.openingMeter)).toBe(true);
    await expect(progress).toHaveAttribute('aria-valuetext', /^Elapsed [1-9]/u);
    await expect(progress).not.toHaveAttribute('value');
    finishReader.resolve();

    const edit = button(page, 'Edit PDF');
    await expect(edit).toBeEnabled();
    await page.getByLabel('PDF zoom', { exact: true }).selectOption('250');
    const stage = page.locator('.pdf-stage');
    await expect(stage.locator('canvas').first()).toBeVisible();
    await stage.evaluate((element) => { element.scrollTo(45, 120); });
    const frame = () => stage.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const canvas = element.querySelector('canvas');
      return { box: [bounds.x, bounds.y, bounds.width, bounds.height], scroll: [element.scrollLeft, element.scrollTop],
        painted: Boolean(canvas?.width && canvas.height) };
    });
    const before = await frame();
    expect(before.painted).toBe(true);
    await Promise.all([page.waitForRequest(runtime), edit.press('Enter')]);
    const starting = page.getByRole('complementary', { name: 'Open PDF editor', exact: true });
    await expect(starting.getByRole('progressbar')).toHaveAttribute('aria-valuetext', /^Elapsed [1-9]/u);
    expect(await frame()).toEqual(before);
    await picker(page).setInputFiles(pdfInput('Replacement trace.pdf', bytes));
    await page.waitForFunction(() => window.openingTraceReleases['Replacement trace.pdf']);
    await expect(starting).toHaveCount(0);
    await button(intake, 'Cancel opening file').click();
    await page.evaluate(() => window.openingTraceReleases['Replacement trace.pdf']());
    await expect(starting).toBeVisible();
    expect(await frame()).toEqual(before);
    await button(starting, 'Cancel opening editor').press('Enter');
    await expect(starting).toHaveCount(0);
    expect(await frame()).toEqual(before);
    finishRuntime.resolve();

    await edit.click();
    await expect(editSheet(page).locator('img').first()).toBeVisible();
    await button(page, 'Back to reading').click();
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
    expect(await readFile(await download.path())).toEqual(bytes);
  } finally { finishReader.resolve(); finishRuntime.resolve(); }
});

test('keeps Excel opening stages and elapsed time through workbook parts and cancellation', async ({ page }) => {
  const { blob } = await makeExcel({ sheetName: 'Inventory', width: 1, rows: [[{ type: 's', raw: 'Receiving inventory' }]] });
  const workbook = { name: 'inventory.xlsx', mimeType: blob.type, buffer: Buffer.from(await blob.arrayBuffer()) };
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const trace = window.workbookOpenTrace = { holding: true };
    const checkpoints = new Map([
      ['workbook-part:_rels/.rels', 'workbook'],
      ['workbook-part:xl/worksheets/sheet1.xml', 'worksheet'],
    ]);
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options);
        this.traceWorkbook = new URL(url, location.href).pathname.includes('book.worker');
      }
      set onmessage(receive) {
        if (!this.traceWorkbook) { super.onmessage = receive; return; }
        let queue = Promise.resolve();
        super.onmessage = (event) => {
          queue = queue.then(() => {
            receive(event);
            const { phase, read, total } = event.data.progress ?? {};
            const stage = checkpoints.get(phase);
            if (!trace.holding || !stage || !total || read !== total) return;
            return new Promise((resolve) => { Object.assign(trace, { stage, resume: resolve }); });
          });
        };
      }
    };
  });

  async function chooseWorkbook() {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Choose Excel file').click()]);
    await chooser.setFiles(workbook);
  }

  await page.goto('./excel-viewer-en.html');
  await chooseWorkbook();
  const intake = page.locator('.open-progress');
  const meter = intake.getByRole('progressbar');
  const status = intake.getByRole('status');
  await page.waitForFunction(() => window.workbookOpenTrace.stage === 'workbook');
  await expect(status).toHaveText('Opening workbook…');
  await expect(meter).not.toHaveAttribute('value');
  await expect(meter).toHaveAttribute('aria-valuetext', /^Elapsed [1-9]/u);
  await meter.evaluate((element) => { window.workbookMeter = element; });

  await page.evaluate(() => window.workbookOpenTrace.resume());
  await page.waitForFunction(() => window.workbookOpenTrace.stage === 'worksheet');
  await expect(status).toHaveText('Opening worksheet…');
  await expect(meter).not.toHaveAttribute('value');
  await expect(meter).toHaveAttribute('aria-valuetext', /^Elapsed [1-9]/u);
  expect(await meter.evaluate((element) => element === window.workbookMeter)).toBe(true);

  await button(intake, 'Cancel opening file').click();
  await expect(intake).toHaveCount(0);
  await expect(button(page, 'Choose Excel file')).toBeFocused();
  await page.evaluate(() => {
    const trace = window.workbookOpenTrace;
    trace.holding = false;
    trace.resume();
  });
  const grid = page.getByRole('grid', { name: 'Worksheet cells' });
  await expect(grid).toHaveCount(0);
  await chooseWorkbook();
  await expect(grid.locator('[data-cell="A1"]')).toHaveText('Receiving inventory');
  await expect(intake).toHaveCount(0);
});

test('keeps an unsaved PDF edit through a worksheet load error and canceled replacement', async ({ page }) => {
  const fault = await faultAsset(page, /\/assets\/spreadsheet-[\w-]+\.css(?:\?|$)/i);
  await page.goto('./?lang=en');
  await picker(page).setInputFiles(pdfInput('working-note.pdf', await editablePdf()));
  await button(page, 'Edit PDF').click();
  await expect(editSheet(page).locator('img')).toBeVisible();
  const text = 'Unsaved note stays open';
  await button(page, 'Add text').click();
  await page.getByRole('complementary', { name: 'Edit options' }).getByLabel('Text', { exact: true }).fill(text);
  await button(page, 'Place in the middle').click();
  const annotation = editSheet(page).getByRole('button', { name: text });
  await expect(annotation).toBeVisible();

  const { blob } = await makeExcel({ sheetName: 'Recovered', width: 1, rows: [[{ type: 's', raw: 'Recovered worksheet' }]] });
  const workbook = { name: 'next.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await blob.arrayBuffer()) };
  await picker(page).setInputFiles(workbook);
  const retry = button(page, 'Retry opening file');
  await expect(retry).toBeVisible();
  await expect(annotation).toBeVisible();
  fault.restore();
  await retry.click();
  await button(page, 'Keep editing').click();
  await expect(annotation).toBeVisible();
  await expect(page.locator('[data-cell="A1"]')).toHaveCount(0);

  await picker(page).setInputFiles(workbook);
  await button(page, 'Discard changes').click();
  await expect(page.locator('[data-cell="A1"]')).toHaveText('Recovered worksheet');
  expect(fault.requests.some((url) => url.searchParams.has('strata-retry'))).toBe(true);
});

test('keeps JSONL open during a failed PDF reader load and opens the same PDF on retry', async ({ page }) => {
  const fault = await faultAsset(page, /\/assets\/PdfReader-[\w-]+\.js(?:\?|$)/);
  await page.goto('./?lang=en');
  await picker(page).setInputFiles({ name: 'prior-records.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from('{"id":1}\n{"id":2}\n') });
  const prior = page.getByRole('heading', { name: 'prior-records', exact: true });
  await expect(prior).toBeVisible();
  await picker(page).setInputFiles(pdfInput('open-on-retry.pdf', await editablePdf()));
  const retry = button(page, 'Retry opening file');
  await expect(retry).toBeVisible();
  await expect(prior).toBeVisible();
  fault.restore();
  await retry.click();
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
  await expect(prior).toHaveCount(0);
  expect(fault.requests.some((url) => url.searchParams.has('strata-retry'))).toBe(true);
});
