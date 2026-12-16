import { expect, test } from '@playwright/test';
import { selectPrintedClaim } from '../fixtures/evidence/worksheet-preview.mjs';
import { openWithExample, pdfToolbarAction } from './start-project.mjs';

test.use({ serviceWorkers: 'block' });

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const hint = (page) => page.getByRole('tooltip');
const source = (page) => page.locator('.latex-source .cm-content');
const preview = (page) => page.locator('.latex-stage');

test.beforeEach(async ({ context, baseURL }) => {
  const origin = new URL(baseURL).origin;
  await context.route(/^https?:\/\//, (route) => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
});

async function startClock(page) {
  await page.clock.install({ time: new Date('2026-12-07T02:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-07T02:00:02Z'));
}

async function center(trigger) {
  await expect(trigger).toBeInViewport();
  const box = await trigger.boundingBox();
  expect(box).toBeTruthy();
  return [box.x + box.width / 2, box.y + box.height / 2];
}

async function expectHint(page, control, label, keys = []) {
  await expect(control).toHaveAttribute('data-action-tooltip-trigger');
  await expect(control).toHaveAttribute('data-action-tooltip-active');
  const tooltip = hint(page);
  await expect(tooltip).toHaveCount(1);
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText(label);
  await expect(tooltip.locator('kbd')).toHaveText(keys);
  const description = await control.getAttribute('aria-describedby');
  expect(description?.split(/\s+/u)).toContain(await tooltip.getAttribute('id'));
  return tooltip;
}

test('shows each action tooltip at 500 ms and retires it immediately on pointer leave', async ({ page, baseURL }, info) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const compile = button(page, 'Compile');
  const help = button(page, 'Help');
  const tools = button(page, 'Find LaTeX tools');
  const compilePoint = await center(compile);
  const helpPoint = await center(help);
  const toolsPoint = await center(tools);
  await expect(compile).not.toHaveAttribute('title', /.+/u);
  await expect(help).not.toHaveAttribute('title', /.+/u);
  await startClock(page);
  try {
    await page.mouse.move(...compilePoint);
    await page.clock.runFor(499);
    expect(await hint(page).count()).toBe(0);
    await page.clock.runFor(1);
    await expectHint(page, compile, 'Compile', ['Ctrl+Enter', 'Ctrl+S']);
    await page.screenshot({ path: info.outputPath('compile-hover.png') });
    await page.mouse.move(1, 1);
    await expect(hint(page)).toHaveCount(0);

    await page.mouse.move(...compilePoint);
    await page.clock.runFor(350);
    await page.mouse.move(...helpPoint);
    await page.clock.runFor(150);
    expect(await hint(page).count()).toBe(0);
    await page.clock.runFor(349);
    expect(await hint(page).count()).toBe(0);
    await page.clock.runFor(1);
    await expectHint(page, help, 'Help');

    await page.mouse.move(...toolsPoint);
    await expect(hint(page)).toHaveCount(0);
    await page.clock.runFor(500);
    await expectHint(page, tools, 'Find LaTeX tools', ['Alt+/', 'Ctrl+K']);
  } finally { await page.clock.resume(); }
});

test('keyboard focus shows the hint and Escape gives the original dialog and menu the next key', async ({ page, baseURL }, info) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const help = button(page, 'Help');
  const dialog = page.getByRole('dialog', { name: 'Help', exact: true });
  await help.click();
  const search = dialog.getByRole('combobox', { name: 'Search tools', exact: true });
  await expect(search).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  const close = button(dialog, 'Close dialog');
  await expect(close).toBeFocused();
  expect(await close.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
  await expectHint(page, close, 'Close dialog');
  await page.screenshot({ path: info.outputPath('native-dialog-keyboard-hint.png') });

  await page.keyboard.press('Escape');
  await expect(hint(page)).toHaveCount(0);
  await expect(close).toBeFocused();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(help).toBeFocused();

  const menu = page.locator('details.latex-file-actions');
  const summary = menu.locator('summary');
  await summary.press('Enter');
  await expect(menu).toHaveAttribute('open', '');
  await page.keyboard.press('Tab');
  await expect(hint(page).filter({ hasText: 'File actions' })).toHaveCount(0);
  await page.keyboard.press('Shift+Tab');
  await expect(summary).toBeFocused();
  await expectHint(page, summary, 'File actions');
  await page.keyboard.press('Escape');
  await expect(hint(page)).toHaveCount(0);
  await expect(menu).toHaveAttribute('open', '');
  await expect(summary).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).not.toHaveAttribute('open');
  await expect(summary).toBeFocused();
});

async function holdNativeCompileReply(page) {
  await page.addInitScript(() => {
    const native = window.Worker;
    const probe = { hold: false, heldBytes: 0 };
    window.h3Compile = probe;
    window.Worker = class extends native {
      constructor(url, options) {
        super(url, options);
        if (!/\/strata-compiler-v\d+\.js$/u.test(new URL(url, location.href).pathname)) return;
        this.addEventListener('message', (event) => {
          if (!probe.hold || !event.isTrusted || event.data?.type !== 'compile-response') return;
          probe.heldBytes = event.data?.pdfData?.byteLength ?? 0;
          event.stopImmediatePropagation();
        }, { capture: true });
      }
    };
  });
}

async function writePlainArticle(page, marker) {
  await source(page).press('Control+a');
  await page.keyboard.insertText('\\documentclass{article}\n\\begin{document}\n' + marker + '\n\\end{document}\n');
  await expect(source(page)).toContainText(marker);
}

test('keeps compile and Stop distinct and preserves scoped PDF selection and zoom keys', async ({ page, baseURL }, info) => {
  await holdNativeCompileReply(page);
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const printed = preview(page).locator('.latex-paper .textLayer');
  const claim = 'NativeHintPublished';
  await writePlainArticle(page, claim + '.');
  await source(page).press('Control+s');
  const published = printed.locator('span').filter({ hasText: claim + '.' });
  await expect(published).toHaveText(claim + '.', { timeout: 65_000 });
  await expect(button(page, 'Compile')).toBeEnabled();

  const evidence = page.getByRole('complementary', { name: 'Evidence review', exact: true });
  await preview(page).press('Alt+Shift+q');
  await expect(evidence).toBeHidden();
  await selectPrintedClaim(page, published, claim);
  const ask = await pdfToolbarAction(page, 'Ask about this selection');
  await ask.hover();
  const evidenceHint = await expectHint(page, ask, 'Ask about this selection', ['Alt+Shift+Q']);
  await expect(evidenceHint).toContainText('With PDF text selected');
  expect(await page.evaluate(() => getSelection().toString().trim())).toBe(claim);
  await page.screenshot({ path: info.outputPath('pdf-text-selection-hint.png') });
  await preview(page).press('Alt+Shift+q');
  await expect(evidence.getByRole('textbox', { name: 'What would you like to check?', exact: true })).toBeFocused();
  await button(evidence, 'Read selection').click();
  const mapped = evidence.getByRole('region', { name: 'Mapped TeX source', exact: true });
  await expect(mapped).toContainText('main.tex');
  await expect(mapped).toContainText(claim);
  await button(evidence, 'Close evidence review').click();
  await expect(evidence).toBeHidden();

  const sourceZoom = page.getByRole('combobox', { name: 'Source zoom', exact: true });
  const pdfZoom = page.getByRole('combobox', { name: 'PDF zoom', exact: true });
  await sourceZoom.hover();
  const sourceHint = await expectHint(page, sourceZoom, 'Source zoom', ['Ctrl+=']);
  await expect(sourceHint).toContainText('When source has focus');
  const pdfBefore = await pdfZoom.inputValue();
  await source(page).press('Control+=');
  await expect(sourceZoom).toHaveValue('110');
  await expect(pdfZoom).toHaveValue(pdfBefore);

  const pdfUp = button(page, 'Zoom in PDF');
  await pdfUp.hover();
  const pdfHint = await expectHint(page, pdfUp, 'Zoom in PDF', ['Ctrl+=']);
  await expect(pdfHint).toContainText('When the PDF preview has focus');
  await preview(page).press('Control+=');
  await expect(pdfZoom).not.toHaveValue(pdfBefore);
  await expect(sourceZoom).toHaveValue('110');

  await page.evaluate(() => { window.h3Compile.hold = true; });
  await writePlainArticle(page, 'NativeHintStopped');
  await source(page).press('Control+Enter');
  const stop = button(page, 'Stop');
  await expect(stop).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.h3Compile.heldBytes), { timeout: 65_000 }).toBeGreaterThan(0);
  await stop.hover();
  await expectHint(page, stop, 'Stop');
  await page.screenshot({ path: info.outputPath('native-stop-hint.png') });
  await stop.click();
  await expect(stop).toBeHidden();
  await expect(published).toBeVisible();
  await expect(printed.filter({ hasText: 'NativeHintStopped' })).toHaveCount(0);
});

test('shows hints for the native language menu, compact status and disabled first-page control', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 520, height: 590 });
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const launcher = page.locator('.latex-workbench-help');
  await launcher.press('Enter');
  const help = page.getByRole('dialog', { name: 'Help', exact: true });
  const languages = help.locator('.latex-help-language');
  const summary = languages.locator('summary');
  await summary.press('Enter');
  await expect(languages).toHaveAttribute('open', '');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(summary).toBeFocused();
  await expect(summary).not.toHaveAttribute('title', /.+/u);
  await expectHint(page, summary, 'Choose language');
  await page.keyboard.press('Escape');
  await expect(hint(page)).toHaveCount(0);
  await expect(languages).toHaveAttribute('open', '');
  await page.keyboard.press('Escape');
  await expect(languages).not.toHaveAttribute('open');
  await expect(summary).toBeFocused();
  await button(help, 'Close dialog').click();
  await expect(launcher).toBeFocused();

  const engine = page.locator('[data-status-item="engine"]');
  await expect(engine.locator('.latex-status-compact-label')).toBeVisible();
  await expect(engine.locator('.latex-status-full-label')).toBeHidden();
  await engine.hover();
  await expectHint(page, engine, 'Compiler settings');
  await page.screenshot({ path: info.outputPath('compact-status-hint.png') });
  await engine.click();
  const settings = page.getByRole('dialog', { name: 'Compiler settings', exact: true });
  await expect(settings).toBeVisible();
  await button(settings, 'Done').click();
  await expect(engine).toBeFocused();

  await button(page.locator('.latex-mobile-tabs'), 'Preview').click();
  const number = page.getByRole('textbox', { name: 'PDF page number', exact: true });
  const previous = button(page, 'Previous page');
  await expect(number).toHaveValue('1');
  await expect(previous).toBeDisabled();
  const previousPoint = await center(previous);
  await page.mouse.move(...previousPoint);
  const pageHint = await expectHint(page, previous, 'Previous page', ['PageUp']);
  await expect(pageHint).toContainText('When the PDF preview has focus');
  await page.mouse.click(...previousPoint);
  await expect(number).toHaveValue('1');
  await expect(previous).toBeDisabled();
});

test('keeps the localized Mac chords and the RTL tooltip inside a 320px viewport', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'macOS' } });
  });
  await openWithExample(page, new URL('latex/?lang=ar', baseURL).href);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const compile = button(page, 'تجميع');
  await compile.hover();
  const tooltip = await expectHint(page, compile, 'تجميع', ['⌘+Enter', '⌘+S']);
  const geometry = await tooltip.evaluate((element) => {
    const { top, right, bottom, left } = element.getBoundingClientRect();
    return { top, right, bottom, left, width: innerWidth, height: innerHeight,
      direction: getComputedStyle(element).direction,
      chordDirections: [...element.querySelectorAll('kbd')].map((key) => getComputedStyle(key).direction) };
  });
  expect(geometry).toMatchObject({ width: 320, direction: 'rtl', chordDirections: ['ltr', 'ltr'] });
  expect(geometry.left).toBeGreaterThanOrEqual(0);
  expect(geometry.right).toBeLessThanOrEqual(geometry.width);
  expect(geometry.top).toBeGreaterThanOrEqual(0);
  expect(geometry.bottom).toBeLessThanOrEqual(geometry.height);
  await page.screenshot({ path: info.outputPath('arabic-mac-tooltip-320.png') });
});

test.describe('coarse touch input', () => {
  test.use({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true });

  test('taps an existing PDF zoom action without a sticky hint', async ({ page, baseURL }) => {
    await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
    await button(page.locator('.latex-mobile-tabs'), 'Preview').tap();
    const zoom = page.getByRole('combobox', { name: 'PDF zoom', exact: true });
    await expect(zoom).toBeEnabled();
    const previous = await zoom.inputValue();
    const zoomIn = button(page, 'Zoom in PDF');
    await expect(zoomIn).toHaveAttribute('data-action-tooltip-trigger');
    const point = await center(zoomIn);
    await startClock(page);
    try {
      await page.touchscreen.tap(...point);
      await page.clock.runFor(600);
      await expect(zoom).not.toHaveValue(previous);
      await expect(hint(page)).toHaveCount(0);
    } finally { await page.clock.resume(); }
  });
});
