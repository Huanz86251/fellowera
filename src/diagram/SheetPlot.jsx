import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, ChartLine } from 'lucide-react';
import { Button, Loader, Pagination, Segmented, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { previewPrefix } from '../shared/text-segments.js';
import { address, columnName, projectionTextLimit, readRange } from '../spreadsheet/cells.js';
import { figureScene } from './scene.js';
import { worksheetColumnLimit } from './worksheet-origin.js';
import { planWorksheetPlot, plotColumns, plotRowLimit, suggestPlotColumns } from './worksheet-plot.js';
import { canStackPlot, measurementTrace } from './worksheet-plot-source.js';
import { WorksheetVisibility } from './WorksheetVisibility.jsx';
import { readWorksheetHeadings, worksheetHeadings, startingWorksheetRange, worksheetRangeText } from './worksheet-range.js';
import { PlotMeasurementColumns } from './PlotMeasurementColumns.jsx';

function PlotIssues({ issues, title }) {
  const { t } = useLanguage();
  const names = {
    tooManyRows: t('此图最多读取 512 行有数据的记录。请选择较小的范围，原文件完整保留。', 'A chart can read up to 512 populated rows. Select a smaller range. The workbook stays intact.'),
    columns: t('请选择不同的横、纵轴列。误差线需要同时选择下界和上界。', 'Choose different columns for X and Y. Error bars require both lower and upper bounds.'),
    invalidX: t('横轴值为空或无法读取为数字。', 'The X value is blank or nonnumeric.'),
    invalidDate: t('无法读取横轴日期。使用 Excel 日期或按年、月、日输入的日期。', 'The X date could not be read. Use Excel dates or a year-month-day date.'),
    emptyCategory: t('分类名称为空。', 'The category label is empty.'),
    duplicateColumn: t('同一系列在这个横轴位置有多个数值。请调整范围或分组。', 'This series has multiple values at the same X position. Adjust the range or grouping.'),
    linearColumn: t('柱形图使用线性纵轴和零基线。', 'Column charts use a linear Y axis and a zero baseline.'),
    scale: t('请选择有效的坐标刻度。', 'Choose a valid axis scale.'),
    layout: t('请选择可用的图表布局。', 'Choose an available chart layout.'),
    panelCount: t('上下分面需要至少两个有数值的系列。请检查数据范围或选择叠加。', 'Stacked panels need at least two series with usable values. Check the range or choose Overlay.'),
    emptyPanel: t('此系列没有可绘制的数值。', 'This series has no plottable values.'),
    logX: t('对数横轴需要大于 0 的数值。', 'The logarithmic X axis requires a positive value.'),
    logY: t('对数纵轴需要大于 0 的数值，此处保留断口。', 'The logarithmic Y axis requires a positive value. A line breaks at this point.'),
    logBounds: t('对数轴上的误差范围必须大于 0。此点保留，误差线省略。', 'Logarithmic error bounds must be positive. The measured point remains without its error bar.'),
    invalidY: t('纵轴值无法读取为数字，此处保留断口。', 'The Y value is nonnumeric. A line breaks at this point.'),
    noSeries: t('缺少系列名称。', 'The series name is missing.'),
    longCell: t('单元格最多可包含 {count} 个字符。请缩短内容。',
      'A cell can hold up to {count} characters. Shorten the value.', { count: projectionTextLimit }),
    longSeries: t('系列名称最多 40 个字符。', 'Series names can contain up to 40 characters.'),
    bounds: t('误差范围需要满足下界 ≤ 纵轴值 ≤ 上界。此点保留，误差线省略。', 'The lower bound must be at or below Y, and the upper bound at or above Y. The point keeps its position without an error bar.'),
    empty: t('这个范围没有可绘制的坐标。', 'This range has no plottable coordinates.'),
    seriesCount: t('一张图最多有 8 个系列。请选择较小的数据范围。', 'A chart can contain up to eight series. Select a smaller range.'),
    capacity: t('当前画布剩余空间不足，请在新绘图中放入此图。', 'Open a new drawing to make room for this chart.'),
  };
  return <div className="diagram-workflow-issues" role="status">
    {title && <p className="error-text">{title}</p>}
    <ul>{issues.slice(0, 12).map(({ code, row, column, name }, index) => <li key={index}>
      {Number.isInteger(row) && <strong>{address(row, column)} · </strong>}{name && <strong dir="auto">{name} · </strong>}{names[code]}
    </li>)}</ul>
    {issues.length > 12 && <p>{t('共', 'Total')} {issues.length}</p>}
  </div>;
}

function PlotReview({ result, headingRef, repeat, onAdjust, onInsert }) {
  const { t } = useLanguage();
  const image = useBlobUrl(result.image);
  const [checked, setChecked] = useState(false);
  const [table, showTable] = useState(false);
  const [offset, setOffset] = useState(0);
  const { points, series, intervals, gaps, unitPoints, issues, titles, stacked, columns } = result;
  const showSeries = unitPoints.some((point) => point.series);
  const sourceCell = unitPoints.some((point, index) => index && point.column !== unitPoints[0].column);
  const batch = 48;
  const summary = [
    t('{count} 个数据点', '{count} points', { count: points }, '{count} point'),
    t('{count} 个系列', '{count} series', { count: series }),
    t('{count} 条误差线', '{count} error bars', { count: intervals }, '{count} error bar'),
    (columns ? t('{count} 个缺测空位', '{count} empty slots', { count: gaps }, '{count} empty slot') : t('{count} 个缺测断口', '{count} gaps', { count: gaps }, '{count} gap'))
  ].join(' · ');
  return <section className="diagram-workflow-preview diagram-plot-review">
    <h3 className="diagram-plot-heading" ref={headingRef} tabIndex={-1}>{t('检查图表', 'Review chart')}</h3>
    <p role="status">{summary}</p>
    {image && <img className={stacked ? 'diagram-stacked-chart-preview' : undefined} src={image} alt={t('图表预览', 'Chart preview')} />}
    <details onToggle={(event) => showTable(event.currentTarget.open)}>
      <summary>{t('查看所绘数值', 'View plotted values')}</summary>
      {table && <><div className="diagram-sheet-preview diagram-plot-values" tabIndex={0}>
        <table aria-label={t('所绘数值', 'Plotted values')}>
          <thead><tr><th scope="col">{sourceCell ? t('原单元格', 'Source cell') : t('原行', 'Source row')}</th>{showSeries && <th scope="col">{t('系列', 'Series')}</th>}
            <th scope="col">{titles.x}</th><th scope="col">{titles.y}</th>
            {intervals > 0 && <><th scope="col">{t('下界', 'Lower')}</th><th scope="col">{t('上界', 'Upper')}</th></>}</tr></thead>
          <tbody>{unitPoints.slice(offset, offset + batch).map(({ row, column, series, x, xText, y, lower, upper }) => <tr key={row + ':' + column}>
            <th scope="row">{sourceCell ? address(row, column) : row + 1}</th>{showSeries && <td dir="auto">{series}</td>}
            <td dir="ltr">{xText ?? x}</td><td dir="ltr">{y}</td>
            {intervals > 0 && <><td dir="ltr">{lower ?? '—'}</td><td dir="ltr">{upper ?? '—'}</td></>}
          </tr>)}</tbody>
        </table>
      </div>{unitPoints.length > batch && <Pagination offset={offset} size={batch} total={unitPoints.length} onChange={setOffset} countLabel={t('个点', 'points')} />}</>}
    </details>
    {issues.length > 0 && <div className="diagram-plot-issues">
      <PlotIssues issues={issues} title={t('请核对这些数据行', 'Review these source rows')} />
      <label className="diagram-check"><input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
        {t('按当前预览绘制可用数据', 'Use the valid data shown in the preview')}</label>
    </div>}
    <div className="dialog-actions">
      <Button onClick={onAdjust}>{t('调整数据列', 'Adjust columns')}</Button>
      <Button variant="primary" icon={ChartLine} disabled={issues.length > 0 && !checked} onClick={onInsert}>
        {repeat ? t('放入另一个图表', 'Insert another chart') : t('放入图表', 'Insert chart')}
      </Button>
    </div>
  </section>;
}

export function SheetPlot({ page, client, index, sheet, initial, available, onBack, onDownload, onInsert }) {
  const { t } = useLanguage();
  const [range, setRange] = useState(() => initial?.range ?? startingWorksheetRange(page));
  const [draft, setDraft] = useState(() => worksheetRangeText(range));
  const [mode, setMode] = useState(initial?.mode ?? 'line');
  const [layout, setPlotLayout] = useState(initial?.layout ?? 'overlay');
  const [scales, setScales] = useState(initial?.scales ?? { x: 'linear', y: 'linear' });
  const [headingPage, setHeadingPage] = useState(null);
  const [includeHidden, setIncludeHidden] = useState(initial?.includeHidden ?? false);
  const headers = headingPage && worksheetHeadings(headingPage, includeHidden);
  const [mapping, setMapping] = useState(null);
  const [traces, setTraces] = useState(initial?.mapping.traces ?? null);
  const [yTitle, setYTitle] = useState(initial?.yTitle ?? '');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const [rangeRef, focusRange] = useFocusRequest();
  const [headingRef, focusReview] = useFocusRequest();
  const rangeReady = draft.trim().toUpperCase() === worksheetRangeText(range);
  useEffect(focusRange, [focusRange]);

  useEffect(() => {
    let active = true;
    setHeadingPage(null);
    setMapping(null);
    setResult(null);
    setError('');
    readWorksheetHeadings(client, index, range).then(page => {
      if (!active) return;
      setHeadingPage(page);
      const include = range === initial?.range && initial.includeHidden === true;
      setIncludeHidden(include);
      const labels = worksheetHeadings(page, include);
      if (!labels.length) return;
      const saved = range === initial?.range && plotColumns(initial.mapping).every(column => labels[column - range.left] != null) ?
        initial.mapping : null;
      const suggested = suggestPlotColumns(labels, range.left);
      setMapping(saved?.traces ? { ...suggested, x: saved.x } : saved ?? suggested);
      setTraces((current) => saved?.traces ?? (current === null ? null : []));
    }).catch((failure) => {
      if (active && failure.name !== 'AbortError') setError(failure.message);
    });
    return () => { active = false; request.current++; };
  }, [client, index, range, initial]);

  function changeVisibility(include) {
    const labels = worksheetHeadings(headingPage, include);
    setIncludeHidden(include);
    setResult(null);
    setError('');
    if (!labels.length) { setMapping(null); return; }
    const visible = column => labels[column - range.left] != null;
    if (!mapping || !plotColumns(mapping).every(visible)) setMapping(suggestPlotColumns(labels, range.left));
    if (traces) setTraces(traces.filter(trace => [trace.y, trace.lower, trace.upper].every(col => col === null || visible(col))));
  }

  function changeRange(event) {
    event.preventDefault();
    try {
      const next = readRange(draft.trim());
      if (next.bottom <= next.top || next.right <= next.left || next.right - next.left >= worksheetColumnLimit) {
        setError(t('请选择表头、至少一行数据和 2 至 64 列。', 'Choose a header, at least one data row and 2 to 64 columns.'));
        return;
      }
      setDraft(worksheetRangeText(next));
      setRange(next);
    } catch {
      setError(t('请输入数据范围，例如 A1:E12。', 'Enter a cell range such as A1:E12.'));
    }
  }

  function chooseColumn(field, value) {
    setMapping((current) => ({ ...current, [field]: value === '' ? null : Number(value) }));
    setResult(null);
    setError('');
  }

  const choices = headers?.flatMap((heading, index) => {
    if (heading === null) return [];
    const id = range.left + index;
    const address = columnName(id);
    const header = previewPrefix(heading.trim(), 85);
    return { id, address, header, label: header ? address + ' · ' + header : address };
  }) ?? [];
  const wide = traces !== null;
  const config = wide && mapping ? { x: mapping.x, traces } : mapping;
  const stackable = canStackPlot(config);
  const stacked = stackable && layout === 'stacked';
  const units = traces?.map(({ name }) => /[（(]([^()（）]+)[）)]\s*$/u.exec(name)?.[1]);
  const sharedUnit = units?.[0] && units.every((value) => value === units[0]) ? units[0] : null;
  const defaultYTitle = t('测量值', 'Value') + (sharedUnit ? ' (' + sharedUnit + ')' : '');

  function chooseMode(nextMode) {
    if (nextMode === mode) return;
    setMode(nextMode);
    if (nextMode === 'column') setScales(({ x }) => ({ x: x === 'linear' ? 'category' : x, y: 'linear' }));
    setResult(null);
    setError('');
  }

  function setSeriesSource(layout) {
    if ((layout === 'columns') === wide) return;
    if (layout === 'rows') { setTraces(null); return; }
    const first = choices.find(({ id }) => id === mapping.y && id !== mapping.x);
    setTraces(first ? [measurementTrace(first)] : []);
  }

  function picker(field, label, optional = false) {
    return <label className="field" key={field}>{label}
      <select value={mapping[field] ?? ''} onChange={(event) => chooseColumn(field, event.target.value)} disabled={busy}>
        <option value="" disabled={!optional}>{optional ? t('不使用', 'None') : t('选择一列', 'Choose a column')}</option>
        {choices.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>;
  }

  async function preview() {
    if (!rangeReady || busy || !mapping) return;
    const id = ++request.current;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const columns = plotColumns(config);
      const projection = columns.length > 1 && await client.call('project', { index, includeHidden, columns, includeNumbers: true,
        first: range.top + 1, last: range.bottom, limit: plotRowLimit, ...(scales.x === 'date' && { dateColumn: config.x }) });
      if (id !== request.current) return;
      const axis = (field, fallback) => previewPrefix(headers[mapping[field] - range.left]?.trim() ?? '', 160) || fallback;
      const titles = { x: axis('x', 'X'), y: wide ? yTitle.trim() || defaultYTitle : axis('y', 'Y') };
      const plan = projection ? planWorksheetPlot(projection, columns, config, { titles, mode, available, scales,
        layout: stacked ? 'stacked' : 'overlay' }) : { issues: [{ code: 'columns' }] };
      if (!plan.items) { setResult(plan); return; }
      const { drawingPreview } = await import('./export.js');
      if (id !== request.current) return;
      const reviewTitles = scales.x === 'date' ? { ...titles, x: titles.x + ' (UTC)' } : titles;
      setResult({ ...plan, titles: reviewTitles, stacked, columns: mode === 'column', image: drawingPreview(figureScene(plan.items), sheet.name) });
      focusReview();
    } catch (failure) {
      if (id === request.current && failure.name !== 'AbortError') setError(failure.message);
    } finally {
      if (id === request.current) setBusy(false);
    }
  }

  return <div className="diagram-sheet-workflow diagram-sheet-plot">
    <div className="diagram-plot-navigation">
      <Button icon={ArrowLeft} onClick={onBack}>{t('返回工作表', 'Back to worksheets')}</Button>
      {onDownload && <Button icon={ArrowDownToLine} onClick={onDownload}>{t('下载源文件', 'Download source file')}</Button>}
    </div>
    {result?.items ? <PlotReview result={result} headingRef={headingRef} repeat={Boolean(initial)}
      onAdjust={() => { setResult(null); focusRange(); }}
      onInsert={() => onInsert(result, { sheet: index, range, mapping: config, mode,
        ...(includeHidden && { includeHidden }), ...(page.sourceEncoding && { sourceEncoding: page.sourceEncoding }),
        ...(wide && yTitle.trim() && { yTitle: yTitle.trim() }), ...(Object.values(scales).some((scale) => scale !== 'linear') && { scales }),
        ...(stacked && { layout: 'stacked' }) })} /> : <>
      <form className="diagram-workflow-range" onSubmit={changeRange}>
        <label className="field">{t('数据范围', 'Data range')}
          <input ref={rangeRef} dir="ltr" value={draft} disabled={busy} onChange={(event) => { setDraft(event.target.value); setResult(null); setError(''); }}
            aria-describedby="plot-range-guide" />
        </label>
        <button className="button" type="submit" disabled={busy}>{t('读取范围', 'Read range')}</button>
        <p id="plot-range-guide" className="muted">{t('范围首行为表头', 'Use the first row as headers')} · {sheet.name}</p>
      </form>
      <WorksheetVisibility page={headingPage} checked={includeHidden} busy={busy || !rangeReady}
        onChange={changeVisibility} />
      {headers?.length > 0 && mapping && <>
        <div className="diagram-plot-mode">
          <Segmented label={t('图表类型', 'Chart type')} value={mode} onChange={chooseMode}
            items={[{ id: 'line', label: t('折线', 'Line'), disabled: busy }, { id: 'scatter', label: t('散点', 'Scatter'), disabled: busy },
              { id: 'column', label: t('柱形', 'Columns'), disabled: busy }]} />
        </div>
        <div className="diagram-workflow-mapping">
          {picker('x', t('横轴 X', 'X axis'))}
          {wide ? !stacked && <label className="field">{t('纵轴标题', 'Y axis title')}
            <input maxLength={160} value={yTitle} placeholder={defaultYTitle} disabled={busy} onChange={(event) => setYTitle(event.target.value)} />
          </label> : picker('y', t('纵轴 Y', 'Y axis'))}
        </div>
        <details className="diagram-workflow-extra" open={initial?.mapping.traces || initial?.layout === 'stacked' ? true : undefined}>
          <summary>{t('系列和误差线', 'Series and error bars')}</summary>
          <div className="diagram-plot-layout">
            <Segmented label={t('系列来源', 'Series source')} value={wide ? 'columns' : 'rows'} onChange={setSeriesSource}
              items={[{ id: 'rows', label: t('按分组列', 'Use a group column'), disabled: busy },
                { id: 'columns', label: t('按测量列', 'Use measurement columns'), disabled: busy }]} />
          </div>
          {wide ? <PlotMeasurementColumns choices={choices} x={mapping.x} traces={traces} setTraces={setTraces} busy={busy} /> :
            <div className="diagram-workflow-mapping">
              {picker('series', t('系列列', 'Series column'), true)}
              {picker('lower', t('误差下界', 'Lower bound'), true)}
              {picker('upper', t('误差上界', 'Upper bound'), true)}
            </div>}
          {stackable && <div className="diagram-plot-arrangement">
            <Segmented label={t('图表布局', 'Chart layout')} value={layout} onChange={setPlotLayout}
              items={[{ id: 'overlay', label: t('叠加', 'Overlay'), disabled: busy },
                { id: 'stacked', label: t('上下分面', 'Stacked panels'), disabled: busy }]} />
            {stacked && <p className="muted">{t('共用横轴，每个分面各有纵轴。', 'The panels share an X axis and use separate Y axes.')}</p>}
          </div>}
        </details>
        <details className="diagram-workflow-extra" open={initial?.scales ? true : undefined}>
          <summary>{t('坐标轴刻度', 'Axis scales')}</summary>
          <div className="diagram-workflow-mapping">
            {['x', 'y'].map((axis) => <label className="field" key={axis}>
              {axis === 'x' ? t('横轴刻度', 'X scale') : t('纵轴刻度', 'Y scale')}
              <select disabled={busy} value={scales[axis]} onChange={(event) => setScales({ ...scales, [axis]: event.target.value })}>
                <option value="linear">{t('线性', 'Linear')}</option>
                {(axis === 'x' || mode !== 'column') && <option value="log">{t('对数（底数 10）', 'Logarithmic (base 10)')}</option>}
                {axis === 'x' && <><option value="date">{t('日期和时间', 'Date and time')}</option>
                  <option value="category">{t('分类标签', 'Categories')}</option></>}
              </select>
            </label>)}
          </div>
          {scales.x === 'date' && <p className="muted">{t('识别 Excel 日期和年-月-日格式，带时区的时间换算为 UTC。',
            'Reads Excel dates and year-month-day text. Explicit time zones are converted to UTC.')}</p>}
        </details>
        <div className="dialog-actions">
          <Button variant="primary" icon={ChartLine} disabled={busy || !rangeReady || mapping.x === null || (wide ? !traces.length : mapping.y === null)}
            onClick={preview}>{t('预览图表', 'Preview chart')}</Button>
        </div>
      </>}
      {busy && <Loader>{t('正在读取数值…', 'Reading values…')}</Loader>}
      {!headers && !error && <Loader>{t('正在读取表头…', 'Reading column headings…')}</Loader>}
      {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
      {result?.issues.length > 0 && <PlotIssues issues={result.issues} title={t('请选择可绘制的数据', 'Choose plottable data')} />}
    </>}
  </div>;
}
