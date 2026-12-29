import { isCompositionKey } from '../shared/keyboard.js';
import { useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import './region-selection.css';

const minimumSide = .005;
const percent = (value) => (value * 100) + '%';
const bounded = (value) => Math.min(1, Math.max(0, value));
const fullPage = { x: 0, y: 0, width: 1, height: 1 };

export const pdfRegionStyle = ({ x, y, width, height }) =>
  ({ left: percent(x), top: percent(y), width: percent(width), height: percent(height) });

function point(event) {
  const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
  return { x: bounded((event.clientX - left) / width), y: bounded((event.clientY - top) / height) };
}

function rectangle(start, end) {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(start.x - end.x), height: Math.abs(start.y - end.y) };
}

export function usePdfRegionGesture(onDraw) {
  const drag = useRef(null);
  const [draft, setDraft] = useState(null);
  function finish(event, apply) {
    if (drag.current?.pointer !== event.pointerId) return;
    const area = rectangle(drag.current.start, point(event));
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDraft(null);
    if (apply && area.width >= minimumSide && area.height >= minimumSide) onDraw?.(area, event.pointerType);
  }
  return { draft, isCaptured: () => drag.current !== null, handlers: {
    onPointerDown(event) {
      if (!onDraw || event.button !== 0 || !event.isPrimary) return;
      if (event.pointerType !== 'touch') event.preventDefault();
      drag.current = { start: point(event), pointer: event.pointerId };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event) {
      if (drag.current?.pointer === event.pointerId) setDraft(rectangle(drag.current.start, point(event)));
    },
    onPointerUp: (event) => finish(event, true),
    onPointerCancel: (event) => finish(event, false),
    onLostPointerCapture: (event) => finish(event, false),
  } };
}

export function PdfRegionFields({ area, change }) {
  const { t } = useLanguage();
  const region = area ?? fullPage;
  const fields = [['x', t('左边', 'Left')], ['y', t('上边', 'Top')], ['width', t('宽度', 'Width')], ['height', t('高度', 'Height')]];
  function apply(key, input) {
    if (input === '' || !Number.isFinite(Number(input))) return;
    const next = { ...region, [key]: bounded(Number(input) / 100) };
    next.x = Math.min(1 - minimumSide, next.x);
    next.y = Math.min(1 - minimumSide, next.y);
    next.width = Math.max(minimumSide, Math.min(1 - next.x, next.width));
    next.height = Math.max(minimumSide, Math.min(1 - next.y, next.height));
    change(next);
  }
  return <details className="pdf-region-fields">
    <summary>{t('按百分比微调范围', 'Fine-tune the area by percentage')}</summary>
    <div className="pdf-region-percentages">{fields.map(([key, title]) => <label key={key} className="field">{title} (%)
      <input key={region[key]} type="number" min="0" max="100" step="0.1" defaultValue={Math.round(region[key] * 1000) / 10}
        aria-label={title + ' (%)'} onBlur={(event) => apply(key, event.target.value)}
        onKeyDown={(event) => {
          if (isCompositionKey(event)) return;
          if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
        }} />
    </label>)}</div>
  </details>;
}
