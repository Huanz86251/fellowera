import { expect, test } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { openProjectArchive } from '../../src/latex/archive.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });

function simulateOnlineState(page) {
  // Exercise recovery for an online browser even inside a loopback-only network namespace.
  return page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { configurable: true, value: true }));
}

async function openCompactDrawing(page) {
  const header = page.getByRole('banner');
  await header.locator('summary').filter({ hasText: /^Tools$/u }).click();
  await button(header, 'Diagram Studio').click();
}

async function dropFiles(target, files) {
  await target.evaluate((element, files) => {
    const dataTransfer = new DataTransfer();
    for (const { name, contents } of files) dataTransfer.items.add(new File([contents], name, { type: 'text/plain' }));
    for (const type of ['dragenter', 'dragover', 'drop']) {
      element.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
  }, files);
}

test('opens dropped Documents and Diagram Studio files with local intake controls', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('./en.html');
  const header = page.getByRole('banner');
  for (const label of ['Open file', 'Paste text', 'Import file']) await expect(button(header, label)).toHaveCount(0);
  await expect(button(page, 'Paste text')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Choose a file/u })).toBeVisible();

  await dropFiles(page.getByRole('main'), [{ name: 'Dropped notes.json', contents: '{"item":"on device"}' }]);
  await expect(page.getByRole('heading', { name: 'Dropped notes', exact: true })).toBeVisible();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page.getByRole('main'), 'Open file').click()]);
  await chooser.setFiles({ name: 'Replacement.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await expect(page.getByRole('heading', { name: 'Replacement', exact: true })).toBeVisible();

  await openCompactDrawing(page);
  await expect(button(page.getByRole('main'), 'Open drawing file')).toBeVisible();
  await dropFiles(page.getByRole('main'), [{ name: 'Local flow.mmd', contents: 'flowchart TD\nA[Open] --> B[Review]\n' }]);
  await expect(page.getByRole('dialog', { name: 'Build from text' }).getByText('Local flow.mmd')).toBeVisible();
});

test('keeps the open document when the drawing tools fail to start', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await simulateOnlineState(page);
  const source = '{"reference":"00017"}';
  await page.goto('./en.html');
  await dropFiles(page.getByRole('main'), [{ name: 'Original notes.json', contents: source }]);
  const original = page.getByRole('heading', { name: 'Original notes', exact: true });
  await expect(original).toBeVisible();

  const requested = Promise.withResolvers();
  const finish = Promise.withResolvers();
  // A built page can fetch the entry for both preload and dynamic import.
  await page.route(/\/(?:assets\/DrawingHub-[\w-]+\.js|src\/diagram\/DrawingHub\.jsx)(?:\?.*)?$/, async (route) => {
    requested.resolve();
    await finish.promise;
    await route.fulfill({ status: 503, body: 'Drawing tools temporarily unavailable' });
  });
  try {
    await openCompactDrawing(page);
    await requested.promise;
    await expect(original).toBeVisible();
  } finally { finish.resolve(); }

  const notice = page.getByRole('complementary', { name: 'Diagram Studio', exact: true });
  await expect(notice.getByRole('alert')).toHaveText('Diagram Studio could not load.');
  await expect(original).toBeVisible();
  const siteRecovery = page.getByRole('complementary', { name: 'Site recovery', exact: true });
  await expect(siteRecovery.getByRole('link', { name: 'Open site recovery', exact: true })).toBeVisible();
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 900 });
    const [drawingNotice, recoveryNotice] = await Promise.all([notice.boundingBox(), siteRecovery.boundingBox()]);
    expect(drawingNotice.y + drawingNotice.height).toBeLessThanOrEqual(recoveryNotice.y);
  }
  const [drawing] = await Promise.all([context.waitForEvent('page'),
    notice.getByRole('link', { name: 'Open in a new tab', exact: true }).click()]);
  await expect(drawing).toHaveURL(new URL('./diagram-editor-en.html?tool=diagram&view=projects', baseURL).href);
  await expect(button(drawing, 'Open drawing file')).toBeVisible();
  await expect(original).toBeVisible();
  const [saved] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
  expect(await readFile(await saved.path(), 'utf8')).toBe(source);
});

test('retries a local sample without dismissing site recovery', async ({ page }) => {
  await simulateOnlineState(page);
  let restored = false;
  const attempts = [];
  await page.route(/\/assets\/workbook-pdf-[\w-]+\.js(?:\?|$)/u, (route) => {
    attempts.push(new URL(route.request().url()).searchParams.has('strata-retry'));
    return restored ? route.continue() : route.fulfill({ status: 503, body: 'Local fixture decline' });
  });
  await page.goto('./pdf-to-excel-en.html');
  await button(page, 'Try an example').click();
  const notice = page.getByRole('complementary', { name: 'Could not open file', exact: true });
  const recovery = page.getByRole('complementary', { name: 'Site recovery', exact: true });
  await expect(notice.getByRole('alert')).toContainText('Could not open the example');
  await expect(recovery.getByRole('link', { name: 'Open site recovery' })).toBeVisible();
  restored = true;
  await button(notice, 'Retry').click();
  await expect(page.getByRole('dialog', { name: 'PDF to Excel', exact: true }).getByText('stock-table.pdf')).toBeVisible();
  expect(attempts).toEqual([false, true]);
});

test('handles pasted text from the dedicated JSON page', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const source = '{"number":9007199254740993,"code":"0017"}';
  const paste = () => page.evaluate((text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    return event.defaultPrevented;
  }, source);

  await page.goto('./en.html');
  await expect(page.getByRole('button', { name: /^Choose a file/u })).toBeVisible();
  expect(await paste()).toBe(false);

  await page.goto('./pdf-editor-en.html');
  await expect(button(page, 'Choose PDF')).toBeVisible();
  expect(await paste()).toBe(false);

  await page.goto('./json-viewer-en.html');
  await button(page, 'Paste JSON').click();
  const documentPaste = page.getByRole('dialog', { name: 'Paste new content', exact: true });
  await expect(documentPaste.getByLabel('Pasted content')).toBeFocused();
  await expect(documentPaste.getByText('Auto-detect', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(documentPaste).toBeHidden();
  expect(await paste()).toBe(true);
  await expect(page.getByRole('heading', { name: /^Pasted content JSON \d{4}-\d{2}-\d{2}/u })).toBeVisible();
  const [saved] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
  expect(await readFile(await saved.path(), 'utf8')).toBe(source);
  expect(await paste()).toBe(true);
  await expect(page.getByRole('navigation', { name: 'Open documents' }).getByRole('button')).toHaveCount(2);
  expect(pageErrors).toEqual([]);
});

test('shows an inventory preview, comparison and reading size without opening a menu', async ({ page }) => {
  await page.goto('./json-viewer-en.html');
  await page.getByLabel('Choose JSON file').setInputFiles({
    name: 'inventory.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      count: 200, items: Array.from({ length: 200 }, (_, index) => ({ title: 'Inventory item ' + (index + 1) })),
      matches: ['Independent collection'],
    })),
  });
  const tree = page.getByLabel('JSON tree');
  await expect(tree.getByText('Inventory item 1', { exact: true })).toBeVisible();
  await expect(tree.locator('.tree-node > .tree-row').filter({ hasText: 'Inventory item' })).toHaveCount(3);
  await expect(tree.getByText('Independent collection')).toHaveCount(0);
  await expect(button(tree, 'Collapse items')).toHaveAttribute('aria-expanded', 'true');
  await button(tree, 'Collapse items').click();
  await expect(tree.getByText('Inventory item 1', { exact: true })).toHaveCount(0);
  const textSize = page.getByRole('group', { name: 'Reading font size' });
  await button(textSize, 'Increase reading font size').click();
  await expect(textSize.locator('output')).toContainText('18');
  const compare = button(page, 'Compare differences');
  await compare.click();
  await expect(page.getByRole('dialog', { name: 'Compare differences' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(compare).toBeFocused();
});

test('starts with record fields and keeps a filtered edit and keyboard focus through download and paste', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.originalExportRequests = 0;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', (event) => {
          if (event.data.id !== this.firstExport || !(event.data.value instanceof Blob)) return;
          // Hold the real output while testing the busy control and the open document.
          event.stopImmediatePropagation();
          window.releaseOriginalExport = () => this.onmessage(event);
        });
      }
      postMessage(message, ...args) {
        if (message.action === 'export') {
          window.originalExportRequests += 1;
          this.firstExport ??= message.id;
        }
        return super.postMessage(message, ...args);
      }
    };
  });
  await page.goto('./jsonl-viewer-en.html');
  const source = '{"title":"Front desk","status":"ready"}\n{"title":"Picking list","status":"queued","note":"before"}\n';
  await page.getByLabel('Choose JSONL/NDJSON file').setInputFiles({
    name: 'draft.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(source),
  });
  const work = page.locator('.reader-document-view:not([hidden])');
  const mode = work.getByRole('group', { name: 'Reading view' });
  await expect(button(mode, 'Read item by item')).toHaveAttribute('aria-pressed', 'true');
  await expect(work.getByLabel('JSON tree')).toContainText('Front desk');
  const rail = work.getByRole('complementary', { name: 'File navigation' });
  const find = rail.getByRole('textbox');
  const clipboard = (text) => page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await find.focus();
  await clipboard('Picking list');
  await page.keyboard.press('Control+v');
  await expect(find).toHaveValue('Picking list');
  await page.keyboard.press('Enter');
  await expect(rail.getByText('Matching records (1)')).toBeVisible();
  await rail.getByRole('button', { name: /Picking list/ }).click();
  await button(work.getByLabel('JSON tree'), 'note').click();
  const detail = work.getByRole('complementary', { name: 'Selected content' });
  await button(detail, 'Edit').click();
  const text = page.getByRole('textbox', { name: 'Text value' });
  await text.fill('');
  await clipboard('saved locally');
  await text.focus();
  await page.keyboard.press('Control+v');
  await expect(text).toHaveValue('saved locally');
  await button(page, 'Apply edit').click();
  await expect(work.getByLabel('JSON tree')).toContainText('saved locally');

  await clipboard('{"title":"Another record","count":3}');
  const tabs = page.getByRole('navigation', { name: 'Open documents' });
  const paper = work.getByRole('region', { name: 'Document content' });
  const download = button(page, 'Download copy');
  await download.focus();
  const originalPaper = await paper.boundingBox();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => typeof window.releaseOriginalExport)).toBe('function');
  await expect(download).toBeDisabled();
  await expect(download).toBeFocused();
  expect(await paper.boundingBox()).toEqual(originalPaper);
  await expect(detail).toContainText('saved locally');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+v');
  await expect(tabs).toHaveCount(0);
  expect(await page.evaluate(() => window.originalExportRequests)).toBe(1);
  const [firstCopy] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => window.releaseOriginalExport())]);
  const editedSource = source.replace('"before"', '"saved locally"');
  expect(firstCopy.suggestedFilename()).toBe('draft.edited.jsonl');
  expect(await readFile(await firstCopy.path(), 'utf8')).toBe(editedSource);
  await expect(download).toBeEnabled();
  await expect(download).toBeFocused();

  await page.keyboard.press('Control+v');
  await expect(tabs.getByRole('button')).toHaveCount(2);
  await expect(work.getByLabel('JSON tree')).toContainText('Another record');
  await page.getByRole('banner').getByRole('link', { name: 'FellowEra', exact: true }).click();
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await expect(discard).toBeVisible();
  await button(discard, 'Keep editing').click();
  await tabs.getByRole('button', { name: /draft\.jsonl/ }).click();
  await expect(rail.getByText('Matching records (1)')).toBeVisible();
  await expect(find).toHaveValue('Picking list');
  await expect(work.locator('.reader-location')).toContainText('note');
  await expect(work.getByLabel('JSON tree')).toContainText('saved locally');
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  const [copy] = await Promise.all([page.waitForEvent('download'), download.click()]);
  expect(copy.suggestedFilename()).toBe('draft.edited.jsonl');
  expect(await readFile(await copy.path(), 'utf8')).toBe(editedSource);
});

test('returns focus to the paste button after canceling a large paste', async ({ page, context }) => {
  await context.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options);
        this.addEventListener('message', (event) => {
          if (this.pasteRequest === undefined || event.data?.id !== this.pasteRequest || !event.data.value) return;
          this.pasteRequest = undefined;
          event.stopImmediatePropagation();
          window.preparedPasteMode = event.data.value.mode;
          window.releasePasteReply = () => this.dispatchEvent(new MessageEvent('message', { data: event.data }));
        });
      }
      postMessage(message, ...args) {
        if (message?.action === 'open' && message.payload?.clipboardAlternate) this.pasteRequest = message.id;
        return super.postMessage(message, ...args);
      }
    };
  });
  await page.goto('./json-viewer-en.html');
  await page.getByLabel('Choose JSON file', { exact: true }).setInputFiles({
    name: 'Kept draft.json', mimeType: 'application/json', buffer: Buffer.from('{"note":"before","id":9007199254740993125}'),
  });
  const work = page.locator('.reader-document-view:not([hidden])');
  const inspector = work.getByRole('complementary', { name: 'Selected content', exact: true });
  await button(work.getByLabel('JSON tree'), 'note').click();
  await button(inspector, 'Edit').click();
  await page.getByLabel('Text value', { exact: true }).fill('Kept café 茶');
  await button(page, 'Apply edit').click();
  await expect(page.getByLabel('Text value', { exact: true })).toHaveCount(0);
  await expect(inspector).toContainText('Kept café 茶');

  const pastedText = ['漢', '字'].map((text) => JSON.stringify({ note: text.repeat(510_000) })).join('\n');
  async function cancelPaste(view, trigger) {
    await trigger.press('Enter');
    const paste = view.getByRole('dialog', { name: 'Paste new content', exact: true });
    await paste.getByLabel('Pasted content', { exact: true }).fill(pastedText);
    await button(paste, 'Open pasted content').press('Enter');
    await expect.poll(() => view.evaluate(() => window.preparedPasteMode)).toBe('lines');
    await button(view, 'Cancel opening file').press('Enter');
    await expect(trigger).toBeFocused();
    await view.evaluate(() => window.releasePasteReply());
    await expect(trigger).toBeFocused();
  }
  await cancelPaste(page, button(work, 'Paste new content'));
  await expect(work.locator('.reader-location')).toContainText('note');
  await expect(inspector).toContainText('Kept café 茶');
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Open documents', exact: true })).toHaveCount(0);

  const landing = await context.newPage();
  await landing.goto('./json-viewer-en.html');
  await cancelPaste(landing, button(landing, 'Paste JSON'));
  await expect(button(landing, 'Choose JSON file')).toBeVisible();
  await landing.close();
});

test('opens large UTF-8 JSONL clipboard text and downloads the same records', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('./json-viewer-en.html');
  await page.getByLabel('Choose JSON file').setInputFiles({
    name: 'draft.json', mimeType: 'application/json', buffer: Buffer.from('{"title":"Kept draft"}'),
  });
  const work = page.locator('.reader-document-view:not([hidden])');
  await expect(work.getByLabel('JSON tree')).toContainText('Kept draft');

  const first = '{"title":"出庫一","note":"' + '漢'.repeat(510_000) + '"}';
  const last = '{"title":"出庫二","note":"' + '字'.repeat(510_000) + '","id":9007199254740993125}';
  const source = first + '\n' + last;
  await page.evaluate((value) => navigator.clipboard.writeText(value), source);
  await page.getByRole('heading', { name: 'draft', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+v');
  const tabs = page.getByRole('navigation', { name: 'Open documents' });
  const pastedName = /^Pasted content JSONL \d{4}-\d{2}-\d{2}.*\.jsonl$/u;
  await expect(tabs.getByRole('button', { name: pastedName })).toHaveAttribute('aria-current', 'true');
  await expect(page.getByText('Detected multiple JSONL records', { exact: true })).toBeVisible();
  const rail = work.getByRole('complementary', { name: 'File navigation' });
  await rail.getByRole('button', { name: /出庫二/u }).click();
  await expect(work.getByLabel('JSON tree')).toContainText('9007199254740993125');
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
  expect(download.suggestedFilename()).toMatch(pastedName);
  const downloadedBytes = await readFile(await download.path());
  expect(downloadedBytes).toEqual(Buffer.from(source));

  await button(tabs, 'draft.json').click();
  await expect(work.getByLabel('JSON tree')).toContainText('Kept draft');
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file').setInputFiles({
    name: download.suggestedFilename(), mimeType: 'application/x-ndjson', buffer: downloadedBytes,
  });
  await expect(work.getByLabel('JSON tree')).toContainText('出庫一');
  await rail.getByRole('button', { name: /出庫二/u }).click();
  await expect(work.getByLabel('JSON tree')).toContainText('9007199254740993125');
});

test('suggests literal dollar fields when filtering and sorting JSONL', async ({ page }) => {
  const records = [
    '{"id":"0071","$":"ready","$schema":"zeta","meta":{"$":7},"$steps":{"$rank":2}}',
    '{"id":"0004","$schema":"excluded","meta":{"$":9},"$steps":{"$rank":3}}',
    '{"id":"0026","$":"ready","$schema":"alpha","meta":{"$":1},"$steps":{"$rank":1}}',
  ];
  const picker = page.getByLabel('Choose JSONL/NDJSON file', { exact: true });
  await page.goto('./jsonl-viewer-en.html');
  await picker.setInputFiles({ name: 'checkpoints.jsonl', mimeType: 'application/x-ndjson',
    buffer: Buffer.from(records.join('\n') + '\n') });
  const rail = page.getByRole('complementary', { name: 'File navigation' });
  const filter = page.getByRole('dialog', { name: 'Filter what you see', exact: true });
  const option = (dialog, label) => dialog.locator('datalist option[label=' + JSON.stringify(label) + ']');
  async function filterExists(path, expected) {
    await filter.getByLabel('Field', { exact: true }).fill(path);
    await filter.getByLabel('Condition', { exact: true }).selectOption('exists');
    await button(filter, 'Apply filters').click();
    await expect(rail.getByText('Matching records (' + expected + ')', { exact: true })).toBeVisible();
  }
  await button(rail, 'Filter').click();
  await filterExists('$', 3);
  await button(rail, 'Filter').click();
  const literal = option(filter, '$');
  await expect(literal).toHaveAttribute('value', '$.$');
  for (const [label, path] of [['id', 'id'], ['meta › $', 'meta.$'], ['$steps › $rank', '$.$steps.$rank']]) {
    await expect(option(filter, label)).toHaveAttribute('value', path);
  }
  await filterExists(await literal.getAttribute('value'), 2);

  await button(rail, 'Sort').click();
  const order = page.getByRole('dialog', { name: 'Choose a record order', exact: true });
  const schema = option(order, '$schema');
  await expect(schema).toHaveAttribute('value', '$.$schema');
  await order.getByLabel('Sort by field', { exact: true }).fill(await schema.getAttribute('value'));
  await button(order, 'Apply order').click();
  const visible = rail.locator('button.rail-item');
  await expect(visible.first()).toContainText('0026');
  await expect(visible.last()).toContainText('0071');
  await button(page, 'Download another format').click();
  const exporter = page.getByRole('dialog', { name: 'Download another format', exact: true });
  await expect(exporter.getByLabel('Scope', { exact: true })).toHaveValue('results');
  await exporter.getByLabel('File format', { exact: true }).selectOption('jsonl');
  const [download] = await Promise.all([page.waitForEvent('download'), button(exporter, 'Create download').click()]);
  const buffer = await readFile(await download.path());
  expect(buffer).toEqual(Buffer.from(records[2] + '\n' + records[0] + '\n'));

  await page.goto('./jsonl-viewer-en.html');
  await picker.setInputFiles({ name: download.suggestedFilename(), mimeType: 'application/x-ndjson', buffer });
  await expect(visible).toHaveCount(2);
  await expect(visible.first()).toContainText('0026');
  await expect(visible.last()).toContainText('0071');
});

test('sorts filtered JSONL by a literal pointer with a trailing space', async ({ page }) => {
  const records = [
    '{"id":"0007","phase":"ready","rank":1,"rank ":30,"count":9007199254740993199}',
    '{"id":"0011","phase":"ready","rank":9,"rank ":10}',
    '{"id":"0042","phase":"ready","rank":5,"rank ":20}',
    '{"id":"9999","phase":"hold","rank":0,"rank ":0}',
  ];
  const original = Buffer.from('\uFEFF' + records.join('\r\n') + '\r\n');
  const picker = page.getByLabel('Choose JSONL/NDJSON file', { exact: true });
  await page.goto('./jsonl-viewer-en.html');
  await picker.setInputFiles({ name: 'ranking.jsonl', mimeType: 'application/x-ndjson', buffer: original });
  const rail = page.getByRole('complementary', { name: 'File navigation' });
  await button(rail, 'Filter').click();
  const filter = page.getByRole('dialog', { name: 'Filter what you see', exact: true });
  await filter.getByLabel('Field', { exact: true }).fill('phase');
  await filter.getByLabel('Value', { exact: true }).fill('ready');
  await button(filter, 'Apply filters').click();
  await expect(rail.getByText('Matching records (3)', { exact: true })).toBeVisible();

  await button(rail, 'Sort').click();
  const order = page.getByRole('dialog', { name: 'Choose a record order', exact: true });
  const field = order.getByLabel('Sort by field', { exact: true });
  await field.fill('/rank ');
  await expect(field).toHaveValue('/rank ');
  await button(order, 'Apply order').click();
  const rows = rail.locator('button.rail-item strong');
  await expect(rows).toHaveText(['id = 0011', 'id = 0042', 'id = 0007']);

  await button(page, 'Download another format').click();
  const exporter = page.getByRole('dialog', { name: 'Download another format', exact: true });
  await expect(exporter.getByLabel('Scope', { exact: true })).toHaveValue('results');
  await exporter.getByLabel('File format', { exact: true }).selectOption('jsonl');
  const [download] = await Promise.all([page.waitForEvent('download'), button(exporter, 'Create download').click()]);
  const buffer = await readFile(await download.path());
  expect(buffer).toEqual(Buffer.from([records[1], records[2], records[0]].join('\n') + '\n'));
  await page.goto('./jsonl-viewer-en.html');
  await picker.setInputFiles({ name: download.suggestedFilename(), mimeType: 'application/x-ndjson', buffer });
  await expect(rows).toHaveText(['id = 0011', 'id = 0042', 'id = 0007']);
});

test('shows late additions and removals after comparing two pasted JSON documents', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('./json-diff-en.html');
  await button(page, 'Paste JSON').click();
  const intake = page.getByRole('dialog', { name: 'Paste new content', exact: true });
  const keys = Array.from({ length: 1001 }, (_, index) => 'field' + index);
  const original = Object.fromEntries(keys.map((key, index) => [key, index]));
  const revised = Object.fromEntries(keys.map((key, index) => [key, index + 1]));
  original.removed = 'from the earlier draft';
  revised.added = 'from the revised draft';
  async function paste(input, data) {
    const text = JSON.stringify(data);
    await page.evaluate((value) => navigator.clipboard.writeText(value), text);
    await input.press('ControlOrMeta+v');
    await expect(input).toHaveValue(text);
  }

  await paste(intake.getByLabel('Pasted content', { exact: true }), original);
  await button(intake, 'Open pasted content').click();
  const diff = page.getByRole('dialog', { name: 'Compare differences', exact: true });
  await paste(diff.getByRole('textbox', { name: 'Paste JSON', exact: true }), revised);
  await button(diff, 'Compare').click();
  const categories = diff.getByRole('group', { name: 'Filter by difference', exact: true });
  const rows = diff.locator('tbody tr');
  const limit = diff.getByText('Showing the first 1,000 differences.', { exact: true });
  await expect(button(categories, 'All 1,003')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(1000);
  await expect(limit).toBeVisible();

  await button(categories, 'Added 1').click();
  await expect(rows).toHaveCount(1);
  await expect(rows.getByRole('rowheader')).toContainText('$.added');
  await expect(rows.getByRole('cell')).toHaveText(['Absent', 'from the revised draft']);
  await expect(limit).toHaveCount(0);

  await button(categories, 'Removed 1').click();
  await expect(rows).toHaveCount(1);
  await expect(rows.getByRole('rowheader')).toContainText('$.removed');
  await expect(rows.getByRole('cell')).toHaveText(['from the earlier draft', 'Absent']);
  await expect(limit).toHaveCount(0);

  await button(categories, 'Changed 1,001').click();
  await expect(rows).toHaveCount(1000);
  await expect(limit).toBeVisible();
});

test('shows the part of a long JSON string that changed in the comparison table', async ({ page }) => {
  await page.goto('./json-diff-en.html');
  const prefix = 'Shared inventory description. '.repeat(18);
  const tail = ' The rest of the entry stays in place.'.repeat(6);
  const original = JSON.stringify({ instructions: prefix + 'North depot' + tail, label: 'Open' });
  const revised = JSON.stringify({ instructions: prefix + 'South depot' + tail, label: 'Closed' });
  await page.getByLabel('Choose JSON file').setInputFiles({
    name: 'Original.json', mimeType: 'application/json', buffer: Buffer.from(original),
  });
  const diff = page.getByRole('dialog', { name: 'Compare differences', exact: true });
  await diff.getByRole('textbox', { name: 'Paste JSON', exact: true }).fill(revised);
  await button(diff, 'Compare').click();
  const row = diff.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /\$\.instructions/u }) });
  await expect(row.getByRole('cell').first()).toContainText('North depot');
  await expect(row.getByRole('cell').last()).toContainText('South depot');
  const short = diff.getByRole('row').filter({ has: page.getByRole('rowheader', { name: /\$\.label/u }) });
  await expect(short.getByRole('cell')).toHaveText(['Open', 'Closed']);
});

test('identifies scalar type changes while preserving JSON comparison values in English and Arabic', async ({ page }) => {
  const ar = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8')).messages;
  const escaped = 'نص "مقتبس" \\ مسار\t& <tag>\n  نهاية  ';
  const long = 'حقل نصي طويل '.repeat(18) + 'last';
  const original = '{"count":42,"enabled":false,"retired":null,"reverse":"42","escaped":0,"long":true,"label":"Draft","equivalent":7.0}';
  const compared = '{"count":"42","enabled":"false","retired":"null","reverse":42,"escaped":' + JSON.stringify(escaped) +
    ',"long":' + JSON.stringify(long) + ',"label":"Ready","equivalent":7e0}';
  const expected = [
    ['count', ['number', 'string'], ['42', '42']],
    ['enabled', ['boolean', 'string'], ['false', 'false']],
    ['retired', ['null', 'string'], ['null', 'null']],
    ['reverse', ['string', 'number'], ['42', '42']],
    ['escaped', ['number', 'string'], ['0', escaped]],
    ['long', ['boolean', 'string'], ['true', long.slice(0, 150) + '…']],
    ['label', [], ['Draft', 'Ready']],
  ];
  for (const locale of ['en', 'ar']) {
    const tr = (key) => locale === 'ar' ? ar[key] : key;
    await page.goto('./json-diff-' + locale + '.html');
    await page.getByLabel(tr('Choose JSON file'), { exact: true }).setInputFiles({
      name: 'Original.json', mimeType: 'application/json', buffer: Buffer.from(original),
    });
    const diff = page.getByRole('dialog', { name: tr('Compare differences'), exact: true });
    await expect(diff).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
    await diff.locator('input[type=file]').setInputFiles({
      name: 'Compared.json', mimeType: 'application/json', buffer: Buffer.from(compared),
    });
    const rows = diff.locator('tbody tr');
    await expect(rows).toHaveCount(expected.length);
    for (const [index, [path, types, values]] of expected.entries()) {
      const row = rows.nth(index);
      await expect(row.getByRole('rowheader').locator('bdi')).toHaveText('$.' + path);
      const cells = row.getByRole('cell');
      await expect(cells.locator(':scope > .type-mark')).toHaveCount(types.length);
      for (const [side, type] of types.entries()) {
        const mark = cells.nth(side).locator(':scope > .type-mark');
        await expect(mark).toBeVisible();
        await expect(mark).toContainText(tr(type));
      }
      expect(await cells.locator(':scope > bdi').allTextContents()).toEqual(values);
    }

    await diff.getByRole('textbox', { name: tr('Paste JSON'), exact: true }).fill(original.replace('7.0', '7e0'));
    await button(diff, tr('Compare')).click();
    await expect(diff.getByText(tr('The values match'), { exact: true })).toBeVisible();
    await expect(rows).toHaveCount(0);
    await button(diff, tr('Close')).click();
    const [copy] = await Promise.all([page.waitForEvent('download'), button(page, tr('Download copy')).click()]);
    expect(await readFile(await copy.path())).toEqual(Buffer.from(original));
  }
});

test('recovers a JSONL table export that would replace an unpaired surrogate', async ({ page }) => {
  const records = [
    '{"id":"0001","reading":"A🚀Z"}',
    '{"id":"0002","reading":"A\\ud800Z"}',
    '{"id":"0003","reading":"A�Z"}',
  ];
  const original = Buffer.from('\uFEFF' + records.join('\r\n') + '\r\n');
  let downloads = 0;
  page.on('download', () => { downloads++; });
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'instrument.jsonl', mimeType: 'application/x-ndjson', buffer: original,
  });
  await button(page, 'Download another format').click();
  const exporter = page.getByRole('dialog', { name: 'Download another format', exact: true });
  const format = exporter.getByLabel('File format', { exact: true });
  const create = button(exporter, 'Create download');
  const error = exporter.getByRole('alert');
  for (const type of ['csv', 'xlsx']) {
    await format.selectOption(type);
    await create.click();
    await expect(error).toContainText('This conversion cannot preserve an unpaired UTF-16 surrogate. Choose different columns or export as JSON or JSONL.');
    await expect(error).toContainText('Record 2');
    await expect(error.locator('code')).toHaveText('$.reading');
    await expect(create).toBeEnabled();
  }
  expect(downloads).toBe(0);

  await exporter.getByLabel('Columns', { exact: false }).fill('id');
  const [xlsx] = await Promise.all([page.waitForEvent('download'), create.click()]);
  const { Workbook } = await import('../../src/spreadsheet/book.js');
  const { book, info } = await Workbook.open(new File([await readFile(await xlsx.path())], xlsx.suggestedFilename()));
  expect(info.width).toBe(1);
  expect([0, 1, 2, 3].map((row) => book.get(row, 0).raw)).toEqual(['id', '0001', '0002', '0003']);
  await expect(exporter).toBeHidden();

  await button(page, 'Download another format').click();
  await format.selectOption('jsonl');
  const [jsonl] = await Promise.all([page.waitForEvent('download'), create.click()]);
  expect(await readFile(await jsonl.path())).toEqual(Buffer.from(records.join('\n') + '\n'));
  await expect(exporter).toBeHidden();
  const [copy] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
  expect(await readFile(await copy.path())).toEqual(original);
});

test('keeps selected JSONL array records whole in downloaded JSON and JSONL', async ({ page }, proof) => {
  const array = '[9007199254740993125,0]';
  const empty = '[]';
  const control = '{"id":"0007","values":[false,null]}';
  const source = Buffer.from('\uFEFF' + [array, empty, control].join('\r\n') + '\r\n');
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file').setInputFiles({
    name: 'array-records.jsonl', mimeType: 'application/x-ndjson', buffer: source,
  });
  const rail = page.getByRole('complementary', { name: 'File navigation' });
  await button(rail, 'Filter').click();
  const filter = page.getByRole('dialog', { name: 'Filter what you see', exact: true });
  await filter.getByLabel('Record status').selectOption('valid');
  await button(filter, 'Apply filters').click();
  await expect(rail.getByText('Matching records (3)')).toBeVisible();

  async function convert(record, format, name) {
    const selected = rail.getByRole('button', { name: new RegExp('Record ' + record + '$', 'u') });
    await selected.click();
    await expect(selected).toHaveAttribute('aria-current', 'true');
    await button(page, 'Download another format').click();
    const exporter = page.getByRole('dialog', { name: 'Download another format', exact: true });
    const scope = exporter.getByLabel('Scope', { exact: true });
    await expect(scope).toHaveValue('results');
    await scope.selectOption('selection');
    await exporter.getByLabel('File format', { exact: true }).selectOption(format);
    const [download] = await Promise.all([page.waitForEvent('download'), button(exporter, 'Create download').click()]);
    const path = proof.outputPath(name);
    await download.saveAs(path);
    await expect(exporter).toBeHidden();
    return readFile(path, 'utf8');
  }

  expect(await convert(2, 'jsonl', 'empty-record.jsonl')).toBe(empty + '\n');
  expect(await convert(1, 'jsonl', 'array-record.jsonl')).toBe(array + '\n');
  expect(await convert(2, 'json', 'empty-record.json')).toBe('[\n' + empty + '\n]\n');
  expect(await convert(1, 'json', 'array-record.json')).toBe('[\n' + array + '\n]\n');

  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
  const originalCopy = proof.outputPath('original-copy.jsonl');
  await download.saveAs(originalCopy);
  expect(await readFile(originalCopy)).toEqual(source);
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file').setInputFiles(proof.outputPath('empty-record.jsonl'));
  await expect(rail.locator('.rail-item')).toHaveCount(1);
  await expect(rail.getByRole('button', { name: /Record 1$/u })).toHaveAttribute('aria-current', 'true');
});

test('downloads the displayed object item keys from a filtered JSONL branch', async ({ page }, proof) => {
  const cell = '{"Key":"shared","code":"00072","count":9}';
  const source = Buffer.from('\uFEFF{"status":"ready","team":{"A07":' + cell + ',"B19":' + cell +
    '}}\r\n{"status":"queued","team":{"excluded":{"code":"omit"}}}\r\n');
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file').setInputFiles({
    name: 'teams.jsonl', mimeType: 'application/x-ndjson', buffer: source,
  });
  const rail = page.getByRole('complementary', { name: 'File navigation' });
  await button(rail, 'Filter').click();
  const filter = page.getByRole('dialog', { name: 'Filter what you see', exact: true });
  await filter.getByLabel('Field', { exact: true }).fill('status');
  await filter.getByLabel('Value', { exact: true }).fill('ready');
  await button(filter, 'Apply filters').click();
  await expect(rail.getByText('Matching records (1)')).toBeVisible();
  await button(page.getByLabel('JSON tree'), 'team').click();
  await button(page.getByRole('complementary', { name: 'Selected content' }), 'Read this branch as a table').click();
  const table = page.locator('table.records');
  await expect(table.getByRole('columnheader', { name: 'Item', exact: true })).toBeVisible();
  await expect(table.getByRole('rowheader')).toHaveText(['A07', 'B19']);
  await expect(page.locator('.reader-location')).toContainText('team');

  async function save(button, name) {
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    const path = proof.outputPath(name);
    await download.saveAs(path);
    return readFile(path);
  }
  async function convert(format) {
    await button(page, 'Download another format').click();
    const exporter = page.getByRole('dialog', { name: 'Download another format', exact: true });
    const scope = exporter.getByLabel('Scope', { exact: true });
    await expect(scope).toHaveValue('results');
    await scope.selectOption('selection');
    await exporter.getByLabel('File format', { exact: true }).selectOption(format);
    const saved = await save(button(exporter, 'Create download'), 'team-selection.' + format);
    await expect(exporter).toBeHidden();
    return saved;
  }
  const csv = await convert('csv');
  const xlsx = await convert('xlsx');
  expect(await save(button(page, 'Download copy'), 'original-teams.jsonl')).toEqual(source);
  const rows = [['Key_2', 'Key', 'code', 'count'], ['A07', 'shared', '00072', '9'], ['B19', 'shared', '00072', '9']];
  expect(csv.toString('utf8')).toBe('\uFEFF' + rows.map((row) => row.join(',') + '\r\n').join(''));
  const { Workbook } = await import('../../src/spreadsheet/book.js');
  const { book, info } = await Workbook.open(new File([xlsx], 'team-selection.xlsx'));
  expect([info.height, info.width]).toEqual([3, 4]);
  expect(rows.map((cells, row) => cells.map((_, col) => book.get(row, col).raw))).toEqual(rows);
});

test('shows JSON comparison read progress and can stop and retry the same file', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        const held = [];
        this.addEventListener('message', (event) => {
          if (event.data.id !== this.firstComparison || event.data.progress?.phase === 'json-read') return;
          // Leave actual byte progress visible while holding the structural comparison messages.
          event.stopImmediatePropagation();
          held.push(event);
          if (event.data.value) window.releaseFirstComparison = () => { for (const update of held) this.onmessage(update); };
        });
      }
      postMessage(message, ...args) {
        if (message.action === 'diff' && !this.firstComparison) this.firstComparison = message.id;
        if (message.action === 'cancelOperation' && this.firstComparison) window.cancelledComparison = true;
        return super.postMessage(message, ...args);
      }
    };
  });

  await page.goto('./json-diff-en.html');
  await page.getByLabel('Choose JSON file').setInputFiles({
    name: 'Original.json', mimeType: 'application/json', buffer: Buffer.from('{"reference":17}'),
  });
  const diff = page.getByRole('dialog', { name: 'Compare differences', exact: true });
  await diff.locator('input[type=file]').setInputFiles({
    name: 'Revised.json', mimeType: 'application/json', buffer: Buffer.from('{"reference":21}'),
  });
  const progress = diff.getByRole('progressbar', { name: 'Reading file', exact: true });
  await expect(progress).toHaveJSProperty('position', -1);
  await expect(progress).toHaveAttribute('aria-valuetext', /^Elapsed /u);
  await expect.poll(() => page.evaluate(() => typeof window.releaseFirstComparison)).toBe('function');
  await button(diff, 'Stop').press('Enter');
  await expect(diff.getByRole('status').filter({ hasText: 'Stopped.' })).toBeVisible();
  const retry = button(diff, 'Retry');
  await expect(retry).toBeFocused();
  await expect(diff.getByText('Revised.json', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.cancelledComparison)).toBe(true);
  await page.evaluate(() => window.releaseFirstComparison());
  await expect(diff.getByRole('table')).toHaveCount(0);
  await retry.press('Enter');
  const table = diff.getByRole('table');
  await expect(table.getByRole('columnheader', { name: 'Original.json', exact: true })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Revised.json' })).toBeVisible();
  await expect(table.getByRole('cell', { name: '17', exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: '21', exact: true })).toBeVisible();
  await expect(diff.getByRole('progressbar')).toHaveCount(0);
});

test('shows view controls above phone content and opens pasted JSON in the chosen view', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file').setInputFiles({
    name: 'mobile.jsonl', mimeType: 'application/x-ndjson',
    buffer: Buffer.from('{"title":"Record alpha"}\n{"title":"Record beta"}\n'),
  });
  const work = page.locator('.reader-document-view:not([hidden])');
  const modes = work.getByRole('group', { name: 'Reading view' });
  const position = await modes.boundingBox();
  expect(position.y + position.height).toBeLessThan((await work.getByRole('region', { name: 'Document content' }).boundingBox()).y + 1);
  await expect(button(modes, 'Read item by item')).toHaveAttribute('aria-pressed', 'true');
  await work.getByRole('combobox', { name: 'Records', exact: true }).selectOption({ label: 'Record beta' });
  await expect(work.getByLabel('JSON tree')).toContainText('Record beta');
  await button(work, 'Paste new content').click();
  const intake = page.getByRole('dialog', { name: 'Paste new content' });
  await intake.getByLabel('Pasted content').fill('{\n  "title": "New clipboard document",\n  "count": 2\n}');
  await button(intake, 'Original text').click();
  await button(intake, 'Open pasted content').click();
  await expect(button(modes, 'Original text')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.file-format')).toHaveText('JSON');
  await button(modes, 'Tree diagram').click();
  await expect(work.getByRole('region', { name: 'Pannable tree diagram' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('opens a LaTeX ZIP with examples as one manuscript and preserves its source files', async ({ page }) => {
  const main = '\\documentclass{article}\n\\begin{document}\nNorth survey.\n\\input{chapters/examples}\n\\end{document}\n';
  const examples = 'An example: \\verb|\\documentclass{report}|.\n\\begin{verbatim}\n\\documentclass{book}\n\\end{verbatim}\n'
    + 'The name \\texttt{\\string % continue on the next line\n\\documentclass}.\n';
  const retired = '\\iffalse\n\\documentclass{letter}\n\\fi\nA retained draft note.\n';
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await writer.add('north/report.tex', new TextReader(main));
  await writer.add('north/chapters/examples.tex', new TextReader(examples));
  await writer.add('north/chapters/retired.tex', new TextReader(retired));
  const input = Buffer.from(await (await writer.close()).arrayBuffer());
  await page.goto('./latex/?lang=en');
  await page.getByLabel('Choose LaTeX project').setInputFiles({ name: 'North survey.zip', mimeType: 'application/zip', buffer: input });
  const editor = page.locator('.cm-content');
  await expect(editor).toHaveAttribute('aria-label', 'report.tex');
  await expect(editor).toContainText('North survey.');
  const exports = page.locator('.latex-top-actions');
  await exports.locator('.latex-export-menu > summary').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'), button(exports, 'Download source ZIP').click(),
  ]);
  const exported = await openProjectArchive(new File([await readFile(await download.path())], download.suggestedFilename()));
  expect(exported.main).toBe('report.tex');
  expect({ ...exported.files }).toEqual({ 'report.tex': main, 'chapters/examples.tex': examples, 'chapters/retired.tex': retired });
});

test('explains and completes LaTeX folder intake in Arabic', async ({ page }, proof) => {
  const outlines = proof.outputPath('outlines');
  const manuscript = proof.outputPath('rafter-survey');
  const source = '\\documentclass{article}\n\\begin{document}Measured span.\\end{document}\n';
  await Promise.all([mkdir(outlines, { recursive: true }), mkdir(manuscript, { recursive: true })]);
  await Promise.all([
    writeFile(join(outlines, 'outline.txt'), 'A draft outline without TeX source.'),
    writeFile(join(manuscript, 'main.tex'), source),
    writeFile(join(manuscript, 'alternate.tex'), source.replace('Measured span.', 'Alternate draft.')),
    writeFile(join(manuscript, 'main.aux'), 'An earlier compile artifact.'),
  ]);
  await page.goto('./latex/?lang=ar');
  const folder = page.locator('input[type=file][webkitdirectory]');
  const dialog = page.getByRole('dialog', { name: 'فتح مجلد المشروع', exact: true });
  await folder.setInputFiles(outlines);
  await expect(dialog.getByRole('alert')).toContainText('لا يحتوي هذا المجلد على ملفات مصدر');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), button(dialog, 'اختيار مجلد آخر').click(),
  ]);
  await chooser.setFiles(manuscript);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const quantities = await page.evaluate(() => [1, 2].map((count) => new Intl.NumberFormat('ar').format(count)));
  await expect(dialog.getByText('من الملفات إلى مشروع جديد في هذا المتصفح', { exact: false })).toContainText(quantities[1]);
  await expect(dialog.getByText('تم تخطّي عناصر من نواتج التجميع', { exact: false })).toContainText(quantities[0]);
  const main = dialog.getByRole('combobox', { name: 'المستند الرئيسي', exact: true });
  await main.selectOption('main.tex');
  await button(dialog, 'فتح النسخة المحلية').click();
  await expect(page.locator('.cm-content[aria-label="main.tex"]')).toContainText('Measured span.');
});

test('recovers from a mixed LaTeX drop in the initial template gallery', async ({ page }) => {
  await page.goto('./latex/?lang=en');
  const gallery = page.getByRole('dialog', { name: 'New LaTeX project', exact: true });
  await expect(button(gallery, 'Open ZIP / .tex')).toBeVisible();
  const contents = '\\documentclass{article}\n\\begin{document}\nDropped manuscript\n\\end{document}\n';
  const manuscript = { name: 'Dropped manuscript.tex', contents };
  const error = 'Drop one ZIP, .tex file, or project folder.';
  await dropFiles(gallery, [manuscript, { name: 'Other source.tex', contents }]);
  await expect(gallery).toBeVisible();
  await expect(gallery.getByText(error, { exact: true })).toBeVisible();
  await dropFiles(gallery, [manuscript]);
  await expect(gallery).toHaveCount(0);
  await expect(page.locator('.latex-project-title')).toContainText('Dropped manuscript');
  await expect(page.locator('.cm-content')).toContainText('Dropped manuscript');
  await expect(page.getByText(error, { exact: true })).toHaveCount(0);
});

test('copies an original magnet and embedded source on a phone without contacting either address', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('./en.html');
  await page.getByRole('link', { name: 'Magnet Link Parser', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Magnet link' });
  await expect(editor).toBeVisible();
  // Finish loading the account status and icon before monitoring offline parsing.
  await page.waitForLoadState('networkidle');
  const network = [];
  page.on('request', (request) => {
    if (request.resourceType() !== 'font') network.push(request.url());
  });
  page.on('websocket', (socket) => network.push(socket.url()));
  const hash = '0123456789abcdef'.repeat(2) + '01234567';
  const tracker = 'https://tracker.example.invalid/announce';
  const source = 'https://seed.example.invalid/archive.zip?key=a%2Bb';
  const address = 'magnet:?xt=urn:btih:' + hash + '&dn=Field+notes&tr=' + encodeURIComponent(tracker) + '&ws=' + encodeURIComponent(source);
  await editor.fill(address);
  await button(page, 'Parse link').click();
  const result = page.locator('.magnet-result');
  for (const value of [address, source, tracker, 'Field notes', hash]) await expect(result).toContainText(value);
  const copyButtons = result.getByRole('button', { name: 'Copy', exact: true });
  for (const [index, value] of [address, source].entries()) {
    await copyButtons.nth(index).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(value);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect(network).toEqual([]);

  await editor.fill('magnet:?xt=urn:btih:' + hash);
  await button(page, 'Parse link').click();
  await expect(result).toContainText('This link includes no HTTP sources.');
  await editor.fill('https://example.invalid');
  await button(page, 'Parse link').click();
  await expect(page.getByRole('alert')).toContainText('Invalid or oversized magnet link.');
  await expect(result).toHaveCount(0);
});
