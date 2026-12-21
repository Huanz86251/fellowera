import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader } from '../shared/ui.jsx';
import { workbookInputAccept } from '../spreadsheet/format.js';
import { calculate } from './calculation.js';
import { buildLineChart, readChartEvidenceRecord } from './line-chart.js';
import { openEvidenceWorkbook, readEvidenceTable, sourceDigest } from './workbooks.js';

function SavedChartDialog({ signal, dismiss, onReady }) {
  const { t } = useLanguage();
  const [record, setRecord] = useState(null);
  const [tables, setTables] = useState(() => new Map());
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const recordInput = useRef(null);
  const operation = useRef(null);
  useEffect(() => () => operation.current?.abort(), []);

  async function run(description, task) {
    if (operation.current || signal.aborted) return;
    const controller = new AbortController();
    operation.current = controller;
    const running = AbortSignal.any([signal, controller.signal]);
    setPending(description);
    setError('');
    try { await task(running); }
    catch (failure) { if (!running.aborted) setError(failure.message); }
    finally {
      operation.current = null;
      if (!running.aborted) setPending('');
    }
  }

  function openRecord(file) {
    return run(t('正在读取图表记录…', 'Reading the chart record…'), async (running) => {
      const text = await file.text();
      running.throwIfAborted();
      setRecord(readChartEvidenceRecord(JSON.parse(text)));
      setTables(new Map());
    });
  }

  function openSource(ref, file) {
    return run(t('正在核对工作簿版本…', 'Checking the workbook revision…'), async (running) => {
      const digest = await sourceDigest(file, running);
      if ('sha256:' + digest !== ref.revision) {
        throw new Error(t('这份文件的版本与图表记录不同。请选择当时的工作簿。',
          'This file differs from the recorded revision. Select the original workbook.'));
      }
      const source = await openEvidenceWorkbook(file, running);
      try {
        if (source.info.sheets[ref.sheet.index]?.name !== ref.sheet.name) {
          throw new Error(t('记录中的工作表名称和索引与原件不符。', 'The recorded sheet name and index do not match the original.'));
        }
        const snapshot = await readEvidenceTable({ ...source, id: ref.id, digest }, ref.range, running,
          { sheet: ref.sheet.index, header: ref.header });
        setTables((previous) => new Map(previous).set(ref.id, snapshot));
      } finally { source.close(); }
    });
  }

  function rebuild(event) {
    event.preventDefault();
    if (!record || tables.size !== record.sources.length) return;
    void run(t('正在按记录重算图表…', 'Recalculating the chart…'), async (running) => {
      const sheets = record.sources.map(({ id }) => tables.get(id));
      const receipt = calculate(record.plan, sheets);
      buildLineChart(receipt, record.settings);
      running.throwIfAborted();
      onReady({ receipt, sheets, chartSettings: record.settings });
    });
  }

  function choose(event, load) {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) void load(file);
  }

  return <Dialog className="evidence-capture evidence-reopen-chart" title={t('打开已存图表', 'Open saved chart')}
    description={t('选择「下载数据与出处」保存的 JSON，然后选择原始工作簿。图表会按记录的范围和公式重算。',
      'Choose the data and sources JSON and its original workbooks. FellowEra rebuilds the chart from the recorded ranges and formula.')}
    initialFocus={recordInput} dismiss={dismiss}>
    <form onSubmit={rebuild}>
      <label className="evidence-file-picker">{t('选择图表记录', 'Choose a chart record')}
        <input ref={recordInput} type="file" accept=".json" disabled={Boolean(pending)} onChange={(event) => choose(event, openRecord)} />
      </label>
      {record?.sources.map((source) => <fieldset key={source.id} disabled={Boolean(pending)} className="evidence-source-fields">
        <legend>{source.name}</legend>
        <small>{source.sheet.name}!{source.range}</small>
        <small title={source.revision}>{t('版本', 'Revision')} <code>{source.revision.slice(7, 19)}</code></small>
        <label className="evidence-file-picker">{t('选择原始工作簿', 'Choose the original workbook')}
          <input type="file" accept={workbookInputAccept} onChange={(event) => choose(event, (file) => openSource(source, file))} />
        </label>
        {tables.has(source.id) && <small role="status">{t('已核对原始版本', 'Original revision verified')}</small>}
      </fieldset>)}
      {pending && <Loader>{pending}</Loader>}
      {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
      <div className="dialog-actions">
        <Button onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!record || tables.size !== record.sources.length || Boolean(pending)}>
          {t('重建图表', 'Rebuild chart')}</Button>
      </div>
    </form>
  </Dialog>;
}

export function SavedChartEntry({ signal, onReady, disabled, launch, returnFocus }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const dismiss = () => { setOpen(false); returnFocus(); };
  return <>
    <Button ref={launch} icon={FolderOpen} disabled={disabled} onClick={() => setOpen(true)}>
      {t('打开已存图表', 'Open saved chart')}
    </Button>
    {open && <SavedChartDialog signal={signal} dismiss={dismiss} onReady={(result) => { setOpen(false); onReady(result); }} />}
  </>;
}
