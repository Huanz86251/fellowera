import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { exportProject } from '../../src/latex/archive.js';

test.use({ serviceWorkers: 'block' });

const source = page => page.locator('.latex-source .cm-content');
const paper = page => page.locator('.latex-stage .latex-paper[data-active="true"] .textLayer');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const sync = page => page.locator('.latex-editor-footer [data-status-item="sync"]');
const progress = page => page.locator('[data-source-compile-progress]:visible');
const queued = page => page.locator('[data-compile-queued]:visible');
const stopped = page => page.locator('[data-compile-stopped]:visible');
const auto = page => page.locator('.latex-editor-footer [data-status-item="auto"]');
const tip = 'Draft saved automatically in this browser. Ctrl+S also compiles.';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function manuscript(marker) {
  return ['\\documentclass{article}', '\\begin{document}', marker,
    'Forward reference \\ref{eSeven:later}.', '\\section{Native measurement}\\label{eSeven:later}',
    'A small paper for observing the native compiler.', '\\end{document}', ''].join('\n');
}

async function open(page, baseURL, marker, name, { language = 'en', chooser = 'Choose LaTeX project' } = {}) {
  await page.goto(new URL('latex/?lang=' + language, baseURL).href);
  const zip = await exportProject({ main: 'main.tex', engine: 'pdflatex', files: { 'main.tex': manuscript(marker) } });
  await page.getByLabel(chooser, { exact: true }).setInputFiles({
    name: name + '.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()),
  });
  await expect(source(page)).toHaveAttribute('aria-label', 'main.tex');
  await expect(source(page)).toContainText(marker);
  await expect(sync(page)).toHaveAttribute('data-save-state', 'saved');
}

async function localTraffic(context, baseURL) {
  const origin = new URL(baseURL).origin;
  const blocked = [];
  const writes = [];
  await context.route(/^https?:\/\//, route => {
    const request = route.request();
    const target = new URL(request.url());
    if (target.origin !== origin) {
      blocked.push(target.origin);
      return route.abort();
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push([request.method(), target.pathname]);
    return route.continue();
  });
  return { blocked, writes };
}

async function observe(page, markers, { mac = false } = {}) {
  await page.addInitScript(({ markers, mac }) => {
    if (mac) {
      Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
      const hints = navigator.userAgentData;
      if (hints) Object.defineProperty(Object.getPrototypeOf(hints), 'platform', { get: () => 'macOS', configurable: true });
    }
    const workers = new WeakMap();
    const delayed = new Map();
    let workerNumber = 0;
    const witness = window.e7Controls = {
      requests: [], replies: [], terminations: [], phases: [], keys: [], hold: [],
      disk: { armed: false, held: 0, committed: 0, release: false },
      release(marker) {
        const response = delayed.get(marker);
        if (!response) return null;
        delayed.delete(marker);
        const { worker, data, summary } = response;
        this.hold = this.hold.filter(value => value !== marker);
        worker.dispatchEvent(new MessageEvent('message', { data }));
        return { ...summary, workerTerminated: workers.get(worker).terminated };
      },
    };
    window.addEventListener('keydown', event => {
      if (!(event.ctrlKey || event.metaKey) || !['enter', 's'].includes(event.key.toLowerCase())) return;
      witness.keys.push({
        key: event.key.toLowerCase(), ctrl: event.ctrlKey, meta: event.metaKey,
        repeat: event.repeat, prevented: event.defaultPrevented, trusted: event.isTrusted,
      });
    });
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      const result = add.apply(this, args);
      if (!witness.disk.armed || this.name !== 'updates' || !this.transaction.db.name.startsWith('strata-latex/')) return result;
      witness.disk.armed = false;
      this.transaction.addEventListener('complete', () => { witness.disk.committed++; }, { once: true });
      result.addEventListener('success', () => {
        witness.disk.held++;
        // Keep the actual transaction alive until the browser test releases it.
        const wait = () => { if (!witness.disk.release) this.count().onsuccess = wait; };
        wait();
      }, { once: true });
      return result;
    };
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options);
        if (!/\/strata-compiler-v\d+\.js$/u.test(new URL(url, location.href).pathname)) return;
        const job = { number: ++workerNumber, terminated: false, request: null };
        workers.set(this, job);
        this.addEventListener('message', event => {
          const message = event.data;
          const request = job.request;
          if (!event.isTrusted || !request) return;
          if (message?.type === 'progress' && message.stage === 'compile' && typeof message.detail === 'string') {
            witness.phases.push({ marker: request.marker, detail: message.detail });
          }
          if (message?.type !== 'compile-response' || message.id !== request.id) return;
          const summary = { ...request, success: message.success, bytes: message.pdfData?.byteLength ?? 0, trusted: event.isTrusted };
          witness.replies.push(summary);
          if (!witness.hold.includes(request.marker)) return;
          event.stopImmediatePropagation();
          delayed.set(request.marker, { worker: this, data: message, summary });
        }, { capture: true });
      }

      postMessage(message, ...rest) {
        const job = workers.get(this);
        if (job && message?.type === 'compile') {
          const marker = markers.find(value => message.source?.includes(value)) ?? 'unidentified';
          job.request = { workerNumber: job.number, id: message.id, marker };
          witness.requests.push(job.request);
        }
        return super.postMessage(message, ...rest);
      }

      terminate() {
        const job = workers.get(this);
        if (job) {
          job.terminated = true;
          witness.terminations.push(job.number);
        }
        return super.terminate();
      }
    };
  }, { markers, mac });
}

const probe = page => page.evaluate(() => {
  const { requests, replies, terminations, phases, keys, disk } = window.e7Controls;
  return { requests, replies, terminations, phases, keys, disk };
});

async function changeBody(page, previous, next) {
  const row = label => source(page).locator('.cm-line').filter({ hasText: new RegExp('^' + label + '$', 'u') });
  await row(previous).click();
  await source(page).press('Home');
  await source(page).press('Shift+End');
  await expect.poll(() => source(page).evaluate(element => element.ownerDocument.getSelection().toString())).toBe(previous);
  await page.keyboard.insertText(next);
  await expect(row(next)).toHaveCount(1);
}

async function nativeReply(page, marker) {
  await expect.poll(async () => (await probe(page)).replies.find(reply => reply.marker === marker), { timeout: 65_000 })
    .toMatchObject({ success: true, trusted: true });
  const reply = (await probe(page)).replies.find(value => value.marker === marker);
  expect(reply.bytes).toBeGreaterThan(1000);
  return reply;
}

async function downloadPdf(page, name) {
  const control = button(page.locator('.latex-preview-actions'), name);
  await expect(control).toBeEnabled({ timeout: 65_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), control.click()]);
  return readFile(await download.path());
}

async function printed(page, marker) {
  await expect(paper(page)).toContainText(marker, { timeout: 65_000 });
  await expect(button(page, 'Compile')).toBeEnabled();
}

async function checkStrip(page) {
  const header = progress(page);
  await expect(header).toHaveCount(1);
  await expect(header).toBeVisible();
  const strip = header.getByRole('progressbar');
  await expect(strip).toBeVisible();
  const height = await strip.evaluate(element => element.getBoundingClientRect().height);
  expect(height).toBeCloseTo(3, 0);
  return height;
}

async function record(info, name, contents) {
  await writeFile(info.outputPath(name + '.json'), JSON.stringify(contents, null, 2) + '\n');
}

test('physically saves and compiles while the native draft commit is held, then explains autosave once', async ({ page, context, baseURL }, info) => {
  const original = 'NativeSaveOriginal';
  const first = 'NativeSaveFirst';
  const again = 'NativeSaveAgain';
  const traffic = await localTraffic(context, baseURL);
  await observe(page, [original, first, again]);
  await open(page, baseURL, original, 'compile-save-key');
  const notice = page.getByText(tip, { exact: true });
  await page.evaluate(() => { window.e7Controls.disk.armed = true; });
  try {
    await changeBody(page, original, first);
    await expect.poll(async () => (await probe(page)).disk.held).toBe(1);
    await expect(sync(page)).toHaveAttribute('data-save-state', 'saving');
    await source(page).press('Control+s');
    await expect.poll(async () => (await probe(page)).keys).toEqual([
      { key: 's', ctrl: true, meta: false, repeat: false, prevented: true, trusted: true },
    ]);
    await nativeReply(page, first);
    await printed(page, first);
    expect((await probe(page)).disk.committed).toBe(0);
    await expect(notice).toHaveCount(0);
  } finally {
    await page.evaluate(() => { window.e7Controls.disk.release = true; });
  }
  await expect.poll(async () => (await probe(page)).disk.committed).toBe(1);
  await expect(sync(page)).toHaveAttribute('data-save-state', 'saved');
  await expect(notice).toBeVisible();
  await button(page.locator('.toast').filter({ hasText: tip }), 'Dismiss file message').click();
  await changeBody(page, first, again);
  await expect(sync(page)).toHaveAttribute('data-save-state', 'saved');
  await source(page).press('Control+s');
  await printed(page, again);
  await expect(notice).toHaveCount(0);
  expect((await probe(page)).requests.map(({ marker }) => marker)).toEqual([first, again]);

  await page.reload();
  await expect(source(page)).toContainText(again);
  await expect(sync(page)).toHaveAttribute('data-save-state', 'saved');
  await source(page).press('Control+s');
  await printed(page, again);
  await expect(notice).toHaveCount(0);
  expect((await probe(page)).keys).toEqual([
    { key: 's', ctrl: true, meta: false, repeat: false, prevented: true, trusted: true },
  ]);
  expect(traffic).toEqual({ blocked: [], writes: [] });
  await record(info, 'physical-save-key', {
    trustedAndPrevented: true, initialCompileCompletedWithTransactionOpen: true,
    tipAfterActualCommit: true, tipOnceThroughReload: true, storedSourceReloaded: again, httpWrites: 0,
  });
});

test('coalesces repeated Command+Enter into one compile of the source present at drain', async ({ page, context, baseURL }, info) => {
  const original = 'QueueInitialPaper';
  const running = 'QueueActivePaper';
  const requested = 'QueueIntermediatePaper';
  const latest = 'QueueLatestPaper';
  const traffic = await localTraffic(context, baseURL);
  await observe(page, [original, running, requested, latest], { mac: true });
  await open(page, baseURL, original, 'compile-latest-queue');
  expect(await page.evaluate(() => navigator.userAgentData?.platform || navigator.platform)).toMatch(/^mac/iu);
  await page.evaluate(markers => { window.e7Controls.hold.push(...markers); }, [running, latest]);
  await changeBody(page, original, running);
  await source(page).press('Meta+Enter');
  await nativeReply(page, running);
  await expect(button(page, 'Stop')).toHaveCount(1);
  const stripHeight = await checkStrip(page);

  await changeBody(page, running, requested);
  await source(page).press('Meta+Enter');
  await expect(queued(page)).toHaveText('Latest edits queued');
  await page.keyboard.down('Meta');
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await page.keyboard.up('Meta');
  await expect(queued(page)).toHaveCount(1);
  await changeBody(page, requested, latest);
  expect((await probe(page)).requests.map(({ marker }) => marker)).toEqual([running]);

  const replay = await page.evaluate(marker => window.e7Controls.release(marker), running);
  expect(replay).toMatchObject({ marker: running, workerTerminated: false, trusted: true });
  await nativeReply(page, latest);
  const sourceStop = button(progress(page), 'Stop');
  await sourceStop.focus();
  await expect(sourceStop).toBeFocused();
  await page.evaluate(marker => window.e7Controls.release(marker), latest);
  await printed(page, latest);
  await expect(button(page, 'Compile')).toBeFocused();
  await expect(queued(page)).toHaveCount(0);
  await expect(progress(page)).toHaveCount(0);
  const result = await probe(page);
  expect(result.requests.map(({ marker }) => marker)).toEqual([running, latest]);
  expect(result.keys).toHaveLength(4);
  expect(result.keys.every(key => key.trusted && key.meta && key.prevented && key.key === 'enter')).toBe(true);
  expect(result.keys.filter(key => key.repeat)).toHaveLength(1);
  expect(traffic).toEqual({ blocked: [], writes: [] });
  await record(info, 'native-one-slot-queue', {
    requests: result.requests, phases: result.phases, keys: result.keys, stripHeight,
    finalSourceChangedAfterLastKey: true, sameBrowserWorkerReplyReleased: true, sourceStopFocusReturnedOnCompletion: true,
  });
});

test('stops the native worker and its queued draft, keeps the prior PDF, and auto compiles only after a new edit', async ({ page, context, baseURL }, info) => {
  const initial = 'StoppedFixtureOriginal';
  const running = 'StoppedFixtureActive';
  const retired = 'StoppedFixtureQueued';
  const traffic = await localTraffic(context, baseURL);
  await observe(page, [initial, running, retired]);
  await open(page, baseURL, initial, 'compile-stopped-queue');
  await button(page, 'Compile').click();
  await printed(page, initial);
  const originalPdf = await downloadPdf(page, 'Download PDF');
  await page.evaluate(marker => { window.e7Controls.hold.push(marker); }, running);

  await page.clock.install({ time: new Date('2026-12-06T23:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-06T23:00:02Z'));
  try {
    await auto(page).press('Space');
    await expect(auto(page)).toHaveAttribute('aria-pressed', 'true');
    await changeBody(page, initial, running);
    await source(page).press('Control+Enter');
    const held = await nativeReply(page, running);
    await changeBody(page, running, retired);
    await source(page).press('Control+Enter');
    await expect(queued(page)).toHaveText('Latest edits queued');
    await button(page, 'Stop').press('Enter');
    await expect(stopped(page)).toHaveText('Compilation stopped. The last successful PDF is available.');
    await expect(queued(page)).toHaveCount(0);
    await expect(progress(page)).toHaveCount(0);
    await expect(button(page, 'Stop')).toHaveCount(0);
    expect((await probe(page)).terminations).toContain(held.workerNumber);

    const late = await page.evaluate(marker => window.e7Controls.release(marker), running);
    expect(late).toMatchObject({ marker: running, workerTerminated: true, trusted: true, success: true });
    await page.clock.runFor(2400);
    await expect(stopped(page)).toBeVisible();
    await expect(paper(page)).toContainText(initial);
    expect(await downloadPdf(page, 'Download last successful PDF')).toEqual(originalPdf);
    expect((await probe(page)).requests.map(({ marker }) => marker)).toEqual([initial, running]);
    await expect(auto(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(source(page)).toContainText(retired);

    await changeBody(page, retired, running);
    await page.clock.runFor(1250);
    await expect.poll(async () => (await probe(page)).requests.map(({ marker }) => marker)).toEqual([initial, running, running]);
    await page.clock.resume();
    await printed(page, running);
    await expect(stopped(page)).toHaveCount(0);
    const current = await downloadPdf(page, 'Download PDF');
    expect(current).not.toEqual(originalPdf);
    const result = await probe(page);
    expect(result.requests.map(({ marker }) => marker)).toEqual([initial, running, running]);
    expect(result.requests.at(-1).workerNumber).not.toBe(held.workerNumber);
    expect(result.replies.at(-1)).toMatchObject({ marker: running, success: true, trusted: true });
    expect(traffic).toEqual({ blocked: [], writes: [] });
    await record(info, 'native-stop-and-auto', {
      priorPdfSha256: digest(originalPdf), nextPdfSha256: digest(current), late,
      requests: result.requests, sameDraftSuppressedForMs: 2400, autoStayedOn: true, freshEditReturnedToInterruptedSource: true,
    });
  } finally {
    await page.clock.resume();
  }
});

test('shows the real native pass and one localized Stop action in a narrow Arabic workbench', async ({ page, context, baseURL }, info) => {
  const marker = 'ArabicNativePassMarker';
  const traffic = await localTraffic(context, baseURL);
  await observe(page, [marker]);
  await page.setViewportSize({ width: 390, height: 780 });
  await open(page, baseURL, marker, 'compile-arabic-pass', { language: 'ar', chooser: 'اختر مشروع LaTeX' });
  await page.evaluate(value => { window.e7Controls.hold.push(value); }, marker);
  await source(page).press('Control+Enter');
  await nativeReply(page, marker);
  const stop = button(page, 'إيقاف');
  await expect(stop).toHaveCount(1);
  await expect(stop).toBeInViewport();
  const sourceTab = button(page.locator('.latex-mobile-tabs'), 'المصدر');
  if (await sourceTab.getAttribute('aria-pressed') === 'false') await sourceTab.click();
  await expect(stop).toHaveCount(1);
  await expect(stop).toBeInViewport();
  const stripHeight = await checkStrip(page);
  const nativePhases = (await probe(page)).phases.map(({ detail }) => detail);
  const rerun = nativePhases.map(detail => /^Rerun (\d+)\//u.exec(detail)).filter(Boolean).at(-1);
  expect(rerun).toBeTruthy();
  const pass = new Intl.NumberFormat('ar').format(Number(rerun[1]) + 1);
  await expect(progress(page).locator('.loader-message')).toContainText('جارٍ التجميع…');
  await expect(progress(page).locator('.loader-message')).toContainText('الجولة');
  await expect(progress(page).locator('.loader-message')).toContainText(pass);
  expect(await progress(page).getByRole('progressbar').getAttribute('value')).toBeNull();
  const geometry = await progress(page).evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return { direction: getComputedStyle(element).direction, width: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth, left: bounds.left, right: bounds.right };
  });
  expect(geometry).toMatchObject({ direction: 'rtl', width: 390, viewport: 390 });
  expect(geometry.left).toBeGreaterThanOrEqual(-1);
  expect(geometry.right).toBeLessThanOrEqual(geometry.viewport + 1);
  await page.screenshot({ path: info.outputPath('arabic-native-compile-progress.png') });

  await stop.press('Enter');
  await expect(stopped(page)).toHaveText('توقّف التجميع');
  await expect(button(page, 'تجميع')).toBeFocused();
  await expect(progress(page)).toHaveCount(0);
  const replay = await page.evaluate(value => window.e7Controls.release(value), marker);
  expect(replay).toMatchObject({ workerTerminated: true, trusted: true });
  await expect(paper(page)).toHaveCount(0);
  expect(traffic).toEqual({ blocked: [], writes: [] });
  await record(info, 'arabic-native-compile-progress', {
    nativePhases, pass, geometry, stripHeight, onlyOneStop: true, stopFocusReturned: true,
  });
});
