import { useRef, useState } from 'react';
import { Button, Dialog, Segmented } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { angularMode, arcLengthKind, defaultArcRange, defaultDimensionScale, dimensionEnds, dimensionOffsetLimit, dimensionSeriesLayout,
  dimensionSpan, dimensionUnits, isCircularArc, maxSeriesSpacing, minAngleRadius, minRadialLeader, minSeriesSpacing, ordinateKind,
  ordinateSpan, radialMode, radialOutline, radialSpan, readDimensionScale, seriesMode, validArcRange } from './dimensions.js';
import { adjacentAngularDimension, detachedAngularDimension, detachedRadialDimension, dimensionBoxEnds, dimensionSeriesAxis,
  radialDimensionBasis, resolveDimensionEnd, resolveEnd, reverseDimensionSeries } from './model.js';
import { figureBounds, figureFamily, figureItem } from './scene.js';

export function DimensionAction({ onClick, ...props }) {
  const contact = useRef(null);
  return <Button {...props} onClick={onClick} onTouchStart={(event) => {
    contact.current = event.touches.length === 1 ? event.changedTouches[0] : null;
  }} onTouchCancel={() => { contact.current = null; }} onTouchEnd={(event) => {
    const start = contact.current;
    contact.current = null;
    const end = event.changedTouches[0];
    if (!start || !end || start.identifier !== end.identifier || event.touches.length ||
        !event.currentTarget.contains(document.elementFromPoint(end.clientX, end.clientY))) return;
    // Chromium can omit the synthesized click directly after a canvas touch drag.
    event.preventDefault();
    if (Math.hypot(end.clientX - start.clientX, end.clientY - start.clientY) <= 10) onClick();
  }} />;
}

function DimensionPreview({ drawing, name, reference, anchors, datum, numbered }) {
  const { x, y, width, height } = figureBounds(reference ? [drawing, reference] : [drawing], numbered ? 22 : 12);
  const readings = numbered ? name : drawing.labels.map(({ value }) => value).join(', ');
  const numberSize = Math.min(36, Math.max(16, width / 28, height / 10));
  return <svg className={'diagram-dimension-preview' + (numbered ? ' diagram-coordinate-preview' : '')}
    viewBox={[x, y, width, height].join(' ')} role="img" aria-label={numbered ? name : name + ' ' + readings}>
    <title>{readings}</title>
    {reference && <path d={reference.d} fill="none" stroke="currentColor" opacity=".35" vectorEffect="non-scaling-stroke" />}
    {drawing.paths.map(({ d, width, stroke, dash, fill }, index) => <path key={index} d={d} stroke={stroke}
      strokeWidth={width} strokeDasharray={dash?.join(' ')} fill={fill ?? 'none'} strokeLinecap="round" strokeLinejoin="round" />)}
    {anchors?.map(([cx, cy], index) => <g key={index}>
      <circle cx={cx} cy={cy} r={index === datum ? 4.5 : 2.6}
        fill={index === datum ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1" />
      {numbered && <text x={cx + 7} y={cy + numberSize * .64} fontSize={numberSize} fill="currentColor">{index + 1}</text>}
    </g>)}
    {!numbered && drawing.labels.map((line, index) => <text key={index} x={line.x} y={line.y} textAnchor="middle"
      fontSize={line.fontSize} fontFamily={figureFamily} fill={line.color}
      fontWeight={line.bold ? 700 : undefined} fontStyle={line.italic ? 'italic' : undefined}
      textDecoration={line.underline ? 'underline' : undefined}>{line.value}</text>)}
  </svg>;
}

function DimensionPrecision({ value, change }) {
  const { t } = useLanguage();
  return <label className="field">{t('小数位', 'Decimal places')}
    <select value={value} onChange={(event) => change(Number(event.target.value))}>
      {[0, 1, 2, 3, 4].map((digits) => <option key={digits} value={digits}>{digits}</option>)}
    </select>
  </label>;
}

function useLengthScale(scale, span) {
  const current = scale ?? defaultDimensionScale;
  const [unit, setUnit] = useState(current.unit);
  const [precision, setPrecision] = useState(current.precision);
  const [entered, setEntered] = useState({ span, value: '' });
  const known = entered.span === span ? entered.value : '';
  const setKnown = (value) => setEntered({ span, value });
  const factor = unit === 'px' ? 1 : known !== '' ? Number(known) / span : unit === current.unit ? current.factor : 0;
  const scaleValid = factor >= 1e-9 && factor <= 1e9;
  const previewScale = scaleValid ? { unit, factor, precision } : current;
  function preparedScale() {
    if (unit === current.unit && factor === current.factor) return precision === current.precision ? scale : readDimensionScale({ ...current, precision });
    return readDimensionScale({ unit, factor, precision });
  }
  return { span, current, unit, setUnit, precision, setPrecision, known, setKnown, scaleValid, previewScale, preparedScale };
}

function DimensionCalibration({ calibration, knownLabel }) {
  const { t } = useLanguage();
  const { span, current, unit, setUnit, precision, setPrecision, known, setKnown, scaleValid } = calibration;
  return <details className="diagram-dimension-scale">
    <summary>{t('校准本页尺寸', 'Calibrate this page')}</summary>
    <div className="diagram-dimension-fields">
      <label className="field">{t('测量单位', 'Unit')}
        <select value={unit} onChange={(event) => { setUnit(event.target.value); setKnown(''); }}>
          {dimensionUnits.map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      <DimensionPrecision value={precision} change={setPrecision} />
    </div>
    {unit !== 'px' && <label className="field">{knownLabel ?? t('这段的已知长度', 'Known distance')} ({unit})
      <input type="number" step="any" min="0" value={known} onChange={(event) => setKnown(event.target.value)}
        disabled={span === 0} placeholder={unit === current.unit ? String(Number((span * current.factor).toPrecision(8))) : undefined} />
    </label>}
    {unit !== 'px' && span === 0 && <p className="muted">{t('请选一段长度大于零的尺寸来校准。', 'Choose a nonzero dimension to calibrate this page.')}</p>}
    {known !== '' && span > 0 && !scaleValid && <p className="muted" role="status">
      {t('请输入有效的正数长度。', 'Enter a positive distance within the supported range.')}
    </p>}
  </details>;
}

function LinearDimensionForm({ item, nodes, scale, close, save }) {
  const { t } = useLanguage();
  const [draft, setDraft] = useState(item);
  const [offset, setOffset] = useState(String(item.dimension.offset));
  const firstId = item.from.port?.id;
  const box = firstId && firstId === item.to.port?.id && nodes.get(firstId);
  const offsetValid = offset.trim() !== '' && Math.abs(Number(offset)) <= dimensionOffsetLimit;
  const measured = { ...draft, dimension: { ...draft.dimension, offset: offsetValid ? Number(offset) : draft.dimension.offset } };
  const span = dimensionSpan(resolveEnd(measured.from, nodes), resolveEnd(measured.to, nodes), measured.dimension.mode);
  const calibration = useLengthScale(scale, span);
  const drawing = figureItem(measured, nodes, undefined, true, undefined, calibration.previewScale);
  function changeMode(mode) {
    if (mode === draft.dimension.mode) return;
    if (box && (mode === 'vertical') !== (draft.dimension.mode === 'vertical')) {
      const across = mode === 'vertical' ? box.width : box.height;
      setOffset(String(Math.min(dimensionOffsetLimit, 30 + across / 2) * (Number(offset) < 0 ? -1 : 1)));
    }
    calibration.setKnown('');
    setDraft({ ...draft, ...(box && dimensionBoxEnds(box, mode)), dimension: { ...draft.dimension, mode } });
  }
  function submit(event) {
    event.preventDefault();
    if (offsetValid && calibration.scaleValid) save(measured, calibration.preparedScale());
  }
  return <form className="diagram-dimension-form" onSubmit={submit}>
      <Segmented label={t('测量方向', 'Measurement direction')} value={draft.dimension.mode} onChange={changeMode} items={[
        { id: 'aligned', label: t('沿两点', 'Aligned') },
        { id: 'horizontal', label: t('水平', 'Horizontal') },
        { id: 'vertical', label: t('垂直', 'Vertical') },
      ]} />
      <DimensionPreview drawing={drawing} name={t('尺寸预览', 'Dimension preview')} />
      <div className="diagram-dimension-fields">
        <label className="field">{t('标注偏移（画布单位）', 'Offset (drawing units)')}
          <input type="number" min={-dimensionOffsetLimit} max={dimensionOffsetLimit} step="any" required value={offset}
            onChange={(event) => setOffset(event.target.value)} />
        </label>
        <Button onClick={() => setOffset(String(-Number(offset) || -30))} disabled={!offsetValid}>{t('换到另一侧', 'Flip side')}</Button>
      </div>
      {draft.label && <Button onClick={() => setDraft({ ...draft, label: '' })}>{t('使用测量值', 'Use measured value')}</Button>}
      <DimensionCalibration calibration={calibration} />
      <div className="dialog-actions">
        <Button onClick={close}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!offsetValid || !calibration.scaleValid}>{t('应用', 'Apply')}</Button>
      </div>
    </form>;
}

function AngularDimensionDialog({ item, nodes, sources, scale, close, save, editing }) {
  const { t } = useLanguage();
  const [draft, setDraft] = useState(item);
  const [radius, setRadius] = useState(String(Number(item.dimension.radius.toFixed(2))));
  const value = Number(radius);
  const radiusValid = radius.trim() !== '' && value >= minAngleRadius && value <= dimensionOffsetLimit;
  const angle = draft.dimension;
  const measured = { ...draft, dimension: { ...angle, radius: radiusValid ? value : angle.radius } };
  const drawing = figureItem(measured, nodes, undefined, true, undefined, scale, sources);
  const adjacent = adjacentAngularDimension(draft, nodes, sources);
  const change = (fields) => setDraft({ ...draft, dimension: { ...angle, ...fields } });
  return <Dialog title={editing ? t('编辑角度标注', 'Edit angle') : t('添加角度标注', 'Add angle')} dismiss={close}
    className="diagram-dimension-dialog">
    <form className="diagram-dimension-form" onSubmit={(event) => {
      event.preventDefault();
      if (radiusValid) save(measured, scale);
    }}>
      <Segmented label={t('标注哪一侧', 'Angle side')} value={angle.reflex ? 'reflex' : 'minor'}
        onChange={(side) => change({ reflex: side === 'reflex' })} items={[
          { id: 'minor', label: t('较小角', 'Smaller angle') }, { id: 'reflex', label: t('较大角', 'Reflex angle') },
        ]} />
      <DimensionPreview drawing={drawing} name={t('角度预览', 'Angle preview')} />
      <div className="diagram-dimension-fields">
        <label className="field">{t('弧线半径', 'Arc radius')}
          <input type="number" min={minAngleRadius} max={dimensionOffsetLimit} step="any" required
            value={radius} onChange={(event) => setRadius(event.target.value)} />
        </label>
        <DimensionPrecision value={angle.precision} change={(precision) => change({ precision })} />
      </div>
      {adjacent !== draft && <Button onClick={() => setDraft(adjacent)}>{t('切换相邻角', 'Use adjacent angle')}</Button>}
      {draft.label && <Button onClick={() => setDraft({ ...draft, label: '' })}>{t('使用测量值', 'Use measured value')}</Button>}
      {drawing.dimension.unavailable && <div>
        <p className="muted" role="status">{t('让两条直线相接或相交，就能恢复自动测量。', 'Bring the two straight lines together to restore the reading.')}</p>
        <Button onClick={() => setDraft(detachedAngularDimension(draft))}>{t('保留上次读数', 'Keep last reading')}</Button>
      </div>}
      <div className="dialog-actions">
        <Button onClick={close}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!radiusValid}>{t('应用', 'Apply')}</Button>
      </div>
    </form>
  </Dialog>;
}

function ArcRangeFields({ values, change, valid }) {
  const { t } = useLanguage();
  const labels = [t('起点（%）', 'Start (%)'), t('终点（%）', 'End (%)')];
  return <details className="diagram-dimension-scale">
    <summary>{t('测量一段圆弧', 'Measure part of the arc')}</summary>
    <div className="diagram-dimension-fields diagram-arc-range">
      {labels.map((label, index) => <label key={label} className="field">{label}
        <input type="number" min="0" max="100" step="any" required value={values[index]}
          onChange={(event) => change(values.map((value, at) => at === index ? event.target.value : value))} />
      </label>)}
    </div>
    <p className="muted">{t('从原弧的起点开始，按弧线方向计算百分比。', 'Percentages run from the original start along the arc.')}</p>
    {!valid && <p className="muted" role="status">{t('终点必须大于起点。', 'The end must be greater than the start.')}</p>}
  </details>;
}

function RadialDimensionForm({ item, kind, nodes, scale, close, save }) {
  const { t } = useLanguage();
  const [draft, setDraft] = useState(item);
  const [direction, setDirection] = useState(String(Number(item.dimension.direction.toFixed(2))));
  const [leader, setLeader] = useState(String(Number(item.dimension.leader.toFixed(2))));
  const [arcRange, setArcRange] = useState(() => (item.dimension.range ?? defaultArcRange).map((position) => String(position * 100)));
  const arcLength = kind === arcLengthKind;
  const percentages = arcRange.map((value) => Number(value) / 100);
  const rangeValid = arcRange.every((value) => value.trim() !== '') && validArcRange(percentages);
  const angleValid = direction.trim() !== '' && Number(direction) >= 0 && Number(direction) <= 360;
  const outside = draft.dimension.placement === 'outside';
  const movesFromOutline = outside || arcLength;
  const leaderValid = leader.trim() !== '' && Number(leader) >= minRadialLeader && Number(leader) <= dimensionOffsetLimit;
  const { range: previousRange, ...initial } = draft.dimension;
  const range = rangeValid ? percentages : previousRange ?? defaultArcRange;
  const dimension = { ...initial, kind, direction: angleValid ? Number(direction) % 360 : initial.direction,
    leader: leaderValid ? Number(leader) : initial.leader, ...(arcLength && (range[0] !== 0 || range[1] !== 1) && { range }) };
  const measured = { ...draft, dimension };
  const basis = radialDimensionBasis(measured, nodes);
  const preview = arcLength ? t('弧长预览', 'Arc length preview') : isCircularArc(basis) ? t('圆弧尺寸预览', 'Arc dimension preview') :
    t('圆尺寸预览', 'Circle dimension preview');
  const calibration = useLengthScale(scale, basis.unavailable ? 0 : radialSpan(basis, dimension));
  const drawing = figureItem(measured, nodes, undefined, true, undefined, calibration.previewScale);
  const valid = (arcLength ? rangeValid : angleValid) && (!movesFromOutline || leaderValid) && calibration.scaleValid;
  return <form className="diagram-dimension-form" onSubmit={(event) => {
    event.preventDefault();
    if (valid) save(measured, calibration.preparedScale());
  }}>
    <DimensionPreview drawing={drawing} name={preview} reference={radialOutline(basis)} />
    <Segmented label={t('标注位置', 'Label placement')} value={dimension.placement} onChange={(placement) =>
      setDraft({ ...draft, dimension: { ...draft.dimension, placement } })} items={[
      { id: 'outside', label: t(arcLength ? '外侧' : '圆外', 'Outside') }, { id: 'inside', label: t(arcLength ? '内侧' : '圆内', 'Inside') },
    ]} />
    <div className="diagram-dimension-fields">
      {!arcLength && <label className="field">{t('引线方向（°）', 'Leader direction (°)')}
        <input type="number" min="0" max="360" step="any" required value={direction}
          onChange={(event) => setDirection(event.target.value)} />
      </label>}
      {movesFromOutline && <label className="field">{arcLength ? t('标注间距', 'Arc offset') : t('引线长度', 'Leader length')}
        <input type="number" min={minRadialLeader} max={dimensionOffsetLimit} step="any" required value={leader}
          onChange={(event) => setLeader(event.target.value)} />
      </label>}
    </div>
    {arcLength && <ArcRangeFields values={arcRange} change={setArcRange} valid={rangeValid} />}
    {draft.label && <Button onClick={() => setDraft({ ...draft, label: '' })}>{t('使用测量值', 'Use measured value')}</Button>}
    {basis.unavailable && <div>
      <p className="muted" role="status">{arcLength ? t('恢复圆弧后，读数会自动更新。', 'Restore the circular arc to resume measuring.') :
        t('恢复圆形或圆弧后，读数会自动更新。', 'Restore the circle or circular arc to resume measuring.')}</p>
      <Button onClick={() => setDraft(detachedRadialDimension(draft))}>{t('保留上次读数', 'Keep last reading')}</Button>
    </div>}
    <DimensionCalibration calibration={calibration} knownLabel={arcLength ? t('已知弧长', 'Known arc length') :
      kind === 'diameter' ? t('已知直径', 'Known diameter') : t('已知半径', 'Known radius')} />
    <div className="dialog-actions">
      <Button onClick={close}>{t('取消', 'Cancel')}</Button>
      <Button type="submit" variant="primary" disabled={!valid}>{t('应用', 'Apply')}</Button>
    </div>
  </form>;
}

function LengthDimensionDialog({ radialOption, coordinateOption, ...props }) {
  const { t } = useLanguage();
  const radial = props.item.dimension.mode === radialMode ? props.item : radialOption;
  const [kind, setKind] = useState(radial?.dimension.kind ?? 'linear');
  return <Dialog title={props.editing ? t('编辑尺寸', 'Edit dimension') : t('添加尺寸', 'Add dimension')} dismiss={props.close}
    className="diagram-dimension-dialog">
    <div className="diagram-dimension-form">
      {(radial || coordinateOption) && <Segmented label={t('尺寸类型', 'Dimension type')} value={kind} onChange={setKind} items={[
        ...(radial ? [
          { id: 'diameter', label: t('直径', 'Diameter') }, { id: 'radius', label: t('半径', 'Radius') },
          ...(isCircularArc(radial.dimension) ? [{ id: arcLengthKind, label: t('弧长', 'Arc length') }] : []),
        ] : []),
        ...(!props.editing ? [{ id: 'linear', label: t('线性', 'Linear') }] : []),
        ...(coordinateOption ? [{ id: ordinateKind, label: t('坐标尺寸', 'Coordinates') }] : []),
      ]} />}
      {kind === 'linear' && <LinearDimensionForm {...props} />}
      {kind === ordinateKind && <SeriesDimensionForm {...props} item={coordinateOption} coordinateOnly />}
      {radial && kind !== 'linear' && kind !== ordinateKind && <RadialDimensionForm {...props} item={radial} kind={kind} />}
    </div>
  </Dialog>;
}

function CoordinateReadings({ names, spans, dimension }) {
  const { t } = useLanguage();
  const axes = [['horizontal', 'X'], ['vertical', 'Y']].filter(([key]) => dimension.axis === 'both' || dimension.axis === key);
  const values = new Map(spans.map(({ axis, index, value }) => [axis + index, value.slice(2)]));
  const label = t('坐标读数', 'Coordinate readings');
  return <div className="diagram-coordinate-readings" tabIndex={names.length > 3 ? 0 : undefined}>
    <table aria-label={label}>
      <thead><tr><th scope="col">{t('参考对象', 'Reference')}</th>
        {axes.map(([key, symbol]) => <th key={key} scope="col">{symbol}</th>)}</tr></thead>
      <tbody>{names.map((name, index) => <tr key={index} data-origin={index === dimension.datum ? 'true' : undefined}>
        <th scope="row">{name}</th>
        {axes.map(([key]) => <td key={key}>{values.get(key + index)}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

function SeriesDimensionForm({ item, nodes, scale, close, save, coordinateOnly }) {
  const { t } = useLanguage();
  const [draft, setDraft] = useState(item);
  const [offset, setOffset] = useState(String(draft.dimension.offset));
  const [spacing, setSpacing] = useState(String(draft.dimension.spacing));
  const offsetValid = offset.trim() !== '' && Math.abs(Number(offset)) <= dimensionOffsetLimit;
  const spacingValid = spacing.trim() !== '' && Number(spacing) >= minSeriesSpacing && Number(spacing) <= maxSeriesSpacing;
  const dimension = { ...draft.dimension, offset: offsetValid ? Number(offset) : draft.dimension.offset,
    spacing: spacingValid ? Number(spacing) : draft.dimension.spacing };
  const ends = dimensionEnds(draft);
  const anchors = ends.map((end) => resolveDimensionEnd(draft, end, nodes));
  const baseline = dimension.kind === 'baseline';
  const ordinate = dimension.kind === ordinateKind;
  const names = ordinate ? ends.map((end, index) => {
    const source = nodes.get(end.port?.id);
    const name = source?.label?.trim().slice(0, 70) || (source ? t('参考对象', 'Reference') : t('保留位置', 'Saved point'));
    return (index + 1) + '. ' + name;
  }) : [];
  const spans = ordinate ? [] : dimensionSeriesLayout(anchors, dimension, draft.weight).spans;
  const total = ordinate ? ordinateSpan(anchors, dimension) :
    baseline ? spans.at(-1).span : spans.reduce((sum, { span }) => sum + span, 0);
  const calibration = useLengthScale(scale, total);
  const measured = { ...draft, dimension };
  const drawing = figureItem(measured, nodes, undefined, true, undefined, calibration.previewScale);
  const valid = offsetValid && (!baseline || spacingValid) && calibration.scaleValid;

  function changeKind(kind) {
    if (kind === draft.dimension.kind) return;
    if (kind === ordinateKind) {
      setDraft({ ...draft, dimension: { ...draft.dimension, kind, axis: 'both', datum: 0 } });
    } else {
      const { datum, ...other } = draft.dimension;
      const next = { ...draft, dimension: { ...other, kind } };
      const axis = other.axis === 'both' ? 'horizontal' : other.axis;
      setDraft(ordinate ? dimensionSeriesAxis(next, nodes, axis) : next);
    }
  }

  return <form className="diagram-dimension-form" onSubmit={(event) => {
    event.preventDefault();
    if (valid) save(measured, calibration.preparedScale());
  }}>
      {!coordinateOnly && ends.length > 2 && <Segmented label={t('尺寸类型', 'Dimension type')} value={dimension.kind} onChange={changeKind} items={[
        { id: 'chain', label: t('连续尺寸', 'Chain') }, { id: 'baseline', label: t('基线尺寸', 'Baseline') },
        { id: ordinateKind, label: t('坐标尺寸', 'Coordinates') },
      ]} />}
      <DimensionPreview drawing={drawing} name={ordinate ? t('引线预览', 'Leader preview') : t('尺寸预览', 'Dimension preview')}
        anchors={anchors} datum={ordinate ? dimension.datum : baseline ? 0 : undefined} numbered={ordinate} />
      {ordinate && <CoordinateReadings names={names} spans={drawing.dimension.spans} dimension={dimension} />}
      <div className={'diagram-dimension-fields' + (ordinate ? ' diagram-coordinate-controls' : '')}>
        <Segmented label={ordinate ? t('显示坐标轴', 'Coordinate axes') : t('测量方向', 'Measurement direction')}
          value={dimension.axis} onChange={(axis) => setDraft(dimensionSeriesAxis(draft, nodes, axis))}
          items={ordinate ? [
            { id: 'both', label: 'X + Y' }, { id: 'horizontal', label: 'X' }, { id: 'vertical', label: 'Y' },
          ] : [
            { id: 'horizontal', label: t('水平', 'Horizontal') }, { id: 'vertical', label: t('垂直', 'Vertical') },
          ]} />
        {baseline && <Button onClick={() => setDraft(reverseDimensionSeries(draft, nodes))}>
          {t('更换基准端', 'Swap datum end')}
        </Button>}
        {ordinate && <label className="field">{t('坐标原点', 'Coordinate origin')}
          <select value={dimension.datum} onChange={(event) =>
            setDraft({ ...draft, dimension: { ...draft.dimension, datum: Number(event.target.value) } })}>
            {names.map((name, index) => <option key={index} value={index}>{name}</option>)}
          </select>
        </label>}
      </div>
      {ordinate && <p className="muted">{t('按图形中心计量。X 向右为正，Y 向上为正。', 'Measured from shape centers. X is positive to the right and Y upward.')}</p>}
      <details className="diagram-dimension-scale">
        <summary>{t('位置与间距', 'Position and spacing')}</summary>
        <div className="diagram-dimension-fields">
          <label className="field">{t('标注偏移（画布单位）', 'Offset (drawing units)')}
            <input type="number" min={-dimensionOffsetLimit} max={dimensionOffsetLimit} step="any" required value={offset}
              onChange={(event) => setOffset(event.target.value)} />
          </label>
          <Button onClick={() => setOffset(String(-Number(offset) || -30))} disabled={!offsetValid}>{t('换到另一侧', 'Flip side')}</Button>
          {baseline && <label className="field">{t('最小行距', 'Minimum line spacing')}
            <input type="number" min={minSeriesSpacing} max={maxSeriesSpacing} step="any" required value={spacing}
              onChange={(event) => setSpacing(event.target.value)} />
          </label>}
        </div>
      </details>
      <DimensionCalibration calibration={calibration} knownLabel={ordinate ? t('最长轴向跨度的已知长度', 'Known length of the largest axis offset') :
        t('最长跨距的已知长度', 'Known length of the full span')} />
      <div className="dialog-actions">
        <Button onClick={close}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!valid}>{t('应用', 'Apply')}</Button>
      </div>
    </form>;
}

function SeriesDimensionDialog(props) {
  const { t } = useLanguage();
  return <Dialog title={props.editing ? t('编辑尺寸', 'Edit dimension') : t('添加尺寸', 'Add dimension')} dismiss={props.close}
    className="diagram-dimension-dialog">
    <SeriesDimensionForm {...props} />
  </Dialog>;
}

export function DiagramDimensionDialog(props) {
  if (props.item.dimension.mode === angularMode) return <AngularDimensionDialog {...props} />;
  if (props.item.dimension.mode === seriesMode) return <SeriesDimensionDialog {...props} />;
  return <LengthDimensionDialog {...props} />;
}
