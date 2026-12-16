import { useEffect, useId, useMemo, useState } from 'react';
import { Button, Dialog, Pagination, number, useFocusRequest } from '../../shared/ui.jsx';
import { useLanguage } from '../../shared/locale.jsx';
import { resetButtonAction, resetButtonFields } from './form-reset.js';
import { fieldKey } from './form-values.js';
import './form-reset.css';

const windowSize = 40;

export function FormResetButtonDialog({ widget, fields, scope, busy, error, dismiss, apply }) {
  const { t } = useLanguage();
  const formId = useId();
  const [captionInput, focusCaption] = useFocusRequest();
  const originalCaption = widget?.caption ?? '';
  const [caption, setCaption] = useState(() => widget ? originalCaption : t('恢复默认答案', 'Restore defaults'));
  const [rule, setRule] = useState(widget ? 'keep' : 'all');
  const [selected, setSelected] = useState(() => new Set());
  const [query, setQuery] = useState('');
  const [start, setStart] = useState(0);
  const eligible = useMemo(() => resetButtonFields(fields), [fields]);
  const known = scope && !scope.invalid && !scope.missing.length;
  const current = known ? eligible.filter((field) => !scope.keys || scope.keys.has(fieldKey(field))) : [];
  const targetFields = rule === 'all' ? eligible : rule === 'keep' ? current :
    eligible.filter((field) => selected.has(fieldKey(field)));
  const term = query.trim().toLocaleLowerCase();
  const matches = eligible.filter((field) => [field.name, field.alternateName].some((value) => value?.toLocaleLowerCase().includes(term)));
  const trimmed = caption === originalCaption ? originalCaption : caption.trim();
  const phaseValid = rule === 'keep' ? trimmed !== originalCaption : targetFields.length > 0;
  const captionValid = Boolean(widget && caption === originalCaption) ||
    Boolean(trimmed) && !/[\u0000-\u001f\u007f]/.test(trimmed);
  const canApply = !busy && captionValid && phaseValid;
  useEffect(focusCaption, [focusCaption]);

  function changeRule(value) {
    if (value === 'choose' && rule === 'keep') setSelected(new Set(current.map(fieldKey)));
    setRule(value);
  }

  function toggle(fields, checked) {
    setSelected((keys) => {
      const next = new Set(keys);
      for (const field of fields) {
        if (checked) next.add(fieldKey(field));
        else next.delete(fieldKey(field));
      }
      return next;
    });
  }

  return <Dialog title={widget ? t('编辑重置按钮', 'Edit reset button') : t('添加重置按钮', 'Add reset button')}
    description={t('按下按钮会恢复所选字段的初始答案。没有初始值的字段会清空。',
      'Pressing this button restores the designated answers to their defaults. Fields without a default are cleared.')}
    dismiss={() => { if (!busy) dismiss(); }}>
    <form id={formId} onSubmit={(event) => {
      event.preventDefault();
      if (canApply) apply(trimmed, rule === 'keep' ? null : resetButtonAction(targetFields));
    }} />
    <div className="form-reset-button">
      <label className="field">{t('按钮文字', 'Button label')}
        <input ref={captionInput} form={formId} value={caption} maxLength={48} required={!widget || Boolean(originalCaption)}
          disabled={busy} onChange={(event) => setCaption(event.target.value)} />
      </label>
      <label className="field">{t('恢复哪些答案', 'Fields to restore')}
        <select value={rule} disabled={busy} onChange={(event) => changeRule(event.target.value)}>
          {widget && <option value="keep">{t('保留当前范围', 'Keep current selection')}</option>}
          <option value="all">{t('当前所有可填写字段', 'All current fillable fields')}</option>
          <option value="choose">{t('选择字段', 'Choose fields')}</option>
        </select>
      </label>
      {rule === 'choose' && <>
        <label className="field">{t('查找字段', 'Find a field')}
          <input type="search" value={query} disabled={busy} onChange={(event) => { setQuery(event.target.value); setStart(0); }} />
        </label>
        {matches.length > 0 ? <>
          <div className="form-reset-button-actions">
            <Button disabled={busy || matches.every((field) => selected.has(fieldKey(field)))} onClick={() => toggle(matches, true)}>
              {t('选中匹配项', 'Select matches')}
            </Button>
            <Button disabled={busy || matches.every((field) => !selected.has(fieldKey(field)))} onClick={() => toggle(matches, false)}>
              {t('清除匹配项', 'Clear matches')}
            </Button>
          </div>
          <ul key={start + ':' + term} className="form-reset-button-fields" aria-label={t('可选字段', 'Available fields')}>
            {matches.slice(start, start + windowSize).map((field) => <li key={fieldKey(field)}>
              <label><input type="checkbox" checked={selected.has(fieldKey(field))} disabled={busy}
                onChange={(event) => toggle([field], event.target.checked)} />
                <span>{field.alternateName || field.name}
                  {field.alternateName && field.alternateName !== field.name && <small>{field.name}</small>}
                </span>
              </label>
            </li>)}
          </ul>
          {matches.length > windowSize && <Pagination offset={start} total={matches.length} size={windowSize} onChange={setStart} countLabel="fields" />}
        </> : <p>{t('没有匹配的可填写字段。', 'No fillable fields match.')}</p>}
      </>}
      {rule === 'keep' && !known ?
        <p role="status">{t('原有范围将随按钮保留。', 'The button will keep its existing targets.')}</p> :
        <p role="status">{t(`将恢复 ${number(targetFields.length)} 个可填写字段。`,
          `${number(targetFields.length)} fillable fields will be restored.`)}</p>}
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
    <footer className="dialog-actions">
      <Button disabled={busy} onClick={dismiss}>{t('取消', 'Cancel')}</Button>
      <button type="submit" form={formId} className="button primary" disabled={!canApply}>
        {widget ? t('保存按钮', 'Save button') : t('到页面放置按钮', 'Place button on page')}
      </button>
    </footer>
  </Dialog>;
}
