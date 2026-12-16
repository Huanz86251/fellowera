import { useState } from 'react';
import { ArrowDownToLine, Check, ExternalLink, ScanSearch } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, number, useFocusRequest } from '../shared/ui.jsx';
import { runPdfTask } from './pdf-task-client.js';
import { cellHeaderDraft, tableHeaderChoices } from './preflight-table-grid.js';
import { qpdfRuntimeUrl } from './qpdf-runtime.js';
import { usePdfCopyOperation } from './usePdfCopyOperation.js';

const draftKey = ({ kind, id }) => kind + ':' + id;
const formats = {
  descriptions: ['described', 'descriptions-copy'],
  order: ['ordered', 'reading-order-copy'],
  tables: ['headers', 'table-headers-copy'],
};

export function usePreflightEdits({ source, file, filename, makeWorker, report, openCopy, apply, mode = 'descriptions' }) {
  const { t } = useLanguage();
  const [drafts, setDrafts] = useState(() => new Map());
  const [result, setResult] = useState(null);
  const { busy, error, setError, run, stop } = usePdfCopyOperation(source.signal);
  const [verified, focusVerified] = useFocusRequest();
  const readingOrder = mode === 'order';
  const tableHeaders = mode === 'tables';
  const counts = { figure: 0, field: 0, widget: 0, order: readingOrder ? drafts.size : 0, tableCells: tableHeaders ? drafts.size : 0 };
  let invalid = false;
  for (const { kind, description } of mode === 'descriptions' ? drafts.values() : []) {
    counts[kind]++;
    if (!description.trim()) invalid = true;
  }
  const [suffix, action] = formats[mode];
  const name = filename.replace(new RegExp('(?:\\.' + suffix + ')?\\.pdf$', 'i'), '') + '.' + suffix + '.pdf';

  function store(key, change) {
    setDrafts((previous) => {
      const next = new Map(previous);
      if (change) next.set(key, change);
      else next.delete(key);
      return next;
    });
    setResult(null);
  }

  function edit(entry, description) {
    store(draftKey(entry), description === entry.description ? null :
      { kind: entry.kind, id: entry.id, before: entry.description, description });
  }

  function reorder(group, slots) {
    store(group.id, slots.every((slot, index) => slot === index) ? null : { id: group.id, path: group.path, slots });
  }

  function editTable(table, updates) {
    setDrafts((previous) => {
      const next = new Map(previous);
      for (const { cell, patch } of updates) {
        const choice = cellHeaderDraft({ ...cell, ...next.get(cell.path) }, patch);
        if (choice.role === cell.role && choice.scope === cell.scope &&
          JSON.stringify(tableHeaderChoices(choice.headers)) === JSON.stringify(tableHeaderChoices(cell.headers))) next.delete(cell.path);
        else next.set(cell.path, { table: table.path, path: cell.path, id: cell.id, ...choice });
      }
      return next;
    });
    setResult(null);
  }

  function prepare() {
    if (!file || invalid || !drafts.size || result) return;
    return run('prepare', async (signal) => {
      const changes = [...drafts.values()].map((draft) => tableHeaders ? { ...draft, headers: tableHeaderChoices(draft.headers) } :
        readingOrder ? draft : { ...draft, description: draft.description.trim() });
      const ready = await runPdfTask(makeWorker, 'The PDF verification stopped.', action,
        { file, original: source.file, changes, engine: qpdfRuntimeUrl() }, signal);
      if (ready.status !== 'ready') throw new Error('unverified');
      setResult({ file: new File([ready.bytes], name, { type: 'application/pdf' }), counts: ready.counts });
      focusVerified();
    });
  }

  function download() {
    if (!result) return;
    return run('download', async (signal) => {
      await saveCopy(name, result.file.size, () => result.file, signal);
      if (!signal.aborted) report(t('已下载核对后的 PDF 副本。', 'Downloaded the checked PDF copy.'));
    });
  }

  return { getDraft: (entry) => drafts.get(draftKey(entry)), orderFor: (group) => drafts.get(group.id)?.slots,
    cellDrafts: drafts, editTable,
    counts, total: drafts.size, edit, reorder, readingOrder, tableHeaders, invalid, busy, error,
    stop, result, verified, prepare, download, open: openCopy && ((page) => result && run('open', () => openCopy(result.file, false, page))),
    apply: apply && ((page) => result && run('apply', (signal) => apply(result.file, file.size, page, result.counts, signal,
      () => setError('apply')))),
  };
}

function verifiedMessage({ figure = 0, field = 0, widget = 0, order = 0, tableCells = 0 }, t) {
  if (order) return t('已核对阅读顺序', 'Reading order verified');
  if (tableCells) return t('已核对表头关联', 'Table headers verified');
  const total = number(figure + field + widget);
  if ([figure, field, widget].filter(Boolean).length > 1) return t('已核对 ' + total + ' 条说明', total + ' descriptions verified');
  if (widget) return t('已核对 ' + total + ' 条控件说明',
    total + (widget === 1 ? ' control description verified' : ' control descriptions verified'));
  if (field) return t('已核对 ' + total + ' 条字段说明',
    total + (field === 1 ? ' field description verified' : ' field descriptions verified'));
  return t('已核对 ' + total + ' 条插图说明',
    total + (figure === 1 ? ' figure description verified' : ' figure descriptions verified'));
}

export function PreflightEditActions({ edits, page }) {
  const { t } = useLanguage();
  if (!edits.total && !edits.error) return null;
  const { busy, result, total } = edits;
  const pending = edits.tableHeaders ? t('已调整 ' + number(total) + ' 个表格单元格',
    number(total) + (total === 1 ? ' table cell changed' : ' table cells changed')) :
    edits.readingOrder ? t('已调整 ' + number(total) + ' 组阅读顺序',
    number(total) + (total === 1 ? ' reading group changed' : ' reading groups changed')) : edits.counts.field || edits.counts.widget
    ? t('已编辑 ' + number(total) + ' 条说明', number(total) + (total === 1 ? ' edited description' : ' edited descriptions'))
    : t('已编辑 ' + number(total) + ' 幅插图', number(total) + (total === 1 ? ' edited figure' : ' edited figures'));
  return <footer className="figure-description-actions">
    <div aria-live="polite">
      {busy === 'prepare' ? <Loader>{t('正在生成并核对 PDF 副本…', 'Preparing and checking the PDF copy…')}</Loader> : result ?
        <p ref={edits.verified} tabIndex={-1}><Check size={16} aria-hidden="true" />{verifiedMessage(result.counts, t)}</p> :
        <p>{pending}</p>}
      {edits.error && <p className="error-text" role="alert">{edits.tableHeaders ?
        t('无法核对表头关联。草稿已保留，可以重试。', 'Could not verify the table headers. Your draft is available to retry.') : edits.readingOrder ?
        t('无法核对阅读顺序。草稿已保留，可以重试。', 'Could not verify the reading order. Your draft is available to retry.') :
        t('无法完成说明操作。你可以再次尝试。', 'The description operation could not finish. Try again.')}</p>}
    </div>
    <div className="figure-description-buttons">
      {busy === 'prepare' ? <Button onClick={edits.stop}>{t('停止生成', 'Stop preparation')}</Button> : result ? <>
        {edits.open && <Button icon={ExternalLink} disabled={Boolean(busy)} onClick={() => edits.open(page)}>{t('打开已核对的副本', 'Open checked copy')}</Button>}
        {edits.apply && <Button disabled={Boolean(busy)} onClick={() => edits.apply(page)}>{t('应用到编辑器', 'Apply to editor')}</Button>}
        <Button icon={ArrowDownToLine} variant="primary" disabled={Boolean(busy)} onClick={edits.download}>{t('下载 PDF 副本', 'Download PDF copy')}</Button>
      </> : <Button icon={ScanSearch} variant="primary" disabled={edits.invalid || !total || Boolean(busy)}
        onClick={edits.prepare}>{t('核对修改后的副本', 'Check edited copy')}</Button>}
    </div>
  </footer>;
}
