import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const rail = (page) => page.getByRole('complementary', { name: 'File navigation' });
const tree = (page) => page.getByLabel('JSON tree', { exact: true });

test.beforeEach(async ({ context, baseURL }) => {
  const origin = new URL(baseURL).origin;
  await context.route(/^https?:/u, (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
});

async function openFile(page, name, contents) {
  const lines = name.endsWith('.jsonl');
  await page.goto(lines ? './jsonl-viewer-en.html' : './json-viewer-en.html');
  const input = page.getByLabel(lines ? 'Choose JSONL/NDJSON file' : 'Choose JSON file', { exact: true });
  await input.setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(contents) });
  await expect(page.getByRole('heading', { name: name.slice(0, name.lastIndexOf('.')), exact: true })).toBeVisible();
}

async function filterByScore(page, threshold) {
  await rail(page).getByRole('button', { name: 'Filter', exact: true }).click();
  await applyScoreFilter(page, threshold);
}

async function applyScoreFilter(page, threshold) {
  const dialog = page.getByRole('dialog', { name: 'Filter what you see', exact: true });
  await dialog.getByLabel('Field', { exact: true }).fill('score');
  await dialog.getByLabel('Condition', { exact: true }).selectOption('gt');
  await dialog.getByLabel('Value', { exact: true }).fill(String(threshold));
  await dialog.getByRole('button', { name: 'Apply filters', exact: true }).click();
}

async function sortByScore(page) {
  await rail(page).getByRole('button', { name: 'Sort', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Choose a record order', exact: true });
  await dialog.getByLabel('Sort by field', { exact: true }).fill('score');
  await dialog.getByLabel('Direction', { exact: true }).selectOption('true');
  await dialog.getByRole('button', { name: 'Apply order', exact: true }).click();
}

async function holdRecordReplies(page, held = 'order') {
  await page.addInitScript(held => {
    const NativeWorker = window.Worker;
    window.orderReplies = {};
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        this.requests = new Map();
        this.addEventListener('message', (event) => {
          const action = this.requests.get(event.data.id);
          if (!action || event.data.progress) return;
          this.requests.delete(event.data.id);
          if (action === 'linePosition' && held === 'order') {
            if (event.data.value === -1) window.orderReplies.outside = true;
            return;
          }
          if (window.orderReplies[action]) return;
          event.stopImmediatePropagation();
          window.orderReplies[action] = () => this.onmessage(event);
        });
      }
      postMessage(message, ...args) {
        const match = message.action === held && (held !== 'linePosition' || message.payload.id === 2);
        if (match || held === 'order' && message.payload?.orderToken &&
            (message.action === 'linePosition' || message.action === 'page' && message.payload.summaries)) {
          this.requests.set(message.id, message.action);
        }
        return super.postMessage(message, ...args);
      }
    };
  }, held);
}

async function downloadCopy(page) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download copy', exact: true }).click()]);
  return readFile(await download.path(), 'utf8');
}

async function startNativeExport(page, pauseAt) {
  await page.addInitScript(stage => {
    // Exercise the large-file picker without a 129 MiB fixture. Conversion still runs in the document worker.
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', ({ data }) => {
          if (data.value?.name === 'native-records.jsonl') data.value.size = 129 * 1024 * 1024;
        });
      }
    };
    window.nativeEvents = [];
    const pause = () => new Promise((resolve, reject) => {
      window.finishNativeStep = fail => {
        delete window.finishNativeStep;
        if (fail) reject(new Error('Could not finalize file.'));
        else resolve();
      };
    });
    window.showSaveFilePicker = async () => ({
      createWritable: async () => new WritableStream({
        async write() {
          window.nativeEvents.push('write');
          if (stage === 'write') await pause();
        },
        async close() {
          if (stage === 'close') await pause();
          window.nativeEvents.push('commit');
        },
        abort() { window.nativeEvents.push('abort'); },
      }),
    });
  }, pauseAt);
  await openFile(page, 'native-records.jsonl', '{"count":7}\n');
  await page.getByRole('button', { name: 'Download another format', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Download another format', exact: true });
  await dialog.getByLabel('File format', { exact: true }).selectOption('json');
  await dialog.getByRole('button', { name: 'Create download', exact: true }).click();
  await page.waitForFunction(() => Boolean(window.finishNativeStep));
  return dialog;
}

test('native JSON export stops while the final write is pending', async ({ page }) => {
  const dialog = await startNativeExport(page, 'write');
  await dialog.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.evaluate(() => window.finishNativeStep());
  await expect.poll(() => page.evaluate(() => window.nativeEvents)).toEqual(['write', 'abort']);
  await expect(dialog.getByRole('button', { name: 'Create download', exact: true })).toBeEnabled();
  await expect(page.locator('.toast-message')).toHaveCount(0);
});

test('native JSON export locks Stop during commit and allows retry after a failed close', async ({ page }) => {
  const dialog = await startNativeExport(page, 'close');
  const stop = dialog.getByRole('button', { name: 'Stop', exact: true });
  const create = dialog.getByRole('button', { name: 'Create download', exact: true });
  await expect(stop).toBeDisabled();
  await expect(create).toBeDisabled();
  await page.evaluate(() => window.finishNativeStep(true));
  await expect(dialog.getByRole('alert')).toBeVisible();
  await create.click();
  await page.waitForFunction(() => Boolean(window.finishNativeStep));
  await expect(stop).toBeDisabled();
  await page.evaluate(() => window.finishNativeStep());
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.toast-message')).toContainText('Downloaded native-records.json');
  expect(await page.evaluate(() => window.nativeEvents)).toEqual(['write', 'write', 'commit']);
});

for (const format of ['json', 'jsonl']) {
  test(`distinguishes identical-looking ${format.toUpperCase()} table columns and edits the exact field`, async ({ page }) => {
    const rows = [
      { '': 8, '""': 1, a: { b: 14 }, 'a › b': 'North', id: '0017', Value: 'Authored value' },
      { '': 2, '""': 9, a: { b: 3 }, 'a › b': 'South', id: '0042', Value: 'Second value' },
    ];
    const original = format === 'jsonl' ? rows.map((row) => JSON.stringify(row)).join('\r\n') + '\r\n' : JSON.stringify(rows);
    await openFile(page, 'Colliding fields.' + format, original);
    await page.getByRole('button', { name: 'Read as a table', exact: true }).click();
    const table = page.getByRole('table');
    const empty = '$[""]';
    const literalQuotes = '$[' + JSON.stringify('""') + ']';
    const literalSeparator = '$["a › b"]';
    const heading = (name) => table.getByRole('columnheader', { name, exact: true });
    await expect(heading(empty)).toBeVisible();
    await expect(heading(literalQuotes)).toBeVisible();
    await expect(heading(literalSeparator)).toBeVisible();
    await expect(heading('id')).toBeVisible();

    await page.getByRole('button', { name: 'Columns', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'Choose columns', exact: true });
    await picker.getByRole('checkbox', { name: /^\$\.a\.b(?:\s|$)/u }).check();
    await picker.getByRole('checkbox', { name: /^\$\.Value(?:\s|$)/u }).check();
    await picker.getByRole('checkbox', { name: /^\$\s+Full row$/u }).check();
    await picker.getByRole('button', { name: 'Apply columns', exact: true }).click();
    await expect(heading('$.a.b')).toBeVisible();
    await expect(heading('$.Value')).toBeVisible();
    await expect(heading('$')).toBeVisible();

    await rail(page).getByRole('button', { name: 'Filter', exact: true }).click();
    const filters = page.getByRole('dialog', { name: 'Filter what you see', exact: true });
    const options = await filters.locator('datalist option').evaluateAll((items) =>
      items.map((item) => ({ value: item.value, label: item.label })));
    expect(options).toEqual(expect.arrayContaining([
      { value: empty, label: empty },
      { value: literalQuotes, label: literalQuotes },
      { value: 'a.b', label: '$.a.b' },
      { value: literalSeparator, label: literalSeparator },
    ]));
    await filters.getByRole('button', { name: 'Cancel', exact: true }).click();

    const body = table.locator('tbody tr');
    await heading(empty).getByRole('button').click();
    await expect(heading(empty)).toHaveAttribute('aria-sort', 'ascending');
    await expect(heading(literalQuotes)).toHaveAttribute('aria-sort', 'none');
    await expect(body.first().getByRole('cell', { name: '0042', exact: true })).toBeVisible();
    await heading(literalQuotes).getByRole('button').click();
    await expect(heading(literalQuotes)).toHaveAttribute('aria-sort', 'ascending');
    await expect(body.first().getByRole('cell', { name: '0017', exact: true })).toBeVisible();
    expect(await downloadCopy(page)).toBe(original);

    await page.reload();
    await expect(heading('$.a.b')).toBeVisible();
    await expect(heading(literalQuotes)).toHaveAttribute('aria-sort', 'ascending');
    const lastResult = body.last().getByRole('cell', { name: '3', exact: true });
    const before = await lastResult.boundingBox();
    expect(before).not.toBeNull();
    await lastResult.click();
    await expect(page.locator('.reader-location').getByRole('button', { name: 'b', exact: true })).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Selected content' })).toHaveCount(0);
    expect(await lastResult.boundingBox()).toMatchObject({ y: before.y, height: before.height });
    await body.first().getByRole('cell', { name: '14', exact: true }).dblclick();
    const editor = page.getByRole('dialog', { name: 'Edit value', exact: true });
    await editor.getByLabel('Number', { exact: true }).fill('17');
    await editor.getByRole('button', { name: 'Apply edit', exact: true }).click();
    await expect(editor).toBeHidden();
    const exported = await downloadCopy(page);
    const native = format === 'jsonl' ? exported.trim().split('\n').map(JSON.parse) : JSON.parse(exported);
    expect(native).toEqual([{ ...rows[0], a: { b: 17 } }, rows[1]]);
  });
}

test('uses the exact long JSONL filter and sort field in native exports', async ({ page }) => {
  const prefix = 'ranking'.padEnd(1499, 'q');
  const field = prefix + ' ';
  const rows = [
    JSON.stringify({ id: '000027', [prefix]: 74, [field]: 18 }),
    JSON.stringify({ id: '000063', [prefix]: 18, [field]: 74 }),
  ];
  const source = rows.join('\r\n') + '\n';
  await openFile(page, 'Ranked inspection.jsonl', source);
  const control = (scope, name) => scope.getByRole('button', { name, exact: true });
  const dialog = (name) => page.getByRole('dialog', { name, exact: true });

  async function paste(input) {
    await input.focus();
    await page.keyboard.insertText('/' + field);
  }
  async function exportIds(scope, expected) {
    await control(page, 'Download another format').click();
    const output = dialog('Download another format');
    await expect(output.getByLabel('Scope', { exact: true })).toHaveValue(scope);
    await output.getByLabel('File format', { exact: true }).selectOption('jsonl');
    const [download] = await Promise.all([page.waitForEvent('download'), control(output, 'Create download').click()]);
    const text = await readFile(await download.path(), 'utf8');
    expect(text.trim().split('\n').map((line) => JSON.parse(line).id)).toEqual(expected);
  }

  await control(rail(page), 'Filter').click();
  const filter = dialog('Filter what you see');
  await paste(filter.getByLabel('Field', { exact: true }));
  await filter.getByLabel('Value', { exact: true }).fill('74');
  await control(filter, 'Apply filters').click();
  await expect(rail(page).getByText('Matching records (1)', { exact: true })).toBeVisible();
  await exportIds('results', ['000063']);

  await control(rail(page), 'Reset').click();
  await control(rail(page), 'Sort').click();
  const sorting = dialog('Choose a record order');
  await paste(sorting.getByLabel('Sort by field', { exact: true }));
  await sorting.getByLabel('Direction', { exact: true }).selectOption('true');
  await control(sorting, 'Apply order').click();
  await expect(rail(page).getByText('Sorted by', { exact: false })).toBeVisible();
  await exportIds('file', ['000063', '000027']);
  expect(await downloadCopy(page)).toBe(source);
});

test('keeps sorted JSONL results and native export after an invalid filter', async ({ page }) => {
  const rows = ['{"title":"Birch","score":3}', '{"title":"Cedar","score":18}',
    '{"title":"Maple","score":31}', '{"title":"Oak","score":9007199254740993125}'];
  const original = rows.join('\r\n') + '\r\n';
  await openFile(page, 'grove-report.jsonl', original);
  await filterByScore(page, 10);
  await expect(rail(page).getByText('Matching records (3)', { exact: true })).toBeVisible();
  await sortByScore(page);
  const navigation = rail(page);
  await expect(navigation.locator('.rail-item').first()).toContainText('Oak');
  await navigation.locator('.rail-item').filter({ hasText: 'Maple' }).click();

  await navigation.getByRole('button', { name: 'Filter', exact: true }).click();
  const filter = page.getByRole('dialog', { name: 'Filter what you see' });
  const add = filter.getByRole('button', { name: 'Add condition', exact: true });
  await add.click();
  await add.click();
  const lastRule = filter.locator('.filter-rule').last();
  await lastRule.getByLabel('Field', { exact: true }).fill('score');
  await lastRule.getByLabel('Condition', { exact: true }).selectOption('lt');
  const value = lastRule.getByLabel('Value', { exact: true });
  await value.fill('not-a-number');
  await filter.getByRole('button', { name: 'Apply filters', exact: true }).click();
  await expect(filter.getByRole('alert')).toHaveText('Enter a valid JSON number for this comparison.');
  await expect(value).toBeFocused();
  await expect(value).toHaveAttribute('aria-invalid', 'true');
  await expect(value).toHaveValue('not-a-number');
  await expect(filter.getByLabel('Value', { exact: true })).toHaveCount(3);
  await expect(filter.getByLabel('Value', { exact: true }).first()).toHaveValue('10');
  await expect(page.locator('.record-rail .rail-item[aria-current=true]')).toContainText('Maple');
  await filter.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(navigation.getByText('Matching records (3)', { exact: true })).toBeVisible();
  await expect(navigation.locator('.rail-item').first()).toContainText('Oak');

  await page.getByRole('button', { name: 'Download another format', exact: true }).click();
  const output = page.getByRole('dialog', { name: 'Download another format' });
  await expect(output.getByLabel('Scope', { exact: true })).toHaveValue('results');
  await output.getByLabel('File format', { exact: true }).selectOption('jsonl');
  const [download] = await Promise.all([page.waitForEvent('download'), output.getByRole('button', { name: 'Create download', exact: true }).click()]);
  expect(await readFile(await download.path(), 'utf8')).toBe([rows[3], rows[2], rows[1]].join('\n') + '\n');
  expect(await downloadCopy(page)).toBe(original);
});

test('recovers from an invalid custom column path in the Spanish JSONL reader', async ({ page }, testInfo) => {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/es-es.json', import.meta.url), 'utf8'));
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const source = Buffer.from('{"title":"Café","place":{"region":{"city":"León"}}}\n{"title":"Té","place":{"region":{"city":"Ávila"}}}\n');
  await page.goto('./jsonl-viewer-es-es.html');
  await page.getByLabel(messages['Choose JSONL/NDJSON file'], { exact: true }).setInputFiles({
    name: 'Ubicaciones.jsonl', mimeType: 'application/x-ndjson', buffer: source,
  });
  const heading = page.getByRole('heading', { name: 'Ubicaciones', exact: true });
  await expect(heading).toBeVisible();
  await page.getByRole('button', { name: messages['Read as a table'], exact: true }).click();
  await page.getByRole('button', { name: messages.Columns, exact: true }).click();
  const columns = page.getByRole('dialog', { name: messages['Choose columns'], exact: true });
  const path = columns.getByLabel(messages['Custom column path'], { exact: true });
  const add = columns.getByRole('button', { name: messages['Add column'], exact: true });
  const alert = columns.getByRole('alert');

  await path.fill('$');
  await add.click();
  await expect(alert).toHaveText('Introduce una ruta de campo o selecciona la columna marcada como «Registro completo».');
  await expect(path).toHaveValue('$');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('spanish-custom-column-error.png') });
  await path.fill('/place~2region');
  await add.click();
  await expect(alert).toHaveText('En un puntero JSON, usa ~0 para ~ y ~1 para /.');

  const customPath = '$.place.region.city';
  await path.fill(customPath);
  await expect(alert).toHaveCount(0);
  await add.click();
  await expect(path).toHaveValue('');
  await columns.getByRole('button', { name: messages['Apply columns'], exact: true }).click();
  await expect(columns).toHaveCount(0);
  await expect(heading).toBeVisible();
  const table = page.locator('table.records');
  await expect(table.getByRole('columnheader', { name: customPath, exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: 'León', exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: 'Ávila', exact: true })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: messages['Download copy'], exact: true }).click()]);
  expect(await readFile(await download.path())).toEqual(source);
  expect(errors).toEqual([]);
});

test('keeps an Arabic numeric JSONL filter exact after switching to English', async ({ page }, testInfo) => {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const rows = ['{"title":"Below","score":12.5000000000000000}', '{"title":"Boundary","score":12.5000000000000001}',
    '{"title":"Above","score":12.5000000000000002}', '{"title":"Farther","score":-0.125e2}'];
  const original = rows.join('\r\n') + '\r\n';
  const threshold = '12.5000000000000001';
  const entered = threshold.replace(/[0-9]/gu, (digit) => '٠١٢٣٤٥٦٧٨٩'[Number(digit)]).replace('.', '٫');
  await page.goto('./jsonl-viewer-ar.html');
  await page.getByLabel(messages['Choose JSONL/NDJSON file'], { exact: true }).setInputFiles({
    name: 'exact-score.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(original),
  });
  await expect(page.locator('.visual-reader')).toHaveAttribute('dir', 'rtl');
  const arabicRail = page.getByRole('complementary', { name: messages['File navigation'], exact: true });
  await arabicRail.getByRole('button', { name: messages.Filter, exact: true }).click();
  const arabicFilter = page.getByRole('dialog', { name: messages['Filter what you see'], exact: true });
  await arabicFilter.getByLabel(messages.Field, { exact: true }).fill('score');
  await arabicFilter.getByLabel(messages.Condition, { exact: true }).selectOption('gt');
  await arabicFilter.getByLabel(messages.Value, { exact: true }).fill(entered);
  await arabicFilter.getByRole('button', { name: messages['Apply filters'], exact: true }).click();
  await expect(arabicFilter).toHaveCount(0);
  const matches = page.locator('.record-rail .rail-item');
  await expect(matches).toHaveCount(1);
  await expect(matches.first()).toContainText('Above');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('arabic-localized-results.png') });

  const languages = page.locator('.language-picker');
  await languages.locator('summary').click();
  await languages.getByRole('link', { name: 'English', exact: true }).click();
  await expect(page.locator('.visual-reader')).toHaveAttribute('dir', 'ltr');
  await expect(rail(page).getByText('Matching records (1)', { exact: true })).toBeVisible();
  await expect(matches.first()).toContainText('Above');
  await rail(page).getByRole('button', { name: 'Filter', exact: true }).click();
  const englishFilter = page.getByRole('dialog', { name: 'Filter what you see' });
  await expect(englishFilter.getByLabel('Value', { exact: true })).toHaveValue(threshold);
  await englishFilter.getByRole('button', { name: 'Cancel', exact: true }).click();

  await page.getByRole('button', { name: 'Download another format', exact: true }).click();
  const output = page.getByRole('dialog', { name: 'Download another format' });
  await expect(output.getByLabel('Scope', { exact: true })).toHaveValue('results');
  await output.getByLabel('File format', { exact: true }).selectOption('jsonl');
  const [download] = await Promise.all([page.waitForEvent('download'), output.getByRole('button', { name: 'Create download', exact: true }).click()]);
  expect(await readFile(await download.path(), 'utf8')).toBe(rows[2] + '\n');
  expect(await downloadCopy(page)).toBe(original);
});

for (const format of ['json', 'jsonl']) {
  test(`copies generated and original ${format.toUpperCase()} separately above the source preview limit`, async ({ page, context, baseURL, browserName }) => {
    const lines = format === 'jsonl';
    const record = '{ "id" : "00017", "message" : "\\u6771", "exact" : 9007199254740993125 }';
    const original = (lines ? record : '\uFEFF\r\n' + record + '\r\n').padEnd(1_000_001);
    const file = lines ? original + '\r\n{"id":"00018","untouched":true}' : original;
    const generated = '{\n  "id": "00017",\n  "message": "東",\n  "exact": 9007199254740993125\n}';
    if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
    await openFile(page, 'source-preview-limit.' + format, file);
    await page.getByRole('button', { name: 'Original text', exact: true }).click();
    const controls = page.locator('.source-toolbar');
    await expect(controls.getByText('Generated JSON', { exact: true })).toBeVisible();
    await controls.getByRole('button', { name: 'Copy generated JSON', exact: true }).click();
    await expect(page.getByText('Copied generated JSON.', { exact: true })).toBeVisible();
    if (browserName === 'chromium') expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(generated);

    await controls.getByRole('button', { name: 'Copy original text', exact: true }).click();
    await expect(page.getByText('Copied original text.', { exact: true })).toBeVisible();
    if (browserName === 'chromium') {
      expect(await page.evaluate(async (source) => (await navigator.clipboard.readText()) === source, original)).toBe(true);
    }
    expect((await downloadCopy(page)) === file).toBe(true);
  });
}

test('selects, orders and edits native JSON array records by physical path', async ({ page }) => {
  const records = Array.from({ length: 60 }, (_, score) => ({ name: 'Route ' + score, score }));
  const original = JSON.stringify(records, null, 2) + '\n';
  await openFile(page, 'array-records.json', original);
  await filterByScore(page, 30);
  const navigation = rail(page);
  const first = navigation.locator('.rail-item').first();
  await expect(navigation.getByText('Matching records (29)', { exact: true })).toBeVisible();
  await expect(first).toContainText('Route 31');
  await expect(first).toHaveAttribute('aria-current', 'true');

  await sortByScore(page);
  await expect(first).toContainText('Route 59');
  await expect(first).toContainText('score = 59');
  await expect(first).toContainText('Record 60');
  await expect(first).toHaveAttribute('aria-current', 'true');
  await navigation.getByRole('button', { name: 'Next records', exact: true }).click();
  await expect(first).toContainText('Route 34');
  await navigation.getByRole('button', { name: 'Previous records', exact: true }).click();
  await expect(first).toHaveAttribute('aria-current', 'true');
  expect(await downloadCopy(page)).toBe(original);

  await expect(tree(page).getByRole('button', { name: 'Item 60', exact: true })).toHaveAttribute('aria-current', 'true');
  await tree(page).getByRole('button', { name: 'Expand Item 60', exact: true }).click();
  await tree(page).getByRole('button', { name: 'score', exact: true }).click();
  const details = page.getByRole('complementary', { name: 'Selected content' });
  await details.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Edit value', exact: true });
  await editor.getByLabel('Number', { exact: true }).fill('999');
  await editor.getByRole('button', { name: 'Apply edit', exact: true }).click();
  await expect(first).toContainText('score = 999');
  const edited = JSON.parse(await downloadCopy(page));
  expect(edited).toEqual([...records.slice(0, -1), { name: 'Route 59', score: 999 }]);
  await page.getByRole('button', { name: 'Undo edit', exact: true }).click();
  expect(await downloadCopy(page)).toBe(original);

  await page.getByRole('button', { name: 'Read as a table', exact: true }).click();
  const table = page.getByRole('table');
  await expect(table.locator('tbody tr')).toHaveCount(29);
  await expect(table.locator('tbody tr').first()).toContainText('Route 59');
  await expect(table.getByRole('columnheader', { name: 'score' })).toHaveAttribute('aria-sort', 'descending');
});

for (const format of ['json', 'jsonl']) test('keeps the same ' + format + ' record visible when an edit moves it between sorted pages', async ({ page }) => {
  const data = Array.from({ length: 110 }, (_, index) => ({ title: 'Sample ' + (index + 1), score: index + 1 }));
  const encode = () => format === 'jsonl' ? data.map(row => JSON.stringify(row)).join('\r\n') + '\r\n' : JSON.stringify(data);
  const original = encode();
  await openFile(page, 'Scores.' + format, original);
  await filterByScore(page, -1);
  await expect(rail(page).getByText('Matching records (110)', { exact: true })).toBeVisible();
  await sortByScore(page);
  const selected = rail(page).locator('.rail-item[aria-current=true]');
  await expect(selected).toContainText('Sample 110');
  await page.getByRole('button', { name: 'Read as a table', exact: true }).click();
  const row = page.getByRole('table').locator('tbody tr.selected');
  await expect(row).toContainText('Sample 110');
  await row.getByRole('cell', { name: '110', exact: true }).dblclick();
  const editor = page.getByRole('dialog', { name: 'Edit value', exact: true });
  await editor.getByLabel('Number', { exact: true }).fill('0');
  await editor.getByRole('button', { name: 'Apply edit', exact: true }).click();
  data.at(-1).score = 0;
  const edited = encode();
  for (const [action, score, source] of [['', '0', edited], ['Undo edit', '110', original], ['Redo edit', '0', edited]]) {
    if (action) await page.getByRole('button', { name: action, exact: true }).click();
    await expect(selected).toContainText('score = ' + score);
    await expect(row).toContainText('Sample 110');
    await expect(row.getByRole('cell', { name: score, exact: true })).toBeVisible();
    expect(await downloadCopy(page)).toBe(source);
  }
});

for (const format of ['json', 'jsonl']) test('does not show unfiltered ' + format + ' rows while a search is pending', async ({ page }) => {
  await holdRecordReplies(page, 'scan');
  const rows = [{ title: 'Birch', score: 1 }, { title: 'Cedar', score: 2 }];
  const source = format === 'json' ? JSON.stringify(rows) : rows.map(row => JSON.stringify(row)).join('\n');
  await openFile(page, 'Trees.' + format, source);
  await page.getByRole('button', { name: 'Read as a table', exact: true }).click();
  const table = page.getByRole('table');
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await filterByScore(page, 1);
  await page.waitForFunction(() => window.orderReplies.scan);
  await expect(page.getByRole('button', { name: 'Download another format', exact: true })).toBeDisabled();
  await expect(table.locator('tbody tr')).toHaveCount(0);
  await page.evaluate(() => window.orderReplies.scan());
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(table.locator('tr.selected')).toContainText('Cedar');
  expect(await downloadCopy(page)).toBe(source);
});

test('keeps a newer JSONL search when the appended record position arrives late', async ({ page }) => {
  await holdRecordReplies(page, 'linePosition');
  const before = '{"title":"Birch","score":1}\r\n{"title":"Cedar","score":2}\r\n';
  await openFile(page, 'Append.jsonl', before);
  await filterByScore(page, 1);
  const selected = rail(page).locator('.rail-item[aria-current=true]');
  await expect(selected).toContainText('Cedar');
  await page.locator('.reader-workflows').getByRole('button', { name: 'More', exact: true }).click();
  await page.locator('.reader-dropdown').getByRole('button', { name: /^Add a record/ }).click();
  const added = '{"title":"Willow","score":3}';
  await page.getByRole('textbox', { name: 'JSON value', exact: true }).fill(added);
  await page.getByRole('button', { name: 'Apply edit', exact: true }).click();
  await page.waitForFunction(() => window.orderReplies.linePosition);
  const search = rail(page).getByRole('textbox', { name: 'Find records', exact: true });
  await search.fill('Cedar');
  await search.press('Enter');
  await expect(selected).toContainText('Cedar');
  await page.evaluate(() => window.orderReplies.linePosition());
  await expect(rail(page).getByText('Matching records (1)', { exact: true })).toBeVisible();
  await expect(search).toHaveValue('Cedar');
  await expect(selected).toContainText('Cedar');
  expect(await downloadCopy(page)).toBe(before + added + '\r\n');
});

test('keeps JSONL selection and record labels in sync with the sorted results', async ({ page }) => {
  const original = '{"id":117,"score":1}\n{"id":212,"score":41}\n{"id":189,"score":89}\n';
  await openFile(page, 'ranked-records.jsonl', original);
  await filterByScore(page, 2);
  const navigation = rail(page);
  const first = navigation.locator('.rail-item').first();
  await expect(first).toContainText('Record 2');
  await expect(first).toHaveAttribute('aria-current', 'true');

  await sortByScore(page);
  await expect(first).toContainText('id = 189');
  await expect(first).toContainText('Record 3');
  await expect(first).toContainText('score = 89');
  await expect(first).toHaveAttribute('aria-current', 'true');
  await expect(tree(page).locator('.tree-row').first()).toContainText('Record 3');

  await filterByScore(page, 100);
  await expect(navigation.getByText('Matching records (0)', { exact: true })).toBeVisible();
  await expect(tree(page)).toHaveCount(0);
  expect(await downloadCopy(page)).toBe(original);
});

test('keeps the selected JSONL record and reports the actual order after a rejected sort', async ({ page }) => {
  const rows = Array.from({ length: 81 }, (_, index) => ({
    id: 'LOAD-' + String(index + 1).padStart(3, '0'), score: index + 1,
    payload: String(99 - index).padStart(3, '0') + 'x'.repeat(199_997),
  }));
  await openFile(page, 'load-checks.jsonl', rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  await filterByScore(page, 0);
  await sortByScore(page);
  const navigation = rail(page);
  await expect(navigation.locator('.rail-item').first()).toContainText('LOAD-081');
  await page.getByRole('button', { name: 'Read as a table', exact: true }).click();
  const table = page.getByRole('table');
  const header = table.getByRole('columnheader', { name: 'payload', exact: true });
  const selected = table.getByRole('button', { name: 'Record 12', exact: true });
  await selected.click();
  const railSelection = navigation.locator('.rail-item').filter({ hasText: 'LOAD-012' });
  await expect(railSelection).toHaveAttribute('aria-current', 'true');
  await page.getByRole('button', { name: 'Close details', exact: true }).click();
  await header.getByRole('button').click();
  await expect(navigation.getByRole('alert')).toContainText('The sort values are too large.');
  await expect(navigation.getByText('Sorted by')).toHaveCount(0);
  await expect(header).toHaveAttribute('aria-sort', 'none');
  await expect(selected).toHaveAttribute('aria-current', 'true');
  await expect(railSelection).toHaveAttribute('aria-current', 'true');
  await expect(table.locator('tbody tr').first()).toContainText('LOAD-001');

  async function exportRows(expected) {
    await page.getByRole('button', { name: 'Download another format', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Download another format', exact: true });
    await expect(dialog.getByLabel('Scope', { exact: true })).toHaveValue('results');
    await dialog.getByLabel('Columns · One field per line, or leave empty', { exact: true }).fill('id\nscore');
    const [file] = await Promise.all([page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Create download', exact: true }).click()]);
    expect(file.suggestedFilename()).toBe('load-checks-matches.csv');
    expect(await readFile(await file.path(), 'utf8')).toBe('\uFEFFid,score\r\n' +
      expected.map(({ id, score }) => `${id},${score}\r\n`).join(''));
  }
  await exportRows(rows);

  await filterByScore(page, 78);
  await expect(navigation.getByText('Matching records (3)', { exact: true })).toBeVisible();
  await expect(header).toHaveAttribute('aria-sort', 'ascending');
  await expect(navigation.locator('.rail-item').first()).toContainText('LOAD-081');
  await exportRows(rows.slice(-3).reverse());
});

test('keeps the table chosen during JSONL sorting when the first result is unreadable', async ({ page }) => {
  await holdRecordReplies(page);
  const original = 'broken row\r\n{"title":"Cedar"}\r\n{"title":"Willow"}\r\n';
  await openFile(page, 'mixed-order.jsonl', original);
  const navigation = rail(page);
  const records = navigation.locator('.rail-item');
  await records.filter({ hasText: 'Cedar' }).click();
  await expect(records.filter({ hasText: 'Cedar' })).toHaveAttribute('aria-current', 'true');
  await sortByScore(page);
  await page.waitForFunction(() => window.orderReplies.order);
  const tableMode = page.getByRole('button', { name: 'Read as a table', exact: true });
  await tableMode.click();
  await expect(tableMode).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => window.orderReplies.order());
  await page.waitForFunction(() => window.orderReplies.page);
  await page.evaluate(() => window.orderReplies.page());

  const first = records.first();
  await expect(first).toContainText('Unreadable line');
  await expect(first).toHaveAttribute('aria-current', 'true');
  await expect(tableMode).toHaveAttribute('aria-pressed', 'true');
  const rows = page.getByRole('table').locator('tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText('This line is not valid JSON.');
  await expect(rows.nth(1)).toContainText('Cedar');

  await first.click();
  await expect(page.getByRole('button', { name: 'Original text', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.source-scroll')).toContainText('broken row');
  expect(await downloadCopy(page)).toBe(original);
});

test('keeps the table while a sorted rail replaces a JSON selection outside the filter', async ({ page }) => {
  await holdRecordReplies(page);
  const original = '[{"title":"Birch","score":2},{"title":"Cedar","score":12},{"title":"Willow","score":30}]';
  await openFile(page, 'order-filter.json', original);
  await filterByScore(page, 10);
  const selected = rail(page).locator('.rail-item[aria-current=true]');
  await expect(selected).toContainText('Cedar');
  const excluded = tree(page).locator('.tree-node > .tree-children > .tree-node > .tree-row > .tree-key').first();
  await excluded.click();
  await expect(excluded).toHaveAttribute('aria-current', 'true');
  await expect(selected).toHaveCount(0);

  await sortByScore(page);
  await page.waitForFunction(() => window.orderReplies.order);
  const tableMode = page.getByRole('button', { name: 'Read as a table', exact: true });
  await tableMode.click();
  await expect(tableMode).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => window.orderReplies.order());
  await page.waitForFunction(() => window.orderReplies.page && window.orderReplies.outside);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(tableMode).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => window.orderReplies.page());
  await expect(selected).toContainText('Willow');
  await expect(tableMode).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('table').locator('tbody tr').first()).toContainText('Willow');
  expect(await downloadCopy(page)).toBe(original);
});

for (const format of ['json', 'jsonl']) {
  test('follows late physical ' + format.toUpperCase() + ' records across clearing, jumps and history', async ({ page }) => {
    const lines = format === 'jsonl';
    const id = (number) => 'WATER-' + String(number).padStart(4, '0');
    const records = Array.from({ length: 432 }, (_, index) => ({
      id: id(index + 1), score: index + 1,
      memo: [23, 87, 379].includes(index + 1) ? 'shore intake revisit' : index + 1 === 351 ? 'amber station retest' : 'routine flow inspection',
    }));
    const original = (lines ? records.map((record) => JSON.stringify(record)).join('\n') : JSON.stringify(records, null, 2)) + '\n';
    await openFile(page, 'flow-inspections.' + format, original);
    const navigation = rail(page);
    const find = navigation.getByRole('textbox', { name: 'Find records', exact: true });
    const density = page.getByLabel('Rows per page', { exact: true });
    const view = (name) => page.getByRole('button', { name, exact: true });
    const rows = page.getByRole('table').locator('tbody tr');
    const railRow = (number) => navigation.locator('.rail-item').filter({ hasText: id(number) });
    const tableRow = (number) => rows.filter({ hasText: id(number) });
    async function search(query, count) {
      await find.fill(query);
      await find.press('Enter');
      await expect(navigation.getByText('Matching records (' + count + ')', { exact: true })).toBeVisible();
    }
    async function jump(number) {
      await navigation.getByRole('button', { name: lines ? 'Jump to a record' : 'Jump to a field', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: lines ? 'Jump to a record or field' : 'Jump to a field', exact: true });
      await dialog.getByRole('textbox').fill(lines ? String(number) : '$[' + (number - 1) + ']');
      await dialog.getByRole('button', { name: 'Jump', exact: true }).click();
      await expect(dialog).toBeHidden();
    }
    async function selected(number) {
      await expect(railRow(number)).toHaveAttribute('aria-current', 'true');
      await expect(tableRow(number)).toHaveClass(/selected/u);
    }
    async function revealed(number) {
      await selected(number);
      await expect.poll(() => tableRow(number).evaluate((row) => {
        const bounds = row.getBoundingClientRect();
        const pane = row.closest('.table-scroll').getBoundingClientRect();
        return bounds.top >= pane.top && bounds.bottom <= pane.bottom;
      })).toBe(true);
    }

    await search('shore intake revisit', 3);
    await sortByScore(page);
    await railRow(379).click();
    await view('Read as a table').click();
    await density.selectOption('50');
    await selected(379);

    await navigation.getByRole('button', { name: 'Clear search', exact: true }).click();
    await selected(379);
    await expect(rows.first()).toContainText(id(382));
    await expect(page.locator('.page-count')).toContainText('51–100 of 432 rows');

    await view('Previous rows page').click();
    await expect(rows.first()).toContainText(id(432));
    await navigation.getByRole('button', { name: 'Next records', exact: true }).click();
    await expect(navigation.locator('.rail-pagination')).toContainText('76–100');
    await expect(tableRow(379)).toHaveCount(0);
    await tableRow(432).getByRole('button', { name: 'Record 432', exact: true }).click();
    await selected(432);
    await expect(rows.first()).toContainText(id(432));

    await jump(215);
    await selected(215);
    await expect(rows.first()).toContainText(id(232));
    await expect(page.locator('.page-count')).toContainText('201–250 of 432 rows');
    await density.selectOption('25');
    await expect(page.locator('.page-count')).toContainText('201–225 of 432 rows');
    await revealed(215);

    const pageNumber = page.getByRole('textbox', { name: 'Page number for rows', exact: true });
    await pageNumber.fill('12');
    await pageNumber.press('Enter');
    await expect(page.locator('.page-count')).toContainText('276–300 of 432 rows');
    await expect(rows.first()).toContainText(id(157));
    await density.selectOption('50');
    await expect(page.locator('.page-count')).toContainText('251–300 of 432 rows');
    await expect(tableRow(157)).toHaveCount(1);
    await expect(tableRow(215)).toHaveCount(0);
    await expect(railRow(215)).toHaveAttribute('aria-current', 'true');

    await view('Original text').click();
    await expect(page.locator('.source-scroll')).toContainText(id(215));
    await view('Read as a table').click();
    await revealed(215);

    await search('amber station retest', 1);
    await selected(351);
    await view('Go back').click();
    await expect(view('Read item by item')).toHaveAttribute('aria-pressed', 'true');
    await expect(tree(page).getByRole('button', { name: (lines ? 'Record ' : 'Item ') + '215', exact: true })).toHaveAttribute('aria-current', 'true');
    await expect(navigation.getByText('Matching records (1)', { exact: true })).toBeVisible();
    await expect(rows).toHaveCount(0);
    await view('Go forward').click();
    await expect(view('Read as a table')).toHaveAttribute('aria-pressed', 'true');
    await selected(351);

    await navigation.getByRole('button', { name: 'Clear search', exact: true }).click();
    await navigation.getByRole('button', { name: 'Sort', exact: true }).click();
    const order = page.getByRole('dialog', { name: 'Choose a record order', exact: true });
    await order.getByLabel('Sort by field', { exact: true }).fill('');
    await order.getByRole('button', { name: 'Apply order', exact: true }).click();
    await selected(351);
    await expect(rows.first()).toContainText(id(351));
    expect(await downloadCopy(page)).toBe(original);
  });
}

test('filters a named JSON array branch and returns to the whole-file outline', async ({ page }) => {
  const original = '{"routes":[{"name":"Road","score":5},{"name":"Trail","score":40}],"other":[{"name":"Bay","score":90}]}';
  await openFile(page, 'nested-records.json', original);
  await tree(page).getByRole('button', { name: 'routes', exact: true }).click();
  const details = page.getByRole('complementary', { name: 'Selected content' });
  await details.getByRole('button', { name: 'Filter this array', exact: true }).click();
  await applyScoreFilter(page, 20);
  const navigation = rail(page);
  await expect(navigation.getByText('$.routes', { exact: true })).toBeVisible();
  await expect(navigation.getByText('Matching records (1)', { exact: true })).toBeVisible();
  const first = navigation.locator('.rail-item').first();
  await expect(first).toContainText('Trail');
  await expect(first).toHaveAttribute('aria-current', 'true');
  await navigation.getByRole('button', { name: 'Entire file', exact: true }).click();
  await expect(navigation.getByRole('heading', { name: 'Main branches', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Tree diagram', exact: true }).click();
  const outline = navigation.locator('details');
  await expect(outline).not.toHaveAttribute('open');
  await outline.getByText('Main branches', { exact: true }).click();
  await expect(outline.getByRole('button', { name: /routes/ })).toBeVisible();
  expect(await downloadCopy(page)).toBe(original);
});

test('downloads the current nested JSON results with confirmed order and original number spelling', async ({ page }) => {
  const low = '{"name":"West bridge","score":5,"reading":9007199254740993}';
  const first = '{"name":"North bridge","score":22,"reading":-0,"tolerance":1.250e-6}';
  const second = '{"name":"East bridge","score":47,"reading":9007199254740997}';
  const original = `{"routes":[${low},${first},${second}],"other":[{"name":"South bridge","score":900}]}\r\n`;
  await openFile(page, 'bridge-survey.json', original);
  const convert = page.getByRole('button', { name: 'Download another format', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Download another format', exact: true });
  const scope = (dialog) => dialog.getByLabel('Scope', { exact: true });
  const format = dialog.getByLabel('File format', { exact: true });
  await convert.click();
  await expect(scope(dialog).locator('option[value=results]')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  await tree(page).getByRole('button', { name: 'routes', exact: true }).click();
  await page.getByRole('button', { name: 'Filter this array', exact: true }).click();
  await applyScoreFilter(page, 10);
  await expect(rail(page).getByText('Matching records (2)', { exact: true })).toBeVisible();
  await sortByScore(page);
  await expect(rail(page).locator('.rail-item').first()).toContainText('East bridge');

  async function exportResults(kind, extension) {
    await convert.click();
    await expect(scope(dialog)).toHaveValue('results');
    await format.selectOption(kind);
    const [copy] = await Promise.all([page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Create download', exact: true }).click()]);
    expect(copy.suggestedFilename()).toBe(`bridge-survey-matches.${extension}`);
    await expect(dialog).toBeHidden();
    return readFile(await copy.path(), 'utf8');
  }
  expect(await exportResults('pretty', 'json')).toBe(`[
  {
    "name": "East bridge",
    "score": 47,
    "reading": 9007199254740997
  },
  {
    "name": "North bridge",
    "score": 22,
    "reading": -0,
    "tolerance": 1.250e-6
  }
]\n`);
  expect(await exportResults('jsonl', 'jsonl')).toBe(second + '\n' + first + '\n');

  await page.getByRole('button', { name: 'Edit multiple values', exact: true }).click();
  const batch = page.getByRole('dialog', { name: 'Edit multiple values', exact: true });
  await expect(scope(batch).locator('option[value=results]')).toHaveCount(0);
  await batch.getByRole('button', { name: 'Close', exact: true }).click();

  await filterByScore(page, 1000);
  await expect(rail(page).getByText('Matching records (0)', { exact: true })).toBeVisible();
  expect(await exportResults('pretty', 'json')).toBe('[]\n');
  expect(await exportResults('jsonl', 'jsonl')).toBe('');
  expect(await downloadCopy(page)).toBe(original);
});

test('waits for a native JSON filter and sort to confirm before opening result export', async ({ page }) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.releaseRecords = {};
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', (event) => {
          const result = event.data.value;
          const phase = Number.isInteger(result?.available) ? 'filter' : typeof result?.token === 'string' ? 'order' : '';
          if (!phase) return;
          event.stopImmediatePropagation();
          window.releaseRecords[phase] = () => this.onmessage(event);
        });
      }
    };
  });
  const original = '[{"score":1},{"score":2},{"score":3}]';
  await openFile(page, 'record-export.json', original);
  const actions = page.locator('.reader-workflows');
  const convert = actions.getByRole('button', { name: 'Download another format', exact: true });
  await filterByScore(page, 1);
  await expect.poll(() => page.evaluate(() => typeof window.releaseRecords.filter)).toBe('function');
  await expect(convert).toBeDisabled();
  await expect(actions.getByRole('status')).toHaveText('Finding matches…');
  await page.evaluate(() => window.releaseRecords.filter());
  await expect(convert).toBeEnabled();

  await sortByScore(page);
  await expect.poll(() => page.evaluate(() => typeof window.releaseRecords.order)).toBe('function');
  await expect(convert).toBeDisabled();
  await expect(actions.getByRole('status')).toHaveText('Sorting…');
  expect(await downloadCopy(page)).toBe(original);
  await page.evaluate(() => window.releaseRecords.order());
  await convert.click();
  const dialog = page.getByRole('dialog', { name: 'Download another format', exact: true });
  await expect(dialog.getByLabel('Scope', { exact: true })).toHaveValue('results');
});

test('saves only the filtered JSONL field and restores the original bytes on undo', async ({ page }) => {
  const kept = '{"score":7,\r"status":"draft","text":"field  \\u2028  day   \\u2029    two"}';
  const skipped = '{"score":1,"status":"draft","text":"unchanged"}';
  const original = kept + '\r\n' + skipped + '\r\n';
  await openFile(page, 'field-notes.jsonl', original);
  await filterByScore(page, 5);
  await expect(rail(page).getByText('Matching records (1)', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit multiple values', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit multiple values', exact: true });
  await expect(dialog.getByLabel('Scope')).toHaveValue('results');
  await dialog.getByLabel('Operation').selectOption('field');
  await dialog.getByLabel('Field path').fill('status');
  await dialog.getByLabel('New JSON value').fill('["reviewed"]');
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect(dialog.getByText('Values to update (1)', { exact: true })).toBeFocused();
  await dialog.getByRole('button', { name: 'Apply changes' }).click();
  await expect(dialog).toBeHidden();

  const output = await downloadCopy(page);
  expect(output.endsWith('\r\n' + skipped + '\r\n')).toBe(true);
  expect(JSON.parse(output.split('\r\n')[0])).toEqual({ ...JSON.parse(kept), status: ['reviewed'] });
  await page.getByRole('button', { name: 'Undo edit', exact: true }).click();
  expect(await downloadCopy(page)).toBe(original);
});

test('tells the user a batch exceeds the edit cap without showing an apply action', async ({ page }) => {
  const original = '{"stage":"queued"}\n'.repeat(10_001);
  await openFile(page, 'batch-cap.jsonl', original);
  await page.getByRole('button', { name: 'Edit multiple values', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit multiple values', exact: true });
  await dialog.getByLabel('Find text', { exact: true }).fill('queued');
  await dialog.getByLabel('Replace with', { exact: true }).fill('done');
  await dialog.getByRole('button', { name: 'Preview changes', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('This batch would change at least 10,001 values, exceeding the limit of 10,000.',
    { timeout: 20_000 });
  await expect(dialog.getByRole('button', { name: 'Apply changes', exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  expect(await downloadCopy(page)).toBe(original);
});

test('edits and downloads a wide numeric JSON branch within the real draft limit', async ({ page }) => {
  const measurements = '[' + '0,'.repeat(149_999) + '0]';
  const original = '{"measurements":' + measurements + ',"status":"unchanged"}\r\n';
  await openFile(page, 'station-window.json', original);
  await tree(page).getByRole('button', { name: 'measurements', exact: true }).click();
  await page.getByRole('complementary', { name: 'Selected content' }).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Edit value', exact: true });
  const input = editor.getByLabel('JSON value', { exact: true });
  expect((await input.inputValue()) === measurements).toBe(true);
  await editor.getByRole('button', { name: 'Format', exact: true }).click();
  expect((await input.inputValue()) === measurements).toBe(true);
  await input.focus();
  await expect(input).toBeFocused();
  await input.evaluate((field, last) => field.setSelectionRange(last, last + 1), measurements.length - 2);
  await page.keyboard.insertText('7');
  expect(await input.evaluate((field) => field.value.endsWith('0,0,7]'))).toBe(true);
  await editor.getByRole('button', { name: 'Apply edit', exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect((await downloadCopy(page)) === original.replace('0],"status"', '7],"status"')).toBe(true);
  await page.getByRole('button', { name: 'Undo edit', exact: true }).click();
  expect((await downloadCopy(page)) === original).toBe(true);
});
