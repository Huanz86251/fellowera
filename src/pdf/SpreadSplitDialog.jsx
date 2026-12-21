import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, BookOpen, ScanLine, Scissors } from 'lucide-react';
import { createWorkerClient } from '../data/client.js';
import { saveCopy } from '../shared/io.js';
import { pastePageRange } from './delivery.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, Pagination, Segmented, useFocusRequest } from '../shared/ui.jsx';
import { pdfBase } from './compression-archive.js';
import { GeneratedPdfPreview } from './GeneratedPdfPreview.jsx';
import { SpreadCutPreview } from './SpreadCutPreview.jsx';
import { findSpreadGutters } from './spread-gutter-client.js';
import { spreadPositionMax, spreadPositionMin, spreadSelection } from './spread-plan.js';
import { usePdfCopySource } from './usePdfCopySource.js';
import { usePdfExtractionSource } from './usePdfExtractionSource.js';
import './spread-split.css';

const createWorker = () => new Worker(new URL('./spread.worker.js', import.meta.url), { type: 'module' });
const pageWindow = 8;
const cutSettings = () => ({ positions: new Map(), suggestions: new Map(), position: 50 });

function cutLabel(row, t) {
  if (!row.split) return '';
  if (row.manual) return t('已调整', 'Adjusted');
  if (row.suggestion?.kind === 'gap') return t('建议 · 留白', 'Suggested · gap');
  if (row.suggestion?.kind === 'spine') return t('建议 · 书脊阴影', 'Suggested · spine');
  if (row.suggestion) return t('待核对', 'Review cut');
  return '';
}

function statusText(status, t) {
  if (status === 'signed') return t('这份 PDF 有数字签名。请打开签署前的文件进行拆分。', 'Use the unsigned original to split this digitally signed PDF.');
  if (status === 'encrypted') return t('请打开未加密的 PDF 进行拆分。', 'Open an unencrypted PDF to split its spreads.');
  if (status === 'too-large') return t('源 PDF 和输出 PDF 均需在 128 MiB 以内。', 'The source and result must each fit within 128 MiB.');
  if (status === 'too-many-pages') return t('请选择至多 5,000 页的 PDF。', 'Choose a PDF with up to 5,000 pages.');
  if (status === 'xfa') return t('这份 PDF 使用 XFA 表单。请使用静态原稿。', 'Use a static source for this XFA form.');
  return t('这份 PDF 无法生成拆分副本。', 'This PDF could not be rewritten as a reading copy.');
}

function keepReason(issue, t) {
  if (issue === 'tags') return t('保留辅助阅读结构，原页会保持完整。', 'This page stays together to keep its accessibility tags.');
  if (issue === 'interactive') return t('原页含表单或交互内容，会保持完整。', 'This page stays together to keep its forms or interactive content.');
  if (issue === 'geometry') return t('无法读取原页裁切范围，保留原页。', 'This page stays together because its crop bounds are unusable.');
  return t('无法安全分配原页批注，保留原页。', 'This page stays together because its annotations could not be assigned safely.');
}

export function SpreadSplitDialog(props) {
  const { direction, t } = useLanguage();
  const [attempt, setAttempt] = useState(0);
  return <Dialog wide className="spread-split-dialog" title={t('拆开扫描跨页', 'Split two-page scans')} dismiss={props.close} dir={direction}
    description={t('把每张双页扫描分成两张可独立阅读的页面。原 PDF 保留在当前工作区。',
      'Turn each two-page scan into two reading pages. The original stays in your workspace.')}>
    <p className="delivery-filename">{props.filename}</p>
    <SpreadSource key={attempt} {...props} retry={() => setAttempt(attempt + 1)} />
  </Dialog>;
}

function SpreadSource({ retry, ...props }) {
  const { t } = useLanguage();
  const scan = usePdfCopySource({ ...props, createWorker, inspectOnly: true, onReady: () => {} });
  if (scan.error) return <><p role="alert" className="error-text"><FailureMessage failure={scan.error} /></p><Button onClick={retry}>{t('重试打开', 'Retry opening')}</Button></>;
  if (!scan.scan) return <Loader>{t('正在检查跨页…', 'Checking source pages…')}</Loader>;
  if (scan.scan.status !== 'ready') return <p role="status">{statusText(scan.scan.status, t)}</p>;
  return <SpreadWorkspace {...props} input={scan.original} pages={scan.scan.pages} signal={scan.request.current.signal} />;
}

function SpreadWorkspace({ input, pages, page, filename, source, reader, signal, close, report, onReadCopy }) {
  const { locale, formatNumber, t } = useLanguage();
  const pageNumber = useMemo(() => new Intl.NumberFormat(locale, { useGrouping: false }).format, [locale]);
  const percent = useMemo(() => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format, [locale]);
  const [axis, setAxis] = useState('vertical'), [reverse, setReverse] = useState(false);
  const [mode, setMode] = useState('auto'), [range, setRange] = useState(() => pageNumber(page));
  const [first, setFirst] = useState(false), [last, setLast] = useState(false);
  const [included, setIncluded] = useState(new Map());
  const [cuts, setCuts] = useState(() => ({ vertical: cutSettings(), horizontal: cutSettings() }));
  const [analysis, setAnalysis] = useState(null);
  const [active, setActive] = useState(() => pages[page - 1]?.width >= pages[page - 1]?.height * 1.12 ? page :
    Math.max(1, pages.findIndex(({ width, height, issue }) => !issue && width >= height * 1.12) + 1));
  const [attempt, setAttempt] = useState(0), [preparation, setPreparation] = useState(null), [saving, setSaving] = useState(false);
  const [error, setError] = useState(null), [output, setOutput] = useState(null), [ready, setReady] = useState(false);
  const job = useRef(null), [previewRef, focusPreview] = useFocusRequest(), [prepareRef, focusPrepare] = useFocusRequest();
  const suggestRef = useRef(null), [cutRef, focusCut] = useFocusRequest();
  const [keepPageRef, focusKeepPage] = useFocusRequest(), [sourceCheckRef, focusSourceCheck] = useFocusRequest();
  const [returnAfterStop, requestReturnAfterStop] = useState(0);
  const descriptionId = useId();
  const { opened, locked, sourceError, sourceProgress } = usePdfExtractionSource({ source: { ...source, signal },
    reader: input === source.file && attempt === 0 ? reader : undefined, loadFile: () => input, attempt });
  const currentCuts = cuts[axis];
  const plan = useMemo(() => spreadSelection(pages, { mode, range, axis, first, last, included, ...currentCuts }),
    [pages, mode, range, axis, first, last, included, currentCuts]);
  const keepPage = error?.keepPage;
  const needsRecovery = keepPage && plan.rows[keepPage - 1]?.split;
  const row = plan.rows[active - 1], issue = pages[active - 1].issue;
  const offset = Math.floor((active - 1) / pageWindow) * pageWindow;
  const editingLocked = Boolean(preparation) || saving;
  const busy = editingLocked || Boolean(analysis);
  const outputName = pdfBase(filename) + '-reading-pages.pdf';
  const reviewActive = row.split && !row.manual && row.suggestion?.position === null;
  const canRestoreCut = row.split && row.manual && typeof row.suggestion?.position === 'number' && row.suggestion.position !== row.cut;
  const inspect = [], review = [];
  let suggested = 0;
  for (const sourceRow of plan.rows) {
    if (!sourceRow.split || sourceRow.manual) continue;
    const { suggestion, number: pageNumber } = sourceRow;
    if (!suggestion || suggestion.kind === 'unavailable') inspect.push(pageNumber);
    if (typeof suggestion?.position === 'number') suggested++;
    else if (suggestion) review.push(pageNumber);
  }

  useLayoutEffect(() => {
    if (!returnAfterStop) return;
    const suggestion = suggestRef.current;
    const target = suggestion && !suggestion.disabled ? suggestion : cutRef.current ?? prepareRef.current;
    target?.focus();
  }, [returnAfterStop, cutRef, prepareRef]);

  function changeAxisCuts(update) {
    setCuts((previous) => ({ ...previous, [axis]: update(previous[axis]) }));
  }

  function changeCut(cut) {
    setError(null);
    changeAxisCuts((old) => ({ ...old, positions: new Map(old.positions).set(active, cut) }));
  }
  function defaultCut() {
    changeAxisCuts((old) => {
      const positions = new Map(old.positions), suggestions = new Map(old.suggestions);
      positions.delete(active);
      suggestions.delete(active);
      return { positions, suggestions, position: row.cut };
    });
    setError(null); focusCut();
  }
  function useSuggestedCut() {
    changeAxisCuts((old) => {
      const positions = new Map(old.positions);
      positions.delete(active);
      return { ...old, positions };
    });
    setError(null); focusCut();
  }
  function include(number, value) {
    setError(null);
    setIncluded((old) => new Map(old).set(number, value));
  }
  async function suggest() {
    if (job.current || !opened || !plan.valid || !inspect.length) return;
    const controller = new AbortController();
    const current = AbortSignal.any([signal, controller.signal]);
    job.current = controller;
    setAnalysis({ done: 0, total: inspect.length }); setError(null);
    try {
      await findSpreadGutters(opened, inspect, axis, current, (pageNumber, estimate, done) => {
        changeAxisCuts((old) => ({ ...old, suggestions: new Map(old.suggestions).set(pageNumber, estimate) }));
        setAnalysis({ done, total: inspect.length });
      });
    } catch (problem) {
      if (!current.aborted) setError({ text: problem.message });
    } finally {
      job.current = null;
      if (!signal.aborted) {
        setAnalysis(null);
        if (controller.signal.aborted) requestReturnAfterStop((request) => request + 1);
      }
    }
  }
  async function prepare() {
    if (job.current || !plan.valid || !plan.selected.length || !opened) return;
    const controller = new AbortController();
    const current = AbortSignal.any([signal, controller.signal]);
    job.current = controller;
    setPreparation({ phase: 'inspect' }); setError(null);
    let worker;
    const stop = () => worker?.close();
    current.addEventListener('abort', stop, { once: true });
    try {
      worker = createWorkerClient(createWorker());
      const checked = await worker.call('inspect', { file: input, ...(input !== source.file && { original: source.file }) });
      current.throwIfAborted();
      if (checked.status !== 'ready') throw new Error(statusText(checked.status, t));
      const result = await worker.call('fix', { selected: plan.selected, axis, reverse }, (update) => {
        if (!current.aborted) setPreparation(update);
      });
      current.throwIfAborted();
      if (result.status !== 'ready') throw new Error(statusText(result.status, t));
      if (plan.total !== result.total) throw new Error(t('生成的页数与预览不符。', 'The prepared page count differs from the plan.'));
      setOutput(new Blob([result.bytes], { type: 'application/pdf' }));
      setReady(false); focusPreview();
    } catch (problem) {
      if (!current.aborted) {
        const number = Number(/^Page (\d+): /u.exec(problem.message)?.[1]);
        const failedPage = plan.rows[number - 1];
        if (failedPage) setActive(number);
        if (failedPage && problem.name === 'SpreadReplacementTextError') {
          const text = t('原页 {page} 含无法安全拆分的替代文字。请保留此页为整页。',
            'Source page {page} contains replacement text that cannot be split safely. Keep this page together.', { page: pageNumber(number) });
          setError({ text, keepPage: number });
          focusKeepPage();
        } else setError({ text: problem.message });
      }
    } finally {
      current.removeEventListener('abort', stop); stop(); job.current = null;
      if (!signal.aborted) {
        setPreparation(null);
        if (controller.signal.aborted) focusPrepare();
      }
    }
  }
  async function save(open) {
    if (!output || !ready || busy) return;
    setSaving(true); setError(null);
    try {
      if (open) await onReadCopy(new File([output], outputName, { type: 'application/pdf' }), true, row.first);
      else {
        await saveCopy(outputName, output.size, () => output, signal);
        if (!signal.aborted) report(t('已下载拆分后的 PDF。', 'Downloaded the split PDF.'));
      }
    } catch (problem) {
      if (!signal.aborted && problem.name !== 'AbortError') setError({ text: problem.message });
    }
    finally { if (!signal.aborted) setSaving(false); }
  }
  const counts = { source: formatNumber(pages.length), reading: formatNumber(plan.total) };
  const amount = pages.length === 1
    ? plan.total === 1
      ? t('{source} 张原页 → {reading} 张阅读页', '{source} source page → {reading} reading page', counts)
      : t('{source} 张原页 → {reading} 张阅读页', '{source} source page → {reading} reading pages', counts)
    : t('{source} 张原页 → {reading} 张阅读页', '{source} source pages → {reading} reading pages', counts);

  return <>
    {output ? <GeneratedPdfPreview file={output} total={plan.total} initialPage={row.first} signal={signal}
      focusRef={previewRef} ready={setReady} title={t('拆分后 PDF 预览', 'Split PDF preview')} /> :
      <div className="spread-workspace">
        <aside className="spread-controls">
          <Segmented label={t('切线方向', 'Cut direction')} value={axis} onChange={(next) => { setAxis(next); setError(null); }}
            items={[{ id: 'vertical', label: t('分成左右', 'Left and right'), disabled: busy },
            { id: 'horizontal', label: t('分成上下', 'Top and bottom'), disabled: busy }]} />
          <label className="field">{t('先读哪一半', 'Reading order')}
            <select value={reverse ? 'reverse' : 'forward'} disabled={busy} onChange={(event) => setReverse(event.target.value === 'reverse')}>
              <option value="forward">{axis === 'vertical' ? t('先左后右', 'Left first') : t('先上后下', 'Top first')}</option>
              <option value="reverse">{axis === 'vertical' ? t('先右后左', 'Right first') : t('先下后上', 'Bottom first')}</option>
            </select></label>
          <label className="field">{t('拆分哪些页', 'Pages to split')}
            <select value={mode} disabled={busy} onChange={(event) => { setMode(event.target.value); setIncluded(new Map()); setError(null); }}>
              <option value="auto">{axis === 'vertical' ? t('自动选宽页', 'Wide pages automatically') : t('自动选超长页', 'Extra-tall pages automatically')}</option>
              <option value="all">{t('全部可拆分页面', 'All eligible pages')}</option>
              <option value="range">{t('指定原页', 'Source page range')}</option>
            </select></label>
          {mode === 'range' && <label className="field">{t('原页页码范围', 'Source page numbers')}
            <input value={range} onPaste={pastePageRange} inputMode="text" dir="ltr"
              placeholder={pageNumber(2) + ', ' + pageNumber(4) + '–' + pageNumber(8)} disabled={busy} onChange={(event) => { setRange(event.target.value); setError(null); }} /></label>}
          <div className="spread-covers">
            <label className="check-label"><input type="checkbox" checked={first} disabled={busy} onChange={(event) => { setFirst(event.target.checked);
              setIncluded((old) => { const next = new Map(old); next.delete(1); return next; }); }} />{t('封面保持完整', 'Keep first page')}</label>
            {pages.length > 1 && <label className="check-label"><input type="checkbox" checked={last} disabled={busy} onChange={(event) => { setLast(event.target.checked);
              setIncluded((old) => { const next = new Map(old); next.delete(pages.length); return next; }); }} />{t('末页保持完整', 'Keep last page')}</label>}
          </div>
          <div className="spread-suggestions">
            <Button ref={suggestRef} icon={ScanLine} disabled={busy || !opened || !plan.valid || !inspect.length} onClick={suggest}>
              {t('建议切线', 'Find cut lines')}</Button>
            {analysis ? <div className="spread-scan-progress">
              <Loader value={analysis.done} max={analysis.total} progressLabel={t('切线检查进度', 'Cut line analysis progress')}>
                {t('已检查 {done} / {total} 页', 'Checked {done} of {total} pages', {
                  done: formatNumber(analysis.done), total: formatNumber(analysis.total),
                })}</Loader>
              <Button onClick={() => job.current?.abort()}>{t('停止检查', 'Stop finding cut lines')}</Button>
            </div> : (suggested > 0 || review.length > 0) && <span role="status" className="spread-suggestion-count">
              {t('{suggested} 页有建议 · {review} 页待核对', '{suggested} suggested · {review} to review', {
                suggested: formatNumber(suggested), review: formatNumber(review.length),
              })}</span>}
            {review.length > 0 && <Button disabled={editingLocked} onClick={() => {
              setActive(review.find((pageNumber) => pageNumber > active) ?? review[0]); focusCut();
            }}>{t('查看待核对页', 'Review next cut')}</Button>}
          </div>
          <nav className="spread-page-list" aria-label={t('原始页面', 'Source pages')}>
            <span className="spread-page-list-legend" aria-hidden="true">{t('原页 → 阅读页', 'Source → Reading pages')}</span>
            {plan.rows.slice(offset, offset + pageWindow).map((sourceRow) => {
              const { number: item, split, first: start } = sourceRow;
              const sourceLabel = t('原页 {page}', 'Source {page}', { page: pageNumber(item) });
              const outputPages = split ? pageNumber(start) + '–' + pageNumber(start + 1) : pageNumber(start);
              const status = cutLabel(sourceRow, t);
              const detail = descriptionId + '-cut-' + item;
              return <div key={item} className={item === active ? 'current' : ''}>
                <input ref={item === active ? sourceCheckRef : undefined} type="checkbox"
                  aria-label={t('拆分原页 {page}', 'Split source page {page}', { page: pageNumber(item) })} checked={split}
                  disabled={busy || Boolean(pages[item - 1].issue)} onChange={(event) => include(item, event.target.checked)} />
                <button type="button" disabled={editingLocked} aria-current={item === active ? 'page' : undefined}
                  aria-label={sourceLabel + ' ' + outputPages} aria-describedby={status ? detail : undefined} onClick={() => setActive(item)}>
                  <span>{sourceLabel}{status && <small id={detail} className="spread-cut-label">{status}</small>}</span><span><bdo dir="ltr">{outputPages}</bdo></span>
                </button>
              </div>;
            })}
            {plan.rows.length > pageWindow && <Pagination offset={offset} total={plan.rows.length} size={pageWindow}
              onChange={(next) => setActive(next + 1)} countLabel={t('原页', 'source pages')} />}
          </nav>
        </aside>
        <section className="spread-cut-workspace" aria-label={t('切线设置', 'Set the cut line')}>
          <div className="spread-cut-title"><h3>{t('原页 {page}', 'Source page {page}', { page: pageNumber(active) })}</h3>
            <span>{row.split ? t('拖动切线或用滑块微调', 'Drag the line or adjust the slider') : t('保持单页', 'Kept as one page')}</span></div>
          {issue && <p role="status" className="spread-issue">{keepReason(issue, t)}</p>}
          {locked && <p role="status">{t('此 PDF 的权限限制了页面提取。', 'Page extraction is restricted in this PDF.')}</p>}
          {sourceError && <><p role="alert" className="error-text"><FailureMessage failure={sourceError} /></p>
            <Button onClick={() => setAttempt(attempt + 1)}>{t('重试预览', 'Retry preview')}</Button></>}
          {!sourceError && !locked && issue !== 'geometry' && <SpreadCutPreview opened={opened} row={row} dimensions={pages[active - 1]} axis={axis}
            reverse={reverse} signal={signal} disabled={editingLocked} change={changeCut} progress={opened ? null : sourceProgress} />}
          {row.split && <div className="spread-slider-row">
            <label className="field"><span>{t('本页切线位置', 'Cut position on this page')} <output><bdi>{percent(row.cut / 100)}</bdi></output></span>
              <input ref={cutRef} type="range" dir="ltr" min={spreadPositionMin} max={spreadPositionMax} step="0.5" value={row.cut}
                aria-valuetext={percent(row.cut / 100)} disabled={editingLocked}
                onChange={(event) => changeCut(Number(event.target.value))} /></label>
            <Button disabled={busy || !row.manual && row.suggestion?.position == null} onClick={defaultCut}>{t('用作默认切线', 'Use as default cut')}</Button>
            <Button disabled={editingLocked || row.cut === 50} onClick={() => { changeCut(50); focusCut(); }}>{t('居中', 'Center')}</Button>
          </div>}
          {(reviewActive || canRestoreCut) && <div className="spread-cut-detail" data-review={reviewActive}>
            {reviewActive && <>
              <span>{row.suggestion.kind === 'unavailable' ? t('本页暂时无法检查，可以重试或手动调整。', 'This page could not be checked. Retry or set its line.') :
                t('本页没有找到明确的书脊位置，请看图确认。', 'No clear gutter was found. Review the line on this page.')}</span>
              <Button disabled={editingLocked} onClick={() => { changeCut(row.cut); focusCut(); }}>{t('使用当前切线', 'Use this cut')}</Button>
            </>}
            {canRestoreCut && <Button disabled={editingLocked} onClick={useSuggestedCut}>{t('恢复建议切线 {percent}', 'Use suggested cut at {percent}', {
                percent: percent(row.suggestion.position / 100),
              })}</Button>}
          </div>}
        </section>
      </div>}
    {error && (!keepPage || needsRecovery) && <p role="alert" className="error-text">{error.text}</p>}
    {!plan.valid && <p role="status">{t('请输入有效页码，每次最多拆分 1,200 张原页。', 'Enter valid source page numbers and choose up to 1,200 spreads.')}</p>}
    {preparation && <div className="spread-progress">
      <Loader value={preparation.done} max={preparation.total} phase={preparation.phase}>
        {t('正在本机准备阅读页…', 'Preparing reading pages on this device…')}</Loader>
      <Button onClick={() => job.current?.abort()}>{t('停止', 'Stop')}</Button></div>}
    <div className="dialog-actions spread-actions">
      <span role="status" className="spread-amount">{amount}</span>
      <Button onClick={output ? () => { setOutput(null); setReady(false); setError(null); focusPrepare(); } : close} disabled={saving}>
        {output ? t('返回调整', 'Back to settings') : t('关闭', 'Close')}</Button>
      {output && onReadCopy && <Button icon={BookOpen} disabled={!ready || busy} onClick={() => save(true)}>{t('打开拆分副本', 'Open split PDF')}</Button>}
      {output ? <Button icon={ArrowDownToLine} variant="primary" disabled={!ready || busy} onClick={() => save(false)}>
        {t('下载拆分 PDF', 'Download split PDF')}</Button> :
      needsRecovery ? <Button ref={keepPageRef} variant="primary" disabled={busy} onClick={() => {
        setActive(keepPage); include(keepPage, false); focusSourceCheck();
      }}>{t('保留此页原样', 'Keep original page')}</Button> :
        <Button ref={prepareRef} icon={Scissors} variant="primary" disabled={busy || !opened || !plan.valid || !plan.selected.length}
          onClick={prepare}>{t('核对拆分结果', 'Review split PDF')}</Button>}
    </div>
  </>;
}
