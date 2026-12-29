import { guardLocalConversions } from './converter-requests.js';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const input = root => root.locator('textarea:not([readonly])');
const output = root => root.locator('textarea[readonly]');

test('reads a local YAML file, copies and downloads exact JSON, and reverses without transmitting input', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const monitor = await guardLocalConversions(page, baseURL, /private-pier|unshared-log/iu);
  await page.goto('/yaml-json-en.html');
  const form = page.locator('.yaml-converter');
  await expect(form).toBeVisible();
  const unexpected = await monitor();
  await form.locator('input[type=file]').setInputFiles({ name: 'unshared-log.yml', mimeType: 'application/yaml',
    buffer: Buffer.from('site: "private-pier"\nserial: 9007199254740993\nlevel: 0.1234567890123456789\n') });
  await expect(input(form)).toHaveValue(/private-pier/u);
  await button(form, 'Convert to JSON').click();
  await expect(output(form)).toHaveValue(/"level": 0\.1234567890123456789/u);
  const result = await output(form).inputValue();
  expect(result).toContain('9007199254740993');
  await button(form, 'Copy').click();
  await expect(form.getByText('Copied', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toEqual(result);
  const download = page.waitForEvent('download');
  await button(form, 'Download JSON').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('unshared-log.json');
  expect(await readFile(await file.path(), 'utf8')).toEqual(result);

  await button(form, 'Use result as input').click();
  await button(form, 'Convert to YAML').click();
  await expect(output(form)).toHaveValue(/site: "private-pier"/u);
  const reverse = page.waitForEvent('download');
  await button(form, 'Download YAML').click();
  const yaml = await reverse;
  expect(yaml.suggestedFilename()).toBe('unshared-log.yaml');
  expect(await readFile(await yaml.path(), 'utf8')).toContain('level: 0.1234567890123456789');
  expect(unexpected).toEqual([]);
});

test('downloads legacy YAML identifiers without folding clock labels or dropping a field after a comment', async ({ page, baseURL }) => {
  const monitor = await guardLocalConversions(page, baseURL, /private-platform|station-copy/iu);
  await page.goto('/yaml-json-en.html#yaml-to-json');
  const form = page.locator('.yaml-converter');
  await expect(form).toBeVisible();
  const unexpected = await monitor();
  const source = '%YAML 1.1\n---\nname: private-platform\nfolder: .\nseat: E10\ntime: 08:30 # local\u0085active: yes\n';
  await form.locator('input[type=file]').setInputFiles({
    name: 'station-copy.yml', mimeType: 'application/yaml', buffer: Buffer.from(source),
  });
  await expect(input(form)).toHaveValue(/private-platform/u);
  await button(form, 'Convert to JSON').click();
  await expect(form.locator('.yaml-notes li')).toHaveText('YAML 1.1 rules applied.');
  const expected = { name: 'private-platform', folder: '.', seat: 'E10', time: '08:30', active: true };
  expect(JSON.parse(await output(form).inputValue())).toEqual(expected);
  const download = page.waitForEvent('download');
  await button(form, 'Download JSON').click();
  expect(JSON.parse(await readFile(await (await download).path(), 'utf8'))).toEqual(expected);
  await input(form).fill('time: 08:30\nactive: yes\n');
  await button(form, 'Convert to JSON').click();
  await expect(output(form)).toHaveValue(/"active": "yes"/u);
  await expect(form.locator('.yaml-notes li')).toHaveCount(0);
  expect(unexpected).toEqual([]);
});

test('stops a pending YAML conversion without resubmitting and retries only on request', async ({ page, context }) => {
  await page.goto('/yaml-json-en.html');
  const form = page.locator('.yaml-converter');
  const convert = button(form, 'Convert to JSON');
  await button(form, 'Try an example').click();
  const original = await input(form).inputValue();
  const submissions = await form.evaluateHandle(node => {
    const events = [];
    node.addEventListener('submit', event => events.push(event.submitter?.textContent));
    return events;
  });
  const release = Promise.withResolvers();
  let requests = 0;
  await context.route(/\/yaml-conversion\.worker(?:-[\w-]+)?\.js(?:\?|$)/u, async route => {
    requests++;
    await release.promise;
    await route.continue().catch(() => {});
  });
  try {
    await convert.click();
    await expect.poll(() => requests).toBe(1);
    await button(form, 'Stop').click();
    // The click must not activate a submit button rendered in place of Stop.
    expect(await submissions.jsonValue()).toEqual(['Convert to JSON']);
    await expect(convert).toBeEnabled();
    await expect(input(form)).toHaveValue(original);
    await expect(output(form)).toHaveValue('');
    await expect(button(form, 'Download JSON')).toBeDisabled();
    expect(requests).toBe(1);
  } finally { release.resolve(); }
  await convert.click();
  await expect(output(form)).toHaveValue(/"station": "0042"/u);
  await expect(button(form, 'Download JSON')).toBeEnabled();
  expect(requests).toBe(2);
});

test('clears stale output on edit, links to duplicate keys and handles JSON drops', async ({ page }) => {
  await page.goto('/yaml-json-en.html');
  const form = page.locator('.yaml-converter');
  await button(form, 'Try an example').click();
  await button(form, 'Convert to JSON').click();
  await expect(output(form)).toHaveValue(/"station": "0042"/u);
  await input(form).fill('site: 2\nsite: 3\n');
  await expect(button(form, 'Download JSON')).toBeDisabled();
  await expect(output(form)).toHaveValue('');
  await button(form, 'Convert to JSON').click();
  await expect(form.getByRole('alert')).toContainText('Use unique text keys.');
  await button(form, 'Line 2, column 1.').click();
  await expect(input(form)).toBeFocused();
  expect(await input(form).evaluate(node => node.selectionStart)).toBe(8);
  const dataTransfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['{"seen":false,"id":"0001"}'], 'parcel.json', { type: 'application/json' }));
    return data;
  });
  await form.dispatchEvent('drop', { dataTransfer });
  await button(form, 'Convert to YAML').click();
  await expect(output(form)).toHaveValue(/id: "0001"/u);
  await expect(form.getByRole('alert')).toHaveCount(0);
  await button(form, 'Clear').click();
  await expect(input(form)).toHaveValue('');
  await expect(output(form)).toHaveValue('');
});

test('shows translated controls on narrow screens with RTL and LTR text', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 });
  for (const [language, label, note] of [
    ['ja', 'JSON に変換', '数値のキーを文字列に変換しました。'],
    ['ar', 'تحويل إلى JSON', 'حُوّلت المفاتيح الرقمية إلى سلاسل نصية.'],
  ]) {
    await page.goto('/yaml-json-' + language + '.html');
    const form = page.locator('.yaml-converter');
    await input(form).fill('200: {ja: 東京, ar: القاهرة}');
    await button(form, label).click();
    await expect(output(form)).toHaveValue(/"ar": "القاهرة"/u);
    await expect(form.locator('.yaml-notes li')).toHaveText(note);
    expect(await form.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBeTruthy();
    await expect(input(form)).toHaveAttribute('dir', 'ltr');
  }
});

test('explains transformations once, keeps notices after copy and resets them when input changes', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/yaml-json-en.html#yaml-to-json');
  const form = page.locator('.yaml-converter');
  const notes = form.locator('.yaml-notes li');
  await input(form).fill('base: &defaults {mode: live}\nservice: {<<: *defaults, name: !Ref Service}\n---\nresponses: {200: OK, 404: missing}');
  await button(form, 'Convert to JSON').click();
  await expect(notes).toHaveCount(4);
  for (const message of ['Numeric keys became strings.', 'Merged fields were expanded.',
    'YAML documents became an array.', 'Custom tags became object keys.']) {
    await expect(form.getByText(message, { exact: true })).toBeVisible();
  }
  const converted = JSON.parse(await output(form).inputValue());
  expect(converted[0].service).toEqual({ mode: 'live', name: { '!Ref': 'Service' } });
  expect(converted[1].responses).toEqual({ 200: 'OK', 404: 'missing' });
  await button(form, 'Copy').click();
  await expect(form.getByRole('status').last()).toContainText('Copied');
  await expect(notes).toHaveCount(4);
  await input(form).fill('%YAML 1.1\n---\nflag: off');
  await expect(notes).toHaveCount(0);
  await button(form, 'Convert to JSON').click();
  await expect(notes).toHaveText(['YAML 1.1 rules applied.']);
  await expect(output(form)).toHaveValue(/"flag": false/u);
  await button(form, 'Use result as input').click();
  await expect(notes).toHaveCount(0);
});

test('search links select the requested direction and a same-page direction change keeps input', async ({ page }) => {
  await page.goto('/yaml-json-en.html#json-to-yaml');
  const form = page.locator('.yaml-converter');
  await expect(button(form, 'JSON → YAML')).toHaveAttribute('aria-pressed', 'true');
  const payload = '{"active":true}';
  await input(form).fill(payload);
  await button(form, 'Convert to YAML').click();
  await expect(output(form)).toHaveValue(/active: true/u);
  await page.evaluate(() => { location.hash = 'yaml-to-json'; });
  await expect(button(form, 'YAML → JSON')).toHaveAttribute('aria-pressed', 'true');
  await expect(input(form)).toHaveValue(payload);
  await expect(output(form)).toHaveValue('');
  await button(form, 'Convert to JSON').click();
  await expect(output(form)).toHaveValue(/"active": true/u);
});

test('keeps YAML document boundaries and jumps to a conflicting directive', async ({ page }) => {
  await page.goto('/yaml-json-en.html#yaml-to-json');
  const form = page.locator('.yaml-converter');
  const convert = button(form, 'Convert to JSON');
  await input(form).fill('item: &id: desk\ncopy: *id:\n...\n# next\n...\n---\nnull\n');
  await convert.click();
  await expect(output(form)).toHaveValue(/"copy": "desk"/u);
  expect(JSON.parse(await output(form).inputValue())).toEqual([{ item: 'desk', copy: 'desk' }, null]);
  await input(form).fill('%YAML 1.1\n%YAML 1.2\n---\nyes');
  await convert.click();
  await expect(output(form)).toHaveValue('');
  await expect(button(form, 'Download JSON')).toBeDisabled();
  await button(form, 'Line 2, column 1.').click();
  expect(await input(form).evaluate(node => node.selectionStart)).toBe(10);
});

test('jumps from file diagnostics to the complete character in the normalized textarea', async ({ page }) => {
  await page.goto('/yaml-json-en.html');
  const form = page.locator('.yaml-converter');
  const field = input(form);
  for (const [extension, source, target, text, link] of [
    ['yaml', 'city: Paris\r\nnotes: ok\rdate: today\ncity: Lyon\r', 'JSON', 'c', 'Line 4, column 1.'],
    ['yaml', '🧑🏽‍🔬: one\n🧑🏽‍🔬: two', 'JSON', '🧑🏽‍🔬', 'Line 2, column 1.'],
    ['json', '{\r\n"n":1,\r\n"t": 🪴\r\n}', 'YAML', '🪴', 'Line 3, column 6.'],
  ]) {
    await form.locator('input[type=file]').setInputFiles({
      name: 'field.' + extension, mimeType: 'application/' + extension, buffer: Buffer.from(source),
    });
    const shown = source.replace(/\r\n?/gu, '\n');
    await expect(field).toHaveValue(shown);
    await button(form, 'Convert to ' + target).click();
    await button(form, link).click();
    await expect(field).toBeFocused();
    const range = await field.evaluate(node => [node.selectionStart, node.selectionEnd]);
    const start = shown.lastIndexOf(text);
    expect.soft(range, link).toEqual([start, start + text.length]);
    await expect(field).toHaveValue(shown);
  }
});

test('search can restore a direction after changing it in the converter', async ({ page }) => {
  await page.goto('/yaml-json-en.html#yaml-to-json');
  const form = page.locator('.yaml-converter');
  await input(form).fill('status: draft');
  const length = await page.evaluate(() => history.length);
  await button(form, 'JSON → YAML').click();
  await expect(input(form)).toHaveAttribute('aria-label', 'JSON');
  expect(await page.evaluate(() => history.length)).toBe(length);
  await page.keyboard.press('Control+k');
  const search = page.locator('.tool-search-dialog').getByRole('searchbox');
  await search.fill('YAML to JSON');
  await search.press('Enter');
  await expect(search).toBeHidden();
  await expect(input(form)).toHaveAttribute('aria-label', 'YAML');
  await expect(input(form)).toHaveValue('status: draft');
  await expect(page).toHaveURL(/#yaml-to-json$/u);
});

test('Back from a search direction restores the original unfragmented converter and draft', async ({ page }) => {
  await page.goto('/yaml-json-en.html');
  const form = page.locator('.yaml-converter');
  await input(form).fill('{"ok":true}');
  await page.evaluate(() => { location.hash = 'json-to-yaml'; });
  await expect(input(form)).toHaveAttribute('aria-label', 'JSON');
  await button(form, 'Convert to YAML').click();
  await expect(output(form)).toHaveValue(/ok: true/u);
  await page.goBack();
  await expect(page).toHaveURL(/yaml-json-en\.html$/u);
  await expect(input(form)).toHaveAttribute('aria-label', 'YAML');
  await expect(output(form)).toHaveValue('');
  await expect(input(form)).toHaveValue('{"ok":true}');
  await page.goForward();
  await expect(input(form)).toHaveAttribute('aria-label', 'JSON');
});
