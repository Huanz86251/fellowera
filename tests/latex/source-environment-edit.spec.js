import { readFile, writeFile } from 'node:fs/promises';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { expect, test } from '@playwright/test';
import { exportProject } from '../../src/latex/archive.js';
import { openWithExample } from './start-project.mjs';

test.use({ serviceWorkers: 'block' });

const lead = 'Calibration notes stay here.';
const ending = 'Unrelated conclusion stays here.';
const documentText = (body, newline = '\n') => [
  String.raw`\documentclass{article}`, String.raw`\begin{document}`, ...body, String.raw`\end{document}`, '',
].join(newline);
const editor = page => page.locator('.latex-source .cm-content');
const sourceLine = (page, text) => editor(page).locator('.cm-line').filter({ hasText: text });
const displayed = async page => (await editor(page).locator('.cm-line').allTextContents()).join('\n');
const position = async page => (await page.locator('.latex-editor-footer').innerText()).split('\n')[0];
const selection = page => editor(page).evaluate(element => element.ownerDocument.getSelection().toString());

async function open(page, baseURL, source, name = 'environment-edit') {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const zip = await exportProject({ files: { 'main.tex': source }, main: 'main.tex', engine: 'pdflatex' });
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: name + '.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()),
  });
  await expect(page.getByRole('button', { name: 'Open project list', exact: true })).toContainText(name);
  await expect(editor(page)).toHaveAttribute('aria-label', 'main.tex');
  await expect(editor(page)).toContainText(lead);
  return zip;
}

async function goToLine(page, line) {
  await editor(page).press('Control+k');
  const field = page.getByRole('combobox', { name: 'Search tools', exact: true });
  await field.fill(':' + line);
  await field.press('Enter');
  await expect(editor(page)).toBeFocused();
  await expect.poll(() => position(page)).toBe('Ln ' + line + ', Col 1');
}

async function typeAtLineEnd(page, line, text) {
  await goToLine(page, line);
  await editor(page).press('End');
  await page.keyboard.type(text);
}

async function selectEnvironmentName(page, line, name) {
  await goToLine(page, line);
  for (const _ of String.raw`\begin{`) await editor(page).press('ArrowRight');
  for (const _ of name) await editor(page).press('Shift+ArrowRight');
  await expect.poll(() => selection(page)).toBe(name);
}

async function paste(page, value) {
  await editor(page).evaluate((element, text) => {
    const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    event.clipboardData.setData('text/plain', text);
    element.dispatchEvent(event);
  }, value);
}

async function exportedSource(page) {
  await page.locator('.latex-export-menu summary').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Download source ZIP', exact: true }).click(),
  ]);
  return sourceInZip(new Blob([await readFile(await download.path())]));
}

async function sourceInZip(zip) {
  const reader = new ZipReader(new BlobReader(zip));
  try {
    const entries = await reader.getEntries();
    return await entries.find(({ filename }) => filename === 'main.tex').getData(new TextWriter());
  } finally {
    await reader.close();
  }
}

for (const { name, suffix, indent } of [
  { name: 'itemize', suffix: '', indent: '' },
  { name: 'table', suffix: '[h]', indent: '  ' },
  { name: 'tabular', suffix: '{l}', indent: '  ' },
]) {
  test('pairs a typed ' + name + suffix + ' header on Enter and keeps that header through one Undo', async ({ page, baseURL }, evidence) => {
    const added = ' Existing local note.';
    await open(page, baseURL, documentText([lead, indent, ending]));
    await typeAtLineEnd(page, 3, added);
    const header = '\\begin{' + name + '}' + suffix;
    await typeAtLineEnd(page, 4, header);
    const beforeEnter = documentText([lead + added, indent + header, ending]);
    await expect.poll(() => displayed(page)).toBe(beforeEnter);
    await expect.poll(() => position(page)).toBe('Ln 4, Col ' + (indent.length + header.length + 1));

    await page.keyboard.press('Enter');
    const beforeUndo = documentText([lead + added, indent + header, indent + '  ', indent + '\\end{' + name + '}', ending]);
    await expect.poll(() => displayed(page)).toBe(beforeUndo);
    const caret = 'Ln 5, Col ' + (indent.length + 3);
    await expect.poll(() => position(page)).toBe(caret);
    await expect(editor(page)).toBeFocused();

    await editor(page).press('Control+z');
    await expect.poll(() => displayed(page)).toBe(beforeEnter);
    expect(await exportedSource(page)).toBe(beforeEnter);
    await writeFile(evidence.outputPath('pair-and-undo.json'), JSON.stringify({
      header: indent + header, caret, exactPairedSource: beforeUndo, restoredHeaderAndLocalEdit: true,
    }, null, 2) + '\n');
  });
}

test('uses an existing same-level closer and supplies a separate closer for a nested same-name environment', async ({ page, baseURL }) => {
  const start = String.raw`\begin{quote}`;
  const end = String.raw`\end{quote}`;
  const body = 'An existing quote keeps its body.';
  await open(page, baseURL, documentText([lead, '', body, end, ending]), 'existing-closer');
  await typeAtLineEnd(page, 4, start);
  await page.keyboard.press('Enter');
  const existing = (await displayed(page)).split('\n');
  expect(existing[3]).toBe(start);
  expect(existing[4].trim()).toBe('');
  expect(existing.slice(5, 8)).toEqual([body, end, ending]);
  expect(existing.filter(line => line.trim() === end)).toHaveLength(1);

  await open(page, baseURL, documentText([lead, start, '  ', body, end, ending]), 'nested-pair');
  await typeAtLineEnd(page, 5, start);
  await page.keyboard.press('Enter');
  const paired = documentText([lead, start, '  ' + start, '    ', '  ' + end, body, end, ending]);
  await expect.poll(() => displayed(page)).toBe(paired);
  await expect.poll(() => position(page)).toBe('Ln 6, Col 5');
  await editor(page).press('Control+z');
  await expect.poll(() => displayed(page)).toBe(documentText([lead, start, '  ' + start, body, end, ending]));
});

test('leaves commented, verbatim and pasted source as authored', async ({ page, baseURL }) => {
  const example = String.raw`\begin{quote}`;
  const rawStart = String.raw`\begin{verbatim}`;
  const rawEnd = String.raw`\end{verbatim}`;
  await open(page, baseURL, documentText([lead, '% ', 'Comment boundary.', rawStart, '', rawEnd, 'Paste boundary.', '', ending]));
  await typeAtLineEnd(page, 4, example);
  await page.keyboard.press('Enter');
  await expect(editor(page)).toContainText('% ' + example);
  await expect(editor(page)).not.toContainText(String.raw`\end{quote}`);

  await typeAtLineEnd(page, 8, example);
  await page.keyboard.press('Enter');
  const rawLines = (await displayed(page)).split('\n');
  expect(rawLines.slice(rawLines.indexOf(rawStart), rawLines.indexOf(rawEnd) + 1).map(line => line.trim())).toEqual([
    rawStart, example, '', rawEnd,
  ]);
  await expect(editor(page)).not.toContainText(String.raw`\end{quote}`);

  await goToLine(page, rawLines.indexOf('Paste boundary.') + 2);
  const pasted = String.raw`\begin{align}`;
  await paste(page, pasted + '\n');
  await expect(editor(page)).toContainText(pasted);
  await expect(editor(page)).not.toContainText(String.raw`\end{align}`);
  const zip = await exportedSource(page);
  expect(zip).toContain(pasted + '\n');
  expect(zip).not.toContain(String.raw`\end{quote}`);
  expect(zip).not.toContain(String.raw`\end{align}`);
});

test('mirrors real edits in a completion name field and advances to the body on Tab', async ({ page, baseURL }) => {
  await open(page, baseURL, documentText([lead, '', ending]));
  await goToLine(page, 4);
  await page.keyboard.type(String.raw`\begin`);
  await editor(page).press('Control+Space');
  const offered = page.getByRole('option').filter({ has: page.locator('.cm-completionLabel', { hasText: /^\\begin$/u }) });
  await expect(offered).toBeVisible();
  await offered.click();
  await expect.poll(() => selection(page)).toBe('environment');
  await page.keyboard.type('itemize');
  await expect.poll(() => displayed(page)).toBe(documentText([
    lead, String.raw`\begin{itemize}`, '  ', String.raw`\end{itemize}`, ending,
  ]));
  await page.keyboard.press('Tab');
  await expect(editor(page)).toBeFocused();
  await expect.poll(() => position(page)).toBe('Ln 5, Col 3');
  await page.keyboard.type(String.raw`\item First entry.`);
  await expect.poll(() => displayed(page)).toBe(documentText([
    lead, String.raw`\begin{itemize}`, String.raw`  \item First entry.`, String.raw`\end{itemize}`, ending,
  ]));
});

test('renames only the matched literal pair, preserves the imported source on Undo, and does not mirror a paste', async ({ page, baseURL }, evidence) => {
  const opener = String.raw`\begin{quote}[kept]`;
  const quote = String.raw`\begin{quote}`;
  const close = String.raw`\end{quote}`;
  const inner = textLine => '  ' + textLine;
  const body = [lead, opener, 'Outer body.', inner(quote), 'Inner body.', inner(close), close, quote, 'Separate body.', close, ending];
  const windowsSource = documentText(body, '\r\n');
  const imported = await open(page, baseURL, windowsSource);
  expect(await sourceInZip(imported)).toBe(windowsSource);
  expect(await exportedSource(page)).toBe(documentText(body));
  await typeAtLineEnd(page, 3, ' Local note.');
  body[0] += ' Local note.';
  await selectEnvironmentName(page, 4, 'quote');
  await page.keyboard.type('x');
  const revised = [...body];
  revised[1] = String.raw`\begin{x}[kept]`;
  revised[6] = String.raw`\end{x}`;
  await expect.poll(() => displayed(page)).toBe(documentText(revised));
  expect(await exportedSource(page)).toBe(documentText(revised));

  await editor(page).press('Control+z');
  await expect.poll(() => displayed(page)).toBe(documentText(body));
  expect(await exportedSource(page)).toBe(documentText(body));
  await selectEnvironmentName(page, 4, 'quote');
  await paste(page, 'center');
  const pasted = [...body];
  pasted[1] = String.raw`\begin{center}[kept]`;
  await expect.poll(() => displayed(page)).toBe(documentText(pasted));
  expect(await exportedSource(page)).toBe(documentText(pasted));
  await writeFile(evidence.outputPath('literal-rename.json'), JSON.stringify({
    verifiedCrLfBeforeImport: true, verifiedLfBeforeEditing: true, renamedOuterOnly: true,
    localNoteRetained: true, undoRestoredBothNames: true, pasteLeftCloserUntouched: true,
  }, null, 2) + '\n');
});

test('sends one pair to a live peer and keeps the peer edit through the author’s Undo', async ({ browser, page, baseURL }, evidence) => {
  await open(page, baseURL, documentText([lead, '', ending]), 'room-environment-edit');
  const relay = 'ws://127.0.0.1:' + (process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192');
  const connected = page.waitForEvent('websocket', socket => new URL(socket.url()).origin === relay);
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await page.getByLabel('Relay address').fill(relay);
  await page.getByLabel('Display name').fill('Lead author');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('Synced', { exact: true })).toBeVisible();
  const invite = await page.getByLabel('Invite link (grants edit access)').inputValue();
  await connected;
  await page.keyboard.press('Escape');

  const peerContext = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const peer = await peerContext.newPage();
    await peer.goto(invite);
    await peer.getByLabel('Display name').fill('Second author');
    await peer.getByRole('button', { name: 'Join project', exact: true }).click();
    await expect(editor(peer)).toContainText(lead);
    const header = String.raw`\begin{itemize}`;
    const closer = String.raw`\end{itemize}`;
    await typeAtLineEnd(page, 4, header);
    await expect(sourceLine(peer, header)).toBeVisible();
    await expect(sourceLine(page, closer)).toHaveCount(0);
    await expect(sourceLine(peer, closer)).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(sourceLine(page, closer)).toHaveCount(1);
    await expect(sourceLine(peer, closer)).toHaveCount(1);
    await expect.poll(() => position(page)).toBe('Ln 5, Col 3');

    await editor(peer).press('Control+Home');
    const addition = '% A peer added a separate note.';
    await peer.keyboard.type(addition);
    await peer.keyboard.press('Enter');
    await expect(sourceLine(page, addition)).toBeVisible();
    await editor(page).press('Control+z');
    await expect(sourceLine(page, closer)).toHaveCount(0);
    await expect(sourceLine(peer, closer)).toHaveCount(0);
    await expect(sourceLine(peer, header)).toBeVisible();
    await expect(sourceLine(peer, addition)).toBeVisible();
    const exact = addition + '\n' + documentText([lead, header, ending]);
    expect(await exportedSource(page)).toBe(exact);
    expect(await exportedSource(peer)).toBe(exact);
    await writeFile(evidence.outputPath('peer-pair-undo.json'), JSON.stringify({
      onePropagatedCloser: true, bothKeepHeaderAfterUndo: true, bothKeepExactPeerEdit: true,
    }, null, 2) + '\n');
  } finally {
    await peerContext.close();
  }
});
