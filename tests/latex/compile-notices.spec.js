import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { exportProject } from '../../src/latex/archive.js';

test.use({ serviceWorkers: 'block' });

const nativeNotice = /^Package (?:shellesc Warning: Shell escape disabled(?: on input line \d+)?|epstopdf Warning: Shell escape feature is not enabled)\.?$/mu;
const source = (body) => [
  String.raw`\documentclass{article}`,
  String.raw`\usepackage{shellesc,graphicx,epstopdf}`,
  String.raw`\begin{document}`, body, String.raw`\end{document}`, '',
].join('\n');

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const status = (page) => page.locator('.latex-editor-footer .latex-diagnostics-count');
const statusWait = { timeout: 85_000 };

async function compile(page, body, language = 'en', assets = {}) {
  const chinese = language === 'zh';
  const archive = await exportProject({ files: { 'main.tex': source(body), ...assets }, main: 'main.tex', engine: 'pdflatex' });
  await page.goto('latex/?lang=' + language);
  await page.getByLabel(chinese ? '选择 LaTeX 项目' : 'Choose LaTeX project', { exact: true }).setInputFiles({
    name: 'compile-notices.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
  });
  await expect(page.locator('.latex-source .cm-content')).toHaveAttribute('aria-label', 'main.tex');
  await button(page, chinese ? '编译' : 'Compile').click();
  return page.getByRole('region', { name: chinese ? '编译诊断' : 'Compile diagnostics', exact: true });
}

async function rawLog(panel) {
  await button(panel, 'Raw log').click();
  const region = panel.getByRole('region', { name: /^(Original compile log|Compile log tail)$/u });
  await expect(region).toBeVisible();
  const log = await region.textContent();
  await button(panel, 'Show diagnostics').click();
  return log;
}

test('a successful native PDF with only optional shell notices has zero warnings', async ({ page }, evidence) => {
  const panel = await compile(page, 'The document has no source warnings.');
  await expect(page.locator('.latex-preview-footer [role="status"]')).toContainText('Compiled', statusWait);
  await status(page).click();
  const log = await rawLog(panel);
  expect(log).toMatch(/Output written on main\.pdf \(1 page, [1-9]\d* bytes\)/u);
  await writeFile(evidence.outputPath('native-success.log'), log);
  await expect(status(page)).toContainText(/Errors · 0.*Warnings · 0/u);
  await expect(panel.locator('.latex-issue.warning')).toHaveCount(0);
  const notices = panel.getByText('Compiler notices · 2', { exact: true });
  await expect(notices).toBeVisible();
  const disclosure = notices.locator('..');
  await expect(disclosure).not.toHaveAttribute('open');
  await expect(disclosure.getByRole('region')).toHaveCount(0);
  await notices.click();
  const messages = await disclosure.getByRole('region').textContent();
  expect(messages.split('\n')).toHaveLength(2);
  expect(messages).toMatch(nativeNotice);
  expect(messages).toContain('Package shellesc Warning: Shell escape disabled');
  expect(messages).toContain('Package epstopdf Warning: Shell escape feature is not enabled.');
  await writeFile(evidence.outputPath('native-notices.txt'), messages);
});

test('undefined references, box warnings and a distinct shell warning stay actionable', async ({ page }, evidence) => {
  const panel = await compile(page, String.raw`Unresolved: \ref{tab:not-defined}.
\hbox to 1pt{The box is deliberately wider than one point.}
\PackageWarning{shellesc}{Shell escape disabled; this fixture needs a converted figure}`);
  await expect(page.locator('.latex-preview-footer [role="status"]')).toContainText('Compiled', statusWait);
  await status(page).click();
  const log = await rawLog(panel);
  expect(log).toMatch(/Output written on main\.pdf/u);
  await writeFile(evidence.outputPath('native-mixed.log'), log);
  await expect(panel.locator('.latex-issue.warning').filter({ hasText: 'tab:not-defined' })).toBeVisible();
  await expect(panel.locator('.latex-issue.warning').filter({ hasText: 'Overfull' })).toBeVisible();
  await expect(panel.locator('.latex-issue.warning').filter({ hasText: 'this fixture needs a converted figure' })).toBeVisible();
  await expect(panel.getByText('Compiler notices · 2', { exact: true })).toBeVisible();
  await expect(status(page)).toContainText(/Errors · 0.*Warnings · 4/u);
  await expect(panel.locator('.latex-issue.warning')).toHaveCount(4);
});

test('the optional shell notice does not hide a build-stopping error', async ({ page }, evidence) => {
  const panel = await compile(page, String.raw`A report with \anUndefinedNativeCommand.`);
  await expect(panel.locator('.latex-issue.error')).toContainText('Undefined control sequence.');
  const log = await rawLog(panel);
  await writeFile(evidence.outputPath('native-failure.log'), log);
  expect(log).toMatch(nativeNotice);
  await expect(status(page)).toContainText(/Errors · 1.*Warnings · 0/u);
  await expect(panel.getByText(/^Compiler notices · [1-9]/u)).toBeVisible();
});


test('the Chinese workbench localizes the optional notice label while preserving the native message', async ({ page }) => {
  const panel = await compile(page, 'A one-page document.', 'zh');
  await expect(page.locator('.latex-preview-footer [role="status"]')).toContainText('编译完成', statusWait);
  await status(page).click();
  await expect(status(page)).toContainText(/错误 · 0.*警告 · 0/u);
  const notices = panel.getByText(/^编译提示 · [1-9]/u);
  await expect(notices).toBeVisible();
  await notices.click();
  const raw = panel.getByRole('region', { name: '编译提示', exact: true });
  await expect(raw).toHaveAttribute('lang', 'en');
  await expect(raw).toContainText(nativeNotice);
});


test('a missing converted EPS reports the real graphics error and keeps the native timestamp in the log', async ({ page }, evidence) => {
  const figure = '%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 100 100\n0 0 moveto 80 80 lineto stroke\nshowpage\n%%EOF\n';
  const panel = await compile(page, String.raw`The embedded figure is \includegraphics{chart.eps}.`, 'en', { 'chart.eps': figure });
  const errors = panel.locator('.latex-issue.error');
  await expect(errors).toHaveCount(1);
  await expect(errors).toContainText(/chart-eps-converted-to\.pdf.*not found/u);
  await expect(status(page)).toContainText(/Errors · 1.*Warnings · 0/u);
  const log = await rawLog(panel);
  expect(log).toMatch(/^\(epstopdf\)[ \t]+date: \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/mu);
  expect(log).toMatch(/Package pdftex\.def Error: File .*chart-eps-converted-to\.pdf.*not found/u);
  await writeFile(evidence.outputPath('native-eps-failure.log'), log);
});
