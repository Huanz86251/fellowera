import { useId } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Segmented, number } from '../shared/ui.jsx';

export function matchingDescriptionFields(records, { query, filter }) {
  const term = query.trim().toLocaleLowerCase();
  return records.filter((field) => (filter !== 'missing' || field.missing) &&
    (!term || [field.name, field.description, field.sharedDescription].some((text) => text?.toLocaleLowerCase().includes(term))));
}

function typeLabel(field, t) {
  if (field.type === 'Tx') return t('文字字段', 'Text field');
  if (field.type === 'Sig') return t('签名字段', 'Signature field');
  if (field.type === 'Ch') return field.flags & 131072 ? t('下拉框', 'Dropdown') : t('列表框', 'List box');
  if (!field.type) return t('表单控件', 'Form control');
  if (field.flags & 65536) return t('按钮', 'Button');
  if (field.flags & 32768) return t('单选组', 'Radio group');
  return t('复选框', 'Checkbox');
}

export function FieldDescriptionPanel({ fields, selected, placement, choose, choosePlacement, view, updateView, controls,
  textLimit, editable, edits }) {
  const { t } = useLanguage();
  const inputId = useId();
  const helpId = useId();
  const draft = selected && edits.getDraft(selected);
  const place = selected?.placements[placement];
  const title = controls ? t('表单控件说明', 'Form control descriptions') : t('表单字段说明', 'Field descriptions');
  const index = fields.indexOf(selected);
  const unnamed = controls ? t('未命名控件', 'Unnamed control') : t('未命名字段', 'Unnamed field');
  function name(field) {
    if (controls) return (field.name || unnamed) + ' · ' + t('控件 ' + number(field.position), 'Control ' + number(field.position));
    return field.name || unnamed + ' ' + number(field.index + 1);
  }
  function state(field) {
    if (edits.getDraft(field)) return t('已编辑', 'Edited');
    if (field.missing) return t('缺少说明', 'Needs a description');
    if (controls && !field.description.trim()) return field.label ? t('有标签', 'Has a label') : t('人工复核', 'Review by hand');
    return t('已有说明', 'Has a description');
  }
  return <section className="preflight-order-pane figure-description-pane field-description-pane" aria-label={title}>
    <h3>{title}</h3>
    <label>{controls ? t('搜索控件', 'Find a control') : t('搜索字段', 'Find a field')}
      <input type="search" value={view.query} maxLength={160} onChange={(event) => updateView({ ...view, query: event.target.value })} />
    </label>
    <Segmented label={controls ? t('显示控件', 'Show controls') : t('显示字段', 'Show fields')} value={view.filter} onChange={(filter) => updateView({ ...view, filter })} items={[
      { id: 'all', label: controls ? t('全部控件', 'All controls') : t('全部', 'All fields') },
      { id: 'missing', label: t('缺少说明', 'Needs a description') },
    ]} />
    {selected ? <>
      <label>{controls ? t('选择控件', 'Control to describe') : t('选择字段', 'Field to describe')}
        <select value={selected.id} onChange={(event) => choose(event.target.value)}>
          {fields.map((field) => <option key={field.id} value={field.id}>
            {name(field)} · {t('第 ' + number(field.placements[0].page) + ' 页', 'Page ' + number(field.placements[0].page))} · {state(field)}
          </option>)}
        </select>
      </label>
      {controls && fields.length > 1 && <div className="control-description-navigation">
        <Button disabled={index < 1} onClick={() => choose(fields[index - 1].id)}>{t('上一个控件', 'Previous control')}</Button>
        <span className="muted" aria-live="polite">{number(index + 1)} / {number(fields.length)}</span>
        <Button disabled={index >= fields.length - 1} onClick={() => choose(fields[index + 1].id)}>{t('下一个控件', 'Next control')}</Button>
      </div>}
      <p className="muted">{typeLabel(selected, t)}{!controls && ' · ' + t(number(selected.placements.length) + ' 处页面位置',
        number(selected.placements.length) + (selected.placements.length === 1 ? ' placement' : ' placements'))}</p>
      {selected.placements.length > 1 && <label>{t('查看字段位置', 'Placement to preview')}
        <select value={placement} onChange={(event) => choosePlacement(Number(event.target.value))}>
          {selected.placements.map(({ page }, index) => <option value={index} key={index}>
            {t('位置 ' + number(index + 1) + ' · 第 ' + number(page) + ' 页', 'Placement ' + number(index + 1) + ' · Page ' + number(page))}
          </option>)}
        </select>
      </label>}
      {place?.printOnly && <p className="muted">{t('此控件的位置在页面上标出，可在打印阅读时核对。',
        'The outline locates a control whose display is limited to printing.')}</p>}
      {editable && selected.editable ? <>
        <label htmlFor={inputId}>{controls ? t('供读屏器使用的控件说明', 'Control description') : t('供读屏器使用的字段说明', 'Field description')}</label>
        <textarea id={inputId} rows={4} dir="auto" maxLength={textLimit}
          value={draft?.description ?? selected.description} disabled={Boolean(edits.busy)}
          aria-describedby={helpId} aria-invalid={Boolean(draft && !draft.description.trim())}
          onChange={(event) => edits.edit(selected, event.target.value)} />
        <p id={helpId}>{draft && !draft.description.trim() ? t('请输入说明，或恢复原文。', 'Enter a description or restore the original.') :
          controls ? selected.action
            ? t('说明触发这个控件会发生什么。', 'Explain what happens when this control is used.')
            : t('说明这个位置要填写或选择什么。', 'Describe what to enter or choose at this location.')
            : t('说明要填什么。每个位置都会保留同一条共用字段说明。', 'Describe what to enter or choose. The field shares this description across its placements.')}</p>
        {draft && <Button disabled={Boolean(edits.busy)} onClick={() => edits.edit(selected, selected.description)}>
          {t('恢复原文', 'Restore original')}
        </Button>}
      </> : <>
        {selected.description && <p className="figure-description-original" dir="auto">{selected.description}</p>}
        <p>{controls ? t('保存需要能核对此控件的位置和文件编辑权限。',
          'Saving requires a verified control location and file editing permission.') : t('此字段可查看。写入需要能核对的字段关系与文件编辑权限。',
          'This field is available for review. Saving requires a verified field relationship and editing permission.')}</p>
      </>}
      {controls && selected.tagIndex != null && !selected.bound && <p className="muted">
        {t('此控件的标签关联需要复核。可参考页面和原有提示。', 'Review this control’s tag link using the page and any existing hint.')}
      </p>}
      {controls && selected.sharedDescription && <div className="field-placement-description">
        <strong>{t('共用字段说明', 'Shared field description')}</strong>
        <p dir="auto">{selected.sharedDescription}</p>
      </div>}
      {place?.description && <div className="field-placement-description">
        <strong>{t('此位置已有标签说明', 'Existing description in this placement’s tag')}</strong>
        <p dir="auto">{place.description}</p>
      </div>}
      {place?.widgetHint && <div className="field-placement-description">
        <strong>{t('此位置原有的填写提示', 'Existing hint on this placement')}</strong>
        <p dir="auto">{place.widgetHint}</p>
      </div>}
    </> : <p>{controls ? t('请尝试其他控件名称，或显示全部控件。', 'Try another name or show all controls.') :
      t('请尝试其他字段名称，或显示全部字段。', 'Try another field name or show all fields.')}</p>}
  </section>;
}
