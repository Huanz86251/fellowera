import { expect } from '@playwright/test';

export const quickStartTitle = 'FellowEra Quick Start';

export async function expectCandidateKey(field, key, flags = { keyCode: 229 }) {
  const consumed = await field.evaluate((target, init) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    return !target.dispatchEvent(event);
  }, { key, ...flags });
  expect(consumed, 'The input method owns ' + key).toBe(false);
  await expect(field).toBeFocused();
}

export async function openWithExample(page, url, options) {
  await page.addInitScript(() => localStorage.setItem('strata.latex.editor-tour.v1', 'complete'));
  const response = await page.goto(url, options);
  const templates = page.locator('dialog.latex-template-dialog');
  const workbench = page.locator('.latex-workbench');
  await expect(templates.or(workbench)).toBeVisible();
  if (await templates.isVisible()) {
    await templates.locator('.latex-template-card').filter({ has: page.locator('input[value="sample"]') }).click();
    await templates.locator('button[type="submit"]').click();
    await expect(workbench).toBeVisible();
  }
  return response;
}

export function workbenchLayoutOption(page, label, options) {
  return page.locator('.latex-layout-menu').getByRole('button', { name: label, exact: true, ...options });
}

export async function chooseWorkbenchLayout(page, label, { keyboard = false } = {}) {
  const menu = page.locator('.latex-layout-menu');
  const launcher = menu.locator(':scope > summary');
  const activate = target => keyboard ? target.press('Enter') : target.click();
  const view = page.locator('.latex-view-menu');
  if (await view.getAttribute('open') === null) await activate(view.locator(':scope > summary'));
  if (await menu.getAttribute('open') === null) await activate(launcher);
  await activate(workbenchLayoutOption(page, label));
}

export async function localVersionsAction(page, label = 'Local versions') {
  const file = page.locator('.latex-export-menu');
  if (await file.getAttribute('open') === null) await file.locator(':scope > summary').press('Enter');
  return file.getByRole('button', { name: label, exact: true });
}

export async function openWorkbenchMenu(page, category) {
  const menu = page.locator(`.latex-workbench-menu[data-workbench-menu="${category}"]`);
  if (await menu.getAttribute('open') === null) await menu.locator(':scope > summary').press('Enter');
  return menu;
}

export async function sourceToolbarAction(page, category, label) {
  const direct = page.locator('.latex-source, .latex-preview').getByRole('button', { name: label, exact: true })
    .filter({ visible: true });
  if (await direct.count() === 1) return direct;
  const menu = await openWorkbenchMenu(page, category);
  return menu.getByRole('button', { name: label, exact: true });
}

export async function pdfToolbarAction(page, name) {
  const toolbar = page.locator('.latex-preview-tools');
  await expect(toolbar).toBeVisible();
  const action = toolbar.getByRole('button', { name, exact: true });
  if (await action.isVisible()) return action;
  const more = toolbar.locator('.latex-preview-more > summary');
  if (await more.isVisible() && !await more.evaluate(summary => summary.parentElement.open)) {
    await more.click();
  }
  return action;
}

export function editPdfTextAction(page) {
  return pdfToolbarAction(page, /^(Edit (?:PDF )?text|编辑(?: PDF )?文字)$/u);
}
