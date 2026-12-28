import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useState } from 'react';
import { Eye } from 'lucide-react';
import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, number, useFocusRequest } from '../shared/ui.jsx';
import { missingFormulaNotice } from '../shared/formula-notice.js';
import { GeneratedPdfPreview } from './GeneratedPdfPreview.jsx';

const loadWriter = createFeatureLoader('workbook-pdf', ['workbookPdf'], () => import('./edit/workbook-pdf.js'));
const sampleRows = 5;

function rangeLabel(address, top, left, bottom, right) {
  const first = address(top, left), last = address(bottom, right);
  return first === last ? first : first + ':' + last;
}

function initialRange({ height, width }, { address, pdfLimits }) {
  const columns = Math.min(width, pdfLimits.columns);
  const rows = Math.min(height, pdfLimits.rows, Math.floor(pdfLimits.cells / columns));
  return rangeLabel(address, 0, 0, rows - 1, columns - 1);
}

function selectionOf(range, info, { readRange, pdfLimits }) {
  if (!info) return { area: null, reason: 'syntax' };
  try {
    const area = readRange(range);
    const rows = area.bottom - area.top + 1, columns = area.right - area.left + 1;
    if (area.bottom >= info.height || area.right >= info.width) return { area: null, reason: 'bounds' };
    if (rows > pdfLimits.rows || columns > pdfLimits.columns || rows * columns > pdfLimits.cells) return { area: null, reason: 'limit' };
    return { area, rows, columns };
  } catch { return { area: null, reason: 'syntax' }; }
}

export function WorksheetSourceReview({ row, workbookCodec, remainingBytes, busy, update }) {
  const { t, formatNumber } = useLanguage();
  const [opened, setOpened] = useState(null), [issue, setIssue] = useState('');
  const [job, setJob] = useState(''), [sample, setSample] = useState(null);
  const [previewFocus, focusPreview] = useFocusRequest();
  const { address, columnName, pdfLimits } = workbookCodec;
  const info = opened?.info;
  const draft = row.worksheetDraft ?? (info && { index: info.index, range: initialRange(info, workbookCodec), header: true, orientation: 'auto' });
  const { area, rows, columns, reason } = selectionOf(draft?.range ?? '', info, workbookCodec);
  const range = area && rangeLabel(address, area.top, area.left, area.bottom, area.right);
  const prepared = row.worksheet;
  const disabled = busy || Boolean(job);
  const switching = job === 'sheet';

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let client;
    setOpened(null);
    setIssue('');
    setJob('');
    setSample(null);
    (async () => {
      client = await workbookCodec.createReader(signal);
      signal.throwIfAborted();
      let info = await client.call('open', { file: row.file });
      if (draft?.index != null && draft.index !== info.index) info = await client.call('sheet', { index: draft.index });
      signal.throwIfAborted();
      if (!info.sheets.some(({ hidden }) => !hidden)) throw new Error(t('没有可用的可见工作表。', 'This file has no visible worksheets.'));
      setOpened({ info, client, signal, stop() { controller.abort(); client.close(); } });
    })().catch((error) => {
      client?.close();
      if (!signal.aborted) setIssue(error.message);
    });
    return () => { controller.abort(); client?.close(); };
  }, [workbookCodec, row.file, row.attempt]);

  useEffect(() => {
    if (!opened || !area || switching) return;
    let active = true;
    const key = opened.info.index + ':' + range;
    opened.client.call('window', { offset: area.top, count: Math.min(rows, sampleRows), left: area.left, columns, physical: true, printRows: rows })
      .then((value) => { if (active && !opened.signal.aborted) setSample({ key, rows: value.rows, missingFormulaCell: value.missingFormulaCell }); })
      .catch(() => {});
    return () => { active = false; };
  }, [opened, range, switching]);

  function change(patch) {
    setIssue('');
    update({ worksheetDraft: { ...draft, ...patch }, worksheet: null });
  }

  async function selectSheet(index) {
    setJob('sheet');
    setSample(null);
    setIssue('');
    update({ worksheet: null });
    try {
      const info = await opened.client.call('sheet', { index });
      opened.signal.throwIfAborted();
      update({ worksheetDraft: { ...draft, index, range: initialRange(info, workbookCodec) } });
      setOpened({ ...opened, info });
    } catch (error) { if (!opened.signal.aborted) setIssue(error.message); }
    finally { if (!opened.signal.aborted) setJob(''); }
  }

  function restart() {
    opened?.stop();
    update({ attempt: row.attempt + 1 });
  }

  async function preview(event) {
    event.preventDefault();
    if (disabled || !range || prepared) return;
    setIssue('');
    setJob('preview');
    try {
      const { signal, client } = opened;
      const data = await client.call('convert', { format: 'pdf', scope: 'range', range, header: draft.header });
      signal.throwIfAborted();
      const { workbookPdf } = await loadWriter(signal);
      const { blob, total } = await workbookPdf({ ...data, orientation: draft.orientation }, signal);
      signal.throwIfAborted();
      if (blob.size > remainingBytes) throw new Error(t('准备好的文件超出 128 MiB，请缩小范围或减少来源文件。',
        'The prepared files exceed 128 MiB. Choose a smaller range or remove a source.'));
      const file = new File([blob], row.file.name, { type: blob.type });
      update({ worksheet: { file, total, sheet: info.sheets[info.index].name, range } });
      focusPreview();
    } catch (error) { if (!opened.signal.aborted) setIssue(error.message); }
    finally { if (!opened.signal.aborted) setJob(''); }
  }

  if (!info) return issue ? <><p role="alert" className="error-text"><FailureMessage failure={issue} /></p>
    <Button onClick={restart} disabled={busy}>{t('重试工作簿', 'Retry workbook')}</Button></> :
    <Loader>{t('正在读取工作表…', 'Reading worksheets…')}</Loader>;

  const shown = sample?.key === info.index + ':' + range ? sample.rows : null;
  return <div className="page-import-worksheet">
    <form className="page-import-worksheet-fields" onSubmit={preview}>
      <label className="field">{t('工作表', 'Worksheet')}
        <select value={draft.index} disabled={disabled} onChange={(event) => { void selectSheet(Number(event.target.value)); }}>
          {info.sheets.map(({ name, hidden }, index) => hidden ? null : <option value={index} key={index}>{name}</option>)}
        </select>
      </label>
      <label className="field">{t('单元格范围', 'Cell range')}
        <input value={draft.range} onChange={(event) => change({ range: event.target.value })} aria-invalid={Boolean(reason)}
          disabled={disabled} placeholder="A1:D20" spellCheck={false} maxLength={30} autoComplete="off" />
      </label>
      <p className="muted">{t('工作表范围 · {rows} × {columns}。可直接输入任意位置的单元格范围。',
        'Sheet size · {rows} × {columns}. Enter a range anywhere in the sheet.',
        { rows: t('{count} 行', '{count} rows', { count: info.height }, '{count} row'), columns: t('{count} 列', '{count} columns', { count: info.width }, '{count} column') })}</p>
      <p className="muted">{t('打印页用表格版式呈现工作表的显示值。', 'Print pages use a table layout and the worksheet’s displayed values.')}</p>
      {shown && sample.missingFormulaCell && <p role="status" className="error-text">{missingFormulaNotice(t, sample.missingFormulaCell)}</p>}
      {reason && <p role="status" className="error-text">{reason === 'bounds' ?
        t('请选择此工作表范围内的单元格。', 'Choose cells within this worksheet.') : reason === 'limit' ?
          t('最多 {rows} 行、{columns} 列、{cells} 个单元格。宽表格会跨页排版。',
            'Up to {rows} rows, {columns} columns, and {cells} cells. Wide tables continue on more pages.',
            { rows: formatNumber(pdfLimits.rows), columns: formatNumber(pdfLimits.columns), cells: formatNumber(pdfLimits.cells) }) :
          t('请输入单个单元格或范围，例如 A1:D20。', 'Enter a cell or range such as A1:D20.')}</p>}
      <div className="page-import-worksheet-actions">
        <label className="field">{t('工作表纸张方向', 'Worksheet orientation')}
          <select value={draft.orientation} disabled={disabled} onChange={(event) => change({ orientation: event.target.value })}>
            <option value="auto">{t('自动', 'Automatic')}</option>
            <option value="portrait">{t('纵向', 'Portrait')}</option>
            <option value="landscape">{t('横向', 'Landscape')}</option>
          </select>
        </label>
        <label className="page-import-worksheet-header"><input type="checkbox" checked={draft.header} disabled={disabled}
          onChange={(event) => change({ header: event.target.checked })} />
          {t('每页重复所选范围的首行', 'Repeat first row on each page')}</label>
        {job === 'preview' ? <Button onClick={restart}>{t('停止准备工作表', 'Stop preparing worksheet')}</Button> :
          !prepared && <Button icon={Eye} type="submit" disabled={disabled || !area}>{t('预览工作表打印页', 'Preview worksheet pages')}</Button>}
      </div>
    </form>
    {issue && <p role="alert" className="error-text"><FailureMessage failure={issue} /></p>}
    {job && <Loader>{job === 'sheet' ? t('正在切换工作表…', 'Opening worksheet…') : t('正在排版工作表…', 'Laying out worksheet pages…')}</Loader>}
    {!prepared && shown && <div className="page-import-cell-sample">
      <table><caption>{rows > sampleRows ? t('所选 {total} 行的前 {first} 行', 'First {first} of {total} selected rows', { first: sampleRows, total: number(rows) }) :
        t('所选单元格', 'Selected cells')}</caption>
        <thead><tr><th scope="col">{t('行', 'Row')}</th>
          {Array.from({ length: columns }, (_, index) => <th scope="col" key={index}>{columnName(area.left + index)}</th>)}</tr></thead>
        <tbody>{shown.map(({ row, cells }) => <tr key={row}><th scope="row">{number(row + 1)}</th>
          {cells.map((cell, index) => <td key={index} title={cell?.value}>{cell?.value}</td>)}</tr>)}</tbody>
      </table>
    </div>}
    {prepared && <GeneratedPdfPreview file={prepared.file} total={prepared.total} signal={opened.signal} focusRef={previewFocus}
      title={t('工作表打印预览', 'Worksheet print preview')} className="pdf-combine-preview"
      caption={() => prepared.sheet + ' · ' + prepared.range} />}
  </div>;
}
