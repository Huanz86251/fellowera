import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Segmented } from '../shared/ui.jsx';
import { nextDiagramId, reshapeSwimlanePool, swimlaneBandMinimum } from './model.js';
import { laneCapacity, laneMemberBounds, maxLaneName, phaseCapacity, resizeSwimlaneBand, sizeSwimlanePool, splitSwimlanePhases, swimlaneBandAxis, swimlaneLayout } from './swimlanes.js';

export function DiagramLanesDialog({ item, objects, laneId, phaseId, close, save }) {
  const { t } = useLanguage();
  const [draft, update] = useState(item);
  const [kind, chooseKind] = useState(phaseId ? 'phases' : 'lanes');
  const [selected, choose] = useState({ lanes: laneId ?? item.lanePool.lanes[0].id, phases: phaseId ?? item.lanePool.phases?.[0]?.id });
  const reserved = useRef({ lanes: item.lanePool.lanes.slice(), phases: item.lanePool.phases?.slice() ?? [] });
  const nameInput = useRef(null);
  const { direction, lanes, phases = [] } = draft.lanePool;
  const editingPhases = kind === 'phases';
  const bands = editingPhases ? phases : lanes;
  const id = selected[kind];
  const index = bands.findIndex((band) => band.id === id);
  const slot = swimlaneLayout(draft)[kind].find((band) => band.id === id);
  const width = swimlaneBandAxis(direction, kind) === 'x';
  const label = editingPhases ? t('阶段名称', 'Phase name') : t('泳道名称', 'Lane name');
  const dimension = editingPhases ? width ? t('阶段宽度', 'Phase width') : t('阶段高度', 'Phase height') :
    width ? t('泳道宽度', 'Lane width') : t('泳道高度', 'Lane height');
  const canDirection = (value) => lanes.length <= laneCapacity(value, Boolean(phases.length)) && phases.length <= phaseCapacity(value);
  const canAdd = editingPhases ? lanes.length <= laneCapacity(direction, true) && phases.length < phaseCapacity(direction) :
    lanes.length < laneCapacity(direction, Boolean(phases.length));

  function replace(current, changes) {
    return sizeSwimlanePool({ ...current, lanePool: { ...current.lanePool, ...changes } });
  }

  function select(id) {
    choose((current) => ({ ...current, [kind]: id }));
  }

  function replaceBands(next) {
    update((current) => replace(current, { [kind]: next }));
  }

  function newBand(name) {
    const used = reserved.current[kind];
    const band = { id: nextDiagramId(used), name };
    used.push(band);
    return band;
  }

  function add() {
    if (editingPhases && !phases.length) {
      const next = [newBand(t('阶段 1', 'Phase 1')), newBand(t('阶段 2', 'Phase 2'))];
      const projected = reshapeSwimlanePool(objects, item, draft);
      const boxes = projected.filter(({ lane }) => lane?.pool === item.id).map((member) => laneMemberBounds([member]));
      update(splitSwimlanePhases(replace(draft, { phases: next }), boxes));
      select(next[0].id);
      return;
    }
    const band = newBand(editingPhases ? t('新阶段', 'New phase') : t('新泳道', 'New lane'));
    if (bands.some(({ weight }) => weight !== undefined)) {
      band.weight = bands.reduce((sum, { weight }) => sum + (weight ?? 1), 0) / bands.length;
    }
    replaceBands([...bands.slice(0, index + 1), band, ...bands.slice(index + 1)]);
    select(band.id);
  }

  function reorder(step) {
    const next = bands.slice();
    [next[index], next[index + step]] = [next[index + step], next[index]];
    replaceBands(next);
  }

  function remove() {
    const next = bands.filter((band) => band.id !== id);
    replaceBands(next);
    select(next[Math.min(index, next.length - 1)]?.id);
  }

  function resize(current, input) {
    if (!id || !input || !input.trim()) return current;
    const amount = Number(input);
    if (!Number.isFinite(amount)) return current;
    const extent = swimlaneLayout(current)[kind].find((band) => band.id === id)?.span;
    if (extent === undefined || Math.round(extent) === amount) return current;
    const projected = reshapeSwimlanePool(objects, item, current);
    const pool = projected.find(({ id }) => id === item.id);
    return resizeSwimlaneBand(pool, kind, id, amount, swimlaneBandMinimum(projected, pool, kind, id));
  }

  const validNames = [...lanes, ...phases].every(({ name }) => name.trim());

  function submit(event) {
    event.preventDefault();
    if (!validNames) return;
    const prepared = resize(draft, new FormData(event.currentTarget).get('bandSpan'));
    const clean = (items) => items.map((band) => ({ ...band, name: band.name.trim() }));
    const { lanes, phases = [], direction } = prepared.lanePool;
    save({ ...prepared, label: prepared.label.trim(),
      lanePool: { direction, lanes: clean(lanes), ...(phases.length ? { phases: clean(phases) } : {}) } });
  }

  return <Dialog title={t('编辑泳道', 'Edit lanes')} dismiss={close} className="diagram-lanes-dialog" initialFocus={nameInput}>
    <form onSubmit={submit}>
      <Segmented label={t('编辑内容', 'Pool sections')} value={kind} onChange={chooseKind} items={[
        { id: 'lanes', label: t('泳道', 'Swimlanes') },
        { id: 'phases', label: t('阶段', 'Phases') },
      ]} />
      {!editingPhases && <>
        <label className="field">{t('流程标题', 'Process title')}
          <input type="text" dir="auto" value={draft.label} maxLength={160}
            onChange={(event) => update({ ...draft, label: event.target.value })} />
        </label>
        <label className="field">{t('泳道方向', 'Lane direction')}
          <select value={direction} onChange={(event) => update(replace(draft, { direction: event.target.value }))}>
            <option value="rows" disabled={!canDirection('rows')}>{t('横向泳道（按行）', 'Horizontal lanes (rows)')}</option>
            <option value="columns" disabled={!canDirection('columns')}>{t('纵向泳道（按列）', 'Vertical lanes (columns)')}</option>
          </select>
        </label>
      </>}
      {slot ? <>
        <label className="field">{editingPhases ? t('选择阶段', 'Phase to edit') : t('选择泳道', 'Lane to edit')}
          <select value={id} onChange={(event) => select(Number(event.target.value))}>
            {bands.map(({ id, name }, at) => <option key={id} value={id}>{at + 1}. {name.trim() || t('未命名', 'Unnamed')}</option>)}
          </select>
        </label>
        <div className="diagram-band-fields">
          <label className="field">{label}
            <input ref={nameInput} type="text" dir="auto" value={bands[index].name} maxLength={maxLaneName} required
              onChange={(event) => replaceBands(bands.map((band) => band.id === id ? { ...band, name: event.target.value } : band))} />
          </label>
          <label className="field">{dimension}
            <input key={kind + ':' + id + ':' + slot.span} name="bandSpan" type="number" inputMode="numeric" step="any"
              defaultValue={Math.round(slot.span)} onBlur={(event) => {
                const value = event.target.value;
                const next = resize(draft, value);
                update(next);
                if (next === draft) event.target.value = Math.round(slot.span);
              }} />
          </label>
        </div>
      </> : <p className="muted">{canAdd ? t('添加阶段后，分隔线会跨过所有泳道。', 'Add phases to divide the process across all lanes.') :
        t('先减少泳道数量，为阶段标题留出空间。', 'Remove a lane to make space for phase headings.')}</p>}
      <div className="diagram-lane-actions">
        <Button icon={Plus} disabled={!canAdd} onClick={add}>{editingPhases ? t('添加阶段', 'Add phase') : t('添加泳道', 'Add lane')}</Button>
        {slot && <>
          <Button icon={ArrowUp} disabled={index === 0} onClick={() => reorder(-1)}>{t('前移', 'Move earlier')}</Button>
          <Button icon={ArrowDown} disabled={index === bands.length - 1} onClick={() => reorder(1)}>{t('后移', 'Move later')}</Button>
          <Button icon={Trash2} disabled={!editingPhases && bands.length < 2} className="text-danger" onClick={remove}>
            {editingPhases ? t('删除阶段', 'Delete phase') : t('删除泳道', 'Delete lane')}
          </Button>
        </>}
      </div>
      <div className="dialog-actions">
        <Button onClick={close}>{t('取消', 'Cancel')}</Button>
        <button type="submit" className="button primary" disabled={!validNames}>
          {editingPhases ? t('保存阶段', 'Save phases') : t('保存泳道', 'Save lanes')}
        </button>
      </div>
    </form>
  </Dialog>;
}
