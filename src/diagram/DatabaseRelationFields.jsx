import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { databaseActions } from './database-links.js';

export function DatabaseRelationFields({ edge, objects, firstColumn, change, noteLimit }) {
  const { t } = useLanguage();
  const { databaseRelation: relation } = edge;
  const { pairs } = relation;
  const tableIds = [edge.from.port.id, edge.to.port.id];
  const tables = tableIds.map((id) => objects.find((item) => item.id === id));
  const columns = tableIds.map((id) => objects.filter((item) => item.databaseColumn === id));
  const next = columns.map((items, side) => items.find(({ id }) => !pairs.some((pair) => pair[side] === id))?.id);
  const actionLabel = {
    'no action': t('不执行操作', 'No action'),
    restrict: t('限制', 'Restrict'),
    cascade: t('级联', 'Cascade'),
    'set null': t('设为空值', 'Set null'),
    'set default': t('设为默认值', 'Set default'),
  };

  function setPair(index, side, id) {
    change({ ...relation, pairs: pairs.map((pair, row) =>
      row === index ? pair.map((value, column) => column === side ? id : value) : pair) });
  }

  function setDetail(key, value) {
    const updated = { ...relation };
    if (value) updated[key] = value;
    else delete updated[key];
    change(updated);
  }

  return <fieldset className="diagram-relation-fields">
    <legend>{t('字段对应', 'Column mappings')}</legend>
    {pairs.map((pair, index) => <div className="diagram-relation-pair" key={index}>
      {[t('来源字段', 'Source column'), t('目标字段', 'Target column')].map((caption, side) =>
        <label className="field" key={side}>
          {caption} {index + 1}<span className="muted" dir="auto">{tables[side].label}</span>
          <select ref={index === 0 && side === 0 ? firstColumn : undefined} aria-label={caption + ' ' + (index + 1)} value={pair[side]}
            onChange={(event) => setPair(index, side, Number(event.target.value))}>
            {columns[side].filter(({ id }) => !pairs.some((used, row) => row !== index && used[side] === id))
              .map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>)}
      {pairs.length > 1 && <Button className="diagram-relation-remove" aria-label={t('移除第 {index} 组对应', 'Remove mapping {index}', { index: index + 1 })}
        onClick={() => change({ ...relation, pairs: pairs.filter((_, row) => row !== index) })}>{t('移除', 'Remove')}</Button>}
    </div>)}
    {next.every((id) => id !== undefined) && <Button onClick={() => change({ ...relation, pairs: [...pairs, next] })}>
      {t('添加字段对应', 'Add column mapping')}
    </Button>}
    <div className="diagram-relation-actions">
      {[['onDelete', t('删除时', 'On delete')], ['onUpdate', t('更新时', 'On update')]].map(([key, caption]) =>
        <label key={key} className="field">{caption}
          <select value={relation[key] ?? ''} onChange={(event) => setDetail(key, event.target.value)}>
            <option value="">{t('未指定', 'Unspecified')}</option>
            {databaseActions.map((action) => <option key={action} value={action}>{actionLabel[action]}</option>)}
          </select>
        </label>)}
    </div>
    <details className="diagram-topic-note">
      <summary>{t('关系备注', 'Relationship notes')}</summary>
      <textarea className="diagram-label-input" dir="auto" maxLength={noteLimit} value={relation.note ?? ''}
        aria-label={t('备注内容', 'Note text')} onChange={(event) => setDetail('note', event.target.value)} />
    </details>
  </fieldset>;
}
