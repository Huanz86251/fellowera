import { expect, test } from '@playwright/test';
import { toolHref } from '../../src/app/web-locales.js';

test.use({ hasTouch: true });

// Accessibility trees and visible rectangles cannot tell whether a sticky
// toolbar intercepts a tap. Compare actual hit targets within the active layer.
async function tapTargets(page, position) {
  return page.evaluate(async placement => {
    await document.fonts.ready;
    const modal = document.querySelector('dialog:modal');
    const scope = modal ?? document;
    const scrollers = modal ? [modal, ...modal.querySelectorAll('*')].filter(element =>
      element.scrollHeight > element.clientHeight && /auto|scroll/u.test(getComputedStyle(element).overflowY)
    ) : [document.scrollingElement];
    for (const element of scrollers) {
      const top = placement === 'top' ? 0 : placement === 'end' ? element.scrollHeight : element.clientHeight - 48;
      element.scrollTo({ top, behavior: 'instant' });
    }
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const controls = scope.querySelectorAll('a[href], button, input, textarea, select, summary, [role="button"]');
    if (!controls.length) return { tested: 0, blocked: [] };

    // IntersectionObserver accounts for clipping by nested scroll containers.
    const visible = await new Promise(resolve => {
      const observer = new IntersectionObserver(entries => {
        observer.disconnect();
        resolve(entries.filter(entry => entry.intersectionRatio >= 0.6));
      });
      controls.forEach(element => observer.observe(element));
    });

    const blocked = [];
    let tested = 0;
    for (const { target, boundingClientRect: rect } of visible) {
      if (target.matches(':disabled') || target.closest('[inert], [aria-hidden="true"]') ||
        !target.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
        getComputedStyle(target).pointerEvents === 'none' || rect.width < 15 || rect.height < 15) continue;
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      tested++;
      if (target.contains(hit) || hit?.closest('label')?.control === target) continue;
      blocked.push({
        control: target.getAttribute('aria-label') || target.textContent.trim().slice(0, 60) || target.tagName,
        coveredBy: hit?.tagName, x: Math.round(x), y: Math.round(y),
      });
    }
    return { tested, blocked };
  }, position);
}

test('detects a covered tap point and ignores buttons behind a modal or outside its scrollport', async ({ page }) => {
  await page.setContent(`
    <button>Background</button>
    <dialog style="padding:0">
      <div style="height:60px;overflow:auto">
        <button style="width:120px;height:60px">Continue</button>
        <button style="display:block;height:60px">Next</button>
      </div>
      <aside style="position:absolute;inset:24px 50px"></aside>
    </dialog>`);
  await page.locator('dialog').evaluate(dialog => dialog.showModal());
  const covered = await tapTargets(page, 'top');
  expect(covered.tested).toBe(1);
  expect(covered.blocked).toEqual([expect.objectContaining({ control: 'Continue', coveredBy: 'ASIDE' })]);
  await page.locator('aside').evaluate(element => element.remove());
  expect(await tapTargets(page, 'top')).toEqual({ tested: 1, blocked: [] });
  expect(await tapTargets(page, 'end')).toEqual({ tested: 1, blocked: [] });
});

const tools = ['json-viewer', 'jsonl-viewer', 'yaml-json', 'csv-viewer', 'excel-viewer', 'pdf-editor',
  'pdf-viewer', 'pdf-to-word', 'image-converter', 'diagram-editor'];

for (const [language, width, height, sample] of [
  ['en', 320, 568, 'csv-viewer'], ['de', 320, 568, 'diagram-editor'],
  ['ar', 360, 780, 'json-viewer'], ['ja', 390, 844, 'pdf-editor'],
]) {
  test('phone controls receive taps at three scroll positions in ' + language, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const selected = process.env.DISCOVERY_ALL_LOCALES === '1' ? tools : [sample];
    for (const tool of [null, ...selected, 'latex']) {
      const latex = tool === 'latex';
      await page.goto(latex ? './latex/?lang=' + language : toolHref(tool, language));
      await expect(page.locator(latex ? 'dialog.latex-template-dialog' : '.public-discovery:not(.static-tool-shell) h1').first()).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('lang', language);
      for (const position of ['top', 'middle', 'end']) {
        const { tested, blocked } = await tapTargets(page, position);
        const context = [language, tool ?? 'home', position].join(' ');
        expect(tested, context).toBeGreaterThan(0);
        expect(blocked, context).toEqual([]);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  });
}
