import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

for (const [format, searchLabel, uploadLabel] of [
  ['json', 'Find in file', 'Choose JSON file'],
  ['jsonl', 'Find records', 'Choose JSONL/NDJSON file'],
]) {
  test(`stopping a slow ${format} search keeps the next draft until it is explicitly cleared`, async ({ page }) => {
    await page.addInitScript(() => {
      window.Worker = class extends window.Worker {
        postMessage(message, ...args) {
          if (message?.action === 'scan' && this.heldScan === undefined) {
            this.heldScan = message.id;
            return;
          }
          if (message?.action === 'cancelSearch' && this.heldScan) {
            const error = { name: 'AbortError', message: 'Canceled' };
            this.dispatchEvent(new MessageEvent('message', { data: { id: this.heldScan, error } }));
            this.heldScan = null;
          }
          return super.postMessage(message, ...args);
        }
      };
    });
    await page.goto(`./${format}-viewer-en.html`);
    await page.getByLabel(uploadLabel, { exact: true }).setInputFiles({
      name: `slow-search.${format}`, mimeType: 'text/plain', buffer: Buffer.from('{"title":"April report"}\n'),
    });
    const nav = page.getByRole('complementary', { name: 'File navigation' });
    const search = nav.getByRole('textbox', { name: searchLabel, exact: true });
    await search.fill('March');
    await search.press('Enter');
    const stop = nav.getByRole('button', { name: 'Stop', exact: true });
    await expect(stop).toBeVisible();
    await search.fill('April');
    await stop.click();
    await expect(stop).toHaveCount(0);
    await expect(search).toHaveValue('April');
    await search.press('Enter');
    await expect(nav.getByText(format === 'json' ? 'Matches (1)' : 'Matching records (1)', { exact: true })).toBeVisible();
    await nav.getByRole('button', { name: 'Clear search', exact: true }).click();
    await expect(search).toHaveValue('');
  });

  test(`shows the original matching text for Unicode search in ${format}`, async ({ page, context, baseURL }) => {
    const origin = new URL(baseURL).origin;
    await context.route(/^https?:/u, (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const term = 'AnKaRa-271';
    const marked = 'İ'.repeat(210) + '|' + term + '|tail';
    const prefix = 'a'.repeat(21);
    const suffix = 'b'.repeat(35);
    const edge = '🇦🇧' + prefix + 'Threshold' + suffix + '👩‍🔬';
    const record = JSON.stringify({ title: 'Field report', payload: marked, detail: edge });
    const original = format === 'jsonl' ? '{"title":"Other report"}\r\n' + record + '\r\n' : record;
    await page.goto(`./${format}-viewer-en.html`);
    await page.getByLabel(uploadLabel, { exact: true }).setInputFiles({
      name: `unicode-search.${format}`, mimeType: 'text/plain', buffer: Buffer.from(original),
    });
    const nav = page.getByRole('complementary', { name: 'File navigation' });
    const search = nav.getByRole('textbox', { name: searchLabel, exact: true });
    await search.fill(term.toLowerCase());
    await search.press('Enter');
    const hit = nav.getByRole('button').filter({ hasText: '…' + 'İ'.repeat(21) + '|' + term + '|tail' });
    await expect(hit).toHaveCount(1);
    await hit.click();
    await expect(hit).toHaveAttribute('aria-current', 'true');
    await expect(page.getByRole('region', { name: 'Document content' }).getByText('payload', { exact: true }).first()).toBeVisible();
    await search.fill('threshold');
    await search.press('Enter');
    await expect(nav.getByRole('button').filter({ hasText: '…' + prefix + 'Threshold' + suffix + '…' })).toHaveCount(1);
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('button', { name: 'Download copy', exact: true }).click(),
    ]);
    expect(await readFile(await download.path(), 'utf8')).toBe(original);
  });
}

test('shows exact array and object paths and complete characters before changing JSONL records', async ({ page }) => {
  const value = { 'a/b~ ': 'x'.repeat(88) + '💡z', 'a/b~': 'keep' };
  const lines = [JSON.stringify({ items: [value] }), JSON.stringify({ items: { '0': value } })];
  const original = Buffer.from(lines.join('\r\n') + '\n');
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'batch.jsonl', mimeType: 'text/plain', buffer: original,
  });
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Edit multiple values').click();
  const dialog = page.getByRole('dialog', { name: 'Edit multiple values' });
  await dialog.getByLabel('Operation', { exact: true }).selectOption('field');
  await dialog.getByLabel('Field path', { exact: true }).fill('/items/0/a~1b~0 ');
  await dialog.getByLabel('New JSON value', { exact: true }).fill(JSON.stringify('y'.repeat(88) + 'e\u0301z'));
  await button('Preview changes').click();
  const preview = dialog.getByRole('region', { name: 'Edit preview' });
  await expect(preview.locator('small bdi')).toHaveText(['$.items[0]["a/b~ "]', '$.items["0"]["a/b~ "]']);
  await expect(preview.locator('div > bdi')).toHaveText(Array(2).fill(['x'.repeat(88) + '…', 'y'.repeat(88) + '…']).flat());
  await button('Close').click();
  const [download] = await Promise.all([page.waitForEvent('download'), button('Download copy').click()]);
  expect(await readFile(await download.path())).toEqual(original);
});
