import { expect, test } from '@playwright/test';
import { toolHref, webLocales } from '../../src/app/web-locales.js';

test.use({ viewport: { width: 320, height: 568 }, hasTouch: true });

// Apply all four WCAG 1.4.12 overrides together, including in dialogs opened later.
async function increaseSpacing(page) {
  await page.addStyleTag({ content: `
    * { line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important; }
    p { margin-bottom: 2em !important; }
  ` });
}

async function labelIssues(controls) {
  const result = await controls.evaluateAll(async elements => {
    await document.fonts.ready;
    // Measure each line separately. A multi-line label can be read in a
    // short scrollport, but scrollIntoView would also move overflow:hidden.
    function clippedBy(range, index) {
      for (let el = range.startContainer.parentElement; el; el = el.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const left = box.left + el.clientLeft;
        const top = box.top + el.clientTop;
        let line = range.getClientRects()[index];
        if (/^(auto|scroll)$/u.test(overflowY) && el.scrollHeight > el.clientHeight) {
          el.scrollTop += line.top + line.height / 2 - top - el.clientHeight / 2;
          line = range.getClientRects()[index];
        }
        if (/^(auto|scroll)$/u.test(overflowX) && el.scrollWidth > el.clientWidth) {
          el.scrollLeft += line.left + line.width / 2 - left - el.clientWidth / 2;
          line = range.getClientRects()[index];
        }
        if (overflowX !== 'visible' && (line.left < left - 1 || line.right > left + el.clientWidth + 1)) return el;
        if (overflowY !== 'visible' && (line.top < top - 1 || line.bottom > top + el.clientHeight + 1)) return el;
        if (el.matches(':modal')) break;
      }
    }

    const issues = [];
    for (const control of elements) {
      let measured = false;
      const nodes = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
        if (!node.data.trim() || node.parentElement.closest('svg')) continue;
        if (!node.parentElement.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
        range.selectNodeContents(node);
        for (const [index, line] of [...range.getClientRects()].entries()) {
          if (!line.width) continue;
          measured = true;
          const el = clippedBy(range, index);
          if (el) {
            issues.push({ label: node.data.trim(), container: el.className || el.tagName });
            break;
          }
        }
      }
      if (!measured) {
        const label = control.textContent.trim() || control.getAttribute('aria-label') || control.outerHTML;
        issues.push({ label, issue: 'missing visible text' });
      }
    }
    return { inspected: elements.length, issues };
  });
  expect(result.inspected, 'expected at least one labeled action').toBeGreaterThan(0);
  return result.issues;
}

test('detects clipped and missing labels while permitting scrollable wrapped text', async ({ page }) => {
  await page.setContent(`
    <style>
      button { font: 16px monospace; width: 19ch; height: 28px; padding: 0; overflow: hidden; }
      main { height: 28px; overflow: auto; }
    </style>
    <main><div style="height:100px"></div><button>Validate selection</button></main>`);
  const button = page.locator('button');
  expect(await labelIssues(button)).toEqual([]);
  await increaseSpacing(page);
  expect(await labelIssues(button)).toEqual([{ label: 'Validate selection', container: 'BUTTON' }]);
  await page.addStyleTag({ content: 'button { height: auto }' });
  expect(await labelIssues(button)).toEqual([]);
  await page.addStyleTag({ content: 'button { white-space: nowrap }' });
  expect(await labelIssues(button)).toEqual([{ label: 'Validate selection', container: 'BUTTON' }]);

  await page.setContent(`
    <button>Cancel</button>
    <button><svg aria-hidden="true" width="16" height="16"></svg><span hidden>Create project</span></button>`);
  expect(await labelIssues(button)).toEqual([{ label: 'Create project', issue: 'missing visible text' }]);
});

test('forced colors keep the chosen template and category marked after keyboard focus moves', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto('./latex/?lang=en');
  const dialog = page.locator('dialog.latex-template-dialog');
  const blank = dialog.locator('.latex-template-card:has(input[value=blank])');
  const sample = dialog.locator('.latex-template-card:has(input[value=sample])');
  const categories = dialog.locator('.latex-template-categories button');
  // The inner selection border must be distinct from the keyboard focus outline.
  const marked = control => control.evaluate(el => {
    const marker = getComputedStyle(el, '::after');
    return marker.content !== 'none' && parseFloat(marker.borderTopWidth) > 0;
  });
  await expect(blank.getByRole('radio')).toBeChecked();
  await blank.getByRole('radio').press('ArrowRight');
  await expect(sample.getByRole('radio')).toBeChecked();
  await expect(sample).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Tab');
  await expect(dialog.locator('.latex-template-actions input')).toBeFocused();
  expect(await marked(sample)).toBe(true);
  expect(await marked(blank)).toBe(false);
  await categories.nth(1).press('Space');
  await expect(categories.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Tab');
  await expect(categories.nth(1)).not.toBeFocused();
  expect(await marked(categories.nth(1))).toBe(true);
  expect(await marked(categories.first())).toBe(false);
});

const locales = process.env.DISCOVERY_ALL_LOCALES === '1' ? webLocales :
  webLocales.filter(({ id }) => id === 'en' || id === 'de');
for (const { id: language, tag } of locales) {
  test('LaTeX project choices and import actions with text spacing in ' + language, async ({ page }) => {
    await page.goto('./latex/?lang=' + language);
    const dialog = page.locator('dialog.latex-template-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', tag);
    await increaseSpacing(page);
    const actions = dialog.locator('.latex-template-categories button, .latex-template-actions button, .latex-link-button');
    await expect(dialog.locator('.latex-link-button')).toBeVisible();
    expect(await labelIssues(actions)).toEqual([]);
    const template = dialog.locator('.latex-template-card:has(input[value=sample])');
    await expect(template.getByRole('radio')).not.toBeChecked();
    await template.tap();
    await expect(template.getByRole('radio')).toBeChecked();
    await dialog.locator('.latex-template-sources summary').tap();
    await expect(dialog.locator('.latex-template-sources button')).toBeVisible();
    expect(await labelIssues(actions.or(dialog.locator('.latex-template-sources button')))).toEqual([]);
  });

  test('JSON validator actions with text spacing in ' + language, async ({ page }) => {
    await page.goto(toolHref('json-validator', language));
    await expect(page.locator('.public-discovery:not(.static-tool-shell) h1')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', tag);
    await increaseSpacing(page);
    const actions = page.locator('.tool-page-actions button');
    await expect(actions.first()).toBeVisible();
    expect(await labelIssues(actions)).toEqual([]);
    await page.locator('input[type=file][accept*="json"]').setInputFiles({
      name: 'readings.json', mimeType: 'application/json', buffer: Buffer.from('[1]'),
    });
    const dialog = page.getByRole('dialog');
    await dialog.locator('#schema-input').fill('{"type":"object"}');
    await dialog.locator('.dialog-actions button.primary').tap();
    const locate = dialog.locator('.schema-errors button.button');
    await expect(locate).toBeVisible();
    expect(await labelIssues(dialog.locator('button.button'))).toEqual([]);
    await locate.tap();
    await expect(dialog).toBeHidden();
  });
}
