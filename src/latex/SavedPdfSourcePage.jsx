import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnnotationMode, OPS } from 'pdfjs-dist';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader } from '../shared/ui.jsx';
import { pagePng, paintText } from '../pdf/engine.js';
import { findExactPdfQuote } from '../pdf/PdfEvidenceExcerpt.jsx';
import { readPdfSelection } from '../pdf/PdfEvidenceSelection.jsx';
import { readMarkedPageText } from '../pdf/marked-content.js';
import { normalizedViewportBox } from '../pdf/viewport.js';
import { openCompiledPdf } from './compiledPdf.js';
import { maxSavedPdfEvidenceBytes, maxSavedPdfEvidencePage } from './savedPdfEvidence.js';
import { exactSavedPdfRange, exactSavedPdfSelection, savedPdfQuoteText } from './savedPdfQuoteSelection.js';
import './saved-pdf-source-picker.css';

function revealPdfQuote(event) {
  const image = event.currentTarget;
  const mark = image.parentElement.querySelector('[data-saved-pdf-quote]');
  const frame = image.closest('.latex-cloud-pdf-evidence-page');
  if (!mark || !frame || !frame.clientHeight) return;
  const top = frame.getBoundingClientRect().top + frame.clientTop;
  const height = frame.clientHeight;
  const inset = Math.min(24, height / 8);
  const bounds = mark.getBoundingClientRect();
  if (bounds.top < top + inset || bounds.bottom > top + height - inset) {
    frame.scrollTop += bounds.top - top - (height - bounds.height) / 2;
  }
}

async function prepareQuotePicker(reader, page, viewport, info, signal) {
  if (!info.extractAllowed || info.encrypted || info.total > maxSavedPdfEvidencePage || page.rotate !== 0 || page.userUnit !== 1) return null;
  const layers = await reader.optionalContent();
  signal.throwIfAborted();
  if (layers.getOrder() !== null) return null;
  const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
  // A scanned page can contain an invisible OCR layer.
  if (fnArray.some((op, index) => op === OPS.setTextRenderingMode && argsArray[index]?.[0] !== 0)) return null;
  const content = await readMarkedPageText(page, signal, { disableNormalization: true });
  const projection = !content.limited && savedPdfQuoteText(content.items);
  if (!projection) return null;
  const layer = document.createElement('div');
  layer.className = 'textLayer';
  layer.setAttribute('aria-hidden', 'true');
  const spans = await paintText(page, viewport, layer, signal, content);
  if (spans.length !== content.items.length || spans.some((span, index) => span.textContent !== content.items[index].str)) return null;
  layer.style.width = '100%';
  layer.style.height = '100%';
  return { viewport, layer, spans, projection };
}

function SavedPdfQuotePicker({ picker, signal, onUseQuote, children }) {
  const { t } = useLanguage();
  const paper = useRef(null);
  const transcript = useRef(null);
  const selectionSource = useRef('page');
  const [selected, setSelected] = useState(null);
  const { viewport, layer, spans, projection } = picker;

  useLayoutEffect(() => {
    const surface = paper.current;
    const field = transcript.current;
    // A native readonly field can suppress caret movement as well as editing.
    const preventEdit = event => event.preventDefault();
    field.addEventListener('beforeinput', preventEdit);
    surface.append(layer);
    function fit() {
      const width = surface.getBoundingClientRect().width;
      if (width > 0) layer.style.setProperty('--total-scale-factor', width / viewport.width);
    }
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(surface);
    return () => {
      observer.disconnect();
      field.removeEventListener('beforeinput', preventEdit);
      layer.remove();
    };
  }, [layer, viewport]);

  function selectedOnPage() {
    const surface = paper.current;
    const choice = surface?.ownerDocument.getSelection();
    if (!choice || !readPdfSelection(surface, viewport, choice)) return null;
    return exactSavedPdfRange(projection, layer, spans, choice.getRangeAt(0));
  }

  function selectedInTranscript() {
    const field = transcript.current;
    return field?.parentElement.open && field.value === projection.text ?
      exactSavedPdfSelection(projection.text, field.selectionStart, field.selectionEnd) : null;
  }

  const selectionChanged = useEffectEvent(() => {
    if (selectionSource.current === 'page') setSelected(selectedOnPage());
  });
  useEffect(() => {
    const document = paper.current.ownerDocument;
    document.addEventListener('selectionchange', selectionChanged);
    return () => document.removeEventListener('selectionchange', selectionChanged);
  }, [picker]);

  function useQuote() {
    if (signal?.aborted || !selected) return;
    const quote = selectionSource.current === 'transcript' ? selectedInTranscript() : selectedOnPage();
    if (quote === selected) onUseQuote(quote);
  }

  const transcriptLabel = t('从页面文本中选择', 'Select from page text');
  return <>
    <div className="latex-saved-pdf-pick-tools">
      <p className="latex-help">{t('请在本页选择一段准确的原文。', 'Select one exact passage on this page.')}</p>
      <details onToggle={event => {
        if (!event.currentTarget.open && selectionSource.current === 'transcript') {
          selectionSource.current = 'page';
          setSelected(null);
        }
      }}>
        <summary>{transcriptLabel}</summary>
        <textarea ref={transcript} aria-readonly="true" inputMode="none" spellCheck={false} dir="auto"
          aria-label={transcriptLabel} rows={3} value={projection.text} onChange={() => setSelected(null)}
          onSelect={() => {
            selectionSource.current = 'transcript';
            setSelected(selectedInTranscript());
          }} />
      </details>
      <Button disabled={!selected} onPointerDown={event => { if (event.button === 0) event.preventDefault(); }} onClick={useQuote}>
        {t('使用选中的引文', 'Use selected quote')}
      </Button>
    </div>
    <div ref={paper} className="latex-fixed-pdf-raster latex-saved-pdf-selectable pdf-sheet" onPointerDown={() => {
      selectionSource.current = 'page';
      setSelected(null);
    }}>{children}</div>
  </>;
}

export function SavedPdfSourcePage({ file, page, quote, sourceSignal, onUseQuote }) {
  const { t, formatNumber } = useLanguage();
  const picking = typeof onUseQuote === 'function';
  const request = useMemo(() => ({ file, page, quote, sourceSignal, picking }), [file, page, quote, sourceSignal, picking]);
  const [result, setResult] = useState(null);
  const current = result?.request === request ? result : null;
  const validPage = Number.isSafeInteger(page) && page > 0 && (!picking || page <= maxSavedPdfEvidencePage);
  const validFile = Boolean(file) && (!picking || file.size > 0 && file.size <= maxSavedPdfEvidenceBytes);

  useEffect(() => {
    const { file, page, quote, sourceSignal, picking } = request;
    if (!validPage || !validFile || sourceSignal?.aborted) return;
    const controller = new AbortController();
    const signal = sourceSignal ? AbortSignal.any([controller.signal, sourceSignal]) : controller.signal;
    const reader = openCompiledPdf(file, signal);
    const canvas = document.createElement('canvas');
    let url;
    const retire = () => {
      reader.close();
      if (url) URL.revokeObjectURL(url);
      if (!controller.signal.aborted) setResult({ request, cancelled: true });
    };
    signal.addEventListener('abort', retire, { once: true });
    (async () => {
      const info = await reader.info;
      const { total } = info;
      signal.throwIfAborted();
      if (page > total) throw new Error('The selected PDF page is unavailable.');
      const source = await reader.page(page);
      signal.throwIfAborted();
      const view = source.getViewport({ scale: 1 });
      const { width, height } = view;
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        throw new Error('This PDF page has invalid dimensions.');
      }
      const scale = Math.min(2, 1440 / width, 1920 / height);
      const [blob, rectangles] = await Promise.all([
        pagePng(source, canvas, scale, signal, undefined, 'display', undefined, undefined, AnnotationMode.DISABLE),
        !picking && quote ? findExactPdfQuote(source, quote, signal).catch(() => null) : null,
      ]);
      signal.throwIfAborted();
      const picker = picking ? await prepareQuotePicker(reader, source, view, info, signal).catch(() => null) : null;
      signal.throwIfAborted();
      const marks = rectangles?.map(rect => normalizedViewportBox(view, rect));
      url = URL.createObjectURL(blob);
      setResult({ request, total, url, picker, marks: marks?.every(Boolean) ? marks : [] });
    })().catch(() => {
      if (!signal.aborted) setResult({ request, failed: true });
    }).finally(() => {
      canvas.width = canvas.height = 0;
      reader.close();
    });
    return () => {
      controller.abort();
      signal.removeEventListener('abort', retire);
    };
  }, [request, validPage, validFile]);

  if (sourceSignal?.aborted || current?.cancelled) return null;
  if (current?.failed || !validFile || !validPage) return <p className="latex-help" role="status">{t('无法打开文件', 'Could not open file')}</p>;
  if (!current?.url) return <Loader />;
  const image = <img src={current.url} onLoad={current.marks.length ? revealPdfQuote : undefined} draggable={picking ? false : undefined}
    alt={t('第 {page} 页，共 {total} 页', 'Page {page} of {total}', {
      page: formatNumber(page), total: formatNumber(current.total),
    })} />;
  if (current.picker) return <SavedPdfQuotePicker picker={current.picker} signal={sourceSignal} onUseQuote={onUseQuote}>{image}</SavedPdfQuotePicker>;
  return <>
    {picking && <p className="latex-help" role="status">
      {t('本页没有可选用的文本。', 'The text on this page is unavailable for selection.')}
    </p>}
    {!picking && quote && !current.marks.length && <p className="latex-help" role="status">
      {t('无法在本页标出这段准确引文。', 'Could not mark the exact quote on this page.')}
    </p>}
    <div className="latex-fixed-pdf-raster">
      {image}
      {current.marks.map(({ x, y, width, height }, index) =>
        <div key={index} data-saved-pdf-quote="" aria-hidden="true" className="latex-pdf-highlight latex-pdf-review-mark"
          style={{ left: x * 100 + '%', top: y * 100 + '%', width: width * 100 + '%', height: height * 100 + '%' }} />)}
    </div>
  </>;
}
