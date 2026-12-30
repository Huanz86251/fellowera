import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { BlobReader, BlobWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { toolHref } from '../../src/app/web-locales.js';
import { makeExcel } from '../../src/spreadsheet/ooxml.js';

const button = (where, name) => where.getByRole('button', { name, exact: true });
const macroType = 'application/vnd.ms-excel.sheet.macroEnabled.12';

async function macroSpecimen() {
  const workbook = await makeExcel({ name: 'Dispatch.xlsx', rows: [[{ type: 's', raw: '007' }]], width: 1 });
  const reader = new ZipReader(new BlobReader(workbook.blob));
  const writer = new ZipWriter(new BlobWriter(macroType));
  try {
    for (const entry of await reader.getEntries()) {
      let bytes = await entry.getData(new Uint8ArrayWriter());
      if (entry.filename === '[Content_Types].xml') {
        const text = new TextDecoder().decode(bytes).replace(
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
          'application/vnd.ms-excel.sheet.macroEnabled.main+xml',
        ).replace('</Types>', '<Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>');
        bytes = new TextEncoder().encode(text);
      } else if (entry.filename === 'xl/_rels/workbook.xml.rels') {
        const text = new TextDecoder().decode(bytes).replace('</Relationships>',
          '<Relationship Id="rIdVba" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/></Relationships>');
        bytes = new TextEncoder().encode(text);
      }
      await writer.add(entry.filename, new Uint8ArrayReader(bytes));
    }
  } finally { await reader.close(); }
  await writer.add('xl/vbaProject.bin', new Uint8ArrayReader(new TextEncoder().encode('Inert preservation fixture')));
  return Buffer.from(await (await writer.close()).arrayBuffer());
}

test('opens a large CSV as a selected read-only prefix and downloads the full original', async ({ page }) => {
  test.setTimeout(60_000);
  const input = Buffer.from('\uFEFFid,code,note,status\r\n' + 'sample,007,front,on\r\n'.repeat(998) +
    'edge,0009,"one, two\r\nthree",on\r\n' + 'tail,4,5,6\n'.repeat(399_000));
  await page.goto('./csv-viewer-en.html');
  await page.getByLabel('Choose CSV or TSV file', { exact: true }).setInputFiles({
    name: 'inventory.CSV', mimeType: 'text/csv', buffer: input,
  });
  const recovery = page.getByRole('dialog', { name: 'Open a read-only preview', exact: true });
  await expect(recovery).toContainText('1,500,000 populated cells');
  const rows = recovery.getByRole('combobox', { name: 'Rows to preview', exact: true });
  await expect(rows).toHaveValue('1000');
  await expect(rows.locator('option')).toHaveText(['1,000', '10,000', '50,000']);
  await rows.selectOption('10000');
  await button(recovery, 'Preview').click();

  await expect(page.getByText('Read-only preview · First 10,000 rows opened', { exact: true })).toBeVisible();
  await expect(button(page, 'Export table')).toBeDisabled();
  const address = page.getByRole('textbox', { name: 'Go to cell address', exact: true });
  await address.fill('B1000');
  await address.press('Enter');
  await expect(page.locator('[data-cell="B1000"]')).toContainText('0009');
  await expect(page.locator('.cell-formula')).toBeDisabled();
  const [saved] = await Promise.all([page.waitForEvent('download'), button(page, 'Download original CSV').click()]);
  expect(saved.suggestedFilename()).toBe('inventory.CSV');
  expect(await readFile(await saved.path())).toEqual(input);
});

for (const locale of ['en', 'de']) {
  test(`opens an over-width CSV in read-only preview and keeps its original in ${locale}`, async ({ page }, run) => {
    const line = (first, second, retained, excluded) => [first, second].join(';') + ';'.repeat(16_382) + retained + ';' + excluded;
    const input = Buffer.from([
      line('Auftrag', 'Betrag, EUR', 'Vorschau', 'Original'),
      line('00017', '18,50', 'Letzte sichtbare Spalte', 'Vollständiges Original'),
      line('00042', '07,25', 'Weiter', 'Letzte Spalte'),
    ].join('\r\n'));
    const copy = locale === 'en' ? null : JSON.parse(await readFile(new URL('../../src/app/locales/de.json', import.meta.url), 'utf8'));
    const label = (key) => copy?.messages[key] ?? key;
    const number = new Intl.NumberFormat(locale).format(16_384);
    await page.goto(toolHref(locale === 'de' ? 'csv-to-excel' : 'csv-viewer', locale));
    await page.getByLabel(label('Choose CSV or TSV file'), { exact: true }).setInputFiles({
      name: 'Aufträge.CSV', mimeType: 'text/csv', buffer: input,
    });
    const recovery = page.getByRole('dialog', { name: label('Open a read-only preview'), exact: true });
    await expect(recovery).toContainText(label('This file exceeds the limit of {count} columns for editing. You can preview the first columns and download the original.').replace('{count}', number));
    await button(recovery, label('Preview')).click();
    const message = label('Read-only preview · {rows} rows and first {columns} columns').replace('{rows}', '3').replace('{columns}', number);
    await expect(page.getByText(message, { exact: true })).toBeVisible();
    await expect(page.getByRole('dialog', { name: label('Export table'), exact: true })).toHaveCount(0);
    await expect(page.locator('[data-cell="A2"]')).toHaveText('00017');
    await expect(page.locator('[data-cell="B2"]')).toHaveText('18,50');
    const address = page.getByRole('textbox', { name: label('Go to cell address'), exact: true });
    await address.fill('XFD2');
    await address.press('Enter');
    await expect(page.locator('[data-cell="XFD2"]')).toHaveText('Letzte sichtbare Spalte');
    await expect(button(page, label('Export table'))).toBeDisabled();
    const [saved] = await Promise.all([page.waitForEvent('download'), button(page, label('Download original {name}').replace('{name}', 'CSV')).click()]);
    expect(saved.suggestedFilename()).toBe('Aufträge.CSV');
    expect(await readFile(await saved.path())).toEqual(input);
    await saved.saveAs(run.outputPath('wide-original-' + locale + '.csv'));
  });
}

test('opens a Japanese TSV without a byte-order mark and retains the original bytes', { tag: '@file-compat' }, async ({ page }) => {
  const input = Buffer.from('名称\t数量\n東京\t一\n大阪\t二', 'utf16le');
  await page.goto('./csv-viewer-en.html');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Choose CSV or TSV file').click()]);
  await picker.setFiles({ name: 'cities.tsv', mimeType: 'text/tab-separated-values', buffer: input });
  await expect(page.locator('[data-cell="A2"]')).toHaveText('東京');
  await expect(page.locator('[data-cell="B3"]')).toHaveText('二');
  const [saved] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
  expect(await readFile(await saved.path())).toEqual(input);
});

test('opens validated UTF-16 tabular text from a CSV chooser', async ({ page }) => {
  const input = Buffer.from('\uFEFFCode\tCity\tCount\r\n0017\t東京\t3\r\n0018\t上海\t4\r\n', 'utf16le');
  await page.goto('./csv-viewer-en.html');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Choose CSV or TSV file').click()]);
  expect(await picker.element().getAttribute('accept')).toMatch(/\.txt/u);
  await picker.setFiles({ name: 'dispatch.txt', mimeType: 'text/plain', buffer: input });
  await expect(page.locator('[data-cell="A2"]')).toHaveText('0017');
  await expect(page.locator('[data-cell="B2"]')).toHaveText('東京');
  const [saved] = await Promise.all([page.waitForEvent('download'), button(page, 'Download copy').click()]);
  expect(await readFile(await saved.path())).toEqual(input);
});

for (const [locale, query] of [
  ['en'],
  ['pt-br', 'abrir arquivo XLSM online'],
  ['pt-pt', 'abrir ficheiro XLSM no navegador'],
  ['ja', 'XLSMファイルを開く'],
]) {
  test(query ? 'finds localized XLSM viewing and downloads the original in ' + locale :
    'opens XLSM read-only and returns the original package including its VBA part', async ({ page, baseURL }, proof) => {
    const input = await macroSpecimen();
    const viewer = toolHref('excel-viewer', locale);
    const copy = query ? JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8')) : null;
    const label = (key) => copy?.messages[key] ?? key;
    if (query) {
      await page.goto(toolHref(null, locale));
      const search = page.getByRole('searchbox', { name: label('Search tools'), exact: true });
      await search.fill(query);
      const results = page.locator('.home-tool-results').getByRole('link');
      await expect(results).toHaveCount(1);
      await expect(results.first()).toHaveAttribute('href', viewer);
      await search.press('Enter');
      await expect(page).toHaveURL(new URL(viewer, baseURL).href);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(copy.tools['excel-viewer'][0]);
    } else {
      await page.goto(viewer);
    }
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, label('Choose Excel file')).click()]);
    expect(await picker.element().getAttribute('accept')).toMatch(/\.xlsm/u);
    await picker.setFiles({ name: 'Dispatch.XLSM', mimeType: macroType, buffer: input });
    await expect(page.locator('[data-cell="A1"]')).toHaveText('007');
    await expect(button(page, label('Replace'))).toBeDisabled();
    const original = label('Download original {name}').replace('{name}', 'XLSM');
    const [saved] = await Promise.all([page.waitForEvent('download'), button(page, original).click()]);
    expect(saved.suggestedFilename()).toBe('Dispatch.XLSM');
    const output = await readFile(await saved.path());
    expect(output).toEqual(input);
    const archive = new ZipReader(new BlobReader(new Blob([output])));
    try {
      const part = (await archive.getEntries()).find((entry) => entry.filename === 'xl/vbaProject.bin');
      expect(new TextDecoder().decode(await part.getData(new Uint8ArrayWriter()))).toBe('Inert preservation fixture');
    } finally { await archive.close(); }
    if (process.env.STRATA_SAVE_EVIDENCE) await saved.saveAs(proof.outputPath('original.xlsm'));
  });
}
