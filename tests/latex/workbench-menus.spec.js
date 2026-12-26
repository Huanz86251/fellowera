import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { chooseWorkbenchLayout, openWorkbenchMenu, openWithExample } from './start-project.mjs';
import layoutCopy from '../../src/latex/workbench-layout-copy.json' with { type: 'json' };

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

const workbenchMenus = page => page.locator('.latex-workbench-menus');

async function checkTopbar(page) {
  await expect.poll(() => page.locator('.latex-topbar').evaluate((bar) => {
    const controls = [...bar.querySelectorAll('button, summary, a')]
      .filter(control => control.getClientRects().length &&
        !control.closest('.latex-menu-pop') && !control.matches('.latex-mobile-tabs button'))
      .map(control => ({
        label: control.getAttribute('aria-label') || control.textContent.trim(),
        ...control.getBoundingClientRect().toJSON(),
      }))
      .sort((first, second) => first.left - second.left);
    const bounds = bar.getBoundingClientRect();
    return {
      inside: controls.every(rect => rect.left >= bounds.left && rect.right <= bounds.right + 1),
      oneRow: controls.every(rect => Math.abs(rect.y + rect.height / 2 - (controls[0].y + controls[0].height / 2)) <= 4),
      closePairs: controls.flatMap((rect, index) => index > 0 && rect.left - controls[index - 1].right < 3.5
        ? [[controls[index - 1].label, rect.label, rect.left - controls[index - 1].right]] : []),
    };
  })).toEqual({ inside: true, oneRow: true, closePairs: [] });
}

for (const language of ['uk', 'ru', 'de']) {
  test(`keeps the project name readable between toolbar breakpoints in ${language}`, async ({ page, baseURL }) => {
    await openWithExample(page, new URL(`latex/?lang=${language}`, baseURL).href);
    const title = page.locator('.latex-project-title span');
    await expect(title).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1024, 1240, 1321, 1440, 1501, 1601]) {
      await page.setViewportSize({ width, height: 840 });
      await checkTopbar(page);
      await expect.poll(() => title.evaluate(el => Math.min(72, el.scrollWidth) - el.clientWidth)).toBeLessThanOrEqual(0);
    }
  });
}

for (const language of ['en', 'de', 'ar']) {
  for (const colorScheme of ['light', 'dark']) {
    test(`fits the six workbench entries in ${language} ${colorScheme}`, async ({ page, baseURL }, info) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 1024, height: 768 });
      await openWithExample(page, new URL(`latex/?lang=${language}`, baseURL).href);
      const menus = workbenchMenus(page);
      const launchers = menus.locator(':scope > details > summary, :scope > button');
      await expect(launchers).toHaveCount(6);
      const labels = Object.values(layoutCopy[language].menus);
      expect(await launchers.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))).toEqual(labels);
      await page.evaluate(() => document.fonts.ready);
      for (const [width, height] of [[1024, 768], [1280, 800], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        await expect(launchers.locator('span').filter({ visible: true })).toHaveText(labels);
        await checkTopbar(page);
        await page.screenshot({ path: info.outputPath(`workbench-${width}.jpg`), type: 'jpeg', quality: 66 });
      }
    });
  }
}

test('opens the desktop menus with the keyboard, restores focus, and keeps local downloads available', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const menus = workbenchMenus(page);
  const file = menus.getByLabel('File', { exact: true });
  await file.focus();
  await file.press('Enter');
  await expect(menus.getByRole('button', { name: 'Local versions', exact: true })).toBeVisible();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(file.locator('..')).not.toHaveAttribute('open');
  await file.press('Enter');
  await menus.getByRole('button', { name: 'Local versions', exact: true }).press('Enter');
  const versions = page.getByRole('dialog', { name: 'Local versions', exact: true });
  await expect(versions).toBeVisible();
  await versions.getByRole('button', { name: 'Close dialog', exact: true }).press('Enter');
  await expect(versions).toBeHidden();
  await expect(file).toBeFocused();

  await file.press('Enter');
  const [sourceZip] = await Promise.all([
    page.waitForEvent('download'),
    menus.getByRole('button', { name: 'Download source ZIP', exact: true }).press('Enter'),
  ]);
  expect(sourceZip.suggestedFilename()).toMatch(/\.zip$/u);
  await expect(file).toBeFocused();

  for (const [category, action, title] of [
    ['Edit', 'Editor settings', 'Editor settings'],
    ['Insert', 'Insert section', 'Insert section'],
    ['Review', 'Review comments', 'Review comments'],
  ]) {
    const launcher = menus.getByLabel(category, { exact: true });
    await launcher.press('Enter');
    await menus.getByRole('button', { name: action, exact: true }).press('Enter');
    const dialog = page.getByRole('dialog', { name: title, exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).press('Enter');
    await expect(dialog).toBeHidden();
    await expect(launcher).toBeFocused();
  }

  const editor = page.locator('.cm-content').first();
  const marker = 'Undo from the Edit menu';
  await editor.press('ControlOrMeta+Home');
  await page.keyboard.insertText('% ' + marker + '\n');
  await expect(editor).toContainText(marker);
  const edit = menus.getByLabel('Edit', { exact: true });
  await edit.press('Enter');
  await menus.getByRole('button', { name: 'Undo', exact: true }).press('Enter');
  await expect(editor).not.toContainText(marker);
  await edit.press('Enter');
  await menus.getByRole('button', { name: 'Redo', exact: true }).press('Enter');
  await expect(editor).toContainText(marker);

  const view = menus.getByLabel('View', { exact: true });
  await view.press('Enter');
  await menus.locator('.latex-layout-menu > summary').press('Enter');
  await expect(menus.getByRole('button', { name: 'Writing', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  const viewMenu = menus.locator('.latex-view-menu');
  if (await viewMenu.getAttribute('open') !== null) await page.keyboard.press('Escape');
  await expect(viewMenu).not.toHaveAttribute('open');
  await expect(view).toBeFocused();

  const help = menus.getByRole('button', { name: 'Help', exact: true });
  await help.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Help', exact: true })).toBeVisible();
});

test('keeps one source toolbar row and opens a spreadsheet from Insert in PDF-only view', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  const lines = Array.from({ length: 50 }, (_, index) => '% Measurement ' + (index + 1));
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'measurements.tex',
    mimeType: 'text/plain',
    buffer: Buffer.from(['\\documentclass{article}', '\\begin{document}', ...lines, '\\end{document}'].join('\n')),
  });
  const source = page.getByRole('region', { name: 'Source editor' });
  await expect(source.locator('.cm-content')).toContainText(lines[0]);
  await expect(source.locator('.latex-editbar')).toHaveCount(1);
  await expect(source.locator('.latex-pane-title, .latex-source-insert')).toHaveCount(0);
  const metrics = await source.locator('.cm-scroller').evaluate(scroller => {
    const bounds = scroller.getBoundingClientRect();
    const visibleLines = [...scroller.querySelectorAll('.cm-content .cm-line')].filter(line => {
      const row = line.getBoundingClientRect();
      return row.top >= bounds.top && row.bottom <= bounds.bottom;
    }).length;
    return { editorTop: bounds.top, editorHeight: bounds.height, visibleLines };
  });
  const geometry = info.outputPath('source-geometry.json');
  await writeFile(geometry, JSON.stringify(metrics) + '\n');
  await info.attach('source-geometry.json', { path: geometry, contentType: 'application/json' });

  await chooseWorkbenchLayout(page, 'Preview only');
  await expect(source).toBeHidden();
  const insert = await openWorkbenchMenu(page, 'insert');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), insert.getByRole('button', { name: 'Insert asset', exact: true }).press('Enter'),
  ]);
  await chooser.setFiles({ name: 'measurements.csv', mimeType: 'text/csv', buffer: Buffer.from('Day,Sample\n1,24\n') });
  const intake = page.getByRole('dialog', { name: 'Insert spreadsheet cells' });
  await expect(intake).toBeVisible();
  await expect(intake.getByText('Sample', { exact: true })).toBeVisible();
});

test('focuses source search and opens PDF detail from the keyboard tool finder', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const editor = page.locator('.cm-content');
  const finder = page.getByRole('dialog', { name: 'Find LaTeX tools', exact: true });
  const query = finder.getByRole('combobox');
  await editor.press('ControlOrMeta+k');
  await query.fill('Find or replace');
  await finder.getByRole('option', { name: 'Find or replace', exact: true }).click();
  const findField = page.locator('.cm-search textarea').first();
  await expect(findField).toBeFocused();
  await findField.press('Escape');
  await expect(editor).toBeFocused();

  await editor.press('ControlOrMeta+k');
  await query.fill('Peek at PDF');
  await finder.getByRole('option', { name: 'Peek at PDF', exact: true }).click();
  const peek = page.getByRole('dialog', { name: 'PDF detail', exact: true });
  await expect(peek).toBeVisible();
  await peek.getByRole('button', { name: 'Keep writing', exact: true }).click();
  await expect(peek).toBeHidden();
  await expect(editor).toBeFocused();
});

for (const [language, width] of [['en', 1280], ['ar', 320]]) {
  test(`opens Word and Overleaf imports and AI review from the workbench in ${language}`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 720 });
    await openWithExample(page, new URL(`latex/?lang=${language}`, baseURL).href);
    for (const label of [/Overleaf/u, /Word/u]) {
      const file = await openWorkbenchMenu(page, 'file');
      const action = file.getByRole('button', { name: label });
      const title = (await action.innerText()).trim();
      await action.press('Enter');
      const dialog = page.getByRole('dialog', { name: title, exact: true });
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(file.locator(':scope > summary')).toBeFocused();
    }
    const review = await openWorkbenchMenu(page, 'review');
    const guide = review.getByRole('link');
    await expect(guide).toHaveAttribute('href', '../latex-mcp/#connect');
    await expect(guide).toHaveAttribute('target', '_blank');
    const label = /Claude.+ChatGPT.*MCP/u;
    await review.getByRole('button', { name: label }).press('Enter');
    const setup = page.getByRole('dialog', { name: label });
    await expect(setup.locator('.latex-mcp-guide')).toHaveAttribute('href', '../latex-mcp/#connect');
    for (const client of ['Claude', 'ChatGPT']) {
      const shortcut = setup.getByRole('link', { name: client, exact: true });
      await expect(shortcut).toHaveAttribute('href', '../latex-mcp/#' + client.toLowerCase());
      await expect(shortcut).toHaveAttribute('target', '_blank');
    }
    if (await setup.locator('code').count()) await expect(setup.locator('code')).toHaveText(/^https:\/\/[^/]+\/mcp$/u);
    await expect.poll(() => setup.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(setup).toBeHidden();
    await expect(review.locator(':scope > summary')).toBeFocused();
  });
}

test('separates the review exchange from a local archive and journal submission', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 720 });
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const menu = await openWorkbenchMenu(page, 'file');
  const trigger = menu.getByRole('button', { name: /Review and submission/u });
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.press('Enter');
  const archive = menu.getByRole('button', { name: 'Download review ZIP', exact: true });
  await expect(archive).toHaveAccessibleDescription(/sources and comments/u);
  await expect(archive.locator('small')).toBeVisible();
  const send = menu.getByRole('button', { name: 'Send a review ZIP', exact: true });
  await expect(send).toHaveAccessibleDescription(/reviewer/u);
  await expect(menu.getByRole('button', { name: 'Prepare submission ZIP' })).toHaveAccessibleDescription(/publisher/u);
  await send.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.press('Enter');
  const [download] = await Promise.all([page.waitForEvent('download'), archive.click()]);
  expect(download.suggestedFilename()).toMatch(/\.review\.zip$/u);
  await openWorkbenchMenu(page, 'file');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.click();
  await send.click();
  await expect(page.getByRole('dialog', { name: 'Send a review ZIP' })).toBeVisible();
});

test('directory searches keep the source open and distinguish reverse conversions', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  await page.locator('.latex-tool-trigger').click();
  const query = page.getByRole('combobox', { name: 'Search tools' });
  const first = page.locator('dialog.latex-tool-finder').getByRole('option').first();
  await query.fill('latex to word');
  await expect(first).toHaveAccessibleDescription(/unavailable/u);
  await query.fill('图片转pdf');
  await expect(first).toHaveAccessibleName(/JPG to PDF/u);
  await query.fill('remove pages');
  await expect(first).toHaveAccessibleName(/Delete Pages/u);
  await query.fill('rotate');
  await expect(first).toHaveAccessibleName(/Rotate PDF/u);
  await page.context().route('**/rotate-pdf-en.html', route => route.fulfill({ contentType: 'text/html', body: 'Rotate' }));
  const [target] = await Promise.all([page.context().waitForEvent('page', { timeout: 12000 }), query.press('Enter')]);
  await expect(target).toHaveURL(/\/rotate-pdf-en\.html$/u);
  await target.close();
  await expect(page.locator('.latex-workbench')).toBeVisible();
});

test('opens a requested import or AI setup without a template picker', async ({ page, baseURL }) => {
  for (const [view, selector] of [['review', '.latex-assistant-review'], ['overleaf', '.latex-overleaf-upload']]) {
    await page.goto(new URL('latex/?lang=en&view=' + view, baseURL).href);
    await expect(page.locator('dialog' + selector)).toBeVisible();
    await expect(page.locator('dialog.latex-template-dialog')).toHaveCount(0);
    expect(new URL(page.url()).searchParams.has('view')).toBe(false);
  }
});
