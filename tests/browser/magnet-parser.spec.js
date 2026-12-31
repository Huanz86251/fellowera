import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { canonicalToolHref, webLocales } from '../../src/app/web-locales.js';
import { delayClipboardPermission } from '../fixtures/clipboard-permission.mjs';

const hash = '0123456789ABCDEF0123456789ABCDEF01234567';
const tracker = 'udp://tracker.example.invalid:6969/announce';
const source = 'https://seed.example.invalid/' + 'a'.repeat(160) + '?key=a%2Bb';
const address = 'magnet:?xt=urn:btih:' + hash + '&dn=Sample+%E6%96%87%E6%A1%A3&tr=' +
  encodeURIComponent(tracker) + '&ws=' + encodeURIComponent(source);

async function uiCopy(id) {
  const labels = {
    'Magnet link': '磁力链接', 'Parse link': '解析链接', 'Clear': '清除', 'Copy': '复制',
    'Copied': '已复制', 'Invalid or oversized magnet link.': '无效或过长的磁力链接。',
  };
  if (id === 'zh') return labels;
  if (id === 'en') return Object.fromEntries(Object.keys(labels).map(key => [key, key]));
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/' + id + '.json', import.meta.url), 'utf8'));
  return Object.fromEntries(Object.keys(labels).map(key => {
    expect(messages[key], id + ' ' + key).toEqual(expect.any(String));
    return [key, messages[key]];
  }));
}

test('delayed clipboard permission does not retry a cleared magnet link', async ({ page }) => {
  await page.goto('./magnet-link-parser-en.html');
  const form = page.locator('.magnet-parser');
  await form.getByRole('textbox').fill(address);
  await form.getByRole('button', { name: 'Parse link' }).click();
  const deny = await delayClipboardPermission(page, () => form.getByRole('button', { name: 'Copy' }).first().click());
  await form.getByRole('button', { name: 'Clear' }).click();
  await expect(form.locator('.magnet-result')).toHaveCount(0);
  expect(await deny()).toBe(0);
});

test('delayed clipboard permission cannot overwrite a newer web seed copy', async ({ page }) => {
  await page.goto('./magnet-link-parser-en.html');
  const form = page.locator('.magnet-parser');
  await form.getByRole('textbox').fill(address);
  await form.getByRole('button', { name: 'Parse link' }).click();
  const copies = form.getByRole('button', { name: 'Copy' });
  const deny = await delayClipboardPermission(page, () => copies.first().click());
  await copies.last().click();
  await expect(form.getByRole('status').last()).toHaveText('Copied');
  // The web seed is the one additional write. The original must not retry.
  expect(await deny()).toBe(1);
  await expect(form.getByRole('status').first()).toBeEmpty();
});

test('pastes, corrects, copies and clears a magnet link in every web locale', async ({ page, context }) => {
  test.setTimeout(120000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 320, height: 568 });
  let requests;
  page.on('request', request => {
    if (requests && request.resourceType() !== 'font') requests.push(request.url());
  });
  page.on('websocket', socket => requests?.push(socket.url()));
  await context.route(url => url.hostname.endsWith('.invalid'), route => route.abort());

  const writeClipboard = value => page.evaluate(value => navigator.clipboard.writeText(value), value);
  const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());

  for (const { id, tag, dir } of webLocales) {
    await test.step(id, async () => {
      requests = undefined;
      const copy = await uiCopy(id);
      await page.goto(canonicalToolHref('magnet-link-parser', id));
      const form = page.locator('.magnet-parser');
      const input = form.getByRole('textbox', { name: copy['Magnet link'], exact: true });
      const parse = form.getByRole('button', { name: copy['Parse link'], exact: true });
      const clear = form.getByRole('button', { name: copy.Clear, exact: true });
      const result = form.locator('.magnet-result');
      const alert = form.getByRole('alert');
      await expect(page.locator('html')).toHaveAttribute('lang', tag);
      await expect(page.locator('html')).toHaveAttribute('dir', dir);
      await expect(input).toHaveAttribute('dir', 'ltr');
      await expect(parse).toBeDisabled();
      await expect(clear).toBeDisabled();

      await writeClipboard('magnet:?xt=urn:btih:invalid');
      requests = [];
      await input.press('ControlOrMeta+V');
      await parse.click();
      await expect(alert).toHaveText(copy['Invalid or oversized magnet link.']);
      await expect(result).toHaveCount(0);

      await writeClipboard(address);
      await input.press('ControlOrMeta+A');
      await input.press('ControlOrMeta+V');
      await expect(input).toHaveValue(address);
      await expect(alert).toHaveCount(0);
      await parse.click();
      for (const text of [address, source, tracker, 'Sample 文档', hash.toLowerCase()]) {
        await expect(result).toContainText(text);
      }
      const outputs = result.getByRole('button', { name: copy.Copy, exact: true });
      await expect(outputs).toHaveCount(2);
      for (const [index, value] of [address, source].entries()) {
        await outputs.nth(index).click();
        await expect.poll(readClipboard).toBe(value);
        await expect(result.getByRole('status').nth(index)).toHaveText(copy.Copied);
      }
      for (const width of [320, 1280]) {
        await page.setViewportSize({ width, height: width === 320 ? 568 : 720 });
        const bounds = await form.evaluate(form => ({
          viewport: innerWidth,
          page: document.documentElement.scrollWidth,
          panel: form.closest('.discovery-scroll').scrollWidth - form.closest('.discovery-scroll').clientWidth,
          clipped: [...form.querySelectorAll('button, textarea, dd')].filter(element => {
            const rect = element.getBoundingClientRect();
            return rect.left < -1 || rect.right > innerWidth + 1;
          }).map(element => element.tagName),
        }));
        expect(bounds).toEqual({ viewport: width, page: width, panel: 0, clipped: [] });
      }
      await page.setViewportSize({ width: 320, height: 568 });
      await clear.click();
      await expect(input).toHaveValue('');
      await expect(input).toBeFocused();
      await expect(result).toHaveCount(0);
      await expect(alert).toHaveCount(0);
      await expect(parse).toBeDisabled();
      await expect(clear).toBeDisabled();
      expect(await readClipboard()).toBe(source);
      expect(requests).toEqual([]);
      requests = undefined;
    });
  }
});
