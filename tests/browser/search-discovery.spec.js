import { expect, test } from '@playwright/test';
import { guideChapters, mcpShortcuts } from '../../src/app/guide-links.js';
import { toolHref } from '../../src/app/web-locales.js';

test('the workspace guide keeps local help and opens English chapters beside the workspace', async ({ page, baseURL }) => {
  for (const [locale, title, drawings, recovery] of [
    ['en', 'Workspace guide', 'Save and export drawings', 'Open site recovery'],
    ['ar', 'دليل مساحة العمل', 'حفظ الرسومات وتصديرها', 'فتح صفحة استعادة الموقع'],
  ]) {
    await page.setViewportSize({ width: locale === 'en' ? 1120 : 320, height: 780 });
    await page.goto(toolHref(null, locale));
    const trigger = page.getByRole('button', { name: title, exact: true });
    await trigger.click();
    const guide = page.getByRole('dialog', { name: title });
    await expect(guide.getByText(drawings, { exact: true })).toBeVisible();
    await expect(guide.getByRole('link', { name: recovery })).toBeVisible();
    const manual = guide.getByRole('navigation', { name: 'User manual' });
    await expect(manual).toHaveAttribute('lang', 'en');
    await expect(manual).toHaveAttribute('dir', 'ltr');
    await expect(manual.getByRole('link', { name: 'User manual (English)' })).toHaveAttribute('href', './support/');
    for (const { label, path } of [...guideChapters, ...mcpShortcuts]) {
      const link = manual.getByRole('link', { name: label, exact: true });
      await expect(link).toHaveAttribute('href', './' + path);
      await expect(link).toHaveAttribute('hreflang', 'en');
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
    expect(await guide.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    const path = locale === 'en' ? 'support/#files' : 'latex-mcp/#chatgpt';
    const [chapter] = await Promise.all([page.waitForEvent('popup'), manual.locator('a[href="./' + path + '"]').click()]);
    await expect(chapter).toHaveURL(new URL(path, baseURL).href);
    await expect(chapter.locator(':target')).toBeInViewport();
    await chapter.close();
    await expect(guide).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
  }
});

test('MCP searches open the requested setup instructions from home and tool pages', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 770 });
  for (const [locale, query, section] of [
    ['en', 'OpenAI Codex', 'codex'], ['fr', 'Configurer Claude Code', 'claude-code'],
    ['es-es', 'Conectar Chat GPT', 'chatgpt'], ['ja', 'Gemini CLI の設定', 'gemini'],
    ['zh', '连接Grok', 'grok'], ['ar', 'MCP + GitHub Copilot', 'vscode'],
  ]) {
    await page.goto(toolHref(null, locale));
    const input = page.locator('.home-tool-search input[type="search"]');
    await input.fill(query);
    const results = page.locator('.home-tool-results');
    const link = results.getByRole('link').first();
    await expect(link).toHaveAttribute('href', './latex-mcp/#' + section);
    await expect(link).toHaveAttribute('hreflang', 'en');
    await expect(link).toHaveAttribute('lang', 'en');
    await expect(link).toContainText(locale === 'en' ? 'LaTeX MCP guide' : 'LaTeX MCP guide (English)');
    expect(await results.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await input.press('Enter');
    await expect(page).toHaveURL(new URL('latex-mcp/#' + section, baseURL).href);
    await expect(page.locator('#' + section)).toBeInViewport();
  }
  await page.goto(toolHref('yaml-json', 'en'));
  await page.keyboard.press('Control+k');
  const dialog = page.locator('.tool-search-dialog');
  await dialog.getByRole('searchbox').fill('MCP');
  await dialog.getByRole('link', { name: 'LaTeX MCP guide' }).click();
  await expect(page).toHaveURL(new URL('latex-mcp/#connect', baseURL).href);
  await expect(page.locator('#connect')).toBeInViewport();
});

test('choosing the current tool with Enter returns to the draft without reloading', async ({ page }) => {
  const target = toolHref('magnet-link-parser', 'en');
  await page.goto(target + '?ref=example');
  const draft = page.getByRole('textbox', { name: 'Magnet link', exact: true });
  await draft.fill('magnet:?dn=Unsaved');
  await draft.blur();
  const navigations = [];
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url());
  });
  await page.keyboard.press('Control+k');
  const dialog = page.locator('.tool-search-dialog');
  const search = dialog.getByRole('searchbox');
  await search.fill('magnet link parser');
  await expect(dialog.getByRole('link').first()).toHaveAttribute('href', target);
  await search.press('Enter');
  await expect(dialog).toBeHidden();
  expect(navigations).toEqual([]);
  await expect(draft).toHaveValue('magnet:?dn=Unsaved');
});

test.describe('touch navigation', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 812 } });

  test('tapping the same conversion dismisses search and switching direction still works', async ({ page }) => {
    const target = toolHref('yaml-json', 'en');
    await page.goto(target + '#yaml-to-json');
    const draft = page.locator('.yaml-converter textarea:not([readonly])');
    await draft.fill('status: draft');
    const menu = page.locator('.discovery-compact-nav');
    const dialog = page.locator('.tool-search-dialog');
    for (const [query, direction] of [['YAML to JSON', '#yaml-to-json'], ['JSON to YAML', '#json-to-yaml']]) {
      await menu.locator('summary').tap();
      await menu.locator('.discover-search-trigger').tap();
      await dialog.getByRole('searchbox').fill(query);
      const result = dialog.getByRole('link').first();
      await expect(result).toHaveAttribute('href', target + direction);
      await result.tap();
      await expect(dialog).toBeHidden();
      expect(new URL(page.url()).hash).toBe(direction);
      await expect(draft).toHaveValue('status: draft');
    }
  });
});

test('search covers supported conversions and offers clear alternatives on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 770 });
  await page.goto('./');
  const input = page.locator('.home-tool-search input[type="search"]');
  const results = page.locator('.home-tool-results');
  const first = results.getByRole('link').first();
  for (const [query, target, detail] of [
    ['doc to pdf', 'word-to-pdf', 'Save the DOC file as DOCX'],
    ['docx', 'word-to-pdf', 'Import a Word Manuscript'],
    ['JSON to CSV', 'json-viewer', 'Download another format and choose CSV'],
    ['Excel to JSON', 'excel-viewer', 'Export table and choose JSON'],
    ['remove password', 'unlock-pdf', 'current permissions password'],
    ['HEIC to PDF', 'jpg-to-pdf', 'not supported'],
    ['translate PDF', 'pdf-to-text', 'translation is unavailable'],
  ]) {
    await input.fill(query);
    await expect(first).toHaveAttribute('href', toolHref(target, 'en'));
    await expect(results).toContainText(detail);
    await expect(results).toBeVisible();
    expect(await results.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  }
  // Never silently send unsupported searches to a neighbouring task.
  await input.press('Enter');
  await expect(input).toHaveValue('translate PDF');
  await input.press('ArrowDown');
  await expect(first).toBeFocused();
  await first.press('Escape');
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  await input.fill('JSON ↔ CSV');
  await expect(results.getByRole('link')).toHaveCount(2);
  await expect(results).toContainText('choose CSV');
  await expect(results).toContainText('choose JSON');
  await input.press('Enter');
  await expect(first).toBeFocused();
  await first.press('Escape');
  await input.fill('Import Overleaf');
  await expect(first).toContainText('Open LaTeX workbench');
  await expect(results).toContainText('Open ZIP');
});

test('search keeps Japanese, German and RTL results in the chosen language', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const input = page.locator('.home-tool-search input[type="search"]');
  const results = page.locator('.home-tool-results');
  for (const [locale, signature, edit, translation, note] of [
    ['de', 'PDF unterschreiben', 'PDF bearbeiten', 'PDF übersetzen', 'übersetzen'],
    ['ja', 'PDF 署名', 'PDF 編集', 'PDF翻訳', '翻訳'],
    ['ar', 'توقيع PDF', 'تحرير PDF', 'ترجمة PDF', 'ترجمة'],
  ]) {
    await page.goto(toolHref(null, locale));
    for (const [query, target] of [[signature, 'sign-pdf'], [edit, 'pdf-editor'], [translation, 'pdf-to-text']]) {
      await input.fill(query);
      await expect(results.getByRole('link').first()).toHaveAttribute('href', toolHref(target, locale));
      await expect(results).toBeVisible();
    }
    await expect(results).toContainText(note);
    expect(await results.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  }
});

test('a Turkish heading copied in capitals opens the attachment extractor on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(toolHref(null, 'tr'));
  const input = page.locator('.home-tool-search input[type="search"]');
  const first = page.locator('.home-tool-results').getByRole('link').first();
  for (const query of ['PDF eklerini çıkarma', 'PDF EKLERINI CIKARMA', 'PDF EKLERİNİ ÇIKARMA']) {
    await input.fill(query);
    await expect(first).toHaveAttribute('href', toolHref('extract-pdf-attachments', 'tr'));
  }
  await first.click();
  await expect(page).toHaveURL(/\/extract-pdf-attachments-tr\.html$/);
  await expect(page.locator('h1').first()).toBeVisible();
});
