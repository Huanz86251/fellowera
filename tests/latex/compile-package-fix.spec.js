import { expect, test } from '@playwright/test';
import { exportProject } from '../../src/latex/archive.js';
import { openWithExample } from './start-project.mjs';

const cases = {
  ja: {
    compile: 'コンパイル',
    failed: 'コンパイルに失敗しました',
    diagnostics: 'コンパイル診断',
    raw: '元のログ',
    structured: '診断を表示',
    review: 'パッケージ修正を確認',
    title: 'パッケージを追加して試験コンパイル',
    preamble: 'プリアンブルの変更',
    cause: '\\toprule は booktabs パッケージが提供するコマンドです。',
    trialLog: '試験コンパイルのエラーとログを表示',
    download: '試験コンパイルの PDF をダウンロード',
    preview: '修正案を試験コンパイル',
    combined: '試験コンパイルで別のパッケージも必要だと分かりました。変更をまとめて試してください。',
    passed: '試験コンパイルに成功しました。PDF を確認してから修正を適用してください。',
    pdf: '試験コンパイルの PDF',
    apply: '修正を適用',
  },
  fr: {
    compile: 'Compiler',
    failed: 'Échec de la compilation',
    diagnostics: 'Diagnostics de compilation',
    raw: 'Journal brut',
    structured: 'Afficher le diagnostic',
    review: 'Examiner le correctif de paquet',
    title: 'Essayer un correctif de paquet',
    preamble: 'Modification du préambule',
    cause: 'La commande \\toprule est fournie par le paquet booktabs.',
    trialLog: 'Voir les erreurs et le journal de l’essai',
    download: 'Télécharger le PDF de la compilation d’essai',
    preview: 'Prévisualiser le correctif',
    combined: 'La compilation d’essai a détecté qu’un autre paquet est nécessaire. Essayez la modification combinée.',
    passed: 'La compilation d’essai a réussi. Vérifiez le PDF, puis appliquez le correctif.',
    pdf: 'PDF de la compilation d’essai',
    apply: 'Appliquer la correction',
  },
};

const main = 'paper/main.tex';
const chapter = 'paper/methods/calibration.tex';
const files = {
  [main]: [
    '\\documentclass{article}', '\\usepackage{array}', '\\begin{document}',
    '\\input{methods/calibration}', '\\end{document}', '',
  ].join('\n'),
  [chapter]: [
    '\\section{Calibration}', '\\begin{tabular}{lr}', '\\toprule', 'Probe & 82.1 \\\\',
    '\\end{tabular}', '', 'Verified range \\numrange{82.1}{83.2} meters.', '',
  ].join('\n'),
};
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const renderedText = '.latex-paper[data-rendered="true"] .textLayer';

for (const [locale, copy] of Object.entries(cases)) {
  test('localizes native package trial recovery in ' + locale, async ({ page, baseURL }) => {
    test.setTimeout(165_000);
    const entry = new URL('latex/', baseURL);
    entry.searchParams.set('lang', locale);
    await openWithExample(page, entry.href);
    const archive = await exportProject({ title: 'Calibration package recovery', main, files, engine: 'pdflatex' });
    await page.locator('input.latex-project-picker[accept=".zip,.tex"]').setInputFiles({
      name: 'calibration-package-recovery.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
    });

    const source = page.locator('.latex-source .cm-content');
    await expect(source).toHaveAttribute('aria-label', main);
    await button(page, copy.compile).click();
    await expect(page.locator('.latex-preview-footer [role="status"]')).toHaveText(copy.failed, { timeout: 85_000 });
    const issues = page.getByRole('region', { name: copy.diagnostics, exact: true });
    await button(issues, copy.raw).click();
    const log = issues.locator('pre').filter({ hasText: 'Undefined control sequence' });
    await expect(log).toContainText('\\toprule');
    await button(issues, copy.structured).click();

    await button(issues, copy.review).click();
    const dialog = page.getByRole('dialog', { name: copy.title, exact: true });
    const preview = button(dialog, copy.preview);
    const apply = button(dialog, copy.apply);
    const preamble = dialog.getByRole('region', { name: copy.preamble, exact: true });
    const patch = preamble.locator('.latex-repair-preview ins');
    const cause = dialog.locator('.latex-compile-repair-cause');
    await expect(cause).toContainText(copy.cause);
    await expect(cause.locator('code').first()).toHaveText('\\toprule');
    await expect(cause.locator('code').nth(1)).toHaveText('booktabs');
    await expect(preview).toBeFocused();
    await expect(patch).toContainText('\\usepackage{booktabs}');
    await expect(apply).toBeDisabled();

    await preview.click();
    await expect(dialog.getByRole('alert')).toHaveText(copy.combined, { timeout: 85_000 });
    await expect(patch).toContainText('\\usepackage{booktabs,siunitx}');
    await expect(apply).toBeDisabled();
    await dialog.getByText(copy.trialLog, { exact: true }).click();
    await expect(dialog.getByRole('region', { name: copy.diagnostics, exact: true })).toBeVisible();

    await preview.click();
    await expect(dialog.getByText(copy.passed, { exact: true })).toBeVisible({ timeout: 85_000 });
    const trialPdf = dialog.getByRole('region', { name: copy.pdf, exact: true });
    await expect(trialPdf.locator(renderedText)).toContainText('83.2 meters');
    const download = page.waitForEvent('download');
    await button(dialog, copy.download).click();
    expect((await download).suggestedFilename()).toBe('package-repair-trial.pdf');
    await expect(source).not.toContainText('\\usepackage{booktabs,siunitx}');

    await apply.click();
    await expect(dialog).not.toBeVisible();
    await expect(source).toContainText('\\usepackage{booktabs,siunitx}');
    await expect(page.locator('.latex-preview').locator(renderedText)).toContainText('83.2 meters');
  });
}
