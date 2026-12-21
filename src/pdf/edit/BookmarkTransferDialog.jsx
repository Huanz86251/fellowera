import { FailureMessage } from '../../shared/FailureMessage.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkPlus, ChevronLeft, FileDown, FileUp, ScanSearch, Square } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, Loader, Segmented, number, useFocusRequest } from '../../shared/ui.jsx';
import { saveCopy } from '../../shared/io.js';
import { BookmarkList } from '../BookmarkList.jsx';
import { bookmarkTree, bookmarkSubtree, sourceBookmarks } from '../bookmarks.js';
import { bookmarkTransferLimit, createBookmarkArchive } from '../bookmark-archive.js';
import { matchBookmarkTransfer, retainBookmarkBranches } from '../bookmark-transfer.js';
import { bookmarkTargetPageLimit, scanBookmarkPages } from '../bookmark-page-evidence.js';
import { readTransferSource } from '../bookmark-transfer-source.js';
import { pageSelection, pastePageRange } from '../delivery.js';
import { indexPageLabels } from '../page-label-navigation.js';
import { bookmarkTransferTitle } from '../tool-catalog.js';
import { usePdfExtractionSource } from '../usePdfExtractionSource.js';
import { BookmarkTransferPreview, transferPageName, transferStatus } from './BookmarkTransferPreview.jsx';
import './bookmark-transfer.css';

const empty = [];
const canSelect = (row) => row.status !== 'unsupported' && Boolean(row.pageNumber || row.href || row.status === 'section');

function BranchSelection({ items, selected, change, locked, renderDetail, active, inspect }) {
  const { t } = useLanguage();
  const tree = useMemo(() => bookmarkTree(items), [items]);
  const counts = useMemo(() => {
    const values = new Map();
    for (let index = items.length - 1; index >= 0; index--) {
      const node = items[index];
      const state = values.get(node.id) ?? { checked: 0, eligible: 0 };
      state.eligible += Number(canSelect(node));
      state.checked += Number(selected.has(node.id));
      values.set(node.id, state);
      if (node.parentId === null) continue;
      const parent = values.get(node.parentId) ?? { checked: 0, eligible: 0 };
      parent.checked += state.checked;
      parent.eligible += state.eligible;
      values.set(node.parentId, parent);
    }
    return values;
  }, [items, selected]);
  const leading = (node) => {
    const { checked, eligible } = counts.get(node.id);
    const title = node.title || t('未命名书签', 'Untitled bookmark');
    const label = t('选择书签分支 {title}', 'Select bookmark branch {title}', { title });
    return <label className="bookmark-transfer-choice" title={label}>
      <input type="checkbox" checked={eligible > 0 && eligible === checked}
        ref={(input) => { if (input) input.indeterminate = checked > 0 && checked < eligible; }}
        disabled={locked || !eligible} aria-label={label}
        onChange={(event) => change([...bookmarkSubtree(tree, node.id)].filter((key) => canSelect(tree.nodes.get(key))), event.target.checked)} />
    </label>;
  };
  return <BookmarkList tree={tree} selected={active} open={inspect ?? (() => {})} canOpen={() => Boolean(inspect)}
    leading={leading} detail={renderDetail} inspectLinks />;
}

export function BookmarkTransferDialog({
  source, pages, outline, retryOutline, loadFile, render, renderReady, revision, close, apply, report,
}) {
  const { t } = useLanguage();
  const initialRange = pages.length <= bookmarkTargetPageLimit ? '1–' + pages.length : '1–' + bookmarkTargetPageLimit;
  const [mode, setMode] = useState('import');
  const [range, setRange] = useState(initialRange);
  const [sourceAttempt, retrySource] = useState(0);
  const [result, setResult] = useState(null);
  const [active, setActive] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const [edits, setEdits] = useState(() => new Map());
  const [choices, setChoices] = useState(() => new Map());
  const [exportChoices, setExportChoices] = useState(() => new Map());
  const [replace, setReplace] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [progress, setProgress] = useState('');
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const fileInput = useRef(null);
  const job = useRef(null);
  const donor = useRef(null);
  const lastPreview = useRef(null);
  const [previewHeading, focusPreview] = useFocusRequest();
  const { opened, locked, sourceError, sourceProgress, lifetime } = usePdfExtractionSource({ source, loadFile, attempt: sourceAttempt });
  const labels = useMemo(() => indexPageLabels(pages.map(({ label }) => label)), [pages]);
  const existing = useMemo(() => sourceBookmarks(outline.value?.items ?? [], pages, { describeUnsupported: true })
    .map((entry) => ({ ...entry, status: entry.unsupported ? 'unsupported' : entry.href ? 'external' :
      entry.pageNumber ? 'layout' : 'section' })), [outline.value, pages]);
  const ready = Boolean(opened && outline.value && !outline.value.incomplete && !outline.pending);
  const busy = Boolean(progress || applying);
  const numbers = pageSelection(range, pages.length, bookmarkTargetPageLimit);
  const baseRows = useMemo(() => result ? matchBookmarkTransfer(result.archive, result.scan, pages) : empty, [result, pages]);
  const rows = useMemo(() => baseRows.map((row) => {
    const override = edits.get(row.id);
    const originalZoom = result.originals.get(row.id)?.destination?.zoom;
    return override ? { ...row, originalZoom, ...override, status: 'manual' } : { ...row, originalZoom };
  }), [baseRows, edits, result]);
  const current = useMemo(() => new Map(rows.map((row) => [row.id, row])).get(active) ?? rows[0], [rows, active]);
  const selected = useMemo(() => new Set(rows.filter((row) =>
    canSelect(row) && (choices.get(row.id) ?? Boolean(row.pageNumber))).map(({ id }) => id)), [rows, choices]);
  const exportSelected = useMemo(() => new Set(existing.filter((row) =>
    canSelect(row) && (exportChoices.get(row.id) ?? true)).map(({ id }) => id)), [existing, exportChoices]);
  const unresolved = rows.filter(({ status, pageNumber, sourcePage }) => sourcePage && !pageNumber && status !== 'unsupported').length;

  useEffect(() => () => {
    job.current?.abort();
    donor.current?.reader?.close();
    donor.current?.controller.abort();
  }, []);

  async function run(task, message) {
    if (job.current || applying || !opened) return;
    const controller = new AbortController();
    job.current = controller;
    setError(''); setNotice('');
    setProgress(message);
    const signal = AbortSignal.any([controller.signal, lifetime.current]);
    try { await task(signal); }
    catch (issue) {
      if (!source.signal.aborted) {
        if (controller.signal.aborted) setNotice(t('操作已停止。', 'Stopped.'));
        else if (!signal.aborted) setError(issue.message);
      }
    } finally {
      if (job.current === controller) job.current = null;
      if (!source.signal.aborted) setProgress('');
    }
  }

  const analyze = (archive, signal) => scanBookmarkPages(opened, numbers, archive.items.filter(({ pageNumber }) => pageNumber),
    signal, (position) => setProgress(t('正在核对目标第 {page} 页', 'Checking target page {page}', { page: number(position) })), {
      allPages: pages.length, labels: pages.map(({ label }) => label),
    });

  function load(file) {
    if (!file || !numbers) return;
    void run(async (signal) => {
      const controller = new AbortController();
      let archive;
      try {
        archive = await readTransferSource(file, AbortSignal.any([signal, controller.signal]), (position) =>
          setProgress(t('正在读取原第 {page} 页', 'Reading original page {page}', { page: number(position) })));
        const scan = archive.items.length ? await analyze(archive, signal) : { pages: [], limited: 0, complete: true };
        signal.throwIfAborted();
        donor.current?.reader?.close();
        donor.current?.controller.abort();
        donor.current = { reader: archive.reader, controller };
        setResult({ name: file.name, archive, scan, originals: new Map(archive.items.map((item) => [item.id, item])) });
        setEdits(new Map()); setChoices(new Map()); setConfirmReplace(false);
        setActive(null); setPreviewing(false);
      } catch (issue) {
        controller.abort();
        archive?.reader?.close();
        throw issue;
      }
    }, t('正在读取书签…', 'Reading bookmarks…'));
  }

  function rescan() {
    if (!result || !numbers) return;
    void run(async (signal) => {
      const scan = await analyze(result.archive, signal);
      signal.throwIfAborted();
      setResult({ ...result, scan });
    }, t('正在核对目标页…', 'Checking destination pages…'));
  }

  function exportBookmarks() {
    const exported = retainBookmarkBranches(existing, exportSelected);
    if (!ready || !exported.length || exported.length > bookmarkTransferLimit) return;
    void run(async (signal) => {
      const targets = [...new Set(exported.flatMap(({ pageNumber }) => pageNumber ? [pageNumber] : []))].sort((a, b) => a - b);
      const { pages: scanned } = await scanBookmarkPages(opened, targets.slice(0, bookmarkTargetPageLimit), [], signal,
        (position) => setProgress(t('正在读取第 {page} 页', 'Reading page {page}', { page: number(position) })), {
          labels: pages.map(({ label }) => label),
        });
      const seen = new Map(scanned.map((page) => [page.number, page]));
      const evidence = targets.map((position) => seen.get(position) ?? { number: position, label: pages[position - 1].label });
      const json = JSON.stringify(createBookmarkArchive(exported, evidence), null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      await saveCopy((source.file.name || 'document.pdf').replace(/\.pdf$/iu, '') + '-bookmarks.json', blob.size, () => blob, signal);
      setNotice(t('已下载书签 JSON。', 'Bookmark JSON downloaded.'));
    }, t('正在准备书签 JSON…', 'Preparing bookmark JSON…'));
  }

  function updateChoices(setter, ids, value) {
    setter((previous) => {
      const next = new Map(previous);
      for (const id of ids) next.set(id, value);
      return next;
    });
  }

  function inspect(row, button) {
    if (applying) return;
    lastPreview.current = button;
    setActive(row.id);
    setPreviewing(true);
    focusPreview();
  }

  function back() {
    setPreviewing(false);
    requestAnimationFrame(() => lastPreview.current?.isConnected && lastPreview.current.focus({ preventScroll: true }));
  }

  const canApply = ready && !busy && selected.size > 0 && (!replace || confirmReplace);
  async function commit() {
    if (!canApply) return;
    setError(''); setNotice(''); setApplying(true);
    try { await apply(retainBookmarkBranches(rows, selected), replace, setError); }
    catch (issue) { if (!source.signal.aborted) setError(issue.message); }
    finally { if (!source.signal.aborted) setApplying(false); }
  }

  const detail = (row) => <small>
    {row.pageNumber && <bdi>{transferPageName(row.pageNumber, pages[row.pageNumber - 1]?.label, t)} · </bdi>}
    {row.status === 'title' && !row.pageNumber ? t('标题对应，请确认', 'Heading matches · review') : t(...transferStatus[row.status])}
  </small>;
  const exportDetail = (row) => <small>{row.pageNumber ? transferPageName(row.pageNumber, pages[row.pageNumber - 1]?.label, t) :
    t(...transferStatus[row.status])}</small>;
  const chooseCurrent = (position, destination) => {
    setEdits((previous) => new Map(previous).set(current.id, { pageNumber: position, destination }));
    updateChoices(setChoices, [current.id], true);
  };
  const resetCurrent = () => setEdits((previous) => {
    const next = new Map(previous);
    next.delete(current.id);
    return next;
  });

  return <Dialog title={t(...bookmarkTransferTitle)} className={'bookmark-transfer-dialog' + (previewing ? ' reviewing-destination' : '')}
    dismiss={applying ? () => {} : close}
    description={t('核对书签在新版 PDF 中的落点，或保存可复用的书签文件。', 'Review where bookmarks land in a revised PDF or save a reusable bookmark file.')}>
    <div className="bookmark-transfer-intake">
      <Segmented label={t('选择书签操作', 'Bookmark transfer mode')} value={mode} onChange={(value) => {
        setMode(value); setPreviewing(false); setError(''); setNotice('');
      }} items={[
        { id: 'import', label: t('导入书签', 'Import bookmarks'), disabled: busy },
        { id: 'export', label: t('导出书签', 'Export bookmarks'), disabled: busy },
      ]} />
      {mode === 'import' && <>
        <div className="bookmark-transfer-actions">
          <Button icon={FileUp} variant={result ? '' : 'primary'} disabled={!ready || busy || !numbers} onClick={() => fileInput.current?.click()}>
            {result ? t('更换来源文件', 'Change source file') : t('选择原 PDF 或书签 JSON', 'Choose original PDF or bookmark JSON')}</Button>
          <input type="file" ref={fileInput} accept=".pdf,.json,application/pdf,application/json" hidden disabled={!ready || busy || !numbers}
            aria-label={t('书签来源文件', 'Bookmark source file')} onChange={(event) => {
              const file = event.target.files[0];
              event.target.value = '';
              load(file);
            }} />
          {result && <bdi className="bookmark-transfer-filename">{result.name}</bdi>}
        </div>
        <details open={pages.length > bookmarkTargetPageLimit ? true : undefined}>
          <summary>{t('调整要核对的目标页范围', 'Set the target page range')}</summary>
          <form className="bookmark-transfer-range" onSubmit={(event) => { event.preventDefault(); rescan(); }}>
            <label className="field">{t('目标 PDF 实际页序', 'Target PDF physical pages')}
              <input value={range} onPaste={pastePageRange} disabled={busy} aria-invalid={!numbers}
                onChange={(event) => setRange(event.target.value)} /></label>
            <Button icon={ScanSearch} type="submit" disabled={!result || !ready || !numbers || busy}>{t('重新核对', 'Check again')}</Button>
          </form>
          <small className="muted">{t('每次最多核对 500 页，仅根据部分页面找到的目标需确认。',
            'Check up to 500 pages at a time. Confirm suggestions from a partial scan.')}</small>
        </details>
      </>}
    </div>

    {!opened && !locked && !sourceError && <Loader {...sourceProgress}>{t('正在读取目标 PDF…', 'Reading the target PDF…')}</Loader>}
    {locked && <p role="status">{t('目标 PDF 限制读取文字。', 'The target PDF restricts text extraction.')}</p>}
    {outline.value?.incomplete && <p role="status">{t('现有书签只读出了一部分。', 'Only part of the current outline could be read.')}</p>}
    {(sourceError || outline.error) && <div><p role="alert" className="error-text">{sourceError || outline.error}</p>
      <Button onClick={() => sourceError ? retrySource(sourceAttempt + 1) : retryOutline()}>{t('重试读取', 'Retry reading')}</Button></div>}
    {progress && <Loader>{progress}</Loader>}
    {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
    {notice && <p role="status">{notice}</p>}
    {mode === 'export' && existing.length > 0 && <div className="bookmark-transfer-list">
      <p className="muted">{t('选择要保存的章节。JSON 包含书签和页面匹配摘要。', 'Choose the sections to save. The JSON contains bookmarks and page matching fingerprints.')}</p>
      <BranchSelection items={existing} selected={exportSelected} change={(ids, value) => updateChoices(setExportChoices, ids, value)}
        locked={!ready || busy} renderDetail={exportDetail} />
    </div>}
    {mode === 'export' && ready && !existing.length && <p>{t('这份 PDF 还没有书签。', 'This PDF has no bookmarks to save.')}</p>}
    {mode === 'export' && exportSelected.size > bookmarkTransferLimit && <p role="status">
      {t('一次最多导出 5,000 项，请取消部分章节。', 'Choose up to 5,000 bookmarks per export.')}</p>}
    {mode === 'import' && result && !rows.length && <p role="status">{t('来源文件没有内置书签。', 'The source file has no bookmarks.')}</p>}
    {mode === 'import' && rows.length > 0 && <>
      <div className="bookmark-transfer-summary" role="status">
        <strong>{t('{count} 项已选', '{count} selected', { count: selected.size })}</strong>
        <span>{t('{count} 项待定位', '{count} need a destination', { count: unresolved })}</span>
        {!result.scan.complete && <small>{t('部分扫描结果。请逐项确认建议。', 'Partial scan. Confirm suggested destinations.')}</small>}
      </div>
      <div className="bookmark-transfer-review">
        <section className="bookmark-transfer-list" aria-label={t('来源书签', 'Source bookmarks')}>
          <BranchSelection items={rows} selected={selected} change={(ids, value) => updateChoices(setChoices, ids, value)}
            locked={!ready || busy} renderDetail={detail} active={current?.id} inspect={inspect} />
        </section>
        {current && <section className="bookmark-transfer-preview" aria-label={t('复核书签落点', 'Review destination')}>
          <h3 ref={previewHeading} tabIndex={-1} dir="auto">{current.title || t('未命名书签', 'Untitled bookmark')}</h3>
          <BookmarkTransferPreview key={current.id} row={current} donor={result.archive.reader} {...{ pages, labels, render, renderReady, revision, busy }}
            signal={lifetime.current ?? source.signal} choose={chooseCurrent} reset={resetCurrent} />
        </section>}
      </div>
      {existing.length > 0 && <div className="bookmark-transfer-policy">
        <label className="field">{t('目标 PDF 已有书签', 'Existing target bookmarks')}
          <select value={replace ? 'replace' : 'keep'} disabled={busy} onChange={(event) => {
            setReplace(event.target.value === 'replace'); setConfirmReplace(false);
          }}>
            <option value="keep">{t('保留已有书签，合并所选项', 'Keep and merge selected bookmarks')}</option>
            <option value="replace">{t('用所选项替换已有书签', 'Replace with selected bookmarks')}</option>
          </select>
        </label>
        {replace && <label className="bookmark-transfer-confirm">
          <input type="checkbox" checked={confirmReplace} disabled={busy} onChange={(event) => setConfirmReplace(event.target.checked)} />
          {t('替换 {count} 个已有书签，可撤销。', 'Replace {count} existing bookmarks. This can be undone.', { count: existing.length })}</label>}
      </div>}
    </>}
    <div className="dialog-actions bookmark-transfer-footer">
      <Button disabled={applying} onClick={close}>{t('关闭', 'Close')}</Button>
      <Button className="bookmark-transfer-back" icon={ChevronLeft} disabled={applying} onClick={back}>{t('返回书签列表', 'Back to bookmarks')}</Button>
      {progress && <Button icon={Square} onClick={() => job.current?.abort()}>{t('停止', 'Stop')}</Button>}
      {mode === 'export' ? <Button icon={FileDown} variant="primary" disabled={!ready || busy || !exportSelected.size || exportSelected.size > bookmarkTransferLimit}
        onClick={exportBookmarks}>{t('下载书签 JSON', 'Download bookmark JSON')}</Button> :
        <Button icon={BookmarkPlus} variant="primary" disabled={!canApply} onClick={commit}>
          {t(replace ? '替换书签' : '添加所选书签', replace ? 'Replace bookmarks' : 'Add selected bookmarks')}</Button>}
    </div>
  </Dialog>;
}
