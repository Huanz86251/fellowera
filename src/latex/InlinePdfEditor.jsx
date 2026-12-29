import { useLayoutEffect, useRef, useState } from 'react';
import { Check, Copy, FileImage, LayoutGrid, ListPlus, Plus, Search, SquareFunction, Table2, X } from 'lucide-react';
import { Button, IconButton } from '../shared/ui.jsx';
import { copyText } from '../shared/io.js';
import { preserveTextBreaks, textareaText } from '../shared/textarea-text.js';
import { isCompositionKey } from '../shared/keyboard.js';
import { useLanguage } from '../shared/locale.jsx';
import { defaultInlineStyle, toggleInlineStyle } from './authoring.js';
import { paragraphKey, proseKeys } from './proseInput.js';
import { PdfTextControls } from './PdfTextControls.jsx';
import { FormulaFeedback } from './FormulaFeedback.jsx';

export function InlinePdfEditor({ edit, geometry, apply, dismiss, openTable, pasteContent, openLayout, openFormula, openSection, reveal, actionShortcuts }) {
  const { t } = useLanguage();
  const { target, anchor, caret } = edit;
  const formula = target.kind === 'formula';
  const paragraph = target.kind === 'paragraph';
  const [value, setValue] = useState(target.text);
  const visibleValue = formula ? textareaText(value) : value;
  const [format, setFormat] = useState(null);
  const [inserting, setInserting] = useState(false);
  const style = format?.style ?? target.style ?? defaultInlineStyle;
  const dirty = value !== target.text || Boolean(format);
  const [error, setError] = useState(null);
  const box = useRef(null);
  const field = useRef(null);
  const composing = useRef(false);
  const structure = edit.table || edit.layout || edit.section;
  const sectionInSource = target.headingType && !edit.section;
  const structureLabel = edit.table ? t('编辑整张表', 'Edit whole table') : edit.layout ? t('编辑内容布局', 'Edit content layout')
    : t('在此标题附近插入章节', 'Insert a section near this heading');
  const fontSize = Math.max(13, Math.min(35, anchor.fontRatio * geometry.width));
  const width = Math.max(0, Math.min(geometry.width - 12, Math.max(formula ? 330 : 386, anchor.width * geometry.width + 22)));
  const left = Math.max(6, Math.min(anchor.x * geometry.width - 4, geometry.width - width - 6));
  const top = Math.max(6, Math.min(anchor.y * geometry.height - 5, geometry.height - 74));
  const actionsAbove = edit.quick && top > 104;
  const rows = Math.max(formula ? 3 : 1, Math.min(8, visibleValue.split('\n').length));
  const hasStructureDraft = Boolean(structure && dirty);
  const whole = !format || format.start === format.end || format.start === 0 && format.end === value.length;
  const display = whole ? style : target.style ?? defaultInlineStyle;
  const textStyle = {
    fontSize: display.size ? Math.min(48, Math.max(13, Number(display.size) * geometry.width / 595)) : fontSize,
    fontWeight: display.weight === 'bold' ? 'bold' : 'normal',
    fontStyle: display.shape === 'italic' ? 'italic' : 'normal',
  };

  useLayoutEffect(() => {
    const input = field.current;
    input.focus({ preventScroll: true });
    const at = caret ?? 0;
    input.setSelectionRange(at, at);
  }, [caret]);

  useLayoutEffect(() => {
    if (formula) return;
    const input = field.current;
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, textStyle.fontSize * 1.35 * 8 + 8) + 'px';
  }, [formula, value, width, textStyle.fontSize, textStyle.fontWeight, textStyle.fontStyle]);

  useLayoutEffect(() => {
    if (dirty || !edit.quick) return;
    const close = event => {
      if (!composing.current && !box.current.contains(event.target)) dismiss(false);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [dirty, edit.quick, dismiss]);

  useLayoutEffect(() => {
    // Keep the caret on the clicked line. Put the tools above it when
    // possible so the next lines remain visible and clickable.
    if (actionsAbove) box.current.style.top = Math.max(6, top - field.current.offsetTop + 3) + 'px';
    const frame = requestAnimationFrame(() => reveal(box.current));
    return () => cancelAnimationFrame(frame);
  }, [geometry.width, geometry.height, rows, hasStructureDraft, error, reveal, top, actionsAbove, inserting, textStyle.fontSize]);

  function changeStyle(next) {
    const input = field.current;
    const { selectionStart: start, selectionEnd: end } = input;
    const base = target.style ?? defaultInlineStyle;
    if (!base.weight && next.weight === 'normal') next = { ...next, weight: '' };
    if (!base.shape && next.shape === 'upright') next = { ...next, shape: '' };
    setFormat(Object.keys(defaultInlineStyle).every(key => base[key] === next[key]) ? null : { style: next, start, end });
    setInserting(false);
    setError(null);
    input.focus({ preventScroll: true });
    input.setSelectionRange(start, end);
  }

  function changeText(next) {
    if (format && !whole) {
      // Track an explicitly styled range through edits. Text typed outside
      // the selection keeps the surrounding style, including after a paste.
      const { start, end } = format;
      const delta = next.length - value.length;
      const after = field.current.selectionEnd;
      const before = after - delta;
      if (before <= start) {
        setFormat({ ...format, start: start + delta, end: end + delta });
      } else if (value.slice(0, end) !== next.slice(0, end)) {
        const from = Math.min(start, after);
        const to = Math.max(after, end + delta);
        setFormat(to > from ? { ...format, start: from, end: to } : null);
      }
    } else if (format) setFormat({ ...format, start: 0, end: 0 });
    setValue(formula ? preserveTextBreaks(value, next, field.current.selectionEnd) : next);
    setError(null);
    setInserting(false);
  }

  function finish(restoreFocus = true) {
    if (composing.current) return;
    if (!dirty) { dismiss(restoreFocus); return; }
    const failure = apply(value, format);
    if (failure) setError(failure);
    else dismiss(restoreFocus);
  }

  async function copyDraft() {
    const active = () => field.current?.value === visibleValue;
    try {
      await copyText(value, { allowFallback: active, exactText: true });
      setError(current => current === error ? { ...current, copied: true } : current);
    } catch {
      if (!active()) return;
      field.current.select();
      setError(current => current === error ? { ...current, copied: false } : current);
    }
  }

  function showEquationTools(startWithPatterns = false) {
    openFormula({ value, start: field.current.selectionStart, end: field.current.selectionEnd, startWithPatterns });
  }

  return <form ref={box} className="latex-inline-edit" data-kind={target.kind} data-above={actionsAbove || undefined} aria-label={formula ? t('在预览中编辑公式', 'Edit formula in preview') : t('在预览中编辑文字', 'Edit text in preview')}
    style={{ left, top, width }} onSubmit={(event) => { event.preventDefault(); finish(); }}
    onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
    onPaste={(event) => {
      event.stopPropagation();
      if (!formula && target.kind !== 'heading' && !dirty && !composing.current)
        pasteContent?.(event, { start: field.current.selectionStart, end: field.current.selectionEnd });
    }}
    onBlur={(event) => {
      if (!formula && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && dirty && !error) finish(false);
    }}
    onKeyDown={(event) => {
      if (isCompositionKey(event) || composing.current) return;
      if (!formula && (event.ctrlKey || event.metaKey) && !event.altKey && /^[bi]$/i.test(event.key)) {
        event.preventDefault();
        event.stopPropagation();
        changeStyle(toggleInlineStyle(style, event.key.toLowerCase() === 'b' ? 'weight' : 'shape'));
      }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismiss(); }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey || target.kind === 'heading' && event.target === field.current)) { event.preventDefault(); event.stopPropagation(); finish(); }
      if (formula && event.code === 'Space' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        event.stopPropagation();
        showEquationTools(true);
      }
    }}>
    <textarea ref={field} value={visibleValue} aria-label={formula ? t('公式 LaTeX 源码', 'Formula LaTeX source') : t('替换文字', 'Replacement text')}
      dir="auto" autoCapitalize="off" spellCheck={false} rows={rows}
      maxLength={formula ? 18000 : 2500} style={formula ? undefined : textStyle}
      onKeyDown={paragraph ? event => { if (!composing.current) paragraphKey(event); } : undefined}
      aria-description={paragraph ? proseKeys(t) : undefined}
      onChange={event => changeText(event.target.value)}
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} />
    <div className="latex-inline-edit-actions">
      {!formula && <PdfTextControls style={style} change={changeStyle} />}
      {edit.insertBlock && <IconButton icon={Plus} label={t('插入内容', 'Insert content')}
        aria-expanded={inserting} disabled={dirty} onClick={() => setInserting(!inserting)} />}
      {formula && <Button icon={Search} className="latex-inline-grid-button" {...actionShortcuts.formula}
        onClick={() => showEquationTools()}>{t('公式工具', 'Equation tools')}</Button>}
      {structure ? <Button icon={edit.table ? Table2 : edit.layout ? LayoutGrid : ListPlus} className="latex-inline-grid-button"
        aria-label={structureLabel} title={!hasStructureDraft ? structureLabel
          : t('请先保存或取消当前修改', 'Save or cancel the current edit first')}
        disabled={hasStructureDraft} onClick={edit.table ? openTable : edit.layout ? openLayout : openSection}>
        {edit.table ? t('编辑整表', 'Whole table') : edit.layout ? t('布局', 'Layout') : t('插入章节', 'Insert section')}</Button>
        : <span title={target.path + ':' + target.line}>{formula ? t('公式源码', 'Formula source') : target.kind === 'heading' ? t('标题文字', 'Heading text')
          : paragraph ? null : t('Enter 换行', 'Enter for a line break')}</span>}
      <IconButton type="button" icon={X} label={t('取消编辑', 'Cancel edit')} {...actionShortcuts.cancel} onClick={() => dismiss()} />
      <IconButton type="submit" icon={Check} label={t('写回并重新编译', 'Apply and recompile')}
        {...actionShortcuts.apply} disabled={!dirty} />
    </div>
    {paragraph && !error && !inserting && <small>{proseKeys(t)}</small>}
    {inserting && <div className="latex-inline-edit-actions">
      <IconButton icon={FileImage} label={t('插入图片', 'Insert image')} onClick={() => edit.insertBlock('figure')} />
      <IconButton icon={Table2} label={t('插入 2 × 2 表格', 'Insert 2 × 2 table')} onClick={() => edit.insertBlock('table')} />
      <IconButton icon={SquareFunction} label={t('插入公式', 'Insert formula')} onClick={() => edit.insertBlock('formula')} />
    </div>}
    {hasStructureDraft && !error && <small>{edit.table ? t('请先保存或取消单元格修改。', 'Save or cancel the cell edit first.')
      : edit.section ? t('请先保存或取消标题修改。', 'Save or cancel the heading edit first.')
      : t('请先保存或取消此内容块的文字修改。', 'Save or cancel the block text edit first.')}</small>}
    {sectionInSource && !error && <small>{t('请在源码中选择章节插入位置。', 'Choose the section location in the source editor.')}</small>}
    {caret === null && value === target.text && <small>{t('点一下输入框中的文字来放置光标。', 'Click in the text field to place the caret.')}</small>}
    {error?.changed && <div className="latex-inline-edit-actions">
      <Button type="button" icon={Copy} disabled={!value} onClick={copyDraft}>{t('复制', 'Copy')}</Button>
      {error.copied !== undefined && <span role="status">{error.copied ? t('已复制', 'Copied') : t('复制失败。', 'Copy failed.')}</span>}
    </div>}
    {error && <FormulaFeedback issue={error} onConvert={(draft) => {
      setValue(draft);
      setError(null);
      field.current?.focus();
    }} />}
  </form>;
}
