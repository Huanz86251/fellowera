import { expect, test } from '@playwright/test';
import { withMergeRoom } from './accountRoomPair.mjs';
import { sourceToolbarAction } from './start-project.mjs';

const editor = page => page.locator('.latex-source .cm-content');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const panel = page => page.getByRole('dialog', { name: 'Review comments' });

async function comment(page, quote, body) {
  const source = editor(page);
  await source.locator('.cm-line').filter({ hasText: quote }).click();
  await source.press('Home');
  await source.press('Shift+End');
  await (await sourceToolbarAction(page, 'review', 'Review comments')).click();
  await panel(page).getByRole('textbox', { name: 'New cloud comment' }).fill(body);
  await button(panel(page), 'Add cloud comment').click();
  await expect(panel(page).getByText(body, { exact: true })).toBeVisible();
  await button(panel(page), 'Close dialog').click();
}

test('a live author sees peer comments while writing, views the latest discussion and still receives later activity', async ({ browser, context }, info) => {
  await withMergeRoom(browser, context, info, async ({ a, b, errors }) => {
    const badge = b.locator('[data-workbench-menu="review"] [data-room-unread]');
    const toast = b.locator('[data-room-notice]');
    const marker = b.locator('.cm-lineNumbers .cm-latex-review-line');
    const reads = [];
    b.on('request', request => {
      const url = new URL(request.url());
      if (request.method() === 'GET' && url.pathname.endsWith('/review')) reads.push(url.searchParams.get('after'));
    });
    await editor(b).focus();
    await comment(a, 'Discussion starts here.', 'Why does this matter?');
    await expect(badge).toHaveText('1', { timeout: 3000 });
    await expect(toast).toContainText('added a comment on line 41.');
    await expect(marker).toHaveText('41');
    await expect(editor(b)).toBeFocused();
    await expect(a.locator('[data-room-unread]')).toHaveCount(0);
    await b.screenshot({ path: info.outputPath('writing.png') });
    const preview = await b.locator('.latex-preview').boundingBox();
    const notice = await toast.boundingBox();
    expect(notice.x).toBeGreaterThanOrEqual(preview.x);
    expect(notice.x + notice.width).toBeLessThanOrEqual(preview.x + preview.width);
    await comment(a, 'Next paragraph.', 'Could you include an example?');
    await expect(badge).toHaveText('2');
    await expect(toast).toContainText('New comments · 2');
    await expect(marker).toHaveText(['41', '42']);
    await expect(editor(b)).toBeFocused();
    await button(toast, 'View').click();
    await expect(panel(b).locator('.latex-cloud-thread:focus')).toContainText('Could you include an example?');
    await expect(badge).toHaveCount(0);
    await expect(marker).toHaveCount(2);
    await b.screenshot({ path: info.outputPath('discussion.png') });
    await button(panel(b), 'Close dialog').click();
    const before = reads.length;
    await comment(a, 'References.', 'Please check the reference.');
    await expect(badge).toHaveText('1');
    await expect(toast).toContainText('added a comment on line 43.');
    await expect(toast).toHaveCount(0, { timeout: 6000 });
    await expect(badge).toHaveText('1');
    expect(reads.slice(before)).toEqual(['2']);
    await (await sourceToolbarAction(b, 'review', 'Review comments')).click();
    await expect(panel(b).getByText('Please check the reference.', { exact: true })).toBeVisible();
    await expect(badge).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
