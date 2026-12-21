import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { FilePlus2 } from 'lucide-react';
import { Button, Pagination, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { BibliographyMatchReview } from './BibliographyMatchReview.jsx';
import { BibliographyTitle } from './BibliographyTitle.jsx';
import { reviewBibliography } from './bibliographyClient.js';
import { bibliographyImportChange, intakeDestination, intakePath, intakeRows, intakeSelection } from './bibliographyPlan.js';
import { bibliographyOptionName, bibliographySpokenTitle } from './bibliographyText.js';
import { linkedBibliographies } from './bibtexLink.js';
import { sameTypesetting } from './project.js';
import { referenceSearchForm } from './referenceTools.js';

const pageSize = 24;
const formats = { bibtex: 'BibTeX', ris: 'RIS', csl: 'CSL JSON' };
const emptyRows = [];
const destinationMessages = {
  choose: ['请选择项目里现有的 .bib 文件。', 'Choose an existing project .bib file.'],
  path: ['请输入有效的 .bib 路径。文件名可用字母、数字、点、连字符和下划线。', 'Enter a .bib path with letters, digits, periods, hyphens or underscores.'],
  exists: ['此路径与项目里的文件或文件夹冲突。请选择其他路径。', 'This path conflicts with a project file or folder. Choose another path.'],
  damaged: ['该文献库有语法问题。可先导入到新库。', 'This library has syntax errors. Import into a new library or repair it first.'],
};

function entryIssue(problem, t) {
  if (!problem) return '';
  const { type, key } = problem;
  if (type === 'key') return t('请输入有效的引用键。支持字母、数字及 : . _ + / ! @ -。', 'Use letters, digits or : . _ + / ! @ - in the citation key.');
  if (type === 'collision') return t('键名 {key} 已被使用，请更换。', 'The key {key} is already in use. Choose another.', { key });
  if (type === 'alias') return t('原生别名 {key} 有冲突，请在源文件里修改。', 'The native alias {key} conflicts. Edit the original file.', { key });
  if (type === 'expression') return t('请先在源文件里把 {key} 改成明确的引用键。', 'Expand {key} to literal keys in the original file.', { key });
  return t('依赖条目 {key} 需要保留原键名。请一起导入，或先登记它所在的文献库。',
    'Include the required entry {key} with its original key, or link its existing library first.',
    { key });
}

function ImportEntry({ row, choice, issue, statusId, edit, reviewMatch, reviewButton, t }) {
  const accepted = choice?.accepted ?? row.accepted;
  const key = choice?.key ?? row.proposed;
  const title = row.details.title || row.key || row.proposed;
  const problem = entryIssue(issue, t);
  const match = row.doiMatch;
  const keyMatch = row.keyMatch;
  return <li>
    <label className="latex-reference-choice">
      <input type="checkbox" checked={accepted} aria-label={bibliographyOptionName(row.details, t)}
        onChange={(event) => edit({ accepted: event.target.checked })} />
      <div><strong><BibliographyTitle parts={row.details.titleParts}>{title}</BibliographyTitle></strong>
        {(row.details.author || row.details.year) && <span>{[row.details.author, row.details.year].filter(Boolean).join(' · ')}</span>}
        {row.details.genre && <span>{row.details.genre}</span>}
        {row.details.doi && <code>{row.details.doi}</code>}
        {row.type === 'xdata' && <small>{t('BibLaTeX 共享字段', 'BibLaTeX shared fields')}</small>}
        {match && <small>{t('同一 DOI', 'Same DOI')} · {match.title || match.key} · {match.path || t('本次导入', 'Incoming file')}</small>}
        {match && <span>{t('勾选可导入此条目', 'Select to include this record')}</span>}
        {keyMatch && <small>{t('原键名已被使用', 'Original key already in use')} · <code>{row.key}</code> · {keyMatch.path || t('本次导入', 'Incoming file')}</small>}
      </div>
    </label>
    {accepted && <label className="latex-intake-key">
      <span>{t('引用键', 'Citation key')}</span>
      <input value={key} maxLength={128} spellCheck={false} aria-invalid={Boolean(problem)}
        aria-describedby={problem ? statusId : undefined}
        aria-label={t('引用键 · ', 'Citation key for ') + (bibliographySpokenTitle(row.details.titleParts, t) || title)}
        onChange={(event) => edit({ key: event.target.value })} />
      {problem && <small id={statusId} className="error-text">{problem}</small>}
    </label>}
    {row.reusable.length > 0 && <Button ref={reviewButton} onClick={reviewMatch}>
      {t('核对已有文献', 'Review existing reference')}
    </Button>}
    {row.projectMatches.length > row.reusable.length && <p className="latex-help latex-intake-unusable">
      {t('部分已有条目需在源码中核对键名或条目类型。', 'Some project matches need a source check for their key or entry type.')}
    </p>}
    <details className="latex-intake-source">
      <summary>{t('查看将写入的 BibTeX', 'Preview BibTeX entry')}</summary>
      <pre tabIndex={0}>{row.prefix + key + row.suffix}</pre>
    </details>
  </li>;
}

export function BibliographyImport({ initialFile, project, cancel, complete, reuse }) {
  const { t } = useLanguage();
  const [choose, focusChoose] = useFocusRequest();
  const [reviewHeading, focusReview] = useFocusRequest();
  const [returnMatchButton, focusReturnMatch] = useFocusRequest();
  const prompt = useRef(null);
  const pending = useRef(null);
  const fields = useRef(null);
  const lastMatch = useRef(null);
  const id = useId();
  const [draft, setDraft] = useState(null);
  const [choices, setChoices] = useState({});
  const [appendPath, setAppendPath] = useState('');
  const [path, setPath] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [onlyReview, setOnlyReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [comparing, setComparing] = useState(null);
  const [savedKey, setSavedKey] = useState('');
  const stale = draft && !sameTypesetting(draft.before, project);
  const selectedPath = appendPath || path;
  const usablePaths = useMemo(() => new Set([...linkedBibliographies(project), selectedPath]), [project, selectedPath]);
  const rows = useMemo(() => draft ? intakeRows(draft.parsed, draft.inventory) : emptyRows, [draft]);
  const selection = useMemo(() => draft ? intakeSelection(rows, draft.inventory, choices, usablePaths) : null, [draft, rows, choices, usablePaths]);
  const reviewingIssues = onlyReview && Boolean(selection?.issues.size);
  const words = referenceSearchForm(query).trim().split(/\s+/).filter(Boolean);
  const results = rows.filter((row) => {
    if (reviewingIssues && !selection.issues.has(row.index)) return false;
    const haystack = referenceSearchForm([row.details.title, row.details.author, row.details.year, row.details.doi,
      row.key, choices[row.index]?.key ?? row.proposed].filter(Boolean).join(' '));
    return words.every((word) => haystack.includes(word));
  });
  const start = Math.min(offset, Math.max(0, (Math.ceil(results.length / pageSize) - 1) * pageSize));
  const libraries = Object.keys(project.files).filter((name) => /\.bib$/i.test(name) && typeof project.files[name] === 'string');
  const directives = draft?.parsed.blocks.some(({ directive }) => directive === 'string' || directive === 'preamble');
  const destination = draft && intakeDestination(project, draft.inventory, selectedPath, Boolean(appendPath));
  const ready = draft && !stale && !busy && selection.selected.length && !selection.issues.size && !destination;

  useEffect(() => { focusChoose(); return () => pending.current?.abort(); }, [focusChoose]);

  useEffect(() => {
    if (initialFile) void analyze(initialFile);
  }, [initialFile]);

  async function analyze(file, before = project) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError('');
    try {
      const { parsed: fresh, inventory } = await reviewBibliography(file, before, signal);
      signal.throwIfAborted();
      const parsed = fresh || draft.parsed;
      if (fresh) {
        setChoices({});
        setOffset(0);
        setQuery('');
        setAppendPath('');
        setOnlyReview(false);
        setSavedKey('');
        setPath(intakePath(parsed.name, before));
      } else {
        const updated = intakeRows(parsed, inventory);
        setChoices((previous) => Object.fromEntries(Object.entries(previous).map(([index, choice]) => {
          const oldMatch = rows[index]?.doiMatch;
          const match = updated[index]?.doiMatch;
          const keep = !match || oldMatch?.key === match.key && oldMatch?.path === match.path && oldMatch?.incoming === match.incoming;
          return [index, keep ? choice : { ...choice, accepted: undefined }];
        })));
      }
      setDraft({ parsed, inventory, before });
      setComparing(null);
      focusReview();
    } catch (failure) {
      if (!signal.aborted) setError(failure.message);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function readFiles(input) {
    if (!input.length) return;
    if (input.length === 1) void analyze(input[0]);
    else setError(t('请一次选择一个文献文件。', 'Choose one reference file at a time.'));
  }

  function edit(index, patch) {
    setError('');
    setChoices((current) => ({ ...current, [index]: { ...current[index], ...patch } }));
  }

  function selectAvailable(accept) {
    setError('');
    setChoices((current) => Object.fromEntries(rows.map((row) =>
      [row.index, { ...current[row.index], accepted: accept && !row.doiMatch }])));
  }

  function confirm() {
    if (!ready) return;
    try {
      complete(bibliographyImportChange({ parsed: draft.parsed, project: draft.before,
        path: selectedPath, append: Boolean(appendPath), selected: selection.selected }));
    } catch (failure) { setError(failure.message); }
  }

  function reviewMatch(row) {
    lastMatch.current = row.index;
    setError('');
    setComparing(row.index);
  }

  function backToImport() {
    setComparing(null);
    setError('');
    focusReturnMatch();
  }

  function useMatch(change, select) {
    try {
      const after = reuse(change, select);
      if (!select) {
        setSavedKey(change.key);
        void analyze(undefined, after);
      }
    } catch (failure) { setError(failure.message); }
  }

  if (comparing !== null) return <BibliographyMatchReview project={draft.before} row={rows[comparing]} stale={stale}
    busy={busy} error={error} back={backToImport} refresh={() => analyze()} apply={useMatch} />;

  return <div className="latex-dialog-form latex-content-form latex-reference-form latex-reference-intake">
    <div ref={fields} className="latex-content-fields">
      <section className="latex-intake-file" aria-label={t('本地文献文件', 'Local bibliography file')}
        onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
        onDrop={(event) => { event.preventDefault(); event.stopPropagation(); readFiles(event.dataTransfer.files); }}>
        <div><h3>{t('导入文献', 'Import bibliography')}</h3>
          <p className="latex-help">{t('选择或拖入 BibTeX、RIS 或 CSL JSON 文件。文献保存在当前项目中。', 'Choose or drop a BibTeX, RIS or CSL JSON file. Entries are saved in this project.')}</p></div>
        <input ref={prompt} type="file" accept=".bib,.bibtex,.ris,.json" hidden aria-label={t('选择文献文件', 'Choose a bibliography file')}
          onChange={(event) => { readFiles(event.target.files); event.target.value = ''; }} />
        <Button ref={choose} icon={FilePlus2} onClick={() => prompt.current?.click()}>{draft ? t('改选文件', 'Choose another file') : t('选择文件', 'Choose file')}</Button>
      </section>
      {busy && <p role="status" className="latex-help">{t('正在读取文献并核对项目文献库…', 'Reading references and comparing project libraries…')}</p>}
      {draft && <>
        <h3 className="latex-intake-heading" ref={reviewHeading} tabIndex={-1}>{draft.parsed.name} <small>{formats[draft.parsed.format]} · {t('{count} 条', '{count} records', { count: rows.length })}</small></h3>
        {savedKey && <p className="latex-help" role="status">{t('已更新条目 ', 'Updated entry ')}<code>{savedKey}</code></p>}
        {stale && <div className="latex-intake-notice" role="status">
          <p>{t('项目已变化，请重新核对键名和重复条目。', 'The project changed. Refresh the keys and duplicate matches.')}</p>
          <Button disabled={busy} onClick={() => analyze()}>{t('重新核对项目', 'Refresh project comparison')}</Button>
        </div>}
        {draft.inventory.partial && <p className="latex-help">{t('部分项目文献库的 DOI 无法读取。请核对要保留的条目。', 'Some project DOIs could not be read. Review the records you want to keep.')}</p>}
        <div className="latex-intake-destination">
          {libraries.length > 0 && !directives && <label>{t('保存方式', 'Save to')}
            <select value={appendPath} onChange={(event) => { setAppendPath(event.target.value); setError(''); }}>
              <option value="">{t('新建文献库', 'New library')}</option>
              {libraries.map((name) => <option key={name} value={name}>{t('追加到 ', 'Append to ') + name}</option>)}
            </select>
          </label>}
          {!appendPath && <label>{t('新文献库路径', 'New bibliography path')}
            <input value={path} onChange={(event) => { setPath(event.target.value); setError(''); }} spellCheck={false} />
          </label>}
        </div>
        {directives && <p className="latex-help">{t('新文献库将保留文件里的 BibTeX 宏和前置声明。', 'The new library keeps the BibTeX macros and preamble from this file.')}</p>}
        {draft.parsed.format !== 'bibtex' && <p className="latex-help">{t('作者、标题、年份、出版信息、DOI 等常用字段将转为 BibTeX。请核对预览中的键名和条目。', 'Common publication fields become BibTeX entries. Review the records and citation keys below.')}</p>}
        {destination && <p className="error-text" role="status">{t(...destinationMessages[destination])}</p>}
        <div className="latex-intake-search">
          <label>{t('搜索导入条目', 'Search incoming records')}
            <input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setOffset(0); }} />
          </label>
          <div className="latex-intake-selection">
            <Button onClick={() => selectAvailable(true)}>{t('选择非重复条目', 'Select nonduplicates')}</Button>
            <Button onClick={() => selectAvailable(false)}>{t('清空选择', 'Clear selection')}</Button>
            {selection.issues.size > 0 && <Button aria-pressed={reviewingIssues} onClick={() => {
              setOnlyReview(!reviewingIssues); setQuery(''); setOffset(0);
            }}>{t('仅显示待检查条目', 'Show only records needing review')}</Button>}
          </div>
        </div>
        {results.length === 0 && <p className="latex-help">{t('没有匹配的导入条目。', 'No matching incoming records.')}</p>}
        <ul className="latex-reference-results latex-import-results" aria-label={t('待导入文献', 'Incoming bibliography records')}>
          {results.slice(start, start + pageSize).map((row) =>
            <ImportEntry key={row.index} row={row} choice={choices[row.index]} issue={selection.issues.get(row.index)} t={t}
              statusId={id + '-' + row.index} edit={(patch) => edit(row.index, patch)}
              reviewButton={lastMatch.current === row.index ? returnMatchButton : undefined} reviewMatch={() => reviewMatch(row)} />)}
        </ul>
        {results.length > pageSize && <Pagination countLabel="records" offset={start} size={pageSize} total={results.length}
          onChange={(next) => { setOffset(next); fields.current?.querySelector('.latex-intake-search')?.scrollIntoView({ block: 'nearest' }); }} />}
      </>}
    </div>
    <div className="latex-reference-footer">
      {error && <p className="error-text latex-refs-error" role="alert"><FailureMessage failure={error} /></p>}
      {draft && <p className="latex-help" role="status">
        {t('已选 {count} 条', '{count} selected', { count: selection.selected.length })}
        {selection.issues.size > 0 && t(' · {count} 条需检查', ' · Review {count} before importing', { count: selection.issues.size })}
      </p>}
      <div className="dialog-actions">
        <Button onClick={cancel}>{t('返回引用', 'Back to references')}</Button>
        {draft && <Button onClick={confirm} disabled={!ready} variant="primary">{t('添加到项目', 'Add to project')}</Button>}
      </div>
    </div>
  </div>;
}
