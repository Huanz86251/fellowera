import { chromium, expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { limits } from '../../src/data/json.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });

async function savedView(page) {
  return page.evaluate(async () => {
    const target = JSON.parse(sessionStorage.getItem('fellowera:document-refresh') ?? 'null');
    if (!target || !(await indexedDB.databases()).some(({ name }) => name === target.name)) return null;
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(target.name);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        if (!database.objectStoreNames.contains('document')) { database.close(); resolve(null); return; }
        const state = database.transaction('document').objectStore('document').get('state');
        state.onerror = () => { database.close(); reject(state.error); };
        state.onsuccess = () => {
          database.close();
          resolve(state.result?.version === target.version ? state.result.view : null);
        };
      };
    });
  });
}

async function downloaded(page) {
  const [copy] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
  return readFile(await copy.path());
}

test('reopens the original JSON and its selected value on same-tab refresh only', async ({ page, context }) => {
  const input = Buffer.from('\ufeff{ "literal ": 9007199254740993123, "另一字段": true }\r\n');
  const chooser = 'Choose JSON file';
  await page.goto('./json-viewer-en.html');
  await page.getByLabel(chooser, { exact: true }).setInputFiles({
    name: 'Original draft.json', mimeType: 'application/json', buffer: input,
  });
  const heading = page.getByRole('heading', { name: 'Original draft', exact: true });
  const tree = page.getByLabel('JSON tree');
  await button(tree, /^literal/u).click();
  const selected = page.getByRole('complementary', { name: 'Selected content' });
  await expect(selected).toContainText('9007199254740993123');
  await expect.poll(() => savedView(page)).toMatchObject({ revision: 0, nav: { target: { path: ['literal '] } } });
  await page.reload();
  await expect(heading).toBeVisible();
  await expect(selected).toContainText('9007199254740993123');
  await button(page, 'On-device processing').click();
  const processing = page.getByRole('dialog', { name: 'Files are processed on your device', exact: true });
  await expect(processing).toContainText('when you refresh the same tab.');
  await expect(processing).toContainText('Close the file to remove its recovery copy.');
  await expect(processing).toContainText('one day after the last update.');
  await button(processing, 'Done').click();
  expect(await downloaded(page)).toEqual(input);

  const another = await context.newPage();
  try {
    await another.goto(page.url());
    await expect(button(another, chooser)).toBeVisible();
    await expect(another.getByRole('heading', { name: 'Original draft', exact: true })).toHaveCount(0);
  } finally { await another.close(); }

  await button(page, 'Close file').click();
  await expect(button(page, chooser)).toBeVisible();
  await page.reload();
  await expect(button(page, chooser)).toBeVisible();
  await expect(heading).toHaveCount(0);
});

test('applies and recovers a long JSONL batch field without writing its shared prefix', async ({ page }) => {
  test.setTimeout(45_000);
  const prefix = 'control'.padEnd(1499, 'q');
  const field = prefix + '界';
  const source = '\uFEFF' + JSON.stringify({ [prefix]: 'Queued', [field]: 'Queued', location: 'Pier 07' }) + '\r\n' +
    '{"location":"Unreadable line","count":}\n' +
    JSON.stringify({ [prefix]: 'Queued', [field]: 'Queued', location: 'Pier 08' }) + '\r\n';
  const original = Buffer.from(source);
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'Dock review.jsonl', mimeType: 'application/x-ndjson', buffer: original,
  });
  const heading = page.getByRole('heading', { name: 'Dock review', exact: true });
  await expect(heading).toBeVisible();
  await button(page, 'Edit multiple values').click();
  const dialog = page.getByRole('dialog', { name: 'Edit multiple values', exact: true });
  await dialog.getByLabel('Operation', { exact: true }).selectOption('field');
  const path = dialog.getByLabel('Field path', { exact: true });
  await path.focus();
  await page.keyboard.insertText('/' + field);
  await dialog.getByLabel('New JSON value', { exact: true }).fill('"Approved"');
  await button(dialog, 'Preview changes').click();
  await expect(dialog.getByRole('region', { name: 'Edit preview', exact: true })).toContainText('Affected records (2)');
  await button(dialog, 'Apply changes').click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => savedView(page)).toMatchObject({ revision: 1 });

  function verify(bytes) {
    const rows = bytes.toString().replace(/^\uFEFF/u, '').split(/\r\n|\n/u);
    expect(rows[1]).toBe('{"location":"Unreadable line","count":}');
    for (const record of [rows[0], rows[2]].map((row) => JSON.parse(row))) {
      expect(record[prefix]).toBe('Queued');
      expect(record[field]).toBe('Approved');
    }
  }
  const edited = await downloaded(page);
  verify(edited);
  const keep = (request) => request.accept();
  page.on('dialog', keep);
  await page.reload();
  page.off('dialog', keep);
  await expect(heading).toBeVisible();
  const recovered = await downloaded(page);
  expect(recovered).toEqual(edited);
  verify(recovered);
  await button(page, 'Undo edit').click();
  expect(await downloaded(page)).toEqual(original);
});

test('warns before refreshing an unapplied structured edit', async ({ page }) => {
  const source = '\ufeff{\r\n  "note":"Before\\r\\nreview", "exact":9007199254740993125\r\n}\r\n';
  const original = Buffer.from(source);
  const change = 'Überarbeitet · 审阅 🧪\nSecond line';
  const edited = Buffer.from(source.replace('"Before\\r\\nreview"', JSON.stringify(change)));
  await page.goto('./json-viewer-en.html');
  await page.getByLabel('Choose JSON file', { exact: true }).setInputFiles({
    name: 'Field review.json', mimeType: 'application/json', buffer: original,
  });
  const heading = page.getByRole('heading', { name: 'Field review', exact: true });
  const tree = page.getByLabel('JSON tree');
  const selected = page.getByRole('complementary', { name: 'Selected content' });
  const editor = page.getByRole('dialog', { name: 'Edit value', exact: true });
  const text = editor.getByRole('textbox', { name: 'Text value', exact: true });
  async function openEdit() {
    await expect(heading).toBeVisible();
    await button(tree, 'note').click();
    await button(selected, 'Edit').click();
    await expect(text).toHaveValue('Before\nreview');
  }
  async function refresh(keepEditing = false) {
    if (keepEditing) {
      const prompt = page.waitForEvent('dialog', { timeout: 5000 });
      await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
      const dialog = await prompt;
      await dialog.dismiss();
      return [dialog.type()];
    }
    const dialogs = [];
    const respond = async (dialog) => {
      dialogs.push(dialog.type());
      await dialog.accept();
    };
    page.on('dialog', respond);
    try { await page.reload({ waitUntil: 'domcontentloaded' }); }
    finally { page.off('dialog', respond); }
    return dialogs;
  }

  await openEdit();
  await expect.poll(() => savedView(page)).toMatchObject({ revision: 0, nav: { target: { path: ['note'] } } });
  await button(editor, 'Edit as JSON').click();
  await expect(editor.getByRole('textbox', { name: 'JSON value', exact: true })).toHaveValue('"Before\\r\\nreview"');
  expect(await refresh()).toEqual([]);
  await expect(editor).toHaveCount(0);

  await openEdit();
  await text.fill(change);
  expect(await refresh(true)).toEqual(['beforeunload']);
  await expect(text).toHaveValue(change);
  await expect(text).toBeFocused();
  expect(await refresh()).toEqual(['beforeunload']);
  await expect(heading).toBeVisible();
  await expect(editor).toHaveCount(0);
  expect(await downloaded(page)).toEqual(original);

  await openEdit();
  await text.fill(change);
  await button(editor, 'Cancel').click();
  expect(await refresh()).toEqual([]);
  await openEdit();
  await text.fill(change);
  await button(editor, 'Apply edit').click();
  await expect.poll(() => savedView(page)).toMatchObject({ revision: 1 });
  expect(await refresh()).toEqual(['beforeunload']);
  await expect(heading).toBeVisible();
  expect(await downloaded(page)).toEqual(edited);
});

test('clears a closed JSONL recovery copy when Back restores the cached page', async ({ baseURL }, testInfo) => {
  test.setTimeout(55_000);
  const browser = await chromium.launch({ ...testInfo.project.use.launchOptions, channel: 'chromium',
    ignoreDefaultArgs: ['--disable-back-forward-cache'] });
  try {
    const page = await browser.newPage({ baseURL });
    await page.addInitScript(() => {
      window.addEventListener('pageshow', (event) => { window.restoredFromHistoryCache = event.persisted; });
    });
    const file = Buffer.from('{"title":"Initial record"}\r\n{"title":"Selected record","count":9007199254740993123}\n');
    const home = './jsonl-viewer-en.html';
    const chooser = 'Choose JSONL/NDJSON file';
    const open = (name) => page.getByLabel(chooser, { exact: true }).setInputFiles({ name,
      mimeType: 'application/x-ndjson', buffer: file });
    await page.goto(home);
    await open('Departed draft.jsonl');
    const navigation = page.getByRole('complementary', { name: 'File navigation', exact: true });
    await navigation.getByRole('button', { name: /Selected record/u }).click();
    await expect.poll(() => savedView(page)).toMatchObject({ nav: { target: { row: 1 } } });
    const database = await page.evaluate(() => JSON.parse(sessionStorage.getItem('fellowera:document-refresh')).name);

    await page.goto('./privacy/');
    await expect(page.getByRole('heading', { name: 'FellowEra Privacy Policy' })).toBeVisible();
    await page.goBack({ waitUntil: 'commit' });
    await expect(page).toHaveURL(new URL(home, baseURL).href);
    await expect.poll(() => page.evaluate(() => window.restoredFromHistoryCache)).toBe(true);
    await expect(button(page, chooser)).toBeVisible();
    await expect.poll(() => page.evaluate(async (name) => ({
      session: sessionStorage.getItem('fellowera:document-refresh'),
      history: history.state?.['fellowera:document-refresh'] ?? null,
      database: (await indexedDB.databases()).some((entry) => entry.name === name),
    }), database)).toEqual({ session: null, history: null, database: false });

    await page.reload();
    await expect(button(page, chooser)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Departed draft', exact: true })).toHaveCount(0);
    await open('Current draft.jsonl');
    await expect.poll(() => savedView(page)).toBeTruthy();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Current draft', exact: true })).toBeVisible();
    expect(await downloaded(page)).toEqual(file);
  } finally { await browser.close(); }
});

test('restores an edited JSONL physical row with its filter, order and exact download', async ({ page }) => {
  const records = [
    '{"title":"Discard first","phase":"hold","rank":7,"rank ":0}',
    '{"title":"Keep one","phase":"ready","rank":2,"rank ":20,"note":"before","exact":9007199254740993123}',
    '{"title":"Keep two","phase":"ready","rank":8,"rank ":10,"note":"other"}',
    '{"title":"Outside filter","phase":"hold","rank":-1,"rank ":1,"note":null}',
  ];
  const input = Buffer.from('\ufeff' + records[0] + '\r\n' + records[1] + '\n' + records[2] + '\r\n' + records[3]);
  const changed = 'after · 编辑 🧪';
  const revised = Buffer.from('\ufeff' + records[1].replace('before', changed) + '\n' + records[2] + '\r\n' + records[3]);
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'Picking list.jsonl', mimeType: 'application/x-ndjson', buffer: input,
  });
  const tree = page.getByLabel('JSON tree');
  const selected = page.getByRole('complementary', { name: 'Selected content' });
  await button(tree, 'Discard first').click();
  await button(selected, 'Remove record').click();
  await button(page.getByRole('dialog', { name: 'Remove value', exact: true }), 'Remove').click();

  const rail = page.getByRole('complementary', { name: 'File navigation' });
  await button(rail, 'Filter').click();
  const filter = page.getByRole('dialog', { name: 'Filter what you see', exact: true });
  await filter.getByLabel('Field', { exact: true }).fill('phase');
  await filter.getByLabel('Value', { exact: true }).fill('ready');
  await button(filter, 'Apply filters').click();
  await expect(rail.getByText('Matching records (2)', { exact: true })).toBeVisible();
  await button(rail, 'Sort').click();
  const order = page.getByRole('dialog', { name: 'Choose a record order', exact: true });
  await order.getByLabel('Sort by field', { exact: true }).fill('/rank ');
  await button(order, 'Apply order').click();
  const labels = rail.locator('button.rail-item strong');
  await expect(labels).toHaveText(['Keep two', 'Keep one']);
  await rail.getByRole('button', { name: /Keep one/u }).click();
  await button(tree, 'note').click();
  await button(selected, 'Edit').click();
  await page.getByRole('textbox', { name: 'Text value', exact: true }).fill(changed);
  await button(page, 'Apply edit').click();
  await expect(selected).toContainText(changed);
  await expect.poll(() => savedView(page)).toMatchObject({
    revision: 2, nav: { target: { row: 1, path: ['note'] } },
    order: { path: '/rank ' }, query: { rules: [{ path: 'phase', op: 'equals', value: 'ready' }] },
  });

  const prompts = [];
  page.on('dialog', async (dialog) => { prompts.push(dialog.type()); await dialog.accept(); });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Picking list', exact: true })).toBeVisible();
  await expect(labels).toHaveText(['Keep two', 'Keep one']);
  await expect(rail.getByText('Matching records (2)', { exact: true })).toBeVisible();
  await expect(selected).toContainText('Record 2');
  await expect(selected).toContainText(changed);
  expect(prompts).toEqual(['beforeunload']);
  expect(await downloaded(page)).toEqual(revised);
  await button(page, 'Undo edit').click();
  await expect(selected).toContainText('before');
  await button(page, 'Undo edit').click();
  await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
  expect(await downloaded(page)).toEqual(input);
});

test('restores an empty filtered JSONL table without selecting an excluded record', async ({ page }) => {
  const input = Buffer.from('\ufeff{"id":"H-003","title":"Harbor first sample","phase":"hold"}\r\n' +
    '{"id":"H-017","title":"Harbor second sample","phase":"review"}\n');
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'Harbor review.jsonl', mimeType: 'application/x-ndjson', buffer: input,
  });
  const work = page.locator('.reader-document-view:not([hidden])');
  const rail = work.getByRole('complementary', { name: 'File navigation', exact: true });
  const tableView = button(work, 'Read as a table');
  const matches = rail.getByText('Matching records (0)', { exact: true });
  await tableView.click();
  await button(rail, 'Filter').click();
  const filter = work.getByRole('dialog', { name: 'Filter what you see', exact: true });
  await filter.getByLabel('Field', { exact: true }).fill('phase');
  await filter.getByLabel('Value', { exact: true }).fill('published');
  await button(filter, 'Apply filters').click();
  await expect(matches).toBeVisible();
  await expect.poll(() => savedView(page)).toMatchObject({ nav: { view: 'table', target: null } });

  await page.reload();
  await expect(matches).toBeVisible();
  await expect(tableView).toHaveAttribute('aria-pressed', 'true');
  await expect(work.getByText('No matching records', { exact: true }).first()).toBeVisible();
  await button(work, 'Download another format').click();
  const convert = work.getByRole('dialog', { name: 'Download another format', exact: true });
  const scope = convert.getByLabel('Scope', { exact: true });
  await expect(scope).toHaveValue('results');
  await expect(scope.locator('option[value=selection]')).toHaveCount(0);
  await convert.getByLabel('File format', { exact: true }).selectOption('json');
  const [result] = await Promise.all([page.waitForEvent('download'), button(convert, 'Create download').click()]);
  expect(result.suggestedFilename()).toBe('Harbor review-matches.json');
  expect(await readFile(await result.path(), 'utf8')).toBe('[]\n');
  expect(await downloaded(page)).toEqual(input);
});

test('keeps a renamed JSON array filtered and ordered across refresh', async ({ page }) => {
  const from = 'dispatch /~ ';
  const to = '$returns ~/ ';
  const records = ['{"title":"Below","score ":1,"score":900}', '{"title":"Middle","score ":25,"score":9}',
    '{"title":"High","score ":9007199254740993125,"score":2}'];
  const source = `\ufeff{\r\n  ${JSON.stringify(from)}: [${records.join(',')}],\r\n  "backup":[{"title":"Outside","score ":99}]\r\n}\r\n`;
  const revised = Buffer.from(source.replace(JSON.stringify(from), JSON.stringify(to)));
  await page.goto('./json-viewer-en.html');
  await page.getByLabel('Choose JSON file', { exact: true }).setInputFiles({
    name: 'Scoped dispatch.json', mimeType: 'application/json', buffer: Buffer.from(source),
  });
  const tree = page.getByLabel('JSON tree', { exact: true });
  const details = page.getByRole('complementary', { name: 'Selected content', exact: true });
  const rail = page.getByRole('complementary', { name: 'File navigation' });
  const labels = rail.locator('.rail-item strong');
  async function expectScope(name) {
    await expect(rail.getByText('$[' + JSON.stringify(name) + ']', { exact: true })).toBeVisible();
    await expect(rail.getByText('Matching records (2)', { exact: true })).toBeVisible();
    await expect(labels).toHaveText(['High', 'Middle']);
  }
  await tree.locator('.tree-key[title="dispatch /~ "]').click();
  await button(details, 'Filter this array').click();
  const filter = page.getByRole('dialog', { name: 'Filter what you see', exact: true });
  await filter.getByLabel('Field', { exact: true }).fill('/score ');
  await filter.getByLabel('Condition', { exact: true }).selectOption('gt');
  await filter.getByLabel('Value', { exact: true }).fill('10');
  await button(filter, 'Apply filters').click();
  await expect(labels).toHaveCount(2);
  await button(rail, 'Sort').click();
  const order = page.getByRole('dialog', { name: 'Choose a record order', exact: true });
  await order.getByLabel('Sort by field', { exact: true }).fill('/score ');
  await order.getByLabel('Direction', { exact: true }).selectOption('true');
  await button(order, 'Apply order').click();
  await expectScope(from);
  await expect(rail.locator('.rail-item').first()).toHaveAttribute('aria-current', 'true');

  await button(tree, 'Scoped dispatch').click();
  await button(details, 'Rename field').click();
  const rename = page.getByRole('dialog', { name: 'Rename field', exact: true });
  await rename.getByLabel('Field name', { exact: true }).fill(to);
  await button(rename, 'Apply edit').click();
  await expectScope(to);
  await expect.poll(() => savedView(page)).toMatchObject({ revision: 1, recordScope: { path: [to] },
    nav: { target: { path: [to] }, table: { path: [to] } }, order: { path: '/score ', desc: true },
    query: { rules: [{ path: '/score ', op: 'gt', value: '10' }] } });
  expect(await downloaded(page)).toEqual(revised);

  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expectScope(to);
  await button(page, 'Read as a table').click();
  const rows = page.getByRole('table').locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('High');
  expect(await downloaded(page)).toEqual(revised);
  await button(page, 'Undo edit').click();
  await expectScope(from);
  expect(await downloaded(page)).toEqual(Buffer.from(source));
  await button(page, 'Redo edit').click();
  await expectScope(to);
  expect(await downloaded(page)).toEqual(revised);
});

test('returns to a live JSON view when removing the filtered array and redoing it after refresh', async ({ page }, testInfo) => {
  const source = Buffer.from('\ufeff{\r\n  "review /~":[{"title":"Parked","score":4},{"title":"North","score":19},' +
    '{"title":"South","score":9007199254740993611}],\r\n  "ready":[{"title":"Warehouse","score":14}],\r\n  "label":"保留"\r\n}\r\n');
  await page.goto('./json-viewer-en.html');
  await page.getByLabel('Choose JSON file', { exact: true }).setInputFiles({
    name: 'Field queue.json', mimeType: 'application/json', buffer: source,
  });
  const tree = page.getByLabel('JSON tree', { exact: true });
  const details = page.getByRole('complementary', { name: 'Selected content', exact: true });
  const rail = page.getByRole('complementary', { name: 'File navigation' });
  const labels = rail.locator('.rail-item strong');
  const currentScope = rail.getByText('$["review /~"]', { exact: true });
  async function filterAndOrder() {
    await tree.locator('.tree-key[title="review /~"]').click();
    await button(details, 'Filter this array').click();
    const filter = page.getByRole('dialog', { name: 'Filter what you see', exact: true });
    await filter.getByLabel('Field', { exact: true }).fill('/score');
    await filter.getByLabel('Condition', { exact: true }).selectOption('gt');
    await filter.getByLabel('Value', { exact: true }).fill('10');
    await button(filter, 'Apply filters').click();
    await expect(labels).toHaveText(['North', 'South']);
    await button(rail, 'Sort').click();
    const order = page.getByRole('dialog', { name: 'Choose a record order', exact: true });
    await order.getByLabel('Sort by field', { exact: true }).fill('/score');
    await order.getByLabel('Direction', { exact: true }).selectOption('true');
    await button(order, 'Apply order').click();
    await expect(labels).toHaveText(['South', 'North']);
  }
  async function removeSelected() {
    await button(details, 'Remove selected value').click();
    await button(page.getByRole('dialog', { name: 'Remove value', exact: true }), 'Remove').click();
  }
  async function expectLiveView(revision) {
    await expect(tree.locator('.tree-key[title="ready"]')).toBeVisible();
    await expect(currentScope).toHaveCount(0);
    await expect.poll(() => savedView(page)).toMatchObject({ revision, recordScope: null, query: null, order: null,
      nav: { target: { path: [] }, table: { path: [] }, view: 'list' } });
  }

  await filterAndOrder();
  await button(tree, 'Item 1').click();
  await removeSelected();
  await expect.poll(() => savedView(page)).toMatchObject({ revision: 1, recordScope: { path: ['review /~'] },
    order: { path: '/score', desc: true }, query: { rules: [{ path: '/score', op: 'gt', value: '10' }] } });
  await expect(labels).toHaveText(['South', 'North']);
  await button(page, 'Undo edit').click();
  await expect.poll(() => savedView(page)).toMatchObject({ revision: 2, recordScope: { path: ['review /~'] } });
  await expect(labels).toHaveText(['South', 'North']);

  await button(tree, 'Field queue').click();
  await removeSelected();
  await expectLiveView(3);
  const edited = await downloaded(page);
  expect(JSON.parse(edited.toString('utf8').replace(/^\uFEFF/u, ''))).toEqual({
    ready: [{ title: 'Warehouse', score: 14 }], label: '保留',
  });

  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expectLiveView(3);
  const recovered = await downloaded(page);
  expect(recovered).toEqual(edited);
  await button(page, 'Undo edit').click();
  await expect.poll(() => savedView(page)).toMatchObject({ revision: 4, recordScope: null });
  const undone = await downloaded(page);
  expect(undone).toEqual(source);
  await filterAndOrder();
  await button(page, 'Redo edit').click();
  await expectLiveView(5);
  const redone = await downloaded(page);
  expect(redone).toEqual(edited);
  const fresh = await page.context().newPage();
  try {
    await fresh.goto('./json-viewer-en.html');
    await fresh.getByLabel('Choose JSON file', { exact: true }).setInputFiles({
      name: 'Field queue edited.json', mimeType: 'application/json', buffer: redone,
    });
    await expect(fresh.getByLabel('JSON tree').locator('.tree-key[title="ready"]')).toBeVisible();
    expect(await downloaded(fresh)).toEqual(redone);
  } finally { await fresh.close(); }
  for (const [name, body] of Object.entries({ edited, recovered, undone, redone })) {
    await testInfo.attach(name + '.json', { body, contentType: 'application/json' });
  }
});

test('follows a filtered JSON array when an earlier sibling is removed and restored', async ({ page }, testInfo) => {
  const source = Buffer.from('\ufeff{\r\n  "cohorts": [' +
    '{"name":"Digue","observations":[{"id":"00410","score":3},{"id":"00412","score":18},{"id":"00411","score":9007199254740993649}]},' +
    '{"name":"Anse","observations":[{"id":"00522","score":71},{"id":"00523","score":2}]},' +
    '{"name":"Pont","observations":[{"id":"00633","score":39},{"id":"00634","score":7}]}' +
    '],\r\n  "label":"mesures Δ"\r\n}\r\n');
  await page.goto('./json-viewer-en.html');
  await page.getByLabel('Choose JSON file', { exact: true }).setInputFiles({
    name: 'Survey teams.json', mimeType: 'application/json', buffer: source,
  });
  const tree = page.getByLabel('JSON tree', { exact: true });
  const details = page.getByRole('complementary', { name: 'Selected content', exact: true });
  const rail = page.getByRole('complementary', { name: 'File navigation' });
  const graph = page.getByRole('region', { name: 'Pannable tree diagram', exact: true });
  const earlier = graph.locator('.node-card[data-node-label="Item 1"] .node-body');
  const rows = rail.locator('.rail-item');
  async function expectAnse(revision, index) {
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('00522');
    await expect(rail.getByText('$.cohorts[' + index + '].observations', { exact: true })).toBeVisible();
    await expect.poll(() => savedView(page)).toMatchObject({
      revision, recordScope: { path: ['cohorts', index, 'observations'] },
      query: { rules: [{ path: '/score', op: 'gt', value: '10' }] }, order: { path: '/score', desc: true },
    });
  }

  await tree.locator('.tree-key[title="cohorts"]').click();
  await button(details, 'Focus this branch').click();
  await button(graph, 'Expand Item 2').click();
  await button(graph, 'observations Items (2)').click();
  await button(details, 'Filter this array').click();
  const filter = page.getByRole('dialog', { name: 'Filter what you see', exact: true });
  await filter.getByLabel('Field', { exact: true }).fill('/score');
  await filter.getByLabel('Condition', { exact: true }).selectOption('gt');
  await filter.getByLabel('Value', { exact: true }).fill('10');
  await button(filter, 'Apply filters').click();
  await expect(rows.first()).toContainText('00522');
  await button(rail, 'Sort').click();
  const order = page.getByRole('dialog', { name: 'Choose a record order', exact: true });
  await order.getByLabel('Sort by field', { exact: true }).fill('/score');
  await order.getByLabel('Direction', { exact: true }).selectOption('true');
  await button(order, 'Apply order').click();
  await expectAnse(0, 1);
  await button(page, 'Go back').click();
  await button(page, 'Go back').click();
  await earlier.click();
  await button(details, 'Remove selected value').click();
  await button(page.getByRole('dialog', { name: 'Remove value', exact: true }), 'Remove').click();
  await expectAnse(1, 0);

  await button(page, 'Read as a table').click();
  await expect(page.getByRole('table').locator('tbody')).toContainText('00522');
  const edited = await downloaded(page);
  expect(JSON.parse(edited.toString('utf8').replace(/^\uFEFF/u, '')).cohorts.map(({ name }) => name)).toEqual(['Anse', 'Pont']);
  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expectAnse(1, 0);
  await button(page, 'Undo edit').click();
  await expectAnse(2, 1);
  const undone = await downloaded(page);
  expect(undone).toEqual(source);
  await button(page, 'Redo edit').click();
  await expectAnse(3, 0);
  expect(await downloaded(page)).toEqual(edited);

  await button(page, 'Download another format').click();
  const conversion = page.getByRole('dialog', { name: 'Download another format', exact: true });
  await expect(conversion.getByLabel('Scope', { exact: true })).toHaveValue('results');
  await conversion.getByLabel('File format', { exact: true }).selectOption('csv');
  const [download] = await Promise.all([page.waitForEvent('download'), button(conversion, 'Create download').click()]);
  const csv = await readFile(await download.path());
  expect(csv.toString('utf8')).toBe('\ufeffid,score\r\n00522,71\r\n');
  for (const [name, body] of Object.entries({ 'shifted.json': edited, 'original.json': undone, 'Anse.csv': csv })) {
    await testInfo.attach(name, { body, contentType: name.endsWith('.csv') ? 'text/csv' : 'application/json' });
  }
});

test('keeps the filtered JSON branch through a surrounding move and same-tab recovery', async ({ page }) => {
  const source = Buffer.from('\ufeff{\r\n  "cohorts": [' +
    '{"name":"Barrage","observations":[{"id":"001482","priority":15}]},' +
    '{"name":"Orchard","observations":[{"id":"005746","priority":37},{"id":"005751","priority":9007199254740993679},{"id":"005752","priority":7}]},' +
    '{"name":"Bridge","observations":[{"id":"006330","priority":98},{"id":"006331","priority":12}]}],' +
    '\r\n  "archive": ' + JSON.stringify(Array.from({ length: 1000 }, (_, index) => ({
      title: 'Survey ' + index, notes: ('North bank · 岸边観測 🧭 / keep original log. ').repeat(24),
    }))) + '\r\n}\r\n');
  await page.goto('./json-viewer-en.html');
  await page.getByLabel('Choose JSON file', { exact: true }).setInputFiles({
    name: 'Fen orchard.json', mimeType: 'application/json', buffer: source,
  });
  const details = page.getByRole('complementary', { name: 'Selected content', exact: true });
  const rail = page.getByRole('complementary', { name: 'File navigation' });
  const graph = page.getByRole('region', { name: 'Pannable tree diagram', exact: true });
  const rows = rail.locator('.rail-item');
  const filter = page.getByRole('dialog', { name: 'Filter what you see', exact: true });
  const order = page.getByRole('dialog', { name: 'Choose a record order', exact: true });

  async function expectOrchard(revision, index) {
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('005751');
    await expect(rows.last()).toContainText('005746');
    await expect.poll(() => savedView(page)).toMatchObject({
      revision, recordScope: { path: ['cohorts', index, 'observations'] },
      query: { rules: [{ path: '/priority', op: 'gt', value: '10' }] }, order: { path: '/priority', desc: true },
    });
  }

  await page.getByLabel('JSON tree').locator('.tree-key[title="cohorts"]').click();
  await button(details, 'Focus this branch').click();
  await button(graph, 'Expand Item 2').click();
  await button(graph, 'observations Items (3)').click();
  await expect(details).toContainText('$.cohorts[1].observations');
  await button(details, 'Filter this array').click();
  await filter.getByLabel('Field', { exact: true }).fill('/priority');
  await filter.getByLabel('Condition', { exact: true }).selectOption('gt');
  await filter.getByLabel('Value', { exact: true }).fill('10');
  await button(filter, 'Apply filters').click();
  await expect(rows).toHaveCount(2);
  await button(rail, 'Sort').click();
  await order.getByLabel('Sort by field', { exact: true }).fill('/priority');
  await order.getByLabel('Direction', { exact: true }).selectOption('true');
  await button(order, 'Apply order').click();
  await expectOrchard(0, 1);

  for (let step = 0; step < 3; step++) await button(page, 'Go back').click();
  const moving = graph.locator('[data-node-label="Item 1"] .node-body');
  const destination = graph.locator('[data-node-label="Item 3"]');
  await expect(destination).toBeVisible();
  const bounds = await destination.boundingBox();
  await moving.dragTo(destination, { targetPosition: { x: Math.floor(bounds.width / 2), y: Math.floor(bounds.height - 5) } });
  await expectOrchard(1, 0);
  const edited = await downloaded(page);
  expect(JSON.parse(edited.toString('utf8').replace(/^\ufeff/u, '')).cohorts.map(({ name }) => name)).toEqual(['Orchard', 'Bridge', 'Barrage']);

  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expectOrchard(1, 0);
  await button(page, 'Undo edit').click();
  await expectOrchard(2, 1);
  expect(await downloaded(page)).toEqual(source);
  await button(page, 'Redo edit').click();
  await expectOrchard(3, 0);
  expect(await downloaded(page)).toEqual(edited);

  await button(page, 'Download another format').click();
  const dialog = page.getByRole('dialog', { name: 'Download another format', exact: true });
  await expect(dialog.getByLabel('Scope', { exact: true })).toHaveValue('results');
  await dialog.getByLabel('File format', { exact: true }).selectOption('csv');
  const [csv] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Create download').click()]);
  expect(await readFile(await csv.path(), 'utf8')).toBe('\ufeffid,priority\r\n005751,9007199254740993679\r\n005746,37\r\n');
});

test('restores a new JSONL draft after undoing a full recovery journal', async ({ page }) => {
  test.setTimeout(180_000);
  const original = '{"id":"S-07","note":"Quay survey before review","decision":"open"}\r\n' +
    '{"id":"S-08","counter":9007199254740993671}';
  const prefix = (revision) => 'Review sweep ' + revision;
  const body = '岸'.repeat(Math.floor(limits.editChars * .95));
  const draft = (revision) => prefix(revision) + ' · ' + body;
  const draftBytes = Buffer.byteLength(JSON.stringify(draft(6)));
  expect(JSON.stringify(draft(6)).length).toBeLessThan(limits.editChars);
  expect(draftBytes + Buffer.byteLength(original)).toBeLessThan(limits.lineBytes);
  expect(5 * draftBytes).toBeLessThan(limits.historyBytes);
  expect(6 * draftBytes).toBeGreaterThan(limits.historyBytes);

  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'Quay survey.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(original),
  });
  const heading = page.getByRole('heading', { name: 'Quay survey', exact: true });
  const tree = page.getByLabel('JSON tree', { exact: true });
  const selected = page.getByRole('complementary', { name: 'Selected content', exact: true });
  const edit = page.getByRole('dialog', { name: 'Edit value', exact: true });
  const undo = button(page, 'Undo edit');
  async function editValue(value, preview) {
    await button(selected, 'Edit').click();
    await button(edit, 'Edit as JSON').click();
    await edit.getByLabel('JSON value', { exact: true }).fill(JSON.stringify(value), { timeout: 30_000 });
    await button(edit, 'Apply edit').click();
    await expect(edit).toBeHidden({ timeout: 25_000 });
    await expect(selected).toContainText(preview);
  }
  const saved = (revision) => expect.poll(() => savedView(page), { timeout: 20_000 }).toMatchObject({ revision });

  await button(tree, 'note').click();
  for (let revision = 1; revision <= 6; revision++) {
    await editValue(draft(revision), prefix(revision));
    if (revision < 6) await saved(revision);
  }
  await expect(page.getByText('The file could not be kept for refresh. Download a copy before leaving.', { exact: true })).toBeVisible();
  for (let remaining = 5; remaining >= 0; remaining--) {
    await undo.click();
    await expect(selected).toContainText(remaining ? prefix(remaining) : 'Quay survey before review');
  }
  await expect(undo).toBeDisabled();
  await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
  await saved(12);

  const decision = 'Reviewed on deck · 測量';
  await button(tree, 'decision').click();
  await editValue(decision, decision);
  await saved(13);
  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expect(heading).toBeVisible();
  await expect(selected).toContainText(decision);
  await expect(page.getByText('The last recovery copy was opened. Recent changes may be missing.', { exact: true })).toHaveCount(0);
  expect(await downloaded(page)).toEqual(Buffer.from(original.replace('"open"', JSON.stringify(decision))));
});

test('reopens both structured documents after refresh and removes only the closed copy', async ({ page }) => {
  const firstName = 'Field notes.json';
  const source = '{"note":"original","id":"007"}\r\n';
  const change = 'edited café and 文';
  const clipboard = '{"status":"current document"}';
  const prompts = [];
  page.on('dialog', async (dialog) => { prompts.push(dialog.type()); await dialog.accept(); });
  await page.goto('./json-viewer-en.html');
  await page.getByLabel('Choose JSON file', { exact: true }).setInputFiles({
    name: firstName, mimeType: 'application/json', buffer: Buffer.from(source),
  });
  const work = page.locator('.reader-document-view:not([hidden])');
  const selected = work.getByRole('complementary', { name: 'Selected content', exact: true });
  await button(work.getByLabel('JSON tree'), /^note/u).click();
  await button(selected, 'Edit').click();
  await page.getByRole('textbox', { name: 'Text value', exact: true }).fill(change);
  await button(page, 'Apply edit').click();
  await expect(selected).toContainText(change);
  await expect.poll(() => savedView(page)).toMatchObject({ revision: 1, nav: { target: { path: ['note'] } } });

  await button(work, 'Paste new content').click();
  const paste = page.getByRole('dialog', { name: 'Paste new content', exact: true });
  await paste.getByLabel('Pasted content').fill(clipboard);
  await button(paste, 'Open pasted content').click();
  const open = page.getByRole('navigation', { name: 'Open documents', exact: true });
  await expect(open.getByRole('button')).toHaveCount(2);
  await expect.poll(() => savedView(page)).toMatchObject({ revision: 0 });
  await page.reload();
  await expect(open.getByRole('button')).toHaveCount(2);
  const pasted = open.getByRole('button', { name: /^Pasted content/u });
  await expect(pasted).toHaveAttribute('aria-current', 'true');
  expect(await downloaded(page)).toEqual(Buffer.from(clipboard));
  const first = open.getByRole('button', { name: /Field notes\.json/u });
  await first.click();
  await expect(selected).toContainText(change);
  expect(await downloaded(page)).toEqual(Buffer.from(source.replace('original', change)));

  const closed = await page.evaluate(() => JSON.parse(sessionStorage.getItem('fellowera:document-refresh')).name);
  await button(page, 'Close file').click();
  await button(page.getByRole('dialog', { name: 'Discard unsaved changes?' }), 'Discard changes').click();
  await expect.poll(() => page.evaluate(async (name) => (await indexedDB.databases()).some((entry) => entry.name === name), closed)).toBe(false);
  await page.reload();
  await expect(work.getByLabel('JSON tree')).toContainText('status');
  await expect(open).toHaveCount(0);
  expect(await downloaded(page)).toEqual(Buffer.from(clipboard));
  expect(prompts).toEqual(['beforeunload']);
});
