import { FailureMessage } from '../shared/FailureMessage.jsx';
import { memo, useCallback, useEffect, useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDownToLine, ArrowLeft, BookMarked, ChevronLeft, ChevronRight, Ellipsis, FileCode2, FileText, Info, ListTree, LocateFixed, MessageSquareText, PencilLine, Redo2, ScanText, Search, Settings2, Type, Undo2, X } from 'lucide-react';
import { webLocale } from '../app/web-locales.js';
import { useActionTooltip } from '../shared/ActionTooltip.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, Loader, useFocusRequest } from '../shared/ui.jsx';
import { AskEvidenceButton, evidenceContextKey, evidenceContextPosition, evidenceShortcut, useEvidenceContextMenu } from '../evidence/EvidenceEntry.jsx';
import { linkedCitationSelection, pdfContextSelection, readPdfSelection } from '../pdf/PdfEvidenceSelection.jsx';
import { destinationPage } from '../pdf/engine.js';
import { readPdfPaperPoint, restorePdfPaperPosition } from '../pdf/page-position.js';
import { intersectArea } from '../pdf/viewport.js';
import { LayoutReviewBar } from './LayoutReview.jsx';
import { PdfSelectionTools } from './PdfSelectionTools.jsx';
import { PdfPeekDialog } from './PdfPeekDialog.jsx';
import { PdfNavigation } from './PdfNavigation.jsx';
import { SourceExcerpt } from './SourceExcerpt.jsx';
import { pdfSpot, PreviewPage } from './PreviewPage.jsx';
import { PreviewZoomControls } from './PreviewZoomControls.jsx';
import previewStatusCopy from './preview-status-copy.json' with { type: 'json' };
import { recordPdfPaint } from './compiledOutput.js';
import { openCompiledPdf } from './compiledPdf.js';
import { readPdfReadingView, rememberPdfReadingView } from './library.js';
import { printedSection } from './sectionNavigation.js';
import { printedIndexLocations } from './indexNavigation.js';
import { bindPreviewPan } from './previewPan.js';
import { previewScale, previewZoomPercent, stepPreviewZoom, wheelPreviewZoom } from './previewZoom.js';
import { latexShortcutHint, latexShortcutKeys, latexShortcutLabel, latexShortcutPlatform, latexShortcuts, runLatexShortcut } from './shortcuts.js';
import { pdfLineLocation, sourceCandidates, syncTeXViewportBox } from './synctex.js';
import { clamp } from './viewPreferences.js';

const PreviewPageSlot = memo(function PreviewPageSlot(props) {
  return <div className="latex-page-slot" style={{ insetBlockStart: props.geometry.top }}>
    <PreviewPage {...props} />
  </div>;
});

const gap = 16;
const noSizes = new Map();
const previewFrameLifetime = 750;
const previewFrameEdge = 1024;
const wheelZoomSettleMs = 150;
const readingSaveDelay = 180;
const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', ' ']);
const pdfShortcuts = latexShortcuts.filter(({ scope, native }) => scope === 'pdf' && !native);

function indexReadingScale(region, { width, height }) {
  const lineWidth = Math.max(1, region.right - region.left);
  const lineHeight = Math.max(1, region.bottom - region.top);
  const readable = clamp(14 / lineHeight, 1.33, 2.25);
  return Math.min(readable, Math.max(1, width - 36) / lineWidth, Math.max(1, height - 36) / lineHeight);
}

function pageLayout(data, sizes, metrics, zoom) {
  const pages = [];
  let total = 0;
  let widest = 0;
  if (metrics.width > 0 && data) {
    for (let number = 1; number <= data.total; number++) {
      const basis = sizes.get(number) || data.first;
      const scale = previewScale(zoom, basis, metrics);
      const page = { number, top: total, basis, scale, width: basis.width * scale, height: basis.height * scale };
      pages.push(page);
      widest = Math.max(widest, page.width);
      total += page.height + gap;
    }
  }
  return { pages, total: Math.max(0, total - gap), widest: Math.ceil(widest) };
}

function pageAt(pages, top) {
  let low = 0;
  let high = pages.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (pages[mid].top > top) high = mid - 1;
    else low = mid;
  }
  return pages[low];
}

function visibleArea(scroller) {
  const { left, top } = scroller.getBoundingClientRect();
  const { clientWidth: width, clientHeight: height } = scroller;
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function inlineViewport(scroller, direction) {
  const width = scroller.clientWidth;
  return { width, overflow: width ? Math.max(0, scroller.scrollWidth - width) : 0, direction };
}

function sameInlineViewport(previous, next) {
  return previous.width === next.width && previous.overflow === next.overflow && previous.direction === next.direction;
}

function inlineOffset(scroller, { direction, overflow }) {
  return clamp((direction === 'rtl' ? -1 : 1) * scroller.scrollLeft / overflow, 0, 1);
}

function restoreInlineOffset(scroller, { direction, overflow }, offset) {
  scroller.scrollLeft = (direction === 'rtl' ? -1 : 1) * offset * overflow;
}

function capturePreviewFrame(scroller, host) {
  const raster = scroller?.querySelector('.latex-paper[data-active=true][data-rendered=true] .latex-page-raster[data-visible=true] > canvas');
  if (!raster?.width || !raster.height || !host) return null;
  const origin = scroller.getBoundingClientRect();
  const bounds = raster.getBoundingClientRect();
  const crop = intersectArea({
    x: origin.left + scroller.clientLeft, y: origin.top + scroller.clientTop,
    width: scroller.clientWidth, height: scroller.clientHeight,
  }, bounds);
  if (!crop) return null;
  const frame = raster.ownerDocument.createElement('canvas');
  const scale = Math.min(1, previewFrameEdge / Math.max(crop.width, crop.height));
  frame.width = Math.max(1, Math.floor(crop.width * scale));
  frame.height = Math.max(1, Math.floor(crop.height * scale));
  const sx = raster.width / bounds.width, sy = raster.height / bounds.height;
  try {
    frame.getContext('2d').drawImage(raster, (crop.x - bounds.left) * sx, (crop.y - bounds.top) * sy,
      crop.width * sx, crop.height * sy, 0, 0, frame.width, frame.height);
  } catch {
    frame.width = frame.height = 0;
    return null;
  }
  const position = host.getBoundingClientRect();
  frame.style.left = crop.x - position.left + 'px';
  frame.style.top = crop.y - position.top + 'px';
  frame.style.width = crop.width + 'px';
  frame.style.height = crop.height + 'px';
  host.append(frame);
  return frame;
}

function overlaps(first, second) {
  return first.left < second.right && first.right > second.left && first.top < second.bottom && first.bottom > second.top;
}

function nearestBox(items, measure, area) {
  const centerX = area.left + area.width / 2, centerY = area.top + area.height / 2;
  let nearest, bestDistance = Infinity, seen = false;
  for (const item of items) {
    const box = measure(item);
    if (!box) continue;
    const visible = overlaps(box, area);
    const dx = Math.max(box.left - centerX, centerX - box.right, 0);
    const dy = Math.max(box.top - centerY, centerY - box.bottom, 0);
    const distance = dx * dx + dy * dy;
    if (seen && !visible || seen === visible && distance >= bestDistance) continue;
    nearest = item;
    bestDistance = distance;
    seen = visible;
  }
  return nearest;
}

function cursorTextBounds(marker, target, area) {
  if (marker.dataset.fromCursor !== 'true' || target.width <= area.width - 36) return target;
  const words = marker.closest('.latex-paper').querySelectorAll('.textLayer span:not(.markedContent)');
  const candidates = [];
  for (const word of words) {
    if (!word.textContent.trim()) continue;
    const bounds = word.getBoundingClientRect();
    if (overlaps(bounds, target)) candidates.push(bounds);
  }
  const text = nearestBox(candidates, (bounds) => bounds, area) || target;
  return text.width <= area.width - 36 ? text : { left: text.left, right: text.left + 1, width: 1 };
}

function SourceRecoveryNotice({ recovery, onOpen, onDismiss, restoreFocus }) {
  const { t } = useLanguage();
  const [action, focusAction] = useFocusRequest();
  const details = useId();
  const { source } = recovery;
  const group = useRef(null);
  const leaving = useRef(false);
  useEffect(() => focusAction(), [recovery, focusAction]);
  useLayoutEffect(() => {
    const notice = group.current;
    return () => {
      if (!leaving.current && notice.contains(document.activeElement)) restoreFocus();
    };
  }, [restoreFocus]);
  function dismiss() {
    leaving.current = true;
    onDismiss();
    restoreFocus();
  }
  return <div ref={group} className="latex-source-recovery" role="group" aria-label={t('PDF 源码位置', 'PDF source location')}
    onKeyDown={(event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      dismiss();
    }}>
    <div id={details}>
      {source ? t('请在源码中修改这处内容。', 'Edit this content in the source.')
        : t('这里找不到可定位的源码。可试试正文或表格文字。', 'No source location here. Try the document text or a table cell.')}
      {source && <code><bdi>{source.path}:{source.line}</bdi></code>}
    </div>
    <IconButton ref={source ? undefined : action} icon={X} aria-describedby={source ? undefined : details}
      label={t('关闭源码提示', 'Dismiss source guidance')} onClick={dismiss} />
    {source && <SourceExcerpt value={recovery.build.project.files[source.path]} line={source.line}
      label={t('附近源码预览', 'Nearby source preview')} />}
    {source && <Button ref={action} icon={FileCode2} aria-describedby={details} onClick={() => { leaving.current = onOpen(); }}>
      {t('打开附近源码', 'Open nearby source')}
    </Button>}
  </div>;
}

const firstEditKey = 'fellowera.latex.pdf-edit-hint.v1';
const undoHintKey = 'strata.latex.shared-undo-hint.v1';

function undoHintDismissed() {
  try { return localStorage.getItem(undoHintKey) === 'dismissed'; }
  catch { return false; }
}

export function LastPdfStamp({ completedAt }) {
  const { locale } = useLanguage();
  const [previousPdfLabel] = previewStatusCopy[webLocale(locale).id] ?? previewStatusCopy.en;
  const previousTime = useMemo(() => {
    if (!Number.isFinite(completedAt)) return null;
    const date = new Date(completedAt);
    return { iso: date.toISOString(), text: new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(date) };
  }, [completedAt, locale]);
  return <><strong>{previousPdfLabel}</strong>
    {previousTime && <span> · <time dateTime={previousTime.iso}>{previousTime.text}</time></span>}
  </>;
}

export function Preview({ desktopToolbar, phone, paneVisible, result, readingProject, busy, stage, fresh, checkPrintedText, refreshText, dismissRefresh, previousPdf, restoredMatches, onViewDiagnostics, mapping, onMode, onPick, onDrop, onFormat, onSelectionAction, onIndex, onEvidence, onPaste, downloadLabel, onDownload, onCompile, onCompilerSettings, highlight, followLocator, previewPosition, definitionDestination, sectionTarget, onSectionPrint, indexTarget, onIndexPrint, focusRequest, inline, onInlineApply, onInlineDismiss, onInlineTable, onInlinePaste, onInlineLayout, onInlineFormula, onInlineSection, onLayoutChecks, inspection, fitPlan, onLayoutAction, onLayoutPage, history, sourceRecovery, onOpenSource, onDismissSource, pdfPeek, onDismissPeek, onExpandPeek, onSelectPeek, evidenceBoundary, publicationAction, publicationFind, onPublicationFind, pageEvidence, navigation, setNavigation, animatingRails = false }) {
  const { t, locale, direction } = useLanguage();
  const [, pendingChanges, sharedUndo, partialLabel] = previewStatusCopy[webLocale(locale).id] ?? previewStatusCopy.en;
  const restored = result?.restored;
  const completedAt = previousPdf?.completedAt ?? (restored ? result.completedAt : null);
  const actionTooltip = useActionTooltip();
  const moreMenu = useRef(null);
  const moreLauncher = useRef(null);
  const moreSelection = useRef(null);
  const [stageRef, focusStage] = useFocusRequest();
  const [evidenceButton, focusEvidenceButton] = useFocusRequest();
  const [contextSelection] = useState(pdfContextSelection);
  const { open: openEvidenceMenu, close: closeEvidenceMenu, view: evidenceMenu } = useEvidenceContextMenu();
  useEffect(closeEvidenceMenu, [result, fresh, inline, closeEvidenceMenu]);
  const [findButton, focusFind] = useFocusRequest();
  const [layoutChecksButton, focusLayoutChecks] = useFocusRequest();
  const [layoutReviewButton, focusLayoutReview] = useFocusRequest();
  const [layoutFitButton, focusLayoutFit] = useFocusRequest();
  const [hideUndoHint, setHideUndoHint] = useState(undoHintDismissed);
  const [editHint, setEditHint] = useState(() => {
    try { return !localStorage.getItem(firstEditKey); }
    catch { return true; }
  });
  const [hideMarks, setHideMarks] = useState(false);
  const [bookmarkButton, focusBookmarks] = useFocusRequest();
  const anchorRef = useRef({ number: 1, fraction: 0 });
  const positionedScroll = useRef(null);
  const positionedLayout = useRef(null);
  const inlineReading = useRef({ width: 0, overflow: 0, left: 0, offset: 0, zoom: null });
  const restoreInlineScroll = useRef(null);
  const previewWasHidden = useRef(false);
  const lastViewedPage = useRef(1);
  const lastHighlight = useRef(null);
  const lastDefinitionDestination = useRef(null);
  const viewports = useRef(new WeakMap());
  const pressedSelection = useRef(null);
  const registerViewport = useCallback((paper, viewport) => {
    if (viewport) viewports.current.set(paper, viewport);
    else viewports.current.delete(paper);
  }, []);
  const [openedPdf, setOpenedPdf] = useState(null);
  const data = result?.pdf && openedPdf && openedPdf.main === result.project.main &&
    (!(openedPdf.restored || openedPdf.partial) || openedPdf.blob === result.pdf) &&
    (!previousPdf || openedPdf.blob === previousPdf.pdf) ? openedPdf : null;
  const [paintedDownload, setPaintedDownload] = useState(null);
  const [pendingDownloadPdf, setPendingDownloadPdf] = useState(null);
  const evidencePaint = useRef(null);
  const frameHost = useRef(null);
  const previousFrame = useRef(null);
  const releaseFrame = useCallback(() => {
    const entry = previousFrame.current;
    if (!entry) return;
    previousFrame.current = null;
    clearTimeout(entry.timer);
    entry.canvas.remove();
    entry.canvas.width = entry.canvas.height = 0;
  }, []);
  const releaseFrameFor = useCallback((pdf) => {
    if (previousFrame.current?.pdf === pdf) releaseFrame();
  }, [releaseFrame]);
  const paintFailed = useCallback((pdf) => {
    recordPdfPaint(pdf, false);
    releaseFrameFor(pdf);
  }, [releaseFrameFor]);
  const showDownload = useCallback((number, file) => {
    if (file) {
      recordPdfPaint(file.pdf, true);
      releaseFrameFor(file.pdf);
      setPendingDownloadPdf((current) => current === file.pdf ? null : current);
    }
    setPaintedDownload((current) => file ? { number, file } : current?.number === number ? null : current);
  }, [releaseFrameFor]);
  const [sizes, setSizes] = useState(null);
  const [metrics, setMetrics] = useState({ width: 0, height: 0 });
  const [dividerMetrics, setDividerMetrics] = useState(null);
  const [scrollPosition, setScrollPosition] = useState({ contentTop: 0, atEnd: false });
  const [pageField, setPageField] = useState('1');
  const [requestedPage, setRequestedPage] = useState(null);
  const [zoom, setZoom] = useState({ kind: 'width', factor: 1 });
  // Restore the page and vertical reading anchor on a phone, but do not
  // reopen a desktop zoom in the middle of a line. Manual zoom still works.
  useLayoutEffect(() => {
    if (phone) setZoom(current => current.kind === 'width' ? current : { kind: 'width', factor: 1 });
  }, [phone]);
  const [savedReading] = useState(() => readPdfReadingView(readingProject));
  const openingReading = useRef(savedReading);
  const openingInlineOffset = useRef(null);
  const pendingReading = useRef(null);
  const readingSaveTimer = useRef(null);
  const flushReading = useCallback(() => {
    clearTimeout(readingSaveTimer.current);
    readingSaveTimer.current = null;
    const view = pendingReading.current;
    pendingReading.current = null;
    if (view) rememberPdfReadingView(readingProject, view);
  }, [readingProject]);
  useEffect(() => {
    window.addEventListener('pagehide', flushReading);
    return () => {
      window.removeEventListener('pagehide', flushReading);
      flushReading();
    };
  }, [flushReading]);

  const [indexZoom, setIndexZoom] = useState(null);
  const wheelZoom = useRef(null);
  const wheelPosition = useRef(null);
  const wheelFocus = useRef(null);
  const [wheelPaint, setWheelPaint] = useState(null);
  const cancelWheelZoom = useCallback(() => {
    if (wheelZoom.current) {
      cancelAnimationFrame(wheelZoom.current.frame);
      clearTimeout(wheelZoom.current.timer);
    }
    wheelZoom.current = wheelPosition.current = null;
  }, []);
  const finishWheelZoom = useCallback(() => {
    cancelWheelZoom();
    setWheelPaint(null);
  }, [cancelWheelZoom]);
  useLayoutEffect(() => {
    wheelFocus.current = null;
    finishWheelZoom();
    return cancelWheelZoom;
  }, [result?.pdf, finishWheelZoom, cancelWheelZoom]);
  const inspectionZoom = useRef(null);
  const [textHit, setTextHit] = useState(null);
  const [failure, setFailure] = useState(null);
  const error = failure?.blob === result?.pdf ? failure?.message : '';
  const liveData = data && data.blob === result?.pdf && !data.signal.aborted ? data : null;
  const reviewSearch = publicationFind || null;
  const reviewStale = reviewSearch && reviewSearch.build !== result;
  const [drag, setDrag] = useState(false);
  const canMap = fresh && Boolean(liveData);
  const textActions = Boolean(liveData && (fresh || checkPrintedText) && result?.map?.pages.size);
  const marker = canMap && sourceRecovery?.source ? sourceRecovery.marker : highlight;
  const visibleHighlight = liveData && (canMap || marker?.pdf === data.blob) ? marker : null;
  const layoutIssues = canMap ? result.layoutIssues : null;
  const tallBlock = layoutIssues?.some(({ type }) => type === 'height');
  const activeIssue = canMap ? inspection?.issue : null;
  const indexVisit = canMap && !activeIssue ? visibleHighlight?.indexVisit : null;
  const firstIndexRegion = indexVisit ? visibleHighlight.ink?.[0] : null;
  const indexBasis = (indexVisit && sizes?.data === data && sizes.map.get(visibleHighlight.page)) || data?.first;
  const indexPageFit = indexBasis ? clamp(metrics.width / indexBasis.width, 0.1, 3) : 0;
  const entryScale = firstIndexRegion && metrics.width && metrics.height
    ? Math.max(indexPageFit, indexReadingScale(firstIndexRegion, metrics)) : null;
  const entryZoom = useMemo(() => entryScale ? { kind: 'entry', factor: entryScale } : null, [entryScale]);
  const chosenIndexZoom = indexVisit && indexZoom?.visit === indexVisit ? indexZoom.value : null;
  const compactIndex = entryScale > indexPageFit + 0.01 && metrics.width < 460 && zoom.kind === 'width' && zoom.factor === 1;
  const viewZoom = chosenIndexZoom ? (chosenIndexZoom.kind === 'entry' ? entryZoom || zoom : chosenIndexZoom)
    : compactIndex ? entryZoom : zoom;
  const fitsPane = viewZoom.kind === 'width' || viewZoom.kind === 'page';
  const liveFit = fitsPane && dividerMetrics !== null;
  const displayMetrics = liveFit ? dividerMetrics : metrics;
  const wheelPreview = wheelPaint?.data === data ? wheelPaint : null;
  const paintZoom = wheelPreview?.zoom ?? viewZoom;
  const paintMetrics = wheelPreview?.metrics ?? metrics;
  const paintAtDisplayScale = paintZoom === viewZoom && paintMetrics === displayMetrics;
  const layout = useMemo(() => pageLayout(data, sizes?.data === data ? sizes.map : noSizes, displayMetrics, viewZoom),
    [data, sizes, displayMetrics, viewZoom]);
  const wheelAnchor = wheelPosition.current?.zoom === viewZoom ? wheelPosition.current : null;
  const wheelPage = layout.pages[wheelAnchor?.number - 1];
  const wheelReadingTop = wheelPage ? Math.max(0, wheelPage.top + wheelPage.height * wheelAnchor.y - wheelAnchor.viewY) : null;
  const anchor = anchorRef.current;
  const needsReposition = positionedLayout.current !== layout;
  const anchoredPage = layout.pages[Math.min(layout.pages.length, anchor.number) - 1];
  const { contentTop, atEnd } = scrollPosition;
  // Until layout restores scroll, use the reading position in the new page sizes.
  const readingTop = wheelReadingTop ?? (needsReposition && anchoredPage ? anchoredPage.top + anchoredPage.height * anchor.fraction : contentTop);
  const scrollPage = !needsReposition && atEnd ? data?.total : pageAt(layout.pages, readingTop + Math.min(65, metrics.height / 6))?.number;
  const page = requestedPage === null ? scrollPage || 1 : Math.min(requestedPage, layout.pages.length || 1);
  const activeDownload = data && paintedDownload?.number === page ? paintedDownload.file : null;
  const evidencePainted = Boolean(liveData && activeDownload?.pdf === liveData.blob);
  // Keep evidence mounted when an already painted page repaints at a new scale.
  const sameEvidencePage = evidencePaint.current?.data === data && evidencePaint.current?.page === page;
  useLayoutEffect(() => {
    if (evidencePainted) evidencePaint.current = { data, page };
  }, [data, page, evidencePainted]);
  const awaitingPaint = pendingDownloadPdf && pendingDownloadPdf === data?.blob;
  const shownDownload = awaitingPaint && activeDownload?.pdf !== pendingDownloadPdf ? null : activeDownload;
  // Export compiled bytes while opening the preview or rendering another page.
  const downloadCompiled = result?.pdf && !result.sample && !awaitingPaint &&
    (!data || data.blob === result.pdf);
  const downloadReady = !result?.partial && Boolean(shownDownload || downloadCompiled);
  const previousDownload = shownDownload && shownDownload.pdf !== result?.pdf;
  const previewDownloadLabel = previousDownload
    ? t('下载之前的 PDF', 'Download previous PDF') : downloadLabel;
  const layoutMarks = useMemo(() => {
    const pages = new Map();
    for (const issue of activeIssue ? [activeIssue] : hideMarks ? [] : layoutIssues ?? []) {
      if (!activeIssue && issue.type === 'split') continue;
      for (const mark of issue.marks) {
        if (!pages.has(mark.page)) pages.set(mark.page, []);
        pages.get(mark.page).push({ ...mark, selected: issue === activeIssue, type: issue.type });
      }
    }
    return pages;
  }, [activeIssue, hideMarks, layoutIssues]);
  useEffect(() => {
    if (!canMap || !sectionTarget) return;
    const controller = new AbortController();
    const emit = (location) => {
      if (!controller.signal.aborted) onSectionPrint({ build: result, target: sectionTarget, location });
    };
    printedSection(result, sectionTarget, data.pdf, controller.signal).then(emit, () => emit(null));
    return () => controller.abort();
  }, [data, result, canMap, sectionTarget, onSectionPrint]);
  useEffect(() => {
    if (!canMap || !indexTarget) return;
    const controller = new AbortController();
    const emit = (locations) => {
      if (!controller.signal.aborted) onIndexPrint({ build: result, target: indexTarget, locations });
    };
    printedIndexLocations(result, indexTarget, data.pdf, controller.signal).then(emit, () => emit([]));
    return () => controller.abort();
  }, [data, result, canMap, indexTarget, onIndexPrint]);
  useEffect(() => { if (focusRequest) focusStage(); }, [focusRequest, focusStage]);
  const edit = mapping === 'edit';
  const locate = mapping === 'source';
  const citationPick = mapping === 'evidence' && canMap && !inline;

  // Reading bookkeeping can use the measured viewport without forcing layout at each page change.
  const readingVisible = paneVisible && metrics.width > 0 && metrics.height > 0;
  useLayoutEffect(() => {
    if (readingVisible && !previewWasHidden.current) lastViewedPage.current = page;
  }, [page, readingVisible, metrics]);
  useEffect(() => setPageField(String(page)), [page]);
  const resizeActivity = useRef({ divider: false, rail: false });
  const pendingResizeMetrics = useRef(null);
  const settleResize = useRef(null);
  const updateMetrics = useCallback((next) => {
    setMetrics(current => current.width === next.width && current.height === next.height ? current : next);
  }, []);
  const setResizeActivity = useCallback((kind, active) => {
    const activity = resizeActivity.current;
    if (activity[kind] === active) return;
    activity[kind] = active;
    clearTimeout(settleResize.current);
    settleResize.current = null;
    if (activity.divider || activity.rail) return;
    settleResize.current = setTimeout(() => {
      settleResize.current = null;
      const next = pendingResizeMetrics.current;
      pendingResizeMetrics.current = null;
      if (next) updateMetrics(next);
      setDividerMetrics(null);
    }, 150);
  }, [updateMetrics]);
  useLayoutEffect(() => setResizeActivity('rail', animatingRails), [animatingRails, setResizeActivity]);
  useLayoutEffect(() => () => {
    clearTimeout(settleResize.current);
    settleResize.current = null;
  }, []);
  const observeMetrics = useEffectEvent(({ width, height }) => {
    if (width <= 25 || height <= 25) {
      previewWasHidden.current = true;
      inlineReading.current.width = 0;
      pendingResizeMetrics.current = null;
      return;
    }
    const { divider, rail } = resizeActivity.current;
    const next = { width, height };
    if (previewWasHidden.current) {
      previewWasHidden.current = false;
      setMetrics(next);
      return;
    }
    if (divider || rail || settleResize.current !== null) {
      pendingResizeMetrics.current = next;
      // Track the displayed fit during a gesture, leaving PDF.js at its settled scale.
      if (fitsPane && liveData && metrics.width && (divider || dividerMetrics)) {
        setDividerMetrics(current => current?.width === width && current.height === height ? current : next);
      }
    } else updateMetrics(next);
  });
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => observeMetrics(entry.contentRect));
    observer.observe(stageRef.current);
    return () => observer.disconnect();
  }, []);
  useImperativeHandle(followLocator, () => (records, locate = pdfLineLocation) => {
    if (!records?.length) return null;
    const scroller = stageRef.current;
    const visible = Boolean(scroller?.clientHeight);
    const reference = visible ? page : lastViewedPage.current;
    const closest = records.reduce((best, box) => Math.abs(box.page - reference) < Math.abs(best.page - reference) ? box : best);
    const onPage = records.filter((box) => box.page === closest.page);
    if (!visible) return locate(onPage);
    const sheet = scroller.querySelector('.latex-paper[data-page="' + closest.page + '"]');
    const viewport = sheet && viewports.current.get(sheet);
    if (!viewport) return locate(onPage);
    const paper = sheet.getBoundingClientRect();
    const area = visibleArea(scroller);
    return locate(onPage, (boxes) => nearestBox(boxes, (box) => {
      const bounds = syncTeXViewportBox(viewport, box);
      if (!bounds) return null;
      const left = paper.left + bounds.left, top = paper.top + bounds.top;
      return { left, top, right: left + bounds.width, bottom: top + bounds.height };
    }, area));
  }, [page]);
  useImperativeHandle(previewPosition, () => ({
    setDividerDragging(active) { setResizeActivity('divider', active); },
    async definitionPage(build, name, signal) {
      if (!liveData || result !== build) return undefined;
      signal.throwIfAborted();
      const page = await destinationPage(liveData.pdf, name);
      signal.throwIfAborted();
      return page;
    },
    remember() {
      const anchor = { ...anchorRef.current };
      const inline = { ...inlineReading.current, left: stageRef.current?.scrollLeft ?? 0 };
      const restore = () => {
        anchorRef.current = anchor;
        restoreInlineScroll.current = inline;
        setRequestedPage(requestedPage);
        setZoom({ ...zoom });
      };
      return { page: anchor.number, restore };
    },
  }), [liveData, result, requestedPage, setResizeActivity, zoom]);
  useEffect(() => setHideMarks(false), [result]);
  useEffect(() => setTextHit(null), [data, visibleHighlight]);

  useLayoutEffect(() => {
    const saved = inspectionZoom.current;
    if (!activeIssue) {
      inspectionZoom.current = null;
      if (saved?.temporary === zoom) setZoom(saved.previous);
      return;
    }
    if (saved?.issue === activeIssue || !metrics.width || metrics.width >= 460) return;
    const target = layout.pages[activeIssue.box.page - 1];
    if (!target) return;
    const fittingScale = clamp(metrics.width / (target.width / target.scale), 0.1, 3);
    const mark = activeIssue.marks.find((item) => item.page === target.number);
    const span = Math.max(mark.frame.right, ...mark.regions.map(({ right }) => right)) -
      Math.min(mark.frame.left, ...mark.regions.map(({ left }) => left));
    const larger = Math.max(1.05, Math.min(1.45, metrics.width / (span + 22)));
    const temporary = target.scale < larger ? { kind: 'width', factor: clamp(larger / fittingScale, 0.35, 3) } : null;
    inspectionZoom.current = { issue: activeIssue, previous: saved?.previous ?? zoom, temporary: temporary ?? saved?.temporary };
    if (temporary) setZoom(temporary);
  }, [activeIssue, layout, metrics.width, zoom]);

  useLayoutEffect(() => releaseFrame, [result?.pdf, viewZoom, metrics, fresh, inline, pdfPeek, inspection, mapping, releaseFrame]);
  const admitPdf = useEffectEvent((next) => {
    releaseFrame();
    let pendingDownload = null;
    const prior = data;
    const scroller = stageRef.current;
    if (result === next.result && fresh && !inline && !inspection && !pdfPeek && !mapping && !visibleHighlight &&
        prior && !prior.sample && !result.sample && prior.main && prior.main === result.project.main &&
        prior.engine === result.project.engine && page > next.total && paintedDownload?.number === page &&
        activeDownload?.pdf === prior.blob) {
      const canvas = capturePreviewFrame(scroller, frameHost.current);
      if (canvas) {
        previousFrame.current = { pdf: next.result.pdf, canvas, timer: setTimeout(releaseFrame, previewFrameLifetime),
          scrollTop: scroller.scrollTop, scrollLeft: scroller.scrollLeft };
        pendingDownload = next.result.pdf;
      }
    }
    if (!next.result.sample) {
      if (anchorRef.current.number > next.total) anchorRef.current = { number: next.total, fraction: 0 };
      setRequestedPage(current => current !== null && current > next.total ? next.total : current);
    }
    setPendingDownloadPdf(pendingDownload);
    // Hold only rendering state here. Identical PDF bytes can have a new
    // SyncTeX map, diagnostics or review context after a source change.
    const { pdf, total, first, signal, result: build } = next;
    const { main, engine, title } = build.project;
    setOpenedPdf({ pdf, total, first, signal, main, engine, title, blob: build.pdf,
      sample: build.sample, restored: build.restored, partial: build.partial });
  });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setFailure(null);
    const blob = result?.pdf;
    if (!blob) {
      setPendingDownloadPdf(null);
      setOpenedPdf(null);
      return;
    }
    const pdf = openCompiledPdf(blob, signal, undefined, { workerRendering: !result.sample });
    (async () => {
      const { total } = await pdf.info;
      const first = (await pdf.page(1)).getViewport({ scale: 1 });
      if (!signal.aborted) admitPdf({ pdf, total, first, result, signal });
    })().catch((failure) => { if (!signal.aborted) setFailure({ blob, message: failure.message }); });
    return () => { controller.abort(); pdf.close(); };
  }, [result?.pdf]);

  const measure = useCallback((document, number, width, height) => {
    if (Math.abs(document.first.width - width) < 0.01 && Math.abs(document.first.height - height) < 0.01) return;
    setSizes((current) => {
      if (current?.data === document && current.map.has(number)) return current;
      const map = new Map(current?.data === document ? current.map : undefined);
      map.set(number, { width, height });
      return { data: document, map };
    });
  }, []);

  // Reuse the measured scroll geometry when source edits and divider commits render Preview.
  const captureScroll = useCallback((scroller, height, stackTop = scroller.firstElementChild?.offsetTop || 0) => {
    const top = scroller.scrollTop;
    const contentTop = Math.max(0, top - stackTop);
    const atEnd = top > 0 && top >= scroller.scrollHeight - height - 2;
    setScrollPosition(current => current.contentTop === contentTop && current.atEnd === atEnd ? current : { contentTop, atEnd });
    return { top, contentTop, atEnd };
  }, []);

  const queueReading = useCallback((moved = false) => {
    if (!readingProject || !liveData || liveData.sample || openingReading.current || openingInlineOffset.current !== null ||
        (dividerMetrics && !moved) || activeIssue || indexVisit || inline || pdfPeek || !readingVisible || previewWasHidden.current) return;
    const anchor = anchorRef.current;
    const page = Math.min(anchor.number, liveData.total);
    pendingReading.current = {
      mode: zoom.kind,
      percent: zoom.percent,
      page,
      offsetX: inlineReading.current.offset,
      offsetY: anchor.number === page ? anchor.fraction : 0,
    };
    clearTimeout(readingSaveTimer.current);
    readingSaveTimer.current = setTimeout(flushReading, readingSaveDelay);
  }, [readingProject, liveData, dividerMetrics, activeIssue, indexVisit, inline, pdfPeek, readingVisible, zoom, flushReading]);

  function onScroll() {
    const scroller = stageRef.current;
    const height = scroller.clientHeight;
    if (!height || !readingVisible || previewWasHidden.current) return;
    const remembered = inlineReading.current;
    const left = scroller.scrollLeft;
    let movedInline = false;
    // A resize can clamp the DOM scroll position before ResizeObserver processes the new geometry.
    if (left !== remembered.left) {
      const horizontal = inlineViewport(scroller, direction);
      movedInline = horizontal.overflow > 0 && sameInlineViewport(remembered, horizontal);
      if (movedInline) {
        remembered.left = left;
        remembered.offset = inlineOffset(scroller, horizontal);
      }
    }
    const { top, contentTop, atEnd } = captureScroll(scroller, height);
    const frame = previousFrame.current;
    if (frame && (top !== frame.scrollTop || left !== frame.scrollLeft)) releaseFrame();
    // A programmatic jump may be clamped while the preview resizes. Keep its requested page.
    // A temporarily short stack can only scroll horizontally. Its clamped zero
    // is not a request to abandon the page we are restoring after a resize.
    if (top === positionedScroll.current || scroller.scrollHeight <= height) {
      queueReading(movedInline);
      return;
    }
    positionedScroll.current = null;
    setRequestedPage(null);
    // At the bottom of a short page stack, the viewport can start on the preceding page.
    const current = atEnd ? layout.pages.at(-1) : pageAt(layout.pages, contentTop);
    if (current) {
      anchorRef.current = { number: current.number, fraction: clamp((contentTop - current.top) / current.height, 0, 1) };
      queueReading(true);
    }
  }

  useLayoutEffect(() => {
    const { number, fraction } = anchorRef.current;
    const current = layout.pages[Math.min(layout.pages.length, number) - 1];
    const scroller = stageRef.current;
    const height = scroller.clientHeight;
    if (!current || !height) return;
    const saved = openingReading.current;
    if (saved && liveData && !liveData.sample) {
      const pageNumber = Math.min(saved.page, layout.pages.length);
      const samePage = pageNumber === saved.page;
      openingReading.current = null;
      openingInlineOffset.current = !phone && samePage ? saved.offsetX : 0;
      anchorRef.current = { number: pageNumber, fraction: samePage ? saved.offsetY : 0 };
      setRequestedPage(samePage && saved.offsetY > 0 ? null : pageNumber);
      setZoom(phone ? { kind: 'width', factor: 1 } : saved.mode === 'percent' ? { kind: 'percent', percent: saved.percent } : { kind: saved.mode, factor: 1 });
      return;
    }
    const top = current.top + current.height * fraction;
    const stackTop = scroller.firstElementChild?.offsetTop || 0;
    const wheelSheet = wheelAnchor && scroller.querySelector(`.latex-paper[data-page="${wheelAnchor.number}"]`);
    if (wheelSheet) {
      restorePdfPaperPosition(scroller, wheelSheet, wheelAnchor);
      const offset = Math.max(0, scroller.scrollTop - stackTop);
      const first = pageAt(layout.pages, offset);
      anchorRef.current = { number: first.number, fraction: clamp((offset - first.top) / first.height, 0, 1) };
      wheelPosition.current = null;
    } else scroller.scrollTop = top ? top + stackTop : 0;
    const horizontal = inlineViewport(scroller, direction);
    const previous = inlineReading.current;
    const reopened = openingInlineOffset.current;
    const restored = restoreInlineScroll.current;
    openingInlineOffset.current = restoreInlineScroll.current = null;
    let offset = 0;
    if (wheelSheet) {
      if (horizontal.overflow) offset = inlineOffset(scroller, horizontal);
    } else if (reopened !== null) {
      offset = reopened;
      restoreInlineOffset(scroller, horizontal, offset);
    } else if (restored) {
      offset = restored.offset;
      // An enlarged index page can still extend the scroll area during repaint.
      // Restore the saved pixel position when the reading pane itself did not resize.
      if (restored.width === horizontal.width && restored.direction === horizontal.direction) scroller.scrollLeft = restored.left;
      else restoreInlineOffset(scroller, horizontal, offset);
    } else if (previous.zoom === viewZoom) {
      offset = previous.offset;
      if (!sameInlineViewport(previous, horizontal)) restoreInlineOffset(scroller, horizontal, offset);
      else if (horizontal.overflow && scroller.scrollLeft !== previous.left) offset = inlineOffset(scroller, horizontal);
    } else if (horizontal.overflow) offset = inlineOffset(scroller, horizontal);
    inlineReading.current = { ...horizontal, zoom: viewZoom, left: scroller.scrollLeft, offset };
    const frame = previousFrame.current;
    positionedLayout.current = layout;
    positionedScroll.current = captureScroll(scroller, height, stackTop).top;
    if (frame) {
      frame.scrollTop = positionedScroll.current;
      frame.scrollLeft = scroller.scrollLeft;
    }
  }, [captureScroll, layout, direction, viewZoom, phone]);

  // The floating form can pan an enlarged page so all of its buttons fit.
  // Restore the reader's horizontal position on dismissal, including Escape
  // and Apply. Leave explicit zoom changes and vertical navigation alone.
  const beforeEdit = useRef(null);
  useLayoutEffect(() => {
    const scroller = stageRef.current;
    if (inline) {
      beforeEdit.current ??= { zoom: viewZoom, left: scroller.scrollLeft, ...inlineViewport(scroller, direction) };
      return;
    }
    const saved = beforeEdit.current;
    beforeEdit.current = null;
    if (!saved || saved.zoom !== viewZoom || !scroller.clientWidth) return;
    const viewport = inlineViewport(scroller, direction);
    const offset = saved.overflow ? Math.abs(saved.left) / saved.overflow : 0;
    restoreInlineOffset(scroller, viewport, offset);
    inlineReading.current = { ...viewport, zoom: viewZoom, left: scroller.scrollLeft, offset };
  }, [inline, direction, viewZoom]);

  useLayoutEffect(() => {
    if (positionedLayout.current === layout) queueReading();
  }, [layout, page, queueReading]);

  const goTo = useCallback((next) => {
    wheelFocus.current = null;
    finishWheelZoom();
    releaseFrame();
    const scroller = stageRef.current;
    const number = clamp(next, 1, layout.pages.length || 1);
    const target = layout.pages[number - 1];
    anchorRef.current = { number, fraction: 0 };
    // Several physical pages can share a scroll offset when their sheets fit the viewport.
    setRequestedPage(number);
    const height = target && scroller.clientHeight;
    if (height) {
      const stackTop = scroller.firstElementChild?.offsetTop || 0;
      scroller.scrollTop = target.top ? target.top + stackTop : 0;
      positionedScroll.current = captureScroll(scroller, height, stackTop).top;
      // A selected page can share the same scroll offset in a compact view.
      queueReading();
    }
    setPageField(String(number));
  }, [captureScroll, finishWheelZoom, layout, queueReading, releaseFrame]);

  useLayoutEffect(() => {
    if (!fresh || !definitionDestination || definitionDestination.build !== result || lastDefinitionDestination.current === definitionDestination ||
        !layout.pages[definitionDestination.page - 1] || !stageRef.current.clientHeight) return;
    lastDefinitionDestination.current = definitionDestination;
    goTo(definitionDestination.page);
  }, [definitionDestination, result, fresh, layout, goTo, stageRef]);

  useLayoutEffect(() => {
    if (!visibleHighlight || lastHighlight.current === visibleHighlight || !layout.pages[visibleHighlight.page - 1] || !stageRef.current.clientHeight) return;
    lastHighlight.current = visibleHighlight;
    if ((!visibleHighlight.fromCursor && !visibleHighlight.keepVisible) || visibleHighlight.page !== page) goTo(visibleHighlight.page);
  }, [visibleHighlight, goTo, layout, page]);

  const focusHighlight = useCallback((element, request) => {
    if (request && (request === wheelFocus.current?.highlight || request === wheelFocus.current?.textHit)) return;
    const scroller = stageRef.current;
    const bounds = visibleArea(scroller);
    const target = element.getBoundingClientRect();
    const text = cursorTextBounds(element, target, bounds);
    const dy = target.top < bounds.top + 18 || target.bottom > bounds.bottom - 18
      ? target.top - bounds.top - (bounds.height - target.height) / 2 : 0;
    const dx = text.left < bounds.left + 18 || text.right > bounds.right - 18
      ? text.left - bounds.left - (bounds.width - text.width) / 2 : 0;
    if (dx || dy) scroller.scrollBy(dx, dy);
  }, []);

  function changeZoom(next) {
    wheelFocus.current = null;
    finishWheelZoom();
    applyZoom(next);
  }

  function applyZoom(next) {
    if (indexVisit) {
      setIndexZoom({ visit: indexVisit, value: next });
      if (next.kind === 'entry') goTo(visibleHighlight.page);
    } else setZoom(next);
  }

  const zoomFromWheel = useEffectEvent((event) => {
    releaseFrame();
    const scroller = stageRef.current;
    const { deltaMode, deltaY } = event;
    if (event.defaultPrevented || !event.cancelable || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey ||
        !Number.isFinite(deltaY) || !deltaY || !liveData || inline || navigation || reviewSearch || pdfPeek) {
      if (wheelZoom.current) finishWheelZoom();
      return;
    }
    const { clientX: x, clientY: y } = event;
    const pointed = scroller.ownerDocument.elementFromPoint(x, y)?.closest('.latex-paper');
    const paper = pointed && scroller.contains(pointed) ? pointed : scroller.querySelector('.latex-paper[data-active=true]');
    const number = Number(paper?.dataset.page);
    const current = layout.pages[number - 1];
    const point = current && readPdfPaperPoint(scroller, paper, { x, y });
    if (!point) return;
    event.preventDefault();

    let gesture = wheelZoom.current;
    const percent = gesture?.percent ?? previewZoomPercent(current.scale);
    const next = wheelPreviewZoom(percent, deltaY, deltaMode, scroller.clientHeight);
    if (!gesture && next === percent) return;
    if (!gesture) {
      wheelFocus.current = { highlight: visibleHighlight, textHit };
      gesture = wheelZoom.current = { frame: 0, timer: 0, percent, paint: { data, zoom: viewZoom, metrics } };
    }
    gesture.percent = next;
    gesture.position = { ...point, x: clamp(point.x, 0, 1), y: clamp(point.y, 0, 1), number };
    if (!gesture.frame) gesture.frame = requestAnimationFrame(() => {
      gesture.frame = 0;
      setWheelPaint(gesture.paint);
      const zoom = { kind: 'percent', percent: gesture.percent, wheel: true };
      wheelPosition.current = { ...gesture.position, zoom };
      applyZoom(zoom);
      setRequestedPage(gesture.position.number);
    });
    clearTimeout(gesture.timer);
    gesture.timer = setTimeout(finishWheelZoom, wheelZoomSettleMs);
  });
  useEffect(() => {
    const scroller = stageRef.current;
    const listener = (event) => zoomFromWheel(event);
    scroller.addEventListener('wheel', listener, { passive: false });
    return () => scroller.removeEventListener('wheel', listener);
  }, [stageRef]);

  function selectedText(forEvidence = false) {
    if (forEvidence ? !canMap : !textActions) return null;
    const selected = window.getSelection();
    if (!selected?.rangeCount || selected.isCollapsed) return null;
    const range = selected.getRangeAt(0);
    const start = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement;
    const end = range.endContainer.nodeType === Node.ELEMENT_NODE ? range.endContainer : range.endContainer.parentElement;
    const layer = start?.closest('.textLayer');
    const sheet = layer?.closest('.latex-paper');
    if (!sheet || !layer.contains(end) || !stageRef.current.contains(sheet)) return null;
    const viewport = viewports.current.get(sheet);
    const rectangles = [...range.getClientRects()].filter(({ width, height }) => width > 0 && height > 0);
    if (!viewport || !rectangles.length) return null;
    const sheetBox = sheet.getBoundingClientRect();
    const find = ({ left, top, width, height }) => {
      const spec = pdfSpot(viewport, { clientX: left + width / 2, clientY: top + height * 0.68 }, sheetBox);
      return sourceCandidates(result.map, Number(sheet.dataset.page), spec.x, spec.y);
    };
    const evidence = forEvidence ? readPdfSelection(sheet, viewport, selected) : undefined;
    if (forEvidence && !evidence) return null;
    return { text: selected.toString(), first: find(rectangles[0]), last: find(rectangles.at(-1)), result, total: data.total,
      ...(evidence && { evidence, page: Number(sheet.dataset.page) }) };
  }

  function openLinkedCitation(event, keyboard = false, direct = false) {
    if (!canMap || inline) return;
    const link = event.target.closest?.('button.latex-pdf-link');
    const sheet = link?.closest('.latex-paper');
    const viewport = sheet && viewports.current.get(sheet);
    if (!viewport || !stageRef.current.contains(sheet)) return;
    const linked = linkedCitationSelection(sheet, viewport, link, event);
    if (!linked) return;
    const restoreLink = () => {
      if (link.isConnected && link.getClientRects().length) link.focus({ preventScroll: true });
      else focusStage();
    };
    function pick() {
      if (!link.isConnected || viewports.current.get(sheet) !== viewport || !linked.anchor.restore()) return false;
      const picked = selectedText(true);
      if (!picked) return false;
      if (citationPick) onMode('evidence');
      onEvidence({ ...picked, linkedNumber: true, restoreLink }, focusStage, keyboard);
      return true;
    }
    if (!direct) openEvidenceMenu(linked.position, pick, { restore: restoreLink });
    else if (link.dataset.bibliographyLink && pick()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function cancelCitationPick() {
    onMode('evidence');
    if (desktopToolbar) focusMore(); else focusEvidenceButton();
  }

  function dismissCitationPick(event) {
    if (!citationPick || event.key !== 'Escape') return false;
    event.preventDefault();
    event.stopPropagation();
    cancelCitationPick();
    return true;
  }

  function focusMore() {
    moreLauncher.current?.focus({ preventScroll: true });
  }

  function captureMoreSelection(event) {
    if (moreMenu.current?.open) return;
    const picked = selectedText(true) ?? selectedText();
    moreSelection.current = picked && { picked, layout, page, inline };
    if (picked && event.type === 'pointerdown') event.preventDefault();
  }

  function closeMore() {
    if (!moreMenu.current?.open) return;
    moreMenu.current.open = false;
    moreSelection.current = null;
    focusMore();
  }

  function holdSelection(event, action) {
    if (desktopToolbar) return;
    const picked = selectedText(action === 'evidence');
    pressedSelection.current = { action, picked };
    if (picked) event.preventDefault();
  }

  function takeSelection(event, action) {
    if (desktopToolbar) {
      if (!moreMenu.current?.open) return null;
      const current = selectedText(action === 'evidence');
      if (current) return current;
      const saved = moreSelection.current;
      if ((action === 'evidence' ? !canMap : !textActions) || !saved || saved.picked.result !== result ||
          saved.layout !== layout || saved.page !== page || saved.inline !== inline) return null;
      return action !== 'evidence' || saved.picked.evidence ? saved.picked : null;
    }
    const saved = pressedSelection.current;
    pressedSelection.current = null;
    return event.detail && saved?.action === action && saved.picked?.result === result ? saved.picked : selectedText(action === 'evidence');
  }

  const deliver = useCallback((files, location) => {
    setDrag(false);
    onDrop(files, location, focusStage);
  }, [focusStage, onDrop]);
  const pickPageSource = useCallback((candidates, click) => onPick(candidates, click, focusStage), [focusStage, onPick]);

  // Keep the anchored page mounted while its new geometry is ahead of scroll restoration.
  const renderTop = liveFit ? Math.min(readingTop, Math.max(0, layout.total - displayMetrics.height)) : wheelReadingTop ?? contentTop;
  const firstVisible = pageAt(layout.pages, Math.max(0, renderTop - 200))?.number || 1;
  const lastVisible = pageAt(layout.pages, renderTop + displayMetrics.height + 200)?.number || 1;
  const renderedPages = layout.pages.slice(firstVisible - 1, lastVisible);
  const editingPage = layout.pages[inline?.page - 1];
  if (editingPage && !renderedPages.includes(editingPage)) renderedPages.push(editingPage);

  const checkLabel = t('排版检查（{count}）', 'Layout checks ({count})', { count: layoutIssues?.length || 0 });
  const openLayoutChecks = () => onLayoutChecks(focusLayoutChecks, focusStage, focusLayoutReview);

  function closeLayoutReview() {
    setHideMarks(true);
    onLayoutAction('close');
    focusLayoutChecks();
  }

  const dismissInline = useCallback((restoreFocus = true) => {
    onInlineDismiss();
    if (restoreFocus) focusStage();
  }, [focusStage, onInlineDismiss]);

  function dismissUndoHint() {
    setHideUndoHint(true);
    try { localStorage.setItem(undoHintKey, 'dismissed'); }
    catch { /* The hint stays dismissed in this preview if storage is unavailable. */ }
    if (desktopToolbar) closeMore(); else focusStage();
  }
  const zoomPercent = previewZoomPercent(layout.pages[page - 1]?.scale);
  const allowPdfShortcuts = layout.pages.length > 0 && !inline && !navigation && !reviewSearch && !pdfPeek;
  const quickEdit = paneVisible && allowPdfShortcuts && textActions && !mapping && !busy && !drag &&
    !inspection && !citationPick && !evidenceMenu && Boolean(onSelectionAction);
  const showEditHint = editHint && quickEdit && evidencePainted && fresh && !result.sample;
  useEffect(() => {
    if (!showEditHint) return;
    try { localStorage.setItem(firstEditKey, 'seen'); } catch { /* Storage may be unavailable. */ }
    const timer = setTimeout(() => setEditHint(false), 7500);
    return () => clearTimeout(timer);
  }, [showEditHint]);
  useEffect(() => {
    if (inline || mapping === 'edit') setEditHint(false);
  }, [inline, mapping]);
  useLayoutEffect(() => {
    if (paneVisible && allowPdfShortcuts) return bindPreviewPan(stageRef.current);
  }, [paneVisible, allowPdfShortcuts, stageRef]);
  const locateLabel = t('点选 PDF 定位源码', 'Select PDF text to locate source');
  const editLabel = t('编辑文字', 'Edit text');
  const formatLabel = t('设置所选文字格式', 'Format selected text');

  function stepZoom(direction) {
    const percent = stepPreviewZoom(zoomPercent, direction);
    if (percent !== undefined) changeZoom({ kind: 'percent', percent });
  }

  function pdfShortcutCommand(id) {
    const run = {
      'pdf-zoom-in': () => stepZoom(1),
      'pdf-zoom-out': () => stepZoom(-1),
      'pdf-fit-width': () => changeZoom({ kind: 'width', factor: 1 }),
      'pdf-previous-page': () => goTo(page - 1),
      'pdf-next-page': () => goTo(page + 1),
      'pdf-first-page': () => goTo(1),
      'pdf-last-page': () => goTo(layout.pages.length),
    }[id];
    return run && { run };
  }

  const moreLabel = t('更多操作', 'More actions');
  const findAction = <IconButton ref={findButton} icon={Search} label={t('在 PDF 中查找', 'Find in PDF')}
    disabled={!data} onClick={() => setNavigation('search')} />;
  const locateAction = <Button icon={LocateFixed} className="latex-locate-button" aria-label={locateLabel}
    tooltip={{ label: locateLabel }} aria-pressed={locate}
    disabled={!canMap || !result?.map?.pages.size} onClick={() => onMode('source')}><span>{t('定位', 'Locate')}</span></Button>;
  const downloadAction = <IconButton icon={ArrowDownToLine} className="latex-preview-download" label={previewDownloadLabel}
    data-previous-pdf={previousDownload || (result && !result.sample && (!fresh || previousPdf)) ? true : undefined}
    disabled={result?.partial || (!result && !shownDownload)} aria-disabled={Boolean(result && !downloadReady) || undefined}
    onClick={() => { if (downloadReady) onDownload(shownDownload); }} />;
  const visibleEditLabel = desktopToolbar ? t('编辑 PDF 文字', 'Edit PDF text') : editLabel;
  const bookmarksAction = extraAction(ListTree, t('PDF 书签', 'PDF bookmarks'), {
    ref: bookmarkButton, disabled: !data,
    onClick: () => { closeMore(); setNavigation('outline'); },
  });
  const textDisabledReason = !textActions && result && !busy
    ? (!fresh ? t('请重编译当前稿件。', 'Recompile the current draft first.')
      : !result.map?.pages.size ? t('此编译结果没有源码定位信息。', 'This build has no source mapping.') : undefined)
    : undefined;
  const indexAction = extraAction(BookMarked, t('为所选 PDF 文字添加索引', 'Index selected PDF text'), {
    disabled: !textActions, title: textDisabledReason,
    onPointerDown: (event) => holdSelection(event, 'index'),
    onClick: (event) => {
      const picked = takeSelection(event, 'index');
      closeMore();
      onIndex(picked, focusStage);
    },
  });
  const wholeAction = extraAction(ScanText, t('逐页提取文字', 'Extract text by page'), {
    disabled: !canMap || Boolean(inline),
    onClick: () => {
      closeMore();
      if (citationPick) onMode('evidence');
      onEvidence({ result, page, total: data.total, whole: true }, focusStage);
    },
  });
  const evidenceTooltip = latexShortcutHint('pdf-evidence-selection', t, { locale });
  const evidenceKeys = latexShortcutKeys('pdf-evidence-selection').join(' ');
  const evidenceAction = desktopToolbar
    ? <Button icon={MessageSquareText} ref={evidenceButton} aria-pressed={citationPick} disabled={!canMap || Boolean(inline)}
      tooltip={evidenceTooltip} aria-keyshortcuts={evidenceKeys} onClick={pickEvidence}>
      {t('询问这部分', 'Ask about this selection')}</Button>
    : <AskEvidenceButton buttonRef={evidenceButton} pressed={citationPick} disabled={!canMap || Boolean(inline)}
      shortcut={evidenceKeys} tooltip={evidenceTooltip}
      onPointerDown={(event) => holdSelection(event, 'evidence')} onClick={pickEvidence} />;
  const editTip = edit && textActions;
  const showHistory = edit || history.undo || history.redo;
  // Editing the source should not add a row above the PDF or move the page.
  const sharedHint = showHistory && !editTip && !hideUndoHint;
  const showHistoryBar = editTip || (sharedHint && !desktopToolbar);
  const toolbarHistory = sharedHint && desktopToolbar && metrics.width >= 520;
  function historyButton(method, icon, label) {
    const props = {
      disabled: !history[method] || !!inline,
      tooltip: latexShortcutHint('pdf-' + method, t),
      onClick: () => { closeMore(); history.change(method); focusStage(); },
    };
    return showHistoryBar || toolbarHistory
      ? <IconButton icon={icon} label={label} aria-description={toolbarHistory ? sharedUndo : undefined} {...props} />
      : extraAction(icon, label, props);
  }
  const historyActions = <>
    {historyButton('undo', Undo2, t('撤销 PDF 编辑', 'Undo PDF edit'))}
    {historyButton('redo', Redo2, t('重做 PDF 编辑', 'Redo PDF edit'))}
  </>;
  const editAction = <Button icon={PencilLine} className="latex-preview-edit" aria-label={visibleEditLabel}
    title={textDisabledReason} tooltip={{ label: textDisabledReason || visibleEditLabel }} aria-pressed={edit}
    disabled={!textActions} onClick={() => { closeMore(); onMode('edit'); }}>
    {(!toolbarHistory || metrics.width >= 592) && <span>{desktopToolbar && metrics.width >= 580 ? visibleEditLabel : t('编辑', 'Edit')}</span>}
  </Button>;
  const editingActions = <>
    <Button icon={Type} className="latex-format-button" aria-label={formatLabel}
      title={textDisabledReason} tooltip={{ label: textDisabledReason || formatLabel }} aria-pressed={mapping === 'format'} disabled={!textActions}
      onPointerDown={(event) => holdSelection(event, 'format')} onClick={(event) => {
        const picked = takeSelection(event, 'format');
        closeMore();
        if (picked) onFormat(picked);
        else onMode('format');
      }}><span>{desktopToolbar ? formatLabel : t('格式', 'Format')}</span></Button>
    {indexAction}
    {showHistory && !showHistoryBar && !toolbarHistory && historyActions}
    {desktopToolbar && sharedHint && <div className="latex-pdf-edit-bar">
      <span>{sharedUndo}</span>
      <IconButton icon={X} label={t('知道了', 'Got it')} aria-description={sharedUndo} onClick={dismissUndoHint} />
    </div>}
  </>;
  const extraEvidence = canMap && liveData && !busy && !inline && (evidencePainted || sameEvidencePage) &&
    pageEvidence?.(page, evidencePainted);

  function extraAction(icon, label, props) {
    return desktopToolbar ? <Button icon={icon} {...props}>{label}</Button> : <IconButton icon={icon} label={label} {...props} />;
  }

  function pickEvidence(event) {
    const picked = takeSelection(event, 'evidence');
    closeMore();
    if (citationPick || !picked) onMode('evidence');
    if (picked) onEvidence(picked, focusStage);
  }

  return <>
    {pdfPeek && createPortal(<PdfPeekDialog request={pdfPeek} pdf={liveData && result === pdfPeek.build ? data.pdf : null}
      loadError={Boolean(error && result === pdfPeek.build)} dismiss={onDismissPeek} expand={onExpandPeek} select={onSelectPeek} />, document.body)}
    <div ref={evidenceBoundary} onKeyDown={dismissCitationPick}>
      <div className={'latex-preview-tools' + (desktopToolbar ? ' latex-preview-tools-desktop' : '')}
        data-editor-tour-anchor={desktopToolbar ? 'preview' : undefined}>
        <div className="latex-page-controls">
          <IconButton icon={ChevronLeft} label={t(...latexShortcutLabel('pdf-previous-page'))}
            tooltip={allowPdfShortcuts ? latexShortcutHint('pdf-previous-page', t) : undefined}
            disabled={page <= 1} onClick={() => goTo(page - 1)} />
          <form onSubmit={(event) => {
            event.preventDefault();
            const number = Number(pageField);
            if (Number.isSafeInteger(number) && number > 0) goTo(number); else setPageField(String(page));
          }}>
            <input aria-label={t('PDF 页码', 'PDF page number')} inputMode="numeric" value={data ? pageField : '–'}
              onChange={(event) => setPageField(event.target.value.replace(/\D/g, '').slice(0, 6))}
              onBlur={() => setPageField(String(page))} disabled={!data} />
          </form>
          <span className="latex-preview-page-total" title={data ? String(data.total) : undefined}>/ {data?.total ?? '–'}</span>
          <IconButton icon={ChevronRight} label={t(...latexShortcutLabel('pdf-next-page'))}
            tooltip={allowPdfShortcuts ? latexShortcutHint('pdf-next-page', t) : undefined}
            disabled={page >= (data?.total || 1)} onClick={() => goTo(page + 1)} />
        </div>
        <PreviewZoomControls zoom={viewZoom} percent={zoomPercent} hasEntry={Boolean(entryZoom)}
          compact={metrics.width < (desktopToolbar ? (toolbarHistory ? 592 : 520) : 380)} shortcutsEnabled={allowPdfShortcuts} change={changeZoom} />
        <div className="latex-preview-actions">
          {desktopToolbar ? <>
            {toolbarHistory && historyActions}
            {editAction}
            {locateAction}
            {findAction}
            {downloadAction}
            <details className="latex-menu latex-preview-more" name="latex-workbench-menu" ref={moreMenu}
              onToggle={(event) => { if (!event.currentTarget.open) moreSelection.current = null; }}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) {
                  moreSelection.current = null;
                  event.currentTarget.open = false;
                }
              }}>
              <summary className="icon-button" ref={moreLauncher} aria-label={moreLabel} {...actionTooltip(moreLabel)}
                onPointerDown={(event) => { if (event.button === 0) captureMoreSelection(event); }}
                onClick={(event) => { if (event.detail === 0) captureMoreSelection(event); }}><Ellipsis size={17} aria-hidden="true" /></summary>
              <div className="latex-menu-pop">
                {editingActions}
                {bookmarksAction}
                {evidenceAction}
                {wholeAction}
                <Button icon={Settings2} aria-haspopup="dialog" onClick={() => {
                  closeMore();
                  onCompilerSettings(moreLauncher.current);
                }}>{t('编译设置', 'Compiler settings')}</Button>
              </div>
            </details>
          </> : <>
            {findAction}
            {bookmarksAction}
            {editAction}
            {locateAction}
            {editingActions}
            {evidenceAction}
            {wholeAction}
            {downloadAction}
          </>}
        </div>
      </div>
      {(publicationAction || extraEvidence) && <div className="latex-preview-evidence-status">
        {publicationAction}
        {extraEvidence}
      </div>}
    </div>
    {mapping === 'format' && textActions && <div className="latex-format-tip" role="status">
      {t('在 PDF 上选中文字，再点「格式」。', 'Select text in the PDF, then choose Format.')}
    </div>}


    {citationPick && <div className="latex-format-tip latex-citation-pick" onKeyDown={dismissCitationPick}>
      <span role="status">{t('点选引文编号，或选中文字后再次点击「询问这部分」。',
        'Choose a linked citation, or select text and choose Ask about this selection again.')}</span>
      <IconButton icon={X} label={t('取消点选引文', 'Cancel citation selection')} onClick={cancelCitationPick} />
    </div>}

    {!!layoutIssues?.length && <div className="latex-layout-check-strip">
      {activeIssue ? <LayoutReviewBar issue={activeIssue} fit={fitPlan} busy={busy} focusRef={layoutReviewButton} fitRef={layoutFitButton}
        list={<IconButton ref={layoutChecksButton} icon={Info} label={checkLabel} disabled={busy} onClick={openLayoutChecks} />}
        edit={() => onLayoutAction('edit', focusStage)} tryFit={() => onLayoutAction('fit', focusLayoutFit, focusStage)}
        follow={onLayoutPage} close={closeLayoutReview} />
        : <Button ref={layoutChecksButton} icon={Info} className="latex-layout-check-button" disabled={busy}
          aria-describedby={tallBlock ? 'latex-layout-height' : undefined}
          data-overflow={layoutIssues.some(({ type }) => type !== 'split')} onClick={openLayoutChecks}>{checkLabel}</Button>}
      {!activeIssue && tallBlock && <span id="latex-layout-height" role="status">
        {t('内容超出正文区', 'Content extends beyond the text area')}
      </span>}
    </div>}
    {showHistoryBar && <div className="latex-pdf-edit-bar">
      <span>{editTip ? t('点文字或公式即可编辑', 'Click text or a formula to edit') : sharedUndo}</span>
      {historyActions}
      {!editTip && <IconButton icon={X} label={t('知道了', 'Got it')} aria-description={sharedUndo} onClick={dismissUndoHint} />}
    </div>}
    {refreshText && <div className="latex-preview-stale" data-refresh-text="">
      <span role="status">{t('源码已有更新，请重新编译后选择文字。', 'The source changed. Recompile before selecting text.')}</span>
      {onCompile && <button type="button" className="latex-link-button" disabled={busy}
        onClick={() => { focusStage(); onCompile(); }}>{t('编译', 'Compile')}</button>}
      <IconButton icon={X} label={t('关闭', 'Close')} onClick={dismissRefresh} />
    </div>}
    {result?.partial && <div className="latex-preview-stale" data-partial-pdf="">
      <span role="status">{partialLabel} · {new Intl.NumberFormat(webLocale(locale).tag).format(result.errorCount)}</span>
      {onViewDiagnostics && <button type="button" className="latex-link-button" onClick={onViewDiagnostics}>{t('查看诊断', 'View diagnostics')}</button>}
    </div>}
    {(previousPdf || restored) && <div className="latex-preview-stale" data-stale={Boolean(previousPdf)}>
      <span role="status"><LastPdfStamp completedAt={completedAt} />
        {previousPdf && !(fresh || restored && restoredMatches) && <>{' '}{pendingChanges}</>}
      </span>
      {previousPdf && onViewDiagnostics && <button type="button" className="latex-link-button" onClick={onViewDiagnostics}>{t('查看诊断', 'View diagnostics')}</button>}
    </div>}
    {evidenceMenu}
    <div className="latex-stage-frame">
    {showEditHint && <div role="status" className="latex-edit-discovery">
      <PencilLine size={15} aria-hidden="true" />{t('单击 PDF 中的文字即可修改。', 'Click text in the PDF to edit it.')}
    </div>}
    {sourceRecovery && <SourceRecoveryNotice recovery={sourceRecovery} onOpen={onOpenSource}
      onDismiss={onDismissSource} restoreFocus={focusStage} />}
    <div ref={stageRef} className={'latex-stage' + (drag ? ' is-dragging' : '') + ((edit && textActions || locate && canMap) ? ' is-editing' : '') +
      (citationPick ? ' is-picking-citation' : '')}
      data-stale-pdf={previousPdf ? true : undefined}
      aria-label={t('排版后的文档', 'Typeset document')} tabIndex={0} onScroll={onScroll}
      aria-keyshortcuts={allowPdfShortcuts ? [...pdfShortcuts.map((key) => key[latexShortcutPlatform()]), 'Space'].join(' ') : undefined}
      onPointerDownCapture={(event) => { finishWheelZoom(); releaseFrame(); contextSelection.capture(event); }} onMouseUpCapture={contextSelection.restore}
      onClickCapture={citationPick ? (event) => openLinkedCitation(event, event.detail === 0, true) : undefined}
      onContextMenu={(event) => {
        if (inline || event.defaultPrevented) return;
        if (event.nativeEvent.pointerType !== 'touch') contextSelection.restore(event);
        const picked = event.nativeEvent.pointerType === 'touch' ? null : selectedText(true);
        if (picked?.evidence.containsPoint(event)) {
          openEvidenceMenu(event, () => onEvidence(picked, focusStage), { anchor: picked.evidence });
        } else openLinkedCitation(event);
      }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget) moreSelection.current = null;
        if (event.target === event.currentTarget && scrollKeys.has(event.key)) { finishWheelZoom(); releaseFrame(); }
        if (dismissCitationPick(event)) return;
        if (evidenceContextKey(event)) {
          if (!inline && event.target === event.currentTarget) {
            const picked = selectedText(true);
            if (picked) {
              const box = window.getSelection().getRangeAt(0).getBoundingClientRect();
              openEvidenceMenu(evidenceContextPosition(event, box), () => onEvidence(picked, focusStage, true), { anchor: picked.evidence });
            }
          } else openLinkedCitation(event, true);
          return;
        }
        if (evidenceShortcut(event) && !inline && event.target === event.currentTarget) {
          const picked = selectedText(true);
          if (picked) { event.preventDefault(); onEvidence(picked, focusStage, true); return; }
        }
        if (activeIssue && !inline && event.key === 'Escape' && event.target === event.currentTarget) {
          event.preventDefault();
          closeLayoutReview();
          return;
        }
        runLatexShortcut(event, pdfShortcutCommand, { scope: 'pdf', blocked: !allowPdfShortcuts });
        if (event.defaultPrevented) return;
        if ((!edit && !history.undo && !history.redo) || inline || (!event.ctrlKey && !event.metaKey) || event.altKey || event.target !== event.currentTarget) return;
        const key = event.key.toLowerCase();
        if (key !== 'z' && key !== 'y') return;
        event.preventDefault();
        history.change(key === 'y' || event.shiftKey ? 'redo' : 'undo');
      }}
      onPaste={(event) => onPaste(event, selectedText(), focusStage)}
      onDragEnter={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDrag(true); } }}
      onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDrag(false); }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer.files.length) deliver(Array.from(event.dataTransfer.files));
      }}>
      {data ? <div className="latex-paper-stack" style={{ minInlineSize: layout.widest, blockSize: layout.total }}>
        {renderedPages.map((item) => <PreviewPageSlot key={item.number} data={data} build={result} number={item.number} geometry={item} active={item.number === page} fresh={canMap} textActions={textActions}
            retainZoomRaster={liveData === data || liveFit} retainWheelText={liveData === data && viewZoom.wheel === true}
            paintScale={paintAtDisplayScale ? item.scale : previewScale(paintZoom, item.basis, paintMetrics)}
            quickEdit={quickEdit}
            edit={edit} locate={locate} layoutMarks={layoutMarks.get(item.number)} highlight={visibleHighlight?.page === item.number ? visibleHighlight : null}
            textHit={textHit?.number === item.number ? textHit : null} selectingFormat={mapping === 'format'}
            selectingCitation={citationPick} onFollow={goTo}
            inline={inline?.page === item.number ? inline : null} onInlineApply={onInlineApply} onInlineDismiss={dismissInline}
            onInlineTable={onInlineTable} onInlinePaste={onInlinePaste} onInlineLayout={onInlineLayout} onInlineFormula={onInlineFormula} onInlineSection={onInlineSection}
            onMeasure={measure} onPick={pickPageSource} onDrop={deliver}
            onHighlight={focusHighlight} onViewport={registerViewport} onShownDownload={showDownload} onPaintError={paintFailed} />)}
      </div> : result?.pdf && !error ? <div className="latex-preview-empty"><Loader>{t('正在打开 PDF…', 'Opening PDF…')}</Loader></div>
        : !error && <div className="latex-preview-empty">
          <div className="latex-empty-file"><FileText size={34} strokeWidth={1.2} /></div>
          <h3>{busy ? t('正在生成预览', 'Preparing preview') : t('编译后显示预览', 'Preview after compiling')}</h3>
          {!busy && onCompile && <Button variant="primary" onClick={() => { focusStage(); onCompile(); }}>{t('预览 PDF', 'Preview PDF')}</Button>}
          <p>{busy ? stage : t('也可把图片或表格拖到这里。', 'Drop an image or spreadsheet here to insert it.')}</p>
        </div>}
      {error && <div className="latex-stage-error" role="alert"><FailureMessage failure={error} /></div>}
      {drag && <div className="latex-drop-tip"><ArrowLeft size={17} />{t('松开以加入项目或插入素材', 'Drop to add files or insert an asset')}</div>}
    </div>
    <PdfSelectionTools stage={stageRef} read={selectedText} result={result} mapped={textActions}
      desktop={desktopToolbar} busy={busy} visible={paneVisible && allowPdfShortcuts && !drag && !locate &&
        !citationPick && !evidenceMenu && Boolean(onSelectionAction)}
      focusStage={focusStage} onAction={onSelectionAction} />
    <div ref={frameHost} className="latex-preview-frame" aria-hidden="true" />
    </div>
    {(navigation || reviewSearch) && (data || result?.pdf) && <PdfNavigation data={reviewStale ? null : liveData}
      key={reviewSearch ? 'review' : navigation} mode={reviewSearch ? 'search' : navigation}
      initialQuery={reviewSearch?.term} review={Boolean(reviewSearch)} openError={reviewStale
        ? t('源码版本已改变。请先编译当前稿件。', 'The source changed. Compile the current manuscript first.') : error}
      select={(number, term) => {
        if (reviewSearch && !onPublicationFind(true)) return;
        goTo(number);
        setTextHit(term ? { number, term } : null);
        setNavigation(null);
        focusStage();
      }} dismiss={() => {
        if (reviewSearch) { onPublicationFind(false); return; }
        setNavigation(null);
        if (navigation === 'search') focusFind();
        else if (desktopToolbar) focusMore();
        else focusBookmarks();
      }} />}
  </>;
}
