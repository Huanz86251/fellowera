import { Check, Link2, Minus, Plus, Scissors, Spline } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { contourPointPosition } from './contour-points.js';

export function PathEditTools({ targets, item, points, active, chooseItem, choosePoint, close,
  handleMode, chooseHandleMode, addRef, canAdd, atLimit, adding, toggleAdd, canAddMidpoint, addMidpoint,
  removeRef, canRemove, removePoint, removal, reviewInstructions, keepRef, keepPoint, applyRemoval, join, cut, segment, cutEnds, chooseCutEnd }) {
  const { t, formatNumber } = useLanguage();
  if (join.active) return <PathJoinTools {...join} instructions={reviewInstructions} />;
  if (cut.active) return <PathCutTools {...cut} instructions={reviewInstructions} />;
  if (segment.active) return <PathSegmentTools {...segment} instructions={reviewInstructions} />;
  if (removal) {
    const offset = removal.error.toFixed(1);
    const message = removal.kind === 'trim' ? t('移除端点会缩短路径。', 'Removing the endpoint shortens the path.') :
      removal.kind === 'seam' ? t('虚线从新的起点开始排列。', 'The dash pattern will start at the new anchor.') :
      removal.error < .05 ? t('轮廓的最大采样偏移小于 0.1 个绘图单位。', 'Largest sampled outline shift is less than 0.1 drawing units.') :
      t('轮廓的最大采样偏移约为 {offset} 个绘图单位。', 'Largest sampled outline shift is about {offset} drawing units.', { offset });
    return <div className="diagram-path-tools diagram-removal-review" role="group" aria-label={t('预览移除锚点', 'Review anchor removal')}>
      <span id={reviewInstructions} role="status">{message}</span>
      <PathOutlineLegend />
      <Button ref={keepRef} onClick={keepPoint}>{t('保留原样', 'Keep original')}</Button>
      <Button icon={Check} variant="primary" onClick={applyRemoval}>{t('应用移除', 'Apply removal')}</Button>
    </div>;
  }
  return <div className="diagram-path-tools" role="group" aria-label={t('路径编辑', 'Path editing')}>
    {targets.length > 1 && <label>
      {t('路径', 'Path')}
      <select value={item.id} onChange={(event) => chooseItem(Number(event.target.value))}>
        {targets.map(({ id, label }, index) => <option key={id} value={id}>
          {t('路径 ', 'Path ') + (index + 1) + (label ? ' · ' + label : '')}
        </option>)}
      </select>
    </label>}
    <label>
      {t('路径点', 'Path point')}
      <select value={active.id} onChange={(event) => choosePoint(event.target.value)}>
        {points.map(({ id, handle, number, bend }) => {
          const values = { number: formatNumber(number) };
          const label = bend ? t('弯曲点', 'Bend handle') : handle ?
            t('锚点 {number} 的控制点 {handle}', 'Control {handle} of anchor {number}', { ...values, handle: formatNumber(handle) }) :
            t('锚点 {number}', 'Anchor {number}', values);
          return <option key={id} value={id}>{label}</option>;
        })}
      </select>
    </label>
    <Button icon={Plus} ref={addRef} aria-pressed={adding} className={adding ? 'active-tool' : ''} disabled={!canAdd}
      onClick={toggleAdd}>{t('添加锚点', 'Add anchor')}</Button>
    {adding && <Button onClick={addMidpoint} disabled={!canAddMidpoint}>{t('在中点添加', 'Add at midpoint')}</Button>}
    {handleMode && !adding && <label>
      {t('控制点', 'Handles')}
      <select aria-label={t('控制点联动', 'Handle linkage')} value={handleMode} onChange={(event) => chooseHandleMode(event.target.value)}>
        <option value="independent">{t('单独调整', 'Independent')}</option>
        <option value="aligned">{t('方向联动', 'Aligned')}</option>
        <option value="mirrored">{t('镜像联动', 'Mirrored')}</option>
      </select>
    </label>}
    {canRemove && <Button icon={Minus} ref={removeRef} aria-keyshortcuts="Delete Backspace" onClick={removePoint}>
      {t('移除锚点', 'Remove anchor')}
    </Button>}
    {join.canStart && <Button icon={Link2} ref={join.actionRef} aria-keyshortcuts="J" onClick={join.start}>
      {t('连接端点', 'Join ends')}
    </Button>}
    {cut.canStart && <Button icon={Scissors} ref={cut.actionRef} aria-keyshortcuts="X" onClick={cut.start}>
      {t('断开路径', 'Cut path')}
    </Button>}
    {segment.canStart && <Button icon={Spline} ref={segment.actionRef} aria-keyshortcuts="C" onClick={segment.start}>
      {t('线段类型', 'Segment type')}
    </Button>}
    <Button icon={Check} onClick={close}>{t('完成', 'Done')}</Button>
    {cutEnds && !adding && <label>
      {t('切口端点', 'Cut endpoint')}
      <select value={cutEnds.findIndex((end) => end.item === item.id && end.point === active.id)}
        onChange={(event) => chooseCutEnd(Number(event.target.value))}>
        <option disabled value={-1}>{t('选择切口的一端', 'Choose a cut end')}</option>
        <option value={0}>{t('切口前端', 'Before the cut')}</option>
        <option value={1}>{t('切口后端', 'After the cut')}</option>
      </select>
    </label>}
    {atLimit && <span className="muted">{t('此路径已达到锚点上限。', 'This path has reached its anchor limit.')}</span>}
  </div>;
}

function PathOutlineLegend() {
  const { t } = useLanguage();
  return <div className="diagram-removal-legend">
    <span data-original="">{t('原轮廓', 'Original outline')}</span>
    <span data-proposal="">{t('预览轮廓', 'Proposed outline')}</span>
  </div>;
}

function PathSegmentTools({ segments, choice, choose, targetRef, cancel, apply, plan, instructions }) {
  const { t, formatNumber } = useLanguage();
  const problems = {
    protectedConnection: t('转换会移动受保护的连线端点。', 'The conversion would move a protected connector endpoint.'),
    coincidentEnds: t('这一段的两端重合，无法拉直。', 'This segment has coincident endpoints and cannot be straightened.'),
    limit: t('闭合边需要一个新控制段，当前路径已达到上限。', 'The closing edge needs another command and this path is at its limit.'),
    unavailable: t('请选择可以编辑的线段。', 'Choose an editable segment.'),
  };
  const message = !plan ? t('点选一段路径，或从列表选择。', 'Tap a segment or choose one from the list.') :
    plan.issue ? problems[plan.issue] :
    plan.type === 'C' ? t('线段保持原位。应用后拖动控制点即可弯曲。', 'The segment stays in place. Apply and drag a control to bend it.') :
    t('预览拉直后的线段。两端留在原位。', 'The preview shows the straightened segment with both endpoints in place.');
  return <div className="diagram-path-tools diagram-segment-review" role="group" aria-label={t('预览线段类型', 'Review segment type')}>
    <label>
      {t('线段', 'Segment')}
      <select ref={targetRef} value={choice} onChange={(event) => choose(event.target.value)}>
        <option value="">{t('在画布点选', 'Choose on canvas')}</option>
        {segments.map(({ id, index, commands }, order) => {
          const type = commands[index].type;
          const detail = type === 'Z' ? t('闭合边', 'Closing edge') : type === 'C' ? t('曲线', 'Curve') : t('直线', 'Line');
          return <option value={id} key={id}>{t('线段 ', 'Segment ') + (order + 1) + ' · ' + detail}</option>;
        })}
      </select>
    </label>
    <Button onClick={cancel}>{t('取消', 'Cancel')}</Button>
    <Button icon={Check} variant="primary" onClick={apply} disabled={!plan || Boolean(plan.issue)}>
      {plan?.type === 'L' ? t('拉直线段', 'Straighten segment') :
        plan?.type === 'C' ? t('转为曲线', 'Make curve') : t('应用转换', 'Apply conversion')}
    </Button>
    <div id={instructions} role="status">
      <span>{message}</span>
      {plan?.type === 'L' && <PathOutlineLegend />}
      {Boolean(plan?.moved) && <span>{plan.moved === 1 ?
        t('已吸附的连线端点会随轮廓移动。', 'The attached connector endpoint will follow the outline.') :
        t('{count} 个已吸附的连线端点会随轮廓移动。',
          '{count} attached connector endpoints will follow the outline.', { count: formatNumber(plan.moved) })}</span>}
    </div>
  </div>;
}

function DetachedConnectorNotice({ count }) {
  const { t, formatNumber } = useLanguage();
  if (!count) return null;
  return <span>{count === 1 ? t('1 个连线端点会留在原位置，成为自由端点。', '1 connector endpoint will stay in place as a free endpoint.') :
    t('{count} 个连线端点会留在原位置，成为自由端点。',
      '{count} connector endpoints will stay in place as free endpoints.', { count: formatNumber(count) })}</span>;
}

function PathCutTools({ anchors, segments, choice, choose, targetRef, cancel, apply, plan, instructions }) {
  const { t, formatNumber } = useLanguage();
  const problems = {
    protectedConnection: t('切口附近有受保护的连线需要重新吸附。', 'A protected connector needs a new binding at this cut.'),
    limit: t('这里断开会超出绘图格式的范围。', 'Cutting here exceeds the drawing format limits.'),
    unavailable: t('请选择内部锚点或线段。', 'Choose an interior anchor or segment.'),
  };
  const message = !plan ? t('在画布上点选切口，或从列表选择。', 'Tap the cut location or select it from the list.') :
    plan.issue ? problems[plan.issue] :
    plan.closed ? t('闭合轮廓会打开，切口的两端留在原位。', 'The loop opens with both endpoints at the cut.') :
    plan.separate ? t('预览切成两条路径，两端留在原位。', 'Preview of two paths with coincident cut ends.') :
    t('预览在当前图形内切成两段。', 'Preview of two cut sections within the shape.');
  function select(value) {
    if (value.startsWith('p:')) choose({ point: anchors.find(({ id }) => id === value.slice(2)) }, value, true);
    else if (value.startsWith('s:')) choose({ segment: segments[Number(value.slice(2))], t: .5 }, value, true);
    else choose(null, '', false);
  }
  return <div className="diagram-path-tools diagram-cut-review" role="group" aria-label={t('预览断开路径', 'Review path cut')}>
    <label>
      {t('断开位置', 'Cut location')}
      <select ref={targetRef} value={choice} onChange={(event) => select(event.target.value)}>
        <option value="">{t('选择切口', 'Choose cut location')}</option>
        {choice === 'canvas' && <option value="canvas">{t('画布上的切口', 'Canvas location')}</option>}
        {anchors.length > 0 && <optgroup label={t('锚点', 'Anchors')}>
          {anchors.map(({ id, number }) => <option key={id} value={'p:' + id}>
            {t('锚点 {number}', 'Anchor {number}', { number: formatNumber(number) })}
          </option>)}
        </optgroup>}
        {segments.length > 0 && <optgroup label={t('线段中点', 'Segment midpoints')}>
          {segments.map(({ part, index }, order) => <option key={part + '-' + index} value={'s:' + order}>
            {t('第 {number} 段中点', 'Segment {number} midpoint', { number: formatNumber(order + 1) })}
          </option>)}
        </optgroup>}
      </select>
    </label>
    <Button onClick={cancel}>{t('取消', 'Cancel')}</Button>
    <Button icon={Check} variant="primary" disabled={!plan || Boolean(plan.issue)} onClick={apply}>{t('应用断开', 'Apply cut')}</Button>
    <div id={instructions} role="status">
      <span>{message}</span>
      {plan?.changesFill && <span>{t('填色按各段的新轮廓显示。', 'The fill follows the new outlines.')}</span>}
      {plan?.changesDashes && <span>{t('虚线从新的起点排列。', 'Dashes start at the new ends.')}</span>}
      <DetachedConnectorNotice count={plan?.detached} />
    </div>
  </div>;
}

export function PathCutMark({ position: [x, y], unit }) {
  return <g className="diagram-cut-mark" data-path-cut="" transform={`translate(${x} ${y}) scale(${unit})`} aria-hidden="true" pointerEvents="none">
    <circle r={9} />
    <path d="M-3 -4L3 4M3 -4L-3 4" />
  </g>;
}

function PathJoinTools({ active, choices, target, chooseTarget, targetRef, cancel, apply, plan, instructions }) {
  const { t } = useLanguage();
  const [filter, setFilter] = useState('');
  const groups = useMemo(() => {
    const byItem = new Map();
    for (const end of choices) {
      const { id } = end.item;
      if (!byItem.has(id)) byItem.set(id, { item: end.item, number: byItem.size + 1, ends: [] });
      byItem.get(id).ends.push(end);
    }
    return byItem;
  }, [choices]);
  const byPath = choices.length > 48 && groups.size > 1;
  const targetPath = target ? String(target.item.id) : filter;
  const options = byPath ? groups.get(Number(targetPath))?.ends ?? [] : choices;
  const pathName = (item) => (item === active.source.item ? t('当前路径', 'Selected path') :
    t('路径 ', 'Path ') + groups.get(item.id).number) + (item.label ? ' · ' + item.label : '');
  const issues = {
    protectedConnection: t('有受保护的连线需要调整，当前无法连接。', 'A protected connector would have to move.'),
    limit: t('连接后的路径超过了可保存的范围。', 'The combined path exceeds the drawing limits.'),
    unavailable: t('请重新选择可连接的端点。', 'Choose another available endpoint.'),
  };
  const gap = plan?.gap;
  const length = gap > 0 && gap < .01 ? t('小于 0.01', 'under 0.01') : gap?.toFixed(2);
  const message = !plan ? t('点画布上的另一端，或从列表选择。', 'Tap the other endpoint or select it from the list.') :
    plan.issue ? issues[plan.issue] :
    plan.closes ? t('预览闭合后的路径。', 'Preview of the closed path.') :
    gap <= 1e-8 ? t('预览把重合的端点合为一个锚点。', 'Preview of the two coincident ends joined at one anchor.') :
    t('预览补上一段直线，长度 {count} 个绘图单位。', 'Preview of the straight bridge, {count} drawing units long.', { count: length });
  return <div className="diagram-path-tools diagram-join-review" role="group" aria-label={t('连接路径端点', 'Join path ends')}>
    {byPath && <label>
      {t('目标路径', 'Target path')}
      <select ref={targetRef} value={targetPath} onChange={(event) => { setFilter(event.target.value); chooseTarget(''); }}>
        <option value="">{t('选择路径', 'Choose a path')}</option>
        {Array.from(groups.values(), ({ item }) => <option key={item.id} value={item.id}>{pathName(item)}</option>)}
      </select>
    </label>}
    <label>
      {t('连接到', 'Connect to')}
      <select ref={byPath ? undefined : targetRef} value={target?.key ?? ''} disabled={!options.length}
        onChange={(event) => chooseTarget(event.target.value)}>
        <option value="">{t('选择端点', 'Choose endpoint')}</option>
        {options.map(({ key, item, part, subpath, atStart }) => {
          const names = byPath ? [] : [pathName(item)];
          if (groups.get(item.id).ends.length > 2) names.push((part + 1) + '.' + (subpath + 1));
          names.push(atStart ? t('起点', 'Start') : t('终点', 'End'));
          return <option value={key} key={key}>{names.join(' · ')}</option>;
        })}
      </select>
    </label>
    <Button onClick={cancel}>{t('取消', 'Cancel')}</Button>
    <Button icon={Check} variant="primary" onClick={apply} disabled={!plan || Boolean(plan.issue)}>
      {plan?.closes ? t('闭合路径', 'Close path') : t('应用连接', 'Apply join')}
    </Button>
    <div id={instructions} role="status">
      <span>{message}</span>
      {plan?.changesPaint && <span>{t('连接后的路径使用第一段的线条和填色。', 'The joined path uses the first path’s stroke and fill.')}</span>}
      {plan?.continuousDashes && <span>{t('虚线会沿连接后的路径连续排列。', 'The dash pattern runs continuously along the joined path.')}</span>}
      <DetachedConnectorNotice count={plan?.detached} />
    </div>
  </div>;
}

export function PathJoinMarks({ source, choices, target, plan, unit }) {
  return <g className="diagram-join-marks" aria-hidden="true" pointerEvents="none">
    {plan && !plan.issue && plan.gap > 1e-8 && <line data-join-bridge=""
      x1={source.position[0]} y1={source.position[1]} x2={target.position[0]} y2={target.position[1]} />}
    <circle data-join-source="" cx={source.position[0]} cy={source.position[1]} r={7 * unit} />
    {choices.map(({ key, position: [x, y] }) => <circle key={key} data-join-target={key}
      data-active={key === target?.key || undefined} cx={x} cy={y} r={(key === target?.key ? 7 : 4.5) * unit} />)}
  </g>;
}

export function PathOutlineMarks({ before, after }) {
  return <g className="diagram-removal-outline" aria-hidden="true" pointerEvents="none">
    <path data-original="" d={before} />
    <path data-proposal="" d={after} />
  </g>;
}

function segmentPath([start, ...points]) {
  return 'M ' + start.join(' ') + (points.length === 3 ? ' C ' : ' L ') + points.flat().join(' ');
}

export function PathSegmentMarks({ plan, unit }) {
  if (plan.type === 'L') return <PathOutlineMarks before={segmentPath(plan.before)} after={segmentPath(plan.after)} />;
  const [from, first, second, to] = plan.after;
  return <g className="diagram-segment-marks" aria-hidden="true" pointerEvents="none">
    <path d={segmentPath(plan.after)} />
    <line className="diagram-path-tangent" x1={from[0]} y1={from[1]} x2={first[0]} y2={first[1]} />
    <line className="diagram-path-tangent" x1={to[0]} y1={to[1]} x2={second[0]} y2={second[1]} />
    <circle cx={first[0]} cy={first[1]} r={4 * unit} />
    <circle cx={second[0]} cy={second[1]} r={4 * unit} />
  </g>;
}

export function PathInsertMark({ point: [x, y], unit }) {
  return <g className="diagram-path-insert-mark" transform={'translate(' + x + ' ' + y + ')'} aria-hidden="true" pointerEvents="none">
    <circle data-path-insert="" r={7 * unit} />
    <path d={'M ' + (-3 * unit) + ' 0 H ' + (3 * unit) + ' M 0 ' + (-3 * unit) + ' V ' + (3 * unit)} />
  </g>;
}

export function PathPointMarks({ item, points, active, unit }) {
  const positions = new Map(points.map((point) => [point.id, contourPointPosition(item, point)]));
  return <g aria-hidden="true" pointerEvents="none">
    {points.filter(({ anchor }) => anchor).map(({ id, anchor }) => {
      const [x1, y1] = positions.get(anchor);
      const [x2, y2] = positions.get(id);
      return <line key={id} className="diagram-path-tangent" x1={x1} y1={y1} x2={x2} y2={y2} />;
    })}
    {points.map(({ id, anchor, bend }) => {
      const [x, y] = positions.get(id);
      const r = (active === id ? 5 : bend ? 4.5 : 3.5) * unit;
      return <g key={id} data-path-point={id} data-control={Boolean(anchor) || bend || undefined} data-active={active === id || undefined}
        data-bend={bend || undefined} className="diagram-path-point" transform={`translate(${x} ${y})`}>
        {anchor ? <circle r={r} /> : <rect x={-r} y={-r} width={2 * r} height={2 * r} rx={unit}
          transform={bend ? 'rotate(45)' : undefined} />}
      </g>;
    })}
  </g>;
}
