import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const button = (target, name) => target.getByRole('button', { name, exact: true });
const comparison = (page) => page.getByRole('dialog', { name: 'Compare differences', exact: true });
const resultRows = (dialog) => dialog.locator('.diff-grid tbody tr');
async function choose(page, picker, name, text, mimeType = 'application/json') {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), picker.click()]);
  await chooser.setFiles({ name, mimeType, buffer: Buffer.from(text) });
}

test.beforeEach(async ({ context, baseURL }) => {
  const { origin } = new URL(baseURL);
  await context.route(/^https?:/u, (route) => {
    const request = route.request();
    return new URL(request.url()).origin === origin && ['GET', 'HEAD'].includes(request.method()) ? route.continue() : route.abort();
  });
});

test('compares a JSON download with duplicate fields through paste and the file picker', async ({ page }, testInfo) => {
  await page.goto('./json-diff-en.html');
  const original = '\uFEFF{\r\n  "delivery": {\r\n    "status": "waiting",\r\n    "status": "ready"\r\n  },\r\n  "id": 9007199254740997123\r\n}\r\n';
  await choose(page, button(page, 'Choose JSON file'), 'Dispatch.json', original);
  const dialog = comparison(page);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.duplicate-key-notice')).toContainText('The viewer shows the last value');
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
  const nativeCopy = testInfo.outputPath('dispatch-native.json');
  await download.saveAs(nativeCopy);
  expect(await readFile(nativeCopy)).toEqual(Buffer.from(original));
  await button(page, 'Compare differences').click();

  const paste = dialog.getByRole('textbox', { name: 'Paste JSON', exact: true });
  const compareButton = button(dialog, 'Compare');
  const comparisonWarning = dialog.getByRole('status', { name: 'Comparison', exact: true });
  const originalWarning = dialog.getByRole('status', { name: 'Original', exact: true });
  const match = dialog.getByText('The values match', { exact: true });
  await paste.fill(original);
  await compareButton.click();
  await expect(match).toBeVisible();
  await expect(originalWarning).toContainText('Dispatch.json');
  await expect(comparisonWarning).toContainText('Pasted content');
  await expect(comparisonWarning).toContainText('The first is at line 4, column 5.');
  await expect(comparisonWarning).toContainText('"status"');

  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(dialog, 'Choose a JSON file to compare').click()]);
  await picker.setFiles(nativeCopy);
  await expect(comparisonWarning).toContainText('dispatch-native.json');
  await expect(match).toBeVisible();

  await paste.fill(original.replace('ready', 'shipped').replace('7123', '7124'));
  await compareButton.click();
  await expect(button(dialog, 'Changed 2')).toBeVisible();
  const differences = resultRows(dialog);
  await expect(differences.filter({ hasText: '$.delivery.status' }).getByRole('cell')).toHaveText(['ready', 'shipped']);
  await expect(differences.filter({ hasText: '$.id' }).getByRole('cell')).toHaveText(['9007199254740997123', '9007199254740997124']);
  await expect(comparisonWarning).toContainText('Pasted content');

  await paste.fill('{"status":"waiting","status":"ready",}');
  await compareButton.click();
  await expect(dialog.getByRole('alert')).toContainText('The draft is not valid JSON.');
  await expect(comparisonWarning).toHaveCount(0);
  await expect(originalWarning).toHaveCount(0);
});

test('aligns reordered records by a unique field in a wide JSON comparison', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./json-diff-en.html');
  const old = '{"items":[{"id":901,"name":"Valve","price":12},{"id":902,"name":"Clamp","price":5},{"id":903,"name":"Ring","price":3}],"revision":6}';
  const revised = '{"items":[{"id":902,"name":"Clamp","price":5},{"id":901.0,"name":"Valve","price":14},{"id":904,"name":"Seal","price":7}],"revision":7}';
  await choose(page, button(page, 'Choose JSON file'), 'Stock July.json', old);
  const dialog = comparison(page);
  await choose(page, button(dialog, 'Choose a JSON file to compare'), 'Stock August.json', revised);
  await expect(button(dialog, 'All 5')).toBeVisible();
  await expect(button(dialog, 'Added 1')).toBeVisible();
  await expect(button(dialog, 'Removed 1')).toBeVisible();
  await expect(button(dialog, 'Changed 2')).toBeVisible();
  await expect(button(dialog, 'Reordered 1')).toBeVisible();
  const changes = resultRows(dialog);
  await expect(changes.filter({ hasText: 'id = 901' }).getByRole('cell')).toHaveText(['12', '14']);
  await expect(changes.filter({ hasText: 'id = 901' })).toContainText('$.items[0].price');
  await expect(changes.filter({ hasText: 'id = 901' })).toContainText('$.items[1].price');
  await expect(dialog.getByRole('columnheader', { name: 'Stock July.json', exact: true })).toBeVisible();
  await expect(dialog.getByRole('columnheader', { name: 'Stock August.json', exact: true })).toBeVisible();
  const geometry = await dialog.evaluate((element) => {
    const grid = element.querySelector('.diff-grid');
    return { width: element.clientWidth, grid: grid.clientWidth, overflow: getComputedStyle(grid).overflowY };
  });
  expect(geometry.width).toBeGreaterThan(1050);
  expect(geometry.grid).toBeGreaterThan(1000);
  expect(geometry.overflow).toBe('visible');

  await dialog.getByRole('combobox', { name: 'Align by', exact: true }).selectOption('position');
  await expect(button(dialog, 'Reordered 1')).toHaveCount(0);
  await expect(changes.filter({ has: page.getByRole('button', { name: '$.items[1].price', exact: true }) }).getByRole('cell')).toHaveText(['5', '14']);

  await page.setViewportSize({ width: 390, height: 844 });
  const fit = await dialog.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    const grid = element.querySelector('.diff-grid');
    return { left, right, gridFits: grid.scrollWidth <= grid.clientWidth + 1 };
  });
  expect(fit.left).toBeGreaterThanOrEqual(0);
  expect(fit.right).toBeLessThanOrEqual(390);
  expect(fit.gridFits).toBe(true);
});

test('matches unkeyed values and opens the original moved item on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./json-diff-en.html');
  await choose(page, button(page, 'Choose JSON file'), 'old.json', '{"log":[{"x":1},{"x":2}],"days":[1,2,3,4]}');
  const dialog = comparison(page);
  await expect(dialog.getByRole('combobox', { name: 'Align by' })).toHaveValue('auto');
  await dialog.getByRole('textbox', { name: 'Paste JSON', exact: true })
    .fill('{"log":[{"x":2},{"x":1}],"days":[0,1,2,3,4]}');
  await button(dialog, 'Compare').click();
  await expect(button(dialog, 'All 2')).toBeVisible();
  await expect(button(dialog, 'Added 1')).toBeVisible();
  await expect(button(dialog, 'Changed 0')).toBeVisible();
  await expect(resultRows(dialog).filter({ hasText: '$.days[0]' }).getByRole('button')).toHaveCount(0);
  await button(dialog, 'Reordered 1').click();
  await expect(resultRows(dialog)).toHaveCount(1);
  await expect(resultRows(dialog)).toContainText('$.log[1]');
  await button(dialog, '$.log[0]').click();
  await expect(dialog).toHaveCount(0);
  await expect(button(page, 'Tree diagram')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(page, 'log')).toBeVisible();
  await expect(button(page, 'Item 1')).toBeVisible();
});

test('reports an oversized JSON array compared by position without changing keyed siblings', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./json-diff-en.html');
  const entries = Array.from({ length: 50_001 }, (_, id) => ({ id }));
  const pins = [{ id: 'north' }, { id: 'south' }];
  const before = JSON.stringify({ entries, pins });
  const after = JSON.stringify({ entries: [...entries.slice(1), entries[0]], pins: pins.toReversed() });
  await choose(page, button(page, 'Choose JSON file'), 'Inventory before.json', before);
  const dialog = comparison(page);
  await choose(page, button(dialog, 'Choose a JSON file to compare'), 'Inventory after.json', after);
  const notice = dialog.getByText('An array exceeded the key matching limit (50,000 records). Compared that array by position.', { exact: true });
  await expect(notice).toBeVisible({ timeout: 15_000 });
  await expect(button(dialog, 'Changed 50,001')).toBeVisible();
  await expect(button(dialog, 'Reordered 1')).toBeVisible();
  await button(dialog, 'Reordered 1').click();
  await expect(resultRows(dialog)).toHaveCount(1);
  await expect(resultRows(dialog).first()).toContainText('$.pins');

  await dialog.getByRole('combobox', { name: 'Align by', exact: true }).selectOption('position');
  await expect(button(dialog, 'Changed 50,003')).toBeVisible({ timeout: 15_000 });
  await expect(button(dialog, 'Reordered 1')).toHaveCount(0);
  await expect(notice).toHaveCount(0);
});

test('compares complete JSONL and NDJSON files by line number or key and labels pasted changes', async ({ page }) => {
  await page.goto('./jsonl-viewer-en.html');
  const old = '{"id":"north","count":7}\n{"id":"west","count":4}\n{"id":"south","status":"waiting"}\n{"id":"retired"}';
  const revised = '{"id":"west","count":4}\r\n{"id":"north","count":8}\r\n{"id":"south","status":"shipped"}\r\n{"id":"published"}';
  await choose(page, button(page, 'Choose JSONL/NDJSON file'), 'Dispatch original.jsonl', old, 'application/x-ndjson');
  await button(page, 'Compare differences').click();
  const dialog = comparison(page);
  await expect(dialog.getByRole('combobox', { name: 'Scope', exact: true })).toHaveValue('file');
  const picker = button(dialog, 'Choose JSONL/NDJSON file');
  await expect(dialog.getByLabel('Choose JSONL/NDJSON file', { exact: true })).toHaveAttribute('accept', /\.ndjson/u);
  await choose(page, picker, 'Dispatch next.ndjson', revised, 'application/x-ndjson');
  await expect(dialog.getByRole('columnheader', { name: 'Dispatch next.ndjson', exact: true })).toBeVisible();
  const status = resultRows(dialog).filter({ has: page.getByRole('button', { name: '$.status', exact: true }) });
  await expect(status).toContainText('Line 3');
  await expect(status.getByRole('cell')).toHaveText(['waiting', 'shipped']);
  await dialog.getByRole('combobox', { name: 'Align by', exact: true }).selectOption('auto');
  await expect(button(dialog, 'All 5')).toBeVisible();
  await expect(button(dialog, 'Reordered 1')).toBeVisible();
  const count = resultRows(dialog).filter({ has: page.getByRole('button', { name: '$.count', exact: true }) });
  await expect(count).toContainText('Line 1 ↔ Line 2');
  await expect(count.getByRole('cell')).toHaveText(['7', '8']);

  await dialog.getByRole('textbox', { name: 'Paste JSONL', exact: true }).fill(revised.replace('shipped', 'confirmed'));
  await button(dialog, 'Compare').click();
  const pasted = dialog.getByRole('columnheader', { name: /^Pasted content · JSONL · /u });
  await expect(pasted.locator('time')).toHaveAttribute('datetime', /T/u);
  await expect(status.getByRole('cell')).toHaveText(['waiting', 'confirmed']);

  const unreadable = old.replace('{"id":"west","count":4}', 'malformed row');
  await choose(page, picker, 'Unreadable.ndjson', unreadable, 'application/x-ndjson');
  await expect(dialog.getByText('Could not check 0 original lines and 1 comparison lines.', { exact: true })).toBeVisible();
  await expect(dialog.getByText('No shared unique record field was available. Compared by line number.', { exact: true })).toBeVisible();
  await expect(dialog.getByText('The values match', { exact: true })).toHaveCount(0);
});

test('compares an empty JSONL to a populated file without selecting a record', async ({ page }) => {
  await page.goto('./jsonl-viewer-en.html');
  await choose(page, button(page, 'Choose JSONL/NDJSON file'), 'Empty.jsonl', '', 'application/x-ndjson');
  await button(page, 'Compare differences').click();
  const dialog = comparison(page);
  await expect(dialog.getByRole('combobox', { name: 'Scope', exact: true })).toHaveCount(0);
  await choose(page, button(dialog, 'Choose JSONL/NDJSON file'), 'Populated.ndjson', '{"id":71}\n72\n', 'application/x-ndjson');
  await expect(button(dialog, 'Added 2')).toBeVisible();
  await expect(resultRows(dialog)).toHaveCount(2);
  await expect(resultRows(dialog).first()).toContainText('Fields (1)');
  await expect(resultRows(dialog).last()).toContainText('72');
});

test('retains explicit single-record JSON comparison and compares two pinned JSONL records', async ({ page }) => {
  await page.goto('./jsonl-viewer-en.html');
  await choose(page, button(page, 'Choose JSONL/NDJSON file'), 'Delivery log.jsonl',
    '{"route":"INBOUND"}\n{"route":"OUTBOUND"}', 'application/x-ndjson');
  await button(page, 'Compare differences').click();
  const dialog = comparison(page);
  await dialog.getByRole('combobox', { name: 'Scope', exact: true }).selectOption('record');
  await choose(page, button(dialog, 'Choose a JSON file to compare'), 'Transfer.json', '{"route":"TRANSFER"}');
  await expect(dialog.getByRole('columnheader', { name: 'Record 1', exact: true })).toBeVisible();
  await expect(resultRows(dialog).getByRole('cell')).toHaveText(['INBOUND', 'TRANSFER']);
  await page.keyboard.press('Escape');

  await button(page, 'Tree diagram').click();
  await button(page, 'Compare').click();
  await page.locator('.rail-row input[type="checkbox"]').nth(1).check();
  await button(page, 'Show differences').click();
  await expect(resultRows(dialog).getByRole('cell')).toHaveText(['INBOUND', 'OUTBOUND']);
  await expect(dialog.locator('input[type="file"]')).toHaveCount(0);
});
