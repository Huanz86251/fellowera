import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CopyCheck, ScanSearch, Trash2 } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { normalizeDigits } from '../../shared/locale-number.js';
import { Button, Dialog, Loader, Pagination, Segmented, WaitProgress, useFocusRequest } from '../../shared/ui.jsx';
import { pageSelection, pastePageRange } from '../delivery.js';
import { duplicatePageLimit, keepPageCopy, suggestDuplicateRemovals } from '../duplicate-pages.js';
import { compareRepeatedScan, copyTextExcerpt, makeDuplicatePageWorker, repeatedScanStopped, scanRepeatedPages } from '../duplicate-pages-client.js';
import { RevisionPages } from '../RevisionPages.jsx';
import { duplicatePagesTitle } from '../tool-catalog.js';
import { usePdfCopyOperation } from '../usePdfCopyOperation.js';
import { usePdfExtractionSource } from '../usePdfExtractionSource.js';
import { PageReviewSource, pageProtectionText } from './PageReviewSource.jsx';
import '../revisions.css';
import './duplicate-pages.css';

const groupWindow = 7;

export function DuplicatePagesDialog(props) {
  const { t, direction } = useLanguage();
  const [attempt, setAttempt] = useState(0);
  const [applying, setApplying] = useState(false);
  return <Dialog wide dir={direction} className="page-review-dialog duplicate-review-dialog" title={t(...duplicatePagesTitle)} dismiss={applying ? () => {} : props.close}>
    <PageReviewSource key={attempt} {...props} applying={applying} createWorker={makeDuplicatePageWorker} retry={() => setAttempt(attempt + 1)}>
      {(scan) => <DuplicatePagesWorkspace {...props} {...scan} setApplying={setApplying} />}
    </PageReviewSource>
  </Dialog>;
}

function DuplicatePagesWorkspace({ source, reader, original, rows, pages, selected, close, remove, setApplying }) {
  const { t, formatNumber, locale } = useLanguage();
  const formatPage = useMemo(() => new Intl.NumberFormat(locale, { useGrouping: false }).format, [locale]);
  const [attempt, setAttempt] = useState(0);
  const { opened, locked, sourceError, lifetime } = usePdfExtractionSource({
    source, reader: original === source.file ? reader : undefined, loadFile: () => original, attempt,
  });
  const { busy, error, setError, run, stop } = usePdfCopyOperation(source.signal);
  const [scope, setScope] = useState(pages.length <= duplicatePageLimit ? 'all' : 'range');
  const [range, setRange] = useState('');
  const [progress, setProgress] = useState(null);
  const [findings, setFindings] = useState(null);
  const [checked, setChecked] = useState(new Set());
  const [groupId, setGroupId] = useState('');
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const cache = useRef(new Map());
  const scanFocusLost = useRef(false);
  const [firstGroup, focusFirstGroup] = useFocusRequest();
  const [emptyResults, focusEmptyResults] = useFocusRequest();
  const trackScanControl = useCallback((element) => {
    if (element) return () => { scanFocusLost.current = document.activeElement === element; };
  }, []);
  const selectedPages = useMemo(() => selected.map(({ index }) => index + 1), [selected]);
  const plan = useMemo(() => {
    if (scope === 'range') return pageSelection(range, pages.length, duplicatePageLimit);
    return scope === 'selected' ? selectedPages : rows.map(({ page }) => page);
  }, [scope, range, pages.length, rows, selectedPages]);
  const valid = plan?.length > 1 && plan.length <= duplicatePageLimit;
  const groups = findings?.groups ?? [];
  const matchingCount = groups.filter(({ kind }) => kind === 'matching').length;
  const protectedCount = groups.reduce((count, group) => count + group.pages.filter(({ protection }) => protection).length, 0);
  const search = query.trim().toLocaleLowerCase(locale);
  const pageSearch = normalizeDigits(search);
  const filtered = groups.filter((group) => (filter === 'all' || group.kind === filter) && (!search ||
    group.pages.some(({ page }) => String(page) === pageSearch || pages[page - 1].label?.toLocaleLowerCase(locale).includes(search))));
  const offsetNow = Math.min(offset, Math.max(0, Math.floor((filtered.length - 1) / groupWindow) * groupWindow));
  const windowGroups = filtered.slice(offsetNow, offsetNow + groupWindow);
  const current = windowGroups.find(({ id }) => id === groupId) ?? windowGroups[0];
  const canApply = opened && checked.size && checked.size < pages.length && groups.every((group) =>
    group.pages.some(({ page }) => !checked.has(page)) && group.pages.every(({ page, protection }) => !protection || !checked.has(page)));
  const label = (page) => {
    const logical = pages[page - 1].label;
    const position = t('第 {page} 页', 'Page {page}', { page: formatPage(page) });
    return logical && logical !== String(page) ? position + ' · ' + logical : position;
  };

  useLayoutEffect(() => {
    if (!findings || !scanFocusLost.current) return;
    scanFocusLost.current = false;
    if (document.activeElement !== document.body) return;
    if (findings.groups.length) focusFirstGroup();
    else focusEmptyResults();
  }, [findings, focusEmptyResults, focusFirstGroup]);

  function reset() {
    cache.current = new Map();
    setProgress(null); setFindings(null); setChecked(new Set()); setFilter('all'); setQuery(''); setOffset(0); setError('');
  }
  function scan() {
    if (!opened || !valid) return;
    return run('scan', async (signal) => {
      const scanSignal = AbortSignal.any([signal, lifetime.current]);
      const planRows = [...plan].sort((a, b) => a - b).map((page) => rows[page - 1]);
      const result = await scanRepeatedPages(opened, planRows, cache.current, scanSignal, setProgress);
      scanSignal.throwIfAborted();
      setFindings(result);
      setChecked(suggestDuplicateRemovals(result.groups, 'first'));
    });
  }
  function apply() {
    if (!canApply) return;
    return run('apply', async (signal) => {
      setApplying(true);
      try {
        signal.throwIfAborted();
        if (await remove([...checked].map((page) => pages[page - 1]), setError)) close();
      } finally { setApplying(false); }
    });
  }
  function mark(group, row, removeCopy) {
    if (row.protection) return;
    setChecked((currentChecks) => {
      const next = new Set(currentChecks);
      if (removeCopy && group.pages.some(({ page }) => page !== row.page && !next.has(page))) next.add(row.page);
      if (!removeCopy) next.delete(row.page);
      return next;
    });
  }
  function suggest(order) {
    const next = suggestDuplicateRemovals(groups, order);
    for (const group of groups) {
      if (group.kind !== 'similar') continue;
      for (const { page } of group.pages) if (checked.has(page)) next.add(page);
    }
    setChecked(next);
  }

  return <>
    <div className="duplicate-scan-settings">
      <label className="field">{t('检查范围', 'Pages to check')}
        <select aria-label={t('检查范围', 'Pages to check')} value={scope} disabled={Boolean(busy)}
          onChange={(event) => { setScope(event.target.value); reset(); }}>
          {pages.length <= duplicatePageLimit && <option value="all">{t('所有页面', 'All pages')}</option>}
          <option value="range">{t('指定页码', 'Page range')}</option>
          {selectedPages.length > 1 && selectedPages.length <= duplicatePageLimit && <option value="selected">
            {t('总览里选中的页', 'Pages selected in overview')}</option>}
        </select>
      </label>
      {scope === 'range' && <label className="field">{t('物理页码', 'Physical page numbers')}
        <input dir="ltr" placeholder="1–12, 20" value={range} onPaste={pastePageRange} disabled={Boolean(busy)}
          onChange={(event) => { setRange(event.target.value); reset(); }} /></label>}
      {!findings && <Button ref={trackScanControl} icon={busy === 'scan' ? undefined : ScanSearch}
        variant={busy === 'scan' ? undefined : 'primary'} disabled={!opened || !valid} onClick={busy === 'scan' ? stop : scan}>
        {busy === 'scan' ? t('停止检查', 'Stop scan') : progress ? t('继续检查', 'Continue scan') : t('开始检查', 'Find repeated pages')}</Button>}
      {progress && !findings && <div className="duplicate-scan-progress" role="status">
        {progress.stage === 'reading' ? t(
          '已核对 {done} / {total} 页', 'Checked {done} of {total} pages', {
            done: formatNumber(progress.current), total: formatNumber(progress.total),
          }) : t('已精查 {done} / {total} 张候选页', 'Verified {done} of {total} possible matches', {
            done: formatNumber(progress.current), total: formatNumber(progress.total),
          })}
        {busy === 'scan' && <WaitProgress value={progress.current} max={progress.total} phase={progress.stage}
          label={t('检查进度', 'Scan progress')} />}
      </div>}
    </div>
    {pages.length < 2 && <p className="duplicate-note">{t('至少需要两页才能对比。', 'At least two pages are needed for comparison.')}</p>}
    {scope === 'range' && !valid && <p className="duplicate-note">{t(
      '每次可核对 2 至 {limit} 页。例如 {example}。', 'Choose 2 to {limit} pages per scan, for example {example}.', {
        limit: formatNumber(duplicatePageLimit), example: '\u20661–12,20\u2069',
      })}</p>}
    {locked && <p role="status">{t('这份 PDF 的权限限制了页面分析。', 'This PDF restricts page analysis.')}</p>}
    {sourceError && <><p role="alert">{sourceError}</p><Button onClick={() => setAttempt(attempt + 1)}>{t('重新读取', 'Read again')}</Button></>}
    {findings && <>
      <div className="duplicate-results-bar">
        <Segmented label={t('重复页结果', 'Repeated page findings')} value={filter}
          onChange={(value) => { setFilter(value); setOffset(0); }} items={[
            { id: 'all', label: t('全部 {count}', 'All {count}', { count: formatNumber(groups.length) }) },
            { id: 'matching', label: t('相同 {count}', 'Matching {count}', { count: formatNumber(matchingCount) }) },
            { id: 'similar', label: t('相似扫描 {count}', 'Similar scans {count}', { count: formatNumber(groups.length - matchingCount) }) },
          ]} />
        {groups.length > 0 && <div className="duplicate-suggestions" role="group" aria-label={t('对相同页应用建议', 'Suggestions for matching pages')}>
          {matchingCount > 0 && <>
            <Button disabled={Boolean(busy)} onClick={() => suggest('first')}>{t('优先保留第一份', 'Prefer first')}</Button>
            <Button disabled={Boolean(busy)} onClick={() => suggest('last')}>{t('优先保留最后一份', 'Prefer last')}</Button>
          </>}
          <Button disabled={Boolean(busy) || !checked.size} onClick={() => setChecked(new Set())}>{t('全部保留', 'Keep all')}</Button>
        </div>}
      </div>
      {!!protectedCount && <p className="duplicate-note">{t(
        '有 {count} 张副本承载跳转、批注或页面数据，会保留。', '{count} copies with destinations, annotations or page data will stay.', {
          count: formatNumber(protectedCount),
        })}</p>}
      {!!findings.unchecked.length && <p className="duplicate-note" role="status">{t(
        '{count} 页无法核实，已保留。', '{count} pages could not be verified and will stay.', {
          count: formatNumber(findings.unchecked.length),
        })}</p>}
      {!groups.length ? <p className="duplicate-empty" role="status" tabIndex={-1} ref={emptyResults}>
        {t('所选范围未发现重复页。', 'No repeated pages found in this range.')}</p> :
        <div className="duplicate-results">
          <aside className="duplicate-group-list" aria-label={t('重复页分组', 'Repeated page groups')}>
            <label className="field">{t('查找页码或页标', 'Find a page or label')}
              <input type="search" value={query} maxLength={80}
                onChange={(event) => { setQuery(event.target.value); setOffset(0); }} /></label>
            {!windowGroups.length && <p>{t('此筛选下没有分组。', 'No groups match this filter.')}</p>}
            {windowGroups.map((group, index) => {
              const numbers = group.pages.slice(0, 5).map(({ page }) => formatPage(page)).join(', ');
              const suffix = group.pages.length > 5 ? '…' : '';
              const marked = group.pages.filter(({ page }) => checked.has(page)).length;
              return <button type="button" className="duplicate-group" key={group.id} ref={index === 0 ? firstGroup : undefined}
                aria-pressed={group.id === current?.id}
                onClick={() => setGroupId(group.id)}>
                <strong>{t('页', 'Pages')} <bdo dir="ltr">{numbers + suffix}</bdo></strong>
                <span>{group.kind === 'matching' ? t('外观和文字相同', 'Matching artwork and text') : t('相似扫描', 'Similar scans')}
                  {' · '}{t('勾选 {count} 页', '{count} marked', { count: formatNumber(marked) })}</span>
              </button>;
            })}
            {filtered.length > groupWindow && <Pagination offset={offsetNow} total={filtered.length} size={groupWindow}
              countLabel={t('组', 'groups')} onChange={setOffset} />}
          </aside>
          {current && <CompareCopies key={current.id} group={current} checked={checked} label={label} formatPage={formatPage} reader={opened}
            sourceSignal={lifetime.current} disabled={Boolean(busy)} mark={mark}
            keep={(page) => setChecked((choice) => keepPageCopy(current, page, choice))} />}
        </div>}
    </>}
    {busy === 'apply' && <Loader>{t('正在移除所选页…', 'Removing the selected pages…')}</Loader>}
    {error && <p role="alert" className="error-text">{error === repeatedScanStopped ?
      t('操作已停止，可以继续核对。', 'Stopped. You can continue reviewing.') : error}</p>}
    <div className="dialog-actions page-review-actions">
      <span>{t('已勾选 {count} 页，将一次移除，可撤销。', '{count} marked for removal in one undoable edit.', {
        count: formatNumber(checked.size),
      })}</span>
      <Button onClick={close} disabled={busy === 'apply'}>
        {t('返回总览', 'Back to overview')}</Button>
      <Button icon={Trash2} variant="danger" onClick={apply} disabled={!canApply || Boolean(busy)}>
        {t('移除 {count} 页', checked.size === 1 ? 'Remove {count} page' : 'Remove {count} pages', {
          count: formatNumber(checked.size),
        })}</Button>
    </div>
  </>;
}

function CompareCopies({ group, checked, label, formatPage, reader, sourceSignal, disabled, mark, keep }) {
  const { t } = useLanguage();
  const [left, setLeft] = useState(() => group.pages.find(({ page }) => !checked.has(page))?.page ?? group.pages[0].page);
  const [right, setRight] = useState(() => group.pages.find(({ page }) => page !== left && checked.has(page))?.page ??
    group.pages.find(({ page }) => page !== left).page);
  const [overlay, setOverlay] = useState(false);
  const [change, setChange] = useState(null);
  const pair = left + ':' + right;
  const similar = group.kind === 'similar';
  const appearance = change?.pair === pair ? change.appearance : undefined;
  useEffect(() => {
    if (!similar) return undefined;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, sourceSignal]);
    compareRepeatedScan(reader, left, right, signal).then((appearance) => {
      if (!signal.aborted) setChange({ pair, appearance });
    }, () => { if (!signal.aborted) setChange({ pair }); });
    return () => controller.abort();
  }, [reader, left, right, pair, similar, sourceSignal]);
  const compareSelection = (page, other, setPage, caption) => {
    const row = group.pages.find((item) => item.page === page);
    const finalCopy = !checked.has(page) && group.pages.every((item) => item.page === page || checked.has(item.page));
    return <div className="duplicate-copy-choice">
      <label className="field">{caption}<select aria-label={caption} value={page} disabled={disabled}
        onChange={(event) => setPage(Number(event.target.value))}>
        {group.pages.map((item) => <option key={item.page} value={item.page} disabled={item.page === other}>
          {label(item.page) + ' · ' + (checked.has(item.page) ? t('待移除', 'Marked') : t('保留', 'Keep'))}</option>)}
      </select></label>
      {row.protection ? <span className="duplicate-protected">{t(...pageProtectionText[row.protection])}</span> :
        <label className="duplicate-copy-check">
          <input type="checkbox" checked={checked.has(page)} disabled={disabled || finalCopy}
            aria-label={t('移除第 {page} 页', 'Remove page {page}', { page: formatPage(page) })}
            onChange={(event) => mark(group, row, event.target.checked)} />
          {finalCopy ? t('此组需保留一份', 'Keep one copy in this group') : t('标记移除', 'Mark for removal')}
        </label>}
      {!similar && group.pages.length > 2 && <Button icon={CopyCheck} disabled={disabled} onClick={() => keep(page)}>
        {t('优先保留第 {page} 页', 'Prefer page {page}', { page: formatPage(page) })}</Button>}
    </div>;
  };
  return <section className="duplicate-copy-review" aria-label={t('对比副本', 'Compare copies')}>
    {similar && <p className="duplicate-note">{t('两页扫描外观接近。请查看细节，再自行勾选。', 'These scans look similar. Check the details before marking a copy.')}</p>}
    <div className="duplicate-copy-pickers">
      {compareSelection(left, right, setLeft, t('副本 A', 'Copy A'))}
      {compareSelection(right, left, setRight, t('副本 B', 'Copy B'))}
    </div>
    <RevisionPages row={{ earlier: left, revised: right, appearance }} earlier={reader} revised={reader} sessionSignal={sourceSignal}
      overlay={overlay} setOverlay={setOverlay} titleForPage={label} dividerLabel={t('副本对比滑块', 'Copy comparison divider')} />
    <CopyTextDetails reader={reader} left={left} right={right} sourceSignal={sourceSignal} label={label} />
  </section>;
}

function CopyTextDetails({ reader, left, right, sourceSignal, label }) {
  const { t } = useLanguage();
  const [show, setShow] = useState(false);
  const [result, setResult] = useState(null);
  const key = left + ':' + right;
  useEffect(() => {
    if (!show) return undefined;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, sourceSignal]);
    Promise.all([left, right].map((page) => copyTextExcerpt(reader, page, signal))).then(
      (excerpts) => { if (!signal.aborted) setResult({ key, excerpts }); },
      () => { if (!signal.aborted) setResult({ key, error: true }); },
    );
    return () => controller.abort();
  }, [show, reader, left, right, key, sourceSignal]);
  const current = result?.key === key ? result : null;
  let content;
  if (!current) content = <Loader>{t('正在读取文字…', 'Reading selectable text…')}</Loader>;
  else if (current.error) content = <p role="alert">{t('无法读取文字。', 'The text could not be read.')}</p>;
  else content = <div className="duplicate-text-pair">{current.excerpts.map(({ text, truncated }, index) => {
    const page = index === 0 ? left : right;
    return <section key={page}><h4>{label(page)}</h4>
      <p>{text || t('没有可选文字', 'No selectable text')}{truncated && '…'}</p></section>;
  })}</div>;
  return <details className="duplicate-text-details" onToggle={(event) => setShow(event.currentTarget.open)}>
    <summary>{t('可选文字', 'Selectable text')}</summary>
    {show && content}
  </details>;
}
