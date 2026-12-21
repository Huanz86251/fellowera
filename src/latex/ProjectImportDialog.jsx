import { useEffect, useId, useMemo, useState } from 'react';
import { Download, FolderOpen } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, useFocusRequest } from '../shared/ui.jsx';
import { toolHref, webLocale } from '../app/web-locales.js';
import archiveLinks from './archive-links.json';
import { formatProjectEncodingError } from './archive.js';
import { engineNames, engines } from './project.js';
import { importedProjectEngine } from './projectImport.js';
import { inspectOverleafProject, prepareOverleafMintedRepair } from './overleafImport.js';
import { downloadOverleafReport, engineEvidenceLabel, OverleafCompatibilityReport } from './OverleafImportPanels.jsx';

function documentOption(path) {
  const separator = path.lastIndexOf('/');
  return <option key={path} value={path}>{separator === -1 ? path : path.slice(separator + 1) + ' · ' + path.slice(0, separator)}</option>;
}

function wrapFocus(event) {
  if (event.key !== 'Tab') return;
  const controls = event.currentTarget.querySelectorAll('button:not(:disabled), select:not(:disabled), summary');
  const first = controls[0], last = controls[controls.length - 1];
  if (event.target !== (event.shiftKey ? first : last)) return;
  event.preventDefault();
  (event.shiftKey ? last : first).focus();
}

function RootChoiceNotice({ choice }) {
  const { t } = useLanguage();
  if (choice.reason === 'latexmkrc') {
    return <p className="latex-help">{t('主文档来自 latexmkrc。', 'Main document from latexmkrc.')} ·{' '}
      <bdi>{choice.evidence.path}:{choice.evidence.line}</bdi></p>;
  }
  if (choice.reason === 'directive') {
    return <p className="latex-help latex-folder-error">{t('主文档来自源码声明', 'Main document from source declaration')} ·{' '}
      <bdi>{choice.evidence.file}:{choice.evidence.line}</bdi></p>;
  }
  if (choice.reason === 'choose') {
    return <p className="latex-help">{t('请选择本项目要编译的主文档。', 'Choose the main document to compile for this project.')}</p>;
  }
  if (choice.reason !== 'directives') return null;
  const problemText = {
    multiple: t('同一文件声明了不同主文档', 'This file declares different main documents'),
    outside: t('路径须位于已打开的项目内', 'The path must be inside the opened project'),
    missing: t('没有找到此 TeX 文件', 'This TeX file is missing'),
    cycle: t('主文档声明形成循环', 'These root declarations form a cycle'),
    incomplete: t('声明最终指向的文件缺少文档类', 'The declared file does not have a document class'),
  };
  return <>
    <p className="latex-help">{t('源码中的主文档声明不一致或无法定位。请确认编译入口。',
      'Source declarations disagree or cannot be resolved. Choose the main document to compile.')}</p>
    <details className="latex-folder-inventory">
      <summary>{t('核对源码声明', 'Review source declarations')}</summary>
      <ul>
        {choice.suggestions.map(({ main, file, line }) => <li key={main}>
          <bdi>{main}</bdi> · {t('来自', 'From')} <bdi>{file}:{line}</bdi>
        </li>)}
        {choice.problems.map(({ file, line, reference, problem }) => <li key={file}>
          <bdi>{file}:{line}</bdi> · {problemText[problem]}{reference && <> · <bdi>{reference}</bdi></>}
        </li>)}
      </ul>
    </details>
  </>;
}

export function ProjectImportDialog({ intake, choose, dismiss, confirm, reviewZipEncoding, readLegacyBibliography }) {
  const { t, formatNumber, locale } = useLanguage();
  const { failure, kind, progress, encoding } = intake;
  const fromOverleaf = intake.fromOverleaf === true;
  const [appliedRepair, setAppliedRepair] = useState(null);
  const plan = appliedRepair?.plan ?? intake.plan;
  const folder = kind === 'folder';
  const zip = kind === 'zip';
  const noTex = failure?.code === 'zip-no-source';
  const links = archiveLinks[webLocale(locale).id] ?? archiveLinks.en;
  const destination = failure?.suggestion === 'images' ? 'jpg-to-pdf' : failure?.suggestion === 'pdf' ? 'pdf-viewer' : null;
  const canReviewEncoding = zip && !noTex && typeof reviewZipEncoding === 'function';
  const legacyBibliography = failure?.code === 'project-bibtex-encoding' && typeof readLegacyBibliography === 'function';
  const preferEncoding = canReviewEncoding && Boolean(intake.reviewFileNames || intake.alternateFilenameEncoding ||
    plan?.alternateFilenameEncoding || failure && !legacyBibliography);
  const projectName = plan?.title || (zip && intake.file?.name);
  const choice = plan?.choice;
  const hasSources = Boolean(choice?.paths.length);
  const [chosenMain, setMain] = useState(null);
  const [chosenEngine, setEngine] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [mainControl, focusMain] = useFocusRequest();
  const [encodingControl, focusEncoding] = useFocusRequest();
  const [bibliographyControl, focusBibliography] = useFocusRequest();
  const [encodingOpen, setEncodingOpen] = useState(preferEncoding);
  const engineHint = useId();
  const encodingHint = useId();
  const main = chosenMain ?? choice?.main ?? '';
  const ready = Boolean(main && choice?.paths.includes(main));
  const report = useMemo(() => fromOverleaf && plan ? inspectOverleafProject(plan, { main, engine: chosenEngine }) : null,
    [fromOverleaf, plan, main, chosenEngine]);
  const repair = useMemo(() => report && !appliedRepair && prepareOverleafMintedRepair(plan, report), [plan, report, appliedRepair]);
  const engine = ready ? report?.engine || chosenEngine || (main === plan.main && plan.engine) || importedProjectEngine(plan.files, main) : '';
  const noSource = plan && !hasSources;
  const fileCount = plan && Object.keys(plan.files).length;
  const failureText = noTex ? t('ZIP 中未找到 .tex 文档。', 'No .tex document was found in the ZIP.') :
    intake.failureText ?? (failure?.code === 'one-project-folder'
    ? t('请一次只打开一个项目文件夹。', 'Choose one project folder at a time.')
    : failure?.code === 'zip-filename-encoding'
      ? t('有些 ZIP 文件名无法按日文编码读取。', 'Some ZIP file names could not be read as Japanese.')
      : formatProjectEncodingError(failure, t) ?? failure?.message);
  useEffect(() => {
    if (preferEncoding) setEncodingOpen(true);
    if (legacyBibliography) focusBibliography();
    else if (preferEncoding) focusEncoding();
    else if (hasSources) focusMain();
  }, [hasSources, legacyBibliography, preferEncoding, focusBibliography, focusEncoding, focusMain]);

  function readZipWithEncoding(nextEncoding) {
    if (!canReviewEncoding || saving || progress) return;
    setMain(null);
    setEngine(null);
    setAppliedRepair(null);
    setSaveError('');
    setEncodingOpen(true);
    focusEncoding();
    reviewZipEncoding(nextEncoding);
  }

  async function submit(event) {
    event.preventDefault();
    if (!ready || saving) return;
    setSaveError('');
    setSaving(true);
    const action = event.nativeEvent.submitter?.value;
    const selectedPlan = action === 'repair-compile' && repair ? repair.plan : plan;
    const { title, files, folders, publicFont, regenerateBibliography, comments, exchange, manuscriptEvidence } = selectedPlan;
    try {
      const compileOnOpen = fromOverleaf && (action === 'compile' || action === 'repair-compile');
      await confirm({ title, main, engine, files, regenerateBibliography, comments, exchange,
        ...(publicFont && { publicFont }),
        ...(Object.hasOwn(selectedPlan, 'folders') && { folders }),
        ...(Object.hasOwn(selectedPlan, 'manuscriptEvidence') && { manuscriptEvidence }),
        ...(selectedPlan.reviewEvidenceUnavailable && { reviewEvidenceUnavailable: true }),
        ...(folder && { folderName: title }) }, (error) => setSaveError(error.message), { compileOnOpen });
    } catch (error) {
      setSaveError(error.message);
    } finally { setSaving(false); }
  }

  return <Dialog title={fromOverleaf ? t('迁移兼容性报告', 'Import compatibility report')
    : folder ? t('打开项目文件夹', 'Open project folder') : t('打开 LaTeX 项目', 'Open LaTeX project')}
    className="latex-folder-dialog" onKeyDown={wrapFocus}
    dismiss={() => { if (!saving) dismiss(); }}>
    <form className="latex-dialog-form" onSubmit={submit}>
      <div className="latex-folder-fields">
        {projectName && <div className="latex-folder-summary">
          <strong><bdi>{projectName}</bdi></strong>
          {hasSources && <p className="latex-help">{t('将把 {count} 个文件复制到此浏览器中的新项目',
            'Files to copy to a new project in this browser: {count}', { count: formatNumber(fileCount) })}</p>}
        </div>}
        {plan?.bundledFontsInline && <p className="latex-help">{t(
          '共享字体缓存暂不可用。字体将随本机项目打开，保存到云端时会计入项目用量。',
          'The shared font cache is unavailable. The fonts open with this local project and count toward storage if you save it online.')}</p>}
        {folder && !plan && !failure && <Loader>{t('正在读取所选文件夹…', 'Reading the selected folder…')}</Loader>}
        {progress && <Loader {...progress}>{t('正在读取项目压缩包…', 'Reading project ZIP…')}</Loader>}
        {saving && <Loader>{t('正在打开本机项目…', 'Opening local project…')}</Loader>}
        {hasSources && <>
          <label>{t('主文档', 'Main document')}<select ref={mainControl} value={main} title={main} required
            disabled={saving} onChange={(event) => {
              setMain(event.target.value);
              setEngine(null);
              setAppliedRepair(null);
              setSaveError('');
            }}>
            {!choice.main && <option value="" disabled>{t('选择主文档', 'Choose the main document')}</option>}
            {choice.documents.length === choice.paths.length || !choice.documents.length
              ? choice.paths.map(documentOption)
              : <>
                <optgroup label={t('完整文档', 'Complete documents')}>{choice.documents.map(documentOption)}</optgroup>
                <optgroup label={t('其他 .tex 文件', 'Other .tex files')}>{choice.paths.filter((path) => !choice.documents.includes(path))
                  .map(documentOption)}</optgroup>
              </>}
          </select></label>
          <div className="latex-folder-engine">
            <label>{t('编译器', 'Compiler')}<select value={engine} disabled={saving || !ready} aria-describedby={engineHint}
              onChange={(event) => setEngine(event.target.value)}>
              {!ready && <option value="">—</option>}
              {engines.map((key) => <option key={key} value={key}>{engineNames[key]}</option>)}
            </select></label>
            <p id={engineHint} className="latex-help">{report ? engineEvidenceLabel(report, t) : ready
              ? t('可以直接使用建议的编译器。', 'You can keep the suggested compiler.')
              : t('选择主文档后会推荐编译器。', 'Choose the main document to see a suggested compiler.')}</p>
          </div>
          {(!fromOverleaf || !chosenMain) && <RootChoiceNotice choice={choice} />}
          {report && <OverleafCompatibilityReport report={report} repair={appliedRepair || repair}
            applied={Boolean(appliedRepair)} saving={saving}
            toggleRepair={() => setAppliedRepair(appliedRepair ? null : repair)} />}
          <details className="latex-folder-inventory" open={preferEncoding || undefined}>
            <summary>{t('核对文件清单', 'Review file list')}</summary>
            <ul>{Object.keys(plan.files).sort((a, b) => a.localeCompare(b)).map((path) => <li key={path}><bdi>{path}</bdi></li>)}</ul>
          </details>
          {plan.excluded > 0 && <p className="latex-help">{t(
            '已略过 {count} 项编译产物、工具文件或元数据',
            'Build files, tool files, or metadata skipped: {count}', { count: formatNumber(plan.excluded) },
          )}</p>}
        </>}
        {noSource && <p role="alert" className="error-text">{zip
          ? t('ZIP 中未找到 .tex 文档。', 'No .tex document was found in the ZIP.')
          : t('此文件夹没有 .tex 源文件。请选择包含论文源码的上一级项目文件夹。',
            'This folder contains no .tex source. Choose the project folder that contains the manuscript source.')}</p>}
        {(failureText || saveError) && <p role="alert" className="error-text latex-folder-error">{failureText || saveError}</p>}
        {noTex && <p className="latex-help">
          <a href={'.' + toolHref(destination, locale)} target="_blank" rel="noopener noreferrer">
            {links[failure.suggestion]}
          </a>
        </p>}
        {legacyBibliography && <Button ref={bibliographyControl} disabled={Boolean(progress) || saving} onClick={() => readLegacyBibliography()}>
          {t('按 Windows-1252 读取旧版 BibTeX', 'Read legacy BibTeX as Windows-1252')}
        </Button>}
        {canReviewEncoding && <details className="latex-folder-inventory" open={encodingOpen}
          onToggle={(event) => setEncodingOpen(event.currentTarget.open)}>
          <summary>{t('ZIP 文件名选项', 'ZIP file name options')}</summary>
          <label>{t('ZIP 文件名编码', 'ZIP file name encoding')}
            <select ref={encodingControl} value={encoding ?? ''} aria-describedby={encodingHint}
              aria-disabled={Boolean(progress)} disabled={saving} onChange={(event) => readZipWithEncoding(event.target.value)}>
              <option value="">{t('ZIP 默认编码', 'Default ZIP encoding')}</option>
              <option value="shift_jis">{t('Windows 日文（Shift_JIS）', 'Windows Japanese (Shift_JIS)')}</option>
            </select>
          </label>
          <p id={encodingHint} className="latex-help">{t('如果文件名显示异常，请切换编码，核对文件清单后再打开。',
            'If file names look wrong, try a different encoding and review the list before opening.')}</p>
        </details>}
      </div>
      <div className="dialog-actions">
        <Button disabled={saving} onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        {(folder || zip) && (failureText || noSource) && choose && <Button icon={FolderOpen} disabled={saving || Boolean(progress)}
          onClick={choose}>{zip ? t('选择其他 ZIP', 'Choose another ZIP') : t('选择其他文件夹', 'Choose another folder')}</Button>}
        {failure && canReviewEncoding && !legacyBibliography && <Button disabled={Boolean(progress)} onClick={() => readZipWithEncoding(encoding ?? '')}>
          {t('重试', 'Try again')}
        </Button>}
        {report?.main && <>
          <Button icon={Download} disabled={saving} onClick={() => downloadOverleafReport(plan.title, report, t, locale)}>
            {t('下载报告', 'Download report')}
          </Button>
          <Button disabled={saving} onClick={() => downloadOverleafReport(plan.title, report, t, locale, 'json')}>
            {t('下载 JSON', 'Download JSON')}
          </Button>
        </>}
        {hasSources && <Button icon={FolderOpen} type="submit" variant={fromOverleaf ? undefined : 'primary'} disabled={saving || !ready}>
          {t('打开本机副本', 'Open local copy')}
        </Button>}
        {fromOverleaf && hasSources && <Button type="submit" value={repair ? 'repair-compile' : 'compile'}
          variant="primary" disabled={saving || !ready}>
          {repair ? t('修复并编译', 'Repair and compile') : t('打开并编译', 'Open and compile')}
        </Button>}
      </div>
    </form>
  </Dialog>;
}
