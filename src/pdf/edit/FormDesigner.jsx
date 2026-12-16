import { useMemo, useState } from 'react';
import { Calculator, CheckSquare2, Copy, Eye, Hash, LayoutGrid, ListOrdered, MousePointer2, Palette, Plus, RotateCcw, ScanLine, Trash2, Type } from 'lucide-react';
import { annotationKey } from '@embedpdf/engine';
import { Button, Loader, number } from '../../shared/ui.jsx';
import { useLanguage } from '../../shared/locale.jsx';
import { exampleFormDate, formDateIssues } from '../form-date.js';
import { FormDatePatternControl, formDateTypes } from './FormDateControls.jsx';
import { FormTextOptions } from './FormTextDialog.jsx';
import { isChoiceField } from './form-choices.js';
import { formCopyWidgets } from './form-copy.js';
import { formDatePlacement } from './form-date-design.js';
import { canArrangeFormWidget } from './form-layout.js';
import { formResetAction, resetButtonFields } from './form-reset.js';
import { formTextDraft, formTextPlan } from './form-text.js';
import { pageKey } from './session.js';

export const emptyField = { kind: 'text', name: '', label: '', options: '', required: false, ...formTextDraft() };
const optionKinds = new Set(['combobox', 'listbox', 'radio']);
const optionLines = (input) => input.split(/\r\n?|\n/u).map((line) => line.trim()).filter(Boolean);

function choiceOptions(input) {
  const lines = optionLines(input);
  const choices = [...new Set(lines)];
  const issue = !choices.length ? ['请至少添加一个选项。', 'Add at least one option.'] :
    choices.length !== lines.length ? ['每个选项的导出值须不同。', 'Use a different export value for each option.'] : null;
  return { choices, issue };
}

export function formWidgetsByPage(snapshot) {
  const pages = new Map();
  if (!snapshot) return pages;
  const fields = new Map();
  for (const field of snapshot.fields) {
    for (const widget of field.widgets) {
      fields.set(annotationKey(widget.ref), { page: pageKey(widget.page), field, exportValue: widget.exportValue, onState: widget.onState });
    }
  }
  for (const widget of snapshot.widgets) {
    const entry = fields.get(annotationKey(widget.ref));
    if (!entry) continue;
    const { page, field, exportValue, onState } = entry;
    if (!pages.has(page)) pages.set(page, []);
    pages.get(page).push({ ...widget, subject: field.alternateName || field.name, fieldInfo: field, exportValue, onState });
  }
  return pages;
}

export function formDraft(input) {
  const name = input.name.trim();
  if (!name || name.length > 80 || /[.\u0000-\u001f]/.test(name)) throw new Error('Enter a field name without dots or control characters.');
  const draft = { name, kind: input.kind, alternateName: input.label.trim() || name, required: input.required };
  const date = formDatePlacement(input);
  if (date?.issue) throw new Error('Enter a valid default date or time before placing the field.');
  if (date) Object.assign(draft, date.patch);
  let slots = [null];
  if (input.kind === 'radio') {
    slots = optionLines(input.options);
    if (slots.length < 2 || slots.length > 12 || slots.some((option) => option.length > 120 || option === 'Off') ||
      new Set(slots).size !== slots.length) {
      throw new Error('Use 2–12 distinct radio choices, up to 120 characters each.');
    }
  } else if (optionKinds.has(input.kind)) {
    const { choices, issue } = choiceOptions(input.options);
    if (issue) throw new Error(issue[1]);
    draft.options = choices.map((value) => ({ label: value, value }));
    const value = input.defaultValue.trim();
    if (value && !choices.includes(value)) throw new Error('Choose a default value from the entered options.');
    if (value) draft.defaultValue = input.kind === 'listbox' ? [value] : value;
  }
  if (input.kind === 'text') {
    const { issue, patch } = formTextPlan(null, input);
    if (issue) throw new Error('Review the text field settings before placing the field.');
    Object.assign(draft, patch);
  }
  return { draft, slots };
}

export function FormDesigner({ fields, widgets, selected, pick, input, setInput, placing, add, cancel, selectFill, pending, error, busy, update, remove, detect,
  editChoices, choiceTrigger, editTextSettings, textSettingsTrigger, editReset, addResetTrigger, editResetTrigger,
  copyField, copyFieldTrigger, arrangeFields, arrangeTrigger, editTabOrder, tabOrderTrigger, editAppearance, appearanceTrigger,
  editCalculations, calculationTrigger, editNumberFormats, numberFormatTrigger, canPlaceDate }) {
  const { t } = useLanguage();
  const hasOptions = optionKinds.has(input.kind);
  const { choices, issue: choiceIssue } = useMemo(() => hasOptions && input.kind !== 'radio' ?
    choiceOptions(input.options) : { choices: [], issue: null }, [hasOptions, input.kind, input.options]);
  const showChoiceIssue = Boolean(input.options && choiceIssue);
  const textIssue = input.kind === 'text' ? formTextPlan(null, input).issue : null;
  const date = canPlaceDate && formDatePlacement(input);
  const invalid = Boolean(textIssue || date?.issue || choiceIssue);
  const reset = selected && formResetAction(selected);
  const copyable = formCopyWidgets(selected, widgets);
  return <section className="pdf-tool-section form-design-panel" aria-label={t('制作可填写表单', 'Design fillable form')}>
    <div className="form-designer-head">
      <h3>{t('制作表单', 'Design form')}</h3>
      <Button icon={Eye} disabled={Boolean(placing || busy)} onClick={selectFill}>{t('试填', 'Try filling')}</Button>
    </div>
    {!placing && <Button icon={ScanLine} disabled={Boolean(busy || pending)} onClick={detect}>{t('识别表单字段', 'Detect form fields')}</Button>}
    {!placing && widgets.some(canArrangeFormWidget) && <Button ref={arrangeTrigger} icon={LayoutGrid} disabled={Boolean(busy)} onClick={arrangeFields}>
      {t('排列字段', 'Arrange fields')}
    </Button>}
    {!placing && editTabOrder && <Button ref={tabOrderTrigger} icon={ListOrdered} disabled={Boolean(busy)} onClick={editTabOrder}>
      {t('填写顺序', 'Field tab order')}
    </Button>}
    {!placing && editCalculations && <Button ref={calculationTrigger} icon={Calculator} disabled={Boolean(busy)} onClick={editCalculations}>
      {t('字段计算', 'Field calculations')}
    </Button>}
    {!placing && editNumberFormats && <Button ref={numberFormatTrigger} icon={Hash} disabled={Boolean(busy)} onClick={editNumberFormats}>
      {t('字段格式', 'Field formats')}
    </Button>}
    {!placing && resetButtonFields(fields).length > 0 &&
      <Button ref={addResetTrigger} icon={RotateCcw} disabled={Boolean(busy)} onClick={() => editReset()}>
        {t('添加重置按钮', 'Add reset button')}
      </Button>}
    {placing ? <>
      <p>{placing.draft.kind === 'pushbutton' ? t('在页面上点击或拖出重置按钮的位置。', 'Click or drag on the page to place the reset button.') :
        placing.slots.length > 1 ? t('点击或拖出「' + placing.slots[placing.widgets.length] + '」的按钮位置。',
        'Click or drag where the “' + placing.slots[placing.widgets.length] + '” radio button goes.') :
        t('在页面上点击或拖出字段的大小。', 'Click or drag on the page to place the field.')}</p>
      {placing.slots.length > 1 && <p className="muted">{t('已放置 ', 'Placed ') + placing.widgets.length + ' / ' + placing.slots.length}</p>}
      <Button disabled={Boolean(busy)} onClick={cancel}>{t('取消放置', 'Cancel field placement')}</Button>
    </> : selected ? <>
      {editAppearance && <Button ref={appearanceTrigger} icon={Palette} disabled={Boolean(busy)} onClick={() => editAppearance(selected)}>
        {t('字段外观', 'Field appearance')}
      </Button>}
      {copyable && <Button ref={copyFieldTrigger} icon={Copy} disabled={Boolean(busy)} onClick={() => copyField(copyable)}>
        {t('复制字段', 'Copy field')}
      </Button>}
      <FieldProperties key={JSON.stringify([selected.fieldInfo.name, selected.fieldInfo.alternateName, selected.fieldInfo.required, selected.fieldInfo.readOnly])}
        field={selected.fieldInfo} busy={busy} update={update} remove={remove} editChoices={editChoices} choiceTrigger={choiceTrigger}
        editTextSettings={editTextSettings} textSettingsTrigger={textSettingsTrigger} />
      {reset && <Button ref={editResetTrigger} icon={RotateCcw} disabled={Boolean(busy)} onClick={() => editReset(selected)}>
        {t('编辑重置按钮', 'Edit reset button')}
      </Button>}
      <Button icon={Plus} disabled={Boolean(busy)} onClick={() => pick(null)}>{t('再加一个字段', 'Add another field')}</Button>
    </> : <form className="form-designer-inputs" onSubmit={(event) => { event.preventDefault(); if (!busy && !invalid) add(); }}>
      <label className="field">{t('字段类型', 'Field type')}
        <select value={input.kind} disabled={Boolean(busy)} onChange={(event) => setInput({ ...input, kind: event.target.value, defaultValue: '' })}>
          <option value="text">{t('文字输入框', 'Text input')}</option>
          {canPlaceDate && Object.entries(formDateTypes).map(([kind, label]) => <option key={kind} value={kind}>{t(...label)}</option>)}
          <option value="checkbox">{t('复选框', 'Checkbox')}</option>
          <option value="combobox">{t('下拉菜单', 'Dropdown')}</option>
          <option value="listbox">{t('列表框', 'List box')}</option>
          <option value="radio">{t('单选组', 'Radio group')}</option>
        </select>
      </label>
      <label className="field">{t('字段名称', 'Field name')}
        <input value={input.name} required maxLength={80} disabled={Boolean(busy)} onChange={(event) => setInput({ ...input, name: event.target.value })}
          placeholder={t('例如：姓名', 'e.g. Contact name')} /></label>
      <label className="field">{t('填写提示（可选）', 'Filling hint (optional)')}
        <input value={input.label} maxLength={160} disabled={Boolean(busy)} onChange={(event) => setInput({ ...input, label: event.target.value })} /></label>
      {date && <>
        <FormDatePatternControl kind={input.kind} value={date.rule.pattern} disabled={Boolean(busy)}
          onChange={(pattern) => setInput({ ...input, datePattern: pattern })} />
        <label className="field">{t('重置默认值（可选）', 'Reset default (optional)')}
          <input value={input.defaultValue} placeholder={exampleFormDate(date.rule)} maxLength={80} aria-invalid={date.issue || undefined}
            disabled={Boolean(busy)} onChange={(event) => setInput({ ...input, defaultValue: event.target.value })} />
        </label>
        {date.issue && <p className="error-text" role="alert">{t(...formDateIssues[date.rule.kind])}</p>}
      </>}
      {hasOptions && <label className="field">{t('选项（每行一个）', 'Options (one per line)')}
        <textarea value={input.options} rows={3} required aria-invalid={showChoiceIssue || undefined} disabled={Boolean(busy)}
          onChange={(event) => setInput({ ...input, options: event.target.value,
            defaultValue: optionLines(event.target.value).includes(input.defaultValue) ? input.defaultValue : '' })} /></label>}
      {showChoiceIssue && <p className="error-text" role="alert">{t(...choiceIssue)}</p>}
      {choices.length > 0 && <label className="field">{t('默认选项', 'Default option')}
        <select value={input.defaultValue} disabled={Boolean(busy)} onChange={(event) => setInput({ ...input, defaultValue: event.target.value })}>
          <option value="">{t('留空', 'Empty')}</option>{choices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
        </select></label>}
      {choices.length > 0 && !choiceIssue && <small className="muted" style={{ overflowWrap: 'anywhere' }}>
        {t('选项', 'Options')} · {number(choices.length)}{input.defaultValue && <> · <bdi style={{ whiteSpace: 'pre-wrap' }}>{input.defaultValue}</bdi></>}
      </small>}
      {input.kind === 'text' && <FormTextOptions draft={input} change={(patch) => setInput({ ...input, ...patch })} busy={Boolean(busy)} issue={textIssue} />}
      <div className="form-designer-flags">
        <label className="check-label"><input type="checkbox" checked={input.required} disabled={Boolean(busy)}
          onChange={(event) => setInput({ ...input, required: event.target.checked })} />{t('必填', 'Required')}</label>
      </div>
      <button className="button primary" disabled={Boolean(busy || invalid) || !input.name.trim()}><MousePointer2 size={16} />{t('到页面上放置', 'Place field on page')}</button>
    </form>}
    {error && <p className="error-text" role="alert">{error}</p>}
    {pending && <Loader>{t('正在读取字段…', 'Reading form fields…')}</Loader>}
    {!placing && widgets.length > 0 && <div className="edit-mark-list" aria-label={t('本页的表单字段', 'Form fields on this page')}>
      <h4>{t('本页字段', 'Fields on this page')}</h4>
      {widgets.slice(0, 100).map((widget) => {
        const id = annotationKey(widget.ref);
        return <button key={id} type="button" disabled={Boolean(busy)} onClick={() => pick(widget)} aria-pressed={selected?.ref && annotationKey(selected.ref) === id}
          title={widget.fieldInfo.name}>{['checkbox', 'radio'].includes(widget.fieldInfo.kind) ? <CheckSquare2 size={15} /> : <Type size={15} />}
          <span>{widget.subject}{widget.exportValue && widget.fieldInfo.kind === 'radio' ? ' · ' + widget.exportValue : ''}</span></button>;
      })}
    </div>}
    {!pending && !placing && !fields.length && <p className="muted">{t('下载后，其他 PDF 阅读器也可以填写你创建的字段。', 'After download, other PDF readers can fill the fields you create.')}</p>}
  </section>;
}

function FieldProperties({ field, busy, update, remove, editChoices, choiceTrigger, editTextSettings, textSettingsTrigger }) {
  const { t } = useLanguage();
  const initialName = field.name.split('.').at(-1);
  const [name, setName] = useState(initialName);
  const [label, setLabel] = useState(field.alternateName ?? '');
  const [required, setRequired] = useState(field.required);
  const [readOnly, setReadOnly] = useState(field.readOnly);
  const [ask, setAsk] = useState(false);
  const changed = name.trim() !== initialName || label.trim() !== (field.alternateName ?? '') || required !== field.required || readOnly !== field.readOnly;
  return <div className="form-designer-properties">
    <form className="pdf-form-field" onSubmit={(event) => {
      event.preventDefault();
      if (!busy && changed) update(field, { name: name.trim(), alternateName: label.trim() || null, required, readOnly });
    }}>
      <h4>{t('字段属性', 'Field properties')}</h4>
      <label className="field">{t('编辑字段名称', 'Edit field name')}<input value={name} disabled={Boolean(busy)}
        required maxLength={80} onChange={(event) => setName(event.target.value)} /></label>
      <label className="field">{t('编辑填写提示', 'Edit filling hint')}<input value={label} disabled={Boolean(busy)}
        maxLength={160} onChange={(event) => setLabel(event.target.value)} /></label>
      <div className="form-designer-flags">
        <label className="check-label"><input type="checkbox" checked={Boolean(required)} disabled={Boolean(busy)}
          onChange={(event) => setRequired(event.target.checked)} />{t('必填', 'Required')}</label>
        <label className="check-label"><input type="checkbox" checked={Boolean(readOnly)} disabled={Boolean(busy)}
          onChange={(event) => setReadOnly(event.target.checked)} />{t('只读', 'Read only')}</label>
      </div>
      <button className="button" type="submit" disabled={!changed || !name.trim() || Boolean(busy)}>{t('更新字段', 'Update field')}</button>
    </form>
    {isChoiceField(field) && <Button ref={choiceTrigger} disabled={Boolean(busy)} onClick={() => editChoices(field)}>
      {t('编辑选项', 'Edit choices')}</Button>}
    {field.kind === 'text' && !field.password && <Button ref={textSettingsTrigger} disabled={Boolean(busy)} onClick={() => editTextSettings(field)}>
      {t('文字字段设置', 'Text field settings')}</Button>}
    {ask ? <div className="form-designer-confirm">
      <p>{t('删除这个字段的 ' + number(field.widgets.length) + ' 个填写位置？',
        'Delete all ' + number(field.widgets.length) + ' placements of this field?')}</p>
      <Button onClick={() => setAsk(false)}>{t('取消', 'Cancel')}</Button>
      <Button variant="danger" disabled={Boolean(busy)} onClick={() => { setAsk(false); remove(field); }}>{t('确认删除字段', 'Confirm field deletion')}</Button>
    </div> : <Button icon={Trash2} disabled={Boolean(busy)} onClick={() => setAsk(true)}>{t('删除字段', 'Delete field')}</Button>}
  </div>;
}
