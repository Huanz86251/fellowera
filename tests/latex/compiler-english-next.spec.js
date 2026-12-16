import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { exportProject } from '../../src/latex/archive.js';

// Copy feedback can coexist with the diagnostic collection and filter statuses.
function expectCopyReceipt(panel, message) {
  return expect(panel.getByRole('status').filter({ hasText: message })).toHaveText(message);
}

const localizedDiagnostics = {
  de: {
    import: 'LaTeX-Projekt auswählen', compile: 'Kompilieren', failed: 'Kompilierung fehlgeschlagen',
    panel: 'Kompilierdiagnose', errors: 'Fehler', warnings: 'Warnungen', collect: 'Weitere Fehler sammeln',
    undefinedCommand: 'Undefinierter Befehl',
    search: 'Diagnose durchsuchen', filter: 'Nach Datei filtern', allFiles: 'Alle Dateien',
    noMatch: 'Keine passenden Diagnosemeldungen.', match: (count, total) => count + ' von ' + total + ' Treffern',
    english: 'Diagnose auf Englisch', raw: 'Originalprotokoll', structured: 'Diagnose anzeigen',
    copyDiagnostic: 'Diagnose kopieren', copyAll: 'Alle Fehler als Markdown kopieren',
    copyContext: 'Beim Kopieren können kurze Ausschnitte aus dem beim Kompilieren verwendeten Quelltext enthalten sein.',
  },
  ar: {
    import: 'اختر مشروع LaTeX', compile: 'تجميع', failed: 'تعذّر التجميع',
    panel: 'رسائل التجميع', errors: 'الأخطاء', warnings: 'التحذيرات', collect: 'جمع المزيد من الأخطاء',
    undefinedCommand: 'أمر غير معرّف',
    search: 'البحث في التشخيص', filter: 'التصفية حسب الملف', allFiles: 'جميع الملفات',
    noMatch: 'لا توجد نتائج تشخيص مطابقة.', match: (count, total) => 'المطابقات · ' + count + ' من ' + total,
    english: 'معلومات التشخيص بالإنجليزية', raw: 'السجل الخام', structured: 'إظهار التشخيص',
    copyDiagnostic: 'نسخ التشخيص', copyAll: 'نسخ جميع الأخطاء بصيغة Markdown',
    copyContext: 'قد تتضمن التشخيصات المنسوخة مقتطفات قصيرة من النص المصدري المستخدم في التجميع.',
  },
};

for (const [language, labels] of Object.entries(localizedDiagnostics)) {
  test('localizes compile failure and diagnostics controls in ' + language, async ({ page, baseURL }, info) => {
    const file = 'observation.tex';
    const content = '\\documentclass{article}\n\\begin{document}\n\\MissingRainGauge\n\\MissingRiverMark\n\\end{document}\n';
    await page.goto(new URL('latex/?lang=' + language, baseURL).href);
    await page.getByLabel(labels.import).setInputFiles({ name: file, mimeType: 'text/plain', buffer: Buffer.from(content) });
    await page.getByRole('button', { name: labels.compile, exact: true }).click();

    const panel = page.getByRole('region', { name: labels.panel, exact: true });
    const nativeError = 'Undefined control sequence';
    await expect(panel).toContainText(labels.undefinedCommand, { timeout: 85_000 });
    await expect(page.locator('.latex-preview-footer [role=status]')).toHaveText(labels.failed);
    const number = new Intl.NumberFormat(language).format;
    const counts = (errors) => page.locator('.latex-editor-footer').getByRole('button', {
      name: labels.errors + ' · ' + number(errors) + ' / ' + labels.warnings + ' · ' + number(0), exact: true,
    });
    await expect(counts(1)).toBeVisible();
    await panel.getByRole('button', { name: labels.collect, exact: true }).press('Enter');
    await expect(counts(2)).toBeVisible({ timeout: 85_000 });
    await expect(panel.getByRole('button', { name: file + ':4', exact: true })).toBeVisible();
    await expect(panel.getByLabel(labels.filter).getByRole('option', { name: labels.allFiles })).toHaveCount(1);
    const search = panel.getByRole('searchbox', { name: labels.search });
    await search.fill('DoesNotAppearInTheLog');
    await expect(panel).toContainText(labels.noMatch);
    await expect(panel.getByRole('status')).toHaveText(labels.match(number(0), number(2)));
    await search.clear();
    await panel.getByText(labels.english, { exact: true }).press('Enter');
    const report = panel.getByRole('region', { name: labels.english, exact: true });
    await expect(report).toHaveAttribute('lang', 'en');
    await expect(report).toContainText(nativeError);
    await expect(report).toContainText(file + ':4');
    await panel.getByRole('button', { name: labels.raw, exact: true }).click();
    await expect(panel.locator('pre')).toContainText('\\MissingRainGauge');
    await panel.getByRole('button', { name: labels.structured, exact: true }).click();
    await expect(panel.getByRole('button', { name: file + ':4', exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: labels.copyAll, exact: true })).toHaveAccessibleDescription(labels.copyContext);
    await expect(panel.getByRole('button', { name: labels.copyDiagnostic, exact: true }).first()).toHaveAccessibleDescription(labels.copyContext);
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: info.outputPath('localized-copy-controls.png') });
  });
}

test('keeps a real TeX error, source location and raw log when copying its English diagnostics', async ({ page, context, baseURL }, info) => {
  const address = new URL('latex/?lang=zh', baseURL);
  const file = 'english-diagnostics.tex';
  const content = '\\documentclass{article}\n\\begin{document}\nTest manuscript.\n\\FellowEraMissingCommand\n\\end{document}\n';
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: address.origin });
  await page.goto(address.href);
  await page.getByLabel('选择 LaTeX 项目').setInputFiles({ name: file, mimeType: 'text/plain', buffer: Buffer.from(content) });
  const source = page.locator('.cm-content');
  await expect(source).toHaveAttribute('aria-label', file);
  await page.getByRole('button', { name: '编译', exact: true }).click();

  const panel = page.getByRole('region', { name: '编译诊断', exact: true });
  const code = panel.getByRole('region', { name: '英文诊断', exact: true });
  const nativeError = 'Undefined control sequence';
  const location = file + ':4';
  const localDiagnostics = panel.getByText('本浏览器的诊断', { exact: true });
  const earlierDiagnostics = panel.getByText('本浏览器较早的诊断', { exact: true });
  await expect(panel).toContainText('未定义的命令', { timeout: 85_000 });
  await expect(localDiagnostics).toBeVisible();
  await expect(earlierDiagnostics).toHaveCount(0);
  await expect(panel).toContainText('检查命令拼写和导言区中的宏包。');
  await expect(panel.getByRole('button', { name: '收集更多错误', exact: true })).toBeDisabled({ timeout: 85_000 });
  const independentClipboard = 'The researcher’s separate clipboard selection.';
  await page.evaluate(value => navigator.clipboard.writeText(value), independentClipboard);
  await expect(page.getByRole('link', { name: '打开站点恢复' })).toHaveCount(0);
  await expect(code).toHaveCount(0);
  await panel.getByText('英文诊断', { exact: true }).press('Enter');
  await expect(code).toHaveAttribute('lang', 'en');
  await expect(code).toHaveAttribute('dir', 'ltr');
  await expect(code).toContainText(nativeError);
  await expect(code).toContainText(location);
  await expect(code).toContainText('Check the command spelling and the packages in the preamble.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(independentClipboard);
  const report = await code.textContent();
  await panel.getByRole('button', { name: '复制英文诊断', exact: true }).click();
  await expectCopyReceipt(panel, '已复制');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(report);

  await panel.getByRole('button', { name: location, exact: true }).click();
  await expect(source).toBeFocused();
  await expect(page.locator('.latex-editor-footer')).toContainText('第 4 行，第 1 列');
  await panel.getByRole('button', { name: '查看原始日志', exact: true }).click();
  await expect(panel.locator('pre')).toContainText(nativeError);
  await expect(panel.locator('pre')).toContainText('\\FellowEraMissingCommand');
  const nativeLog = await panel.locator('pre').textContent();
  await panel.getByRole('button', { name: '结构化诊断', exact: true }).click();
  await expect(code).toHaveCount(0);

  const copyMarkdown = panel.getByRole('button', { name: '复制全部错误（Markdown）', exact: true });
  await expect(copyMarkdown).toBeVisible({ timeout: 3_000 });
  await expect(copyMarkdown).toHaveAccessibleDescription('复制的诊断可能附上编译时的少量源码。');
  await copyMarkdown.press('Enter');
  await expectCopyReceipt(panel, '已复制');
  const beforeEdit = await page.evaluate(() => navigator.clipboard.readText());
  expect(beforeEdit).toContain('    english-diagnostics.tex:4 Undefined control sequence.');
  expect(beforeEdit).toContain('    3 | Test manuscript.\n    4 | \\FellowEraMissingCommand\n    5 | \\end{document}');
  await page.evaluate(value => navigator.clipboard.writeText(value), independentClipboard);
  await source.press('Control+Home');
  await source.press('ArrowDown');
  await source.press('ArrowDown');
  await source.press('Home');
  await source.press('Shift+End');
  await page.keyboard.insertText('Uncompiled edit should stay out of the clipboard.');
  await expect(source).toContainText('Uncompiled edit should stay out of the clipboard.');
  await expect(earlierDiagnostics).toBeVisible();
  await expect(localDiagnostics).toHaveCount(0);
  await expect(panel.getByRole('button', { name: location, exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(independentClipboard);
  await copyMarkdown.click();
  await expectCopyReceipt(panel, '已复制');
  const afterEdit = await page.evaluate(() => navigator.clipboard.readText());
  expect(afterEdit).toBe(beforeEdit);
  await writeFile(info.outputPath('clipboard-after-uncompiled-edit.md'), afterEdit);
  await panel.getByRole('button', { name: '查看原始日志', exact: true }).click();
  await expect(earlierDiagnostics).toBeVisible();
  expect(await panel.locator('pre').textContent()).toBe(nativeLog);

  await page.getByRole('button', { name: '帮助', exact: true }).click();
  const recovery = page.getByRole('dialog', { name: '使用帮助', exact: true }).getByRole('link', { name: '打开站点恢复', exact: true });
  const addressOfRecovery = new URL('site-recovery.html?lang=zh-CN&from=latex', baseURL);
  await expect(recovery).toHaveAttribute('href', addressOfRecovery.href);
  await expect(recovery).toHaveAttribute('target', '_blank');
  await expect(page).toHaveURL(address.href);
});

test('shows the fatal TeX error first and copies and downloads the collected raw log', async ({ page, context, baseURL }, info) => {
  const address = new URL('latex/?lang=en', baseURL);
  const main = 'main.tex';
  const linked = 'results.tex';
  const files = {
    [main]: [
      '\\documentclass{article}', '\\begin{document}', '\\input{introduction}', '',
      'The experiment uses synthetic observations.', '', '\\section{Method}',
      'The values are fixed for this local example.', '', '\\section{Results}', '\\input{results}', '',
      '\\section{Discussion}', 'The paper uses one reference.', '', '% The next paragraph finishes the results.',
      '% The linked results chapter has its own local error.', 'End of the results discussion.\\par',
      '\\undefinedcommand{x} and see \\ref{tab:missing}.', '', '\\textbf{unclosed', '\\end{document}', '',
    ].join('\n'),
    [linked]: '\\subsection{Measurements}\nThe recorded value is 17.\n% The next line contains the first error.\nUnexpected \\alpha.\n',
    'introduction.tex': '\\section{Introduction}\nPrior work \\cite{example} motivates the study.\n',
  };
  const archive = await exportProject({ files, main, engine: 'pdflatex' }, []);
  await writeFile(info.outputPath('source.zip'), Buffer.from(await archive.arrayBuffer()));
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: address.origin });
  await page.goto(address.href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({ name: 'fatal-manuscript.zip', mimeType: 'application/zip',
    buffer: Buffer.from(await archive.arrayBuffer()) });
  await expect(page.locator('.cm-content')).toHaveAttribute('aria-label', main);
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Compile diagnostics', exact: true });
  const entries = panel.locator('.latex-issue');
  const fatal = /File ended while scanning use of \\textbf/;
  await expect(panel.getByRole('button', { name: linked + ':4', exact: true })).toBeVisible({ timeout: 85_000 });
  const collect = panel.getByRole('button', { name: 'Collect more errors', exact: true });
  await expect(entries.filter({ hasText: 'Undefined control sequence' })).not.toHaveCount(0, { timeout: 85_000 });
  await expect(collect).toBeDisabled();
  const diagnostics = await entries.allTextContents();
  await writeFile(info.outputPath('structured.json'), JSON.stringify(diagnostics, null, 2));

  await panel.getByRole('button', { name: 'Raw log', exact: true }).click();
  const raw = panel.locator('pre');
  await expect(raw).toContainText(fatal);
  const transcript = await raw.textContent();
  await writeFile(info.outputPath('raw.log'), transcript);
  await panel.getByRole('button', { name: 'Show diagnostics', exact: true }).click();
  await expect(entries.first()).toContainText(fatal);
  await expect(entries.first()).toHaveClass(/\bfatal\b/);
  await expect(entries.first()).toContainText('Runaway argument?');
  await expect(panel.getByRole('button', { name: linked + ':4', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: main + ':19', exact: true }).first()).toBeVisible();
  await expect(panel).toContainText(/Reference .tab:missing. .*undefined/);
  const copyOne = entries.filter({ hasText: linked + ':4' })
    .getByRole('button', { name: 'Copy diagnostic', exact: true });
  await expect(copyOne).toBeVisible({ timeout: 3_000 });
  await copyOne.click();
  await expectCopyReceipt(panel, 'Copied');
  const one = await page.evaluate(() => navigator.clipboard.readText());
  expect(one).toBe('results.tex:4 Missing $ inserted.\n2 | The recorded value is 17.\n3 | % The next line contains the first error.\n4 | Unexpected \\alpha.');
  await writeFile(info.outputPath('clipboard-one.txt'), one);
  const all = panel.getByRole('button', { name: 'Copy all errors as Markdown', exact: true });
  await expect(all).toHaveAccessibleDescription('Copied diagnostics may include short excerpts from the compiled source.');
  await all.press('Enter');
  await expectCopyReceipt(panel, 'Copied');
  const markdown = await page.evaluate(() => navigator.clipboard.readText());
  expect(markdown.startsWith('    File ended while scanning use of \\textbf')).toBe(true);
  expect(markdown).toContain('    results.tex:4 Missing $ inserted.\n');
  expect(markdown).toContain('    main.tex:19 Undefined control sequence.\n');
  expect(markdown).toContain('    19 | \\undefinedcommand{x} and see \\ref{tab:missing}.');
  expect(markdown).not.toContain('LaTeX Warning:');
  expect(markdown).not.toContain('Prior work');
  await writeFile(info.outputPath('clipboard-errors.md'), markdown);
  await page.screenshot({ path: info.outputPath('structured.png') });

  await panel.getByRole('button', { name: 'Raw log', exact: true }).click();
  const copy = panel.getByRole('button', { name: 'Copy', exact: true });
  await copy.press('Enter');
  await expectCopyReceipt(panel, 'Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(transcript);
  const [download] = await Promise.all([page.waitForEvent('download'),
    panel.getByRole('button', { name: 'Download compile log', exact: true }).click()]);
  expect(download.suggestedFilename()).toBe('compile.log');
  const downloaded = await readFile(await download.path());
  expect(downloaded).toEqual(Buffer.from(transcript));
  await writeFile(info.outputPath('compile.log'), downloaded);

  // Changing the draft must not replace a collected multi-file report with
  // just its first error or jump to line numbers in the new manuscript.
  const source = page.locator('.cm-content');
  await source.press('Control+Home');
  await page.keyboard.insertText('% An edit after the diagnostic pass.\n');
  await expect(source).toContainText('An edit after the diagnostic pass.');
  await expect(panel.getByText('Earlier diagnostics from this browser', { exact: true })).toBeVisible();
  expect(await raw.textContent()).toBe(transcript);
  await panel.getByRole('button', { name: 'Show diagnostics', exact: true }).click();
  await expect(entries.first()).toContainText(fatal);
  await expect(entries.filter({ hasText: 'Undefined control sequence' })).not.toHaveCount(0);
  await expect(panel.getByRole('button', { name: /\.tex:\d+$/ })).toHaveCount(0);
  await expect(collect).toHaveCount(0);
  await all.click();
  await expectCopyReceipt(panel, 'Copied');
  const earlier = await page.evaluate(() => navigator.clipboard.readText());
  expect(earlier).toBe(markdown);
  await writeFile(info.outputPath('previous-errors.md'), earlier);
  await page.screenshot({ path: info.outputPath('previous-diagnostics.png') });
});

test('names a truncated collected TeX transcript as the beginning and downloads those exact bytes', async ({ page, baseURL }, info) => {
  const file = 'long-compiler-log.tex';
  const input = [
    '\\documentclass{article}',
    '\\newcount\\auditline',
    '\\begin{document}',
    '\\MissingAuditGauge',
    '\\loop\\ifnum\\auditline<9000',
    '\\advance\\auditline by 1',
    '\\typeout{A retained early transcript record: calibration, steady start, and a real measured interval.}',
    '\\repeat',
    '\\typeout{CollectedLogEndSentinel}',
    '\\end{document}',
  ].join('\n');
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({ name: file, mimeType: 'text/plain', buffer: Buffer.from(input) });
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Compile diagnostics', exact: true });
  await expect(panel.getByRole('button', { name: file + ':4', exact: true })).toBeVisible({ timeout: 85_000 });
  await expect(panel.getByText('The diagnostic pass reached its limit.', { exact: false })).toBeVisible({ timeout: 85_000 });
  await panel.getByRole('button', { name: 'Raw log', exact: true }).click();
  await expect(panel.getByText('This log is long. The retained beginning omits later entries.', { exact: true })).toBeVisible();
  const raw = panel.getByRole('region', { name: 'Original compile log', exact: true });
  const transcript = await raw.textContent();
  expect(transcript).toContain('A retained early transcript record');
  expect(transcript).not.toContain('CollectedLogEndSentinel');
  expect(Buffer.byteLength(transcript)).toBeGreaterThan(500_000);
  const [download] = await Promise.all([page.waitForEvent('download'),
    panel.getByRole('button', { name: 'Download compile log', exact: true }).click()]);
  expect(download.suggestedFilename()).toBe('compile-start.log');
  const bytes = await readFile(await download.path());
  expect(bytes).toEqual(Buffer.from(transcript));
  await writeFile(info.outputPath('compile-start.log'), bytes);
});

test('keeps historical MakeIndex locations in the English report until source navigation is current again', async ({ page, context, baseURL }) => {
  const address = new URL('latex/?lang=en', baseURL);
  const main = 'paper/main.tex';
  const first = 'paper/a.tex';
  const second = 'paper/b.tex';
  const term = '\\index{key@shown@extra}';
  const files = {
    [main]: '\\documentclass{article}\n\\usepackage{makeidx}\n\\makeindex\n\\begin{document}\n\\input{a}\n\\input{b}\n\\printindex\n\\end{document}\n',
    [first]: 'First witness. ' + term + '\n',
    [second]: 'Second witness. ' + term + '\n',
  };
  const project = await exportProject({ files, main, engine: 'pdflatex' }, []);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: address.origin });
  await page.goto(address.href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({ name: 'ambiguous-index.zip', mimeType: 'application/zip',
    buffer: Buffer.from(await project.arrayBuffer()) });
  const source = page.locator('.cm-content');
  await expect(source).toHaveAttribute('aria-label', main);
  await page.getByRole('button', { name: 'Compile', exact: true }).click();

  const panel = page.getByRole('region', { name: 'Compile diagnostics', exact: true });
  const issue = panel.locator('.latex-issue.error').filter({ hasText: 'Generated index line 1' });
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const showEnglish = () => panel.locator('summary').filter({ hasText: /^English diagnostics$/u }).press('Enter');
  const code = panel.getByRole('region', { name: 'English diagnostics', exact: true });
  const firstPosition = first + ':1';
  const secondPosition = second + ':1';
  await expect(issue).toContainText('MakeIndex failed for /paper/main.idx.', { timeout: 85_000 });
  await expect(button(issue, secondPosition)).toBeVisible();
  await showEnglish();
  await expect(code).toContainText(firstPosition);
  await expect(code).toContainText(secondPosition);
  const report = await code.textContent();
  await button(panel, 'Raw log').click();
  await expect(panel.locator('pre')).toContainText('2 rejected');
  const nativeLog = await panel.locator('pre').textContent();
  await button(panel, 'Show diagnostics').click();
  await showEnglish();

  await button(issue, firstPosition).click();
  await expect(source).toHaveAttribute('aria-label', first);
  await source.press('Control+Home');
  await page.keyboard.insertText('% Shift the original source location.\n');
  await expect(source).toContainText('Shift the original source location.');
  await expect(button(issue, firstPosition)).toHaveCount(0);
  await expect(button(issue, secondPosition)).toHaveCount(0);
  await expect(button(issue, 'Review index entry')).toHaveCount(0);
  expect(await code.textContent()).toBe(report);
  await button(panel, 'Copy English diagnostics').click();
  await expectCopyReceipt(panel, 'Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(report);
  await button(panel, 'Raw log').click();
  expect(await panel.locator('pre').textContent()).toBe(nativeLog);
  await button(panel, 'Show diagnostics').click();

  await source.press('Control+z');
  await expect(source).not.toContainText('Shift the original source location.');
  await expect(button(issue, firstPosition)).toBeVisible();
  await expect(button(issue, secondPosition)).toBeVisible();
  await showEnglish();
  expect(await code.textContent()).toBe(report);
});

test('shows a partial first PDF without making failed output downloadable', async ({ page, baseURL }) => {
  const source = ['\\documentclass{article}', '\\begin{document}', 'First printed page.\\newpage',
    'Second printed page.', '\\mycommandtypo{Example}', '\\end{document}'].join('\n');
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'chapter.tex', mimeType: 'text/plain', buffer: Buffer.from(source),
  });
  await expect(page.locator('.cm-content')).toContainText('mycommandtypo');
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  await expect(page.locator('[data-partial-pdf]')).toContainText('Partial preview', { timeout: 70_000 });
  await expect(page.locator('.latex-preview .textLayer').first()).toContainText('First printed page.');
  await expect(page.locator('.latex-preview-download').first()).toBeDisabled();
  await expect(page.locator('.latex-preview-footer [role=status]')).toHaveText('Compile failed');
  await expect(page.locator('.latex-issues')).toContainText('mycommandtypo');
});
