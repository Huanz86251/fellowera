import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { openWithExample } from './start-project.mjs';

test.use({ serviceWorkers: 'block', viewport: { width: 1632, height: 950 } });

const open = (page, baseURL) => openWithExample(page, new URL('latex/?lang=en', baseURL).href);
const preview = (page) => page.getByRole('region', { name: 'PDF preview', exact: true });
const zoom = (page) => preview(page).getByRole('combobox', { name: 'PDF zoom', exact: true });
const percentOption = (page) => zoom(page).locator('option:checked');
const activePaper = (page) => preview(page).locator('.latex-paper[data-active="true"]');

async function resizePreview(page, width) {
  const pane = preview(page);
  const handle = await page.getByRole('separator', { name: 'Resize source and PDF' }).boundingBox();
  const before = await pane.boundingBox();
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + before.width - width, y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await pane.boundingBox()).width - width)).toBeLessThanOrEqual(2);
  return (await pane.boundingBox()).width;
}

async function compilePreview(page, baseURL, passages) {
  await open(page, baseURL);
  const editor = page.locator('.cm-content');
  await editor.press('Control+a');
  await page.keyboard.insertText([
    '\\documentclass[letterpaper]{article}', '\\begin{document}',
    '\\pdfpagewidth=612bp\\relax\\pdfpageheight=792bp\\relax', passages.join('\n\\newpage\n'), '\\end{document}',
  ].join('\n'));
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  await expect(preview(page).locator('.latex-page-controls')).toContainText('/ ' + passages.length, { timeout: 70_000 });
}

test('400 percent is available at both 580 and 900 pixels and keeps the active PDF page', async ({ page, baseURL }, info) => {
  await compilePreview(page, baseURL, ['Calibration on page one.', 'A zoom landmark on page two.']);
  const pageField = preview(page).getByRole('textbox', { name: 'PDF page number', exact: true });
  await pageField.fill('2');
  await pageField.press('Enter');
  await expect(activePaper(page)).toHaveAttribute('data-page', '2');
  await expect(activePaper(page).locator('.textLayer')).toContainText('A zoom landmark on page two.');
  const dropdown = zoom(page);
  const plus = preview(page).getByRole('button', { name: 'Zoom in PDF', exact: true });
  const narrow = await resizePreview(page, 580);
  const menu = await dropdown.locator('option').evaluateAll((options) => options.map(({ value }) => value));
  expect(menu).toEqual(['width', 'page', 'actual', '50', '75', '100', '125', '150', '200', '300', '400', 'enter-custom']);
  const sheetWidth = () => activePaper(page).evaluate((paper) => paper.getBoundingClientRect().width);
  await expect(percentOption(page)).toHaveText(/^Fit width \(\d+%\)$/);
  await expect.poll(sheetWidth).toBeLessThan(narrow);
  const narrowFit = await sheetWidth();
  await dropdown.selectOption('actual');
  await expect(percentOption(page)).toHaveText('Actual size (100%)');
  await expect.poll(sheetWidth).toBeCloseTo(816, 0);
  const actual = await sheetWidth();
  await dropdown.selectOption('100');
  await expect(percentOption(page)).toHaveText('100%');
  await expect.poll(sheetWidth).toBeCloseTo(actual, 0);
  await dropdown.selectOption('width');

  const reached = [];
  await plus.focus();
  for (let count = 0; count < 16 && await plus.isEnabled(); count++) {
    await plus.press('Enter');
    reached.push(await percentOption(page).textContent());
  }
  await expect(plus).toBeDisabled();
  await expect(plus).toHaveAttribute('aria-disabled', 'true');
  await expect(plus).toHaveCSS('opacity', '0.44');
  await expect(plus).toHaveCSS('cursor', 'not-allowed');
  await expect(dropdown).toBeFocused();
  await expect(percentOption(page)).toHaveText('400%');
  await expect.poll(sheetWidth).toBeCloseTo(actual * 4, 0);
  await expect(activePaper(page)).toHaveAttribute('data-page', '2');

  const wide = await resizePreview(page, 900);
  await expect(percentOption(page)).toHaveText('400%');
  await expect.poll(sheetWidth).toBeCloseTo(actual * 4, 0);
  const fixed = await sheetWidth();
  await dropdown.selectOption('width');
  await expect(percentOption(page)).toHaveText(/^Fit width \(\d+%\)$/);
  await expect.poll(sheetWidth).toBeGreaterThan(narrowFit + 250);
  const wideFit = await sheetWidth();
  await expect(activePaper(page).locator('.textLayer')).toContainText('A zoom landmark on page two.');
  await writeFile(info.outputPath('absolute-pdf-zoom.json'),
    JSON.stringify({ narrow, wide, narrowFit, wideFit, actual, fixed, reached }, null, 2) + '\n');
});

test('keeps the Arabic PDF fit label readable at 1024 pixels', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await openWithExample(page, new URL('latex/?lang=ar', baseURL).href);
  const bar = page.locator('.latex-preview-tools-desktop');
  const select = bar.getByRole('combobox', { name: 'تكبير PDF وتصغيره', exact: true });
  await expect(select).toBeEnabled();
  await select.selectOption('width');
  await expect(select.locator('option:checked')).toContainText('ملاءمة العرض');
  const dimensions = await select.evaluate(element => {
    const style = getComputedStyle(element);
    const canvas = document.createElement('canvas').getContext('2d');
    canvas.font = [style.fontWeight, style.fontSize, style.fontFamily].join(' ');
    const text = element.selectedOptions[0].textContent;
    const available = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return { available, required: canvas.measureText(text).width + 18 };
  });
  expect(dimensions.available).toBeGreaterThanOrEqual(dimensions.required);
  expect(await bar.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await bar.screenshot({ path: info.outputPath('arabic-fit-width.png') });
});

test('custom PDF zoom uses Enter, preserves focus on cancel, and fits the compact toolbar', async ({ page, baseURL }, info) => {
  await open(page, baseURL);
  const dropdown = zoom(page);
  const custom = () => preview(page).getByRole('textbox', { name: 'Zoom percentage', exact: true });
  await expect(dropdown).toBeEnabled();
  for (const [typed, percent] of [['137', '137%'], ['530', '400%'], ['16', '25%']]) {
    await dropdown.selectOption('enter-custom');
    await expect(custom()).toBeFocused();
    await custom().fill(typed);
    await custom().press('Enter');
    await expect(dropdown).toBeFocused();
    await expect(percentOption(page)).toHaveText(percent);
  }
  const minus = preview(page).getByRole('button', { name: 'Zoom out PDF', exact: true });
  await expect(minus).toBeDisabled();
  await expect(minus).toHaveAttribute('aria-disabled', 'true');
  await expect(minus).toHaveCSS('opacity', '0.44');
  await expect(minus).toHaveCSS('cursor', 'not-allowed');

  await dropdown.selectOption('enter-custom');
  await custom().fill('32.5');
  await custom().press('Enter');
  await expect(custom()).toBeFocused();
  await expect(custom()).toHaveAttribute('aria-invalid', 'true');
  await expect(preview(page).getByRole('alert')).toHaveText('Enter a valid number.');
  await custom().press('Escape');
  await expect(dropdown).toBeFocused();
  await expect(custom()).toHaveCount(0);
  await expect(percentOption(page)).toHaveText('25%');

  await page.setViewportSize({ width: 320, height: 780 });
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await dropdown.selectOption('width');
  await expect(percentOption(page)).toHaveText(/^\d+% · Fit width$/);
  const tools = preview(page).locator('.latex-preview-tools');
  expect(await tools.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await dropdown.selectOption('enter-custom');
  await expect(custom()).toBeFocused();
  const field = await custom().boundingBox();
  expect(field.x).toBeGreaterThanOrEqual(0);
  expect(field.x + field.width).toBeLessThanOrEqual(320);
  await tools.screenshot({ path: info.outputPath('compact-pdf-zoom.png') });
  await custom().fill('300');
  await custom().press('Enter');
  await expect(percentOption(page)).toHaveText('300%');
});

function dispatchKey(element, values) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...values });
  if (values.altGraph) Object.defineProperty(event, 'getModifierState', { value: (key) => key === 'AltGraph' });
  element.dispatchEvent(event);
  return event.defaultPrevented;
}

test('PDF focus owns zoom and physical page keys while source and controls keep their scopes', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 1632, height: 1100 });
  await compilePreview(page, baseURL, ['Calibration on page one.', 'A zoom landmark on page two.', 'The last printed page.']);
  const toolbar = preview(page);
  const stage = toolbar.locator('.latex-stage');
  const pageField = toolbar.getByRole('textbox', { name: 'PDF page number', exact: true });
  const dropdown = zoom(page);
  const percent = percentOption(page);

  await dropdown.selectOption('100');
  await stage.press('Control+=');
  await expect(percent).toHaveText('110%');
  await stage.press('Control+-');
  await expect(percent).toHaveText('100%');
  await stage.press('Control+0');
  await expect(dropdown).toHaveValue('width');
  await expect(stage).toBeFocused();
  await expect(stage).toHaveAttribute('aria-keyshortcuts', 'Control+= Control+- Control+0 PageUp PageDown Home End Space');
  for (const [label, keys] of [['Next page', 'PageDown'], ['Zoom in PDF', 'Ctrl+=']]) {
    await toolbar.getByRole('button', { name: label, exact: true }).hover();
    const hint = page.getByRole('tooltip').filter({ hasText: label });
    await expect(hint).toContainText('When the PDF preview has focus');
    await expect(hint.locator('kbd')).toHaveText(keys);
  }

  await dropdown.selectOption('enter-custom');
  const manual = toolbar.getByRole('textbox', { name: 'Zoom percentage', exact: true });
  expect(await manual.evaluate(dispatchKey, { key: '0', ctrlKey: true })).toBe(false);
  await manual.fill('25');
  await manual.press('Enter');
  await expect(percent).toHaveText('25%');
  const scrollLimit = () => stage.evaluate((element) => element.scrollHeight - element.clientHeight);
  await expect.poll(scrollLimit).toBeLessThan(264);
  const maximumScroll = await scrollLimit();
  const positions = [];
  for (const [key, physical] of [['Home', '1'], ['PageDown', '2'], ['PageDown', '3'], ['PageDown', '3'],
    ['PageUp', '2'], ['End', '3'], ['Home', '1']]) {
    await stage.press(key);
    await expect(stage).toBeFocused();
    await expect(pageField).toHaveValue(physical);
    await expect(activePaper(page)).toHaveAttribute('data-page', physical);
    positions.push({ key, physical, scrollTop: await stage.evaluate((element) => element.scrollTop) });
  }
  expect(positions[1].scrollTop).toBe(positions[2].scrollTop);

  for (const flags of [{ isComposing: true }, { keyCode: 229 }, { altGraph: true }]) {
    expect(await stage.evaluate(dispatchKey, { key: '=', ctrlKey: true, ...flags })).toBe(false);
  }
  await pageField.focus();
  expect(await pageField.evaluate(dispatchKey, { key: 'End' })).toBe(false);
  await dropdown.focus();
  expect(await dropdown.evaluate(dispatchKey, { key: '=', ctrlKey: true })).toBe(false);
  await toolbar.getByRole('button', { name: 'Find in PDF', exact: true }).click();
  const search = page.getByRole('textbox', { name: 'PDF search text', exact: true });
  await expect(search).toBeFocused();
  expect(await search.evaluate(dispatchKey, { key: 'PageDown' })).toBe(false);
  await search.press('Escape');
  await expect(activePaper(page)).toHaveAttribute('data-page', '1');
  await expect(percent).toHaveText('25%');

  const source = page.getByRole('region', { name: 'Source editor', exact: true });
  await source.locator('.cm-content').press('Control+=');
  await expect(source.getByRole('combobox', { name: 'Source zoom', exact: true })).toHaveValue('110');
  await expect(percent).toHaveText('25%');
  await stage.press('Control+Shift+Slash');
  const help = page.getByRole('dialog', { name: 'Keyboard shortcuts', exact: true });
  await help.getByRole('searchbox').fill('Ctrl+=');
  await expect(help.getByRole('listitem').filter({ hasText: 'Zoom in PDF' })).toContainText('When the PDF preview has focus');
  await expect(help.getByRole('listitem').filter({ hasText: 'Zoom in source' })).toContainText('When source has focus');

  await writeFile(info.outputPath('pdf-keyboard-positions.json'), JSON.stringify({ maximumScroll, positions }, null, 2) + '\n');
});

test('holds Space to drag the focused PDF in both axes and restores ordinary selection on release', async ({ page, baseURL }) => {
  await compilePreview(page, baseURL, ['Hand drag begins on this printed line.', 'A second page below the first.']);
  const toolbar = preview(page);
  const stage = toolbar.locator('.latex-stage');
  const dropdown = zoom(page);
  const offsets = () => stage.evaluate(element => [element.scrollLeft, element.scrollTop]);
  await dropdown.selectOption('200');
  await expect(activePaper(page)).toHaveAttribute('data-rendered', 'true');
  await stage.evaluate(element => element.scrollTo(0, 0));
  await expect.poll(offsets).toEqual([0, 0]);
  const box = await stage.boundingBox();
  const x = box.x + box.width * .7;
  const y = box.y + box.height * .6;
  await stage.focus();
  await page.keyboard.down('Space');
  await expect(stage).toHaveAttribute('data-hand-pan', 'ready');
  expect(await offsets()).toEqual([0, 0]);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(stage).toHaveAttribute('data-hand-pan', 'dragging');
  await page.mouse.move(x - 72, y - 104, { steps: 4 });
  await expect.poll(offsets).toEqual([72, 104]);
  await page.keyboard.up('Space');
  await expect(stage).not.toHaveAttribute('data-hand-pan');
  await page.mouse.move(x - 108, y - 160);
  await page.mouse.up();
  expect(await offsets()).toEqual([72, 104]);
  await page.mouse.wheel(0, 130);
  await expect.poll(async () => (await offsets())[1]).toBeGreaterThan(104);

  await dropdown.selectOption('width');
  await stage.press('Home');
  const printed = activePaper(page).locator('.textLayer span').filter({ hasText: 'Hand drag begins on this printed line.' }).first();
  await expect(printed).toBeVisible();
  const text = await printed.boundingBox();
  await page.mouse.move(text.x + 1, text.y + text.height / 2);
  await page.mouse.down();
  await page.mouse.move(text.x + text.width - 1, text.y + text.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toContain('drag begins on this printed');

  const pageField = toolbar.getByRole('textbox', { name: 'PDF page number', exact: true });
  await pageField.focus();
  await page.keyboard.down('Space');
  await expect(stage).not.toHaveAttribute('data-hand-pan');
  await page.keyboard.up('Space');
  const editor = page.locator('.cm-content');
  await editor.press('Control+End');
  await editor.press('Space');
  expect(await editor.evaluate(element => element.lastElementChild.textContent)).toBe('\\end{document} ');
  await expect(stage).not.toHaveAttribute('data-hand-pan');
});

test('keeps both high-contrast PDF scrollbars inside the preview, including a short window', async ({ playwright, browserName, baseURL }, info) => {
  test.skip(browserName !== 'chromium', 'Measures Chromium’s native CSS scrollbar geometry.');
  const browser = await playwright.chromium.launch({ ...info.project.use.launchOptions, ignoreDefaultArgs: ['--hide-scrollbars'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    await compilePreview(page, baseURL, ['The first printed page.', 'The second printed page.']);
    await zoom(page).selectOption('300');
    const stage = preview(page).locator('.latex-stage');
    await expect(activePaper(page)).toHaveAttribute('data-rendered', 'true');
    const measurements = {};
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme });
      const dimensions = await stage.evaluate((element) => {
        const { bottom } = element.getBoundingClientRect();
        const { bottom: paneBottom } = element.closest('.latex-preview').getBoundingClientRect();
        const color = (pseudo) => getComputedStyle(element, pseudo).backgroundColor;
        return { verticalThickness: element.offsetWidth - element.clientWidth, horizontalThickness: element.offsetHeight - element.clientHeight,
          horizontalOverflow: element.scrollWidth - element.clientWidth, verticalOverflow: element.scrollHeight - element.clientHeight,
          trackBottom: bottom, paneBottom, thumb: color('::-webkit-scrollbar-thumb'), track: color('::-webkit-scrollbar-track') };
      });
      expect(dimensions.verticalThickness).toBe(10);
      expect(dimensions.horizontalThickness).toBe(10);
      expect(dimensions.horizontalOverflow).toBeGreaterThan(0);
      expect(dimensions.verticalOverflow).toBeGreaterThan(dimensions.horizontalThickness);
      expect(dimensions.trackBottom).toBeLessThan(dimensions.paneBottom);
      const luminance = (rgb) => rgb.match(/\d+/gu).slice(0, 3).map(Number).map(channel => {
        const value = channel / 255;
        return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
      }).reduce((result, value, index) => result + value * [.2126, .7152, .0722][index], 0);
      const thumb = luminance(dimensions.thumb);
      const track = luminance(dimensions.track);
      const contrast = (Math.max(thumb, track) + .05) / (Math.min(thumb, track) + .05);
      measurements[colorScheme] = { ...dimensions, contrast };
      expect(contrast).toBeGreaterThanOrEqual(3);
    }
    const box = await stage.boundingBox();
    const horizontalOffset = () => stage.evaluate(element => element.scrollLeft);
    await page.mouse.click(box.x + box.width * .7, box.y + box.height - 5);
    await expect.poll(horizontalOffset).toBeGreaterThan(0);
    await stage.evaluate((element) => element.scrollTo(0, 0));
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down('Shift');
    await page.mouse.wheel(0, 160);
    await page.keyboard.up('Shift');
    await expect.poll(horizontalOffset).toBeGreaterThan(0);
    expect(await stage.evaluate(element => element.scrollTop)).toBe(0);

    await page.setViewportSize({ width: 1440, height: 580 });
    const short = await stage.boundingBox();
    await stage.evaluate(element => { element.scrollTop = element.scrollHeight; });
    const outerPosition = () => stage.evaluate(element => [element.closest('.latex-preview').scrollTop, document.scrollingElement.scrollTop]);
    const beforeWheel = await outerPosition();
    await page.mouse.move(short.x + short.width / 2, short.y + short.height / 2);
    await page.mouse.wheel(0, 600);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const afterWheel = await outerPosition();
    expect(afterWheel).toEqual(beforeWheel);
    expect(await stage.evaluate(element => getComputedStyle(element).overscrollBehaviorY)).toBe('contain');
    await expect(preview(page).locator('.latex-preview-footer')).toBeInViewport();
    await expect(zoom(page)).toBeInViewport();
    await stage.screenshot({ path: info.outputPath('preview-scrollbars.png') });
    await writeFile(info.outputPath('preview-scrollbars.json'), JSON.stringify({ ...measurements, beforeWheel, afterWheel }, null, 2) + '\n');
  } finally {
    await browser.close();
  }
});

test('restores each project’s PDF reading view after a switch, reload and shorter compile', async ({ page, baseURL }, info) => {
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    window.pdfReadingWrites = 0;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === 'strata.latex.view.v2') window.pdfReadingWrites++;
      return setItem.call(this, key, value);
    };
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, baseURL);
  const manuscript = (...leaves) => [
    '\\documentclass[letterpaper]{article}', '\\begin{document}', leaves.join('\n\\newpage\n'), '\\end{document}',
  ].join('\n');
  const projectList = () => page.getByRole('dialog', { name: 'LaTeX projects', exact: true });
  const openList = () => page.getByRole('button', { name: 'Open project list', exact: true }).click();
  const source = page.locator('.latex-source .cm-content');
  const stage = preview(page).locator('.latex-stage');
  const pageField = preview(page).getByRole('textbox', { name: 'PDF page number', exact: true });
  const viewFor = (id) => page.evaluate((key) => JSON.parse(localStorage.getItem('strata.latex.view.v2'))?.pdfZoomByProject?.[key], id);
  const activeId = () => page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
  const pageOffsets = () => activePaper(page).evaluate((paper) => {
    const sheet = paper.getBoundingClientRect();
    const viewport = paper.closest('.latex-stage').getBoundingClientRect();
    return { x: viewport.left - sheet.left, y: viewport.top - sheet.top };
  });
  const compile = () => page.getByRole('button', { name: 'Compile', exact: true }).click();
  const content = (marker) => expect(activePaper(page).locator('.textLayer')).toContainText(marker, { timeout: 65_000 });
  const pageNumber = async (number) => {
    await pageField.fill(String(number));
    await pageField.press('Enter');
    await expect(activePaper(page)).toHaveAttribute('data-page', String(number));
  };
  const importPaper = async (title, sourceText) => {
    await openList();
    await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
      name: title + '.tex', mimeType: 'text/plain', buffer: Buffer.from(sourceText),
    });
    await expect(page.locator('.latex-project-title')).toContainText(title);
    await compile();
  };
  const verifyA = async (marker, expected) => {
    await content(marker);
    await expect(zoom(page)).toHaveValue('150');
    await expect(activePaper(page)).toHaveAttribute('data-page', '2');
    await expect.poll(async () => {
      const actual = await pageOffsets();
      return Math.max(Math.abs(actual.x - expected.x), Math.abs(actual.y - expected.y));
    }).toBeLessThanOrEqual(5);
  };

  const first = ['Atlas first page.', 'Atlas reading mark.', 'Atlas last page.'];
  await importPaper('Reading A', manuscript(...first));
  await content(first[0]);
  const projectA = await activeId();
  await zoom(page).selectOption('150');
  await pageNumber(2);
  await content(first[1]);
  await stage.evaluate((element) => element.scrollBy(127, 188));
  await expect.poll(() => viewFor(projectA)).toMatchObject({ mode: 'percent', percent: 150, page: 2 });
  // The page jump can already have persisted page 2 before the following
  // scroll event. Wait for the debounced write of both offsets as well.
  await expect.poll(async () => (await viewFor(projectA)).offsetY).toBeGreaterThan(0.1);
  await expect.poll(async () => (await viewFor(projectA)).offsetX).toBeGreaterThan(0);
  const position = await pageOffsets();
  const equivalentWrites = await stage.evaluate((element) => {
    const before = window.pdfReadingWrites;
    for (let repeat = 0; repeat < 3; repeat++) {
      element.dispatchEvent(new Event('scroll'));
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
    }
    return window.pdfReadingWrites - before;
  });
  expect(equivalentWrites).toBe(0);

  const changed = 'Atlas new printed marker.';
  await source.fill(manuscript(first[0], changed, first[2]));
  await compile();
  await verifyA(changed, position);

  const second = ['Survey first page.', 'Survey last page.'];
  await importPaper('Reading B', manuscript(...second));
  await content(second[0]);
  const projectB = await activeId();
  expect(projectB).not.toBe(projectA);
  await expect(zoom(page)).toHaveValue('width');
  await zoom(page).selectOption('page');
  await pageNumber(2);
  await expect.poll(() => viewFor(projectB)).toMatchObject({ mode: 'page', page: 2 });

  await openList();
  await projectList().getByRole('button', { name: 'Reading A', exact: true }).click();
  await expect(page.locator('.latex-project-title')).toContainText('Reading A');
  await compile();
  await verifyA(changed, position);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('.latex-project-title')).toContainText('Reading A');
  await compile();
  await verifyA(changed, position);
  const afterReload = await pageOffsets();
  const restored = await viewFor(projectA);
  await page.screenshot({ path: info.outputPath('restored-reading-position.jpg'), type: 'jpeg' });

  await pageNumber(3);
  await content(first[2]);
  const shortened = 'Atlas shortened last page.';
  await source.fill(manuscript(first[0], shortened));
  await compile();
  await content(shortened);
  await expect(activePaper(page)).toHaveAttribute('data-page', '2');
  const clampedReading = { mode: 'percent', percent: 150, page: 2, offsetY: 0 };
  await expect.poll(() => viewFor(projectA)).toMatchObject(clampedReading);
  const shortenedView = await viewFor(projectA);

  const revisedSecond = 'Atlas revised retained page.';
  const newAppendix = 'Atlas new appendix.';
  await source.fill(manuscript(first[0], revisedSecond, newAppendix));
  await compile();
  await expect(preview(page).locator('.latex-page-controls')).toContainText('/ 3', { timeout: 65_000 });
  await expect(activePaper(page)).toHaveAttribute('data-page', '2');
  await content(revisedSecond);
  await expect.poll(() => viewFor(projectA)).toMatchObject(clampedReading);
  const expandedView = await viewFor(projectA);

  await openList();
  const other = projectList().locator('.latex-project-row').filter({ hasText: 'Reading B' }).locator('..');
  await other.getByRole('button', { name: 'Delete', exact: true }).click();
  await projectList().getByRole('button', { name: 'Delete project', exact: true }).click();
  await expect(other).toHaveCount(0);
  await expect.poll(() => viewFor(projectB)).toBeUndefined();
  await writeFile(info.outputPath('project-pdf-reading.json'), JSON.stringify({
    beforeSwitch: position, afterReload, restored, equivalentWrites, shortened: shortenedView, expanded: expandedView, deletedDraftView: null,
  }, null, 2) + '\n');
});

test('restores the compiled page after undo clears an unrelated example PDF', async ({ page, baseURL }) => {
  await open(page, baseURL);
  const numbers = preview(page).locator('.latex-page-controls');
  await expect(numbers).toContainText('/ 1');
  const editor = page.locator('.cm-content');
  await editor.fill([
    '\\documentclass{article}', '\\begin{document}', '\\begin{tabular}{l}',
    '\\toprule', 'Probe \\\\', '\\end{tabular}', '\\newpage',
    'The repaired manuscript still opens here.', '\\end{document}',
  ].join('\n'));
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  const review = page.getByRole('button', { name: 'Review package fix', exact: true });
  await expect(review).toBeVisible({ timeout: 70_000 });
  await expect(numbers).toContainText('/ –');
  await expect(activePaper(page)).toHaveCount(0);
  await review.click();
  const repair = page.getByRole('dialog', { name: 'Try a package fix', exact: true });
  await repair.getByRole('button', { name: 'Preview fix', exact: true }).click();
  const apply = repair.getByRole('button', { name: 'Apply repair', exact: true });
  await expect(apply).toBeEnabled({ timeout: 70_000 });
  await apply.click();
  await expect(numbers).toContainText('/ 2');
  const number = preview(page).getByRole('textbox', { name: 'PDF page number', exact: true });
  await number.fill('2');
  await number.press('Enter');
  await expect(activePaper(page).locator('.textLayer')).toContainText('The repaired manuscript still opens here.');

  await page.getByRole('button', { name: 'Undo PDF edit', exact: true }).click();
  await expect(numbers).toContainText('/ –');
  await expect(activePaper(page)).toHaveCount(0);
  await editor.press('Control+y');
  await expect(numbers).toContainText('/ 2');
  await expect(activePaper(page)).toHaveAttribute('data-page', '2');
  await expect(activePaper(page).locator('.textLayer')).toContainText('The repaired manuscript still opens here.');
});

test('reopens the native PDF reading position just before the indicated page', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, baseURL);
  const pages = ['Boundary manuscript first sheet', 'Boundary manuscript second sheet', 'Boundary manuscript final sheet'];
  const manuscript = [
    '\\documentclass[letterpaper]{article}', '\\begin{document}',
    pages.join('\n\\newpage\n'), '\\end{document}',
  ].join('\n');
  await page.getByRole('button', { name: 'Open project list', exact: true }).click();
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: 'Reading boundary.tex', mimeType: 'text/plain', buffer: Buffer.from(manuscript),
  });
  await expect(page.locator('.latex-project-title')).toContainText('Reading boundary');
  const compile = () => page.getByRole('button', { name: 'Compile', exact: true }).click();
  const stage = preview(page).locator('.latex-stage');
  const number = preview(page).getByRole('textbox', { name: 'PDF page number', exact: true });
  const visibleText = (index) => expect(activePaper(page).locator('.textLayer')).toContainText(pages[index], { timeout: 65_000 });
  const scrollTop = () => stage.evaluate(element => element.scrollTop);
  const project = await page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
  const reading = () => page.evaluate(id =>
    JSON.parse(localStorage.getItem('strata.latex.view.v2'))?.pdfZoomByProject?.[id], project);
  const jump = async (target) => {
    await number.fill(String(target));
    await number.press('Enter');
    await expect(number).toHaveValue(String(target));
    await expect(activePaper(page)).toHaveAttribute('data-page', String(target));
    await expect.poll(reading).toMatchObject({ mode: 'width', page: target, offsetY: 0 });
  };

  await compile();
  await visibleText(0);
  await zoom(page).selectOption('width');
  await jump(2);
  const nextPageTop = await scrollTop();
  expect(nextPageTop).toBeGreaterThan(100);
  await jump(1);
  await expect.poll(scrollTop).toBe(0);

  // The indicator looks ahead by up to 65px. Leave the viewport edge on the first sheet.
  const wheelTarget = Math.round(nextPageTop) - 44;
  await stage.hover();
  await page.mouse.wheel(0, wheelTarget);
  await expect.poll(async () => Math.abs(await scrollTop() - wheelTarget)).toBeLessThanOrEqual(2);
  await expect(number).toHaveValue('2');
  await visibleText(1);
  await expect.poll(async () => {
    const saved = await reading();
    return Boolean(saved && (saved.page !== 1 || saved.offsetY > 0));
  }).toBe(true);
  const savedAtBoundary = await reading();
  const position = await scrollTop();

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('.latex-project-title')).toContainText('Reading boundary');
  await compile();
  await expect(activePaper(page)).toHaveAttribute('data-rendered', 'true', { timeout: 65_000 });
  await expect.poll(async () => Math.abs(await scrollTop() - position)).toBeLessThanOrEqual(4);
  await expect(number).toHaveValue('2');
  await visibleText(1);
  expect(savedAtBoundary).toMatchObject({ mode: 'width', page: 1 });
  expect(savedAtBoundary.offsetY).toBeGreaterThan(0.8);
  expect(savedAtBoundary.offsetY).toBeLessThan(1);

  // The physical last page remains the saved target when an ordinary wheel reaches the end.
  const limit = await stage.evaluate(element => element.scrollHeight - element.clientHeight);
  await stage.hover();
  await page.mouse.wheel(0, limit - position + 100);
  await expect.poll(async () => Math.abs(await scrollTop() - limit)).toBeLessThanOrEqual(2);
  await expect(number).toHaveValue('3');
  await visibleText(2);
  await expect.poll(reading).toMatchObject({ mode: 'width', page: 3 });
});

test('remembers an explicit preview page when every sheet fits the viewport', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, baseURL);
  const manuscript = [
    '\\documentclass{article}',
    '\\setlength{\\textwidth}{140pt}\\setlength{\\textheight}{85pt}',
    '\\setlength{\\oddsidemargin}{-54pt}\\setlength{\\topmargin}{-54pt}',
    '\\setlength{\\headheight}{0pt}\\setlength{\\headsep}{0pt}\\pagestyle{empty}',
    '\\begin{document}',
    '\\pdfpagewidth=180pt\\relax\\pdfpageheight=120pt\\relax',
    'Compact first sheet.\\newpage',
    'Compact second sheet.\\newpage',
    'Compact third sheet.',
    '\\end{document}',
  ].join('\n');
  await page.getByRole('button', { name: 'Open project list', exact: true }).click();
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: 'Compact reading.tex', mimeType: 'text/plain', buffer: Buffer.from(manuscript),
  });
  await expect(page.locator('.latex-project-title')).toContainText('Compact reading');

  const compile = () => page.getByRole('button', { name: 'Compile', exact: true }).click();
  const number = preview(page).getByRole('textbox', { name: 'PDF page number', exact: true });
  const project = await page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
  const reading = () => page.evaluate(id =>
    JSON.parse(localStorage.getItem('strata.latex.view.v2'))?.pdfZoomByProject?.[id], project);
  const scroll = () => preview(page).locator('.latex-stage').evaluate(element => ({
    top: element.scrollTop, range: element.scrollHeight - element.clientHeight,
  }));
  const visibleSecondSheet = () =>
    expect(activePaper(page).locator('.textLayer')).toContainText('Compact second sheet.', { timeout: 65_000 });

  await compile();
  await expect(preview(page).locator('.latex-page-controls')).toContainText('/ 3', { timeout: 65_000 });
  await expect(activePaper(page).locator('.textLayer')).toContainText('Compact first sheet.', { timeout: 65_000 });
  await zoom(page).selectOption('enter-custom');
  const custom = preview(page).getByRole('textbox', { name: 'Zoom percentage', exact: true });
  await custom.fill('25');
  await custom.press('Enter');
  await expect(percentOption(page)).toHaveText('25%');
  await expect.poll(scroll).toEqual({ top: 0, range: 0 });
  await expect(number).toHaveValue('2');
  await visibleSecondSheet();
  await expect.poll(reading).toMatchObject({ percent: 25, page: 1, offsetY: 0 });

  // Submitting the indicated page is an explicit choice even if the viewport cannot move.
  await number.press('Enter');
  await expect.poll(reading).toMatchObject({ percent: 25, page: 2, offsetY: 0 });
  expect(await scroll()).toEqual({ top: 0, range: 0 });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('.latex-project-title')).toContainText('Compact reading');
  await compile();
  await visibleSecondSheet();
  await expect(percentOption(page)).toHaveText('25%');
  await expect(number).toHaveValue('2');
  await expect.poll(scroll).toEqual({ top: 0, range: 0 });
});


test('restores horizontal PDF reading after the compact preview fits the sheet', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, baseURL);
  await page.getByRole('button', { name: 'Open project list', exact: true }).click();
  const marker = 'The same paper position in both layouts.';
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: 'Horizontal reading.tex', mimeType: 'text/plain', buffer: Buffer.from([
      '\\documentclass[letterpaper]{article}', '\\begin{document}',
      '\\pdfpagewidth=612bp\\relax\\pdfpageheight=792bp\\relax',
      'The first printed page.', '\\newpage', marker, '\\end{document}',
    ].join('\n')),
  });
  await expect(page.locator('.latex-project-title')).toContainText('Horizontal reading');
  const compile = () => page.getByRole('button', { name: 'Compile', exact: true }).click();
  const stage = preview(page).locator('.latex-stage');
  const pageField = preview(page).getByRole('textbox', { name: 'PDF page number', exact: true });
  const sample = () => stage.evaluate(element => {
    const maximum = element.scrollWidth - element.clientWidth;
    const project = localStorage.getItem('strata.latex.last.v1');
    const stored = JSON.parse(localStorage.getItem('strata.latex.view.v2'))?.pdfZoomByProject?.[project];
    return { maximum, left: element.scrollLeft, fraction: maximum ? element.scrollLeft / maximum : 0, stored };
  });
  const narrow = async () => {
    await page.setViewportSize({ width: 891, height: 900 });
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect.poll(async () => (await sample()).maximum).toBe(0);
  };
  const settled = async () => {
    await expect(activePaper(page).locator('.textLayer')).toContainText(marker, { timeout: 65_000 });
    await expect(zoom(page)).toHaveValue('100');
    await expect(activePaper(page)).toHaveAttribute('data-page', '2');
  };
  const restoreFraction = (fraction) => expect.poll(async () => {
    const position = await sample();
    return Math.abs(position.left - position.maximum * fraction);
  }).toBeLessThanOrEqual(1);
  const returnWide = async (fraction) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(async () => (await sample()).maximum).toBeGreaterThan(100);
    await restoreFraction(fraction);
    await settled();
    return sample();
  };

  await compile();
  await expect(preview(page).locator('.latex-page-controls')).toContainText('/ 2', { timeout: 65_000 });
  await zoom(page).selectOption('100');
  await pageField.fill('2');
  await pageField.press('Enter');
  await settled();
  await expect.poll(async () => (await sample()).maximum).toBeGreaterThan(100);
  await stage.evaluate(element => { element.scrollLeft = 0.57 * (element.scrollWidth - element.clientWidth); });
  await expect.poll(async () => (await sample()).stored?.offsetX).toBeCloseTo(0.57, 1);
  const before = await sample();
  const widthBefore = (await preview(page).boundingBox()).width;
  await resizePreview(page, 810);
  await expect.poll(async () => {
    const { maximum } = await sample();
    return maximum > 0 && maximum < before.left;
  }).toBe(true);
  await restoreFraction(before.stored.offsetX);
  const afterClamp = await sample();
  await resizePreview(page, widthBefore);
  await restoreFraction(before.stored.offsetX);
  await narrow();
  await settled();
  const afterResize = await returnWide(before.stored.offsetX);

  await stage.evaluate(element => { element.scrollLeft = 0.34 * (element.scrollWidth - element.clientWidth); });
  await expect.poll(async () => (await sample()).stored?.offsetX).toBeCloseTo(0.34, 1);
  const updated = (await sample()).stored.offsetX;
  await page.setViewportSize({ width: 760, height: 900 });
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect.poll(async () => (await sample()).maximum).toBeGreaterThan(0);
  await restoreFraction(updated);
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  await expect(stage).toBeHidden();
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await restoreFraction(updated);
  const afterHidden = await sample();

  await narrow();
  await settled();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('.latex-project-title')).toContainText('Horizontal reading');
  await compile();
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await settled();
  await expect.poll(async () => (await sample()).maximum).toBe(0);
  const afterCompactReload = await sample();
  const afterReload = await returnWide(updated);
  await writeFile(info.outputPath('horizontal-reading.json'), JSON.stringify({ before, afterClamp, afterResize,
    afterHidden, afterCompactReload, afterReload }, null, 2) + '\n');
});

test('restores horizontal PDF reading on the RTL inline axis', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWithExample(page, new URL('latex/?lang=ar', baseURL).href);
  const source = page.locator('.latex-source .cm-content');
  const stage = page.locator('.latex-stage');
  const selector = page.locator('.latex-preview-zoom select');
  const marker = 'A reading landmark in the RTL workbench.';
  await source.fill(['\\documentclass[letterpaper]{article}', '\\begin{document}',
    '\\pdfpagewidth=612bp\\relax\\pdfpageheight=792bp\\relax', marker, '\\end{document}',
  ].join('\n'));
  await page.locator('.latex-run-action button[data-editor-tour-anchor=compile]').click();
  await expect(stage.locator('.latex-paper[data-active=true] .textLayer')).toContainText(marker, { timeout: 65_000 });
  await expect(stage).toHaveCSS('direction', 'rtl');
  await selector.selectOption('100');
  const geometry = () => stage.evaluate(element => ({ maximum: element.scrollWidth - element.clientWidth, left: element.scrollLeft }));
  await expect.poll(async () => (await geometry()).maximum).toBeGreaterThan(100);
  await stage.evaluate(element => { element.scrollLeft = -0.42 * (element.scrollWidth - element.clientWidth); });
  await expect.poll(async () => (await geometry()).left).toBeLessThan(-40);
  await page.setViewportSize({ width: 891, height: 900 });
  await page.locator('button[data-editor-tour-tab=pdf]').click();
  await expect.poll(async () => (await geometry()).maximum).toBe(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(async () => {
    const { maximum, left } = await geometry();
    return maximum > 100 && Math.abs(left + 0.42 * maximum) <= 1;
  }).toBe(true);
  await expect(selector).toHaveValue('100');
});
