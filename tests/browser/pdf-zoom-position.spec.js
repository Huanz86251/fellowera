import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { toolHref } from '../../src/app/web-locales.js';
import { openingViewFixture } from '../pdf-opening-view-fixture.mjs';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const zoom = (page) => page.getByLabel('PDF zoom', { exact: true });
const paper = (page, number) => page.getByLabel(`PDF page ${number}`, { exact: true });

async function open(page, options, language = 'en') {
  await page.goto('./?lang=' + language);
  const bytes = await openingViewFixture({ action: 'fit', ...options });
  const input = page.getByLabel(language === 'zh' ? '选择本地文件' : 'Choose a local file');
  await input.setInputFiles({ name: 'Zoom field brief.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(page.getByRole('combobox', { name: language === 'zh' ? 'PDF 缩放' : 'PDF zoom', exact: true })).toBeVisible();
}

async function painted(page, number, width) {
  const canvas = paper(page, number).locator('canvas');
  await expect(canvas).toBeVisible();
  await expect.poll(async () => {
    const box = await canvas.boundingBox();
    return box && Math.abs(box.width - width) < 2;
  }).toBe(true);
}

async function positionOn(page, number, target) {
  return paper(page, number).evaluate((node, point) => {
    const stage = node.closest('.pdf-stage');
    const frame = stage.getBoundingClientRect();
    const left = frame.left + stage.clientLeft;
    const top = frame.top + stage.clientTop;
    let bounds = node.getBoundingClientRect();
    if (point) {
      stage.scrollTo(stage.scrollLeft + bounds.left - left + bounds.width * point.x,
        stage.scrollTop + bounds.top - top + bounds.height * point.y);
      bounds = node.getBoundingClientRect();
    }
    return { x: (left - bounds.left) / bounds.width, y: (top - bounds.top) / bounds.height };
  }, target);
}

async function expectPosition(page, number, before) {
  await expect.poll(async () => {
    const after = await positionOn(page, number);
    return Math.abs(after.x - before.x) < .005 && Math.abs(after.y - before.y) < .005;
  }).toBe(true);
}

test.describe('PDF reading in a short viewport', () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });

  async function openShortReader(page, language = 'en') {
    const bytes = Buffer.from(await openingViewFixture({ action: 'none', startPage: 2, count: 2, panel: 'UseAttachments' }));
    const messages = language === 'en' ? {} : JSON.parse(await readFile(
      new URL(`../../src/app/locales/${language}.json`, import.meta.url), 'utf8',
    )).messages;
    await page.goto(toolHref('pdf-viewer', language));
    const picker = button(page.locator('.tool-page-actions'), messages['Choose PDF'] ?? 'Choose PDF');
    const [choice] = await Promise.all([page.waitForEvent('filechooser'), picker.tap()]);
    await choice.setFiles({ name: 'Short reader attachment brief.pdf', mimeType: 'application/pdf', buffer: bytes });
    return bytes;
  }

  async function visiblePaperHeight(page) {
    return page.locator('.pdf-stage').evaluate((stage) => {
      const paper = stage.querySelector('canvas')?.getBoundingClientRect();
      if (!paper) return 0;
      const frame = stage.getBoundingClientRect();
      return Math.max(0, Math.min(frame.bottom, paper.bottom, innerHeight) - Math.max(frame.top, paper.top, 0));
    });
  }

  for (const language of ['ar', 'en', 'zh-hant']) {
    test(`opens a readable original PDF page at 320 by 568 in ${language}`, async ({ page }) => {
      await openShortReader(page, language);
      await expect(page.locator('.pdf-reader-fill')).toBeVisible();
      await expect.poll(() => visiblePaperHeight(page)).toBeGreaterThan(200);
      await expect(page.locator('[data-pdf-paper="1"] .textLayer')).toContainText('Field brief · physical page 1');
    });
  }

  test('keeps the short reader position and restores keyboard access to the workspace', async ({ page }) => {
    const source = await openShortReader(page);
    const expand = button(page, 'Expand reading area');
    const exit = button(page, 'Exit expanded reading');
    await expect(exit).toBeFocused();
    await zoom(page).selectOption('200');
    await painted(page, 1, 860 * 2);
    const before = await positionOn(page, 1, { x: .18, y: .31 });
    expect(before.x).toBeGreaterThan(.15);
    expect(before.y).toBeGreaterThan(.27);
    const panels = page.getByRole('group', { name: 'Workspace panels' });
    await button(panels, 'Browse').press('Enter');
    await expect(button(page, 'View attachments')).toBeVisible();
    await button(panels, 'Details').press('Enter');
    await expect(page.getByRole('complementary', { name: 'Document details' })).toBeVisible();
    await button(panels, 'Document').press('Enter');
    await expectPosition(page, 1, before);

    const tools = button(page, 'Find PDF tools');
    await tools.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tools).toBeFocused();
    await expect(exit).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(expand).toBeFocused();
    await expect(page.getByRole('navigation', { name: 'Workspaces' })).toBeInViewport();
    await expect(button(page, 'Open file')).toBeInViewport();
    await expand.press('Enter');
    await expect(exit).toBeFocused();
    await expectPosition(page, 1, before);

    await button(page, 'Next PDF page').press('Enter');
    await expect(paper(page, 2).locator('.textLayer')).toContainText('Field brief · physical page 2');
    await expect(paper(page, 2)).toBeInViewport();
    await expect(paper(page, 1)).not.toBeInViewport();
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').press('Enter')]);
    expect(await readFile(await download.path())).toEqual(source);

    await page.keyboard.press('Escape');
    await expect(expand).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(expand).toBeVisible();
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(expand).toBeFocused();
    await expect(button(page, 'Open page jump')).toContainText('Page 2 of 2');
  });
});

test('keeps a rotated cropped page at the same position when zooming past a selected search hit', async ({ page }) => {
  await open(page, { startPage: 5 });
  await zoom(page).selectOption('125');
  await painted(page, 5, 906 * 1.25);
  await button(page, 'Find').click();
  const search = page.getByRole('textbox', { name: 'Find PDF text', exact: true });
  await search.fill('Valve detail');
  await search.press('Enter');
  await button(page, 'Next match').click();
  await expect(page.locator('.pdf-find-hit').first()).toBeVisible();
  const before = await positionOn(page, 5, { x: .22, y: .42 });
  expect(before.y).toBeGreaterThan(.22);
  await button(page, 'Zoom in').press('Enter');
  await expect(zoom(page)).toHaveValue('150');
  await painted(page, 5, 906 * 1.5);
  await expectPosition(page, 5, before);
  await zoom(page).selectOption('200');
  await painted(page, 5, 906 * 2);
  await expect(page.locator('.pdf-find-hit').first()).toBeVisible();
  await expectPosition(page, 5, before);
  await expect(search).toHaveValue('Valve detail');
});

test('restores a late continuous page after neighboring rows repaint', async ({ page }) => {
  await open(page, { layout: 'OneColumn', startPage: 38, count: 72 });
  await zoom(page).selectOption('125');
  await painted(page, 38, 860 * 1.25);
  const before = await positionOn(page, 38, { x: .17, y: .31 });
  expect(before.y).toBeGreaterThan(.25);
  await zoom(page).selectOption('200');
  await painted(page, 38, 860 * 2);
  await expectPosition(page, 38, before);
  await expect(button(page, 'Open page jump')).toContainText('Page 38 of 72');
  const stage = page.locator('.pdf-arranged-stage');
  expect(await stage.locator('[data-pdf-row]').count()).toBeLessThanOrEqual(41);
  expect(await stage.locator('canvas').count()).toBeLessThanOrEqual(3);
  await button(page, 'Next PDF page').click();
  await expect(button(page, 'Open page jump')).toContainText('Page 39 of 72');
  await painted(page, 39, 860 * 2);
});

for (const width of [1200, 1440]) {
  test(`keeps the right-hand page in view when magnifying a spread at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, { layout: 'TwoPageLeft', startPage: 5 });
    await zoom(page).selectOption('125');
    await painted(page, 6, 860 * 1.25);
    const before = await positionOn(page, 6, { x: .19, y: .35 });
    expect(before.x).toBeGreaterThan(0);
    if (width === 1200) {
      expect(before.x).toBeCloseTo(.19, 2);
    } else {
      const atRightEdge = await page.locator('.pdf-stage').evaluate((stage) =>
        Math.abs(stage.scrollWidth - stage.offsetWidth - stage.scrollLeft) < 1);
      expect(atRightEdge).toBe(true);
      expect(before.x).toBeLessThan(.19);
    }
    expect(before.y).toBeCloseTo(.35, 2);
    await zoom(page).selectOption('200');
    await painted(page, 6, 860 * 2);
    await expectPosition(page, 6, before);
    await expect(button(page, 'Open page jump')).toContainText('Page 6 of 8');
  });
}

test('expands the desktop PDF at its current detail and restores focus after a modal and Escape', async ({ page }) => {
  await open(page, { startPage: 5 });
  await zoom(page).selectOption('200');
  await painted(page, 5, 906 * 2);
  const before = await positionOn(page, 5, { x: .2, y: .34 });
  const stage = page.locator('.pdf-stage');
  const original = await stage.boundingBox();
  const expand = button(page, 'Expand reading area');
  await expand.press('Enter');
  const exit = button(page, 'Exit expanded reading');
  await expect(exit).toBeFocused();
  await expect(page.getByRole('banner')).toBeHidden();
  await expectPosition(page, 5, before);
  const enlarged = await stage.boundingBox();
  expect(enlarged.width).toBeGreaterThan(original.width + 220);
  expect(enlarged.height).toBeGreaterThan(original.height + 55);
  await button(page, 'Find PDF tools').click();
  const tools = page.getByRole('dialog');
  await expect(tools).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tools).toBeHidden();
  await expect(exit).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(expand).toBeFocused();
  await expect(page.getByRole('banner')).toBeVisible();
  await expectPosition(page, 5, before);
});

test('returns from a native PDF link to the exact view and follows the path forward', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await open(page, { startPage: 5 });
  const layout = page.getByLabel('PDF page layout');
  await layout.selectOption('SinglePage');
  const location = button(page, 'Open page jump');
  const pageBar = page.locator('.pdf-location');
  const initialBar = await pageBar.boundingBox();
  const jump = async (number) => {
    await location.click();
    const entry = page.getByRole('dialog', { name: 'Jump to page' }).getByRole('textbox');
    await entry.fill(`#${number}`);
    await entry.press('Enter');
    await expect(location).toContainText(`Page ${number} of 8`);
  };
  await jump(1);
  await expect(button(page, 'Previous PDF view')).toBeInViewport();
  expect((await pageBar.boundingBox()).height).toBe(initialBar.height);
  await zoom(page).selectOption('200');
  await painted(page, 1, 860 * 2);
  const source = await positionOn(page, 1, { x: .096, y: .11 });
  const link = page.locator('.pdf-sheet-wrap').filter({ has: paper(page, 1) }).locator('button.pdf-link-overlay');
  await expect(link).toBeInViewport();
  const url = page.url();
  await link.click();
  await expect(location).toContainText('Page 5 of 8');
  await layout.selectOption('OneColumn');
  await zoom(page).selectOption('150');
  await painted(page, 5, 906 * 1.5);
  const destination = await positionOn(page, 5, { x: .18, y: .25 });
  await location.focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(location).toContainText('Page 1 of 8');
  await expect(layout).toHaveValue('SinglePage');
  await expect(zoom(page)).toHaveValue('200');
  await expectPosition(page, 1, source);
  await expect(link).toBeInViewport();
  await button(page, 'Next PDF view').click();
  await expect(location).toContainText('Page 5 of 8');
  await expect(layout).toHaveValue('OneColumn');
  await expect(zoom(page)).toHaveValue('150');
  await expectPosition(page, 5, destination);
  await button(page, 'Find PDF tools').click();
  const tools = page.getByRole('combobox', { name: 'Search PDF tools' });
  await tools.fill('return to reading position');
  await expect(page.getByRole('option', { name: 'Previous PDF view', exact: true })).toHaveAttribute('aria-selected', 'true');
  await tools.press('Enter');
  await expect(location).toContainText('Page 1 of 8');
  await expect(button(page, 'Previous PDF view')).toBeFocused();
  await jump(7);
  await expect(button(page, 'Next PDF view')).toBeDisabled();
  const browseResize = page.getByRole('separator', { name: 'Resize browse panel', exact: true });
  await browseResize.press('ArrowRight');
  await expect.poll(async () => (await pageBar.boundingBox()).width).toBeLessThan(initialBar.width);
  expect((await pageBar.boundingBox()).height).toBe(initialBar.height);
  expect(page.url()).toBe(url);
});

test('keeps the leading text paragraph when the reading area reflows', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const sheet = pdf.addPage([550, 1200]);
  for (let index = 0; index < 24; index++) {
    sheet.drawText(`Review item ${index + 1}. Inspect the local field reading and record the original wording.`,
      { font, size: 11, x: 52, y: 1130 - index * 45 });
  }
  pdf.addPage([550, 600]).drawText('Follow-up notes', { font, size: 14, x: 52, y: 540 });
  await page.goto('./?lang=en');
  const bytes = await pdf.save();
  await page.getByLabel('Choose a local file').setInputFiles({ name: 'Reading notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await button(page, 'Reading').click();
  const item = page.getByText('Review item 14. Inspect the local field reading and record the original wording.', { exact: true });
  await expect(item).toBeVisible();
  await item.evaluate((node) => {
    const stage = node.closest('.reading-stage');
    stage.scrollBy(0, node.getBoundingClientRect().top - stage.getBoundingClientRect().top + node.clientHeight / 3);
  });
  const fraction = () => item.evaluate((node) => {
    const bounds = node.getBoundingClientRect();
    return (node.closest('.reading-stage').getBoundingClientRect().top - bounds.top) / bounds.height;
  });
  const before = await fraction();
  expect(before).toBeGreaterThan(.19);
  await button(page, 'Expand reading area').click();
  await expect.poll(async () => Math.abs((await fraction()) - before)).toBeLessThan(.04);
  await button(page, 'Exit expanded reading').click();
  await expect.poll(async () => Math.abs((await fraction()) - before)).toBeLessThan(.04);
  await button(page, 'Open page jump').click();
  const jump = page.getByRole('dialog', { name: 'Jump to page' }).getByRole('textbox');
  await jump.fill('2');
  await jump.press('Enter');
  await expect(page.getByText('Follow-up notes', { exact: true })).toBeVisible();
  await button(page, 'Previous PDF view').click();
  await expect(item).toBeInViewport();
  await expect.poll(async () => Math.abs((await fraction()) - before)).toBeLessThan(.04);
});

test.describe('narrow touch zoom', () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });

  test('keeps Chinese view modes and magnification on the same toolbar row', async ({ page }) => {
    await open(page, { startPage: 5 }, 'zh');
    const mode = page.getByRole('group', { name: 'PDF 阅读方式', exact: true });
    const magnification = page.getByRole('group', { name: 'PDF 缩放控件', exact: true });
    await expect(magnification.getByRole('button', { name: '放大 PDF', exact: true })).toBeInViewport();
    const [left, right] = await Promise.all([mode.boundingBox(), magnification.boundingBox()]);
    expect(Math.abs(left.y + left.height / 2 - right.y - right.height / 2)).toBeLessThan(2);
    expect(left.x + left.width).toBeLessThanOrEqual(right.x);
  });

  test('returns to the same detail after opening navigation in all page layouts', async ({ page }) => {
    for (const [layout, number, width] of [['SinglePage', 5, 906], ['OneColumn', 5, 906], ['TwoPageLeft', 6, 860]]) {
      await open(page, { startPage: 5, layout });
      await zoom(page).selectOption('200');
      await painted(page, number, width * 2);
      const before = await positionOn(page, number, { x: .24, y: .38 });
      const panels = page.getByRole('group', { name: 'Workspace panels' });
      await button(panels, 'Browse').tap();
      await expect(page.getByRole('complementary', { name: 'Browse document' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Document view' })).toBeHidden();
      await button(panels, 'Document').tap();
      await painted(page, number, width * 2);
      await expectPosition(page, number, before);
    }
  });

  test('expands a narrow reader, keeps height-fit responsive and returns focus after choosing a thumbnail', async ({ page }) => {
    await open(page, { startPage: 5, panel: 'UseNone' });
    await zoom(page).selectOption('height');
    const pageFive = paper(page, 5).locator('canvas');
    await expect(pageFive).toBeVisible();
    const stage = page.locator('.pdf-stage');
    const before = await stage.boundingBox();
    const fittedHeight = (await pageFive.boundingBox()).height;
    const expand = button(page, 'Expand reading area');
    await expand.tap();
    await expect(button(page, 'Exit expanded reading')).toBeFocused();
    await expect.poll(async () => (await stage.boundingBox()).height).toBeGreaterThan(before.height + 200);
    await expect.poll(async () => (await pageFive.boundingBox())?.height ?? 0).toBeGreaterThan(fittedHeight + 150);
    const expandedHeight = (await stage.boundingBox()).height;
    const panels = page.getByRole('group', { name: 'Workspace panels' });
    await button(panels, 'Browse').tap();
    await button(page, 'Thumbnails').tap();
    await button(page, 'View page 7').tap();
    await expect(paper(page, 7).locator('canvas')).toBeVisible();
    const pageJump = button(page, 'Open page jump');
    await expect(pageJump).toBeFocused();
    await expect(pageJump).toContainText('Page 7 of 8');
    const previousView = button(page, 'Previous PDF view');
    await expect(previousView).toBeInViewport();
    const historyButton = await previousView.boundingBox();
    expect(historyButton.width).toBeGreaterThanOrEqual(44);
    expect(historyButton.height).toBeGreaterThanOrEqual(44);
    expect((await stage.boundingBox()).height).toBeGreaterThanOrEqual(expandedHeight - 9);
    await button(page, 'Exit expanded reading').tap();
    await expect(expand).toBeFocused();
    await expect(pageJump).toContainText('Page 7 of 8');
    await expect(page.getByRole('banner')).toBeVisible();
  });

  test('keeps zoom controls on screen and reveals a fresh search hit after touch zoom', async ({ page, browserName }) => {
    await open(page, { startPage: 5 });
    await zoom(page).selectOption('125');
    await painted(page, 5, 906 * 1.25);
    const before = await positionOn(page, 5, { x: .2, y: .32 });
    expect(before.y).toBeGreaterThan(.25);
    await button(page, 'Zoom in').tap();
    await expect(zoom(page)).toHaveValue('150');
    await painted(page, 5, 906 * 1.5);
    await expectPosition(page, 5, before);
    expect(await button(page, 'Zoom out').evaluate((node) => {
      const box = node.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth;
    })).toBe(true);
    await button(page, 'Zoom out').tap();
    await painted(page, 5, 906 * 1.25);
    await expectPosition(page, 5, before);

    await zoom(page).selectOption('200');
    await painted(page, 5, 906 * 2);
    await button(page, 'Zoom in').tap();
    await painted(page, 5, 906 * 2.5);
    await page.keyboard.press(browserName === 'webkit' ? 'Meta+k' : 'Control+k');
    const search = page.getByRole('textbox', { name: 'Find PDF text', exact: true });
    await search.fill('Valve detail');
    await search.press('Enter');
    await expect(page.locator('.pdf-find-position[role=status]').filter({ hasText: /^1 match$/ })).toBeVisible();
    await search.press('Enter');
    await expect(page.getByRole('group', { name: 'Search result navigation', exact: true })).toContainText('Match 1 of 1');
    await expect.poll(() => page.evaluate(() => {
      const hit = document.querySelector('.pdf-find-hit');
      const stage = hit?.closest('.pdf-stage');
      if (!stage) return false;
      const mark = hit.getBoundingClientRect();
      const frame = stage.getBoundingClientRect();
      return mark.left < frame.right && mark.right > frame.left && mark.top < frame.bottom && mark.bottom > frame.top;
    })).toBe(true);
    const atMatch = await positionOn(page, 5);
    await button(page, 'Zoom out').tap();
    await painted(page, 5, 906 * 2);
    await expectPosition(page, 5, atMatch);
  });
});
