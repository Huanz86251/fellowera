import { Image, ImagePlus, RotateCcw, RotateCw, Trash2 } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, DiagnosticDetails, Loader } from '../../shared/ui.jsx';

export function pageImageIssue(issue, t) {
  const messages = {
    limit: t('编辑页面原图支持 64 MiB 以内的 PDF。', 'Editing page images supports PDFs up to 64 MiB.'),
    signed: t('此文件含数字签名，请保留原件。', 'This file contains a digital signature. Keep the original.'),
    encrypted: t('此 PDF 受密码保护。', 'This PDF is password-protected.'),
    inline: t('这页含内联图片，暂时无法单独调整原图。', 'This page contains inline pictures and cannot be edited here.'),
    selection: t('图片已发生变化，请重新选中。', 'The image changed. Select it again.'),
    bounds: t('请把图片调整到页面范围内。', 'Keep the image within the page.'),
    image: t('无法使用这张图片，请选择其他图片。', 'Choose another image to use for the replacement.'),
  };
  return messages[issue] ?? t('无法安全调整这页的原图。', 'The images on this page could not be edited safely.');
}

export function PageImagePanel({ page, result, pending, progress, error, scanError, retry, selected, busy, select, edit, replace, replaceTrigger, insert }) {
  const { t, direction, formatNumber } = useLanguage();
  return <section className="pdf-tool-section page-image-panel" dir={direction} aria-label={t('本页图片', 'Page images')}>
    <div className="page-image-heading">
      <h3>{t('本页图片', 'Page images')}</h3>
      <span>{t('第 {page} 页', 'Page {page}', { page: formatNumber(page) })}</span>
    </div>
    {pending && (progress?.total ? <Loader phase="read" value={progress.read} max={progress.total}>
      {t('正在读取 PDF…', 'Reading the PDF…')}</Loader> : <Loader phase="scan">{t('正在查找这页的图片…', 'Finding images on this page…')}</Loader>)}
    {error && <p className="error-text" role="alert">{error}</p>}
    {scanError && (retry ? <>
      <p className="error-text" role="alert">{t('无法读取页面图片，请重新扫描。', 'The page images could not be read. Try the scan again.')}</p>
      <DiagnosticDetails label={t('技术详情', 'Technical details')} message={scanError} />
      <Button disabled={busy} onClick={retry}>{t('重新扫描图片', 'Retry image scan')}</Button>
    </> : <p className="error-text" role="alert">{pageImageIssue(scanError, t)}</p>)}
    {selected && <div className="page-image-actions" role="group" aria-label={t('选中图片的操作', 'Selected image actions')}>
      <Button ref={replaceTrigger} icon={ImagePlus} variant="primary" disabled={busy} onClick={() => replace(selected)}>{t('原位换图', 'Replace in place')}</Button>
      <div className="page-image-turns">
        <Button icon={RotateCcw} disabled={busy} onClick={() => edit(selected, 'left')}>{t('左转 90°', 'Rotate left')}</Button>
        <Button icon={RotateCw} disabled={busy} onClick={() => edit(selected, 'right')}>{t('右转 90°', 'Rotate right')}</Button>
      </div>
      <Button icon={Trash2} disabled={busy} onClick={() => edit(selected, 'remove')}>{t('从本页移除', 'Remove from page')}</Button>
    </div>}
    {result?.images.length > 0 && <>
      <p className="muted">{selected ? t('拖动图片移动。用角点缩放，或用方向键微调。', 'Drag to move. Resize from a corner or use the arrow keys.') :
        t('在页面或下方列表中选择要调整的图片。', 'Select an image on the page or in the list.')}</p>
      <div className="page-image-list" role="group" aria-label={t('本页可编辑的图片', 'Editable images on this page')}>
        {result.images.map((image) => <button key={image.id} type="button" aria-pressed={selected?.id === image.id} disabled={busy}
          onClick={() => select(image)}>
          <Image size={15} aria-hidden="true" /><span>{t('图片 {order}', 'Image {order}', { order: formatNumber(image.order) })}</span>
          {image.pixels.every(Number.isFinite) && <small dir="ltr"><bdi>{formatNumber(image.pixels[0])}</bdi> × <bdi>{formatNumber(image.pixels[1])}</bdi> px</small>}
        </button>)}
      </div>
    </>}
    {result?.images.length === 0 && <p className="muted">{t('这一页没有可单独编辑的原图。', 'There are no individually editable images on this page.')}</p>}
    {result?.skipped && <p className="muted">{t('部分图片使用了编组或裁剪，保持原样。', 'Grouped or clipped graphics are kept in place.')}</p>}
    {insert && !pending && !retry && !result?.images.length && <Button icon={ImagePlus} disabled={busy} onClick={insert}>{t('插入新图片', 'Insert a new image')}</Button>}
  </section>;
}
