import { useEffect, useMemo, useRef, useState } from 'react';
import { Archive, ArrowDownToLine, ArrowLeft, FileSpreadsheet, FileUp } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, DiagnosticDetails, Loader, useFocusRequest } from '../shared/ui.jsx';
import { missingFormulaNotice } from '../shared/formula-notice.js';
import { BatchFillMapping, BatchFillRows } from './BatchFillViews.jsx';
import { DeliveryComparison } from './DeliveryComparison.jsx';
import { autoBatchMapping, batchFormFields, planBatchFill, worksheetColumns } from './batch-fill.js';
import { inspectBatchFillTemplate, makeBatchFillArchive, makeBatchFillSample } from './batch-fill-native.js';
import { pdfBase } from './compression-archive.js';
import { batchFillTitle } from './tool-catalog.js';
import './batch-fill.css';

const templateIssues = { password: ['输入 PDF 打开密码。', 'Enter the PDF opening password.'], signed: ['选择可用于批量填表的未签署模板。', 'Choose an unsigned template for batch filling.'],
  restricted: ['这份 PDF 的权限禁止填写表单。', 'This PDF restricts form filling.'], 'no-fields': ['这份 PDF 没有可回填的字段。', 'This PDF has no writable form fields.'] };
const comparison = { section: ['填表副本预览', 'Filled copy preview'], divider: ['对比模板和副本', 'Compare template and filled copy'], copy: ['填表副本', 'Filled copy'] };
const readFailures = {
  template: ['无法打开 PDF 模板。请选择受支持的可填写 PDF。', 'Could not open the PDF template. Choose a supported fillable PDF.'],
  workbook: ['无法读取表格。请检查文件和所选区域。', 'Could not read the worksheet. Check the file and selected range.'],
  preview: ['无法准备或下载 PDF 预览。', 'Could not prepare or download the PDF preview.'],
  archive: ['无法下载已填副本。请检查所选行后重试。', 'Could not download the filled copies. Review the selected rows and try again.'],
};

function SourceFile({ label, hint, name, accept, choose, disabled, icon }) {
  const input = useRef(null);
  return <div className="batch-fill-source" onDragOver={(event) => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault();
  }} onDrop={(event) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    if (!disabled && event.dataTransfer.files.length === 1) choose(event.dataTransfer.files[0]);
  }}>
    <input ref={input} type="file" hidden aria-label={label} accept={accept} disabled={disabled} onChange={(event) => {
      const file = event.target.files[0];
      event.target.value = '';
      if (file) choose(file);
    }} />
    <Button icon={icon} onClick={() => input.current.click()} disabled={disabled}>{label}</Button>
    <span dir="auto">{name || hint}</span>
  </div>;
}

function defaultRange(info, columnName) {
  return `A1:${columnName(Math.min(127, info.width - 1))}${Math.min(121, info.height)}`;
}

export function BatchFillDialog({ initial, sessionSignal, workbookCodec, close, report }) {
  const { t, direction, formatNumber } = useLanguage();
  const [template, setTemplate] = useState(null);
  const [workbook, setWorkbook] = useState(null);
  const [range, setRange] = useState('');
  const [table, setTable] = useState(null);
  const [mapping, setMapping] = useState(() => new Map());
  const [filename, setFilename] = useState('');
  const [clearEmpty, setClearEmpty] = useState(false);
  const [excluded, setExcluded] = useState(() => new Set());
  const [inspected, setInspected] = useState(null);
  const [outcomes, setOutcomes] = useState(() => new Map());
  const [mode, setMode] = useState('setup');
  const [sample, setSample] = useState(null);
  const [sampleReady, setSampleReady] = useState(false);
  const [activity, setActivity] = useState(initial ? 'template' : null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [stopped, setStopped] = useState(false);
  const operation = useRef(null);
  const lifetime = useRef(null);
  const workbookClient = useRef(null);
  const [passwordInput, focusPassword] = useFocusRequest();
  const [previewFocus, focusPreview] = useFocusRequest();
  const busy = Boolean(activity);
  const fields = useMemo(() => template?.fields ? batchFormFields(template.fields) : [], [template]);
  const columns = useMemo(() => table ? worksheetColumns(table, workbookCodec.columnName) : [], [table, workbookCodec]);
  const rows = useMemo(() => planBatchFill({ template: template?.fields ? template : null, table, mapping,
    filenameColumn: filename, clearEmpty }), [template, table, mapping, filename, clearEmpty]);
  const selected = rows.filter((row) => !row.issues && !excluded.has(row.row));
  const detail = rows.find(({ row }) => row === inspected) ?? rows[0];

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = sessionSignal ? AbortSignal.any([sessionSignal, controller.signal]) : controller.signal;
    if (initial) void loadTemplate(initial);
    return () => { controller.abort(); workbookClient.current?.close(); };
  }, [sessionSignal]);

  function resetReview() {
    setExcluded(new Set()); setInspected(null); setOutcomes(new Map()); setSample(null); setMode('setup');
  }

  function run(type, task) {
    const live = lifetime.current;
    if (!live || live.aborted || operation.current) return;
    const controller = new AbortController();
    const request = { live, controller, signal: AbortSignal.any([live, controller.signal]) };
    operation.current = request;
    setActivity(type); setError(null); setStopped(false);
    return (async () => {
      try { await task(request.signal); }
      catch (issue) {
        if (!live.aborted && controller.signal.aborted) setStopped(true);
        else if (!request.signal.aborted) setError({ label: readFailures[type], detail: issue.message });
      } finally {
        if (operation.current === request) operation.current = null;
        if (!live.aborted) { setActivity(null); setProgress(null); }
      }
    })();
  }

  function loadTemplate(source) {
    return run('template', async (signal) => {
      const input = source.load ? await source.load(signal) : source;
      const next = await inspectBatchFillTemplate(input, signal);
      signal.throwIfAborted();
      setTemplate(next);
      setMapping(autoBatchMapping(next.fields ? batchFormFields(next.fields) : [], columns));
      resetReview();
      if (next.issue === 'password' || next.unlock) focusPassword();
    });
  }

  async function call(client, action, payload, signal) {
    signal.throwIfAborted();
    const stop = () => client.close();
    signal.addEventListener('abort', stop, { once: true });
    try {
      const result = await client.call(action, payload);
      signal.throwIfAborted();
      return result;
    } finally { signal.removeEventListener('abort', stop); }
  }

  function replaceSheet(info, file) {
    setWorkbook({ info, file });
    setRange(defaultRange(info, workbookCodec.columnName));
    setTable(null); setMapping(new Map()); setFilename('');
    resetReview();
  }

  function loadWorkbook(file) {
    return run('workbook', async (signal) => {
      const candidate = await workbookCodec.createReader(signal);
      try {
        const info = await call(candidate, 'open', { file }, signal);
        workbookClient.current?.close();
        workbookClient.current = candidate;
        replaceSheet(info, file);
      } finally { if (workbookClient.current !== candidate) candidate.close(); }
    });
  }

  function queryWorkbook(action, payload, update) {
    return run('workbook', async (signal) => {
      const client = workbookClient.current;
      if (!client || !workbook) return;
      try { update(await call(client, action, payload, signal)); }
      finally {
        if (signal.aborted && !lifetime.current.aborted) {
          workbookClient.current = null;
          setWorkbook(null);
        }
      }
    });
  }

  function changeMapping(name, value) {
    const next = new Map(mapping);
    if (value === '') next.delete(name);
    else next.set(name, Number(value));
    setMapping(next); setOutcomes(new Map());
  }

  function previewRow() {
    return run('preview', async (signal) => {
      const blob = await makeBatchFillSample(template, detail, signal);
      signal.throwIfAborted();
      setSampleReady(false); setSample({ blob, name: detail.name }); setMode('preview'); focusPreview();
    });
  }

  function saveArchive() {
    return run('archive', async (signal) => {
      let results;
      await saveCopy(`${pdfBase(template.file.name)} - filled forms.zip`, template.file.size * selected.length, async () => {
        const archive = await makeBatchFillArchive(template, selected, signal, (index, row) => {
          setProgress({ index, total: selected.length, name: row.name });
        });
        results = archive.results;
        return archive.blob;
      }, signal);
      const passed = results.filter(({ status }) => status === 'Ready').length;
      setOutcomes(new Map(results.map(({ row, status }) => [row, status === 'Ready'])));
      report(t('已下载 {count} 份 PDF。', 'Downloaded {count} PDFs.', { count: formatNumber(passed) }));
      if (passed !== results.length) {
        setError({ label: ['部分行生成失败。请查看批次清单。', 'Some rows failed. Check the batch index.'] });
      }
    });
  }

  return <Dialog title={t(...batchFillTitle)} description={t('选好模板和表格区域，再核对每份副本。', 'Choose a PDF template and worksheet range, then review the copies.')}
    className="batch-fill-dialog" dir={direction} wide dismiss={close}>
    <div hidden={mode !== 'setup'}>
      <div className="batch-fill-sources">
        <section><h3>{t('PDF 模板', 'PDF template')}</h3><SourceFile label={t('选择 PDF 模板', 'Choose PDF template')}
          hint={t('可拖入一份可填写的 PDF', 'Drop a fillable PDF here')} name={template?.file.name} accept=".pdf,application/pdf"
          choose={(file) => loadTemplate({ file })} disabled={busy} icon={FileUp} />
          {template?.issue && <p role="alert" className="error-text">{template.incorrect ? t('密码未解锁模板。', 'Password did not unlock the template.') : t(...templateIssues[template.issue])}</p>}
          {(template?.issue === 'password' || template?.unlock) && <form className="batch-fill-controls" autoComplete="off" onSubmit={(event) => {
            event.preventDefault();
            const password = passwordInput.current.value;
            passwordInput.current.value = '';
            loadTemplate({ file: template.file, password, pending: template.pending });
          }}><label className="field">{template.unlock ? t('PDF 权限密码', 'PDF permissions password') : t('PDF 密码', 'PDF password')}
            <input type="password" ref={passwordInput} disabled={busy} required /></label>
            <Button type="submit" disabled={busy}>{t('解锁模板', 'Unlock template')}</Button></form>}
        </section>
        <section><h3>{t('表格数据', 'Worksheet data')}</h3><SourceFile label={t('选择表格文件', 'Choose worksheet file')}
          hint={t('可拖入 XLSX、CSV 或 TSV', 'Drop XLSX, CSV or TSV here')} name={workbook?.file.name} accept=".xlsx,.csv,.tsv"
          choose={loadWorkbook} disabled={busy} icon={FileSpreadsheet} />
          {workbook && <form className="batch-fill-controls" onSubmit={(event) => {
            event.preventDefault();
            queryWorkbook('readTable', { range, calendar: true }, (data) => {
              setTable({ ...data, range }); setMapping(autoBatchMapping(fields, worksheetColumns(data, workbookCodec.columnName)));
              setFilename(''); resetReview();
            });
          }}>
            <label className="field">{t('工作表', 'Worksheet')}<select aria-label={t('工作表', 'Worksheet')} value={workbook.info.index} disabled={busy}
              onChange={(event) => queryWorkbook('sheet', { index: Number(event.target.value) }, (info) => replaceSheet(info, workbook.file))}>
              {workbook.info.sheets.map(({ name, hidden }, index) => <option key={index} value={index} disabled={hidden}>{name}</option>)}
            </select></label>
            <label className="field">{t('区域（首行是列名）', 'Range (first row has column names)')}
              <input value={range} disabled={busy} onChange={(event) => setRange(event.target.value)} required spellCheck={false} /></label>
            <Button type="submit" disabled={busy}>{t('读取区域', 'Read range')}</Button>
          </form>}
          {table?.range === range && table.missingFormulaCell &&
            <p role="status" className="error-text">{missingFormulaNotice(t, table.missingFormulaCell)}</p>}
        </section>
      </div>
      {fields.length > 0 && columns.length > 0 && <BatchFillMapping fields={fields} columns={columns} mapping={mapping}
        setMapping={changeMapping} auto={() => { setMapping(autoBatchMapping(fields, columns)); setOutcomes(new Map()); }} filename={filename}
        setFilename={(next) => { setFilename(next); setOutcomes(new Map()); }} clearEmpty={clearEmpty}
        setClearEmpty={(next) => { setClearEmpty(next); setOutcomes(new Map()); }} busy={busy} />}
    </div>
    {rows.length > 0 && <div hidden={mode !== 'rows'}><BatchFillRows rows={rows} defaults={template.defaults} excluded={excluded} toggle={(row, include) => {
      const next = new Set(excluded);
      if (include) next.delete(row); else next.add(row);
      setExcluded(next);
    }} inspected={detail} pick={setInspected} outcomes={outcomes} disabled={busy} otherCalculations={template.calculations?.unsupported} /></div>}
    {mode === 'preview' && sample && <DeliveryComparison original={template.file} copy={sample.blob} password={template.password}
      signal={lifetime.current} initialPage={1} pages={template.pages} ready={setSampleReady} labels={comparison}
      focusRef={previewFocus} initialSplit={0} />}
    {busy && <div className="batch-fill-progress"><Loader value={progress?.index} max={progress?.total}>{progress ?
      t('正在生成 {current} / {total}', 'Generating {current} of {total}',
        { current: formatNumber(progress.index + 1), total: formatNumber(progress.total) }) :
      activity === 'preview' ? t('正在生成预览', 'Preparing preview') : t('正在读取文件', 'Reading file')}</Loader>
      {progress && <bdi>{progress.name}</bdi>}</div>}
    {stopped && <p role="status" className="muted">{t('操作已停止，可以继续核对。', 'Stopped. You can continue reviewing.')}</p>}
    {error && <div>
      <p role="alert" className="error-text">{t(...error.label)}</p>
      {error.detail && <DiagnosticDetails label={t('技术详情', 'Technical details')} message={error.detail} />}
    </div>}
    <div className="dialog-actions batch-fill-footer">
      {busy ? <Button onClick={() => operation.current?.controller.abort()}>{t('停止', 'Stop')}</Button> : mode === 'setup' ?
        <Button variant="primary" disabled={!rows.length} onClick={() => setMode('rows')}>{t('核对副本', 'Review copies')}</Button> :
        mode === 'rows' ? <>
          <Button icon={ArrowLeft} onClick={() => setMode('setup')}>{t('返回匹配', 'Back to mapping')}</Button>
          <span className="muted batch-fill-count" aria-live="polite">{t('已选 {count} 项 · {attention} 项需核对',
            '{count} selected · {attention} need review',
            { count: formatNumber(selected.length), attention: formatNumber(rows.filter(({ issues }) => issues).length) })}</span>
          <Button disabled={!detail || detail.issues > 0} onClick={previewRow}>{t('预览此 PDF', 'Preview this PDF')}</Button>
          <Button icon={Archive} variant="primary" disabled={!selected.length} onClick={saveArchive}>{t('下载 PDF ZIP', 'Download PDF ZIP')}</Button>
        </> : <>
          <Button icon={ArrowLeft} onClick={() => { setSample(null); setMode('rows'); }}>{t('返回核对', 'Back to review')}</Button>
          <Button icon={ArrowDownToLine} variant="primary" disabled={!sampleReady} onClick={() =>
            run('preview', (signal) => saveCopy(sample.name, sample.blob.size, () => sample.blob, signal))}>{t('下载此 PDF', 'Download this PDF')}</Button>
        </>}
    </div>
  </Dialog>;
}
