import { useMemo, useRef, useState } from 'react';
import { ArrowRightLeft, BookmarkPlus, ListOrdered, Pencil, ScanSearch, Trash2 } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { normalizeDigits } from '../../shared/locale-number.js';
import { Button, Dialog, Loader, number } from '../../shared/ui.jsx';
import { BookmarkList } from '../BookmarkList.jsx';
import { bookmarkMove, bookmarkSubtree, bookmarkTree, editBookmarks } from '../bookmarks.js';
import { bookmarkTransferTitle, headingBookmarksTitle, pdfContentsTitle, printedBookmarksTitle } from '../tool-catalog.js';

const empty = [];

export function BookmarkPanel({ pages, page, snapshot, busy, open, captureView, edit, createContents,
  detectHeadings, headingTrigger, readContents, printedTrigger, transfer, transferTrigger }) {
  const { t, formatNumber } = useLanguage();
  const [selection, setSelection] = useState(null);
  const [reveal, setReveal] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [error, setError] = useState('');
  const outline = snapshot.value;
  const items = useMemo(() => editBookmarks(outline?.items ?? empty, pages), [outline, pages]);
  const tree = useMemo(() => bookmarkTree(items), [items]);
  const selected = tree.nodes.get(selection);
  const selectionDisabled = busy || snapshot.pending;
  const locked = selectionDisabled || !outline || outline.incomplete;

  function show(type, item = selected) {
    setError('');
    setDialog({ type, item, page, view: captureView() });
  }
  function dismiss() {
    if (busy) return;
    setDialog(null);
    setError('');
  }
  async function commit(task) {
    setError('');
    return edit(task, setError);
  }
  async function store(patch, nested) {
    if (locked) return;
    const { item, type } = dialog;
    const result = await commit((current) => type === 'edit' ? current.outline.update(item.ref, patch) :
      current.outline.create(patch, { parent: nested ? item.ref : null }));
    if (!result) return;
    const id = result.item.ref.objectNumber;
    setSelection(id);
    if (type !== 'edit') setReveal({ id });
    setDialog(null);
  }
  async function move(item, target, placement) {
    if (locked) return;
    const change = bookmarkMove(tree, item, target, placement);
    if (!change || !await commit((current) => current.outline.move([item.ref], change.parent, change.position))) return;
    setSelection(item.id);
    setReveal({ id: item.id });
    setDialog(null);
  }
  async function remove() {
    if (locked || !await commit((current) => current.outline.delete(dialog.item.ref))) return;
    setSelection(null);
    setDialog(null);
  }

  return <section className="pdf-tool-section pdf-bookmark-panel">
    <div className="pdf-bookmark-heading">
      <div><h3>{t('书签', 'Bookmarks')}</h3>{outline && <span>{t('共 {count} 项', '{count} total', { count: formatNumber(items.length) })}</span>}</div>
      <Button icon={BookmarkPlus} variant="primary" disabled={locked} onClick={() => show('add')}>{t('添加书签', 'Add bookmark')}</Button>
    </div>
    {snapshot.pending && <Loader>{t('正在读取书签…', 'Reading bookmarks…')}</Loader>}
    {snapshot.error && <p className="error-text" role="alert">{snapshot.error}</p>}
    {outline?.incomplete && <p className="muted">{t('这份 PDF 只能读取部分书签，当前可以浏览已读取的书签。',
      'Only part of this outline could be read. You can browse the available bookmarks.')}</p>}
    {error && !dialog && <p className="error-text" role="alert">{error}</p>}
    {selected && <div className="pdf-bookmark-selection">
      <strong title={selected.title}>{selected.title || t('未命名书签', 'Untitled bookmark')}</strong>
      <span>{selected.pageNumber ? t('第 {page} 页', 'Page {page}', { page: formatNumber(selected.pageNumber) }) :
        selected.target ? t('保留原有目标', 'Original destination') : t('分组书签', 'Section bookmark')}</span>
      <div className="pdf-bookmark-actions">
        <Button icon={Pencil} disabled={locked} onClick={() => show('edit')}>{t('编辑', 'Edit bookmark')}</Button>
        <Button icon={ArrowRightLeft} disabled={locked || items.length <= 1} onClick={() => show('move')}>{t('移动', 'Move bookmark')}</Button>
        <Button icon={Trash2} disabled={locked} onClick={() => show('delete')}>{t('删除', 'Delete bookmark')}</Button>
      </div>
    </div>}
    {outline && <BookmarkList tree={tree} selected={selected?.id} reveal={snapshot.pending ? null : reveal} locked={locked}
      selectionDisabled={selectionDisabled} open={(item) => { setSelection(item.id); if (item.pageNumber) open(item); }} move={move} />}
    {createContents && items.some((item) => item.pageNumber) && <Button icon={ListOrdered} disabled={locked}
      className="pdf-contents-launch" onClick={createContents}>{t(...pdfContentsTitle)}</Button>}
    {detectHeadings && <Button icon={ScanSearch} disabled={busy} ref={headingTrigger}
      className="pdf-contents-launch" onClick={detectHeadings}>{t(...headingBookmarksTitle)}</Button>}
    {readContents && <Button icon={ListOrdered} disabled={busy} ref={printedTrigger}
      className="pdf-contents-launch" onClick={readContents}>{t(...printedBookmarksTitle)}</Button>}
    {transfer && <Button icon={ArrowRightLeft} disabled={busy} ref={transferTrigger}
      className="pdf-contents-launch" onClick={transfer}>{t(...bookmarkTransferTitle)}</Button>}
    {['add', 'edit'].includes(dialog?.type) && <BookmarkDetails {...dialog} total={pages.length} pages={pages}
      branch={tree.children.has(dialog.item?.id)} disabled={locked} error={error} close={dismiss} save={store} />}
    {dialog?.type === 'move' && <MoveBookmark item={dialog.item} tree={tree} disabled={locked} error={error} close={dismiss} move={move} />}
    {dialog?.type === 'delete' && <DeleteBookmark item={dialog.item} count={bookmarkSubtree(tree, dialog.item.id).size - 1}
      disabled={locked} error={error} close={dismiss} remove={remove} />}
  </section>;
}

function BookmarkDetails({ type, item, page, pages, total, view, branch, disabled, error, close, save }) {
  const { t, direction, locale } = useLanguage();
  const pageNumber = new Intl.NumberFormat(locale, { useGrouping: false }).format;
  const [rangeStart, rangeEnd] = direction === 'rtl' ? ['\u2066', '\u2069'] : ['', ''];
  const editing = type === 'edit';
  const prior = editing ? item : null;
  const titleInput = useRef(null);
  const [title, setTitle] = useState(prior?.title ?? '');
  const [destination, setDestination] = useState(editing ? 'keep' : 'page');
  const [pageInput, setPageInput] = useState(() => pageNumber(prior?.pageNumber ?? page.index + 1));
  const [nested, setNested] = useState(false);
  const [bold, setBold] = useState(prior?.bold ?? false);
  const [italic, setItalic] = useState(prior?.italic ?? false);
  const [open, setOpen] = useState(prior?.open ?? false);
  const [color, setColor] = useState(prior?.color ?? null);
  const digits = normalizeDigits(pageInput).trim();
  const index = /^\d+$/u.test(digits) ? Number(digits) : 0;
  const validPage = index >= 1 && index <= total;
  const canSave = Boolean(title.trim()) && (destination !== 'page' || validPage);
  function submit(event) {
    event.preventDefault();
    if (!canSave || disabled) return;
    const patch = {};
    if (!editing || title !== prior.title) patch.title = title.trim();
    if (bold !== (prior?.bold ?? false)) patch.bold = bold;
    if (italic !== (prior?.italic ?? false)) patch.italic = italic;
    if (color !== (prior?.color ?? null)) patch.color = color;
    if (editing && branch && open !== prior.open) patch.open = open;
    if (destination === 'section') patch.target = null;
    if (destination === 'page') patch.target = { kind: 'goto', destination: { kind: 'fit', page: pages[index - 1].ref } };
    if (destination === 'view') patch.target = { kind: 'goto', destination: view };
    if (Object.keys(patch).length) save(patch, nested);
    else close();
  }
  return <Dialog title={editing ? t('编辑书签', 'Edit bookmark') : t('添加书签', 'Add bookmark')} dismiss={close}
    className="pdf-bookmark-dialog" dir={direction} initialFocus={titleInput}>
    <form onSubmit={submit} className="pdf-bookmark-form">
      <label className="field">{t('书签名称', 'Bookmark title')}
        <input ref={titleInput} required value={title} onChange={(event) => setTitle(event.target.value)} /></label>
      <label className="field">{t('跳转到', 'Destination')}
        <select value={destination} onChange={(event) => setDestination(event.target.value)}>
          {editing && <option value="keep">{t('保留原有目标', 'Keep existing destination')}</option>}
          <option value="page">{t('指定页面', 'A page in this PDF')}</option>
          {view && <option value="view">{t('第 {page} 页的当前视图', 'Current view of page {page}', { page: pageNumber(page.index + 1) })}</option>}
          <option value="section">{t('仅用作分组', 'Section without a destination')}</option>
        </select></label>
      {destination === 'page' && <label className="field">
        {t('页码（{first}–{total}）', 'Page number ({first}–{total})', {
          first: rangeStart + pageNumber(1), total: pageNumber(total) + rangeEnd,
        })}
        <input dir="ltr" inputMode="numeric" required value={pageInput} aria-invalid={!validPage}
          onChange={(event) => setPageInput(event.target.value)} /></label>}
      {!editing && item && <label className="check-label">
        <input type="checkbox" checked={nested} onChange={(event) => setNested(event.target.checked)} />
        <span>{t('放在「{title}」下', 'Nest under “{title}”', { title: item.title })}</span></label>}
      <details className="pdf-bookmark-style">
        <summary>{t('书签样式', 'Bookmark appearance')}</summary>
        <div>
          <label className="check-label"><input type="checkbox" checked={bold} onChange={(event) => setBold(event.target.checked)} />{t('粗体', 'Bold')}</label>
          <label className="check-label"><input type="checkbox" checked={italic} onChange={(event) => setItalic(event.target.checked)} />{t('斜体', 'Italic')}</label>
          {editing && branch && <label className="check-label"><input type="checkbox" checked={open}
            onChange={(event) => setOpen(event.target.checked)} />{t('打开文档时展开', 'Expand when opened')}</label>}
        </div>
        <label className="pdf-bookmark-color"><input type="color" aria-label={t('标题颜色', 'Title color')} value={color ?? '#2c7153'}
          onChange={(event) => setColor(event.target.value)} />{t('标题颜色', 'Title color')}
          {color && <Button onClick={(event) => { event.preventDefault(); setColor(null); }}>{t('使用默认颜色', 'Use default')}</Button>}</label>
      </details>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="dialog-actions">
        <Button onClick={close}>{t('取消', 'Cancel')}</Button>
        <button type="submit" className="button primary" disabled={disabled || !canSave}>{editing ? t('保存书签', 'Save bookmark') : t('添加书签', 'Add bookmark')}</button>
      </div>
    </form>
  </Dialog>;
}

function MoveBookmark({ item, tree, disabled, error, close, move }) {
  const { t } = useLanguage();
  const [placement, setPlacement] = useState('child');
  const [id, setId] = useState(null);
  const branches = useMemo(() => bookmarkSubtree(tree, item.id), [tree, item.id]);
  const target = placement === 'root' ? null : tree.nodes.get(id);
  const valid = (target || placement === 'root') && bookmarkMove(tree, item, target, placement);
  return <Dialog title={t('移动书签', 'Move bookmark')} dismiss={close} className="pdf-bookmark-dialog">
    <div className="pdf-bookmark-form">
      <p className="pdf-bookmark-subject">{item.title}</p>
      <label className="field">{t('放置位置', 'Place bookmark')}
        <select value={placement} onChange={(event) => setPlacement(event.target.value)}>
          <option value="child">{t('嵌套到另一个书签下', 'Inside another bookmark')}</option>
          <option value="before">{t('放到另一个书签前面', 'Before another bookmark')}</option>
          <option value="after">{t('放到另一个书签后面', 'After another bookmark')}</option>
          <option value="root">{t('放到顶层末尾', 'At the end of the top level')}</option>
        </select></label>
      {placement !== 'root' && <div className="pdf-bookmark-targets">
        <BookmarkList tree={tree} selected={id} excluded={branches} open={(entry) => setId(entry.id)} />
      </div>}
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="dialog-actions"><Button onClick={close}>{t('取消', 'Cancel')}</Button>
        <Button variant="primary" disabled={disabled || !valid}
          onClick={() => move(item, target, placement)}>{t('移动书签', 'Move bookmark')}</Button></div>
    </div>
  </Dialog>;
}

function DeleteBookmark({ item, count, disabled, error, close, remove }) {
  const { t } = useLanguage();
  return <Dialog title={t('删除书签', 'Delete bookmark')} dismiss={close} className="pdf-bookmark-dialog">
    <div className="pdf-bookmark-form">
      <p className="pdf-bookmark-subject">{item.title}</p>
      <p className="muted">{count ? t('将一并删除其下的 {count} 个书签。可通过撤销恢复。',
        'This also deletes {count} nested bookmarks. You can undo this edit.',
        { count }, 'This also deletes {count} nested bookmark. You can undo this edit.') :
        t('可通过撤销恢复这个书签。', 'You can undo this edit.')}</p>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="dialog-actions"><Button onClick={close}>{t('取消', 'Cancel')}</Button>
        <Button icon={Trash2} disabled={disabled} onClick={remove}>{t('删除书签', 'Delete bookmark')}</Button></div>
    </div>
  </Dialog>;
}
