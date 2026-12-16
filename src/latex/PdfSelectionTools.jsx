import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { Bold, Check, ChevronLeft, Copy, FileImage, Italic, Pencil, Plus, SlidersHorizontal, SquareFunction, Table2, X } from 'lucide-react';
import { copyText } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { IconButton } from '../shared/ui.jsx';
import { printedInsertionLocation, visualStyleTarget } from './authoring.js';
import './pdf-selection-tools.css';

const sizes = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48];

// Resolve a single completed selection. Never scan the manuscript while the
// pointer is moving, or retain a source target across a new typesetting.
export function PdfSelectionTools({ stage, read, result, desktop, busy, visible, mapped, focusStage, onAction }) {
  const [pick, setPick] = useState(null);
  const box = useRef(null);
  const editing = pick?.draft !== undefined;
  const active = visible && !busy && mapped;
  const waiting = useRef(false);
  const stale = !mapped || pick?.result !== result;
  const capture = useEffectEvent(() => {
    if (editing || !desktop || !visible) return;
    // Text becomes selectable a frame before the source map can be used.
    // Read the live selection when ready, never a saved offset from a prior PDF.
    if (!active) {
      waiting.current = true;
      return;
    }
    waiting.current = false;
    const selected = read();
    if (!selected || selected.result !== result || !selected.text.trim()) return;
    const { first, last, text } = selected;
    const target = visualStyleTarget(result.project.files, first, last, text, { renderedApostrophe: true });
    if (!target) return;
    const range = window.getSelection().getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width && rect.height) setPick({ result, target, rect, location: printedInsertionLocation(result.project, target) });
  });

  // A draft belongs to this workbench, not to the currently mounted PDF page.
  // Keep only its short text and original label once the build changes.
  useLayoutEffect(() => {
    if (!pick) return;
    if (!editing && (!desktop || !active || stale)) setPick(null);
    else if (editing && pick.result && pick.result !== result) {
      setPick({ target: { text: pick.target.text }, draft: pick.draft, docked: true });
    } else if (editing && (!active || !desktop) && !pick.docked) setPick({ ...pick, docked: true });
  }, [active, desktop, editing, pick, result, stale]);

  useEffect(() => {
    if (!visible || (!desktop && !editing)) {
      waiting.current = false;
      return;
    }
    const pane = stage.current;
    let frame;
    function hide(event) {
      waiting.current = false;
      cancelAnimationFrame(frame);
      setPick(current => {
        if (current?.draft === undefined) return null;
        if (current.draft === current.target.text && (event.type === 'pointerdown' || event.type === 'focusin')) return null;
        return current.docked ? current : { ...current, docked: true };
      });
    }
    function outside(event) {
      if (!box.current?.contains(event.target)) hide(event);
    }
    function finish(event) {
      if (event.type === 'pointerup' && (event.button !== 0 || event.pointerType === 'touch')) return;
      if (event.type === 'keyup' && event.key !== 'Shift' && !event.shiftKey) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => capture());
    }
    function escape(event) {
      if (!editing && event.key === 'Escape' && !event.isComposing) hide(event);
    }
    const controller = new AbortController();
    const options = { signal: controller.signal };
    if (!editing) {
      pane.addEventListener('pointerup', finish, options);
      pane.addEventListener('keyup', finish, options);
    }
    pane.addEventListener('scroll', hide, options);
    window.addEventListener('resize', hide, options);
    document.addEventListener('pointerdown', outside, { ...options, capture: true });
    document.addEventListener('focusin', outside, options);
    document.addEventListener('keydown', escape, options);
    return () => {
      controller.abort();
      cancelAnimationFrame(frame);
    };
  }, [stage, desktop, editing, visible]);

  useEffect(() => {
    if (active && waiting.current) capture();
  }, [active]);

  if (!pick || !visible || busy || (!editing && (!desktop || !active || stale))) return null;
  return <SelectionBar box={box} pick={pick} stale={stale}
    editText={draft => setPick(current => current && { ...current, draft })}
    dismiss={() => { setPick(null); focusStage(); }}
    apply={(action, value) => {
      if (stale || !active) return;
      if (onAction(pick, action, value, focusStage) === false) return;
      setPick(null);
      focusStage();
    }} />;
}

function SelectionBar({ box, pick: { target, rect, location, draft, docked }, stale, editText, dismiss, apply }) {
  const { t } = useLanguage();
  const [menu, setMenu] = useState('format');
  const mode = draft === undefined ? menu : 'edit';
  const [copied, setCopied] = useState(null);
  const field = useRef(null);
  const composing = useRef(false);
  useLayoutEffect(() => {
    if (mode === 'edit' && !docked) field.current?.select();
  }, [mode, docked]);
  async function copyDraft() {
    const input = field.current;
    const active = () => input.isConnected && input.value === draft;
    try {
      await copyText(draft, { allowFallback: active, exactText: true });
      if (active()) setCopied(true);
    } catch {
      if (!active()) return;
      setCopied(false);
      input.select();
    }
  }
  useLayoutEffect(() => {
    const bar = box.current;
    if (docked || stale) {
      bar.style.left = '';
      bar.style.top = '';
      return;
    }
    const bounds = bar.parentElement.getBoundingClientRect();
    const { width, height } = bar.getBoundingClientRect();
    const x = rect.left + rect.width / 2 - bounds.left - width / 2;
    const above = rect.top - bounds.top - height - 8;
    const below = rect.bottom - bounds.top + 8;
    bar.style.left = Math.max(4, Math.min(bounds.width - width - 4, x)) + 'px';
    bar.style.top = Math.max(4, Math.min(bounds.height - height - 4, above >= 4 ? above : below)) + 'px';
  }, [box, mode, rect, docked, stale]);

  const valid = mode === 'edit' && !stale && draft.trim() && draft !== target.text;
  const style = target.style ?? {};
  const { size } = style;
  const edit = t('编辑文字', 'Edit text');
  const insert = t('插入内容', 'Insert content');
  const format = t('设置所选文字格式', 'Format selected text');
  const sizeLabel = t('字号（pt）', 'Font size (pt)');
  const specialSize = size && !sizes.includes(Number(size));
  return <div ref={box} className="latex-pdf-selection-tools" role="group"
    data-docked={docked || stale || undefined}
    aria-label={mode === 'edit' ? edit : mode === 'insert' ? insert : format}
    onKeyDown={event => {
      if (event.key !== 'Escape' && event.key !== 'Enter') return;
      // Candidate confirmation/cancellation belongs to the input method.
      // No implicit form submit even if the browser ends composition first.
      if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) {
        event.stopPropagation();
        return;
      }
      if (event.key === 'Enter' && event.target !== field.current) return;
      event.stopPropagation();
      event.preventDefault();
      if (event.key === 'Escape') dismiss();
      else if (valid) apply('text', draft);
    }}>
    {mode === 'edit' ? <div className="latex-pdf-edit-draft">
      {(docked || stale) && <div className="latex-pdf-edit-context">
        <q dir="auto" title={target.text}>{target.text}</q>
        {stale && <span role="status">{copied === null ? t('源码有更新', 'Source changed')
          : copied ? t('已复制', 'Copied') : t('复制失败。', 'Copy failed.')}</span>}
      </div>}
      <div className="latex-pdf-edit-row">
        <input ref={field} dir="auto" aria-label={edit} value={draft}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => { composing.current = false; }}
          onChange={event => { setCopied(null); editText(event.target.value); }} />
        <IconButton icon={X} label={t('取消编辑', 'Cancel edit')} onClick={dismiss} />
        {stale ? <IconButton icon={copied ? Check : Copy} disabled={!draft} label={t('复制', 'Copy')} onClick={copyDraft} />
          : <IconButton icon={Check} disabled={!valid} label={t('写回并重新编译', 'Apply and recompile')}
            onClick={() => apply('text', draft)} />}
      </div>
    </div> : mode === 'insert' ? <>
      <IconButton icon={ChevronLeft} label={format} onClick={() => setMenu('format')} />
      <span />
      <IconButton icon={FileImage} label={t('插入图片', 'Insert image')} onClick={() => apply('figure')} />
      <IconButton icon={Table2} label={t('插入 2 × 2 表格', 'Insert 2 × 2 table')} onClick={() => apply('table')} />
      <IconButton icon={SquareFunction} label={t('插入公式', 'Insert formula')} onClick={() => apply('formula')} />
    </> : <>
      {!/[\r\n]/u.test(target.text) && <IconButton icon={Pencil} label={edit} onClick={() => editText(target.text)} />}
      <span />
      <IconButton icon={Bold} label={t('粗体', 'Bold')} aria-pressed={style.weight === 'bold'}
        onClick={() => apply('style', { ...style, weight: style.weight === 'bold' ? '' : 'bold' })} />
      <IconButton icon={Italic} label={t('斜体', 'Italic')} aria-pressed={style.shape === 'italic'}
        onClick={() => apply('style', { ...style, shape: style.shape === 'italic' ? '' : 'italic' })} />
      <select aria-label={sizeLabel} title={sizeLabel} value={size}
        onChange={event => apply('style', { ...style, size: event.target.value })}>
        <option value="" label="Aa">{t('沿用模板', 'Inherit')}</option>
        {specialSize && <option value={size}>{size} pt</option>}
        {sizes.map(value => <option key={value} value={value}>{value} pt</option>)}
      </select>
      <IconButton icon={SlidersHorizontal} label={format} aria-haspopup="dialog" onClick={() => apply('format')} />
      {location && <><span /><IconButton icon={Plus} label={insert} onClick={() => setMenu('insert')} /></>}
    </>}
  </div>;
}
