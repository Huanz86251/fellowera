import { expect, test } from '@playwright/test';

const button = (root, name) => root.getByRole('button', { name, exact: true });

test.beforeEach(async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL).origin;
  await context.route(/^https?:/u, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    // Hold the first permission prompt after the text is ready. Record both retry paths.
    window.clipboardWrites = [];
    function write(text) {
      window.clipboardWrites.push(text);
      if (window.clipboardWrites.length > 1) return Promise.resolve();
      return new Promise((resolve, reject) => {
        window.finishCopy = allowed => allowed ? resolve() : reject(new DOMException('Denied', 'NotAllowedError'));
      });
    }
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: write,
      async write([item]) { return write(await (await item.getType('text/plain')).text()); },
    } });
    document.execCommand = command => {
      if (command !== 'copy') return false;
      window.clipboardWrites.push(document.activeElement.value);
      return true;
    };
  });
});

async function openJson(page, tool) {
  await page.goto('/' + tool + '-en.html');
  await page.getByLabel('Choose JSON file', { exact: true }).setInputFiles({
    name: 'alpha.json', mimeType: 'application/json', buffer: Buffer.from('{"rare":"alpha-only"}'),
  });
}

async function holdCopy(page, control) {
  await control.click();
  await page.waitForFunction(() => typeof window.finishCopy === 'function');
}

async function finishCopy(page, allowed = false) {
  return page.evaluate(async success => {
    window.finishCopy(success);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return window.clipboardWrites;
  }, allowed);
}

test('reformatting JSON releases Copy and prevents a stale ClipboardItem retry', async ({ page }) => {
  await openJson(page, 'json-formatter');
  const copy = button(page.locator('.json-formatter'), 'Copy');
  await holdCopy(page, copy);
  await button(page, 'JSON · Compact').click();
  await expect(page.getByRole('region', { name: 'Formatted result' })).toContainText('{"rare":"alpha-only"}');
  await expect(copy).toBeEnabled({ timeout: 3000 });
  await copy.click();
  await page.waitForFunction(() => window.clipboardWrites.length === 2);
  expect(await finishCopy(page)).toEqual(['{\n  "rare": "alpha-only"\n}\n', '{"rare":"alpha-only"}\n']);
});

test('a copy request stays canceled after leaving and returning to a document', async ({ page }) => {
  await openJson(page, 'json-viewer');
  await button(page, 'Original text').click();
  await holdCopy(page, button(page, 'Copy original text'));
  await button(page, 'Paste new content').click();
  const paste = page.getByRole('dialog', { name: 'Paste new content' });
  await paste.getByLabel('Pasted content').fill('{"second":true}');
  await button(paste, 'Open pasted content').click();
  const tabs = page.getByRole('navigation', { name: 'Open documents' });
  await expect(tabs.getByRole('button', { name: /^Pasted content/u })).toHaveAttribute('aria-current', 'true');
  await tabs.getByRole('button', { name: /^alpha/u }).click();
  await expect(button(page, 'Copy original text')).toBeVisible();
  expect(await finishCopy(page)).toEqual(['{"rare":"alpha-only"}']);
  await expect(page.getByText('Copied original text.', { exact: true })).toHaveCount(0);
});

test('dismissing selection details cancels the pending path fallback', async ({ page }) => {
  await openJson(page, 'json-viewer');
  await button(page, 'Tree diagram').click();
  await page.locator('.node-body').filter({ hasText: 'rare' }).first().click();
  await holdCopy(page, button(page, 'Copy selected path'));
  await button(page, 'Close details').click();
  expect(await finishCopy(page)).toEqual(['/rare']);
  await expect(page.getByText('Copied path.', { exact: true })).toHaveCount(0);
});

async function copyIssuePath(page) {
  await openJson(page, 'json-validator');
  const dialog = page.getByRole('dialog', { name: 'Check against a schema' });
  const input = dialog.getByRole('textbox', { name: 'JSON Schema', exact: true });
  await input.fill('{"properties":{"rare":false}}');
  await button(dialog, 'Validate selection').click();
  await dialog.getByText('Technical details', { exact: true }).click();
  await holdCopy(page, button(dialog, 'Copy selected path'));
  return { dialog, input };
}

test('copying the schema supersedes a pending issue path in the same dialog', async ({ page }) => {
  const { dialog, input } = await copyIssuePath(page);
  await button(dialog, 'Copy schema').click();
  await expect(dialog.getByText('Schema copied.', { exact: true })).toBeVisible();
  expect(await finishCopy(page)).toEqual(['#/rare', await input.inputValue()]);
  await expect(dialog.getByText('Copied path.', { exact: true })).toHaveCount(0);
});

test('editing a schema discards clipboard retries for obsolete issues', async ({ page }) => {
  const { dialog, input } = await copyIssuePath(page);
  await input.fill('{}');
  await expect(button(dialog, 'Copy selected path')).toHaveCount(0);
  expect(await finishCopy(page)).toEqual(['#/rare']);
  await expect(input).toBeFocused();
});

async function copyYaml(page) {
  await page.goto('/yaml-json-en.html');
  const form = page.locator('.yaml-converter');
  await form.locator('textarea:not([readonly])').fill('first: old');
  await button(form, 'Convert to JSON').click();
  await holdCopy(page, button(form, 'Copy'));
  return form;
}

test('late YAML permission denial cannot overwrite the next conversion', async ({ page }) => {
  const form = await copyYaml(page);
  await form.locator('textarea:not([readonly])').fill('second: new');
  await button(form, 'Convert to JSON').click();
  await button(form, 'Copy').click();
  await expect(form.getByText('Copied', { exact: true })).toBeVisible();
  expect(await finishCopy(page)).toEqual([expect.stringContaining('"first"'), expect.stringContaining('"second"')]);
});

test('late YAML copy success cannot replace the download receipt', async ({ page }) => {
  const form = await copyYaml(page);
  const download = page.waitForEvent('download');
  await button(form, 'Download JSON').click();
  await download;
  await finishCopy(page, true);
  await expect(form.getByText('Copied', { exact: true })).toHaveCount(0, { timeout: 1500 });
  await expect(form).toContainText('converted.json');
});

test('a denied current copy still uses the selection fallback', async ({ page }) => {
  const form = await copyYaml(page);
  const text = await form.locator('textarea[readonly]').inputValue();
  expect(await finishCopy(page)).toEqual([text, text]);
  await expect(form.getByText('Copied', { exact: true })).toBeVisible();
});
