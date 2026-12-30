import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
const jsonPicker = 'Choose JSON file';
const linesPicker = 'Choose JSONL/NDJSON file';
const choose = (page, label, name, bytes) => page.getByLabel(label, { exact: true }).setInputFiles({
  name, mimeType: 'application/json', buffer: Buffer.from(bytes),
});

test.beforeEach(async ({ context, baseURL }) => {
  const origin = new URL(baseURL).origin;
  await context.route(/^https?:/u, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
});

test('shows a one-step JSON paste box on mobile and preserves a partially typed draft', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto('./json-formatter-en.html');
  const field = page.locator('.formatter-paste textarea');
  await expect(field).toBeInViewport({ ratio: 1 });
  await field.fill('{"id":');
  await page.evaluate(() => navigator.clipboard.writeText('9007199254740993}'));
  await field.press('ControlOrMeta+v');
  await expect(field).toHaveValue('{"id":9007199254740993}');
  await field.fill('');
  await page.evaluate(() => navigator.clipboard.writeText('{"id":9007199254740993}'));
  await field.press('ControlOrMeta+v');
  await expect(page.getByRole('region', { name: 'Formatted result' })).toContainText('"id": 9007199254740993');
});

test('explains malformed JSONL keys inline without opening technical details', async ({ page }) => {
  await page.goto('./jsonl-viewer-en.html');
  await choose(page, linesPicker, 'Records.jsonl', '{"id":1}\n{"id":2, ok:true}\n{"id":3}\n');
  await page.locator('.unreadable .rail-item').click();
  const notice = page.locator('.source-message .json-syntax-notice');
  await expect(notice).toContainText('Line 2, column 10. Enclose field names in double quotes.');
  await expect(notice.locator('mark')).toHaveText('ok');
  await expect(notice).toContainText('ok → "ok"');
});

async function originalCopy(page) {
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').press('Enter')]);
  return readFile(await download.path());
}

test('opens a duplicate-key JSON with a visible last-value policy and exact original download', async ({ page }) => {
  await page.goto('./json-viewer-en.html');
  const source = Buffer.from('{"dup": 1, "dup": 2, "items": [], "items": {}}\n');
  await choose(page, jsonPicker, 'Duplicate fields.json', source);
  const notice = page.locator('.duplicate-key-notice');
  await expect(notice).toContainText('Found 2 conflicting duplicate fields.', { timeout: 20_000 });
  await expect(notice).toContainText('The viewer shows the last value');
  await expect(notice).toContainText('An unedited copy in the original format keeps every field.');
  await button(page.getByLabel('JSON tree'), /^dup/u).click();
  await expect(page.getByRole('complementary', { name: 'Selected content' })).toContainText('2');
  expect(await originalCopy(page)).toEqual(source);
  await button(notice, 'Close').click();
  await expect(notice).toHaveCount(0);
});

test('opens a standalone JSON from the JSONL viewer through a deliberate format choice', async ({ page }) => {
  await page.goto('./jsonl-viewer-en.html');
  const source = '[\n  {"id":"first"},\n  {"id":"second"}\n]\n';
  await choose(page, linesPicker, 'Aligned records.json', source);
  const recovery = dialog(page, 'Detected a JSON document');
  await expect(recovery).toBeVisible({ timeout: 20_000 });
  await button(recovery, 'Open as JSON').press('Enter');
  await expect(page.getByRole('heading', { name: 'Aligned records', exact: true })).toBeVisible();
  await expect(recovery).toHaveCount(0);
  await expect(button(page.getByLabel('JSON tree'), /^Item 1\b/u)).toBeVisible();
  expect((await originalCopy(page)).toString()).toBe(source);
});

test('reads a UTF-16 BOM, then keeps an explicitly decoded Latin-1 original through reload', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('./json-viewer-en.html');
  const utf16 = Buffer.from('//57ACIAdQB0AGYAMQA2ACIAOgAgACIAD1zvehZ/AXgiAH0ACgA=', 'base64');
  await choose(page, jsonPicker, 'BOM Chinese.json', utf16);
  await button(page.getByLabel('JSON tree'), /^utf16/u).click();
  await expect(page.getByRole('complementary', { name: 'Selected content' })).toContainText('小端编码');
  expect(await originalCopy(page)).toEqual(utf16);
  await button(page, 'Close file').click();
  const latin = Buffer.from('eyJuYW1lIjogImNhZukifQo=', 'base64');
  await choose(page, jsonPicker, 'Latin name.json', latin);
  const recovery = dialog(page, 'Choose a text encoding');
  await expect(recovery).toBeVisible({ timeout: 20_000 });
  await expect(button(recovery, 'Open with selected encoding')).toBeDisabled();
  await recovery.getByLabel('File encoding', { exact: true }).selectOption('iso-8859-1');
  await button(recovery, 'Open with selected encoding').press('Enter');
  await button(page.getByLabel('JSON tree'), /^name/u).click();
  await expect(page.getByRole('complementary', { name: 'Selected content' })).toContainText('café');
  await expect.poll(() => page.evaluate(async () => {
    const entry = JSON.parse(sessionStorage.getItem('fellowera:document-refresh') ?? 'null');
    if (!entry || !(await indexedDB.databases()).some(database => database.name === entry.name)) return false;
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(entry.name);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        const request = database.transaction('document').objectStore('document').get('state');
        request.onsuccess = () => {
          database.close();
          resolve(request.result?.checkpoint?.encoding === 'iso-8859-1');
        };
        request.onerror = () => { database.close(); reject(request.error); };
      };
    });
  })).toBe(true);
  await page.reload();
  await button(page.getByLabel('JSON tree'), /^name/u).click();
  await expect(page.getByRole('complementary', { name: 'Selected content' })).toContainText('café');
  expect(await originalCopy(page)).toEqual(latin);
});

for (const [locale, encodingMessage] of [
  ['en', 'The original file could not be decoded with this encoding.'],
  ['es-es', 'No se ha podido decodificar el archivo original con esta codificación.'],
  ['fr', 'Impossible de décoder le fichier d’origine avec cet encodage.'],
]) {
  test(`localizes an encoding retry and keeps the parser diagnostic in ${locale}`, async ({ page }, testInfo) => {
    const messages = locale === 'en' ? {} :
      JSON.parse(await readFile(new URL(`../../src/app/locales/${locale}.json`, import.meta.url), 'utf8')).messages;
    const text = (key) => messages[key] ?? key;
    const source = '{"name"  "café"}\n';
    await page.goto(`./json-viewer-${locale}.html`);
    await choose(page, text(jsonPicker), 'Café.json', Buffer.from(source, 'latin1'));
    const recovery = dialog(page, text('Choose a text encoding'));
    const encodingPicker = recovery.getByLabel(text('File encoding'), { exact: true });
    const open = button(recovery, text('Open with selected encoding'));
    const diagnostic = recovery.locator('.structured-diagnostic');

    async function checkEncoding(attempted) {
      await diagnostic.getByText(text('Technical details'), { exact: true }).click();
      await expect(diagnostic.locator('p')).toHaveText(`${encodingMessage} (${attempted})`);
      await expect(diagnostic.locator('code')).toHaveText(attempted);
      await expect(diagnostic.locator('p[lang="en"]')).toHaveCount(0);
    }

    await checkEncoding('utf-8');
    await encodingPicker.selectOption('utf-16le');
    await open.press('Enter');
    await checkEncoding('utf-16le');
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: testInfo.outputPath('localized-encoding-retry.png') });

    await encodingPicker.selectOption('iso-8859-1');
    await open.press('Enter');
    const repair = dialog(page, text('This JSON needs a repair'));
    const draft = repair.getByRole('textbox', { name: text('Editable original text'), exact: true });
    await expect(draft).toHaveValue(source);
    await expect(repair.getByText(text('A colon is missing after the field name.'), { exact: false })).toBeVisible();
    await repair.getByText(text('Technical details'), { exact: true }).click();
    const parser = repair.locator('.structured-diagnostic p');
    await expect(parser).toHaveAttribute('lang', 'en');
    await expect(parser).toContainText("Invalid JSON. Colon ':' expected after property name");

    await draft.fill('{"name": "café"}\n');
    await button(repair, text('Open revised copy')).press('Enter');
    await expect(page.getByRole('heading', { name: 'Café', exact: true })).toBeVisible();
    await button(page.getByLabel(text('JSON tree')), 'name').click();
    await expect(page.getByRole('complementary', { name: text('Selected content') })).toContainText('café');
  });
}

test('shows a specific source position and makes non-finite replacements explicit before repair', async ({ page }) => {
  await page.goto('./json-viewer-en.html');
  const source = '[\n' + Array.from({ length: 48 }, (_, index) => `{"i": ${index}},\n`).join('') + '{"i": 48 "missing": "comma"}\n]\n';
  const offset = source.indexOf('"missing"');
  await choose(page, jsonPicker, 'Missing comma.json', source);
  const recovery = dialog(page, 'This JSON needs a repair');
  await expect(recovery).toContainText('Line 50, column 10. A comma is missing before this position.', { timeout: 20_000 });
  const draft = recovery.getByRole('textbox', { name: 'Editable original text', exact: true });
  await expect(draft).toBeFocused();
  expect(await draft.evaluate(element => [element.selectionStart, element.selectionEnd])).toEqual([offset, offset + 1]);
  expect(await draft.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await button(recovery, 'Close').click();
  await choose(page, jsonPicker, 'Non-finite numbers.json', '{"a": NaN, "b": Infinity, "c": -Infinity}\n');
  const suggest = button(recovery, 'Suggest a repair');
  await expect(suggest).toBeDisabled();
  await recovery.getByRole('combobox', { name: 'JSON does not support these 3 non-finite values. Choose how to replace them.' }).selectOption('null');
  await suggest.press('Enter');
  await expect(recovery).toContainText('The suggested draft replaces 3 non-finite values with null.');
  await button(recovery, 'Open revised copy').press('Enter');
  await expect(page.getByRole('heading', { name: 'Non-finite numbers', exact: true })).toBeVisible();
  expect(JSON.parse(await originalCopy(page))).toEqual({ a: null, b: null, c: null });
});

test('locates malformed large JSON without opening a draft and retries the corrected native file', async ({ page }) => {
  await page.goto('./json-viewer-en.html');
  const prefix = '{\r\n  "padding": "' + 'x'.repeat(1_040_000) + '",\r\n';
  const invalid = Buffer.from(prefix + '  "value"  731\r\n}\r\n');
  const corrected = Buffer.from(prefix + '  "value": 731\r\n}\r\n');
  expect(invalid.length).toBeGreaterThan(1_000_000);
  await choose(page, jsonPicker, 'Checkpoints.json', invalid);

  const recovery = dialog(page, 'This JSON needs a repair');
  const retry = button(recovery, 'Retry opening file');
  await expect(recovery).toContainText('Line 3, column 12. A colon is missing after the field name.');
  await expect(recovery).toContainText('Correct the JSON in a text editor, then choose the corrected file.');
  await expect(recovery.getByRole('textbox')).toHaveCount(0);
  await expect(retry).toBeFocused();
  const [canceled] = await Promise.all([page.waitForEvent('filechooser'), retry.press('Enter')]);
  await canceled.setFiles([]);
  await expect(recovery).toBeVisible();
  await expect(retry).toBeFocused();

  await retry.press('Escape');
  await expect(recovery).toHaveCount(0);
  await expect(button(page, jsonPicker)).toBeFocused();
  await choose(page, jsonPicker, 'Checkpoints.json', invalid);
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), retry.press('Enter')]);
  await picker.setFiles({ name: 'Checkpoints.json', mimeType: 'application/json', buffer: corrected });
  await expect(page.getByRole('heading', { name: 'Checkpoints', exact: true })).toBeVisible();
  await button(page.getByLabel('JSON tree'), 'value').click();
  await expect(page.getByRole('complementary', { name: 'Selected content' })).toContainText('731');
  expect((await originalCopy(page)).equals(corrected)).toBe(true);
});

test('detects the corrected JSON encoding again after a large malformed legacy file', async ({ page }) => {
  await page.goto('./json-viewer-en.html');
  const prefix = '{\r\n  "padding": "' + 'x'.repeat(1_015_000) + '",\r\n';
  const legacy = Buffer.from(prefix + '  "label"  "café"\r\n}\r\n', 'latin1');
  await choose(page, jsonPicker, 'Labels.json', legacy);
  const encoding = dialog(page, 'Choose a text encoding');
  await encoding.getByLabel('File encoding', { exact: true }).selectOption('iso-8859-1');
  await button(encoding, 'Open with selected encoding').press('Enter');

  const recovery = dialog(page, 'This JSON needs a repair');
  await expect(recovery).toContainText('A colon is missing after the field name.');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(recovery, 'Retry opening file').press('Enter')]);
  const corrected = Buffer.from(prefix + '  "label": "café · 茶"\r\n}\r\n');
  await picker.setFiles({ name: 'Labels.json', mimeType: 'application/json', buffer: corrected });
  await button(page.getByLabel('JSON tree'), 'label').click();
  await expect(page.getByRole('complementary', { name: 'Selected content' })).toContainText('café · 茶');
  expect((await originalCopy(page)).equals(corrected)).toBe(true);
});

test('bounds a large parser diagnostic sent by the document worker without losing the location', async ({ page }) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options);
        this.addEventListener('message', ({ data }) => {
          if (data.error?.issue !== 'json-intake-syntax') return;
          const { name, message, issue, details } = data.error;
          window.jsonDiagnostic = { name, length: message.length, issue, details };
        });
      }
    };
  });
  await page.goto('./json-viewer-en.html');
  const prefix = '{\r\n  "reading": ' + '9'.repeat(1_010_000) + 'e';
  await choose(page, jsonPicker, 'Readings.json', prefix + '}\r\n');
  const recovery = dialog(page, 'This JSON needs a repair');
  await expect(recovery).toContainText('Line 2, column 1,010,015.');
  const result = await page.evaluate(() => window.jsonDiagnostic);
  expect(result).toMatchObject({ name: 'SyntaxError', issue: 'json-intake-syntax',
    details: { offset: prefix.length, line: 2, column: 1_010_015, kind: 'syntax' } });
  expect(result.length).toBeLessThanOrEqual(1_024);
});

test('converts a local oversized JSON array and downloads readable JSONL records', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('./json-viewer-en.html');
  const count = 1_398_102;
  const escaped = '\\u4e2d'.repeat(count);
  expect(Buffer.byteLength(escaped)).toBeGreaterThan(8 * 1024 * 1024);
  const fixture = test.info().outputPath('Expanded array.json');
  const padding = Buffer.alloc(1024 * 1024, ' ');
  await writeFile(fixture, ['[\n {"id":9007199254740993123},\n {"name":"café"},\n "', escaped, '"\n]\n', ...Array(41).fill(padding)]);
  await page.getByLabel(jsonPicker, { exact: true }).setInputFiles(fixture);
  const recovery = dialog(page, 'Open a large JSON array as records');
  await expect(recovery).toBeVisible({ timeout: 20_000 });
  await button(recovery, 'Convert and open as JSONL').press('Enter');
  await expect(page.getByRole('heading', { name: 'Expanded array', exact: true })).toBeVisible({ timeout: 30_000 });
  const downloaded = await originalCopy(page);
  const expected = Buffer.from('{"id":9007199254740993123}\n{"name":"café"}\n"' + '中'.repeat(count) + '"\n');
  expect(downloaded.length).toBe(expected.length);
  expect(downloaded.equals(expected)).toBe(true);
});

test('explains the JSON depth limit in German without offering syntax repair', async ({ page }) => {
  await page.goto('./json-formatter-de.html');
  await choose(page, 'JSON-Datei auswählen', 'Tief.json', '['.repeat(3000) + '1' + ']'.repeat(3000));
  await expect(page.getByText(/Dieses JSON überschreitet die Grenze von .* Verschachtelungsebenen/u)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(/Invalid JSON|Korrektur vorschlagen/u)).toHaveCount(0);
});
