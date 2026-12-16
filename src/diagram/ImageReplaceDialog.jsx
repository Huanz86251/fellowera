import { useEffect, useId, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, useBlobUrl } from '../shared/ui.jsx';
import { fullImageCrop, imageCropForFrame, orientedImageCrop, unorientImageCrop } from './image-crop.js';
import { ImageCropPreview } from './ImageCropDialog.jsx';
import { drawingImageError, imageAccept, imageFile, imageResizeMessage, maxDrawingImageBytes, prepareImage } from './media.js';
import './image-replace.css';

export function ImageReplaceDialog({ item, signal, close, apply }) {
  const { t, formatNumber } = useLanguage();
  const [candidate, setCandidate] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef(null), picker = useRef(null), pending = useRef(null);
  const hint = useId();
  const url = useBlobUrl(candidate?.asset.blob);
  useEffect(() => () => pending.current?.abort(), []);

  async function choose(files) {
    if (!files.length) return;
    pending.current?.abort();
    pending.current = null;
    setCandidate(null);
    const [file] = files;
    if (files.length !== 1 || !imageFile(file) || file.size > maxDrawingImageBytes) {
      setBusy(false);
      setError(file.size > maxDrawingImageBytes ? t('图片超过 48 MiB，请选择较小的图片。', 'This image exceeds 48 MiB. Choose a smaller image.') :
        t('请选择一张图片。', 'Choose one image.'));
      return;
    }

    const controller = new AbortController();
    pending.current = controller;
    const active = AbortSignal.any([controller.signal, signal]);
    setError('');
    setBusy(true);
    try {
      active.throwIfAborted();
      const asset = await prepareImage(file, active);
      active.throwIfAborted();
      const crop = imageCropForFrame(item, asset);
      if (crop) {
        const centered = imageCropForFrame(item, asset, { ...fullImageCrop, radius: crop.radius });
        setCandidate({ asset, crop: orientedImageCrop(crop, item.imageFlip, item.imageRotation),
          centered: centered && orientedImageCrop(centered, item.imageFlip, item.imageRotation) });
      } else setError(t('图片与画框的比例差别太大。请另选图片，或先调整画框。',
        'These image and frame proportions are too far apart. Choose another image or resize the frame.'));
    } catch (failure) {
      if (!active.aborted) setError(failure.code === 'drawing-image-decode' ? drawingImageError(failure, t) :
        t('这张图片无法打开，请选择另一张图片。', 'This image could not be opened. Choose another image.'));
    } finally {
      if (pending.current === controller && !active.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  function update(crop) { setCandidate((current) => current && { ...current, crop }); }
  function paste(event) {
    const files = event.clipboardData?.files;
    if (!files?.length) return;
    event.preventDefault();
    event.stopPropagation();
    choose(files);
  }
  function drop(event) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    choose(event.dataTransfer.files);
  }

  return <Dialog title={t('替换图片', 'Replace image')} dismiss={close} wide className="diagram-image-replace-dialog"
    initialFocus={picker} onPaste={paste}>
    <div className="diagram-image-replace-body" onDragOver={(event) => {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault();
    }} onDrop={drop}>
      <div className="diagram-image-replace-intake">
        <Button ref={picker} icon={FolderOpen} onClick={() => input.current?.click()}>{t('选择本地图片', 'Choose local image')}</Button>
        <input ref={input} type="file" className="sr-only" tabIndex={-1} accept={imageAccept}
          aria-label={t('选择替换图片文件', 'Choose replacement image file')} onChange={(event) => {
            choose(event.currentTarget.files);
            event.currentTarget.value = '';
          }} />
        {candidate ? <span className="diagram-image-replace-name" dir="auto" title={candidate.asset.name}>{candidate.asset.name}</span> :
          <span className="muted">{t('也可以拖入或粘贴一张图片。', 'You can also drop or paste an image.')}</span>}
      </div>
      {busy && <Loader>{t('正在打开图片…', 'Opening image…')}</Loader>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {candidate && <>
        {candidate.asset.sourceSize && <p className="muted" role="status">{imageResizeMessage(candidate.asset, t, formatNumber)}</p>}
        <p id={hint} className="muted">{t('拖动取景框，或用方向键移动。框内部分会填满原有画框。',
          'Drag the crop frame or move it with the arrow keys. The area inside fills the existing picture frame.')}</p>
        <ImageCropPreview key={candidate.asset.id} source={candidate.asset} crop={candidate.crop} orientation={item} url={url}
          hint={hint} alt={t('替换图片预览', 'Replacement image preview')} adjustable={false} change={update} />
      </>}
      <div className="dialog-actions diagram-image-replace-actions">
        {candidate && <Button className="diagram-image-replace-center" disabled={busy || !candidate.centered}
          onClick={() => update(candidate.centered)}>{t('居中填满', 'Center and fill')}</Button>}
        <Button onClick={close}>{t('取消', 'Cancel')}</Button>
        <Button variant="primary" disabled={busy || !url}
          onClick={() => apply(candidate.asset, unorientImageCrop(candidate.crop, item.imageFlip, item.imageRotation))}>{t('应用替换', 'Apply replacement')}</Button>
      </div>
    </div>
  </Dialog>;
}
