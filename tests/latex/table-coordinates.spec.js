import { expect, test } from '@playwright/test';

const manuscript = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\begin{tabular}{lll}',
  '\\multicolumn{2}{c}{Combined reading} & Group \\\\',
  'First reading & 10 & dry \\\\',
  'Second reading & 18 & wet \\\\',
  '\\end{tabular}',
  '\\end{document}',
  '',
].join('\n');

for (const sample of [
  { lang: 'de', tag: 'de', edit: 'Tabelle an der Cursorposition bearbeiten',
    span: 'Zeile 1, Spalten 1 bis 2', position: 'Zeile 2, Spalte 2', adjacent: 'Zeile 2, Spalte 3' },
  { lang: 'fr', tag: 'fr', edit: 'Modifier le tableau à la position du curseur',
    span: 'Ligne 1, colonnes 1 à 2', position: 'Ligne 2, colonne 2', adjacent: 'Ligne 2, colonne 3' },
  { lang: 'ja', tag: 'ja', edit: 'カーソル位置の表を編集',
    span: '1行 1〜2列', position: '2行 2列', adjacent: '2行 3列' },
  { lang: 'ar', tag: 'ar', edit: 'تحرير الجدول عند المؤشر',
    span: 'الصف 1، الأعمدة من 1 إلى 2', position: 'الصف 2، العمود 2', adjacent: 'الصف 2، العمود 3' },
]) {
  test('localizes native table coordinates and pastes into the named cells in ' + sample.lang, async ({ page, baseURL }) => {
    await page.goto(new URL('latex/?lang=' + sample.lang, baseURL).href);
    await expect(page.locator('html')).toHaveAttribute('lang', sample.tag);
    const digits = await page.evaluate(() => {
      const format = new Intl.NumberFormat(document.documentElement.lang);
      return [0, 1, 2, 3].map(number => format.format(number));
    });
    const coordinates = value => value.replace(/[0-3]/gu, digit => digits[Number(digit)]);
    await page.locator('input.latex-project-picker[accept=".zip,.tex"]').setInputFiles({
      name: 'Coordinate check.tex', mimeType: 'text/plain', buffer: Buffer.from(manuscript),
    });
    const source = page.locator('.latex-source .cm-content');
    const tableLine = source.locator('.cm-line').filter({ hasText: 'First reading' });
    await tableLine.click({ position: { x: 8, y: 8 } });
    const actions = page.locator('.latex-file-actions');
    await actions.locator('summary').press('Enter');
    await actions.getByRole('button', { name: sample.edit, exact: true })
      .or(actions.getByRole('button', { name: 'Edit table at cursor', exact: true })).click();

    const dialog = page.locator('dialog.latex-native-table-dialog');
    await expect(dialog).toBeVisible();
    const fields = dialog.getByRole('textbox');
    const labels = await fields.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')));
    console.log('native-table-labels ' + JSON.stringify({ lang: sample.lang, labels }));
    expect(labels).toContain(coordinates(sample.span));
    const start = dialog.getByRole('textbox', { name: coordinates(sample.position), exact: true });
    await expect(start).toHaveValue('10');
    const adjacent = dialog.getByRole('textbox', { name: coordinates(sample.adjacent), exact: true });
    await expect(adjacent).toHaveValue('dry');
    await start.evaluate(element => {
      const clipboard = new DataTransfer();
      clipboard.setData('text/plain', '0021\twet');
      element.dispatchEvent(new ClipboardEvent('paste', {
        clipboardData: clipboard, bubbles: true, cancelable: true, composed: true,
      }));
    });
    await expect(start).toHaveValue('0021');
    await expect(adjacent).toHaveValue('wet');
    await expect(dialog.getByRole('textbox', { name: coordinates(sample.span), exact: true })).toHaveValue('Combined reading');

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(tableLine).toContainText('10 & dry');
    await expect(source).not.toContainText('0021');
  });
}
