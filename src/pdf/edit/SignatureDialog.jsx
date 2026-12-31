import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CalendarPlus, ImagePlus, Pencil, RotateCcw, Trash2, Undo2 } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, IconButton, Loader, Segmented, useBlobUrl, useFocusRequest } from '../../shared/ui.jsx';
import { pdfGraphemes } from '../pdf-script-fonts.js';
import { stampPng } from './stamp-png.js';
import { paintSignature, signatureAppearance, signaturePadSize, signatureStroke } from './signature-ink.js';
import { loadSigningFonts, paintSignatureName } from './signature-type.js';
import './signature-fonts.css';

const { width: padWidth, height: padHeight } = signaturePadSize;
const inset = 9;

function appendPoint(gesture, event, sheet) {
  const rect = sheet.getBoundingClientRect();
  const events = event.getCoalescedEvents?.();
  for (const sample of events?.length ? events : [event]) {
    const x = Math.max(inset, Math.min(padWidth - inset, (sample.clientX - rect.left - sheet.clientLeft) * padWidth / sheet.clientWidth));
    const y = Math.max(inset, Math.min(padHeight - inset, (sample.clientY - rect.top - sheet.clientTop) * padHeight / sheet.clientHeight));
    const prior = gesture.points[gesture.points.length - 1];
    if (prior && Math.hypot(prior[0] - x, prior[1] - y) < 1.25) continue;
    const pressure = gesture.pen && sample.pressure > 0 ? sample.pressure : prior?.[2] ?? .5;
    gesture.points.push([x, y, pressure]);
  }
}

function prepareStroke(stroke, polished, complete) {
  const shape = signatureStroke(stroke, polished, complete);
  return { ...shape, drawing: new Path2D(shape.path) };
}

function SavedSignature({ item, index, disabled, reuse, remove }) {
  const { t, formatNumber } = useLanguage();
  const src = useBlobUrl(item.preview ?? item.blob);
  const values = { number: formatNumber(index + 1) };
  return <div className="signature-choice">
    <Button className="signature-reuse" disabled={disabled} onClick={reuse}>
      <img src={src} alt="" draggable={false} />
      <span>{t('复用签名 {number}', 'Reuse signature {number}', values)}</span>
    </Button>
    <IconButton icon={Trash2} disabled={disabled} onClick={remove}
      label={t('从列表移除签名 {number}', 'Remove signature {number} from this list', values)} />
  </div>;
}

export function SignatureDialog({ close, insertDate, place, upload, saved, forget }) {
  const { t, locale } = useLanguage();
  const [keep, setKeep] = useState(false);
  const [keepInput, focusKeep] = useFocusRequest();
  const full = saved.length >= 3;
  const keepSignature = keep && !full;
  const savedTitle = t('本次编辑的签名', 'Signatures for this session');
  const pad = useRef(null);
  const nameField = useRef(null);
  const namePreview = useRef(null);
  const currentStroke = useRef(null);
  const frame = useRef(0);
  const active = useRef(true);
  const exporting = useRef(false);
  const [strokes, setStrokes] = useState([]);
  const [drafting, setDrafting] = useState(false);
  const [mode, setMode] = useState('draw');
  const [polish, setPolish] = useState('polished');
  const [name, setName] = useState('');
  const [initials, setInitials] = useState(null);
  const [ink, setInk] = useState('#203329');
  const [style, setStyle] = useState('script');
  const [typed, setTyped] = useState(null);
  const [placing, setPlacing] = useState(false);
  const [placementError, setPlacementError] = useState(false);
  const polished = polish === 'polished';
  const shapes = useMemo(() => strokes.map((stroke) => prepareStroke(stroke, polished, true)), [strokes, polished]);
  const short = mode === 'initials';
  const initialsLabel = t('姓名缩写', 'Initials');
  const printed = short || mode === 'type';
  const entry = short ? initials ?? name.trim().split(/\s+/u).map((word) => pdfGraphemes(word)[0]).join('').toLocaleUpperCase(locale) : name;
  const value = entry.trim();
  const nameKey = JSON.stringify([value, ink, style]);
  const status = typed?.key === nameKey ? typed.status : 'pending';
  const canPlace = mode === 'draw' ? shapes.length > 0 && !drafting : printed && status === 'ready';

  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  function paintPad() {
    const context = pad.current.getContext('2d');
    context.clearRect(0, 0, padWidth, padHeight);
    paintSignature(context, shapes, ink);
    if (currentStroke.current) paintSignature(context, [prepareStroke(currentStroke.current, polished, false)], ink);
  }
  useLayoutEffect(() => {
    paintPad();
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [shapes, ink]);

  function queuePaint() {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      paintPad();
    });
  }
  function startStroke(event) {
    if (placing || currentStroke.current || !event.isPrimary || event.button !== 0) return;
    const gesture = { pointer: event.pointerId, pen: event.pointerType === 'pen', points: [] };
    event.currentTarget.setPointerCapture(event.pointerId);
    currentStroke.current = gesture;
    appendPoint(gesture, event.nativeEvent, event.currentTarget);
    setDrafting(true);
    queuePaint();
  }
  function moveStroke(event) {
    const gesture = currentStroke.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    appendPoint(gesture, event.nativeEvent, event.currentTarget);
    queuePaint();
  }
  function endStroke(event, discard = false) {
    const gesture = currentStroke.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    if (!discard) {
      appendPoint(gesture, event.nativeEvent, event.currentTarget);
      setStrokes((previous) => [...previous, gesture]);
    }
    currentStroke.current = null;
    setDrafting(false);
    if (discard) queuePaint();
  }

  useEffect(() => {
    if (!printed || !value) return;
    let stale = false;
    const direction = getComputedStyle(nameField.current).direction;
    loadSigningFonts(value, style).then(() => {
      if (stale) return;
      const visible = paintSignatureName(namePreview.current, { value, style, color: ink, direction });
      setTyped({ key: nameKey, status: visible ? 'ready' : 'empty' });
    }).catch(() => { if (!stale) setTyped({ key: nameKey, status: 'error' }); });
    return () => { stale = true; };
  }, [mode, nameKey]);

  async function placeSignature() {
    if (!canPlace || placing || exporting.current) return;
    exporting.current = true;
    setPlacing(true);
    setPlacementError(false);
    try {
      const drawn = mode === 'draw';
      const sheet = namePreview.current;
      const result = drawn ? await signatureAppearance(shapes, ink, polished)
        : { width: sheet.width, height: sheet.height, blob: await stampPng(sheet) };
      const label = drawn ? t('手写签名', 'Handwritten signature') : short ? initialsLabel : t('文字签名', 'Typed signature');
      if (active.current) place({ ...result, keepSignature, label, ...(short && { initialWidth: .12 }) });
    } catch {
      if (active.current) setPlacementError(true);
    } finally {
      exporting.current = false;
      if (active.current) setPlacing(false);
    }
  }

  return <Dialog title={t('签名', 'Sign the PDF')} dismiss={close} className="pdf-signature-dialog">
    {saved.length > 0 && <div className="signature-saved" role="group" aria-label={savedTitle}>
      <strong>{savedTitle}</strong>
      <div className="signature-choices">
        {saved.map((item, index) => <SavedSignature key={item.id} item={item} index={index} disabled={placing || drafting}
          reuse={() => place(item)} remove={() => { forget(item); focusKeep(); }} />)}
      </div>
    </div>}
    <div className="signature-methods">
      <Segmented value={mode} onChange={setMode} label={t('签名方式', 'Signature method')} items={[
        { id: 'draw', label: t('手写', 'Draw') }, { id: 'type', label: t('键入姓名', 'Type') },
        { id: 'initials', label: initialsLabel }, { id: 'image', label: t('签名图片', 'Image') },
      ].map((item) => ({ ...item, disabled: placing || drafting }))} />
      <Button icon={CalendarPlus} disabled={drafting || placing || Boolean(strokes.length || name.trim() || initials?.trim())} onClick={insertDate}>
        {t('插入日期', 'Insert date')}</Button>
      {mode !== 'image' && <label className="signature-color">{t('签名颜色', 'Signature color')}
        <input type="color" value={ink} disabled={placing || drafting} onChange={(event) => setInk(event.target.value)} /></label>}
    </div>
    <div hidden={mode !== 'draw'}>
      <canvas className="signature-pad" ref={pad} width={padWidth} height={padHeight} aria-label={t('手写签名区域', 'Signature drawing area')}
        onPointerDown={startStroke} onPointerMove={moveStroke} onPointerUp={endStroke}
        onPointerCancel={(event) => endStroke(event, true)} onLostPointerCapture={(event) => endStroke(event, true)} />
      <div className="signature-draw-tools">
        <Segmented value={polish} onChange={setPolish} label={t('笔迹效果', 'Stroke finish')} items={[
          { id: 'polished', label: t('润色', 'Polished'), disabled: placing || drafting },
          { id: 'original', label: t('原笔迹', 'Original strokes'), disabled: placing || drafting },
        ]} />
      </div>
    </div>
    <div hidden={!printed}>
      <label className="field">{short ? initialsLabel : t('姓名或缩写', 'Name or initials')}
        <input ref={nameField} value={entry} dir="auto" maxLength={48} disabled={placing} spellCheck={false} autoComplete="off"
          onChange={(event) => short ? setInitials(event.target.value) : setName(event.target.value)} /></label>
      <label className="field">{t('签名样式', 'Signature style')}
        <select value={style} disabled={placing} onChange={(event) => setStyle(event.target.value)}>
          <option value="script">{t('手写风格', 'Script style')}</option><option value="simple">{t('简洁字形', 'Simple type')}</option>
        </select></label>
      <div className="signature-type-preview">
        <canvas ref={namePreview} hidden={status !== 'ready'} role="img" aria-label={t('签名预览', 'Signature preview')} />
        {value && status === 'pending' && <Loader>{t('正在加载本地字体…', 'Loading local fonts…')}</Loader>}
        {status === 'empty' && <span role="status">{t('请输入可见的文字。', 'Enter a name with visible characters.')}</span>}
        {status === 'error' && <span role="alert">{t('无法加载本地字体。', 'The local signing fonts could not be loaded.')}</span>}
      </div>
    </div>
    <label className="signature-keep">
      <input type="checkbox" ref={keepInput} checked={keepSignature} disabled={full || drafting || placing}
        onChange={(event) => setKeep(event.target.checked)} />
      <span>{t('保留此签名，退出编辑器时清除', 'Keep this signature until I leave the editor')}</span>
    </label>
    {full && <p className="muted">{t('请先移除一个签名，再保留新签名。', 'Remove one signature to keep another.')}</p>}
    {mode === 'image' && <Button icon={ImagePlus} onClick={() => upload(keepSignature)}>{t('选择签名图片', 'Choose a signature image')}</Button>}
    {placing && <Loader>{t('正在准备…', 'Preparing…')}</Loader>}
    {placementError && <p role="alert" className="error-text">{t('无法生成签名，请重试。', 'The signature could not be prepared. Try again.')}</p>}
    <div className="dialog-actions">
      <Button onClick={close}>{t('取消', 'Cancel')}</Button>
      {mode === 'draw' && <>
        <Button icon={Undo2} disabled={!shapes.length || drafting || placing} onClick={() => setStrokes((prior) => prior.slice(0, -1))}>
          {t('撤销一笔', 'Undo stroke')}</Button>
        <Button icon={RotateCcw} disabled={!shapes.length || drafting || placing} onClick={() => setStrokes([])}>{t('重写', 'Clear signature')}</Button>
      </>}
      {/* Keep keyboard focus on the retry target while the canvas is encoding. */}
      {mode !== 'image' && <Button icon={Pencil} variant="primary" disabled={!canPlace}
        aria-disabled={placing || undefined} aria-busy={placing || undefined} onClick={placeSignature}>
        {t('放置签名', 'Place signature')}</Button>}
    </div>
  </Dialog>;
}
