import { isCompositionKey } from '../shared/keyboard.js';
import { useId, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Segmented, useBlobUrl, useCapturedGestureTouch } from '../shared/ui.jsx';
import { fullImageCrop, imageClipPath, imageCropFromPixels, imageCropPixels, orientedImageCrop, unorientImageCrop } from './image-crop.js';
import { imageFlipScale, orientedImageSize, rotateImageFrame } from './image-orientation.js';
import { clamp } from './model.js';
import './image-crop.css';

const handles = [[0, 0], [1, 0], [1, 1], [0, 1]];
const arrowDelta = { ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowRight: [1, 0], ArrowDown: [0, 1] };
const show = (value) => String(Math.round(value * 100) / 100);

function CropNumber({ label, value, min, max, update }) {
  const [draft, setDraft] = useState(null);
  function finish() {
    const number = Number(draft);
    if (draft?.trim() && Number.isFinite(number)) update(clamp(number, min, max));
    setDraft(null);
  }
  return <label className="field">{label}<input type="number" inputMode="decimal" min={min} max={max} step="any"
    value={draft ?? show(value)} onChange={(event) => setDraft(event.target.value)} onBlur={finish}
    onKeyDown={(event) => {
      if (isCompositionKey(event)) return;
      if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
    }} /></label>;
}

function adjustAxis(start, length, limit, end, delta) {
  if (end === undefined) return [clamp(start + delta, 0, limit - length), length];
  if (end) return [start, clamp(length + delta, 1, limit - start)];
  const finish = start + length;
  const next = clamp(start + delta, 0, finish - 1);
  return [next, finish - next];
}

export function ImageCropPreview({ source: asset, crop, orientation, url, hint, alt, adjustable = true, change }) {
  const { imageFlip, imageRotation } = orientation;
  const source = orientedImageSize(asset, imageRotation);
  const { t } = useLanguage();
  const picture = useRef(null), pointer = useRef(null);
  useCapturedGestureTouch(picture, () => Boolean(pointer.current));
  const box = imageCropPixels(crop, source);
  const outline = imageClipPath(box, crop);
  const bitmap = rotateImageFrame({ ...source, x: 0, y: 0 }, imageRotation);
  const corners = [t('左上角', 'Top left'), t('右上角', 'Top right'), t('右下角', 'Bottom right'), t('左下角', 'Bottom left')];

  function update(next) {
    change(imageCropFromPixels(next, source, crop.radius));
  }

  function move(start, [horizontal, vertical], dx, dy) {
    const [x, width] = adjustAxis(start.x, start.width, source.width, horizontal, dx);
    const [y, height] = adjustAxis(start.y, start.height, source.height, vertical, dy);
    update({ x, y, width, height });
  }

  function drag(area) {
    return {
      onPointerDown(event) {
        if (pointer.current || !event.isPrimary || event.button !== 0) return;
        const rect = picture.current.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        pointer.current = { id: event.pointerId, crop, box, area, x: event.clientX, y: event.clientY,
          xScale: source.width / rect.width, yScale: source.height / rect.height };
      },
      onPointerMove(event) {
        const start = pointer.current;
        if (start?.id !== event.pointerId) return;
        move(start.box, start.area, Math.round((event.clientX - start.x) * start.xScale),
          Math.round((event.clientY - start.y) * start.yScale));
      },
      onPointerUp(event) {
        if (pointer.current?.id === event.pointerId) pointer.current = null;
      },
      onLostPointerCapture(event) {
        if (pointer.current?.id !== event.pointerId) return;
        change(pointer.current.crop);
        pointer.current = null;
      },
      onKeyDown(event) {
        const delta = arrowDelta[event.key];
        if (!delta) return;
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        move(box, area, delta[0] * step, delta[1] * step);
      },
    };
  }

  const position = (x, y) => ({ left: x / source.width * 100 + '%', top: y / source.height * 100 + '%' });
  return <div className="diagram-image-crop-stage">
    <div ref={picture} className="diagram-image-crop-source"
      style={{ '--image-aspect': source.width / source.height, aspectRatio: source.width + '/' + source.height }}>
      <img src={url || undefined} draggable={false} alt={alt}
        style={imageFlip || imageRotation ? { ...position(bitmap.x, bitmap.y), right: 'auto', bottom: 'auto',
          width: bitmap.width / source.width * 100 + '%', height: bitmap.height / source.height * 100 + '%',
          transform: 'rotate(' + (imageRotation ?? 0) + 'deg) scale(' + imageFlipScale(imageFlip).join(',') + ')' } : undefined} />
      <svg viewBox={'0 0 ' + source.width + ' ' + source.height} preserveAspectRatio="none" aria-hidden="true">
        <path fillRule="evenodd" d={'M 0 0 H ' + source.width + ' V ' + source.height + ' H 0 Z ' + outline} />
        <path className="diagram-image-crop-outline" vectorEffect="non-scaling-stroke" d={outline} />
      </svg>
      <button type="button" className="diagram-image-crop-move" aria-describedby={hint} aria-label={t('移动裁剪框', 'Move crop frame')}
        style={{ ...position(box.x, box.y), width: box.width / source.width * 100 + '%', height: box.height / source.height * 100 + '%' }}
        {...drag([])} />
      {adjustable && handles.map(([x, y], index) => <button key={index} type="button" className="diagram-image-crop-handle" aria-describedby={hint}
        aria-label={corners[index] + t('裁剪角点', ' crop corner')} style={position(box.x + box.width * x, box.y + box.height * y)}
        {...drag(handles[index])}><span /></button>)}
    </div>
  </div>;
}

export function ImageCropDialog({ item, asset, close, apply }) {
  const { t } = useLanguage();
  const source = orientedImageSize(asset, item.imageRotation);
  const original = orientedImageCrop(item.imageCrop ?? fullImageCrop, item.imageFlip, item.imageRotation);
  const [crop, setCrop] = useState(original);
  const url = useBlobUrl(asset.blob);
  const hint = useId();
  const box = imageCropPixels(crop, source);
  const mode = crop.radius === .5 ? 'ellipse' : crop.radius ? 'rounded' : 'rectangle';
  const modes = [
    { id: 'rectangle', label: t('矩形', 'Rectangle') },
    { id: 'rounded', label: t('圆角', 'Rounded') },
    { id: 'ellipse', label: t('椭圆', 'Ellipse') },
  ];
  const different = Object.keys(fullImageCrop).some((key) => Math.abs(crop[key] - original[key]) > 1e-10);
  const full = Object.keys(fullImageCrop).every((key) => crop[key] === fullImageCrop[key]);

  const update = (next) => setCrop(imageCropFromPixels(next, source, crop.radius));
  function left(x) { update({ ...box, x, width: Math.min(box.width, source.width - x) }); }
  function top(y) { update({ ...box, y, height: Math.min(box.height, source.height - y) }); }
  return <Dialog title={t('裁剪图片', 'Crop image')} dismiss={close} wide className="diagram-image-crop-dialog">
    <p id={hint} className="muted">{t('拖动裁剪框或四角，也可以输入原图上的像素范围。',
      'Drag the crop frame or its corners, or enter bounds in source pixels.')}</p>
    <ImageCropPreview source={asset} crop={crop} orientation={item} url={url} hint={hint} change={setCrop}
      alt={t('用于裁剪的原图', 'Original image for cropping')} />
    <Segmented label={t('裁剪形状', 'Crop shape')} items={modes} value={mode} onChange={(value) =>
      setCrop({ ...crop, radius: value === 'ellipse' ? .5 : value === 'rounded' ? .05 : 0 })} />
    <div className="diagram-image-crop-fields">
      <CropNumber label={t('距左边（像素）', 'Left (px)')} value={box.x} min={0} max={source.width - 1} update={left} />
      <CropNumber label={t('距顶部（像素）', 'Top (px)')} value={box.y} min={0} max={source.height - 1} update={top} />
      <CropNumber label={t('宽度（像素）', 'Width (px)')} value={box.width} min={1} max={source.width - box.x}
        update={(width) => update({ ...box, width })} />
      <CropNumber label={t('高度（像素）', 'Height (px)')} value={box.height} min={1} max={source.height - box.y}
        update={(height) => update({ ...box, height })} />
    </div>
    {mode === 'rounded' && <label className="field diagram-image-crop-radius">
      <span>{t('圆角程度', 'Corner rounding')}</span>
      <input type="range" min="1" max="49" value={crop.radius * 100} onChange={(event) =>
        setCrop({ ...crop, radius: Number(event.target.value) / 100 })} />
      <output>{show(crop.radius * 100)}%</output>
    </label>}
    <div className="dialog-actions diagram-image-crop-actions">
      <Button icon={RotateCcw} disabled={full} onClick={() => setCrop(fullImageCrop)}>{t('恢复原图', 'Restore full image')}</Button>
      <Button onClick={close}>{t('取消', 'Cancel')}</Button>
      <Button variant="primary" disabled={!url} onClick={() => different ? apply(unorientImageCrop(crop, item.imageFlip, item.imageRotation)) : close()}>{t('应用裁剪', 'Apply crop')}</Button>
    </div>
  </Dialog>;
}
