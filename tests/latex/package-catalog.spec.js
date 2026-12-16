import { expect, test } from '@playwright/test';
import { latexPackageReportFilename } from '../../src/app/web-locales.js';

const visibleSamples = (page) => page.locator('#package-results tbody tr:visible');

test('combines the package name, engine and sample result and resets by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/' + latexPackageReportFilename('en'));
  const search = page.getByRole('searchbox', { name: 'Package or class name' });
  const engine = page.getByLabel('Engine', { exact: true });
  const result = page.getByLabel('Result', { exact: true });
  const total = await page.locator('#package-results tbody tr').count();
  await expect(page.getByRole('status')).toHaveText(`Showing ${total} of ${total} samples`);
  await expect(search).toBeInViewport();

  await search.fill('caption');
  await expect(visibleSamples(page).locator('code')).toHaveText(['caption', 'subcaption']);
  await search.fill('  CAPTION.StY  ');
  await expect(visibleSamples(page).locator('code')).toHaveText(['caption']);
  await search.fill('caption.cls');
  await expect(visibleSamples(page)).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText(/No matching samples/);
  await search.fill('styles/IEEEtran.cls');
  await expect(visibleSamples(page).locator('code')).toHaveText(['IEEEtran']);

  await search.fill('ctex.sty');
  await engine.selectOption('xelatex');
  await result.selectOption('failed');
  await expect(visibleSamples(page)).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText(/No matching samples/);
  await result.selectOption('pdf');
  await expect(visibleSamples(page).locator('code')).toHaveText(['ctex']);
  await expect(visibleSamples(page)).toContainText('PDF verified');
  await search.fill('ctexart.cls');
  await expect(visibleSamples(page).locator('code')).toHaveText(['ctexart']);
  await expect(visibleSamples(page)).toContainText('fontset=none');
  await expect(page.getByRole('table')).toHaveCount(1);
  await expect(page.getByRole('table')).toHaveAccessibleName('XeLaTeX');

  const reset = page.getByRole('button', { name: 'Clear filters' });
  await result.press('Tab');
  await expect(reset).toBeFocused();
  await reset.press('Enter');
  await expect(search).toBeFocused();
  await expect(search).toBeEmpty();
  await expect(engine).toHaveValue('');
  await expect(result).toHaveValue('');
  await expect(visibleSamples(page)).toHaveCount(total);
});

const localizedReports = [
  ['en', 'en', 'Package or class name', 'Requires an external program'],
  ['zh', 'zh-CN', '宏包或文档类名称', '需要外部程序'],
  ['zh-hant', 'zh-Hant', '巨集套件或文件類別名稱', '需要外部程式'],
  ['de', 'de', 'Paket- oder Klassenname', 'Externes Programm erforderlich'],
  ['fr', 'fr', 'Nom du paquet ou de la classe', 'Nécessite un programme externe'],
  ['ja', 'ja', 'パッケージ名または文書クラス名', '外部プログラムが必要'],
  ['es-es', 'es-ES', 'Nombre del paquete o de la clase', 'Requiere un programa externo'],
  ['pt-br', 'pt-BR', 'Nome do pacote ou da classe', 'Requer um programa externo'],
];

for (const [locale, language, label, outcome] of localizedReports) {
  test(`puts the ${locale} lookup before the test notes on a small screen`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto('/' + latexPackageReportFilename(locale));
    await expect(page.getByRole('searchbox', { name: label })).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    const notes = page.locator('details');
    await expect(notes.locator('time')).toBeVisible();
    await expect(notes.locator('p')).not.toBeVisible();
    await notes.locator('summary').click();
    await expect(notes.locator('p')).toContainText('Chromium');
  });

  test(`opens a diagnostic lookup in ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const requests = [];
    page.on('request', (request) => requests.push(request.url()));
    const path = '/' + latexPackageReportFilename(locale);
    await page.goto(path + '#package=minted%2Esty');
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    await expect(page.getByRole('searchbox', { name: label })).toHaveValue('minted.sty');
    await expect(page.locator('#missing-package')).toBeVisible();
    await expect(visibleSamples(page)).toHaveCount(1);
    await expect(visibleSamples(page)).toBeInViewport({ ratio: 1 });
    await expect(visibleSamples(page)).toContainText(outcome);
    await expect(visibleSamples(page)).toContainText('listings');
    expect(requests.every(url => !url.includes('minted'))).toBe(true);
  });
}

test('shows localized guidance and clears an unknown package link on a narrow page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/' + latexPackageReportFilename('zh') + '#package=local-template.cls');
  await expect(page.getByRole('status')).toContainText('没有匹配的样例');
  await expect(page.getByRole('heading', { name: '缺少宏包或文档类？' })).toBeVisible();
  await expect(visibleSamples(page)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await page.getByRole('button', { name: '清除筛选' }).click();
  expect(new URL(page.url()).hash).toBe('');
  await page.reload();
  await expect(page.getByRole('searchbox')).toBeEmpty();
  await expect(page.getByRole('table')).toHaveCount(3);
});

test('keeps the anchored guidance and native tables when the filter script cannot load', async ({ page }) => {
  await page.route('**/latex-package-catalog.js', route => route.abort());
  await page.goto('/' + latexPackageReportFilename('de') + '#missing-package');
  await expect(page.getByRole('heading', { name: 'Fehlt ein Paket oder eine Dokumentklasse?' })).toBeInViewport();
  await expect(page.getByText('Durchsuchen Sie die Tabellen mit der Suchfunktion Ihres Browsers.')).toBeVisible();
  await expect(page.getByRole('searchbox')).toHaveCount(0);
  await expect(page.getByRole('table')).toHaveCount(3);
  await expect(visibleSamples(page)).toHaveCount(await page.locator('#package-results tbody tr').count());
});
