import { useLayoutEffect, useRef, useState } from 'react';
import { Check, LayoutGrid, ListPlus, Search, Table2, X } from 'lucide-react';
import { Button, IconButton } from '../shared/ui.jsx';
import { isCompositionKey } from '../shared/keyboard.js';
import { useLanguage } from '../shared/locale.jsx';
import { FormulaFeedback } from './FormulaFeedback.jsx';

export function InlinePdfEditor({ edit, geometry, apply, dismiss, openTable, pasteContent, openLayout, openFormula, openSection, reveal, actionShortcuts }) {
  const { t } = useLanguage();
  const { target, anchor, caret } = edit;
  const formula = target.kind === 'formula';
  const [value, setValue] = useState(target.text);
  const [error, setError] = useState(null);
  const box = useRef(null);
  const field = useRef(null);
  const composing = useRef(false);
  const structure = edit.table || edit.layout || edit.section;
  const sectionInSource = target.headingType && !edit.section;
  const structureLabel = edit.table ? t('编辑整张表', 'Edit whole table') : edit.layout ? t('编辑内容布局', 'Edit content layout')
    : t('在此标题附近插入章节', 'Insert a section near this heading');
  const fontSize = Math.max(13, Math.min(35, anchor.fontRatio * geometry.width));
  const width = Math.max(0, Math.min(geometry.width - 12, Math.max(formula ? 330 : structure || sectionInSource ? 224 : 152, anchor.width * geometry.width + 22)));
  const left = Math.max(6, Math.min(anchor.x * geometry.width - 4, geometry.width - width - 6));
  const top = Math.max(6, Math.min(anchor.y * geometry.height - 5, geometry.height - 74));
  const rows = Math.max(formula ? 3 : 1, Math.min(8, value.split('\n').length));
  const hasStructureDraft = Boolean(structure && value !== target.text);

  useLayoutEffect(() => {
    const input = field.current;
    input.focus({ preventScroll: true });
    const at = caret ?? 0;
    input.setSelectionRange(at, at);
  }, [caret]);

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => reveal(box.current));
    return () => cancelAnimationFrame(frame);
  }, [geometry.width, geometry.height, rows, hasStructureDraft, error, reveal]);

  function finish(restoreFocus = true) {
    if (composing.current) return;
    if (value === target.text) { dismiss(); return; }
    const failure = apply(value);
    if (failure) setError(failure);
    else dismiss(restoreFocus);
  }

  function showEquationTools(startWithPatterns = false) {
    openFormula({ value, start: field.current.selectionStart, end: field.current.selectionEnd, startWithPatterns });
  }

  return <form ref={box} className="latex-inline-edit" data-kind={target.kind} aria-label={formula ? t('在预览中编辑公式', 'Edit formula in preview') : t('在预览中编辑文字', 'Edit text in preview')}
    style={{ left, top, width }} onSubmit={(event) => { event.preventDefault(); finish(); }}
    onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
    onPaste={(event) => {
      event.stopPropagation();
      if (!formula && target.kind !== 'heading' && value === target.text && !composing.current)
        pasteContent?.(event, { start: field.current.selectionStart, end: field.current.selectionEnd });
    }}
    onBlur={(event) => {
      if (!formula && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && value !== target.text && !error) finish(false);
    }}
    onKeyDown={(event) => {
      if (isCompositionKey(event) || composing.current) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismiss(); }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.stopPropagation(); finish(); }
      if (formula && event.code === 'Space' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        event.stopPropagation();
        showEquationTools(true);
      }
    }}>
    <textarea ref={field} value={value} aria-label={formula ? t('公式 LaTeX 源码', 'Formula LaTeX source') : t('替换文字', 'Replacement text')}
      autoCapitalize="off" spellCheck={false} rows={rows}
      maxLength={formula ? 18000 : 2500} style={formula ? undefined : { fontSize }}
      onChange={(event) => { setValue(event.target.value); setError(null); }}
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} />
    <div className="latex-inline-edit-actions">
      {formula && <Button icon={Search} className="latex-inline-grid-button" {...actionShortcuts.formula}
        onClick={() => showEquationTools()}>{t('公式工具', 'Equation tools')}</Button>}
      {structure ? <Button icon={edit.table ? Table2 : edit.layout ? LayoutGrid : ListPlus} className="latex-inline-grid-button"
        aria-label={structureLabel} title={!hasStructureDraft ? structureLabel
          : t('请先保存或取消当前修改', 'Save or cancel the current edit first')}
        disabled={hasStructureDraft} onClick={edit.table ? openTable : edit.layout ? openLayout : openSection}>
        {edit.table ? t('编辑整表', 'Whole table') : edit.layout ? t('布局', 'Layout') : t('插入章节', 'Insert section')}</Button>
        : <span title={target.path + ':' + target.line}>{formula ? t('公式源码', 'Formula source') : target.kind === 'heading' ? t('标题文字', 'Heading text')
          : t('Enter 换行', 'Enter for a line break')}</span>}
      <IconButton type="button" icon={X} label={t('取消编辑', 'Cancel edit')} {...actionShortcuts.cancel} onClick={() => dismiss()} />
      <IconButton type="submit" icon={Check} label={t('写回并重新编译', 'Apply and recompile')}
        {...actionShortcuts.apply} disabled={value === target.text} />
    </div>
    {hasStructureDraft && !error && <small>{edit.table ? t('请先保存或取消单元格修改。', 'Save or cancel the cell edit first.')
      : edit.section ? t('请先保存或取消标题修改。', 'Save or cancel the heading edit first.')
      : t('请先保存或取消此内容块的文字修改。', 'Save or cancel the block text edit first.')}</small>}
    {sectionInSource && !error && <small>{t('请在源码中选择章节插入位置。', 'Choose the section location in the source editor.')}</small>}
    {caret === null && value === target.text && <small>{t('点一下输入框中的文字来放置光标。', 'Click in the text field to place the caret.')}</small>}
    {error && <FormulaFeedback issue={error} onConvert={(draft) => {
      setValue(draft);
      setError(null);
      field.current?.focus();
    }} />}
  </form>;
}
