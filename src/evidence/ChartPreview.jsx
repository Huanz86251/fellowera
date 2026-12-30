import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ChartNoAxesCombined, X } from 'lucide-react';
import { dashPattern } from '../diagram/styles.js';
import { downloadBlob } from '../shared/io.js';
import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, useFocusRequest } from '../shared/ui.jsx';
import { buildLineChart, chartEvidenceRecord, chartKeyColumns, layoutLineChart } from './line-chart.js';

const startingOptions = { xKind: 'month', xKey: 0, seriesKey: null, title: '', xLabel: '', yLabel: '', start: '', end: '' };
const loadChartDrawing = createFeatureLoader('Chart drawing', ['exportChartPdf'], () => import('./chart-drawing.js'));

function pointDescription(series, point, t) {
  const value = point.status === 'missing' ? t('缺测', 'Missing') : point.value?.display ?? t('待核对', 'Needs review');
  return [series.displayName, point.label, value, point.status === 'interpolated' && t('线性插值', 'Linear interpolation')]
    .filter(Boolean).join(' · ');
}

function nearestPoint(event, points, chart, bounds) {
  const screen = event.currentTarget.getScreenCTM();
  if (!screen) return null;
  const radius = event.pointerType === 'touch' || event.nativeEvent.pointerType === 'touch' ? 22 : 16;
  const intervals = chart.settings.xKind === 'month' ? chart.xMax - chart.xMin : 0;
  const horizontal = intervals ? Math.min(radius, (bounds.right - bounds.left) * Math.abs(screen.a) / (2 * intervals)) : radius;
  let nearest = null;
  let distance = radius;
  for (const point of points) {
    const x = screen.a * point.px + screen.c * point.py + screen.e - event.clientX;
    if (Math.abs(x) > horizontal) continue;
    const y = screen.b * point.px + screen.d * point.py + screen.f - event.clientY;
    const candidate = Math.hypot(x, y);
    if (candidate < distance) { distance = candidate; nearest = point; }
  }
  return nearest;
}

const chartPointNode = (svg, id) => svg?.querySelector('[data-chart-point="' + CSS.escape(id) + '"]');
const pointId = (point) => point.rowId ?? point.id;
const selectablePoints = (item) => [...item.points.filter(({ py }) => py !== null),
  ...item.interpolations.flatMap(({ points }) => points)];
const interpolatedStroke = dashPattern('dash', 2).join(' ');

function Figure({ chart, pick, selected, svgRef }) {
  const { t } = useLanguage();
  const [plotSize, setPlotSize] = useState({ width: 560, availableHeight: Infinity });
  const compactHeight = chart.series.length > 1 ? 224 : 274;
  const interpolationLabel = t('线性插值', 'Linear interpolation');
  const { width, height, bounds, xTicks, yTicks, series, legend } = useMemo(() => {
    const compact = plotSize.width < 360;
    const preferredHeight = compact ? compactHeight : 310;
    const layout = layoutLineChart(chart, plotSize.width, preferredHeight, interpolationLabel);
    const overflow = layout.legend.height - plotSize.availableHeight;
    return compact && overflow > 0 ?
      layoutLineChart(chart, plotSize.width, Math.max(188, preferredHeight - overflow), interpolationLabel) : layout;
  }, [chart, compactHeight, plotSize, interpolationLabel]);
  const points = useMemo(() => series.flatMap((item) => selectablePoints(item)
    .map((point) => ({ ...point, series: item.displayName }))).sort((a, b) => a.x - b.x || a.series.localeCompare(b.series)), [series]);
  const hoverInput = useMemo(() => window.matchMedia('(any-hover: hover)'), []);
  const [hovered, setHovered] = useState(undefined);
  const [focused, setFocused] = useState(null);
  const [tabStop, setTabStop] = useState(null);
  const [choiceAt, setChoiceAt] = useState(null);
  const [firstChoice, focusFirstChoice] = useFocusRequest();
  const inspect = points.find((point) => pointId(point) === (choiceAt ?? (hovered === undefined ? focused ?? selected : hovered)));
  const atPosition = (point) => points.filter(({ px, py }) => px === point.px && py === point.py);
  const coincident = inspect ? atPosition(inspect) : [];
  const choosing = choiceAt !== null && coincident.length > 1;
  const tabPoint = points.find((point) => pointId(point) === (tabStop ?? selected)) ?? points[0];
  const axisUnit = chart.unit;
  const { title, xLabel, yLabel } = chart.settings;

  useLayoutEffect(() => {
    const plot = svgRef.current.parentElement;
    const viewport = plot.closest('.evidence-dock-body');
    function measure() {
      if (!plot.clientWidth) return;
      const width = Math.min(560, Math.max(280, plot.clientWidth));
      const availableHeight = viewport ? Math.max(0, viewport.clientHeight - 2) : Infinity;
      setPlotSize((previous) => previous.width === width && previous.availableHeight === availableHeight ?
        previous : { width, availableHeight });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(plot);
    if (viewport) observer.observe(viewport);
    return () => observer.disconnect();
  }, [svgRef]);

  function keyPoint(event, id) {
    const { key } = event;
    if (key === 'Enter' || key === ' ') { event.preventDefault(); openPoint(id); return; }
    const index = points.findIndex((point) => pointId(point) === id);
    const shifts = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: points.length - 1 };
    if (!Object.hasOwn(shifts, key)) return;
    event.preventDefault();
    const next = points[Math.min(points.length - 1, Math.max(0, shifts[key]))];
    chartPointNode(svgRef.current, pointId(next))?.focus({ preventScroll: true });
  }

  function openPoint(id) {
    setChoiceAt(null);
    setHovered(undefined);
    pick(id);
  }

  function closeChoices() {
    setChoiceAt(null);
    setHovered(undefined);
    chartPointNode(svgRef.current, choiceAt)?.focus({ preventScroll: true });
  }

  function selectPoint(event) {
    if (event.detail === 0) {
      const node = event.target.closest('[data-chart-point]');
      if (node) openPoint(node.dataset.chartPoint);
      return;
    }
    const point = nearestPoint(event, points, chart, bounds);
    if (!point) return;
    if (atPosition(point).length === 1) openPoint(pointId(point));
    else {
      setChoiceAt(pointId(point));
      focusFirstChoice();
    }
  }

  return <figure className="evidence-chart-plot">
  <svg ref={svgRef} className="evidence-figure" viewBox={'0 0 ' + width + ' ' + legend.height}
    aria-label={title || t('计算结果折线图', 'Calculated line chart')} fontFamily="Arial, sans-serif"
    onPointerMove={(event) => {
      if (!hoverInput.matches || event.pointerType === 'touch' || event.nativeEvent.sourceCapabilities?.firesTouchEvents) return;
      const point = nearestPoint(event, points, chart, bounds);
      setHovered(point ? pointId(point) : null);
    }} onPointerLeave={() => setHovered(undefined)} onClick={selectPoint}>
    <title>{title || t('计算结果折线图', 'Calculated line chart')}</title>
    <desc>{legend.entries.some(({ strokeStyle }) => strokeStyle === 'dash') ?
      t('缺测和待核对的点断开原始线段。虚线表示插值。', 'Missing and unresolved values break the original lines. Dashed lines show interpolation.') :
      t('缺测和待核对的点断开线段。', 'Missing and unresolved values break the line.')}</desc>
    <rect width={width} height={legend.height} fill="#fff" />
    {title && <text x={bounds.left} y="26" fill="#1a2a25" fontSize="19" fontWeight="600">{title}</text>}
    <g fill="#30433b" fontSize="13">
      {xTicks.map(({ x, label }) => <g key={label + x}>
        <line x1={x} x2={x} y1={bounds.bottom} y2={bounds.bottom + 5} stroke="#73827a" />
        <text x={x} y={bounds.bottom + 20} textAnchor="middle">{label}</text>
      </g>)}
      {yTicks.map(({ y, label }) => <g key={label + y}>
        <line x1={bounds.left} x2={bounds.right} y1={y} y2={y} stroke="#dce4df" />
        <text x={bounds.left - 9} y={y + 4} textAnchor="end">{label}{axisUnit === '%' ? '%' : ''}</text>
      </g>)}
      {xLabel && <text x={(bounds.left + bounds.right) / 2} y={height - 12} textAnchor="middle">{xLabel}</text>}
      {(yLabel || axisUnit && axisUnit !== '%') && <text x="22" y={(bounds.top + bounds.bottom) / 2} textAnchor="middle"
        transform={'rotate(-90 22 ' + (bounds.top + bounds.bottom) / 2 + ')'}>{[yLabel, axisUnit].filter(Boolean).join(' · ')}</text>}
    </g>
    <path d={'M ' + bounds.left + ' ' + bounds.top + ' V ' + bounds.bottom + ' H ' + bounds.right} fill="none" stroke="#596c63" />
    {series.map((item) => <g key={item.name} aria-label={item.displayName || t('计算结果', 'Calculated results')}>
      {item.segments.filter((segment) => segment.length > 1).map((segment) => <polyline key={segment[0].label}
        points={segment.map(({ px, py }) => px + ',' + py).join(' ')} fill="none" stroke={item.color} strokeWidth="2" />)}
      {item.interpolations.map(({ from, to, points }) => <polyline key={points[0].id}
        points={[from, ...points, to].map(({ px, py }) => px + ',' + py).join(' ')} fill="none"
        stroke={item.color} strokeWidth="2" strokeDasharray={interpolatedStroke} />)}
      {selectablePoints(item).map((point) => {
        const id = pointId(point);
        return <g key={id} className="evidence-chart-point" role="button" tabIndex={tabPoint && pointId(tabPoint) === id ? 0 : -1}
          data-chart-point={id} aria-label={pointDescription(item, point, t)} aria-pressed={id === selected}
          data-inspected={inspect && pointId(inspect) === id || undefined}
          onFocus={() => { setHovered(undefined); setTabStop(id); setFocused(id); }} onBlur={() => setFocused(null)}
          onKeyDown={(event) => keyPoint(event, id)}>
          <title>{pointDescription(item, point, t)}</title>
          <circle cx={point.px} cy={point.py} r="11" fill="transparent" data-chart-hit="" />
          <circle cx={point.px} cy={point.py} r={id === selected ? 5.5 : 3.7}
            fill={id === selected || point.status === 'interpolated' ? '#fff' : item.color} stroke={item.color} strokeWidth="2" />
        </g>;
      })}
    </g>)}
    {legend.entries.length > 0 && <g aria-label={t('系列图例', 'Series legend')}>
      {legend.entries.map(({ id, name, color, x, y, lines, strokeStyle }) => <g key={id} aria-label={name}>
        <line x1={x} x2={x + legend.sampleWidth} y1={y} y2={y} stroke={color} strokeWidth="2"
          strokeDasharray={strokeStyle === 'dash' ? interpolatedStroke : undefined} />
        {lines.map(({ value, y: baseline }) => <text key={baseline} x={x + legend.labelInset} y={baseline}
          fill="#30433b" fontSize={legend.fontSize}>{value}</text>)}
      </g>)}
    </g>}
  </svg>
  <figcaption className="evidence-chart-inspect" data-chart-inspect="">
    {inspect ? <><strong>{inspect.label}</strong>
      {inspect.series && (coincident.length === 1 || focused === pointId(inspect) || selected === pointId(inspect)) && <span>{inspect.series}</span>}
      {inspect.status === 'interpolated' && <span>{interpolationLabel}</span>}
      {coincident.length > 1 && <span>{t('{count} 条系列在此重合', '{count} overlapping series', { count: coincident.length })}</span>}
      <output aria-live="off" aria-label={t('图点数值', 'Point value')}>{inspect.value.display}{axisUnit && axisUnit !== '%' ? ' ' + axisUnit : ''}</output></> :
      <span>{t('指向数据点查看数值，选中可核对出处。', 'Point to a value to inspect it. Select it to check the sources.')}</span>}
  </figcaption>
  {choosing && <div className="evidence-chart-choices" role="group" aria-label={t('选择要核对的系列', 'Choose a series to review')}
    onKeyDown={(event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeChoices();
    }}>
    <div><strong>{t('选择要核对的系列', 'Choose a series to review')}</strong>
      <IconButton icon={X} label={t('关闭系列选择', 'Close series choices')} onClick={closeChoices} /></div>
    {coincident.map((point, index) => <Button key={pointId(point)} ref={index === 0 ? firstChoice : undefined}
      onClick={() => openPoint(pointId(point))}><span>{point.series}{point.status === 'interpolated' && ' · ' + interpolationLabel}</span>
      <strong>{point.value.display}</strong></Button>)}
  </div>}
  </figure>;
}

function InterpolatedPoint({ estimate, heading, openEndpoint }) {
  const { t } = useLanguage();
  const { point, from, to, name, unit } = estimate;
  const exact = from.value.exact + ' + (' + to.value.exact + ' − ' + from.value.exact + ') × ' +
    (point.weight.includes('/') ? '(' + point.weight + ')' : point.weight) + ' = ' + point.value.exact;
  return <section className="evidence-chart-estimate" aria-label={t('插值详情', 'Interpolation details')}>
    <h4 tabIndex="-1" ref={heading}>{t('线性插值', 'Linear interpolation')} · {point.label}</h4>
    <p><strong>{point.value.display}{unit && unit !== '%' ? ' ' + unit : ''}</strong>
      <span>{[name, from.label + '–' + to.label].filter(Boolean).join(' · ')}</span></p>
    <code>{exact}</code>
    <div className="evidence-actions">{[from, to].map(({ rowId, label, value }) => <Button key={rowId}
      onClick={() => openEndpoint(rowId)}>{t('核对端点 {label}', 'Check endpoint {label}', { label })} · {value.display}</Button>)}</div>
  </section>;
}

export function ChartPreview({ receipt, selected, pick, publish, assetBase, signal, initialSettings = null }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(initialSettings ?? startingOptions);
  const [error, setError] = useState('');
  const [applied, setApplied] = useState(initialSettings);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [estimateId, setEstimateId] = useState(null);
  const [chartHeading, focusChart] = useFocusRequest();
  const [estimateHeading, focusEstimate] = useFocusRequest();
  const svg = useRef(null);
  const keys = chartKeyColumns(receipt);
  const { chart, chartError } = useMemo(() => {
    if (!applied) return {};
    try { return { chart: buildLineChart(receipt, applied) }; }
    catch (failure) { return { chartError: failure.message }; }
  }, [applied, receipt]);
  const estimates = useMemo(() => new Map(chart?.series.flatMap(({ displayName: name, interpolations }) => (interpolations ?? [])
    .flatMap(({ from, to, points }) => points.map((point) => [point.id, { point, from, to, name, unit: chart.unit }])))), [chart]);
  const estimate = estimates.get(estimateId);
  const update = (name, value) => setSettings((current) => ({ ...current, [name]: value }));
  function submit(event) {
    event.preventDefault();
    try { buildLineChart(receipt, settings); setApplied(settings); setEstimateId(null); setError(''); setOpen(false); focusChart(); }
    catch (failure) { setError(failure.message); }
  }
  function saveSvg() {
    const figure = svg.current.cloneNode(true);
    const [, , width, height] = figure.getAttribute('viewBox').split(' ').map(Number);
    figure.setAttribute('width', '720');
    figure.setAttribute('height', String(Math.round(720 * height / width)));
    for (const area of figure.querySelectorAll('[data-chart-hit]')) area.remove();
    for (const control of figure.querySelectorAll('[tabindex]')) {
      for (const attribute of ['tabindex', 'role', 'aria-label', 'aria-pressed', 'class', 'data-chart-point', 'data-inspected']) {
        control.removeAttribute(attribute);
      }
    }
    downloadBlob(new Blob([new XMLSerializer().serializeToString(figure)], { type: 'image/svg+xml' }), 'evidence-chart.svg');
  }
  function restorePoint(id) {
    const point = chartPointNode(svg.current, id);
    if (!point) { focusChart(); return; }
    point.focus({ preventScroll: true });
    svg.current.parentElement.scrollIntoView({ block: 'end', inline: 'nearest' });
  }
  function openPoint(id) {
    if (estimates.has(id)) {
      setEstimateId(id);
      focusEstimate();
      return;
    }
    setEstimateId(null);
    pick(id, () => restorePoint(id));
  }
  async function savePdf() {
    if (exporting || signal.aborted) return;
    setExporting(true);
    setExportError('');
    try {
      const { exportChartPdf } = await loadChartDrawing(signal);
      const pdf = await exportChartPdf(chart, signal, assetBase);
      signal.throwIfAborted();
      downloadBlob(pdf, 'evidence-chart.pdf');
    } catch (failure) { if (!signal.aborted) setExportError(failure.message); }
    finally { if (!signal.aborted) setExporting(false); }
  }
  return <section className="evidence-chart" aria-label={t('折线图', 'Line chart')}>
    <Button icon={ChartNoAxesCombined} aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? t('收起图表设置', 'Hide chart settings') : applied ? t('调整图表设置', 'Edit chart settings') :
        t('绘制折线图', 'Build line chart')}
    </Button>
    {open && <form className="evidence-chart-settings" onSubmit={submit}>
      <div className="evidence-fields">
        <label>{t('横轴类型', 'Horizontal axis')}
          <select aria-label={t('横轴类型', 'Horizontal axis')} value={settings.xKind} onChange={(event) => update('xKind', event.target.value)}>
            <option value="month">{t('月份（YYYY-MM）', 'Month (YYYY-MM)')}</option>
            <option value="number">{t('有序数值', 'Ordered numbers')}</option>
          </select>
        </label>
        <label>{t('横轴匹配列', 'Horizontal key')}
          <select aria-label={t('横轴匹配列', 'Horizontal key')} value={settings.xKey} onChange={(event) => update('xKey', Number(event.target.value))}>
            {keys.map((key, i) => <option key={key} value={i}>{key}</option>)}
          </select>
        </label>
        {keys.length > 1 && <label>{t('系列匹配列', 'Series key')}
          <select aria-label={t('系列匹配列', 'Series key')} value={settings.seriesKey ?? ''}
            onChange={(event) => update('seriesKey', event.target.value === '' ? null : Number(event.target.value))}>
            <option value="">{t('单一系列', 'Single series')}</option>
            {keys.map((key, i) => <option key={key} value={i} disabled={i === settings.xKey}>{key}</option>)}
          </select>
        </label>}
        {[[t('图表标题', 'Chart title'), 'title'], [t('横轴名称', 'Horizontal label'), 'xLabel'],
          [t('纵轴名称', 'Vertical label'), 'yLabel']].map(([label, name]) =>
          <label key={name}>{label}<input value={settings[name]} maxLength={80} onChange={(event) => update(name, event.target.value)} /></label>)}
        {settings.xKind === 'month' && [[t('起始月', 'First month'), 'start'], [t('结束月', 'Last month'), 'end']].map(([label, name]) =>
          <label key={name}>{label}<input value={settings[name]} placeholder="YYYY-MM" maxLength={7}
            onChange={(event) => update(name, event.target.value)} /></label>)}
        <label>{t('缺测处理', 'Missing values')}
          <select aria-label={t('缺测处理', 'Missing values')} value={settings.interpolation ?? 'none'}
            onChange={(event) => update('interpolation', event.target.value)}>
            <option value="none">{t('保留缺口', 'Keep gaps')}</option>
            <option value="linear">{t('区间内线性插值', 'Linear interpolation')}</option>
          </select>
        </label>
      </div>
      {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
      <Button type="submit" variant="primary">{t('预览折线图', 'Preview line chart')}</Button>
    </form>}
    {chartError && <p role="status" className="error-text">{chartError}</p>}
    {chart && <>
      <h4 tabIndex="-1" ref={chartHeading}>{t('折线图预览', 'Line chart preview')}</h4>
      <Figure chart={chart} pick={openPoint} selected={estimate?.point.id ?? selected} svgRef={svg} />
      {estimate && <InterpolatedPoint estimate={estimate} heading={estimateHeading}
        openEndpoint={(id) => pick(id, () => restorePoint(estimate.point.id))} />}
      {chart.interpolation === 'linear' && !estimates.size && <p className="muted" role="status">
        {t('当前范围内没有可在两个有效结果之间插值的缺测。', 'No missing values in this range fall between two usable results.')}</p>}
      <div className="evidence-chart-key">{chart.series.map((series) => {
        const gaps = series.points.filter(({ y }) => y === null);
        return <div key={series.name}><span className="evidence-key-color" style={{ backgroundColor: series.color }} />
          <strong>{series.displayName || t('计算结果', 'Calculated results')}</strong>
          {gaps.length > 0 && <small>{t('缺口', 'Gaps')} {gaps.filter(({ rowId }) => !rowId).map(({ label }) => label).join(', ')}</small>}
          {gaps.filter(({ rowId }) => rowId).map(({ label, rowId }) => (
            <button key={rowId} type="button" className="evidence-text-button" onClick={() => openPoint(rowId)}>{label}</button>
          ))}
        </div>;
      })}</div>
      <div className="evidence-actions">
        <Button icon={ArrowDownToLine} onClick={saveSvg}>{t('下载 SVG', 'Download SVG')}</Button>
        <Button icon={ArrowDownToLine} disabled={exporting} onClick={savePdf}>{t('下载矢量 PDF', 'Download vector PDF')}</Button>
        <Button icon={ArrowDownToLine} onClick={() => downloadBlob(
          new Blob([JSON.stringify(chartEvidenceRecord(chart, receipt), null, 2)], { type: 'application/json' }), 'evidence-chart.json')}>
          {t('下载数据与出处', 'Download data and sources')}
        </Button>
      </div>
      {exportError && <p role="alert" className="error-text"><FailureMessage failure={exportError} /></p>}
      {publish?.(chart)}
    </>}
  </section>;
}
