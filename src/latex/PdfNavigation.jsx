import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useLayoutEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { destinationPage } from '../pdf/engine.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader } from '../shared/ui.jsx';

function withDepth(entries) {
  const depthById = new Map();
  return entries.slice(0, 1500).map((entry) => {
    const depth = entry.depth ?? (depthById.get(entry.parentId) ?? -1) + 1;
    if (entry.id != null) depthById.set(entry.id, depth);
    return { ...entry, depth };
  });
}

export function PdfNavigation({ data, mode, select, dismiss, initialQuery = '', review = false, openError }) {
  const { t } = useLanguage();
  const [query, setQuery] = useState(initialQuery);
  const [submitted, setSubmitted] = useState(null);
  const request = submitted?.initialQuery === initialQuery ? submitted : initialQuery;
  const term = typeof request === 'string' ? request.trim() : request.term;
  const [reading, setReading] = useState(null);
  const view = reading && reading.data === data && reading.request === request ? reading : null;
  const { found, outline, progress } = view ?? {};
  const error = openError || view?.error;
  const reader = useRef(null);
  const searchInput = useRef(null);

  useLayoutEffect(() => {
    if (!data) return;
    const job = new AbortController();
    const signal = AbortSignal.any([data.signal, job.signal]);
    reader.current = { data, request, signal };
    function show(value) {
      if (!signal.aborted) setReading({ data, request, ...value });
    }
    const fail = (failure) => show({ error: failure.message });
    if (mode === 'outline') {
      data.pdf.outline().then((items) => show({ outline: withDepth(items) })).catch(fail);
    } else if (term) {
      show({ progress: { scanned: 0, total: data.total } });
      data.pdf.search(term, (progress) => show({ progress }), signal)
        .then((found) => show({ found })).catch(fail);
    }
    return () => job.abort();
  }, [data, mode, request, term]);

  function activeSignal() {
    const current = reader.current;
    if (current && current.data === data && current.request === request && !current.signal.aborted) return current.signal;
    return null;
  }

  async function go(entry) {
    const signal = activeSignal();
    if (!signal) return;
    const fail = (error) => {
      if (!signal.aborted) setReading((previous) => ({ ...previous, error }));
    };
    try {
      const number = await destinationPage(data.pdf, entry.dest);
      if (signal.aborted) return;
      if (number) select(number);
      else fail(t('此书签没有可用的页面。', 'This bookmark has no available page.'));
    } catch {
      fail(t('无法打开此书签。', 'This bookmark could not be opened.'));
    }
  }

  return <Dialog wide title={mode === 'outline' ? t('PDF 书签', 'PDF bookmarks') : t('在 PDF 中查找', 'Find in PDF')}
    initialFocus={mode === 'search' ? searchInput : undefined} dismiss={dismiss}
    description={review ? t('在当前版本中查找候选位置。打开一页后，重新选择要核对的正文。',
      'Find possible locations in the current version. Open a page and select the passage to review.') : undefined}>
    {mode === 'search' ? <>
      <form className="latex-pdf-find" onSubmit={(event) => {
        event.preventDefault();
        if (query.trim()) setSubmitted({ term: query.trim(), initialQuery });
      }}>
        <input ref={searchInput} aria-label={t('PDF 搜索词', 'PDF search text')} placeholder={t('例如：实验结果', 'Search the compiled document')} value={query}
          onChange={(event) => setQuery(event.target.value)} maxLength={Math.max(initialQuery.length, 180)} />
        <Button type="submit" icon={Search} variant="primary" disabled={!query.trim()}>{t('查找', 'Find')}</Button>
      </form>
      {progress && <p role="status" className="latex-help">{t('正在查找页面 ', 'Scanning pages ') + progress.scanned + ' / ' + progress.total}</p>}
      {found && <div className="latex-pdf-results">
        <p role="status">{t('{count} 页匹配', '{count} matching pages', { count: found.matches.length }, '{count} matching page')}</p>
        {review && !found.matches.length && <p>{t('可改用原句中更短的一段。', 'Try a shorter part of the saved passage.')}</p>}
        {found.matches.map(({ number, count, excerpt }) => <button type="button" className="latex-project-row" key={number}
          onClick={() => { if (activeSignal()) select(number, term); }}>
          <div><strong>{t('第 {page} 页', 'Page {page}', { page: number })}<small>{t('{count} 处', '{count} matches', { count }, '{count} match')}</small></strong><p>{excerpt}</p></div>
        </button>)}
        {(found.emptyPages || found.partialPages || found.skipped) > 0 && <p className="latex-help">
          {t('缺少可选文字或提取不全的页面可能没有结果。', 'Search covers extractable PDF text. Some pages could only be read in part.')}
        </p>}
      </div>}
    </> : <>
      {outline ? <div className="latex-pdf-results">
        {outline.map((entry, index) => {
          const style = { marginInlineStart: Math.min(entry.depth, 6) * 14 + 'px' };
          return entry.href
            ? <a key={index} className="latex-project-row" style={style} href={entry.href} target="_blank" rel="noreferrer">{entry.title}</a>
            : <button type="button" key={index} className="latex-project-row" style={style} onClick={() => void go(entry)}>{entry.title}</button>;
        })}
        {!outline.length && <p className="latex-help">{t('此 PDF 没有书签。', 'This PDF has no bookmarks.')}</p>}
      </div> : data && !error && <Loader>{t('正在读取书签…', 'Reading bookmarks…')}</Loader>}
    </>}
    {!data && !error && <Loader>{t('正在打开 PDF…', 'Opening PDF…')}</Loader>}
    {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
  </Dialog>;
}
