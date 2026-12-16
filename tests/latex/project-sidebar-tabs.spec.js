import { expect, test } from '@playwright/test';
import { openWithExample } from './start-project.mjs';

test.use({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });

const tabs = (page) => page.locator('.latex-rail-tabs');

function labelGeometry(page) {
  return tabs(page).evaluate((row) => {
    const buttons = [...row.querySelectorAll('button')];
    const labelsFit = buttons.every((button) => {
      const label = [...button.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      const range = document.createRange();
      range.selectNodeContents(label);
      const rects = [...range.getClientRects()];
      const bounds = button.getBoundingClientRect();
      return rects.length > 0 && rects.every((rect) => Math.abs(rect.top - rects[0].top) <= 1 &&
        rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1);
    });
    return {
      labelsFit,
      allVisible: row.scrollWidth <= row.clientWidth + 1,
      minimumHeight: Math.min(...buttons.map((button) => button.getBoundingClientRect().height)),
    };
  });
}

test('fits the German project tabs on one line and scrolls enlarged labels into view', async ({ page, baseURL }, info) => {
  await openWithExample(page, new URL('latex/?lang=de', baseURL).href);
  const outline = tabs(page).getByRole('button', { name: 'Gliederung', exact: true });
  await expect(outline).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => labelGeometry(page)).toMatchObject({ labelsFit: true, allVisible: true });
  await tabs(page).screenshot({ path: info.outputPath('german-project-tabs.png') });
  await outline.press('Enter');
  await expect(outline).toHaveAttribute('aria-pressed', 'true');

  await page.addStyleTag({ content: '.latex-rail-tabs button { font-size: 22px; }' });
  await expect.poll(() => labelGeometry(page)).toMatchObject({ labelsFit: true, allVisible: false });
  await tabs(page).getByRole('button', { name: 'Dateien', exact: true }).focus();
  const documentOffset = () => page.evaluate(() => [window.scrollX, window.scrollY]);
  const before = await documentOffset();
  await page.keyboard.press('Tab');
  await expect(outline).toBeFocused();
  await page.keyboard.press('Tab');
  const search = tabs(page).getByRole('button', { name: 'Suchen', exact: true });
  await expect(search).toBeFocused();
  await expect(search).toBeInViewport({ ratio: 1 });
  expect(await documentOffset()).toEqual(before);
});

test.describe('touch project rail', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 690 } });

  test('keeps the Arabic sidebar tabs on one line with their touch targets', async ({ page, baseURL }) => {
    await openWithExample(page, new URL('latex/?lang=ar', baseURL).href);
    await page.locator('.latex-mobile-tabs [data-editor-tour-tab=files]').tap();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const outline = tabs(page).getByRole('button').nth(1);
    await expect(outline).toBeVisible();
    await expect.poll(() => labelGeometry(page)).toMatchObject({ labelsFit: true, allVisible: true });
    expect((await labelGeometry(page)).minimumHeight).toBeGreaterThanOrEqual(44);
    await outline.tap();
    await expect(outline).toHaveAttribute('aria-pressed', 'true');
  });
});

test('fits Tamil file, section and search labels on one row', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=ta', baseURL).href);
  const sections = tabs(page).getByRole('button', { name: 'பிரிவுகள்', exact: true });
  await expect(sections).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => labelGeometry(page)).toMatchObject({ labelsFit: true, allVisible: true });
  await sections.press('Enter');
  await expect(sections).toHaveAttribute('aria-pressed', 'true');
});

test('keeps distinct extensions visible on long file names in the tree and active editor', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const rail = page.locator('.latex-rail');
  const stem = 'Appendix-附录-measurements-from-the-estuary-at-high-tide';
  const names = ['.tex', '.bib'].map(suffix => stem + suffix);
  const choosing = page.waitForEvent('filechooser');
  await rail.getByRole('button', { name: 'Add files', exact: true }).click();
  await (await choosing).setFiles(names.map(name => ({ name, mimeType: 'text/plain', buffer: Buffer.from('% Appendix\n') })));
  for (const name of names) {
    const row = rail.getByRole('button', { name, exact: true });
    await row.click();
    const tab = page.locator('.latex-file-tab');
    await expect(tab).toHaveAttribute('title', name);
    for (const element of [row, tab]) {
      await expect(element.locator('.latex-file-extension')).toHaveText(name.slice(stem.length));
      expect(await element.evaluate(node => {
        const field = node.querySelector('.latex-file-name');
        const suffix = field.querySelector('.latex-file-extension');
        const box = suffix.getBoundingClientRect();
        const bounds = field.getBoundingClientRect();
        return box.width > 0 && box.left >= bounds.left - 1 && box.right <= bounds.right + 1 &&
          suffix.scrollWidth <= suffix.clientWidth + 1 && node.scrollWidth <= node.clientWidth + 1;
      })).toBe(true);
    }
  }
});
