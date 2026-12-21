import { FailureMessage } from '../../shared/FailureMessage.jsx';
import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { Scan, Search, X } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, IconButton, Loader, Pagination, number } from '../../shared/ui.jsx';
import { pageSelection, pastePageRange } from '../delivery.js';
import { redactionMatcher } from './redaction-match.js';
import { privacyLabels } from '../privacy-labels.js';
import { identifierQuery, outsideSearch, redactionMatches, redactionTerms } from './redaction.js';
import { MatchSnippet, useEditTextSearch } from './text-search.jsx';

const defaults = { matchCase: false, wholeWord: false, regex: false, ignoreWhitespace: false, ignoreAccents: true };
const resultsPerPage = 16;
const markText = (mark) => mark.match?.snippet?.match ?? mark.match?.term;
const clampMargin = (value) => Math.min(60, Math.max(0, Number(value) || 0));

export function RedactionPanel({ active, doc, drafts, loadFile, pages, marks, drawing, focus, busy, draw, show, update, review }) {
  const { t, language } = useLanguage();
  const copy = privacyLabels(language, t);
  const [outside, setOutside] = useState(null);
  const [terms, setTerms] = useState('');
  const [range, setRange] = useState('');
  const [options, setOptions] = useState(defaults);
  const [queries, setQueries] = useState([]);
  const partialLabel = t('仅匹配了编号的一部分', 'Part of a longer ID');
  const [margin, setMargin] = useState(0);
  const [resultOffset, setResultOffset] = useState(0);
  const [markOffset, setMarkOffset] = useState(0);
  const { value, pending, progress, error, search, clear } = useEditTextSearch(doc);
  const results = useMemo(() => redactionMatches(value?.matches ?? [], pages), [value, pages]);
  const byId = useMemo(() => new Map(marks.map((mark) => [mark.id, mark])), [marks]);
  const allowed = useMemo(() => range.trim() && pageSelection(range, pages.length, pages.length), [range, pages.length]);
  const scoped = useMemo(() => {
    if (!allowed) return range.trim() ? [] : results;
    const included = new Set(allowed);
    return results.filter((result) => included.has(result.page + 1));
  }, [results, range, allowed]);
  const offset = Math.min(resultOffset, Math.max(0, Math.floor((scoped.length - 1) / resultsPerPage) * resultsPerPage));
  const marksOffset = Math.min(markOffset, Math.max(0, Math.floor((marks.length - 1) / resultsPerPage) * resultsPerPage));
  const missing = useMemo(() => {
    if (!value) return [];
    const found = new Set(value.matches.filter(({ segments }) => segments.length).map(({ term }) => term));
    return redactionTerms(terms, options).filter((_, i) => !found.has(queries[i]?.text)).map(({ text }) => text);
  }, [value, terms, options, queries]);
  const literals = useMemo(() => [...new Set([
    ...queries.filter((query) => !query.regex).map((query) => query.text),
    ...results.map(markText),
  ].filter(Boolean))], [queries, results]);
  const scanSource = useEffectEvent(async (signal) => {
    const file = await loadFile(signal);
    signal.throwIfAborted();
    const { outside } = await outsideSearch(file, literals, signal);
    // Preview also applies pending form answers on a working copy. Include
    // their text in the search without committing changes to the source.
    if (outside?.counts && drafts.size) {
      const found = new Set(outside.found);
      const matches = redactionMatcher(literals, found);
      for (const { display } of drafts.values()) {
        if (typeof display === 'string' && matches(display)) outside.counts.forms = (outside.counts.forms ?? 0) + 1;
      }
      outside.found = [...found];
    }
    return outside;
  });
  useEffect(() => {
    if (!value || !active || !literals.length) return;
    const controller = new AbortController();
    scanSource(controller.signal).then((outside) => {
      if (!controller.signal.aborted) setOutside({ value, ...outside });
    }).catch((error) => {
      if (!controller.signal.aborted) setOutside({ value, error: error.message });
    });
    return () => controller.abort();
  }, [active, literals, value]);
  const scan = value && outside?.value === value ? outside : null;
  const hidden = Object.entries(scan?.counts ?? {});
  const additional = !options.regex ? missing.filter((item) => scan?.found?.includes(item)) : [];
  const absent = missing.filter((item) => !additional.includes(item));
  const expanded = useMemo(() => {
    const partial = new Set(scoped.filter((hit) => hit.partial).map(({ match }) => match.term));
    const next = queries.map((query) => partial.has(query.text) ? identifierQuery(query) : query);
    return next.some((query, i) => query !== queries[i]) ? next : null;
  }, [queries, scoped]);
  const current = focus && byId.get(focus.id);
  const coveredPages = new Set(marks.map(({ page }) => page)).size;

  function pageLabel(index) {
    return t('第 {page} 页', 'Page {page}', { page: number(index + 1) });
  }
  function find(next) {
    show(null);
    setResultOffset(0);
    setQueries(next);
    void search(next);
  }
  function configure(key, checked) {
    setOptions({ ...options, [key]: checked });
    clear();
  }
  function markResult(result, checked) {
    if (checked) {
      const mark = { ...result, margin };
      update((previous) => [...previous, mark]);
      show(mark);
    } else update((previous) => previous.filter(({ id }) => id !== result.id));
  }
  function markAll() {
    const added = scoped.filter(({ id }) => !byId.has(id)).map((mark) => ({ ...mark, margin }));
    update((previous) => [...previous, ...added]);
    if (added.length) show(added[0]);
  }

  if (!active) return null;
  return <section className="pdf-tool-section redaction-panel" aria-label={t('永久隐去工作区', 'Redaction workspace')}>
    <h3>{t('永久隐去', 'Redact content')}</h3>
    <Button icon={Scan} disabled={busy} aria-pressed={drawing} onClick={draw}>
      {drawing ? t('结束框选', 'Finish marking areas') : t('在页面上框选', 'Mark an area')}
    </Button>
    {drawing && <p>{t('在页面上拖出矩形，可连续标记多个区域。', 'Drag a rectangle on the page. You can mark several areas.')}</p>}
    <form className="redaction-search" onSubmit={(event) => { event.preventDefault(); find(redactionTerms(terms, options)); }}>
      <label className="field">{t('要查找的词或短语', 'Words or phrases to find')}
        <textarea rows={3} value={terms} placeholder={t('每行一项', 'One per line')}
          onChange={(event) => { clear(); setTerms(event.target.value); }} /></label>
      <details><summary>{t('搜索选项', 'Search options')}</summary>
        <div className="redaction-flags">
          {[
            ['matchCase', t('区分大小写', 'Match case')],
            ['wholeWord', t('仅匹配完整词', 'Whole words')],
            ['regex', t('正则表达式', 'Regular expressions')],
            ...(options.regex ? [] : [
              ['ignoreWhitespace', t('忽略词内空格（OCR）', 'Ignore OCR spacing')],
              ['ignoreAccents', t('忽略重音', 'Ignore accents')],
            ]),
          ].map(([key, label]) => <label key={key}><input type="checkbox" checked={options[key]}
            onChange={(event) => configure(key, event.target.checked)} />{label}</label>)}
        </div>
      </details>
      <Button icon={Search} type="submit" variant="primary" disabled={busy || pending || !terms.trim()}>{t('查找', 'Find matches')}</Button>
    </form>
    {pending && <div className="redaction-progress">
      <Loader value={progress && (progress.term - 1) * progress.totalPages + progress.pages}
        max={progress && progress.terms * progress.totalPages}>{progress ? t('第 {term} / {total} 项 · 已查 {pages} 页',
          'Term {term} of {total} · {pages} pages checked',
          { term: number(progress.term), total: number(progress.terms), pages: number(progress.pages) }) :
        t('正在查找…', 'Finding matches…')}</Loader>
      <Button onClick={clear}>{t('停止查找', 'Stop search')}</Button>
    </div>}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    {value && <div className="redaction-matches">
      <div className="redaction-fields">
        <label className="field">{t('筛选页码', 'Filter by pages')}
          <input value={range} onPaste={pastePageRange} aria-invalid={Boolean(range.trim() && !allowed)}
            placeholder={t('全部页面', 'All pages')}
            onChange={(event) => { setRange(event.target.value); setResultOffset(0); }} /></label>
        <label className="field">{t('新标记的边缘余量（点）', 'New mark margin (pt)')}
          <input type="number" min="0" max="60" value={margin} onChange={(event) => setMargin(clampMargin(event.target.value))} /></label>
      </div>
      <div className="redaction-scan-margin">
        <p>{t('扫描字迹可能超出 OCR 位置，请核对范围。', 'Scan ink can extend beyond OCR boxes. Check the coverage.')}</p>
        <Button onClick={() => setMargin(14)}>{t('为新标记留出扫描余量', 'Use scan margin for new marks')}</Button>
      </div>
      {range.trim() && !allowed && <p className="error-text" role="status">{t('请输入有效页码，例如 1、3–5。', 'Enter a valid range, such as 1, 3-5.')}</p>}
      {expanded && <div className="redaction-partial">
        <strong role="status">{partialLabel}</strong>
        <Button disabled={busy || pending} onClick={() => find(expanded)}>
          {t('重新查找完整编号', 'Find full IDs')} <bdi dir="ltr">(A–Z, 0–9, -, _)</bdi>
        </Button>
      </div>}
      <div className="redaction-list-heading">
        <strong role="status">{t('{count} 个匹配', '{count} matches', { count: scoped.length }, '{count} match')}</strong>
        <Button disabled={busy || !scoped.some(({ id }) => !byId.has(id))} onClick={markAll}>{t('标记全部匹配', 'Mark all matches')}</Button>
      </div>
      {!scan && literals.length > 0 && <Loader>{t('正在查找…', 'Finding matches…')}</Loader>}
      {scan?.error && <p role="alert"><FailureMessage failure={scan.error} /></p>}
      {hidden.length > 0 && <div className="redaction-other" role="status">
        <strong>{copy.outside}</strong>
        <ul>{hidden.map(([key, count]) => <li key={key}>
          {copy[key]} · {t('{count} 个匹配', '{count} matches', { count }, '{count} match')}
        </li>)}</ul>
        <p>{copy.remove}</p>
      </div>}
      {(scan || !literals.length) && absent.length > 0 && <p role="alert">
        {t('没有匹配', 'No matches')} · <bdi>{absent.slice(0, 5).join(', ')}{absent.length > 5 && '…'}</bdi>{' '}
        {t('某些文字可能被拆分或存为图像。请检查页面并手动标记区域。', 'Some words may be split or stored as images. Check these pages and mark areas manually.')}
      </p>}
      {scoped.length ? <div className="redaction-list">
        {scoped.slice(offset, offset + resultsPerPage).map((result) => <div className="redaction-row" key={result.id}>
          <input type="checkbox" checked={byId.has(result.id)} disabled={busy}
            aria-label={t('标记 {text} · {page}', 'Mark {text} · {page}', { text: markText(result), page: pageLabel(result.page) })}
            onChange={(event) => markResult(result, event.target.checked)} />
          <button type="button" aria-pressed={focus?.id === result.id} onClick={() => show(byId.get(result.id) ?? { ...result, margin })}>
            <strong>{pageLabel(result.page)}</strong>
            {result.partial && <span className="redaction-warning">{partialLabel}</span>}
            <span><MatchSnippet match={result.match} find={result.match.term} /></span>
          </button>
        </div>)}
      </div> : !range.trim() && (scan || !literals.length) && !hidden.length && <p>{t('没有可搜索的匹配。可在页面上框选，或先制作可搜索副本。', 'No searchable matches. Mark an area or make a searchable copy first.')}</p>}
      {scoped.length > resultsPerPage && <Pagination offset={offset} total={scoped.length} size={resultsPerPage}
        onChange={setResultOffset} countLabel={t('个匹配', 'matches')} />}
    </div>}
    <div className="redaction-queue">
      <div className="redaction-list-heading">
        <strong role="status">{[
          t('{count} 处标记', '{count} marks', { count: marks.length }, '{count} mark'),
          t('{count} 页', '{count} pages', { count: coveredPages }, '{count} page')
        ].join(' · ')}</strong>
        {marks.length > 0 && <Button disabled={busy} onClick={() => { update([]); show(null); }}>{t('清除全部', 'Clear marks')}</Button>}
      </div>
      {marks.length > 0 && <div className="redaction-list">
        {marks.slice(marksOffset, marksOffset + resultsPerPage).map((mark) => <div className="redaction-row" key={mark.id}>
          <button type="button" aria-pressed={focus?.id === mark.id} onClick={() => show(mark)}>
            <strong>{pageLabel(mark.page)}</strong>
            {mark.partial && <span className="redaction-warning">{partialLabel}</span>}
            <span>{markText(mark) ?? t('框选区域', 'Marked area')}</span>
          </button>
          <IconButton icon={X} disabled={busy} label={t('移除此标记', 'Remove this mark')} onClick={() => {
            update((previous) => previous.filter(({ id }) => id !== mark.id));
            if (focus?.id === mark.id) show(null);
          }} />
        </div>)}
      </div>}
      {marks.length > resultsPerPage && <Pagination offset={marksOffset} total={marks.length} size={resultsPerPage}
        onChange={setMarkOffset} countLabel={t('个标记', 'marks')} />}
      {current?.match && <label className="field">{t('此标记的边缘余量（点）', 'Selected mark margin (pt)')}
        <input type="number" min="0" max="60" value={current.margin} onChange={(event) => {
          const value = clampMargin(event.target.value);
          update((previous) => previous.map((mark) => mark.id === current.id ? { ...mark, margin: value } : mark));
        }} /></label>}
    </div>
    {(marks.length > 0 || additional.length > 0) && <div className="redaction-footer">
      <Button variant="primary" disabled={busy || pending} onClick={() => review(additional)}>{t('检查隐去副本', 'Review redacted copy')}</Button>
    </div>}
  </section>;
}
