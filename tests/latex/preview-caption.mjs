import { expect } from '@playwright/test';

// The desktop control paints a caption over the native select. On narrow
// previews the chevron disappears before the mode wraps below the visible row.
export async function checkZoomCaption(toolbar, fullMode) {
  const zoom = toolbar.locator('.latex-preview-zoom');
  await expect(zoom.locator('select')).toHaveValue('width');
  await expect(zoom.locator('.latex-preview-zoom-caption')).toBeVisible();
  await expect.poll(() => zoom.evaluate(node => {
    const field = node.querySelector('select');
    const line = node.querySelector('.latex-preview-zoom-caption > span');
    if (field.title !== field.selectedOptions[0].textContent || line.textContent !== field.title) return 'mismatch';
    const box = line.getBoundingClientRect();
    const [value, mode] = [...line.children].map(part => part.getBoundingClientRect());
    const fits = (part, bounds) => part.width > 0 && part.height > 0 &&
      part.left >= bounds.left - 1 && part.right <= bounds.right + 1 &&
      part.top >= bounds.top - 1 && part.bottom <= bounds.bottom + 1;
    if (!fits(box, field.getBoundingClientRect()) || !fits(value, box)) return 'clipped';
    if (fits(mode, box)) return 'full';
    return mode.top >= box.bottom - 1 ? 'number' : 'clipped';
  })).toMatch(fullMode ? /^full$/u : /^(full|number)$/u);
}
