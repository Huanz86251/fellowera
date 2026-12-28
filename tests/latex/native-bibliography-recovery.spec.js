import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { exportProject } from '../../src/latex/archive.js';
import { biberRuntime } from '../../src/latex/runtime-config.js';

const english = {
  heading: 'Bibliography diagnostics',
  format: '{path} uses an incompatible BibLaTeX bibliography format.',
  unresolved: '{path} leaves {keys} unresolved.',
  overflow: '{path} leaves {keys} and {count} more unresolved.',
  missing: 'First add {path}.',
  rebuild: 'Use project .bib files and compile',
  loading: 'Compile', compiled: 'Compiled', failed: 'Compile failed',
  raw: 'Raw log', closeDiagnostics: 'Close diagnostics',
  downloadPdf: 'Download PDF', sourceZip: 'Download source ZIP',
  submission: 'Prepare submission ZIP', closeDialog: 'Close dialog', fileCount: 'View {count} files',
};
const cases = {
  ja: {
    heading: '参考文献の診断',
    format: '{path} の参考文献形式は、現在の BibLaTeX と互換性がありません。',
    unresolved: '{path} で引用 {keys} を解決できませんでした。',
    overflow: '{path} で引用 {keys} とほか {count} 件を解決できませんでした。',
    missing: '先に {path} を追加してください。',
    rebuild: 'プロジェクトの .bib ファイルでコンパイル',
    loading: 'コンパイル', compiled: 'コンパイル完了', failed: 'コンパイルに失敗しました',
    raw: '元のログ', closeDiagnostics: '診断を閉じる',
    downloadPdf: 'PDF をダウンロード', sourceZip: 'ソースファイルを ZIP でダウンロード',
    submission: '投稿用 ZIP を準備', closeDialog: 'ダイアログを閉じる', fileCount: '{count} 件のファイルを表示',
  },
  de: {
    heading: 'Diagnose zum Literaturverzeichnis',
    format: 'Die Datei {path} verwendet ein mit BibLaTeX inkompatibles Literaturverzeichnisformat.',
    unresolved: 'In {path} konnten die Literaturverweise {keys} nicht aufgelöst werden.',
    overflow: 'In {path} konnten die Literaturverweise {keys} und {count} weitere nicht aufgelöst werden.',
    missing: 'Fügen Sie zuerst {path} hinzu.',
    rebuild: '.bib-Dateien des Projekts verwenden und kompilieren',
    loading: 'Kompilieren', compiled: 'Kompilierung abgeschlossen', failed: 'Kompilierung fehlgeschlagen',
    raw: 'Originalprotokoll', closeDiagnostics: 'Diagnose schließen',
    downloadPdf: 'PDF herunterladen', sourceZip: 'Quelldateien als ZIP herunterladen',
  },
  fr: {
    heading: 'Diagnostic bibliographique',
    format: '{path} utilise un format bibliographique incompatible avec BibLaTeX.',
    unresolved: 'Les citations {keys} restent non résolues dans {path}.',
    overflow: 'Les citations {keys} ainsi que {count} autres restent non résolues dans {path}.',
    missing: 'Ajoutez d’abord {path}.',
    rebuild: 'Recompiler avec les fichiers .bib du projet',
    loading: 'Compiler', compiled: 'Compilation terminée', failed: 'Échec de la compilation',
    raw: 'Journal brut', closeDiagnostics: 'Fermer le diagnostic',
    downloadPdf: 'Télécharger le PDF', sourceZip: 'Télécharger le ZIP des sources',
  },
  ar: {
    heading: 'تشخيص المراجع',
    format: 'يستخدم الملف {path} تنسيقًا للمراجع غير متوافق مع BibLaTeX.',
    unresolved: 'تعذّر حل الاستشهادات {keys} في {path}.',
    overflow: 'تعذّر في {path} حل الاستشهادات {keys}، بالإضافة إلى {count} من الاستشهادات الأخرى.',
    missing: 'أضف {path} أولًا.',
    rebuild: 'استخدام ملفات \u2066.bib\u2069 الخاصة بالمشروع والتجميع',
    loading: 'تجميع', compiled: 'اكتمل التجميع', failed: 'تعذّر التجميع',
    raw: 'السجل الخام', closeDiagnostics: 'إغلاق التشخيص',
    downloadPdf: 'تنزيل PDF', sourceZip: 'تنزيل ملفات المصدر بصيغة ZIP',
  },
  en: english,
};

const fixture = (name) => new URL('../fixtures/latex-biber/' + name, import.meta.url);
const main = 'chapitres/étude/main.tex';
const imported = 'chapitres/étude/main.bbl';
const bibliography = 'références/mesures.bib';
const bibFromMain = '../../' + bibliography;
const authored = ['café2026', 'ñandú2026', 'ångström2026', 'naïve2026', 'étude2026'];
const wantedTitle = 'Traceable Reference Measurements';
const unrelated = { 'références/autre.bib': '@misc{other, title={Unrelated test library}}\n' };
const incompatible = '\\begin{thebibliography}{1}\n\\bibitem{chen2026} Different backend.\n\\end{thebibliography}\n';
const example = 'Reference resolution test';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fill = (message, values) => message.replace(/\{(\w+)\}/gu, (_, name) => values[name]);
const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
const locales = [...new Set((process.env.G5_BIB_LOCALES ?? 'ja,de,fr,ar,en').split(','))];

async function archive(title, files) {
  const blob = await exportProject({ title, main, engine: 'pdflatex', files });
  return Buffer.from(await blob.arrayBuffer());
}

async function download(page, control) {
  const [download] = await Promise.all([page.waitForEvent('download'), control.click()]);
  return readFile(await download.path());
}

for (const locale of locales) {
  const labels = cases[locale];
  if (!labels) throw new Error('Unknown G5 bibliography fixture locale ' + locale);
  test('recovers native BibLaTeX bibliography in ' + locale, async ({ browser, baseURL }, info) => {
    info.setTimeout(200_000);
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 },
      acceptDownloads: true, timezoneId: 'UTC' });
    try {
      const page = await context.newPage();
      const address = new URL('latex/?lang=' + locale, baseURL);
      const biberRequests = [];
      const biberResponses = [];
      const outside = new Set();
      await context.route(url => /^https?:$/u.test(url.protocol) && url.origin !== address.origin, route => {
        outside.add(new URL(route.request().url()).origin);
        return route.abort('blockedbyclient');
      });
      const biberAsset = url => new URL(url).pathname.includes('/' + biberRuntime + '/');
      page.on('request', request => {
        if (biberAsset(request.url())) biberRequests.push(new URL(request.url()).pathname);
      });
      page.on('response', response => {
        if (biberAsset(response.url())) biberResponses.push({ path: new URL(response.url()).pathname,
          status: response.status(), bytes: Number(response.headers()['content-length']) || null });
      });
      await page.addInitScript(() => localStorage.setItem('strata.latex.editor-tour.v1', 'complete'));
      await page.goto(address.href);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      if (locale === 'ar') await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

      const picker = page.locator('input.latex-project-picker[accept=".zip,.tex"]');
      const editor = page.locator('.cm-content');
      const compile = page.locator('button[data-editor-tour-anchor="compile"]');
      const saved = page.locator('.latex-local');
      const footer = page.locator('.latex-preview-footer [role="status"]');
      const recovery = page.locator('.latex-bibliography-recovery');
      const summaries = recovery.locator('[role="status"] p');
      const rebuild = btn(recovery, labels.rebuild).or(btn(recovery, english.rebuild));
      const paper = page.locator('.latex-paper[data-active=true] .textLayer');
      const issues = page.locator('.latex-issues');
      const exportMenu = page.locator('.latex-export-menu');
      const projectId = () => page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
      const copy = {};
      const checkSubmission = locale === 'ja' || locale === 'en';

      async function open(title, files, marker) {
        await picker.setInputFiles({ name: title + '.zip', mimeType: 'application/zip', buffer: await archive(title, files) });
        await expect(editor).toContainText(marker);
        await expect(saved).toHaveAttribute('data-save-state', 'saved');
        expect(await projectId()).toMatch(/^[0-9a-f]{48}$/u);
      }

      async function run(expected) {
        await expect(compile).toHaveText(labels.loading);
        await compile.click();
        await expect(footer).toContainText(expected, { timeout: 75_000 });
        await expect(compile).toHaveText(labels.loading);
      }

      async function diagnosticLog(marker, name, mode = 'raw') {
        const indicator = page.locator('button.latex-diagnostics-count');
        if (await indicator.getAttribute('aria-expanded') !== 'true') await indicator.click();
        await expect(issues).toBeVisible();
        const raw = btn(issues, labels.raw);
        const bibliographyLog = issues.locator('button[aria-pressed]');
        if (mode === 'bibliography') {
          await expect(bibliographyLog).toBeVisible();
          if (await bibliographyLog.getAttribute('aria-pressed') !== 'true') await bibliographyLog.click();
        } else if (await raw.isVisible()) await raw.click();
        const pre = issues.locator(mode === 'bibliography' ? 'pre:visible' : 'pre.latex-paste-source');
        await expect(pre).toContainText(marker);
        const text = await pre.textContent();
        const at = text.lastIndexOf(marker);
        await writeFile(info.outputPath('bibliography-raw-' + name + '-' + locale + '.log'),
          text.slice(Math.max(0, at - 9_000), at + 3_000));
        await btn(issues, labels.closeDiagnostics).click();
        await expect(issues).toBeHidden();
        return text;
      }

      async function submissionDialog() {
        await exportMenu.locator('summary').click();
        await exportMenu.locator('.latex-delivery-trigger').click();
        await btn(exportMenu, labels.submission).or(btn(exportMenu, english.submission)).click();
        const dialog = page.locator('dialog.latex-submission-dialog');
        await expect(dialog).toBeVisible();
        return dialog;
      }

      async function checkParagraph(key, index, expected, path, keys = [], paragraphs = summaries) {
        const paragraph = paragraphs.nth(index);
        await expect(paragraph).toBeVisible();
        const observed = await paragraph.textContent();
        const code = await paragraph.locator('code').allTextContents();
        expect(code.filter(value => value === path)).toEqual([path]);
        expect(code.filter(value => value !== path).join(', ')).toBe(keys.join(', '));
        const identifiers = await paragraph.locator('bdi').allTextContents();
        expect.soft(identifiers.filter(value => value === path), key + ' isolates its path').toEqual([path]);
        expect.soft(identifiers.filter(value => value !== path), key + ' isolates its citation keys').toEqual(keys);
        expect.soft(observed, key + ' localized sentence').toBe(expected);
        copy[key] = { observed, expected, code, identifiers };
      }

      const baseTex = (await readFile(fixture('main.tex'), 'utf8')).replace('references.bib', bibFromMain);
      const library = await readFile(fixture('references.bib'), 'utf8');
      const oldBbl = await readFile(fixture('main.bbl'), 'utf8');
      const staleSources = keys => baseTex.replace('style=numeric', 'style=numeric,sorting=none')
        .replace('Reference resolution test~\\cite{chen2026}.', 'Stale sorting fixture.\n' + keys.map(key => 'See~\\cite{' + key + '}.').join('\n'));
      const authoredLibrary = library + authored.map((key, index) => '@misc{' + key + ', title={Field note ' + (index + 1) + '}}\n').join('');
      const incompatibleSources = label => baseTex.replace(example, label + ' ' + example);
      const count = await page.evaluate(({ locale, additional }) => new Intl.NumberFormat(locale).format(additional),
        { locale, additional: authored.length - 3 });

      await open('Unresolved native bibliography', { [main]: staleSources(authored), [imported]: oldBbl,
        [bibliography]: authoredLibrary }, 'Stale sorting fixture.');
      const staleProject = await projectId();
      for (const key of authored) await expect(editor).toContainText('\\cite{' + key + '}');
      await run(labels.compiled);
      await expect(recovery).toBeVisible();
      expect.soft(await recovery.getAttribute('aria-label'), 'bibliography diagnostics label').toBe(labels.heading);
      copy.heading = await recovery.getAttribute('aria-label');
      const displayed = authored.slice(0, 3);
      await checkParagraph('overflow', 0, fill(labels.overflow, { path: imported, keys: displayed.join(', '), count }), imported, displayed);
      const undefinedLog = await diagnosticLog('Please (re)run Biber', 'stale');
      const rawCitations = authored.filter(key => undefinedLog.includes(key));
      expect(biberRequests).toEqual([]);

      const singleKey = authored.at(-1);
      await editor.press('Control+a');
      await page.keyboard.insertText(staleSources([singleKey]));
      await expect(editor).toContainText('\\cite{' + singleKey + '}');
      await expect(editor).not.toContainText('\\cite{' + authored[0] + '}');
      await expect(recovery).toHaveCount(0);
      await run(labels.compiled);
      await checkParagraph('single', 0, fill(labels.unresolved, { path: imported, keys: singleKey }), imported, [singleKey]);
      expect(await projectId()).toBe(staleProject);
      expect(biberRequests).toEqual([]);

      const unusableFiles = { [main]: incompatibleSources('Missing library.'), [imported]: incompatible, ...unrelated };
      await open('Missing native library', unusableFiles, 'Missing library.');
      await run(labels.failed);
      await expect(recovery).toBeVisible();
      await checkParagraph('missingFormat', 0, fill(labels.format, { path: imported }), imported);
      await checkParagraph('missingLibrary', 1, fill(labels.missing, { path: bibliography }), bibliography);
      await expect(rebuild).toHaveCount(0);
      const errorLog = await diagnosticLog('not created by biblatex', 'incompatible');
      const errorLine = errorLog.match(/Package biblatex (?:Error|Warning):\s+File\s+['\u0060‘](?:[^'’\r\n]*\/)?main\.bbl['’]\s+not created by biblatex/u)?.[0];
      expect(errorLine).toBeTruthy();
      expect(biberRequests).toEqual([]);
      if (checkSubmission) {
        const dialog = await submissionDialog();
        const warning = dialog.locator('.latex-submission-warning');
        const details = warning.locator('p');
        await checkParagraph('submissionFormat', 0, fill(labels.format, { path: imported }), imported, [], details);
        await checkParagraph('submissionMissing', 1, fill(labels.missing, { path: bibliography }), bibliography, [], details);
        await expect(warning.getByRole('button')).toHaveCount(0);
        await btn(dialog, labels.closeDialog).click();
        await expect(dialog).toBeHidden();
      }

      const verifiedTex = incompatibleSources('Library present.');
      const completeFiles = { ...unusableFiles, [main]: verifiedTex, [bibliography]: library };
      await open('Rebuild from native library', completeFiles, 'Library present.');
      const restoredProject = await projectId();
      await run(labels.failed);
      await expect(recovery).toBeVisible();
      await checkParagraph('rebuildFormat', 0, fill(labels.format, { path: imported }), imported);
      await expect(summaries).toHaveCount(1);
      await expect(rebuild).toBeEnabled();
      copy.rebuild = await rebuild.innerText();
      expect.soft(copy.rebuild, 'localized rebuild action').toBe(labels.rebuild);
      expect(biberRequests).toEqual([]);

      await rebuild.click();
      await expect(paper).toContainText(wantedTitle, { timeout: 75_000 });
      await expect(paper).toContainText(/\[1\]/u);
      await expect(paper).not.toContainText('Different backend');
      await expect(footer).toContainText(labels.compiled);
      await expect(recovery).toHaveCount(0);
      expect(biberResponses.some(({ path, status }) => path.endsWith('/biber.wasm') && status === 200)).toBe(true);
      const biberLog = await diagnosticLog('INFO - Output to main.bbl', 'generated', 'bibliography');
      expect(biberLog).toContain("INFO - Found BibTeX data source '" + bibFromMain + "'");
      if (checkSubmission) {
        const dialog = await submissionDialog();
        const files = dialog.locator('.latex-submission-files');
        const summary = files.locator('summary');
        await expect(summary).toBeVisible();
        const count = await files.locator('li').count();
        expect(count).toBe(Object.keys(completeFiles).length);
        const formatted = await page.evaluate(({ locale, count }) => new Intl.NumberFormat(locale).format(count), { locale, count });
        const expected = fill(labels.fileCount, { count: formatted });
        const observed = await summary.textContent();
        expect.soft(observed, 'submission file count').toBe(expected);
        await summary.click();
        expect((await files.locator('li code').allTextContents()).sort()).toEqual(Object.keys(completeFiles).sort());
        copy.submissionFiles = { count, observed, expected };
        await btn(dialog, labels.closeDialog).click();
        await expect(dialog).toBeHidden();
      }
      const pdf = await download(page, btn(page.locator('.latex-preview'), labels.downloadPdf));
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      await exportMenu.locator('summary').click();
      const originalZip = unzipSync(await download(page, btn(exportMenu, labels.sourceZip)));
      for (const path of [main, imported, bibliography]) {
        expect(strFromU8(originalZip[path])).toBe(completeFiles[path]);
      }
      expect(await projectId()).toBe(restoredProject);

      await writeFile(info.outputPath('bibliography-recovery-' + locale + '.pdf'), pdf);
      await writeFile(info.outputPath('bibliography-recovery-' + locale + '.json'), JSON.stringify({
        locale, imported, bibliography, authored, displayed, singleKey, rawCitations, errorLine, rawLogSha256: hash(undefinedLog),
        biberLogSha256: hash(biberLog), biberRequests, biberResponses, outside: [...outside], copy,
        originalSha256: Object.fromEntries([main, imported, bibliography].map(path => [path, hash(originalZip[path])])),
        pdf: { bytes: pdf.byteLength, sha256: hash(pdf), text: wantedTitle, citation: '[1]' },
      }, null, 2) + '\n');
    } finally {
      await context.close();
    }
  });
}
