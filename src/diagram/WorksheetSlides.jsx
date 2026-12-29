import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, Presentation } from 'lucide-react';
import { columnName, maxCells, readRange } from '../spreadsheet/cells.js';
import { indexWorksheetMerges } from '../spreadsheet/merge-ranges.js';
import { withSheetPreview } from '../spreadsheet/sheet-preview-client.js';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, number, Pagination, useFocusRequest } from '../shared/ui.jsx';
import { exportName } from './project-file.js';
import { figureFontFamily, worksheetExportText } from './scene.js';
import { planWorksheetSlides, WorksheetSlideLayoutError, worksheetSlideSettings } from './worksheet-slides.js';
import { worksheetRangeText } from './worksheet-range.js';
import { planSavedWorksheetSlides, savedWorksheetSlideGrids, savedWorksheetSlideSections, worksheetPrintAreas } from './worksheet-print-slides.js';
import { worksheetBorderAppearance } from './worksheet-borders.js';
import { worksheetCellAppearance } from './worksheet-cell-artwork.js';

function previewCellAppearance(table, row, column, merge) {
  const { cells, formats, layout } = table.preview;
  const format = formats?.[row]?.[column];
  if (!format) return {};
  const extent = (tracks, from, to) => tracks.slice(from, to + 1).reduce((total, length) => total + length, 0);
  const width = extent(layout.columns, column, merge?.right ?? column);
  const height = extent(layout.rows, row, merge?.bottom ?? row);
  const { shapes, hideValue, align, left, right, marker } = worksheetCellAppearance(format, width, height);
  const [line] = worksheetExportText(table, cells[row][column], width, height - (format.vertical === 'top' ? 3 : 0),
    row < table.headingRows, format, left + right).lines;
  const decorations = [line.underline && 'underline', line.strike && 'line-through'].filter(Boolean).join(' ');
  return { shapes, hideValue, marker, style: {
    paddingLeft: left ? 9 + left : undefined, paddingRight: right ? 9 + right : undefined,
    backgroundColor: format.fill, color: line.color, fontFamily: figureFontFamily(line.fontFace), fontSize: line.fontSize,
    fontWeight: line.bold ? 700 : 400, fontStyle: line.italic ? 'italic' : 'normal',
    textDecorationLine: decorations || undefined, textDecorationStyle: line.underline === 'double' ? 'double' : undefined,
    textAlign: align === 'distributed' ? 'justify' : align,
    verticalAlign: format.vertical === 'center' ? 'middle' : format.vertical,
  } };
}

const tableEdges = [['top', 'borderTopColor'], ['right', 'borderRightColor'], ['bottom', 'borderBottomColor'], ['left', 'borderLeftColor']];

function previewBorderStyle(plan, row, column) {
  if (!plan) return undefined;
  const lines = plan.at(row, column);
  return Object.fromEntries(tableEdges.filter(([side]) => lines[side] !== undefined).map(([, property]) => [property, 'transparent']));
}

function trackOffsets(sizes) {
  const offsets = [0];
  for (const size of sizes) offsets.push(offsets.at(-1) + size);
  return offsets;
}

function CellBorderArtwork({ edges, tracks, row, column, bottom, right }) {
  const { x, y } = tracks;
  const width = x[right + 1] - x[column], height = y[bottom + 1] - y[row];
  return <svg className="diagram-worksheet-border-artwork" aria-hidden="true" focusable="false"
    viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
    {edges.flatMap((edge, index) => {
      const { line } = edge;
      const appearance = line ? worksheetBorderAppearance[line.style] : { width: .75 };
      const stroke = appearance.width * 4 / 3;
      const compound = Boolean(appearance.compound);
      const start = [x[edge.column] - x[column], y[edge.row] - y[row]];
      const end = [x[edge.endColumn] - x[column], y[edge.endRow] - y[row]];
      const dx = end[0] - start[0], dy = end[1] - start[1];
      const length = Math.hypot(dx, dy) || 1;
      return (compound ? [-stroke / 3, stroke / 3] : [0]).map((offset) => {
        const left = -dy / length * offset, top = dx / length * offset;
        return <line key={`${index}-${offset}`} x1={start[0] + left} y1={start[1] + top} x2={end[0] + left} y2={end[1] + top}
          data-worksheet-border={line?.style}
          stroke={line?.color ?? '#e1ebe4'} strokeWidth={compound ? stroke / 3 : stroke}
          strokeDasharray={appearance.pattern?.map((part) => part * stroke).join(' ')} vectorEffect="non-scaling-stroke" />;
      });
    })}
  </svg>;
}

function CellArtwork({ shapes, marker }) {
  const id = useId();
  const bars = shapes.filter(({ d }) => !d);
  const icons = marker ? shapes.filter(({ d }) => d) : [];
  return <>
    {bars.length > 0 && <svg className="diagram-worksheet-cell-artwork" aria-hidden="true" focusable="false"
      viewBox="0 0 1 1" preserveAspectRatio="none">
      {bars.map(({ x, y, width, height, color, fade, endColor }, index) => {
        const gradient = fade && id + '-' + index;
        return <g key={index}>
          {gradient && <defs><linearGradient id={gradient} x1={fade === 'left' ? 1 : 0} x2={fade === 'left' ? 0 : 1} y1={0} y2={0}>
            <stop offset={0} stopColor={color} />
            <stop offset={1} stopColor={endColor} />
          </linearGradient></defs>}
          <rect x={x} y={y} width={width} height={height} fill={gradient ? 'url(#' + gradient + ')' : color} />
        </g>;
      })}
    </svg>}
    {marker && <svg className="diagram-worksheet-icon-artwork" aria-hidden="true" focusable="false"
      viewBox="0 0 16 16" width={marker.size} height={marker.size} style={{ [marker.rtl ? 'right' : 'left']: marker.inset }}>
      {icons.map(({ d, color, mark }, index) => <path key={index} d={d} fill={color} data-worksheet-icon={mark} />)}
    </svg>}
  </>;
}

function SlideTable({ table }) {
  const { cells, layout, merges, formats, borders } = table.preview;
  const tableRef = useRef(null);
  const [measured, setMeasured] = useState(null);
  useLayoutEffect(() => {
    if (!borders) return undefined;
    const element = tableRef.current;
    const rows = [...element.rows], columns = [...element.querySelectorAll('col')];
    function measure() {
      const widths = columns.map((cell) => cell.getBoundingClientRect().width);
      const heights = rows.map((cell) => cell.getBoundingClientRect().height);
      if (widths.length === layout.columns.length && widths.every((width) => width > 0) && heights.every((height) => height > 0)) {
        setMeasured({ plan: borders, x: trackOffsets(widths), y: trackOffsets(heights) });
      }
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const row of rows) observer.observe(row);
    return () => observer.disconnect();
  }, [borders, layout]);
  const tracks = borders && (measured?.plan === borders ? measured : { x: trackOffsets(layout.columns), y: trackOffsets(layout.rows) });
  const headings = table.headingRows;
  const mergeAt = indexWorksheetMerges(merges, cells.length, layout.columns.length);
  // A row span cannot cross HTML row groups. Keep those headers in the body group.
  const headerGroup = merges?.some(({ top, bottom }) => top < headings && bottom >= headings) ? 0 : headings;
  const rows = cells.map((values, r) => <tr key={r} style={mergeAt || formats ? { height: layout.rows[r] } : undefined}>{values.map((value, c) => {
    const merge = mergeAt?.(r, c);
    if (merge && (r !== merge.top || c !== merge.left)) return null;
    const Cell = r < headings ? 'th' : 'td';
    const rowSpan = merge && merge.bottom > r ? merge.bottom - r + 1 : undefined;
    const colSpan = merge && merge.right > c ? merge.right - c + 1 : undefined;
    const artwork = borders?.previewAt(r, c);
    const { shapes, hideValue, marker, style } = previewCellAppearance(table, r, c, merge);
    const hasArt = Boolean(shapes?.length);
    return <Cell key={c} scope={r < headings ? 'col' : undefined} rowSpan={rowSpan} colSpan={colSpan}
      className={[artwork && 'diagram-worksheet-bordered-cell', hasArt && 'diagram-worksheet-art-cell'].filter(Boolean).join(' ') || undefined}
      style={{ ...style, ...previewBorderStyle(borders, r, c) }}>
      {hasArt && <CellArtwork shapes={shapes} marker={marker} />}
      {hasArt || hideValue ? <span className="diagram-worksheet-cell-value" style={hideValue ? { color: 'transparent' } : undefined}>{value}</span> : value}
      {artwork && <CellBorderArtwork edges={artwork} tracks={tracks} row={r} column={c} bottom={merge?.bottom ?? r} right={merge?.right ?? c} />}
    </Cell>;
  })}</tr>);
  return <table ref={tableRef} className={borders ? 'diagram-worksheet-bordered-table' : undefined}>
    <colgroup>{layout.columns.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
    {headerGroup > 0 && <thead>{rows.slice(0, headerGroup)}</thead>}
    <tbody>{rows.slice(headerGroup)}</tbody>
  </table>;
}

export function WorksheetSlides({ asset, page, sheet, printLayout, onBack }) {
  const { t } = useLanguage();
  const used = { top: 0, left: 0, bottom: page.totalRows - 1, right: page.totalColumns - 1 };
  const [range, setRange] = useState(() => worksheetRangeText(used));
  const [repeatRow, setRepeatRow] = useState(true);
  const [repeatColumn, setRepeatColumn] = useState(true);
  const [layout, setLayout] = useState({ rowBreaks: '', columnBreaks: '', rowHeadings: '1', columnHeadings: '1' });
  const [plan, setPlan] = useState(null);
  const [offset, setOffset] = useState(0);
  const [phase, setPhase] = useState('');
  const [error, setError] = useState('');
  const [issueField, setIssueField] = useState('');
  const [savedArea, setSavedArea] = useState('all');
  const [keepFormatting, setKeepFormatting] = useState(true);
  const task = useRef(null);
  const details = useRef(null);
  const savedDetails = useRef(null);
  const source = useRef(null);
  const [input, focusRange] = useFocusRequest();
  const [layoutInput, focusLayout] = useFocusRequest();
  const [download, focusDownload] = useFocusRequest();
  const [prepareButton, focusPrepare] = useFocusRequest();
  const [savedButton, focusSaved] = useFocusRequest();
  const slide = plan?.slideAt(offset, keepFormatting);
  const savedMode = phase === 'saved' || plan?.saved;
  const printAreas = printLayout ? worksheetPrintAreas(printLayout, used) : [];

  useEffect(() => { focusRange(); return () => task.current?.abort(); }, [focusRange]);

  function revise(update, value) {
    update(value);
    setPlan(null);
    setError('');
    setIssueField('');
  }

  function showLayoutIssue({ field, issue, value }) {
    const rows = field.startsWith('row');
    const labels = {
      headingCount: () => t('请输入 1 到 {limit} 之间的整数。', 'Enter a whole number from 1 to {limit}.', { limit: number(value) }),
      breakAddress: () => rows ? t('「{value}」不是有效的行号。请输入数字，例如 12。', '“{value}” is not a row number. Enter a number such as 12.', { value }) :
        t('「{value}」不是有效的列名。请输入字母，例如 F。', '“{value}” is not a column name. Enter letters such as F.', { value }),
      breakRange: () => t('「{value}」无法在当前选区另起一页。请选择首行或首列之后、仍在选区内的位置。',
        '“{value}” cannot start a new page in this selection. Choose a position after the start, inside the selected range.',
        { value }),
      breakHeading: () => t('「{value}」位于重复的表头内。请选择表头之后的位置。', '“{value}” splits the repeated headings. Choose a position after the headings.', { value }),
      headingCapacity: () => rows ? t('重复的行太高，放不进幻灯片。请减少重复行数。', 'The repeated rows are too tall for the slide. Repeat fewer rows.') :
        t('重复的列太宽，放不进幻灯片。请减少重复列数。', 'The repeated columns are too wide for the slide. Repeat fewer columns.'),
    };
    details.current.open = true;
    setIssueField(field);
    setError(labels[issue]());
    focusLayout();
  }

  async function run(nextPhase, work, receive) {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setError('');
    setIssueField('');
    setPhase(nextPhase);
    try {
      const result = await work(controller.signal);
      controller.signal.throwIfAborted();
      setPhase('');
      receive(result);
    }
    catch (failure) {
      if (!controller.signal.aborted) {
        setPhase('');
        if (failure instanceof WorksheetSlideLayoutError && failure.issue === 'noVisibleCells') {
          setError(t('此范围内没有可见单元格。请选择其他范围。', 'No visible cells in this range. Choose a different range.'));
          if (nextPhase === 'saved') focusSaved();
          else focusRange();
        } else if (failure instanceof WorksheetSlideLayoutError && nextPhase === 'saved') {
          savedDetails.current.open = true;
          setError(t('保存的重复标题放不进幻灯片。可以返回手动设置，减少重复标题。',
            'The saved headings do not fit on a slide. Use a custom range with fewer repeated headings.'));
          focusSaved();
        } else if (failure instanceof WorksheetSlideLayoutError) showLayoutIssue(failure);
        else setError(failure.message);
      }
    } finally {
      if (task.current === controller) {
        task.current = null;
        if (!controller.signal.aborted) setPhase('');
      }
    }
  }

  function stop() {
    task.current?.abort();
    task.current = null;
    setPhase('');
    if (phase === 'saved') focusSaved();
    else if (plan) focusDownload();
    else focusPrepare();
  }

  function prepare(event) {
    event.preventDefault();
    let area;
    try { area = readRange(range); }
    catch {
      setError(t('请输入单元格范围，例如 A1:D20。', 'Enter a cell range such as A1:D20.'));
      focusRange();
      return;
    }
    const { top: row, left: column, bottom, right } = area;
    const rows = bottom - row + 1, columns = right - column + 1;
    if (bottom >= page.totalRows || right >= page.totalColumns || rows * columns > maxCells) {
      setError(rows * columns > maxCells ? t('单次请选择 150 万个单元格以内的范围。', 'Choose up to 1.5 million cells at a time.') :
        t('请选择工作表内的范围。', 'Choose a range inside the worksheet.'));
      focusRange();
      return;
    }
    let settings;
    try { settings = worksheetSlideSettings(area, { ...layout, repeatRow, repeatColumn }); }
    catch (failure) {
      if (failure instanceof WorksheetSlideLayoutError) showLayoutIssue(failure);
      else setError(failure.message);
      return;
    }
    void run('prepare', async (signal) => {
      const key = worksheetRangeText(area);
      if (source.current?.key !== key) {
        const snapshot = await withSheetPreview(asset, signal, (book) => book.call('range',
          { index: sheet.index, row, column, rows, columns, includeMerges: true, includeFormatting: true }));
        signal.throwIfAborted();
        source.current = { key, snapshot };
      }
      return planWorksheetSlides(source.current.snapshot, { name: sheet.name, ...settings }, signal);
    }, showPreview);
  }

  function showPreview(prepared) {
    if (details.current) details.current.open = false;
    if (savedDetails.current) savedDetails.current.open = false;
    setOffset(0);
    setPlan(prepared);
    focusDownload();
  }

  function prepareSaved() {
    if (!printAreas.length || task.current) return;
    const areas = savedArea === 'all' ? printAreas : [printAreas[Number(savedArea)]];
    const sections = savedWorksheetSlideSections(areas, printLayout);
    let grids;
    try { grids = savedWorksheetSlideGrids(sections); }
    catch {
      setError(t('保存的选区无效或超过 150 万个单元格。可以选择单个打印区域或手动缩小范围。',
        'The saved selection is invalid or exceeds 1.5 million cells. Choose one print area or a smaller custom range.'));
      return;
    }
    source.current = null;
    setPlan(null);
    void run('saved', async (signal) => {
      const snapshots = await withSheetPreview(asset, signal, (book) => book.call('printRanges', { index: sheet.index, grids, includeFormatting: true }));
      return planSavedWorksheetSlides(sections, snapshots, sheet.name, signal);
    }, showPreview);
  }

  function save() {
    void run('save', async (signal) => {
      const { exportWorksheetPresentation } = await import('./presentation.js');
      return exportWorksheetPresentation(plan, signal, keepFormatting);
    }, (blob) => {
      downloadBlob(blob, `${exportName(sheet.name)}.pptx`);
      focusDownload();
    });
  }

  const fields = [
    { key: 'rowBreaks', label: t('从这些行另起一页', 'Start a new page at rows'), example: '12, 42' },
    { key: 'columnBreaks', label: t('从这些列另起一页', 'Start a new page at columns'), example: 'F, Q' },
    { key: 'rowHeadings', label: t('从选区开头重复的行数', 'Rows to repeat from the start'), numeric: true, disabled: !repeatRow },
    { key: 'columnHeadings', label: t('从选区开头重复的列数', 'Columns to repeat from the start'), numeric: true, disabled: !repeatColumn },
  ];
  const headings = slide?.table.headingRows ?? 0;
  const notes = slide ? [
    slide.repeatedRows && (headings > 1 ? t('重复第 {rows} 行', 'Repeats rows {rows}', { rows: slide.repeatedRows }) :
      t('重复第 {row} 行', 'Repeats row {row}', { row: slide.repeatedRows })),
    slide.repeatedColumns && (slide.table.headingColumns > 1 ? t('重复 {columns} 列', 'Repeats columns {columns}', { columns: slide.repeatedColumns }) :
      t('重复 {column} 列', 'Repeats column {column}', { column: slide.repeatedColumns })),
    slide.manualRow && t('手动分页从第 {row} 行开始', 'Manual break before row {row}', { row: slide.manualRow }),
    slide.manualColumn && t('手动分页从 {column} 列开始', 'Manual break before column {column}', { column: slide.manualColumn }),
  ].filter(Boolean) : [];
  const savedHeadings = printLayout && [
    printLayout.titles.rows && t('标题行 {first}–{last}', 'Title rows {first}–{last}', { first: printLayout.titles.rows.first + 1, last: printLayout.titles.rows.last + 1 }),
    printLayout.titles.columns && t('标题列 {first}–{last}',
      'Title columns {first}–{last}',
      { first: columnName(printLayout.titles.columns.first), last: columnName(printLayout.titles.columns.last) }),
  ].filter(Boolean).join(' · ');

  return <div className="diagram-worksheet-slides">
    <form className="diagram-workflow-range" onSubmit={prepare}>
      {!savedMode && <>
      <label className="field">{t('工作表范围', 'Worksheet range')}
        <input ref={input} type="text" value={range} spellCheck={false} autoComplete="off" disabled={!!phase}
          onChange={(event) => { source.current = null; revise(setRange, event.target.value); }} />
      </label>
      <label className="diagram-slide-option"><input type="checkbox" checked={repeatRow} disabled={!!phase}
        onChange={(event) => revise(setRepeatRow, event.target.checked)} />{Number(layout.rowHeadings) > 1 ?
          t('每页重复所选前 {rows} 行', 'Repeat first {rows} selected rows', { rows: layout.rowHeadings }) : t('每页重复所选首行', 'Repeat first selected row')}</label>
      <label className="diagram-slide-option"><input type="checkbox" checked={repeatColumn} disabled={!!phase}
        onChange={(event) => revise(setRepeatColumn, event.target.checked)} />{Number(layout.columnHeadings) > 1 ?
          t('跨页重复所选前 {columns} 列', 'Repeat first {columns} selected columns', { columns: layout.columnHeadings }) : t('跨页重复所选首列', 'Repeat first selected column')}</label>
      <details ref={details} className="diagram-workflow-extra diagram-slide-settings">
        <summary>{t('分页设置', 'Page break settings')}</summary>
        <div className="diagram-workflow-mapping">
          {fields.map(({ key, label, example, numeric, disabled }) => <label key={key} className="field">{label}
            <input ref={issueField === key ? layoutInput : null} value={layout[key]} placeholder={example}
              inputMode={numeric ? 'numeric' : undefined} spellCheck={false} autoComplete="off"
              aria-invalid={issueField === key || undefined} disabled={!!phase || disabled}
              onChange={(event) => revise(setLayout, { ...layout, [key]: event.target.value })} />
          </label>)}
        </div>
        {(layout.rowBreaks || layout.columnBreaks) && <Button disabled={!!phase} onClick={() => {
          revise(setLayout, { ...layout, rowBreaks: '', columnBreaks: '' });
          focusPrepare();
        }}>{t('清除手动分页', 'Clear manual breaks')}</Button>}
      </details>
      <Button ref={prepareButton} type="submit" icon={Presentation} disabled={!!phase || !!plan || !range.trim()}>{t('预览分页', 'Preview slides')}</Button>
      </>}
      {plan?.saved && <Button onClick={() => { revise(setPlan, null); focusRange(); }} disabled={!!phase}>
        {t('改用手动选区', 'Use a custom range')}
      </Button>}
      {printLayout && <details ref={savedDetails} className="diagram-workflow-extra diagram-slide-settings">
        <summary>{t('Excel 保存的打印设置', 'Saved Excel print settings')}</summary>
        {printAreas.length > 1 ? <label className="field">{t('打印区域', 'Print area')}
          <select value={savedArea} disabled={!!phase} onChange={(event) => revise(setSavedArea, event.target.value)}>
            <option value="all">{t('所有打印区域', 'All saved print areas')}</option>
            {printAreas.map((area, index) => <option key={index} value={index}>{worksheetRangeText(area)}</option>)}
          </select>
        </label> : printAreas.length === 1 && <p className="diagram-sheet-size">{t('打印区域 ', 'Print area ')}{worksheetRangeText(printAreas[0])}</p>}
        {savedHeadings && <p className="diagram-sheet-size">{savedHeadings}</p>}
        {printLayout.issues.length > 0 && <p className="diagram-sheet-size">{t('部分打印设置需要公式或外部引用，可使用手动选区核对范围。',
          'Some print settings use unsupported references. Use a custom range to check the selection.')}</p>}
        {printAreas.length > 0 && <Button ref={savedButton} icon={Presentation} onClick={prepareSaved} disabled={!!phase}>
          {t('使用已保存的分页', 'Use saved print layout')}
        </Button>}
      </details>}
    </form>
    {phase && <Loader>{phase === 'save' ? t('正在生成 PowerPoint…', 'Creating the PowerPoint file…') :
      t('正在读取并分页…', 'Reading and laying out the worksheet…')}</Loader>}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    {slide && <>
      <div className="diagram-slide-review">
        <p role="status">{plan.saved ? t('{slides} 张幻灯片 · {count} 个打印区域',
          '{slides} slides · {count} saved print areas',
          { slides: number(plan.count), count: plan.sections }, '{slides} slides · {count} saved print area') :
          t('{slides} 张幻灯片 · {rows} 组行 × {columns} 组列',
            '{slides} slides · {rows} row groups × {columns} column groups',
            { slides: number(plan.count), rows: number(plan.vertical), columns: number(plan.horizontal) })}</p>
        <Pagination offset={offset} total={plan.count} size={1} onChange={setOffset} countLabel={t('张', 'slides')} />
      </div>
      <div aria-live="polite">
        <h3>{sheet.name} · {slide.range}</h3>
        {slide.area && <p className="diagram-sheet-size">{t('原打印区域 ', 'Saved print area ')}{slide.area}</p>}
        {notes.length > 0 && <p className="diagram-sheet-size">{notes.join(' · ')}</p>}
      </div>
      {plan.hasFormatting && <label className="diagram-slide-option">
        <input type="checkbox" checked={keepFormatting} disabled={!!phase} onChange={(event) => setKeepFormatting(event.target.checked)} />
        {t('保留 Excel 格式', 'Keep Excel formatting')}
      </label>}
      {keepFormatting && plan.conditionalIncomplete && <p className="diagram-sheet-size">{t('此选区含有无法在本地还原的 Excel 条件规则。预览使用可读取的格式。',
        'Some Excel conditional rules could not be rendered locally. The preview uses the available formatting.')}</p>}
      <div className="diagram-sheet-preview diagram-slide-table" tabIndex={0} role="region" aria-label={t('幻灯片表格预览', 'Slide table preview')}>
        <SlideTable table={slide.table} />
      </div>
      {slide.croppedMerges && <p className="diagram-sheet-size">{t('跨页或超出选区的合并单元格按本页范围显示，文字随原格显示。',
        'Merged cells crossing a page or selection edge show the visible span. Text stays with its original cell.')}</p>}
      {plan.reduced && <p className="diagram-sheet-size">{t('部分长内容会在幻灯片中缩小字号。', 'Some long cells use a smaller font on the slides.')}</p>}
      {plan.hiddenTracks && <p className="diagram-sheet-size">{t('幻灯片已省略隐藏的行和列。', 'Hidden rows and columns are omitted from slides.')}</p>}
      {plan.saved && printLayout?.issues.length > 0 && <p className="diagram-sheet-size">{t('预览采用可读取的打印设置。可打开保存的打印设置核对范围。',
        'The preview uses the readable print settings. Open the saved print settings to review the included ranges.')}</p>}
      {plan.omitted && <p className="diagram-sheet-size">{t('仅覆盖部分区域或标题内的断点由幻灯片自动处理。',
        'Slides use automatic breaks where a saved boundary covers only part of an area or crosses a repeated heading.')}</p>}
    </>}
    <div className="dialog-actions diagram-slide-actions">
      <Button icon={ArrowLeft} onClick={onBack} aria-label={t('返回工作表', 'Back to worksheets')}>{t('返回', 'Back')}</Button>
      {phase && <Button onClick={stop}>{t('停止', 'Stop')}</Button>}
      {plan && <Button ref={download} icon={ArrowDownToLine} variant="primary" disabled={!!phase} onClick={save}>{t('下载 PowerPoint', 'Download PowerPoint')}</Button>}
    </div>
  </div>;
}
