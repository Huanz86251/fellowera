import { FailureMessage } from '../../shared/FailureMessage.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkPlus, ChevronLeft, Eye, MapPin, ScanSearch, Square } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, Loader, Pagination, number, useFocusRequest } from '../../shared/ui.jsx';
import { editBookmarks } from '../bookmarks.js';
import { pageSelection, pastePageRange } from '../delivery.js';
import { existingHeadingMatches, headingLevelLimit, headingPageLimit, headingPagePoint, headingTitleLimit } from '../heading-bookmarks.js';
import { scanHeadingPages } from '../heading-scan.js';
import { indexPageLabels } from '../page-label-navigation.js';
import { linkedBookmarkView, printedDestination } from '../printed-bookmarks.js';
import { preparePrintedBookmarks, readPrintedTargets, scanPrintedBookmarks } from '../printed-bookmark-source.js';
import { headingBookmarksTitle, printedBookmarksTitle } from '../tool-catalog.js';
import { usePdfExtractionSource } from '../usePdfExtractionSource.js';
import { usePdfRequest } from '../usePdfValue.js';
import { PagePlacementPreview } from './PagePlacementPreview.jsx';
import { PrintedBookmarkPreview, PrintedBookmarkRouting, printedBookmarkStatus } from './PrintedBookmarkReview.jsx';
import './heading-bookmarks.css';

const windowSize = 40;
const levels = Array.from({ length: headingLevelLimit }, (_, index) => index + 1);
const sourceText = {
  tag: ['文档结构', 'Document structure'],
  layout: ['页面标题', 'Page heading'],
};
const pageName = (page, t) => t('第 {page} 页', 'Page {page}', { page: number(page) });
const pageLabel = (page, label, t) => pageName(page, t) + (label && label !== String(page) ? ' · ' + label : '');
const levelName = (level, t) => t('第 {level} 级', 'Level {level}', { level });
const compareText = (value) => value.normalize('NFKC').toLocaleLowerCase();

function HeadingRows({ rows, pages, active, saved, toggle, inspect, offset, setOffset, busy }) {
  const { t } = useLanguage();
  return <>
    <ul className="heading-candidate-list" aria-label={t('建议书签', 'Suggested bookmarks')}>
      {rows.slice(offset, offset + windowSize).map((entry) => {
        const exists = saved(entry);
        return <li key={entry.id} data-bookmark-level={entry.level} className={entry.id === active ? 'current-heading' : ''}>
          <label>
            <input type="checkbox" checked={!exists && entry.checked} disabled={busy || exists || !entry.page}
              onChange={(event) => toggle([entry], event.target.checked)} />
            <span><strong dir="auto">{entry.title || t('未命名书签', 'Untitled bookmark')}</strong>
              <small>{entry.reference && <>{t('印刷页码', 'Print')} <bdi>{entry.reference}</bdi> · </>}
                {entry.page && <>{pageLabel(entry.page, pages[entry.page - 1]?.label, t)} · </>}{levelName(entry.level, t)} · {
                  exists ? t('已有书签', 'Already bookmarked') : entry.source === 'printed' ? printedBookmarkStatus(entry, t) : t(...sourceText[entry.source])
                }</small>
            </span>
          </label>
          <Button icon={Eye} aria-label={t('预览「{title}」', 'Preview “{title}”', { title: entry.title })}
            title={t('预览位置', 'Preview location')} disabled={busy} onClick={(event) => inspect(entry.id, event.currentTarget)} />
        </li>;
      })}
    </ul>
    {rows.length > windowSize && <Pagination offset={offset} total={rows.length} size={windowSize}
      onChange={setOffset} countLabel="headings" />}
  </>;
}

export function HeadingBookmarksDialog({ source, outline, retryOutline, revision, pages, currentPage, loadFile,
  render, renderReady, close, apply, searchable, printed, switchMode }) {
  const { t } = useLanguage();
  const from = printed ? 1 : Math.floor((currentPage - 1) / headingPageLimit) * headingPageLimit + 1;
  const end = Math.min(printed ? 16 : from + headingPageLimit - 1, pages.length);
  const initialRange = from === end ? String(from) : from + '–' + end;
  const [range, setRange] = useState(initialRange);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const [scanning, setScanning] = useState(null);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [drafts, setDrafts] = useState(() => new Map());
  const [omitted, setOmitted] = useState(() => new Set());
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('all');
  const [depth, setDepth] = useState(headingLevelLimit);
  const [offset, setOffset] = useState(0);
  const [active, setActive] = useState(null);
  const [view, setView] = useState('headings');
  const [positioning, setPositioning] = useState(false);
  const [routing, setRouting] = useState({ mode: 'label', offset: '0' });
  const task = useRef(null);
  const lastPreview = useRef(null);
  const [previewTitle, focusPreview] = useFocusRequest();
  const { opened, locked, sourceError, sourceProgress, lifetime } = usePdfExtractionSource({ source, loadFile, attempt });
  const outlineItems = useMemo(() => editBookmarks(outline.value?.items ?? [], pages), [outline.value, pages]);
  const labels = useMemo(() => printed ? indexPageLabels(pages.map(({ label }) => label)) : null, [pages, printed]);
  const offsetDraft = routing.offset.normalize('NFKC').trim().replace('−', '-');
  const validOffset = routing.mode !== 'offset' || /^[+-]?\d{1,6}$/u.test(offsetDraft) && Math.abs(Number(offsetDraft)) <= pages.length;
  const pageOffset = routing.mode === 'offset' && validOffset ? Number(offsetDraft) : null;
  const numbers = pageSelection(range, pages.length, headingPageLimit);
  const reviewed = useMemo(() => (result?.candidates ?? []).map((entry) => {
    const draft = { ...entry, ...drafts.get(entry.id) };
    if (!printed) return draft;
    const mapped = { ...draft, ...printedDestination(draft, pages.length, labels, pageOffset) };
    if (mapped.anchorPage !== mapped.page) Object.assign(mapped, { anchor: undefined, customPosition: false });
    if (mapped.mapping === 'link') mapped.destination = linkedBookmarkView(mapped, pages[mapped.page - 1]);
    return mapped;
  }), [result, drafts, printed, labels, pageOffset, pages]);
  const existing = useMemo(() => existingHeadingMatches(reviewed, pages, outlineItems), [reviewed, pages, outlineItems]);
  const rows = reviewed.map((entry) => ({ ...entry, checked: Boolean(entry.page) && !omitted.has(entry.id) }));
  const saved = ({ id }) => existing.has(id);
  const selected = rows.filter((entry) => entry.checked && !saved(entry));
  const missing = printed ? rows.filter((entry) => !entry.page).length : 0;
  const current = rows.find((entry) => entry.id === active) ?? rows[0];
  const target = current?.page && pages[current.page - 1];
  const nativeView = printed && target && current.destination;
  const readTarget = usePdfRequest(printed && target && opened && !nativeView ?
    [current.id, current.sourceTitle, current.sourcePage, current.page, revision, attempt].join(':') : null,
  source.signal, (signal) => readPrintedTargets(opened, current.page, [current], AbortSignal.any([signal, lifetime.current])));
  const location = printed ? readTarget.value?.get(current?.id) : current;
  const point = current?.customPosition && target && headingPagePoint(current, target, 'anchor');
  const nativePoint = nativeView?.kind === 'xyz' && Number.isFinite(nativeView.x) && Number.isFinite(nativeView.y) &&
    { x: nativeView.x, y: nativeView.y };
  const pin = point || nativePoint;
  const mark = target && (pin ? { ...pin, width: 0, height: 0 } :
    nativeView?.kind === 'fitR' ? nativeView : location?.box && headingPagePoint(location, target, 'box'));
  const terms = compareText(query).trim().split(/\s+/gu).filter(Boolean);
  const matchesKind = (entry) => kind === 'all' || (printed ? (kind === 'ready') === Boolean(entry.page) : entry.source === kind);
  const matched = rows.filter((entry) => entry.level <= depth && matchesKind(entry) && terms.every((term) =>
    compareText([entry.title, entry.reference, entry.page, pages[entry.page - 1]?.label].join(' ')).includes(term)));
  const busy = Boolean(scanning || applying);
  const canApply = validOffset && outline.value && !outline.pending && !outline.value.incomplete && selected.length > 0 &&
    selected.every(({ title }) => title.trim());

  useEffect(() => () => task.current?.abort(), []);
  useEffect(() => {
    if (opened && (printed || pages.length <= 40)) void scan(pageSelection(initialRange, pages.length, headingPageLimit));
  }, [opened]);

  async function scan(selection) {
    if (!opened || !selection || task.current) return;
    const controller = new AbortController();
    task.current = controller;
    const sourceSignal = lifetime.current;
    const signal = AbortSignal.any([controller.signal, sourceSignal]);
    setError('');
    setNotice('');
    const ordered = [...selection].sort((a, b) => a - b);
    setScanning({ current: ordered[0], done: 0, total: ordered.length });
    let done = 0;
    try {
      const scanSource = printed ? scanPrintedBookmarks : scanHeadingPages;
      const found = await scanSource(opened, ordered, signal,
        (page) => { if (!signal.aborted) setScanning({ current: page, done: done++, total: ordered.length }); });
      signal.throwIfAborted();
      setResult(found);
      setOmitted(new Set());
      setDrafts(new Map());
      setActive(found.candidates[0]?.id ?? null);
      setOffset(0);
      setView('headings');
      setPositioning(false);
    } catch (issue) {
      if (!sourceSignal.aborted) {
        if (signal.aborted) setNotice(t('查找已停止。', 'Search stopped.'));
        else setError(issue.message);
      }
    } finally {
      if (task.current === controller) {
        task.current = null;
        if (!sourceSignal.aborted) setScanning(null);
      }
    }
  }

  function toggle(entries, checked) {
    setOmitted((before) => {
      const next = new Set(before);
      for (const { id } of entries) {
        if (checked) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }

  function change(patch) {
    setDrafts((before) => new Map(before).set(current.id, { ...before.get(current.id), ...patch }));
  }

  function changePage(page) {
    change({ pickedPage: page, anchor: undefined, anchorPage: undefined, customPosition: false });
    setPositioning(false);
  }

  function inspect(id, control) {
    lastPreview.current = control;
    setActive(id);
    setView('preview');
    setPositioning(false);
    focusPreview();
  }

  function back() {
    setView('headings');
    setPositioning(false);
    requestAnimationFrame(() => lastPreview.current?.isConnected && lastPreview.current.focus({ preventScroll: true }));
  }

  async function commit() {
    if (busy || !canApply) return;
    setError('');
    setNotice('');
    setApplying(true);
    try {
      let entries = rows;
      if (printed) {
        const controller = new AbortController();
        task.current = controller;
        const signal = AbortSignal.any([controller.signal, lifetime.current]);
        let done = 0;
        entries = await preparePrintedBookmarks(opened, rows, pages, signal,
          (page, total) => setScanning({ preparing: true, current: page, done: done++, total }));
        signal.throwIfAborted();
        task.current = null;
        setScanning(null);
      }
      await apply(entries, setError);
    } catch (issue) {
      if (!source.signal.aborted) {
        if (task.current?.signal.aborted) setNotice(t('已停止准备书签。', 'Bookmark preparation stopped.'));
        else setError(issue.message);
      }
    } finally {
      task.current = null;
      if (!source.signal.aborted) {
        setApplying(false);
        setScanning(null);
      }
    }
  }

  const destinationPreview = target && <>
    <PagePlacementPreview page={target} ready={renderReady} render={render} signal={source.signal} revision={revision}
      mark={mark} alt={printed ? t('书签要跳转到的页面', 'Page the bookmark will open') : t('标题所在的页面', 'Page containing the heading')}
      label={t('在页面上选择跳转位置', 'Choose the bookmark position on the page')}
      choose={positioning && !busy ? ({ x, y }) => {
        change({ customPosition: true, anchorPage: current.page, anchor: { x: x / target.size.width, y: y / target.size.height } });
        setPositioning(false);
      } : undefined}>
      {(position) => pin ? <span style={{ left: position.left, top: position.top }} className="heading-position-pin"
        aria-label={point ? t('自选跳转位置', 'Custom bookmark position') : t('原链接跳转位置', 'Existing link position')}>
        <MapPin size={19} aria-hidden="true" /></span> : <span style={position} className="heading-preview-outline" aria-hidden="true" />}
    </PagePlacementPreview>
    {printed && !mark && <small className="muted">{readTarget.pending ? t('正在查找目标页上的标题…', 'Finding the title on the destination page…') :
      nativeView ? t('沿用原链接的页面视图。', 'Uses the existing link view.') : t('将打开整页，也可手动选定位置。', 'Opens the whole page. You can also choose a position.')}</small>}
    <div className="heading-position-actions">
      <Button icon={MapPin} disabled={busy || !renderReady || saved(current)} aria-pressed={positioning} onClick={() => setPositioning(!positioning)}>
        {positioning ? t('取消定位', 'Cancel positioning') : t('调整跳转点', 'Adjust destination')}</Button>
      {point && <Button disabled={busy} onClick={() => {
        const original = result.candidates.find(({ id }) => id === current.id);
        change({ customPosition: false, anchor: original.anchor });
        setPositioning(false);
      }}>{printed ? t('还原默认落点', 'Restore automatic position') : t('使用标题位置', 'Use heading position')}</Button>}
    </div>
  </>;

  return <Dialog title={t(...(printed ? printedBookmarksTitle : headingBookmarksTitle))}
    className={'heading-bookmarks-dialog' + (view === 'preview' ? ' showing-heading-preview' : '')}
    dismiss={applying ? () => {} : close}
    description={printed ? t('选择印有目录的页面。对照纸面条目和实际跳转页，再添加书签。',
      'Choose pages that contain a printed contents list. Review the printed entries and their destinations before adding bookmarks.') :
      t('从页面标题建议书签。请选择要保留的条目，可先预览位置、调整名称或层级。',
        'Find headings in this PDF. Review their locations, titles and levels before adding them as bookmarks.')}>
    <form className="heading-range-form" onSubmit={(event) => { event.preventDefault(); void scan(numbers); }}>
      <label className="field">{printed ? t('印有目录的页面', 'Pages containing the contents') : t('查找页码', 'Pages to search')}
        <input value={range} onPaste={pastePageRange}
          onChange={(event) => setRange(event.target.value)} disabled={busy}
          aria-invalid={!numbers} aria-describedby="heading-range-help" /></label>
      <Button icon={ScanSearch} type="submit" disabled={busy || !opened || !numbers}>{printed ? t('读取目录', 'Read contents') : t('查找标题', 'Find headings')}</Button>
      <small id="heading-range-help" className={!numbers ? 'error-text' : 'muted'}>
        {t('使用 PDF 实际页码，例如 1–8, 12。一次最多 200 页。', 'Use physical page numbers, for example 1–8, 12. Up to 200 pages per search.')}</small>
    </form>
    {!opened && !sourceError && !locked && <Loader {...sourceProgress}>{t('正在读取 PDF…', 'Reading the PDF…')}</Loader>}
    {locked && <p role="status">{t('此 PDF 限制读取文字。', 'This PDF restricts access to its text.')}</p>}
    {(sourceError || outline.error) && <div><p role="alert" className="error-text">{sourceError || outline.error}</p>
      <Button disabled={busy} onClick={() => {
        if (outline.error) retryOutline();
        if (sourceError) setAttempt(attempt + 1);
      }}>{t('重试读取 PDF', 'Retry reading PDF')}</Button></div>}
    {outline.value?.incomplete && <p role="status">{t('现有书签只能读取一部分。你可以核对标题，但无法在此副本中添加书签。',
      'Only part of the existing outline is readable. You can review headings here. Adding bookmarks is unavailable for this copy.')}</p>}
    {scanning && <div className="heading-progress">
      <Loader value={scanning.done} max={scanning.total} phase={Boolean(scanning.preparing)}
        progressLabel={printed ? t('目录读取进度', 'Contents review progress') : t('标题查找进度', 'Heading search progress')}>
        {scanning.preparing ? t('正在定位目标页 {page}', 'Locating the destination on page {page}', { page: number(scanning.current) }) :
        printed ? t('正在读取第 {page} 页', 'Reading contents on page {page}', { page: number(scanning.current) }) :
          t('正在查找第 {page} 页', 'Finding headings on page {page}', { page: number(scanning.current) })}</Loader>
    </div>}
    {!scanning && result && (result.failed > 0 || result.limited) && <p role="status" className="muted">{t(
      '部分页面或建议达到读取上限。请尝试较短的页码范围。', 'Some pages or suggestions could not be read completely. Try a shorter page range.')}</p>}
    {!scanning && result?.empty > 0 && <div className="heading-scan-note">
      <span>{t('{count} 页没有可选文字。', '{count} pages have no selectable text.', { count: result.empty })}</span>
      {searchable && <Button onClick={searchable}>{t('让 PDF 可搜索', 'Make PDF searchable')}</Button>}
    </div>}
    {!scanning && result && !rows.length && <div className="heading-scan-note" role="status">
      {printed ? t('这段页码没有找到带页码的目录条目。可选用另一个目录页范围。',
        'No entries with printed page numbers were found in this range. Choose other pages from the contents.') :
        t('这段页码没有找到标题。可改用纸面目录，或选择其他页码范围。',
          'No headings were found in this range. Try a printed contents page or search another page range.')}
      {switchMode && <Button onClick={switchMode}>{t(...(printed ? headingBookmarksTitle : printedBookmarksTitle))}</Button>}
    </div>}
    {printed && rows.length > 0 && <PrintedBookmarkRouting routing={routing} disabled={busy} valid={validOffset} missing={missing}
      update={(patch) => { setRouting((previous) => ({ ...previous, ...patch })); setOffset(0); setPositioning(false); }} />}
    {rows.length > 0 && <div className="heading-review" data-view={view}>
      <section className="heading-results" aria-label={printed ? t('目录条目', 'Contents entries') : t('标题列表', 'Heading list')}>
        <div className="heading-filters">
          <label className="field heading-search">{t('搜索标题或页码', 'Search titles or pages')}
            <input type="search" value={query} maxLength={120} disabled={busy} onChange={(event) => { setQuery(event.target.value); setOffset(0); }} /></label>
          <label className="field">{printed ? t('目标页状态', 'Destination status') : t('来源', 'Source')}
            <select value={kind} disabled={busy} onChange={(event) => { setKind(event.target.value); setOffset(0); }}>
              <option value="all">{printed ? t('全部条目', 'All entries') : t('全部来源', 'All sources')}</option>
              {printed ? <><option value="ready">{t('已定位', 'Target selected')}</option>
                <option value="review">{t('待选页', 'Needs a page')}</option></> :
                Object.entries(sourceText).map(([id, label]) => <option key={id} value={id}>{t(...label)}</option>)}
            </select></label>
          <label className="field">{t('显示层级', 'Show levels')}
            <select value={depth} disabled={busy} onChange={(event) => { setDepth(Number(event.target.value)); setOffset(0); }}>
              {levels.map((level) => <option key={level} value={level}>{level === headingLevelLimit ? t('全部层级', 'All levels') :
                level === 1 ? t('仅第 1 级', 'Level 1 only') : t('第 1–{level} 级', 'Levels 1–{level}', { level })}</option>)}
            </select></label>
        </div>
        <div className="heading-select-actions">
          <span role="status">{t('{count} 项匹配', '{count} matches', { count: matched.length })}</span>
          <Button disabled={busy || !matched.some((entry) => entry.page && !entry.checked && !saved(entry))}
            onClick={() => toggle(matched.filter((entry) => entry.page), true)}>{t('勾选匹配项', 'Select matches')}</Button>
          <Button disabled={busy || !matched.some((entry) => entry.checked && !saved(entry))}
            onClick={() => toggle(matched, false)}>{t('取消匹配项', 'Clear matches')}</Button>
        </div>
        {matched.length ? <HeadingRows {...{ busy, rows: matched, pages, active: current?.id, saved, toggle, inspect, offset, setOffset }} /> :
          <p className="muted">{printed ? t('没有匹配的目录条目。', 'No matching entries.') :
            t('没有匹配的标题。', 'No matching headings.')}</p>}
      </section>
      {current && <section className="heading-preview" aria-label={t('检查书签位置', 'Review bookmark location')}>
        <h3 tabIndex={-1} ref={previewTitle}>{target ? t('跳转位置', 'Destination') + ' · ' + pageLabel(current.page, target.label, t) :
          t('为此条目选择目标页', 'Choose a destination for this entry')}</h3>
        {printed ? <PrintedBookmarkPreview key={current.id} entry={current} sourcePage={pages[current.sourcePage - 1]}
          {...{ target, pages, labels, render, renderReady, revision, busy }} signal={source.signal} choosePage={changePage}
          resetPage={() => changePage(undefined)} onSwitch={() => setPositioning(false)}
          setOffset={(value) => { setRouting({ mode: 'offset', offset: String(value) }); setOffset(0); setPositioning(false); }}>
          {destinationPreview}
        </PrintedBookmarkPreview> : destinationPreview}
        <label className="field">{t('书签名称', 'Bookmark title')}
          <input value={current.title} maxLength={headingTitleLimit} disabled={busy} onChange={(event) => change({ title: event.target.value })} /></label>
        <label className="field">{t('书签层级', 'Bookmark level')}
          <select value={current.level} disabled={busy} onChange={(event) => { change({ level: Number(event.target.value) }); setOffset(0); }}>
            {levels.map((level) => <option key={level} value={level}>{levelName(level, t)}</option>)}
          </select></label>
      </section>}
    </div>}
    {notice && <p className="muted" role="status">{notice}</p>}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    <div className="dialog-actions heading-footer" data-view={view}>
      <Button onClick={close} disabled={applying}>{t('关闭', 'Close')}</Button>
      <Button className="heading-back" icon={ChevronLeft} disabled={applying} onClick={back}>
        {printed ? t('返回目录条目', 'Back to contents') : t('返回标题列表', 'Back to headings')}</Button>
      {scanning && <Button icon={Square} onClick={() => task.current?.abort()}>{scanning.preparing ?
        t('停止准备', 'Stop preparation') : t('停止查找', 'Stop search')}</Button>}
      {rows.length > 0 && <Button icon={BookmarkPlus} variant="primary" disabled={busy || !canApply} onClick={commit}>
        {t('添加 {count} 个书签', 'Add {count} bookmarks', { count: selected.length }, 'Add {count} bookmark')}</Button>}
    </div>
  </Dialog>;
}
