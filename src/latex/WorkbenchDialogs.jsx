import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert } from 'lucide-react';
import { latexPackageReportFilename, webLocale } from '../app/web-locales.js';
import { Button, Dialog, IconButton, scrollItemIntoView, useFocusRequest } from '../shared/ui.jsx';
import { copyText } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { X } from 'lucide-react';
import { engineNames, engines, importedBibliography, texFile } from './project.js';
import { CompileEngineSwitch } from './CompileEngineSuggestion.jsx';
import { compileEngineIssueSuggestion, isCompileEngineIssue } from './compileEngineAdvice.js';
import { CompileLogDisclosure, CompileLogView } from './CompileLogDisclosure.jsx';
import { latexProblemCopy } from './problemReport.js';
import { DiagnosticFilters } from './DiagnosticFilters.jsx';
import { SpellingDictionary } from './SpellingReview.jsx';
import { compileLogRange, missingCompilePackage } from './diagnostics.js';
import { liveSyntaxIssueLabel, liveSyntaxPosition } from './LiveSyntaxStatus.jsx';
import { compileEnvironmentStart, compileRunawayStart, runawayOpening } from './diagnosticSourceDetails.js';
import { compileDiagnosticTranslator } from './diagnosticPresentation.js';
import { compileFailureLabel, compileRuntimeDownloadLabel } from './compileFailureLabel.js';
import { compilePackageRepair, diagnosticSubject, filterDiagnostics, graphicRepairTopic, missingGraphicRepair } from './diagnosticRepairs.js';
import { compileDiagnosticCopy, compileDiagnosticLocations, compileDiagnosticMarkdown, compileDiagnosticSourceNotes, compileHintText, compileLogTailNotice,
  englishCompileDiagnostics } from './diagnosticText.js';
import { diagnosticLocations, diagnosticSourceIndex } from './reviewTrialImpact.js';
import { compileDiagnosticCommentRange } from './compileReportDiagnostics.js';
import { fileTreeCopy } from './fileTreeCopy.js';
import { newProjectFileExtensions, typedProjectFileExtension } from './newProjectFile.js';
import { SourceZoomSelect } from './SourceZoom.jsx';
import { latexThemeOptions } from './themePreference.js';
import { sourceLineHeights, sourceZoom } from './viewPreferences.js';
import { useWorkbenchLayoutCopy } from './WorkbenchLayoutMenus.jsx';

export function FileForm({ modal, dismiss, apply }) {
  const { t, locale } = useLanguage();
  const copy = fileTreeCopy(locale);
  const rename = modal.type.startsWith('rename');
  const folder = modal.type.endsWith('folder');
  const creatingFile = !rename && !folder;
  const [name, setName] = useState(rename ? modal.path : '');
  const [extension, setExtension] = useState('.tex');
  const [startDocument, setStartDocument] = useState(false);
  const typedExtension = creatingFile ? typedProjectFileExtension(name.trim()) : '';
  const fileExtension = typedExtension || extension;
  const canStartDocument = creatingFile && fileExtension === '.tex';
  const title = folder ? (rename ? copy.renameFolder : copy.newFolder)
    : (rename ? t('文件重命名', 'Rename file') : t('新建文件', 'New file'));
  const action = rename ? t('重命名', 'Rename') : folder ? copy.createFolder : t('创建文件', 'Create file');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [field, focusField] = useFocusRequest({ preventScroll: true });
  const request = useRef(null);
  const errorId = useId();
  const starterHelpId = useId();
  function close() {
    request.current = null;
    dismiss();
  }
  async function submit(event) {
    event.preventDefault();
    const destination = name.trim();
    if (!destination || request.current) return;
    const current = {};
    request.current = current;
    setSubmitting(true);
    focusField();
    const path = modal.parent ? modal.parent + '/' + destination : destination;
    const message = await apply(path, creatingFile ? { extension, startDocument: canStartDocument && startDocument } : undefined);
    if (request.current !== current) return;
    request.current = null;
    setSubmitting(false);
    setError(message ?? '');
  }
  return <Dialog title={title} dismiss={close} initialFocus={field}>
    <form className="latex-dialog-form" onSubmit={submit} aria-busy={submitting || undefined}>
      <label>{folder && !rename ? copy.folderName : t('项目内路径', 'Path in project')}
        {modal.parent && <bdi>{modal.parent}/</bdi>}<input ref={field} value={name} maxLength={240}
        placeholder={folder ? 'figures' : creatingFile ? 'method' : 'method.tex'}
        readOnly={submitting} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} onChange={(event) => {
          setError('');
          setName(event.target.value);
        }} /></label>
      {error && <p id={errorId} className="error-text" role="alert"><FailureMessage failure={error} /></p>}
      {creatingFile && <label>{t('文件类型', 'File type')}
        <select value={fileExtension} disabled={submitting || Boolean(typedExtension)} onChange={(event) => {
          setError('');
          setExtension(event.target.value);
        }}>
          <option value=".tex">LaTeX (.tex)</option>
          <option value=".bib">BibTeX (.bib)</option>
          <option value=".txt">{t('纯文本', 'Plain text')} (.txt)</option>
          <option value=".sty">{t('LaTeX 宏包', 'LaTeX package')} (.sty)</option>
          <option value=".cls">{t('LaTeX 文档类', 'LaTeX class')} (.cls)</option>
          {!newProjectFileExtensions.includes(fileExtension) && <option value={fileExtension}>{t('使用文件名中的扩展名', 'Use filename extension')}</option>}
        </select>
      </label>}
      {canStartDocument && <>
        <label className="latex-checkbox"><input type="checkbox" checked={startDocument} disabled={submitting} aria-describedby={starterHelpId}
          onChange={(event) => setStartDocument(event.target.checked)} />{t('使用 LaTeX 文档模板', 'Start with a LaTeX document')}</label>
        <p className="latex-help" id={starterHelpId}>{startDocument
          ? t('可在文件操作中试编译此文件，或将其设为主文件。', 'In File actions, choose Trial compile this file or Set as main document.')
          : t('在主文件中用 {command} 引入此文件。', 'Include this file in the main document with {command}.', { command: '\\input{path/to/file.tex}' })}</p>
      </>}
      <div className="dialog-actions"><Button type="button" onClick={close}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!name.trim() || submitting}>{action}</Button></div>
    </form>
  </Dialog>;
}

function currentDiagnosticRequest(request, issues, compiledProject, log) {
  return request && request.issues === issues && request.compiledProject === compiledProject &&
    (request.kind !== 'raw' || request.log === log);
}

function GraphicRepair({ plan, repair }) {
  const { t } = useLanguage();
  const [choice, setChoice] = useState('');
  const selected = plan.paths.includes(choice) ? choice : plan.paths[0];
  return <div className="latex-graphic-repair">
    <label>{t('项目图片', 'Project image')}
      <select dir="ltr" aria-label={t('项目图片', 'Project image')} value={selected} onChange={event => setChoice(event.target.value)}>
        {plan.paths.map(path => <option key={path} value={path}>{path}</option>)}
      </select>
    </label>
    <button type="button" className="latex-link-button" onClick={() => repair(graphicRepairTopic(plan, selected))}>
      {t('预览修改', 'Preview changes')}{' '}<code dir="ltr">{selected}</code>
    </button>
  </div>;
}

export function IssuePanel({ issues, liveSyntax, log, logTruncated, logTruncatedAtEnd, bibliographyLog, compiledProject, project, select, dismiss, recover, repair, repairPackage, headingRef,
  englishDiagnostics, collectErrors, onReport, shareCompilation, withdrawCompilation, diagnosticSourceCurrent,
  openProjectCompilation, commentOnDiagnostic, diagnosticRequest, switchEngine }) {
  const { locale, t, formatNumber } = useLanguage();
  const problemCopy = latexProblemCopy(locale);
  const [mode, setMode] = useState('issues');
  const raw = mode === 'raw' || mode === 'bibliography' && bibliographyLog;
  const [query, setQuery] = useState('');
  const [file, setFile] = useState('');
  const [target, setTarget] = useState(null);
  const handledRequest = useRef(null);
  const diagnostics = useRef(null);
  const [selectedRow, focusSelectedRow] = useFocusRequest({ preventScroll: true });
  const [rawLogButton, focusRawLog] = useFocusRequest();
  const [bibliographyLogButton, focusBibliographyLog] = useFocusRequest();
  const selectedRowLabel = useId();
  const currentTarget = useMemo(() => {
    if (!target || target.request.compiledProject !== compiledProject || !issues.includes(target.issue)) return null;
    if (target.request.kind !== 'raw' || target.request.log === log) return target;
    return { ...target, range: compileLogRange(log, target.issue, compiledProject) };
  }, [compiledProject, issues, log, target]);
  useLayoutEffect(() => {
    if (target && !currentTarget) setTarget(null);
    if (!diagnosticRequest || handledRequest.current === diagnosticRequest) return;
    handledRequest.current = diagnosticRequest;
    if (!currentDiagnosticRequest(diagnosticRequest, issues, compiledProject, log)) return;
    if (diagnosticRequest.kind === 'first') {
      const error = issues.findIndex((issue) => issue.severity === 'error');
      const index = error >= 0 ? error : issues.findIndex((issue) => issue.severity === 'warning');
      setTarget({ request: diagnosticRequest, issue: issues[index] });
      setMode('issues');
      setQuery('');
      setFile('');
      if (index >= 0) focusSelectedRow();
    } else if (diagnosticRequest.kind === 'raw' && issues.includes(diagnosticRequest.issue)) {
      const range = compileLogRange(log, diagnosticRequest.issue, compiledProject);
      setTarget({ request: diagnosticRequest, issue: diagnosticRequest.issue, range });
      setMode('raw');
    }
  }, [target, currentTarget, diagnosticRequest, issues, compiledProject, log, focusSelectedRow]);
  useLayoutEffect(() => {
    if (currentTarget?.request.kind === 'first' && diagnostics.current &&
        selectedRow.current?.contains(diagnostics.current.ownerDocument.activeElement)) {
      scrollItemIntoView(diagnostics.current, selectedRow.current);
    }
  }, [currentTarget, selectedRow]);
  const [copyStatus, setCopyStatus] = useState(null);
  const copyRequest = useRef(null);
  const copyContextId = useId();
  const provenanceId = useId();
  const showProvenance = diagnosticSourceCurrent !== undefined && Boolean(issues.length || log || bibliographyLog);
  useLayoutEffect(() => () => { copyRequest.current = null; }, [issues, compiledProject, raw]);
  const packageActions = Boolean(repairPackage);
  const commentActions = Boolean(commentOnDiagnostic);
  const engineActions = Boolean(switchEngine && project && compiledProject && diagnosticSourceCurrent);
  const { entries, notices } = useMemo(() => {
    const translateDiagnostic = compileDiagnosticTranslator(locale, t);
    const localizedHints = englishDiagnostics && webLocale(locale).id !== 'en';
    const notices = [];
    const occurrences = new Map();
    const actionable = issues.flatMap((issue) => {
      if (issue.severity === 'info') {
        notices.push(issue.message);
        return [];
      }
      const identity = JSON.stringify([issue.severity, issue.fatal, issue.path, issue.line, issue.message]);
      const occurrence = occurrences.get(identity) ?? 0;
      occurrences.set(identity, occurrence + 1);
      const brace = diagnosticSourceCurrent && compiledProject ? runawayOpening(issue, compiledProject.files, liveSyntax) : null;
      return [{ issue, id: identity + occurrence, brace, topic: diagnosticSubject(issue, project, brace) }];
    });
    const index = actionable.some(({ topic }) => topic && ['citation', 'reference', 'duplicate'].includes(topic.type))
      ? diagnosticSourceIndex(project) : null;
    const entries = actionable.map(({ issue, id, topic, brace }) => {
      const spelling = topic?.type === 'spelling' ? topic.fix : null;
      const matchedLocations = !project ? [] : issue.index ? topic?.locations || [] : (topic?.type === 'database' ? [{ path: topic.path }]
        : diagnosticLocations(topic || { type: 'warning' }, [issue], index, project));
      const braceLocation = brace && { path: brace.path, line: brace.line, column: brace.column, selectionLength: brace.to - brace.from };
      const opening = braceLocation || (compiledProject && (compileEnvironmentStart(issue, compiledProject.files) ??
        compileRunawayStart(issue, compiledProject.files)));
      const locations = spelling ? [spelling] : opening ? [...matchedLocations, opening] : matchedLocations;
      const missingPackage = missingCompilePackage(issue);
      const packageLookup = missingPackage && (spelling ? spelling.insert + '.sty' : missingPackage);
      const packagePlan = packageActions ? compilePackageRepair(project, issue) : null;
      const commentRange = commentActions ? compileDiagnosticCommentRange(issue, compiledProject) : null;
      const hint = compileHintText(issue.hint, translateDiagnostic);
      const engineIssue = isCompileEngineIssue(issue);
      const suggestedEngine = engineIssue && engineActions ? compileEngineIssueSuggestion(issue, compiledProject) : null;
      const showNativeMessage = localizedHints && !spelling &&
        ['text-underscore', 'text-ampersand', 'environment-mismatch', 'package', 'unicode'].includes(issue.hint);
      const localizedSummary = engineIssue || showNativeMessage || localizedHints && (spelling || issue.hint === 'command' && issue.commandLocation)
        ? hint?.summary : undefined;
      const heading = brace ? liveSyntaxPosition(brace, t, formatNumber) + ' ' + liveSyntaxIssueLabel(brace, t)
        : issue.offlineRecovery ? t('新版编译资源尚未就绪。可以在离线版本继续编译当前项目。',
          'The updated compiler is still being prepared. Open the offline version to compile this project.')
        : compileFailureLabel(issue.compileFailure, locale) ??
          compileRuntimeDownloadLabel(issue.runtimeDownload, locale, t) ?? localizedSummary ?? issue.message;
      const indexLabel = issue.index ? t('生成索引第 {value} 行', 'Generated index line {value}', { value: issue.index.line }) : '';
      const notes = compileDiagnosticSourceNotes(issue, t, formatNumber);
      if (spelling && localizedSummary && !issue.commandLocation) notes.push(spelling.expected + '.sty');
      if (showNativeMessage && issue.message !== heading) notes.push(issue.message);
      const guidance = !spelling && !brace && hint?.guidance;
      const graphic = !topic && diagnosticSourceCurrent && missingGraphicRepair(issue, project);
      const searchText = [heading, issue.compilerContext, indexLabel, ...notes, guidance, topic?.fix?.insert].filter(Boolean).join(' ');
      return { issue, id, topic, spelling, graphic, locations, braceLocation, packageLookup, packagePlan, commentRange, heading, indexLabel, notes, guidance, searchText, suggestedEngine,
        key: topic?.key ?? packagePlan?.issue.packageRepair.package, message: issue.message };
    });
    return { entries, notices };
  }, [issues, liveSyntax, project, packageActions, commentActions, engineActions, diagnosticSourceCurrent, compiledProject, englishDiagnostics, locale, t, formatNumber]);
  const files = [...new Set(entries.flatMap(({ locations }) => locations.map(({ path }) => path)))].sort();
  const activeFile = files.includes(file) ? file : '';
  const visible = filterDiagnostics(entries, query, activeFile).sort((a, b) =>
    Number(b.issue.severity === 'error') - Number(a.issue.severity === 'error'));
  const englishLog = englishDiagnostics && !raw ? englishCompileDiagnostics(entries) : '';
  const englishLabel = t('英文诊断', 'English diagnostics');
  const noticeLabel = compileDiagnosticTranslator(locale, t)('编译提示', 'Compiler notices');
  const logIsTail = logTruncated && !logTruncatedAtEnd;
  const hasErrors = entries.some(({ issue }) => issue.severity === 'error');
  const copied = copyStatus?.issues === issues && copyStatus.compiledProject === compiledProject ? copyStatus.copied : null;

  function changeMode(next) {
    setTarget(null);
    setMode(next);
  }

  async function copyDiagnostic(trigger, value) {
    const request = { trigger };
    copyRequest.current = request;
    setCopyStatus(null);
    const active = () => copyRequest.current === request && request.trigger.isConnected;
    try {
      await copyText(value, { allowFallback: active, exactText: true });
      if (active()) setCopyStatus({ issues, compiledProject, copied: true });
    } catch {
      if (active()) setCopyStatus({ issues, compiledProject, copied: false });
    }
  }
  const collectionNotice = collectErrors?.status === 'unavailable' ? t('无法收集更多错误。', 'Could not collect more errors.')
    : collectErrors?.status === 'none' ? t('本次未找到更多错误。', 'No additional errors were found in this pass.') : '';
  const provenance = showProvenance && <p id={provenanceId} className="latex-help" aria-live="polite">
    {diagnosticSourceCurrent ? t('本浏览器的诊断', 'Diagnostics from this browser')
      : t('本浏览器较早的诊断', 'Earlier diagnostics from this browser')}
  </p>;
  const collectionAction = collectErrors && <button type="button" className="latex-link-button latex-collect-errors"
    aria-disabled={!collectErrors.collecting && collectErrors.disabled}
    onClick={() => {
      if (collectErrors.collecting) collectErrors.stop();
      else if (!collectErrors.disabled) void collectErrors.run();
    }}
    onKeyDown={(event) => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); }}>
    {collectErrors.collecting ? t('停止', 'Stop') : t('收集更多错误', 'Collect more errors')}
  </button>;
  const logActions = <>
    <button ref={rawLogButton} type="button" className="latex-link-button" onClick={() => {
      changeMode(mode === 'raw' ? 'issues' : 'raw'); focusRawLog();
    }}>
      {mode === 'raw' ? t('结构化诊断', 'Show diagnostics') : t('查看原始日志', 'Raw log')}</button>
    {bibliographyLog && <button ref={bibliographyLogButton} type="button" className="latex-link-button" aria-pressed={mode === 'bibliography'}
      onClick={() => { changeMode(mode === 'bibliography' ? 'issues' : 'bibliography'); focusBibliographyLog(); }}>
      {t('参考文献日志', 'Bibliography log')}</button>}
  </>;
  return <section className="latex-issues" aria-label={t('编译诊断', 'Compile diagnostics')}
    aria-describedby={showProvenance ? provenanceId : undefined}>
    <header><strong ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{t('编译诊断', 'Compile diagnostics')}</strong>
      {dismiss && <IconButton icon={X} label={t('关闭诊断', 'Close diagnostics')} onClick={dismiss} />}
    </header>
    {raw ? <>
      <div className="latex-inline-actions latex-diagnostic-notice">{logActions}{collectErrors?.collecting && collectionAction}</div>
      {mode === 'raw' && logTruncated && <p className="latex-help">{logIsTail ? compileLogTailNotice(t) :
        t('日志较长，这里保留开头，较后的内容已省略。', 'This log is long. The retained beginning omits later entries.')}</p>}
      {mode === 'raw' ? <CompileLogView log={log || t('还没有编译日志。', 'No compile log yet.')}
        label={logIsTail ? t('编译日志末尾', 'Compile log tail') : t('原始编译日志', 'Original compile log')}
        focusTarget={currentTarget?.request.kind === 'raw' ? currentTarget : null}
        copyLabel={log ? t('复制', 'Copy') : undefined}
        filename={log ? (logIsTail ? 'compile-tail.log' : logTruncatedAtEnd ? 'compile-start.log' : 'compile.log') : undefined}
        downloadLabel={logIsTail ? t('下载日志末尾', 'Download log tail') : t('下载编译日志', 'Download compile log')} />
        : <pre tabIndex={0}>{bibliographyLog}</pre>}
      {provenance && <div className="latex-diagnostic-notice">{provenance}</div>}
    </> : <div className="latex-diagnostics" ref={diagnostics}>
      {visible.map(({ issue, id, topic, spelling, graphic, locations, braceLocation, packageLookup, packagePlan, commentRange, heading, indexLabel, notes, guidance, suggestedEngine }) => {
        const selected = currentTarget?.request.kind === 'first' && currentTarget.issue === issue;
        return <div key={id} className={'latex-issue ' + issue.severity + (issue.fatal ? ' fatal' : '')}
          data-diagnostic-selected={selected || undefined} ref={selected ? selectedRow : undefined}
          role={selected ? 'group' : undefined} tabIndex={selected ? -1 : undefined} aria-labelledby={selected ? selectedRowLabel : undefined}>
          <CircleAlert size={16} /><div>
            <strong id={selected ? selectedRowLabel : undefined}>{braceLocation
              ? <button type="button" className="latex-link-button" onClick={() => {
                if (liveSyntax?.path !== braceLocation.path || liveSyntax.isCurrent()) select(braceLocation);
              }}>{heading}</button> : heading}</strong>
            {braceLocation && <small dir="ltr">{issue.message}</small>}
            {issue.compilerContext && <small dir="ltr">{issue.compilerContext}</small>}
            {issue.index && <small>{indexLabel}</small>}
            {diagnosticSourceCurrent !== false && compileDiagnosticLocations(locations).filter(location => location !== braceLocation)
              .map(location => <button type="button" className="latex-link-button" key={location.path + ':' + location.line} onClick={() => select(location)}>
                <bdi dir="ltr">{location.path}:{location.line}</bdi></button>)}
            {notes.map((note, index) => <small dir="auto" key={index}>{
              issue.commandLocation && note.endsWith(issue.commandLocation.command)
                ? <>{note.slice(0, -issue.commandLocation.command.length)}<bdi dir="ltr">{issue.commandLocation.command}</bdi></>
                : note}</small>)}
            {guidance && <small>{guidance}</small>}
            {graphic && repair && <GraphicRepair plan={graphic} repair={repair} />}
            {suggestedEngine && <CompileEngineSwitch suggestion={suggestedEngine} onSwitch={() => switchEngine(suggestedEngine, compiledProject)} />}
            <button type="button" className="latex-link-button" aria-describedby={copyContextId}
              onClick={(event) => copyDiagnostic(event.currentTarget, compileDiagnosticCopy({ issue, locations }, compiledProject))}>
              {t('复制诊断', 'Copy diagnostic')}</button>
            {commentRange && <button type="button" className="latex-link-button" onClick={() => commentOnDiagnostic(commentRange)}>
              {t('为此错误添加批注', 'Comment on this error')}</button>}
            {packageLookup && <a className="latex-link-button" target="_blank" rel="noopener"
              href={'../' + latexPackageReportFilename(locale) + '#package=' + encodeURIComponent(packageLookup)}>
              {compileDiagnosticTranslator(locale, t)('查找宏包', 'Look up package')}
            </a>}
            {packagePlan && repairPackage && <Button className="latex-diagnostic-repair-button"
              onClick={(event) => repairPackage(packagePlan, event.currentTarget)}>{t('检查宏包修复', 'Review package fix')}</Button>}
            {topic && repair && <Button className="latex-diagnostic-repair-button" onClick={(event) => repair(topic, event.currentTarget)}>
              {spelling || topic.type === 'syntax' ? <>{t('预览修改', 'Preview changes')}{' '}<code dir="ltr">{topic.fix.insert.trim()}</code></>
                : topic.type === 'index-entry' ? t('检查索引条目', 'Review index entry') : t('查看修复选项', 'Review repair options')}</Button>}
          </div>
        </div>;
      })}
      {!visible.length && (entries.length > 0 || notices.length === 0) &&
        <p>{entries.length ? t('未找到匹配的诊断。', 'No matching diagnostics.')
          : t('当前没有编译诊断。', 'No compile diagnostics.')}</p>}
      <div className="latex-inline-actions latex-diagnostic-tools">
        {collectionAction}
        {hasErrors && <button type="button" className="latex-link-button" aria-describedby={copyContextId}
          onClick={(event) => copyDiagnostic(event.currentTarget, compileDiagnosticMarkdown(entries, compiledProject))}>
          {t('复制全部错误（Markdown）', 'Copy all errors as Markdown')}</button>}
        {logActions}
        {onReport && <button type="button" className="latex-link-button" onClick={onReport}>{problemCopy.report}</button>}
        {recover && <button type="button" className="latex-link-button" onClick={recover}>{t('找回已编译稿件', 'Find a successful version')}</button>}
        {openProjectCompilation && <button type="button" className="latex-link-button" onClick={openProjectCompilation}>
          {t('项目编译结果', 'Project compilation result')}
        </button>}
      </div>
      {collectErrors?.collecting && <p className="latex-help" role="status">{t('正在收集错误…', 'Collecting errors…')}</p>}
      {(collectionNotice || collectErrors?.limited) && <p className="latex-help" role="status">
        {collectionNotice}{collectionNotice && collectErrors.limited && ' '}
        {collectErrors?.limited && t('本次诊断已达到上限。', 'The diagnostic pass reached its limit.')}
      </p>}
      {copied !== null && <p role="status">{copied ? t('已复制', 'Copied') : t('无法复制诊断。', 'Could not copy diagnostics.')}</p>}
      {(entries.length > 1 || query) && <DiagnosticFilters label={t('搜索诊断', 'Search diagnostics')}
        query={query} file={activeFile} files={files} setQuery={setQuery} setFile={setFile}
        total={entries.length} shown={visible.length} />}
      {entries.length > 0 && <p id={copyContextId} className="latex-help">
        {t('复制的诊断可能附上编译时的少量源码。', 'Copied diagnostics may include short excerpts from the compiled source.')}</p>}
      {englishLog && <CompileLogDisclosure title={englishLabel} label={englishLabel} log={englishLog} language="en"
        copyLabel={t('复制英文诊断', 'Copy English diagnostics')} />}
      {notices.length > 0 && <CompileLogDisclosure title={noticeLabel + ' · ' + formatNumber(notices.length)}
        label={noticeLabel} log={notices.join('\n')} language="en" />}
      {provenance}
      {/* A background pass can replace the initial report and cancel its pending receipt. */}
      {!collectErrors?.scheduled && !collectErrors?.collecting && shareCompilation}
      {withdrawCompilation}
    </div>}
  </section>;
}

export function EditorSettings({ view, update, spelling, dismiss, theme }) {
  const { t, formatNumber } = useLanguage();
  const copy = useWorkbenchLayoutCopy();
  return <Dialog title={t('编辑器设置', 'Editor settings')} dismiss={dismiss}>
    <div className="latex-dialog-form">
      <label>{copy.theme}
        <select value={theme.choice} onChange={event => theme.change(event.target.value)}>
          {latexThemeOptions.map(choice => <option key={choice} value={choice}>{copy.themeOptions[choice]}</option>)}
        </select>
      </label>
      <label>{t('源码缩放', 'Source zoom')}
        <SourceZoomSelect percent={sourceZoom(view).percent} change={(editorZoom) => update({ editorZoom })} />
      </label>
      <label>{t('行高', 'Line height')}
        <select value={view.lineHeight} onChange={(event) => update({ lineHeight: Number(event.target.value) })}>
          {sourceLineHeights.map((height) => <option key={height} value={height}>{formatNumber(height)}</option>)}
        </select>
      </label>
      <label className="latex-checkbox"><input type="checkbox" checked={view.sourceWheelZoom}
        onChange={(event) => update({ sourceWheelZoom: event.target.checked })} />
        {t('Ctrl+滚轮缩放源码', 'Zoom source with Ctrl+wheel')}
      </label>
      <label className="latex-checkbox"><input type="checkbox" checked={view.wrap} onChange={(event) => update({ wrap: event.target.checked })} />
        {t('自动换行', 'Wrap long lines')}</label>
      <label className="latex-checkbox"><input type="checkbox" checked={view.autoCompleteSource}
        onChange={(event) => update({ autoCompleteSource: event.target.checked })} />
        {t('自动补全', 'Automatic completion')}</label>
      <label className="latex-checkbox"><input type="checkbox" checked={view.autoCloseSourceBrackets}
        onChange={(event) => update({ autoCloseSourceBrackets: event.target.checked })} />
        {t('自动配对括号', 'Automatic bracket pairing')}</label>
      <label className="latex-checkbox"><input type="checkbox" checked={view.liveSyntax}
        onChange={(event) => update({ liveSyntax: event.target.checked })} />
        {t('实时语法检查', 'Live syntax checking')}</label>
      <label className="latex-checkbox"><input type="checkbox" checked={view.spelling} aria-describedby="latex-source-spelling-help"
        onChange={(event) => update({ spelling: event.target.checked })} />
        {t('写作时检查拼写', 'Check spelling while typing')}</label>
      <SpellingDictionary language={spelling.profile.language}
        change={(language) => spelling.update((current) => ({ ...current, language }))} />
      <p className="latex-help" id="latex-source-spelling-help">{t('在标记的词语上按 Alt + Enter 或点右键。也可从源码下方打开建议。',
        'Press Alt + Enter or right-click a marked word. You can also open suggestions below the source.')}</p>
      <label className="latex-checkbox"><input type="checkbox" checked={view.followSource} aria-describedby="latex-follow-source-help"
        onChange={(event) => update({ followSource: event.target.checked })} />
        {t('PDF 跟随源码光标', 'PDF follows source cursor')}</label>
      <p className="latex-help" id="latex-follow-source-help">
        {t('并排显示时，移动源码光标会定位到当前编译的 PDF。', 'In side-by-side view, move the source cursor to locate it in the current compiled PDF.')}
      </p>
      <div className="dialog-actions"><Button variant="primary" onClick={dismiss}>{t('完成', 'Done')}</Button></div>
    </div>
  </Dialog>;
}

export function Settings({ project, settings, auto, packages, setAuto, setPackages, chooseBibliography, rebuild, dismiss, children }) {
  const { t } = useLanguage();
  const provided = importedBibliography(project);
  return <Dialog title={t('编译设置', 'Compiler settings')} dismiss={dismiss}>
    <div className="latex-dialog-form">
      <label>{t('编译器', 'Engine')}<select value={project.engine} onChange={(event) => { if (project.main) settings.set('engine', event.target.value); }}>
        {engines.map((key) => <option key={key} value={key}>{engineNames[key]}</option>)}
      </select></label>
      <label>{t('主文件', 'Main document')}<select value={project.main || ''} disabled={!project.main} onChange={(event) => settings.set('main', event.target.value)}>
        {Object.keys(project.files).filter(texFile).sort().map((path) => <option key={path} value={path}>{path}</option>)}
      </select></label>
      <label className="latex-checkbox"><input type="checkbox" checked={auto} onChange={(event) => setAuto(event.target.checked)} />{t('编辑后自动编译', 'Compile automatically after editing')}</label>
      <label className="latex-checkbox"><input type="checkbox" checked={packages} disabled={project.engine === 'xelatex'} onChange={(event) => setPackages(event.target.checked)} />
        {t('允许从公开镜像下载更多 TeX 包', 'Fetch additional TeX packages from the public mirror')}</label>
      <Button onClick={rebuild} disabled={!rebuild}>{t('从头重新编译', 'Recompile from scratch')}</Button>
      {children}
      {provided && <fieldset className="latex-bibliography-settings">
        <legend>{t('参考文献', 'Bibliography')}</legend>
        <p>{project.regenerateBibliography
          ? t('当前从项目里的 .bib 生成书目。', 'The bibliography is built from the project .bib files.')
          : <>{t('当前优先使用 ', 'Compiler prefers ')}<code>{provided}</code></>}</p>
        <Button onClick={() => chooseBibliography(!project.regenerateBibliography)}>
          {project.regenerateBibliography ? t('改用已有 .bbl 并编译', 'Use existing .bbl and compile')
            : t('从项目 .bib 重新生成并编译', 'Build from project .bib files and compile')}</Button>
      </fieldset>}
      <p className="latex-help">{t('编译在本机运行。首次使用某个引擎或宏包时会下载相应文件。', 'Compilation is local. An engine or package downloads on first use.')}</p>
      <div className="dialog-actions"><Button variant="primary" onClick={dismiss}>{t('完成', 'Done')}</Button></div>
    </div>
  </Dialog>;
}
