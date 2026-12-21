import { useRef } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Loader, useBlobUrl } from '../shared/ui.jsx';
import { comparisonScale } from './comparison-preview.js';
import { pagePng } from './engine.js';
import { pageTrimMargins } from './page-crop-plan.js';
import { usePdfRequest } from './usePdfValue.js';

const sides = {
  top: ['移动裁切上边', 'Move top crop edge'],
  right: ['移动裁切右边', 'Move right crop edge'],
  bottom: ['移动裁切下边', 'Move bottom crop edge'],
  left: ['移动裁切左边', 'Move left crop edge'],
};

function position(box, frame) {
  return { left: `${box.x / frame.width * 100}%`, top: `${box.y / frame.height * 100}%`,
    width: `${box.width / frame.width * 100}%`, height: `${box.height / frame.height * 100}%` };
}

export function PageCropPreview({ reader, row, box, safety, disabled, change, signal }) {
  const { t } = useLanguage();
  const paper = useRef(null);
  const drag = useRef(null);
  const preview = usePdfRequest(reader && row ? row.page : null, signal, async (lifetime) => {
    const page = await reader.page(row.page);
    const canvas = document.createElement('canvas');
    try {
      const view = page.getViewport({ scale: 1 });
      const blob = await pagePng(page, canvas, comparisonScale(view, 1040), lifetime);
      return { blob, width: view.width, height: view.height };
    } finally { canvas.width = canvas.height = 0; }
  });
  const url = useBlobUrl(preview.value?.blob);
  if (preview.error) return <p className="error-text" role="alert">{preview.error}</p>;
  if (!url || !row?.frame) return <Loader>{t('正在绘制页面…', 'Rendering the page…')}</Loader>;
  const frame = row.frame;
  const matches = Math.abs(preview.value.width - frame.width) <= .02 && Math.abs(preview.value.height - frame.height) <= .02;
  if (!matches) return <p role="alert">{t('此页的预览与裁切坐标不一致。', 'The preview and crop bounds for this page do not match.')}</p>;
  const margins = pageTrimMargins(frame, box);
  function move(event) {
    if (!drag.current || drag.current.id !== event.pointerId || disabled) return;
    const { side, start, margin, factor, axis, direction } = drag.current;
    change(side, margin + (event[axis] - start) * factor * direction);
  }
  return <figure className="trim-preview" aria-label={t('第 {page} 页裁切预览', 'Crop preview for page {page}', { page: row.page })}>
    <div className="trim-paper" ref={paper} style={{ '--trim-aspect': frame.width / frame.height }}>
      <img src={url} alt={t('原件第 {page} 页', 'Original page {page}', { page: row.page })} draggable={false} />
      <div className="trim-mask" aria-hidden="true"><div style={position(box, frame)} /></div>
      <div className={'trim-rectangle' + (safety ? '' : ' crosses-annotation')} style={position(box, frame)}>
        {Object.keys(sides).map((side) => <button key={side} type="button" className={`trim-handle ${side}`} disabled={disabled}
          aria-label={t(...sides[side])}
          onPointerDown={(event) => {
            if (event.button !== 0 || disabled) return;
            const horizontal = side === 'left' || side === 'right';
            const rect = paper.current.getBoundingClientRect();
            const axis = horizontal ? 'clientX' : 'clientY';
            drag.current = { side, axis, margin: margins[side], start: event[axis], id: event.pointerId,
              factor: horizontal ? frame.width / rect.width : frame.height / rect.height,
              direction: side === 'left' || side === 'top' ? 1 : -1 };
            event.currentTarget.setPointerCapture(event.pointerId);
          }} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}
          onKeyDown={(event) => {
            const horizontal = side === 'left' || side === 'right';
            const keys = horizontal ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
            const index = keys.indexOf(event.key);
            if (index < 0) return;
            event.preventDefault();
            const direction = side === 'left' || side === 'top' ? 1 : -1;
            change(side, margins[side] + (index ? 1 : -1) * direction * (event.shiftKey ? 6 : 1));
          }} />)}
      </div>
      {!safety && row.protectedArea && <div className="trim-protected" style={position(row.protectedArea, frame)} aria-hidden="true" />}
    </div>
  </figure>;
}
