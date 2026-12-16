import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ChevronLeft, ChevronRight, FileImage } from 'lucide-react';
import { createWorkerClient } from '../data/client.js';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, DiagnosticDetails, Dialog, DownloadCopyNotice, IconButton, Loader, useBlobUrl } from '../shared/ui.jsx';
import { PdfPageJump } from './PdfPageJump.jsx';
import { pdfBase } from './compression-archive.js';
import { embeddedImageRestrictions, embeddedImagesTitle } from './tool-catalog.js';
import { usePdfRequest } from './usePdfValue.js';
import './page-image-export.css';
import './embedded-image-dialog.css';

const imageFormats = {
  jpeg: { suffix: 'jpg', type: 'image/jpeg', label: ['原 JPEG', 'Stored JPEG'], download: ['下载 JPEG', 'Download JPEG'] },
  png: { suffix: 'png', type: 'image/png', label: ['PNG', 'PNG'], download: ['下载 PNG', 'Download PNG'] },
};
const transparentPngLabel = ['保留透明度的 PNG', 'PNG with transparency'];

function useImageDocument(file, allowCopy, lifetime, attempt) {
  const [state, setState] = useState(null);
  useEffect(() => {
    if (lifetime.aborted) return;
    let client;
    let active = true;
    const update = (result) => { if (active) setState({ file, attempt, ...result }); };
    const stop = () => { active = false; client?.close(); };
    lifetime.addEventListener('abort', stop, { once: true });
    try {
      client = createWorkerClient(new Worker(new URL('./embedded-images.worker.js', import.meta.url), { type: 'module' }));
      client.call('open', { file, allowCopy }, (progress) => update({ progress })).then((result) => {
        update({ result, client: result.status === 'ready' ? client : null });
        if (result.status !== 'ready') client.close();
      }, (error) => update({ error: error.message }));
    } catch (error) {
      update({ error: error.message });
    }
    return () => {
      lifetime.removeEventListener('abort', stop);
      stop();
    };
  }, [file, allowCopy, lifetime, attempt]);
  return state?.file === file && state.attempt === attempt ? state : null;
}

async function imageRequest(client, action, payload, signal) {
  signal.throwIfAborted();
  try {
    return await client.call(action, payload);
  } catch (error) {
    signal.throwIfAborted();
    // A stopped worker can reject while the dialog and its request are still active.
    if (error.name === 'AbortError') throw new Error(error.message);
    throw error;
  }
}

export function EmbeddedImageDialog({ file, page: initialPage, pages, allowCopy, signal, close }) {
  const { t, direction, locale, formatNumber } = useLanguage();
  const [attempt, retry] = useState(0);
  const [page, setPage] = useState(initialPage);
  const [selection, select] = useState(null);
  const [download, setDownload] = useState('');
  const [preview, setPreview] = useState(null);
  const pageInput = useRef(null);
  const source = useImageDocument(file, allowCopy, signal, attempt);
  const client = source?.client;
  const scanKey = useMemo(() => client ? { client, page } : null, [client, page]);
  const scan = usePdfRequest(scanKey, signal, (request) => imageRequest(client, 'scan', { page }, request));
  const rows = scan.value?.images ?? [];
  const picked = rows.find(({ id }) => id === selection) ?? rows[0];
  const pickedId = picked?.id;
  const format = imageFormats[picked?.format];
  const assetKey = useMemo(() => pickedId ? { scanKey, id: pickedId } : null, [scanKey, pickedId]);
  const asset = usePdfRequest(assetKey, signal, (request) => imageRequest(client, 'load', { id: pickedId }, request));
  const picture = useMemo(() => format && asset.value?.status === 'ready' && asset.value.format === picked?.format
    ? new Blob([asset.value.bytes], { type: format.type }) : null, [asset.value, format, picked?.format]);
  const url = useBlobUrl(picture);
  const decoded = Boolean(url && preview?.url === url && preview.ready);
  const decodeFailed = Boolean(url && preview?.url === url && !preview.ready);
  const previewFailed = decodeFailed || asset.error || asset.value?.status === 'unsupported';
  const restriction = embeddedImageRestrictions[source?.result?.reason];
  const opening = !source?.result && !source?.error;
  const openFailed = source?.error || source?.result?.status === 'unsupported' && !restriction;
  const limit = client ? source.result.pages : pages;
  const previewLabel = t('图片预览', 'Image preview');
  const pageLabel = t('实际第 {page} 页', 'Physical page {page}', { page: formatNumber(page) });
  const choicesLabel = t('本页图片', 'Images on this page');
  const nameFor = (index) => t('图片 {order}', 'Image {order}', { order: formatNumber(index + 1) });
  const dimensions = (row) => <bdi dir="ltr">{formatNumber(row.width)} × {formatNumber(row.height)} px</bdi>;

  function go(next) {
    if (next === page) return;
    setDownload('');
    select(null);
    setPage(next);
  }

  function reopen() {
    setDownload('');
    retry((previous) => previous + 1);
    pageInput.current?.focus();
  }

  function save() {
    if (!decoded || signal.aborted) return;
    const name = pdfBase(file.name) + ' - page ' + page + ' - image ' + (rows.indexOf(picked) + 1) + '.' + format.suffix;
    downloadBlob(picture, name);
    setDownload(name);
  }

  return <Dialog title={t(...embeddedImagesTitle)} wide dir={direction} className="page-image-dialog embedded-image-dialog"
    dismiss={close} initialFocus={pageInput}
    description={t('选择一张图片。JPEG 保留 PDF 中存储的原始字节。PNG 由 PDF 中的色彩数据重建，并在支持时保留透明度。',
      'Choose one image. JPEG downloads preserve the stored bytes. PNGs are rebuilt from the PDF’s color data, preserving supported transparency when present.')}>
    <p className="page-image-source"><FileImage size={17} aria-hidden="true" /><bdi>{file.name}</bdi></p>
    <div className="page-image-layout">
      <div className="page-image-settings">
        <div className="embedded-image-navigation">
          <PdfPageJump current={page} pages={limit} inputRef={pageInput} go={go} className="field"
            initialLabel={new Intl.NumberFormat(locale, { useGrouping: false }).format(page)}
            label={t('要检查的实际页码', 'Physical page to check')} />
          <div className="page-image-arrows">
            <IconButton icon={ChevronLeft} label={t('预览前一页', 'Previous preview page')} disabled={page <= 1} onClick={() => go(page - 1)} />
            <IconButton icon={ChevronRight} label={t('预览后一页', 'Next preview page')} disabled={page >= limit} onClick={() => go(page + 1)} />
          </div>
        </div>
        {opening && <Loader value={source?.progress?.read} max={source?.progress?.total}>
          {t('正在打开用于导出的 PDF…', 'Opening the PDF for export…')}
        </Loader>}
        {restriction && <p role="status">{t(...restriction)}</p>}
        {openFailed && <div className="embedded-image-issue">
          <p className="error-text" role="alert">{t('无法打开这份 PDF 来提取内嵌图片。', 'This PDF could not be opened for embedded image extraction.')}</p>
          {source?.error && <DiagnosticDetails label={t('技术详情', 'Technical details')} message={source.error} />}
          <Button onClick={reopen}>{t('重试', 'Retry')}</Button>
        </div>}
        {scan.pending && <Loader>{t('正在检查本页图片…', 'Checking images on this page…')}</Loader>}
        {(scan.error || scan.value?.status === 'unsupported' && scan.value.reason !== 'encoding') &&
          <p role="status">{t('无法检查本页的内嵌图片。', 'This page could not be checked for embedded images.')}</p>}
        {scan.error && <Button onClick={reopen}>{t('重试', 'Retry')}</Button>}
        {scan.value && !rows.length && (scan.value.status !== 'unsupported' || scan.value.reason === 'encoding') &&
          <p role="status">{t('本页没有可提取的受支持图片。', 'This page has no supported images to extract.')}</p>}
        {(scan.value?.status === 'partial' || scan.value?.reason === 'encoding') &&
          <p className="muted" role="status">{t('本页有部分图片无法提取。', 'Some images on this page could not be extracted.')}</p>}
        {rows.length > 0 && <section className="embedded-image-choices" aria-label={choicesLabel}>
          <h3>{choicesLabel}</h3>
          {rows.map((row, index) => <Button key={row.id} aria-pressed={picked?.id === row.id}
            onClick={() => { select(row.id); setDownload(''); }}>
            <span className="embedded-image-label">{nameFor(index)}<small>{t(...(row.hasAlpha ? transparentPngLabel : imageFormats[row.format].label))}</small></span>{dimensions(row)}
          </Button>)}
        </section>}
      </div>
      <section className="page-image-review" aria-label={previewLabel}>
        <figure className="page-image-figure">
          <div className="page-image-paper" data-transparency={picked?.hasAlpha && url ? true : undefined}>
            {url && !decodeFailed ? <img key={url} src={url} alt={previewLabel}
              onLoad={(event) => setPreview({ url, ready: event.currentTarget.naturalWidth > 0 })}
              onError={() => setPreview({ url, ready: false })} /> :
              asset.pending ? <Loader>{t('正在读取所选图片…', 'Loading the selected image…')}</Loader> :
              previewFailed ? <div>
                <p role="status">{t('无法打开所选图片。', 'The selected image could not be opened.')}</p>
                {asset.error && <Button onClick={reopen}>{t('重试', 'Retry')}</Button>}
              </div> : <FileImage aria-hidden="true" size={28} />}
          </div>
          <figcaption><span>{pageLabel}</span>{picked && dimensions(picked)}</figcaption>
        </figure>
      </section>
    </div>
    <div className="dialog-actions page-image-actions">
      {download && <span role="status" className="page-image-count"><DownloadCopyNotice name={download} /></span>}
      <Button onClick={close}>{t('关闭', 'Close')}</Button>
      <Button icon={ArrowDownToLine} variant="primary" onClick={save} disabled={!decoded}>
        {format ? t(...format.download) : t('下载图片', 'Download image')}
      </Button>
    </div>
  </Dialog>;
}
