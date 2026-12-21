import { FailureMessage } from '../../shared/FailureMessage.jsx';
import { useEffect, useId, useRef, useState } from 'react';
import { ImagePlus, RotateCcw, RotateCw, ScanLine } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, DiagnosticDetails, Dialog, Empty, Loader, sizeLabel, useBlobUrl } from '../../shared/ui.jsx';
import { fullPhotoCorners } from './image-perspective.js';
import { PhotoCorners } from './PhotoCorners.jsx';
import { usePhotoProcessing } from './usePhotoProcessing.js';
import { PhotoPreview } from './PhotoPreview.jsx';
import { photoInputBytes } from './photo-input.js';
import { neutralPhotoSettings as neutral, enhancedPhotoSettings as scanQuality, photoInputAccept } from './photo-settings.js';
import { linkDialogDescription } from './dialog-description.js';

export function PhotoDialog({ scan, signature = false, replacement = false, perspective = false, review = false, initialSettings, input, dropPage, close, place, placementError }) {
  const { t, direction, locale } = useLanguage();
  const descriptionId = useId();
  const description = [
    dropPage && t('第 {page} 页', 'Page {page}', { page: dropPage }),
    perspective && t('选择照片，拉正纸张边界，再放入当前 PDF。', 'Choose a photo, straighten its paper boundary, and place it in the current PDF.'),
  ].filter(Boolean).join(' ');
  const [file, setFile] = useState(input ?? null);
  const [settings, setSettings] = useState(initialSettings ?? (scan ? scanQuality : { ...neutral, crop: { ...neutral.crop, enabled: perspective } }));
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const photo = usePhotoProcessing(file, settings);
  const picker = useRef(null);
  const chooseButton = useRef(null);
  const canChoosePhoto = !scan && !review;
  const chooseLabel = t('选择图片', 'Choose an image');
  const intakeBusy = exporting || photo.detecting;
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const originalUrl = useBlobUrl(photo.original?.blob);
  const adjustedUrl = useBlobUrl(photo.preview?.blob);
  const blocked = exporting || photo.detecting || !photo.opened;
  const cornersAvailable = !scan && !signature && photo.original?.sourceWidth >= 16 && photo.original?.sourceHeight >= 16;
  const correctedPreview = <PhotoPreview url={adjustedUrl} pending={!photo.previewReady} />;
  const previewIssue = replacement && !error && photo.error;

  function accept(next) {
    if (!next) return;
    if (next.size > photoInputBytes) {
      setError(t('请选择 30 MiB 以内的图片。', 'Choose an image below 30 MiB.'));
      return;
    }
    setError(''); setSettings((previous) => ({ ...previous, crop: { ...previous.crop, points: fullPhotoCorners }, rotation: 0 })); setFile(next);
  }
  async function finish() {
    if (!photo.previewReady || exporting || photo.detecting) return;
    setExporting(true);
    setError('');
    try {
      const result = review ? await photo.thumbnail() : await photo.fullResolution();
      if (alive.current) await place({ ...result, settings });
    } catch (failure) {
      if (alive.current && failure.name !== 'AbortError') setError(
        <FailureMessage failure={failure} fallback={t('无法转换这张图片。', 'The image could not be converted.')} />);
    } finally { if (alive.current) setExporting(false); }
  }
  return <Dialog title={review ? t('调整这一张照片', 'Adjust this photo') : perspective ? t('拉正斜拍照片', 'Correct a document photo') : scan ? t('增强扫描页', 'Enhance a scanned page') : signature ? t('调整签名图片', 'Adjust the signature image') :
    replacement ? t('原位更换图片', 'Replace a page image') :
    t('调整并插入图片', 'Adjust and insert an image')} dismiss={close} wide className="photo-dialog"
    dir={direction} initialFocus={canChoosePhoto ? chooseButton : undefined}
    description={description && <span id={descriptionId} ref={linkDialogDescription}>{description}</span>} onPaste={(event) => {
    if (canChoosePhoto && !exporting && !photo.detecting && event.clipboardData.files[0]) { event.preventDefault(); accept(event.clipboardData.files[0]); }
  }}>
    {review && file && <p className="photo-current-file" dir="auto">{file.name} · {sizeLabel(file.size, locale)}</p>}
    {canChoosePhoto && <div className="photo-intake" onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDrop={(event) => { event.preventDefault(); if (!exporting && !photo.detecting) accept(event.dataTransfer.files[0]); }}>
      <div className="photo-intake-controls">
        <Button ref={chooseButton} icon={ImagePlus} disabled={intakeBusy} onClick={() => picker.current?.click()}>{chooseLabel}</Button>
        <input ref={picker} className="sr-only" type="file" tabIndex={-1} aria-hidden="true" aria-label={chooseLabel} accept={photoInputAccept}
          disabled={intakeBusy} onChange={(event) => { accept(event.target.files[0]); event.target.value = ''; }} />
        <span className="muted">{t('也可将图片拖到这里，或粘贴剪贴板中的图片。', 'You can also drop a picture here or paste it from the clipboard.')}</span>
      </div>
      {file && <p className="photo-current-file" dir="auto">{file.name || t('已选图片', 'Selected image')} · {sizeLabel(file.size, locale)}
        {photo.original && ' · ' + photo.original.sourceWidth + ' × ' + photo.original.sourceHeight + ' px'}</p>}
    </div>}
    {!file && <Empty icon={ImagePlus} title={t('先选择一张图片', 'Choose a picture first')} />}
    {file && !photo.opened && !photo.error && <Loader>{t('正在准备图片预览…', 'Preparing image previews…')}</Loader>}
    {photo.original && <>
      {cornersAvailable && <PhotoCorners source={photo.original} url={originalUrl} value={settings.crop}
        change={(crop) => setSettings({ ...settings, crop })} disabled={blocked} detecting={photo.detecting} detect={photo.detect} preview={correctedPreview} />}
      {(!cornersAvailable || !settings.crop.enabled) && <div className="photo-previews">
        <PhotoPreview url={originalUrl} original />
        {correctedPreview}
      </div>}
      {!photo.previewReady && photo.opened && !photo.error && <p className="photo-preview-status"><Loader>{t('正在更新预览…', 'Updating image preview…')}</Loader></p>}
      {photo.original.sourceWidth * photo.original.sourceHeight > 1_200_000 && <p className="photo-preview-status">{t('预览为缩略图。应用时以原图生成，最高 1,000 万像素。',
        'Preview uses a smaller image. Apply uses the original, up to 10 megapixels.')}</p>}
      <fieldset className="photo-sliders" disabled={blocked}>
        {[
          ['balance', t('白平衡', 'White balance'), t('按亮边估计纸张的中性色', 'Neutralize the paper color using bright edges')],
          ['paper', t('提亮底色', 'Whiten paper'), t('让浅色背景和 PDF 白底更接近', 'Bring light paper closer to the PDF background')],
          ['sharpness', t('锐化', 'Sharpen'), t('加强文字或细节的边缘', 'Strengthen text and detail edges')],
        ].map(([key, label, description]) => <label className="field photo-range" key={key}>
          <span>{label}<output>{settings[key]}%</output></span>
          <input aria-label={label} type="range" min="0" max="100" value={settings[key]} onChange={(event) =>
            setSettings({ ...settings, [key]: Number(event.target.value) })} />
          <small>{description}</small>
        </label>)}
        {!scan && <label className="check-label"><input type="checkbox" checked={settings.trim} onChange={(event) => setSettings({ ...settings, trim: event.target.checked })} />
          {t('裁去多余白边', 'Trim blank borders')}</label>}
        {!scan && <Button icon={RotateCw} onClick={() => setSettings({ ...settings, rotation: (settings.rotation + 90) % 360 })}>
          {t('旋转 90°', 'Rotate 90°')}</Button>}
      </fieldset>
      {scan && <p className="muted">{t('增强结果会作为整页图层插入，可以撤销或移除。', 'The adjusted image is placed over this page as a removable layer.')}</p>}
    </>}
    {(error || photo.error || placementError) && <p role="alert" className="error-text">{previewIssue ?
      t('无法使用这张图片，请选择其他图片。', 'Choose another image to use for the replacement.') :
        error || (photo.error ? <FailureMessage failure={photo.error} fallback={t('无法生成预览，请重试。', 'Could not prepare the preview. Try again.')} /> : placementError)}</p>}
    {previewIssue && <DiagnosticDetails label={t('技术详情', 'Technical details')} message={previewIssue} />}
    {photo.error && <Button disabled={exporting} onClick={() => { setError(''); photo.retry(); }}>{t('重试图片预览', 'Retry image preview')}</Button>}
    <div className="dialog-actions">
      <Button onClick={close}>{t('取消', 'Cancel')}</Button>
      {photo.original && <Button icon={ScanLine} disabled={blocked} onClick={() => setSettings({ ...scanQuality, trim: settings.trim, rotation: settings.rotation, crop: settings.crop })}>{t('自动增强', 'Auto-enhance')}</Button>}
      {photo.original && <Button icon={RotateCcw} disabled={blocked} onClick={() => setSettings(neutral)}>{t('还原', 'Reset')}</Button>}
      <Button variant="primary" disabled={!photo.previewReady || exporting || photo.detecting} icon={scan ? ScanLine : ImagePlus} onClick={finish}>
        {exporting ? review ? t('正在保存调整…', 'Saving adjustments…') : t('正在生成图片…', 'Preparing full-resolution image…') : review ? t('保留这张照片的调整', 'Keep photo adjustments') : scan ? t('应用到本页', 'Apply to this page') :
          replacement ? t('在原位替换', 'Apply replacement') : dropPage ? t('插入图片', 'Insert image') : t('去页面上放置', 'Place on the page')}
      </Button>
    </div>
  </Dialog>;
}
