import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, LocateFixed } from 'lucide-react';
import { Button, DiagnosticDetails, Dialog, IconButton, Loader } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { engineNames, sameTypesetting } from './project.js';
import { useCompile } from './useCompile.js';
import { PreparedTrialDialog } from './ReferenceFormatReview.jsx';
import { SourceLocationDisclosure } from './SourceExcerpt.jsx';
import { reviewWordTrial } from './wordManuscriptTrial.js';
import { usePreparedTrial } from './usePreparedTrial.js';
import { wordDestinations, wordManuscriptPlan, wordReview, wordSections } from './wordManuscript.js';
import { TransferDetails } from './TransferDetails.jsx';
import { loadWordManuscript } from './wordManuscriptClient.js';
import { WordTrialDiagnostic } from './WordTrialDiagnostic.jsx';

const key = (title) => title.trim().normalize('NFKC').toLowerCase();

function defaultSections(sections, preferred) {
  const matches = preferred?.heading && sections.filter(({ title }) => key(title) === key(preferred.heading.title));
  if (matches?.length === 1) return new Set([matches[0].id]);
  return new Set(sections.map(({ id }) => id));
}

function ReviewWordChanges({ review }) {
  const { t } = useLanguage();
  return <details className="latex-word-review" open>
    <summary>{t('核对 Word 修订', 'Review Word changes')} · {review.length}</summary>
    <ul>{review.map(({ type, text, title, author }, index) => {
      const removed = type.endsWith('deletion');
      const paragraph = type.startsWith('paragraph-');
      return <li key={index}>
        <small>{[title, author, removed ? t('修订前', 'Before') : t('修订后', 'After')].filter(Boolean).join(' · ')}</small>
        {text ? removed ? <del>{text}</del> : <ins>{text}</ins> :
          <span>{paragraph ? t('段落边界变动', 'Paragraph break changed') : t('结构变动', 'Structure changed')}</span>}
      </li>;
    })}</ul>
  </details>;
}

function WordTrialChanges({ plan }) {
  const { t } = useLanguage();
  const { changes, current, additions } = plan;
  const packages = changes[current.main]?.find(({ insert }) => /^\n?\\usepackage\b/.test(insert))?.insert.trim();
  const omitted = {
    media: t('部分图片只保留了说明文字', 'Some images retain only their descriptions'),
    math: t('部分公式保留为文字', 'Some equations are retained as text'),
    links: t('部分链接目标未随所选章节导入', 'Some link destinations are outside the imported sections'),
    citations: t('Word 引用保留为正文文字', 'Word citations are retained as text'),
    formatting: t('部分 Word 样式已按模板简化', 'Some Word formatting has been simplified for the template'),
    'table-headers': t('部分 Word 表头只在原行显示一次', 'Some Word table headers appear once in their original rows'),
  };
  return <>
    <div className="latex-native-trial-context latex-multipage-context"><FileText size={18} aria-hidden="true" />
      <code title={plan.path + ':' + plan.line}>{plan.path}:{plan.line}</code>
      {plan.importSettings && <span>{t('编译器 · {name}', 'Compiler · {name}', { name: engineNames[plan.draft.engine] })}</span>}
    </div>
    {plan.packageRepairs.length > 0 && <p className="latex-help">
      {t('宏包修复会随导入一起应用 ', 'The import includes these package repairs ')}
      <code>{plan.packageRepairs.map((repair) => repair.package).join(', ')}</code>
    </p>}
    {plan.reusedHeading && <p className="latex-help">
      {t('沿用模板标题 ', 'Keeps template heading ')}<strong>{plan.reusedHeading}</strong>
    </p>}
    {plan.content.omitted.length > 0 && <ul className="latex-word-warnings">
      {plan.content.omitted.map((item) => <li key={item}>{omitted[item]}</li>)}
    </ul>}
    <details className="latex-reference-format-source">
      <summary>{t('查看源码和新增文件', 'Review source and added files')}</summary>
      {packages && <code>{packages}</code>}
      {Object.keys(additions).map((name) => <div key={name}><code>{name}</code></div>)}
      {plan.comments > 0 && <p className="latex-help">
        {t('Word 批注写入源码注释', 'Word comments saved as source comments')} · {plan.comments}
      </p>}
      <pre className="latex-paste-source">{plan.content.source}</pre>
    </details>
  </>;
}

function TableWidthOptions({ plan, preview, disabled }) {
  const { t } = useLanguage();
  const [choice, setChoice] = useState(null);
  const tables = plan.tables.filter(({ columns }) => columns > 1);
  if (!tables.length) return null;
  const labels = {
    word: t('沿用 Word 固定列宽', 'Fixed Word proportions'),
    contents: t('按内容调整', 'Fitted to contents'),
    equal: t('均分列宽', 'Equal widths'),
  };
  const used = [...new Set(tables.map(({ width }) => width))].map((width) => labels[width]);
  const value = choice?.plan === plan ? choice.mode : plan.columnWidths;
  return <details className="latex-reference-format-source latex-word-widths">
    <summary>{t('表格列宽', 'Table column widths')}<small>{used.join(' / ')}</small></summary>
    <div>
      <label>
        <span>{t('试编列宽', 'Column width mode')}</span>
        <select value={value} disabled={disabled} onChange={(event) => setChoice({ plan, mode: event.target.value })}>
          <option value="automatic">{t('自动 · 沿用已固定的列宽', 'Automatic · keep fixed Word widths')}</option>
          <option value="contents">{t('按内容调整', 'Fit to contents')}</option>
          <option value="equal">{t('均分列宽', 'Equal widths')}</option>
        </select>
      </label>
      <Button onClick={() => {
        // The new plan owns the submitted mode. A restored plan then displays its own mode.
        setChoice(null);
        preview(value);
      }} disabled={disabled || value === plan.columnWidths}>
        {t('试编新列宽', 'Preview these widths')}
      </Button>
    </div>
  </details>;
}

function WordTableLocation({ review, path, files, reveal, disabled, retained }) {
  const { t } = useLanguage();
  if (!review) return null;
  const { anchor, target, matchedColumn, matchedText, text, rowLabel, line } = review;
  const column = target && matchedColumn !== anchor.column ? undefined : anchor.column;
  const shown = rowLabel || matchedText || text;
  const reading = shown && <code>{shown}</code>;
  const place = t('表 {table} · 第 {row} 行', 'Table {table} · Row {row}', { table: anchor.table + 1, row: anchor.row + 1 });
  return <div className="latex-word-row-review" data-retained={retained || undefined}>
    <div className="latex-word-row-details">
      <div role="status">
        <span>{place}{column !== undefined && t(' · 第 {column} 列', ' · Column {column}', { column: column + 1 })}</span>
        {!retained && <>{reading}<small><code>{path}:{line}</code></small></>}
        {!target && <small>{t('暂未确认这一行在 PDF 中的位置', 'The printed row location could not be confirmed')}</small>}
      </div>
      {retained && <SourceLocationDisclosure path={path} line={line} files={files}
        label={t('上次试编', 'Prior trial')} reading={shown} showLabel />}
    </div>
    {target && <IconButton type="button" icon={LocateFixed} label={t('在 PDF 中查看这一处', 'Show this location in the PDF')}
      disabled={disabled} onClick={reveal} />}
  </div>;
}

export function WordProjectImport({ file, project, externalPackages, create, dismiss }) {
  const { trialCompile, task } = useCompile(project, externalPackages, false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  async function apply(plan, verified, selectedFile) {
    if (saving) return;
    setSaving(true);
    setFailure('');
    try {
      if (await create(plan, verified, selectedFile, error => setFailure(error.message))) dismiss();
    } finally { setSaving(false); }
  }
  return <WordManuscriptDialog initial={file} preferredPath={project.main} opened={project} project={project}
    compile={trialCompile} busy={saving || Boolean(task)} apply={apply} dismiss={dismiss} saveError={failure} />;
}

export function WordManuscriptDialog({ initial, preferredPath, opened, project, compile, baselineLog, busy, apply, dismiss, saveError }) {
  const { t } = useLanguage();
  const picker = useRef(null);
  const choose = useRef(null);
  const active = useRef(null);
  const [base, setBase] = useState(opened);
  const [intake, setIntake] = useState(null);
  const [version, setVersion] = useState('');
  const [picked, setPicked] = useState(new Set());
  const [path, setPath] = useState('');
  const [keepComments, setKeepComments] = useState(false);
  const [problem, setProblem] = useState('');
  const [zoomLevel, setZoomLevel] = useState(() => window.innerWidth <= 360 ? 2 : null);
  const [reviewRequest, setReviewRequest] = useState(0);
  const placements = useMemo(() => wordDestinations(base), [base]);
  const preferred = placements.find(({ path }) => path === preferredPath) ?? placements[0];
  const stale = !sameTypesetting(base, project);
  const { attempt, begin, clear, restore } = usePreparedTrial(
    (plan, signal) => reviewWordTrial(plan, compile, signal, baselineLog), { keepPreview: true });

  async function read(file, reload = false) {
    active.current?.abort();
    clear();
    setProblem('');
    setIntake({ file, phase: 'check' });
    setVersion('');
    setPicked(new Set());
    setKeepComments(false);
    const request = new AbortController();
    active.current = request;
    try {
      const imported = await loadWordManuscript(file, request.signal, ({ phase, transfer }) => {
        if (!request.signal.aborted) setIntake({ file, phase, transfer });
      }, reload);
      if (request.signal.aborted) return;
      const review = wordReview(imported.review);
      const reviewSections = wordSections(imported.review);
      const versions = Object.fromEntries(Object.entries(imported.versions).map(([name, blocks]) => [name, wordSections(blocks)]));
      setIntake({ file, imported, review, reviewSections, versions });
      if (!versions.original) {
        setVersion('accepted');
        setPicked(defaultSections(versions.accepted, preferred));
      }
    } catch (failure) {
      if (!request.signal.aborted) setIntake({ file, failure });
    } finally {
      if (active.current === request) active.current = null;
    }
  }

  useEffect(() => {
    if (initial) void read(initial);
    return () => active.current?.abort();
  }, [initial]);

  function changeVersion(next) {
    const nextSections = intake.versions[next];
    const previous = intake.versions[version]?.filter(({ id }) => picked.has(id)) ?? [];
    const remembered = new Set(nextSections.filter(({ title }) =>
      previous.filter((section) => key(section.title) === key(title)).length === 1 &&
      nextSections.filter((section) => key(section.title) === key(title)).length === 1).map(({ id }) => id));
    setVersion(next);
    const all = version && previous.length === intake.versions[version].length;
    setPicked(all ? defaultSections(nextSections) : remembered.size ? remembered : defaultSections(nextSections, preferred));
    setProblem('');
  }

  function toggle(id) {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setProblem('');
  }

  const sections = intake?.versions?.[version] ?? [];
  const chosen = sections.filter(({ id }) => picked.has(id));
  const match = chosen.length === 1 && placements.filter(({ heading }) => heading && key(heading.title) === key(chosen[0].title));
  const destination = placements.find((candidate) => candidate.path === path) ?? (match?.length === 1 ? match[0] : preferred);

  function preview(layout = {}) {
    if (stale || busy || attempt?.pending || !intake?.imported) return;
    setProblem('');
    try {
      const plan = wordManuscriptPlan(base, destination, chosen, intake.imported, keepComments, intake.reviewSections, intake.review, layout);
      if (plan) void begin(plan);
      else setProblem(t('请选择带有可排版内容的 Word 章节。', 'Choose Word sections with content that can be typeset.'));
    } catch (failure) { setProblem(failure.message); }
  }

  function refresh() {
    clear();
    setProblem('');
    setPath('');
    setBase(project);
  }

  const recovery = attempt?.problem?.recovery;
  const recoveryLabel = {
    'full-width': t('预览全宽表格页', 'Preview full-width table pages'),
    'fit-columns': t('预览按内容列宽', 'Preview fitted columns'),
    'equal-columns': t('预览均分列宽', 'Preview equal columns'),
    paginate: t('预览跨页表格', 'Preview paginated tables'),
  };
  function changeLayout(overrides) {
    const { paginate, fullWidth, columnWidths, packageRepairs } = attempt.plan;
    const reviewAnchor = attempt.review?.anchor ?? attempt.plan.reviewAnchor;
    preview({ paginate, fullWidth, columnWidths, reviewAnchor, packageRepairs, ...overrides });
  }
  function recoverTable() {
    if (recovery === 'full-width') changeLayout({ fullWidth: true });
    if (recovery === 'paginate') changeLayout({ paginate: true });
    if (recovery === 'fit-columns') changeLayout({ columnWidths: 'contents' });
    if (recovery === 'equal-columns') changeLayout({ columnWidths: 'equal' });
  }
  const recoveryAction = recovery && <Button variant="primary" onClick={recoverTable} disabled={busy || stale}>
    {recoveryLabel[recovery]}
  </Button>;
  const reviewed = attempt?.review ? attempt : attempt?.previous;
  if (attempt) return <PreparedTrialDialog attempt={attempt} stale={stale} busy={busy}
    zoomLevel={zoomLevel ?? undefined} onZoomChange={setZoomLevel} retainView restore={restore}
    title={t('Word 导入预览', 'Word import preview')}
    inspectionTitle={t('待修正的试编 PDF', 'Trial PDF to review')} previewRequest={reviewRequest}
    previewContext={reviewed?.review && <WordTableLocation review={reviewed.review} path={reviewed.plan.path}
      files={reviewed.plan.draft.files} retained={reviewed !== attempt} disabled={stale || busy} reveal={() => setReviewRequest((value) => value + 1)} />}
    backLabel={t('返回导入选项', 'Back to import options')} applyLabel={t('应用导入', 'Apply import')}
    staleNotice={t('稿件已变化。返回后重新核对写入位置。', 'The manuscript changed. Go back to review the destination again.')}
    describeFailure={({ focusReturn, ...diagnostic }) => <WordTrialDiagnostic {...diagnostic}
      disabled={stale || busy || attempt.pending} recovery={diagnostic.showingPrevious ? recoveryAction : null}
      previewRepair={(repair) => {
        if (stale || busy || attempt.pending || repair !== attempt.packageTrial) return;
        void begin(repair.next);
        focusReturn();
      }} />}
    retryLabel={attempt.packageTrial ? t('原样重试', 'Retry without this fix') : t('重试本次', 'Retry this trial')}
    compactActionLabels={{ back: t('导入选项', 'Options'),
      retry: attempt.packageTrial ? t('原样重试', 'Retry as is') : t('重试', 'Retry'), restore: t('恢复上次', 'Restore'),
      preview: t('查看上次试编 PDF', 'View previous trial PDF') }}
    back={clear} retry={() => begin(attempt.plan)} apply={(plan, verified) => apply(plan, verified, intake.file)}
    locateText={attempt.plan.content.lead}
    recovery={recoveryAction}
    downloadName="word-import-trial.pdf" showDownloadLabel>
    <WordTrialChanges plan={attempt.plan} />
    {saveError && <p role="alert" className="error-text"><FailureMessage failure={saveError} /></p>}
    <TableWidthOptions plan={attempt.plan} disabled={busy || stale || attempt.pending}
      preview={(columnWidths) => changeLayout({ columnWidths })} />
    {(recovery === 'full-width' || attempt.plan.fullWidth) && <p className="latex-help">
      {t('长表使用独立的单栏页面。表格结束后恢复双栏。', 'Long tables use their own single-column pages. Two-column layout resumes after each table.')}
    </p>}
  </PreparedTrialDialog>;

  const phase = {
    check: t('正在检查 Word 文件…', 'Checking the Word file…'),
    reader: t('正在加载本机 Word 读取器…', 'Loading the local Word reader…'),
    structure: t('正在读取章节和修订…', 'Reading sections and tracked changes…'),
  };
  const readError = intake?.failure?.name === 'RuntimeUnavailable'
    ? t('Word 读取器尚未缓存。联网加载后可离线使用。', 'The Word reader is not cached yet. Reconnect once to use it offline.')
    : intake?.failure?.name === 'InvalidWordFile'
      ? t('请选择不超过 24 MiB 的 .docx 文件。', 'Choose a .docx file up to 24 MiB.')
      : intake?.failure && t('无法打开文件', 'Could not open file');
  const readDetail = intake?.failure && !['RuntimeUnavailable', 'InvalidWordFile'].includes(intake.failure.name)
    ? intake.failure.message : '';

  return <Dialog wide title={t('导入 Word 稿件', 'Import Word manuscript')} className="latex-content-dialog latex-writing-dialog latex-word-import"
    initialFocus={choose} dismiss={dismiss}>
    <form className="latex-dialog-form latex-content-form" onSubmit={(event) => { event.preventDefault(); preview(); }}>
      <div className="latex-content-fields">
        <div className="latex-word-file" onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (event.dataTransfer.files.length === 1) void read(event.dataTransfer.files[0]);
        }}>
          <input ref={picker} type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            hidden aria-label={t('选择 Word 文件', 'Choose Word file')} onChange={(event) => {
              const file = event.currentTarget.files[0];
              event.currentTarget.value = '';
              if (file) void read(file);
            }} />
          <Button ref={choose} icon={FileText} onClick={() => picker.current?.click()}>
            {intake ? t('更换 Word 文件', 'Change Word file') : t('选择 .docx', 'Choose .docx')}
          </Button>
          {intake && <span title={intake.file.name}>{intake.file.name}</span>}
        </div>
        {intake?.phase && <div>
          <Loader phase={intake.phase} {...intake.transfer}>{phase[intake.phase]}</Loader>
          {intake.transfer && <TransferDetails progress={{ ...intake.transfer, assetNames: ['pandoc.wasm.gz'] }} />}
        </div>}
        {readError && <div role="alert" className="latex-word-read-error">
          <p className="error-text">{readError}</p>
          {intake.failure.name !== 'InvalidWordFile' && <Button onClick={() => read(intake.file, intake.failure.name === 'RuntimeUnavailable')}>{t('重试读取', 'Retry reading')}</Button>}
        </div>}
        {readDetail && <DiagnosticDetails label={t('技术详情', 'Technical details')} message={readDetail} />}
        {intake?.versions && <>
          {intake.versions.original && <fieldset className="latex-word-choices">
            <legend>{t('采用哪个 Word 版本', 'Choose the Word revision')}</legend>
            <label><input type="radio" name="word-version" checked={version === 'accepted'} onChange={() => changeVersion('accepted')} />
              <span>{t('采用修订后的文字', 'Use revised text')}</span></label>
            <label><input type="radio" name="word-version" checked={version === 'original'} onChange={() => changeVersion('original')} />
              <span>{t('保留修订前的文字', 'Use original text')}</span></label>
            {intake.review.changes.length ? <ReviewWordChanges review={intake.review.changes} /> :
              <p className="latex-help">{t('Word 有结构修订。可分别试编两版再选择。', 'The document includes structural revisions. Preview each version to compare.')}</p>}
          </fieldset>}
          {sections.length > 0 && <fieldset className="latex-word-choices">
            <legend>{t('选择要导入的 Word 章节', 'Choose Word sections to import')}</legend>
            {sections.length > 1 && <Button onClick={() => {
              setPicked(chosen.length === sections.length ? new Set() : defaultSections(sections));
              setProblem('');
            }}>{chosen.length === sections.length ? t('取消全选', 'Clear all') : t('全选', 'Select all')}</Button>}
            {sections.map(({ id, title }) => <label key={id}>
              <input type="checkbox" checked={picked.has(id)} onChange={() => toggle(id)} />
              <span dir="auto">{title || t('开篇正文', 'Opening text')}</span>
            </label>)}
          </fieldset>}
          {intake.review.comments.length > 0 && <details className="latex-word-review">
            <summary>{t('Word 批注', 'Word comments')} · {intake.review.comments.length}</summary>
            <ul>{intake.review.comments.map(({ title, author, text }, index) =>
              <li key={index}><small>{[title, author].filter(Boolean).join(' · ')}</small><span>{text}</span></li>)}</ul>
            <label className="latex-check">
              <input type="checkbox" checked={keepComments} onChange={(event) => setKeepComments(event.target.checked)} />
              {t('把所选章节的 Word 批注保留在源码中', 'Keep selected Word comments in the source')}
            </label>
          </details>}
          {intake.imported.reports.length > 0 && <p className="latex-help">
            {t('Word 文件有部分内容需要在试编译时核对。', 'Review the compiled preview for Word elements that need attention.')}
          </p>}
          {placements.length ? <label className="latex-field">{t('写入 LaTeX 文件末尾', 'Append to LaTeX file')}
            <select value={destination?.path ?? ''} onChange={(event) => { setPath(event.target.value); setProblem(''); }}>
              {placements.map(({ path, heading }) => <option key={path} value={path}>
                {path}{heading && ' · ' + heading.title}
              </option>)}
            </select>
          </label> : <p role="status" className="latex-help">
            {t('当前模板没有可写入正文的位置。', 'The current template has no supported body insertion position.')}
          </p>}
        </>}
        {stale && <div className="latex-word-read-error">
          <p role="status" className="latex-help">{t('稿件已变化。重新核对位置后可以继续。', 'The manuscript changed. Review the destination to continue.')}</p>
          <Button onClick={refresh}>{t('核对当前稿件', 'Review current manuscript')}</Button>
        </div>}
        {problem && <p className="error-text" role="alert">{problem}</p>}
      </div>
      <div className="dialog-actions">
        <Button onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!destination || !chosen.length || stale || busy}>
          {t('预览 PDF', 'Preview PDF')}
        </Button>
      </div>
    </form>
  </Dialog>;
}
