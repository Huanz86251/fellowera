import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

for (const [format, searchLabel, uploadLabel] of [
  ['json', 'Find in file', 'Choose JSON file'],
  ['jsonl', 'Find records', 'Choose JSONL/NDJSON file'],
]) {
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
