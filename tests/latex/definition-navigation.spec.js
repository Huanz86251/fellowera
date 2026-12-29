import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { exportProject } from '../../src/latex/archive.js';
import { openWithExample } from './start-project.mjs';

test.use({ serviceWorkers: 'block' });

const referenceLine = String.raw`Look at \ref{tab:rt}.`;
const citationLine = String.raw`Compare \cite{one,two}.`;
const inputLine = String.raw`\input{sections/results}`;
const includeLine = String.raw`\include{sections/results}`;
const nestedInput = String.raw`\input{sections/helper}`;
const main = [
  String.raw`\documentclass{article}`, String.raw`\usepackage{hyperref}`, String.raw`\begin{document}`,
  String.raw`\pagenumbering{roman}`, 'Observation cover.',
  ...Array.from({ length: 16 }, (_, line) => '% Cover source note ' + (line + 1)),
  referenceLine, citationLine, String.raw`\clearpage`, String.raw`\pagenumbering{arabic}`, inputLine,
  String.raw`\bibliographystyle{plain}`, String.raw`\bibliography{refs/library}`, String.raw`\end{document}`,
].join('\n') + '\n';
const results = [
  'Radiation measurement.', String.raw`\begin{table}[h!]`, String.raw`\caption{Radiation table}`, String.raw`\label{tab:rt}`,
  String.raw`\centering`, String.raw`\begin{tabular}{c} Optical reading \end{tabular}`, String.raw`\end{table}`,
  nestedInput,
].join('\n') + '\n';
const bibliography = [
  '@article{one, author={Iris Stone}, title={Baseline Reservoir}, journal={Field Notes}, year={2021}}',
  '@article{two, author={Mina Rao}, title={Radiation Followup}, journal={Field Notes}, year={2024}}',
].join('\n') + '\n';
const manuscript = {
  'main.tex': main,
  'sections/results.tex': results,
  'sections/helper.tex': 'The reachable optics helper.\n',
  'sections/sections/helper.tex': 'This decoy has the same basename.\n',
  'refs/library.bib': bibliography,
  'refs/detached.bib': '@article{two, author={False Author}, title={Detached duplicate}, year={2000}}\n',
};
const editor = page => page.locator('.latex-source .cm-content');
const peek = page => page.locator('.latex-definition-peek');
const back = page => page.locator('.latex-definition-back').and(page.getByRole('button', { name: 'Back', exact: true }));
const footer = page => page.locator('.latex-editor-footer');
const sourcePosition = async page => (await footer(page).innerText()).split('\n')[0];
const selection = page => editor(page).evaluate(element => element.ownerDocument.getSelection().toString());

async function open(page, baseURL, files = manuscript) {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const zip = await exportProject({ files, main: 'main.tex', engine: 'pdflatex' });
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: 'reference-navigation.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()),
  });
  await expect(editor(page)).toContainText('Observation cover.');
  await expect(editor(page)).toHaveAttribute('aria-label', 'main.tex');
}

async function goToLine(page, line) {
  await editor(page).press('Control+k');
  const field = page.getByRole('combobox', { name: 'Search tools', exact: true });
  await field.fill(':' + line);
  await field.press('Enter');
  await expect.poll(() => sourcePosition(page)).toBe('Ln ' + line + ', Col 1');
}

function codeLine(page, snippet) {
  return editor(page).locator('.cm-line').filter({ hasText: snippet });
}

async function tokenCenter(page, snippet, token, horizontal = 0.5) {
  const line = codeLine(page, snippet);
  await line.scrollIntoViewIfNeeded();
  return line.evaluate((element, { word, horizontal }) => {
    const start = element.textContent.indexOf(word);
    if (start < 0) throw new Error('The expected source token is not visible.');
    const offset = start + Math.floor(word.length / 2);
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let consumed = 0;
    for (let node = text.nextNode(); node; node = text.nextNode()) {
      if (offset < consumed + node.length) {
        const range = document.createRange();
        range.setStart(node, offset - consumed);
        range.setEnd(node, offset - consumed + 1);
        const bounds = range.getBoundingClientRect();
        return { x: bounds.x + bounds.width * horizontal, y: bounds.y + bounds.height / 2 };
      }
      consumed += node.length;
    }
    throw new Error('The expected source token has no text box.');
  }, { word: token, horizontal });
}

async function placeReferenceCaret(page, column = 4) {
  await goToLine(page, 22);
  const point = await tokenCenter(page, referenceLine, referenceLine[column - 1], 0.2);
  await page.mouse.click(point.x, point.y);
  await expect(editor(page)).toBeFocused();
  await expect.poll(() => sourcePosition(page)).toBe('Ln 22, Col ' + column);
}

async function controlClick(page, snippet, token) {
  const point = await tokenCenter(page, snippet, token);
  await page.keyboard.down('Control');
  try { await page.mouse.click(point.x, point.y); }
  finally { await page.keyboard.up('Control'); }
}

async function download(page, action) {
  const [file] = await Promise.all([page.waitForEvent('download'), action()]);
  return readFile(await file.path());
}

async function sourceFiles(page) {
  await page.locator('.latex-export-menu summary').click();
  const payload = await download(page, () => page.getByRole('button', { name: 'Download source ZIP', exact: true }).click());
  const reader = new ZipReader(new BlobReader(new Blob([payload])));
  try {
    const sections = (await reader.getEntries()).filter(item => Object.hasOwn(manuscript, item.filename));
    return Object.fromEntries(await Promise.all(sections.map(async item => [item.filename, await item.getData(new TextWriter())])));
  } finally {
    await reader.close();
  }
}

test('Control-clicks the reference on line 22 and returns to the exact previous source column', async ({ page, baseURL }, evidence) => {
  await open(page, baseURL);
  const before = await sourceFiles(page);
  expect(before).toEqual(manuscript);
  const apiWrites = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/latex/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) apiWrites.push(path);
  });
  await placeReferenceCaret(page);
  const point = await tokenCenter(page, referenceLine, 'tab:rt');
  await page.mouse.click(point.x, point.y);
  await expect(editor(page)).toHaveAttribute('aria-label', 'main.tex');
  await expect(back(page)).toBeHidden();

  await placeReferenceCaret(page, 16);
  await editor(page).press('Control+Shift+Enter');
  const focusedAction = peek(page).getByRole('button', { name: 'Jump to definition', exact: true });
  await expect(focusedAction).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(peek(page)).toBeHidden();
  await expect(editor(page)).toBeFocused();
  await expect.poll(() => sourcePosition(page)).toBe('Ln 22, Col 16');

  await placeReferenceCaret(page);
  const ref = await tokenCenter(page, referenceLine, 'tab:rt');
  const link = editor(page).locator('.cm-latex-definition-link').filter({ hasText: 'tab:rt' });
  await page.keyboard.down('Control');
  try {
    await page.mouse.move(ref.x, ref.y);
    await expect(link).toBeVisible();
    await expect(link).toHaveCSS('cursor', 'pointer');
  } finally { await page.keyboard.up('Control'); }
  await expect.poll(async () => await link.count() ? link.evaluate(element => getComputedStyle(element).cursor) : 'default').not.toBe('pointer');

  await controlClick(page, referenceLine, 'tab:rt');
  await expect(editor(page)).toHaveAttribute('aria-label', 'sections/results.tex');
  await expect(editor(page)).toBeFocused();
  await expect(footer(page)).toContainText('Ln 4');
  await expect.poll(() => selection(page)).toBe('tab:rt');
  await expect(back(page)).toBeVisible();
  await editor(page).press('Alt+ArrowLeft');
  await expect(editor(page)).toHaveAttribute('aria-label', 'sections/results.tex');
  await back(page).click();
  await expect(editor(page)).toHaveAttribute('aria-label', 'main.tex');
  await expect(editor(page)).toBeFocused();
  await expect.poll(() => sourcePosition(page)).toBe('Ln 22, Col 4');
  const returned = await sourcePosition(page);
  await expect(back(page)).toBeHidden();
  expect(await sourceFiles(page)).toEqual(before);
  expect(apiWrites).toEqual([]);
  await writeFile(evidence.outputPath('definition-return.json'), JSON.stringify({
    from: 'main.tex:22:4', definition: 'sections/results.tex:4', returned, sourceFilesUnchanged: true, apiWrites,
  }, null, 2) + '\n');
});

test('follows a main-root relative include and the second locally scoped citation key', async ({ page, baseURL }) => {
  await open(page, baseURL, { ...manuscript, 'main.tex': main.replace(inputLine, includeLine) });
  await goToLine(page, 26);
  await controlClick(page, includeLine, 'sections/results');
  await expect(editor(page)).toHaveAttribute('aria-label', 'sections/results.tex');
  await controlClick(page, nestedInput, 'sections/helper');
  await expect(editor(page)).toHaveAttribute('aria-label', 'sections/helper.tex');
  await expect(editor(page)).toContainText('The reachable optics helper.');
  await expect(editor(page)).not.toContainText('decoy');
  await expect(editor(page)).toBeFocused();

  await page.locator('.latex-tree [data-tree-select][title="main.tex"]').click();
  await goToLine(page, 23);
  const key = await tokenCenter(page, citationLine, 'two');
  await page.mouse.move(key.x, key.y);
  await expect(peek(page)).toContainText('Radiation Followup');
  await expect(peek(page)).toContainText(/Rao/u);
  await expect(peek(page)).toContainText('2024');
  await expect(peek(page)).not.toContainText('False Author');
  await controlClick(page, citationLine, 'two');
  await expect(editor(page)).toHaveAttribute('aria-label', 'refs/library.bib');
  await expect(editor(page)).toBeFocused();
  await expect(footer(page)).toContainText('Ln 2');
  await expect.poll(() => selection(page)).toBe('two');
  await expect(editor(page)).toContainText('Radiation Followup');
  await expect(editor(page)).not.toContainText('Detached duplicate');
});

test('waits for the reference hover and opens the verified physical PDF page after printed numbering resets', async ({ page, baseURL }, evidence) => {
  await open(page, baseURL);
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  const status = page.locator('.latex-preview-footer [role=status]');
  await expect(status).toHaveText(/Compiled ·|Compile failed/u, { timeout: 85_000 });
  expect(await status.innerText(), (await page.locator('.latex-issues').allInnerTexts()).join('\n')).toMatch(/Compiled ·/u);
  await placeReferenceCaret(page);
  const point = await tokenCenter(page, referenceLine, 'tab:rt');
  // A busy renderer can answer a visibility probe after the 600 ms timer has already fired.
  // Measure both ends in the page so a slow Playwright round trip cannot hide an early preview.
  await expect(peek(page)).toHaveCount(0);
  const timing = await editor(page).evaluateHandle(source => {
    const sample = { dwellMs: null };
    source.addEventListener('pointermove', () => {
      const start = performance.now();
      const observer = new MutationObserver(() => {
        if (!document.querySelector('.latex-definition-peek')) return;
        sample.dwellMs = Math.round(performance.now() - start);
        observer.disconnect();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }, { capture: true, once: true });
    return sample;
  });
  await page.mouse.move(point.x, point.y);
  await expect(peek(page)).toBeVisible();
  const { dwellMs } = await timing.jsonValue();
  await timing.dispose();
  expect(dwellMs).toBeGreaterThanOrEqual(550);
  await expect(peek(page)).toContainText('Radiation table');
  await expect(peek(page)).toContainText('sections/results.tex');
  await expect(peek(page)).toContainText('Physical page 2');
  await expect(peek(page).getByRole('button', { name: 'Jump to definition', exact: true })).toBeEnabled();
  const show = peek(page).getByRole('button', { name: 'Show on PDF', exact: true });
  await expect(show).toBeEnabled();
  const button = await show.boundingBox();
  const target = { x: button.x + button.width / 2, y: button.y + button.height / 2 };
  await page.mouse.move(target.x, target.y, { steps: 8 });
  await expect(show).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('definition-hover.png') });
  await page.mouse.click(target.x, target.y);

  const activePaper = page.locator('.latex-paper[data-active=true]');
  await expect(activePaper).toHaveAttribute('data-page', '2');
  await expect(activePaper.locator('.textLayer')).toContainText('Radiation table');
  const raw = await download(page, () => page.locator('.latex-preview-actions').getByRole('button', { name: 'Download PDF', exact: true }).click());
  const decoder = getDocument({ data: new Uint8Array(raw), useSystemFonts: true });
  let pageLabels;
  let physicalPage;
  try {
    const pdf = await decoder.promise;
    pageLabels = await pdf.getPageLabels();
    expect(pageLabels).toEqual(['i', '1']);
    const [address] = await pdf.getDestination('table.1');
    physicalPage = 1 + (typeof address === 'number' ? address : await pdf.getPageIndex(address));
    expect(physicalPage).toBe(2);
  } finally {
    await decoder.destroy();
  }
  await back(page).click();
  await expect(editor(page)).toHaveAttribute('aria-label', 'main.tex');
  await expect(editor(page)).toBeFocused();
  await expect.poll(() => sourcePosition(page)).toBe('Ln 22, Col 4');
  await writeFile(evidence.outputPath('physical-pdf-target.json'), JSON.stringify({
    dwellMs, pageLabels, destination: 'table.1', physicalPage,
  }, null, 2) + '\n');
});

test('ignores commented and computed keys and presents duplicate labels as explicit choices', async ({ page, baseURL }) => {
  const inert = String.raw`% \ref{tab:comment}`;
  const malformed = String.raw`Computed \ref{\target}.`;
  const mainWithUnresolvedKeys = main.replace('% Cover source note 1', inert).replace('% Cover source note 2', malformed);
  await open(page, baseURL, {
    ...manuscript, 'main.tex': mainWithUnresolvedKeys, 'sections/helper.tex': String.raw`\label{tab:rt}` + '\nDuplicate reachable label.\n',
  });
  await goToLine(page, 6);
  const chooser = page.getByRole('dialog', { name: 'Choose a definition', exact: true });
  for (const [line, token] of [[inert, 'tab:comment'], [malformed, 'target']]) {
    await controlClick(page, line, token);
    await expect(editor(page)).toHaveAttribute('aria-label', 'main.tex');
    await expect(chooser).toBeHidden();
    await expect(back(page)).toBeHidden();
  }

  await placeReferenceCaret(page);
  await controlClick(page, referenceLine, 'tab:rt');
  await expect(chooser).toBeVisible();
  await expect(editor(page)).toHaveAttribute('aria-label', 'main.tex');
  const original = chooser.getByRole('button', { name: /sections\/results\.tex/u });
  const duplicate = chooser.getByRole('button', { name: /sections\/helper\.tex/u });
  await expect(original).toBeVisible();
  await expect(duplicate).toBeVisible();
  await duplicate.click();
  await expect(editor(page)).toHaveAttribute('aria-label', 'sections/helper.tex');
  await expect(editor(page)).toBeFocused();
  await expect(footer(page)).toContainText('Ln 1');
});

test('follows the same return caret after a peer prepends a line through the live room', async ({ browser, page, baseURL }, evidence) => {
  await open(page, baseURL);
  const relay = 'ws://127.0.0.1:' + (process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192');
  const connected = page.waitForEvent('websocket', socket => new URL(socket.url()).origin === relay);
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await page.getByLabel('Relay address').fill(relay);
  await page.getByLabel('Display name').fill('Lead author');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('Synced', { exact: true })).toBeVisible();
  const invite = await page.getByLabel('Invite link (grants edit access)').inputValue();
  const ownerSocket = await connected;
  await page.keyboard.press('Escape');

  const collaborator = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const peer = await collaborator.newPage();
    await peer.goto(invite);
    await peer.getByLabel('Display name').fill('Second author');
    await peer.getByRole('button', { name: 'Join project', exact: true }).click();
    await expect(editor(peer)).toContainText('Observation cover.');
    await placeReferenceCaret(page);
    await controlClick(page, referenceLine, 'tab:rt');
    await expect(editor(page)).toHaveAttribute('aria-label', 'sections/results.tex');

    const prefix = '% Peer prepended this line.\n';
    await editor(peer).press('Control+Home');
    await peer.keyboard.insertText(prefix);
    await editor(page).press('Control+Shift+f');
    const projectSearch = page.locator('.latex-rail').getByRole('region', { name: 'Find in project', exact: true });
    const query = projectSearch.getByRole('textbox', { name: 'Search text', exact: true });
    await query.fill('Peer prepended this line.');
    await expect(projectSearch.getByRole('button', { name: 'Open main.tex, line 1, column 3', exact: true })).toBeVisible();
    await query.press('Escape');
    await expect(editor(page)).toHaveAttribute('aria-label', 'sections/results.tex');
    await back(page).click();
    await expect(editor(page)).toHaveAttribute('aria-label', 'main.tex');
    await expect(editor(page)).toBeFocused();
    await expect.poll(() => sourcePosition(page)).toBe('Ln 23, Col 4');
    expect(await sourceFiles(page)).toEqual({ ...manuscript, 'main.tex': prefix + main });

    await peer.locator('.latex-tree [data-tree-select][title="sections/results.tex"]').click();
    await expect(editor(peer)).toHaveAttribute('aria-label', 'sections/results.tex');
    await editor(peer).press('Control+Home');
    const point = await tokenCenter(page, referenceLine, 'tab:rt');
    await page.mouse.move(point.x, point.y);
    await expect(peek(page)).toContainText('sections/results.tex:4');

    await page.evaluate(() => {
      window.definitionTestBlurred = false;
      window.addEventListener('blur', () => { window.definitionTestBlurred = true; }, { once: true });
    });
    const destinationEdit = '% Peer updated the destination.\n';
    let received = false;
    ownerSocket.on('framereceived', ({ payload }) => { received ||= payload.includes(destinationEdit); });
    await peer.keyboard.insertText(destinationEdit);
    await expect.poll(() => received).toBe(true);
    await expect(peek(page)).toBeHidden();
    expect(await page.evaluate(() => window.definitionTestBlurred)).toBe(false);
    await expect(editor(page)).toHaveAttribute('aria-label', 'main.tex');
    await expect(back(page)).toBeHidden();
    await expect.poll(() => sourcePosition(page)).toBe('Ln 23, Col 4');
    expect(await sourceFiles(page)).toEqual({
      ...manuscript, 'main.tex': prefix + main, 'sections/results.tex': destinationEdit + results,
    });
    await writeFile(evidence.outputPath('peer-return.json'), JSON.stringify({
      original: 'main.tex:22:4', returned: 'main.tex:23:4', peerBytesPreserved: true,
      destinationChange: 'sections/results.tex', destinationUpdateReceived: received, stalePreviewDismissed: true,
      ownerBlurredOrNavigated: false,
    }, null, 2) + '\n');
  } finally {
    await collaborator.close();
  }
});

test('opens nested bare inputs from the source and returns without changing the files', async ({ page, baseURL }) => {
  const first = '\\input sections/results';
  const second = '\\input sections/helper.tex';
  await open(page, baseURL, { ...manuscript, 'main.tex': main.replace(inputLine, first),
    'sections/results.tex': results.replace(nestedInput, second) });
  const before = await sourceFiles(page);
  expect(before['main.tex']).toContain(first);
  await goToLine(page, 26);
  await controlClick(page, first, 'sections/results');
  await expect(editor(page)).toHaveAttribute('aria-label', 'sections/results.tex');
  await controlClick(page, second, 'sections/helper.tex');
  await expect(editor(page)).toHaveAttribute('aria-label', 'sections/helper.tex');
  await expect(editor(page)).toContainText('The reachable optics helper.');
  await back(page).click();
  await expect(editor(page)).toHaveAttribute('aria-label', 'sections/results.tex');
  await expect(back(page)).toBeHidden();
  expect(await sourceFiles(page)).toEqual(before);
});
