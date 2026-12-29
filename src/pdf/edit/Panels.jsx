import { isCompositionKey } from '../../shared/keyboard.js';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowDownToLine, ArrowUp, BookOpen, Crop, FilePlus2, Grid2X2, Layers, Plus, RotateCcw, RotateCw, Rows3, Scissors, Tag, Trash2 } from 'lucide-react';
import { annotationKey, pageTransform } from '@embedpdf/engine';
import { useLanguage } from '../../shared/locale.jsx';
import { normalizeDecimal } from '../../shared/locale-number.js';
import { Button, Dialog, Pagination, number, scrollItemIntoView } from '../../shared/ui.jsx';
import { PdfPageJump } from '../PdfPageJump.jsx';
import { indexPageLabels } from '../page-label-navigation.js';
import { bookletTitle, pageCropTitle, pageSizeTitle } from '../tool-catalog.js';
import { PageThumbnail } from './PageThumbnail.jsx';
import { annotationLabel } from './review.js';
import { pageKey } from './session.js';
import { linkDialogDescription } from './dialog-description.js';
import './file-picker.css';

const pageWindow = 16;

export function PageRail({ id, doc, pages, current, continuous, setContinuous, revision, preview, pick, busy, reorder, mobile, close, closeButton, onEscape }) {
  const { t, formatNumber } = useLanguage();
  const list = useRef(null);
  const [browseOffset, setBrowseOffset] = useState(null);
  const labelIndex = useMemo(() => indexPageLabels(pages.map(({ label }) => label)), [pages]);
  const key = pageKey(current.ref);
  const offset = browseOffset ?? Math.floor(current.index / pageWindow) * pageWindow;
  useLayoutEffect(() => { setBrowseOffset(null); }, [key, current.index, pages.length]);
  useLayoutEffect(() => {
    if (browseOffset !== null) return;
    const viewport = list.current;
    const reveal = () => scrollItemIntoView(viewport, viewport.querySelector('[aria-current="page"]'));
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [browseOffset, key, current.index, pages.length, mobile]);

  function visit(page) {
    setBrowseOffset(null);
    pick(page);
    close();
  }
  function browse(next) {
    setBrowseOffset(next);
    list.current.scrollTop = 0;
  }
  return <aside id={id} className={'edit-pages' + (mobile ? ' visible-on-phone' : '')}
    aria-label={t('编辑页码导航', 'Edit page navigation')} onKeyDown={onEscape}>
    <header><strong>{t('页面', 'Pages')}</strong><span>{number(pages.length)}</span>
      <Button className="edit-mobile" ref={closeButton} onClick={close}>{t('收起', 'Close')}</Button></header>
    {pages.length > 1 && <select className="edit-page-layout" aria-label={t('PDF 页面排列', 'PDF page layout')}
      value={continuous ? 'OneColumn' : 'SinglePage'} disabled={busy}
      onChange={(event) => setContinuous(event.target.value === 'OneColumn')}>
      <option value="OneColumn">{t('连续滚动', 'Continuous')}</option>
      <option value="SinglePage">{t('单页', 'Single page')}</option>
    </select>}
    <PdfPageJump compact className="edit-page-input" current={current.index + 1} pages={pages.length} index={labelIndex}
      go={(next) => visit(pages[next - 1])} disabled={busy} />
    <div className="edit-page-list" ref={list}>
      {pages.slice(offset, offset + pageWindow).map((page) => {
        const id = pageKey(page.ref);
        return <button className="edit-page-card" key={id} type="button" aria-current={id === key ? 'page' : undefined} disabled={busy}
          draggable={Boolean(reorder) && !busy} onClick={() => visit(page)} onDragStart={(event) => {
            if (!reorder) return;
            event.dataTransfer.setData('application/x-strata-pdf-page', id);
            event.dataTransfer.effectAllowed = 'move';
          }} onDragOver={(event) => {
            if (reorder && event.dataTransfer.types.includes('application/x-strata-pdf-page')) {
              event.preventDefault(); event.dataTransfer.dropEffect = 'move';
            }
          }} onDrop={(event) => {
            const moved = event.dataTransfer.getData('application/x-strata-pdf-page');
            if (reorder && moved && moved !== id) { event.preventDefault(); reorder(moved, page); }
          }}>
          <PageThumbnail doc={doc} page={page} width={144} revision={id === key ? revision : 0} preview={preview} />
          <span>{t('第 {page} 页', 'Page {page}', { page: formatNumber(page.index + 1) })}
            {page.label && page.label !== String(page.index + 1) && <small>{page.label}</small>}</span>
        </button>;
      })}
    </div>
    {pages.length > pageWindow && <Pagination offset={offset} total={pages.length} size={pageWindow}
      onChange={browse} countLabel={t('页', 'pages')} />}
  </aside>;
}

export function PageCommands({ page, total, busy, turn, step, remove, blank, append, extract, extractRange, split, organize, runningLabels, pageLabels, pageSize, pageCrop, booklet,
  downloadRevision, allowExtract = true }) {
  const { t } = useLanguage();
  return <section className="pdf-tool-section" aria-label={t('整理页面', 'Organize pages')}>
    <h3>{t('整理页面', 'Organize pages')}</h3>
    <Button icon={Grid2X2} disabled={busy} onClick={organize}>{t('页面总览', 'Page overview')}</Button>
    <div className="pdf-button-grid">
      <Button icon={RotateCcw} disabled={busy} onClick={() => turn(-90)}>{t('向左旋转', 'Rotate left')}</Button>
      <Button icon={RotateCw} disabled={busy} onClick={() => turn(90)}>{t('向右旋转', 'Rotate right')}</Button>
      <Button icon={ArrowUp} disabled={busy || page.index === 0} onClick={() => step(-1)}>{t('前移一页', 'Move earlier')}</Button>
      <Button icon={ArrowDown} disabled={busy || page.index >= total - 1} onClick={() => step(1)}>{t('后移一页', 'Move later')}</Button>
      <Button icon={Plus} disabled={busy} onClick={blank}>{t('加入空白页', 'Add blank page')}</Button>
      <Button icon={ArrowDownToLine} disabled={busy || !allowExtract} onClick={extract}>{t('提取当前页', 'Extract this page')}</Button>
      <Button icon={ArrowDownToLine} disabled={busy || !allowExtract || total <= 1} onClick={extractRange}>{t('提取指定页', 'Extract page range')}</Button>
      <Button icon={Scissors} disabled={busy || !allowExtract || total <= 1} onClick={split}>{t('拆分 PDF', 'Split PDF')}</Button>
      {runningLabels && <Button icon={Rows3} disabled={busy} onClick={runningLabels}>{t('页码', 'Page numbers')}</Button>}
      {pageSize && <Button icon={Crop} disabled={busy} onClick={pageSize}>{t(...pageSizeTitle)}</Button>}
      {pageCrop && <Button icon={Crop} disabled={busy} onClick={pageCrop}>{t(...pageCropTitle)}</Button>}
      {booklet && <Button icon={BookOpen} disabled={busy} onClick={booklet}>{t(...bookletTitle)}</Button>}
      <Button icon={Trash2} disabled={busy || total <= 1} onClick={remove}>{t('删除当前页', 'Delete this page')}</Button>
      <label className={'button edit-file-button' + (busy ? ' is-disabled' : '')}><FilePlus2 size={16} />
        {t('从 PDF 选页插入', 'Insert from PDFs')}<input type="file" multiple aria-label={t('从 PDF 选页插入', 'Insert from PDFs')} accept=".pdf,application/pdf" disabled={busy}
          onChange={(event) => { append(Array.from(event.target.files)); event.target.value = ''; }} /></label>
    </div>
    {pageLabels && <details><summary>{t('高级设置', 'Advanced settings')}</summary>
      <Button icon={Tag} disabled={busy} onClick={pageLabels}>{t('阅读器页码标签', 'Reader page labels')}</Button>
    </details>}
    <RevisionCopyAction busy={busy} download={downloadRevision} />
  </section>;
}

export function RevisionCopyAction({ busy, download }) {
  const { t } = useLanguage();
  if (!download) return null;
  return <div className="pdf-tool-stack">
    <p>{t('该副本保留此前 PDF 修订版中的内容。', 'This copy includes content from earlier PDF revisions.')}</p>
    <Button icon={ArrowDownToLine} disabled={busy} onClick={download}>{t('下载保留旧修订版的副本', 'Download with previous revisions')}</Button>
  </div>;
}

const textFamilies = ['helvetica', 'times-roman', 'courier'];

export function TextAppearanceFields({ value, change, disabled, showAlign = true, minimum = 8, maximum = 96 }) {
  const { t, locale } = useLanguage();
  const [fontDraft, setFontDraft] = useState(null);
  const displaySize = useMemo(() => new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 12 }).format, [locale]);
  function parseSize(raw) {
    const number = normalizeDecimal(raw, locale);
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(number) && Number.isFinite(Number(number)) ? Number(number) : null;
  }
  function clamp(size) { return Math.max(minimum, Math.min(maximum, size)); }
  function updateSize(size) {
    if (value.size !== size) change({ ...value, size });
  }
  function enterSize(raw) {
    setFontDraft(raw);
    const size = parseSize(raw);
    if (size !== null && size === clamp(size)) updateSize(size);
  }
  function commitSize() {
    const size = fontDraft === null ? null : parseSize(fontDraft);
    if (size !== null) updateSize(clamp(size));
    setFontDraft(null);
  }
  function stepSize(event) {
    if (isCompositionKey(event) || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      commitSize();
      return;
    }
    const step = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    enterSize(displaySize(clamp(clamp(draftSize ?? value.size) + step)));
  }
  const draftSize = fontDraft === null ? value.size : parseSize(fontDraft);
  return <div className="pdf-text-options">
    <label className="field">{t('字号', 'Font size')}<input type="text" role="spinbutton" inputMode="decimal" dir="ltr" maxLength={32}
      aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={value.size}
      aria-invalid={Boolean(fontDraft?.trim() && (draftSize === null || draftSize !== clamp(draftSize))) || undefined}
      value={fontDraft ?? displaySize(value.size)} disabled={disabled} onChange={(event) => enterSize(event.target.value)}
      onBlur={commitSize} onKeyDown={stepSize} /></label>
    <label className="field">{t('文字颜色', 'Text color')}<input type="color" value={value.color} disabled={disabled}
      onChange={(event) => change({ ...value, color: event.target.value })} /></label>
    <label className="field">{t('西文字体', 'Latin font')}<select value={value.family} disabled={disabled}
      onChange={(event) => change({ ...value, family: event.target.value })}>
      {!textFamilies.includes(value.family) && <option value={value.family}>{t('当前字体', 'Current font')}</option>}
      <option value="helvetica">{t('无衬线', 'Sans serif')}</option><option value="times-roman">{t('衬线', 'Serif')}</option>
      <option value="courier">{t('等宽', 'Monospace')}</option>
    </select></label>
    {showAlign && <label className="field">{t('对齐', 'Alignment')}<select value={value.align} disabled={disabled}
      onChange={(event) => change({ ...value, align: event.target.value })}>
      <option value="left">{t('靠左', 'Left')}</option><option value="center">{t('居中', 'Center')}</option>
      <option value="right">{t('靠右', 'Right')}</option>
    </select></label>}
  </div>;
}

const lineWidths = [1, 2, 3, 4, 6, 8];

export function ShapeFields({ value, change, disabled, colorInput, originalWidth }) {
  const { t } = useLanguage();
  const widths = originalWidth && !lineWidths.includes(originalWidth)
    ? [...lineWidths, originalWidth].sort((a, b) => a - b) : lineWidths;
  return <div className="pdf-text-options">
    <label className="field">{t('边框颜色', 'Border color')}
      <input ref={colorInput} type="color" value={value.color} disabled={disabled}
        onChange={(event) => change({ ...value, color: event.target.value })} />
    </label>
    <label className="field">{t('线条粗细', 'Line width')}
      <select value={value.width} disabled={disabled} onChange={(event) => change({ ...value, width: Number(event.target.value) })}>
        {widths.map((n) => <option key={n}>{n}</option>)}
      </select>
    </label>
    {['square', 'circle', 'polygon', 'cloud'].includes(value.type) && <>
      <label className="field">{t('背景色', 'Background color')}
        <input type="color" value={value.fillColor} disabled={disabled || value.transparent}
          onChange={(event) => change({ ...value, fillColor: event.target.value })} />
      </label>
      <label className="check-label">
        <input type="checkbox" disabled={disabled} checked={value.transparent}
          onChange={(event) => change({ ...value, transparent: event.target.checked })} />
        {t('透明', 'Transparent')}
      </label>
    </>}
  </div>;
}

function LineSample({ page, note, arrow }) {
  const frame = pageTransform(page, { rotation: page.rotation, viewport: { kind: 'scale', scale: 1 } });
  const start = frame.pageToPixels(note.linePoints.start);
  const end = frame.pageToPixels(note.linePoints.end);
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const half = Math.min(110, 33 / Math.abs(Math.sin(angle)));
  return <g transform={`translate(150 42) rotate(${angle * 180 / Math.PI})`}>
    <line x1={-half} x2={half} />
    {arrow && <path d={`M${half - 23} -12 L${half} 0 L${half - 23} 12`} />}
  </g>;
}

export function ShapeAppearanceDialog({ note, page, busy, apply, close }) {
  const { t, formatNumber } = useLanguage();
  const description = useId();
  const input = useRef(null);
  const color = note.color.toLowerCase();
  const fill = note.interiorColor?.toLowerCase() ?? null;
  const [value, change] = useState({
    color, width: note.strokeWidth, type: note.subtype, transparent: !fill, fillColor: fill ?? '#ffffff',
  });
  const interiorColor = value.transparent ? null : value.fillColor;
  const [error, setError] = useState('');
  const patch = {};
  if (value.color !== color) patch.color = value.color;
  if (value.width !== note.strokeWidth) patch.strokeWidth = value.width;
  if (['square', 'circle', 'polygon'].includes(note.subtype) && interiorColor !== fill) patch.interiorColor = interiorColor;
  const arrow = note.lineEndings?.end === 'open-arrow';
  const shape = annotationLabel(note, t);
  return <Dialog title={t('外观', 'Appearance')} dismiss={() => { if (!busy) close(); }} initialFocus={input}
    description={<span id={description} ref={linkDialogDescription}>
      {shape} · {t('第 {page} 页', 'Page {page}', { page: formatNumber(page.index + 1) })}
    </span>}>
    <svg aria-hidden="true" width="100%" height="84" viewBox="0 0 300 84"
      fill={note.subtype === 'line' ? 'none' : interiorColor ?? 'none'} stroke={value.color}
      strokeWidth={value.width} strokeLinejoin="round">
      {note.subtype === 'square' ? <rect x="55" y="16" width="190" height="52" /> :
        note.subtype === 'circle' ? <ellipse cx="150" cy="42" rx="95" ry="26" /> :
        note.subtype === 'polygon' ? <polygon points="55,38 150,10 245,38 210,72 90,72" /> :
        note.subtype === 'polyline' ? <polyline points="55,68 110,20 180,56 245,12" /> :
        note.subtype === 'free-text' ? <path d="M55,70 L92,40 H110 M110,16 h135 v48 h-135 Z" /> :
        <LineSample page={page} note={note} arrow={arrow} />}
    </svg>
    <ShapeFields value={value} change={change} disabled={busy} colorInput={input} originalWidth={note.strokeWidth} />
    {error && <p role="alert" className="error-text">{error}</p>}
    <div className="dialog-actions">
      <Button disabled={busy} onClick={close}>{t('取消', 'Cancel')}</Button>
      <Button variant="primary" disabled={busy || !Object.keys(patch).length}
        onClick={() => apply(patch, setError)}>{t('应用更改', 'Apply changes')}</Button>
    </div>
  </Dialog>;
}

export function AnnotationTextField({ note, busy, save, comment = false, draft, changeDraft, input }) {
  const { t } = useLanguage();
  const { fontColor = '#000000', fontSize = 18, fontFamily = 'helvetica', textAlign = 'left' } = note;
  const contents = note.contents ?? '';
  const originalStyle = { color: fontColor, size: fontSize, family: fontFamily, align: textAlign };
  const [localValue, setValue] = useState(contents);
  const [localStyle, setStyle] = useState(originalStyle);
  const value = changeDraft ? draft?.value ?? contents : localValue;
  const style = changeDraft ? draft?.style ?? originalStyle : localStyle;
  const localField = useRef(null);
  const field = input ?? localField;
  useEffect(() => setValue(contents), [contents]);
  useEffect(() => setStyle({ color: fontColor, size: fontSize, family: fontFamily, align: textAlign }), [fontColor, fontSize, fontFamily, textAlign]);
  const hasChanges = (nextValue, nextStyle) => nextValue !== contents || !comment &&
    (nextStyle.color !== fontColor || nextStyle.size !== fontSize || nextStyle.family !== fontFamily || nextStyle.align !== textAlign);
  const changed = hasChanges(value, style);
  function update(nextValue, nextStyle) {
    if (changeDraft) changeDraft(hasChanges(nextValue, nextStyle) ? { value: nextValue, style: nextStyle } : null);
    else { setValue(nextValue); setStyle(nextStyle); }
  }
  function submit(event) {
    event.preventDefault();
    if (busy || !changed || !comment && !value.trim()) return;
    save(note, comment ? value : { contents: value, family: style.family, fontSize: style.size, fontColor: style.color, textAlign: style.align });
  }
  return <form className="pdf-form-field" onSubmit={submit}>
    <label className="field">{comment ? t('批注内容', 'Comment') : t('标注文字', 'Annotation text')}
      <textarea ref={field} dir="auto" rows={comment ? 2 : 3} value={value} disabled={busy}
        onChange={(event) => update(event.target.value, style)} />
    </label>
    {!comment && <TextAppearanceFields value={style} change={(next) => update(value, next)} disabled={busy}
      minimum={Math.min(8, fontSize)} maximum={Math.max(96, fontSize)} />}
    <button type="submit" className="button" disabled={busy || !comment && !value.trim() || !changed}>
      {comment ? t('保存批注', 'Save comment') : t('更新文字', 'Update annotation')}
    </button>
    {changeDraft && draft && <Button disabled={busy} onClick={() => { changeDraft(null); field.current?.focus({ preventScroll: true }); }}>
      {t('丢弃改动', 'Discard changes')}
    </Button>}
  </form>;
}

const allowedMarkup = (item) => !['link', 'popup'].includes(item.subtype);

export const watermarkMarkup = (item) => item.rawSubtypeName === 'Watermark' || /watermark|水印|filigrane/i.test(item.subject ?? '');

const markWindow = 20;
const markOffset = (index) => Math.floor(Math.max(index, 0) / markWindow) * markWindow;

export function MarkList({ annotations, selected, pick, watermarks = false }) {
  const { t } = useLanguage();
  const list = useRef(null);
  const pendingFocus = useRef(null);
  const [browse, setBrowse] = useState(0);
  const items = useMemo(() => annotations.filter((item) => allowedMarkup(item) &&
    (!watermarks || item.subtype === 'stamp' || watermarkMarkup(item))), [annotations, watermarks]);
  const index = selected ? items.findIndex((item) => annotationKey(item.ref) === selected) : -1;
  // Clamp a temporarily shorter page without forgetting the previous group on undo.
  const offset = index >= 0 ? markOffset(index) : Math.min(browse, markOffset(items.length - 1));
  useLayoutEffect(() => {
    const viewport = list.current;
    if (!viewport) return;
    if (index >= 0) {
      // Keyboard deletion can focus the new last item while the former last group is empty.
      if (browse < items.length || index !== items.length - 1) setBrowse(offset);
      scrollItemIntoView(viewport, viewport.children[index - offset]);
    } else viewport.scrollTop = 0;
    if (pendingFocus.current !== null) {
      viewport.children[pendingFocus.current]?.focus();
      pendingFocus.current = null;
    }
  }, [index, offset, items.length, browse]);
  function moveTo(next, focus = next) {
    if (next === offset) {
      list.current.children[focus - next]?.focus();
      return;
    }
    // The delete action must never address an item on a different list page.
    if (selected) pick(null);
    pendingFocus.current = focus - next;
    setBrowse(next);
  }
  function navigate(event, position) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const step = { ArrowUp: -1, ArrowDown: 1, PageUp: -markWindow, PageDown: markWindow }[event.key];
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      step ? Math.max(0, Math.min(items.length - 1, position + step)) : null;
    if (next === null) return;
    event.preventDefault();
    moveTo(markOffset(next), next);
  }
  if (!items.length) return <p className="muted">{watermarks ? t('这一页没有可直接选择的水印或印章。', 'This page has no selectable watermark annotations or stamps.') :
    t('这一页还没有可选的标注。', 'There are no selectable annotations on this page.')}</p>;
  return <>
    {items.length > markWindow && <Pagination offset={offset} total={items.length} size={markWindow} onChange={moveTo} />}
    <div className="edit-mark-list" ref={list}>
      {items.slice(offset, offset + markWindow).map((item, i) => {
        const key = annotationKey(item.ref);
        const type = annotationLabel(item, t);
        const summary = item.contents || item.subject || item.name;
        const detail = summary && summary !== type ? summary : null;
        const author = item.author?.trim();
        return <button key={key} type="button" data-mark-key={key} aria-pressed={selected === key}
          aria-label={detail || type} aria-description={[detail && type, author].filter(Boolean).join(' · ') || undefined}
          title={[type, author, detail].filter(Boolean).join(' · ')}
          onKeyDown={(event) => navigate(event, offset + i)} onClick={() => pick(item)}>
          <Layers size={15} /><span>{type}{author && <> · <bdi>{author}</bdi></>}
            {detail && <small dir="auto">{detail}</small>}
          </span>
        </button>;
      })}
    </div>
  </>;
}
