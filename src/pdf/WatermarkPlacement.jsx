import { useRef } from 'react';
import { Crosshair } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Loader, useBlobUrl } from '../shared/ui.jsx';
import { renderRevisionPage } from './revision-page-image.js';
import { usePdfRequest } from './usePdfValue.js';

const keys = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const percent = (value) => Math.min(100, Math.max(0, Math.round(value * 10) / 10));

export function WatermarkPlacement({ reader, pageNumber, x: horizontal, y: vertical, change, disabled, signal, problem }) {
  const { t, formatNumber } = useLanguage();
  const x = percent(horizontal), y = percent(vertical);
  const page = formatNumber(pageNumber);
  const paper = useRef(null), drag = useRef(null);
  const preview = usePdfRequest(reader ? pageNumber : null, signal, async (request) => {
    const canvas = document.createElement('canvas');
    try { return await renderRevisionPage(reader, pageNumber, canvas, 740, request); }
    finally { canvas.width = canvas.height = 0; }
  });
  const url = useBlobUrl(preview.value?.blob);
  const start = (event) => {
    if (disabled || event.button !== 0) return;
    const { width, height } = paper.current.getBoundingClientRect();
    drag.current = { id: event.pointerId, x, y, left: event.clientX, top: event.clientY, width: width * .84, height: height * .84 };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event) => {
    const state = drag.current;
    if (disabled || state?.id !== event.pointerId) return;
    change(percent(state.x + (event.clientX - state.left) * 100 / state.width),
      percent(state.y + (event.clientY - state.top) * 100 / state.height));
  };
  const nudge = (event) => {
    if (disabled || !Object.hasOwn(keys, event.key)) return;
    event.preventDefault();
    const [dx, dy] = keys[event.key], step = event.shiftKey ? 10 : 1;
    change(percent(x + dx * step), percent(y + dy * step));
  };
  const error = problem || preview.error || preview.value?.error;
  const ratio = url ? preview.value.width / preview.value.height : undefined;
  return <figure className="watermark-guide">
    {error && <p className="muted" role="status">{error}</p>}
    {!url && !error && <Loader>{t('正在绘制示例页…', 'Rendering the sample page…')}</Loader>}
    {url && <div ref={paper} className="watermark-paper" style={{ '--watermark-aspect': ratio }}>
      <img src={url} alt={t('原件第 {page} 页', 'Original page {page}', { page })} draggable={false} />
      <button className="watermark-pin" type="button" disabled={disabled}
        aria-label={t('水印位置，横向 {x}%，纵向 {y}%', 'Watermark position, {x}% across and {y}% down', {
          x: formatNumber(x), y: formatNumber(y),
        })}
        style={{ left: `${8 + x * .84}%`, top: `${8 + y * .84}%` }} onPointerDown={start} onPointerMove={move}
        onLostPointerCapture={() => { drag.current = null; }} onKeyDown={nudge}>
        <Crosshair size={22} aria-hidden="true" />
      </button>
    </div>}
    <figcaption>{t('第 {page} 页 · 拖动定位点，或用方向键调整', 'Page {page} · Drag the pin or use the arrow keys', { page })}</figcaption>
  </figure>;
}
