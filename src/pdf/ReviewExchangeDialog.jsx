import { previewPrefix } from '../shared/text-segments.js';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ClipboardPaste, FileUp, MessageSquare, RotateCcw } from 'lucide-react';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, number, Pagination, Segmented, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import { pdfBase } from './compression-archive.js';
import { readPortablePdfData } from './form-data-client.js';
import { importPdfReview } from './review-exchange-native.js';
import { planReviewImport, reviewExportThreads, sameReviewPlacement, selectedReviewImports } from './review-exchange.js';
import { createReviewXfdf, reviewSourceDiffers } from './review-xfdf.js';
import { pdfReviewExchangeTitle } from './tool-catalog.js';
import { reviewSearchText } from './review-search.js';
import { usePdfValue } from './usePdfValue.js';
import './review-exchange.css';

const statuses = {
  ready: ['可导入', 'Ready to import'], duplicate: ['已有相同批注', 'Already in this PDF'],
  conflict: ['同名批注内容不同', 'Same name, different comment'], repeated: ['文件内有同名批注', 'Repeated name in file'],
  unsupported: ['此批注类型无法导入', 'Unsupported comment type'], page: ['当前 PDF 没有此页', 'Page absent from this PDF'],
  outside: ['在可见页面外', 'Outside the visible page'], geometry: ['位置数据不完整', 'Invalid placement'],
  parent: ['找不到对应的原批注', 'Reply has no matching parent'], length: ['批注字段过长', 'Comment data is too long'],
};
const windowSize = 9;
const empty = [];
const createWorker = () => new Worker(new URL('./review-data.worker.js', import.meta.url), { type: 'module' });
const pageLabel = (t, index) => index == null ? t('未知页码', 'Unknown page') : t('第 {page} 页', 'Page {page}', { page: number(index + 1) });

function ReviewPlacement({ doc, page, box, revision, preview, render, signal }) {
  const { t } = useLanguage();
  const [attempt, retry] = useState(0);
  const value = usePdfValue(page && preview.ready ? [doc.id, page.index, revision, attempt].join(':') : null, () => {
    const controller = new AbortController();
    const request = AbortSignal.any([signal, controller.signal]);
    return Object.assign(render(page, request),
      { abort: () => controller.abort() });
  });
  const image = value.value;
  const url = useBlobUrl(image?.blob);
  const outline = box && image?.transform.pageToPixels(box);
  const css = outline && { left: 100 * outline.x / image.width + '%', top: 100 * outline.y / image.height + '%',
    width: 100 * outline.width / image.width + '%', height: 100 * outline.height / image.height + '%' };
  return <figure className="exchange-placement" aria-label={t('批注位置预览', 'Comment placement preview')}>
    <figcaption>{page ? pageLabel(t, page.index) : t('页面预览', 'Page preview')}</figcaption>
    {!page ? <p className="muted">{t('选择一条批注查看位置。', 'Choose a comment to see its placement.')}</p> :
      url ? <div className="exchange-paper"><img src={url} alt={pageLabel(t, page.index)} />
        {css && <span role="img" aria-label={t('批注位置', 'Comment location')} style={css} />}</div> :
        value.error || preview.error ? <div className="exchange-preview-error"><p role="status">
          {t('无法绘制当前页。', 'This page could not be rendered.')}</p>
          {value.error && <Button icon={RotateCcw} onClick={() => retry(attempt + 1)}>{t('重试预览', 'Retry preview')}</Button>}</div> :
          <Loader>{t('正在绘制页面…', 'Rendering the page…')}</Loader>}
  </figure>;
}

function ExchangeRow({ item, type, importing, active, checked, enabled, pick, toggle }) {
  const { t } = useLanguage();
  const text = item.text?.trim() || type;
  const caption = text.length > 135 ? previewPrefix(text, 135) + '…' : text;
  return <li className="exchange-row" data-active={active}>
    <input type="checkbox" checked={checked} disabled={!enabled} onChange={toggle}
      aria-label={t('选择 {caption}', 'Select {caption}', { caption })} />
    <button type="button" className="exchange-row-content" aria-pressed={active} onClick={pick}>
      <span className="exchange-row-top"><strong dir="auto">{caption}</strong><small>{pageLabel(t, item.page)}</small></span>
      <span className="exchange-row-info">
        {item.author && <bdi>{item.author}</bdi>}<span>{item.reply ? t('回复', 'Reply') : type}</span>
        {importing && <span className={'exchange-state ' + item.status}>{t(...statuses[item.status])}</span>}
        {!importing && item.size > 1 && <span>{t('{count} 条批注', '{count} discussion items', { count: item.size })}</span>}
      </span>
    </button>
  </li>;
}

export function ReviewExchangeDialog({ doc, pages, sourcePages, revision, preview, render, reviewLabel, signal, filename, documentId, revisionId, canImport,
  canExport, apply, close, report }) {
  const { t, locale } = useLanguage();
  const [mode, setMode] = useState(canImport ? 'import' : 'export');
  const [incoming, setIncoming] = useState(null);
  const [pending, setPending] = useState('');
  const [stopped, setStopped] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [offset, setOffset] = useState(0);
  const [viewed, setViewed] = useState(null);
  const [omitImport, setOmitImport] = useState(() => new Set());
  const [omitExport, setOmitExport] = useState(() => new Set());
  const [confirmedPlacement, setConfirmedPlacement] = useState(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [paste, setPaste] = useState('');
  const [scanAttempt, retryScan] = useState(0);
  const [reviewHeading, focusReview] = useFocusRequest();
  const [pasteField, focusPaste] = useFocusRequest();
  const request = useRef(null);
  const chooser = useRef(null);
  useEffect(() => () => request.current?.abort(), []);
  const importing = mode === 'import';
  const snapshot = usePdfValue([doc.id, revision, scanAttempt].join(':'), () => doc.annotations.list());
  const annotations = snapshot.value?.annotations ?? empty;
  const imports = useMemo(() => incoming ? planReviewImport(incoming.rows, pages, annotations) : empty, [incoming, pages, annotations]);
  const exportSnapshot = useMemo(() => canExport && !importing ? reviewExportThreads(annotations, pages) : null,
    [canExport, importing, pages, annotations]);
  const exports = exportSnapshot?.threads ?? empty;
  const entries = importing ? imports : exports;
  const chosen = importing ? selectedReviewImports(imports, omitImport) : exports.filter((row) => !omitExport.has(row.key));
  const selected = new Set(chosen.map((row) => row.key));
  const available = imports.filter(({ status }) => status === 'ready').length;
  const duplicate = imports.filter(({ status }) => status === 'duplicate').length;
  const issues = imports.length - available - duplicate;
  const count = importing ? chosen.length : chosen.reduce((sum, row) => sum + row.size, 0);
  const sourceDiffers = reviewSourceDiffers(incoming, documentId, revisionId);
  const placementChanged = chosen.some(({ page }) => !sameReviewPlacement(sourcePages?.[page], pages[page]));
  const needsConfirmation = sourceDiffers || incoming?.placementNeedsReview || placementChanged;
  const placementScope = doc.id + ':' + revision;
  const confirmed = confirmedPlacement === placementScope;
  const queryKey = reviewSearchText(query, locale);
  const matches = (value) => reviewSearchText(value, locale).includes(queryKey);
  const rows = entries.filter((item) => (!queryKey ||
    [item.text, item.author, item.name, item.replyName, pageLabel(t, item.page)].some(matches) ||
    item.rows?.some((row) => [row.contents, row.title, row.subject].some(matches))) && (!importing || filter === 'all' ||
    (filter === 'ready' ? item.status === 'ready' : item.status !== 'ready')));
  const start = Math.min(offset, Math.max(0, Math.floor((rows.length - 1) / windowSize) * windowSize));
  const active = rows.find(({ key }) => key === viewed) ?? rows.find(({ box }) => box) ?? rows[0];
  const locked = pending === 'apply';
  const busy = Boolean(pending || snapshot.pending || snapshot.error);

  function resetView() {
    setQuery('');
    setFilter('all');
    setOffset(0);
    setViewed(null);
  }

  function switchMode(next) {
    setMode(next);
    resetView();
    setError('');
  }

  function inspect(input, name) {
    if (locked || !canImport) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const reading = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(20_000)]);
    setPending('read');
    setStopped(false);
    setError('');
    readPortablePdfData(createWorker, input, reading).then((result) => {
      if (request.current !== controller || reading.aborted) return;
      setIncoming({ ...result, name });
      setOmitImport(new Set());
      setConfirmedPlacement(null);
      setPasteOpen(false);
      setPaste('');
      resetView();
      focusReview();
    }, (issue) => {
      if (request.current === controller && !controller.signal.aborted && !signal.aborted) {
        setError(reading.aborted ? t('读取超时，可以重新选择文件。', 'Reading took too long. Choose the file again.') : issue.message);
      }
    }).finally(() => {
      if (request.current === controller && !signal.aborted) {
        request.current = null;
        setPending('');
      }
    });
  }

  function stop() {
    request.current?.abort();
    request.current = null;
    setPending('');
    setStopped(true);
  }

  function selectRows(list, include) {
    if (importing) setConfirmedPlacement(null);
    const change = importing ? setOmitImport : setOmitExport;
    const index = new Map(imports.map((item) => [item.key, item]));
    change((current) => {
      const next = new Set(current);
      for (const item of list) {
        if (importing && item.status !== 'ready') continue;
        if (!include) next.add(item.key);
        else {
          let ancestor = item;
          while (ancestor) {
            next.delete(ancestor.key);
            ancestor = index.get(ancestor.parent?.key);
          }
        }
      }
      return next;
    });
  }

  async function addSelected() {
    if (busy || !canImport || !chosen.length || needsConfirmation && !confirmed) return;
    setPending('apply');
    setError('');
    const result = await apply((verify) => importPdfReview(doc, incoming.rows, selected, signal, { verify, reviewedPages: pages }), setError);
    if (!signal.aborted && !result) setPending('');
  }

  function saveSelected() {
    if (busy || !canExport || !chosen.length) return;
    setError('');
    try {
      const blob = createReviewXfdf({ filename, documentId, revisionId, placementNeedsReview: placementChanged,
        rows: chosen.flatMap((item) => item.rows) });
      downloadBlob(blob, pdfBase(filename) + ' - comments.xfdf');
      report(t('已下载批注文件。', 'Downloaded the comments file.'));
    } catch (issue) { setError(issue.message); }
  }

  return <Dialog title={t(...pdfReviewExchangeTitle)} wide className="review-exchange" dismiss={() => { if (!locked) close(); }}
    onPaste={(event) => {
      if (!importing || locked || event.target.closest('input,textarea')) return;
      const text = event.clipboardData?.getData('text/plain');
      if (text?.trimStart().startsWith('<')) {
        event.preventDefault();
        inspect({ text }, t('剪贴板', 'Clipboard'));
      }
    }}>
    {canImport && canExport && <Segmented label={t('批注操作', 'Comment action')} value={mode} onChange={switchMode}
      items={[{ id: 'import', label: t('导入', 'Import'), disabled: Boolean(pending) },
        { id: 'export', label: t('导出', 'Export'), disabled: Boolean(pending) }]} />}
    {importing && <div className="exchange-intake" onDragOver={(event) => {
      if (!locked && event.dataTransfer.types.includes('Files')) event.preventDefault();
    }} onDrop={(event) => {
      event.preventDefault();
      const file = event.dataTransfer.files[0];
      if (file) inspect({ file }, file.name);
    }}>
      {!incoming && <p>{t('选择或拖入 XFDF 批注文件。应用前可以查看批注落在哪一页。',
        'Choose or drop an XFDF comment file. Check where each comment will appear before applying.')}</p>}
      <input hidden ref={chooser} type="file" accept=".xfdf,application/vnd.adobe.xfdf,text/xml,application/xml"
        onChange={(event) => { const file = event.currentTarget.files[0]; event.currentTarget.value = ''; if (file) inspect({ file }, file.name); }} />
      <div><Button icon={FileUp} disabled={Boolean(pending)} onClick={() => chooser.current.click()}>{t('选择 XFDF 文件', 'Choose XFDF file')}</Button>
        <Button icon={ClipboardPaste} disabled={Boolean(pending)} aria-expanded={pasteOpen} onClick={() => { setPasteOpen(!pasteOpen); if (!pasteOpen) focusPaste(); }}>
          {t('粘贴 XFDF', 'Paste XFDF')}</Button>
      </div>
      {pasteOpen && <form onSubmit={(event) => { event.preventDefault(); inspect({ text: paste }, t('剪贴板', 'Clipboard')); }}>
        <label className="field">{t('XFDF 内容', 'XFDF text')}<textarea rows={4} ref={pasteField} value={paste}
          onChange={(event) => setPaste(event.target.value)} /></label>
        <Button type="submit" disabled={Boolean(pending) || !paste.trim()}>{t('检查批注', 'Review comments file')}</Button>
      </form>}
    </div>}
    {pending === 'read' && <div className="exchange-progress"><Loader>{t('正在读取批注文件…', 'Reading the comments file…')}</Loader>
      <Button onClick={stop}>{t('停止读取', 'Stop reading')}</Button></div>}
    {stopped && importing && <p role="status">{t('已停止读取批注文件。', 'Stopped reading the comments file.')}</p>}
    {snapshot.pending && <Loader>{t('正在读取 PDF 批注…', 'Reading PDF comments…')}</Loader>}
    {snapshot.error && <div className="exchange-progress"><p className="error-text" role="alert"><FailureMessage failure={snapshot.error} /></p>
      <Button onClick={() => retryScan(scanAttempt + 1)}>{t('重试读取 PDF 批注', 'Retry reading PDF comments')}</Button></div>}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    {Boolean(exportSnapshot?.excluded) && <p className="muted" role="status">
      {t('{count} 条讨论包含无法导出的项目。', '{count} discussions contain items that cannot be exported.', { count: exportSnapshot.excluded })}</p>}
    {importing && incoming && <div className="exchange-source">
      <h3 tabIndex={-1} ref={reviewHeading}><bdi>{incoming.name}</bdi></h3>
      <p className="muted">{incoming.file ? t('来源 PDF · ', 'Source PDF · ') + incoming.file :
        t('文件未标明来源 PDF，请核对页面位置。', 'The file has no source PDF name. Check the page placements.')}</p>
      {needsConfirmation && <label className="exchange-mismatch"><input type="checkbox" checked={confirmed} disabled={locked}
        onChange={(event) => setConfirmedPlacement(event.target.checked ? placementScope : null)} />
        {sourceDiffers ? t('批注文件的 PDF 标识与当前文档不同。我已核对位置，仍要应用。',
          'The PDF identifiers differ. I checked the placements and want to apply anyway.') :
          t('页面位置可能已变化。我已核对位置，仍要应用。',
            'Page placement may have changed. I checked the placements and want to apply anyway.')}</label>}
      <p role="status">{t('{ready} 条可导入 · {duplicate} 条重复 · {count} 条需留意',
        '{ready} ready · {duplicate} already present · {count} to review',
        { ready: number(available), duplicate: number(duplicate), count: issues })}</p>
    </div>}
    {entries.length ? <div className="exchange-grid" aria-busy={busy}>
      <section aria-label={t('批注选择', 'Comment selection')}>
        <div className="exchange-filter">
          <label className="field">{t('搜索批注', 'Search comments')}<input type="search" value={query} maxLength={160} disabled={locked}
            onChange={(event) => { setQuery(event.target.value); setOffset(0); }} /></label>
          {importing && <label className="field">{t('状态', 'Status')}<select value={filter} disabled={locked}
            onChange={(event) => { setFilter(event.target.value); setOffset(0); }}>
            <option value="all">{t('全部', 'All comments')}</option><option value="ready">{t('可导入', 'Ready')}</option>
            <option value="issues">{t('未纳入', 'Excluded')}</option></select></label>}
        </div>
        <div className="exchange-selection-actions">
          <Button disabled={locked || !rows.length} onClick={() => selectRows(rows, true)}>{t('选中筛选结果', 'Select results')}</Button>
          <Button disabled={locked || !rows.length} onClick={() => selectRows(rows, false)}>{t('取消筛选结果', 'Deselect results')}</Button>
        </div>
        <ul className="exchange-list">{rows.slice(start, start + windowSize).map((item) =>
          <ExchangeRow key={item.key} item={item} type={reviewLabel(item.kind, t)} importing={importing} active={item.key === active?.key} checked={selected.has(item.key)}
            enabled={!locked && (!importing || item.status === 'ready')} pick={() => setViewed(item.key)}
            toggle={() => selectRows([item], !selected.has(item.key))} />)}</ul>
        {!rows.length && <p className="muted">{t('没有匹配的批注。', 'No comments match.')}</p>}
        {rows.length > windowSize && <Pagination offset={start} total={rows.length} size={windowSize} onChange={setOffset} countLabel="comments" />}
      </section>
      <div className="exchange-reviewed">
        <ReviewPlacement doc={doc} page={pages[active?.page]} box={active?.box} revision={revision} preview={preview} render={render} signal={signal} />
        {active?.parent?.text && <p className="muted exchange-message" dir="auto">{t('回复 · ', 'Reply to · ')}{active.parent.text}</p>}
        {active?.text && <p className="exchange-message" dir="auto">{active.text}</p>}
      </div>
    </div> : !importing && !busy && <p>{t('没有可导出的批注。', 'There are no supported comments to export.')}</p>}
    <footer className="exchange-actions">
      <span aria-live="polite">{t('已选择 {count} 条', '{count} selected', { count })}</span>
      {importing ? <Button variant="primary" icon={MessageSquare} disabled={busy || !count || needsConfirmation && !confirmed}
        onClick={addSelected}>{locked ? t('正在应用…', 'Applying…') : t('应用选中的批注', 'Apply selected comments')}</Button> :
        <Button variant="primary" icon={ArrowDownToLine} disabled={busy || !count} onClick={saveSelected}>{t('下载 XFDF', 'Download XFDF')}</Button>}
    </footer>
  </Dialog>;
}
