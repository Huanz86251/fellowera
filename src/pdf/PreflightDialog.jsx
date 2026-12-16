import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, Check, CircleAlert, CircleHelp, Eye, FileText, ListOrdered, ScanSearch } from 'lucide-react';
import { createWorkerClient } from '../data/client.js';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, number, Segmented, useFocusRequest } from '../shared/ui.jsx';
import { DocumentPropertiesDialog } from './DocumentPropertiesDialog.jsx';
import { pageSelection, pastePageRange } from './delivery.js';
import { usePreflightEdits } from './PreflightEdits.jsx';
import { buildPreflightFindings } from './preflight-findings.js';
import { archiveProfiles, accessProfiles, declaredProfile, findPreflightProfile } from './xmp-packet.js';
import { preflightDescription, preflightLabel, preflightReference, preflightStatus } from './preflight-copy.js';
import { makePreflightWorker as makeWorker } from './preflight-client.js';
import { PreflightPageReview } from './PreflightPageReview.jsx';
import { pageRangeText } from './revision-findings.js';
import { runPdfTask } from './pdf-task-client.js';
import { usePdfRequest } from './usePdfValue.js';
import './preflight.css';

const pageLimit = 1200;
const statusIcons = { problem: CircleAlert, review: Eye, limited: CircleHelp, ok: Check };
const defaultProfile = { archive: archiveProfiles[2], access: accessProfiles[0] };
const viewerChecks = new Set(['reading-order', 'contrast', 'figure-description', 'tag-coverage', 'tags', 'field-labels-ua2']);
const editableChecks = { title: 'title', language: 'language', 'display-title': 'displayTitle' };
const initialDescriptionView = { query: '', filter: 'all', id: null, placement: 0 };
function PreflightRow({ row, open, repair, readingOrder, tableHeaders, firstPage, profile, t }) {
  const [expanded, setExpanded] = useState(false);
  const label = preflightLabel(row.id, t);
  const pages = row.pages.slice(0, 6);
  const Icon = statusIcons[row.state];
  const reference = row.state === 'problem' ? preflightReference(row.id, profile) : null;
  const repairField = (row.state === 'problem' || row.state === 'review') && editableChecks[row.id];
  const review = (page) => open({ page, label, figures: row.id === 'figure-description',
    tableHeaders: row.id === 'table-headers' && Boolean(tableHeaders),
    descriptions: row.id === 'field-descriptions' ? 'field' :
      ['widget-descriptions', 'field-labels-ua2'].includes(row.id) ? 'widget' : null,
    missing: ['field-descriptions', 'widget-descriptions'].includes(row.id) });
  return <li className="preflight-finding" data-state={row.state}>
    <div className="preflight-finding-icon"><Icon size={17} aria-hidden="true" /></div>
    <div>
      <h4>{label}</h4>
      <p>{preflightDescription(row, t)}</p>
      {reference && <a className="preflight-reference" href={reference.url} target="_blank" rel="noreferrer">{reference.label}</a>}
      {repair && repairField && <div className="preflight-locations">
        <Button icon={FileText} aria-label={t('修正' + label, 'Fix ' + label.toLowerCase())} onClick={() => repair(repairField)}>
          {t('修正此项', 'Fix this property')}</Button>
      </div>}
      {(pages.length > 0 || viewerChecks.has(row.id)) && <div className="preflight-locations">
        {pages.map((page) => <Button key={page} aria-label={t(label + '，第 ' + number(page) + ' 页', label + ', page ' + number(page))}
          onClick={() => review(page)}>{t('第 ' + number(page) + ' 页', 'Page ' + number(page))}</Button>)}
        {pages.length === 0 && <Button icon={Eye} onClick={() => review(firstPage)}>{t('打开页面预览', 'Open page review')}</Button>}
        {row.id === 'reading-order' && readingOrder && <Button icon={ListOrdered} onClick={readingOrder.open}>
          {t('编辑阅读顺序', 'Edit reading order')}{readingOrder.count > 0 && ` · ${number(readingOrder.count)}`}
        </Button>}
        {row.id === 'table-headers' && tableHeaders && <Button icon={Eye} onClick={() => review(tableHeaders.page)}>
          {t('复核表头关联', 'Review table headers')}{tableHeaders.count > 0 && ` · ${number(tableHeaders.count)}`}
        </Button>}
        {expanded && <label className="preflight-location-select">{t('选择问题所在页', 'Choose an affected page')}
          <select value="" onChange={(event) => review(Number(event.target.value))}>
            <option value="" disabled>{t('选择页码', 'Choose a page')}</option>
            {row.pages.map((page) => <option key={page} value={page}>{t('第 ' + number(page) + ' 页', 'Page ' + number(page))}</option>)}
          </select>
        </label>}
        {!expanded && row.pages.length > pages.length && <Button onClick={() => setExpanded(true)}>
          {t('再显示 ' + number(row.pages.length - pages.length) + ' 页', 'Show ' + number(row.pages.length - pages.length) + ' more pages')}</Button>}
      </div>}
    </div>
  </li>;
}

function FindingSection({ state, rows, open, repair, readingOrder, tableHeaders, firstPage, profile, t }) {
  if (!rows.length) return null;
  const title = t(...preflightStatus[state]) + ' · ' + number(rows.length);
  const list = <ul className="preflight-findings">{rows.map((row) =>
    <PreflightRow key={row.id} row={row} open={open} repair={repair} readingOrder={readingOrder} tableHeaders={tableHeaders}
      firstPage={firstPage} profile={profile} t={t} />)}</ul>;
  return state === 'ok' ? <details className="preflight-section" data-status={state}><summary>{title}</summary>{list}</details> :
    <section className="preflight-section" data-status={state}><h3>{title}</h3>{list}</section>;
}

function inspectionScope(result, total, t) {
  const count = result.pages.length;
  if (!count) return t('文件级检查', 'Document-level checks');
  if (count === total) return t('已检查整份文件 · ' + number(total) + ' 页',
    'Whole document checked · ' + number(total) + (total === 1 ? ' page' : ' pages'));
  const range = pageRangeText(result.pages.map(({ page }) => page));
  return t('已检查第 ' + range + ' 页（共 ' + number(count) + ' / ' + number(total) + ' 页）',
    'Pages checked · ' + range + ' (' + number(count) + ' of ' + number(total) + ')');
}

export function PreflightDialog({ filename, page, pages, source, reader, loadFile, close, encrypted, accessAllowed, editProperties, report,
  openCopy, applyEdits }) {
  const { t } = useLanguage();
  const initialRange = pages === 1 ? '1' : '1-' + Math.min(pages, 200);
  const [range, setRange] = useState(initialRange);
  const [kind, setKind] = useState(null);
  const [profiles, setProfiles] = useState({ archive: 'auto', access: 'auto' });
  const [result, setResult] = useState(null);
  const [target, setTarget] = useState(null);
  const [repair, setRepair] = useState(null);
  const [fieldView, setFieldView] = useState(initialDescriptionView);
  const [widgetView, setWidgetView] = useState(initialDescriptionView);
  const [orderView, setOrderView] = useState(null);
  const [tableView, setTableView] = useState(null);
  const [orderAttempt, setOrderAttempt] = useState(0);
  const [busy, setBusy] = useState(null);
  const [problem, setProblem] = useState(null);
  const job = useRef(null);
  const [checkButton, focusCheckButton] = useFocusRequest();
  const figures = result?.facts.figureReview;
  const fields = result?.facts.fieldReview;
  const widgets = fields?.widgets;
  const tables = result?.facts.tableReview;
  const editOptions = { source, file: result?.file, filename, report, makeWorker, openCopy, apply: applyEdits };
  const edits = usePreflightEdits(editOptions);
  const orderEdits = usePreflightEdits({ ...editOptions, mode: 'order' });
  const tableEdits = usePreflightEdits({ ...editOptions, mode: 'tables' });
  const orderScan = usePdfRequest(orderView && result?.file ? orderAttempt : null, source.signal,
    (signal) => runPdfTask(makeWorker, 'The reading order inspection stopped.', 'reading-order',
      { file: result.file, original: source.file }, signal));
  const canOrder = editProperties && accessAllowed && result?.facts.structure && result.facts.rewritable;

  const metadata = result?.facts.metadata;
  const archive = declaredProfile(metadata, 'archive');
  const access = declaredProfile(metadata, 'access');
  const selected = kind ?? (archive && !access ? 'archive' : 'access');
  const declared = selected === 'archive' ? archive : access;
  const profile = findPreflightProfile(profiles[selected]) ?? declared ?? defaultProfile[selected];
  const rows = result ? buildPreflightFindings({ facts: result.facts, pages: result.pages, profile, accessAllowed }) : [];
  const grouped = Object.fromEntries(Object.keys(preflightStatus).map((key) => [key, rows.filter(({ state }) => state === key)]));
  const reportedPages = result?.facts.total ?? pages;
  const firstPage = result?.pages.find((item) => item.page === page)?.page ?? result?.pages[0]?.page ?? page;
  const figurePage = figures?.records.find((figure) => figure.page === firstPage)?.page ?? figures?.records[0]?.page;
  const fieldPage = fields?.records.length ? firstPage : null;
  const widgetPage = widgets?.records.length ? firstPage : null;
  const tablePage = tables?.records.length && (tables.records.find(({ pages }) => pages.includes(tableView?.page)) ?
    tableView.page : tables.issuePages.find((issue) => tables.records.some(({ pages }) => pages.includes(issue))) ?? tables.records[0].pages[0]);
  const showWidgets = target?.descriptions === 'widget';

  useEffect(() => {
    void check(initialRange);
    return () => { job.current?.abort(); job.current = null; };
  }, []);

  async function check(input) {
    if (job.current) return;
    const numbers = pageSelection(input, pages, pageLimit)?.sort((a, b) => a - b);
    if (!numbers) { setProblem('range'); return; }
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(120_000);
    const signal = AbortSignal.any([source.signal, controller.signal, deadline]);
    job.current = controller;
    setBusy({ checked: 0, total: 0 });
    setProblem(null);
    let worker;
    const stop = () => worker?.close();
    try {
      signal.throwIfAborted();
      worker = createWorkerClient(makeWorker(), 'The PDF delivery check stopped. You can start it again.');
      signal.addEventListener('abort', stop, { once: true });
      const file = result?.file ?? await loadFile();
      signal.throwIfAborted();
      const facts = await worker.call('open', { file, encrypted, checked: numbers, allowReview: Boolean(accessAllowed) });
      signal.throwIfAborted();
      const checked = facts.structureAvailable ? await worker.call('pages', numbers, (value) => {
        if (!signal.aborted) setBusy(value);
      }) : [];
      signal.throwIfAborted();
      setResult({ file, facts, pages: checked });
    } catch {
      if (!controller.signal.aborted && !source.signal.aborted) setProblem(deadline.aborted ? 'timeout' : 'check');
    } finally {
      signal.removeEventListener('abort', stop);
      stop();
      if (job.current === controller) {
        job.current = null;
        if (!source.signal.aborted) setBusy(null);
      }
    }
  }

  function cancel(event) {
    event.preventDefault();
    job.current?.abort();
    job.current = null;
    setBusy(null);
    setProblem('cancelled');
    focusCheckButton();
  }

  function openReview(target) {
    if (target.tableHeaders && tables?.records.some(({ pages }) => pages.includes(target.page))) {
      setTableView((view) => view?.page === target.page ? view : { page: target.page, table: null, cell: null, original: false });
      setTarget(target);
      return;
    }
    const widget = target.descriptions === 'widget';
    const records = (widget ? widgets : fields)?.records;
    const descriptions = target.descriptions && records?.length ? target.descriptions : null;
    if (descriptions && target.missing) {
      const setView = widget ? setWidgetView : setFieldView;
      setView((view) => {
        const previous = records.find((item) => item.id === view.id);
        const retain = previous?.missing && previous.placements[view.placement]?.page === target.page;
        return { ...view, filter: 'missing', id: retain ? view.id : null, placement: retain ? view.placement : 0 };
      });
    }
    setTarget({ ...target, tableHeaders: false, descriptions,
      figures: target.figures && figures?.records.some((record) => record.page === target.page) });
  }

  function closeReview() {
    if (target.order) orderEdits.stop();
    else if (target.tableHeaders) tableEdits.stop();
    else edits.stop();
    setTarget(null);
  }

  function openOrder() {
    setOrderView((view) => view ?? { page: firstPage, group: null, slot: null, original: false });
    setTarget({ page: firstPage, order: true });
  }

  function download() {
    const heading = t('PDF 交付检查', 'PDF delivery check');
    const checked = pageRangeText(result.pages.map((entry) => entry.page));
    const lines = [heading, filename, profile.label, inspectionScope(result, reportedPages, t),
      ...(checked ? [t('已检查页面', 'Pages checked') + ' · ' + checked] : []),
      t('报告列出本机检查的项目。完整标准验证需另行进行。', 'The report covers the checks listed below. Full standards validation is separate.')];
    for (const [status, findings] of Object.entries(grouped)) {
      if (!findings.length) continue;
      lines.push('', t(...preflightStatus[status]));
      for (const row of findings) {
        lines.push(preflightLabel(row.id, t) + ' · ' + preflightDescription(row, t));
        if (row.pages.length) lines.push(t('所在页', 'Pages') + ' · ' + pageRangeText(row.pages));
        const reference = row.state === 'problem' ? preflightReference(row.id, profile) : null;
        if (reference) lines.push(reference.label + ' · ' + reference.url);
      }
    }
    const report = new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
    downloadBlob(report, filename.replace(/\.pdf$/i, '') + t('-交付检查.txt', '-delivery-check.txt'));
  }

  return <>
    <Dialog wide active={!target && !repair} title={t('PDF 交付检查', 'Check PDF delivery')} dismiss={close} className="preflight-dialog">
      <div className="preflight-intro">
        <p dir="auto">{filename}</p>
        <Segmented label={t('检查用途', 'Delivery purpose')} value={selected} onChange={setKind} items={[
          { id: 'access', label: t('无障碍阅读', 'Accessibility') }, { id: 'archive', label: t('长期归档', 'Archiving') },
        ]} />
      </div>
      <form className="preflight-settings" onSubmit={(event) => { event.preventDefault(); void check(range); }}>
        <label>{t('检查标准', 'Profile')}
          <select value={profiles[selected]} onChange={(event) => setProfiles({ ...profiles, [selected]: event.target.value })}>
            <option value="auto">{t('自动选择', 'Auto select')} · {declared?.label ?? defaultProfile[selected].label}</option>
            {(selected === 'archive' ? archiveProfiles : accessProfiles).map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label>{t('检查页码', 'Pages to check')}
          <input value={range} onPaste={pastePageRange} onChange={(event) => setRange(event.target.value)} placeholder="1-8, 12" required />
        </label>
        {busy ? <Button key="cancel" onClick={cancel}>{t('取消检查', 'Cancel check')}</Button> :
          <Button key="check" type="submit" variant="primary" ref={checkButton} icon={ScanSearch}>{t('检查页面', 'Check pages')}</Button>}
      </form>
      {busy && <div className="preflight-progress">
        <Loader max={busy.total} value={busy.checked} progressLabel={t('已检查页面', 'Pages checked')}>
          {t('正在本机检查 PDF…', 'Checking the PDF on this device…')}</Loader>
      </div>}
      {problem && <p role={problem === 'cancelled' ? 'status' : 'alert'} className={problem === 'cancelled' ? 'muted' : 'error-text'}>
        {problem === 'range' ? t('请输入有效范围，如 1-8, 12。一次最多检查 ' + number(pageLimit) + ' 页。',
          'Enter a valid range such as 1-8, 12. Check up to ' + number(pageLimit) + ' pages at a time.') :
          problem === 'timeout' ? t('检查超时。可以缩小页码范围后重试。', 'The check timed out. Try a shorter page range.') :
          problem === 'cancelled' ? t('已取消页面检查。', 'Page check cancelled.') :
          t('无法完成检查，可以重新开始。', 'The check could not finish. You can try again.')}</p>}
      {result && <>
        <div className="preflight-overview">
          <div>
            <strong>{profile.label} · {t('本机检查', 'Local check')}</strong>
            <p>{inspectionScope(result, reportedPages, t)}</p>
            <p className="muted">{t('结果适用于下面列出的检查项。完整标准验证需另行进行。', 'Results apply to the checks listed below. Full standards validation is separate.')}</p>
            {result.facts.limitation === 'size' && <p>{t('此文件超出 128 MiB 的结构检查上限。', 'The file exceeds the 128 MiB structure inspection limit.')}</p>}
            {result.facts.limitation === 'encrypted' && <p>{t('受保护文件可预览。结构检查需要未加密的文件。', 'You can preview this protected file. Structure inspection uses an unencrypted file.')}</p>}
          </div>
          <div className="preflight-overview-actions">
            <Button icon={Eye} onClick={() => setTarget({ page: firstPage })}>{t('预览页面', 'Preview pages')}</Button>
            {selected === 'access' && figurePage && <Button onClick={() => openReview({ page: figurePage, figures: true })}>
              {t('查看插图说明', 'Review figure descriptions')}{edits.counts.figure > 0 && ` · ${number(edits.counts.figure)}`}
            </Button>}
            {selected === 'access' && fieldPage && <Button onClick={() => openReview({ page: fieldPage, descriptions: 'field' })}>
              {t('查看字段说明', 'Review field descriptions')}{edits.counts.field > 0 && ` · ${number(edits.counts.field)}`}
            </Button>}
            {profile.id === 'ua2' && widgetPage && <Button onClick={() => openReview({ page: widgetPage, descriptions: 'widget' })}>
              {t('查看控件说明', 'Review control descriptions')}{edits.counts.widget > 0 && ` · ${number(edits.counts.widget)}`}
            </Button>}
            <Button icon={ArrowDownToLine} onClick={download}>{t('下载检查结果', 'Download check results')}</Button>
          </div>
        </div>
        {selected === 'access' && figures?.overflow && <p className="muted">
          {t('本次检查的插图较多。缩小页码范围可以查看其余插图。', 'This range contains more figures than can be shown at once. Check a shorter range to review the others.')}</p>}
        {selected === 'access' && fields?.overflow && <p className="muted">
          {t('本次检查的字段较多。缩小页码范围可以查看其余字段。', 'Check a shorter page range to review more of its fields.')}</p>}
        {profile.id === 'ua2' && widgets?.overflow && <p className="muted">
          {t('本次检查的控件较多。缩小页码范围可以查看其余控件。', 'Check a shorter page range to review more of its controls.')}</p>}
        <div className="preflight-sections">
          {Object.entries(grouped).map(([state, findings]) =>
            <FindingSection key={state} state={state} rows={findings} open={openReview}
              repair={editProperties && result.facts.rewritable ? setRepair : null}
              readingOrder={canOrder ? { open: openOrder, count: orderEdits.total } : null}
              tableHeaders={tablePage ? { page: tablePage, count: tableEdits.total } : null} firstPage={firstPage} profile={profile} t={t} />)}
        </div>
      </>}
    </Dialog>
    {target && <PreflightPageReview source={source} reader={reader} file={result.file} target={target} total={reportedPages} close={closeReview}
      figures={target.figures ? figures : null} fields={showWidgets ? widgets : target.descriptions === 'field' ? fields : null}
      fieldView={showWidgets ? widgetView : fieldView} updateFieldView={showWidgets ? setWidgetView : setFieldView}
      reading={target.order ? { scan: orderScan, view: orderView, update: setOrderView,
        retry: () => setOrderAttempt((attempt) => attempt + 1) } : null}
      tableHeaders={target.tableHeaders ? { records: tables.records, view: tableView, update: setTableView } : null}
      editable={editProperties && result.facts.rewritable && (!target.tableHeaders || Number(result.facts.version) >= 1.5)}
      edits={target.tableHeaders ? tableEdits : target.order ? orderEdits : edits} />}
    {repair && <DocumentPropertiesDialog filename={filename} source={source} loadFile={() => result.file} encrypted={encrypted}
      focusField={repair} close={() => setRepair(null)} />}
  </>;
}
