import { useEffect, useState } from 'react';
import { CalendarDays, Clock3 } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, useFocusRequest } from '../../shared/ui.jsx';
import { exampleFormDate, formDateLabel, formDatePattern, formDatePatterns, formDatePickerDraft, formDatePickerValue } from '../form-date.js';
import './form-date-controls.css';

export const formDateTypes = {
  date: ['日期', 'Date'], time: ['时间', 'Time'], 'date-time': ['日期和时间', 'Date and time'],
};

export function datePickerLabel(rule, t) {
  if (rule.kind === 'time') return t('选择时间', 'Choose time');
  if (rule.kind === 'date-time') return t('选择日期和时间', 'Choose date and time');
  return t('选择日期', 'Choose date');
}

export const datePickerIcon = (rule) => rule.kind === 'time' ? Clock3 : CalendarDays;

export function FormDatePatternControl({ kind, value, disabled, onChange }) {
  const { t } = useLanguage();
  return <label className="field">{t('日期和时间样式', 'Date and time pattern')}
    <select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      {[...new Set([value, ...formDatePatterns[kind]])].map((pattern) => {
        const rule = formDatePattern(pattern);
        return <option key={pattern} value={pattern}>{exampleFormDate(rule)} · {formDateLabel(rule)}</option>;
      })}
    </select>
  </label>;
}

export function FormDatePickerDialog({ picker, fieldLabel, value, limit, dismiss, apply }) {
  const { t } = useLanguage();
  const [draft, setDraft] = useState(() => formDatePickerDraft(picker, value));
  const [firstInput, focus] = useFocusRequest();
  const selected = formDatePickerValue(picker, draft);
  const tooLong = selected !== null && selected.length > limit;
  const outsideDates = Boolean(draft.date && (draft.date.length !== 10 || draft.date < picker.min || draft.date > picker.max));
  useEffect(() => {
    focus();
    const frame = requestAnimationFrame(() => {
      if (navigator.userActivation?.isActive === false) return;
      try { firstInput.current?.showPicker?.(); }
      catch { /* The native input remains available in hosts that deny showPicker. */ }
    });
    return () => cancelAnimationFrame(frame);
  }, [firstInput, focus]);
  return <Dialog title={datePickerLabel(picker.rule, t)} description={fieldLabel} dismiss={dismiss} className="form-date-picker">
    <form onSubmit={(event) => { event.preventDefault(); if (selected !== null && !tooLong) apply(selected); }}>
      <div className="form-date-inputs">
        {picker.hasDate && <label className="field">{t('日期', 'Date')}
          <input ref={firstInput} type="date" min={picker.min} max={picker.max} required value={draft.date} aria-invalid={outsideDates || undefined}
            onChange={(event) => setDraft({ ...draft, date: event.target.value })} />
        </label>}
        {picker.hasTime && <label className="field">{t('时间', 'Time')}
          <input ref={picker.hasDate ? undefined : firstInput} type="time" step={picker.seconds ? 1 : 60} required value={draft.time}
            onChange={(event) => setDraft({ ...draft, time: event.target.value })} />
        </label>}
      </div>
      <div className="form-date-value">
        <span>{t('填入 PDF 的值', 'Value in the PDF')}</span>
        <output aria-label={t('选中的值', 'Selected value')}><bdi>{selected ?? formDateLabel(picker.rule)}</bdi></output>
      </div>
      {outsideDates && <p className="error-text" role="alert">{t('请选择 {start} 至 {end} 之间的日期。', 'Choose a date between {start} and {end}.', { start: picker.min, end: picker.max })}</p>}
      {tooLong && <p className="error-text" role="alert">{t('所选值超出了字段的长度限制。', 'The selected value is longer than this field allows.')}</p>}
      <div className="dialog-actions">
        <Button onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={selected === null || tooLong}>{t('使用所选值', 'Use selected value')}</Button>
      </div>
    </form>
  </Dialog>;
}
