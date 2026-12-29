import { isCompositionKey } from '../../shared/keyboard.js';
import { useId, useMemo, useRef, useState, useEffect } from 'react';
import { Crosshair, Maximize, RotateCcw } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { normalizeDecimal } from '../../shared/locale-number.js';
import { Button, Loader, Segmented } from '../../shared/ui.jsx';
import { fullPhotoCorners, photoQuadIssue } from './image-perspective.js';
import './photo-corners.css';

function Coordinate({ value, label, change, disabled }) {
  const { locale } = useLanguage();
  const format = useMemo(() => new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 2 }).format, [locale]);
  const formatted = format(value * 100);
  const [draft, setDraft] = useState(null);
  const editing = draft && draft.original === value && !disabled;
  const text = editing ? normalizeDecimal(draft.text, locale) : '';
  const parsed = /^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(text) && Number(text) <= 100 ? Number(text) : null;
  function commit() {
    setDraft(null);
    if (editing && draft.text !== formatted && parsed !== null && parsed / 100 !== value) change(parsed / 100);
  }
  function keyDown(event) {
    if (isCompositionKey(event) || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Enter') { event.preventDefault(); commit(); return; }
    const direction = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
    if (!direction) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(100, (parsed ?? value * 100) + direction * .01));
    setDraft({ original: value, text: format(next) });
  }
  return <label className="field photo-corner-coordinate">{label}<input type="text" role="spinbutton" inputMode="decimal" dir="ltr" maxLength={16}
    aria-valuemin={0} aria-valuemax={100} aria-valuenow={parsed ?? Number((value * 100).toFixed(2))}
    aria-invalid={Boolean(editing && draft.text.trim() && parsed === null) || undefined}
    disabled={disabled} value={editing ? draft.text : formatted} onFocus={() => setDraft({ original: value, text: formatted })}
    onChange={(event) => setDraft({ original: value, text: event.target.value })} onBlur={commit} onKeyDown={keyDown} /></label>;
}

export function PhotoCorners({ source, url, value, change, disabled, detecting, detect, preview }) {
  const { t, formatNumber } = useLanguage();
  const [active, setActive] = useState(0);
  const [zoom, setZoom] = useState(false);
  const [notice, setNotice] = useState('');
  const [loupe, setLoupe] = useState(false);
  const viewport = useRef(null), picture = useRef(null), drag = useRef(null), handles = useRef([]);
  useEffect(() => {
    const frame = viewport.current, handle = handles.current[active];
    if (!value.enabled || !zoom || drag.current || !frame || !handle) return;
    const bounds = frame.getBoundingClientRect(), corner = handle.getBoundingClientRect();
    const left = bounds.left + frame.clientLeft + 2, top = bounds.top + frame.clientTop + 2;
    const right = left + frame.clientWidth - 4, bottom = top + frame.clientHeight - 4;
    frame.scrollBy({
      left: Math.min(0, corner.left - left) + Math.max(0, corner.right - right),
      top: Math.min(0, corner.top - top) + Math.max(0, corner.bottom - bottom),
    });
  }, [value.enabled, zoom, active]);
  const hint = useId();
  const labels = [t('左上角', 'Top left'), t('右上角', 'Top right'), t('右下角', 'Bottom right'), t('左下角', 'Bottom left')];
  const handleLabels = [t('左上角点', 'Top left corner'), t('右上角点', 'Top right corner'),
    t('右下角点', 'Bottom right corner'), t('左下角点', 'Bottom left corner')];
  const point = value.points[active];
  const busy = disabled || detecting;
  function move(index, next) {
    const points = value.points.map((old, position) => position === index ? next.map((item) => Math.max(0, Math.min(1, item))) : old);
    if (photoQuadIssue(points)) { setNotice(t('请保持四个角围成完整的纸张边界。', 'Keep four separate corners around the document.')); return false; }
    setNotice(''); change({ ...value, points }); return true;
  }
  function startDrag(event, index, x, y) {
    if (drag.current || event.button !== 0 || busy) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    setActive(index);
    const bounds = picture.current.getBoundingClientRect();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { index, id: event.pointerId,
      x: event.clientX - bounds.left - x * bounds.width, y: event.clientY - bounds.top - y * bounds.height };
  }
  function pointerMove(event) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId || busy) return;
    const bounds = picture.current.getBoundingClientRect();
    if (bounds.width && bounds.height) move(current.index, [(event.clientX - bounds.left - current.x) / bounds.width,
      (event.clientY - bounds.top - current.y) / bounds.height]);
  }
  function stopDrag(event) {
    if (drag.current?.id === event.pointerId) drag.current = null;
  }
  async function find() {
    setNotice('');
    const result = await detect();
    if (!result) return;
    if (!result.corners) { setNotice(t('未找到清晰的纸张边缘。可以直接拖动四角。', 'No clear paper boundary was found. Drag the four corners manually.')); return; }
    change({ ...value, points: result.corners });
    setNotice(t('已找到建议边界，请对照原图检查四角。', 'Suggested boundary found. Check all four corners against the photo.'));
  }
  return <section className="photo-perspective" aria-label={t('校正斜拍文档', 'Document perspective correction')}>
    <div className="photo-crop-heading">
      <label className="check-label"><input type="checkbox" checked={value.enabled} disabled={busy}
        onChange={(event) => change({ ...value, enabled: event.target.checked })} />{t('拉正斜拍文档', 'Correct perspective')}</label>
      {value.enabled && <Button icon={Crosshair} onClick={find} disabled={busy}>{t('查找纸张边缘', 'Find page edges')}</Button>}
      {detecting && <Loader>{t('正在查找边缘…', 'Finding page edges…')}</Loader>}
    </div>
    {value.enabled && <>
      <p id={hint} className="photo-corner-hint">{t('将 1–4 对准纸张四角。可拖动，或选中角点后用方向键微调；Shift + 方向键移动更快。',
        'Align 1–4 with the paper corners. Drag a corner or use arrow keys; hold Shift for larger steps.')}</p>
      <div className="photo-corner-layout">
        <div>
          <div className="photo-corner-zoom"><span>{t('在原图上选边界', 'Select the boundary on the original')}</span>
            <Button icon={Maximize} disabled={busy} aria-pressed={zoom} onClick={() => setZoom(!zoom)}>{zoom ? t('适合窗口', 'Fit crop view') : t('放大选角', 'Zoom crop view')}</Button></div>
          <div className="photo-corner-canvas">
            <div className="photo-corner-scroll" ref={viewport}>
              <div className="photo-corner-paper" ref={picture} style={{ width: (zoom ? 'max' : 'min') + '(100%, calc((min(44dvh, 460px) - 52px) * ' +
                source.width / source.height + (zoom ? ' * 2' : '') + '))' }}>
                <img draggable={false} src={url} alt={t('选择四角的原始照片', 'Original photo for corner selection')} />
                <svg className="photo-corner-outline" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
                  <path fillRule="evenodd" d={'M0 0H1V1H0Z M' + value.points.map((item) => item.join(' ')).join('L') + 'Z'} />
                  <polygon points={value.points.map((item) => item.join(',')).join(' ')} vectorEffect="non-scaling-stroke" />
                </svg>
                {value.points.map(([x, y], index) => <button type="button" key={index} disabled={busy} ref={(node) => { handles.current[index] = node; }}
                  className={'photo-corner-handle' + (active === index ? ' active' : '')} style={{ left: x * 100 + '%', top: y * 100 + '%' }}
                  aria-label={handleLabels[index]} aria-describedby={hint} aria-pressed={active === index}
                  onClick={() => setActive(index)} onFocus={() => { setActive(index); setLoupe(true); }} onBlur={() => setLoupe(false)}
                  onPointerDown={(event) => startDrag(event, index, x, y)}
                  onPointerMove={pointerMove} onPointerUp={stopDrag} onPointerCancel={stopDrag} onLostPointerCapture={stopDrag}
                  onKeyDown={(event) => {
                    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
                    if (!direction) return;
                    event.preventDefault(); const step = event.shiftKey ? 10 : 1;
                    move(index, [x + direction[0] * step / source.sourceWidth, y + direction[1] * step / source.sourceHeight]);
                  }}>{formatNumber(index + 1)}</button>)}
              </div>
            </div>
            {loupe && <svg className={'photo-corner-loupe' + (point[0] > .5 ? ' on-left' : '')} aria-hidden="true"
              viewBox={[point[0] * source.width - 32, point[1] * source.height - 32, 64, 64].join(' ')}>
              <image href={url} width={source.width} height={source.height} />
              <path d={'M' + (point[0] * source.width - 8) + ' ' + point[1] * source.height + 'h16 M' + point[0] * source.width + ' ' + (point[1] * source.height - 8) + 'v16'} />
            </svg>}
          </div>
          <div className="photo-corner-selector"><Segmented label={t('要微调的角点', 'Corner to fine-tune')} value={String(active)}
            onChange={(next) => setActive(Number(next))} items={labels.map((label, index) => ({
              id: String(index), label: <span><bdi>{formatNumber(index + 1)}</bdi> {label}</span>, disabled: busy,
            }))} /></div>
          <div className="photo-corner-values">
            <Coordinate key={active + 'x'} value={point[0]} label={t('距左边（%）', 'From left (%)')} disabled={busy} change={(x) => move(active, [x, point[1]])} />
            <Coordinate key={active + 'y'} value={point[1]} label={t('距顶部（%）', 'From top (%)')} disabled={busy} change={(y) => move(active, [point[0], y])} />
            <Button icon={RotateCcw} disabled={busy} onClick={() => { setNotice(''); change({ ...value, points: fullPhotoCorners }); }}>{t('选择整张照片', 'Use full photo')}</Button>
          </div>
        </div>
        <aside className="photo-corner-result">
          {preview}
          <label className="field">{t('纸张比例', 'Paper proportions')}<select value={value.aspect} disabled={busy} aria-label={t('纸张比例', 'Paper proportions')}
            onChange={(event) => change({ ...value, aspect: event.target.value })}>
            <option value="auto">{t('按边长估算', 'Estimate from edges')}</option><option value="a4">A4</option><option value="letter">Letter</option>
          </select></label>
          <small>{t('知道纸张规格时，选择 A4 或 Letter 可以避免内容偏宽或偏窄。',
            'Choose A4 or Letter when you know the paper size, to keep its proportions.')}</small>
        </aside>
      </div>
      {notice && <p role="status" className="photo-corner-hint">{notice}</p>}
    </>}
  </section>;
}
