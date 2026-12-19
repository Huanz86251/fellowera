import { expect, test } from '@playwright/test';
import { openWithExample } from './start-project.mjs';

test.use({ serviceWorkers: 'block' });

test('edits PDF paragraphs, line breaks and quotes without interrupting composition', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const items = page.locator('.latex-paper[data-page="1"] .textLayer span:not(.markedContent)');
  const field = page.locator('.latex-inline-edit textarea');
  await items.filter({ hasText: 'Change this sentence' }).click();
  await expect(field).toBeFocused();
  await field.fill('The "warm evening" effect.  Next.');
  await field.press('End');
  const composing = await field.evaluate(input => {
    const event = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
    return input.dispatchEvent(event);
  });
  expect(composing).toBe(true);
  await field.press('Enter');
  await expect(field).toHaveValue('The "warm evening" effect.  Next.\n\n');
  await field.press('Control+z');
  await expect(field).toHaveValue('The "warm evening" effect.  Next.');
  await field.press('End');
  await field.press('Enter');
  await page.keyboard.insertText('Another paragraph.');
  await field.press('Shift+Enter');
  await page.keyboard.insertText('A new line.');
  await expect(field).toHaveValue('The "warm evening" effect.  Next.\n\nAnother paragraph.\nA new line.');
  await field.press('Control+Enter');
  await expect(field).toHaveCount(0);
  await expect(page.locator('.cm-content')).toContainText("The ``warm evening'' effect. Next.");
  await expect(page.locator('.cm-content')).toContainText('Another paragraph.\\newline{}A new line.');
  await expect(items.filter({ hasText: 'A new line.' })).toBeVisible({ timeout: 85_000 });
  await items.filter({ hasText: 'warm evening' }).click();
  await expect(field).toHaveValue('The “warm evening” effect. Next.');
  await field.press('Escape');
  await items.filter({ hasText: 'A new line.' }).click();
  await expect(field).toHaveValue('Another paragraph.\nA new line.');
});
