import { isCompositionKey } from '../shared/keyboard.js';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { clamp, diagramLabelLength, maxDiagramLabel } from './model.js';
import './inline-drawing-text.css';

export function DiagramLabelLength({ id, count }) {
  const { t, formatNumber } = useLanguage();
  if (count < maxDiagramLabel * .9) return null;
  const values = { count: formatNumber(count), limit: formatNumber(maxDiagramLabel) };
  const tooLong = count > maxDiagramLabel;
  return <span id={id} className={tooLong ? 'diagram-label-count error-text' : 'diagram-label-count muted'}
    role={tooLong ? 'alert' : undefined}>
    {tooLong ? t('文字有 {count} 个字符，最多可输入 {limit} 个。', 'The label has {count} characters. Use up to {limit}.', values) :
      t('已输入 {count} / {limit} 个字符', '{count} / {limit} characters', values)}
  </span>;
}

function positionEditor(editor, canvas, item, creating) {
  const matrix = canvas.getScreenCTM();
  if (!matrix) return;
  const { ownerDocument } = canvas;
  const viewport = ownerDocument.defaultView.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  const right = left + (viewport?.width ?? ownerDocument.documentElement.clientWidth);
  const bottom = top + (viewport?.height ?? ownerDocument.documentElement.clientHeight);
  const bounds = canvas.getBoundingClientRect();
  const figure = !creating && canvas.querySelector('[data-figure-id="' + item.id + '"]')?.getBoundingClientRect();
  const anchor = figure ?? bounds;
  const point = creating ? new DOMPoint(item.x + item.width / 2, item.y + item.height / 2).matrixTransform(matrix) :
    { x: (anchor.left + anchor.right) / 2, y: (anchor.top + anchor.bottom) / 2 };
  const margin = 8;
  const visibleLeft = Math.max(bounds.left, left) + margin;
  const visibleRight = Math.min(bounds.right, right) - margin;
  const visibleTop = Math.max(bounds.top, top) + margin;
  const visibleBottom = Math.min(bounds.bottom, bottom) - margin;
  const width = Math.min(390, visibleRight - visibleLeft, right - left - 2 * margin);
  const editorWidth = width > 200 ? width : Math.min(390, right - left - 2 * margin);
  editor.style.width = editorWidth + 'px';
  editor.style.maxHeight = Math.max(0, bottom - top - 2 * margin) + 'px';
  const height = editor.offsetHeight;
  const fitsHeight = visibleBottom - visibleTop >= height;
  const x = width > 200 ? visibleLeft : left + margin;
  const y = fitsHeight ? visibleTop : top + margin;
  editor.style.left = clamp(point.x - editorWidth / 2, x, (width > 200 ? visibleRight : right - margin) - editorWidth) + 'px';
  editor.style.top = clamp(point.y - height / 2, y, (fitsHeight ? visibleBottom : bottom - margin) - height) + 'px';
}

export function InlineDrawingText({ item, creating, canvasRef, view, input, composing, recovered, detached, remember, close, save, format }) {
  const { t, direction } = useLanguage();
  const [label, setLabel] = useState(recovered?.value ?? item.label);
  const editor = useRef(null);
  const count = diagramLabelLength(label);
  const tooLong = count > maxDiagramLabel;
  const hintId = useId();
  const countId = useId();
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const form = editor.current;
    if (!canvas || !form) return;
    const win = canvas.ownerDocument.defaultView;
    const update = () => positionEditor(form, canvas, item, creating);
    const observer = new ResizeObserver(update);
    observer.observe(canvas);
    observer.observe(form);
    win.addEventListener('resize', update);
    win.addEventListener('scroll', update, true);
    win.visualViewport?.addEventListener('resize', update);
    win.visualViewport?.addEventListener('scroll', update);
    update();
    return () => {
      observer.disconnect();
      win.removeEventListener('resize', update);
      win.removeEventListener('scroll', update, true);
      win.visualViewport?.removeEventListener('resize', update);
      win.visualViewport?.removeEventListener('scroll', update);
    };
  }, [canvasRef, creating, item, view]);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    if (recovered) input.current?.setSelectionRange(recovered.start, recovered.end);
    return () => { composing.current = false; };
  }, [input, composing, recovered]);
  function submit(event) {
    event.preventDefault();
    if (!tooLong && !detached) save();
  }
  function keyDown(event) {
    if (composing.current || isCompositionKey(event)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.target === input.current && event.key === 'Enter' && !event.shiftKey) {
      event.stopPropagation();
      if (!event.repeat) submit(event);
      else event.preventDefault();
    }
  }
  const instructions = detached ? t('原图形已改变。请复制恢复的文字。', 'The original item changed. Copy the recovered label.') :
    t('Enter 确认，Shift+Enter 换行，Esc 取消。', 'Enter saves, Shift+Enter adds a line, Esc cancels.');
  return createPortal(<form className="diagram-inline-text" ref={editor} dir={direction} onSubmit={submit} onKeyDown={keyDown}>
    <textarea ref={input} aria-label={t('文字', 'Label text')} dir="auto" spellCheck={false} value={label} readOnly={detached}
      aria-invalid={tooLong || undefined} aria-describedby={hintId + (count >= maxDiagramLabel * .9 ? ' ' + countId : '')}
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
      onChange={(event) => { setLabel(event.currentTarget.value); remember(event.currentTarget); }}
      onSelect={(event) => { if (!detached) remember(event.currentTarget); }} />
    <DiagramLabelLength count={count} id={countId} />
    <span id={hintId} className="diagram-inline-text-hint">{instructions}</span>
    <div className="diagram-inline-text-actions">
      {!creating && !detached && <Button className="diagram-inline-text-format" onClick={() => format(label)}>{t('文字样式', 'Text style')}</Button>}
      <Button onClick={close}>{t('取消', 'Cancel')}</Button>
      {!detached && <button className="button primary" type="submit" disabled={tooLong}>{t('应用文字', 'Apply label')}</button>}
    </div>
  </form>, canvasRef.current?.closest('.reader-shell') ?? document.body);
}
