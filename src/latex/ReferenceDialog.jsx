import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ChevronUp, FilePlus2, Search, X } from 'lucide-react';
import { Button, Dialog, IconButton, Segmented, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { formattedReferencePlan, referenceCommand, referenceRows, referenceStyles, referenceTargetInDocument, referenceVerification, searchReferences } from './referenceTools.js';
import { bibliographyEntryLocation, reviewBibliographyLink } from './bibtexLink.js';
import { importedBibliography, sameTypesetting } from './project.js';
import { SourceExcerpt } from './SourceExcerpt.jsx';
import { externalDocumentDeclarations, fullDocumentPlan } from './structure.js';
import { SourceChangePreview } from './SourceChangePreview.jsx';
import { BibliographyImport } from './BibliographyImport.jsx';
import { BibliographyTitle } from './BibliographyTitle.jsx';
import { bibliographyOptionName } from './bibliographyText.js';
import { sourcePoint } from './authoring.js';
import { usePreparedTrial } from './usePreparedTrial.js';

const emptyDetails = new Map();
const resultLimit = 80;
const labelTypes = { figure: ['图片', 'Figure'], table: ['表格', 'Table'], equation: ['公式', 'Equation'],
  section: ['章节', 'Section'], label: ['其他标签', 'Other label'] };
const styleNames = {
  number: ['引用编号', 'Reference number'], page: ['引用页码', 'Page number'],
  equation: ['带括号的公式编号', 'Equation number in parentheses'],
  named: ['名称和编号', 'Name and number'], capitalized: ['名称和编号（首字母大写）', 'Name and number (capitalized)'],
};
const verificationText = {
  'not-built': ['尚未编译', 'Not compiled yet'], stale: ['源码已更新，请重新确认', 'Source changed; verify again'],
  incomplete: ['文档已生成，部分引用待确认', 'PDF ready; references need verification'],
  conflict: ['当前编译发现重复引用键', 'Current build has duplicate keys'], verified: ['已核对当前编译', 'Verified against the current build'],
};

function ReferencePlacement({ target, link, children }) {
  const { t } = useLanguage();
  return <section className={link ? 'latex-bibliography-plan' : 'latex-reference-location'}
    aria-label={link ? t('书目改动预览', 'Bibliography change preview') : t('引用位置', 'Citation location')}>
    <dl className="latex-reference-locations">
      <div><dt>{t('引用位置', 'Citation location')}</dt><dd><code>{target.path}:{target.line}</code></dd></div>
      {link && <div><dt>{t('文献库登记位置', 'Bibliography location')}</dt><dd><code>{link.path}:{link.line}</code></dd></div>}
    </dl>
    {children}
    {link && <div className="latex-reference-patch" tabIndex={0} role="region" aria-label={t('登记源码', 'Declaration source')}>
      {link.before && <div><span>{t('目前', 'Before')}</span><code>{link.before}</code></div>}
      <div><span>{link.before ? t('改为', 'After') : t('新增', 'Add')}</span><code>{link.after}</code></div>
    </div>}
  </section>;
}

function BibliographySourceChoice({ provided, rebuild, setRebuild }) {
  const { t } = useLanguage();
  return <label className="latex-checkbox latex-reference-bibliography-choice">
    <input type="checkbox" checked={rebuild} onChange={(event) => setRebuild(event.target.checked)} />
    <span>
      <strong>{t('以后用项目 .bib 生成书目', 'Use project .bib for future builds')}</strong>
      <small>{t('当前使用 ', 'Using ')}<code title={provided}>{provided.split('/').at(-1)}</code></small>
    </span>
  </label>;
}

function ReferenceSourceLinks({ locations, label, visit, disabled }) {
  const { t } = useLanguage();
  if (!locations?.length) return null;
  const distinct = new Map(locations.map((location) => [JSON.stringify([location.path, location.line, location.column]), location]));
  const entries = [...distinct.values()];
  return <div className="latex-reference-source-links" role="group" aria-label={label}>
    {entries.map((location) => {
      const { path, line, column, alias } = location;
      const sameLine = entries.some((other) => other !== location && other.path === path && other.line === line);
      const label = line ? path + ':' + line + (sameLine ? ':' + column : '') : path;
      return <Button key={label} icon={ArrowRight} title={t('打开源码', 'Open source')} disabled={disabled} onClick={() => visit(location)}>
        <code>{label}</code>{alias && <span>{t('别名', 'Alias')}</span>}
      </Button>;
    })}
  </div>;
}

function LibraryKeyConflict({ conflict, visit, disabled }) {
  const { t } = useLanguage();
  return <div className="latex-library-conflict">
    <p className="latex-help" role="status">
      {t('登记会引入重复引文键 ', 'Linking would introduce the duplicate citation key ')}<code>{conflict.key}</code>
      {t('。打开定义以核对文献库。', '. Open a definition to review the library.')}
    </p>
    <ReferenceSourceLinks locations={conflict.locations} label={t('冲突定义', 'Conflicting definitions')} visit={visit} disabled={disabled} />
  </div>;
}

export function CitationLinkDialog({ citation, stale, dismiss, apply, visit }) {
  const { t } = useLanguage();
  const cancel = useRef(null);
  const [rebuild, setRebuild] = useState(false);
  const [error, setError] = useState('');
  const { target, patch, link, conflict, declarations, compiled, entry, closed } = citation;
  const provided = link && !compiled.regenerateBibliography && importedBibliography(compiled);
  const source = compiled.files[target.path];

  function confirm() {
    try { apply(Boolean(provided && rebuild)); }
    catch (failure) { setError(failure.message); }
  }

  return <Dialog wide title={t('核对文献库登记', 'Review bibliography link')} initialFocus={cancel} dismiss={dismiss}
    className="latex-writing-dialog latex-content-dialog latex-reference-dialog">
    <div className="latex-dialog-form latex-content-form">
      <div className="latex-content-fields latex-citation-review">
        <div className="latex-citation-record">
          <strong><BibliographyTitle parts={entry.data?.titleParts}>{entry.data?.title || entry.name}</BibliographyTitle></strong>
          <span><code>{entry.name}</code> · <code>{entry.library}</code></span>
        </div>
        <ReferencePlacement target={target} link={link}>
          {source.slice(patch.from, patch.to) !== patch.insert && <SourceChangePreview source={source} {...patch} inline />}
        </ReferencePlacement>
        {conflict && <LibraryKeyConflict conflict={conflict} visit={visit} disabled={stale} />}
        {!link && !conflict && <>
          <p className="latex-help">{closed
            ? t('请核对文献库声明。也可先补全引文键。', 'Review the bibliography declaration, or complete just the key.')
            : t('请先补齐引文的右花括号，再登记文献库。', 'Close the citation brace before linking its library.')}</p>
          <ReferenceSourceLinks locations={declarations} label={t('相关文献库声明', 'Related bibliography declarations')} visit={visit} disabled={stale} />
          <ReferenceSourceLinks locations={entry.location && [entry.location]} label={t('所选文献定义', 'Selected reference definition')} visit={visit} disabled={stale} />
        </>}
      </div>
      <div className="latex-reference-footer">
        {provided && <BibliographySourceChoice provided={provided} rebuild={rebuild} setRebuild={setRebuild} />}
        {stale && <p className="latex-help" role="status">{t('项目已更改。请返回源码重新选择引文。', 'The project changed. Choose the citation again in source.')}</p>}
        {error && <p className="error-text latex-refs-error" role="alert"><FailureMessage failure={error} /></p>}
        <div className="dialog-actions">
          <Button ref={cancel} onClick={dismiss}>{t('取消', 'Cancel')}</Button>
          <Button variant="primary" disabled={stale || Boolean(provided && !rebuild)} onClick={confirm}>
            {link ? t('登记并编译', 'Link and compile') : t('仅补全引文键', 'Complete key only')}
          </Button>
        </div>
      </div>
    </div>
  </Dialog>;
}

export function ReferenceDialog({ initialFile, project, bibliography, target, build, compile, compiling, dismiss, select, insert, importLibrary, visit, resume,
  checkFormat, applyFormat, FormatReview, staleTarget }) {
  const { t, formatNumber } = useLanguage();
  const [input, focusInput] = useFocusRequest();
  const [preview, focusPreview] = useFocusRequest();
  const [returnButton, focusReturn] = useFocusRequest();
  const [importButton, focusImportButton] = useFocusRequest();
  const [styleInput, focusStyle] = useFocusRequest();
  const lastInspected = useRef(null);
  const lastOrigin = useRef(null);
  const selectedLabel = useRef(null);
  const pickedToggle = useRef(null);
  const pickedListId = useId();
  const styleId = useId();
  const [query, setQuery] = useState(resume?.query ?? '');
  const [filter, setFilter] = useState(resume?.filter ?? '');
  const [labelType, setLabelType] = useState(resume?.labelType ?? '');
  const [mode, setMode] = useState(resume?.mode ?? 'number');
  const [inspection, setInspection] = useState(null);
  const [showPicked, setShowPicked] = useState(false);
  const { attempt: formatAttempt, begin: previewFormat, clear: clearFormat } = usePreparedTrial((plan, signal) =>
    checkFormat(plan, signal, build.issues));
  const [metadata, setMetadata] = useState(null);
  const [error, setError] = useState('');
  const [rebuild, setRebuild] = useState(false);
  const [reviewFullBuild, setReviewFullBuild] = useState(null);
  const [openConflicts, setOpenConflicts] = useState([]);
  const [intake, setIntake] = useState(initialFile && { file: initialFile });
  const [recent, setRecent] = useState(resume?.recent ?? null);
  const [showRecent, setShowRecent] = useState(resume?.showRecent ?? false);
  useEffect(() => {
    if (intake || !Object.keys(project.files).some((path) => /\.bib$/i.test(path))) return;
    let active = true;
    const library = bibliography.forFiles(project.files);
    library.read().then((result) => {
      if (active) setMetadata({ library, ...result });
    });
    return () => { active = false; };
  }, [bibliography, project.files, intake]);
  const currentMetadata = metadata?.library.matches(project.files) ? metadata : null;
  const details = currentMetadata?.details || emptyDetails;
  const rows = useMemo(() => referenceRows(project, details, build), [project, details, build]);
  const [checked, setChecked] = useState(() => (resume?.picked ?? []).flatMap(({ kind, path, name }) => {
    const matches = rows.filter((row) => row.kind === kind && row.path === path && row.name === name);
    return matches.length === 1 ? [matches[0].id] : [];
  }));
  const results = useMemo(() => {
    const scope = showRecent && recent ? rows.filter((row) => row.kind === 'cite' && row.path === recent.path && recent.keys.has(row.name)) : rows;
    return searchReferences(scope, query, filter, labelType);
  }, [rows, query, filter, labelType, showRecent, recent]);
  const picked = useMemo(() => checked.map((id) => rows.find((row) => row.id === id)).filter(Boolean), [checked, rows]);
  const inspectedRow = rows.find((row) => row.id === inspection?.id);
  const inspected = inspectedRow && sameTypesetting(inspection.project, project) && { ...inspectedRow,
    path: inspection.path || inspectedRow.path, line: inspection.line || inspectedRow.line, title: inspection.title ?? inspectedRow.title };
  const verification = referenceVerification(project, build);
  const hasExternalDocuments = useMemo(() => externalDocumentDeclarations(project).length > 0, [project]);
  const fullPlan = useMemo(() => fullDocumentPlan(project), [project]);
  const staleFullPlan = reviewFullBuild && !sameTypesetting(reviewFullBuild.project, project);
  const inMain = useMemo(() => referenceTargetInDocument(project, target.path, build), [project, target.path, build]);
  const available = (row) => !row.duplicate && !row.unusable && row.reachable && row.confirmed && (!row.external || inMain);
  const invalid = checked.length !== picked.length || picked.some((row) => !available(row));
  const labelsPicked = picked[0]?.kind === 'ref';
  const labelSelection = labelsPicked ? picked.at(-1).id : null;
  const styles = labelsPicked ? referenceStyles(picked, project, build, target.path) : [];
  const style = styles.find(({ id }) => id === mode) || styles[0];
  const currentMode = style?.id || 'number';
  const styled = currentMode !== 'number' && currentMode !== 'page';
  const unlinked = useMemo(() => picked.filter((row) => row.kind === 'cite' && !row.linked).map((row) => row.path), [picked]);
  const { link, conflict, declarations } = useMemo(() => unlinked.length
    ? reviewBibliographyLink(project, unlinked, target) : {}, [project, unlinked, target]);
  const provided = !conflict && !project.regenerateBibliography && picked.some(({ kind }) => kind === 'cite') && importedBibliography(project);
  useEffect(() => {
    if (inspection && !sameTypesetting(inspection.project, project)) { setInspection(null); focusInput(); }
  }, [project, inspection, focusInput]);
  useLayoutEffect(() => {
    selectedLabel.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [labelSelection, currentMode, inspected?.id, formatAttempt === null]);
  function backToReferences() {
    clearFormat();
    focusStyle();
  }

  function visitSource(location) {
    visit(location, { query, filter, labelType, mode: currentMode, recent, showRecent, picked: picked.map(({ kind, path, name }) => ({ kind, path, name })) });
  }

  function openInspectedSource() {
    if (inspected.kind === 'cite') {
      visitSource(bibliographyEntryLocation(project, inspected.path, inspected.name, inspected.from));
      return;
    }
    if (!inspected.external) { select(inspected); return; }
    const { path, line, from, to } = inspected;
    const selection = !inspection.path && Number.isInteger(from)
      ? { ...sourcePoint(project.files[path], from), length: to - from } : { line };
    visitSource({ path, ...selection });
  }

  function remove(id) {
    setChecked((current) => current.filter((chosen) => chosen !== id));
    if (checked.length === 1) {
      setShowPicked(false);
      input.current?.focus();
    } else pickedToggle.current?.focus();
  }

  function dismissPicked(event) {
    if (inspection && event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); returnToResults(); return;
    }
    if (!showPicked || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    setShowPicked(false);
    pickedToggle.current?.focus();
  }

  function inspect(row, origin, index) {
    lastInspected.current = row.id;
    lastOrigin.current = origin ? index : null;
    if (origin) setOpenConflicts((current) => current.includes(row.id) ? current : [...current, row.id]);
    setInspection({ id: row.id, project, ...(origin ? { path: origin.sourcePath, line: origin.sourceLine, title: origin.title || row.name } : {}) }); focusPreview();
  }

  function returnToResults() {
    setInspection(null);
    const row = rows.find((item) => item.id === lastInspected.current);
    const origin = lastOrigin.current !== null && row?.conflictOrigins?.[lastOrigin.current];
    if (origin?.provenance === 'current' && origin.sourcePath && origin.sourceLine > 0) focusReturn();
    else if (row?.path) { lastOrigin.current = null; focusReturn(); }
    else focusInput();
  }

  function choose(row) {
    setError('');
    const chosen = checked.includes(row.id) ? picked.filter(({ id }) => id !== row.id) : [...picked, row];
    if (styled && !referenceStyles(chosen, project, build, target.path).some(({ id }) => id === currentMode)) setMode('number');
    setChecked(chosen.map(({ id }) => id));
  }

  function confirmInsertion() {
    if (conflict) return;
    try {
      if (invalid || staleTarget) throw new Error(t('请重新编译以确认当前引用目标。', 'Recompile to confirm the current reference target.'));
      if (styled) void previewFormat(formattedReferencePlan(project, target, picked, style));
      else insert(referenceCommand(picked, currentMode), link, Boolean(provided && rebuild));
    }
    catch (failure) { setError(failure.message); }
  }

  async function confirmTargets(plan) {
    setError('');
    try {
      const outcome = await compile(plan);
      if (plan) setReviewFullBuild(null);
      if (outcome && !outcome.result) setError(outcome.issues?.find((issue) => issue.severity === 'error')?.message
        || t('编译未通过，请先检查错误。', 'Compilation did not succeed. Review the errors first.'));
      else if (outcome?.result && !outcome.result.references?.complete) setError(t('文档已编译，但引用信息未能完整确认。可保留源码继续编辑。',
        'The document compiled, but reference information could not be fully confirmed. Your source remains available.'));
    } catch (failure) { setError(failure.message); }
  }

  function cancelIntake() {
    setIntake(false);
    focusImportButton();
  }

  function finishIntake(change) {
    importLibrary(change);
    setRecent({ path: change.path, count: change.count, keys: new Set(change.keys) });
    setShowRecent(true);
    setFilter('cite');
    setLabelType('');
    setQuery('');
    setChecked([]);
    setShowPicked(false);
    setIntake(false);
    setError('');
    focusInput();
  }

  function reuseLibraryEntry(change, selectCitation) {
    const find = (model) => referenceRows(model).find((row) => row.kind === 'cite' && row.path === change.path && row.name === change.key);
    const current = find(change.project);
    if (!current || current.duplicate || current.unusable) {
      throw new Error(t('请先在源码中核对该引用键。', 'Review the citation key in source first.'));
    }
    const after = importLibrary(change);
    if (!selectCitation) return after;
    setRecent(null);
    setShowRecent(false);
    setFilter('cite');
    setLabelType('');
    setQuery(change.key);
    setChecked([find(after).id]);
    setShowPicked(false);
    setIntake(false);
    setRebuild(false);
    setError('');
    focusInput();
    return after;
  }

  if (formatAttempt) return <FormatReview attempt={formatAttempt} back={backToReferences} apply={applyFormat} busy={compiling}
    stale={!sameTypesetting(formatAttempt.plan.current, project)} retry={() => previewFormat(formatAttempt.plan)} />;

  return <Dialog wide title={t('插入引用', 'Insert reference')} initialFocus={input} dismiss={intake ? cancelIntake : dismiss} className="latex-writing-dialog latex-content-dialog latex-reference-dialog">
    {intake ? <BibliographyImport initialFile={intake.file} project={project} cancel={cancelIntake} complete={finishIntake} reuse={reuseLibraryEntry} />
    : <form className="latex-dialog-form latex-content-form latex-reference-form" onSubmit={(event) => event.preventDefault()} onKeyDown={dismissPicked}>
      <div className="latex-content-fields">
        {inspected?.path ? <section className="latex-reference-context" ref={preview} tabIndex={-1} aria-label={t('引用源码预览', 'Reference source preview')}>
          <Button onClick={returnToResults}>{t('返回搜索结果', 'Back to results')}</Button>
          <h3><BibliographyTitle parts={inspected.titleParts}>{inspected.title || inspected.name}</BibliographyTitle></h3>
          <code>{inspected.path}:{inspected.line}</code>
          <SourceExcerpt value={project.files[inspected.path]} line={inspected.line} before={2} after={3} />
          <Button icon={ArrowRight} onClick={openInspectedSource}>{t('在源码编辑器中打开', 'Open in source editor')}</Button>
        </section> : <>
        <div className="latex-reference-toolbar"><label>{t('搜索文献或标签', 'Search references or labels')}
          <div className="latex-refs-search"><Search size={16} aria-hidden="true" />
            <input ref={input} value={query} type="search" onChange={(event) => setQuery(event.target.value)}
              placeholder={t('图表题注、章节标题、作者、引用键', 'Caption, section title, author, key')} />
          </div>
        </label>
          <Button ref={importButton} icon={FilePlus2} onClick={() => setIntake({})}>{t('导入文献…', 'Import bibliography…')}</Button>
        </div>
        {recent && showRecent && <div className="latex-intake-notice" role="status">
          <p>{t('已添加 {count} 条到 ', 'Added {count} to ', { count: formatNumber(recent.count) })}<code>{recent.path}</code></p>
          <Button onClick={() => setShowRecent(false)}>{t('显示全部文献', 'Show all citations')}</Button>
        </div>}
        <Segmented label={t('引用类型', 'Reference type')} items={[
          { id: '', label: t('全部', 'All') }, { id: 'cite', label: t('文献', 'Citations') }, { id: 'ref', label: t('标签', 'Labels') },
        ]} value={filter} onChange={(value) => { setFilter(value); setLabelType(''); setShowRecent(false); }} />
        {filter !== 'cite' && (hasExternalDocuments || rows.some((row) => row.kind === 'ref')) && <div className="latex-reference-verification">
          <p className="latex-help" role="status" data-verification={compiling ? 'compiling' : verification}>
            {compiling ? t('正在核对引用…', 'Verifying references…') : t(...verificationText[verification])}</p>
          <Button disabled={compiling} onClick={() => confirmTargets()}>{compiling ? t('正在确认…', 'Compiling…') : t('编译确认', 'Compile references')}</Button>
        </div>}
        {filter !== 'cite' && (fullPlan.restrictions.length > 0 || fullPlan.blocked.length > 0) && <section className="latex-reference-full-build" aria-label={t('全部章节编译', 'All-chapter compilation')}>
          <p className="latex-help">{t('项目限制了参与编译的章节，其他章节可能仍使用旧引用记录。', 'The project compiles selected chapters. Other chapters may retain older references.')}</p>
          {fullPlan.changes ? <>
            <Button disabled={compiling} aria-expanded={Boolean(reviewFullBuild)} onClick={() => setReviewFullBuild((value) => value ? null : fullPlan)}>
              {t('启用全部章节…', 'Enable all chapters…')}</Button>
            {reviewFullBuild && <div className="latex-reference-full-plan">
              <p>{t('移除下面的章节限制并编译。源码和 PDF 共用一次撤回；自定义宏仍需检查。',
                'Remove these chapter restrictions and compile. Source and PDF share one Undo; custom macros still need review.')}</p>
              {reviewFullBuild.restrictions.map((restriction) => <div key={restriction.path + ':' + restriction.from}>
                <code>{restriction.path}:{restriction.line}</code>
                <SourceChangePreview source={reviewFullBuild.project.files[restriction.path]} {...restriction} inline />
              </div>)}
              {staleFullPlan && <p role="status">{t('源码已变化，请重新查看改动。', 'Source changed. Review the updated changes first.')}
                <Button onClick={() => setReviewFullBuild(fullPlan)}>{t('刷新改动预览', 'Refresh change preview')}</Button></p>}
              <Button variant="primary" disabled={compiling || staleFullPlan} onClick={() => confirmTargets(reviewFullBuild)}>{t('应用并编译全部章节', 'Apply and compile all chapters')}</Button>
            </div>}
          </> : <><p className="latex-help">{t('部分章节限制位于宏或条件中，请先在源码中检查。', 'Some restrictions are inside macros or conditions. Review them in source first.')}</p>
            {fullPlan.blocked.map((location) => <Button key={location.path + ':' + location.line} onClick={() => select(location)}>{location.path}:{location.line}</Button>)}</>}
        </section>}
        {filter === 'ref' && <label>{t('标签内容类型', 'Label content type')}<select value={labelType} onChange={(event) => setLabelType(event.target.value)}>
          <option value="">{t('所有标签', 'All labels')}</option>
          {Object.entries(labelTypes).map(([value, names]) => <option value={value} key={value}>{t(...names)}</option>)}
        </select></label>}
        <p className="latex-help" role="status">{results.length === 1
          ? t('找到 {count} 条', '{count} match', { count: formatNumber(results.length) })
          : results.length > 1 ? t('找到 {count} 条', '{count} matches', { count: formatNumber(results.length) })
            : t('没有匹配的引用。', 'No matching references.')}</p>
        {currentMetadata?.partial && <p className="latex-help">{t('部分文献只能按引用键搜索。', 'Some entries are available by citation key only.')}</p>}
        {!rows.length && !hasExternalDocuments && <p className="latex-help">{t('把 BibTeX 文件添加到项目，或在源码里添加标签。', 'Add a BibTeX file to the project, or add a label in the source.')}</p>}
        <ul className="latex-reference-results">
          {results.slice(0, resultLimit).map((row) => <li key={row.id} ref={row.id === labelSelection ? selectedLabel : undefined}>
            <label className="latex-reference-choice">
              <input type="checkbox" checked={checked.includes(row.id)} aria-label={bibliographyOptionName(row, t)}
                disabled={!available(row) || picked.length > 0 && picked[0].kind !== row.kind} onChange={() => choose(row)} />
              <div><strong><BibliographyTitle parts={row.titleParts}>{row.title || row.name}</BibliographyTitle></strong>
                {row.kind === 'ref' && <span className="latex-reference-type">{t(...labelTypes[row.type])}</span>}
                {row.kind === 'ref' && row.confirmed && <span>{row.duplicate ? t('已执行，引用键冲突', 'Executed; duplicate key') : t('编译结果', 'Compiled')}{row.number ? ' · ' + row.number : ''}{row.page ? ' · ' + t('第 {page} 页', 'page {page}', { page: row.page }) : ''}</span>}
                {row.external && <small>{row.document ? t('跨文档引用', 'External document reference') : t('辅助文件引用', 'Imported auxiliary reference')}
                  {(row.document || row.auxiliary) !== row.path && <> · <code>{row.document || row.auxiliary}</code></>}</small>}
                {row.external && !inMain && <small>{t('这条引用可插入已编译的主文档及其包含文件。', 'Insert this reference in the compiled main document or an included file.')}</small>}
                {row.kind === 'ref' && row.confirmed && row.titleOrigin === 'source' && <small>{t('标题取自此处源码。', 'Title from this source context.')}</small>}
                {row.author && <span>{row.author}{row.year ? ' · ' + row.year : ''}</span>}
                {!row.author && row.year && <span>{row.year}</span>}
                <code>{row.kind === 'cite' ? '\\cite{' + row.name + '}' : row.name}</code>
                {row.duplicate && <small>{t('引用键重复，请先检查', 'Resolve the duplicate key first')}</small>}
                {row.carriedDuplicate && <small>{t('编译记录里仍有另一个定义。检查各章节的标签后，请完整编译所有章节。', 'Another compiled definition remains. Check the keys and recompile all chapters.')}</small>}
                {row.unusable && <small>{t('请在源文件检查此引用键', 'Check this key in its source file')}</small>}
                {row.kind === 'ref' && !row.confirmed && row.verification !== 'unlinked' && <small>{row.verification === 'not-compiled'
                  ? t('当前编译未执行这个标签；请检查宏、条件分支或包含路径。', 'This label was not executed in the current build. Check macros, conditions or inclusions.')
                  : t('源码候选，尚未由当前编译确认。', 'Source candidate; not confirmed by the current build.')}</small>}
                {row.bindingChanged && <small>{t('编译计数器与源码上下文不一致，请查看位置。', 'The compiled counter differs from the source context. Inspect its location.')}</small>}
                {row.kind === 'ref' && row.confirmed && row.path && row.sourceMatch === 'execution' && <small>{t('显示编译器报告的执行位置，宏展开的定义位置未确认。', 'The compiler reports this execution location; the macro definition is not identified.')}</small>}
                {!row.reachable && <small>{t('没有找到从主文档引用此文件的路径，请先检查源码。', 'No literal inclusion path from the main document. Check the source before inserting.')}</small>}
                {!row.linked && !row.duplicate && !(link && checked.includes(row.id)) && <small>{t('未找到文献库声明，请检查主文档', 'No bibliography declaration found for this file')}</small>}
              </div>
            </label>
            {row.conflictOrigins?.length > 0 && <details className="latex-reference-conflicts" open={openConflicts.includes(row.id)} onToggle={(event) => {
              const expanded = event.currentTarget.open;
              setOpenConflicts((current) => current.includes(row.id) === expanded ? current
                : expanded ? [...current, row.id] : current.filter((id) => id !== row.id));
            }}>
              <summary>{t('查看 {count} 处编译定义', 'Review {count} compiled definitions', { count: formatNumber(row.conflictOrigins.length) })}</summary>
              <ol>{row.conflictOrigins.map((origin, index) => <li key={index}>
                <strong>{origin.provenance === 'current' ? t('本次编译', 'This build') : origin.provenance === 'retained'
                  ? t('保留的旧编译记录', 'Retained from an earlier build') : t('源码位置未确认', 'Source location unverified')}</strong>
                {origin.title && <span>{origin.title}</span>}
                {origin.sourcePath && <code>{origin.sourcePath}{origin.sourceLine ? ':' + origin.sourceLine : ''}</code>}
                <small>{t('编译记录：', 'Auxiliary record: ')}<code>{origin.auxiliary}{origin.auxiliaryLine ? ':' + origin.auxiliaryLine : ''}</code></small>
                {origin.destination && <small>{t('目标文档 ', 'Destination ')}<code>{origin.destination}</code></small>}
                <small>{origin.number ? t('记录编号 {number}', 'Recorded number {number}', { number: origin.number }) : ''}
                  {origin.page ? (origin.number ? ' · ' : '') + t('第 {page} 页', 'page {page}', { page: origin.page }) : ''}</small>
                {origin.provenance === 'retained' && <small>{t('这是旧源码位置，当前文件内容可能已移动。', 'This is a historical location; the current source may have moved.')}</small>}
                {origin.provenance === 'current' && origin.sourcePath && origin.sourceLine > 0 && <Button
                  ref={row.id === lastInspected.current && index === lastOrigin.current ? returnButton : undefined} onClick={() => inspect(row, origin, index)}>
                  {t('查看本次源码位置', 'Inspect current source location')}</Button>}
              </li>)}</ol>
              <p className="latex-help">{t('重复引用键会使编号指向其他对象。检查各处标签后，请完整编译所有章节。',
                'A duplicate key can point to another object. Check the labels, then recompile all chapters.')}</p>
            </details>}
            {row.path && <Button icon={ArrowRight} ref={row.id === lastInspected.current && lastOrigin.current === null ? returnButton : undefined} onClick={() => inspect(row)}
              aria-expanded={inspection?.id === row.id}>{row.path}:{row.line}</Button>}
          </li>)}
        </ul>
        {results.length > resultLimit && <p className="latex-help">{t('缩小搜索范围可查看其余结果。', 'Narrow the search to view more results.')}</p>}
        </>}
      </div>
      <div className="latex-reference-footer">
        {labelsPicked && <div className="latex-reference-display">
          <label htmlFor={styleId}>{t('引用显示方式', 'Reference display')}</label>
          <select id={styleId} ref={styleInput} value={currentMode} onChange={(event) => { setMode(event.target.value); setError(''); }}>
            {styles.map(({ id }) => <option value={id} key={id}>{t(...styleNames[id])}</option>)}
          </select>
        </div>}
        {checked.length !== picked.length && <div className="latex-intake-notice" role="status">
          <p>{t('有些已选标签发生了变化。', 'Some selected labels changed.')}</p>
          <Button onClick={() => { setChecked(picked.map(({ id }) => id)); focusInput(); }}>
            {t('清除已失效选项', 'Clear unavailable selections')}
          </Button>
        </div>}
        <ReferencePlacement target={target} link={link} />
        {conflict && <LibraryKeyConflict conflict={conflict} visit={visitSource} />}
        {!link && !conflict && unlinked.length > 0 && <>
          <p className="latex-help">{t('此处无法自动登记文献库。请核对条件、样式或自定义书目命令。',
            'Automatic linking is unavailable here. Review conditions, styles, or custom bibliography commands.')}</p>
          <ReferenceSourceLinks locations={declarations} label={t('相关文献库声明', 'Related bibliography declarations')} visit={visitSource} />
        </>}
        {provided && <BibliographySourceChoice provided={provided} rebuild={rebuild} setRebuild={setRebuild} />}
        {error && <p className="error-text latex-refs-error" role="alert"><FailureMessage failure={error} /></p>}
        <div className="dialog-actions">
          {picked.length > 0 && <div className="latex-reference-selection" onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setShowPicked(false);
          }}>
            <Button ref={pickedToggle} aria-expanded={showPicked} aria-controls={pickedListId}
              onClick={() => setShowPicked((visible) => !visible)}>
              {t('已选 {count} 条', '{count} selected', { count: formatNumber(picked.length) })} <ChevronUp size={14} aria-hidden="true" />
            </Button>
            <ul id={pickedListId} className="latex-reference-picked" aria-label={t('已选引用', 'Selected references')} hidden={!showPicked}>
              {picked.map((row) => <li key={row.id}>
                <div><code>{row.name}</code>{row.title && <small><BibliographyTitle parts={row.titleParts}>{row.title}</BibliographyTitle></small>}</div>
                <IconButton icon={X} label={t('移除 {key}', 'Remove {key}', { key: row.name })} onClick={() => remove(row.id)} />
              </li>)}
            </ul>
          </div>}
          <Button className="latex-reference-cancel" type="button" onClick={dismiss}>{t('取消', 'Cancel')}</Button>
          <Button variant="primary" disabled={!picked.length || invalid || Boolean(conflict) || styled && compiling} onClick={confirmInsertion}>{styled ? t('预览 PDF', 'Preview PDF')
            : link ? t('登记、插入并编译', 'Link, insert and compile') : picked.length > 1
            ? t('插入 {count} 条并编译', 'Insert {count} and compile', { count: formatNumber(picked.length) })
            : t('插入并编译', 'Insert and compile')}</Button>
        </div>
      </div>
    </form>}
  </Dialog>;
}
