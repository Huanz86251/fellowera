import { expect, test } from '@playwright/test';
import { openWorkbenchMenu } from './start-project.mjs';

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

function toolbarLayout(toolbar) {
  return toolbar.evaluate(node => {
    const bounds = node.getBoundingClientRect();
    const controls = [...node.querySelectorAll('button, summary, a, input, select')]
      .filter(control => control.getClientRects().length &&
        !control.matches('details:not([open]) > :not(summary), details:not([open]) > :not(summary) *'))
      .map(control => control.getBoundingClientRect())
      .filter(rect => rect.width > 0 && rect.height > 0);
    return {
      count: controls.length,
      outside: controls.filter(rect => rect.left < bounds.left - 1 || rect.right > bounds.right + 1).length,
      overlaps: controls.some((rect, index) => controls.slice(index + 1).some(other =>
        Math.min(rect.right, other.right) - Math.max(rect.left, other.left) > 1 &&
        Math.min(rect.bottom, other.bottom) - Math.max(rect.top, other.top) > 1)),
      centerRange: Math.max(...controls.map(rect => rect.y + rect.height / 2)) -
        Math.min(...controls.map(rect => rect.y + rect.height / 2)),
    };
  });
}

for (const lang of ['en', 'de', 'ar', 'ta', 'fil-ph', 'fr']) {
  test(`fits desktop controls within their toolbars in ${lang}`, async ({ page, baseURL }) => {
    await page.addInitScript(() => localStorage.setItem('strata.latex.editor-tour.v1', 'complete'));
    await page.goto(new URL('latex/?lang=' + lang, baseURL).href);
    await expect(page.locator('html')).toHaveAttribute('lang', lang === 'fil-ph' ? 'fil-PH' : lang);
    await page.locator('.latex-project-picker[accept=".zip,.tex"]').setInputFiles({
      name: 'quarterly-collaboration-measurement.tex',
      mimeType: 'text/plain',
      buffer: Buffer.from('\\documentclass{article}\n\\begin{document}\nDesktop toolbar fixture.\n\\end{document}\n'),
    });
    await expect(page.locator('.cm-content')).toContainText('Desktop toolbar fixture.');
    const save = page.locator('[data-header-save-status]');
    await expect(save).toHaveAttribute('data-save-state', 'saved');
    await page.evaluate(() => document.fonts.ready);
    for (const [width, height] of [[1440, 900], [1280, 800], [1101, 800], [1024, 768]]) {
      await page.setViewportSize({ width, height });
      if (width > 1100) {
        const label = await save.getAttribute('aria-label');
        expect(label).toContain(' · ');
        // The monitor icon carries the location when the translated label is long.
        const visible = label.length > 17 ? label.split(' · ').at(-1) : label;
        await expect(save).toHaveText(visible, { useInnerText: true });
        expect(await save.locator('span').evaluate(text => text.scrollWidth <= text.clientWidth)).toBe(true);
      } else {
        await expect(save.locator('.lucide-monitor-check')).toBeVisible();
      }
      for (const selector of ['.latex-topbar', '.latex-source .latex-editbar', '.latex-preview-tools']) {
        await expect.poll(async () => {
          const layout = await toolbarLayout(page.locator(selector));
          return layout.count >= 5 && layout.outside === 0 && !layout.overlaps && layout.centerRange <= 4;
        }, { message: `${lang} · ${width}px · ${selector}` }).toBe(true);
      }
    }
    const editor = page.locator('.latex-source .cm-content');
    await editor.press('Control+End');
    await page.keyboard.insertText('% Enable history');
    await expect(editor).toContainText('Enable history');
    for (const width of [1440, 1280, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      const toolbar = page.locator('.latex-preview-tools');
      await expect.poll(async () => {
        const layout = await toolbarLayout(toolbar);
        return layout.outside === 0 && !layout.overlaps && layout.centerRange <= 4;
      }, { message: lang + ' edited toolbar at ' + width }).toBe(true);
    }
    const select = page.locator('.latex-source-zoom select:visible').first();
    for (const percent of ['100', '125']) {
      await select.selectOption(percent);
      await expect.poll(() => page.evaluate(() => [scrollY, document.documentElement.scrollHeight - innerHeight]))
        .toEqual([0, 0]);
      await expect.poll(() => select.evaluate(node => {
        const style = getComputedStyle(node);
        const context = document.createElement('canvas').getContext('2d');
        context.font = [style.fontWeight, style.fontSize, style.fontFamily].join(' ');
        const text = context.measureText(node.selectedOptions[0].textContent).width;
        return node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - text;
      }), { message: lang + ' source zoom should leave room for the native arrow' }).toBeGreaterThanOrEqual(18);
    }
    const edit = await openWorkbenchMenu(page, 'edit');
    await expect(edit).toHaveAttribute('open', '');
    await expect(edit.locator('.latex-menu-pop button').first()).toBeVisible();
  });
}
