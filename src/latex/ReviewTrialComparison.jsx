import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ChevronLeft, ChevronRight, LocateFixed, Minus, Plus, Scan } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, Loader, Segmented } from '../shared/ui.jsx';
import { openCompiledPdf } from './compiledPdf.js';
import { PreviewPage } from './PreviewPage.jsx';
import { findReviewText } from './reviewTrialLocations.js';
import { clamp, previewCenter, scrollToPreviewCenter } from './viewPreferences.js';

export const trialZoomLevels = [100, 150, 225, 300];

export function useTrialDocument(result) {
  const [loaded, setLoaded] = useState(null);
  const blob = result?.pdf;
  useEffect(() => {
    if (!blob) return;
    const controller = new AbortController();
    const { signal } = controller;
    const pdf = openCompiledPdf(blob, signal);
    pdf.info.then(({ total }) => { if (!signal.aborted) setLoaded({ blob, pdf, total, result }); })
      .catch((error) => { if (!signal.aborted) setLoaded({ blob, error }); });
    return () => { controller.abort(); pdf.close(); };
  }, [blob]);
  return loaded?.blob === blob ? loaded : null;
}

export function useTextPosition(document, location) {
  const [resolved, setResolved] = useState(null);
  const cache = useRef(new WeakMap());
  const phrase = location?.literal;
  const withinPage = location?.withinPage;
  const pdf = document?.pdf;
  useEffect(() => {
    if (!pdf || !phrase) return;
    const controller = new AbortController();
    const { signal } = controller;
    if (!cache.current.has(pdf)) cache.current.set(pdf, new Map());
    const checked = cache.current.get(pdf);
    const key = (withinPage || '') + '\n' + phrase;
    function finish(page) {
      if (signal.aborted) return;
      checked.set(key, page);
      setResolved({ pdf, location, value: page ? { ...location, pages: [{ page, phrase }] } : location });
    }
    if (checked.has(key)) finish(checked.get(key));
    else findReviewText(pdf, phrase, signal, withinPage).then(finish, () => finish(null));
    return () => controller.abort();
  }, [pdf, phrase, withinPage, location]);
  const ready = resolved && resolved.pdf === pdf && resolved.location === location;
  return { position: ready ? resolved.value : location, checking: Boolean(phrase && !ready && !document?.error) };
}

const trialDialogSelector = '.latex-proposal-confirm-content, .latex-prepared-trial .latex-content-fields, .latex-compile-repair-dialog';
const pageOrigin = { x: 0, y: 0 };

function revealTrialArea(element, container) {
  if (!element || !container) return;
  const area = element.getBoundingClientRect();
  const visible = container.getBoundingClientRect();
  if (area.height > visible.height || area.top < visible.top) container.scrollTop += area.top - visible.top;
  else if (area.bottom > visible.bottom) container.scrollTop += area.bottom - visible.bottom;
}

function revealTrialFigure(scroller, container) {
  revealTrialArea(scroller?.closest('.latex-fit-pane'), container);
}

export function revealTrialPdf(scroller) {
  revealTrialArea(scroller, scroller?.closest(trialDialogSelector));
}

export function focusTrialPdf(scroller) {
  revealTrialPdf(scroller);
  scroller?.focus({ preventScroll: true });
}

export function TrialPdf({ data, title, active, zoom, target, request, locate, onPick, toolbar, context, pending, retained, retainView,
  viewportRef, skipSinglePageControls = false }) {
  const { t, formatNumber } = useLanguage();
  const first = target?.pages[0]?.page;
  const revealLeadingWord = target?.revealLeadingWord;
  const revealViewport = target?.revealViewport;
  const alignWideStart = target?.alignWideStart;
  const focusViewport = target?.focusViewport;
  const [requestedPage, setPage] = useState(first || 1);
  const page = data?.total ? clamp(requestedPage, 1, data.total) : requestedPage;
  const [entry, setEntry] = useState(String(first || 1));
  const [width, setWidth] = useState(0);
  const [layout, setLayout] = useState(null);
  const [failed, setFailed] = useState(null);
  const internalViewport = useRef(null);
  const viewport = viewportRef ?? internalViewport;
  const manualView = useRef(null);
  const expectedScroll = useRef(null);
  const locateRequest = useRef(request);
  const focusedRequest = useRef(null);
  const pdf = data?.pdf;
  const hasContext = Boolean(context);

  useLayoutEffect(() => {
    if (page === requestedPage) return;
    setPage(page);
    setEntry(String(page));
    viewport.current?.scrollTo(0, 0);
    if (retainView && manualView.current) manualView.current = { page, center: pageOrigin };
  }, [page, requestedPage, retainView, viewport]);

  useLayoutEffect(() => {
    const explicit = locateRequest.current !== request;
    locateRequest.current = request;
    if (!first || (retainView && manualView.current && !explicit)) return;
    manualView.current = null;
    setPage(first);
    setEntry(String(first));
  }, [first, target, request, retainView]);

  useLayoutEffect(() => {
    if (!active || !hasContext || !pdf || (revealViewport && !retainView)) return;
    const scroller = viewport.current;
    revealTrialFigure(scroller, scroller?.closest(trialDialogSelector));
  }, [active, hasContext, revealViewport, pdf, pending, retained, retainView, title, viewport]);

  const reveal = useCallback((mark) => {
    const scroller = viewport.current;
    if (!scroller?.clientWidth) return;
    if (retainView && manualView.current && locateRequest.current === request) return;
    const container = scroller.closest(trialDialogSelector);
    if (focusViewport) revealTrialPdf(scroller);
    else if (revealViewport) revealTrialFigure(scroller, container);
    const area = scroller.getBoundingClientRect();
    const box = mark.getBoundingClientRect();
    let leadingWord;
    if (revealLeadingWord) {
      // SyncTeX can attach the row to its last paragraph cell. Use the visible text along that baseline for the scroll origin.
      const words = mark.closest('.latex-paper')?.querySelectorAll('.textLayer span:not(.markedContent)') ?? [];
      for (const word of words) {
        if (!word.textContent.trim()) continue;
        const frame = word.getBoundingClientRect();
        if (frame.width && frame.height && frame.top < box.bottom && frame.bottom > box.top &&
            (!leadingWord || frame.left < leadingWord.left)) leadingWord = frame;
      }
    }
    const dialog = container?.getBoundingClientRect();
    const top = Math.max(area.top, dialog?.top ?? area.top);
    const bottom = Math.min(area.bottom, dialog?.bottom ?? area.bottom);
    const center = bottom > top ? (top + bottom) / 2 : area.top + scroller.clientHeight / 2;
    const start = alignWideStart && box.width + 16 > scroller.clientWidth;
    const left = leadingWord ? leadingWord.left - 8 : start ? box.left - 8 : box.left - (scroller.clientWidth - box.width) / 2;
    scroller.scrollTo({
      left: scroller.scrollLeft + left - area.left,
      top: scroller.scrollTop + (box.top + box.bottom) / 2 - center,
    });
    expectedScroll.current = [scroller.scrollLeft, scroller.scrollTop];
    if (focusViewport && focusedRequest.current !== request) {
      focusedRequest.current = request;
      scroller.focus({ preventScroll: true });
    }
  }, [active, request, revealLeadingWord, revealViewport, alignWideStart, focusViewport, retained, retainView, viewport]);

  const restoreView = useCallback((_, rendered) => {
    const position = manualView.current;
    const scroller = viewport.current;
    if (!rendered || position?.page !== page || locateRequest.current !== request || !scroller?.clientWidth) return;
    if (hasContext) revealTrialFigure(scroller, scroller.closest(trialDialogSelector));
    scrollToPreviewCenter(scroller, position.center);
    expectedScroll.current = [scroller.scrollLeft, scroller.scrollTop];
  }, [page, request, hasContext, retained, viewport]);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, [viewport]);

  useEffect(() => {
    if (!data?.pdf) return;
    let active = true;
    data.pdf.page(page).then((next) => {
      const { width, height } = next.getViewport({ scale: 1 });
      if (active) setLayout({ data, page, width, height });
    }).catch((error) => { if (active) setFailed({ data, page, error }); });
    return () => { active = false; };
  }, [data, page]);

  function go(next) {
    next = clamp(Math.trunc(next) || page, 1, data.total);
    if (next !== page) {
      viewport.current.scrollTo(0, 0);
      if (retainView) {
        manualView.current = { page: next, center: pageOrigin };
        expectedScroll.current = [0, 0];
      }
    }
    setEntry(String(next));
    setPage(next);
  }

  function rememberView(event) {
    const scroller = event.currentTarget;
    if (!scroller.querySelector('.latex-paper[data-page="' + page + '"][data-rendered=true]')) return;
    const expected = expectedScroll.current;
    if (expected?.[0] === scroller.scrollLeft && expected[1] === scroller.scrollTop) return;
    expectedScroll.current = null;
    manualView.current = { page, center: previewCenter(scroller, manualView.current?.center ?? pageOrigin) };
  }

  const view = layout?.data === data && layout?.page === page ? layout : null;
  const scale = view && width * zoom / 100 / view.width;
  const error = data?.error || (failed?.data === data && failed?.page === page ? failed.error : null);
  const at = target?.pages.find((entry) => entry.page === page);
  const match = useMemo(() => at?.phrase ? { number: at.page, term: at.phrase, review: true } : null, [at]);
  return <figure className="latex-fit-pane" data-active={active} data-context={hasContext} data-retained={retained || undefined} aria-label={title}>
    <figcaption>{title}</figcaption>
    {toolbar}
    {context}
    {data?.pdf && (!skipSinglePageControls || data.total > 1) && <form className="latex-review-pages" onSubmit={(event) => { event.preventDefault(); go(Number(entry)); }}>
      <IconButton type="button" icon={ChevronLeft} label={t('{title}上一页', '{title} previous page', { title })}
        disabled={page <= 1} onClick={() => go(page - 1)} />
      <input value={entry} inputMode="numeric" aria-label={t('{title}页码', '{title} page number', { title })}
        onChange={(event) => setEntry(event.target.value)} onBlur={() => go(Number(entry))} />
      <span>{t('共 {total} 页', 'of {total}', { total: formatNumber(data.total) })}</span>
      <IconButton type="button" icon={ChevronRight} label={t('{title}下一页', '{title} next page', { title })}
        disabled={page >= data.total} onClick={() => go(page + 1)} />
    </form>}
    <div className="latex-fit-scroll" ref={viewport} role="region" aria-label={title} tabIndex={0}
      onScroll={retainView ? rememberView : undefined}>
      {error ? <p role="alert" className="error-text"><FailureMessage failure={error} /></p>
        : data?.pdf && view && scale ? <PreviewPage key={page} data={data} number={page} active
          geometry={{ scale, width: view.width * scale, height: view.height * scale }} onFollow={go}
          fresh={Boolean(onPick)} locate={locate} onPick={onPick}
          sourceMarks={at?.marks} sourceSlices={at?.slices} onSourceMark={reveal} textHit={match} onHighlight={reveal}
          onViewport={retainView ? restoreView : undefined} />
        : <Loader>{t('正在打开 PDF…', 'Opening PDF…')}</Loader>}
    </div>
  </figure>;
}

function ChangePosition({ title, placement }) {
  const { t, locale, formatNumber } = useLanguage();
  const { position: location, checking } = placement;
  const pages = location?.pages.map(({ page }) => formatNumber(page)) || [];
  return <span><strong>{title}</strong>{pages.length === 1 ? t('第 {page} 页', 'Page {page}', { page: pages[0] })
    : pages.length > 1 ? t('第 {pages} 页', 'Pages {pages}', {
      pages: new Intl.ListFormat(locale, { type: 'unit', style: 'short' }).format(pages),
    }) : checking ? t('正在定位 PDF 文字…', 'Locating PDF text…') : t('无可定位的 PDF 区域', 'No mapped PDF location')}</span>;
}

function ReviewChangeNavigation({ locations, selected, selectChange, selectRef, labels, before, after, hasCurrent, currentAt, trialAt, showPositions }) {
  const { t } = useLanguage();
  if (!selected) return null;
  const index = locations.indexOf(selected);
  const multiple = locations.length > 1;
  function sourceLabel({ row, current, trial }) {
    const line = current?.first ?? trial?.first;
    return row.path ? row.path + (line ? ':' + line : '') : labels[row.key];
  }
  return <>
    <div className="latex-review-change-nav" data-multiple={multiple}>
      {multiple && <IconButton icon={ChevronLeft} label={t('上一处改动', 'Previous change')} disabled={index <= 0}
        onClick={() => selectChange(locations[index - 1].row.id)} />}
      <select ref={selectRef} aria-label={t('选择要对照的改动', 'Select change to compare')} value={selected.row.id}
        onChange={(event) => selectChange(event.target.value)}>
        {locations.map((location, item) => <option key={location.row.id} value={location.row.id}>
          {item + 1} / {locations.length} · {sourceLabel(location)}
        </option>)}
      </select>
      {multiple && <IconButton icon={ChevronRight} label={t('下一处改动', 'Next change')} disabled={index >= locations.length - 1}
        onClick={() => selectChange(locations[index + 1].row.id)} />}
    </div>
    {showPositions && <div className="latex-review-change-positions" aria-live="polite">
      {selected.row.path && <code className="latex-review-change-path">{sourceLabel(selected)}</code>}
      {hasCurrent && <ChangePosition title={before} placement={currentAt} />}
      <ChangePosition title={after} placement={trialAt} />
    </div>}
  </>;
}

export function TrialZoom({ level, setLevel, comparison, children, levels = trialZoomLevels }) {
  const { t } = useLanguage();
  return <div className="latex-fit-zoom" role="group" aria-label={comparison ? t('对照缩放', 'Comparison zoom') : t('试编译 PDF 缩放', 'Trial PDF zoom')}>
    <IconButton icon={Minus} label={comparison ? t('缩小对照', 'Zoom comparison out') : t('缩小 PDF', 'Zoom trial out')}
      disabled={!level} onClick={() => setLevel(level - 1)} />
    <output>{levels[level]}%</output>
    <IconButton icon={Plus} label={comparison ? t('放大对照', 'Zoom comparison in') : t('放大 PDF', 'Zoom trial in')}
      disabled={level === levels.length - 1} onClick={() => setLevel(level + 1)} />
    <IconButton icon={Scan} label={t('适合宽度', 'Fit width')} disabled={!level} onClick={() => setLevel(0)} />
    {children}
  </div>;
}

export function ReviewTrialComparison({ current, baselineLabel, candidate, download, navigation, inspect, inspectFocus }) {
  const { t } = useLanguage();
  const { selected, selectChange } = navigation;
  const request = inspect || navigation.request;
  const [preview, setPreview] = useState({ side: 'candidate', inspect: null });
  const side = inspect && preview.inspect !== inspect ? inspect.side : preview.side;
  const [changeZoom, setChangeZoom] = useState(null);
  const [sourceZoom, setSourceZoom] = useState(null);
  function setLevel(level) {
    if (inspect) setSourceZoom({ target: inspect, level });
    else setChangeZoom(level);
  }
  const currentDocument = useTrialDocument(current);
  const trialDocument = useTrialDocument(candidate);
  const currentChange = inspect ? null : selected?.current;
  const trialChange = inspect ? null : selected?.trial;
  const currentAt = useTextPosition(currentDocument, inspect?.side === 'current' ? inspect.position : currentChange);
  const trialAt = useTextPosition(trialDocument, inspect?.side === 'candidate' ? inspect.position : trialChange);
  const mapped = currentAt.position?.pages.length || trialAt.position?.pages.length;
  const changeLevel = changeZoom ?? (navigation.focusPrintedChange && mapped ? 2 : 0);
  const level = !inspect ? changeLevel : sourceZoom?.target === inspect ? sourceZoom.level : Math.max(changeLevel, 2);
  const before = baselineLabel ?? t('当前稿', 'Current draft');
  const after = t('试编译稿', 'Trial draft');
  return <section className="latex-review-comparison" aria-label={t('采纳前 PDF 对照', 'PDF comparison before applying')}>
    <ReviewChangeNavigation {...navigation} before={before} after={after} hasCurrent={Boolean(current)} currentAt={currentAt}
      trialAt={trialAt} showPositions={!inspect} />
    {inspect && <div className="latex-review-inspect">
      <div ref={inspectFocus} tabIndex={-1} className="latex-review-change-positions">
        <code>{inspect.issue.path}:{inspect.issue.line}</code>
        <ChangePosition title={inspect.side === 'current' ? before : after}
          placement={inspect.side === 'current' ? currentAt : trialAt} />
      </div>
      <Button onClick={() => selectChange(selected?.row.id, true)}>{t('返回改动对照', 'Back to change comparison')}</Button>
    </div>}
    <div className="latex-fit-tools latex-review-comparison-tools">
      <div className="latex-review-drafts">
        {current && <div className="latex-fit-sides"><Segmented label={t('选择预览稿件', 'Choose draft to preview')}
          items={[{ id: 'current', label: before }, { id: 'candidate', label: after }]} value={side} onChange={(next) => setPreview({ side: next, inspect })} /></div>}
        <IconButton icon={ArrowDownToLine} label={t('下载试编译 PDF', 'Download trial PDF')} onClick={download} />
      </div>
      <TrialZoom level={level} setLevel={setLevel} comparison>
        <IconButton icon={LocateFixed} label={inspect ? t('放大这一行', 'Zoom to source line') : t('放大当前改动', 'Zoom to selected change')}
          disabled={!mapped}
          onClick={() => { setLevel(trialZoomLevels.length - 1); if (!inspect) selectChange(selected.row.id); }} />
      </TrialZoom>
    </div>
    <div className="latex-fit-panes" data-single={!current}>
      {current && <TrialPdf data={currentDocument} title={before} active={side === 'current'} zoom={trialZoomLevels[level]}
        target={currentAt.position} request={request} />}
      <TrialPdf data={trialDocument} title={after} active={side === 'candidate'} zoom={trialZoomLevels[level]}
        target={trialAt.position} request={request} />
    </div>
  </section>;
}
