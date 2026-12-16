import { readFile, writeFile } from 'node:fs/promises';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { expect, test } from '@playwright/test';
import { exportProject } from '../../src/latex/archive.js';
import { openWithExample } from './start-project.mjs';

test.use({ serviceWorkers: 'block' });

const text = (...lines) => lines.join('\n') + '\n';
const north = String.raw`\chapter{Northern transect}`;
const south = String.raw`\chapter{Southern transect}`;
const station = String.raw`\section{Sampling station}`;
const validation = String.raw`\subsection{Validation}`;
const checks = String.raw`\subsubsection{Nested checks}`;
const campaign = String.raw`\part{Field campaign}`;
const archive = String.raw`\part{Archive campaign}`;
const table = String.raw`\begin{table}[h]`;
const endTable = String.raw`\end{table}`;
const quote = String.raw`\begin{quote}`;
const endQuote = String.raw`\end{quote}`;
const memo = '%% Survey notes';
const extraPath = 'sections/addendum.tex';

const main = text(
  String.raw`\documentclass{book}`, String.raw`\begin{document}`, campaign, north, 'Northern chapter lead.',
  station, table, 'Table body marker.', String.raw`\label{tab:measure}`, 'Table footer note.', endTable,
  validation, 'Validation prose.', checks, 'Nested check prose.',
  memo, '%% Hidden survey note one.', '%% Hidden survey note two.', '%% Hidden survey note three.',
  '% The three-line run starts separately.', '%% Three-line heading.', '%% Three-line body.', '%% Three-line end.',
  '% The standalone pair starts separately.', '%% Standalone first.', '%% Standalone second.',
  south, 'Southern chapter text.', archive, 'Archive chapter text.', String.raw`\end{document}`,
);
const extra = text(quote, 'Hidden addendum body.', endQuote, 'Open addendum note.');
const structuredFiles = { 'main.tex': main, [extraPath]: extra };
const source = page => page.locator('.latex-source .cm-content');
const sourceLine = (page, wording) => source(page).locator('.cm-line').filter({ hasText: wording });
const placeholders = page => source(page).locator('.latex-source-fold-placeholder');
const placeholderAt = (page, wording) => sourceLine(page, wording).getByRole('button', { name: 'Expand folded source', exact: true });
const position = async page => (await page.locator('.latex-editor-footer').innerText()).split('\n')[0];
const foldWorker = ({ pathname, searchParams }) => /\/source-fold-ranges\.worker(?:-[\w-]+)?\.js$/u.test(pathname)
  && !searchParams.has('worker') && !searchParams.has('url');

async function importProject(page, files, name) {
  const zip = await exportProject({ files, main: 'main.tex', engine: 'pdflatex' });
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: name + '.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()),
  });
  await expect(page.getByRole('button', { name: 'Open project list', exact: true })).toContainText(name);
  await expect(source(page)).toHaveAttribute('aria-label', 'main.tex');
}

async function open(page, baseURL, files = structuredFiles, name = 'folding-survey') {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  await importProject(page, files, name);
}

async function openFile(page, path) {
  await page.locator('.latex-tree [data-tree-select][title="' + path + '"]').click();
  await expect(source(page)).toHaveAttribute('aria-label', path);
}

async function goToLine(page, line) {
  await source(page).press('Control+k');
  const field = page.getByRole('combobox', { name: 'Search tools', exact: true });
  await field.fill(':' + line);
  await field.press('Enter');
  await expect(source(page)).toBeFocused();
  await expect.poll(() => position(page)).toBe('Ln ' + line + ', Col 1');
}

async function foldMarker(page, wording) {
  const line = sourceLine(page, wording);
  await line.scrollIntoViewIfNeeded();
  return line.evaluate(row => {
    const bounds = row.getBoundingClientRect();
    const gutter = row.closest('.cm-editor').querySelector('.cm-foldGutter');
    if (!gutter) return null;
    for (const button of gutter.querySelectorAll('button')) {
      const rect = button.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      if (rect.width && rect.height && y >= bounds.top && y < bounds.bottom && getComputedStyle(button).visibility === 'visible') {
        return { x: rect.left + rect.width / 2, y, label: button.getAttribute('aria-label') };
      }
    }
    return null;
  });
}

async function fold(page, wording, count) {
  await expect.poll(async () => (await foldMarker(page, wording))?.label).toBe('Collapse source block');
  const marker = await foldMarker(page, wording);
  await page.mouse.click(marker.x, marker.y);
  const placeholder = placeholderAt(page, wording);
  await expect(placeholder).toBeVisible();
  if (count !== undefined) {
    const label = new Intl.NumberFormat('en').format(count) + (count === 1 ? ' line' : ' lines');
    await expect(placeholder).toHaveText('… ' + label + ' …');
  }
  return placeholder;
}

async function exportedSources(page, expected) {
  await page.locator('.latex-export-menu summary').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Download source ZIP', exact: true }).click(),
  ]);
  const bytes = await readFile(await download.path());
  const reader = new ZipReader(new BlobReader(new Blob([bytes])));
  try {
    const wanted = (await reader.getEntries()).filter(entry => Object.hasOwn(expected, entry.filename));
    const actual = Object.fromEntries(await Promise.all(wanted.map(async entry => [entry.filename, await entry.getData(new TextWriter())])));
    expect(actual).toEqual(expected);
  } finally {
    await reader.close();
  }
}

test('folds chapter levels, table bodies and comment runs with the gutter and source shortcuts', async ({ page, baseURL }, evidence) => {
  await open(page, baseURL);
  for (const heading of [campaign, north, station, validation, checks]) {
    await expect.poll(async () => (await foldMarker(page, heading))?.label).toBe('Collapse source block');
  }

  const tableFold = await fold(page, table, 3);
  await expect(sourceLine(page, table)).toContainText(endTable);
  await expect(source(page)).not.toContainText('Table body marker.');
  await expect(source(page)).not.toContainText('Table footer note.');
  await expect(sourceLine(page, validation)).toBeVisible();
  await tableFold.press('Enter');
  await expect(source(page)).toContainText('Table body marker.');
  await expect(tableFold).toBeHidden();

  const commentLine = main.split('\n').indexOf(memo) + 1;
  await goToLine(page, commentLine);
  await source(page).press('Control+Shift+BracketLeft');
  const commentFold = placeholderAt(page, memo);
  await expect(commentFold).toHaveText('… 3 lines …');
  await expect(source(page)).not.toContainText('Hidden survey note two.');
  expect(await foldMarker(page, '%% Standalone first.')).toBeNull();
  await source(page).press('Control+Shift+BracketRight');
  await expect(commentFold).toBeHidden();
  await expect(source(page)).toContainText('Hidden survey note two.');
  const threeLines = await fold(page, '%% Three-line heading.', 2);
  await expect(source(page)).not.toContainText('Three-line body.');
  await threeLines.click();

  const partFold = await fold(page, campaign);
  await expect(sourceLine(page, north)).toHaveCount(0);
  await expect(sourceLine(page, south)).toHaveCount(0);
  await expect(sourceLine(page, archive)).toBeVisible();
  await partFold.click();
  const chapterLine = main.split('\n').indexOf(north) + 1;
  await goToLine(page, chapterLine + 1);
  const chapterFold = await fold(page, north);
  await expect.poll(() => position(page)).toBe('Ln ' + chapterLine + ', Col 1');
  await expect(source(page)).toBeFocused();
  await page.keyboard.insertText('Caret witness ');
  await expect(sourceLine(page, north)).toContainText('Caret witness ' + north);
  await expect(sourceLine(page, south)).not.toContainText('Caret witness');
  await source(page).press('Control+z');
  await expect(sourceLine(page, north)).not.toContainText('Caret witness');
  await expect(source(page)).not.toContainText('Northern chapter lead.');
  await expect(sourceLine(page, south)).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('folded-chapter.png') });
  await chapterFold.click();
  await expect(source(page)).toContainText('Northern chapter lead.');
  await exportedSources(page, structuredFiles);
});

test('restores independent file folds after a refresh and isolates another project with the same file paths', async ({ page, baseURL }, evidence) => {
  await open(page, baseURL);
  await fold(page, table, 3);
  await openFile(page, extraPath);
  await fold(page, quote, 1);
  await openFile(page, 'main.tex');
  await expect(placeholderAt(page, table)).toHaveText('… 3 lines …');

  await page.reload();
  await expect(source(page)).toBeVisible();
  await openFile(page, 'main.tex');
  await expect(placeholderAt(page, table)).toHaveText('… 3 lines …');
  await expect(source(page)).not.toContainText('Table body marker.');
  await openFile(page, extraPath);
  await expect(placeholderAt(page, quote)).toHaveText('… 1 line …');
  await expect(source(page)).not.toContainText('Hidden addendum body.');
  await exportedSources(page, structuredFiles);

  await importProject(page, structuredFiles, 'parallel-folding-survey');
  await expect(placeholders(page)).toHaveCount(0);
  await expect(source(page)).toContainText('Table body marker.');
  await openFile(page, extraPath);
  await expect(placeholders(page)).toHaveCount(0);
  await expect(source(page)).toContainText('Hidden addendum body.');
  await writeFile(evidence.outputPath('fold-preferences.json'), JSON.stringify({
    restored: { 'main.tex': 3, [extraPath]: 1 }, samePathsInDifferentProject: true, sourceFilesUnchanged: true,
  }, null, 2) + '\n');
});

test('reveals a folded destination when Control-click opens a source definition', async ({ page, baseURL }) => {
  const resultsPath = 'sections/stations.tex';
  const key = 'tab:stations';
  const ref = String.raw`Read \ref{tab:stations}.`;
  const files = {
    'main.tex': text(String.raw`\documentclass{article}`, String.raw`\begin{document}`, ref,
      String.raw`\input{sections/stations}`, String.raw`\end{document}`),
    [resultsPath]: text(table, 'A folded definition follows.', String.raw`\label{tab:stations}`, 'Keep this body.', endTable),
  };
  await open(page, baseURL, files, 'folded-definition');
  await openFile(page, resultsPath);
  await fold(page, table, 3);
  await expect(source(page)).not.toContainText(key);
  await openFile(page, 'main.tex');
  await goToLine(page, 3);
  await page.keyboard.down('Control');
  try {
    const reference = sourceLine(page, ref).locator('.cm-latex-definition-link').filter({ hasText: key });
    await reference.click({ modifiers: ['Control'] });
  } finally { await page.keyboard.up('Control'); }

  await expect(source(page)).toHaveAttribute('aria-label', resultsPath);
  await expect(source(page)).toBeFocused();
  await expect(placeholders(page)).toHaveCount(0);
  await expect(source(page)).toContainText('A folded definition follows.');
  await expect.poll(() => source(page).evaluate(node => node.ownerDocument.getSelection().toString())).toBe(key);
  await page.locator('.latex-definition-back').click();
  await expect(source(page)).toHaveAttribute('aria-label', 'main.tex');
  await expect.poll(() => position(page)).toBe('Ln 3, Col 1');
});

async function typeAndReceive(peer, socket, addition) {
  let received = false;
  const read = ({ payload }) => { received ||= payload.includes(addition); };
  socket.on('framereceived', read);
  try {
    await peer.keyboard.insertText(addition);
    await expect.poll(() => received).toBe(true);
  } finally {
    socket.off('framereceived', read);
  }
}

test('preserves unrelated folds and focus while a live peer edits outside, inside and in an unmounted file', async ({ browser, page, baseURL }, evidence) => {
  const changing = String.raw`\section{Peer target}`;
  const independent = String.raw`\section{Independent}`;
  const visible = 'Peer visible-after-fold marker.';
  const collaborativeMain = text(
    String.raw`\documentclass{article}`, String.raw`\begin{document}`, changing, 'Owner trial lead.',
    quote, visible, endQuote, independent, 'Independent hidden marker.',
    String.raw`\section{Owner caret}`, 'Owner caret sentence.', String.raw`\input{sections/addendum}`, String.raw`\end{document}`,
  );
  const files = { 'main.tex': collaborativeMain, [extraPath]: extra };
  await open(page, baseURL, files, 'room-folding-survey');
  const relay = 'ws://127.0.0.1:' + (process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192');
  const connected = page.waitForEvent('websocket', socket => new URL(socket.url()).origin === relay);
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await page.getByLabel('Relay address').fill(relay);
  await page.getByLabel('Display name').fill('Study author');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('Synced', { exact: true })).toBeVisible();
  const invite = await page.getByLabel('Invite link (grants edit access)').inputValue();
  const socket = await connected;
  await page.keyboard.press('Escape');

  const peerContext = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const peer = await peerContext.newPage();
    await peer.goto(invite);
    await peer.getByLabel('Display name').fill('Second author');
    await peer.getByRole('button', { name: 'Join project', exact: true }).click();
    await expect(source(peer)).toContainText(visible);

    await openFile(page, extraPath);
    await fold(page, quote, 1);
    await openFile(page, 'main.tex');
    await fold(page, quote, 1);
    await fold(page, changing);
    await fold(page, independent, 1);
    await expect(placeholders(page)).toHaveCount(2);
    await expect(placeholders(peer)).toHaveCount(0);
    await source(peer).press('Control+Home');
    await goToLine(page, 11);

    const outside = '% Peer wrote above all folds.\n';
    await typeAndReceive(peer, socket, outside);
    await expect(placeholderAt(page, changing)).toBeVisible();
    await expect(placeholderAt(page, independent)).toBeVisible();
    await expect(source(page)).toBeFocused();
    await expect.poll(() => position(page)).toBe('Ln 12, Col 1');
    await placeholderAt(page, changing).click();
    await expect(placeholderAt(page, quote)).toHaveText('… 1 line …');
    await fold(page, changing);

    await goToLine(peer, 7);
    await source(page).focus();
    await expect(source(page)).toBeFocused();
    await expect.poll(() => position(page)).toBe('Ln 12, Col 1');
    const inside = 'Peer changed the nested block. ';
    await typeAndReceive(peer, socket, inside);
    await expect(sourceLine(page, visible)).toContainText(inside.trim());
    await expect(placeholderAt(page, changing)).toHaveCount(0);
    await expect(placeholderAt(page, quote)).toHaveCount(0);
    await expect(placeholderAt(page, independent)).toBeVisible();
    await expect(source(page)).not.toContainText('Independent hidden marker.');
    await expect(source(page)).toBeFocused();
    await expect.poll(() => position(page)).toBe('Ln 12, Col 1');

    await openFile(peer, extraPath);
    await goToLine(peer, 2);
    await source(page).focus();
    const unmounted = 'Peer edited the unmounted block. ';
    await typeAndReceive(peer, socket, unmounted);
    await expect(source(page)).toHaveAttribute('aria-label', 'main.tex');
    await expect(source(page)).toBeFocused();
    await expect(placeholderAt(page, independent)).toBeVisible();
    await openFile(page, extraPath);
    await expect(placeholders(page)).toHaveCount(0);
    await expect(sourceLine(page, 'Hidden addendum body.')).toContainText(unmounted.trim());
    await openFile(page, 'main.tex');
    await expect(placeholderAt(page, independent)).toBeVisible();
    await exportedSources(page, {
      'main.tex': outside + collaborativeMain.replace(visible, inside + visible),
      [extraPath]: extra.replace('Hidden addendum body.', unmounted + 'Hidden addendum body.'),
    });
    await writeFile(evidence.outputPath('peer-folding.json'), JSON.stringify({
      outsideRetainedFolds: true, insideOpenedNestedAndAncestor: true, unrelatedFoldRetained: true,
      unmountedEditOpenedFold: true, ownerCaret: 'Ln 12, Col 1', peerChoicesIndependent: true,
      sourceFilesMatchPeerEdits: true,
    }, null, 2) + '\n');
  } finally {
    await peerContext.close();
  }
});

test('keeps large source editable while folding indexes in the background and uses the revised line count', async ({ page, baseURL }, evidence) => {
  const heading = String.raw`\section{Background indexing}`;
  const opening = 'First editable body line.';
  const repeatedRows = 1400;
  const reading = 'The field measurement was compared with two independent instrument readings before the station record was accepted.';
  const large = text(String.raw`\documentclass{article}`, String.raw`\begin{document}`, heading, opening,
    ...Array(repeatedRows).fill(reading), String.raw`\end{document}`);
  expect(large.length).toBeGreaterThan(128 * 1024);

  const requested = [];
  const release = Promise.withResolvers();
  const initialRequest = Promise.withResolvers();
  await page.context().route(foldWorker, async (route) => {
    requested.push(route.request().url());
    if (requested.length > 1) {
      await route.continue();
      return;
    }

    await release.promise;
    try {
      await route.continue();
      initialRequest.resolve('released');
    } catch (error) {
      if (!/ERR_ABORTED|Invalid InterceptionId|not found|Target page, context or browser has been closed/iu.test(error.message)) throw error;
      initialRequest.resolve('cancelled');
    }
  });

  try {
    await open(page, baseURL, { 'main.tex': large }, 'background-folding-survey');
    await expect.poll(() => requested.length).toBe(1);
    expect(await foldMarker(page, heading)).toBeNull();
    await sourceLine(page, opening).click();
    await source(page).press('End');
    await expect.poll(() => position(page)).toBe('Ln 4, Col ' + (opening.length + 1));
    await source(page).press('Enter');
    await expect(source(page)).toBeFocused();
    await expect.poll(() => position(page)).toMatch(/^Ln 5, Col \d+$/u);
    const caretAfterEdit = await position(page);
    release.resolve();

    await expect.poll(() => requested.length).toBeGreaterThanOrEqual(2);
    const revisedCount = repeatedRows + 2;
    await fold(page, heading, revisedCount);
    await expect(source(page)).not.toContainText(opening);
    await writeFile(evidence.outputPath('background-folding.json'), JSON.stringify({
      sourceCharacters: large.length, repeatedRows, caretAfterEdit, revisedCount,
      initialRequest: await initialRequest.promise, requested,
    }, null, 2) + '\n');
  } finally {
    release.resolve();
  }
});
