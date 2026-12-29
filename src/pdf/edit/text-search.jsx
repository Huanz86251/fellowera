import { isCompositionKey } from '../../shared/keyboard.js';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronsDown, ChevronsUp, ChevronUp, Search, X } from 'lucide-react';
import { IconButton } from '../../shared/ui.jsx';
import { useLanguage } from '../../shared/locale.jsx';
import { HiddenMatchLayer, useMatchLayer } from '../find-layers.jsx';
import { usePdfValue } from '../usePdfValue.js';
import { FindOptions } from '../FindOptions.jsx';
import { matchDirection, nextMatchKeys, previousMatchKeys } from '../find-shortcuts.js';
import { createFindNavigation, crossesFindColumn } from './find-navigation.js';
import { usesCompactSpacing } from '../ocr.js';
import { searchPdfText } from './search-query.js';
import { samePage } from './session.js';

async function completeSearch(doc, queries, signal, report, { keep, maximum = Infinity } = {}) {
  const matches = [];
  for (const [index, query] of queries.entries()) {
    let cursor;
    do {
      const value = await searchPdfText(doc, { ...query, cursor, snippets: true,
        limit: { pages: 48, matches: 240 } }, signal);
      for (const match of value.matches) {
        if (keep && !keep(match)) continue;
        if (matches.length === maximum) return { matches, truncated: true };
        matches.push({ ...match, term: query.text });
      }
      report({ term: index + 1, terms: queries.length, pages: value.pagesSearched, totalPages: value.pageCount });
      cursor = value.nextCursor;
    } while (cursor);
  }
  return { matches };
}

export function useEditTextSearch(doc) {
  const request = useRef(null);
  const [state, setState] = useState({});
  useEffect(() => () => { request.current?.abort(); request.current = null; }, [doc]);
  function clear() {
    request.current?.abort();
    request.current = null;
    setState({});
  }
  async function search(options, constraints) {
    clear();
    setState({ pending: true });
    const controller = new AbortController();
    request.current = controller;
    try {
      let value;
      if (typeof options === 'function') value = await options(controller.signal);
      else if (Array.isArray(options)) {
        value = await completeSearch(doc, options, controller.signal, (progress) => {
          if (request.current === controller) setState({ pending: true, progress });
        }, constraints);
      } else value = await searchPdfText(doc, { ...options, snippets: true }, controller.signal);
      if (request.current === controller) {
        setState({ value });
        return value;
      }
    } catch (error) {
      if (request.current === controller && error.name !== 'AbortError') setState({ error: error.message });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }
  return { ...state, search, clear };
}

// Search the working document. Reader offsets belong to the file that was opened.
export function EditFindBar({ doc, pages, layers, signal, revealLayer, input, query, options, configure, autoSearch, resume, change, locate, close }) {
  const { t, formatNumber } = useLanguage();
  const { error, pending, clear, search } = useEditTextSearch(doc);
  const [result, setResult] = useState(null);
  const restart = useRef(false);
  const config = usePdfValue(layers, () => layers.optionalContent()).value;
  const target = result?.match && pages.find(({ ref }) => samePage(ref, result.match.page));
  const layer = useMatchLayer(layers, config, target && target.index + 1, result?.match, signal);
  const find = useMemo(() => createFindNavigation(async (cursor, signal) => {
    const { ignoreAccents, ...filters } = options;
    const batch = await searchPdfText(doc, { text: query.trim(), ...filters,
      matchDiacritics: !ignoreAccents, cursor, snippets: false,
      limit: { pages: 48, matches: 240 } }, signal);
    // Compact scripts often span multiple segments even within a word.
    const single = options.ignoreWhitespace && !usesCompactSpacing(query);
    const matches = batch.matches.filter(({ segments }) =>
      single ? segments.length === 1 : !crossesFindColumn(segments));
    return { ...batch, matches };
  }, samePage), [doc, query, options]);
  const count = result?.count ?? 0;
  async function move(direction, byPage = false) {
    if (!query.trim() || pending) return;
    const next = await search((signal) => find({ current: result?.index, direction, byPage, resume }, signal));
    if (!next) return;
    setResult(next);
    if (!next.match) return;
    const target = pages.find(({ ref }) => samePage(ref, next.match.page));
    if (target) locate(target, next.match, next.index);
  }
  // A tool query can replace an in-flight search in an already open bar.
  // Consume it once and start with the same empty cursor as a changed filter.
  function reset(text) {
    clear();
    setResult(null);
    change(text);
  }
  useLayoutEffect(() => {
    if (!autoSearch) return;
    restart.current = true;
    reset(query);
  }, [autoSearch]);
  const refresh = useEffectEvent(() => { void move(1); });
  useEffect(() => {
    if (autoSearch || !restart.current) return;
    restart.current = false;
    refresh();
  }, [autoSearch, options]);
  const stepShortcut = useEffectEvent((event) => {
    const direction = matchDirection(event, input.current);
    if (!direction || !query.trim()) return;
    event.preventDefault();
    if (!event.repeat) void move(direction);
  });
  useEffect(() => {
    window.addEventListener('keydown', stepShortcut);
    return () => window.removeEventListener('keydown', stepShortcut);
  }, []);
  const status = error || (pending ? t('正在搜索…', 'Searching…') : !result ? '' : !count ? t('没有匹配', 'No matches') :
    formatNumber(result.index + 1) + ' / ' + formatNumber(count) + (result.partial ? '+' : ''));
  return <form className="edit-content-find" role="search" aria-label={t('查找 PDF 正文', 'Find text in PDF')}
    onSubmit={(event) => { event.preventDefault(); void move(1); }}
    onKeyDown={(event) => {
      if (isCompositionKey(event)) return;
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
          (event.key === 'PageDown' || event.key === 'PageUp')) {
        event.preventDefault();
        void move(event.key === 'PageDown' ? 1 : -1, true);
      }
      if (event.key === 'Enter' && event.shiftKey) { event.preventDefault(); void move(-1); }
    }}>
    <input ref={input} aria-keyshortcuts="PageUp PageDown" aria-label={t('搜索 PDF 文字', 'Find PDF text')} placeholder={t('输入要找的文字…', 'Find PDF text…')}
      value={query} dir="auto" onFocus={(event) => event.target.select()} onChange={(event) => reset(event.target.value)} />
    <FindOptions options={options} change={(next) => {
      restart.current = Boolean(pending || result);
      reset(query); configure(next);
    }} />
    <span role="status" dir={count ? 'ltr' : undefined} className={error ? 'error-text' : undefined}>{status}</span>
    <HiddenMatchLayer layer={layer} show={(id) => {
      config.setVisibility(id, true);
      revealLayer(config.constructor.fromSerializable(config.serializable));
    }} />
    <div className="edit-find-moves" data-multiple-pages={result?.morePages || undefined}>
      {result?.morePages && <IconButton icon={ChevronsUp} label={t('上一个有匹配结果的页面', 'Previous matching page')}
        aria-keyshortcuts="PageUp" aria-disabled={pending} onClick={() => void move(-1, true)} />}
      {count > 0 && <IconButton icon={ChevronUp} label={t('上一处匹配', 'Previous match')}
        aria-keyshortcuts={'Shift+Enter ' + previousMatchKeys} aria-disabled={pending} onClick={() => void move(-1)} />}
      <IconButton type="submit" icon={count ? ChevronDown : Search} disabled={!query.trim()} aria-disabled={pending}
        aria-keyshortcuts={'Enter ' + nextMatchKeys} label={count ? t('下一处匹配', 'Next match') : t('搜索', 'Search')} />
      {result?.morePages && <IconButton icon={ChevronsDown} label={t('下一个有匹配结果的页面', 'Next matching page')}
        aria-keyshortcuts="PageDown" aria-disabled={pending} onClick={() => void move(1, true)} />}
    </div>
    <IconButton icon={X} label={t('关闭', 'Close')} onClick={close} />
  </form>;
}

export function MatchSnippet({ match, find }) {
  return <bdi>{match.snippet?.before}<mark>{match.snippet?.match ?? find}</mark>{match.snippet?.after}</bdi>;
}

export function TextMatches({ matches, find, pageOf, pick, enabled, disabled, unavailableTitle }) {
  const { t, formatNumber } = useLanguage();
  return <div className="edit-mark-list replace-results">
    {matches.map((match, index) => {
      const page = pageOf(match);
      const title = t('第 {page} 页', 'Page {page}', { page: formatNumber((page?.index ?? 0) + 1) });
      const unavailable = !page || !enabled(match, page);
      return <button key={index} type="button" disabled={disabled || unavailable} title={unavailable ? unavailableTitle : undefined} onClick={() => pick(match, page)}
        aria-label={title + ' · ' + (match.snippet?.match ?? find)}>
        <span><strong>{title}</strong> <MatchSnippet match={match} find={find} /></span>
      </button>;
    })}
  </div>;
}
