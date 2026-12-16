import { expect, test } from '@playwright/test';
import { exportProject } from '../../src/latex/archive.js';
import { tableSource } from '../../src/latex/authoring.js';
import { createWorksheetLink, worksheetLinkLine } from '../../src/latex/worksheetTable.js';
import { localVersionsAction, openWithExample } from './start-project.mjs';

const main = 'paper.tex';
const manuscript = (body) => ['\\documentclass{article}', '\\begin{document}', body, '\\end{document}', ''].join('\n');

async function openProject(page, baseURL, language, filePicker, files) {
  await openWithExample(page, new URL('latex/?lang=' + language, baseURL).href);
  const zip = await exportProject({ main, files, engine: 'pdflatex' }, []);
  await page.getByLabel(filePicker, { exact: true }).setInputFiles({
    name: 'recovery.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()),
  });
  const source = page.locator('.latex-source .cm-content');
  await expect(source).toHaveAttribute('aria-label', main);
  return source;
}

const button = (scope, name) => scope.getByRole('button', { name, exact: true });

test('localizes Polish worksheet changes and confirms plural row removal', async ({ page, baseURL }, evidence) => {
  const baseline = [['Site', 'Reading'], ['Sample A', '10'], ['Sample B', '20'],
    ['Sample C', '30'], ['Sample D', '40'], ['Sample E', '50'], ['Sample F', '60']];
  const baselinePath = 'data/records.csv';
  const link = await createWorksheetLink(baselinePath, {
    sheets: [{ name: 'records' }], index: 0, rows: baseline, range: 'A1:B7', fullRange: 'A1:B7',
  }, 0);
  const edited = baseline.map((row, index) => index === 1 ? [row[0], '99'] : row);
  const source = await openProject(page, baseURL, 'pl-PL', 'Wybierz projekt LaTeX', {
    [main]: manuscript(tableSource(edited, 'Measurements', '', true, false, false, worksheetLinkLine(link))),
    [baselinePath]: baseline.map(row => row.join(',')).join('\n') + '\n',
  });
  await source.locator('.cm-line').filter({ hasText: 'Sample A' }).click();
  await page.getByLabel('Akcje pliku', { exact: true }).click();
  await button(page, 'Edytuj tabelę przy kursorze').click();
  const table = page.getByRole('dialog', { name: 'Edytuj tabelę', exact: true });
  await button(table, 'Odśwież z połączonego arkusza').click();
  const update = page.getByRole('dialog', { name: 'Odśwież powiązaną tabelę', exact: true });
  await page.setViewportSize({ width: 390, height: 700 });
  await update.getByLabel('Plik zaktualizowanego skoroszytu', { exact: true }).setInputFiles({
    name: 'revised.csv', mimeType: 'text/csv', buffer: Buffer.from('Site,Reading\nSample A,11\nSample B,22\nSample C,33\n'),
  });
  const changes = update.getByRole('region', { name: 'Zmiany w arkuszu', exact: true });
  const caption = '3 zmienione komórki · 1 konflikt z manuskryptem · 0 dodanych wierszy · 3 usunięte wiersze';
  await expect(changes.getByRole('status')).toHaveText(caption);
  const removal = changes.getByRole('checkbox', { name: 'Potwierdzam usunięcie 3 wskazanych wierszy', exact: true });
  const preview = button(update, 'Podgląd PDF');
  await expect(preview).toBeDisabled();
  await removal.check();
  await expect(preview).toBeEnabled();
  await update.screenshot({ path: evidence.outputPath('worksheet-review.png') });
  await preview.click();
  const trial = page.getByRole('dialog', { name: 'Podgląd aktualizacji z arkusza', exact: true });
  await expect(trial.getByText(caption, { exact: true })).toBeVisible();
  const apply = button(trial, 'Zastosuj aktualizację z arkusza');
  await expect(apply).toBeEnabled({ timeout: 60_000 });
  await apply.click();
  await expect(trial).toBeHidden();
  await expect(source).toContainText('Sample A & 99');
  await expect(source).toContainText('Sample C & 33');
  await expect(source).not.toContainText('Sample D');
});

test('reports a historical file and current folder collision in Spanish', async ({ page, baseURL }, evidence) => {
  const savedPath = 'Notas.tex';
  const folderPath = 'notas.TEX';
  const source = await openProject(page, baseURL, 'es', 'Elige un proyecto de LaTeX', {
    [main]: manuscript('Current draft.'),
    [savedPath]: 'Historical source.',
  });
  const versions = page.getByRole('dialog', { name: 'Versiones locales', exact: true });
  const version = 'Antes de reorganizar';
  await (await localVersionsAction(page, 'Versiones locales')).click();
  await versions.getByLabel('Nombre de la versión', { exact: true }).fill(version);
  await button(versions, 'Guardar la versión actual').click();
  const saved = versions.getByRole('group', { name: version, exact: true });
  await expect(saved).toBeVisible();
  await page.keyboard.press('Escape');
  await button(page, savedPath).click();
  await page.getByLabel('Acciones del archivo', { exact: true }).click();
  await button(page, 'Eliminar archivo').click();
  const deletion = page.getByRole('dialog', { name: '¿Quieres eliminar este archivo?', exact: true });
  await button(deletion, 'Eliminar archivo').click();
  await expect(button(page, savedPath)).toHaveCount(0);
  await button(page.locator('.latex-file-tree-toolbar'), 'Nueva carpeta').click();
  const create = page.getByRole('dialog', { name: 'Nueva carpeta', exact: true });
  await create.getByRole('textbox').fill(folderPath);
  await button(create, 'Crear carpeta').click();
  const folder = page.locator('[data-tree-path="notas.TEX"]');
  await expect(folder).toBeVisible();

  await (await localVersionsAction(page, 'Versiones locales')).click();
  await button(saved, 'Comparar y restaurar').click();
  const bringBack = versions.getByRole('checkbox', { name: 'Recuperar este archivo', exact: true });
  await bringBack.check();
  await button(versions, 'Revisar la restauración (1)').click();
  const conflict = versions.getByRole('alert');
  await expect(conflict).toHaveText('Un archivo y una carpeta tienen la misma ruta «notas.TEX».');
  await expect(conflict.locator('bdi')).toHaveText(folderPath);
  await expect(bringBack).toBeChecked();
  await expect(button(versions, 'Confirmar restauración')).toHaveCount(0);
  await versions.screenshot({ path: evidence.outputPath('version-path-conflict.png') });
  await page.keyboard.press('Escape');
  await expect(folder).toBeVisible();
  await expect(button(page, savedPath)).toHaveCount(0);
  await expect(source).toContainText('Current draft.');
});
