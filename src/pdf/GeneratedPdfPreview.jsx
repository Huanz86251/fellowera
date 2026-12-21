import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { normalizeDigits } from '../shared/locale-number.js';
import { Button, IconButton, Loader, number, useBlobUrl } from '../shared/ui.jsx';
import { comparisonScale } from './comparison-preview.js';
import { pagePng, startPdf } from './engine.js';
import { PhotoPreview } from './edit/PhotoPreview.jsx';
import './edit/photo-corners.css';
import './generated-pdf-preview.css';

async function checkPageCount(reader, total, signal) {
  const info = await reader.info;
  signal.throwIfAborted();
  if (info.total !== total) throw new Error('The generated PDF has an unexpected page count.');
}

async function renderGeneratedPage(reader, number, signal, intent) {
  const canvas = document.createElement('canvas');
  try {
    const page = await reader.page(number);
    const scale = comparisonScale(page.getViewport({ scale: 1 }), 1400);
    signal.throwIfAborted();
    return await pagePng(page, canvas, scale, signal, undefined, intent);
  } finally { canvas.width = canvas.height = 0; }
}

export async function primeGeneratedPdfPreview(file, total, signal) {
  signal.throwIfAborted();
  const reader = startPdf(file, signal), image = new Image();
  let url, stop;
  const interruption = new Promise((_, reject) => { stop = () => reject(signal.reason); });
  signal.addEventListener('abort', stop, { once: true });
  try {
    const prepare = async () => {
      await checkPageCount(reader, total, signal);
      const blob = await renderGeneratedPage(reader, 1, signal);
      signal.throwIfAborted();
      url = URL.createObjectURL(blob);
      image.src = url;
      await image.decode();
      signal.throwIfAborted();
      return url;
    };
    return await Promise.race([prepare(), interruption]);
  } catch (issue) {
    image.removeAttribute('src');
    if (url) URL.revokeObjectURL(url);
    throw issue;
  } finally {
    signal.removeEventListener('abort', stop);
    reader.close();
  }
}

export function GeneratedPdfPreview({ file, total, offset = 0, count = total, initialPage = 1, initialUrl, signal, focusRef, ready, className = '',
  title, pageLabel, imageLabel, caption, intent, children }) {
  const { t } = useLanguage();
  const [attempt, setAttempt] = useState(0), [reader, setReader] = useState(null);
  // The caller owns the decoded initial URL. Open a reader only when another page needs it.
  const [openReader, setOpenReader] = useState(!initialUrl);
  const [page, setPage] = useState(initialPage), [entry, setEntry] = useState(String(initialPage));
  const [picture, setPicture] = useState(null), [error, setError] = useState('');
  const renderedUrl = useBlobUrl(picture?.page === page ? picture.blob : null);
  const primed = initialUrl && page === initialPage;
  const url = primed ? initialUrl : renderedUrl;

  useEffect(() => {
    if (!openReader) return;
    const controller = new AbortController(), current = AbortSignal.any([signal, controller.signal]);
    setReader(null);
    setPicture(null);
    setError('');
    ready?.(false);
    const source = startPdf(file, current);
    checkPageCount(source, total, current).then(() => {
      current.throwIfAborted();
      setReader(source);
    }).catch((issue) => { if (!current.aborted) setError(issue.message); });
    return () => { controller.abort(); source.close(); };
  }, [file, total, signal, attempt, ready, openReader]);

  useEffect(() => {
    if (primed) {
      setError('');
      ready?.(true);
      return;
    }
    if (!reader) return;
    const controller = new AbortController(), current = AbortSignal.any([signal, controller.signal]);
    setPicture(null);
    setError('');
    ready?.(false);
    (async () => {
      const blob = await renderGeneratedPage(reader, offset + page, current, intent);
      current.throwIfAborted();
      setPicture({ page, blob });
      ready?.(true);
    })().catch((issue) => { if (!current.aborted) setError(issue.message); });
    return () => controller.abort();
  }, [reader, page, signal, offset, intent, ready, primed]);

  function go(value) {
    const next = Math.max(1, Math.min(count, Math.trunc(Number(normalizeDigits(String(value)))) || page));
    if (!initialUrl || next !== initialPage) setOpenReader(true);
    setPage(next);
    setEntry(String(next));
  }
  return <section ref={focusRef} tabIndex={-1} className={'generated-pdf-preview ' + className}
    aria-label={title ?? t('生成的 PDF 预览', 'Created PDF preview')}>
    <form className="generated-pdf-page-nav" onSubmit={(event) => { event.preventDefault(); go(entry); }}>
      <IconButton icon={ChevronLeft} label={t('上一张生成页', 'Previous created page')} disabled={page <= 1} onClick={() => go(page - 1)} />
      <label>{t('页码', 'Page')} <input aria-label={pageLabel ?? t('生成的 PDF 页码', 'Created PDF page')} inputMode="numeric" dir="ltr"
        value={entry} onChange={(event) => setEntry(event.target.value)} onBlur={() => go(entry)} /></label>
      <span>/ {number(count)}</span>
      <IconButton icon={ChevronRight} label={t('下一张生成页', 'Next created page')} disabled={page >= count} onClick={() => go(page + 1)} />
    </form>
    {children?.(page)}
    {!url && !error && <Loader>{t('正在绘制生成的 PDF…', 'Rendering the created PDF…')}</Loader>}
    {error && <><p role="alert" className="error-text"><FailureMessage failure={error} /></p>
      <Button onClick={() => setAttempt((value) => value + 1)}>{t('重试 PDF 预览', 'Retry PDF preview')}</Button></>}
    <PhotoPreview url={url} pending={!url} labels={{
      alt: imageLabel?.(page) ?? t('生成的 PDF 第 {page} 页', 'Created PDF page {page}', { page }),
      caption: caption?.(page),
      zoom: t('放大生成页', 'Zoom created page'), fit: t('适合生成页', 'Fit created page'),
    }} />
  </section>;
}
