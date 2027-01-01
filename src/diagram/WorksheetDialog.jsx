import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ChartLine, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Presentation, Table2, Workflow } from 'lucide-react';
import { Button, Dialog, IconButton, Loader, sizeLabel, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { tableSize } from '../shared/table-summary.js';
import { columnName, coordinates } from '../spreadsheet/cells.js';
import { createSheetPreviewClient, readWorksheetTableWindow, visibleWorksheetTable } from '../spreadsheet/sheet-preview-client.js';
import { tableWindow } from './model.js';
import { SheetWorkflow } from './SheetWorkflow.jsx';
import { SheetPlot } from './SheetPlot.jsx';
import { WorksheetSlides } from './WorksheetSlides.jsx';

export function WorksheetDialog({ asset, item, refresh, source, close, apply, build, plot, download, available }) {
  const { t, locale } = useLanguage();
  const client = useRef(null);
  const [sheets, setSheets] = useState(null);
  const [index, setIndex] = useState(item?.sheet ?? source?.sheet ?? 0);
  const [marked, setMarked] = useState(new Set());
  const [position, setPosition] = useState({ row: item?.preview.row ?? 0, column: item?.preview.column ?? 0 });
  const [jump, setJump] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [inserting, setInserting] = useState(false);
  const [mode, setMode] = useState(refresh ? 'flow' : source ? 'plot' : 'table');
  const flow = mode === 'flow', chart = mode === 'plot', slides = mode === 'slides';
  const [buildRef, focusBuild] = useFocusRequest();
  const [plotRef, focusPlot] = useFocusRequest();
  const [slidesRef, focusSlides] = useFocusRequest();
  const { row, column } = position;
  const page = result?.index === index && result.preview.row === row && result.preview.column === column ? result.preview : null;

  const table = page && result.table;
  const emptyRange = t('此范围内没有可见单元格。请选择其他范围。', 'No visible cells in this range. Choose a different range.');

  useEffect(() => {
    if (!asset) { setError(t('工作簿文件已丢失。', 'The workbook is missing.')); return; }
    const worker = createSheetPreviewClient(item?.preview.sourceEncoding ?? source?.sourceEncoding);
    client.current = worker;
    const file = asset.blob instanceof File ? asset.blob : new File([asset.blob], asset.name, { type: asset.blob.type });
    worker.call('open', { file }).then((loaded) => {
      const entries = loaded.map((sheet, at) => ({ ...sheet, index: at }));
      const visible = entries.filter((sheet) => !sheet.hidden);
      const revised = refresh?.source && entries.find(({ name }) => name === refresh.source.sheet);
      const chosen = item?.sheet ?? entries[source?.sheet]?.index ?? revised?.index ?? visible[0]?.index ?? 0;
      setIndex(chosen);
      setMarked(new Set(item ? [chosen] : (visible.length >= 5 ? visible.slice(0, 1) : visible).map((sheet) => sheet.index)));
      setSheets(entries);
      if (!entries.length) setError(t('文件没有可读的工作表。', 'This workbook has no readable worksheets.'));
    }).catch((failure) => { if (failure.name !== 'AbortError') setError(failure.message); });
    return () => { client.current = null; worker.close(); };
  }, [asset, item, refresh, source]);

  useEffect(() => {
    if (!sheets?.[index] || !client.current) return;
    let current = true;
    setError('');
    setJump(columnName(column) + (row + 1));
    readWorksheetTableWindow(client.current, { index, row, column, ...tableWindow, includePrintLayout: !refresh }).then(({ printLayout, ...preview }) => {
      if (current) setResult({ index, preview, printLayout, table: visibleWorksheetTable(preview) });
    }).catch((failure) => { if (current && failure.name !== 'AbortError') setError(failure.message); });
    return () => { current = false; };
  }, [sheets, index, row, column, refresh]);

  function toggle(at) {
    setMarked((present) => {
      const next = new Set(present);
      if (next.has(at)) next.delete(at);
      else next.add(at);
      return next;
    });
  }

  async function insert() {
    if (inserting || !client.current || !page || (!table && (item || marked.has(index)))) return;
    setInserting(true);
    setError('');
    try {
      if (item) { apply([{ sheet: sheets[index], preview: table }]); return; }
      const result = [];
      for (const sheet of sheets.filter(({ index }) => marked.has(index))) {
        const preview = sheet.index === index ? table : visibleWorksheetTable(
          await readWorksheetTableWindow(client.current, { index: sheet.index, row: 0, column: 0, ...tableWindow }));
        if (!preview) { setError(`${sheet.name} · ${emptyRange}`); return; }
        result.push({ sheet, preview });
      }
      apply(result);
    } catch (failure) {
      if (failure.name !== 'AbortError') setError(failure.message);
    } finally { setInserting(false); }
  }

  const large = page && (page.totalRows > tableWindow.rows || page.totalColumns > tableWindow.columns);
  const tooMany = !item && !refresh && marked.size > available;
  function backFromSlides() { setMode('table'); focusSlides(); }
  return <Dialog wide className={'diagram-sheet-dialog' + (mode !== 'table' ? ' diagram-sheet-flow-mode' : '')}
    title={refresh ? t('从工作表更新流程图', 'Update flowchart from worksheet') :
      flow ? t('从工作表生成流程图', 'Build flowchart from worksheet') : chart ? t('从工作表绘图', 'Plot worksheet data') :
      slides ? t('工作表转幻灯片', 'Worksheet to slides') : item ? t('选择显示区域', 'Choose a worksheet window') : t('导入工作表', 'Import worksheets')}
    dismiss={slides ? backFromSlides : close} description={asset ? `${asset.name} · ${sizeLabel(asset.blob.size, locale)}` : undefined}>
    {mode !== 'table' && !page && (error ? <p className="error-text" role="alert"><FailureMessage failure={error} /></p> : <Loader>{t('正在读取工作表…', 'Reading the worksheet…')}</Loader>)}
    {flow && page && <SheetWorkflow page={page} client={client.current} index={index} sheet={sheets[index]} available={available} refresh={refresh}
      onBack={() => { setMode('table'); focusBuild(); }} onInsert={build} />}
    {chart && page && <SheetPlot key={index} page={page} client={client.current} index={index} sheet={sheets[index]}
      initial={source?.sheet === index ? source : undefined} available={available}
      onBack={() => { setMode('table'); focusPlot(); }}
      onDownload={item || source ? download : undefined} onInsert={plot} />}
    {slides && page && <WorksheetSlides asset={asset} page={page} sheet={sheets[index]} printLayout={result.printLayout} onBack={backFromSlides} />}
    {mode === 'table' && <>
      {!sheets && !error && <Loader>{t('正在读取工作簿…', 'Reading the workbook…')}</Loader>}
      {sheets?.length > 0 && <div className="diagram-sheet-browser">
        {!item && <div className="diagram-sheet-list" aria-label={t('工作表列表', 'Worksheet list')}>
          {sheets.map((sheet) => <div key={sheet.index}>
            {!refresh && <input type="checkbox" aria-label={t('导入 ', 'Import ') + sheet.name} checked={marked.has(sheet.index)} disabled={inserting} onChange={() => toggle(sheet.index)} />}
            <button type="button" aria-pressed={sheet.index === index} onClick={() => { setIndex(sheet.index); setPosition({ row: 0, column: 0 }); }} disabled={inserting}>
              <Table2 size={15} />{sheet.name}{sheet.hidden && <small>{t('隐藏表', 'Hidden')}</small>}</button>
          </div>)}
        </div>}
        <div className="diagram-sheet-right">
          <form className="diagram-sheet-nav" onSubmit={(event) => {
            event.preventDefault();
            const at = coordinates(jump.trim().toUpperCase());
            if (at) setPosition({ row: at.row, column: at.col });
            else setError(t('请输入单元格地址，例如 A1 或 F250。', 'Enter a cell address such as A1 or F250.'));
          }}>
            <input aria-label={t('跳转到单元格', 'Go to cell')} value={jump} onChange={(event) => setJump(event.target.value)} placeholder="A1" disabled={inserting} />
            <button className="button" type="submit" disabled={inserting}>{t('跳转', 'Go')}</button>
            <IconButton icon={ChevronUp} label={t('向上翻行', 'Previous rows')} disabled={!row || !page || inserting}
              onClick={() => setPosition({ row: Math.max(0, row - tableWindow.rows), column })} />
            <IconButton icon={ChevronDown} label={t('向下翻行', 'Next rows')} disabled={!page || row + tableWindow.rows >= page.totalRows || inserting}
              onClick={() => setPosition({ row: row + tableWindow.rows, column })} />
            <IconButton icon={ChevronLeft} label={t('向左翻列', 'Previous columns')} disabled={!column || !page || inserting}
              onClick={() => setPosition({ row, column: Math.max(0, column - tableWindow.columns) })} />
            <IconButton icon={ChevronRight} label={t('向右翻列', 'Next columns')} disabled={!page || column + tableWindow.columns >= page.totalColumns || inserting}
              onClick={() => setPosition({ row, column: column + tableWindow.columns })} />
          </form>
          {page ? <>
            <p className="diagram-sheet-size" role="status">{tableSize(t, page.totalRows, page.totalColumns)}
              {page.hiddenRows?.length > 0 && <> · {t('隐藏行 {count}', 'Hidden rows {count}', { count: page.hiddenRows.length })}</>}
              {page.hiddenColumns?.length > 0 && <> · {t('隐藏列 {count}', 'Hidden columns {count}', { count: page.hiddenColumns.length })}</>}
              {(large || page.hiddenRows || page.hiddenColumns) && t(' · 画布显示当前窗口，原表完整保留', ' · The canvas shows this window. The workbook is kept in full.')}</p>
            {table ? <div className="diagram-sheet-preview" tabIndex={0}>
              <table><thead><tr><th scope="col">#</th>{table.cells[0].map((_, c) => <th key={c} scope="col">{columnName(column + (table.sourceColumns?.[c] ?? c))}</th>)}</tr></thead>
                <tbody>{table.cells.map((values, r) => <tr key={r}><th scope="row">{row + (table.sourceRows?.[r] ?? r) + 1}</th>{values.map((value, c) =>
                  <td key={c} title={value}>{value}</td>)}</tr>)}</tbody></table>
            </div> : <p role="status">{emptyRange}</p>}
          </> : !error && <Loader>{t('正在加载当前窗口…', 'Loading this window…')}</Loader>}
        </div>
      </div>}
      {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
      {tooMany && <p className="error-text">{t('这张画布的剩余位置不足。可以选择较少的工作表或在新图里导入。', 'Choose fewer sheets for this canvas, or import the rest into a new drawing.')}</p>}
      <div className="dialog-actions">
        {item && asset && <Button icon={ArrowDownToLine} onClick={() => download(asset)}>{t('下载源文件', 'Download source file')}</Button>}
        {build && <Button ref={buildRef} icon={Workflow} onClick={() => setMode('flow')} disabled={!page || inserting || available < 1}>
          {refresh ? t('使用此工作表', 'Use this worksheet') : t('生成流程图', 'Build flowchart')}
        </Button>}
        {plot && !refresh && <Button ref={plotRef} icon={ChartLine} onClick={() => setMode('plot')}
          disabled={!page || inserting || page.totalRows < 2 || page.totalColumns < 2 || available < 1}>
          {t('生成图表', 'Plot data')}
        </Button>}
        {!refresh && <Button ref={slidesRef} icon={Presentation} onClick={() => setMode('slides')}
          disabled={!page?.totalRows || !page.totalColumns || inserting}>{t('转成幻灯片', 'Turn into slides')}</Button>}
        <Button onClick={close}>{t('关闭', 'Close')}</Button>
        {!refresh && <Button icon={Table2} variant="primary" disabled={inserting || !page || (!table && (item || marked.has(index))) || (!item && (!marked.size || tooMany))} onClick={insert}>
          {inserting ? t('正在放入…', 'Inserting…') : item ? t('应用到画布', 'Apply to canvas') : t('放入画布 · {count} 张', 'Insert {count} sheets', { count: marked.size }, 'Insert {count} sheet')}</Button>}
      </div>
    </>}
  </Dialog>;
}
