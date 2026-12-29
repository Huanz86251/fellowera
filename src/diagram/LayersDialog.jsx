import { previewPrefix } from '../shared/text-segments.js';
import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, Eye, EyeOff, Lock, Pencil, Plus, Trash2, Unlock } from 'lucide-react';
import { Button, Dialog, IconButton, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { editableLayer, layerOf, maxDiagramLayers, maxLayerName } from './layers.js';
import { maxDiagramObjects } from './model.js';

export function LayersDialog({ layers, objects, activeId, editableIds, selection, activate, add, edit, raise, remove, move, selectItems, close }) {
  const { t } = useLanguage();
  const [pickedId, setPicked] = useState(activeId);
  const [draft, setDraft] = useState(null);
  const [nameRef, requestNameFocus] = useFocusRequest();
  const first = useRef(null);
  const picked = layers.find(({ id }) => id === pickedId) ?? layers.find(({ id }) => id === activeId) ?? layers.at(-1);
  const position = layers.indexOf(picked);
  const nameOf = (layer) => layer.name ?? t('绘图', 'Drawing');
  const count = objects.filter((item) => layerOf(item) === picked.id).length;
  const hasEditable = objects.some((item) => layerOf(item) === picked.id && editableIds.has(item.id));
  const canMove = editableLayer(picked) && objects.some((item) => selection.has(item.id) && layerOf(item) !== picked.id);
  const canAdd = layers.length < maxDiagramLayers;

  function start(kind) {
    const name = kind === 'new' ? '' : kind === 'rename' ? nameOf(picked) :
      previewPrefix(nameOf(picked), maxLayerName - 10) + t(' 副本', ' copy');
    setDraft({ kind, name });
    requestNameFocus();
  }

  function apply(event) {
    event.preventDefault();
    const name = draft.name.trim();
    if (!name) return;
    if (draft.kind === 'rename') edit(picked.id, { name });
    else {
      const id = add(name, draft.kind === 'copy' ? picked.id : undefined);
      if (id !== undefined) setPicked(id);
    }
    setDraft(null);
  }

  return <Dialog title={t('图层', 'Layers')} dismiss={close} initialFocus={first} className="diagram-layers-dialog"
    description={t('选择一个可编辑图层放入新图形。列表上方的图层显示在前面。', 'New items go on the active layer. Layers higher in the list appear in front.')}>
    <div className="diagram-layer-heading">
      <Button ref={first} icon={Plus} onClick={() => start('new')} disabled={!canAdd}>{t('新建图层', 'New layer')}</Button>
      {activeId === undefined && <span role="status" className="muted">{t('显示并解锁图层即可编辑。', 'Show and unlock a layer to edit it.')}</span>}
    </div>
    {draft && <form className="diagram-layer-form" onSubmit={apply}>
      <label className="field">{t('图层名称', 'Layer name')}
        <input ref={nameRef} value={draft.name} maxLength={maxLayerName} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
      </label>
      <Button onClick={() => setDraft(null)}>{t('取消', 'Cancel')}</Button>
      <button type="submit" className="button primary" disabled={!draft.name.trim()}>{t('确定', 'Apply')}</button>
    </form>}
    <ul className="diagram-layer-list" aria-label={t('从前到后排列的图层', 'Layers from front to back')}>
      {layers.slice().reverse().map((layer) => {
        const name = nameOf(layer);
        return <li key={layer.id} className={layer.id === picked.id ? 'is-picked' : undefined}>
          <button type="button" className="diagram-layer-choice" aria-pressed={layer.id === picked.id} aria-label={name} title={name} onClick={() => {
            setDraft(null);
            setPicked(layer.id);
            if (editableLayer(layer)) activate(layer.id);
          }}>
            <span dir="auto">{name}</span>
            {layer.id === activeId && <small aria-hidden="true">{t('绘制中', 'Drawing here')}</small>}
          </button>
          <IconButton icon={layer.hidden ? EyeOff : Eye} aria-pressed={!layer.hidden}
            label={(layer.hidden ? t('显示图层 ', 'Show layer ') : t('隐藏图层 ', 'Hide layer ')) + name}
            onClick={() => edit(layer.id, { hidden: !layer.hidden })} />
          <IconButton icon={layer.locked ? Lock : Unlock} aria-pressed={!!layer.locked}
            label={(layer.locked ? t('解锁图层 ', 'Unlock layer ') : t('锁定图层 ', 'Lock layer ')) + name}
            onClick={() => edit(layer.id, { locked: !layer.locked })} />
        </li>;
      })}
    </ul>
    <div className="diagram-layer-actions" role="group" aria-label={t('所选图层的操作', 'Actions for the selected layer')}>
      <Button icon={Pencil} onClick={() => start('rename')}>{t('重命名', 'Rename')}</Button>
      <IconButton icon={ArrowUp} label={t('图层上移', 'Move layer forward')} disabled={position === layers.length - 1} onClick={() => raise(picked.id, 1)} />
      <IconButton icon={ArrowDown} label={t('图层下移', 'Move layer backward')} disabled={position === 0} onClick={() => raise(picked.id, -1)} />
      <Button icon={Copy} onClick={() => start('copy')} disabled={!canAdd || objects.length + count > maxDiagramObjects}>{t('复制图层', 'Duplicate layer')}</Button>
      {hasEditable && <Button onClick={() => selectItems(picked.id)}>{t('选取此层对象', 'Select layer items')}</Button>}
      {canMove && <Button onClick={() => move(picked.id)}>{t('将所选对象移到此层', 'Move selection to this layer')}</Button>}
      {!count && layers.length > 1 && <IconButton icon={Trash2} label={t('移除空图层', 'Remove empty layer')} onClick={() => {
        setDraft(null);
        remove(picked.id);
      }} />}
    </div>
    <div className="dialog-actions"><Button variant="primary" onClick={close}>{t('完成', 'Done')}</Button></div>
  </Dialog>;
}
