import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { FileText } from 'lucide-react';
import { Empty, Loader, number, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { bookmarkView } from './bookmarks.js';
import { paintInteractivePage, paintText } from './engine.js';
import { recordReaderPaint } from './entry-paint.js';
import { usePdfLinkSelection } from './PdfEvidenceSelection.jsx';
import { restorePdfPagePosition } from './page-position.js';
import { matchRectangles } from './reader-find.js';
import { pdfRectangleScrollOffset, viewportBox } from './viewport.js';
import './page-view.css';

export const preventPdfCopy = (event) => event.preventDefault();

export function pageLinkTitle(link, t) {
  if (link.label || link.href) return link.label || link.href;
  return link.targetPage ? t('跳到第 {page} 页', 'Jump to page {page}', { page: number(link.targetPage) }) :
    t('跳到文档中的位置', 'Jump to PDF destination');
}

function revealMatch(stage, paper, match) {
  const container = stage.getBoundingClientRect();
  const bounds = paper.getBoundingClientRect();
  const left = bounds.left + match.x - container.left;
  const top = bounds.top + match.y - container.top;
  const x = left < 0 || left + match.width > stage.clientWidth ? left + match.width / 2 - stage.clientWidth / 2 : 0;
  const y = top < 0 || top + match.height > stage.clientHeight ? top + match.height / 2 - stage.clientHeight / 2 : 0;
  if (x || y) stage.scrollBy(x, y);
}

export function usePdfStageArea(stageRef, frameRevision = 0) {
  const local = useRef(null);
  const scroll = stageRef ?? local;
  const [area, setArea] = useState({ width: 0, height: 0, frameRevision });
  useEffect(() => {
    const wrapper = scroll.current;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      const width = Math.floor(contentRect.width);
      // A hidden navigation pane reports a zero box while the painted paper is still mounted.
      if (!width) return;
      const style = getComputedStyle(wrapper);
      const inlineBorder = parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
      const blockInsets = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth) +
        parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      // Use the reserved vertical gutter to budget for a horizontal scrollbar even while the page paints.
      const gutter = Math.max(0, wrapper.offsetWidth - wrapper.clientWidth - inlineBorder);
      const next = {
        width: Math.floor(contentRect.width),
        height: Math.max(0, Math.floor(wrapper.offsetHeight - blockInsets - gutter)),
      };
      if (!next.width || !next.height) return;
      setArea((current) => current.width === next.width && current.height === next.height && current.frameRevision === frameRevision ?
        current : { ...next, frameRevision });
    });
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, [scroll, frameRevision]);
  return { scroll, area, frameReady: area.frameRevision === frameRevision };
}

export function PdfPageCanvas({ allowCopy, stageRef, zoomAnchor, onDimensions, frameRevision, ...props }) {
  const { scroll, area, frameReady } = usePdfStageArea(stageRef, frameRevision);
  const { page, zoom, destination, find } = props;
  const resetOrigin = useEffectEvent(() => {
    // The paper can reveal a match in the same commit that restores the narrow reading pane.
    if (!find?.length && zoomAnchor?.current?.zoom !== zoom) scroll.current.scrollTo(0, 0);
  });
  useLayoutEffect(() => {
    resetOrigin();
  }, [page, zoom, destination, area.width, zoomAnchor]);
  const restore = useCallback((number, paperHeight) => {
    onDimensions?.(number, paperHeight);
    const anchor = zoomAnchor?.current;
    if (frameReady && anchor?.page === number && anchor.zoom === zoom) {
      if (paperHeight) restorePdfPagePosition(scroll.current, anchor);
      zoomAnchor.current = null;
    }
  }, [onDimensions, scroll, zoom, zoomAnchor, frameReady]);
  return <div dir="ltr" className={'pane-scroll pdf-stage' + (allowCopy ? '' : ' pdf-copy-restricted')} ref={scroll}
    onWheel={zoomAnchor ? () => { zoomAnchor.current = null; } : undefined}
    onPointerDown={zoomAnchor ? () => { zoomAnchor.current = null; } : undefined}
    onCopy={allowCopy ? undefined : preventPdfCopy}>
    <PdfPagePaper {...props} area={area} scroll={scroll} onDimensions={restore} zoomAnchor={zoomAnchor} />
  </div>;
}

export function PdfPagePaper({ pdf, page, zoom, links, follow, destination, onDestinationReady, scaleRef, pickPoint, scroll, area,
  pixelLimit = 16_000_000, onDimensions, optionalContent, layerVersion, onPageImageLimit, markPoint, evidenceMark, find, findUnavailable, revealedFind, zoomAnchor }) {
  const { t, formatNumber } = useLanguage();
  const sheet = useRef(null);
  const startSelection = usePdfLinkSelection();
  const painted = useRef(null);
  const localFind = useRef(null);
  const revealed = revealedFind ?? localFind;
  const [pointControl, focusPoint] = useFocusRequest();
  const [rendered, setRendered] = useState(null);
  const [matched, setMatched] = useState(null);
  const { width, height } = area;
  const key = JSON.stringify([page, zoom, width, destination?.destination || zoom === 'page' || zoom === 'height' ? height : null]);
  const measured = rendered?.key === key && rendered.pdf === pdf && rendered.destination === destination;
  const keepPaper = zoomAnchor?.current?.page === page && zoomAnchor.current.zoom === zoom;
  const samePaper = (drawing) => drawing?.pdf === pdf && drawing.page === page && drawing.destination === destination &&
    drawing.zoom === zoom && drawing.width === width;
  const retained = (samePaper(rendered) || keepPaper && rendered?.pdf === pdf && rendered.page === page) && rendered.viewport;
  const result = measured || retained ? rendered : {};
  useEffect(() => () => {
    const canvas = painted.current?.canvas;
    if (canvas) canvas.width = canvas.height = 0;
    painted.current = null;
  }, []);
  useEffect(() => {
    if (onPageImageLimit) return () => onPageImageLimit(page, false);
  }, [onPageImageLimit, page]);
  useEffect(() => {
    if (!width) return;
    const previous = painted.current;
    const sameGeometry = previous?.key === key && previous.pdf === pdf && previous.destination === destination;
    const anchor = zoomAnchor?.current;
    const pendingZoom = anchor?.page === page && anchor.zoom === zoom && previous?.pdf === pdf && previous.page === page;
    if (previous && !sameGeometry && !pendingZoom && !samePaper(previous)) {
      previous.canvas.width = previous.canvas.height = 0;
      painted.current = null;
    }
    const control = new AbortController();
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    const layer = document.createElement('div');
    layer.className = 'textLayer';
    const paper = sheet.current;
    (async () => {
      const source = await pdf.page(page);
      control.signal.throwIfAborted();
      const base = source.getViewport({ scale: 1 });
      const fit = width / base.width;
      const fitHeight = Math.max(.01, height / base.height);
      const preferred = zoom === 'fit' ? fit : zoom === 'page' ? Math.min(fit, fitHeight) :
        zoom === 'height' ? fitHeight : Number(zoom) / 100;
      const view = bookmarkView(destination?.destination, base, width, Math.max(1, height), destination?.opening);
      const scale = Math.min(view.scale ?? destination?.inheritedScale ?? preferred, 6000 / Math.max(base.width, base.height),
        Math.sqrt(pixelLimit / (base.width * base.height)));
      const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(pixelLimit / (base.width * base.height * scale ** 2)));
      let omittedImage = false;
      const onImageLimit = onPageImageLimit && ((omitted) => { if (omitted) omittedImage = true; });
      const { viewport } = await paintInteractivePage(source, canvas, scale, ratio, control.signal, undefined, optionalContent, { onImageLimit });
      control.signal.throwIfAborted();
      if (scaleRef) scaleRef.current = scale;
      const drawing = { key, pdf, page, destination, zoom, width, viewport: sameGeometry ? previous.viewport : viewport,
        view: sameGeometry ? previous.view : view };
      // Keep the paper and its scroll extent mounted until the replacement bitmap is ready.
      paper.replaceChildren(canvas, layer);
      if (!optionalContent && !omittedImage) recordReaderPaint(canvas, pdf, page, source.ref, viewport);
      painted.current = { ...drawing, canvas };
      if (previous) previous.canvas.width = previous.canvas.height = 0;
      setRendered(drawing);
      onPageImageLimit?.(page, omittedImage);
      let textDivs = [];
      try { textDivs = await paintText(source, viewport, layer, control.signal); } catch { /* Keep the rendered page if its text layer fails. */ }
      if (findUnavailable && !control.signal.aborted) setRendered({ ...drawing, textDivs });
    })().catch((error) => {
      if (!control.signal.aborted && error.name !== 'AbortError') setRendered({ key, pdf, page, destination, error: error.message });
    });
    return () => {
      control.abort();
      if (painted.current?.canvas !== canvas) canvas.width = canvas.height = 0;
    };
  }, [pdf, page, zoom, width, key, destination, scaleRef, pixelLimit, optionalContent, layerVersion, onPageImageLimit, findUnavailable, zoomAnchor]);
  const choosing = Boolean(pickPoint);
  useLayoutEffect(() => { if (choosing && result.viewport) focusPoint(); }, [choosing, result.viewport, focusPoint]);
  useLayoutEffect(() => {
    if (!measured || !destination) return;
    let coordinates;
    if (result.viewport && result.view) {
      const { point } = result.view;
      const rectangle = destination.reviewRect ?? result.view.rectangle;
      if (rectangle) {
        const { clientWidth, clientHeight } = scroll.current;
        coordinates = pdfRectangleScrollOffset(result.viewport, rectangle, clientWidth, clientHeight);
      } else if (point) coordinates = result.viewport.convertToViewportPoint(...point).map((value) => value - 12);
    }
    const place = coordinates && (() => {
      const stage = scroll.current;
      const paper = sheet.current.getBoundingClientRect();
      const container = stage.getBoundingClientRect();
      stage.scrollBy(paper.left - container.left + coordinates[0], paper.top - container.top + coordinates[1]);
    });
    if (onDestinationReady) onDestinationReady(place);
    else place?.();
  }, [measured, result.viewport, result.view, destination, onDestinationReady]);
  useLayoutEffect(() => {
    if (evidenceMark?.page !== page || !result.viewport) return;
    const box = viewportBox(result.viewport, evidenceMark.bounds);
    if (!box) return;
    const stage = scroll.current;
    const wrap = sheet.current.parentElement;
    const dock = stage.closest('.reader-shell')?.querySelector('.pdf-reader-evidence .evidence-dock');
    function align() {
      const visible = stage.getBoundingClientRect();
      const cover = dock?.getBoundingClientRect();
      const open = cover?.width > 0 && cover.left - visible.left > 160 && cover.left < visible.right;
      const room = open ? visible.right - cover.left + 24 : 0;
      wrap.style.setProperty('--pdf-evidence-room', room + 'px');
      const paper = sheet.current.getBoundingClientRect();
      const left = paper.left + box.left;
      const top = paper.top + box.top;
      const right = open && top + box.height > cover.top && top < cover.bottom ? cover.left : visible.right;
      const x = left < visible.left || box.width > right - visible.left ? left - visible.left - 12 :
        left + box.width > right - 12 ? left + box.width - right + 12 : 0;
      const y = top < visible.top || top + box.height > visible.bottom ? top - visible.top - 12 : 0;
      stage.scrollBy(x, y);
    }
    align();
    const observer = dock && new ResizeObserver(align);
    if (observer) observer.observe(dock);
    return () => { observer?.disconnect(); wrap.style.removeProperty('--pdf-evidence-room'); };
  }, [evidenceMark, page, result.viewport, scroll]);
  useLayoutEffect(() => {
    if (!find?.length || !result.textDivs || !measured) {
      setMatched(null);
      return;
    }
    const stage = scroll.current;
    if (!stage?.clientWidth || !stage.clientHeight) return;
    const paper = sheet.current;
    const rectangles = matchRectangles(paper, result.textDivs, find);
    if (!rectangles.length) {
      findUnavailable?.();
      return;
    }
    setMatched({ find, textDivs: result.textDivs, rectangles });
    const previous = revealed.current;
    const keepPosition = previous?.find === find && previous.keepPosition;
    const viewChanged = previous?.viewport !== result.viewport || previous?.width !== stage.clientWidth || previous?.height !== stage.clientHeight;
    if (!keepPosition && (previous?.find !== find || viewChanged)) revealMatch(stage, paper, rectangles[0]);
    revealed.current = { find, viewport: result.viewport, width: stage.clientWidth, height: stage.clientHeight, keepPosition };
  }, [find, measured, result.textDivs, result.viewport, width, height, findUnavailable, scroll, revealed]);
  useLayoutEffect(() => {
    if (measured && (result.viewport || result.error)) onDimensions?.(page, result.viewport?.height ?? null);
  }, [onDimensions, page, measured, result.viewport, result.error]);
  const highlighted = result.viewport && viewportBox(result.viewport, destination?.reviewRect);
  const evidenceRects = evidenceMark?.page === page && result.viewport ?
    evidenceMark.rectangles.map((rect) => viewportBox(result.viewport, rect)).filter(Boolean) : [];
  const findRectangles = matched?.find === find && matched?.textDivs === result.textDivs ? matched?.rectangles : null;
  const marker = result.viewport && markPoint && result.viewport.convertToViewportPoint(...markPoint);
  return <>
    {!result.viewport && !result.error && <div className="pane-loading"><Loader>{t('正在绘制第 {page} 页…', 'Rendering page {page}…', { page })}</Loader></div>}
    {result.error && <Empty icon={FileText} title={t('无法显示本页', 'Page could not be rendered')}>{result.error}</Empty>}
    <div className="pdf-sheet-wrap" hidden={!result.viewport} onPointerDownCapture={startSelection}>
      <div className="pdf-sheet" ref={sheet} data-pdf-paper={page} aria-label={t('PDF 第 {page} 页', 'PDF page {page}', { page: formatNumber(page) })} />
      {marker && <span className="pdf-opening-point-mark" role="img" aria-label={t('起始位置', 'Starting point')}
        style={{ left: marker[0], top: marker[1] }} />}
      {result.viewport && pickPoint && <button ref={pointControl} className="pdf-opening-point-target" type="button"
        aria-label={t('在预览中选择起始位置', 'Choose the starting point on the preview')} onClick={(event) => {
          const paper = event.currentTarget.getBoundingClientRect();
          const x = event.detail ? (event.clientX - paper.left) * result.viewport.width / paper.width : result.viewport.width / 2;
          const y = event.detail ? (event.clientY - paper.top) * result.viewport.height / paper.height : result.viewport.height / 2;
          pickPoint(result.viewport.convertToPdfPoint(x, y).map((value) => Math.round(value * 100) / 100));
        }} />}
      {highlighted && <div className="pdf-signature-location" aria-hidden="true" style={highlighted} />}
      {evidenceRects.map((box, i) => <div className="pdf-evidence-mark" key={i} aria-hidden="true" style={box} />)}
      {findRectangles?.map(({ x, y, width, height }, index) => <span key={index} className="pdf-find-hit" aria-hidden="true"
        style={{ left: x, top: y, width, height }} />)}
      {result.viewport && links?.flatMap((link, index) => (link.areas ?? [link.rect]).map((rect, area) => {
        const style = viewportBox(result.viewport, rect);
        if (!style) return null;
        const key = index + ':' + area;
        const tabIndex = area > 0 ? -1 : undefined;
        const title = pageLinkTitle(link, t);
        return link.href ? <a key={key} className="pdf-link-overlay" style={style} href={link.href} target="_blank" rel="noopener noreferrer" tabIndex={tabIndex}
          aria-label={t('打开链接 {title}', 'Open link {title}', { title })} title={link.href} /> :
          <button key={key} type="button" className="pdf-link-overlay" style={style} tabIndex={tabIndex}
            aria-label={title} title={link.label || link.targetPage ? title : undefined} onClick={() => follow(link.dest)} />;
      }))}
    </div>
  </>;
}
