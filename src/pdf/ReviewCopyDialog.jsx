import { useMemo, useState } from 'react';
import { ArrowDownToLine, FileCheck2 } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, DiagnosticDetails, Dialog, Loader, Pagination, useFocusRequest } from '../shared/ui.jsx';
import { DeliveryComparison } from './DeliveryComparison.jsx';
import { reviewSearchText } from './review-search.js';
import { reviewCopyLabel, reviewSummaryCopy } from './review-copy-labels.js';
import { usePdfCopySource } from './usePdfCopySource.js';
import './fixed-form.css';
import './review-copy.css';

const size = 12;
const labels = { section: ['审阅副本对照', 'Review copy comparison'], copy: ['审阅副本', 'Review copy'],
  divider: ['原件与审阅副本的分界', 'Original and review copy divider'] };
const reasons = {
  appearance: ['无法核对页面外观。', 'The saved appearance could not be verified.'],
  placement: ['此标记随视图变化。', 'Its placement depends on the viewer.'],
  'print-only': ['此标记包含仅在打印时显示的部分。', 'Part of this mark is visible only when printed.'],
  relationship: ['此标记的讨论关系需保留。', 'Its annotation relationships need to stay intact.'],
  structure: ['辅助阅读标签需保留。', 'Its accessibility references need to stay intact.'],
  action: ['保留此标记所含的动作。', 'This mark contains an action to preserve.'],
  layer: ['此标记或讨论位于隐藏或无法核对的图层。', 'A mark or reply is in a hidden or unverifiable layer.'],
};
const protection = {
  encrypted: ['请使用未加密的副本来制作审阅副本。', 'Use an unencrypted PDF to create a review copy.'],
  signed: ['请保留带数字签名的原件，以便验证签名。', 'Keep the original PDF to preserve its digital signature.'],
  xfa: ['此 PDF 使用 XFA。请保留原件。', 'Keep the original PDF with its XFA form.'],
  'too-large': ['超出本机处理审阅副本的文件或批注数量上限。', 'This PDF exceeds the local file size or annotation limit.'],
};

export function ReviewCopyDialog({ filename, page, pages, source, reader, loadFile, close, report, encrypted }) {
  const { t, language, locale, direction, formatNumber } = useLanguage();
  const [selected, setSelected] = useState(new Set());
  const [allDiscussions, setAllDiscussions] = useState(false);
  const [query, setQuery] = useState('');
  const [currentPageOnly, setCurrentPageOnly] = useState(false);
  const [offset, setOffset] = useState(0);
  const [output, setOutput] = useState(null);
  const [ready, setReady] = useState(false);
  const [building, setBuilding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [operation, setOperation] = useState('inspect');
  const [summaryIssue, setSummaryIssue] = useState(null);
  const [focusRef, focusComparison] = useFocusRequest();
  const [summaryRef, focusSummaryIssue] = useFocusRequest();
  const { scan, original, error, setError, request } = usePdfCopySource({ encrypted, source, loadFile,
    createWorker: () => new Worker(new URL('./review-copy.worker.js', import.meta.url), { type: 'module' }),
    onReady: ({ marks }) => setSelected(new Set(marks.filter(({ reason }) => !reason).map(({ id }) => id))),
  });
  const marks = scan?.marks;
  const shown = useMemo(() => {
    const filter = reviewSearchText(query, locale);
    return marks?.filter((mark) => (!currentPageOnly || mark.page === page) &&
      (!filter || [mark.label, mark.author, mark.snippet, t(...reviewCopyLabel(mark.kind))]
        .some((value) => reviewSearchText(value, locale).includes(filter)))) ?? [];
  }, [marks, query, currentPageOnly, page, locale, t]);
  const choice = useMemo(() => marks?.filter(({ id }) => selected.has(id)) ?? [], [marks, selected]);
  const threads = allDiscussions ? scan?.threads ?? 0 : choice.filter(({ notes }) => notes > 0).length;
  const summaryThreads = output?.threads ?? threads;
  const affected = new Set(summaryIssue?.affected);
  const affectedMarks = summaryIssue ? choice.filter(({ id }) => affected.has(id)) : [];
  const busy = building || saving;

  function resetResult() {
    setOutput(null);
    setReady(false);
    setError('');
    setSummaryIssue(null);
  }

  function select(next) { setSelected(next); resetResult(); }

  async function prepare(retainUnsupported = false) {
    if ((!selected.size && !threads) || busy || !request.current) return;
    const { worker, signal } = request.current;
    resetResult();
    setOperation('prepare');
    setBuilding(true);
    try {
      const result = await worker.call('fix', { selected: [...selected], allDiscussions, language,
        summaryCopy: reviewSummaryCopy(t, locale), retainUnsupported, base: document.baseURI });
      signal.throwIfAborted();
      if (result.status === 'summary-unsupported') {
        setSummaryIssue(result);
        focusSummaryIssue();
        return;
      }
      if (result.status !== 'ready' || !result.bytes) throw new Error('A verified review copy could not be prepared.');
      const retained = new Set(result.retainedMarks);
      const fixed = choice.filter(({ id }) => !retained.has(id));
      const first = fixed.find((item) => item.page === page) ?? fixed[0];
      setOutput({ fixed: result.fixed, summaryPages: result.summaryPages, threads: result.threads,
        retainedDiscussions: result.retainedDiscussions, file: new Blob([result.bytes], { type: 'application/pdf' }),
        page: first?.page ?? pages + 1 });
      focusComparison();
    } catch (issue) { if (!signal.aborted) setError(issue.message); }
    finally { if (!signal.aborted) setBuilding(false); }
  }

  async function download() {
    if (!output || !ready || busy) return;
    const { signal } = request.current;
    const name = filename.replace(/(?:\.review-copy)?\.pdf$/i, '') + '.review-copy.pdf';
    setError('');
    setOperation('save');
    setSaving(true);
    try {
      const status = await saveCopy(name, output.file.size, () => output.file, signal);
      if (!signal.aborted) report(status === 'written' ? t('已保存审阅副本。', 'Saved the review copy.') :
        t('已请求下载 {name}。请查看浏览器的下载列表。', 'Download requested for {name}. Check your browser downloads.', { name }));
    } catch (issue) { if (!signal.aborted && issue.name !== 'AbortError') setError(issue.message); }
    finally { if (!signal.aborted) setSaving(false); }
  }

  const count = marks?.length ?? 0;
  const message = protection[scan?.status];
  const title = t('制作审阅副本', 'Create review copy');
  return <Dialog className="fixed-form-dialog review-copy-dialog" wide title={title} dir={direction} dismiss={close}
    description={t('把选中的标记写进 PDF 页面，并将相关讨论放到末尾的可打印摘要中。',
      'Put selected marks on the PDF pages and carry their discussions into a printable summary at the end.') }>
    {!scan && !error && <Loader>{t('正在本机读取批注…', 'Checking annotations on this device…')}</Loader>}
    {message && <p className="fixed-form-note" role="status">{t(...message)}</p>}
    {scan?.status === 'ready' && !count && !scan.threads && <p className="fixed-form-note" role="status">
      {t('这份 PDF 没有可固定的标记或可读取的讨论。', 'This PDF has no marks to fix or discussions to summarize.')}</p>}
    {scan?.status === 'ready' && Boolean(count || scan.threads) && <div className={'fixed-form-layout' + (output ? ' with-comparison' : '')}>
      <section className="fixed-form-choices" aria-label={t('要固定的标记', 'Marks to fix')}>
        {count > 0 && <>
          <div className="fixed-form-selection">
            <strong aria-live="polite">{t('已选标记（{selected} / {total}）', 'Marks selected ({selected} of {total})',
              { selected: formatNumber(choice.length), total: formatNumber(count) })}</strong>
            <div className="fixed-form-bulk">
              <Button disabled={busy || !shown.some((mark) => !mark.reason && !selected.has(mark.id))}
                onClick={() => select(new Set([...selected, ...shown.filter(({ reason }) => !reason).map(({ id }) => id)]))}>
                {t('选中列表中的标记', 'Select listed marks')}</Button>
              <Button disabled={busy || !selected.size} onClick={() => select(new Set())}>{t('清空选择', 'Clear selection')}</Button>
            </div>
          </div>
          {count > 6 && <div className="review-copy-filters">
            <input type="search" className="fixed-form-filter" value={query} aria-label={t('查找标记', 'Find marks')}
              placeholder={t('搜索正文、类型或作者', 'Find by text, type or author')} onChange={(event) => { setQuery(event.target.value); setOffset(0); }} />
            {pages > 1 && <label className="check-label"><input type="checkbox" checked={currentPageOnly}
              onChange={(event) => { setCurrentPageOnly(event.target.checked); setOffset(0); }} />{t('只看当前页', 'Current page only')}</label>}
          </div>}
          <div className="fixed-form-list">
            {shown.slice(offset, offset + size).map((mark) => {
              const kind = t(...reviewCopyLabel(mark.kind));
              const label = mark.label || kind;
              return <label className="fixed-form-row" key={mark.id}>
                <input type="checkbox" aria-label={label} checked={selected.has(mark.id)} disabled={busy || Boolean(mark.reason)}
                  onChange={(event) => { const next = new Set(selected); if (event.target.checked) next.add(mark.id); else next.delete(mark.id); select(next); }} />
                <span className="fixed-form-value">
                  <strong dir="auto">{label}</strong>
                  <span dir="auto" title={mark.snippet}>{[mark.snippet && mark.snippet !== label ? mark.snippet : '', mark.author].filter(Boolean).join(' · ') || kind}</span>
                  {mark.reason ? <small>{t(...reasons[mark.reason])}</small> :
                    mark.rebuilt && <small>{t('将根据原标记的位置重新绘制。', 'Will redraw from the original mark geometry.')}</small>}
                </span>
                <small>{t('第 {page} 页', 'Page {page}', { page: formatNumber(mark.page) })}</small>
              </label>;
            })}
            {!shown.length && <p className="muted">{t('没有匹配的标记。', 'No marks match.')}</p>}
          </div>
          {shown.length > size && <Pagination offset={offset} total={shown.length} size={size} onChange={setOffset} countLabel={t('标记', 'marks')} />}
        </>}
        {scan.threads > 0 && <label className="review-copy-discussions check-label">
          <input type="checkbox" checked={allDiscussions} disabled={busy} onChange={(event) => { setAllDiscussions(event.target.checked); resetResult(); }} />
          {t('附上全部可读取的讨论', 'Include all readable discussions')}
        </label>}
        {summaryThreads > 0 && <p className="muted">{t('链接摘要中的讨论（{count}）', 'Discussions in the linked summary ({count})',
          { count: formatNumber(summaryThreads) })}</p>}
        {choice.some(({ screenOnly }) => screenOnly) && <p className="muted">{t('选中后，原本只在屏幕显示的标记也会打印。',
          'Selected screen-only marks will also appear when the copy is printed.')}</p>}
      </section>
      {output && <section className="fixed-form-result">
        <div className="fixed-form-note" role="status">
          <p>{t('已固定标记（{fixed}） · 摘要页（{pages}）', 'Fixed marks ({fixed}) · Summary pages ({pages})',
            { fixed: formatNumber(output.fixed), pages: formatNumber(output.summaryPages) })}</p>
          {output.retainedDiscussions > 0 && <p>{t('副本中受影响的标记和讨论仍可编辑。', 'Affected marks and discussions remain interactive in the copy.')}</p>}
        </div>
        <DeliveryComparison original={original} copy={output.file} reader={reader} signal={source.signal} pages={pages} copyPages={pages + output.summaryPages}
          initialPage={output.page} ready={setReady} labels={labels} focusRef={focusRef} />
      </section>}
    </div>}
    {summaryIssue && <section className="fixed-form-note review-copy-recovery" ref={summaryRef} tabIndex={-1} role="alert">
      <p>{t('部分讨论包含摘要字体无法显示的文字。', 'Some discussions use text that cannot be drawn in the summary.')}</p>
      <p>{t('受影响的标记（{marks}） · 讨论（{threads}）', 'Affected marks ({marks}) · Affected discussions ({threads})',
        { marks: formatNumber(affectedMarks.length), threads: formatNumber(summaryIssue.discussions) })}</p>
      {affectedMarks.length > 0 && <ul>{affectedMarks.slice(0, 4).map((mark) =>
        <li key={mark.id} dir="auto">{mark.label || t(...reviewCopyLabel(mark.kind))}</li>)}</ul>}
      {!summaryIssue.canContinue && <p>{t('其余选择无法生成副本。请选择其他标记后继续。',
        'There are no other selected items to prepare. Choose other marks to continue.')}</p>}
    </section>}
    {building && <Loader>{t('正在生成并核对审阅副本…', 'Creating and checking the review copy…')}</Loader>}
    {error && <div><p className="error-text" role="alert">{operation === 'save' ? t('无法保存审阅副本。', 'Could not save the review copy.') :
      operation === 'prepare' ? t('无法生成审阅副本。', 'Could not prepare the review copy.') :
        t('无法检查 PDF 批注。', 'Could not inspect the PDF annotations.')}</p>
      <DiagnosticDetails label={t('技术细节', 'Technical details')} message={error} /></div>}
    <div className="dialog-actions">
      <Button onClick={close}>{t('关闭', 'Close')}</Button>
      {summaryIssue?.canContinue && <Button icon={FileCheck2} variant="primary" disabled={busy} onClick={() => prepare(true)}>
        {t('保留受影响的讨论并继续', 'Keep affected discussions interactive and continue')}</Button>}
      {!output && !summaryIssue && scan?.status === 'ready' && Boolean(count || scan.threads) &&
        <Button icon={FileCheck2} variant="primary" disabled={busy || !selected.size && !threads} onClick={() => prepare()}>
          {t('生成审阅副本', 'Prepare review copy')}</Button>}
      {output && <Button icon={ArrowDownToLine} variant="primary" disabled={busy || !ready} onClick={download}>
        {t('下载审阅副本', 'Download review copy')}</Button>}
    </div>
  </Dialog>;
}
