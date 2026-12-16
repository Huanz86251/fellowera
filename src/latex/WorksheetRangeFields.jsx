import { useEffect, useState } from 'react';
import { Button, Loader } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { BrandWait } from '../shared/BrandWait.jsx';
import { createFeatureLoader, FeatureLoadError } from '../shared/feature-module.js';
import { address } from '../spreadsheet/cells.js';
import { bookFormat } from '../spreadsheet/format.js';
import { tableColumnLimit, tableRowLimit, workbookOpenedEvent } from './authoring.js';

const loadWorkbook = createFeatureLoader('workbook', ['openTable', 'tableRange'], () => import('./workbook.js'));
export const worksheetFileTypes = '.xlsx,.csv,.tsv';

export function readWorksheetDrop(event) {
  if (!event.dataTransfer.types.includes('Files')) return null;
  event.preventDefault();
  event.stopPropagation();
  const [file, second] = event.dataTransfer.files;
  return file && !second ? { file } : { issue: 'single' };
}

function starterRange({ height, width }) {
  return 'A1:' + address(Math.min(height, 12) - 1, Math.min(width, 6) - 1);
}

export function useWorksheetRange(file, rowLimit = tableRowLimit, preferred, columnLimit = tableColumnLimit, includeDecimals = false) {
  const preferredSheet = preferred?.sheet;
  const preferredRange = preferred?.range;
  const preferredWhole = preferred?.whole;
  const [attempt, setAttempt] = useState(0);
  const [opening, setOpening] = useState(null);
  const [opened, setOpened] = useState(null);
  const [choice, setChoice] = useState(null);
  const [read, setRead] = useState(null);
  const current = opened?.file === file && opened?.attempt === attempt ? opened : null;
  const selected = choice?.owner === current ? choice : null;
  const result = read?.selection === selected ? read : null;
  const format = file && bookFormat(file.name);
  const typeIssue = file && (!format ? 'format' : ['xls', 'xlsm'].includes(format) ? 'convert' : null);

  useEffect(() => {
    setOpening(null);
    setOpened(null);
    setChoice(null);
    setRead(null);
    if (!file || typeIssue) return;
    const controller = new AbortController();
    const { signal } = controller;
    const openingAttempt = { file, attempt, startedAt: performance.now() };
    let active = true;
    let readingSheet = false;
    setOpening(openingAttempt);
    loadWorkbook(signal).then(async (tool) => {
      const book = await tool.openTable(file, signal, (progress) => {
        if (!active) return;
        readingSheet ||= progress.phase === 'worksheet-open';
        setOpening({ ...openingAttempt, progress, readingSheet });
      });
      if (!active) return;
      document.dispatchEvent(new Event(workbookOpenedEvent));
      setOpening(null);
      const owner = { file, attempt, tool, book };
      setOpened(owner);
      const { index: defaultIndex, sheets } = owner.book.info;
      const named = preferredSheet !== undefined && format === 'xlsx';
      const matching = named ? sheets.findIndex(({ name }) => name === preferredSheet) : defaultIndex;
      const index = named && matching !== sheets.findLastIndex(({ name }) => name === preferredSheet) ? -1 : matching;
      setChoice({ owner, index, text: null });
    }).catch((failure) => {
      if (!active) return;
      setOpening(null);
      setOpened({ file, attempt, failure });
    });
    return () => { active = false; controller.abort(); };
  }, [file, format, typeIssue, attempt, preferredSheet]);

  useEffect(() => {
    if (!selected || selected.index < 0) return;
    let active = true;
    const { owner: { book, tool }, index, text } = selected;
    const timer = setTimeout(async () => {
      let range = text;
      try {
        const sheet = index === book.info.index ? book.info : await book.choose(index);
        if (!active) return;
        range ??= preferredWhole && sheet.height > 0 && sheet.width > 0
          ? 'A1:' + address(sheet.height - 1, sheet.width - 1) : preferredRange ?? starterRange(sheet);
        let area;
        try { area = tool.tableRange(sheet, range, rowLimit, columnLimit); }
        catch {
          setRead({ selection: selected, range, sheet, issue: 'range' });
          return;
        }
        const { rows, decimalCells } = await book.range(index, area, includeDecimals);
        if (active) setRead({ selection: selected, range, sheet, rows, decimalCells });
      } catch (failure) {
        if (active) setRead({ selection: selected, range, failure });
      }
    }, text === null ? 0 : 100);
    return () => { active = false; clearTimeout(timer); };
  }, [selected, rowLimit, preferredRange, preferredWhole, columnLimit, includeDecimals]);

  const height = result?.sheet?.height, width = result?.sheet?.width;
  const fullRange = height > 0 && height <= rowLimit && width > 0 && width <= columnLimit
    ? 'A1:' + address(height - 1, width - 1) : '';
  return {
    sheets: current?.book?.info.sheets,
    index: selected?.index,
    range: selected?.text ?? result?.range ?? '',
    rangeReady: Boolean(result || selected?.text != null),
    rows: result?.rows,
    decimalCells: result?.decimalCells,
    rowLimit, columnLimit,
    fullRange,
    needsSheet: selected?.index === -1,
    pending: Boolean(file && !typeIssue && !current?.failure && !result && selected?.index !== -1),
    opening: opening?.file === file && opening?.attempt === attempt ? opening : null,
    issue: typeIssue || (current?.failure instanceof FeatureLoadError ? 'load' : result?.issue),
    failure: current?.failure || result?.failure,
    select: (index) => setChoice({ owner: current, index, text: null }),
    enter: (text) => setChoice({ ...selected, text }),
    retry: () => setAttempt((previous) => previous + 1),
  };
}

export function WorksheetReadingStatus({ state, label, children }) {
  const { t } = useLanguage();
  if (!state.pending) return null;
  if (state.sheets) return <Loader>{label ?? t('正在读取工作表…', 'Reading worksheet…')}</Loader>;
  const { progress, startedAt, readingSheet } = state.opening ?? {};
  const openingLabel = readingSheet
    ? t('正在打开工作表…', 'Opening worksheet…')
    : t('正在打开工作簿…', 'Opening workbook…');
  return <BrandWait key={startedAt} label={label ?? openingLabel} phase={progress?.phase}
    value={progress?.read} max={progress?.total}>{children}</BrandWait>;
}

export function WorksheetRangeFields({ state, sheetRef, rangeRef }) {
  const { t } = useLanguage();
  const canRetry = state.issue === 'load' || state.failure?.name === 'WorkbookReaderError';
  const messages = {
    load: t('工作簿工具尚未缓存或加载失败。联网后可以重试。', 'Workbook tools could not load. Reconnect and retry.'),
    format: t('请选择 .xlsx、.csv 或 .tsv 文件。', 'Choose an .xlsx, .csv or .tsv file.'),
    convert: t('请先在 Excel 中将此文件另存为 .xlsx。', 'Save this workbook as .xlsx in Excel first.'),
    range: t('请输入工作表内的范围，例如 A1:D10。最多 ' + state.rowLimit + ' 行、' + state.columnLimit + ' 列。',
      'Enter a range inside the worksheet, such as A1:D10. Choose up to ' + state.rowLimit + ' rows and ' + state.columnLimit + ' columns.'),
  };
  const error = messages[state.issue] ?? (canRetry
    ? t('工作簿读取中断。可以重试或换一个文件。', 'The workbook could not be read. Retry or choose another file.')
    : state.failure?.message);
  const name = state.sheets?.[state.index]?.name;
  return <>
    {state.sheets && <div className="latex-form-row latex-worksheet-fields">
      <label>{t('工作表', 'Worksheet')}<select ref={sheetRef} value={state.index} title={name}
        onChange={(event) => state.select(Number(event.target.value))}>
        {state.needsSheet && <option value={-1} disabled>{t('请选择对应的工作表', 'Choose the corresponding worksheet')}</option>}
        {state.sheets.map(({ name }, index) => <option key={index} value={index}>{name}</option>)}
      </select>{name?.length > 18 && <span className="latex-worksheet-name" aria-hidden="true">{name}</span>}</label>
      <label>{t('单元格范围', 'Cell range')}<input ref={rangeRef} value={state.range} disabled={!state.rangeReady} maxLength={30}
        autoComplete="off" autoCapitalize="characters" spellCheck={false} onChange={(event) => state.enter(event.target.value)} placeholder="A1:D10" /></label>
    </div>}
    <WorksheetReadingStatus state={state} />
    {error && <p className="error-text latex-worksheet-error" role="status">{error}</p>}
    {canRetry && <div className="latex-matrix-actions"><Button onClick={state.retry}>
      {t('重试读取工作簿', 'Retry workbook')}</Button></div>}
  </>;
}
