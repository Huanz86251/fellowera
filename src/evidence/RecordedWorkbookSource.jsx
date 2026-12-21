import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader } from '../shared/ui.jsx';
import { coordinates } from '../spreadsheet/cells.js';
import { workbookInputAccept } from '../spreadsheet/format.js';
import { WorksheetOriginalGrid } from './WorksheetEvidence.jsx';
import { openEvidenceWorkbook, readEvidenceTable, sourceDigest } from './workbooks.js';

function matchesExcerpt(rows, table) {
  const top = table.rows[0].row;
  return (rows ?? []).flat().every(({ cell, value }) => {
    const point = coordinates(cell);
    if (!point) return false;
    const actual = table.rows[point.row - top]?.cells[point.col - table.left];
    return actual !== undefined && (actual?.text ?? '').slice(0, 230) === value;
  });
}

export function RecordedWorkbookSource({ location, workbookFiles, signal, dismiss }) {
  const { t } = useLanguage();
  const [file, setFile] = useState(() => workbookFiles.get(location.revision));
  const [read, setRead] = useState(null);
  const initialFocus = useRef(null);

  useEffect(() => {
    if (!file) return;
    const control = new AbortController();
    const running = AbortSignal.any([signal, control.signal]);
    setRead(null);
    let workbook;
    async function recover() {
      const digest = await sourceDigest(file, running);
      if ('sha256:' + digest !== location.revision) throw new Error(t(
        '所选文件与记录的工作簿版本不同。请选择同一版原件。', 'This file differs from the recorded workbook revision. Choose the same revision.'));
      // The recorded name preserves the parser and the sheet name for CSV and TSV.
      const recordedFile = new File([file], location.name, { type: file.type, lastModified: file.lastModified });
      workbook = await openEvidenceWorkbook(recordedFile, running);
      const sheets = workbook.info.sheets.flatMap(({ name }, index) => name === location.sheet ? [index] : []);
      if (sheets.length !== 1) throw new Error(t('无法唯一定位记录的工作表。', 'The recorded worksheet could not be located uniquely.'));
      const table = await readEvidenceTable({ ...workbook, digest }, location.range, running, { sheet: sheets[0], header: false });
      running.throwIfAborted();
      workbookFiles.set(location.revision, file);
      setRead({ file, source: { client: workbook.client, info: table.view.info },
        place: { ...location, sheet: table.sheet }, matches: matchesExcerpt(location.rows, table) });
    }
    recover().catch((error) => {
      workbook?.close();
      if (!running.aborted) setRead({ file, error: error.message });
    });
    return () => control.abort();
  }, [file, location, signal, workbookFiles, t]);

  const result = read?.file === file ? read : null;
  return <Dialog wide title={t('复核原始工作簿', 'Verify source workbook')} className="evidence-original pdf-archive-workbook"
    initialFocus={initialFocus} dismiss={dismiss}>
    <p className="pdf-archive-address"><strong>{location.name}</strong><code>{location.sheet}!{location.range}</code></p>
    <label className="field">{t('选择同版工作簿', 'Choose the matching workbook')}
      <input ref={initialFocus} type="file" accept={workbookInputAccept} onChange={(event) => setFile(event.currentTarget.files[0])} />
    </label>
    {file && !result && <Loader>{t('正在核对工作簿版本和单元格…', 'Checking the workbook revision and cells…')}</Loader>}
    {result?.error && <p role="alert" className="error-text"><FailureMessage failure={result.error} /></p>}
    {result?.source && <>
      <p role="status">{t('已核对工作簿版本和范围', 'Workbook revision and range verified')}</p>
      {!result.matches && <p role="alert" className="error-text">{t('随稿值与原件不一致。请检查下面标出的范围。',
        'The carried values differ from the workbook. Inspect the marked range below.')}</p>}
      <WorksheetOriginalGrid source={result.source} location={result.place} />
    </>}
    <div className="dialog-actions"><Button onClick={dismiss}>{t('返回证据记录', 'Back to the evidence note')}</Button></div>
  </Dialog>;
}
