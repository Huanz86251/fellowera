import { Paperclip } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, DiagnosticDetails, useBlobUrl } from '../shared/ui.jsx';
import { bomlessTsvEncoding } from '../shared/tabular.js';
import { PagePlacementPreview } from './edit/PagePlacementPreview.jsx';
import { photoDeclaredSize } from './edit/photo-input.js';
import { pagePng, startPdf } from './engine.js';
import { attachmentLimits, attachmentPreviewType } from './pdf-attachments.js';

async function renderEmbeddedPage(bytes, signal) {
  const reader = startPdf(new File([bytes], 'Embedded document.pdf', { type: 'application/pdf' }), signal);
  const canvas = document.createElement('canvas');
  try {
    const engine = await reader.info;
    if (!engine.extractAllowed) throw new Error('The attached PDF restricts previewing its content.');
    const page = await reader.page(1);
    const { width, height } = page.getViewport({ scale: 1 });
    const scale = Math.min(1, 760 / Math.max(width, height));
    return { blob: await pagePng(page, canvas, scale, signal), pages: engine.total };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    await reader.close();
  }
}

export async function makeAttachmentPreview(filename, bytes, signal) {
  const length = bytes.byteLength;
  if (length > attachmentLimits.preview) return { limited: true };
  const format = attachmentPreviewType(filename, bytes);
  if (!format) return { unsupported: true };
  if (format === 'application/pdf') return renderEmbeddedPage(bytes, signal);
  if (format.startsWith('image/')) {
    const blob = new Blob([bytes], { type: format });
    const size = await photoDeclaredSize(blob);
    if (!size || size.width < 1 || size.height < 1 || size.width * size.height > 16_000_000) return { unsupported: true };
    return { blob };
  }
  const hint = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  const sample = bytes.subarray(0, attachmentLimits.text);
  const utf8Bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const inferred = hint === 'utf-8' && !utf8Bom && /\.tsv$/i.test(filename) ? bomlessTsvEncoding(sample, length) : undefined;
  if (inferred === 'unclear') return { unsupported: true };
  const content = new TextDecoder(inferred ?? hint).decode(sample, { stream: sample.byteLength < length });
  if (content.includes('\0')) return { unsupported: true };
  return { text: content, truncated: sample.byteLength < length };
}

export function EmbeddedAttachmentPreview({ preview }) {
  const { t, formatNumber } = useLanguage();
  const url = useBlobUrl(preview?.blob);
  if (!preview) return null;
  return <section className="attachment-file-preview" aria-label={t('附件预览', 'Attachment preview')}>
    {preview.limited ? <p>{t('超过 8 MiB 的附件可下载查看。', 'Download attachments over 8 MiB to view them.')}</p> :
      preview.unsupported ? <p>{t('此文件可下载查看。', 'Download this file to view it.')}</p> :
        url ? <figure><img src={url} alt={preview.pages ? t('附件 PDF 首页', 'First page of attached PDF') : t('附件图片', 'Attached image')} />
          {preview.pages && <figcaption>{t('首页 · 共 {count} 页', 'First page · {count} pages', { count: formatNumber(preview.pages) })}</figcaption>}</figure> :
          preview.text != null ? <><pre dir="auto">{preview.text || t('空文件', 'Empty file')}</pre>
            {preview.truncated && <p>{t('显示前 64 KiB。', 'Showing the first 64 KiB.')}</p>}</> : null}
  </section>;
}

export function AttachmentPlacement({ page, preview, render, signal, rect, choose }) {
  const { t } = useLanguage();
  if (preview.error) return <div className="pdf-placement-preview">
    <p role="alert">{t('无法预览此页', 'Page preview unavailable')}</p>
    <DiagnosticDetails label={t('技术详情', 'Technical details')} message={preview.error} />
    <Button onClick={preview.retry}>{t('重试预览', 'Retry preview')}</Button>
  </div>;
  return <PagePlacementPreview {...{ page, render, signal, choose }} ready={preview.ready} mark={rect} scrollToPreview
    label={t('在预览中选择附件位置', 'Place attachment on preview')} alt={t('要放置附件的页面', 'Page for the attachment')}>
    {(position) => <span className="attachment-placement-mark" style={position} aria-label={t('附件位置', 'Attachment position')}>
      <Paperclip aria-hidden="true" size={14} /></span>}
  </PagePlacementPreview>;
}
