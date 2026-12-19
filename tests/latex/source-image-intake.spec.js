import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import { chapter, csv, png, sourceAfter, sourceLead, study, svg, vectorPdf } from './source-image-fixtures.js';
import { exportProject } from '../../src/latex/archive.js';

test.use({ serviceWorkers: 'block', timezoneId: 'UTC' });

const editor = page => page.locator('.latex-source .cm-content');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const line = (page, text) => editor(page).locator('.cm-line').filter({ hasText: text });
const asText = (files, path) => files.get(path)?.toString('utf8');
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const figureOpen = '\\begin{figure}[h]';
const figureClose = '\\end{figure}';
const caption = '\\caption{}';
const figurePaths = source => [...source.matchAll(/\\includegraphics\[width=0\.8\\linewidth\]\{([^{}]+)\}/gu)].map(match => match[1]);
const conflict = 'The figure or its image was changed by a collaborator. Check the source and files before undoing or redoing.';
const evidenceHash = bytes => createHash('sha256').update(bytes).digest('hex');

async function localHttp(context, url) {
  const origin = new URL(url).origin;
  const rejected = [];
  await context.route(/^https?:\/\//, route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    rejected.push(route.request().url());
    return route.abort();
  });
  return rejected;
}

async function start(page, url, project, name,
  { language = 'en', chooser = 'Choose LaTeX project', projects = 'Open project list' } = {}) {
  if (new URL(page.url()).protocol === 'about:') await page.goto(new URL('latex/?lang=' + language, url).href);
  const archive = await exportProject(project);
  await page.getByLabel(chooser, { exact: true }).setInputFiles({
    name: name + '.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
  });
  await expect(button(page, projects)).toContainText(name);
  await expect(editor(page)).toHaveAttribute('aria-label', project.main);
  await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
}

async function choosePart(page) {
  const item = page.locator('.latex-file-row[title="' + chapter + '"]');
  if (!await item.isVisible()) {
    const folder = page.locator('[data-tree-path="chapters"] > .latex-tree-row-bar > [data-tree-select]');
    await folder.click();
  }
  await item.click();
  await expect(editor(page)).toHaveAttribute('aria-label', chapter);
}

async function goToLine(page, number) {
  await editor(page).press('Control+k');
  const field = page.getByRole('combobox', { name: 'Search tools', exact: true });
  await field.fill(':' + number);
  await field.press('Enter');
  await expect(editor(page)).toBeFocused();
  await expect.poll(async () => (await page.locator('.latex-editor-footer').innerText()).split('\n')[0])
    .toBe('Ln ' + number + ', Col 1');
}

async function goToText(page, text) {
  const rows = await editor(page).locator('.cm-line').allTextContents();
  const indices = rows.flatMap((value, index) => value.includes(text) ? [index] : []);
  expect(indices).toHaveLength(1);
  await goToLine(page, indices[0] + 1);
}

async function downloaded(page, action) {
  const [download] = await Promise.all([page.waitForEvent('download'), action()]);
  return readFile(await download.path());
}

async function sources(page) {
  const disclosure = page.locator('.latex-export-menu');
  if (await disclosure.getAttribute('open') === null) await disclosure.locator('summary').click();
  const data = await downloaded(page, () => button(disclosure, 'Download source ZIP').click());
  const reader = new ZipReader(new BlobReader(new Blob([data])));
  try {
    const files = new Map();
    for (const entry of await reader.getEntries()) {
      if (!entry.directory) files.set(entry.filename, Buffer.from(await entry.getData(new Uint8ArrayWriter())));
    }
    return files;
  } finally {
    await reader.close();
  }
}

async function pdf(page, current) {
  const name = current ? 'Download PDF' : 'Download last successful PDF';
  const action = button(page.locator('.latex-preview-actions'), name);
  await expect(action).toBeEnabled({ timeout: 65_000 });
  return downloaded(page, () => action.click());
}

async function imageSizes(data) {
  const doc = await PDFDocument.load(data);
  return doc.context.enumerateIndirectObjects().flatMap(([, value]) => {
    if (!(value instanceof PDFRawStream) || !(value.dict instanceof PDFDict)) return [];
    if (value.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.asString() !== '/Image') return [];
    return [[value.dict.lookup(PDFName.of('Width'), PDFNumber).asNumber(),
      value.dict.lookup(PDFName.of('Height'), PDFNumber).asNumber()]];
  });
}

async function nativeClipboard(page, context, url, image) {
  await page.bringToFront();
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
  await expect(editor(page)).toBeFocused();
  await page.evaluate(async bytes => {
    window.e5ObservedPaste = null;
    document.addEventListener('paste', event => {
      const file = Array.from(event.clipboardData?.items || []).find(item => item.kind === 'file' && item.type === 'image/png')?.getAsFile()
        ?? Array.from(event.clipboardData?.files || []).find(candidate => candidate.type === 'image/png');
      if (!file) {
        window.e5ObservedPaste = Promise.resolve({ trusted: event.isTrusted, type: null, bytes: [] });
        return;
      }
      window.e5ObservedPaste = file.arrayBuffer().then(data => ({ trusted: event.isTrusted, type: file.type, bytes: Array.from(new Uint8Array(data)) }));
    }, { capture: true, once: true });
    const blob = new Blob([Uint8Array.from(bytes)], { type: 'image/png' });
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  }, Array.from(image));
  await page.keyboard.press('Control+v');
  await expect.poll(() => page.evaluate(() => window.e5ObservedPaste)).toMatchObject({ trusted: true, type: 'image/png' });
  const witness = await page.evaluate(() => window.e5ObservedPaste);
  return Buffer.from(witness.bytes);
}

async function pasteFixture(page, image) {
  await editor(page).evaluate((target, raw) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([Uint8Array.from(raw)], 'native-test-clipboard.png', { type: 'image/png' }));
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, Array.from(image));
}

async function captionPosition(page) {
  return editor(page).evaluate(element => {
    const doc = element.ownerDocument;
    const selection = doc.getSelection();
    const anchor = selection.anchorNode;
    const parent = anchor?.nodeType === Node.TEXT_NODE ? anchor.parentElement : anchor;
    const row = parent?.closest?.('.cm-line');
    if (!row || !element.contains(row)) return null;
    const prefix = doc.createRange();
    prefix.selectNodeContents(row);
    prefix.setEnd(anchor, selection.anchorOffset);
    return {
      active: doc.activeElement === element,
      collapsed: selection.isCollapsed,
      row: row.textContent.trim(),
      before: prefix.toString().trimStart(),
    };
  });
}

function makeTransfer(page, files) {
  return page.evaluateHandle(input => {
    const transfer = new DataTransfer();
    for (const { name, type, bytes, oversized } of input) {
      const parts = oversized ? Array(33).fill(new Blob([new Uint8Array(1024 * 1024)])) : [Uint8Array.from(bytes)];
      transfer.items.add(new File(parts, name, { type }));
    }
    return transfer;
  }, files.map(({ bytes, ...file }) => ({ ...file, bytes: Array.from(bytes || []) })));
}

async function dragEvent(target, type, transfer) {
  return target.evaluate((element, { eventType, dataTransfer }) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return element.dispatchEvent(new DragEvent(eventType, {
      dataTransfer, bubbles: true, cancelable: true,
      clientX: left + Math.min(2, width / 2), clientY: top + height / 2,
    }));
  }, { eventType: type, dataTransfer: transfer });
}

async function drop(page, target, files, hint) {
  await target.scrollIntoViewIfNeeded();
  const transfer = await makeTransfer(page, files);
  try {
    await dragEvent(target, 'dragenter', transfer);
    await dragEvent(target, 'dragover', transfer);
    if (hint) {
      await expect(hint).toBeVisible();
      const pane = await hint.evaluate(node => {
        const source = node.closest('.latex-source');
        if (!source) return null;
        const boundary = [source, ...source.querySelectorAll('*')].find(element => {
          const style = getComputedStyle(element);
          return style.outlineStyle === 'dashed' || style.borderTopStyle === 'dashed';
        });
        return boundary && { pointerEvents: getComputedStyle(node).pointerEvents };
      });
      expect(pane).toEqual({ pointerEvents: 'none' });
    }
    await dragEvent(target, 'drop', transfer);
    if (hint) await expect(hint).toBeHidden();
  } finally {
    await transfer.dispose();
  }
}

async function witness(info, path, data) {
  await writeFile(info.outputPath(path + '.json'), JSON.stringify(data, null, 2) + '\n');
}

test('pastes a native PNG while offline at the source caret and compiles the actual inserted image', async ({ page, context, baseURL }, info) => {
  const rejected = await localHttp(context, baseURL);
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  const stamp = await page.evaluate(() => {
    const today = new Date();
    return String(today.getMonth() + 1).padStart(2, '0') + String(today.getDate()).padStart(2, '0');
  });
  const occupied = 'figures/paste-' + stamp + '-1.png';
  const expected = 'figures/paste-' + stamp + '-2.png';
  const already = png(12, 9, 5);
  const incoming = png(41, 17, 90);
  await start(page, baseURL, study({ files: { [occupied]: already } }), 'source-screenshot');
  await button(page, 'Compile').click();
  const oldPdf = await pdf(page, true);
  expect(await imageSizes(oldPdf)).toEqual([]);
  const before = await sources(page);
  expect(before.get(occupied)).toEqual(already);
  expect(asText(before, chapter)).toContain('% Offset marker 🧪\n');
  await choosePart(page);
  await goToLine(page, 4);
  const requests = [];
  context.on('request', request => {
    if (/^https?:\/\//u.test(request.url())) requests.push(request.url());
  });
  await context.setOffline(true);
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  const clipboardBytes = await nativeClipboard(page, context, baseURL, incoming);
  expect(clipboardBytes.subarray(0, 8)).toEqual(signature);
  expect([clipboardBytes.readUInt32BE(16), clipboardBytes.readUInt32BE(20)]).toEqual([41, 17]);
  await expect(line(page, expected)).toHaveCount(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => captionPosition(page)).toEqual({
    active: true, collapsed: true, row: caption, before: '\\caption{',
  });
  const bytes = await sources(page);
  expect(bytes.get(expected)).toEqual(clipboardBytes);
  expect(bytes.get(occupied)).toEqual(already);
  expect(asText(bytes, 'main.tex')).toBe(asText(before, 'main.tex'));
  const original = asText(before, chapter);
  const decorated = asText(bytes, chapter);
  const boundary = original.indexOf('\n\n') + 1;
  expect(boundary).toBeGreaterThan(0);
  expect(decorated.startsWith(original.slice(0, boundary))).toBe(true);
  expect(decorated.endsWith(original.slice(boundary))).toBe(true);
  const inserted = decorated.slice(boundary, decorated.length - original.length + boundary);
  expect(inserted.split('\n').map(row => row.trim()).filter(Boolean)).toEqual([
    figureOpen, '\\centering', '\\includegraphics[width=0.8\\linewidth]{' + expected + '}',
    caption, '\\label{fig:paste-' + stamp + '-2}', figureClose,
  ]);
  expect(await pdf(page, false)).toEqual(oldPdf);
  expect(requests).toEqual([]);

  await context.setOffline(false);
  const add = button(page, 'Add graphicx');
  await expect(add).toBeVisible();
  await add.click();
  const updated = await sources(page);
  expect(asText(updated, 'main.tex').split('\n').filter(row => row.trim() === '\\usepackage{graphicx}')).toHaveLength(1);
  expect(asText(updated, chapter)).toBe(decorated);
  await button(page, 'Compile').click();
  const compiled = await pdf(page, true);
  expect(evidenceHash(compiled)).not.toBe(evidenceHash(oldPdf));
  expect(await imageSizes(compiled)).toContainEqual([41, 17]);

  await choosePart(page);
  await goToText(page, sourceAfter);
  await editor(page).press('End');
  await page.evaluate(() => navigator.clipboard.writeText(' Ordinary text paste.'));
  await page.keyboard.press('Control+v');
  await expect(line(page, sourceAfter + ' Ordinary text paste.')).toHaveCount(1);
  expect((await sources(page)).get(expected)).toEqual(clipboardBytes);
  expect(rejected).toEqual([]);
  await witness(info, 'native-offline-paste', {
    path: expected, suppliedPngSha256: evidenceHash(incoming), deliveredClipboardPngSha256: evidenceHash(clipboardBytes),
    identicalAsset: true, offlineHttpRequests: 0, retainedPdfSha256: evidenceHash(oldPdf),
    compiledPdfSha256: evidenceHash(compiled), embeddedImageSizes: await imageSizes(compiled), originalTextPaste: true,
  });
});

test('drops a mixed file batch into the editor, shows the count, and leaves project folders and external sites alone', async ({ page, context, baseURL }, info) => {
  const rejected = await localHttp(context, baseURL);
  const existing = png(11, 7, 13);
  const sample = png(29, 18, 80);
  const vector = await vectorPdf();
  await start(page, baseURL, study({
    packages: '\\usepackage{array,graphicx}',
    files: { 'figures/micrograph.png': existing },
  }), 'source-mixed-drop');
  await choosePart(page);
  await goToLine(page, 4);
  const target = editor(page).locator('.cm-line').nth(3);
  const hint = page.getByText('Drop 4 files into figures/', { exact: true });
  await drop(page, target, [
    { name: 'micrograph.png', type: 'image/png', bytes: sample },
    { name: 'summary.pdf', type: 'application/pdf', bytes: vector },
    { name: 'growth.svg', type: 'image/svg+xml', bytes: svg },
    { name: 'measurements.csv', type: 'text/csv', bytes: csv },
  ], hint);
  await expect(line(page, figureOpen)).toHaveCount(3);
  await expect(button(page, 'Add graphicx')).toHaveCount(0);
  const files = await sources(page);
  const figures = figurePaths(asText(files, chapter));
  expect(figures).toHaveLength(3);
  expect(new Set(figures).size).toBe(3);
  expect(figures.every(path => path.startsWith('figures/'))).toBe(true);
  expect(files.get('figures/micrograph.png')).toEqual(existing);
  expect(files.get('figures/summary.pdf')).toEqual(Buffer.from(vector));
  expect(files.get('figures/growth.svg')).toEqual(svg);
  expect(files.get('figures/measurements.csv')).toEqual(csv);
  const raster = figures.find(path => files.get(path)?.equals(sample));
  expect(raster).toBeTruthy();
  expect(raster).not.toBe('figures/micrograph.png');
  const companion = figures.find(path => path !== raster && path !== 'figures/summary.pdf');
  expect(companion).toMatch(/^figures\/.+\.png$/u);
  expect(files.get(companion)?.subarray(0, 8)).toEqual(signature);
  expect(figures).toContain('figures/summary.pdf');
  expect(asText(files, chapter)).not.toContain('.csv');
  for (const basename of ['micrograph.png', 'summary.pdf', 'growth.svg', 'measurements.csv']) expect(files.has(basename)).toBe(false);
  expect(await imageSizes(vector)).toEqual([]);

  await button(page.locator('.latex-source-image-notice'), 'Undo').click();
  await expect(editor(page)).toBeFocused();
  await expect(line(page, figureOpen)).toHaveCount(0);
  const undone = await sources(page);
  expect(undone.get('figures/micrograph.png')).toEqual(existing);
  for (const path of [...figures, 'figures/growth.svg', 'figures/measurements.csv']) expect(undone.has(path)).toBe(false);
  await editor(page).press('Control+y');
  await expect(line(page, figureOpen)).toHaveCount(3);
  expect(await sources(page)).toEqual(files);

  await choosePart(page);
  await goToText(page, sourceAfter);
  await drop(page, line(page, sourceAfter), [{ name: 'oversized.png', type: 'image/png', oversized: true }]);
  await expect(page.getByText(/33\.554432\s+MB/u)).toBeVisible();
  expect(await sources(page)).toEqual(files);
  expect(rejected).toEqual([]);
  await witness(info, 'mixed-drop', {
    figures, exactOriginalSvg: true, companionPng: companion, csvUploadWithoutFigure: true,
    batchUndoAndRedo: true, oversizedBatchUnchanged: true,
    clipboardOrOsDrag: 'DOM DragEvent and native DataTransfer files',
  });
});

test('renames the inserted image and retains the manuscript reference and original bytes', async ({ page, context, baseURL }, info) => {
  const rejected = await localHttp(context, baseURL);
  const input = png(23, 15, 25);
  await start(page, baseURL, study({ packages: '\\usepackage{graphicx}' }), 'source-rename-image');
  await choosePart(page);
  await goToLine(page, 4);
  await pasteFixture(page, input);
  await expect(line(page, figureOpen)).toHaveCount(1);
  const initial = await sources(page);
  const [oldAsset] = figurePaths(asText(initial, chapter));
  expect(initial.get(oldAsset)).toEqual(input);
  await button(page, 'Rename').click();
  const dialog = page.getByRole('dialog', { name: 'Rename image', exact: true });
  const name = dialog.getByRole('textbox');
  await expect(name).toBeFocused();
  await name.fill('calibrated.png');
  await name.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(line(page, '{figures/calibrated.png}')).toHaveCount(1);
  const renamed = await sources(page);
  expect(renamed.get('figures/calibrated.png')).toEqual(input);
  expect(renamed.has(oldAsset)).toBe(false);
  expect(asText(renamed, chapter)).toBe(asText(initial, chapter).replace('{' + oldAsset + '}', '{figures/calibrated.png}'));
  expect(asText(renamed, 'main.tex')).toBe(asText(initial, 'main.tex'));
  expect(rejected).toEqual([]);
  await witness(info, 'rename', { oldAsset, newAsset: 'figures/calibrated.png', identicalBytes: true, updatedOneReference: true });
});

test('undoes and redoes one shared figure while preserving peer edits and refuses changed asset and caption conflicts', async ({ browser, page, context, baseURL }, info) => {
  const rejected = await localHttp(context, baseURL);
  const image = png(29, 17, 121);
  const occupied = png(26, 14, 3);
  await start(page, baseURL, study({ packages: '\\usepackage{graphicx}' }), 'source-figure-room');
  const relay = 'ws://127.0.0.1:' + (process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192');
  const ready = page.waitForEvent('websocket', socket => new URL(socket.url()).origin === relay);
  await button(page, 'Share').click();
  await page.getByLabel('Relay address').fill(relay);
  await page.getByLabel('Display name').fill('Lead author');
  await button(page, 'Connect').click();
  await expect(page.getByText('Synced', { exact: true })).toBeVisible();
  const invite = await page.getByLabel('Invite link (grants edit access)').inputValue();
  await ready;
  await page.keyboard.press('Escape');

  const peerContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC', serviceWorkers: 'block' });
  try {
    const peerRejected = await localHttp(peerContext, baseURL);
    const peer = await peerContext.newPage();
    await peer.goto(invite);
    await peer.getByLabel('Display name').fill('Second author');
    await button(peer, 'Join project').click();
    await expect(editor(peer)).toHaveAttribute('aria-label', 'main.tex');
    await choosePart(page);
    await choosePart(peer);
    await goToText(page, sourceLead);
    await editor(page).press('End');
    await page.keyboard.insertText(' Existing local edit.');
    await expect(editor(peer)).toContainText(sourceLead + ' Existing local edit.');
    await goToLine(page, 4);
    await pasteFixture(page, image);
    await expect(line(peer, figureOpen)).toHaveCount(1);
    const first = await sources(peer);
    const [asset] = figurePaths(asText(first, chapter));
    expect(first.get(asset)).toEqual(image);

    await goToText(peer, sourceAfter);
    await editor(peer).press('End');
    await peer.keyboard.insertText(' Edit by the other author.');
    await expect(editor(page)).toContainText(sourceAfter + ' Edit by the other author.');
    await editor(page).press('Control+z');
    await expect(line(peer, figureOpen)).toHaveCount(0);
    expect((await sources(peer)).has(asset)).toBe(false);
    await expect(editor(peer)).toContainText('Existing local edit.');
    await expect(editor(peer)).toContainText('Edit by the other author.');

    await editor(page).press('Control+y');
    await expect(line(peer, figureOpen)).toHaveCount(1);
    expect((await sources(peer)).get(asset)).toEqual(image);
    await expect(editor(peer)).toContainText('Edit by the other author.');

    await editor(page).press('Control+z');
    await expect(line(peer, figureOpen)).toHaveCount(0);
    expect((await sources(peer)).has(asset)).toBe(false);
    const folder = peer.locator('[data-tree-path="figures"] > .latex-tree-row-bar > [data-tree-select]');
    await drop(peer, folder, [{ name: asset.split('/').at(-1), type: 'image/png', bytes: occupied }]);
    const authorFolder = page.locator('[data-tree-path="figures"] > .latex-tree-row-bar > [data-tree-select]');
    if (await authorFolder.getAttribute('aria-expanded') === 'false') await authorFolder.click();
    await expect(page.locator('.latex-file-row[title="' + asset + '"]')).toBeVisible();
    expect((await sources(page)).get(asset)).toEqual(occupied);
    await editor(page).press('Control+y');
    await expect(page.getByText(conflict, { exact: true })).toBeVisible();
    await expect(line(page, figureOpen)).toHaveCount(0);
    expect((await sources(page)).get(asset)).toEqual(occupied);
    await button(page.getByRole('alert').filter({ hasText: conflict }), 'Dismiss file message').click();
    await expect(page.getByText(conflict, { exact: true })).toBeHidden();

    await choosePart(peer);
    await goToLine(page, 4);
    await pasteFixture(page, image);
    await expect(line(page, figureOpen)).toHaveCount(1);
    await expect(line(peer, figureOpen)).toHaveCount(1);
    // Remote cursor widgets can render inside the empty braces.
    await goToText(peer, '\\caption{');
    await editor(peer).press('End');
    await editor(peer).press('ArrowLeft');
    await peer.keyboard.insertText('Peer caption kept');
    await expect(line(page, 'Peer caption kept')).toHaveCount(1);
    await editor(page).press('Control+z');
    await expect(page.getByText(conflict, { exact: true })).toBeVisible();
    const final = await sources(page);
    const [newAsset] = figurePaths(asText(final, chapter));
    expect(newAsset).not.toBe(asset);
    expect(final.get(newAsset)).toEqual(image);
    expect(final.get(asset)).toEqual(occupied);
    expect(asText(final, chapter)).toContain('\\caption{Peer caption kept}');
    expect(asText(final, chapter)).toContain('Edit by the other author.');
    expect(asText(final, chapter)).toContain('Existing local edit.');
    expect(rejected).toEqual([]);
    expect(peerRejected).toEqual([]);
    await witness(info, 'peer-undo-redo', {
      standardLiveRelay: true, positiveUndoAndRedo: true,
      captionRemainsInFigure: true, blockedPeerAssetReplacement: asset, retainedNewAsset: newAsset,
      existingLocalAndDisjointPeerEditsRetained: true,
    });
  } finally {
    await peerContext.close();
  }
});

test('compiles a placed figure from the directory of a second TeX root', async ({ page, context, baseURL }, info) => {
  const rejected = await localHttp(context, baseURL);
  const secondRoot = 'response/rebuttal.tex';
  const manuscript = ['\\documentclass{article}', '\\begin{document}', 'Response only.', '\\end{document}', ''].join('\n');
  const project = study({ files: { [secondRoot]: manuscript } });
  const image = png(37, 19, 137);
  await start(page, baseURL, project, 'source-figure-response');
  const entry = page.locator('.latex-file-row[title="' + secondRoot + '"]');
  if (!await entry.isVisible()) await page.locator('[data-tree-path="response"] > .latex-tree-row-bar > [data-tree-select]').click();
  await expect(entry).toBeVisible();
  await entry.click();
  await expect(editor(page)).toHaveAttribute('aria-label', secondRoot);
  await goToText(page, 'Response only.');
  await pasteFixture(page, image);
  const notice = page.locator('.latex-source-image-notice');
  await expect(notice.getByRole('status')).toHaveText('Figure inserted');
  await button(notice, 'Add graphicx').click();
  const files = await sources(page);
  const [relative] = figurePaths(asText(files, secondRoot));
  expect(files.get('response/' + relative)).toEqual(image);
  expect(asText(files, secondRoot)).toContain('\\usepackage{graphicx}');
  expect(asText(files, 'main.tex')).toBe(project.files['main.tex']);
  await button(page.locator('.latex-trial-shortcuts'), 'Trial compile this file').click();
  const trial = page.getByRole('dialog', { name: 'Trial compile a document' });
  const download = button(trial, 'Download trial PDF');
  await expect(download).toBeEnabled({ timeout: 65_000 });
  const rendered = await downloaded(page, () => download.click());
  expect(await imageSizes(rendered)).toContainEqual([37, 19]);
  expect(rejected).toEqual([]);
  await witness(info, 'secondary-root-image', { secondRoot, relative, imageSizes: await imageSizes(rendered), mainUnchanged: true });
});

test('fits the Arabic source drag target and native paste result in a narrow editor', async ({ page, context, baseURL }, info) => {
  const rejected = await localHttp(context, baseURL);
  await page.setViewportSize({ width: 390, height: 780 });
  await start(page, baseURL, study({ packages: '\\usepackage{graphicx}' }), 'narrow-source-image', {
    language: 'ar', chooser: 'اختر مشروع LaTeX', projects: 'فتح قائمة المشاريع',
  });
  const image = png(31, 12, 114);
  const target = line(page, 'The independent source image experiment.');
  const transfer = await makeTransfer(page, [{ name: 'arabic-calibration.png', type: 'image/png', bytes: image }]);
  const hint = page.locator('.latex-source-image-drop-hint');
  try {
    await dragEvent(target, 'dragenter', transfer);
    await dragEvent(target, 'dragover', transfer);
    await expect(hint).toBeInViewport();
    await expect(hint).toContainText('أفلِت ملفًا في');
    await expect(hint).toContainText(new Intl.NumberFormat('ar').format(1));
    await expect(hint).toContainText('figures/');
    await dragEvent(target, 'dragleave', transfer);
    await expect(hint).toBeHidden();
  } finally {
    await transfer.dispose();
  }
  await target.click();
  await editor(page).press('End');
  await nativeClipboard(page, context, baseURL, image);
  const notice = page.locator('.latex-source-image-notice');
  await expect(notice.getByRole('status')).toHaveText('أُدرج الشكل');
  await expect(notice).toBeInViewport();
  await expect.poll(() => captionPosition(page)).toEqual({ active: true, collapsed: true, row: caption, before: '\\caption{' });
  const dimensions = await notice.evaluate(element => {
    const asset = element.querySelector('.latex-source-image-files bdi');
    const source = element.closest('.latex-source');
    const bounds = element.getBoundingClientRect();
    return {
      paneDirection: getComputedStyle(source).direction, noticeDirection: getComputedStyle(element).direction,
      assetDirection: getComputedStyle(asset).direction, assetPath: asset.textContent,
      sourceDirection: getComputedStyle(source.querySelector('.cm-content')).direction,
      left: bounds.left, right: bounds.right, viewport: document.documentElement.clientWidth, deviceWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
    };
  });
  expect(dimensions).toMatchObject({
    paneDirection: 'rtl', noticeDirection: 'rtl', assetDirection: 'ltr', sourceDirection: 'ltr', deviceWidth: 390,
  });
  expect(dimensions.assetPath).toMatch(/^figures\/paste-\d{4}-\d+\.png$/u);
  expect(dimensions.left).toBeGreaterThanOrEqual(-1);
  expect(dimensions.right).toBeLessThanOrEqual(dimensions.viewport + 1);
  expect(dimensions.documentWidth).toBeLessThanOrEqual(dimensions.viewport + 1);
  expect(rejected).toEqual([]);
  await witness(info, 'arabic-narrow-source-image', { ...dimensions, trustedClipboardEvent: true, captionCaret: true });
  await page.screenshot({ path: info.outputPath('arabic-narrow-source-image.png') });
});
