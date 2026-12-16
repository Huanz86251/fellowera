import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, DiagnosticDetails, IconButton, Loader } from '../shared/ui.jsx';
import { normalizeDigits } from '../shared/locale-number.js';
import { ComparisonSlider } from './ComparisonSlider.jsx';
import { comparisonScale } from './comparison-preview.js';
import { pagePng, startPdf } from './engine.js';

function comparisonFailure(t, error) {
  switch (error) {
    case 'The comparison encountered a password-protected document.':
      return t('对照时遇到受密码保护的文档。', 'The comparison encountered a password-protected document.');
    case 'The delivery copy has an unexpected page count.':
      return t('交付副本的页数与预期不同。', 'The delivery copy has an unexpected page count.');
    case 'The page dimensions changed in the delivery copy.':
      return t('交付副本中的页面尺寸发生了变化。', 'The page dimensions changed in the delivery copy.');
    default:
      return null;
  }
}

export function DeliveryComparison({ original, copy, reader, password, signal: sessionSignal, initialPage, pages, copyPages = pages, ready, labels, focusRef, region,
  initialSplit, sideBySide = false, pageChoices, initialFullPage, pageNavigation = true, fullPageNotice }) {
  const { t, direction, formatNumber } = useLanguage();
  const [readers, setReaders] = useState(null);
  const [page, setPage] = useState(initialPage);
  const [entry, setEntry] = useState(String(initialPage));
  const [detail, setDetail] = useState(false);
  const regionForPage = typeof region === 'function';
  const [fullPage, setFullPage] = useState(initialFullPage ?? (!region || regionForPage));
  const [split, setSplit] = useState(initialSplit ?? (region ? 0 : 50));
  const [rendered, setRendered] = useState(null);
  const [error, setError] = useState('');
  const urls = useRef(new Set());
  const key = page + ':' + detail + ':' + fullPage;
  const picture = rendered?.source === readers && readers?.original === original && readers.copy === copy ? rendered : null;
  const rendering = !error && (!picture || picture.key !== key || picture.region !== region);
  const renderingLabel = t('正在绘制对照页…', 'Rendering the comparison…');
  useEffect(() => () => {
    for (const url of urls.current) URL.revokeObjectURL(url);
    urls.current.clear();
  }, []);
  useEffect(() => () => {
    for (const url of [rendered?.originalUrl, rendered?.copyUrl]) {
      if (urls.current.delete(url)) URL.revokeObjectURL(url);
    }
  }, [rendered]);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([sessionSignal, controller.signal]);
    setRendered(null);
    setError('');
    ready(false);
    const onPassword = (submit, retry) => {
      if (password && !retry) { submit(password); return; }
      controller.abort();
      first?.close();
      second.close();
      if (!sessionSignal.aborted) setError('The comparison encountered a password-protected document.');
    };
    const first = reader ? null : startPdf(original, signal, onPassword, { sharedPreview: true });
    const second = startPdf(copy, signal, onPassword, { sharedPreview: true });
    Promise.all([(reader ?? first).info, second.info]).then(([before, after]) => {
      if (before.total !== pages || after.total !== copyPages) throw new Error('The delivery copy has an unexpected page count.');
      if (!signal.aborted) setReaders({ before: reader ?? first, after: second, original, copy });
    }).catch((issue) => { if (!signal.aborted) setError(issue.message); });
    return () => { controller.abort(); first?.close(); second.close(); };
  }, [original, copy, reader, password, pages, copyPages, sessionSignal, ready]);

  useEffect(() => {
    if (!readers || readers.original !== original || readers.copy !== copy) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([sessionSignal, controller.signal]);
    const canvas = document.createElement('canvas');
    const pending = [];
    async function decode(blob) {
      if (!blob) return undefined;
      const image = new Image();
      const url = URL.createObjectURL(blob);
      pending.push({ image, url });
      image.src = url;
      await image.decode();
      return url;
    }
    function discardPending() {
      for (const { image, url } of pending.splice(0)) {
        image.removeAttribute('src');
        URL.revokeObjectURL(url);
      }
    }
    setError('');
    ready(false);
    (async () => {
      const first = page <= pages ? await readers.before.page(page) : null;
      const second = await readers.after.page(page);
      signal.throwIfAborted();
      const candidate = second.getViewport({ scale: 1 });
      const reference = first?.getViewport({ scale: 1 });
      if (!sideBySide && reference && (reference.width !== candidate.width || reference.height !== candidate.height || first.rotate !== second.rotate)) {
        throw new Error('The page dimensions changed in the delivery copy.');
      }
      const bounds = regionForPage ? region(candidate, page) : region;
      const area = !fullPage && bounds ? { x: bounds.x, y: bounds.y, width: Math.min(candidate.width - bounds.x, bounds.width),
        height: Math.min(candidate.height - bounds.y, bounds.height) } : undefined;
      const edge = detail ? 1470 : 920;
      let scale = comparisonScale(area ?? candidate, edge);
      if (sideBySide && reference) scale = Math.min(scale, comparisonScale(reference, edge));
      const before = first ? await pagePng(first, canvas, scale, signal, undefined, undefined, undefined, area) : null;
      const beforeWidth = canvas.width, beforeHeight = canvas.height;
      const after = await pagePng(second, canvas, scale, signal, undefined, undefined, undefined, area);
      signal.throwIfAborted();
      const [originalUrl, copyUrl] = await Promise.all([decode(before), decode(after)]);
      signal.throwIfAborted();
      for (const { url } of pending.splice(0)) urls.current.add(url);
      setRendered({ source: readers, key, page, detail, region, originalUrl, copyUrl, width: canvas.width, height: canvas.height, beforeWidth, beforeHeight });
      ready(true);
    })().catch((issue) => { if (!signal.aborted) setError(issue.message); })
      .finally(() => { discardPending(); canvas.width = canvas.height = 0; });
    return () => { controller.abort(); discardPending(); };
  }, [readers, original, copy, page, pages, detail, key, sessionSignal, ready, fullPage, region, regionForPage, sideBySide]);

  function go(number) {
    const next = Math.max(1, Math.min(copyPages, Math.trunc(number) || page));
    setPage(next);
    setEntry(String(next));
  }

  const issue = error && comparisonFailure(t, error);
  const pageLabel = formatNumber(page);
  const shownPage = picture?.page ?? page;
  const copyLabel = t(...labels.copy);
  const originalAlt = t('原件第 {page} 页', 'Original page {page}', { page: formatNumber(shownPage) });
  const copyAlt = shownPage > pages
    ? t('审阅摘要第 {page} 页', 'Review summary page {page}', { page: formatNumber(shownPage - pages) })
    : t('{version}第 {page} 页', '{version} page {page}', { version: copyLabel, page: formatNumber(shownPage) });

  return <section className="delivery-comparison" dir={direction} ref={focusRef} tabIndex={-1} aria-label={t(...labels.section)}>
    <div className="delivery-compare-tools">
      {pageNavigation && (!region || regionForPage) ?
        <form className="delivery-page-nav" onSubmit={(event) => { event.preventDefault(); go(Number(normalizeDigits(entry))); }}>
        <IconButton icon={ChevronLeft} label={t('上一张对照页', 'Previous comparison page')} aria-disabled={page === 1}
          tabIndex={page === 1 ? -1 : undefined} onClick={() => { if (page > 1) go(page - 1); }} />
        <input dir="ltr" inputMode="numeric" aria-label={t('对照页码', 'Comparison page')} value={entry}
          onChange={(event) => setEntry(event.target.value)} onBlur={() => go(Number(normalizeDigits(entry)))} />
        <span>/ {formatNumber(copyPages)}</span>
        <IconButton icon={ChevronRight} label={t('下一张对照页', 'Next comparison page')} aria-disabled={page === copyPages}
          tabIndex={page === copyPages ? -1 : undefined} onClick={() => { if (page < copyPages) go(page + 1); }} />
      </form> : !pageChoices || pageChoices.length <= 1 ? <span className="muted">{t('第 {page} 页', 'Page {page}', { page: pageLabel })}</span> : null}
      {(pageNavigation ? !!pageChoices?.length : pageChoices?.length > 1) && <select aria-label={t('查看修改过的页', 'Changed pages')}
        value={pageChoices.some((choice) => choice.page === page) ? page : ''} onChange={(event) => go(Number(event.target.value))}>
        <option value="" disabled>{t('查看修改过的页', 'Changed pages')}</option>
        {pageChoices.map((choice) => <option key={choice.page} value={choice.page}>{choice.label}</option>)}
      </select>}
      {copyPages > pages && <Button onClick={() => go(page > pages ? Math.min(initialPage, pages) : pages + 1)}>
        {page > pages ? t('回到正文', 'Back to document pages') : t('查看审阅摘要', 'View review summary')}</Button>}
      {region && <Button onClick={() => setFullPage(!fullPage)}>{fullPage ? t(...(labels.region ?? ['查看修改区域', 'Show edited area'])) : t('查看整页', 'Show full page')}</Button>}
      <Button aria-pressed={detail} onClick={() => setDetail(!detail)}>{t('放大细节', 'Zoom detail')}</Button>
    </div>
    {fullPage && fullPageNotice && <p className="muted" role="status">{fullPageNotice}</p>}
    {error && <div className="error-text" role="alert">
      <p>{issue ?? t('无法绘制对照页面。', 'Could not render the comparison.')}</p>
      {!issue && <DiagnosticDetails label={t('技术详情', 'Technical details')} message={error} />}
    </div>}
    {!picture && rendering && <Loader>{renderingLabel}</Loader>}
    {picture && <div className="delivery-comparison-stage">
      {sideBySide ? <div dir="ltr" className={'delivery-preview paper-comparison' + (picture.detail ? ' detail' : '')}>
        <div className="paper-comparison-pair" style={{ '--paper-pair': (picture.beforeWidth + picture.width) + 'px',
          '--paper-ratio': (picture.beforeWidth + picture.width) / Math.max(picture.beforeHeight, picture.height),
          '--paper-columns': `minmax(0, ${picture.beforeWidth}fr) minmax(0, ${picture.width}fr)` }}>
          <strong dir="auto">{t('原件', 'Original')}</strong><strong dir="auto">{copyLabel}</strong>
          {picture.originalUrl && <img src={picture.originalUrl} width={picture.beforeWidth} height={picture.beforeHeight} alt={originalAlt} />}
          <img src={picture.copyUrl} width={picture.width} height={picture.height} alt={copyAlt} />
        </div>
      </div> : <ComparisonSlider width={picture.width} height={picture.height} split={split} change={setSplit} detail={picture.detail}
        label={t(...labels.divider)} original={{ url: picture.originalUrl, label: t('原件', 'Original'), alt: originalAlt }}
        copy={{ url: picture.copyUrl, label: copyLabel, alt: copyAlt }} />}
      {rendering && <div className="delivery-comparison-loading"><Loader>{renderingLabel}</Loader></div>}
    </div>}
  </section>;
}
