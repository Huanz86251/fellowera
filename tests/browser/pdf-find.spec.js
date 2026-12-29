import { expectCandidateKeys } from './composition-keys.js';
import { expect, test } from '@playwright/test';
import { degrees, PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { rasterTextPages } from './scan-fixture.js';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const input = (page) => page.getByRole('textbox', { name: 'Find PDF text', exact: true });
const hits = (page) => page.locator('.pdf-find-hit');
const desktopPosition = (page) => page.locator('.pdf-find-position');

async function load(page) {
  await page.goto('./?lang=en');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const front = pdf.addPage([460, 680]);
  front.drawText('Target target', { x: 52, y: 612, size: 20, font });
  front.drawText('Crossing', { x: 52, y: 440, size: 20, font });
  front.drawText('lines', { x: 52, y: 412, size: 20, font });
  front.drawText('Third target', { x: 52, y: 82, size: 20, font });
  const turned = pdf.addPage([540, 470]);
  turned.setCropBox(20, 30, 500, 400);
  turned.setRotation(degrees(90));
  turned.node.set(PDFName.of('UserUnit'), pdf.context.obj(1.2));
  turned.drawText('Rotated target', { x: 220, y: 165, size: 20, font });
  const form = pdf.addPage([460, 680]);
  const field = pdf.getForm().createTextField('Record');
  field.setText('Field target');
  field.addToPage(form, { x: 52, y: 455, width: 200, height: 33 });
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Repeated and rotated matches.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
}

async function search(page, term) {
  await button(page, 'Find').click();
  await input(page).fill(term);
  await input(page).press('Enter');
}

async function visibleHit(page) {
  let box;
  await expect.poll(async () => {
    box = await page.evaluate(() => {
      const element = document.querySelector('.pdf-find-hit');
      const viewport = element?.closest('.pdf-stage');
      if (!viewport) return null;
      const rect = element.getBoundingClientRect();
      const stage = viewport.getBoundingClientRect();
      if (!rect.width || !rect.height || rect.right <= stage.left || rect.left >= stage.right ||
        rect.bottom <= stage.top || rect.top >= stage.bottom) return null;
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    });
    return Boolean(box);
  }).toBe(true);
  return box;
}

test('replaces the previous reader query and returns to thumbnails with Escape', async ({ page }) => {
  await load(page);
  const query = input(page);
  const thumbnails = button(page, 'Thumbnails');
  await thumbnails.click();
  await page.keyboard.press('Control+f');
  await expect(query).toBeFocused();
  await page.keyboard.type('target');
  await query.press('F3');
  await visibleHit(page);
  await query.press('Control+f');
  await page.keyboard.type('rotated');
  await expect(query).toHaveValue('rotated');
  await query.press('F3');
  await expect(button(page, 'Open page jump')).toHaveText('Page 2 of 3');
  await visibleHit(page);
  await query.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  await query.dispatchEvent('keydown', { key: 'Escape', keyCode: 229 });
  await expect(query).toBeFocused();
  await query.press('Escape');
  await expect(query).toBeHidden();
  await expect(thumbnails).toHaveAttribute('aria-pressed', 'true');
  await expect(button(page, 'Find text in PDF')).toBeFocused();
  await expect(button(page, 'Open page jump')).toHaveText('Page 2 of 3');
  await expect(hits(page)).toHaveCount(0);
  await page.keyboard.press('Control+f');
  await expect(query).toBeFocused();
  await expect(query).toHaveValue('rotated');
  await page.keyboard.type('third');
  await expect(query).toHaveValue('third');
});

test('repeats a reader search in both directions and starts a fresh search after typing', async ({ page }) => {
  await load(page);
  await search(page, 'target');
  await expect(desktopPosition(page)).toContainText('5 matches');
  await expectCandidateKeys(input(page), { key: 'F3' }, { key: 'g', ctrlKey: true });
  await expect(desktopPosition(page)).toContainText('5 matches');
  for (const [key, n] of [['F3', 1], ['Meta+g', 2], ['Control+Shift+g', 1], ['Shift+F3', 5]]) {
    await input(page).press(key);
    await expect(desktopPosition(page)).toHaveText('Match ' + n + ' of 5');
    if (n === 5) {
      // The last match is in a form value. Its highlight belongs to reading view.
      await expect(page.locator('.reading-paper [data-active-find]')).toHaveText('target');
      await expect(button(page, 'Open page jump')).toHaveText('Page 3 of 3');
    } else await visibleHit(page);
  }
  await input(page).fill('Crossing lines');
  await input(page).press('Control+g');
  await expect(desktopPosition(page)).toHaveText('Match 1 of 1');
  await expect(hits(page)).toHaveCount(2);
});

async function recognizeWhileSearching(page, changeSearch) {
  test.setTimeout(60_000);
  await page.goto('./?lang=en');
  const [scan] = await rasterTextPages(page, [['Harbor clearance report', 'Emergency access confirmed', 'Equipment check complete']]);
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(scan);
  pdf.addPage([450, 610]).drawImage(image, { x: 0, y: 0, width: 450, height: 610 });
  pdf.addPage([450, 610]).drawText('Report pending. Reports due soon.');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Harbor inspection.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  await button(page, 'Reading').click();
  await search(page, 'Harbor');
  await expect(page.locator('.search-subhead')).toContainText('0 matching pages');
  const model = '**/engines/ocr/eng.traineddata.gz';
  const { promise, resolve } = Promise.withResolvers();
  await page.route(model, async (route) => { await promise; await route.continue(); });
  try {
    const loading = page.waitForRequest(model);
    await button(page.locator('.center-pane'), 'Recognize page').click();
    await loading;
    await changeSearch();
  } finally {
    resolve();
  }
  await expect(page.locator('.reading-paper')).toContainText(/report/i, { timeout: 30_000 });
}

test('refreshes the current PDF search and whole-word filter after page recognition', async ({ page }) => {
  await recognizeWhileSearching(page, async () => {
    await input(page).fill('report');
    await button(page, 'Whole words').click();
    await input(page).press('Enter');
    await expect(desktopPosition(page)).toHaveText('1 match');
  });
  await expect(desktopPosition(page)).toHaveText('2 matches');
  await expect(input(page)).toHaveValue('report');
  await expect(page.locator('.search-subhead')).not.toContainText('pages without selectable or recognized text');
  await input(page).press('F3');
  await expect(page.locator('.reading-paper [data-active-find]')).toHaveText(/report/i);
});

test('keeps a PDF search cleared when page recognition finishes', async ({ page }) => {
  await recognizeWhileSearching(page, () => button(page, 'Reset').click());
  await expect(input(page)).toHaveValue('');
  await expect(page.getByText('Search the PDF', { exact: true })).toBeVisible();
  await expect(page.locator('.reading-paper mark')).toHaveCount(0);
});

test('keeps whole-word PDF results stable beside accents and expanded letters when spaces are ignored', async ({ page }) => {
  await page.goto('./?lang=en');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([460, 680]).drawText('école cole Maß mas', { x: 52, y: 600, size: 20, font });
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Words.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
  await button(page, 'Find').click();
  await button(page, 'Whole words').click();
  for (const term of ['cole', 'mas', 'mass']) {
    await input(page).fill(term);
    await input(page).press('Enter');
    await expect(desktopPosition(page)).toHaveText('1 match');
    await button(page, 'Ignore spaces').click();
    await expect(desktopPosition(page)).toHaveText('1 match');
    await expect(page.getByRole('button', { name: /^Page 1 1 match/ }).locator('mark')).toHaveText(term === 'mass' ? 'Maß' : term);
    await button(page, 'Next match').click();
    await expect(desktopPosition(page)).toHaveText('Match 1 of 1');
    await visibleHit(page);
    await expect(hits(page)).toHaveCount(1);
    await button(page, 'Ignore spaces').click();
  }
});

test('selects an overprinted accent without shifting the following PDF search match', async ({ page }) => {
  await page.goto('./?lang=en');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const front = pdf.addPage([460, 680]);
  const size = 18;
  const x = 52;
  const y = 612;
  front.drawText('The caf´', { x, y, size, font });
  front.drawText('e near the harbour', { x: x + font.widthOfTextAtSize('The caf', size), y, size, font });
  front.drawText('The cafe across town', { x, y: y - 70, size, font });
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Harbour guide.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
  await search(page, 'café');
  await expect(desktopPosition(page)).toHaveText('1 match');
  await button(page, 'Next match').click();
  const first = await visibleHit(page);
  const span = page.locator('.pdf-sheet .textLayer span').filter({ hasText: 'The café near the harbour' });
  await expect(span).toHaveCount(1);
  await search(page, 'harbour');
  await button(page, 'Next match').click();
  const second = await visibleHit(page);
  expect(second.x).toBeGreaterThan(first.x + first.width);
  expect(Math.abs(second.y - first.y)).toBeLessThan(1);
});

test('steps through repeated matches on the same paper and highlights a phrase over two lines', async ({ page }) => {
  await load(page);
  await search(page, 'target');
  await expect(page.getByText('5 matches', { exact: true })).toBeVisible();
  await page.getByLabel('PDF zoom').selectOption('125');
  await input(page).press('Enter');
  await expect(desktopPosition(page)).toHaveText('Match 1 of 5');
  const first = await visibleHit(page);
  const canvas = await page.locator('[data-pdf-paper="1"] canvas').elementHandle();
  await input(page).press('Enter');
  await expect(desktopPosition(page)).toHaveText('Match 2 of 5');
  const second = await visibleHit(page);
  expect(second.x).toBeGreaterThan(first.x + first.width);
  expect(Math.abs(second.y - first.y)).toBeLessThan(1);
  expect(await page.locator('[data-pdf-paper="1"] canvas').evaluate((element, firstCanvas) => element === firstCanvas, canvas)).toBe(true);
  await button(page, 'Next match').click();
  await expect(desktopPosition(page)).toHaveText('Match 3 of 5');
  await visibleHit(page);
  expect(await page.locator('.pdf-stage').evaluate((stage) => stage.scrollTop)).toBeGreaterThan(200);
  await input(page).press('Shift+Enter');
  await expect(desktopPosition(page)).toHaveText('Match 2 of 5');
  await visibleHit(page);
  await expect(button(page, 'Open page jump')).toHaveText('Page 1 of 3');

  await search(page, 'Crossing lines');
  await expect(desktopPosition(page)).toHaveText('1 match');
  await button(page, 'Next match').click();
  await expect(hits(page)).toHaveCount(2);
  const locations = await hits(page).evaluateAll((all) => all.map((element) => element.getBoundingClientRect().top));
  expect(locations[1] - locations[0]).toBeCloseTo(35, 0);
  await button(page, 'Reset').click();
  await expect(hits(page)).toHaveCount(0);
});

test('retains the search through native page layouts and reads a match in a form field', async ({ page }) => {
  await load(page);
  await search(page, 'target');
  await expect(page.getByText('5 matches', { exact: true })).toBeVisible();
  await page.getByLabel('PDF page layout').selectOption('TwoPageLeft');
  await page.getByRole('button', { name: /Page 2.*Rotated target/ }).click();
  await expect(desktopPosition(page)).toHaveText('Match 4 of 5');
  const rotated = await visibleHit(page);
  expect(rotated.height).toBeGreaterThan(rotated.width * 2);
  await expect(button(page, 'Open page jump')).toHaveText('Page 2 of 3');
  await page.getByLabel('PDF page layout').selectOption('OneColumn');
  await visibleHit(page);
  await expect(button(page, 'Open page jump')).toHaveText('Page 2 of 3');
  await button(page, 'Next match').click();
  await expect(desktopPosition(page)).toHaveText('Match 5 of 5');
  await expect(page.locator('.reading-paper [data-active-find]')).toHaveText('target');
  await expect(button(page, 'Open page jump')).toHaveText('Page 3 of 3');
  await expect(input(page)).toHaveValue('target');
  await button(page, 'Next match').click();
  await expect(desktopPosition(page)).toHaveText('Match 1 of 5');
  await visibleHit(page);
  await expect(button(page, 'Open page jump')).toHaveText('Page 1 of 3');
});

test.describe('narrow PDF find', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 640 } });

  test('opens text search directly and keeps keyboard and touch navigation on the document', async ({ page }) => {
    await load(page);
    const find = button(page, 'Find text in PDF');
    await expect(find).toBeInViewport();
    expect(await find.evaluate((node) => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    await find.tap();
    await expect(input(page)).toBeFocused();
    await input(page).fill('target');
    await input(page).press('Enter');
    await expect(page.getByText('5 matches', { exact: true })).toBeVisible();
    await input(page).press('Enter');
    const navigation = page.getByRole('group', { name: 'Search result navigation', exact: true });
    const next = button(navigation, 'Next match');
    const position = navigation.getByRole('status');
    await expect(position).toHaveText('Match 1 of 5');
    await expect(next).toBeFocused();
    await visibleHit(page);
    await page.keyboard.press('Enter');
    await expect(position).toHaveText('Match 2 of 5');
    await expect(next).toBeFocused();
    await page.keyboard.press('Shift+Enter');
    await expect(position).toHaveText('Match 1 of 5');
    await button(navigation, 'Previous match').tap();
    await expect(position).toHaveText('Match 5 of 5');
    await expect(page.locator('.reading-paper [data-active-find]')).toHaveText('target');
    await button(navigation, 'Change PDF search').tap();
    await expect(input(page)).toBeFocused();
    await expect(input(page)).toHaveValue('target');
  });

  test('revisits both results of the same PDF page without repeating the search', async ({ page }) => {
    await load(page);
    await button(page, 'Find text in PDF').tap();
    await input(page).fill('target');
    await input(page).press('Enter');
    await expect(page.getByText('5 matches', { exact: true })).toBeVisible();
    await input(page).press('Enter');
    const matches = page.getByRole('group', { name: 'Search result navigation' });
    const status = matches.getByRole('status');
    await expect(status).toHaveText('Match 1 of 5');
    const first = await visibleHit(page);
    await button(matches, 'Next match').tap();
    await expect(status).toHaveText('Match 2 of 5');
    await visibleHit(page);
    await button(page, 'Previous PDF view').tap();
    await expect(status).toHaveText('Match 1 of 5');
    expect(Math.abs((await visibleHit(page)).x - first.x)).toBeLessThan(2);
    await button(page, 'Next PDF view').tap();
    await expect(status).toHaveText('Match 2 of 5');
    await visibleHit(page);
    await button(matches, 'Change PDF search').tap();
    await expect(input(page)).toHaveValue('target');
  });
});
