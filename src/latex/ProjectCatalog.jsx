import { isCompositionKey } from '../shared/keyboard.js';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDownWideNarrow, Search, X } from 'lucide-react';
import { webLocale } from '../app/web-locales.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, useFocusRequest } from '../shared/ui.jsx';
import { readProjectRecents } from './projectCatalogRecents.js';
import words from './project-catalog-copy.json' with { type: 'json' };

function searchKey(text, locale) {
  // Fold Latin accents without stripping vowel signs in other scripts.
  return text.normalize('NFKC').toLocaleLowerCase(locale).normalize('NFD')
    .replace(/(\p{Script=Latin})\p{Mark}+/gu, '$1').normalize('NFC');
}

function savedAt(project) {
  return project.committedAt && Date.parse(project.committedAt) || 0;
}

export default function ProjectCatalog({ projects, recentOwner, recentRevision, busy, needsRefresh, hasMore,
  loadMore, pageFailed, readRetryMessage, focusRefresh, children }) {
  const { locale, formatNumber, t } = useLanguage();
  const copy = words[webLocale(locale).id] ?? words.en;
  const [query, setQuery] = useState('');
  const [order, setOrder] = useState('original');
  const [recents, setRecents] = useState(null);
  const [loadingAll, setLoadingAll] = useState(false);
  const keepLoading = useRef(false);
  const [pageHeading, focusPageHeading] = useFocusRequest();
  const [pageHeadingId, setPageHeadingId] = useState(null);
  const search = useRef(null);
  const start = useRef(null);
  const list = useId();
  const pageLoading = busy === 'projects-page' || busy === 'projects-page-retry';
  const filtered = Boolean(query.trim()) || order !== 'original';
  const partial = Boolean(loadMore && (filtered || loadingAll));

  useEffect(() => () => { keepLoading.current = false; }, []);
  useEffect(() => {
    if (order !== 'lastOpened') return;
    let current = true;
    void readProjectRecents(recentOwner, projects.map(p => p.id)).then(value => {
      if (current) setRecents(value);
    });
    return () => { current = false; };
  }, [order, projects, recentOwner, recentRevision]);

  const visible = useMemo(() => {
    const terms = searchKey(query, locale).trim().split(/\s+/u).filter(Boolean);
    const matches = terms.length ? projects.filter(project => {
      const name = searchKey(project.title || project.id, locale);
      return terms.every(term => name.includes(term));
    }) : projects;
    if (order === 'original') return matches;
    if (order === 'lastSaved') return [...matches].sort((a, b) => savedAt(b) - savedAt(a));
    if (order === 'lastOpened') return [...matches].sort((a, b) => (recents?.get(b.id) || 0) - (recents?.get(a.id) || 0));
    const names = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
    return [...matches].sort((a, b) => names.compare(a.title || a.id, b.title || b.id));
  }, [projects, query, order, locale, recents]);

  async function showMore({ currentTarget }) {
    if (loadingAll) {
      keepLoading.current = false;
      setLoadingAll(false);
      search.current?.focus();
      return;
    }
    if (busy || needsRefresh) return;
    const doc = currentTarget.ownerDocument;
    const focused = doc.activeElement === currentTarget;
    keepLoading.current = filtered;
    setLoadingAll(filtered);
    const result = await loadMore(() => keepLoading.current);
    setLoadingAll(false);
    if (!result || !focused || !doc.hasFocus() ||
        (doc.activeElement !== currentTarget && (currentTarget.isConnected || doc.activeElement !== doc.body))) return;
    if (filtered) search.current?.focus();
    else if (result.firstProjectId) {
      setPageHeadingId(result.firstProjectId);
      focusPageHeading();
    } else if (!result.hasMore) focusRefresh();
  }

  function returnToFirstResult() {
    const marker = start.current;
    const dialog = marker?.closest('dialog');
    if (dialog && marker.getBoundingClientRect().top < dialog.getBoundingClientRect().top) {
      marker.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  }

  function clear() {
    returnToFirstResult();
    setQuery('');
    search.current?.focus();
  }

  return <>
    {(projects.length > 1 || hasMore || filtered) && <>
      <span ref={start} className="latex-catalog-start" aria-hidden="true" />
      <div className="latex-catalog-tools">
        <div className="latex-catalog-search">
          <Search size={16} aria-hidden="true" />
          <input type="search" ref={search} value={query} placeholder={copy.search} aria-label={copy.search}
            autoComplete="off" aria-controls={list} onChange={event => { returnToFirstResult(); setQuery(event.target.value); }}
            onKeyDown={event => {
              if (isCompositionKey(event)) return;
              if (event.key !== 'Escape' || !query) return;
              event.preventDefault();
              event.stopPropagation();
              clear();
            }} />
          {query && <IconButton label={copy.clear} icon={X} onClick={clear} />}
        </div>
        <label className="latex-catalog-sort">
          <ArrowDownWideNarrow size={16} aria-hidden="true" />
          <select value={order} aria-label={copy.sort} aria-controls={list} onChange={event => { returnToFirstResult(); setOrder(event.target.value); }}>
            {['original', 'lastSaved', 'name', ...(recentOwner ? ['lastOpened'] : [])].map(key =>
              <option key={key} value={key}>{copy[key]}</option>)}
          </select>
        </label>
        <span className="muted latex-catalog-count" aria-live="polite" aria-atomic="true">
          {filtered && (visible.length || hasMore ? copy.loaded.replace('{count}', formatNumber(visible.length)) : copy.none)}
        </span>
      </div>
    </>}
    {partial && <div className="latex-catalog-more">
      <span className="muted">{loadingAll ? copy.loading : copy.partial}</span>
      <Button aria-disabled={!loadingAll && (Boolean(busy) || needsRefresh)} onClick={showMore}>
        {loadingAll ? copy.stop : copy.load}
      </Button>
    </div>}
    {partial && pageFailed && <p className="error-text" role="alert">{t('未能加载在线项目。', 'Online projects could not load.')}</p>}
    <ul id={list} className="latex-account-projects" role="list" aria-busy={pageLoading || undefined}>
      {visible.map(project => children(project, project.id === pageHeadingId ? pageHeading : undefined))}
    </ul>
    {!partial && (loadMore ? <div>
      {pageFailed && <p className="error-text" role="alert">{t('未能加载在线项目。', 'Online projects could not load.')}</p>}
      {pageLoading && <p className="muted" role="status">{busy === 'projects-page-retry'
        ? readRetryMessage : t('正在加载…', 'Loading…')}</p>}
      <Button aria-disabled={Boolean(busy) || needsRefresh} onClick={showMore}>
        {pageFailed ? t('重试', 'Retry') : t('显示更多', 'Show more')}
      </Button>
    </div> : hasMore && <p className="muted">{t('显示前 {count} 个在线项目。', 'Showing the first {count} online projects.',
      { count: formatNumber(projects.length) })}</p>)}
  </>;
}
