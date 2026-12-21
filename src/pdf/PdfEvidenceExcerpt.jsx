import { FailureMessage } from '../shared/FailureMessage.jsx';
import { RecognitionLoader } from './RecognitionLoader.jsx';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Copy, ScanLine } from 'lucide-react';
import { AnnotationMode } from 'pdfjs-dist';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import { copyText } from '../shared/io.js';
import { pdfSourceCrop } from '../evidence/evidence-archive.js';
import { EvidenceChangeForm } from '../evidence/EvidenceChangeForm.jsx';
import { evidenceDocumentId, sourceDigest } from '../evidence/workbooks.js';
import { readCitationLinks } from './citation-links.js';
import { numberedCitationParts } from './citation-marker.js';
import { citationPassagePattern, citationStreamText } from './citation-passages.js';
import { canvasPng, pagePng, paintPage, paintText, recognitionRaster, startPdf } from './engine.js';
import { lineJoin } from './layout.js';
import { readMarkedPageText } from './marked-content.js';
import { OcrLanguage } from './OcrLanguage.jsx';
import { defaultOcrLanguage } from './ocr-languages.js';
import { recognitionAssets, recognizeImage, removeRecognizedCjkSpacing } from './ocr.js';
import { PdfPageCanvas } from './PdfPageCanvas.jsx';
import { locatePdfCitationPassages, locatePdfEvidenceQuote } from './PdfEvidenceSelection.jsx';
import { viewportBox } from './viewport.js';
import '../evidence/evidence.css';

const excerptLimit = 9000;
const compactScript = /[\p{Ideographic}\p{Script=Hiragana}\p{Script=Katakana}]/u;
let graphemeSegmenter;

function displayCrop(view, rectangle, padding = 0) {
  if (!rectangle) return { x: 0, y: 0, width: view.width, height: view.height };
  const box = viewportBox(view, rectangle);
  if (!box) throw new Error('The original page region could not be confirmed.');
  const x = Math.max(0, box.left - padding);
  const y = Math.max(0, box.top - padding);
  const width = Math.min(view.width, box.left + box.width + padding) - x;
  const height = Math.min(view.height, box.top + box.height + padding) - y;
  if (width <= 0 || height <= 0) throw new Error('The captured region is outside the original page.');
  return { x, y, width, height };
}

async function pdfEvidenceThumbnail(page, bounds, optionalContent, signal, region) {
  const crop = displayCrop(page.getViewport({ scale: 1 }), bounds, region ? 0 : 12);
  const canvas = document.createElement('canvas');
  const scale = Math.min(2, 640 / crop.width, 360 / crop.height);
  try { return await pagePng(page, canvas, scale, signal, undefined, undefined, optionalContent, crop); }
  finally { canvas.width = 0; canvas.height = 0; }
}

async function captureSourceCrop(page, { bounds, rectangles }, signal) {
  const viewport = page.getViewport({ scale: 1 });
  const area = displayCrop(viewport, bounds);
  const scale = Math.min(2, pdfSourceCrop.width / area.width, pdfSourceCrop.height / area.height);
  const pageCanvas = document.createElement('canvas');
  const cropCanvas = document.createElement('canvas');
  try {
    await paintPage(page, pageCanvas, scale, 1, signal, undefined, 'display', AnnotationMode.DISABLE, undefined, area);
    cropCanvas.width = pageCanvas.width;
    cropCanvas.height = pageCanvas.height;
    const context = cropCanvas.getContext('2d');
    const selection = new Path2D();
    for (const rectangle of rectangles) {
      const box = displayCrop(viewport, rectangle);
      selection.rect((box.x - area.x) * scale, (box.y - area.y) * scale, box.width * scale, box.height * scale);
    }
    context.clip(selection);
    context.drawImage(pageCanvas, 0, 0);
    const blob = await canvasPng(cropCanvas, signal);
    if (blob.size > pdfSourceCrop.bytes) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    signal.throwIfAborted();
    return btoa(String.fromCharCode(...bytes));
  } finally {
    pageCanvas.width = 0;
    pageCanvas.height = 0;
    cropCanvas.width = 0;
    cropCanvas.height = 0;
  }
}

async function withEvidenceTextLayer(page, signal, inspect, requireComplete, supplied) {
  const content = supplied ?? await readMarkedPageText(page, signal);
  if (content.limited && requireComplete) return null;
  const viewport = page.getViewport({ scale: 1 });
  const surface = document.createElement('div');
  surface.className = 'pdf-sheet';
  surface.setAttribute('aria-hidden', 'true');
  Object.assign(surface.style, { position: 'fixed', left: '0', top: '0', visibility: 'hidden',
    pointerEvents: 'none', width: viewport.width + 'px', height: viewport.height + 'px' });
  const layer = document.createElement('div');
  layer.className = 'textLayer';
  surface.append(layer);
  document.body.append(surface);
  try {
    await paintText(page, viewport, layer, signal, content);
    signal.throwIfAborted();
    return inspect(surface, viewport, content.limited);
  } finally { surface.remove(); }
}

const layersNeedRecognition = (optionalContent) => Boolean(optionalContent?.getOrder());

export async function findCitationPassages(page, quote, signal, saved, options) {
  const content = await readMarkedPageText(page, signal);
  if (content.limited) return { status: 'partial', matches: [] };
  const text = citationStreamText(content.items);
  if (!text.trim()) return { status: 'no-text', matches: [] };
  const pattern = citationPassagePattern(quote, options);
  if (!pattern || !new RegExp(pattern, 'u').test(text)) return { status: 'absent', matches: [] };
  return withEvidenceTextLayer(page, signal, (surface, viewport) => locatePdfCitationPassages(surface, viewport, pattern, { saved }),
    true, content);
}

export function findPdfQuote(page, quote, signal, bounds, optionalContent) {
  if (bounds && layersNeedRecognition(optionalContent)) return null;
  return withEvidenceTextLayer(page, signal, (surface, viewport) => locatePdfEvidenceQuote(surface, viewport, quote, bounds), true);
}

export async function findExactPdfQuote(page, quote, signal) {
  const content = await readMarkedPageText(page, signal, { disableNormalization: true });
  if (!quote || content.limited) return null;
  // Keep source line breaks and the original spacing, as the saved quote reader does.
  const text = citationStreamText(content.items);
  const start = text.indexOf(quote);
  if (start < 0 || text.indexOf(quote, start + 1) >= 0) return null;
  const literal = quote.replace(/[.*+?{}^$()|[\]\\]/gu, '\\$&');
  return withEvidenceTextLayer(page, signal, (surface, viewport) => {
    const { matches } = locatePdfCitationPassages(surface, viewport, literal);
    return matches.length === 1 ? matches[0].rectangles : null;
  }, true, content);
}

export function relocateArchivedPdfQuote(page, { quote, bounds, rectangles }, signal) {
  return withEvidenceTextLayer(page, signal,
    (surface, viewport) => locatePdfEvidenceQuote(surface, viewport, quote, bounds, rectangles), true);
}

export function relocateArchivedPdfArea(page, location) {
  if (!location.ocr || !location.ref || location.ref.number !== page.ref?.num ||
      location.ref.generation !== page.ref.gen) return null;
  const { bounds, rectangles, quote, ocr } = location;
  const [left, bottom, right, top] = page.view;
  if (bounds[0] < left || bounds[1] < bottom || bounds[2] > right || bounds[3] > top) return null;
  return { bounds, rectangles, region: true, carriedRecognition: { ...ocr, text: quote } };
}

async function scanPixels(blob, signal) {
  const image = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  try {
    signal.throwIfAborted();
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return { width: image.width, height: image.height, pixels: context.getImageData(0, 0, image.width, image.height).data };
  } finally {
    image.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function confirmArchivedScan(original, next, location, signal) {
  const before = relocateArchivedPdfArea(original, location);
  const after = next.ref && relocateArchivedPdfArea(next, { ...location, ref: { number: next.ref.num, generation: next.ref.gen } });
  if (!before || !after) return null;
  const area = async (page) => scanPixels(await pdfEvidenceThumbnail(page, location.bounds, null, signal, true), signal);
  const [first, second] = await Promise.all([area(original), area(next)]);
  signal.throwIfAborted();
  if (first.width !== second.width || first.height !== second.height ||
      !first.pixels.every((pixel, index) => pixel === second.pixels[index])) return null;
  return { ...after, quote: location.quote };
}

export async function previewArchivedPdfArea(file, location, signal) {
  const original = startPdf(file, signal);
  try {
    await original.info;
    const page = await original.page(location.page);
    signal.throwIfAborted();
    const match = relocateArchivedPdfArea(page, location);
    if (!match) throw new Error('The scan area could not be located in the recorded manuscript.');
    return await pdfEvidenceThumbnail(page, match.bounds, null, signal, true);
  } finally { original.close(); }
}

function* compactCharacters(text) {
  if (typeof Intl.Segmenter === 'function') {
    graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    yield* graphemeSegmenter.segment(text);
    return;
  }
  let index = 0;
  for (const segment of text) {
    yield { segment, index };
    index += segment.length;
  }
}

function clippedPdfRun(node, range, contains, budget) {
  const words = [];
  for (const word of node.data.matchAll(/\S+/gu)) {
    const pieces = compactScript.test(word[0]) ? compactCharacters(word[0]) : [{ segment: word[0], index: 0 }];
    let text = '';
    let previousEnd = 0;
    for (const { segment, index } of pieces) {
      if (--budget.remaining < 0) return { text: words.join(' '), truncated: true };
      const from = word.index + index;
      const to = from + segment.length;
      range.setStart(node, from);
      range.setEnd(node, to);
      if (!contains(range.getBoundingClientRect())) continue;
      if (text && from !== previousEnd) text += ' ';
      text += segment;
      previousEnd = to;
    }
    if (text) words.push(text);
  }
  return { text: words.join(' '), truncated: false };
}

function pdfAreaReading(page, bounds, optionalContent, signal) {
  if (layersNeedRecognition(optionalContent)) return { text: '', recognized: false, layered: true };
  return withEvidenceTextLayer(page, signal, (surface, viewport, limited) => {
    const area = displayCrop(viewport, bounds);
    const paper = surface.getBoundingClientRect();
    const left = paper.left + area.x;
    const top = paper.top + area.y;
    const right = left + area.width;
    const bottom = top + area.height;
    const contains = (box) => box.width > 0 && box.height > 0 &&
      box.left >= left && box.right <= right && box.top >= top && box.bottom <= bottom;
    const range = document.createRange();
    const parts = [];
    let length = 0;
    const budget = { remaining: excerptLimit * 2 };
    for (const element of surface.querySelectorAll('.textLayer span:not(.markedContent), .textLayer br')) {
      signal.throwIfAborted();
      if (element.matches('br')) {
        if (parts.length && parts.at(-1) !== '\n') parts.push('\n');
        continue;
      }
      const node = element.firstChild;
      if (node?.nodeType !== Node.TEXT_NODE || !node.data.trim()) continue;
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      if (box.right <= left || box.left >= right || box.bottom <= top || box.top >= bottom) continue;
      const { text, truncated } = contains(box) ? { text: node.data.trim() } : clippedPdfRun(node, range, contains, budget);
      if (text) {
        if (parts.length && parts.at(-1) !== '\n') parts.push(lineJoin(parts.at(-1), text));
        parts.push(text);
        length += text.length + 1;
      }
      if (truncated || length > excerptLimit) return { text: parts.join('').trim(), truncated: true, recognized: false };
    }
    return { text: parts.join('').trim(), truncated: limited, recognized: false };
  });
}

export async function readPdfEvidence({ pdf, file, scope, documentId, optionalContent, revision, signal,
  lazyPreview = false, includeCitations = false }) {
  const page = await pdf.page(scope.page);
  signal.throwIfAborted();
  const requestedQuote = scope.requestedQuote;
  const selection = requestedQuote ? await findPdfQuote(page, requestedQuote, signal) : scope;
  const quote = selection?.quote;
  const bounds = selection?.bounds ?? null;
  const target = { kind: 'pdf', documentId, page: scope.page, ref: page.ref ? { number: page.ref.num, generation: page.ref.gen } : null,
    rectangles: selection?.rectangles ?? [], bounds, quote: quote ?? '',
    ...(scope.region && { region: true }), ...(requestedQuote && !selection && { requestedQuote }) };
  const [version, reading, citations] = await Promise.all([
    revision ?? sourceDigest(file, signal).then((digest) => 'sha256:' + digest),
    quote || requestedQuote ? { text: quote, recognized: false } :
      scope.region ? pdfAreaReading(page, bounds, optionalContent, signal) : pdf.text(scope.page),
    includeCitations && readCitationLinks(pdf, target, signal, async (pattern) => {
      const located = await withEvidenceTextLayer(page, signal,
        (surface, viewport) => locatePdfCitationPassages(surface, viewport, pattern, { includeNumbers: true }), true);
      return located?.matches ?? [];
    }),
  ]);
  signal.throwIfAborted();
  const preview = lazyPreview ? null : await pdfEvidenceThumbnail(page, bounds, optionalContent, signal, scope.region);
  const text = reading.text?.trim() ?? '';
  return {
    target: { ...target, revision: version },
    fileName: file.name, text: text.slice(0, excerptLimit), truncated: Boolean(reading.truncated || text.length > excerptLimit),
    recognized: reading.recognized, layered: reading.layered, preview, ...(citations && { citations }),
  };
}

export async function openPdfEvidenceSource(file, { signal, assetBase }) {
  const pdf = startPdf(file, signal, undefined, { assetBase });
  const close = () => { signal.removeEventListener('abort', close); pdf.close(); };
  signal.addEventListener('abort', close, { once: true });
  try {
    const info = await pdf.info;
    signal.throwIfAborted();
    if (!info.extractAllowed) throw new Error('This PDF does not permit copying its page content.');
    const revision = 'sha256:' + await sourceDigest(file, signal);
    const documentId = evidenceDocumentId();
    let layers;
    const readScope = (scope, running) => readPdfEvidence({ pdf, file, scope, documentId, revision, signal: running, lazyPreview: true });
    const pageRef = (page) => page.ref ? { number: page.ref.num, generation: page.ref.gen } : null;
    async function passages(number, quote, running, position) {
      layers ??= pdf.optionalContent();
      const optionalContent = await layers;
      running.throwIfAborted();
      if (layersNeedRecognition(optionalContent)) return { status: 'layered', matches: [] };
      const page = await pdf.page(number);
      running.throwIfAborted();
      const ref = pageRef(page);
      if (position?.ref && (position.ref.number !== ref?.number || position.ref.generation !== ref.generation)) {
        return { status: 'page-changed', matches: [] };
      }
      const result = await findCitationPassages(page, quote, running, position);
      return { ...result, matches: result.matches.map((match) => ({ ...match, ref })) };
    }
    return { name: file.name, total: info.total, documentId, revision, pdf, close,
      passages,
      async captureCrop(target, running) {
        if (target.documentId !== documentId || target.revision !== revision || !target.quote ||
            !target.bounds || !target.rectangles?.length) return null;
        const page = await pdf.page(target.page);
        running.throwIfAborted();
        const ref = pageRef(page);
        if (!target.ref || target.ref.number !== ref?.number || target.ref.generation !== ref.generation) return null;
        return captureSourceCrop(page, target, running);
      },
      async reopenPassage({ page, quote, position }, running) {
        if (page > info.total) return null;
        const { matches, status } = await passages(page, quote, running, position);
        if (matches.length === 1) return readScope({ ...matches[0], page }, running);
        if (matches.length || !['absent', 'unlocated'].includes(status)) return null;
        // Older notes used the browser range's literal string, which can omit a printed line break.
        const source = await pdf.page(page);
        const legacy = position ? await relocateArchivedPdfQuote(source, { quote, ...position }, running) :
          await findPdfQuote(source, quote, running);
        return legacy ? readScope({ ...legacy, page }, running) : null;
      },
      async previewUnlocated(page, requestedQuote, running) {
        layers ??= pdf.optionalContent();
        const [source, optionalContent] = await Promise.all([pdf.page(page), layers]);
        running.throwIfAborted();
        return { fileName: file.name, text: '', recognized: false, layered: layersNeedRecognition(optionalContent),
          target: { kind: 'pdf', documentId, page, ref: pageRef(source), revision, bounds: null, rectangles: [], quote: '', requestedQuote } };
      },
      read(page, running, requestedQuote) {
        return readScope({ page, requestedQuote }, running);
      } };
  } catch (error) {
    close();
    throw error;
  }
}

export function OriginalPdfRegion({ source, pdf, optionalContent, dismiss, citation = null, unconfirmed = false, markPassage = false }) {
  const { t } = useLanguage();
  const [zoom, setZoom] = useState('fit');
  const [destination] = useState(() => citation ?? (source.target.bounds ? { reviewRect: source.target.bounds } : null));
  const page = citation?.page ?? source.target.page;
  const evidenceMark = markPassage && !citation && source.target.quote && source.target.rectangles?.length ? source.target : undefined;
  const title = !citation ? t('原始 PDF', 'Original PDF') : unconfirmed ?
    t('文稿中的链接目标', 'Linked page in the manuscript') : t('参考文献原页', 'Bibliography in the manuscript');
  return <Dialog wide title={title}
    dismiss={dismiss} className="evidence-original">
    <p className="evidence-origin-caption"><strong>{source.fileName}</strong><span>{t('第 {page} 页', 'Page {page}', { page })}</span>
      {citation && <code>{citation.key}</code>}</p>
    <div className="evidence-original-tools">
      <label>{t('缩放', 'Zoom')} <select aria-label={t('缩放', 'Zoom')} value={zoom} onChange={(event) => setZoom(event.target.value)}>
        <option value="fit">{t('适合宽度', 'Fit width')}</option><option value="100">100%</option><option value="150">150%</option>
        <option value="200">200%</option>
      </select></label>
    </div>
    <div className="evidence-original-pdf" data-exact-quote={Boolean(evidenceMark) || undefined}>
      <PdfPageCanvas pdf={pdf} page={page} zoom={zoom} destination={destination} evidenceMark={evidenceMark} optionalContent={optionalContent} allowCopy />
    </div>
    <div className="dialog-actions"><Button onClick={dismiss}>{t('返回证据', 'Back to evidence')}</Button></div>
  </Dialog>;
}

function CitationLink({ citation, source, pdf, optionalContent, unconfirmed = false }) {
  const { t } = useLanguage();
  const [original, setOriginal] = useState(false);
  const [link, focusLink] = useFocusRequest();
  const label = unconfirmed ? t('查看 {key} 的链接目标', 'Open linked page for {key}', { key: citation.key }) :
    t('打开书目条目 {key}', 'Open bibliography entry {key}', { key: citation.key });
  const page = unconfirmed ? t('链至第 {page} 页', 'Linked page {page}', { page: citation.page }) :
    t('书目第 {page} 页', 'Bibliography, page {page}', { page: citation.page });
  return <li className="evidence-citation-link">
    <code>{citation.printedNumber && '[' + citation.printedNumber + '] '}{citation.key}</code>
    <Button ref={link} icon={ArrowUpRight} aria-label={label} onClick={() => setOriginal(true)}>{page}</Button>
    {citation.reference && <blockquote>{citation.reference}</blockquote>}
    {original && <OriginalPdfRegion {...{ source, pdf, optionalContent, citation, unconfirmed }} dismiss={() => {
      setOriginal(false);
      focusLink();
    }} />}
  </li>;
}

function CitationLinks({ source, pdf, optionalContent }) {
  const { t } = useLanguage();
  const { status, entries, candidates, unconfirmedNumbers } = source.citations;
  const missing = unconfirmedNumbers?.map((number) => '[' + number + ']').join(', ');
  return <section className="evidence-citations" aria-label={t('引用出处', 'Citation sources')}>
    <h4>{t('引用出处', 'Citation sources')}</h4>
    {entries.length > 0 && <>
      <p>{t('来源正文待核对', 'Source text unchecked')}</p>
      <ul>{entries.map((citation) => <CitationLink key={citation.name} {...{ citation, source, pdf, optionalContent }} />)}</ul>
    </>}
    {status !== 'linked' && <p className="evidence-issue">{status === 'read-failed' ?
      t('无法读取本页的引用链接。', 'The citation links on this page could not be read.') :
      t('部分引文标号的书目位置待确认。', 'Some citation markers have an unconfirmed bibliography location.')}</p>}
    {missing && <p className="evidence-issue">{t('待确认的编号 ', 'Unconfirmed numbers ') + missing}</p>}
    {candidates?.length > 0 && <ul>{candidates.map((citation) =>
      <CitationLink key={citation.name} {...{ citation, source, pdf, optionalContent }} unconfirmed />)}</ul>}
  </section>;
}

export function PdfEvidenceExcerpt({ source, pdf, optionalContent, signal, assetBase, show, propose, recordRecognition, recordedRecognition, compact, markPassage }) {
  const { t, locale } = useLanguage();
  const [original, setOriginal] = useState(false);
  const [ocrLanguage, setOcrLanguage] = useState(recordedRecognition?.language ?? defaultOcrLanguage(locale));
  const [recognized, setRecognized] = useState(recordedRecognition?.text ?? null);
  const [copied, setCopied] = useState(null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [thumbnail, setThumbnail] = useState(null);
  const operation = useRef(null);
  const [originalButton, restoreOriginal] = useFocusRequest();
  const prepared = thumbnail?.source === source ? thumbnail : null;
  const preview = useBlobUrl(source.preview ?? prepared?.blob);
  const result = recognized ?? source.text;
  const scanned = recognized !== null || source.recognized;
  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    if (source.preview) return;
    const control = new AbortController();
    const reading = AbortSignal.any([control.signal, signal]);
    void (async () => {
      const page = await pdf.page(source.target.page);
      reading.throwIfAborted();
      const blob = await pdfEvidenceThumbnail(page, source.target.bounds, optionalContent, reading, source.target.region);
      if (!reading.aborted) setThumbnail({ source, blob });
    })().catch((failure) => {
      if (!reading.aborted) setThumbnail({ source, error: failure.message });
    });
    return () => control.abort();
  }, [source, signal, pdf, optionalContent]);

  async function recognize() {
    if (operation.current) return;
    const task = new AbortController();
    operation.current = task;
    const running = AbortSignal.any([signal, task.signal]);
    setProgress({});
    setError('');
    setCopied(null);
    try {
      const page = await pdf.page(source.target.page);
      const area = displayCrop(page.getViewport({ scale: 1 }), source.target.bounds);
      const { blob } = await recognitionRaster(page, document.createElement('canvas'), running, { area, optionalContent });
      const text = await recognizeImage(await blob.arrayBuffer(), ocrLanguage, recognitionAssets(assetBase),
        (value) => { if (!running.aborted) setProgress(value); }, running);
      running.throwIfAborted();
      const result = removeRecognizedCjkSpacing(text);
      setRecognized(result.slice(0, excerptLimit));
      recordRecognition?.({ text: result.slice(0, excerptLimit), language: ocrLanguage, truncated: result.length > excerptLimit });
    } catch (failure) {
      if (!running.aborted) setError(failure.message);
    } finally {
      if (operation.current === task) {
        operation.current = null;
        if (!signal.aborted) setProgress(null);
      }
    }
  }

  const recognition = <div className="evidence-actions">
    <OcrLanguage value={ocrLanguage} change={setOcrLanguage} disabled={Boolean(progress)} />
    <Button icon={ScanLine} onClick={recognize} disabled={Boolean(progress)}>{t('本机识别这个区域', 'Recognize this region locally')}</Button>
    {progress && <Button onClick={() => operation.current?.abort()}>{t('停止识别', 'Stop recognition')}</Button>}
  </div>;
  const citationLinks = source.citations && <CitationLinks source={source} pdf={pdf} optionalContent={optionalContent} />;
  const markerFirst = citationLinks && Boolean(numberedCitationParts(source.target.quote ?? ''));
  async function copyRecognition() {
    try { await copyText(result); setCopied(true); }
    catch { setCopied(false); }
  }
  return <section className="evidence-excerpt evidence-pdf-excerpt" data-compact={compact || undefined} aria-label={t('PDF 证据', 'PDF evidence')}>
    {!compact && <div className="evidence-excerpt-heading">
      <div><strong>{t('第 {page} 页', 'Page {page}', { page: source.target.page })}</strong><span>{source.fileName}</span></div>
    </div>}
    {!markerFirst && citationLinks}
    <div className="evidence-pdf-reading">
      <div className="evidence-pdf-reading-text">
        <h4>{result ? scanned ? t('扫描识别值', 'Recognized text') : t('直接摘录', 'Direct excerpt') :
          t('证据不足', 'Insufficient evidence')}</h4>
        {result ? <blockquote>{result}</blockquote> : <p>{source.target.requestedQuote ?
          t('这段引文在本页无法唯一定位。可以打开原件核对。', 'The quote could not be located uniquely on this page. Open the original to check.') :
          source.layered ? t('此文件包含可切换的图层。可以识别框内当前可见的文字。', 'This file has switchable layers. Recognize the visible text inside the area.') :
          t('此页区没有读到文字。可以查看原图或在本机识别。', 'No text was read in this region. Inspect the image or run local recognition.')}</p>}
        {scanned && result && <div className="evidence-actions">
          <Button icon={Copy} onClick={copyRecognition}>{t('复制', 'Copy')}</Button>
          {copied !== null && <span role="status">{copied ? t('已复制。', 'Copied.') : t('复制失败。', 'Copy failed.')}</span>}
        </div>}
        {(recordedRecognition?.truncated ?? source.truncated) && <p className="muted">{t('摘录为部分内容。', 'This excerpt shows part of the available text.')}</p>}
      </div>
      {preview && <img className="evidence-pdf-thumbnail" data-full-page={!source.target.bounds}
        src={preview} alt={t('原始 PDF 页区', 'Original PDF region')} />}
    </div>
    {markerFirst && citationLinks}
    {prepared?.error && <p role="alert" className="error-text">{t('无法显示原件小图。', 'The original thumbnail could not be rendered.')} <FailureMessage failure={prepared.error} fallback="" /></p>}
    {error && <p className="error-text" role="alert">{t('读取失败', 'Read failed')} · <FailureMessage failure={error} fallback="" /></p>}
    {!source.target.quote && (source.text ? <details className="evidence-change">
      <summary>{t('本机识别', 'Local recognition')}</summary>{recognition}
    </details> : recognition)}
    {progress && <RecognitionLoader ocrLoad={progress.ocrLoad} value={progress.status === 'recognizing text' ? progress.progress : undefined} max={1} phase={progress.status}>
      {progress.status === 'recognizing text' ? t('正在识别文字…', 'Recognizing text…') :
        t('正在准备识别…', 'Preparing recognition…')}</RecognitionLoader>}
    <div className="evidence-actions">
      {show && source.target.bounds && <Button onClick={() => show(source.target)}>{t('在当前页标出', 'Highlight on page')}</Button>}
      <Button ref={originalButton} icon={ArrowUpRight} onClick={() => setOriginal(true)}>{t('打开原始 PDF', 'Open original PDF')}</Button>
    </div>
    {propose && source.target.quote && <details className="evidence-change">
      <summary>{t('拟修改这段原文', 'Propose a text change')}</summary>
      <EvidenceChangeForm text={source.target.quote} signal={signal} limit={1200}
        label={t('拟替换的 PDF 文字', 'Proposed PDF text')} action={t('预览 PDF 修改', 'Preview PDF change')}
        prepare={(replacement, restore) => propose(source.target, replacement, restore)} />
    </details>}
    {original && <OriginalPdfRegion source={source} pdf={pdf} optionalContent={optionalContent} markPassage={markPassage} dismiss={() => {
      setOriginal(false);
      restoreOriginal();
    }} />}
  </section>;
}
