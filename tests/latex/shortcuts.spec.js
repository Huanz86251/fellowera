import { expect, test } from '@playwright/test';
import { latexShortcutKeys, latexShortcuts } from '../../src/latex/shortcuts.js';
import { openWithExample, openWorkbenchMenu, sourceToolbarAction, quickStartTitle } from './start-project.mjs';

test.use({ serviceWorkers: 'block' });

async function dispatchKey(target, values) {
  return target.evaluate((element, init) => {
    element.focus();
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  }, values);
}

test('leaves IME and AltGraph input to the browser without rewriting or undoing source text', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const editor = page.locator('.latex-source .cm-content');
  const sentence = 'Selected manuscript text';
  await editor.press('Control+a');
  await page.keyboard.insertText(sentence);
  await editor.press('Control+a');
  for (const [key, code, keyCode] of [
    ['b', 'KeyB', 66], ['i', 'KeyI', 73], ['/', 'Slash', 191], ['z', 'KeyZ', 90],
  ]) {
    for (const input of [{ isComposing: true }, { keyCode: 229 }, { modifierAltGraph: true }]) {
      expect(await dispatchKey(editor, { key, code, keyCode, ctrlKey: true, ...input })).toBe(false);
      await expect(editor).toHaveText(sentence);
    }
  }
  expect(await dispatchKey(editor, { key: 'Enter', code: 'Enter', isComposing: true })).toBe(false);
  await expect(editor.locator('.cm-line')).toHaveCount(1);
  await editor.press('Control+b');
  await expect(editor).toHaveText(String.raw`\textbf{Selected manuscript text}`);
  const ime = await page.context().newCDPSession(page);
  try {
    await ime.send('Input.imeSetComposition', { text: 'へんしゅう', selectionStart: 5, selectionEnd: 5 });
    await expect(editor).toContainText('へんしゅう');
    await ime.send('Input.insertText', { text: '編集' });
  } finally {
    await ime.detach();
  }
  await expect(editor).toHaveText(String.raw`\textbf{編集}`);
});

test('jumps to a source line from Edit and the native shortcut in both interface languages', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const editor = page.locator('.cm-content');
  const source = page.getByRole('region', { name: 'Source editor', exact: true });
  const go = page.locator('.cm-goto-line');
  const lines = Array.from({ length: 50 }, (_, index) => '% Source line ' + (index + 1)).join('\n');
  await editor.press('Control+a');
  await page.keyboard.insertText(lines);
  const find = await sourceToolbarAction(page, 'edit', 'Find or replace');
  await find.click();
  await expect(source.locator('.cm-search')).toBeVisible();
  await page.keyboard.press('Escape');
  const edit = await openWorkbenchMenu(page, 'edit');
  const menuItem = edit.getByRole('button', { name: 'Go to line', exact: true });
  const [jumpKey] = latexShortcutKeys('go-to-line', 'windows');
  await expect(menuItem).toHaveAttribute('aria-keyshortcuts', jumpKey);
  await menuItem.click();
  const lineField = go.getByRole('textbox');
  await expect(lineField).toBeFocused();
  await lineField.fill('40');
  await go.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(editor).toBeFocused();
  await expect(page.locator('.latex-editor-footer')).toContainText('Ln 40, Col 1');
  await expect(editor.locator('.cm-activeLine')).toHaveText('% Source line 40');
  const chord = { key: 'L', code: 'KeyL', keyCode: 76, ctrlKey: true, shiftKey: true };
  for (const inputState of [{ isComposing: true }, { keyCode: 229 }, { modifierAltGraph: true }]) {
    expect(await dispatchKey(editor, { ...chord, ...inputState })).toBe(false);
  }
  expect(await dispatchKey(editor, { key: 'g', code: 'KeyG', keyCode: 71, ctrlKey: true, altKey: true })).toBe(false);
  expect(await dispatchKey(editor, { key: ']', code: 'KeyG', keyCode: 71, ctrlKey: true, altKey: true, modifierAltGraph: true })).toBe(false);
  await expect(go).toHaveCount(0);
  await editor.press(jumpKey);
  await expect(lineField).toHaveValue('40');
  await lineField.press('Escape');
  await expect(editor).toBeFocused();
  await expect(page.locator('.latex-editor-footer')).toContainText('Ln 40, Col 1');

  await openWithExample(page, new URL('latex/?lang=de', baseURL).href);
  await editor.press(jumpKey);
  await expect(lineField).toHaveAccessibleName('Zu einer Zeile springen:');
  await expect(go.getByRole('button', { name: 'Springen', exact: true })).toBeVisible();
  await go.screenshot({ path: info.outputPath('go-to-line-de.png') });
});

test('opens the selected local comment draft from the source chord and the tool finder', async ({ page, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const editor = page.locator('.cm-content');
  await expect(editor).toContainText(quickStartTitle);
  const original = await editor.locator('.cm-line').allTextContents();
  const shortcut = { key: 'c', code: 'KeyC', ctrlKey: true, shiftKey: true };
  await editor.press('Control+Home');
  expect(await dispatchKey(editor, shortcut)).toBe(false);
  const pdfPage = page.getByRole('textbox', { name: 'PDF page number', exact: true });
  await expect(pdfPage).toBeEnabled();
  expect(await dispatchKey(pdfPage, shortcut)).toBe(false);

  const review = page.getByRole('dialog', { name: 'Review comments', exact: true });
  const composer = review.getByPlaceholder('Write a comment…');
  await editor.press('Shift+End');
  expect(await dispatchKey(editor, { ...shortcut, isComposing: true })).toBe(false);
  await editor.press('Control+Shift+c');
  await expect(composer).toBeFocused();
  await expect(review.getByText('No comments yet', { exact: true })).toBeVisible();
  await composer.fill('Check the document class here.');
  await review.getByRole('button', { name: 'Add comment', exact: true }).click();
  const commented = review.locator('article').filter({ hasText: 'Check the document class here.' });
  await expect(commented.getByRole('button', { name: 'main.tex:1', exact: true })).toBeVisible();
  await composer.fill('Another note about the document class.');
  await commented.getByRole('button', { name: 'main.tex:1', exact: true }).click();
  await expect(review).toBeHidden();

  await editor.press('Control+Home');
  await editor.press('ArrowDown');
  await editor.press('Home');
  await editor.press('Shift+End');
  await editor.press('Alt+/');
  const finder = page.getByRole('dialog', { name: 'Find LaTeX tools', exact: true });
  await finder.getByRole('combobox', { name: 'Search tools' }).fill('add comment');
  const command = finder.getByRole('option', { name: 'Add comment', exact: true });
  await expect(command).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+C');
  await command.click();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue('Another note about the document class.');
  await expect(composer).toHaveAccessibleName('main.tex:1');
  await review.getByRole('button', { name: 'Discard draft' }).click();
  await expect(composer).toHaveAccessibleName('main.tex:2');
  await expect(composer).toHaveValue('');
  const marginNote = 'راجع خيارات الهوامش.';
  await composer.fill(marginNote);
  await expect(composer).toHaveCSS('direction', 'rtl');
  await review.getByRole('button', { name: 'Add comment', exact: true }).click();
  const next = review.locator('article').filter({ hasText: marginNote });
  await expect(next.getByText(marginNote, { exact: true })).toHaveCSS('direction', 'rtl');
  await expect(next.getByRole('button', { name: 'main.tex:2', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await editor.locator('.cm-line').allTextContents()).toEqual(original);
});

test('opens the registered shortcuts from source, protects text entry, and compiles the current local draft', async ({ page, baseURL }, testInfo) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const editor = page.locator('.cm-content');
  await expect(editor).toContainText(quickStartTitle);

  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts', exact: true });
  const search = shortcuts.getByRole('searchbox', { name: 'Search keyboard shortcuts' });
  const initialSource = await editor.locator('.cm-line').allTextContents();
  await editor.press('Control+Shift+/');
  await expect(search).toBeFocused();
  await expect(shortcuts.locator('section h3')).toHaveText(['Common', 'Edit', 'Find and navigate', 'View and zoom', 'Review', 'File rail']);
  await expect(shortcuts.locator('kbd')).toHaveCount(latexShortcuts.length);
  await search.fill('Ctrl+=');
  const zoomRows = shortcuts.getByRole('listitem');
  await expect(zoomRows).toHaveCount(2);
  await expect(zoomRows.filter({ hasText: 'Zoom in source' })).toContainText('When source has focus');
  await expect(zoomRows.filter({ hasText: 'Zoom in PDF' })).toContainText('When the PDF preview has focus');
  await search.fill('Ctrl+Z');
  const undoRows = shortcuts.getByRole('listitem');
  await expect(undoRows).toHaveCount(2);
  await expect(undoRows.filter({ hasText: 'When source has focus' })).toContainText('Undo edit');
  await expect(undoRows.filter({ hasText: 'When the PDF preview has focus' })).toContainText('Undo edit');
  await search.fill('Ctrl+Space');
  await expect(shortcuts.getByRole('listitem').filter({ hasText: 'Show source completions' })).toContainText('When source has focus');
  await search.fill('Ctrl+/');
  await expect(shortcuts.getByRole('listitem').filter({ hasText: 'Toggle TeX comment' })).toContainText('When source has focus');
  await search.fill('File rail');
  const fileRows = shortcuts.getByRole('listitem');
  await expect(fileRows).toHaveCount(6);
  await expect(fileRows.filter({ hasText: 'When a file or folder has focus' })).toHaveCount(5);
  await expect(fileRows.filter({ hasText: 'Close file actions' })).toContainText('When file actions are open');
  await shortcuts.screenshot({ path: testInfo.outputPath('keyboard-shortcuts-file-rail.png') });
  await search.fill('Ctrl+s');
  await expect(shortcuts.locator('kbd')).toHaveText(['Ctrl+S']);
  await expect(shortcuts.getByText('Save draft and compile')).toBeVisible();
  expect(await dispatchKey(search, { key: 'j', ctrlKey: true })).toBe(false);
  await page.keyboard.press('Escape');
  await expect(editor).toBeFocused();
  expect(await editor.locator('.cm-line').allTextContents()).toEqual(initialSource);
  await editor.press('Control+Home');
  await editor.press('Control+/');
  await expect(editor.locator('.cm-line').first()).toHaveText(/^%/u);
  await editor.press('Control+/');
  expect(await editor.locator('.cm-line').allTextContents()).toEqual(initialSource);

  const help = page.getByRole('dialog', { name: 'Help', exact: true });
  const helpButton = page.locator('.latex-topbar').getByRole('button', { name: 'Help', exact: true });
  await helpButton.click();
  const shortcutButton = help.getByRole('button', { name: 'Keyboard shortcuts', exact: true });
  await shortcutButton.click();
  await expect(search).toBeFocused();
  await testInfo.attach('keyboard-shortcuts', { body: await shortcuts.screenshot(), contentType: 'image/png' });
  await page.keyboard.press('Escape');
  await expect(shortcutButton).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(help).toBeHidden();
  await expect(helpButton).toBeFocused();

  await editor.press('Alt+/');
  const finder = page.getByRole('dialog', { name: 'Find LaTeX tools', exact: true });
  await finder.getByRole('combobox', { name: 'Search tools' }).fill('compile project');
  await expect(finder.getByRole('option', { name: 'Compile project', exact: true })).toHaveAttribute('aria-keyshortcuts', 'Control+Enter Control+S');
  await page.keyboard.press('Escape');
  await editor.press('Control+j');
  const review = page.getByRole('dialog', { name: 'Review comments', exact: true });
  await expect(review).toBeVisible();
  const reviewClose = review.getByRole('button', { name: 'Close dialog', exact: true });
  await expect(reviewClose).toBeFocused();
  await expect(reviewClose).toHaveAttribute('data-action-tooltip-active', 'true');
  await page.keyboard.press('Escape');
  await expect(reviewClose).not.toHaveAttribute('data-action-tooltip-active');
  await expect(review).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(review).toBeHidden();
  await editor.press('Control+Shift+f');
  const projectSearch = page.locator('.latex-rail').getByRole('region', { name: 'Find in project', exact: true });
  await expect(projectSearch.getByRole('button', { name: 'Find', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(projectSearch).toBeHidden();
  await expect(editor).toBeFocused();
  await editor.press('Control+Shift+h');
  await expect(projectSearch.getByRole('button', { name: 'Replace', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(projectSearch).toBeHidden();
  await expect(editor).toBeFocused();

  const ordinaryInput = page.getByRole('textbox', { name: 'PDF page number', exact: true });
  await expect(ordinaryInput).toBeEnabled();
  expect(await dispatchKey(ordinaryInput, { key: 'j', ctrlKey: true })).toBe(false);
  expect(await dispatchKey(editor, { key: 'Enter', ctrlKey: true, isComposing: true })).toBe(false);
  expect(await dispatchKey(editor, { key: 'Enter', ctrlKey: true, keyCode: 229 })).toBe(false);
  expect(await dispatchKey(editor, { key: '@', code: 'KeyQ', ctrlKey: true, altKey: true })).toBe(false);
  await page.keyboard.insertText('@');
  await expect(editor).toContainText('@');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);

  const source = (label) => ['\\documentclass{article}', '\\begin{document}', label, '\\end{document}'].join('\n');
  async function writeSource(label) {
    await editor.press('Control+a');
    await page.keyboard.insertText(source(label));
    await expect(page.locator('.latex-editor-footer [data-status-item=sync]')).toHaveAttribute('data-save-state', 'saved');
  }
  async function seePrinted(label) {
    await expect(page.locator('.latex-paper .textLayer').getByText(label, { exact: true })).toBeVisible({ timeout: 65_000 });
    await expect(page.getByRole('button', { name: 'Compile', exact: true })).toBeEnabled();
  }
  await writeSource('Printed using save');
  await page.evaluate(() => {
    function read(event) {
      if (event.key.toLowerCase() !== 's' || !event.ctrlKey) return;
      document.body.dataset.saveShortcutPrevented = String(event.defaultPrevented);
      window.removeEventListener('keydown', read);
    }
    window.addEventListener('keydown', read);
  });
  await editor.press('Control+s');
  await expect(page.locator('body')).toHaveAttribute('data-save-shortcut-prevented', 'true');
  await expect(page.getByText('Draft saved automatically in this browser. Ctrl+S also compiles.', { exact: true })).toBeVisible();
  await seePrinted('Printed using save');

  await writeSource('Printed using enter');
  const before = await editor.locator('.cm-line').allTextContents();
  await editor.press('Control+Enter');
  await seePrinted('Printed using enter');
  expect(await editor.locator('.cm-line').allTextContents()).toEqual(before);
});

test('runs the scoped file, pane and PDF history shortcuts on their actual focus targets', async ({ page, baseURL }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const editor = page.locator('.cm-content');
  const stage = page.locator('.latex-stage');
  await editor.press('F6');
  await expect(stage).toBeFocused();
  await page.keyboard.press('Shift+F6');
  await expect(editor).toBeFocused();

  const bibliography = page.locator('[data-tree-path="references.bib"]');
  const row = bibliography.locator('[data-tree-select]');
  const actions = bibliography.locator('.latex-tree-more');
  const rename = page.getByRole('dialog', { name: 'Rename file', exact: true });
  const remove = page.getByRole('dialog', { name: 'Delete this file?', exact: true });
  await editor.press('F2');
  await expect(rename).toBeHidden();
  await row.press('F2');
  await expect(rename.getByRole('textbox')).toHaveValue('references.bib');
  await rename.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.locator('[data-tree-path="main.tex"] [data-tree-select]').press('Delete');
  await expect(remove).toBeHidden();
  await row.press('Delete');
  await expect(remove).toBeVisible();
  await remove.getByRole('button', { name: 'Cancel', exact: true }).click();
  await actions.click();
  const renameAction = bibliography.getByRole('button', { name: 'Rename', exact: true });
  await expect(renameAction).toBeVisible();
  await renameAction.press('Escape');
  await expect(renameAction).toBeHidden();
  await expect(actions).toBeFocused();

  const separator = page.getByRole('separator', { name: 'Resize source and PDF', exact: true });
  const min = Number(await separator.getAttribute('aria-valuemin'));
  const max = Number(await separator.getAttribute('aria-valuemax'));
  await separator.press('Home');
  await expect(separator).toHaveAttribute('aria-valuenow', String(min));
  await separator.press('Shift+ArrowRight');
  await expect(separator).toHaveAttribute('aria-valuenow', String(min + 64));
  await separator.press('ArrowLeft');
  await expect(separator).toHaveAttribute('aria-valuenow', String(min + 48));
  await separator.press('End');
  await expect(separator).toHaveAttribute('aria-valuenow', String(max));
  await separator.press('Enter');
  await expect(editor).toBeHidden();
  await expect(separator).toBeFocused();
  await separator.press('Enter');
  await expect(editor).toBeVisible();
  await expect(row).toBeVisible();

  const marker = '% Preview history marker';
  await editor.press('Home');
  await page.keyboard.insertText(marker + '\n');
  await expect(editor).toContainText(marker);
  // At the minimum PDF width, history uses More so it doesn't displace zoom or download.
  const previewMore = page.locator('.latex-preview-more');
  await previewMore.locator('summary').press('Enter');
  await expect(previewMore.getByRole('button', { name: 'Undo PDF edit', exact: true })).toBeEnabled();
  await previewMore.locator('summary').press('Enter');
  await expect(previewMore).not.toHaveAttribute('open', '');
  await expect(stage).toHaveAttribute('aria-keyshortcuts', /\bPageUp\b/);
  await expect(stage).not.toHaveAttribute('aria-keyshortcuts', /Control\+Z/);
  const pageNumber = page.getByRole('textbox', { name: 'PDF page number', exact: true });
  expect(await dispatchKey(pageNumber, { key: 'z', ctrlKey: true })).toBe(false);
  await expect(editor).toContainText(marker);
  await stage.press('Control+z');
  await expect(editor).not.toContainText(marker);
  await stage.press('Control+Shift+z');
  await expect(editor).toContainText(marker);
});

test('renders the Arabic shortcut table with the macOS chords and uses source history', async ({ page, baseURL }, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'macOS' } });
  });
  await openWithExample(page, new URL('latex/?lang=ar', baseURL).href);
  const editor = page.locator('.cm-content');
  const shortcuts = page.locator('dialog.latex-shortcut-dialog');
  const search = shortcuts.getByRole('searchbox');
  await editor.press('Meta+Shift+/');
  await expect(search).toBeFocused();
  await expect(shortcuts.locator('h3').last()).toHaveText('لوحة الملفات');
  await expect(shortcuts.locator('kbd[dir="ltr"]')).toHaveCount(latexShortcuts.filter(({ mac }) => mac).length);
  await expect(shortcuts.locator('kbd').filter({ hasText: '⌘+S' }).first()).toBeVisible();
  expect(await shortcuts.evaluate((dialog) => getComputedStyle(dialog).direction)).toBe('rtl');
  await search.fill('لوحة الملفات');
  await expect(shortcuts.getByRole('listitem')).toHaveCount(6);
  await shortcuts.screenshot({ path: testInfo.outputPath('keyboard-shortcuts-ar-mac.png') });
  await search.fill('⌘+S');
  await expect(shortcuts.locator('kbd')).toHaveText(['⌘+S']);
  await page.keyboard.press('Escape');
  await expect(editor).toBeFocused();

  const marker = '% Keyboard history marker';
  await editor.press('Home');
  await page.keyboard.insertText(marker + '\n');
  await expect(editor).toContainText(marker);
  await editor.press('Meta+z');
  await expect(editor).not.toContainText(marker);
  await editor.press('Meta+Shift+z');
  await expect(editor).toContainText(marker);
});
