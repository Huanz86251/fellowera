import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { exportProject } from '../../src/latex/archive.js';
import { openWithExample } from './start-project.mjs';

test.use({ serviceWorkers: 'block', timezoneId: 'UTC' });

const source = page => page.locator('.latex-source .cm-content');
const footer = page => page.locator('.latex-editor-footer [data-source-status]');
const item = (page, name) => footer(page).locator('[data-status-item="' + name + '"]');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const order = ['position', 'count', 'sync', 'engine', 'diagnostics', 'auto'];
const part = 'chapters/part.tex';

const bilingual = {
  'main.tex': ['\\documentclass{article}', '\\title{Preamble words belong outside the count}',
    '\\begin{document}', 'Rain falls. 速度', '$x_{formula}=21$',
    '% Comments add no words. コメント', '\\input{chapters/part}', '\\input{chapters/part}',
    '\\end{document}', 'Postamble words stay outside.', ''].join('\n'),
  [part]: 'Wind blows. 温度\n% This line is a comment.\n\\begin{figure}[htbp]\\caption[Weather]{Daily \\emph{rainfall} totals 気温}\\end{figure}\n',
  'unused.tex': 'Many unrelated manuscript words must stay outside the model.\n',
  'ledger.csv': 'label,value\nForeign data,42\n',
  'reference.bib': '@book{other,title={Long bibliography title}}\n',
};
const compileFiles = {
  'main.tex': ['\\documentclass{article}', '\\begin{document}', 'NativeFirstBuild.',
    '\\input{chapters/part}', '\\end{document}', ''].join('\n'),
  [part]: ['This remains a warning \\ref{missing-e6-reference}.', ''].join('\n'),
};

async function open(page, baseURL, files, name, { language = 'en', chooser = 'Choose LaTeX project' } = {}) {
  if (page.url() === 'about:blank') await page.goto(new URL('latex/?lang=' + language, baseURL).href);
  const archive = await exportProject({ files, main: 'main.tex', engine: 'pdflatex' });
  await page.getByLabel(chooser, { exact: true }).setInputFiles({
    name: name + '.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
  });
  await expect(source(page)).toHaveAttribute('aria-label', 'main.tex');
  if (language === 'en') await expect(button(page, 'Open project list')).toContainText(name);
  await expect(footer(page)).toBeVisible();
  await source(page).press('ArrowRight');
}

async function readoutOrder(page) {
  await expect(footer(page).locator('[data-status-item]')).toHaveCount(order.length);
  expect(await footer(page).locator('[data-status-item]').evaluateAll(elements =>
    elements.map(element => [element.getAttribute('data-status-item'), element.tagName]))).toEqual(order.map(name => [name, 'BUTTON']));
}

async function closeStatusDialog(page) {
  const dialog = page.locator('dialog[open]');
  const focusedHint = dialog.locator('[data-action-tooltip-active="true"]:focus');
  if (await focusedHint.count()) {
    await page.keyboard.press('Escape');
    await expect(focusedHint).toHaveCount(0);
    await expect(dialog).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

async function expectSingleRow(page) {
  const bounds = await footer(page).evaluate(group => {
    const buttons = [...group.querySelectorAll('[data-status-item]')];
    const centers = buttons.map(button => button.offsetTop + button.offsetHeight / 2);
    return {
      height: group.offsetHeight,
      spread: Math.max(...centers) - Math.min(...centers),
      clipped: [group, ...buttons].some(item => !item.offsetWidth || item.scrollWidth > item.clientWidth + 1),
    };
  });
  expect(bounds.height).toBeLessThanOrEqual(36);
  expect(bounds.clipped).toBe(false);
  expect(bounds.spread).toBeLessThanOrEqual(1);
}

async function position(page, go, result, { checkReadout = true } = {}) {
  const navigate = item(page, 'position');
  if (!await navigate.isEnabled()) await source(page).press('ArrowRight');
  await navigate.press('Enter');
  const field = page.locator('.cm-goto-line input[type="text"]');
  await expect(field).toBeFocused();
  await field.fill(go);
  await field.press('Enter');
  await expect(field).toBeHidden();
  await expect(source(page)).toBeFocused();
  if (checkReadout) await expect(item(page, 'position')).toContainText(result);
}

async function showFile(page, path) {
  const file = page.locator('.latex-file-row[title="' + path + '"]');
  if (path === part && !await file.isVisible()) {
    await page.locator('[data-tree-path="chapters"] > .latex-tree-row-bar > [data-tree-select]').click();
  }
  await file.click();
  await expect(source(page)).toHaveAttribute('aria-label', path);
}

async function readCount(page, words, characters) {
  const count = item(page, 'count');
  await expect(count).toContainText(new RegExp('\\b' + words + '\\s+words\\b', 'u'));
  await expect(count).toContainText(new RegExp('\\b' + characters + '\\s+CJK characters\\b', 'u'));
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

async function observeCountWorker(page) {
  await page.addInitScript(() => {
    const pending = [];
    const countWorkers = new WeakSet();
    const probe = {
      starts: [],
      receipts: 0,
      sourceWrites: 0,
      hold: false,
      release() {
        this.hold = false;
        for (const [worker, data] of pending.splice(0)) worker.dispatchEvent(new MessageEvent('message', { data }));
      },
    };
    window.e6Witness = probe;
    for (const method of ['add', 'put', 'delete', 'clear']) {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function (...args) {
        if (this.name === 'updates' && this.transaction.db.name.startsWith('strata-latex/')) probe.sourceWrites++;
        return original.apply(this, args);
      };
    }
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options);
        if (!/manuscript-count[.-]/u.test(String(url))) return;
        countWorkers.add(this);
        this.addEventListener('message', event => {
          if (!event.isTrusted || !event.data?.value?.count) return;
          probe.receipts++;
          if (probe.hold) {
            event.stopImmediatePropagation();
            pending.push([this, event.data]);
          }
        }, { capture: true });
      }

      postMessage(message, ...rest) {
        if (countWorkers.has(this) && message?.action === 'count') probe.starts.push(Date.now());
        return super.postMessage(message, ...rest);
      }
    };
  });
}

const probeState = page => page.evaluate(() => {
  const { starts, receipts, sourceWrites } = window.e6Witness;
  return { starts, receipts, sourceWrites };
});

async function record(info, filename, content) {
  await writeFile(info.outputPath(filename + '.json'), JSON.stringify(content, null, 2) + '\n');
}

test('keeps the next keyboard target when leaving save details before the next frame', async ({ page, context, baseURL }) => {
  const traffic = await localTraffic(context, baseURL);
  await open(page, baseURL, bilingual, 'status-keyboard');
  await item(page, 'sync').press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Local save details', exact: true });
  await expect(dialog).toBeVisible();

  // Move focus as soon as the dialog closes, before any deferred restoration.
  const navigate = item(page, 'position');
  await navigate.evaluate(next => {
    const observer = new MutationObserver(() => {
      if (document.querySelector('dialog[open]')) return;
      observer.disconnect();
      next.focus();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await button(dialog, 'Done').click();
  await expect(dialog).toBeHidden();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(navigate).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.cm-goto-line input[type="text"]')).toBeFocused();
  expect(traffic).toEqual({ blocked: [], writes: [] });
});

test('counts decomposed accents and multilingual words in the manuscript footer', async ({ page, context, baseURL }) => {
  const traffic = await localTraffic(context, baseURL);
  const files = {
    'main.tex': ['\\documentclass{article}', '\\begin{document}', 'Field study: micro\u00adscope می\u200cروم nai\u0308ve e\u0301le\u0300ve',
      '\\input{chapters/part}', '\\end{document}'].join('\n'),
    [part]: 'हिन्दी عَرَبِيّ שָׁלוֹם カレー。' + '한글'.normalize('NFD'),
  };
  await open(page, baseURL, files, 'status-words');
  await readCount(page, 9, 5);
  expect(traffic).toEqual({ blocked: [], writes: [] });
});

test('opens the six ordered source controls and publishes body counts only after a full quiet second', async ({ page, context, baseURL }, info) => {
  const traffic = await localTraffic(context, baseURL);
  await observeCountWorker(page);
  await open(page, baseURL, bilingual, 'status-bilingual');
  await readCount(page, 4, 4);
  await readoutOrder(page);
  const selection = item(page, 'position');
  await selection.focus();
  for (const [index, name] of order.entries()) {
    await expect(item(page, name)).toBeFocused();
    if (index < order.length - 1) await page.keyboard.press('Tab');
  }

  await position(page, '4:4', 'Ln 4, Col 5');
  const counts = item(page, 'count');
  await counts.press('Enter');
  const manuscript = page.getByRole('dialog', { name: 'Check manuscript', exact: true });
  await expect(manuscript).toBeVisible();
  await expect(manuscript.locator('.latex-manuscript-counts strong')).toHaveText(['4', '4', '1']);
  await closeStatusDialog(page);
  await expect(counts).toBeFocused();

  const sync = item(page, 'sync');
  await expect(sync).toContainText(/Local.*Saved/u);
  await sync.press('Enter');
  const local = page.getByRole('dialog', { name: 'Local save details', exact: true });
  await expect(local).toBeVisible();
  await expect(button(local, 'Local versions')).toBeVisible();
  await closeStatusDialog(page);
  await expect(sync).toBeFocused();

  await position(page, '4', 'Ln 4, Col 1');
  await source(page).press('End');
  const baseline = await probeState(page);
  expect(baseline.starts.length).toBeGreaterThan(0);
  expect(baseline.receipts).toBeGreaterThan(0);
  await page.clock.install({ time: new Date('2026-12-06T20:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-06T20:00:02Z'));
  await page.evaluate(() => { window.e6Witness.hold = true; });
  try {
    await page.keyboard.insertText(' extra');
    await expect(source(page)).toContainText('Rain falls. 速度 extra');
    await page.clock.runFor(600);
    await page.keyboard.insertText(' study 文字');
    await expect(source(page)).toContainText('Rain falls. 速度 extra study 文字');
    await expect(sync).toContainText(/Local.*Saved/u);
    const finalInput = await page.evaluate(() => Date.now());
    await page.clock.runFor(999);
    await readCount(page, 4, 4);
    expect((await probeState(page)).starts).toEqual(baseline.starts);
    await page.clock.runFor(1);
    await expect.poll(async () => (await probeState(page)).starts.slice(baseline.starts.length)).toEqual([finalInput + 1000]);
    await expect.poll(async () => (await probeState(page)).receipts).toBe(baseline.receipts + 1);
    await readCount(page, 4, 4);
    const saved = await probeState(page);
    expect(saved.sourceWrites).toBeGreaterThan(baseline.sourceWrites);
    await page.evaluate(() => window.e6Witness.release());
    await readCount(page, 6, 6);
    await page.clock.runFor(1100);
    expect(await probeState(page)).toEqual(saved);
    await expect(source(page)).toBeFocused();
    expect(traffic).toEqual({ blocked: [], writes: [] });
    await record(info, 'debounced-body-count', {
      order, before: { words: 4, characters: 4, formulas: 1 }, after: { words: 6, characters: 6 },
      quietMs: saved.starts.at(-1) - finalInput, retainedPreviousWhileWorkerReplyHeld: true,
      editsRecordedInDraft: saved.sourceWrites - baseline.sourceWrites, countOnlyDraftWrites: 0, httpWrites: 0,
    });
  } finally {
    await page.evaluate(() => window.e6Witness.release());
    await page.clock.resume();
  }
});

async function pdf(page, name) {
  const control = button(page.locator('.latex-preview-actions'), name);
  await expect(control).toBeEnabled({ timeout: 70_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), control.click()]);
  return readFile(await download.path());
}

test('distinguishes sample, current and stale timing and keeps auto compile and E4 actions working', async ({ page, context, baseURL }, info) => {
  const traffic = await localTraffic(context, baseURL);
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const previous = page.locator('.latex-preview-pending');
  const staleDownload = page.locator('.latex-preview-download[data-previous-pdf]');
  await expect(page.locator('.latex-preview-footer [role="status"]')).toHaveText('Sample preview');
  await expect(previous).toHaveCount(0);
  await expect(staleDownload).toHaveCount(0);
  await expect(footer(page).locator('[data-compile-duration]')).toHaveCount(0);

  await open(page, baseURL, compileFiles, 'status-native-build');
  const engine = item(page, 'engine');
  const auto = item(page, 'auto');
  const logs = item(page, 'diagnostics');
  await expect(engine).toContainText('pdfLaTeX');
  await expect(auto).toHaveAccessibleName('Auto compile off');
  await expect(auto).toHaveAttribute('aria-pressed', 'false');
  await expect(logs).toHaveAccessibleName('Logs');
  await button(page, 'Compile').click();
  const initial = await pdf(page, 'Download PDF');
  await expect(footer(page).locator('[data-compile-duration]')).toHaveCount(1);
  const first = (await engine.innerText()).trim();
  expect(first).toMatch(/pdfLaTeX.*\d+(?:\.\d+)?\s*s/u);

  const settings = page.getByRole('dialog', { name: 'Compiler settings', exact: true });
  await engine.press('Enter');
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('combobox', { name: 'Engine', exact: true })).toHaveValue('pdflatex');
  const checkbox = settings.getByRole('checkbox', { name: 'Compile automatically after editing', exact: true });
  await expect(checkbox).not.toBeChecked();
  await closeStatusDialog(page);
  await expect(engine).toBeFocused();

  await auto.press('Space');
  await expect(auto).toHaveAccessibleName('Auto compile on');
  await expect(auto).toHaveAttribute('aria-pressed', 'true');
  await engine.press('Enter');
  await expect(checkbox).toBeChecked();
  await button(settings, 'Done').click();
  await expect(engine).toBeFocused();

  await position(page, '3', 'Ln 3, Col 1');
  await source(page).press('End');
  await page.keyboard.insertText(' AutomaticE6Marker.');
  await expect(footer(page).locator('[data-compile-duration]')).toHaveCount(0);
  const printed = page.locator('.latex-stage .latex-paper[data-active="true"] .textLayer');
  await expect(printed).toContainText('AutomaticE6Marker', { timeout: 70_000 });
  await expect(footer(page).locator('[data-compile-duration]')).toHaveCount(1);
  const automatic = await pdf(page, 'Download PDF');
  expect(automatic).not.toEqual(initial);

  await auto.press('Space');
  await expect(auto).toHaveAttribute('aria-pressed', 'false');
  await position(page, '3', 'Ln 3, Col 1');
  await source(page).press('End');
  const stage = page.locator('.latex-stage');
  const current = await stage.boundingBox();
  await page.keyboard.insertText(' \\eSixIntentionalFailure');
  await expect(previous).toContainText('Last successful PDF');
  await expect(previous.locator('time')).toBeVisible();
  await expect(staleDownload).toHaveAccessibleName('Download last successful PDF');
  expect(await stage.boundingBox()).toEqual(current);
  await source(page).press('Control+z');
  await expect(previous).toHaveCount(0);
  await expect(staleDownload).toHaveCount(0);
  expect(await stage.boundingBox()).toEqual(current);
  await source(page).press('Control+Shift+KeyZ');
  await expect(source(page)).toContainText('eSixIntentionalFailure');
  await expect(previous).toBeVisible();
  await expect(footer(page).locator('[data-compile-duration]')).toHaveCount(0);
  expect(await pdf(page, 'Download last successful PDF')).toEqual(automatic);
  await button(page, 'Compile').click();
  const diagnostics = page.getByRole('region', { name: 'Compile diagnostics', exact: true });
  await expect(button(diagnostics, 'main.tex:3')).toBeVisible({ timeout: 70_000 });
  await expect(previous).toHaveCount(0);
  await expect(page.locator('.latex-preview-stale')).toContainText('Last successful PDF');
  await expect(logs).toContainText(/Errors.*1.*Warnings/u);
  await expect(footer(page).locator('[data-compile-duration]')).toHaveCount(0);
  await button(diagnostics, 'Raw log').click();
  await page.setViewportSize({ width: 960, height: 768 });
  await expectSingleRow(page);
  await expect(logs).toHaveAttribute('data-error-count', '1');
  await expect(logs.locator('.latex-status-compact-label')).toBeVisible();
  await footer(page).screenshot({ path: info.outputPath('narrow-error.png') });
  await logs.hover();
  await expect(page.getByRole('tooltip')).toContainText(/Errors.*1.*Warnings/u);
  await logs.press('Enter');
  const selected = diagnostics.locator('.latex-issue[data-diagnostic-selected="true"]');
  await expect(selected).toContainText('main.tex:3');
  await expect(selected).toBeFocused();
  expect(await pdf(page, 'Download last successful PDF')).toEqual(automatic);
  expect(traffic).toEqual({ blocked: [], writes: [] });
  await record(info, 'native-duration-and-diagnostics', {
    first, sampleWithoutDuration: true, nativeAutoCompile: true,
    staleAndFailedWithoutDuration: true, retainedExactPdf: true, firstErrorFocused: 'main.tex:3',
  });
});

test('reports actual relay sync and counts a peer edit to an included file without moving the active caret', async ({ page, context, browser, baseURL }, info) => {
  const traffic = await localTraffic(context, baseURL);
  await open(page, baseURL, bilingual, 'status-real-room');
  const sync = item(page, 'sync');
  await expect(sync).toContainText(/Local.*Saved/u);
  await readCount(page, 4, 4);
  const relay = 'ws://127.0.0.1:' + (process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192');
  const connection = page.waitForEvent('websocket', socket => new URL(socket.url()).origin === relay);
  await button(page, 'Share').click();
  await page.getByLabel('Relay address').fill(relay);
  await page.getByLabel('Display name').fill('Status author');
  await button(page, 'Connect').click();
  const invite = page.getByLabel('Invite link (grants edit access)');
  await expect(invite).toBeVisible();
  const link = await invite.inputValue();
  await connection;
  await closeStatusDialog(page);
  await expect(sync).toContainText('Room synced');
  await sync.press('Enter');
  await expect(invite).toBeVisible();
  await closeStatusDialog(page);
  await position(page, '4:4', 'Ln 4, Col 5');

  const peerContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
  try {
    const peerTraffic = await localTraffic(peerContext, baseURL);
    const peer = await peerContext.newPage();
    await observeCountWorker(peer);
    await peer.goto(link);
    await peer.getByLabel('Display name').fill('Status collaborator');
    await button(peer, 'Join project').click();
    await expect(source(peer)).toHaveAttribute('aria-label', 'main.tex');
    await expect(item(peer, 'sync')).toContainText('Room synced');
    await showFile(peer, part);
    await position(peer, '1', 'Ln 1, Col 1');
    await source(peer).press('End');
    await peer.keyboard.insertText(' three extra words');
    await readCount(peer, 7, 4);
    await readCount(page, 7, 4);
    await expect(source(page)).toHaveAttribute('aria-label', 'main.tex');
    await expect(item(page, 'position')).toContainText('Ln 4, Col 5');

    await showFile(peer, 'ledger.csv');
    const starts = (await probeState(peer)).starts;
    expect(starts.length).toBeGreaterThan(0);
    await peer.clock.install({ time: new Date('2026-12-06T21:00:00Z') });
    await peer.clock.pauseAt(new Date('2026-12-06T21:00:02Z'));
    await source(peer).press('Control+End');
    await peer.keyboard.insertText('Unrelated file prose,53');
    await expect(source(peer)).toContainText('Unrelated file prose,53');
    await peer.clock.runFor(1100);
    expect((await probeState(peer)).starts).toEqual(starts);
    await peer.clock.resume();
    await readCount(peer, 7, 4);
    await readCount(page, 7, 4);
    await expect(item(page, 'position')).toContainText('Ln 4, Col 5');
    await expect(sync).toContainText('Room synced');
    expect(traffic).toEqual({ blocked: [], writes: [] });
    expect(peerTraffic).toEqual({ blocked: [], writes: [] });
    await record(info, 'real-room-status', {
      localThenSynced: true, peerIncludedWords: 7, cjkCharacters: 4,
      unrelatedCsvExcluded: true, unchangedActiveSource: 'main.tex', unchangedCaret: 'Ln 4, Col 5',
    });
  } finally {
    await peerContext.close();
  }
});

test('fits translated desktop status controls on one row and keeps compact values available', async ({ page, context, baseURL }) => {
  const traffic = await localTraffic(context, baseURL);
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page, baseURL, bilingual, 'status-desktop', { language: 'de', chooser: 'LaTeX-Projekt auswählen' });
  const count = item(page, 'count');
  await expect(count).toHaveAccessibleName(/4 Wörter.*4 CJK-Zeichen/u);
  await expect(item(page, 'sync')).toHaveAttribute('data-save-state', 'saved');
  for (const zoom of ['100', '125']) {
    await page.locator('.latex-source-zoom select:visible').first().selectOption(zoom);
    for (const width of [1280, 1024, 960]) {
      await page.setViewportSize({ width, height: 768 });
      await expectSingleRow(page);
    }
  }
  await expect(count.locator('.latex-status-compact-label')).toBeVisible();
  await count.hover();
  await expect(page.getByRole('tooltip')).toContainText(/4 Wörter.*4 CJK-Zeichen/u);
  await count.click();
  await expect(page.locator('dialog[open]')).toBeVisible();
  await closeStatusDialog(page);
  await expect(count).toBeFocused();
  expect(traffic).toEqual({ blocked: [], writes: [] });
});

test('keeps ordered Arabic status controls and localized numbers within a 390 CSS-pixel viewport', async ({ page, context, baseURL }, info) => {
  const traffic = await localTraffic(context, baseURL);
  await page.setViewportSize({ width: 390, height: 780 });
  await open(page, baseURL, bilingual, 'status-arabic', { language: 'ar', chooser: 'اختر مشروع LaTeX' });
  await readoutOrder(page);
  const counts = item(page, 'count');
  const numeral = new Intl.NumberFormat('ar').format(4);
  await expect(counts).toContainText(numeral);
  await expect(counts).toContainText(/\p{Script=Arabic}/u);
  await expect(counts).not.toContainText('CJK characters');
  await position(page, '4', '', { checkReadout: false });
  await expect(item(page, 'position')).toContainText(numeral);
  const geometry = await footer(page).evaluate(element => {
    const doc = document.documentElement;
    const rectangle = node => {
      const box = node.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
    };
    return {
      direction: getComputedStyle(element).direction,
      sourceDirection: getComputedStyle(document.querySelector('.latex-source .cm-content')).direction,
      viewport: doc.clientWidth, width: doc.scrollWidth, deviceWidth: window.innerWidth, footer: rectangle(element),
      controls: [...element.querySelectorAll('[data-status-item]')].map(node => ({
        item: node.dataset.statusItem, ...rectangle(node),
      })),
    };
  });
  expect(geometry).toMatchObject({ direction: 'rtl', sourceDirection: 'ltr', deviceWidth: 390 });
  expect(geometry.width).toBeLessThanOrEqual(geometry.viewport + 1);
  for (const control of geometry.controls) {
    expect(control.left).toBeGreaterThanOrEqual(-1);
    expect(control.right).toBeLessThanOrEqual(geometry.viewport + 1);
  }
  await expect(footer(page)).toBeInViewport();
  expect(traffic).toEqual({ blocked: [], writes: [] });
  await record(info, 'arabic-source-status', { ...geometry, wordAndLineNumeral: numeral });
  await page.screenshot({ path: info.outputPath('arabic-source-status.png') });
});

test('keeps the previous count through composition and counts its committed offline edit', async ({ page, context, baseURL }, info) => {
  const traffic = await localTraffic(context, baseURL);
  await observeCountWorker(page);
  await open(page, baseURL, bilingual, 'status-offline-composition');
  await readCount(page, 4, 4);
  await position(page, '4', 'Ln 4, Col 1');
  await source(page).press('End');
  const baseline = await probeState(page);
  expect(baseline.receipts).toBeGreaterThan(0);

  await source(page).evaluate(element => {
    window.e6CompositionEvents = [];
    for (const type of ['compositionstart', 'compositionupdate', 'compositionend']) {
      element.addEventListener(type, event => window.e6CompositionEvents.push({
        type, data: event.data, trusted: event.isTrusted,
      }));
    }
  });
  const compositionEvents = () => page.evaluate(() => window.e6CompositionEvents);
  const ime = await context.newCDPSession(page);
  await page.clock.install({ time: new Date('2026-12-06T22:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-06T22:00:02Z'));
  await context.setOffline(true);
  try {
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    await page.keyboard.insertText(' offline');
    await expect(source(page)).toContainText('Rain falls. 速度 offline');
    await page.clock.runFor(300);
    await ime.send('Input.imeSetComposition', { text: '文', selectionStart: 1, selectionEnd: 1 });
    await expect.poll(compositionEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'compositionstart', trusted: true }),
      { type: 'compositionupdate', data: '文', trusted: true },
    ]));
    await page.clock.runFor(1250);
    await readCount(page, 4, 4);
    expect((await probeState(page)).starts).toEqual(baseline.starts);

    await ime.send('Input.insertText', { text: '文字' });
    await expect.poll(compositionEvents).toContainEqual(expect.objectContaining({ type: 'compositionend', data: '文字' }));
    await expect(source(page).locator('.cm-line').filter({ hasText: 'Rain falls.' })).toHaveText('Rain falls. 速度 offline文字');
    await page.clock.runFor(999);
    await readCount(page, 4, 4);
    await page.clock.runFor(1);
    await readCount(page, 5, 6);
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    await expect(source(page)).toBeFocused();
    expect(traffic).toEqual({ blocked: [], writes: [] });
    const settled = await probeState(page);
    await record(info, 'offline-composition-count', {
      input: 'Chromium DevTools Protocol IME', events: await compositionEvents(),
      suspendedMs: 1250, previous: { words: 4, characters: 4 }, committed: { words: 5, characters: 6 },
      offlineCount: settled.receipts > baseline.receipts ? 'worker reply' : 'bounded local fallback',
    });
  } finally {
    await context.setOffline(false);
    await page.clock.resume();
    await ime.detach();
  }
});
