import { isCompositionKey } from '../../shared/keyboard.js';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, ArrowUpDown, Check, Copy, CopyCheck, Ellipsis, Eye, FileArchive, FileCheck2, FilePlus2, Grid2X2, ListChecks, Plus, Redo2, RotateCcw, RotateCw, ScanSearch, Scissors, Trash2, Undo2, X } from 'lucide-react';
import { Button, DiagnosticDetails, Dialog, IconButton, Loader, Pagination, number, scrollItemIntoView, useFocusRequest } from '../../shared/ui.jsx';
import { useLanguage } from '../../shared/locale.jsx';
import { normalizeDigits } from '../../shared/locale-number.js';
import { pdfCopyMessages } from '../pdf-copy-messages.js';
import { pageSelection, pastePageRange } from '../delivery.js';
import { pageRangeText } from '../revision-findings.js';
import { PageReviewEntry } from './PageReviewEntry.jsx';
import { PageThumbnail } from './PageThumbnail.jsx';
import { PageImportDialog } from './PageImportDialog.jsx';
import { assemblyBatchSize } from './page-import.js';
import { pageDrop, pageMove, pageSelectionOrder } from './page-tools.js';
import { pageKey } from './session.js';
import { linkDialogDescription } from './dialog-description.js';
import './file-picker.css';

const windowSize = 24;
const dragFormat = 'application/x-strata-page-selection';

function CopyPagePlacement({ pageCount, defaultSlot, selectedRange, busy, close, apply }) {
  const { t, direction, locale } = useLanguage();
  const number = new Intl.NumberFormat(locale, { useGrouping: false }).format;
  const [position, setPosition] = useState(() => number(defaultSlot));
  const [failure, setFailure] = useState('');
  const destination = useRef(null);
  const slot = assemblyBatchSize(position);
  const valid = slot !== null && slot <= pageCount + 1;
  return <Dialog title={t('复制所选页面', 'Copy selected pages')} dismiss={busy ? () => {} : close} initialFocus={destination}
    dir={direction} className="page-operation-dialog page-copy-dialog">
    <p><span>{t('所选页面', 'Selected pages')}</span> <bdo dir="ltr">{selectedRange}</bdo></p>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (!valid || busy) return;
      setFailure('');
      void apply(slot, setFailure);
    }}>
      <div className="page-organizer-range">
        <label className="field">{t('复制到原第几页前', 'Copy before original page')}
          <input ref={destination} dir="ltr" inputMode="numeric" value={position} maxLength={16} disabled={Boolean(busy)}
            aria-invalid={!valid} onChange={(event) => setPosition(event.target.value)} />
        </label>
        <Button onClick={() => setPosition(number(pageCount + 1))} disabled={Boolean(busy)}>{t('移到末尾', 'Use end')}</Button>
      </div>
      <p className="muted" role="status">{valid ? slot <= pageCount ?
        t('插入到原第 {page} 页前', 'Before original page {page}', { page: number(slot) }) :
        t('插入到文档末尾', 'At the end of the document') :
        t('请输入 1 到 {total} 之间的页码。', 'Enter a page number from 1 to {total}.', { total: number(pageCount + 1) })}</p>
      {failure && <div><p className="error-text" role="alert">{t('无法复制所选页面。', 'Could not copy the selected pages.')}</p>
        <DiagnosticDetails label={t('技术细节', 'Technical details')} message={failure} /></div>}
      {busy && <Loader>{busy}</Loader>}
      <div className="dialog-actions">
        <Button onClick={close} disabled={Boolean(busy)}>{t('取消', 'Cancel')}</Button>
        <button type="submit" className="button primary" disabled={!valid || Boolean(busy)}>{t('复制页面', 'Copy pages')}</button>
      </div>
    </form>
  </Dialog>;
}

export function PageOrganizer({ doc, pages, page, revision, preview, busy, error, notice, close, inspect, undo, redo, act, targetName,
  initialImport = null, allowExtract = true, allowReadingTags = true, allowReplace, startReplace, task, pageReview, startReview, active = true }) {
  const { t, direction, formatNumber, locale } = useLanguage();
  const startRotation = task === 'rotate-pages';
  const startDeletion = task === 'delete-pages';
  const startInsertion = task === 'insert-pages';
  const startBlank = task === 'add-blank-page';
  const startCopy = task === 'copy-pages';
  const rangeAbovePages = startReplace || startCopy;
  const emptySelection = startDeletion || startCopy;
  const localizedRanges = emptySelection || rangeAbovePages || startInsertion || startBlank || Boolean(startReview);
  const pageNumber = localizedRanges ? formatNumber : number;
  const currentKey = pageKey(page.ref);
  const [openingKey] = useState(currentKey);
  const [keys, setKeys] = useState(() => new Set(emptySelection ? [] : [openingKey]));
  const [multiple, setMultiple] = useState(emptySelection);
  const [offset, setOffset] = useState(() => Math.floor(page.index / windowSize) * windowSize);
  const [range, setRange] = useState('');
  const rangeHint = useId();
  const pendingRange = Boolean(range.trim());
  const [position, setPosition] = useState('');
  const [moving, setMoving] = useState(false);
  const [copying, setCopying] = useState(false);
  const [showActions, setShowActions] = useState(Boolean(startReview));
  const [confirm, setConfirm] = useState(false);
  const [drop, setDrop] = useState(null);
  const [reviewing, setReviewing] = useState(startReview);
  const [importing, setImporting] = useState(() => initialImport ?? (startInsertion ? { files: [], slot: page.index + 2 } : null));
  const [revealedKey, setRevealedKey] = useState(null);
  const [revealedCard, focusRevealedCard] = useFocusRequest();
  const [quickAction, focusQuickAction] = useFocusRequest({ preventScroll: true });
  const [moveButton, focusMove] = useFocusRequest();
  const [deleteButton, focusDelete] = useFocusRequest();
  const [extractButton, focusExtract] = useFocusRequest();
  const [zipButton, focusZip] = useFocusRequest();
  const [splitButton, focusSplit] = useFocusRequest();
  const [replaceButton, focusReplace] = useFocusRequest();
  const [insertButton, focusInsert] = useFocusRequest();
  const [addBlankButton, focusAddBlank] = useFocusRequest();
  const [copyButton, focusCopy] = useFocusRequest();
  const [blankButton, focusBlank] = useFocusRequest();
  const [duplicatesButton, focusDuplicates] = useFocusRequest();
  const returnFocus = useRef(focusExtract);
  const resumingExtraction = useRef(false);
  const resumingReview = useRef(null);
  const anchor = useRef(emptySelection ? null : openingKey);
  const drag = useRef(null);
  const grid = useRef(null);
  const openingCard = useRef(null);
  const openingPending = useRef(true);
  const destination = useRef(null);
  const cancelDeletion = useRef(null);
  const selected = pageSelectionOrder(pages, keys);
  const selectedKeys = new Set(selected.map(({ ref }) => pageKey(ref)));
  const numbers = selected.map(({ index }) => index + 1);
  const selectedRange = pageRangeText(numbers, localizedRanges ? formatNumber : undefined);
  const compact = selectedRange.length > 32;
  const alternating = compact && numbers[0] <= 2 && numbers.at(-1) >= pages.length - 1 &&
    numbers.every((value, index) => value === numbers[0] + index * 2);
  const selectionSummary = compact ?
    pageRangeText(numbers.slice(0, 3), pageNumber) + ' … ' + pageNumber(numbers.at(-1)) : selectedRange;
  const keepOne = pages.length === 1 || selected.length === pages.length;
  const keepOneHint = useId();
  const deletionHint = useId();
  const toMove = pageMove(pages, selectedKeys, Number(normalizeDigits(position)));
  const byRange = pageSelection(range, pages.length, pages.length);
  const after = selected.at(-1);
  // Until the typed range is applied, the highlighted pages are still the previous selection.
  const selectionReady = !busy && !pendingRange;
  const canUseSelected = selectionReady && selected.length > 0;
  const canMoveOrDelete = canUseSelected && selected.length < pages.length;
  const extractDisabled = !canUseSelected || !allowExtract;
  const dialogActive = active && !importing && !reviewing && !moving && !copying && !confirm;

  useLayoutEffect(() => {
    if (!dialogActive || !openingPending.current) return;
    const viewport = grid.current;
    function revealOpeningPage() {
      const card = openingCard.current;
      if (!openingPending.current || !card) return true;
      if (!scrollItemIntoView(viewport, card)) return false;
      openingPending.current = false;
      return true;
    }
    if (revealOpeningPage()) return;
    const observer = new ResizeObserver(() => {
      if (revealOpeningPage()) observer.disconnect();
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [dialogActive]);
  useEffect(() => {
    if (offset >= pages.length) changeWindow(Math.floor((pages.length - 1) / windowSize) * windowSize);
  }, [offset, pages.length]);
  useEffect(() => {
    if (startReplace && allowReplace) focusReplace();
  }, [startReplace, allowReplace, focusReplace]);
  useEffect(() => {
    if (startBlank) focusAddBlank();
  }, [startBlank, focusAddBlank]);
  useEffect(() => {
    if (active && resumingExtraction.current) returnFocus.current();
    resumingExtraction.current = !active;
  }, [active]);
  useEffect(() => {
    if (!reviewing && active && !busy && resumingReview.current) {
      if (resumingReview.current === 'blank') focusBlank();
      else if (pages.length > 1) focusDuplicates();
      else focusExtract();
      resumingReview.current = null;
    }
  }, [reviewing, active, busy, pages.length, focusBlank, focusDuplicates, focusExtract]);

  function setSelection(next) {
    const selection = new Set(next.map(({ ref }) => pageKey(ref)));
    anchor.current = selection.values().next().value ?? null;
    setKeys(selection);
    setConfirm(false);
    setRange('');
  }
  function selectPage(item, event) {
    const id = pageKey(item.ref);
    const additive = multiple || event.ctrlKey || event.metaKey;
    const origin = event.shiftKey ? pages.findIndex(({ ref }) => pageKey(ref) === anchor.current) : -1;
    const next = additive ? new Set(selectedKeys) : new Set();
    if (origin >= 0) {
      const first = Math.min(origin, item.index);
      const last = Math.max(origin, item.index);
      for (const { ref } of pages.slice(first, last + 1)) next.add(pageKey(ref));
    } else {
      if (next.has(id)) next.delete(id);
      else next.add(id);
      anchor.current = id;
    }
    setKeys(next);
    setConfirm(false);
    setRange('');
  }
  function dropState(event, item) {
    if (!selectionReady || !drag.current || drag.current.has(pageKey(item.ref)) || !event.dataTransfer.types.includes(dragFormat)) return null;
    const bounds = event.currentTarget.getBoundingClientRect();
    return { id: pageKey(item.ref), after: event.clientX >= bounds.x + bounds.width / 2 };
  }
  function command(kind, extra = {}) { return act(kind, { selected, ...extra }); }
  async function applyFromButton(event, kind, extra) {
    const trigger = event.currentTarget;
    await command(kind, extra);
    // Temporarily disabling a focused action moves focus to the body. Restore it
    // after the write so Ctrl+Z reaches this dialog instead of an old text input.
    if (document.activeElement === document.body && trigger.closest('dialog[open]')) {
      quickAction.current = trigger;
      focusQuickAction();
    }
  }
  function download(kind, focus) {
    returnFocus.current = focus;
    return command(kind);
  }
  function changeWindow(next) {
    openingPending.current = false;
    setOffset(next);
    grid.current.scrollTop = 0;
  }
  function revealPage(ref, index) {
    openingPending.current = false;
    setOffset(Math.floor(index / windowSize) * windowSize);
    setShowActions(false);
    setRevealedKey(pageKey(ref));
    focusRevealedCard();
  }
  function closeMove() {
    setMoving(false);
    focusMove();
  }
  function closeCopy() {
    setCopying(false);
    focusCopy();
  }
  function closeDelete() {
    setConfirm(false);
    focusDelete();
  }
  async function relocate(move) {
    if (await command('move', { move })) {
      revealPage(move.refs[0], move.index);
    }
  }
  async function replay(kind) {
    const changedPage = await command(kind);
    if (changedPage) revealPage(changedPage.ref, changedPage.index);
  }
  function selectInsertedPages(refs, slot) {
    setSelection(refs.map((ref) => ({ ref })));
    revealPage(refs[0], slot - 1);
  }
  async function placeCopies(slot, onFailure) {
    const result = await command('copy', { slot, onFailure });
    if (result?.insertedPages?.length) {
      selectInsertedPages(result.insertedPages, slot);
      setCopying(false);
    }
  }
  async function insert(sources, slot, onFailure, progress) {
    const result = await command('insert', { sources, slot, onFailure, progress });
    if (result?.insertedPages.length) {
      selectInsertedPages(result.insertedPages, slot);
      setImporting(null);
    }
  }
  async function replace(sources, operationSignal, onFailure) {
    const result = await command('replace', { selected: importing.targets, sources, operationSignal, onFailure });
    if (!result?.replacedPages.length) return;
    setKeys(new Set(result.replacedPages.map(pageKey)));
    anchor.current = pageKey(result.replacedPages[0]);
    revealPage(result.replacedPages[0], importing.targets[0].index);
    setImporting(null);
  }
  function closeImport() {
    if (importing.targets) focusReplace();
    else if (startInsertion) focusInsert();
    setImporting(null);
  }
  function openReview(kind) {
    setConfirm(false);
    setReviewing(kind);
  }
  function closeReview() {
    resumingReview.current = reviewing;
    setReviewing(null);
  }
  function removeReviewedPages(items, onFailure) {
    const reviewed = pageSelectionOrder(pages, new Set(items.map(({ ref }) => pageKey(ref))));
    if (reviewed.length !== items.length) {
      onFailure(t('页面已变动，请重新核对。', 'The page order has changed. Review the pages again.'));
      return;
    }
    return command('delete', { selected: reviewed, onFailure, reviewedPages: true });
  }
  const replaceAction = allowReplace && <Button ref={replaceButton} icon={FileCheck2} variant={startReplace ? 'primary' : undefined}
    disabled={!canUseSelected} onClick={() => setImporting({ files: [], targets: selected })}>
    {t('替换页面', 'Replace pages')}</Button>;
  const copyAction = <Button ref={copyButton} icon={Copy} variant="primary"
    disabled={!canUseSelected} onClick={() => setCopying(true)}>
    {t('复制所选页面', 'Copy selected pages')}</Button>;
  const rangeSelector = <>
    <form className="page-organizer-range" onSubmit={(event) => {
      event.preventDefault();
      if (!busy && byRange) {
        setSelection(byRange.map((index) => pages[index - 1]));
        revealPage(pages[byRange[0] - 1].ref, byRange[0] - 1);
      }
    }}>
      <input dir={rangeAbovePages ? 'ltr' : undefined} aria-label={t('选择的页码范围', 'Page range to select')}
        placeholder={t('页码，如 1, 3-5', 'Pages, e.g. 1, 3-5')}
        aria-invalid={pendingRange && !byRange} aria-describedby={pendingRange ? rangeHint : undefined}
        value={range} onPaste={pastePageRange}
        disabled={Boolean(busy)} onChange={(event) => setRange(event.target.value)} />
      <button type="submit" className="button" disabled={Boolean(busy) || !byRange}>{t('选择页码', 'Select range')}</button>
    </form>
    {pendingRange && <p id={rangeHint} role="status" className={byRange ? 'muted' : 'error-text'}>
      {byRange ? t('请确认「{file}」输入的页码范围，或清空输入框。', 'Select the page range for “{file}” or clear it.', { file: targetName }) :
        t('请输入有效页码范围。', 'Enter a valid page range.')}
    </p>}
  </>;

  const moveAction = <Button ref={moveButton} icon={ArrowUpDown} className="page-organizer-move"
    disabled={!canMoveOrDelete} onClick={() => { setPosition(''); setMoving(true); }}>{t('移动页面', 'Move pages')}</Button>;
  const blankAction = <Button icon={Plus} ref={addBlankButton} variant={startBlank ? 'primary' : undefined}
    disabled={!selectionReady} onClick={(event) => applyFromButton(event, 'blank')}>{t('加入空白页', 'Add blank page')}</Button>;
  const deleteAction = <Button ref={deleteButton} icon={Trash2} variant={startDeletion ? 'danger' : undefined}
    disabled={!canMoveOrDelete} aria-describedby={keepOne ? keepOneHint : undefined}
    aria-label={t('删除选中页', 'Delete selected')} onClick={() => setConfirm(true)}>{t('删除页面', 'Delete pages')}</Button>;

  function shortcut(event) {
    if (!dialogActive || busy || event.defaultPrevented || isCompositionKey(event) || event.altKey ||
        event.target.closest('input, textarea, select, [contenteditable=true]')) return;
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (command && (key === 'z' || key === 'y')) {
      event.preventDefault();
      const back = key === 'z' && !event.shiftKey;
      if (!event.repeat && (back ? undo : redo)) void replay(back ? 'undo' : 'redo');
    } else if (!command && !event.shiftKey && key === 'delete' && canMoveOrDelete) {
      event.preventDefault();
      if (!event.repeat) setConfirm(true);
    }
  }

  return <><Dialog title={t('页面总览', 'Page overview')} onKeyDown={shortcut} dismiss={busy ? () => {} : close}
    active={dialogActive} dir={startRotation || localizedRanges ? direction : undefined}
    className={'pdf-organizer-dialog' + (startRotation ? ' pdf-rotation-entry' : startReplace ? ' pdf-replacement-overview' : '')}
    description={<>
      {startReplace ? t('选好要更换的原页面，然后点“替换页面”。', 'Select the original pages, then choose Replace pages.') :
        t('点缩略图选页。批量操作时开启多选。', 'Select thumbnails. Use multi-select for several pages.')}
      {!startDeletion && <span className="organizer-desktop-guide"> {t('Ctrl 或 ⌘ 切换选页，Shift 连选，拖动可调整顺序。', 'Ctrl or ⌘ toggles a page, Shift selects a range, and dragging reorders pages.')}</span>}
    </>}>
    <div className="page-organizer-controls">
      <div className="page-organizer-selection-bar">
        <div className="page-organizer-selection-status" aria-live="polite">
          <strong>{t('已选 {count} / {total} 页', pages.length === 1 ? '{count} of {total} page selected' : '{count} of {total} pages selected', {
            count: pageNumber(selected.length), total: pageNumber(pages.length),
          })}</strong>
          {selectedRange && <small title={selectedRange}><bdo dir="ltr">{selectionSummary}</bdo></small>}
        </div>
        {pages.length > 1 && <Button icon={ListChecks} className="page-organizer-multiple" disabled={Boolean(busy)}
          aria-label={t('多选页面', 'Select multiple pages')} aria-pressed={multiple} onClick={() => setMultiple(!multiple)}>
          {t('多选', 'Multi-select')}
        </Button>}
        <IconButton icon={X} className="page-organizer-clear" label={t('清除选择', 'Clear selection')}
          disabled={Boolean(busy) || !selected.length} onClick={() => setSelection([])} />
      </div>
      <div className="page-organizer-quick" role="group" aria-label={t('整理所选页面', 'Organize selected pages')}>
        {startDeletion ? deleteAction : startCopy ? copyAction : startBlank ? blankAction : <>
          {!startRotation && moveAction}
          <Button icon={RotateCcw} className="page-organizer-rotate" aria-label={t('左转', 'Rotate left')} title={t('左转', 'Rotate left')}
            disabled={!canUseSelected} onClick={(event) => applyFromButton(event, 'rotate', { delta: -90 })}><span>{t('左转', 'Rotate left')}</span></Button>
          <Button icon={RotateCw} className="page-organizer-rotate" aria-label={t('右转', 'Rotate right')} title={t('右转', 'Rotate right')}
            disabled={!canUseSelected} onClick={(event) => applyFromButton(event, 'rotate', { delta: 90 })}><span>{t('右转', 'Rotate right')}</span></Button>
          {pages.length > 1 && <Button icon={ArrowUpDown} disabled={!selectionReady} onClick={event =>
            applyFromButton(event, 'move', { move: { refs: pages.slice(1).reverse().map(item => item.ref), position: 'start' } })}>
            {pdfCopyMessages(locale).reverse}
          </Button>}
          {startRotation && moveAction}
          {startReplace && replaceAction}
          {startInsertion && <Button ref={insertButton} icon={FilePlus2} variant="primary" disabled={!selectionReady}
            onClick={() => setImporting({ files: [], slot: after ? after.index + 2 : pages.length + 1 })}>
            {t('从 PDF 选页插入', 'Insert from PDFs')}</Button>}
        </>}
        <Button icon={showActions ? ArrowLeft : Ellipsis} className="page-organizer-more" aria-controls="pdf-organizer-actions"
          aria-expanded={showActions} aria-label={showActions ? t('返回页面', 'Back to pages') : t('更多页面操作', 'More page actions')}
          onClick={() => setShowActions(!showActions)}>{showActions ? t('返回页面', 'Pages') : t('更多操作', 'More actions')}</Button>
      </div>
    </div>
    {rangeAbovePages && rangeSelector}
    {keepOne && <p id={keepOneHint} className="muted" role="status">{t('请至少保留一页。', 'Keep at least one page in the PDF.')}</p>}
    {busy && <Loader>{busy}</Loader>}
    {error && <p className="error-text" role="alert">{error}</p>}
    {notice && !busy && <p className="muted" role="status">{notice}</p>}
    <div className={'page-organizer-workspace' + (showActions ? ' actions-open' : '')}>
      <section className="page-organizer-tools" id="pdf-organizer-actions" aria-label={t('页面操作', 'Page actions')}>
        <div className="page-organizer-selection" role="group" aria-label={t('按页码选页', 'Select by page number')}>
          <Button disabled={Boolean(busy) || selected.length === pages.length} onClick={() => setSelection(pages)}>{t('全选', 'Select all')}</Button>
          {pages.length > 1 && <>
            <Button disabled={Boolean(busy)} onClick={() => setSelection(pages.filter(({ index }) => index % 2 === 0))}>{t('奇数页', 'Odd pages')}</Button>
            <Button disabled={Boolean(busy)} onClick={() => setSelection(pages.filter(({ index }) => index % 2 === 1))}>{t('偶数页', 'Even pages')}</Button>
          </>}
        </div>
        {!rangeAbovePages && rangeSelector}
        <div className="page-organizer-actions" aria-label={t('所选页面的操作', 'Actions on selected pages')} role="group">
          {!startCopy && <Button icon={Copy} aria-label={t('复制选中页', 'Duplicate selected')}
            disabled={!canUseSelected} onClick={(event) => applyFromButton(event, 'copy')}>{t('复制页面', 'Duplicate')}</Button>}
          {!startReplace && replaceAction}
          <Button ref={extractButton} icon={ArrowDownToLine} aria-label={t('下载选中页', 'Download selected')}
            disabled={extractDisabled} onClick={() => download('extract', focusExtract)}>{t('提取 PDF', 'Extract PDF')}</Button>
          <Button ref={zipButton} icon={FileArchive} disabled={extractDisabled} onClick={() => download('extract-zip', focusZip)}>{t('打包为 ZIP', 'Pack as ZIP')}</Button>
          <Button ref={splitButton} icon={Scissors} disabled={Boolean(busy) || !allowExtract || pages.length < 2}
            onClick={() => download('split', focusSplit)}>{t('拆分整份 PDF', 'Split document')}</Button>
          {pageReview?.blank && <Button ref={blankButton} icon={ScanSearch} disabled={Boolean(busy)}
            onClick={() => openReview('blank')}>{t('查找空白页', 'Find blank pages')}</Button>}
          {pageReview?.duplicates && <Button ref={duplicatesButton} icon={CopyCheck} disabled={Boolean(busy) || pages.length < 2}
            onClick={() => openReview('duplicates')}>{t('查找重复页', 'Find repeated pages')}</Button>}
          {!startDeletion && deleteAction}
          {!startBlank && blankAction}
          {!startInsertion && <label className={'button edit-file-button' + (selectionReady ? '' : ' is-disabled')}><FilePlus2 size={16} />
            {t('从 PDF 选页插入', 'Insert from PDFs')}
            <input type="file" multiple accept=".pdf,application/pdf" aria-label={t('插入其他 PDF', 'Insert another PDF')} disabled={!selectionReady}
              onChange={(event) => {
                const files = Array.from(event.target.files); event.target.value = '';
                if (files.length) setImporting({ files, slot: after ? after.index + 2 : pages.length + 1 });
              }} />
          </label>}
        </div>
      </section>
      <div className="page-organizer-grid" ref={grid}>
        {pages.slice(offset, offset + windowSize).map((item) => {
          const id = pageKey(item.ref);
          const checked = selectedKeys.has(id);
          const pageLabel = pageNumber(item.index + 1);
          const label = t('第 {page} 页', 'Page {page}', { page: pageLabel });
          const edge = drop?.id === id ? drop.after ? ' drop-after' : ' drop-before' : '';
          return <div key={id} ref={openingKey === id ? openingCard : undefined} className={'page-overview-card' + (checked ? ' picked' : '') + edge}
            onDragOver={(event) => {
              const next = dropState(event, item);
              if (next) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDrop(next); }
            }} onDragLeave={(event) => {
              if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDrop(null);
            }} onDrop={(event) => {
              const next = dropState(event, item);
              if (!next) return;
              event.preventDefault();
              const move = pageDrop(pages, drag.current, item.ref, next.after);
              drag.current = null;
              setDrop(null);
              if (move) void relocate(move);
            }}>
            <button type="button" className="page-overview-pick" ref={revealedKey === id ? revealedCard : undefined}
              aria-label={label} aria-pressed={checked} aria-current={currentKey === id ? 'page' : undefined}
              disabled={Boolean(busy)} draggable={selectionReady && !startDeletion}
              onClick={(event) => selectPage(item, event)} onDragStart={(event) => {
                const group = checked ? selectedKeys : new Set([id]);
                if (!checked) setSelection([item]);
                drag.current = group;
                event.dataTransfer.setData(dragFormat, id);
                event.dataTransfer.effectAllowed = 'move';
              }} onDragEnd={() => { drag.current = null; setDrop(null); }}>
              {(multiple || selected.length > 1 || checked) &&
                <span className="page-overview-check" aria-hidden="true">{checked && <Check size={13} />}</span>}
              <PageThumbnail doc={doc} page={item} revision={revision} preview={preview} width={150} />
              <span>{label}{item.label && item.label !== String(item.index + 1) && <small>{item.label}</small>}</span>
            </button>
            <Button className="page-overview-inspect" icon={Eye} disabled={Boolean(busy)} onClick={() => inspect(item)}
            aria-label={t('查看第 {page} 页', 'View page {page}', { page: pageLabel })}>{t('查看', 'View')}</Button>
          </div>;
        })}
      </div>
    </div>
    <div className="page-organizer-footer">
      {pages.length > windowSize && <Pagination offset={offset} total={pages.length} size={windowSize} onChange={changeWindow} countLabel={t('页', 'pages')} />}
      <div className="page-organizer-history">
        <IconButton icon={Undo2} label={t('撤销页面操作', 'Undo page operation')} disabled={Boolean(busy) || !undo} onClick={() => replay('undo')} />
        <IconButton icon={Redo2} label={t('重做页面操作', 'Redo page operation')} disabled={Boolean(busy) || !redo} onClick={() => replay('redo')} />
        <Button icon={Grid2X2} aria-label={t('返回编辑', 'Return to editing')} variant={emptySelection ? undefined : 'primary'} disabled={Boolean(busy)} onClick={close}>
          {t('完成', 'Done')}</Button>
      </div>
    </div>
  </Dialog>
  {moving && <Dialog title={t('移动所选页面', 'Move selected pages')} dismiss={closeMove} initialFocus={destination} className="page-operation-dialog"
    description={selected.length === 1 ? t('选择第 {page} 页移动后的新页码。', 'Choose the new page number for page {page}.', { page: selectedRange }) :
      t('输入所选页面中第一页的新页码。所选页面会保持原有顺序。', 'Enter the new position of the first selected page. The selected pages keep their order.')}>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (!canMoveOrDelete || !toMove) return;
      closeMove();
      void relocate(toMove);
    }}>
      <div className="page-organizer-range">
        <label htmlFor="page-organizer-destination">{t('移到第几页', 'Move to position')}</label>
        <input id="page-organizer-destination" ref={destination} inputMode="numeric" value={position}
          placeholder={'1–' + (pages.length - selected.length + 1)} onChange={(event) => setPosition(event.target.value)} />
      </div>
      <div className="dialog-actions">
        <Button onClick={closeMove}>{t('取消', 'Cancel')}</Button>
        <button type="submit" className="button primary" disabled={!canMoveOrDelete || !toMove}>{t('移动所选', 'Move selected')}</button>
      </div>
    </form>
  </Dialog>}
  {copying && <CopyPagePlacement pageCount={pages.length} defaultSlot={after.index + 2} selectedRange={selectedRange}
    busy={busy} close={closeCopy} apply={placeCopies} />}
  {confirm && <Dialog title={t('删除所选页面', 'Delete selected pages')} initialFocus={cancelDeletion} className="page-operation-dialog" dir={startDeletion ? direction : undefined}
    dismiss={closeDelete} description={<span ref={linkDialogDescription} id={deletionHint}>{selected.length === 1 ?
      t('删除第 {page} 页？可以撤销。', 'Delete page {page}? This can be undone.', { page: selectedRange }) :
      t('删除所选的 {count} 页？可以撤销。', 'Delete these {count} pages? This can be undone.', { count: pageNumber(selected.length) })}</span>}>
    {selected.length > 1 && <p className="muted">{alternating ?
      numbers[0] === 1 ? t('奇数页', 'Odd pages') : t('偶数页', 'Even pages') : t('所选页面', 'Selected pages')}{' '}
      <bdo dir="ltr">{selectionSummary}</bdo></p>}
    {compact && !alternating && <details><summary>{t('所选页面', 'Selected pages')}</summary><bdo dir="ltr">{selectedRange}</bdo></details>}
    <div className="dialog-actions">
      <Button ref={cancelDeletion} onClick={closeDelete}>{t('取消', 'Cancel')}</Button>
      <Button variant="danger" onClick={() => { setConfirm(false); void command('delete'); }}>{t('确认删除', 'Confirm deletion')}</Button>
    </div>
  </Dialog>}
  {reviewing && pageReview?.[reviewing] && <PageReviewEntry kind={reviewing} {...pageReview} doc={doc} pages={pages} revision={revision}
    preview={preview} selected={pendingRange ? [] : selected} close={closeReview} remove={removeReviewedPages} />}
  {importing && <PageImportDialog doc={doc} files={importing.files} initialSlot={importing.slot} destination={pages.length} targetName={targetName}
    targets={importing.targets} revision={revision} targetPreview={preview}
    busy={busy} allowReadingTags={allowReadingTags} close={closeImport} insert={insert} replace={replace} />}</>;
}
