import { useId, useRef, useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';
import { Button } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { readMatrixClipboard, tableClipboard } from './clipboardTable.js';
import { readWorksheetDrop, useWorksheetRange, WorksheetRangeFields, worksheetFileTypes } from './WorksheetRangeFields.jsx';

export function useMatrixData(intake) {
  const [draft, setDraft] = useState(intake?.paste);
  const [file, setFile] = useState(intake?.file);
  const [dropIssue, setDropIssue] = useState(intake?.issue);
  const [pasteAsLatex, setPasteAsLatex] = useState(false);
  const [workbookAsLatex, setWorkbookAsLatex] = useState(false);
  const worksheet = useWorksheetRange(file);

  function chooseWorkbook(input) {
    setFile(input);
    setDropIssue(null);
    setWorkbookAsLatex(false);
  }

  function paste(event) {
    if (file) return false;
    const next = readMatrixClipboard(tableClipboard(event.clipboardData));
    if (!next?.rows && !next?.issue) return false;
    event.preventDefault();
    setDraft(next);
    setDropIssue(null);
    return true;
  }

  function drop(event) {
    const next = readWorksheetDrop(event);
    if (!next) return false;
    if (next.file) chooseWorkbook(next.file);
    else setDropIssue(next.issue);
    return Boolean(next.file);
  }

  return { file, draft, worksheet, dropIssue, paste, drop, chooseWorkbook, setDraft,
    rows: file ? worksheet.rows : draft?.rows, issue: file ? null : draft?.issue,
    asLatex: file ? workbookAsLatex : pasteAsLatex, setAsLatex: file ? setWorkbookAsLatex : setPasteAsLatex };
}

export function MatrixDropIssue({ data }) {
  const { t } = useLanguage();
  return data.dropIssue && <p className="error-text" role="status">
    {t('请一次拖入一个工作簿。', 'Drop one workbook at a time.')}</p>;
}

export function MatrixDataFields({ data, pasteRef, sheetRef, openRef, focusClipboard }) {
  const { t } = useLanguage();
  const filePicker = useRef(null);
  const pasteId = useId();
  const { file, worksheet, draft, asLatex, setAsLatex, chooseWorkbook, setDraft } = data;

  return <>
    <input type="file" hidden ref={filePicker} accept={worksheetFileTypes} onChange={(event) => {
      const [input] = event.target.files;
      if (input) chooseWorkbook(input);
      event.target.value = '';
    }} />
    <div className="latex-matrix-intake">
      {file ? <strong title={file.name}>{file.name}</strong> : <label htmlFor={pasteId}>{t('表格选区', 'Cell range')}</label>}
      <Button ref={openRef} icon={FileSpreadsheet} onClick={() => filePicker.current?.click()}>
        {file ? t('更换工作簿', 'Change workbook') : t('打开工作簿', 'Open workbook')}
      </Button>
    </div>
    {file ? <>
      <WorksheetRangeFields state={worksheet} sheetRef={sheetRef} />
      <Button className="latex-matrix-clipboard" onClick={() => { chooseWorkbook(null); focusClipboard?.(); }}>
        {t('使用剪贴板', 'Use clipboard')}
      </Button>
    </> : <textarea ref={pasteRef} id={pasteId} rows={2} value={draft?.text ?? ''} maxLength={18000}
      autoCapitalize="off" spellCheck={false} placeholder={t('在这里粘贴 Excel 选区或 CSV、TSV', 'Paste an Excel range, CSV or TSV')}
      onChange={(event) => setDraft(readMatrixClipboard({ text: event.target.value }, true))} />}
    <label className="latex-checkbox"><input type="checkbox" checked={asLatex} onChange={(event) => setAsLatex(event.target.checked)} />
      {t('按 LaTeX 解释单元格', 'Interpret cells as LaTeX')}
    </label>
  </>;
}
