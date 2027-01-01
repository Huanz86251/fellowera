import { isCompositionKey } from '../../shared/keyboard.js';
import { Fragment, useEffect, useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Copy, FileWarning, Hand, Highlighter, MessageSquare, MousePointer2, Replace, Strikethrough, Underline, Waves, ZoomIn, ZoomOut } from 'lucide-react';
import { annotationKey, pageTransform } from '@embedpdf/engine';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Empty, IconButton, Loader, useBlobUrl } from '../../shared/ui.jsx';
import { readPdfPaperCenter, restorePdfPaperPosition } from '../page-position.js';
import { currentEditorEntryPaint } from '../entry-paint.js';
import { isPdfLink } from '../pdf-links.js';
import { editPaperSize, NearbyPaper, useEditPageFlow } from './PageFlow.jsx';
import { PageFormFields } from './FormFill.jsx';
import { isPhotoInput } from './photo-settings.js';
import { renderPageImage } from './preview.js';
import { annotationLabel, canMoveAnnotation as canMove, isReplacementCaret, quadCorners, reviewColor, reviewLabel, textAnchor, textSpan } from './review.js';
import { cancellable, pageKey } from './session.js';

const clamp = (number, max) => Math.max(0, Math.min(max, number));
const toggleField = (kind) => kind === 'checkbox' || kind === 'radio';
export const markIcons = { highlight: Highlighter, underline: Underline, strikeout: Strikethrough, squiggly: Waves };
const sameBox = (first, second) => ['x', 'y', 'width', 'height'].every((name) => Math.abs(first[name] - second[name]) < .01);
const arrowDirections = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const cancelArrow = (event) => event.key === 'Escape' ||
  (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z';
const translate = (bounds, dx, dy, picture) => ({ ...bounds,
  x: clamp(bounds.x + dx, picture.width - bounds.width), y: clamp(bounds.y + dy, picture.height - bounds.height) });
const zoomFactors = [.75, 1, 1.25, 1.6, 2, 2.5];

function stampScrollDelta(centre, size, available) {
  // Leave room for the corner handles without moving an already visible axis.
  if (size > available - 24) return centre - available / 2;
  const inset = size / 2 + 12;
  return centre - Math.max(inset, Math.min(available - inset, centre));
}

function boxBetween(from, through, square) {
  const dx = through.x - from.x;
  const dy = through.y - from.y;
  const side = Math.min(Math.abs(dx), Math.abs(dy));
  const width = square ? side : Math.abs(dx);
  const height = square ? side : Math.abs(dy);
  return { x: dx < 0 ? from.x - width : from.x, y: dy < 0 ? from.y - height : from.y, width, height };
}

function LinePreview({ line, points, picture, scale }) {
  const marker = useId();
  const [start, end] = points;
  const arrow = line.type === 'arrow';
  return <svg className="edit-ink-preview" aria-hidden="true" viewBox={'0 0 ' + picture.width + ' ' + picture.height}
    fill="none" stroke={line.color} strokeWidth={line.width * scale}>
    {arrow && <defs><marker id={marker} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
      <path d="M1 1 6 3.5 1 6" strokeWidth="1" strokeLinejoin="round" />
    </marker></defs>}
    <line x1={start.x} y1={start.y} x2={end.x} y2={end.y} markerEnd={arrow ? 'url(#' + marker + ')' : undefined} />
  </svg>;
}

function defaultBox(point, image, asset, mode, field) {
  const toggle = mode === 'form-place' && toggleField(field?.kind);
  const base = toggle ? .075 : mode === 'table' ? .74 : mode === 'image' ? asset?.initialWidth ?? .34 : ['text', 'form-place', 'certificate-box'].includes(mode) ? .46 : .35;
  const aspect = toggle ? 1 : mode === 'form-place' ? field?.multiline || field?.kind === 'listbox' ? 2.7 : 5.8 :
    mode === 'certificate-box' ? 3.4 : asset ? asset.width / asset.height : mode === 'text' ? 4.6 : 2.8;
  const width = Math.min(image.width * base, image.height * (mode === 'table' ? .73 : .44) * aspect);
  const height = width / aspect;
  return { x: clamp(point.x - width / 2, image.width - width), y: clamp(point.y - height / 2, image.height - height), width, height };
}

// A photo can be adjusted after the zoom or the active continuous page changes.
// Use a fraction of the displayed paper and the final image aspect ratio.
export function droppedImagePlacement(page, point, asset) {
  const transform = pageTransform(page, { rotation: page.rotation, viewport: { kind: 'scale', scale: 1 } });
  const center = { x: point.x * transform.width, y: point.y * transform.height };
  return { box: defaultBox(center, transform, asset, 'image'), transform };
}

// Bound always-mounted controls, not the marks a user can select.
const markControls = 160;
const pointModes = ['image', 'text', 'table', 'shape', 'highlight', 'form-place', 'certificate-box', 'link-box'];
const pageArtwork = (item) => item.subtype === 'page-image' || item.subtype === 'page-table';
const objectKey = (item) => pageArtwork(item) ? item.id : annotationKey(item.ref);
const resizeCorners = [[1, 1], [-1, -1], [1, -1], [-1, 1]];
const objectCorners = ['bottom-right', 'top-left', 'top-right', 'bottom-left'];

// On small marks, spread the grips outwards to leave room for dragging the centre.
// Keep their centres on the page. The resize still uses pointer deltas from the original box.
function gripPosition(start, length, side, pixels, rendered) {
  const edge = (start + (side > 0 ? length : 0)) / pixels;
  const spread = Math.max(0, 16 - length * rendered / pixels / 2);
  return Math.min(1, Math.max(0, edge + side * spread / rendered)) * 100 + '%';
}

const resizeKey = (item, [x, y]) => objectKey(item) + ':' + x + ':' + y;
const endpointKey = (item, endpoint) => objectKey(item) + ':' + endpoint;
const canAim = (item) => item.subtype === 'line' && item.linePoints && !item.rotation && !item.measure &&
  !item.captionEnabled && !item.leader && !item.intent && (!item.lineEndings?.start || item.lineEndings.start === 'none') &&
  (!item.lineEndings?.end || ['none', 'open-arrow'].includes(item.lineEndings.end));
const canResize = (item) => canMove(item) && (pageArtwork(item) || ['stamp', 'free-text', 'square', 'circle', 'widget', 'link'].includes(item.subtype));

function screenMark(picture, item) {
  return picture.stampBoxes?.get(objectKey(item)) ?? picture.transform.pageToPixels(item.rect);
}

function uprightMarkToPage(transform, native, original, rect) {
  // The anchor follows the page rotation. The appearance and its size axes stay upright.
  const anchor = ({ x, y }) => transform.pixelsToPage({ x, y, width: 0, height: 0 });
  const before = anchor(original);
  const after = anchor(rect);
  return { x: native.x + after.x - before.x, y: native.y + after.y - before.y,
    width: native.width * rect.width / original.width, height: native.height * rect.height / original.height };
}

function nativeMark(picture, item, rect) {
  const original = picture.stampBoxes?.get(objectKey(item));
  return original ? uprightMarkToPage(picture.transform, item.rect, original, rect) : picture.transform.pixelsToPage(rect);
}

function pictureScope(page) {
  const { left, bottom, right, top } = page.pdfCropBox ?? {};
  return [pageKey(page.ref), page.index, page.rotation, page.size.width, page.size.height, page.userUnit, left, bottom, right, top].join(':');
}

function releasePicture(urls, url) {
  if (urls.delete(url)) URL.revokeObjectURL(url);
}

function TextQuads({ picture, segments, find }) {
  return <svg className={'review-text-selection' + (find ? ' edit-find-hit' : '')} aria-hidden="true"
    viewBox={'0 0 ' + picture.width + ' ' + picture.height}>
    {segments.map(({ quad }, index) => <polygon key={index} points={quadCorners(quad)
      .map((point) => picture.transform.pageToPixels(point)).map(({ x, y }) => x + ',' + y).join(' ')} />)}
  </svg>;
}

function paperPosition(rect, picture) {
  return { left: rect.x / picture.width * 100 + '%', top: rect.y / picture.height * 100 + '%',
    width: rect.width / picture.width * 100 + '%', height: rect.height / picture.height * 100 + '%' };
}

// Keep passive form previews beside the navigation button, never inside it.
function NeighborDrafts({ row, fill }) {
  const { page, width, height, top } = row;
  if (!fill?.drafts.size || !fill.widgets.has(pageKey(page.ref))) return null;
  const transform = pageTransform(page, { rotation: page.rotation, viewport: { kind: 'scale', scale: 1 } });
  const picture = { width: transform.width, height: transform.height, transform };
  return <div className="edit-neighbor-drafts" style={{ top, width, height }}>
    <PageFormFields previewOnly fill={fill} page={page} picture={picture}
      pixelStyle={(rect) => paperPosition(rect, picture)} renderedWidth={width} />
  </div>;
}

export function Canvas({ doc, page, pages, continuous, pick, revision, frameTransition, entryPaint, preview, compatible, uprightStamps, annotations, selected, mode, asset, line, pathShape, zoom, fit, pan, busy, onSelect, onPlace, onDropImage, onMove, onLineChange, placementButton, reportScale,
  annotationsPending, markFocus, quickReview, markReview, copyOriginalText, noteOnSelection, replaceSelectedText, overlay, pen, onStroke, field, fieldMarkers = [], textLayout, textLayoutPending, textSelection, onTextSelection, previewTextSelection, onReviewPoint, reveal, viewRef, zoomRef, stampFrameRef,
  suggestions = [], detectionSelection, onSuggestion, fill, filling, pickFormDate, redactions = [], linkAreas = [], onEditLink, onEditTable, linkMotion = true }) {
  const { t, formatNumber } = useLanguage();
  const container = useRef(null);
  const sheet = useRef(null);
  const raster = useRef(null);
  const entryLayer = useRef(null);
  const zoomPosition = useRef(null);
  const shownStamp = useRef(null);
  const gesture = useRef(null);
  const focusAfterEdit = useRef(null);
  const nudging = useRef(null);
  useLayoutEffect(() => {
    if (markFocus) focusAfterEdit.current = markFocus;
  }, [markFocus]);
  const requested = useRef(null);
  const urls = useRef(new Set());
  const timing = useRef(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [frame, setFrame] = useState(null);
  const [entryExpired, setEntryExpired] = useState(false);
  const [failed, setFailed] = useState(null);
  const [outline, setOutline] = useState(null);
  const [drawing, setDrawing] = useState(null);
  const [vertices, setVertices] = useState([]);
  const canFinishPath = vertices.length >= (pathShape?.type === 'polyline' ? 2 : 3);
  function finishPath() {
    if (!canFinishPath || busy || !picture) return;
    onPlace({ vertices }, picture.transform);
    setVertices([]);
  }
  const [textDrag, setTextDrag] = useState(null);
  const { sideways, paperWidth, width: renderedWidth, height: renderedHeight } = editPaperSize(page, viewport, fit, zoom);
  const flow = useEditPageFlow({ container, pages, page, viewport, fit, zoom, continuous, pick, locked: busy, gesture });
  useLayoutEffect(() => {
    reportScale(viewport.width > 0 ? renderedWidth / paperWidth : null);
  }, [paperWidth, renderedWidth, reportScale, viewport.width]);
  const scope = pictureScope(page);
  const rendering = viewport.width >= 12 && viewport.height >= 12 && preview.ready && !preview.error;
  const request = useMemo(() => ({ doc, scope, revision, width: renderedWidth, rendering, alternate: preview.pdf, compatible, uprightStamps }),
    [doc, scope, revision, renderedWidth, rendering, preview.pdf, compatible, uprightStamps]);
  // A repainted page can keep its decoded image. Editing controls require the current frame.
  const previous = frame?.request;
  const afterRewrite = frameTransition?.after === doc && frameTransition.revision === revision &&
    frameTransition.before === previous?.doc && previous.revision === revision - 1;
  const held = previous?.scope === scope && (previous.doc === doc || afterRewrite) ? frame : null;
  const picture = held?.request === request ? held.picture : undefined;
  const previewError = failed?.request === request ? failed.error : preview.error;
  const showEntry = !entryExpired && !held && !previewError && fit === 'width' && zoom === 1 && currentEditorEntryPaint(entryPaint, doc, page, revision);
  useLayoutEffect(() => {
    if (!entryPaint) return;
    if (!showEntry) { entryPaint.release(); return; }
    if (entryPaint.signal.aborted) { setEntryExpired(true); return; }
    entryLayer.current.replaceChildren(entryPaint.canvas);
    const expired = () => setEntryExpired(true);
    entryPaint.signal.addEventListener('abort', expired, { once: true });
    return () => entryPaint.signal.removeEventListener('abort', expired);
  }, [entryPaint, showEntry]);
  const recent = timing.current;
  const comparable = recent?.doc === doc && recent.compatible === compatible && recent.staticStamps === Boolean(uprightStamps?.length) &&
    Math.abs(recent.width - renderedWidth) <= renderedWidth * .25 && Math.abs(recent.height - renderedHeight) <= renderedHeight * .25 &&
    performance.now() - recent.finishedAt < 30_000;
  const estimatedMs = comparable ? Math.max(1000, Math.min(8000, recent.elapsed)) : 3000;
  const assetUrl = useBlobUrl(mode === 'image' ? asset?.preview ?? asset?.blob : mode === 'table' ? asset?.preview : null);
  const placingImage = mode === 'image' && Boolean(asset);
  const selectingImage = mode === 'page-images';
  const selectingTable = mode === 'page-tables';
  const selectingArtwork = selectingImage || selectingTable;
  const selectingLink = mode === 'link-select';
  const canMoveObject = (item) => canMove(item) && (!selectingLink || linkMotion);
  const drafting = !selectingArtwork && !selectingLink && mode !== 'select' && mode !== 'scan' && mode !== 'forms';
  const replacingText = mode === 'replace-text' || mode === 'replace-paragraph';
  const selectingText = replacingText || mode === 'review-text' || mode === 'link-text';
  useImperativeHandle(zoomRef, () => (nextFit, nextZoom) => {
    const anchor = readPdfPaperCenter(container.current, raster.current);
    zoomPosition.current = anchor && { anchor, doc, scope, revision, reveal, fit: nextFit, zoom: nextZoom };
  }, [doc, scope, revision, reveal]);
  // A zoom repaint keeps the same page geometry. Map the visible sheet's
  // normalized position through the held raster only for this exact revision.
  const viewFrame = held && held.request.doc === doc && held.request.revision === revision ? held.picture : null;
  useImperativeHandle(viewRef, () => () => {
    if (!viewFrame || !sheet.current) return null;
    const visible = container.current.getBoundingClientRect();
    const paper = sheet.current.getBoundingClientRect();
    if (!paper.width || !paper.height) return null;
    const x = clamp((visible.left - paper.left) * viewFrame.width / paper.width, viewFrame.width);
    const y = clamp((visible.top - paper.top) * viewFrame.height / paper.height, viewFrame.height);
    const point = viewFrame.transform.pixelsToPage({ x, y, width: 0, height: 0 });
    // PDFium reports page dimensions in default user space. The reader applies UserUnit at scale one.
    const physicalWidth = (sideways ? page.size.height : page.size.width) * (page.userUnit || 1);
    return { kind: 'xyz', page: page.ref, x: point.x, y: point.y, zoom: paper.width / physicalWidth };
  }, [viewFrame, page, sideways]);
  useImperativeHandle(stampFrameRef, () => (item, transform) => {
    if (!picture) return previewError ? null : undefined;
    const drawn = picture.stampBoxes?.get(objectKey(item));
    if (!drawn) return null;
    const sx = transform.width / picture.width;
    const sy = transform.height / picture.height;
    const rect = { x: drawn.x * sx, y: drawn.y * sy, width: drawn.width * sx, height: drawn.height * sy };
    return { rect, toPage: (next) => uprightMarkToPage(transform, item.rect, rect, next) };
  }, [picture, previewError]);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) => setViewport({ width: Math.floor(contentRect.width), height: Math.floor(contentRect.height) }));
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    requested.current = request;
    return () => { requested.current = null; };
  }, [request]);
  useEffect(() => {
    const active = urls.current;
    return () => {
      for (const url of active) URL.revokeObjectURL(url);
      active.clear();
    };
  }, []);
  useEffect(() => {
    if (frame && !held) setFrame(null);
    if (frame) return () => releasePicture(urls.current, frame.url);
  }, [frame, held]);
  const waitingForScroll = flow.moving && !held && !reveal;
  useEffect(() => {
    if (!request.rendering || waitingForScroll) return;
    const controller = new AbortController();
    const { signal } = controller;
    const started = performance.now();
    const current = () => !signal.aborted && requested.current === request;
    (async () => {
      let url, accepted = false;
      try {
        const result = await renderPageImage(request.doc, page, request.width, signal, request.alternate,
          { compatible: request.compatible, uprightStamps: request.uprightStamps });
        if (!current()) return;
        url = URL.createObjectURL(result.blob);
        urls.current.add(url);
        const image = new Image();
        image.src = url;
        await cancellable(image.decode(), signal);
        if (!current()) return;
        const finishedAt = performance.now();
        timing.current = { doc: request.doc, width: request.width, height: renderedHeight, compatible: request.compatible,
          staticStamps: Boolean(request.uprightStamps?.length), finishedAt, elapsed: finishedAt - started };
        accepted = true;
        setFrame({ request, picture: result, url });
      } catch (error) {
        if (current()) setFailed({ request, error: error.message });
      } finally {
        if (url && !accepted) releasePicture(urls.current, url);
      }
    })();
    return () => controller.abort();
  }, [request, waitingForScroll]);
  useLayoutEffect(() => {
    gesture.current = null;
    setOutline(null);
    setDrawing(null);
    setTextDrag(null);
    setVertices([]);
  }, [request, mode, pan, line?.type, pathShape?.type]);
  useLayoutEffect(() => {
    if (busy || !picture || !focusAfterEdit.current || !sheet.current) return;
    const { key, sizing, pointer, pasteOrigin } = focusAfterEdit.current;
    // A toolbar control or page thumbnail can retain focus through a paste.
    // Hand off from that control, but respect a later keyboard or pointer move.
    const active = document.activeElement;
    if (key !== null && !pointer && active !== document.body &&
        (pasteOrigin ? active !== pasteOrigin : !sheet.current.contains(active))) {
      focusAfterEdit.current = null;
      return;
    }
    const node = key === null ? sheet.current : [...sheet.current.querySelectorAll(sizing ? '[data-resize-key]' : '[data-object-key]')]
      .find((control) => (sizing ? control.dataset.resizeKey : control.dataset.objectKey) === key);
    if (node && !node.disabled) {
      node.focus({ preventScroll: true });
      if (window.document.activeElement === node) focusAfterEdit.current = null;
    }
  }, [picture, annotations, busy, linkMotion, markFocus, selected]);
  useLayoutEffect(() => {
    const pending = zoomPosition.current;
    if (pending) {
      if (pending.doc === doc && pending.scope === scope && pending.revision === revision && pending.reveal === reveal &&
          pending.fit === fit && pending.zoom === zoom && raster.current) {
        const stage = container.current;
        const { scrollLeft, scrollTop } = stage;
        // The held raster resizes immediately. Allow new scrolling to take over before the decoded raster replaces it.
        if (!pending.scroll || Math.abs(scrollLeft - pending.scroll[0]) <= 1 && Math.abs(scrollTop - pending.scroll[1]) <= 1) {
          restorePdfPaperPosition(stage, raster.current, pending.anchor);
          pending.scroll = [stage.scrollLeft, stage.scrollTop];
        }
        if (picture) zoomPosition.current = null;
        return;
      }
      zoomPosition.current = null;
    }
    if (!picture || !reveal || !sheet.current) return;
    const stage = container.current;
    const paper = sheet.current.getBoundingClientRect();
    const viewport = stage.getBoundingClientRect();
    const target = picture.transform.pageToPixels(reveal);
    const x = paper.left - viewport.left + (target.x + target.width / 2) * paper.width / picture.width;
    const y = paper.top - viewport.top + (target.y + target.height / 2) * paper.height / picture.height;
    if (reveal.align === 'stamp') {
      if (shownStamp.current === reveal) return;
      shownStamp.current = reveal;
      stage.scrollBy(stampScrollDelta(x, target.width * paper.width / picture.width, stage.clientWidth),
        stampScrollDelta(y, target.height * paper.height / picture.height, stage.clientHeight));
      return;
    }
    if (reveal.align === 'start') { stage.scrollBy(x - 12, y - 12); return; }
    if (x < 20 || y < 20 || x > stage.clientWidth - 20 || y > stage.clientHeight - 20) {
      stage.scrollBy(x - stage.clientWidth / 2, y - stage.clientHeight / 2);
    }
  }, [picture, reveal, doc, scope, revision, fit, zoom, renderedWidth, previewError]);

  const [dropPage, setDropPage] = useState(null);
  function imageDrop(page) {
    if (!onDropImage || busy) return;
    function hover(event) {
      const files = Array.from(event.dataTransfer.items).filter((item) => item.kind === 'file');
      if (files.length !== 1 || !isPhotoInput(files[0])) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setDropPage(page);
    }
    return {
      'data-file-drop': '',
      'data-image-drop': dropPage === page ? t('插入图片', 'Insert image') : undefined,
      onDragEnter: hover, onDragOver: hover,
      onDragLeave(event) {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setDropPage((target) => target === page ? null : target);
        }
      },
      onDrop(event) {
        setDropPage(null);
        const files = event.dataTransfer.files;
        if (files.length !== 1 || !isPhotoInput(files[0])) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        event.preventDefault();
        event.stopPropagation();
        onDropImage(files[0], page, {
          x: clamp((event.clientX - bounds.left) / bounds.width, 1),
          y: clamp((event.clientY - bounds.top) / bounds.height, 1),
        });
      },
    };
  }
  function point(event) {
    const box = sheet.current.getBoundingClientRect();
    return {
      x: clamp((event.clientX - box.x) * picture.width / box.width, picture.width),
      y: clamp((event.clientY - box.y) * picture.height / box.height, picture.height),
    };
  }
  function down(event, item, corner = null, endpoint = null) {
    if (!picture || busy || event.button !== 0) return;
    pendingPoint.current = null;
    if (pan) {
      if (event.pointerType === 'touch') return;
      const { scrollLeft, scrollTop } = container.current;
      gesture.current = { pointer: event.pointerId, pan: { scrollLeft, scrollTop, x: event.clientX, y: event.clientY } };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (mode === 'select' && !corner && !endpoint && targets.length > markControls && (!item || objectKey(item) !== selected)) {
      // Later annotations paint above earlier ones. Only hit-test overflow on press,
      // and keep using the existing gesture path for moves and rotation.
      const hit = point(event);
      for (let i = targets.length - 1; i >= markControls; i--) {
        const box = screenMark(picture, targets[i]);
        if (hit.x < box.x || hit.y < box.y || hit.x > box.x + box.width || hit.y > box.y + box.height) continue;
        item = targets[i];
        event.preventDefault();
        focusAfterEdit.current = { key: objectKey(item), pointer: true };
        break;
      }
    }
    if (item) {
      event.stopPropagation();
      if (!endpoint) onSelect(item);
      if (!canMoveObject(item)) return;
    }
    if (!item && !drafting) {
      onSelect(null);
      if (!quickReview) return;
    }
    const start = point(event);
    if (selectingText || quickReview && !item) {
      const anchor = textAnchor(textLayout, picture.transform.pixelsToPage(start));
      if (anchor == null) return;
      onTextSelection(null);
      gesture.current = { start, anchor, pointer: event.pointerId };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    const bounds = item ? screenMark(picture, item) : null;
    const stroke = mode === 'ink' && !item ? [start] : null;
    gesture.current = { start, bounds, item, stroke, corner, endpoint, pointer: event.pointerId };
    if (stroke) setDrawing(stroke);
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function rectangle(current, through, proportional = false) {
    if (!current.bounds) return boxBetween(current.start, through, mode === 'form-place' && toggleField(field?.kind));
    const { bounds, start } = current;
    const dx = through.x - start.x;
    const dy = through.y - start.y;
    if (!current.corner) return translate(bounds, dx, dy, picture);
    const [sideX, sideY] = current.corner;
    const fixedX = sideX < 0 ? bounds.x + bounds.width : bounds.x;
    const fixedY = sideY < 0 ? bounds.y + bounds.height : bounds.y;
    const maxWidth = Math.max(0, sideX < 0 ? fixedX : picture.width - fixedX);
    const maxHeight = Math.max(0, sideY < 0 ? fixedY : picture.height - fixedY);
    let width = Math.min(maxWidth, Math.max(8, bounds.width + sideX * dx));
    let height = Math.min(maxHeight, Math.max(8, bounds.height + sideY * dy));
    if (proportional || current.item.subtype === 'stamp' || pageArtwork(current.item) || toggleField(current.item.fieldKind)) {
      const horizontal = sideX * dx / bounds.width;
      const vertical = sideY * dy / bounds.height;
      const change = Math.abs(horizontal) > Math.abs(vertical) ? horizontal : vertical;
      const maximum = Math.min(maxWidth / bounds.width, maxHeight / bounds.height);
      const scale = Math.min(maximum, Math.max(Math.min(maximum, 8 / Math.min(bounds.width, bounds.height)), 1 + change));
      width = bounds.width * scale;
      height = bounds.height * scale;
    }
    return { x: sideX < 0 ? fixedX - width : fixedX, y: sideY < 0 ? fixedY - height : fixedY, width, height };
  }
  function queueMove(item, original, rect) {
    let operation = nudging.current;
    if (!operation) {
      let complete;
      const target = new Promise((resolve) => { complete = resolve; });
      operation = { key: objectKey(item), doc, scope, revision, picture, rect, finish(cancel) {
        clearTimeout(operation.timer);
        setOutline(null);
        if (cancel || sameBox(operation.rect, original)) {
          nudging.current = null;
          complete(null);
          return;
        }
        // Keep the submitted position until its revision has supplied a new button and transform.
        operation.sent = operation.rect;
        complete(nativeMark(picture, item, operation.sent));
      } };
      nudging.current = operation;
      onMove(item, null, false, target);
    }
    operation.rect = rect;
    setOutline(rect);
    clearTimeout(operation.timer);
    operation.timer = setTimeout(() => operation.finish(false), 300);
  }
  // A revision temporarily removes the focused button. Retain only the next clamped
  // position, including direction changes at a page edge, instead of a list of key events.
  const duringMove = useEffectEvent((event) => {
    const operation = nudging.current;
    if (!operation?.sent || event.defaultPrevented || isCompositionKey(event) || event.altKey ||
        event.target !== document.body && event.target.dataset?.objectKey !== operation.key ||
        document.querySelector('dialog[open]')) return;
    if (cancelArrow(event) && !sameBox(operation.rect, operation.sent)) {
      event.preventDefault();
      operation.rect = operation.sent;
      return;
    }
    const direction = arrowDirections[event.key];
    if (!direction || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const step = operation.picture.width / (sideways ? page.size.height : page.size.width) * (event.shiftKey ? 10 : 1);
    operation.rect = translate(operation.rect, direction[0] * step, direction[1] * step, operation.picture);
  });
  useLayoutEffect(() => {
    window.addEventListener('keydown', duringMove, true);
    return () => {
      window.removeEventListener('keydown', duringMove, true);
      const operation = nudging.current;
      if (operation && !operation.sent) operation.finish(true);
    };
  }, []);
  useLayoutEffect(() => {
    const operation = nudging.current;
    if (!operation?.sent) return;
    if (operation.doc !== doc || operation.scope !== scope || operation.key !== selected || mode !== 'select' ||
        pan || previewError || revision > operation.revision + 1 || !busy && revision === operation.revision) {
      nudging.current = null;
      return;
    }
    if (busy || !picture || annotationsPending || revision !== operation.revision + 1) return;
    const item = annotations.find((mark) => objectKey(mark) === operation.key);
    nudging.current = null;
    if (!item || sameBox(operation.rect, operation.sent) || !canMoveObject(item)) return;
    const original = screenMark(picture, item);
    const scale = picture.width / operation.picture.width;
    const rect = translate(original, (operation.rect.x - operation.sent.x) * scale,
      (operation.rect.y - operation.sent.y) * scale, picture);
    if (sameBox(original, rect)) return;
    if (document.activeElement?.dataset?.objectKey === operation.key) focusAfterEdit.current = { key: operation.key };
    queueMove(item, original, rect);
  }, [doc, scope, selected, mode, pan, previewError, busy, revision, picture, annotations, annotationsPending]);
  function arrow(event, item, corner = null) {
    const direction = arrowDirections[event.key];
    const key = corner ? resizeKey(item, corner) : objectKey(item);
    const pending = nudging.current;
    if (event.defaultPrevented || isCompositionKey(event) || pending?.sent) return;
    if (pending?.key === key && cancelArrow(event)) {
      event.preventDefault();
      pending.finish(true);
      return;
    }
    if (!picture || !direction || event.ctrlKey || event.metaKey || event.altKey || busy && pending?.key !== key ||
        !canMoveObject(item) || selected !== objectKey(item)) return;
    event.preventDefault();
    const step = picture.width / (sideways ? page.size.height : page.size.width) * (event.shiftKey ? 10 : 1);
    const original = screenMark(picture, item);
    const bounds = pending?.rect ?? original;
    const rect = rectangle({ bounds, start: { x: 0, y: 0 }, item, corner }, { x: direction[0] * step, y: direction[1] * step });
    if (sameBox(rect, bounds)) return;
    focusAfterEdit.current = { key, sizing: Boolean(corner) };
    if (corner || selectingArtwork || selectingLink || item.subtype === 'widget') {
      onMove(item, nativeMark(picture, item, rect), Boolean(corner));
      return;
    }
    queueMove(item, original, rect);
  }
  function aim(item, endpoint, dx, dy, preview = false) {
    const points = item.linePoints;
    const original = picture.transform.pageToPixels(points[endpoint]);
    const next = { x: clamp(original.x + dx, picture.width), y: clamp(original.y + dy, picture.height) };
    if (preview) {
      const pixels = ['start', 'end'].map((key) => key === endpoint ? next : picture.transform.pageToPixels(points[key]));
      setDrawing({ key: objectKey(item), points: pixels, line: {
        type: item.lineEndings?.end === 'open-arrow' ? 'arrow' : 'line',
        color: item.color || '#258656', width: item.strokeWidth || 1,
      } });
      return;
    }
    const other = picture.transform.pageToPixels(points[endpoint === 'start' ? 'end' : 'start']);
    if (Math.hypot(original.x - next.x, original.y - next.y) < .01 || Math.hypot(other.x - next.x, other.y - next.y) < .01) return;
    // Write only native endpoints. A simultaneous rectangle change would translate the fixed point.
    focusAfterEdit.current = { key: endpointKey(item, endpoint), sizing: true };
    onLineChange(item, { ...points, [endpoint]: picture.transform.pixelsToPage(next) });
  }
  function aimKey(event, item, endpoint) {
    if (event.defaultPrevented || isCompositionKey(event) || busy) return;
    if (event.key === 'Escape' && gesture.current?.endpoint) {
      event.preventDefault();
      gesture.current = null;
      setDrawing(null);
      return;
    }
    const direction = arrowDirections[event.key];
    if (!direction || event.ctrlKey || event.metaKey || event.altKey || gesture.current) return;
    event.preventDefault();
    const step = picture.width / (sideways ? page.size.height : page.size.width) * (event.shiftKey ? 10 : 1);
    aim(item, endpoint, direction[0] * step, direction[1] * step);
  }
  function move(event) {
    if (!picture) return;
    if (!gesture.current && mode === 'table' && !pan && !busy && event.pointerType !== 'touch') {
      setOutline(defaultBox(point(event), picture, asset, mode, field));
      return;
    }
    if (gesture.current?.pointer !== event.pointerId) return;
    const held = gesture.current.pan;
    if (held) {
      container.current.scrollTo(held.scrollLeft + held.x - event.clientX, held.scrollTop + held.y - event.clientY);
      return;
    }
    if (gesture.current.anchor != null && textLayout) {
      const span = selectedText(gesture.current, point(event), false);
      if (span) {
        gesture.current.span = span;
        setTextDrag(previewTextSelection ? previewTextSelection(span) : span);
      }
      return;
    }
    if (mode === 'review-note') return;
    if (gesture.current.stroke) {
      const points = gesture.current.stroke;
      if (points.length >= 3500) return;
      const events = event.nativeEvent.getCoalescedEvents?.();
      for (const entry of events?.length ? events : [event]) {
        const next = point(entry);
        if (Math.hypot(next.x - points.at(-1).x, next.y - points.at(-1).y) >= 0.9) points.push(next);
      }
      setDrawing(points.slice());
      return;
    }
    const { item, endpoint, start } = gesture.current;
    if (endpoint) {
      const through = point(event);
      aim(item, endpoint, through.x - start.x, through.y - start.y, true);
      return;
    }
    if (line) {
      setDrawing({ line, points: [start, point(event)] });
      return;
    }
    const rect = rectangle(gesture.current, point(event), event.shiftKey);
    setOutline(rect);
  }
  function selectedText(current, through, tap) {
    const target = picture.transform.pixelsToPage(through);
    const span = textSpan(textLayout, current.anchor, target, tap, mode === 'replace-text');
    if (span && !tap && mode === 'replace-paragraph') {
      span.paragraphEnds = [current.anchor, current.anchor === span.start ? span.start + span.count - 1 : span.start];
    }
    return span;
  }
  function end(event) {
    const current = gesture.current;
    if (current?.pointer !== event.pointerId) return;
    gesture.current = null;
    setOutline(null);
    setDrawing(null);
    setTextDrag(null);
    if (current.pan) { flow.onScroll(); return; }
    if (!picture || event.type === 'pointercancel') return;
    const through = point(event);
    const delta = Math.hypot(through.x - current.start.x, through.y - current.start.y);
    if (current.anchor != null && textLayout) {
      const span = selectedText(current, through, delta < 4);
      onTextSelection(span ?? current.span ?? null);
      return;
    }
    if (mode === 'review-note') { onReviewPoint(picture.transform.pixelsToPage(through)); return; }
    if (current.endpoint) {
      if (!busy && current.item && selected === objectKey(current.item) && onLineChange && delta > 1) {
        aim(current.item, current.endpoint, through.x - current.start.x, through.y - current.start.y);
      }
      return;
    }
    if (current.item) {
      if (delta > 4) onMove(current.item, nativeMark(picture, current.item, rectangle(current, through, event.shiftKey)), Boolean(current.corner));
      return;
    }
    if (current.stroke) {
      const points = [...current.stroke, through];
      if (points.length === 2 && Math.hypot(points[0].x - through.x, points[0].y - through.y) < .5) {
        points[1] = { x: clamp(through.x + (through.x < picture.width / 2 ? 1 : -1), picture.width), y: through.y };
      }
      onStroke(points.map((item) => picture.transform.pixelsToPage(item)));
      return;
    }
    if (pathShape && (vertices.length || delta < 4)) {
      const near = (p) => p && Math.hypot(p.x - through.x, p.y - through.y) * renderedWidth / picture.width < 6;
      if (near(vertices.at(-1)) || (pathShape.type !== 'polyline' && near(vertices[0]))) return finishPath();
      setVertices([...vertices, through]);
      return;
    }
    placeBox(current.start, through);
  }
  function placeBox(start, through) {
    if (line) {
      // Preserve drag direction, including purely horizontal and vertical strokes.
      if (Math.hypot(through.x - start.x, through.y - start.y) < 4) {
        const box = defaultBox(through, picture, null, 'shape');
        start = { x: box.x, y: box.y + box.height / 2 };
        through = { x: box.x + box.width, y: start.y };
      }
      return onPlace({ start, end: through }, picture.transform);
    }
    const drawn = rectangle({ start }, through);
    const box = drawn.width > 10 && drawn.height > 10 ? drawn :
      pointModes.includes(mode) ? defaultBox(through, picture, asset, mode, field) : null;
    if (box) onPlace(box === drawn && mode === 'shape' ? { ...box, tip: start } : box, picture.transform, box !== drawn);
  }
  const pixelStyle = (rect) => paperPosition(rect, picture);
  function placeAtCenter() {
    // Centering an image needs the page geometry, which stays available during a repaint.
    const transform = placingImage
      ? pageTransform(page, { rotation: page.rotation, viewport: { kind: 'scale', scale: 1 } })
      : picture.transform;
    const box = placingImage ? transform : picture;
    const center = { x: box.width * .5, y: box.height * .45 };
    if (line) return placeBox(center, center);
    onPlace(defaultBox(center, box, asset, mode, field), transform, true);
  }
  // An adjacent preview can select a page immediately. Commit a point only
  // through its own decoded transform and only while the original tool is active.
  const pendingPoint = useRef(null);
  function visitPaper(target, placement) {
    if (busy || gesture.current) return;
    const text = selectingText || quickReview;
    if (!pan && placement && (text || pointModes.includes(mode) || mode === 'review-note')) {
      pendingPoint.current = { doc, target, mode, revision, text, ...placement };
    }
    flow.activate(target);
  }
  useEffect(() => {
    const point = pendingPoint.current;
    if (!point) return;
    if (point.doc !== doc || point.target !== page || point.mode !== mode || point.revision !== revision ||
        pan || busy || previewError) { pendingPoint.current = null; return; }
    if (!picture || point.text && textLayoutPending) return;
    pendingPoint.current = null;
    const pixel = ({ x, y }) => ({ x: x * picture.width, y: y * picture.height });
    const through = pixel(point.end);
    const start = pixel(point.start);
    if (point.text) {
      if (!selectingText && !quickReview) return;
      const anchor = textAnchor(textLayout, picture.transform.pixelsToPage(start));
      const tap = Math.hypot(through.x - start.x, through.y - start.y) < 4;
      onTextSelection(anchor == null ? null : selectedText({ anchor }, through, tap));
    } else if (mode === 'review-note') onReviewPoint(picture.transform.pixelsToPage(through));
    else placeBox(start, through);
  }, [picture, previewError, page, doc, revision, mode, pan, busy, textLayout, textLayoutPending, quickReview]);
  const targets = !pan && (mode === 'select' || selectingArtwork || selectingLink) ?
    annotations.filter((item) => (selectingLink ? isPdfLink(item) : !item.reply && !['link', 'popup'].includes(item.subtype)) &&
      !(isReplacementCaret(item) && (item.noView || item.hidden)) &&
      item.rect.width > 0 && item.rect.height > 0) : [];
  const visible = targets.slice(0, markControls);
  if (selected && !visible.some((item) => objectKey(item) === selected)) {
    const active = targets.find((item) => objectKey(item) === selected);
    if (active) visible.push(active);
  }
  const quickAnchor = picture && quickReview && !pan && !textDrag && textSelection?.segments.at(-1)?.quad;
  const quickBar = useRef(null);
  useLayoutEffect(() => {
    if (!quickAnchor) return;
    const paper = sheet.current.getBoundingClientRect();
    const stage = container.current.getBoundingClientRect();
    const bar = quickBar.current;
    const anchor = picture.transform.pageToPixels(quickAnchor.lowerRight);
    const left = Math.max(0, stage.left - paper.left);
    const right = Math.min(paper.right, stage.right) - paper.left;
    const bottom = Math.min(paper.bottom, stage.bottom) - paper.top;
    const x = anchor.x * paper.width / picture.width - bar.offsetWidth / 2;
    const below = anchor.y * paper.height / picture.height + 5;
    const above = picture.transform.pageToPixels(quickAnchor.upperRight).y * paper.height / picture.height - bar.offsetHeight - 5;
    bar.style.left = Math.max(left, Math.min(x, right - bar.offsetWidth - 2)) + 'px';
    bar.style.top = Math.max(0, below + bar.offsetHeight + 2 > bottom ? above : below) + 'px';
  }, [quickAnchor, picture, renderedWidth, renderedHeight]);
  return <div dir="ltr" className="edit-stage" ref={container} onScroll={flow.onScroll}>
    <div className="edit-paper-run" data-continuous={flow.row ? true : undefined} style={{ height: flow.height }}>
    {flow.visible.map((row) => (row.page !== page || !held && !showEntry && !previewError) &&
      <Fragment key={pageKey(row.page.ref)}>
        <NearbyPaper row={row} doc={doc} revision={revision}
          initialBlob={previous?.doc === doc && previous.revision === revision && previous.scope === pictureScope(row.page) ? frame.picture.blob : null}
          preview={preview} onVisit={visitPaper} disabled={busy} imageDrop={imageDrop(row.page)} />
        <NeighborDrafts row={row} fill={fill} />
      </Fragment>)}
    <div className="edit-current-paper" data-pending={(!held && !previewError) || undefined} style={flow.row ? { top: flow.row.top, width: renderedWidth, height: renderedHeight } : undefined}>
    {showEntry && <div className="edit-entry-paint" ref={entryLayer} aria-hidden="true" />}
    {!held && !previewError && <div className={showEntry || waitingForScroll ? 'sr-only' : 'edit-loading'}><Loader estimatedMs={estimatedMs}>{t('正在绘制预览…', 'Rendering preview…')}</Loader></div>}
    {previewError && <Empty icon={FileWarning} title={t('无法预览此页', 'Page preview unavailable')}>{previewError}</Empty>}
    {held && !previewError && <div className={'edit-sheet' + (picture ? ' mode-' + (pan ? 'pan' : mode) : '')} ref={sheet} tabIndex={-1} {...imageDrop(page)}
      style={{ width: renderedWidth, height: flow.row ? renderedHeight : undefined, aspectRatio: held.picture.width + ' / ' + held.picture.height }} aria-busy={!picture}
      aria-label={t('PDF 编辑画布', 'PDF edit canvas')} onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
      onPointerLeave={mode === 'table' ? () => { if (!gesture.current) setOutline(null); } : undefined}>
      <img ref={raster} draggable={false} src={held.url} alt={t('第 {page} 页预览', 'Preview of page {page}', { page: formatNumber(page.index + 1) })} />
      {picture && <>
      {pathShape && vertices.length > 0 && <svg className="edit-ink-preview" aria-hidden="true"
        viewBox={'0 0 ' + picture.width + ' ' + picture.height} stroke={pathShape.color} fill="none"
        strokeWidth={pathShape.width * picture.width / (sideways ? page.size.height : page.size.width)}>
        <polyline points={vertices.map((p) => p.x + ',' + p.y).join(' ')} />
        {canFinishPath && pathShape.type !== 'polyline' && <line x1={vertices.at(-1).x} y1={vertices.at(-1).y}
          x2={vertices[0].x} y2={vertices[0].y} strokeDasharray="5 4" />}
        {vertices.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={4 * picture.width / renderedWidth} fill="white" />)}
      </svg>}
      {drawing?.line && <LinePreview line={drawing.line} points={drawing.points} picture={picture}
        scale={picture.width / (sideways ? page.size.height : page.size.width)} />}
      {mode === 'ink' && <svg className="edit-ink-preview" aria-hidden="true" viewBox={'0 0 ' + picture.width + ' ' + picture.height}
        fill="none" stroke={pen.color} strokeLinecap="round" strokeLinejoin="round"
        strokeWidth={pen.width * picture.width / (sideways ? page.size.height : page.size.width)}>
        {pen.strokes.map((line, index) => <polyline key={index} points={line.map((p) => {
          const point = picture.transform.pageToPixels(p);
          return point.x + ',' + point.y;
        }).join(' ')} />)}
        {Array.isArray(drawing) && <polyline points={drawing.map(({ x, y }) => x + ',' + y).join(' ')} />}
      </svg>}
      {reveal?.findSegments && <TextQuads picture={picture} segments={reveal.findSegments} find />}
      {(selectingText || quickReview) && (textDrag || textSelection) &&
        <TextQuads picture={picture} segments={(textDrag ?? textSelection).segments} />}
      {quickAnchor && <div className="edit-quick-mark" ref={quickBar} role="group" aria-label={t('标记原文', 'Mark text')}
        onPointerDown={(event) => event.stopPropagation()}>
        {Object.entries(markIcons).map(([kind, icon]) => <IconButton key={kind} icon={icon} label={reviewLabel(kind, t)}
          disabled={busy} onClick={() => markReview(kind, reviewColor(kind))} />)}
        {replaceSelectedText && <IconButton icon={Replace} label={t('替换文字', 'Replace text')} disabled={busy} onClick={replaceSelectedText} />}
        {copyOriginalText && <IconButton icon={Copy} label={t('复制原文', 'Copy original text')} aria-keyshortcuts="Control+c Meta+c"
          disabled={busy} onClick={copyOriginalText} />}
        {noteOnSelection && <IconButton icon={MessageSquare} label={reviewLabel('text', t)} disabled={busy} onClick={noteOnSelection} />}
      </div>}
      {redactions.length > 0 && <svg className="redaction-zones" aria-hidden="true" viewBox={'0 0 ' + picture.width + ' ' + picture.height}>
        {redactions.map(({ id, box, quad, active, candidate }) => {
          const rect = picture.transform.pageToPixels(box);
          const style = { 'data-active': active || undefined, 'data-candidate': candidate || undefined };
          return quad ? <polygon key={id} {...style} points={quadCorners(quad).map((point) => picture.transform.pageToPixels(point))
            .map(({ x, y }) => x + ',' + y).join(' ')} /> : <rect key={id} {...rect} {...style} />;
        })}
      </svg>}
      {visible.map((item) => {
          const itemKey = objectKey(item);
          const active = itemKey === selected;
          const rect = screenMark(picture, item);
          const label = selectingImage ? t('图片 {order}', 'Image {order}', { order: formatNumber(item.order) }) : item.subject || item.contents || item.name ||
            (selectingLink ? t('PDF 链接区域', 'PDF link area') : annotationLabel(item, t));
          return <Fragment key={itemKey}><button data-object-key={itemKey} className={'annotation-hit' + (active ? ' selected' : '') +
              (item.subtype === 'widget' ? ' form-widget-hit' : '') + (selectingLink ? ' pdf-link-area' : '') +
              (canMoveObject(item) ? '' : ' fixed-mark')} style={pixelStyle(rect)}
            type="button" title={label} aria-label={label} aria-pressed={active} disabled={(selectingArtwork || selectingLink) && busy}
            onClick={(event) => { event.stopPropagation(); if (event.detail === 0) onSelect(item); }}
            onDoubleClick={selectingTable ? () => onEditTable(item) : selectingLink && canMove(item) ? () => onEditLink(item) : undefined}
            onKeyDown={(event) => arrow(event, item)} onPointerDown={(event) => down(event, item)} />
            {active && onLineChange && canMoveObject(item) && canAim(item) && ['start', 'end'].map((endpoint, index) => {
              const key = endpointKey(item, endpoint);
              const point = drawing?.key === itemKey ? drawing.points[index] : picture.transform.pageToPixels(item.linePoints[endpoint]);
              return <button key={key} data-resize-key={key} data-line-endpoint={endpoint} className="annotation-resizer"
                style={{ left: point.x / picture.width * 100 + '%', top: point.y / picture.height * 100 + '%' }}
                type="button" disabled={busy}
                aria-label={index === 0 ? t('移动线段起点', 'Move line start') : t('移动线段终点', 'Move line end')}
                title={t('拖动或用方向键调整大小', 'Drag or use arrow keys to resize')}
                onClick={(event) => event.stopPropagation()} onKeyDown={(event) => aimKey(event, item, endpoint)}
                onPointerDown={(event) => down(event, item, null, endpoint)} />;
            })}
            {active && canMoveObject(item) && canResize(item) && resizeCorners.map((corner, index) => {
              const [x, y] = corner;
              const key = resizeKey(item, corner);
              const object = !selectingArtwork && !selectingLink;
              const resize = t('调整选中对象大小', 'Resize selected object');
              const position = [
                t('右下角点', 'Bottom right corner'), t('左上角点', 'Top left corner'),
                t('右上角点', 'Top right corner'), t('左下角点', 'Bottom left corner'),
              ][index];
              const cornerLabel = [
                t('从右下角缩放图片', 'Resize image from bottom right'), t('从左上角缩放图片', 'Resize image from top left'),
                t('从右上角缩放图片', 'Resize image from top right'), t('从左下角缩放图片', 'Resize image from bottom left'),
              ][index];
              return <button key={key} data-resize-key={key} className="annotation-resizer" data-corner={x === y ? 'diagonal' : 'reverse'}
                data-object-corner={object ? objectCorners[index] : undefined}
                aria-description={object && index === 0 ? position : undefined}
                style={object ? {
                  left: gripPosition(rect.x, rect.width, x, picture.width, renderedWidth),
                  top: gripPosition(rect.y, rect.height, y, picture.height, renderedHeight),
                } : { left: (rect.x + (x > 0 ? rect.width : 0)) / picture.width * 100 + '%',
                  top: (rect.y + (y > 0 ? rect.height : 0)) / picture.height * 100 + '%' }} type="button" disabled={busy}
                aria-label={selectingImage ? cornerLabel : selectingTable ? [
                  t('从右下角调整表格', 'Resize table from bottom right'), t('从左上角调整表格', 'Resize table from top left'),
                  t('从右上角调整表格', 'Resize table from top right'), t('从左下角调整表格', 'Resize table from bottom left'),
                ][index] : selectingLink ? [
                  t('从右下角调整链接区域', 'Resize link from bottom right'), t('从左上角调整链接区域', 'Resize link from top left'),
                  t('从右上角调整链接区域', 'Resize link from top right'), t('从左下角调整链接区域', 'Resize link from bottom left'),
                ][index] : index ? resize + ' · ' + position : resize}
                title={t('拖动或用方向键调整大小', 'Drag or use arrow keys to resize')}
                onClick={(event) => event.stopPropagation()} onKeyDown={(event) => arrow(event, item, corner)}
                onPointerDown={(event) => down(event, item, corner)} />;
            })}
          </Fragment>;
        })}
      {mode === 'form-place' && fieldMarkers.map((rect, index) =>
        <div className="edit-drag-box pending-form-widget" key={index} aria-hidden="true" style={pixelStyle(picture.transform.pageToPixels(rect))} />)}
      {fill && <PageFormFields previewOnly={!filling || pan} fill={fill} page={page} picture={picture} pixelStyle={pixelStyle} renderedWidth={renderedWidth}
        disabled={busy} pickDate={pickFormDate} />}
      {!pan && suggestions.flatMap((suggestion) => suggestion.widgets.map(({ rect, choice }, index) => {
        const label = choice ? suggestion.name + ' · ' + choice : suggestion.name;
        return <button key={suggestion.id + ':' + index} type="button" className="detected-widget" data-excluded={!suggestion.checked || undefined}
          style={pixelStyle(picture.transform.pageToPixels(rect))} aria-pressed={detectionSelection === suggestion.id}
          aria-label={label} title={label} disabled={busy} onPointerDown={(event) => event.stopPropagation()} onClick={() => onSuggestion(suggestion)} />;
      }))}
      {outline && <div className="edit-drag-box" style={pixelStyle(outline)}>
        {assetUrl && <img src={assetUrl} alt="" draggable={false} />}
        {mode === 'table' && !assetUrl && <div className="table-placement-ghost"><b /> <b /> <b /></div>}
      </div>}
      {overlay && <div className={'edit-drag-box ' + (mode === 'review-note' ? 'pending-review-note' : 'reviewing')}
        style={pixelStyle(picture.transform.pageToPixels(overlay))} />}
      {linkAreas.map((rect, index) => <div className="edit-drag-box edit-link-source-outline" aria-hidden="true"
        key={index} style={pixelStyle(picture.transform.pageToPixels(rect))} />)}
      </>}
    </div>}
    </div></div>
    {pathShape && vertices.length > 0 ? <div className="stage-placement edit-path-actions">
      <Button disabled={busy} onClick={() => setVertices([])}>{t('取消', 'Cancel')}</Button>
      <Button disabled={busy} onClick={() => setVertices(vertices.slice(0, -1))}>{t('撤销', 'Undo')}</Button>
      <Button disabled={busy || !canFinishPath} variant="primary" onClick={finishPath}>{t('完成', 'Done')}</Button>
    </div> : (picture || placingImage) && drafting && !pan && pointModes.includes(mode) && <div className="stage-placement">
      <Button ref={placementButton} icon={MousePointer2} disabled={busy} onClick={placeAtCenter}>
        {t('放在页面中间', 'Place in the middle')}
      </Button>
    </div>}
  </div>;
}

export function canvasZoomSteps(fit, zoom, scale) {
  const current = fit === 'actual' ? zoom : scale;
  return {
    smaller: current !== null && zoomFactors.findLast((value) => value < current - .0025),
    larger: current !== null && zoomFactors.find((value) => value > current + .0025),
  };
}

export function CanvasControls({ zoom, fit, onZoom, pan, setPan, scale }) {
  const { t, formatNumber } = useLanguage();
  const { smaller, larger } = canvasZoomSteps(fit, zoom, scale);
  function selectZoom(next) {
    if (next === 'width' || next === 'page') onZoom(next, 1);
    else onZoom('actual', Number(next));
  }
  return <div className="pdf-edit-zoom">
    <IconButton icon={Hand} className={pan ? 'active-tool' : ''} label={t('手形工具 · 拖动页面', 'Hand tool · pan page')} aria-pressed={pan}
      onClick={() => setPan(!pan)} />
    <div className="pdf-edit-magnification" role="group" aria-label={t('PDF 缩放控件', 'PDF magnification')}>
      <IconButton icon={ZoomOut} className="pdf-edit-zoom-step" label={t('缩小 PDF', 'Zoom out')}
        aria-keyshortcuts="Control+- Meta+-" aria-disabled={!smaller || undefined} tabIndex={smaller ? undefined : -1} onClick={smaller ? () => selectZoom(smaller) : undefined} />
      <select aria-label={t('页面缩放', 'Page zoom')} aria-keyshortcuts="Control+0 Meta+0" value={fit === 'actual' ? zoom : fit} onChange={(event) => selectZoom(event.target.value)}>
        <option value="width">{t('适合宽度', 'Fit width')}</option>
        <option value="page">{t('整页', 'Fit page')}</option>
        {zoomFactors.map((value) => <option key={value} value={value}>{formatNumber(Math.round(value * 100))}%</option>)}
      </select>
      <IconButton icon={ZoomIn} className="pdf-edit-zoom-step" label={t('放大 PDF', 'Zoom in')}
        aria-keyshortcuts="Control+= Meta+= Control+plus Meta+plus" aria-disabled={!larger || undefined} tabIndex={larger ? undefined : -1} onClick={larger ? () => selectZoom(larger) : undefined} />
    </div>
  </div>;
}
