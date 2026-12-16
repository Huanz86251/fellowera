import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { exportProject } from '../../src/latex/archive.js';

test.use({ serviceWorkers: 'block' });

const text = (source) => '\\documentclass{article}\n\\begin{document}\n' + source + '\n\\end{document}\n';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const change = async (page, editor, source) => {
  await page.evaluate(value => navigator.clipboard.writeText(value), source);
  await editor.press('Control+a');
  await editor.press('Control+v');
  // Verify the complete multi-line manuscript before evaluating the compiler.
  await expect.poll(async () => (await editor.locator('.cm-line').allTextContents()).join('\n')).toBe(source);
};

test('suggests a changed magic comment and switches from one localized Chinese engine diagnosis', async ({ page, baseURL }, evidence) => {
  test.setTimeout(240_000);
  await page.context().grantPermissions(['clipboard-write'], { origin: new URL(baseURL).origin });
  const initial = text('Original article.');
  const archive = await exportProject({ main: 'main.tex', engine: 'pdflatex', files: { 'main.tex': initial } });
  await page.goto(new URL('latex/?lang=zh', baseURL).href);
  await page.getByLabel('选择 LaTeX 项目', { exact: true }).setInputFiles({
    name: 'engine-diagnostic-study.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
  });
  const editor = page.locator('.latex-source .cm-content');
  await expect(editor).toHaveAttribute('aria-label', 'main.tex');
  const skipTour = page.locator('.latex-editor-tour-skip');
  if (await skipTour.isVisible()) await skipTour.click();
  const engine = page.locator('[data-status-item="engine"]');
  const advisory = page.locator('[data-compile-engine-suggestion]');
  const issues = page.getByRole('region', { name: '编译诊断', exact: true });
  const errorRows = issues.locator('.latex-issue.error');
  const pdf = page.locator('.latex-preview .latex-paper[data-rendered=true] .textLayer');
  const switchXe = button(page, '切换到 XeLaTeX');

  async function chooseEngine(selected) {
    await engine.click();
    const settings = page.getByRole('dialog', { name: '编译设置', exact: true });
    await settings.getByRole('combobox', { name: '编译器', exact: true }).selectOption(selected);
    await button(settings, '完成').click();
  }

  async function originalLog() {
    await button(issues, '查看原始日志').click();
    const raw = issues.getByRole('region', { name: '原始编译日志', exact: true });
    const download = page.waitForEvent('download');
    await button(issues, '下载编译日志').click();
    const saved = await download;
    const transcript = await readFile(await saved.path(), 'utf8');
    expect(transcript).toBe(await raw.textContent());
    await button(issues, '结构化诊断').click();
    return transcript;
  }

  await expect(advisory).toHaveCount(0);
  await change(page, editor, '% !TEX program = lualatex\n' + initial);
  await expect(advisory).toContainText('源码指定使用 LuaLaTeX');
  await change(page, editor, '% !TEX program = xelatex\n' + text('The engine followed the edited declaration.'));
  await expect(advisory).toContainText('源码指定使用 XeLaTeX');
  await expect(engine).toContainText('pdfLaTeX');
  await expect(switchXe).toHaveCount(1);
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(switchXe).toBeInViewport();
  const switchBounds = await advisory.boundingBox();
  expect(switchBounds.x + switchBounds.width).toBeLessThanOrEqual(360);
  await page.screenshot({ path: evidence.outputPath('magic-comment-narrow.png') });
  await page.setViewportSize({ width: 1440, height: 900 });
  await switchXe.press('Enter');
  await expect(pdf).toContainText('The engine followed the edited declaration.', { timeout: 85_000 });
  await expect(engine).toContainText('XeLaTeX');
  await expect(advisory).toHaveCount(0);
  await expect(editor).toContainText('% !TEX program = xelatex');

  await chooseEngine('pdflatex');
  const ctex = '\\documentclass{ctexart}\n\\begin{document}\n中文稿件稳定。\n\\end{document}\n';
  await change(page, editor, ctex);
  await expect(advisory).toContainText('这份稿建议使用 XeLaTeX');
  await button(page, '编译').click();
  await expect(errorRows).toHaveCount(1, { timeout: 85_000 });
  await expect(errorRows.first()).toContainText('pdfLaTeX 无法使用这份稿件的 CTeX 字体配置');
  await expect(switchXe).toHaveCount(1);
  await expect(advisory).toHaveCount(0);
  const ctexLog = await originalLog();
  expect(ctexLog).toMatch(/Critical Class ctexart Error: CTeX fontset/u);
  await page.screenshot({ path: evidence.outputPath('ctex-diagnosis.png') });
  await switchXe.click();
  await expect(pdf).toContainText('中文稿件稳定。', { timeout: 85_000 });

  await chooseEngine('pdflatex');
  const unicode = '\\documentclass{article}\n\\usepackage{iftex}\n\\ifXeTeX\n\\usepackage{ctex}\n\\fi\n' +
    '\\begin{document}\n预报模型，观测结果。\n\\end{document}\n';
  await change(page, editor, unicode);
  await button(page, '编译').click();
  await expect(errorRows.first()).toContainText('检测到中文字符，pdfLaTeX 无法直接编译', { timeout: 85_000 });
  await expect(button(issues, '收集更多错误')).toBeDisabled({ timeout: 85_000 });
  await expect(errorRows).toHaveCount(1);
  await expect(switchXe).toHaveCount(1);
  const unicodeLog = await originalLog();
  expect((unicodeLog.match(/LaTeX Error: Unicode character/g) ?? []).length).toBeGreaterThan(3);
  await page.screenshot({ path: evidence.outputPath('folded-unicode-diagnosis.png') });
  await switchXe.click();
  await expect(pdf).toContainText('预报模型，观测结果。', { timeout: 85_000 });
  await expect(engine).toContainText('XeLaTeX');
  await expect(editor).toContainText('预报模型，观测结果。');
  await expect(switchXe).toHaveCount(0);
});
