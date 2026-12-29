import { isCompositionKey } from '../shared/keyboard.js';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { destinationPage, paintPage, paintText } from '../pdf/engine.js';
import { matchRectangles } from '../pdf/reader-find.js';
import { usePdfLinkSelection } from '../pdf/PdfEvidenceSelection.jsx';
import { pdfTopLeftPoint, viewportBox } from '../pdf/viewport.js';
import { useLanguage } from '../shared/locale.jsx';
import { isTableAsset, printedLineKey } from './authoring.js';
import { sourceCandidates, syncTeXViewportBox } from './synctex.js';
import { InlinePdfEditor } from './InlinePdfEditor.jsx';
import { printedTextKey, printedTextRuns } from './printedText.js';
import { latexShortcutHint, latexShortcutKeys } from './shortcuts.js';

const supportsTextScale = globalThis.CSS?.supports?.('scale', '1');

function inlineActionShortcuts(t, locale) {
  return Object.fromEntries(['apply', 'cancel', 'formula'].map((action) => {
    const command = 'pdf-inline-' + action;
    return [action, { 'aria-keyshortcuts': latexShortcutKeys(command).join(' '), tooltip: latexShortcutHint(command, t, { locale }) }];
  }));
}

export function pdfSpot(viewport, event, bounds) {
  const [x, y] = viewport.convertToPdfPoint(event.clientX - bounds.left, event.clientY - bounds.top);
  return pdfTopLeftPoint(viewport, x, y);
}

function printedItems(layer) {
  return Array.from(layer.querySelectorAll('span:not(.markedContent)'), (span) =>
    ({ span, str: span.firstChild?.nodeType === Node.TEXT_NODE ? span.firstChild.data : '' }));
}

function hasUniquePrintedItem(layer, clicked) {
  const literal = printedTextKey(clicked?.textContent || '');
  if (!literal) return false;
  const matches = printedTextRuns(printedItems(layer), literal, { wholeItems: true });
  return matches?.length === 1 && matches[0].length === 1 && matches[0][0].span === clicked;
}

function printedLineIndex(layer, clicked, lines) {
  const runs = printedTextRuns(printedItems(layer), printedTextKey(lines.join('')), { wholeItems: true });
  const matches = runs?.filter((items) => items.length === lines.length && items.some(({ span }) => span === clicked) &&
    items.every(({ span, str }, index) => printedLineKey(str) === printedLineKey(lines[index]) &&
      (index === 0 || span.getBoundingClientRect().top > items[index - 1].span.getBoundingClientRect().top)));
  if (matches?.length !== 1) return -1;
  return matches[0].findIndex(({ span }) => span === clicked);
}

function printedCaretOffset(span, { clientX, clientY }, estimate = true) {
  const doc = span?.ownerDocument;
  const node = span?.firstChild;
  if (node?.nodeType !== Node.TEXT_NODE) return null;
  const caret = doc.caretPositionFromPoint?.(clientX, clientY);
  if (caret?.offsetNode === node) return caret.offset;
  const range = doc.caretRangeFromPoint?.(clientX, clientY);
  if (range?.startContainer === node) return range.startOffset;
  if (!estimate) return null;
  const { left, width } = span.getBoundingClientRect();
  return width ? Math.round(node.length * Math.max(0, Math.min(1, (clientX - left) / width))) : null;
}

function printedItemAt(layer, { clientX, clientY }) {
  let found = null;
  for (const span of layer.querySelectorAll('span:not(.markedContent)')) {
    if (!span.textContent?.trim()) continue;
    const { left, right, top, bottom } = span.getBoundingClientRect();
    if (clientX < left || clientX > right || clientY < top || clientY > bottom) continue;
    if (found) return null;
    found = span;
  }
  return found;
}

function trialPhraseRects(layer, paper, term) {
  // Match the selectable text item order, keeping offsets into the original DOM text.
  const pieces = [];
  let text = '';
  for (const span of layer.querySelectorAll('span:not(.markedContent)')) {
    const node = span.firstChild;
    if (node?.nodeType !== Node.TEXT_NODE) continue;
    for (const word of node.data.matchAll(/\S+/gu)) {
      if (text) text += ' ';
      const start = text.length;
      text += word[0].toLowerCase();
      pieces.push({ node, offset: word.index, start, end: text.length, size: word[0].length });
    }
  }
  const needle = term.trim().replace(/\s+/gu, ' ').toLowerCase();
  const start = text.indexOf(needle);
  if (start < 0) return [];
  const end = start + needle.length - 1;
  const first = pieces.find((piece) => piece.start <= start && piece.end > start);
  const last = pieces.find((piece) => piece.start <= end && piece.end > end);
  if (!first || !last) return [];
  const range = document.createRange();
  range.setStart(first.node, first.offset + Math.min(start - first.start, first.size));
  range.setEnd(last.node, last.offset + Math.min(end - last.start + 1, last.size));
  const origin = paper.getBoundingClientRect();
  return [...range.getClientRects()].filter(({ width, height }) => width > 0 && height > 0).map(({ left, top, width, height }) =>
    ({ left: left - origin.left, top: top - origin.top, width, height }));
}

function printedSliceBox(spans, paper, slices) {
  const range = paper.ownerDocument.createRange();
  const boxes = [];
  for (const { index, text, from, to } of slices) {
    const span = spans[index];
    const node = span?.firstChild;
    if (node?.nodeType !== Node.TEXT_NODE || node.data !== text || !paper.contains(span)) return null;
    if (!text.slice(from, to).trim()) continue;
    range.setStart(node, from);
    range.setEnd(node, to);
    boxes.push(...[...range.getClientRects()].filter(({ width, height }) => width > 0 && height > 0));
  }
  const first = boxes[0];
  if (!first || boxes.some((box) => box.top >= first.bottom || box.bottom <= first.top)) return null;
  const origin = paper.getBoundingClientRect();
  const left = Math.min(...boxes.map((box) => box.left)) - origin.left;
  const top = Math.min(...boxes.map((box) => box.top)) - origin.top;
  const right = Math.max(...boxes.map((box) => box.right)) - origin.left;
  const bottom = Math.max(...boxes.map((box) => box.bottom)) - origin.top;
  if (left < 0 || top < 0 || right > origin.width || bottom > origin.height) return null;
  return { left, top, width: right - left, height: bottom - top };
}

function jumpBox(view, highlight) {
  if (Array.isArray(highlight)) return viewportBox(view, highlight);
  const style = syncTeXViewportBox(view, highlight);
  if (!highlight.quiet) return style;
  const left = Math.max(0, Math.min(view.width - 1, style.left));
  const top = Math.max(0, Math.min(view.height - 1, style.top));
  return { left, top, width: Math.max(1, Math.min(style.width, view.width - left)),
    height: Math.max(1, Math.min(style.height, view.height - top)) };
}

function nearbyBibliographyLink(page, { clientX, clientY }) {
  const stage = page.closest('.latex-stage')?.getBoundingClientRect();
  if (!stage) return null;
  let nearby = null;
  for (const link of page.querySelectorAll('.latex-pdf-link')) {
    const box = link.getBoundingClientRect();
    const left = Math.max(box.left, stage.left), right = Math.min(box.right, stage.right);
    const top = Math.max(box.top, stage.top), bottom = Math.min(box.bottom, stage.bottom);
    if (right <= left || bottom <= top) continue;
    const dx = Math.max(left - clientX, clientX - right, 0);
    const dy = Math.max(top - clientY, clientY - bottom, 0);
    if (Math.hypot(dx, dy) > 9) continue;
    if (nearby) return null;
    nearby = link;
  }
  return nearby?.matches('button[data-bibliography-link]') ? nearby : null;
}

export function PreviewPage({ data, build = data.result, number, geometry, active, fresh, textActions = fresh, quickEdit, edit, locate, highlight, layoutMarks, sourceMarks, sourceSlices, textHit, selectingFormat, selectingCitation, inline, onInlineApply, onInlineDismiss, onInlineTable, onInlinePaste, onInlineLayout, onInlineFormula, onInlineSection, onMeasure, onFollow, onPick, onDrop, onHighlight, onViewport, onSourceMark, onShownDownload, onPaintError, retainZoomRaster, retainWheelText, paintScale = geometry.scale }) {
  const { t, locale } = useLanguage();
  const sheet = useRef(null);
  const raster = useRef(null);
  const layer = useRef(null);
  const paintedText = useRef(null);
  const marker = useRef(null);
  const sourceMark = useRef(null);
  const startSelection = usePdfLinkSelection();
  const touchStart = useRef(null);
  const [paint, setPaint] = useState(null);
  const [links, setLinks] = useState(null);
  const [textMarks, setTextMarks] = useState(null);
  const [sourceText, setSourceText] = useState(null);
  const [error, setError] = useState('');
  const scale = geometry.scale;
  const rendered = paint?.data === data && paint.number === number && paint.scale === scale;
  const samePage = paint?.number === number;
  const sameScale = paint?.scale === scale;
  const rasterScale = samePage ? scale / paint.scale : 1;
  const matchesPaper = samePage && Math.abs(paint.view.width * rasterScale - geometry.width) < 0.01 &&
    Math.abs(paint.view.height * rasterScale - geometry.height) < 0.01;
  const scaledRaster = matchesPaper && !sameScale && !error && retainZoomRaster && paint.download?.pdf === data.blob;
  const visibleRaster = rendered || Boolean(matchesPaper && (sameScale || scaledRaster));
  const retainText = retainWheelText && !error && matchesPaper && paintedText.current?.data === data && paintedText.current?.number === number;
  const scaledText = supportsTextScale && retainText && paintScale !== scale;
  useLayoutEffect(() => {
    const text = paintedText.current;
    const style = layer.current.style;
    if (retainText && !scaledText && text.scale !== scale) {
      style.setProperty('--total-scale-factor', scale * paint.view.userUnit);
      text.scale = scale;
    }
    // Scale the existing layer during the burst without resizing each selectable span.
    if (supportsTextScale) style.scale = scaledText ? String(scale / text.scale) : '';
  }, [retainText, scaledText, scale, paint]);
  useLayoutEffect(() => {
    const image = raster.current.firstElementChild;
    if (image) image.style.transform = scaledRaster ? `scale(${rasterScale})` : '';
  }, [scaledRaster, rasterScale, paint]);
  const shownDownload = active && visibleRaster ? paint.download : null;
  const exactBox = sourceText && sourceText.slices === sourceSlices && sourceText.paint === paint ? sourceText.box : undefined;
  const showSourceMarks = rendered && sourceMarks?.length > 0 && (!sourceSlices || exactBox !== undefined);

  const retainedTextForPaint = useEffectEvent(() => {
    const previous = paintedText.current;
    return retainWheelText && previous?.data === data && previous.number === number ? previous : null;
  });
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const textLayer = layer.current;
    const imageLayer = raster.current;
    const image = document.createElement('canvas');
    const reusableText = retainedTextForPaint();
    if (!reusableText) {
      paintedText.current = null;
      textLayer.replaceChildren();
    }
    setError('');
    setPaint((previous) => previous?.data ?
      { number: previous.number, scale: previous.scale, view: previous.view, download: previous.download } : previous);
    async function draw() {
      const page = await data.pdf.page(number);
      signal.throwIfAborted();
      const base = page.getViewport({ scale: 1 });
      onMeasure?.(data, number, base.width, base.height);
      const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(8_000_000 / (base.width * base.height * paintScale * paintScale)));
      const view = await paintPage(page, image, paintScale, ratio, signal);
      // Measuring PDF.js text while it populates the live page can force layout for each line.
      const nextTextLayer = reusableText ? null : textLayer.ownerDocument.createElement('div');
      const spans = nextTextLayer ? await paintText(page, view, nextTextLayer, signal) : reusableText.spans;
      signal.throwIfAborted();
      if (nextTextLayer) {
        for (const property of ['--total-scale-factor', '--min-font-size', 'width', 'height']) {
          textLayer.style.setProperty(property, nextTextLayer.style.getPropertyValue(property));
        }
        for (const attribute of ['lang', 'data-main-rotation']) {
          const value = nextTextLayer.getAttribute(attribute);
          if (value === null) textLayer.removeAttribute(attribute);
          else textLayer.setAttribute(attribute, value);
        }
        const contents = textLayer.ownerDocument.createRange();
        contents.selectNodeContents(nextTextLayer);
        textLayer.replaceChildren(contents.extractContents());
        paintedText.current = { data, number, spans, scale: view.scale };
      }
      // Swap complete pixels without clearing the previously displayed sheet during the render.
      const previous = imageLayer.firstElementChild;
      imageLayer.replaceChildren(image);
      if (previous) previous.width = previous.height = 0;
      setPaint((painted) => {
        let download = null;
        if (onShownDownload) {
          const { blob: pdf, title } = data;
          download = painted?.download;
          if (download?.pdf !== pdf || download?.title !== title) download = { pdf, title };
        }
        return { view, number, scale: paintScale, data, spans, download };
      });
    }
    draw().catch((failure) => {
      if (signal.aborted) return;
      onPaintError?.(data.blob);
      setError(failure.message);
    }).finally(() => {
      if (image.parentNode !== imageLayer) image.width = image.height = 0;
    });
    return () => controller.abort();
  }, [data, number, paintScale, onMeasure, onShownDownload, onPaintError]);

  useLayoutEffect(() => {
    if (!shownDownload || !onShownDownload) return;
    onShownDownload(number, shownDownload);
    return () => onShownDownload(number, null);
  }, [number, shownDownload, onShownDownload]);

  useLayoutEffect(() => {
    if (!rendered || !onViewport) return;
    const element = sheet.current;
    onViewport(element, paint.view);
    return () => onViewport(element, null);
  }, [rendered, paint, onViewport]);

  useEffect(() => {
    if (rendered && highlight && marker.current) onHighlight(marker.current, highlight);
  }, [highlight, rendered, paint, onHighlight]);

  useLayoutEffect(() => {
    if (rendered && sourceSlices) setSourceText({ slices: sourceSlices, paint, box: printedSliceBox(paint.spans, sheet.current, sourceSlices) });
  }, [rendered, paint, sourceSlices]);

  useLayoutEffect(() => {
    if (showSourceMarks && sourceMark.current) onSourceMark?.(sourceMark.current);
  }, [showSourceMarks, paint, sourceMarks, exactBox, onSourceMark]);

  useEffect(() => {
    let live = true;
    data.pdf.links(number).then((items) => { if (live) setLinks({ data, items }); }).catch(() => {});
    return () => { live = false; };
  }, [data, number]);

  useLayoutEffect(() => {
    if (!rendered || !textHit) return;
    // A search hit already has exact text-item offsets, even across font
    // changes or ligatures. A trial phrase may come from outside the index.
    if (textHit.review) {
      setTextMarks({ for: textHit, paint, rects: trialPhraseRects(layer.current, sheet.current, textHit.term) });
      return;
    }
    let live = true;
    data.pdf.findPosition(number, textHit.term, 0).then((position) => {
      if (!live || !position?.ranges.length) return;
      const boxes = matchRectangles(sheet.current, paint.spans, position.ranges);
      const rects = boxes.map(({ x, y, width, height }) => ({ left: x, top: y, width, height }));
      setTextMarks({ for: textHit, paint, rects });
    }).catch(() => { /* The page remains readable if the document closed during lookup. */ });
    return () => { live = false; };
  }, [textHit, rendered, paint, data, number]);

  useEffect(() => {
    if (rendered && textHit && textMarks?.for === textHit && !highlight) {
      const mark = sheet.current.querySelector('.latex-find-highlight');
      if (mark) onHighlight(mark, textHit);
    }
  }, [textMarks, rendered, textHit, highlight, onHighlight]);

  async function follow(link, event) {
    event.preventDefault();
    event.stopPropagation();
    try {
      const target = await destinationPage(data.pdf, link.dest);
      if (target) onFollow(target);
    } catch { /* The compiled document can refer to a destination it did not emit. */ }
  }

  function sourceAt(event, editing = false) {
    if (!(editing ? textActions : fresh) || !rendered || !sheet.current) return null;
    const { x, y } = pdfSpot(paint.view, event, sheet.current.getBoundingClientRect());
    return { point: { page: number, x, y }, candidates: sourceCandidates(build.map, number, x, y) };
  }

  const pendingPick = useRef(null);
  useLayoutEffect(() => () => pendingPick.current?.abort(), [build, quickEdit, paint, geometry.width, geometry.height]);

  // Leave mouse double-clicks to SyncTeX. If typing starts first, focus the
  // editor before the browser dispatches the input, including IME input.
  function beginEdit(event) {
    if (event.nativeEvent.pointerType === 'touch') { pick(event, true, true); return; }
    const pending = new AbortController();
    const options = { capture: true, signal: pending.signal };
    pendingPick.current?.abort();
    pendingPick.current = pending;
    const cancel = () => pending.abort();
    const open = () => {
      cancel();
      if (event.target.isConnected) pick(event, true, true);
    };
    const timer = setTimeout(open, 215);
    pending.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    for (const name of ['pointerdown', 'scroll', 'contextmenu', 'blur']) window.addEventListener(name, cancel, options);
    window.addEventListener('keydown', key => {
      if (isCompositionKey(key)) return;
      if (key.key === 'Escape' || key.key === 'Tab') cancel();
      else if (!['Shift', 'Meta', 'Control', 'Alt'].includes(key.key)) flushSync(open);
    }, options);
  }

  function pick(event, editing, quick = false) {
    if (editing && !window.getSelection()?.isCollapsed) return;
    const location = sourceAt(event, editing);
    if (!location) return;
    const { candidates, point } = location;
    const span = event.target.closest?.('.textLayer span:not(.markedContent)');
    const text = span?.textContent || '';
    if (!editing) { onPick(candidates, { text, point }); return; }
    const page = sheet.current.getBoundingClientRect();
    const bounds = span?.getBoundingClientRect() ?? { left: event.clientX, top: event.clientY, width: 0 };
    const fontRatio = (span ? parseFloat(getComputedStyle(span).fontSize) : 14) / page.width;
    onPick(candidates, { text, point, quick, page: number, offset: printedCaretOffset(span, event),
      provePrinted: () => hasUniquePrintedItem(layer.current, span),
      printedFlow: span && (() => {
        const items = printedItems(layer.current);
        const index = items.findIndex((item) => item.span === span);
        return index < 0 ? null : { items: items.map(({ str }) => str), index, offset: printedCaretOffset(span, event, false) };
      }),
      locateLine: (lines) => printedLineIndex(layer.current, span, lines),
      anchor: { x: (bounds.left - page.left) / page.width, y: (bounds.top - page.top) / page.height, width: bounds.width / page.width, fontRatio } });
  }

  function startPointer(event) {
    startSelection(event);
    touchStart.current = null;
    if (event.pointerType !== 'touch' || !event.isPrimary || !rendered) return;
    if (event.target.closest?.('a, button, .textLayer span:not(.markedContent)') ||
      window.getSelection()?.isCollapsed === false) return;
    // WebKit can clear a text selection before it synthesizes a mouse click after a touch.
    touchStart.current = { x: event.clientX, y: event.clientY, time: event.timeStamp, paint };
  }

  function clickPage(event) {
    const start = touchStart.current;
    touchStart.current = null;
    if (locate || edit && !event.altKey) { pick(event, edit); return; }
    if (!start && quickEdit && rendered && event.detail === 1 && !event.defaultPrevented && !event.altKey &&
      !event.ctrlKey && !event.metaKey && !event.shiftKey && window.getSelection()?.isCollapsed &&
      event.target.closest?.('.textLayer span:not(.markedContent)')?.textContent.trim()) {
      beginEdit(event);
    }
    if (!start || start.paint !== paint || !rendered || edit || selectingFormat || inline || !event.detail) return;
    if (event.timeStamp - start.time > 650 || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;
    if (event.target.closest?.('a, button, .textLayer span:not(.markedContent)') ||
      window.getSelection()?.isCollapsed === false) return;
    nearbyBibliographyLink(sheet.current, event)?.click();
  }

  function drop(event) {
    const files = Array.from(event.dataTransfer.files);
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    const location = sourceAt(event);
    const span = location && files.length === 1 && isTableAsset(files[0].name) ? printedItemAt(layer.current, event) : null;
    onDrop(files, location && {
      ...location, build, text: span?.textContent || '',
      provePrinted: span && (() => hasUniquePrintedItem(layer.current, span)),
    });
  }

  return <div ref={sheet} className="latex-paper pdf-sheet" style={{ inlineSize: geometry.width, blockSize: geometry.height }}
    aria-label={t('PDF 页面 ', 'PDF page ') + number} data-page={number} data-quick-edit={quickEdit || undefined} data-rendered={rendered} data-active={active} data-text-scaled={scaledText || undefined}
    onPointerDownCapture={startPointer} onPointerCancel={() => { touchStart.current = null; }}
    onContextMenu={() => { touchStart.current = null; }}
    onDoubleClick={(event) => { if (!locate && (!edit || event.altKey) && !event.target.closest('.latex-pdf-link')) pick(event, false); }}
    onClick={clickPage}
    onDrop={onDrop && drop}>
    <div ref={raster} className="latex-page-raster" aria-hidden={!rendered} data-visible={visibleRaster}
      data-scaled={scaledRaster || undefined} />
    <div className="textLayer" ref={layer} data-retained={retainText || undefined} />

    {fresh && rendered && layoutMarks?.length > 0 && <div className="latex-pdf-layout-marks" aria-hidden="true">
      {layoutMarks.map(({ frame, regions, selected, type }, index) => <div key={index} data-selected={selected} data-kind={type}>
        {selected && <div className="latex-pdf-layout-boundary" style={syncTeXViewportBox(paint.view, frame)} />}
        {regions.map((region, part) => <div className="latex-pdf-layout-overflow" key={part} style={syncTeXViewportBox(paint.view, region)} />)}
      </div>)}
    </div>}
    {rendered && highlight && (highlight.nativeRects ?? highlight.ink ?? [highlight]).map((box, index) =>
      <div key={index} ref={index ? undefined : marker} className="latex-pdf-highlight" data-quiet={highlight.quiet}
        data-from-cursor={highlight.fromCursor} data-evidence={Boolean(highlight.nativeRects)}
        data-cloud-passage-evidence={highlight.cloudPassageEvidence} aria-hidden="true" style={jumpBox(paint.view, box)} />)}
    {showSourceMarks && <div className="latex-pdf-layout-marks" aria-hidden="true">
      {sourceMarks.map((box, index) => <div ref={index === 0 ? sourceMark : null} key={index}
        className="latex-pdf-highlight latex-pdf-review-mark" style={(index === 0 ? exactBox : null) ?? syncTeXViewportBox(paint.view, box)} />)}
    </div>}
    {rendered && textHit && textMarks?.for === textHit && textMarks.paint === paint && textMarks.rects.map((style, index) =>
      <div key={index} className={'latex-find-highlight' + (textHit.review ? ' latex-pdf-review-mark' : '')}
        aria-hidden="true" style={style} />)}
    {rendered && !((edit || selectingFormat) && textActions || locate && fresh) && links?.data === data && links.items.map((link, index) => {
      const style = viewportBox(paint.view, link.rect);
      if (!style) return null;
      const bibliography = typeof link.dest === 'string' && link.dest.startsWith('cite.');
      const reviewing = fresh && selectingCitation && bibliography;
      const jumpLabel = t('跳到 PDF 内的引用', 'Jump to reference in PDF');
      const label = reviewing ? t('核对这个引文', 'Review this citation') : jumpLabel;
      return link.href ? <a key={index} className="latex-pdf-link" style={style} href={link.href} target="_blank" rel="noreferrer"
        aria-label={t('打开 PDF 链接 ', 'Open PDF link ') + link.href} title={link.href} />
        : <button type="button" key={index} className="latex-pdf-link" style={style}
          aria-label={label}
          data-bibliography-link={bibliography || undefined}
          title={fresh && bibliography && !reviewing
            ? t('跳转到参考文献。右键点击链接编号可核对引文。', 'Jump to the reference. Right-click a linked number to review it.')
            : label}
          onClick={(event) => void follow(link, event)} />;
    })}
    {inline && <InlinePdfEditor edit={inline} geometry={geometry} apply={onInlineApply} dismiss={onInlineDismiss}
      actionShortcuts={inlineActionShortcuts(t, locale)}
      openTable={onInlineTable} pasteContent={onInlinePaste} openLayout={onInlineLayout} openFormula={onInlineFormula} openSection={onInlineSection} reveal={onHighlight} />}
    {error && <div className="latex-stage-error" role="alert"><FailureMessage failure={error} /></div>}
  </div>;
}
