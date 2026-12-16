import { readFile, writeFile } from 'node:fs/promises';
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { expect, test } from '@playwright/test';
import { latexShortcutKeys } from '../../src/latex/shortcuts.js';
import { openWithExample } from './start-project.mjs';

test.use({ serviceWorkers: 'block' });

const field = page => page.locator('.latex-source .cm-content');
const scroller = page => page.locator('.latex-source .cm-scroller');
const sectionPanel = page => page.locator('.latex-source .cm-panels-top > .latex-source-section-panel');
const currentSection = page => sectionPanel(page).locator('button[aria-current="location"]');
const line = (page, content) => field(page).locator('.cm-line').filter({ hasText: content });
const caret = page => page.locator('[data-status-item="position"]');
const sourceFind = page => page.locator('.latex-source .cm-panels-top > .latex-source-find');
const findInput = page => sourceFind(page).locator('textarea[main-field]');
const gotoInput = page => page.locator('.latex-source .cm-goto-line').getByRole('textbox');
const rowNumber = (rows, text) => rows.indexOf(text) + 1;

const survey = 'Estuary survey';
const north = 'Northern basin';
const south = 'Southern basin';
const station = 'Sediment stations';
const table = 'Table 1';
const duplicateNorth = String.raw`  \subsection[Brief]{`;
const duplicateNorthEnd = String.raw`    \textbf{Table 1}}`;
const duplicateSouth = String.raw`    \subsection*{Table 1}`;
const southernIntro = 'Southern chapter opener.';
const southText = 'Southern measures follow.';
const northText = 'Northern measures follow.';
const notebook = '%% Field notebook';
const proofMarker = 'ReopenedProofMarker';

const book = [
  String.raw`\documentclass{book}`, String.raw`\newcommand{\stealth}{\section{Macro decoy}}`,
  String.raw`\begin{document}`, String.raw`\part{Estuary survey}`, String.raw`\chapter{Northern basin}`,
  String.raw`\section{Sediment stations}`, notebook, '%% Keep this note folded.', '%% Reload this note as written.',
  duplicateNorth, duplicateNorthEnd, northText,
  String.raw`\begin{verbatim}`, String.raw`\section{Literal decoy}`, String.raw`\end{verbatim}`,
  String.raw`\begin{quote}`, proofMarker, String.raw`\end{quote}`,
  ...Array.from({ length: 100 }, (_, i) => 'Independent reading at tide gauge ' + (i + 1) + '.'),
  String.raw`\chapter{Southern basin}`, String.raw`\section{Sediment stations}`, southernIntro,
  duplicateSouth, southText, String.raw`\section*{Loose ends}`, String.raw`\end{document}`, '',
];

test.beforeEach(async ({ context, baseURL }) => {
  const origin = new URL(baseURL).origin;
  await context.route(/^https?:\/\//u, route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
});

async function openFiles(page, baseURL, files, name) {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
  for (const [path, content] of Object.entries(files)) await writer.add(path, new TextReader(content));
  const zip = await writer.close();
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: name + '.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()),
  });
  await expect(page.getByRole('button', { name: 'Open project list', exact: true })).toContainText(name);
  await expect(field(page)).toHaveAttribute('aria-label', 'main.tex');
}

async function openLine(page, target) {
  await field(page).press(latexShortcutKeys('go-to-line', 'windows')[0]);
  const input = gotoInput(page);
  await expect(input).toBeFocused();
  await input.fill(String(target));
  await input.press('Enter');
  await expect(input).toBeHidden();
  await expect(field(page)).toBeFocused();
}

async function sectionPath(page, titles) {
  const panel = sectionPanel(page);
  await expect(panel).toBeVisible();
  await expect(panel).toHaveRole('navigation');
  await expect(panel.getByRole('button')).toHaveText(titles);
  await expect(currentSection(page)).toHaveText(titles.at(-1));
}

async function foldLine(page, text) {
  const row = line(page, text);
  await row.scrollIntoViewIfNeeded();
  const coordinates = () => row.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const gutter = element.closest('.cm-editor').querySelector('.cm-foldGutter');
    for (const button of gutter?.querySelectorAll('button[data-fold-action="Collapse source block"]') ?? []) {
      const rect = button.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      if (rect.width && y >= bounds.top && y < bounds.bottom) return { x: rect.left + rect.width / 2, y };
    }
    return null;
  });
  await expect.poll(coordinates).not.toBeNull();
  const { x, y } = await coordinates();
  await page.mouse.click(x, y);
  await expect(row.locator('.latex-source-fold-placeholder')).toBeVisible();
}

async function exportSource(page, path) {
  await page.locator('.latex-export-menu summary').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Download source ZIP', exact: true }).click(),
  ]);
  const data = await readFile(await download.path());
  const reader = new ZipReader(new BlobReader(new Blob([data])));
  try {
    const entry = (await reader.getEntries()).find(item => item.filename === path);
    return await entry.getData(new TextWriter());
  } finally {
    await reader.close();
  }
}

test('keeps the caret section fixed through wheel scroll and jumps to exact duplicate headings and folded source', async ({ page, baseURL }, info) => {
  const original = book.join('\r\n');
  const northernPath = [survey, north, station, table];
  const southernPath = [survey, south, station, table];
  await openFiles(page, baseURL, { 'main.tex': original }, 'current-section-survey');
  const openedSource = await exportSource(page, 'main.tex');
  expect(openedSource).toBe(book.join('\n'));
  const panel = sectionPanel(page);
  await openLine(page, 2);
  await expect(panel).toBeHidden();
  await openLine(page, rowNumber(book, northText));
  await expect(caret(page)).toHaveAccessibleName('Ln ' + rowNumber(book, northText) + ', Col 1');
  await expect(panel).toHaveAccessibleName('Current section');
  await sectionPath(page, northernPath);

  const beforeWheel = await scroller(page).evaluate(element => element.scrollTop);
  const rowTop = (await panel.boundingBox()).y;
  const leaf = await currentSection(page).elementHandle();
  await scroller(page).hover({ position: { x: 92, y: 180 } });
  await page.mouse.wheel(0, 1240);
  await expect.poll(() => scroller(page).evaluate(element => element.scrollTop)).toBeGreaterThan(beforeWheel + 400);
  await sectionPath(page, northernPath);
  await expect(caret(page)).toHaveAccessibleName('Ln ' + rowNumber(book, northText) + ', Col 1');
  expect((await panel.boundingBox()).y).toBe(rowTop);
  expect(await leaf.evaluate(element => element.isConnected)).toBe(true);

  await currentSection(page).press('Enter');
  await expect(field(page)).toBeFocused();
  await expect(caret(page)).toHaveAccessibleName('Ln ' + rowNumber(book, duplicateNorth) + ', Col 3');
  await expect(line(page, duplicateNorth)).toBeInViewport();
  await openLine(page, rowNumber(book, southText));
  await sectionPath(page, southernPath);
  await field(page).press('Shift+ArrowUp');
  await field(page).press('Shift+ArrowUp');
  await expect(caret(page)).toHaveAccessibleName('Ln ' + rowNumber(book, southernIntro) + ', Col 1');
  await sectionPath(page, southernPath.slice(0, -1));
  expect(await field(page).evaluate(() => getSelection().toString())).toContain(southernIntro);

  await openLine(page, rowNumber(book, southText));
  await sectionPath(page, southernPath);
  await currentSection(page).click();
  await expect(field(page)).toBeFocused();
  await expect(caret(page)).toHaveAccessibleName('Ln ' + rowNumber(book, duplicateSouth) + ', Col 5');
  await expect(line(page, duplicateSouth)).toBeInViewport();
  await openLine(page, rowNumber(book, String.raw`\section*{Loose ends}`));
  await sectionPath(page, [survey, south, 'Loose ends']);

  await openLine(page, rowNumber(book, String.raw`\section{Literal decoy}`));
  await sectionPath(page, northernPath);
  await foldLine(page, notebook);
  await openLine(page, rowNumber(book, northText));
  await foldLine(page, duplicateNorthEnd);
  await sectionPath(page, northernPath);
  await currentSection(page).press('Enter');
  await expect(caret(page)).toHaveAccessibleName('Ln ' + rowNumber(book, duplicateNorth) + ', Col 3');
  await expect(line(page, duplicateNorthEnd).locator('.latex-source-fold-placeholder')).toBeVisible();
  await expect(line(page, proofMarker)).toHaveCount(0);

  await field(page).press('Control+f');
  await expect(findInput(page)).toBeFocused();
  await findInput(page).fill(proofMarker);
  await findInput(page).press('Enter');
  await expect(line(page, proofMarker).locator('.cm-searchMatch-selected')).toHaveText(proofMarker);
  await sectionPath(page, northernPath);
  await expect(findInput(page)).toBeFocused();
  await expect(line(page, notebook).locator('.latex-source-fold-placeholder')).toBeVisible();
  await findInput(page).press('Escape');
  await expect(field(page)).toBeFocused();
  await expect(caret(page)).toHaveAccessibleName('Ln ' + rowNumber(book, duplicateNorth) + ', Col 3');

  await field(page).press('Control+k');
  const finder = page.locator('dialog.latex-tool-finder');
  const searchTools = finder.getByRole('combobox');
  await searchTools.fill('@Macro decoy');
  await expect(finder).toContainText('No matching commands or locations.');
  await searchTools.fill('@Loose ends');
  await expect(finder.getByRole('option', { name: 'Loose ends', exact: true })).toBeVisible();
  await searchTools.press('Escape');
  expect(await exportSource(page, 'main.tex')).toBe(openedSource);
  await page.screenshot({ path: info.outputPath('section-path-and-retained-fold.png') });
});

async function holdSectionWorkers(page) {
  await page.addInitScript(() => {
    const realWorker = window.Worker;
    const requests = [];
    window.sectionWorkerProbe = {
      evidence: () => requests.map(({ reply, ...details }) => details),
      release: index => {
        const request = requests[index];
        if (!request?.reply) throw new Error('Expected a genuine worker response.');
        request.reply();
      },
    };

    window.Worker = class extends realWorker {
      constructor(url, options) {
        super(url, options);
        this.sectionIndex = /\/source-fold-ranges\.worker(?:-[\w-]+)?\.js$/u.test(new URL(url, location.href).pathname);
        if (!this.sectionIndex) return;
        this.addEventListener('message', event => {
          const request = this.sectionRequest;
          if (!request) {
            this.sectionHandler?.call(this, event);
            return;
          }
          request.received = true;
          request.headings = event.data.value?.headings?.length ?? 0;
          request.reply = () => {
            request.released = true;
            this.sectionHandler?.call(this, event);
          };
          if (request.sequence >= 3) request.reply();
        });
      }

      set onmessage(handler) {
        if (this.sectionIndex) this.sectionHandler = handler;
        else super.onmessage = handler;
      }

      get onmessage() {
        return this.sectionIndex ? this.sectionHandler : super.onmessage;
      }

      postMessage(message, ...options) {
        if (this.sectionIndex && message?.action === 'structure') {
          this.sectionRequest = { sequence: requests.length, length: message.payload.length,
            received: false, retired: false, released: false };
          requests.push(this.sectionRequest);
        }
        return super.postMessage(message, ...options);
      }

      terminate() {
        if (this.sectionRequest) this.sectionRequest.retired = true;
        return super.terminate();
      }
    };
  });
}

const workerEvidence = page => page.evaluate(() => window.sectionWorkerProbe.evidence());

const releaseWorker = (page, index) => page.evaluate(async number => {
  window.sectionWorkerProbe.release(number);
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}, index);

async function replaceLine(page, number, replacement) {
  await openLine(page, number);
  await field(page).press('Shift+End');
  await page.keyboard.insertText(replacement);
  await expect(line(page, replacement)).toBeVisible();
}

test('retires authentic background section replies after an edit and an active file switch', async ({ page, baseURL }, info) => {
  await holdSectionWorkers(page);
  const largeText = 'This independent calibration is recorded at the same tide stage after all station instruments have stabilized.';
  const large = [String.raw`\documentclass{article}`, String.raw`\begin{document}`, String.raw`\section{First measured tide}`,
    'Large section body.', ...Array(1400).fill(largeText), String.raw`\end{document}`, ''].join('\r\n');
  const addendumPath = 'sections/adjacent.tex';
  const addendum = [String.raw`\section{Independent notes}`, String.raw`\subsection{Different file title}`, 'Other active file.', ''].join('\r\n');
  expect(large.length).toBeGreaterThan(128 * 1024);
  await openFiles(page, baseURL, { 'main.tex': large, [addendumPath]: addendum }, 'background-section-survey');
  await openLine(page, 4);
  await expect.poll(async () => (await workerEvidence(page))[0]).toMatchObject({ received: true, headings: 1 });
  await expect(sectionPanel(page)).toBeHidden();

  await replaceLine(page, 3, String.raw`\section{Revised tide section}`);
  await openLine(page, 4);
  await expect.poll(async () => (await workerEvidence(page))[1]).toMatchObject({ received: true, headings: 1 });
  expect((await workerEvidence(page))[0]).toMatchObject({ retired: true, released: false });
  await releaseWorker(page, 0);
  await expect(sectionPanel(page)).toBeHidden();
  await releaseWorker(page, 1);
  await sectionPath(page, ['Revised tide section']);
  await currentSection(page).press('Enter');
  await expect(caret(page)).toHaveAccessibleName('Ln 3, Col 1');

  await replaceLine(page, 3, String.raw`\section{Third tide revision}`);
  await openLine(page, 4);
  await expect.poll(async () => (await workerEvidence(page))[2]).toMatchObject({ received: true, headings: 1 });
  await page.locator('.latex-tree [data-tree-select][title="sections/adjacent.tex"]').click();
  await expect(field(page)).toHaveAttribute('aria-label', addendumPath);
  await openLine(page, 3);
  await sectionPath(page, ['Independent notes', 'Different file title']);
  expect((await workerEvidence(page))[2]).toMatchObject({ retired: true, released: false });
  await releaseWorker(page, 2);
  await sectionPath(page, ['Independent notes', 'Different file title']);
  await currentSection(page).click();
  await expect(field(page)).toHaveAttribute('aria-label', addendumPath);
  await expect(caret(page)).toHaveAccessibleName('Ln 2, Col 1');
  await writeFile(info.outputPath('section-worker-retirement.json'), JSON.stringify(await workerEvidence(page), null, 2) + '\n');
});

test('preserves Arabic current-section navigation, Source Find and Go to line at 320 pixels', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openWithExample(page, new URL('latex/?lang=ar', baseURL).href);
  const part = 'حملة القياسات البحثية الممتدة عبر الأحواض الساحلية';
  const chapter = 'التجارب المستقلة على ضفة النهر ومناطق تكرار القياس';
  const stationName = 'Station A7';
  const detail = 'معايرة الجدول النهائي';
  const needle = 'CompactSourceNeedle';
  const manuscript = [String.raw`\documentclass{book}`, String.raw`\begin{document}`, '\\part{' + part + '}',
    '\\chapter{' + chapter + '}', '\\section{' + stationName + '}', '\\subsection{' + detail + '}', needle,
    String.raw`\end{document}`, ''].join('\n');
  await field(page).press('Control+a');
  await page.keyboard.insertText(manuscript);
  await openLine(page, 7);
  const panel = sectionPanel(page);
  await sectionPath(page, [part, chapter, stationName, detail]);
  await expect(panel).toHaveAccessibleName(/[\u0600-\u06ff]/u);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  expect(await field(page).evaluate(element => getComputedStyle(element).direction)).toBe('ltr');
  const geometry = await panel.evaluate(element => {
    const bounds = [...element.querySelectorAll('button')].map(button => button.getBoundingClientRect());
    const centers = bounds.map(rect => rect.top + rect.height / 2);
    return { direction: getComputedStyle(element).direction, client: element.clientWidth,
      content: element.scrollWidth, page: document.documentElement.scrollWidth, viewport: innerWidth,
      centerSpread: Math.max(...centers) - Math.min(...centers),
      panelHeight: element.getBoundingClientRect().height, buttonHeight: Math.max(...bounds.map(rect => rect.height)) };
  });
  expect(geometry).toMatchObject({ direction: 'rtl', page: 320, viewport: 320 });
  expect(geometry.centerSpread).toBeLessThanOrEqual(1);
  expect(geometry.panelHeight).toBeLessThan(geometry.buttonHeight + 16);
  expect(geometry.content).toBeGreaterThan(geometry.client);
  await expect(currentSection(page)).toBeInViewport({ ratio: .8 });

  await field(page).press('Control+f');
  await expect(findInput(page)).toBeFocused();
  await expect(sourceFind(page)).toHaveAttribute('dir', 'rtl');
  await expect.poll(async () => {
    const [search, trail] = await Promise.all([sourceFind(page).boundingBox(), panel.boundingBox()]);
    return search && trail && search.y >= trail.y + trail.height - 1;
  }).toBe(true);
  await findInput(page).fill(needle);
  await findInput(page).press('Enter');
  await expect(field(page).locator('.cm-searchMatch-selected')).toHaveText(needle);
  await sectionPath(page, [part, chapter, stationName, detail]);
  await page.screenshot({ path: info.outputPath('arabic-section-and-find-320.png') });
  await findInput(page).press('Escape');
  await expect(sourceFind(page)).toBeHidden();
  await expect(field(page)).toBeFocused();
  await expect(line(page, needle)).toHaveClass(/cm-activeLine/u);

  await openLine(page, 5);
  await expect(line(page, '\\section{' + stationName + '}')).toHaveClass(/cm-activeLine/u);
  await sectionPath(page, [part, chapter, stationName]);
  await field(page).press('Control+f');
  await expect(findInput(page)).toBeFocused();
  await panel.getByRole('button', { name: part, exact: true }).press('Enter');
  await expect(sourceFind(page)).toBeHidden();
  await expect(field(page)).toBeFocused();
  await expect(line(page, '\\part{' + part + '}')).toHaveClass(/cm-activeLine/u);
  await sectionPath(page, [part]);
});
