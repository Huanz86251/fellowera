import { FailureMessage } from '../../shared/FailureMessage.jsx';
import { useId, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowDownAZ, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { Button, Dialog, IconButton, Pagination, number, useFocusRequest } from '../../shared/ui.jsx';
import { useLanguage } from '../../shared/locale.jsx';
import { fieldLabel } from './form-values.js';
import { formChoiceDraft, formChoicePlan } from './form-choices.js';
import './form-choices.css';

const windowSize = 8;
const noSelection = () => ({ ids: [], custom: [] });
const validation = {
  'Add at least one option.': '请至少添加一个选项。',
  'Enter display text for each option.': '请为每个选项填写显示文字。',
  'Use a different export value for each option.': '每个选项的导出值须不同。',
  'Choose a listed option or clear the previous value.': '请选择列表中的选项，或清除先前的值。',
  'Keep one choice for a single-selection field.': '单选字段只能保留一个选项。',
};

function selectionWords(rows, { ids, custom }) {
  const selected = new Set(ids);
  return [...rows.filter(({ id }) => selected.has(id)).map(({ label, value }) => label || value), ...custom];
}

function ChoiceSummary({ title, rows, data, canType, label, customLabel, busy, change }) {
  const { t } = useLanguage();
  const words = selectionWords(rows, data);
  return <div className="form-choice-summary">
    <div><strong>{title}</strong>
      <p title={words.join(' · ')}>{words.length ? words.slice(0, 3).join(' · ') +
        (words.length > 3 ? ' +' + number(words.length - 3) : '') : t('留空', 'Empty')}</p></div>
    <Button disabled={busy || !words.length} onClick={() => change(noSelection())}
      aria-label={label}>{t('清除', 'Clear')}</Button>
    {canType && <label className="field">{t('自定义文字（可选）', 'Custom text (optional)')}
      <input aria-label={customLabel} disabled={busy} value={data.custom[0] ?? ''} onChange={(event) =>
        change({ ids: [], custom: event.target.value ? [event.target.value] : [] })} />
    </label>}
  </div>;
}

export function FormChoiceDialog({ field, current, pendingValue, busy, dismiss, apply }) {
  const { t } = useLanguage();
  const [draft, setDraft] = useState(() => formChoiceDraft(field, current, pendingValue?.value.selectedIndices));
  const [offset, setOffset] = useState(0);
  const [focusId, setFocusId] = useState(null);
  const [focusInput, requestInput] = useFocusRequest();
  const [removedValue, setRemovedValue] = useState(false);
  const [error, setError] = useState('');
  const nextId = useRef(draft.rows.length + 1);
  const group = useId();
  const combo = field.kind === 'combobox';
  const multiple = !combo && draft.multiSelect;
  const { plan, issue } = useMemo(() => {
    try { return { plan: formChoicePlan(field, draft) }; }
    catch (failure) { return { issue: failure.message }; }
  }, [field, draft]);

  function focusRow(id, index) {
    setOffset(Math.floor(index / windowSize) * windowSize);
    setFocusId(id);
    requestInput();
  }

  function add() {
    const id = nextId.current++;
    setDraft({ ...draft, rows: [...draft.rows, { id, label: '', value: null }] });
    focusRow(id, draft.rows.length);
  }

  function editRow(id, patch) {
    setError('');
    setDraft((prior) => ({ ...prior, rows: prior.rows.map((row) => row.id === id ? { ...row, ...patch } : row) }));
  }

  function move(index, direction) {
    const target = index + direction;
    const rows = [...draft.rows];
    [rows[index], rows[target]] = [rows[target], rows[index]];
    setDraft({ ...draft, rows });
    focusRow(rows[target].id, target);
  }

  function remove(row, index) {
    const rows = draft.rows.filter(({ id }) => id !== row.id);
    const drop = (selection) => ({ ...selection, ids: selection.ids.filter((id) => id !== row.id) });
    if (draft.current.ids.includes(row.id) || draft.reset.ids.includes(row.id)) setRemovedValue(true);
    setDraft({ ...draft, rows, current: drop(draft.current), reset: drop(draft.reset) });
    if (rows.length) {
      const next = Math.min(index, rows.length - 1);
      focusRow(rows[next].id, next);
    } else setOffset(0);
  }

  function sort() {
    const ordered = [...draft.rows].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
    setDraft({ ...draft, rows: ordered });
    setOffset(0);
  }

  function setSelection(area, data) {
    setError('');
    setDraft((prior) => ({ ...prior, [area]: data }));
  }

  function select(area, id, checked) {
    const ids = (multiple || !checked) ? draft[area].ids.filter((value) => value !== id) : [];
    if (checked) ids.push(id);
    setSelection(area, { ids, custom: [] });
  }

  return <Dialog wide className="form-choice-dialog" title={t('编辑表单选项', 'Edit form choices')}
    dismiss={() => { if (!busy) dismiss(); }}>
    <div className="form-choice-head">
      <div><strong>{fieldLabel(field)}</strong>
        <p className="muted">{[
          t('{count} 个选项', '{count} options', { count: draft.rows.length }, '{count} option'),
          t('{count} 处位置', '{count} placements', { count: field.widgets.length }, '{count} placement')
        ].join(' · ')}</p></div>
      <div className="form-choice-actions">
        <Button icon={ArrowDownAZ} disabled={busy || draft.rows.length < 2} onClick={sort}>{t('按显示文字排序', 'Sort by display text')}</Button>
        <Button icon={Plus} disabled={busy} onClick={add}>{t('添加选项', 'Add option')}</Button>
      </div>
    </div>
    <p className="form-choice-help muted">{t('显示文字供填写者查看。导出值用于表单数据。修改显示文字时，已有导出值会保留。',
      'Readers see the display text. Exported form data uses the export value. Changing existing display text keeps its export value.')}</p>
    <label className="check-label form-choice-flag"><input type="checkbox" checked={combo ? draft.edit : draft.multiSelect}
      disabled={busy} onChange={(event) => setDraft({ ...draft, [combo ? 'edit' : 'multiSelect']: event.target.checked })} />
      {combo ? t('允许填写其他文字', 'Allow a typed value') : t('允许选择多项', 'Allow multiple selections')}</label>
    <div className="form-choice-list">
      {draft.rows.slice(offset, offset + windowSize).map((row, local) => {
        const index = offset + local;
        const position = number(index + 1);
        return <fieldset className="form-choice-row" key={row.id} disabled={busy}
          aria-label={t('第 {option} 个选项', 'Option {option}', { option: position })}>
          <label className="field">{t('显示文字', 'Display text')}
            <input ref={focusId === row.id ? focusInput : undefined} value={row.label}
              onChange={(event) => editRow(row.id, { label: event.target.value })} /></label>
          <label className="field">{t('导出值', 'Export value')}
            <input value={row.value ?? ''} placeholder={t('与显示文字相同', 'Same as display text')}
              onChange={(event) => editRow(row.id, { value: event.target.value || null })} /></label>
          <div className="form-choice-row-actions">
            <IconButton icon={ArrowUp} label={t('上移选项', 'Move option up')} disabled={index === 0} onClick={() => move(index, -1)} />
            <IconButton icon={ArrowDown} label={t('下移选项', 'Move option down')} disabled={index === draft.rows.length - 1} onClick={() => move(index, 1)} />
            <IconButton icon={Trash2} label={t('删除选项', 'Remove option')} onClick={() => remove(row, index)} />
          </div>
          <div className="form-choice-selection">
            <label className="check-label"><input type={multiple || draft.current.ids.length > 1 ? 'checkbox' : 'radio'} name={group + '-current'}
              checked={draft.current.ids.includes(row.id)} onChange={(event) => select('current', row.id, event.target.checked)} />
              {t('当前选中', 'Selected now')}</label>
            <label className="check-label"><input type={multiple || draft.reset.ids.length > 1 ? 'checkbox' : 'radio'} name={group + '-reset'}
              checked={draft.reset.ids.includes(row.id)} onChange={(event) => select('reset', row.id, event.target.checked)} />
              {t('重置后选中', 'Default on reset')}</label>
          </div>
        </fieldset>;
      })}
    </div>
    {draft.rows.length > windowSize && <Pagination offset={offset} total={draft.rows.length} size={windowSize}
      onChange={setOffset} countLabel={t('个选项', 'options')} />}
    {removedValue && <p role="status" className="muted">{t('已移除一个选中的选项。请核对下方的当前值和重置默认值。',
      'A selected option was removed. Review the current and reset values below.')}</p>}
    <div className="form-choice-values">
      <ChoiceSummary title={t('当前值', 'Current value')} rows={draft.rows} data={draft.current} canType={combo && draft.edit}
        label={t('清除当前值', 'Clear current value')} customLabel={t('自定义当前值', 'Custom current value')}
        busy={busy} change={(data) => setSelection('current', data)} />
      <ChoiceSummary title={t('重置默认值', 'Reset default')} rows={draft.rows} data={draft.reset} canType={combo && draft.edit}
        label={t('清除重置默认值', 'Clear reset default')} customLabel={t('自定义重置默认值', 'Custom reset default')}
        busy={busy} change={(data) => setSelection('reset', data)} />
    </div>
    {pendingValue && <p className="muted">{t('此字段尚未保存的选择会随选项一同保存。',
      'The pending value for this field will be saved with its choices.')}</p>}
    {issue && <p role="status" className="error-text">{t(validation[issue] ?? issue, issue)}</p>}
    {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
    <div className="dialog-actions">
      <Button disabled={busy} onClick={dismiss}>{t('取消', 'Cancel')}</Button>
      <Button variant="primary" disabled={busy || !plan} onClick={() => { setError(''); apply(plan, setError); }}>
        {t('保存选项', 'Save choices')}
      </Button>
    </div>
  </Dialog>;
}
