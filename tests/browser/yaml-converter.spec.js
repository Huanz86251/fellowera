import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const input = root => root.locator('textarea:not([readonly])');
const output = root => root.locator('textarea[readonly]');

test('reads a local YAML file, copies and downloads exact JSON, and reverses without transmitting input', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/yaml-json-en.html');
  const form = page.locator('.yaml-converter');
  await expect(form).toBeVisible();
  const unexpected = [];
  const origin = new URL(page.url()).origin;
  await context.route('**/*', route => {
    const request = route.request();
    if (new URL(request.url()).origin !== origin || !['GET', 'HEAD'].includes(request.method()) ||
        /private-pier|unshared-log/iu.test(request.url()) || request.postData()) {
      unexpected.push(request.url());
      return route.abort();
    }
    return route.continue();
  });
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
  for (const [language, label] of [['ja', 'JSON に変換'], ['ar', 'تحويل إلى JSON']]) {
    await page.goto('/yaml-json-' + language + '.html');
    const form = page.locator('.yaml-converter');
    await input(form).fill('station: {ja: 東京, ar: القاهرة}');
    await button(form, label).click();
    await expect(output(form)).toHaveValue(/"ar": "القاهرة"/u);
    expect(await form.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBeTruthy();
    await expect(input(form)).toHaveAttribute('dir', 'ltr');
  }
});
