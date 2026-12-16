import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { sourceZoomLevels } from '../../src/latex/viewPreferences.js';
import { openWithExample, sourceToolbarAction } from './start-project.mjs';

test.use({ serviceWorkers: 'block' });

const open = (page, baseURL) => openWithExample(page, new URL('latex/?lang=en', baseURL).href);
const editor = (page) => page.locator('.cm-content');
const source = (page) => page.getByRole('region', { name: 'Source editor', exact: true });
const zoom = (pane) => pane.getByRole('combobox', { name: 'Source zoom', exact: true });
const editorSettings = (page) => page.getByRole('dialog', { name: 'Editor settings', exact: true });

function ctrlWheel(target, deltas, options = {}) {
  return target.evaluate((element, { deltas, options }) => deltas.map((deltaY) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY, ...options });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  }), { deltas, options });
}

function ctrlEqual(target, options = {}) {
  return target.evaluate((element, options) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true,
      ctrlKey: true, key: '=', code: 'Equal', ...options });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  }, options);
}

function pageZoom(page) {
  return page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    height: document.documentElement.clientHeight,
    scale: window.visualViewport.scale,
    devicePixelRatio: window.devicePixelRatio,
  }));
}

function offsetOf(line) {
  return line.evaluate((element) => element.getBoundingClientRect().top -
    element.closest('.cm-scroller').getBoundingClientRect().top);
}

test('keeps visible line 40 in place through three zoom steps and scales source overlays', async ({ page, baseURL }, info) => {
  await open(page, baseURL);
  const field = editor(page);
  const text = [
    '\\documentclass{article}', '\\begin{document}',
    ...Array.from({ length: 98 }, (_, row) => 'Source zoom landmark ' + (row + 3) + '.'),
    '\\WitnessUndefinedZoomCommand', '\\end{document}',
  ].join('\n');
  await field.press('Control+a');
  await page.keyboard.insertText(text);
  await field.press('Control+Home');
  for (let row = 1; row < 40; row++) await page.keyboard.press('ArrowDown');
  await expect(page.locator('.latex-editor-footer')).toContainText('Ln 40, Col 1');
  const line = field.locator('.cm-line').filter({ hasText: /^Source zoom landmark 40\.$/ });
  await line.evaluate((element) => {
    const scroller = element.closest('.cm-scroller');
    scroller.scrollTop += element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 172;
  });
  await expect.poll(() => offsetOf(line)).toBeCloseTo(172, 0);
  const initialOffset = await offsetOf(line);
  const larger = source(page).getByRole('button', { name: 'Zoom in source', exact: true });
  const positions = [];
  async function checkPosition(percent, action) {
    const lineHeight = await field.evaluate((element) => Number.parseFloat(getComputedStyle(element).lineHeight));
    await expect.poll(async () => Math.abs(await offsetOf(line) - initialOffset)).toBeLessThanOrEqual(lineHeight);
    positions.push({ percent, action, offset: await offsetOf(line), lineHeight });
  }
  for (const percent of [110, 125, 150]) {
    await larger.click();
    await expect(larger).toBeFocused();
    await expect(zoom(source(page))).toHaveValue(String(percent));
    await checkPosition(percent, 'increase');
  }
  await expect(field).toHaveCSS('font-size', '22.5px');
  const gutter = page.locator('.latex-source .cm-lineNumbers');
  await expect.poll(() => gutter.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))).toBeCloseTo(18.9);
  await expect(page.locator('.latex-editor-footer')).toContainText('Ln 40, Col 1');

  await (await sourceToolbarAction(page, 'edit', 'Editor settings')).click();
  const settings = page.getByRole('dialog', { name: 'Editor settings', exact: true });
  await zoom(settings).selectOption('200');
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(field).toHaveCSS('font-size', '30px');
  await checkPosition(200, 'settings');
  await zoom(source(page)).selectOption('150');
  await expect(field).toHaveCSS('font-size', '22.5px');
  await checkPosition(150, 'header menu');
  await writeFile(info.outputPath('caret-position.json'), JSON.stringify({ initialOffset, positions }, null, 2) + '\n');
  await source(page).screenshot({ path: info.outputPath('source-zoom-desktop.png') });

  await field.press('Control+End');
  await page.keyboard.insertText('\n% \\sec');
  await field.press('Control+Space');
  const completion = page.locator('.latex-source .cm-tooltip-autocomplete');
  await expect(completion).toBeVisible();
  await expect(completion).toHaveCSS('font-size', '22.5px');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  const issues = page.getByRole('region', { name: 'Compile diagnostics', exact: true });
  const error = issues.locator('.latex-issue.error').filter({ hasText: 'Undefined control sequence' }).first();
  await expect(error).toBeVisible({ timeout: 65_000 });
  await expect(error).toHaveCSS('font-size', '19.5px');
  await zoom(source(page)).selectOption('reset');
  await expect(error).toHaveCSS('font-size', '13px');
  await expect(field).toHaveCSS('font-size', '15px');
});

test('keeps a near-bottom caret visible when rapid zoom grows the diagnostics', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 1040, height: 680 });
  await open(page, baseURL);
  const field = editor(page);
  await field.press('Control+a');
  await page.keyboard.insertText([
    '\\documentclass{article}', '\\begin{document}',
    ...Array.from({ length: 90 }, (_, row) => 'L' + (row + 3)),
    '\\WitnessUndefinedZoomCommand', '\\end{document}',
  ].join('\n'));
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Compile diagnostics', exact: true })
    .getByText('Undefined control sequence', { exact: false }).first()).toBeVisible({ timeout: 65_000 });

  await field.press('Control+Home');
  for (let row = 1; row < 40; row++) await page.keyboard.press('ArrowDown');
  const line = field.locator('.cm-line').filter({ hasText: /^L40$/ });
  const cursor = page.locator('.latex-source .cm-cursor-primary');
  await expect(page.locator('.latex-editor-footer')).toContainText('Ln 40, Col 1');
  await line.evaluate((element) => {
    const scroller = element.closest('.cm-scroller');
    const top = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTop += top - (scroller.clientHeight - 10);
  });
  const measure = () => field.evaluate(element => {
    const scroller = element.closest('.cm-scroller');
    const caret = scroller.querySelector('.cm-cursor-primary');
    const viewport = scroller.getBoundingClientRect();
    const cursor = caret?.getBoundingClientRect();
    return cursor ? {
      top: cursor.top - viewport.top,
      bottom: cursor.bottom - viewport.top,
      height: scroller.clientHeight,
      outerHeight: scroller.offsetHeight,
      lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
    } : null;
  });
  await expect(cursor).toBeAttached();
  await expect.poll(async () => {
    const position = await measure();
    return position && position.height - position.top;
  }).toBeLessThan(17);
  const before = await measure();
  expect(before.top).toBeLessThan(before.height);
  const steps = Array(7).fill(-120);
  expect(await ctrlWheel(line, steps)).toEqual(steps.map(() => true));
  await expect(zoom(source(page))).toHaveValue('300');
  await expect(field).toHaveCSS('font-size', '45px');
  await expect.poll(async () => {
    const position = await measure();
    return position ? position.bottom - position.height : Number.POSITIVE_INFINITY;
  }).toBeLessThanOrEqual(3);
  const after = await measure();
  const bottomOffset = Math.max(0, after.height - after.lineHeight);
  expect(Math.min(before.top, after.outerHeight) - bottomOffset).toBeGreaterThan(15);
  expect(after.top).toBeGreaterThanOrEqual(0);
  expect(Math.abs(after.top - bottomOffset)).toBeLessThan(9);
  await expect(page.locator('.latex-editor-footer')).toContainText('Ln 40, Col 1');
  await writeFile(info.outputPath('near-bottom-caret.json'), JSON.stringify({ before, after }, null, 2) + '\n');
});

test('preserves legacy pixels and shares the header zoom with settings and compact layouts', async ({ page, baseURL }, info) => {
  await page.addInitScript(() => {
    const key = 'strata.latex.view.v1';
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ fontSize: 14, wrap: false }));
  });
  await open(page, baseURL);
  const header = zoom(source(page));
  await expect(header).toHaveValue('legacy');
  await expect(header.locator('option:checked')).toHaveText('93.3%');
  await expect(editor(page)).toHaveCSS('font-size', '14px');
  await expect(editor(page)).not.toHaveClass(/cm-lineWrapping/);

  await (await sourceToolbarAction(page, 'edit', 'Editor settings')).click();
  const settings = page.getByRole('dialog', { name: 'Editor settings', exact: true });
  const select = zoom(settings);
  await expect(select).toHaveValue('legacy');
  expect(await select.locator('option').evaluateAll((options) => options.map(({ value }) => value)))
    .toEqual(['legacy', ...sourceZoomLevels.map(String), 'reset']);
  await select.selectOption('300');
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(header).toHaveValue('300');
  await expect(editor(page)).toHaveCSS('font-size', '45px');
  await expect(source(page).getByRole('button', { name: 'Zoom in source', exact: true })).toHaveAttribute('aria-disabled', 'true');
  await source(page).getByRole('button', { name: 'Zoom out source', exact: true }).click();
  await expect(header).toHaveValue('250');
  await expect(editor(page)).toHaveCSS('font-size', '37.5px');
  await header.selectOption('reset');
  await expect(header).toHaveValue('100');
  await expect(editor(page)).toHaveCSS('font-size', '15px');
  await page.reload();
  await expect(header).toHaveValue('100');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('strata.latex.view.v1'))))
    .toMatchObject({ fontSize: 14, editorZoom: 100, wrap: false });

  await page.setViewportSize({ width: 320, height: 760 });
  await expect(header).toBeVisible();
  await expect(source(page).getByRole('button', { name: 'Zoom in source', exact: true })).toBeHidden();
  const title = source(page).locator('.latex-pane-title');
  expect(await title.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await title.screenshot({ path: info.outputPath('source-zoom-compact.png') });
  await header.selectOption('80');
  await expect(editor(page)).toHaveCSS('font-size', '12px');
});

test('keyboard source zoom steps and resets without owning other controls or active composition', async ({ page, baseURL }) => {
  await open(page, baseURL);
  const field = editor(page);
  const header = zoom(source(page));
  const documentSize = await pageZoom(page);

  await field.press('Control+=');
  await expect(header).toHaveValue('110');
  await expect(field).toHaveCSS('font-size', '16.5px');
  await field.press('Control+=');
  await expect(header).toHaveValue('125');
  await field.press('Control+-');
  await expect(header).toHaveValue('110');
  await field.press('Control+0');
  await expect(header).toHaveValue('100');
  await expect(field).toBeFocused();
  expect(await pageZoom(page)).toEqual(documentSize);

  await header.focus();
  expect(await ctrlEqual(header)).toBe(false);
  await (await sourceToolbarAction(page, 'edit', 'Find or replace')).click();
  const search = source(page).locator('.cm-panel [main-field]');
  await expect(search).toBeFocused();
  expect(await ctrlEqual(search)).toBe(false);
  expect(await ctrlWheel(search, [-100])).toEqual([false]);
  await search.press('Escape');

  await field.focus();
  expect(await ctrlEqual(field, { isComposing: true })).toBe(false);
  expect(await ctrlEqual(field, { keyCode: 229 })).toBe(false);
  const duringComposition = await field.evaluate((element) => {
    const target = element.editContext ?? element;
    target.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    const key = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, key: '=' });
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -100 });
    element.dispatchEvent(key);
    element.dispatchEvent(wheel);
    target.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    return [key.defaultPrevented, wheel.defaultPrevented];
  });
  expect(duringComposition).toEqual([false, false]);
  await expect(header).toHaveValue('100');

  await field.press('Control+Shift+Slash');
  const help = page.getByRole('dialog', { name: 'Keyboard shortcuts', exact: true });
  const viewBindings = help.locator('section').filter({ has: page.getByRole('heading', { name: 'View and zoom', exact: true }) });
  await expect(viewBindings).toBeVisible();
  for (const [label, chord] of [['Zoom in source', 'Ctrl+='], ['Zoom out source', 'Ctrl+-'], ['Reset to 100%', 'Ctrl+0']]) {
    const row = viewBindings.getByRole('listitem').filter({ hasText: label });
    await expect(row.getByText('When source has focus', { exact: true })).toBeVisible();
    await expect(row.locator('kbd')).toHaveText(chord);
  }
  await help.getByRole('searchbox').fill('Ctrl+=');
  const matches = help.getByRole('listitem');
  await expect(matches).toHaveCount(2);
  const sourceMatch = matches.filter({ hasText: 'Zoom in source' });
  await expect(sourceMatch).toContainText('When source has focus');
  await expect(sourceMatch.locator('kbd')).toHaveText('Ctrl+=');
});

test('Ctrl+wheel accumulates zoom only over the source and hands back native scrolling when disabled', async ({ page, baseURL }, info) => {
  await open(page, baseURL);
  const field = editor(page);
  const header = zoom(source(page));
  const line = field.locator('.cm-line').first();
  const documentSize = await pageZoom(page);

  await header.focus();
  const first = await ctrlWheel(line, [-100]);
  expect(first).toEqual([true]);
  await expect(header).toHaveValue('110');
  expect(await pageZoom(page)).toEqual(documentSize);

  const burst = await ctrlWheel(line, [-25, -35, -40, -800]);
  expect(burst).toEqual([true, true, true, true]);
  await expect(header).toHaveValue('150');
  const lineWheel = await ctrlWheel(line, [1, 1, 1], { deltaMode: 1 });
  expect(lineWheel).toEqual([true, true, true]);
  await expect(header).toHaveValue('125');

  await line.hover();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect(header).toHaveValue('150');
  await expect(field).toHaveCSS('font-size', '22.5px');
  expect(await pageZoom(page)).toEqual(documentSize);

  const ordinary = await ctrlWheel(line, [100], { ctrlKey: false });
  const toolbar = await ctrlWheel(header, [-100]);
  expect(ordinary).toEqual([false]);
  expect(toolbar).toEqual([false]);
  await expect(header).toHaveValue('150');

  await (await sourceToolbarAction(page, 'edit', 'Editor settings')).click();
  const settings = editorSettings(page);
  const wheelSetting = (dialog) => dialog.getByRole('checkbox', { name: 'Zoom source with Ctrl+wheel', exact: true });
  await expect(wheelSetting(settings)).toBeChecked();
  await wheelSetting(settings).uncheck();
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await page.reload();
  await expect(header).toHaveValue('150');
  const disabled = await ctrlWheel(line, [-100]);
  expect(disabled).toEqual([false]);
  await expect(header).toHaveValue('150');
  await field.press('Control+0');
  await expect(header).toHaveValue('100');

  await (await sourceToolbarAction(page, 'edit', 'Editor settings')).click();
  await expect(wheelSetting(settings)).not.toBeChecked();
  await wheelSetting(settings).check();
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  const reenabled = await ctrlWheel(line, [-100]);
  expect(reenabled).toEqual([true]);
  await expect(header).toHaveValue('110');
  await writeFile(info.outputPath('wheel-zoom.json'), JSON.stringify({
    documentSize, finalDocumentSize: await pageZoom(page), first, burst, lineWheel, ordinary, toolbar, disabled, reenabled,
  }, null, 2) + '\n');
});
