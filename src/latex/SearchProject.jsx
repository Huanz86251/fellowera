import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { Button, IconButton, Loader, Pagination, Segmented } from '../shared/ui.jsx';
import { webLocale } from '../app/web-locales.js';
import { graphemeClipper } from '../shared/text-segments.js';
import { isCompositionKey } from '../shared/keyboard.js';
import { fillMessage, useLanguage } from '../shared/locale.jsx';
import { sameTypesetting } from './project.js';
import { projectMatchContexts, selectedProjectReplacements } from './projectSearch.js';
import { scanProjectSearch } from './projectSearchClient.js';
import projectSearchCopy from './project-search-copy.json';

const pageSize = 32;
const noMatches = [];
const noPicks = new Set();

export const initialProjectSearch = {
  query: '', replacement: '', pathFilter: '', mode: 'find',
  caseSensitive: false, wholeWord: false, regex: false, compile: true,
};

export function projectSearchPhrase(locale, key, values) {
  return fillMessage(projectSearchCopy[webLocale(locale).id][key] ?? key, values);
}

function useSearchResult(request) {
  const [settled, setSettled] = useState(null);
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      scanProjectSearch(request.payload, signal).then(
        (result) => { if (!signal.aborted) setSettled({ request, result }); },
        (error) => { if (!signal.aborted) setSettled({ request, error }); },
      );
    }, 160);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [request]);
  return settled?.request === request ? settled : null;
}

function snippet(text) {
  if (text.length <= 240) return text;
  const cut = graphemeClipper();
  return text.slice(0, cut(text, 176, 'left')) + '…' + text.slice(cut(text, text.length - 56, 'right'));
}

function MatchExcerpt({ source, hit, context, replacement = false }) {
  const { locale } = useLanguage();
  const { from, to, insert } = hit;
  const matched = replacement ? insert : source.slice(from, to);
  const empty = projectSearchPhrase(locale, replacement && to > from ? 'Delete' : 'Insertion point');
  return <code className={'latex-search-excerpt' + (replacement ? ' replacement' : '')}>
    {context.before}
    <mark>{matched ? snippet(matched) : <em>{empty}</em>}</mark>
    {context.after}
  </code>;
}

function groupHits(matches) {
  const groups = new Map();
  for (const hit of matches) {
    const group = groups.get(hit.path);
    if (group) group.push(hit);
    else groups.set(hit.path, [hit]);
  }
  return groups;
}

function SearchResults({ matches, offset, replacing, picked, toggle, visit, files }) {
  const { t, locale, formatNumber } = useLanguage();
  const copy = (key, values) => projectSearchPhrase(locale, key, values);
  const id = useId();
  const visible = useMemo(() => matches.slice(offset, offset + pageSize), [matches, offset]);
  const contexts = useMemo(() => projectMatchContexts(files, visible), [files, visible]);
  const pageGroups = groupHits(visible);
  const groups = groupHits(matches);
  return [...pageGroups].map(([path, hits]) => {
    const fileMatches = groups.get(path);
    const group = replacing ? fileMatches.filter((hit) => hit.changes) : noMatches;
    const groupPicked = group.filter(({ id: key }) => picked.has(key)).length;
    return <section className="latex-search-group" key={path} aria-label={path}>
      <header>
        <strong title={path} dir="auto">{path}</strong>
        <span className="latex-search-file-count" data-match-count={fileMatches.length}>{formatNumber(fileMatches.length)}</span>
        {replacing && group.length > 0 && <label>
          <input type="checkbox" aria-label={copy('Select changes in {file}', { file: path })}
            ref={(input) => { if (input) input.indeterminate = groupPicked > 0 && groupPicked < group.length; }}
            checked={groupPicked === group.length} onChange={(event) => toggle(group, event.target.checked)} />
          {copy('This file')}
        </label>}
      </header>
      {hits.map((hit) => {
        const location = { file: path, line: formatNumber(hit.line), column: formatNumber(hit.column) };
        const context = contexts.get(hit.id);
        const code = <MatchExcerpt source={files[path]} hit={hit} context={context} />;
        return replacing ? <div key={hit.id} className="latex-search-row">
          <label className="latex-search-choice">
            <input type="checkbox" checked={picked.has(hit.id)} disabled={!hit.changes}
              aria-label={copy('Select {file}, line {line}, column {column}', location)} aria-describedby={id + '-' + hit.id}
              onChange={(event) => toggle([hit], event.target.checked)} />
            <span id={id + '-' + hit.id}>
              <small>{hit.line}:{hit.column}{!hit.changes && ' · ' + copy('No change')}</small>
              {hit.changes ? <>
                <span className="latex-search-diff"><span>{t('原文', 'Before')}</span>{code}</span>
                <span className="latex-search-diff"><span>{copy('After')}</span><MatchExcerpt source={files[path]} hit={hit} context={context} replacement /></span>
              </> : code}
            </span>
          </label>
          <IconButton icon={ArrowUpRight} label={copy('Open {file}, line {line}, column {column}', location)} onClick={() => visit(hit)} />
        </div> : <button type="button" key={hit.id} className="latex-search-hit"
          aria-label={copy('Open {file}, line {line}, column {column}', location)} onClick={() => visit(hit)}>
          <small>{hit.line}:{hit.column}</small>{code}
        </button>;
      })}
    </section>;
  });
}

export function SearchProject({ project, projectFiles, draft, setDraft, dismiss, select, apply, startingField }) {
  const { t, locale, formatNumber } = useLanguage();
  const copy = (key, values) => projectSearchPhrase(locale, key, values);
  const resultsView = useRef(null);
  const [scanProject, setScanProject] = useState(project);
  if (!sameTypesetting(scanProject, project)) setScanProject(project);
  const [fileSet, setFileSet] = useState(0);
  useEffect(() => {
    const change = () => setFileSet((revision) => revision + 1);
    projectFiles.observe(change);
    return () => projectFiles.unobserve(change);
  }, [projectFiles]);
  const [retry, setRetry] = useState(0);
  const [choice, setChoice] = useState(null);
  const [page, setPage] = useState(null);
  const [problem, setProblem] = useState(null);
  const { query, replacement, pathFilter, mode, regex, caseSensitive, wholeWord } = draft;
  const replacing = mode === 'replace';
  const request = useMemo(() => {
    if (!query) return null;
    const scope = pathFilter.trim().toLowerCase();
    const files = Object.fromEntries(Object.entries(scanProject.files)
      .filter(([path, source]) => typeof source === 'string' && path.toLowerCase().includes(scope))
      .sort(([left], [right]) => left.localeCompare(right)));
    return {
      project: scanProject,
      types: new Map(Object.keys(files).map((path) => [path, projectFiles.get(path)])),
      payload: { files, query, regex, caseSensitive, wholeWord, replacement: replacing ? replacement : null },
    };
  }, [scanProject, projectFiles, fileSet, query, pathFilter, regex, caseSensitive, wholeWord, replacing, replacement, retry]);
  const settled = useSearchResult(request);
  const result = settled?.result;
  const matches = result?.matches ?? noMatches;
  const picked = choice?.request === request ? choice.ids : noPicks;
  const offset = page?.request === request ? page.offset : 0;
  const stale = choice && choice.request !== request && choice.ids.size > 0;
  const eligible = replacing ? matches.filter((hit) => hit.changes) : noMatches;
  const plan = useMemo(() => selectedProjectReplacements(matches, picked), [matches, picked]);
  const optionCount = Number(caseSensitive) + Number(wholeWord) + Number(regex) + Number(Boolean(pathFilter.trim()));
  useEffect(() => {
    const field = startingField.current;
    if (stale && field?.getClientRects().length && field.ownerDocument.activeElement === field.ownerDocument.body) {
      field.focus({ preventScroll: true });
    }
  }, [stale, startingField]);

  function change(patch) {
    setChoice(null);
    setPage(null);
    setProblem(null);
    setDraft({ ...draft, ...patch });
  }

  function toggle(hits, checked) {
    const ids = new Set(picked);
    for (const hit of hits) {
      if (checked) ids.add(hit.id);
      else ids.delete(hit.id);
    }
    setProblem(null);
    setChoice({ request, ids });
  }

  function toggleAll() {
    const checked = picked.size !== eligible.length;
    toggle(eligible, checked);
    if (!checked) return;
    // A short rail can show the apply button but hide every proposed edit.
    // Reveal the first change without moving the source or scrolling the page.
    const results = resultsView.current;
    const preview = results?.querySelector('.latex-search-excerpt.replacement');
    const panel = results?.closest('.latex-project-search');
    if (!panel || !preview) return;
    const footer = panel.querySelector('.latex-search-actions');
    const bottom = Math.min(panel.getBoundingClientRect().bottom, footer.getBoundingClientRect().top);
    if (preview.getBoundingClientRect().bottom > bottom) changePage(offset);
  }

  function visit(hit) {
    try { select(hit, request.project, request.types.get(hit.path)); }
    catch (error) { setProblem(error.message); setRetry((value) => value + 1); }
  }

  function confirm() {
    try {
      apply(plan, request.project, draft.compile, request.types);
      setChoice(null);
      setProblem(null);
    } catch (error) { setProblem(error.message); setRetry((value) => value + 1); }
  }

  function changePage(next) {
    setPage({ request, offset: next });
    const results = resultsView.current;
    const panel = results?.closest('.latex-project-search');
    if (panel) {
      const top = panel.scrollTop + results.getBoundingClientRect().top - panel.getBoundingClientRect().top;
      panel.scrollTo({ top: Math.max(0, top - 8) });
    }
  }

  const issue = settled?.error;
  return <section className="latex-project-search" aria-label={copy('Find in project')} onKeyDown={(event) => {
    if (event.key !== 'Escape' || isCompositionKey(event)) return;
    event.preventDefault();
    dismiss(false);
  }}>
    <div className="latex-search-heading">
      <strong>{copy('Find in project')}</strong>
      <IconButton icon={X} label={copy('Show project files')} onClick={() => dismiss(true)} />
    </div>
    <div className="latex-search-criteria">
      <Segmented label={t('操作', 'Operation')} value={mode} onChange={(value) => change({ mode: value })} items={[
        { id: 'find', label: t('查找', 'Find'), icon: Search }, { id: 'replace', label: t('替换', 'Replace') },
      ]} />
      <div className="latex-search-fields">
        <label>{copy('Search text')}
          <textarea ref={startingField} rows={1} maxLength={400} value={query} spellCheck={false}
            onChange={(event) => change({ query: event.target.value })} onKeyDown={(event) => {
              if (isCompositionKey(event)) return;
              if (event.key !== 'Enter' || event.shiftKey || replacing) return;
              event.preventDefault();
              if (matches.length) visit(matches[0]);
            }} />
        </label>
        {replacing && <label>{copy('Replace with')}
          <textarea rows={1} maxLength={4000} value={replacement} spellCheck={false}
            onChange={(event) => change({ replacement: event.target.value })} />
        </label>}
      </div>
      <details className="latex-search-options-panel">
        <summary><SlidersHorizontal size={15} aria-hidden="true" />{copy('Search options')}{optionCount > 0 && <span>({optionCount})</span>}</summary>
        <div className="latex-search-options">
          {[['caseSensitive', t('区分大小写', 'Match case')], ['wholeWord', copy('Whole word')], ['regex', copy('Regular expression')]]
            .map(([name, label]) => <label key={name}><input type="checkbox" checked={draft[name]}
              onChange={(event) => change({ [name]: event.target.checked })} />{label}</label>)}
        </div>
        <label className="latex-search-scope">{copy('Filter files')}
          <input value={pathFilter} maxLength={220} placeholder={copy('e.g. chapters/ or .bib')}
            spellCheck={false} onChange={(event) => change({ pathFilter: event.target.value })} />
        </label>
        {regex && replacing && <p className="latex-help">{copy('Use $1 or $<name> for a captured group, $& for the match, and $$ for a dollar sign.')}</p>}
      </details>
    </div>
    {request && !settled && <Loader>{copy('Searching locally…')}</Loader>}
    {issue && <div className="latex-search-problem" role="alert">
      <span>{issue.name === 'SyntaxError' ? copy('Check the regular expression syntax.')
        : issue.name === 'TimeoutError' ? copy('Search took too long. Narrow the file filter or simplify the expression.')
          : copy('Local search could not finish. Try again.')}</span>
      {issue.name !== 'SyntaxError' && <Button icon={RefreshCw} onClick={() => setRetry((value) => value + 1)}>{t('重试', 'Retry')}</Button>}
    </div>}
    {stale && <p className="latex-search-problem" role="status">{copy('Source changed. Review the new matches and select the replacements again.')}</p>}
    {problem && <p className="latex-search-problem" role="alert">{problem}</p>}
    {result && <>
      <div className="latex-search-summary">
        <span role="status">{matches.length ? (result.capped ? copy('Result limit reached. Narrow the search for more.') :
          copy(matches.length === 1 ? '{count} match' : '{count} matches', { count: formatNumber(matches.length) })) :
          result.capped ? copy('The match is too large. Narrow the search.') : t('没有匹配项', 'No matches')}</span>
        {eligible.length > 0 && <Button onClick={toggleAll}>
          {picked.size === eligible.length ? t('取消全选', 'Clear selection')
            : result.capped ? copy('Select listed matches') : copy('Replace all…')}
        </Button>}
      </div>
      {matches.length > 0 && <div className="latex-search-results" role="region" aria-label={t('查找结果', 'Search results')} tabIndex={-1} ref={resultsView}>
        <SearchResults matches={matches} offset={offset} replacing={replacing} picked={picked} toggle={toggle} visit={visit} files={request.project.files} />
      </div>}
      {matches.length > pageSize && <div className="latex-search-pagination">
        <Pagination offset={offset} total={matches.length} size={pageSize} countLabel={copy('matches')} onChange={changePage} />
      </div>}
    </>}
    {replacing && <div className="latex-search-actions">
      <span aria-live="polite">{copy('{count} selected', { count: formatNumber(plan.count) })}</span>
      <label><input type="checkbox" checked={draft.compile} onChange={(event) => setDraft({ ...draft, compile: event.target.checked })} />
        {copy('Compile after replacing')}</label>
      <Button variant="primary" disabled={!plan.count || !result} onClick={confirm}>{copy('Replace selected')}</Button>
    </div>}
  </section>;
}
