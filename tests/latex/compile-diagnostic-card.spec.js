import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import { exportProject } from '../../src/latex/archive.js';
import { png } from './source-image-fixtures.js';

test.use({ serviceWorkers: 'block' });

const alpha = 'chapters/alpha.tex';
const beta = 'chapters/beta.tex';
const firstCommand = String.raw`\pvalue`;
const otherCommand = String.raw`\unrecordedmarker`;
const diagnostic = 'Undefined control sequence.';
const workbenchSource = page => page.locator('.latex-source .cm-content');
const diagnosticCard = page => page.locator('.latex-compile-diagnostic-card:visible');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const selection = page => workbenchSource(page).evaluate(element => element.ownerDocument.getSelection().toString());

const chapters = {
  'main.tex': [String.raw`\documentclass{article}`, String.raw`\begin{document}`,
    String.raw`The report mentions \ref{sec:not-provided}.`, String.raw`\input{chapters/alpha}`,
    String.raw`\input{chapters/beta}`, String.raw`\end{document}`, ''].join('\n'),
  [alpha]: [String.raw`\subsection{Alpha}`, 'The first observations were recorded.',
    String.raw`Observed (\pvalue{0.01}) in alpha.`, 'The next observation uses the second measure.',
    String.raw`The \unrecordedmarker{A} appeared.`, ''].join('\n'),
  [beta]: [String.raw`\subsection{Beta}`, 'Separate observations were recorded later.',
    String.raw`Observed (\pvalue{0.02}) in beta.`, ''].join('\n'),
  'decoy/alpha.tex': 'This same-basename file did not take part in the compilation.\n',
};

async function open(page, baseURL, files, { language = 'en', choose = 'Choose LaTeX project' } = {}) {
  const url = new URL('latex/?lang=' + language, baseURL);
  const archive = await exportProject({ files, main: 'main.tex', engine: 'pdflatex' });
  await page.goto(url.href);
  await page.getByLabel(choose, { exact: true }).setInputFiles({
    name: 'compiler-card-study.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
  });
  await expect(workbenchSource(page)).toHaveAttribute('aria-label', 'main.tex');
  const skipTour = page.locator('.latex-editor-tour-skip');
  if (await skipTour.isVisible()) await skipTour.click();
}

test('a reachable workbench keeps the first PDF worker for a second offline compile even with an offline indicator', async ({ page, baseURL }) => {
  // An isolated network can serve this site while Chromium reports no Internet.
  // No HTTP cache or service worker should mask a second download.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.overrideNetworkState', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  const requests = [];
  page.on('request', request => {
    if (/\/pdf\.worker-[\w-]+\.js$/u.test(request.url())) requests.push(request.resourceType());
  });
  const files = { 'main.tex': ['\\documentclass{article}', '\\begin{document}', 'Tide samples.', '\\end{document}', ''].join('\n') };
  await open(page, baseURL, files);
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  const printed = page.locator('.latex-paper[data-rendered="true"] .textLayer').first();
  await button(page, 'Compile').click();
  await expect(printed).toContainText('Tide samples.', { timeout: 65000 });
  // Vite development workers can import relative modules. They need a network.
  if (!await page.locator('meta[name="strata-latex-offline-shell"]').count()) return;
  await page.context().setOffline(true);
  const source = workbenchSource(page);
  await source.press('Control+Home');
  await source.press('ArrowDown');
  await source.press('ArrowDown');
  await source.press('Home');
  await page.keyboard.insertText('Revised count. ');
  await expect(source).toContainText('Revised count.');
  await source.press('Control+Enter');
  await expect(printed).toContainText('Revised count.');
  expect(requests).toEqual(['fetch']);
});

test('offers a guarded spelling repair from the native command and package errors', async ({ page, baseURL }) => {
  const typo = ['\\documentclass{article}', '\\begin{document}', '\\sectoin{Introduction}',
    'A sample sentence.', '\\end{document}', ''].join('\n');
  const missing = ['\\documentclass{article}', '\\usepackage{amsmaht}', '\\begin{document}',
    'The package is loaded. $a=b$.', '\\end{document}', ''].join('\n');
  await open(page, baseURL, { 'main.tex': typo });
  const panel = page.getByRole('region', { name: 'Compile diagnostics', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Preview changes', exact: true });
  const source = workbenchSource(page);
  const printed = page.locator('.latex-preview .latex-paper[data-rendered=true] .textLayer');
  async function review(before, after, line) {
    const error = panel.locator('.latex-issue.error').first();
    await expect(button(error, 'main.tex:' + line)).toBeVisible({ timeout: 85_000 });
    await button(error, 'Preview changes ' + after).click();
    await expect(dialog.locator('del')).toHaveText(before);
    await expect(dialog.locator('ins')).toHaveText(after);
    await expect(source).toContainText(before);
  }

  await button(page, 'Compile').click();
  await review('\\sectoin', '\\section', 3);
  await button(dialog, 'Close').click();
  await expect(source).toContainText('\\sectoin{Introduction}');
  await review('\\sectoin', '\\section', 3);
  await button(dialog, 'Apply repair').click();
  await expect(printed).toContainText('Introduction');
  await expect(source).toContainText('\\section{Introduction}');

  await source.press('Control+a');
  await page.keyboard.insertText(missing);
  await button(page, 'Compile').click();
  const packageError = panel.locator('.latex-issue.error').first();
  await expect(button(packageError, 'main.tex:2')).toBeVisible({ timeout: 85_000 });
  await expect(button(packageError, 'main.tex:3')).toHaveCount(0);
  await expect(packageError.getByRole('link', { name: 'Look up package' })).toHaveAttribute('href', /#package=amsmath\.sty$/u);
  await review('amsmaht', 'amsmath', 2);
  await button(dialog, 'Apply repair').click();
  await expect(source).toContainText('\\usepackage{amsmath}');
  await expect(dialog).toBeHidden();
  await expect(printed).toContainText('The package is loaded.', { timeout: 70_000 });
});

test('repairs a missing image with the selected project path and compiles it into the PDF', async ({ page, baseURL }) => {
  const missing = 'images/expected.png';
  const actual = 'images/actual.png';
  const other = 'archive/images/actual.png';
  const manuscript = [String.raw`\documentclass{article}`, String.raw`\usepackage{graphicx}`,
    String.raw`\begin{document}`, String.raw`\section{Missing image check}`, 'The requested illustration should appear here.',
    String.raw`\includegraphics[width=0.35\linewidth]{${missing}}`, String.raw`\end{document}`, ''].join('\n');
  await open(page, baseURL, { 'main.tex': manuscript, [actual]: png(32, 21, 36), [other]: png(23, 17, 173) });

  await button(page, 'Compile').click();
  const panel = page.getByRole('region', { name: 'Compile diagnostics', exact: true });
  const error = panel.locator('.latex-issue.error').filter({ hasText: missing });
  await expect(error).toBeVisible({ timeout: 85_000 });
  await expect(error.getByLabel('Project image', { exact: true })).toHaveValue(actual);
  await button(panel, 'Close diagnostics').click();
  const source = workbenchSource(page);
  const lines = source.locator('.cm-line');
  await source.press('Control+Home');
  await source.press('F8');

  const card = diagnosticCard(page);
  await expect(card).toContainText(missing);
  await expect.poll(() => card.evaluate(el => {
    const pane = el.closest('.cm-editor').querySelector('.cm-scroller').getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const title = el.querySelector('strong');
    const { x, y, width, height } = title.getBoundingClientRect();
    return box.top >= pane.top && box.bottom <= pane.bottom &&
      title.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })).toBe(true);
  await source.press('Tab');
  const images = card.getByLabel('Project image', { exact: true });
  await expect(images).toBeFocused();
  await images.selectOption({ label: other });
  await expect(button(card, 'Preview changes ' + other)).toBeVisible();
  await images.selectOption({ label: actual });
  // Production preview only. Service workers are disabled for this suite.
  // An initial TeX failure means that no PDF has ever been opened in this tab.
  const built = await page.locator('meta[name="strata-latex-offline-shell"]').count();
  if (built) {
    await page.waitForFunction(() => performance.getEntriesByType('resource')
      .some(entry => /\/pdf\.worker-[\w-]+\.js$/u.test(entry.name) && entry.responseEnd > 0));
    await page.context().setOffline(true);
  }
  await button(card, 'Preview changes ' + actual).click();

  const dialog = page.getByRole('dialog', { name: 'Preview changes', exact: true });
  await expect(dialog.locator('del')).toHaveText(missing);
  await expect(dialog.locator('ins')).toHaveText(actual);
  await expect(lines).toHaveText(manuscript.split('\n'));
  await button(dialog, 'Apply repair').click();
  await expect(dialog).toBeHidden();
  await expect(lines).toHaveText(manuscript.replace(missing, actual).split('\n'));
  await expect(page.locator('.latex-preview-footer').getByRole('status')).toHaveText(/^Compiled\b/u, { timeout: 70_000 });

  await expect(page.locator('.latex-paper[data-rendered="true"] .textLayer').first()).toContainText('The requested illustration');
  if (built) expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  const downloadPdf = button(page.locator('.latex-preview-actions'), 'Download PDF');
  const [download] = await Promise.all([page.waitForEvent('download'), downloadPdf.click()]);
  const pdf = await PDFDocument.load(await readFile(await download.path()));
  const imagesInPdf = pdf.context.enumerateIndirectObjects().flatMap(([, value]) => {
    if (!(value instanceof PDFRawStream) || value.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.asString() !== '/Image') return [];
    return [[value.dict.lookup(PDFName.of('Width'), PDFNumber).asNumber(), value.dict.lookup(PDFName.of('Height'), PDFNumber).asNumber()]];
  });
  expect(imagesInPdf).toEqual([[32, 21]]);
});

async function collectNativeDiagnostics(page) {
  const panel = page.getByRole('region', { name: 'Compile diagnostics', exact: true });
  await button(page, 'Compile').click();
  await expect(button(panel, alpha + ':3')).toBeVisible({ timeout: 85_000 });
  await expect(button(panel, beta + ':3')).toBeVisible({ timeout: 85_000 });
  await expect(button(panel, 'Collect more errors')).toBeDisabled();
  await expect(button(panel, alpha + ':5')).toBeVisible();
  await expect(panel.locator('.latex-issue.warning').filter({ hasText: 'sec:not-provided' })).toBeVisible();
  return panel;
}

async function showFirstError(page, panel, counts) {
  await counts.press('Enter');
  const first = panel.locator('.latex-issue.error[data-diagnostic-selected="true"]');
  await expect(first).toContainText(alpha + ':3');
  await expect(first).toBeInViewport();
  await expect(first).toBeFocused();
  await expect(workbenchSource(page)).toHaveAttribute('aria-label', 'main.tex');
}

async function openIssueSource(page, panel, path, line) {
  await button(panel, path + ':' + line).click();
  await expect(workbenchSource(page)).toHaveAttribute('aria-label', path);
  await expect(workbenchSource(page)).toBeFocused();
}

function sourceMark(page, command) {
  return workbenchSource(page).locator('.cm-lintRange-error', { hasText: new RegExp('^\\\\' + command.slice(1) + '$', 'u') });
}

async function assertEnglishCard(page, path, line, command) {
  const card = diagnosticCard(page);
  await expect(card).toBeVisible();
  await expect(card).toContainText('Undefined command');
  await expect(card).toContainText('Check the command spelling and the packages in the preamble.');
  await expect(card).toContainText(path);
  await expect(card).toContainText('Line ' + line);
  await expect(card).toContainText('pdfLaTeX');
  await expect(card).toContainText(command);
  return card;
}

async function verifyRawTarget(panel, path, excerpt) {
  const log = panel.getByRole('region', { name: 'Original compile log', exact: true });
  await expect(log).toBeVisible();
  const mark = log.locator('mark[data-compile-log-line]');
  await expect(mark).toHaveCount(1);
  await expect(mark).toContainText(path + ':3: ' + diagnostic);
  await expect(mark).toBeInViewport();
  await expect(mark).toBeFocused();
  const target = await mark.evaluate(element => {
    const pre = element.closest('pre');
    const prefix = document.createRange();
    prefix.selectNodeContents(pre);
    prefix.setEndBefore(element);
    const from = prefix.toString().length;
    const text = element.textContent;
    return { from, to: from + text.length, text, line: Number(element.dataset.compileLogLine), transcript: pre.textContent };
  });
  const header = target.transcript.indexOf(path + ':3: ' + diagnostic);
  expect(header).toBeGreaterThan(0);
  expect(target.from).toBeLessThanOrEqual(header);
  expect(target.to).toBeGreaterThanOrEqual(header + (path + ':3: ' + diagnostic).length);
  expect(target.transcript.slice(target.from, target.to)).toBe(target.text);
  expect(target.transcript.slice(header, header + 260)).toContain(excerpt);
  expect(target.line).toBe(target.transcript.slice(0, target.from).split('\n').length);
  return target;
}

test('opens the package catalog from a real missing style diagnostic', async ({ page, baseURL }) => {
  const missing = 'fellowera-audit-unavailable.sty';
  await open(page, baseURL, { 'main.tex': [
    String.raw`\documentclass{article}`, String.raw`\usepackage{fellowera-audit-unavailable}`,
    String.raw`\begin{document}A regular manuscript.\end{document}`,
  ].join('\n') });
  await button(page, 'Compile').click();
  const panel = page.getByRole('region', { name: 'Compile diagnostics', exact: true });
  const link = panel.getByRole('link', { name: 'Look up package' });
  await expect(link).toBeVisible({ timeout: 85_000 });
  await expect(button(panel, 'main.tex:2').first()).toBeVisible();
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 375, height: 750 });
  const actions = panel.locator('.latex-diagnostic-tools .latex-link-button:visible');
  await expect(actions.first()).toBeVisible();
  expect(await actions.evaluateAll(links => Math.min(...links.map(link => link.getBoundingClientRect().height)))).toBeGreaterThanOrEqual(44);
  if (viewport) await page.setViewportSize(viewport);
  const [catalog] = await Promise.all([page.waitForEvent('popup'), link.click()]);
  await expect(catalog).toHaveURL(new URL('latex-package-compatibility.html#package=' + missing, baseURL).href);
  await expect(catalog.getByRole('searchbox')).toHaveValue(missing);
  await expect(page.locator('.cm-content')).toContainText('A regular manuscript.');
});

test('shows localized TeX syntax guidance and the verified environment opening', async ({ page, baseURL }) => {
  const lines = [
    String.raw`\documentclass{article}`, String.raw`\begin{document}`, String.raw`\begin{itemize}`,
    String.raw`\item A real item`, String.raw`\end{document}`,
  ];
  await open(page, baseURL, { 'main.tex': lines.join('\n') }, { language: 'zh', choose: '选择 LaTeX 项目' });
  await button(page, '编译').click();
  const panel = page.getByRole('region', { name: '编译诊断', exact: true });
  await expect(panel).toContainText('检查 \\begin 和 \\end 的名称与顺序', { timeout: 85_000 });
  await button(panel, 'main.tex:3').click();
  await expect(workbenchSource(page)).toBeFocused();
  await expect(page.locator('.latex-editor-footer')).toContainText('3');
});

test('previews a missing list terminator without replacing the document ending', async ({ page, baseURL }) => {
  const source = ['\\documentclass{article}', '\\begin{document}', '\\begin{itemize}',
    '\\item Only item', '\\end{document}'].join('\n');
  await open(page, baseURL, { 'main.tex': source }, { language: 'zh', choose: '选择 LaTeX 项目' });
  await button(page, '编译').click();
  const panel = page.getByRole('region', { name: '编译诊断', exact: true });
  await expect(panel).toContainText('环境的开始和结束不配对', { timeout: 85_000 });
  await expect(panel).toContainText('ended by \\end{document}');
  const preview = button(panel, '预览修改 \\end{itemize}');
  await preview.click();
  const dialog = page.getByRole('dialog', { name: '预览修改', exact: true });
  await expect(dialog.locator('ins')).toHaveText('\\end{itemize}');
  await expect(dialog.locator('.latex-source-change-after')).toContainText('\\end{document}');
  await button(dialog, '关闭').click();
  await expect(workbenchSource(page)).not.toContainText('\\end{itemize}');
  await preview.click();
  await button(dialog, '应用修复').click();
  await expect(page.locator('.latex-preview .latex-paper[data-rendered=true] .textLayer')).toContainText('Only item', { timeout: 70_000 });
  await expect(workbenchSource(page).locator('.cm-line')).toHaveText(source.replace('\\end{document}', '\\end{itemize}\n\\end{document}').split('\n'));
});

for (const action of ['apply', 'change the source', 'stop']) {
  test('preserves the compiler during diagnostics until the author chooses to ' + action, async ({ page, baseURL }) => {
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      window.nativeStarts = 0;
      window.Worker = class extends NativeWorker {
        constructor(url, options) {
          super(url, options);
          if (!/\/strata-compiler-v\d+\.js$/u.test(new URL(url, location.href).pathname)) return;
          window.nativeStarts++;
          this.addEventListener('message', event => {
            const reply = event.data;
            if (reply?.type !== 'compile-response' || !reply.diagnosticMode || window.releaseChecks) return;
            event.stopImmediatePropagation();
            window.releaseChecks = () => this.dispatchEvent(new MessageEvent('message', { data: reply }));
          });
        }
      };
    });
    const files = { 'main.tex': ['\\documentclass{article}', '\\begin{document}', '\\sectoin{Gauge}',
      'Twelve samples.', '\\end{document}', ''].join('\n') };
    await open(page, baseURL, files);
    const panel = page.getByRole('region', { name: 'Compile diagnostics', exact: true });
    await button(page, 'Compile').click();
    await page.waitForFunction(() => Boolean(window.releaseChecks), null, { timeout: 70000 });
    if (await page.locator('meta[name="strata-latex-offline-shell"]').count()) {
      await page.waitForFunction(() => performance.getEntriesByType('resource').some(entry =>
        /\/pdf\.worker-[\w-]+\.js$/u.test(entry.name) && entry.initiatorType === 'fetch' && entry.responseEnd > 0));
      await page.context().setOffline(true);
    }
    await button(panel, 'Preview changes \\section').click();
    const dialog = page.getByRole('dialog', { name: 'Preview changes', exact: true });
    await button(dialog, 'Apply repair').click();
    const source = workbenchSource(page);
    await expect(source).toContainText('\\section{Gauge}');
    const queued = page.locator('[data-compile-queued]:visible');
    await expect(queued).toBeVisible();
    if (action === 'stop') {
      await button(page, 'Stop').click();
      await expect(queued).toHaveCount(0);
      await expect(button(page, 'Compile')).toBeVisible();
      await expect(source).toContainText('\\section{Gauge}');
      return;
    }
    if (action === 'change the source') {
      await source.press('Control+Home');
      for (let i = 0; i < 3; i++) await source.press('ArrowDown');
      await source.press('Home');
      await page.keyboard.insertText('More data. ');
    }
    await page.evaluate(() => { window.releaseChecks(); });
    await expect(queued).toHaveCount(0);
    if (action === 'change the source') {
      await expect(button(page, 'Compile')).toBeVisible();
      await source.press('Control+Enter');
    }
    const printed = page.locator('.latex-paper[data-rendered="true"] .textLayer').first();
    await expect(printed).toContainText(action === 'apply' ? 'Twelve samples.' : 'More data.');
    expect(await page.evaluate(() => window.nativeStarts)).toBe(1);
  });
}

test('stops automatic diagnostics on demand, then can explicitly collect again', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.heldDiagnostics = 0;
    window.holdDiagnostics = true;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options);
        if (!/\/strata-compiler-v\d+\.js$/u.test(new URL(url, location.href).pathname)) return;
        this.addEventListener('message', (event) => {
          const reply = event.data;
          if (window.holdDiagnostics && reply?.type === 'compile-response' && reply.diagnosticMode) {
            window.heldDiagnostics++;
            event.stopImmediatePropagation();
          }
        });
      }
    };
  });

  await open(page, baseURL, chapters);
  const panel = page.getByRole('region', { name: 'Compile diagnostics', exact: true });
  const first = button(panel, alpha + ':3');
  const subsequent = button(panel, beta + ':3');
  await button(page, 'Compile').click();
  await expect(first).toBeVisible({ timeout: 85_000 });
  await expect.poll(() => page.evaluate(() => window.heldDiagnostics)).toBe(1);
  await expect(subsequent).toHaveCount(0);
  await button(panel, 'Stop').press('Enter');
  const collect = button(panel, 'Collect more errors');
  await expect(collect).toBeFocused();
  await expect(collect).toBeEnabled();
  await expect(first).toBeVisible();
  await expect(subsequent).toHaveCount(0);
  await page.evaluate(() => { window.holdDiagnostics = false; });
  await collect.press('Enter');
  await expect(subsequent).toBeVisible({ timeout: 85_000 });
  await expect(collect).toBeFocused();
  await expect(collect).toBeDisabled();
});

test('opens the first structured error and preserves distinct native log positions for identical diagnostics', async ({ page, baseURL }, evidence) => {
  await open(page, baseURL, chapters);
  const panel = await collectNativeDiagnostics(page);
  const counts = page.locator('.latex-editor-footer .latex-diagnostics-count');
  await expect(counts).toBeVisible();
  await expect(counts).toContainText(/Errors · 3.*Warnings · [1-9]/u);

  await button(panel, 'Close diagnostics').click();
  await expect(panel).toBeHidden();
  await showFirstError(page, panel, counts);
  const search = panel.getByRole('searchbox', { name: 'Search diagnostics', exact: true });
  await search.fill(otherCommand);
  await expect(panel.locator('.latex-issue')).toHaveCount(1);
  await expect(button(panel, alpha + ':5')).toBeVisible();
  await search.fill('does-not-occur-in-this-log');
  await expect(panel.locator('.latex-issue')).toHaveCount(0);
  await showFirstError(page, panel, counts);
  await expect(search).toHaveValue('');
  await button(panel, 'Raw log').click();
  await expect(panel.getByRole('region', { name: 'Original compile log', exact: true })).toBeVisible();
  await showFirstError(page, panel, counts);
  await expect(button(panel, 'Raw log')).toBeVisible();

  await openIssueSource(page, panel, alpha, 3);
  const alphaMark = sourceMark(page, firstCommand);
  await expect(alphaMark).toHaveText(firstCommand);
  const alphaGutter = page.locator('.latex-source .cm-gutter-lint .cm-lint-marker-error');
  await expect(alphaGutter).toHaveCount(2);
  await alphaGutter.first().hover();
  const alphaCard = await assertEnglishCard(page, alpha, 3, firstCommand);
  const alphaLogButton = button(alphaCard, 'View original compile log');
  await alphaLogButton.hover();
  await expect(alphaCard).toBeVisible();
  await alphaLogButton.click();
  const first = await verifyRawTarget(panel, alpha, '{0.01}) in alpha.');

  await button(panel, 'Show diagnostics').click();
  await openIssueSource(page, panel, beta, 3);
  await sourceMark(page, firstCommand).hover();
  const betaCard = await assertEnglishCard(page, beta, 3, firstCommand);
  await button(betaCard, 'View original compile log').press('Enter');
  const second = await verifyRawTarget(panel, beta, '{0.02}) in beta.');
  expect(second.from).toBeGreaterThan(first.to);
  expect(second.transcript).toBe(first.transcript);
  const [download] = await Promise.all([page.waitForEvent('download'), button(panel, 'Download compile log').click()]);
  expect(await readFile(await download.path())).toEqual(Buffer.from(first.transcript));
  await writeFile(evidence.outputPath('native-log-targets.json'), JSON.stringify({
    first: { file: alpha, line: first.line, from: first.from, to: first.to, content: first.text },
    second: { file: beta, line: second.line, from: second.from, to: second.to, content: second.text },
    downloadedExactTranscript: true,
  }, null, 2) + '\n');
});

test('navigates precise command ranges forward and backwards with the physical keys', async ({ page, baseURL }, evidence) => {
  await open(page, baseURL, chapters);
  const panel = await collectNativeDiagnostics(page);
  await openIssueSource(page, panel, alpha, 3);
  const source = workbenchSource(page);
  const content = await source.locator('.cm-line').allTextContents();
  const steps = [
    ['F8', 3, firstCommand], ['F8', 5, otherCommand],
    ['Shift+F8', 3, firstCommand], ['Shift+F8', 5, otherCommand], ['F8', 3, firstCommand],
  ];
  await source.press('Control+Home');
  for (const [key, line, command] of steps) {
    await source.press(key);
    await expect.poll(() => selection(page)).toBe(command);
    await assertEnglishCard(page, alpha, line, command);
  }
  await page.keyboard.press('Tab');
  expect(await source.locator('.cm-line').allTextContents()).toEqual(content);
  await expect(button(diagnosticCard(page), 'View original compile log')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button(diagnosticCard(page), 'Ask AI')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(diagnosticCard(page)).toBeHidden();
  await expect(source).toBeFocused();
  expect(await source.locator('.cm-line').allTextContents()).toEqual(content);
  await writeFile(evidence.outputPath('diagnostic-hotkeys.json'), JSON.stringify({ steps, sourceUnchanged: true }, null, 2) + '\n');
});

test('localizes the narrow Arabic card and copies a bounded question while offline', async ({ page, context, baseURL }, evidence) => {
  const labels = {
    choose: 'اختر مشروع LaTeX', compile: 'تجميع', diagnostics: 'رسائل التجميع', close: 'إغلاق التشخيص',
    raw: 'عرض سجل التجميع الأصلي', ask: 'اسأل الذكاء الاصطناعي', copy: 'نسخ',
  };
  const sourceOnly = 'PRIVATE_SYNTHETIC_NEIGHBOR_SENTENCE';
  const logOnly = 'PRIVATE_SYNTHETIC_NATIVE_LOG_SENTINEL';
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  await open(page, baseURL, {
    'main.tex': [String.raw`\documentclass{article}`, String.raw`\begin{document}`,
      '% ' + sourceOnly, '\\typeout{' + logOnly + '}', String.raw`Observed (\pvalue{0.01}) in the study.`,
      String.raw`\end{document}`, ''].join('\n'),
  }, { language: 'ar', choose: labels.choose });
  await button(page, labels.compile).click();
  const panel = page.getByRole('region', { name: labels.diagnostics, exact: true });
  await expect(panel.locator('.latex-issue.error')).toContainText('أمر غير معرّف', { timeout: 85_000 });
  await expect(button(panel, 'جمع المزيد من الأخطاء')).toBeDisabled({ timeout: 85_000 });
  await button(panel, labels.close).click();
  await page.setViewportSize({ width: 390, height: 780 });
  const source = workbenchSource(page);
  await source.press('Control+Home');
  await source.press('F8');
  await expect.poll(() => selection(page)).toBe(firstCommand);
  const card = diagnosticCard(page);
  await expect(card).toBeVisible();
  await expect(card).toHaveAccessibleName('أمر غير معرّف');
  await expect(card).toContainText('تحقّق من تهجئة الأمر والحزم المحمّلة في ديباجة المستند.');
  await expect(card).toContainText('السطر ' + new Intl.NumberFormat('ar').format(5));
  await expect(card).toContainText('pdfLaTeX');
  await expect(button(card, labels.raw)).toBeVisible();
  await expect(button(card, labels.ask)).toBeVisible();
  const directions = await card.evaluate((element, command) => {
    const code = Array.from(element.querySelectorAll('code, bdi'));
    const fragment = text => getComputedStyle(code.find(item => item.textContent === text)).direction;
    const bounds = element.getBoundingClientRect();
    return { card: getComputedStyle(element).direction, command: fragment(command), path: fragment('main.tex'),
      left: bounds.left, right: bounds.right, viewportWidth: document.documentElement.clientWidth };
  }, firstCommand);
  expect(directions).toMatchObject({ card: 'rtl', command: 'ltr', path: 'ltr' });
  expect(directions.left).toBeGreaterThanOrEqual(-1);
  expect(directions.right).toBeLessThanOrEqual(directions.viewportWidth + 1);
  await card.screenshot({ path: evidence.outputPath('arabic-diagnostic-card.png') });

  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  const outbound = [];
  page.on('request', request => outbound.push({ method: request.method(), url: request.url() }));
  await button(card, labels.ask).press('Enter');
  const dialog = page.getByRole('dialog', { name: labels.ask, exact: true });
  await expect(dialog).toBeVisible();
  const prompt = dialog.getByRole('textbox');
  await expect(prompt).toBeFocused();
  await expect(prompt).toHaveJSProperty('readOnly', true);
  const question = await prompt.inputValue();
  expect(question.split('\n')[0]).toBe('ما سبب ظهور رسالة التشخيص هذه في LaTeX، وكيف يمكنني إصلاح المشكلة؟');
  expect(question).toContain('pdfLaTeX');
  expect(question).toContain('main.tex');
  expect(question).toContain(firstCommand);
  expect(question).not.toContain(sourceOnly);
  expect(question).not.toContain(logOnly);
  expect(question).not.toContain('Observed (');
  await button(dialog, labels.copy).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(question);
  expect(outbound).toEqual([]);
  await writeFile(evidence.outputPath('offline-arabic-question.json'), JSON.stringify({
    directions, question, exactManualClipboard: true, nativeLogAndManuscriptTextExcluded: true, outbound,
  }, null, 2) + '\n');
});

test('dismisses an open native gutter card when a peer edits another source file', async ({ browser, page, baseURL }, evidence) => {
  test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW === '1' || process.env.STRATA_PUBLIC_RELEASE === '1',
    'The relay address field is available in the local collaboration build.');
  await open(page, baseURL, chapters);
  const relay = 'ws://127.0.0.1:' + (process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192');
  const connected = page.waitForEvent('websocket', socket => new URL(socket.url()).origin === relay);
  await button(page, 'Share').click();
  await page.getByLabel('Relay address').fill(relay);
  await page.getByLabel('Display name').fill('Lead author');
  await button(page, 'Connect').click();
  await expect(page.getByText('Synced', { exact: true })).toBeVisible();
  const invite = await page.getByLabel('Invite link (grants edit access)').inputValue();
  await connected;
  await page.keyboard.press('Escape');

  const peerContext = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const peer = await peerContext.newPage();
    await peer.goto(invite);
    await peer.getByLabel('Display name').fill('Second author');
    await button(peer, 'Join project').click();
    const peerSource = workbenchSource(peer);
    await expect(peerSource).toHaveAttribute('aria-label', 'main.tex');
    await expect(peerSource).toContainText('The report mentions');
    await peerSource.press('Control+Home');

    await button(page, 'Compile').click();
    const panel = page.getByRole('region', { name: 'Compile diagnostics', exact: true });
    await expect(button(panel, alpha + ':3')).toBeVisible({ timeout: 85_000 });
    await expect(panel.getByText('Diagnostics from this browser', { exact: true })).toBeVisible();
    await openIssueSource(page, panel, alpha, 3);
    const alphaContent = await workbenchSource(page).locator('.cm-line').allTextContents();
    const firstMarker = page.locator('.latex-source .cm-gutter-lint .cm-lint-marker-error').first();
    await firstMarker.hover();
    const card = await assertEnglishCard(page, alpha, 3, firstCommand);
    await expect(button(card, 'View original compile log')).toBeVisible();
    await page.evaluate(() => {
      const events = { pointerMoves: 0, windowBlurs: 0 };
      window.addEventListener('pointermove', () => { events.pointerMoves += 1; });
      window.addEventListener('blur', () => { events.windowBlurs += 1; });
      window.e4OwnerEvents = events;
    });

    // Re-enter the marker just before it disappears. CodeMirror defers its
    // gutter hover by 300 ms, independently of the already visible tooltip.
    const pendingHover = await firstMarker.evaluateHandle(marker => {
      marker.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      return { settled: new Promise(resolve => setTimeout(resolve, 500)) };
    });
    const peerNote = '% Independent peer revision.';
    await peer.keyboard.type(peerNote);
    await peer.keyboard.press('Enter');
    await expect(peerSource).toContainText(peerNote);
    await expect(panel.getByText('Earlier diagnostics from this browser', { exact: true })).toBeVisible();
    await pendingHover.evaluate(({ settled }) => settled);
    await pendingHover.dispose();
    await expect(card).toBeHidden();
    await expect(page.locator('.latex-source .cm-tooltip-lint:visible')).toHaveCount(0);
    await expect(panel.getByRole('region', { name: 'Original compile log', exact: true })).toHaveCount(0);
    await expect(workbenchSource(page)).toHaveAttribute('aria-label', alpha);
    expect(await workbenchSource(page).locator('.cm-line').allTextContents()).toEqual(alphaContent);
    const ownerEvents = await page.evaluate(() => window.e4OwnerEvents);
    expect(ownerEvents).toEqual({ pointerMoves: 0, windowBlurs: 0 });

    await page.locator('.latex-tree [data-tree-select][title="main.tex"]').click();
    await expect(workbenchSource(page)).toContainText(peerNote);
    await writeFile(evidence.outputPath('peer-stale-diagnostic.json'), JSON.stringify({
      activeFile: alpha, peerFile: 'main.tex', peerUpdateReceived: true, activeSourceUnchanged: true,
      oldCardAndRawActionDismissed: true, ownerEvents,
    }, null, 2) + '\n');
  } finally {
    await peerContext.close();
  }
});

test('keeps the first error above tools and labels the previous PDF only for its own draft', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const marker = 'First draft with retained sounding records.';
  const replacement = 'Corrected survey with confirmed observations.';
  const wrap = body => ['\\documentclass{article}', '\\begin{document}', body, '\\end{document}', ''].join('\n');
  await open(page, baseURL, { 'main.tex': wrap(marker) },
    { language: 'de', choose: 'LaTeX-Projekt auswählen' });
  const source = workbenchSource(page);
  const preview = page.locator('.latex-preview');
  const canvas = preview.locator('.latex-paper[data-rendered=true] canvas').first();
  const panel = page.getByRole('region', { name: 'Kompilierdiagnose', exact: true });
  const compile = button(page, 'Kompilieren');
  const banner = preview.locator('.latex-preview-stale');
  const freshDownload = button(preview, 'PDF herunterladen');
  const retainedDownload = button(preview, 'PDF der letzten erfolgreichen Kompilierung herunterladen');
  async function replace(text) {
    await source.press('Control+a');
    await page.keyboard.insertText(text);
  }
  async function download(action, name) {
    const [file] = await Promise.all([page.waitForEvent('download'), action.click()]);
    const path = info.outputPath(name);
    await file.saveAs(path);
    return readFile(path);
  }
  await compile.click();
  await expect(preview.locator('.textLayer')).toContainText(marker, { timeout: 85_000 });
  await expect(canvas).toBeVisible();
  const initial = await download(freshDownload, 'initial.pdf');
  await replace(wrap('\\sectoin{Typo}'));
  await compile.click();
  const first = panel.locator('.latex-issue.error').first();
  await expect(button(first, 'main.tex:3')).toBeVisible({ timeout: 85_000 });
  await expect(first).toContainText('Undefinierter Befehl');
  await expect(first).toContainText('\\sectoin');
  const firstScreen = await first.evaluate((row) => {
    const scroller = row.closest('.latex-diagnostics');
    const rect = row.getBoundingClientRect();
    const clip = scroller.getBoundingClientRect();
    return { scrollTop: scroller.scrollTop, rowTop: rect.top, rowBottom: rect.bottom, clipTop: clip.top, clipBottom: clip.bottom };
  });
  expect(firstScreen.scrollTop).toBe(0);
  expect(firstScreen.rowTop).toBeGreaterThanOrEqual(firstScreen.clipTop);
  expect(firstScreen.rowBottom).toBeLessThanOrEqual(firstScreen.clipBottom + 1);
  expect(firstScreen.rowBottom).toBeLessThan(768);
  await expect(banner).toContainText('PDF der letzten erfolgreichen Kompilierung');
  await expect(banner.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/u);
  await expect(canvas).toHaveCSS('filter', 'brightness(0.7)');
  await expect(preview.locator('.textLayer')).toContainText(marker);
  await expect(preview.getByText('Source and preview share Undo')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('first-error-and-retained-pdf.png') });
  expect(await download(retainedDownload, 'after-failure.pdf')).toEqual(initial);
  await button(banner, 'Diagnose ansehen').press('Enter');
  await expect(first).toBeFocused();
  await button(panel, 'Originalprotokoll').press('Enter');
  await expect(panel.getByRole('region', { name: 'Ursprüngliches Kompilierprotokoll', exact: true })).toContainText('\\sectoin');
  await button(panel, 'Diagnose anzeigen').press('Enter');
  await expect(button(panel, 'Originalprotokoll')).toBeFocused();

  await replace(wrap(replacement));
  await compile.click();
  await expect(preview.locator('.textLayer')).toContainText(replacement, { timeout: 85_000 });
  await expect(banner).toHaveCount(0);
  await expect(canvas).toHaveCSS('filter', 'none');
  expect(await download(freshDownload, 'recompiled.pdf')).not.toEqual(initial);
  await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');

  await page.getByLabel('LaTeX-Projekt auswählen', { exact: true }).setInputFiles({
    name: 'second-draft.tex', mimeType: 'text/plain', buffer: Buffer.from(wrap('\\newSurveyTypo')),
  });
  await expect(source).toContainText('newSurveyTypo');
  await expect(preview.locator('.latex-paper')).toHaveCount(0);
  await compile.click();
  await expect(panel.locator('.latex-issue.error').first()).toBeVisible({ timeout: 85_000 });
  await expect(preview.locator('.latex-paper')).toHaveCount(0);
  await expect(banner).toHaveCount(0);
  await expect(freshDownload).toBeDisabled();
  await writeFile(info.outputPath('first-screen.json'), JSON.stringify(firstScreen, null, 2) + '\n');
});

test('a runaway argument leads with a clickable brace location and keeps the original TeX error', async ({ page, baseURL }) => {
  await open(page, baseURL, { 'main.tex': String.raw`\documentclass{article}
\usepackage{amsmath}
\begin{document}
\begin{equation}
\bar{x = 3
\end{equation}
\end{document}` });
  await expect(page.locator('.latex-home')).toHaveText('FellowEra');
  await button(page, 'Compile').click();
  const row = page.locator('.latex-issue.error').first();
  const jump = button(row, 'Line 5, column 5. This opening brace is missing a matching closing brace.');
  await expect(jump).toBeVisible({ timeout: 65000 });
  await expect(row.locator('small').first()).toHaveText(String.raw`File ended while scanning use of \mathaccentV.`);
  await jump.click();
  await expect.poll(() => selection(page)).toBe('{');
  await page.keyboard.insertText('{x}');
  await expect(jump).toHaveCount(0);
});

for (const child of [true, false]) {
  test('repairs a runaway heading in ' + (child ? 'an included chapter' : 'the parent before an input') + ' and compiles the result', async ({ page, baseURL }) => {
    const heading = '\\section{Discussion';
    const path = child ? alpha : 'main.tex';
    const main = ['\\documentclass{article}', '\\begin{document}', ...(child ? [] : [heading]),
      '\\input{chapters/alpha}', '\\end{document}'].join('\n');
    await open(page, baseURL, { 'main.tex': main, [alpha]: child ? '% Chapter\n' + heading + '\nRecords.' : 'Records.',
      'unused/alpha.tex': '\\section{Unfinished' });
    await button(page, 'Compile').click();
    const row = page.locator('.latex-issue.error').first();
    const jump = button(row, 'Line ' + (child ? 2 : 3) + ', column 9. This opening brace is missing a matching closing brace.');
    await expect(jump).toBeVisible({ timeout: 65000 });
    await jump.click();
    await expect(workbenchSource(page)).toHaveAttribute('aria-label', path);
    await expect.poll(() => selection(page)).toBe('{');
    await button(row, 'Preview changes }').click();
    const dialog = page.getByRole('dialog', { name: 'Preview changes', exact: true });
    await expect(dialog.locator('ins')).toHaveText('}');
    await button(dialog, 'Apply repair').click();
    await expect(workbenchSource(page)).toContainText(heading + '}');
    await expect(page.locator('.latex-preview .latex-paper[data-rendered=true] .textLayer')).toContainText('Discussion', { timeout: 65000 });
  });
}

test('populates contents and caption lists in one Compile, including entries from a chapter without labels', async ({ page, baseURL }) => {
  await open(page, baseURL, {
    'main.tex': String.raw`\documentclass{article}
\begin{document}
\tableofcontents
\listoffigures
\listoftables
\clearpage
\input{chapter}
\end{document}`,
    'chapter.tex': String.raw`\section{Alpha}
\begin{figure}[h]\caption{First illustration}\end{figure}
\section{Gamma}
\begin{table}[h]\caption{Sample data}\end{table}`,
  });
  await button(page, 'Compile').click();
  const firstPage = page.locator('.latex-preview .latex-paper[data-rendered=true] .textLayer').first();
  await expect(firstPage).toContainText('Contents', { timeout: 90_000 });
  for (const entry of ['Alpha', 'Gamma', 'First illustration', 'Sample data']) {
    await expect(firstPage).toContainText(entry);
  }
});
