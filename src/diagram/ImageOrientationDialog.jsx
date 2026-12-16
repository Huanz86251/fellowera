import { useRef, useState } from 'react';
import { FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog } from '../shared/ui.jsx';
import { DiagramPicture } from './DiagramPicture.jsx';
import { readImageFlip, rotateImageFrame, swapImageFlipAxes, wrapImageRotation } from './image-orientation.js';
import './image-orientation.css';

export function ImageOrientationDialog({ item, asset, close, review, apply }) {
  const { t } = useLanguage();
  const initialRotation = item.imageRotation ?? 0;
  const [rotation, setRotation] = useState(initialRotation);
  const [flip, setFlip] = useState(item.imageFlip);
  const first = useRef(null);
  const angle = wrapImageRotation(rotation - initialRotation);
  const { width, height } = rotateImageFrame(item, angle);
  const frame = { ...item, x: 0, y: 0, width, height, imageRotation: rotation, imageFlip: flip };
  const different = rotation !== initialRotation || Boolean(flip?.horizontal) !== Boolean(item.imageFlip?.horizontal) ||
    Boolean(flip?.vertical) !== Boolean(item.imageFlip?.vertical);
  const issue = different ? review(rotation, flip).issue : null;
  const onScreen = swapImageFlipAxes(flip, rotation);
  const turn = (degrees) => setRotation((current) => wrapImageRotation(current + degrees));
  function toggle(axis) {
    setFlip((current) => {
      const displayed = swapImageFlipAxes(current, rotation);
      return readImageFlip(swapImageFlipAxes({ ...displayed, [axis]: !displayed?.[axis] }, rotation));
    });
  }
  const warning = issue === 'protectedConnection' ? t('显示并解锁相连的图层后，即可旋转图片。', 'Show and unlock the connected layers to rotate this image.') :
    issue === 'bounds' ? t('图片离画布边缘太近。移动图片后即可旋转。', 'Move the image away from the canvas limit to rotate it.') :
    issue === 'unavailable' ? t('绘图已更改。请重新选择图片。', 'The drawing changed. Select the image again.') : null;
  return <Dialog title={t('旋转与翻转', 'Rotate or flip')} dismiss={close} initialFocus={first} className="diagram-image-orientation-dialog">
    <div className="diagram-image-orientation-preview">
      <svg role="img" aria-label={t('图片方向预览', 'Image orientation preview')} viewBox={'0 0 ' + frame.width + ' ' + frame.height}
        style={{ '--image-aspect': frame.width / frame.height }}>
        <DiagramPicture image={frame} blob={asset.blob} />
      </svg>
    </div>
    <div className="diagram-image-orientation-options">
      <Button ref={first} icon={RotateCcw} onClick={() => turn(-90)}>{t('左转 90°', 'Left 90°')}</Button>
      <Button icon={RotateCw} onClick={() => turn(90)}>{t('右转 90°', 'Right 90°')}</Button>
      <Button icon={FlipHorizontal2} aria-pressed={Boolean(onScreen?.horizontal)} onClick={() => toggle('horizontal')}>
        {t('水平翻转', 'Flip horizontally')}
      </Button>
      <Button icon={FlipVertical2} aria-pressed={Boolean(onScreen?.vertical)} onClick={() => toggle('vertical')}>
        {t('垂直翻转', 'Flip vertically')}
      </Button>
    </div>
    {warning && <p role="status" className="diagram-image-orientation-warning">{warning}</p>}
    <div className="dialog-actions">
      <output className="muted" aria-label={t('旋转角度', 'Rotation angle')}>{rotation}°</output>
      <Button onClick={close}>{t('取消', 'Cancel')}</Button>
      <Button variant="primary" disabled={!different || Boolean(issue)} onClick={() => apply(rotation, flip)}>
        {t('应用调整', 'Apply orientation')}
      </Button>
    </div>
  </Dialog>;
}
