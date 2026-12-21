import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useState } from 'react';
import { ArrowUpRight, FileSpreadsheet } from 'lucide-react';
import { address, bounds, columnName, readRange } from '../spreadsheet/cells.js';
import { SheetGrid, segmentAt } from '../spreadsheet/SheetGrid.jsx';
import '../spreadsheet/spreadsheet.css';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, useFocusRequest } from '../shared/ui.jsx';
import { openEvidenceWorkbook } from './workbooks.js';
import { worksheetLocation } from './worksheet-scope.js';

function worksheetTitle(location) {
  return location.sheet.name + '!' + location.range;
}

export function worksheetMeasureLabel(measure, t) {
  const labels = {
    rows: ['行（含空行）', 'Rows including blanks'],
    columns: ['列（含空列）', 'Columns including blanks'],
    headerRows: ['声明的表头行', 'Declared header rows'],
    dataRows: ['数据行（含空行）', 'Data rows including blanks'],
    populatedDataRows: ['有值或公式的数据行', 'Data rows with a value or formula'],
    populatedDataColumns: ['数据区有值或公式的列', 'Data columns with a value or formula'],
  };
  return labels[measure] ? t(...labels[measure]) : measure;
}

export function WorksheetExcerpt({ snapshot, location = worksheetLocation(snapshot), open, headingRef }) {
  const { t } = useLanguage();
  const [originalButton, restoreOriginal] = useFocusRequest();
  const area = readRange(location.range);
  const width = snapshot.rows[0]?.cells.length ?? 0;
  const lastColumn = snapshot.left + width - 1;
  const first = Math.max(snapshot.left, area.left - 1);
  const last = Math.min(lastColumn, Math.max(first, area.left) + 3);
  const columns = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const rows = snapshot.rows.filter(({ row }) => row >= area.top - 1 && row <= area.top + 3);
  const truncated = area.bottom > (rows.at(-1)?.row ?? -1) || area.right > last;
  return <section className="evidence-excerpt" aria-label={t('工作表证据', 'Worksheet evidence')}>
    <div className="evidence-excerpt-heading">
      <FileSpreadsheet size={16} aria-hidden="true" />
      <div><strong tabIndex={headingRef ? -1 : undefined} ref={headingRef}>{worksheetTitle(location)}</strong><span dir="auto">{location.name}</span></div>
    </div>
    <div className="evidence-table-scroll"><table className="evidence-sheet-preview" dir="ltr" aria-label={worksheetTitle(location)}>
      <thead><tr><th scope="col">#</th>{columns.map((col) => <th scope="col" key={col}>{columnName(col)}</th>)}</tr></thead>
      <tbody>{rows.map(({ row, cells }) => <tr key={row}><th scope="row">{row + 1}</th>
        {columns.map((col) => {
          const cell = cells[col - snapshot.left];
          const marked = row >= area.top && row <= area.bottom && col >= area.left && col <= area.right;
          return <td key={col} dir="auto" className={marked ? 'marked' : ''} title={cell?.text} aria-label={address(row, col) + ' ' + (cell?.text ?? '')}>
            {cell?.text || '—'}
          </td>;
        })}
      </tr>)}</tbody>
    </table></div>
    {truncated && <p className="muted">{t('缩略预览。打开原件可查看完整范围。', 'Open the original worksheet to see the full range.')}</p>}
    <Button ref={originalButton} icon={ArrowUpRight} onClick={() => open(snapshot, location, restoreOriginal)}>
      {t('打开原始工作表', 'Open original worksheet')}</Button>
  </section>;
}

export function WorksheetOriginalGrid({ source, location }) {
  const area = readRange(location.range);
  const opening = { row: area.top, col: area.left, position: area.top, area, index: location.sheet.index };
  const [selection, setSelection] = useState(opening);
  const [jump, setJump] = useState(() => ({ ...opening, centerRow: true }));
  const [segment, setSegment] = useState(segmentAt(opening.position));
  return <div className="spreadsheet evidence-original-grid">
    <SheetGrid client={source.client} info={source.info} selection={selection} segment={segment} jump={jump}
      physical font={15} pick={(next, extend, reveal) => {
        const anchor = extend ? selection.anchor ?? selection : next;
        setSelection({ ...next, anchor, area: bounds(anchor, next), index: location.sheet.index });
        if (reveal) { setSegment(segmentAt(next.position)); setJump({ ...next }); }
      }} />
  </div>;
}

export function WorksheetOriginal({ snapshot, location, live, signal, dismiss }) {
  const { t } = useLanguage();
  const [source, setSource] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const control = new AbortController();
    const running = AbortSignal.any([control.signal, signal]);
    (async () => {
      if (live?.documentId === location.documentId && live.info.index === location.sheet.index &&
          live.info.dataRevision === snapshot.view.dataRevision) return live;
      if (!snapshot.view.file) throw new Error(t('工作簿版本已变化。请重新读取当前范围。', 'The workbook changed. Read the current range again.'));
      const workbook = await openEvidenceWorkbook(snapshot.view.file, running);
      const info = await workbook.client.call('sheet', { index: location.sheet.index });
      return { client: workbook.client, info };
    })().then((workbook) => {
      if (running.aborted) return;
      setSource(workbook);
    }).catch((failure) => {
      if (!running.aborted) setError(failure.message);
    });
    return () => control.abort();
  }, [snapshot, location, signal]);
  return <Dialog wide title={t('原始工作表', 'Original worksheet')} dismiss={dismiss} className="evidence-original">
    <p className="evidence-origin-caption"><strong dir="auto">{location.name}</strong><span>{worksheetTitle(location)}</span></p>
    {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
    {!source && !error && <Loader>{t('正在打开原件…', 'Opening original worksheet…')}</Loader>}
    {source && <WorksheetOriginalGrid {...{ source, location }} key={location.sheet.index + ':' + location.range} />}
    <div className="dialog-actions"><Button onClick={dismiss}>{t('返回证据', 'Back to evidence')}</Button></div>
  </Dialog>;
}
