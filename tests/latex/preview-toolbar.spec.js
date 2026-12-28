import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { openWithExample } from './start-project.mjs';

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });

const toolbar = (page) => page.locator('.latex-preview-tools');
const more = (page) => toolbar(page).locator('.latex-preview-more > summary');
const previewTitle = (page) => page.locator('.latex-preview > .latex-pane-title');

async function checkDesktopRow(page) {
  await expect(toolbar(page)).toHaveClass(/latex-preview-tools-desktop/u);
  await expect(previewTitle(page)).toBeHidden();
  await expect(toolbar(page).locator('.latex-preview-actions > .latex-preview-edit')).toBeVisible();
  await expect.poll(() => toolbar(page).evaluate((row) => {
    const selectors = '.latex-page-controls > button, .latex-page-controls input, .latex-preview-zoom > button, '
      + '.latex-preview-zoom > select, .latex-preview-actions > button, .latex-preview-more > summary';
    const controls = [...row.querySelectorAll(selectors)].map((item) => item.getBoundingClientRect());
    const bounds = row.getBoundingClientRect();
    controls.sort((a, b) => a.left - b.left);
    const fits = controls.every((rect) => rect.width > 0 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1);
    const center = controls[0].top + controls[0].height / 2;
    return {
      count: controls.length,
      fits,
      oneLine: controls.every((rect) => Math.abs(rect.top + rect.height / 2 - center) <= 1),
      separated: controls.every((rect, index) => index === 0 || rect.left - controls[index - 1].right >= 3.5),
    };
  })).toEqual({ count: 11, fits: true, oneLine: true, separated: true });
}

async function checkZoomCaption(page, fullMode) {
  const zoom = toolbar(page).locator('.latex-preview-zoom');
  const field = zoom.locator('select');
  const caption = zoom.locator('.latex-preview-zoom-caption');
  await expect(caption).toBeVisible();
  await expect.poll(() => zoom.evaluate(node => {
    const field = node.querySelector('select');
    const line = node.querySelector('.latex-preview-zoom-caption > span');
    const box = line.getBoundingClientRect();
    const [value, mode] = [...line.children].map(part => part.getBoundingClientRect());
    const fits = part => part.left >= box.left - 1 && part.right <= box.right + 1 &&
      part.top >= box.top - 1 && part.bottom <= box.bottom + 1;
    return field.title === field.selectedOptions[0].textContent && line.textContent === field.title &&
      fits(value) && (fits(mode) ? 'full' : mode.top >= box.bottom - 1 && 'number');
  })).toMatch(fullMode ? /^full$/u : /^(full|number)$/u);
  await expect(field).toHaveValue('width');
}

for (const language of ['en', 'zh', 'de', 'ar']) {
  test(`keeps desktop PDF controls in one row in ${language}`, async ({ page, baseURL }, info) => {
    await openWithExample(page, new URL(`latex/?lang=${language}`, baseURL).href);
    await expect(page.locator('.latex-paper[data-rendered=true]').first()).toBeVisible();
    for (const [width, height] of [[1440, 900], [1280, 800], [1024, 768]]) {
      await page.setViewportSize({ width, height });
      await checkDesktopRow(page);
    }
    await checkZoomCaption(page, language !== 'de');
    await toolbar(page).screenshot({ path: info.outputPath('pdf-toolbar-1024.png') });
    await more(page).press('Enter');
    const menu = toolbar(page).locator('.latex-preview-more > .latex-menu-pop');
    await expect(menu).toBeVisible();
    await menu.locator('button:enabled').first().focus();
    await page.keyboard.press('Escape');
    if (await menu.isVisible()) await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(more(page)).toBeFocused();

    if (language === 'en' || language === 'ar') {
      // An unusually narrow preview must still show the complete percentage.
      const pane = page.locator('.latex-preview');
      await pane.evaluate(element => { element.style.maxInlineSize = '285px'; });
      await expect.poll(async () => Math.round((await pane.boundingBox()).width)).toBe(285);
      await checkDesktopRow(page);
      await checkZoomCaption(page, false);
      const zoom = toolbar(page).locator('.latex-preview-zoom select');
      await zoom.selectOption('page');
      await expect(zoom).toHaveValue('page');
      await zoom.selectOption('width');
      await checkZoomCaption(page, false);
    }
  });
}

test('switches the PDF heading with the toolbar at the 900-pixel breakpoint', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  await page.setViewportSize({ width: 901, height: 900 });
  await expect(more(page)).toBeVisible();
  await expect(previewTitle(page)).toBeHidden();

  await page.setViewportSize({ width: 900, height: 900 });
  await page.getByRole('navigation', { name: 'Workbench panels' }).getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(toolbar(page)).toBeVisible();
  await expect(more(page)).toHaveCount(0);
  await expect(previewTitle(page)).toBeVisible();
  await expect(previewTitle(page).getByRole('button', { name: 'Compiler settings', exact: true })).toBeVisible();

  await page.setViewportSize({ width: 901, height: 900 });
  await expect(more(page)).toBeVisible();
  await expect(previewTitle(page)).toBeHidden();

  await page.emulateMedia({ media: 'print' });
  const preview = page.getByRole('region', { name: 'PDF preview', exact: true, includeHidden: true });
  await expect.poll(() => preview.evaluate(pane => {
    const title = pane.querySelector(':scope > .latex-pane-title');
    const desktop = pane.querySelector('.latex-preview-tools').classList.contains('latex-preview-tools-desktop');
    return (getComputedStyle(title).display === 'none') === desktop;
  })).toBe(true);
  await page.emulateMedia({ media: 'screen' });
  await expect(more(page)).toBeVisible();
  await expect(previewTitle(page)).toBeHidden();
});

test.describe('wide touch preview', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 900 } });

  test('keeps the PDF heading and compiler settings available on a wide touch screen', async ({ page, baseURL }) => {
    await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
    await expect.poll(() => page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    await expect(toolbar(page)).toBeVisible();
    await expect(more(page)).toHaveCount(0);
    await expect(previewTitle(page)).toBeVisible();
    await previewTitle(page).getByRole('button', { name: 'Compiler settings', exact: true }).tap();
    await expect(page.getByRole('dialog', { name: 'Compiler settings', exact: true })).toBeVisible();
  });
});

test('restores text selection after a source resize and a canceled project resize', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const body = page.locator('body');
  for (const [name, cancel] of [['Resize source and PDF', false], ['Resize project rail', true]]) {
    const handle = page.getByRole('separator', { name, exact: true });
    await expect(handle).toBeVisible();
    await expect(body).not.toHaveCSS('user-select', 'none');
    const size = await handle.getAttribute('aria-valuenow');
    const { x, y, width, height } = await handle.boundingBox();
    const start = { x: x + width / 2, y: y + height / 4 };
    if (cancel) {
      await handle.evaluate(element => {
        element.addEventListener('pointerdown', event => {
          element.dataset.testPointer = String(event.pointerId);
        }, { once: true });
      });
    }
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await expect(body).toHaveCSS('user-select', 'none');
    await page.mouse.move(start.x + 32, start.y);
    await expect(handle).not.toHaveAttribute('aria-valuenow', size);
    if (cancel) {
      const pointerId = Number(await handle.getAttribute('data-test-pointer'));
      await handle.dispatchEvent('pointercancel', { pointerId });
      await expect(handle).toHaveAttribute('aria-valuenow', size);
      await expect(body).not.toHaveCSS('user-select', 'none');
    }
    await page.mouse.up();
    await expect(body).not.toHaveCSS('user-select', 'none');
  }

  await expect(page.locator('.latex-workbench')).not.toHaveAttribute('data-pane-dragging');
  const printedTitle = page.locator('.latex-paper[data-active=true][data-rendered=true] .textLayer span:not(.markedContent)')
    .filter({ hasText: /^FellowEra Quick Start$/u });
  await expect(printedTitle).toBeInViewport();
  const { x, y, width, height } = await printedTitle.boundingBox();
  const midpoint = y + height / 2;
  await page.mouse.move(x + 1, midpoint);
  await page.mouse.down();
  await page.mouse.move(x + width - 1, midpoint, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toContain('Quick');
});

test('opens compiler settings and diagnostics when the source pane is collapsed', async ({ page, baseURL }) => {
  await page.addInitScript(() => localStorage.setItem('strata.latex.editor-tour.v1', 'complete'));
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: 'preview-settings.tex', mimeType: 'text/plain',
    buffer: Buffer.from([
      '\\documentclass{article}', '\\begin{document}',
      'See Section~\\ref{preview-only-target}.', '\\end{document}',
    ].join('\n')),
  });
  const source = page.getByRole('region', { name: 'Source editor', exact: true });
  const preview = page.getByRole('region', { name: 'PDF preview', exact: true });
  await expect(source.locator('.cm-content')).toContainText('preview-only-target');
  await page.getByRole('separator', { name: 'Resize source and PDF', exact: true }).press('Enter');
  await expect(page.locator('.latex-shell')).toHaveAttribute('data-source-collapsed', 'true');
  await expect(source).toBeHidden();
  await expect(preview).toBeVisible();
  await checkDesktopRow(page);

  await more(page).press('Enter');
  const compilerSettings = preview.getByRole('button', { name: 'Compiler settings', exact: true });
  await compilerSettings.press('Enter');
  const settings = page.getByRole('dialog', { name: 'Compiler settings', exact: true });
  await expect(settings.getByRole('combobox', { name: 'Engine', exact: true })).toHaveValue('pdflatex');
  await expect(toolbar(page).locator('.latex-preview-more')).not.toHaveAttribute('open', '');
  await settings.getByRole('button', { name: 'Close dialog', exact: true }).press('Enter');
  await expect(settings).toBeHidden();
  await expect(more(page)).toBeFocused();

  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  const diagnosticsLink = preview.getByRole('button', { name: 'View diagnostics', exact: true });
  await expect(diagnosticsLink).toBeVisible({ timeout: 85_000 });
  await diagnosticsLink.click();
  const diagnostics = source.getByRole('region', { name: 'Compile diagnostics', exact: true });
  await expect(diagnostics).toBeVisible();
  await expect(diagnostics).toContainText('preview-only-target');
  await expect(diagnostics.locator('header strong')).toBeFocused();
});

test('publishes selectable PDF text after measuring the full page', async ({ page, baseURL }) => {
  const first = 'PublicationEarlierMarker';
  const last = 'PublicationLaterMarker';
  await page.addInitScript(({ first, last }) => {
    const original = CanvasRenderingContext2D.prototype.measureText;
    window.previewTextMeasurements = [];
    CanvasRenderingContext2D.prototype.measureText = function (text) {
      if (String(text).includes(last)) {
        const mounted = [...document.querySelectorAll('.latex-preview .textLayer')];
        window.previewTextMeasurements.push(mounted.some(layer => layer.textContent.includes(first)));
      }
      return original.call(this, text);
    };
  }, { first, last });
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const source = page.locator('.cm-content');
  await source.press('ControlOrMeta+a');
  await page.keyboard.insertText([
    '\\documentclass{article}', '\\pdfminorversion=6', '\\pdfpageattr{/Rotate 90 /UserUnit 1.5}',
    '\\begin{document}', first, '', last, '\\end{document}',
  ].join('\n'));
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  const layer = page.locator('.latex-paper[data-active=true][data-rendered=true] .textLayer');
  await expect(layer).toContainText(last, { timeout: 85_000 });
  const measurements = await page.evaluate(() => window.previewTextMeasurements);
  expect(measurements.length).toBeGreaterThan(0);
  expect(measurements[0]).toBe(false);
  await expect(layer).toHaveAttribute('data-main-rotation', '90');
  await expect(layer).toHaveAttribute('lang', /^en(?:-|$)/u);
  const selection = await layer.evaluate((root, marker) => {
    const span = [...root.querySelectorAll('span')].find(node => node.textContent === marker);
    const range = document.createRange();
    range.selectNodeContents(span);
    const selected = window.getSelection();
    selected.removeAllRanges();
    selected.addRange(range);
    const { width, height } = range.getBoundingClientRect();
    return { text: selected.toString(), width, height };
  }, first);
  expect(selection.text).toBe(first);
  expect(selection.width).toBeGreaterThan(0);
  expect(selection.height).toBeGreaterThan(selection.width);
});

test('scales retained rotated PDF text through wheel zoom in an RTL workbench', async ({ page, baseURL }, info) => {
  const marker = 'RotatedWheelSelection';
  await openWithExample(page, new URL('latex/?lang=ar', baseURL).href);
  await page.locator('.cm-content').press('ControlOrMeta+a');
  await page.keyboard.insertText([
    '\\documentclass{article}', '\\pdfminorversion=6', '\\pdfpageattr{/Rotate 90 /UserUnit 1.5}',
    '\\begin{document}', '\\vspace*{2.8in}', '\\begin{center}' + marker + '\\end{center}', '\\end{document}',
  ].join('\n'));
  await page.getByRole('button', { name: 'تجميع', exact: true }).click();
  const layer = page.locator('.latex-paper[data-active=true][data-rendered=true] .textLayer');
  await expect(layer).toContainText(marker, { timeout: 85_000 });
  const first = await layer.evaluate((root, text) => {
    const span = [...root.querySelectorAll('span')].find(node => node.textContent === text);
    const node = span.firstChild;
    const paper = root.closest('.latex-paper');
    const stage = paper.closest('.latex-stage');
    const range = document.createRange();
    range.selectNodeContents(span);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const center = bounds => ({ x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 });
    function measure() {
      const bounds = range.getBoundingClientRect();
      const sheet = paper.getBoundingClientRect();
      const { x, y } = center(bounds);
      const hit = document.caretPositionFromPoint(x, y)?.offsetNode === node;
      const stageStyle = getComputedStyle(stage);
      const stack = stage.firstElementChild.getBoundingClientRect();
      const nativeWidth = Math.max(stage.clientWidth, stack.width + parseFloat(stageStyle.paddingLeft) + parseFloat(stageStyle.paddingRight));
      const canvas = paper.querySelector('.latex-page-raster canvas');
      const painted = canvas.getBoundingClientRect();
      const rx = canvas.width / painted.width;
      const ry = canvas.height / painted.height;
      const pixels = canvas.getContext('2d').getImageData(Math.floor((bounds.left - painted.left) * rx),
        Math.floor((bounds.top - painted.top) * ry), Math.ceil(bounds.width * rx), Math.ceil(bounds.height * ry)).data;
      const hasInk = pixels.some((channel, offset) => offset % 4 === 0 && channel < 96 && pixels[offset + 3] > 0);
      return {
        direction: stageStyle.direction, rotation: root.dataset.mainRotation, width: sheet.width, height: sheet.height,
        factor: Number(root.style.getPropertyValue('--total-scale-factor')), scale: root.style.scale,
        rendered: paper.dataset.rendered === 'true',
        fontSize: parseFloat(getComputedStyle(span).fontSize), selected: selection.toString(),
        sameNode: node.isConnected && selection.getRangeAt(0).startContainer === span && span.firstChild === node,
        hit, hasInk, extraScrollWidth: stage.scrollWidth - nativeWidth,
        rasterInsets: [painted.left - sheet.left, painted.top - sheet.top, sheet.right - painted.right, sheet.bottom - painted.bottom],
        position: [(bounds.left - sheet.left) / sheet.width, (bounds.top - sheet.top) / sheet.height,
          bounds.width / sheet.width, bounds.height / sheet.height],
      };
    }
    async function wheel(deltaY) {
      const { x, y } = center(range.getBoundingClientRect());
      const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: x, clientY: y, deltaY });
      document.elementFromPoint(x, y).dispatchEvent(event);
      let burst;
      for (let frame = 0; frame < 8; frame++) {
        await new Promise(requestAnimationFrame);
        burst = measure();
        if (burst.scale) break;
      }
      return { ...burst, prevented: event.defaultPrevented };
    }
    window.rotatedPdfZoom = { measure, wheel };
    return measure();
  }, marker);
  const expected = { direction: 'rtl', rotation: '90', selected: marker, sameNode: true, hit: true, hasInk: true };
  expect(first).toMatchObject({ ...expected, scale: '' });
  const checkPosition = (view) => {
    expect(view).toMatchObject(expected);
    view.rasterInsets.forEach(inset => expect(Math.abs(inset)).toBeLessThan(2.5));
    view.position.forEach((value, index) => {
      const extent = index % 2 ? view.height : view.width;
      expect(Math.abs(value - first.position[index]) * extent).toBeLessThan(2.5);
    });
    expect(view.extraScrollWidth).toBeLessThanOrEqual(1);
  };
  const samples = [];
  const writeSamples = () => writeFile(info.outputPath('rtl-rotated-wheel.json'), JSON.stringify({ first, samples }, null, 2) + '\n');
  let previous = first;
  for (const deltaY of [-85, 165]) {
    const burst = await page.evaluate(delta => window.rotatedPdfZoom.wheel(delta), deltaY);
    const sample = { burst };
    samples.push(sample);
    await writeSamples();
    expect(burst).toMatchObject({ prevented: true, factor: previous.factor, fontSize: previous.fontSize });
    expect(Number(burst.scale)).toBeCloseTo(burst.width / previous.width, 2);
    expect(Math.sign(burst.width - previous.width)).toBe(-Math.sign(deltaY));
    checkPosition(burst);
    const measure = () => page.evaluate(() => window.rotatedPdfZoom.measure());
    await expect.poll(measure).toMatchObject({ scale: '', rendered: true, sameNode: true });
    const settled = await measure();
    expect(settled.factor / previous.factor).toBeCloseTo(burst.width / previous.width, 2);
    expect(settled.fontSize / first.fontSize).toBeCloseTo(settled.factor / first.factor, 2);
    checkPosition(settled);
    sample.settled = settled;
    previous = settled;
  }
  await writeSamples();
});

test('draws compiled PDF pages in a worker with an identical fallback raster', async ({ browser, baseURL }) => {
  const rendererUrl = /\/pdf\.renderer[-.][^/?]+(?:\?.*)?$/u;
  const intercepted = new Set();
  const rasters = [];
  for (const mode of ['crashed', 'worker', 'blocked', 'silent']) {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
    try {
      if (mode === 'blocked' || mode === 'silent') await context.route(rendererUrl, route => {
        if (new URL(route.request().url()).searchParams.has('url')) return route.continue();
        intercepted.add(mode);
        return mode === 'blocked' ? route.abort('failed')
          : route.fulfill({ contentType: 'text/javascript', body: 'self.onmessage = () => {}' });
      });
      await context.addInitScript(({ mode, source }) => {
        const renderer = new RegExp(source, 'u');
        const NativeWorker = window.Worker;
        window.previewRendererFrames = 0;
        window.previewRendererCrashed = false;
        window.Worker = class extends NativeWorker {
          constructor(url, options) {
            super(url, options);
            this.previewRenderer = renderer.test(String(url));
            if (this.previewRenderer) this.addEventListener('message', ({ data }) => {
              if (data?.action === 'RenderFrame') window.previewRendererFrames++;
            });
          }
          postMessage(message, ...options) {
            if (mode === 'crashed' && this.previewRenderer && message.action === 'ExecuteOperatorList' && !window.previewRendererCrashed) {
              window.previewRendererCrashed = true;
              queueMicrotask(() => this.dispatchEvent(new ErrorEvent('error', {
                message: 'Test renderer crash during rasterization', cancelable: true,
              })));
              return;
            }
            return super.postMessage(message, ...options);
          }
        };
      }, { mode, source: rendererUrl.source });
      const page = await context.newPage();
      await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
      await page.locator('.cm-content').press('ControlOrMeta+a');
      await page.keyboard.insertText([
        '\\documentclass{article}', '\\begin{document}', 'Worker raster control.', '$x^2 + y^2 = 1$', '\\end{document}',
      ].join('\n'));
      await page.getByRole('button', { name: 'Compile', exact: true }).click();
      if (mode === 'crashed') await expect.poll(() => page.evaluate(() => window.previewRendererCrashed), { timeout: 85_000 }).toBe(true);
      const sheet = page.locator('.latex-paper[data-active=true][data-rendered=true]');
      const timeout = mode === 'crashed' ? 7000 : 85_000;
      await expect(sheet.locator('.textLayer')).toContainText('Worker raster control.', { timeout });
      const frames = await page.evaluate(() => window.previewRendererFrames);
      if (mode === 'worker') expect(frames).toBeGreaterThan(0);
      else expect(frames).toBe(0);
      rasters.push(await sheet.locator('canvas').evaluate(canvas => canvas.toDataURL()));
    } finally { await context.close(); }
  }
  expect(intercepted).toEqual(new Set(['blocked', 'silent']));
  expect(new Set(rasters).size).toBe(1);
});

test('keeps a compiled selection through More and the existing context action', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  await page.setViewportSize({ width: 1024, height: 768 });
  const source = page.locator('.cm-content');
  await source.press('ControlOrMeta+a');
  await page.keyboard.insertText([
    '\\documentclass{article}', '\\begin{document}', 'Measure the notebook.', '\\end{document}',
  ].join('\n'));
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  const paragraph = page.locator('.latex-paper .textLayer span').filter({ hasText: 'Measure the notebook.' }).first();
  await expect(paragraph).toBeVisible({ timeout: 85_000 });
  await checkDesktopRow(page);

  async function selectPrintedText() {
    await page.locator('.latex-stage').focus();
    return paragraph.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const rect = range.getBoundingClientRect();
      return { text: selection.toString(), x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
  }

  const chosen = await selectPrintedText();
  await more(page).click();
  const actions = toolbar(page).locator('.latex-preview-more > .latex-menu-pop');
  await expect(actions.getByRole('button').first()).toHaveAccessibleName('Format selected text');
  await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe(chosen.text);
  await actions.getByRole('button', { name: 'Format selected text', exact: true }).click();
  const format = page.getByRole('dialog', { name: 'Format selected text', exact: true });
  await expect(format).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(format).toBeHidden();

  await selectPrintedText();
  await more(page).click();
  await actions.getByRole('button', { name: 'Format selected text', exact: true }).focus();
  await page.locator('.latex-stage').focus();
  await expect(actions).toBeHidden();
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await more(page).click();
  await actions.getByRole('button', { name: 'Format selected text', exact: true }).click();
  await expect(format).toBeHidden();
  await expect(page.getByText('Select text in the PDF, then choose Format.', { exact: true })).toBeVisible();

  const point = await selectPrintedText();
  await page.mouse.click(point.x, point.y, { button: 'right' });
  const context = page.getByRole('menu', { name: 'Selection actions', exact: true });
  await expect(context.getByRole('menuitem', { name: 'Ask about this selection', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(context).toBeHidden();
});

test('formats a printed selection, edits it and opens insertion tools without moving the source caret first', async ({ page, baseURL }, info) => {
  test.setTimeout(160_000);
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const source = page.locator('.cm-content');
  await source.press('ControlOrMeta+a');
  await page.keyboard.insertText([
    '\\documentclass{article}', '\\begin{document}', 'Measure the notebook', '', 'A different paragraph.', '\\end{document}',
  ].join('\n'));
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  const tools = page.locator('.latex-pdf-selection-tools');
  const action = name => tools.getByRole('button', { name, exact: true });
  const printed = text => page.locator('.latex-paper[data-rendered=true] .textLayer span').filter({ hasText: text }).first();
  const sentence = printed('Measure the notebook');
  await expect(sentence).toBeVisible({ timeout: 85_000 });
  async function select(text) {
    const span = printed(text);
    await expect(span).toBeVisible({ timeout: 35_000 });
    const { x, y, width, height } = await span.boundingBox();
    await page.mouse.move(x + 1, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width - 1, y + height / 2, { steps: 10 });
    await page.mouse.up();
    expect(await page.evaluate(() => getSelection().toString().trim())).toBe(text);
    await expect(tools).toBeVisible();
    const box = await tools.boundingBox();
    const bounds = await page.locator('.latex-stage').boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(bounds.x);
    expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
    expect(box.y + box.height <= y || box.y >= y + height).toBe(true);
  }
  await select('Measure the notebook');
  await page.locator('.latex-preview').screenshot({ path: info.outputPath('selection-tools.png') });
  await action('Format selected text').click();
  const format = page.getByRole('dialog', { name: 'Format selected text' });
  await expect(format.getByLabel('Font family')).toBeVisible();
  await format.getByRole('button', { name: 'Cancel', exact: true }).click();
  for (const [button, title] of [['Insert image', 'Insert image'], ['Insert 2 × 2 table', 'Insert table'], ['Insert formula', 'Insert formula']]) {
    await select('Measure the notebook');
    await action('Insert content').click();
    await action(button).click();
    const dialog = page.getByRole('dialog', { name: title, exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
    await expect(dialog).toBeHidden();
  }
  await select('Measure the notebook');
  const initialText = await sentence.elementHandle();
  await action('Bold').click();
  await expect(source).toContainText('\\textbf{Measure the notebook}');
  await initialText.waitForElementState('hidden', { timeout: 35_000 });
  await select('Measure the notebook');
  await expect(action('Bold')).toHaveAttribute('aria-pressed', 'true');
  const small = (await sentence.boundingBox()).height;
  await tools.getByLabel('Font size (pt)').selectOption('16');
  await expect(source).toContainText('\\bfseries\\fontsize{16pt}{19.2pt}\\selectfont Measure the notebook');
  await expect.poll(async () => (await sentence.boundingBox())?.height ?? 0, { timeout: 35_000 }).toBeGreaterThan(small * 1.3);
  await select('Measure the notebook');
  await action('Edit text').click();
  await tools.getByRole('textbox').fill('Count 20% more');
  await action('Apply and recompile').click();
  await expect(source).toContainText('\\bfseries\\fontsize{16pt}{19.2pt}\\selectfont Count 20\\% more');
  await expect(printed('Count 20% more')).toBeVisible({ timeout: 35_000 });
  await select('Count 20% more');
  await page.keyboard.press('Escape');
  await expect(tools).toBeHidden();
  await source.press('ControlOrMeta+z');
  await expect(source).toContainText('\\bfseries\\fontsize{16pt}{19.2pt}\\selectfont Measure the notebook');
  await expect(source).not.toContainText('Count 20');
});

test('keeps a printed draft through navigation, composition and a changed source without replaying it', async ({ page, baseURL, browserName }, info) => {
  test.setTimeout(150_000);
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const source = page.locator('.cm-content');
  const buildStatus = page.locator('.latex-preview-footer [role=status]');
  const original = 'Measure the notebook';
  await source.press('ControlOrMeta+a');
  await page.keyboard.insertText([
    '\\documentclass{article}', '\\begin{document}', original, '\\newpage Second page.', '\\end{document}',
  ].join('\n'));
  const compile = page.getByRole('button', { name: 'Compile', exact: true });
  await compile.click();
  const printed = page.locator('.latex-paper[data-rendered=true] .textLayer span').filter({ hasText: original }).first();
  const stage = page.locator('.latex-stage');
  const tools = page.locator('.latex-pdf-selection-tools');
  const field = tools.getByRole('textbox');
  const apply = tools.getByRole('button', { name: 'Apply and recompile' });
  const draft = 'Count 20% more';
  async function edit() {
    // Undo can restore cached text while a new PDF is still compiling.
    await expect(buildStatus).toHaveText(/Compiled ·/, { timeout: 85_000 });
    await expect(page.getByRole('button', { name: 'Edit PDF text', exact: true })).toBeEnabled();
    await expect(printed).toBeVisible({ timeout: 85_000 });
    await stage.evaluate(el => { el.scrollTop = 0; });
    await expect(printed).toBeInViewport({ ratio: 1 });
    const { x, y, width, height } = await printed.boundingBox();
    await page.mouse.move(x + 1, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width - 1, y + height / 2, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => getSelection().toString().trim())).toBe(original);
    await expect(tools).toBeVisible();
    await tools.getByRole('button', { name: 'Edit text' }).click();
    await field.fill(draft);
  }
  await edit();
  await field.dispatchEvent('keydown', { key: 'Escape', isComposing: true, keyCode: 229 });
  await expect(field).toHaveValue(draft);
  if (browserName === 'chromium') {
    const session = await page.context().newCDPSession(page);
    await session.send('Input.imeSetComposition', { text: '候选', selectionStart: 2, selectionEnd: 2 });
    await page.keyboard.press('Enter');
    await expect(field).toHaveValue(draft + '候选');
    await expect(source).toContainText(original);
    await session.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await session.detach();
    await field.fill(draft);
  }
  await stage.evaluate(el => { el.scrollTop = 245; });
  await expect(tools.locator('q')).toHaveText(original);
  await page.setViewportSize({ width: 390, height: 850 });
  await expect(field).toHaveValue(draft);
  await expect(tools).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1180, height: 780 });
  await source.click();
  await expect(field).toHaveValue(draft);
  await expect(apply).toBeEnabled();
  await expect(tools).toBeInViewport({ ratio: 1 });
  const bounds = await stage.boundingBox();
  const box = await tools.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(bounds.x);
  expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
  await page.locator('.latex-preview').screenshot({ path: info.outputPath('printed-draft.png') });
  await field.press('Enter');
  await expect(source).toContainText('Count 20\\% more');
  await expect(tools).toBeHidden();
  await expect(page.locator('.latex-paper .textLayer').filter({ hasText: draft }).first()).toBeVisible({ timeout: 35_000 });
  await source.press('ControlOrMeta+z');
  await expect(source).toContainText(original);
  await compile.click();
  await edit();
  await source.press('ControlOrMeta+Home');
  await page.keyboard.insertText('% New source\n');
  // A new line above an unchanged paragraph can be remapped. A change
  // inside that paragraph must preserve the draft without replaying it.
  await expect(source).toContainText('% New source');
  await expect(buildStatus).toHaveText('Source changed');
  await expect(apply).toBeEnabled();
  await source.press('ArrowDown');
  await source.press('ArrowDown');
  await source.press('Home');
  await page.keyboard.insertText('Revised: ');
  await expect(source).toContainText('Revised: ' + original);
  await field.press('Enter');
  const refresh = page.locator('.latex-preview-stale[data-refresh-text]');
  await expect(refresh.getByRole('status')).toHaveText('The source changed. Recompile before selecting text.');
  await expect(field).toHaveValue(draft);
  await expect(source).toContainText('Revised: ' + original);
  await expect(source).not.toContainText('Count 20');
  await refresh.getByRole('button', { name: 'Compile', exact: true }).click();
  await expect(buildStatus).toHaveText(/Compiled ·/, { timeout: 35_000 });
  await expect(field).toHaveValue(draft);
  await expect(tools.getByRole('status')).toHaveText('Source changed');
  await expect(apply).toHaveCount(0);
  await field.press('Enter');
  await expect(tools.getByRole('button', { name: 'Copy', exact: true })).toBeVisible();
  await expect(field).toHaveValue(draft);
  await expect(source).toContainText('% New source');
  await expect(source).toContainText('Revised: ' + original);
  await expect(source).not.toContainText('Count 20');
  await page.locator('.latex-preview').screenshot({ path: info.outputPath('printed-source-changed.png') });
  await tools.getByRole('button', { name: 'Cancel edit' }).click();
  await expect(tools).toBeHidden();
});

test('keeps an identical PDF on screen but uses the new source position for a printed edit', async ({ page, baseURL }) => {
  test.setTimeout(150_000);
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const source = page.locator('.cm-content');
  const compile = page.getByRole('button', { name: 'Compile', exact: true });
  const text = 'Measure the river';
  const paper = page.locator('.latex-paper[data-rendered=true]').first();
  const row = paper.locator('.textLayer span').filter({ hasText: text }).first();
  const tools = page.locator('.latex-pdf-selection-tools');
  const note = '% This line moves the source without changing the output.';
  async function build(extra) {
    await source.press('ControlOrMeta+a');
    await page.keyboard.insertText([
      // Keep the PDF byte-identical even when the builds cross a clock tick.
      '\\documentclass{article}\\pdfinfoomitdate=1\\pdftrailerid{}', '\\begin{document}', ...extra, text, '', 'A separate paragraph.', '\\end{document}',
    ].join('\n'));
    await compile.click();
    const stop = page.getByRole('button', { name: 'Stop', exact: true });
    await expect(stop).toBeVisible({ timeout: 10_000 });
    await expect(stop).toHaveCount(0, { timeout: 75_000 });
    await expect(row).toBeVisible({ timeout: 10_000 });
  }
  await build([]);
  const sheet = await paper.locator('.latex-page-raster canvas').elementHandle();
  await build([note, '']);
  expect(await sheet.evaluate(node => node.isConnected)).toBe(true);
  const { x, y, width, height } = await row.boundingBox();
  await page.mouse.move(x + 1, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width - 1, y + height / 2, { steps: 10 });
  await page.mouse.up();
  expect(await page.evaluate(() => getSelection().toString().trim())).toBe(text);
  await expect(tools).toBeVisible();
  await tools.getByRole('button', { name: 'Edit text', exact: true }).click();
  await tools.getByRole('textbox').fill('Measure the delta');
  await tools.getByRole('button', { name: 'Apply and recompile' }).click();
  await expect(source).toContainText(note);
  await expect(source).toContainText('Measure the delta');
  await expect(paper.locator('.textLayer')).toContainText('Measure the delta', { timeout: 35_000 });
  await expect(paper.locator('.textLayer')).toContainText('A separate paragraph.');
  expect(await sheet.evaluate(node => node.isConnected)).toBe(false);
});
