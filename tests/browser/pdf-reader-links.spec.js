import { expect, test } from '@playwright/test';
import { denseReaderLinkFixture, longReaderLinkTitle, readerLinkFixture } from '../pdf-links-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const pageLinks = (page) => page.getByRole('navigation', { name: 'Page links', exact: true });
const overlays = (page, number) => page.locator('.pdf-sheet-wrap')
  .filter({ has: page.locator(`[data-pdf-paper="${number}"]`) });

async function loadReader(page, fixture = readerLinkFixture, count = 3) {
  const bytes = Buffer.from(await fixture());
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles({ name: 'Station reference.pdf', mimeType: 'application/pdf', buffer: bytes });
  await expect(button(page, 'Open page jump')).toContainText(`Page 1 of ${count}`);
}

test('uses native covered wording and explicit titles to distinguish links on a rotated crop', async ({ page }) => {
  await loadReader(page);
  await button(page, 'Page details').click();
  const list = pageLinks(page);
  const canvas = overlays(page, 1);
  const title = '2.3 Valve schedule';
  await expect(button(list, title)).toBeVisible();
  await expect(button(canvas, title)).toHaveAttribute('title', title);
  await expect(button(list, 'Reviewed controls')).toBeVisible();
  await expect(button(canvas, 'Reviewed controls')).toBeVisible();
  await expect(button(list, 'Jump to page 3')).toBeVisible();
  await expect(button(canvas, 'Jump to page 3')).toBeVisible();
  await expect(button(list, 'Jump to PDF destination')).toHaveCount(1);
  const web = list.getByRole('link', { name: longReaderLinkTitle, exact: true });
  await expect(web).toHaveAttribute('href', 'https://example.invalid/reference');
  await expect(web).toHaveAttribute('rel', 'noopener noreferrer');
  await button(list, title).press('Enter');
  await expect(button(page, 'Open page jump')).toContainText('Page 2 of 3');
  await expect(page.getByLabel('PDF zoom', { exact: true })).toHaveValue('destination');
  await button(page, 'Previous PDF view').click();
  await expect(button(canvas, title)).toBeVisible();
  await page.getByLabel('PDF page layout', { exact: true }).selectOption('OneColumn');
  await button(canvas, 'Jump to page 3').press('Enter');
  await expect(button(page, 'Open page jump')).toContainText('Page 3 of 3');
});

test.describe('PDF links on narrow touch', () => {
  test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });

  test('wraps a long name in Details and returns to the document after a link tap', async ({ page }) => {
    await loadReader(page);
    const panels = page.getByRole('group', { name: 'Workspace panels' });
    await button(panels, 'Details').tap();
    const list = pageLinks(page);
    const web = list.getByRole('link', { name: longReaderLinkTitle, exact: true });
    await expect(web).toBeVisible();
    const measured = await web.evaluate((link) => {
      const label = link.querySelector('span');
      const layout = getComputedStyle(label);
      return { lines: label.clientHeight / parseFloat(layout.lineHeight), height: link.offsetHeight,
        fits: label.scrollWidth <= label.clientWidth };
    });
    expect(measured.lines).toBeGreaterThan(1.5);
    expect(measured.fits).toBe(true);
    expect(measured.height).toBeGreaterThanOrEqual(44);
    const named = button(list, '2.3 Valve schedule');
    expect((await named.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await named.tap();
    await expect(button(page, 'Open page jump')).toContainText('Page 2 of 3');
    await expect(button(page, 'Open page jump')).toBeFocused();
  });

  test('taps neighboring subpixel links and reaches their separate positions on the same page', async ({ page }) => {
    await loadReader(page, denseReaderLinkFixture, 2);
    const zoom = page.getByLabel('PDF zoom', { exact: true });
    await zoom.selectOption('page');
    const source = overlays(page, 1);
    const destination = page.locator('[data-pdf-paper="2"]');
    const jump = button(page, 'Open page jump');
    const relativeTop = () => destination.evaluate((paper) => {
      const stage = paper.closest('.pdf-stage');
      const box = paper.getBoundingClientRect();
      return (stage.getBoundingClientRect().top + stage.clientTop - box.top) / box.height;
    });
    const tap = async (name) => {
      const link = button(source, name);
      await link.scrollIntoViewIfNeeded();
      await expect(link).toHaveCSS('clip-path', /^inset\(0/);
      const bounds = await link.boundingBox();
      expect(bounds.height).toBeLessThan(4);
      // WebKit truncates fractional coordinates before dispatching the simulated touch.
      const x = Math.round(bounds.x + bounds.width / 2);
      const y = Math.round(bounds.y + bounds.height / 2);
      expect(await link.evaluate((node, [x, y]) => document.elementFromPoint(x, y) === node, [x, y])).toBe(true);
      await page.touchscreen.tap(x, y);
      await expect(jump).toContainText('Page 2 of 2');
      await expect(zoom).toHaveValue('destination');
      await expect(destination.locator('canvas')).toBeVisible();
    };
    await tap('Upper native section');
    await expect.poll(relativeTop).toBeLessThan(.16);
    await button(page, 'Previous PDF view').tap();
    await expect(jump).toContainText('Page 1 of 2');
    await expect(zoom).toHaveValue('page');
    await tap('Lower native section');
    await expect.poll(relativeTop).toBeGreaterThan(.5);
  });
});
