import { useId, useMemo, useRef, useState } from 'react';
import { Archive, ArrowDownToLine, ChevronLeft, ChevronRight, Image, RotateCcw } from 'lucide-react';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { normalizeDigits } from '../shared/locale-number.js';
import { Button, DiagnosticDetails, Dialog, DownloadCopyNotice, IconButton, Loader, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import { pdfBase } from './compression-archive.js';
import { pageSelection, pastePageRange } from './delivery.js';
import { makePageImageArchive, pageImageLimits, pageImageName, PageImageSourceLimitError, planPageImages, renderPageImage } from './page-image-export.js';
import { pageImageExportTitle } from './tool-catalog.js';
import { usePdfExtractionSource } from './usePdfExtractionSource.js';
import { usePdfValue } from './usePdfValue.js';
import './page-image-export.css';

function useImageWork(reader, key, lifetime, prepare) {
  return usePdfValue(reader ? key : null, () => {
    const controller = new AbortController();
    const signal = AbortSignal.any([lifetime.current, controller.signal]);
    return Object.assign(prepare(signal), { abort: () => controller.abort() });
  });
}

function ImagePreview({ dpi, selected, viewed, choose, dimensions, busy, available, url, ready, limitMessage, error, report, retry }) {
  const { t, formatNumber } = useLanguage();
  const offset = selected.indexOf(viewed);
  const pageLabel = (physical) => t('实际第 {page} 页', 'Physical page {page}', { page: formatNumber(physical) });
  return <section className="page-image-review" aria-label={t('图片预览', 'Image preview')}>
    {selected.length > 0 && <div className="page-image-review-nav">
      <select aria-label={t('预览哪一页', 'Preview page')} value={viewed} disabled={busy || selected.length === 1}
        onChange={(event) => choose(Number(event.target.value))}>
        {selected.map((physical) => <option key={physical} value={physical}>{pageLabel(physical)}</option>)}
      </select>
      <div className="page-image-arrows">
        <IconButton icon={ChevronLeft} label={t('预览前一页', 'Previous preview page')} disabled={busy || offset < 1}
          onClick={() => choose(selected[offset - 1])} />
        <IconButton icon={ChevronRight} label={t('预览后一页', 'Next preview page')} disabled={busy || offset >= selected.length - 1}
          onClick={() => choose(selected[offset + 1])} />
      </div>
    </div>}
    <figure className="page-image-figure">
      <div className="page-image-paper">
        {!available ? <p className="muted page-image-preview-hint">
          {t('请修正导出设置以预览图片。', 'Correct the export settings to preview the image.')}
        </p> : limitMessage ? <p className="error-text page-image-preview-hint" role="status">{limitMessage}</p> :
          error ? <div className="page-image-preview-error">
            <p role="status">{t('无法绘制这一页的预览。', 'This page preview could not be rendered.')}</p>
            <Button icon={RotateCcw} disabled={busy} onClick={retry}>{t('重试预览', 'Retry preview')}</Button>
          </div> : <>
            {url && <img key={url} src={url} hidden={!ready}
              alt={t('第 {page} 页图片预览', 'Image preview of page {page}', { page: formatNumber(viewed) })}
              onLoad={() => report('loaded')} onError={() => report('failed')} />}
            {!ready && <Loader>{t('正在绘制预览…', 'Rendering preview…')}</Loader>}
          </>}
      </div>
      {dimensions && <figcaption>
        <span>{t('输出尺寸', 'Output size')}</span>
        <bdi dir="ltr">{formatNumber(dimensions.width)} × {formatNumber(dimensions.height)} px · {formatNumber(dpi)} DPI</bdi>
      </figcaption>}
    </figure>
  </section>;
}

export function PageImageExportDialog({ filename, page, pages, source, reader, loadFile, close, initialFormat = 'png', initialScope = 'current', optionalContent }) {
  const { t, direction, formatNumber } = useLanguage();
  const [attempt, retry] = useState(0);
  const { opened, locked, sourceError, sourceProgress, lifetime } = usePdfExtractionSource({ source, reader, loadFile, attempt });
  const [scope, setScope] = useState(initialScope);
  const [range, setRange] = useState(String(page));
  const [format, setFormat] = useState(initialFormat);
  const [resolution, setResolution] = useState('150');
  const [quality, setQuality] = useState(90);
  const [gray, setGray] = useState(false);
  const [marks, setMarks] = useState(true);
  const [previewPage, setPreviewPage] = useState(page);
  const [previewAttempt, retryPreview] = useState(0);
  const [previewImage, setPreviewImage] = useState(null);
  const [progress, setProgress] = useState(null);
  const [stopped, setStopped] = useState(false);
  const [error, setError] = useState(null);
  const [requestedDownload, setRequestedDownload] = useState('');
  const task = useRef(null);
  const rangeHint = useId();
  const [stopButton, focusStop] = useFocusRequest();
  const [downloadButton, focusDownload] = useFocusRequest();
  const [previewDownloadButton, focusPreviewDownload] = useFocusRequest();
  const [scopeField, focusScope] = useFocusRequest();

  const selected = useMemo(() => pageSelection(scope === 'current' ? String(page) : scope === 'all' ? '1-' : range,
    pages, pageImageLimits.pages), [page, pages, scope, range]);
  const resolutionText = normalizeDigits(resolution).trim();
  const dpi = /^\d+$/u.test(resolutionText) ? Number(resolutionText) : NaN;
  const validDpi = Number.isInteger(dpi) && dpi >= pageImageLimits.minDpi && dpi <= pageImageLimits.maxDpi;
  const settings = { dpi, format, quality, gray, marks, optionalContent };
  const planKey = selected && validDpi ? [attempt, selected.join(','), dpi].join(':') : null;
  const inspection = useImageWork(opened, planKey, lifetime, (signal) => planPageImages(opened, selected, dpi, signal));
  const plan = inspection?.value;
  const oversized = plan?.find((item) => item.oversized);
  const viewed = selected?.includes(previewPage) ? previewPage : selected?.[0] ?? page;
  const dimensions = plan?.find((item) => item.number === viewed);
  const previewKey = planKey === null ? null :
    [attempt, viewed, dpi, format, quality, gray, marks, optionalContent?.getHash(), previewAttempt].join(':');
  const preview = useImageWork(opened, previewKey, lifetime, async (signal) => {
    try { return { blob: await renderPageImage(opened, viewed, settings, signal, true) }; }
    catch (issue) {
      if (issue instanceof PageImageSourceLimitError) return { limitedPage: issue.page };
      throw issue;
    }
  });
  const previewUrl = useBlobUrl(preview.value?.blob);
  const previewLimit = preview.value?.limitedPage;
  const exportLimit = error instanceof PageImageSourceLimitError ? error.page : null;
  const limitMessage = (number) => t('第 {page} 页包含超出浏览器渲染限制的图片。请选择不含此页的范围，或关闭此窗口下载 PDF。',
    'Page {page} contains an image that exceeds the browser rendering limit. Choose a range without this page, or close this dialog to download the PDF.',
    { page: formatNumber(number) });
  const previewImageState = previewImage?.url === previewUrl ? previewImage?.state : undefined;
  const previewReady = previewImageState === 'loaded';
  const busy = Boolean(progress);
  const [beforeExample, afterExample] = t('按输入顺序导出，例如 {example}。',
    'Export in the order entered, for example {example}.').split('{example}');
  const clearOutcome = () => {
    setRequestedDownload('');
    setStopped(false);
    setError(null);
  };

  async function save(output, restoreFocus = focusDownload) {
    if (!opened || !output?.length || task.current ||
        output.some(({ number, oversized }) => oversized || number === previewLimit || number === exportLimit)) return;
    const controller = new AbortController();
    const session = lifetime.current;
    const signal = AbortSignal.any([session, controller.signal]);
    task.current = controller;
    clearOutcome();
    const advance = (physical, index) => setProgress({ physical, index, count: output.length });
    advance(output[0].number, 0);
    focusStop();
    let recoverScope = false;
    try {
      const multiple = output.length > 1;
      const blob = multiple ? await makePageImageArchive(opened, filename, output, settings, signal, advance) :
        await renderPageImage(opened, output[0].number, settings, signal);
      signal.throwIfAborted();
      const name = multiple ? pdfBase(filename) + ' - images.zip' : pageImageName(filename, output[0].number, format, 0, 1);
      downloadBlob(blob, name);
      setRequestedDownload(name);
    } catch (issue) {
      if (controller.signal.aborted && !session.aborted) setStopped(true);
      else if (!signal.aborted) {
        recoverScope = issue instanceof PageImageSourceLimitError;
        setError(issue);
      }
    } finally {
      task.current = null;
      if (!session.aborted) {
        setProgress(null);
        if (recoverScope) focusScope();
        else restoreFocus();
      }
    }
  }

  const scopeError = !selected && t('请选择实际第 1 至 {max} 页。每次最多导出 {limit} 页。',
    'Choose physical pages from 1 to {max}. Export up to {limit} pages at a time.',
    { max: formatNumber(pages), limit: formatNumber(pageImageLimits.pages) });
  return <Dialog title={t(...pageImageExportTitle)} dir={direction} className="page-image-dialog page-image-export-dialog" wide dismiss={close}>
    <p className="page-image-source" dir="auto"><Image size={17} aria-hidden="true" />{filename}</p>
    {locked && <p role="status">{t('这份 PDF 限制内容提取。', 'This PDF restricts content extraction.')}</p>}
    {!opened && !locked && !sourceError && <Loader {...sourceProgress}>{t('正在打开用于导出的 PDF…', 'Opening the PDF for export…')}</Loader>}
    {sourceError && <div className="page-image-preview-error">
      <div className="error-text" role="alert">
        <p>{t('无法打开用于导出图片的 PDF。', 'The PDF could not be opened for image export.')}</p>
        <DiagnosticDetails label={t('技术详情', 'Technical details')} message={sourceError} />
      </div>
      <Button icon={RotateCcw} onClick={() => retry(attempt + 1)}>{t('重试打开', 'Retry opening')}</Button>
    </div>}
    {opened && <div className="page-image-layout">
      <fieldset className="page-image-settings" aria-label={t('导出设置', 'Export settings')} disabled={busy} onChange={clearOutcome}>
        <label className="field">{t('导出哪些页面', 'Pages to export')}
          <select ref={scopeField} aria-label={t('导出哪些页面', 'Pages to export')} value={scope} onChange={(event) => setScope(event.target.value)}>
            <option value="current">{t('当前页', 'Current page')}</option>
            <option value="range">{t('指定页码', 'Page range')}</option>
            <option value="all">{t('全部页面', 'All pages')}</option>
          </select>
        </label>
        {scope === 'range' && <label className="field">{t('页码范围', 'Page numbers')}
          <input dir="ltr" aria-label={t('页码范围', 'Page numbers')} value={range}
            onPaste={pastePageRange} onChange={(event) => setRange(event.target.value)}
            aria-invalid={!selected} aria-describedby={rangeHint} />
          <span id={rangeHint} className="muted">{beforeExample}<bdi dir="ltr">{formatNumber(3)}, {formatNumber(1)}–{formatNumber(2)}</bdi>{afterExample}</span>
        </label>}
        {scopeError && <p className="error-text" role="status">{scopeError}</p>}
        <div className="page-image-format">
          <label className="field">{t('格式', 'Image format')}
            <select aria-label={t('格式', 'Image format')} value={format} onChange={(event) => setFormat(event.target.value)}>
              <option value="png">PNG</option><option value="jpg">JPEG</option>
            </select>
          </label>
          <label className="field">{t('色彩', 'Color')}
            <select aria-label={t('色彩', 'Color')} value={gray ? 'gray' : 'color'} onChange={(event) => setGray(event.target.value === 'gray')}>
              <option value="color">{t('彩色', 'Color')}</option><option value="gray">{t('灰度', 'Grayscale')}</option>
            </select>
          </label>
        </div>
        <label className="field">{t('分辨率 (DPI)', 'Resolution (DPI)')}
          <input type="text" inputMode="numeric" dir="ltr" className="page-image-dpi" value={resolution} aria-invalid={!validDpi} onChange={(event) => setResolution(event.target.value)} />
        </label>
        <div className="page-image-presets" aria-label={t('常用分辨率', 'Resolution presets')} role="group">
          {[72, 150, 300].map((value) => <Button key={value} aria-pressed={dpi === value} onClick={() => {
            setResolution(String(value));
            clearOutcome();
          }}><bdi dir="ltr">{formatNumber(value)} DPI</bdi></Button>)}
        </div>
        {!validDpi && <p className="error-text" role="status">{t('请输入 36 至 600 之间的整数。', 'Enter a whole number from 36 to 600 DPI.')}</p>}
        {format === 'jpg' && <label className="field">
          <span className="page-image-quality-name">{t('JPEG 质量', 'JPEG quality')} <bdi dir="ltr"><strong>{formatNumber(quality)}%</strong></bdi></span>
          <input dir="ltr" aria-label={t('JPEG 质量', 'JPEG quality')} type="range" min="40" max="100" value={quality}
            onChange={(event) => setQuality(Number(event.target.value))} />
        </label>}
        <label className="page-image-check"><input type="checkbox" checked={marks} onChange={(event) => setMarks(event.target.checked)} />
          {t('包含可见批注和表单值', 'Include visible annotations and form values')}</label>
        {oversized && <p role="status" className="error-text">{t(
          '第 {page} 页将生成 {width} × {height} 像素。请降低分辨率或调整页码。',
          'Page {page} would be {width} × {height} pixels. Lower the resolution or adjust the selection.',
          { page: formatNumber(oversized.number), width: formatNumber(oversized.width), height: formatNumber(oversized.height) })}</p>}
        {inspection.error && <p className="error-text" role="status">{t('无法读取选中页的尺寸。', 'The selected page sizes could not be read.')}</p>}
      </fieldset>
      <ImagePreview dpi={dpi} selected={selected ?? []} viewed={viewed} dimensions={dimensions} busy={busy}
        available={previewKey !== null} url={previewUrl} ready={previewReady} error={preview.error || previewImageState === 'failed'}
        limitMessage={previewLimit && limitMessage(previewLimit)}
        report={(state) => setPreviewImage({ url: previewUrl, state })} retry={() => retryPreview((count) => count + 1)}
        choose={(next) => { setPreviewPage(next); clearOutcome(); }} />
    </div>}
    {stopped && <p role="status">{t('已停止导出。页码和设置已保留。', 'Export stopped. Your pages and settings are kept.')}</p>}
    {exportLimit && exportLimit !== previewLimit && <p className="error-text" role="alert">{limitMessage(exportLimit)}</p>}
    {error && !exportLimit && <div className="error-text" role="alert">
      <p>{t('无法完成图片导出。', 'The image export could not finish.')}</p>
      <DiagnosticDetails label={t('技术详情', 'Technical details')} message={error.message} />
    </div>}
    <p role="status" className={requestedDownload ? 'muted' : 'sr-only'}>
      {requestedDownload && <DownloadCopyNotice name={requestedDownload} />}
    </p>
    <div className="dialog-actions page-image-actions">
      {busy ? <>
        <Loader value={progress.index} max={progress.count}>
          {t('正在绘制第 {page} 页（{index}/{count}）', 'Rendering page {page} ({index} of {count})', {
          page: formatNumber(progress.physical), index: formatNumber(progress.index + 1), count: formatNumber(progress.count),
        })}</Loader>
        <Button ref={stopButton} onClick={() => task.current?.abort()}>{t('停止导出', 'Stop export')}</Button>
      </> : <>
        {selected && opened && <span className="muted page-image-count">{selected.length === 1 ?
          t('选中 {count} 页', '{count} page selected', { count: formatNumber(selected.length) }) :
          t('选中 {count} 页', '{count} pages selected', { count: formatNumber(selected.length) })}</span>}
        {plan?.length > 1 && <Button icon={ArrowDownToLine} ref={previewDownloadButton}
          onClick={() => save([dimensions], focusPreviewDownload)} disabled={!previewReady || !dimensions || dimensions.oversized}>
          {t('仅下载预览页', 'Download previewed page')}</Button>}
        <Button variant="primary" icon={selected?.length > 1 ? Archive : ArrowDownToLine} ref={downloadButton}
          disabled={!plan?.length || Boolean(oversized || previewLimit || exportLimit)} onClick={() => save(plan)}>
          {selected?.length > 1 ? t('下载图片 ZIP', 'Download image ZIP') : t('下载图片', 'Download image')}</Button>
      </>}
    </div>
  </Dialog>;
}
