import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ScanSearch, Trash2, ZoomIn, ZoomOut } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, Loader, Pagination, Segmented, WaitProgress, useFocusRequest } from '../../shared/ui.jsx';
import { blankScanStopped, makeBlankPageWorker, scanBlankBacks } from '../blank-pages-client.js';
import { blankPagesTitle } from '../tool-catalog.js';
import { usePdfExtractionSource } from '../usePdfExtractionSource.js';
import { usePdfCopyOperation } from '../usePdfCopyOperation.js';
import { PagePlacementPreview } from './PagePlacementPreview.jsx';
import { PageReviewSource, pageProtectionText } from './PageReviewSource.jsx';
import { PageThumbnail } from './PageThumbnail.jsx';
import { renderPageImage } from './preview.js';
import './blank-pages.css';

const pageWindow = 7;
const reasons = {
  ...pageProtectionText,
  blank: ['空白页', 'Blank page'],
  'clear-scan': ['干净的扫描背面', 'Clear scan back'],
  'scan-review': ['边缘有痕迹或纸色不均', 'Check edges or paper tone'],
  'scan-ink': ['扫描中有墨迹', 'Ink on the scan'],
  scan: ['等待检查', 'Waiting to scan'],
  text: ['含文字', 'Contains text'],
  artwork: ['含图形或非整页的图像', 'Contains artwork'],
};

const suggested = (kind) => kind === 'blank' || kind === 'clear-scan';
const reviewable = (kind) => suggested(kind) || kind === 'scan-review';

function scopeIncludes(row, scope, selected) {
  if (scope === 'selected') return selected.has(row.page);
  if (scope === 'even') return row.page % 2 === 0;
  if (scope === 'odd') return row.page % 2 === 1;
  return true;
}

export function BlankPagesDialog(props) {
  const { t, direction } = useLanguage();
  const [attempt, setAttempt] = useState(0);
  const [applying, setApplying] = useState(false);
  return <Dialog wide dir={direction} className="page-review-dialog blank-pages-dialog" title={t(...blankPagesTitle)} dismiss={applying ? () => {} : props.close}>
    <PageReviewSource key={attempt} {...props} applying={applying} createWorker={makeBlankPageWorker} retry={() => setAttempt(attempt + 1)}>
      {(scan) => <BlankPagesWorkspace {...props} {...scan} setApplying={setApplying} />}
    </PageReviewSource>
  </Dialog>;
}

function BlankPagesWorkspace({ source, reader, original, rows, pages, doc, revision, preview, selected, close, remove, setApplying }) {
  const { t, formatNumber } = useLanguage();
  const [sourceAttempt, setSourceAttempt] = useState(0);
  const { opened, locked, sourceError } = usePdfExtractionSource({ source, reader: original === source.file ? reader : undefined,
    loadFile: () => original, attempt: sourceAttempt });
  const { busy, error, setError, run, stop } = usePdfCopyOperation(source.signal);
  const [scope, setScope] = useState('all');
  const [filter, setFilter] = useState('review');
  const [scanned, setScanned] = useState(new Map());
  const [choices, setChoices] = useState(new Map());
  const [active, setActive] = useState(null);
  const [offset, setOffset] = useState(0);
  const [enlarged, setEnlarged] = useState(false);
  const started = useRef(false);
  const scanFocusLost = useRef(false);
  const [scopeSelect, focusScope] = useFocusRequest({ preventScroll: true });
  const trackScanControl = useCallback((element) => {
    if (element) return () => { scanFocusLost.current = document.activeElement === element; };
  }, []);
  const selectedNumbers = useMemo(() => new Set(selected.map(({ index }) => index + 1)), [selected]);
  const plan = useMemo(() => rows.filter((row) => scopeIncludes(row, scope, selectedNumbers)).map((row) => ({
    page: row.page, kind: scanned.get(row.page) ?? row.kind,
  })), [rows, scanned, scope, selectedNumbers]);
  const pending = plan.filter(({ kind }) => kind === 'scan');
  const candidates = plan.filter(({ kind }) => reviewable(kind));
  const kept = plan.filter(({ kind }) => kind !== 'scan' && !reviewable(kind));
  const checked = (row) => choices.get(row.page) ?? suggested(row.kind);
  const chosen = candidates.filter(checked);
  const allChosen = chosen.length === pages.length;
  const visible = filter === 'review' ? candidates : filter === 'kept' ? kept : plan;
  const offsetNow = Math.min(offset, Math.max(0, Math.floor((visible.length - 1) / pageWindow) * pageWindow));
  const current = visible.find((row) => row.page === active) ?? visible[offsetNow];
  const currentPage = current && pages[current.page - 1];
  const compatible = opened && opened === reader ? preview.pdf : opened;
  const label = (index) => t('第 {page} 页', 'Page {page}', { page: formatNumber(index) });

  function scan() {
    if (!opened || !pending.length) return;
    return run('scan', (signal) => scanBlankBacks(opened, pending, signal, (page, kind) => {
      signal.throwIfAborted();
      setScanned((seen) => new Map(seen).set(page, kind));
    }));
  }
  useEffect(() => {
    if (!opened || started.current) return;
    started.current = true;
    void scan();
  }, [opened]);
  useLayoutEffect(() => {
    if (busy || pending.length || !scanFocusLost.current) return;
    scanFocusLost.current = false;
    if (document.activeElement === document.body) focusScope();
  }, [busy, pending.length, focusScope]);

  function applySelection() {
    if (!opened || !chosen.length || allChosen) return;
    return run('apply', async (signal) => {
      setApplying(true);
      try {
        signal.throwIfAborted();
        if (await remove(chosen.map(({ page }) => pages[page - 1]), setError)) close();
      } finally { setApplying(false); }
    });
  }
  function toggle(row) {
    setError('');
    setActive(row.page);
    setChoices((previous) => new Map(previous).set(row.page, !checked(row)));
  }

  return <>
    <p className="blank-review-intro">{t('逐页核对建议。勾选的页面会在一次编辑中移除，可以撤销。',
      'Review the suggestions. Checked pages are removed in one edit that you can undo.')}</p>
    <div className="blank-review-tools">
      <label className="field">{t('检查范围', 'Pages to check')}<select ref={scopeSelect} value={scope} disabled={Boolean(busy)} onChange={(event) => {
        setScope(event.target.value); setOffset(0); setError('');
      }}>
        <option value="all">{t('所有页面', 'All pages')}</option>
        {pages.length > 1 && <><option value="even">{t('偶数页', 'Even pages')}</option><option value="odd">{t('奇数页', 'Odd pages')}</option></>}
        {selectedNumbers.size > 0 && <option value="selected">{t('总览里选中的页', 'Pages selected in overview')}</option>}
      </select></label>
      <div className="blank-review-progress" role="status">
        <span>{t('已核对 {done} / {total} 页', 'Checked {done} of {total} pages', {
          done: formatNumber(plan.length - pending.length), total: formatNumber(plan.length),
        })}</span>
        {busy === 'scan' && <WaitProgress max={plan.length} value={plan.length - pending.length} label={t('检查进度', 'Scan progress')} />}
      </div>
      {(busy === 'scan' || pending.length > 0) && <Button ref={trackScanControl} icon={busy === 'scan' ? undefined : ScanSearch}
        disabled={!opened || busy === 'apply'} onClick={busy === 'scan' ? stop : scan}>
        {busy === 'scan' ? t('停止检查', 'Stop scan') : t('继续检查', 'Continue scan')}</Button>}
    </div>
    {locked && <p role="status">{t('这份 PDF 的权限限制了页面分析。', 'This PDF restricts page analysis.')}</p>}
    {sourceError && <><p role="alert">{sourceError}</p>
      <Button onClick={() => setSourceAttempt(sourceAttempt + 1)}>{t('重试读取扫描件', 'Retry opening scan')}</Button></>}
    <Segmented label={t('页面检查结果', 'Scan findings')} value={filter}
      onChange={(value) => { setFilter(value); setOffset(0); }} items={[
        { id: 'review', label: t('待核对 {count}', 'Review {count}', { count: formatNumber(candidates.length) }) },
        { id: 'kept', label: t('保留 {count}', 'Keep {count}', { count: formatNumber(kept.length) }) },
        { id: 'all', label: t('全部', 'All pages') },
      ]} />
    <div className="blank-review-layout">
      <section className="blank-review-list" aria-label={t('页面列表', 'Page findings')}>
        {!visible.length && <p>{t('此范围内没有待核对的页面。', 'There are no pages to review in this group.')}</p>}
        {visible.slice(offsetNow, offsetNow + pageWindow).map((row) => {
          const item = pages[row.page - 1];
          const name = label(row.page);
          return <div className="blank-review-row" key={row.page} data-active={row.page === current?.page}>
            <button type="button" aria-pressed={row.page === current?.page}
              aria-label={t('预览第 {page} 页', 'Preview page {page}', { page: formatNumber(row.page) })}
              onClick={() => setActive(row.page)}>
              <PageThumbnail doc={doc} page={item} revision={revision} preview={preview} width={86} />
              <span><strong>{name}{item.label && item.label !== String(row.page) && <small>{item.label}</small>}</strong>
                <span>{t(...reasons[row.kind])}</span></span>
            </button>
            {reviewable(row.kind) && <input type="checkbox"
              aria-label={t('移除第 {page} 页', 'Remove page {page}', { page: formatNumber(row.page) })}
              checked={checked(row)} disabled={busy === 'apply'} onChange={() => toggle(row)} />}
          </div>;
        })}
        {visible.length > pageWindow && <Pagination offset={offsetNow} total={visible.length} size={pageWindow}
          onChange={(value) => { setOffset(value); setActive(null); }} countLabel={t('页', 'pages')} />}
      </section>
      {currentPage && <section className="blank-review-preview" aria-label={t('所选页预览', 'Selected page preview')}>
        <header><div><h3>{label(current.page)}</h3><p>{t(...reasons[current.kind])}</p></div>
          <Button icon={enlarged ? ZoomOut : ZoomIn} onClick={() => setEnlarged(!enlarged)}>
            {enlarged ? t('适应窗口', 'Fit page') : t('放大', 'Enlarge')}</Button></header>
        <div className={'blank-review-paper' + (enlarged ? ' enlarged' : '')} tabIndex={enlarged ? 0 : undefined}
          aria-label={enlarged ? t('可滚动的放大预览', 'Scrollable enlarged preview') : undefined}>
          <PagePlacementPreview page={currentPage} ready={preview.ready} signal={source.signal} revision={revision}
            alt={t('原件第 {page} 页', 'Original page {page}', { page: formatNumber(current.page) })}
            render={(item, signal) => renderPageImage(doc, item, 1000, signal, compatible, { pixelRatio: 1 })} />
        </div>
      </section>}
    </div>
    {allChosen && <p role="alert">{t('请至少保留一页。', 'Keep at least one page in the PDF.')}</p>}
    {error && <p className="error-text" role="alert">{error === blankScanStopped ?
      t('操作已停止，可以继续核对。', 'Stopped. You can continue reviewing.') : error}</p>}
    {busy === 'apply' && <Loader>{t('正在移除所选页…', 'Removing the selected pages…')}</Loader>}
    <div className="dialog-actions page-review-actions">
      <span>{t('已勾选 {count} 页', '{count} checked for removal', { count: formatNumber(chosen.length) })}</span>
      <Button onClick={close} disabled={busy === 'apply'}>{t('返回页面总览', 'Back to page overview')}</Button>
      <Button icon={Trash2} variant="danger" onClick={applySelection} disabled={!opened || allChosen || !chosen.length || Boolean(busy)}>
        {t('移除 {count} 页', chosen.length === 1 ? 'Remove {count} page' : 'Remove {count} pages', {
          count: formatNumber(chosen.length),
        })}</Button>
    </div>
  </>;
}
