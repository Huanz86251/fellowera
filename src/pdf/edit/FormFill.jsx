import { useId, useLayoutEffect, useMemo, useState } from 'react';
import { annotationKey } from '@embedpdf/engine';
import { ArrowDown, ArrowUp, Check, ChevronDown, Eye, FileCheck2, FileJson, List, Pencil, RotateCcw } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Empty, IconButton, Loader, useFocusRequest } from '../../shared/ui.jsx';
import { FormCalculationReview, OtherPdfCalculations } from './FormCalculationReview.jsx';
import { datePickerIcon, datePickerLabel } from './FormDateControls.jsx';
import { calculateFormDrafts, formCalculationIssue } from './form-calculations.js';
import { editFormNumber, formNumberAppearance, formNumberRange, formNumberRule, readFormNumber } from './form-number.js';
import { formResetAction } from './form-reset.js';
import { exampleFormDate, formDateLabel, formDatePicker, formDateRule } from '../form-date.js';
import { formTextInputLimit, formTextLimit, reviewFormText } from './form-text.js';
import { fieldKey, fieldLabel, fieldOptions, fieldValue, formTabStops, formValueDraft, formWidgetOrder, listSelectionIndices, radioFieldOptions, radioWidgetChecked,
  supportedFormField, tabStopKey, valueEquals, visibleFormWidget } from './form-values.js';
import { pageKey } from './session.js';
import './form-fill.css';

export function useFormFilling(widgets, pages, go, blocked, initial, resetForm, calculations, drafts, setDrafts) {
  const [surface, setSurface] = useState(initial);
  const [active, setActive] = useState(null);
  const [request, setRequest] = useState(null);
  const actionOf = resetForm ? formResetAction : undefined;
  const order = useMemo(() => {
    const entries = formWidgetOrder(widgets, pages, actionOf);
    return calculations ? entries.filter(({ widget }) => !calculations.targets.has(fieldKey(widget.fieldInfo))) : entries;
  }, [widgets, pages, actionOf, calculations]);
  const preview = useMemo(() => calculateFormDrafts(calculations, drafts), [calculations, drafts]);
  const results = useMemo(() => new Map(preview.review.map((row) => [row.key, row])), [preview]);
  const value = (field) => {
    const key = fieldKey(field);
    return drafts.get(key)?.display ?? results.get(key)?.display ?? fieldValue(field);
  };

  function change(field, display, selection) {
    if (blocked || field.readOnly || calculations?.targets.has(fieldKey(field))) return;
    const key = fieldKey(field);
    setDrafts((previous) => {
      const next = new Map(previous);
      if (field.kind === 'listbox' && selection?.selectedIndices) {
        const { selectedIndices } = selection;
        if (valueEquals(selectedIndices, listSelectionIndices(field))) next.delete(key);
        else next.set(key, formValueDraft(field, display, { selectedIndices }));
        return next;
      }
      const rule = formNumberRule(field);
      const current = fieldValue(field);
      const exact = rule ? readFormNumber(rule, display, true) : display;
      const saved = rule ? readFormNumber(rule, current) : current;
      const target = field.kind === 'radio' && selection?.ref.kind === 'objectNumber' ?
        { value: display, widgetObjectNumber: selection.ref.objectNumber } : undefined;
      if (exact !== null && valueEquals(exact, saved) && (!target || radioWidgetChecked(field, selection))) next.delete(key);
      else next.set(key, { ...formValueDraft(field, display, target), ...(rule && { localized: true }) });
      return next;
    });
  }
  function restore(keys, saved) {
    setDrafts((previous) => {
      const remaining = new Map(previous);
      for (const key of keys) {
        const draft = saved?.get(key);
        if (draft) remaining.set(key, draft);
        else remaining.delete(key);
      }
      return remaining;
    });
  }
  const clear = (keys) => restore(keys);
  const stops = useMemo(() => formTabStops(order, value, (field) => drafts.get(fieldKey(field))), [order, drafts]);
  const stopKeys = useMemo(() => new Set(stops.map(({ key }) => key)), [stops]);
  const required = useMemo(() => {
    const missing = new Map();
    for (const entry of stops) {
      if (entry.reset) continue;
      const field = entry.widget.fieldInfo;
      const next = value(field);
      if (field.required && (Array.isArray(next) ? !next.length : !next) && !missing.has(fieldKey(field))) missing.set(fieldKey(field), entry);
    }
    return [...missing.values()];
  }, [stops, drafts]);

  function visit(entry) {
    if (!entry || blocked) return false;
    const page = pages.find(({ ref }) => ref.objectNumber === entry.page.objectNumber);
    if (!page) return false;
    setActive(entry.key);
    setRequest({ key: entry.key });
    go(page);
    return true;
  }
  function move(from, direction) {
    const source = order.find((entry) => entry.key === from);
    if (!source) return visit(direction > 0 ? stops[0] : stops.at(-1));
    const group = tabStopKey(source);
    const index = stops.findIndex((entry) => tabStopKey(entry) === group);
    return visit(stops[index + direction]);
  }
  function focused(entry) {
    setActive(entry.key);
    setRequest((current) => current?.key === entry.key ? null : current);
  }
  function arrow(entry, direction) {
    const key = fieldKey(entry.widget.fieldInfo);
    const group = order.filter((item) => fieldKey(item.widget.fieldInfo) === key);
    if (group.length < 2 || blocked) return false;
    const next = group[(group.findIndex((item) => item.key === entry.key) + direction + group.length) % group.length];
    if (!visit(next)) return false;
    change(entry.widget.fieldInfo, next.widget.exportValue, next.widget);
    return true;
  }
  return { surface, setSurface, drafts, active, request, order, stops, stopKeys, required, value, change, clear, restore, visit, move, focused, arrow,
    resetForm, calculations, preview, results, widgets };
}

function fieldHint(field, t, rule = formNumberRule(field)) {
  const date = formDateRule(field);
  if (date) {
    const label = date.kind === 'date' ? t('日期格式 ', 'Date format ') : date.kind === 'time' ?
      t('时间格式 ', 'Time format ') : t('日期和时间格式 ', 'Date and time format ');
    return label + formDateLabel(date);
  }
  if (!rule) return '';
  const decimalExample = rule.format?.separators[1] === ',' ? '0,12' : '0.12';
  const format = rule.format?.percent ? t('输入百分比（如 {percent}）或小数（如 {decimal}）',
    'Enter a percentage like {percent} or a decimal like {decimal}',
    { percent: editFormNumber(rule, '0.12'), decimal: decimalExample }) : t('数字', 'Number');
  return [format, formNumberRange(rule, t)].filter(Boolean).join(' · ');
}

function NumberControl({ field, rule, value, draft, onValue, shared, widget }) {
  const [focused, setFocused] = useState(false);
  const { value: exact, issue } = reviewFormText(value, field, draft);
  const appearance = formNumberAppearance(rule, exact);
  let visible = value;
  if (focused && !draft) visible = editFormNumber(rule, value);
  else if (!focused && appearance && !issue) visible = appearance.fallbackText;
  const red = !focused && !issue && (!widget || draft) && appearance?.fontColor === '#ff0000';
  return <input {...shared} type="text" inputMode="decimal" value={visible} spellCheck={false} autoComplete="off"
    aria-invalid={draft && Boolean(issue) || undefined}
    style={red ? { ...shared.style, color: '#ba1f27' } : shared.style}
    onFocus={(event) => { setFocused(true); shared.onFocus?.(event); }}
    onBlur={(event) => { setFocused(false); shared.onBlur?.(event); }} onChange={(event) => onValue(event.target.value)} />;
}

function RadioControl({ field, value, onValue, widget, shared, pending }) {
  const { t, formatNumber } = useLanguage();
  const draft = pending ?? (value === fieldValue(field) ? undefined : { display: value, value: {} });
  if (widget) {
    const ref = annotationKey(widget.ref);
    const peers = field.widgets.filter(({ exportValue }) => exportValue === widget.exportValue);
    const position = peers.findIndex((item) => annotationKey(item.ref) === ref);
    const label = fieldLabel(field) + ' · ' + widget.exportValue +
      (peers.length > 1 && position >= 0 ? ' · ' + formatNumber(position + 1) : '');
    return <input {...shared} aria-label={label} type="radio"
      name={fieldKey(field) + (field.radiosInUnison ? ':' + ref : '')} checked={radioWidgetChecked(field, widget, draft)}
      onChange={() => onValue(widget.exportValue, widget)} />;
  }
  const choices = radioFieldOptions(field);
  const counts = new Map();
  for (const choice of choices) counts.set(choice.exportValue, (counts.get(choice.exportValue) ?? 0) + 1);
  const distinct = choices.length === counts.size;
  const key = (choice) => distinct ? choice.exportValue : annotationKey(choice.ref);
  const selected = choices.find((choice) => radioWidgetChecked(field, choice, draft));
  const ordinals = new Map();
  const unknown = !selected && value && !counts.has(value);
  return <select {...shared} value={selected ? key(selected) : unknown ? value : ''} onChange={(event) => {
    const choice = choices.find((item) => key(item) === event.target.value);
    onValue(choice?.exportValue ?? event.target.value, choice);
  }}>
    {!(field.noToggleToOff && value) && <option value="">{t('留空', 'Empty')}</option>}
    {unknown && <option value={value}>{value}</option>}
    {choices.map((choice) => {
      const label = choice.exportValue;
      const ordinal = (ordinals.get(label) ?? 0) + 1;
      ordinals.set(label, ordinal);
      return <option key={key(choice)} value={key(choice)}>{counts.get(label) > 1 ?
        label + ' · ' + formatNumber(ordinal) : label}</option>;
    })}
  </select>;
}

export function FieldControl({ field, value, onValue, disabled, widget, inputRef, draft = false, pending, keepOverflow = false, ...attrs }) {
  const { t } = useLanguage();
  const listId = useId();
  const name = fieldLabel(field);
  const { kind } = field;
  const rule = formNumberRule(field);
  const hint = fieldHint(field, t, rule);
  const shared = { ...attrs, ref: inputRef, 'aria-label': name, 'aria-required': field.required || undefined,
    'aria-description': hint || attrs['aria-description'], title: widget && hint ? hint : attrs.title, disabled: disabled || field.readOnly };
  if (!keepOverflow && rule) shared.maxLength = formTextInputLimit;
  if (rule) return <NumberControl field={field} rule={rule} value={value} draft={draft} onValue={onValue} shared={shared} widget={widget} />;
  if (kind === 'checkbox') return <input {...shared} type="checkbox" checked={value} onChange={(event) => onValue(event.target.checked)} />;
  if (kind === 'radio') return <RadioControl field={field} value={value} onValue={onValue} widget={widget} shared={shared} pending={pending} />;
  const options = fieldOptions(field);
  if (kind === 'listbox' || kind === 'combobox' && !field.edit) {
    const multi = kind === 'listbox';
    const multiple = multi && field.multiSelect;
    const indexed = multi && new Set(options.map((option) => option.value)).size < options.length;
    const values = indexed ? listSelectionIndices(field, pending).map(String) : value;
    const current = multiple ? values : multi ? values[0] ?? '' : values;
    const unknown = !indexed && !multiple && current && !options.some((option) => option.value === current);
    const change = ({ target }) => {
      if (indexed) {
        const selectedIndices = [...target.selectedOptions].filter(({ value }) => value !== '').map(({ value }) => Number(value));
        onValue(selectedIndices.map((index) => options[index].value), { selectedIndices });
      } else onValue(multi ? [...target.selectedOptions].map((option) => option.value).filter(Boolean) : target.value);
    };
    return <select {...shared} value={current} multiple={multiple} size={multi && widget ? Math.min(4, Math.max(2, options.length)) : undefined}
      onChange={change}>
      {!multiple && <option value="">{t('留空', 'Empty')}</option>}
      {unknown && <option value={current}>{current}</option>}
      {options.map((option, index) => {
        const key = indexed ? String(index) : option.value;
        return <option key={key} value={key}>{option.label ?? option.value}</option>;
      })}
    </select>;
  }
  // Keep the full draft until validation. HTML maxlength would silently turn
  // an overlong paste or composition into a different, apparently valid answer.
  const issue = draft && reviewFormText(value, field, true).issue;
  const text = { ...shared, value, onChange: (event) => onValue(event.target.value), spellCheck: !field.password, autoComplete: 'off',
    maxLength: keepOverflow ? undefined : formTextLimit(field), 'aria-invalid': issue ? true : undefined };
  const date = formDateRule(field);
  if (date) {
    return <input {...text} type="text" spellCheck={false} placeholder={exampleFormDate(date)}
      maxLength={keepOverflow ? undefined : Math.max(48, formTextLimit(field))} />;
  }
  if (kind === 'combobox') return <><input {...text} list={listId} type="text" />
    <datalist id={listId}>{options.map((option) => <option key={option.value} value={option.value} label={option.label} />)}</datalist></>;
  if (field.multiline) return <textarea {...text} rows={widget ? undefined : 4} />;
  const input = <input {...text} type={field.password ? 'password' : 'text'} />;
  if (!field.comb || field.password || !Number.isSafeInteger(field.maxLength) || field.maxLength < 1 || field.maxLength > 32) return input;
  const characters = issue ? [] : Array.from(value);
  return <span className="form-character-input">{input}
    {!issue && <span className="form-character-cells" aria-hidden="true" style={{ '--form-cell-count': field.maxLength }}>
      {Array.from({ length: field.maxLength }, (_, index) => <span key={index}>{characters[index]}</span>)}
    </span>}
  </span>;
}

export function PageFormFields({ fill, page, picture, pixelStyle, renderedWidth, disabled, pickDate, previewOnly = false }) {
  const { t } = useLanguage();
  const [input, focus] = useFocusRequest();
  const target = !previewOnly && fill.request?.key;
  useLayoutEffect(() => { if (target && !disabled) focus(); }, [target, focus, disabled]);
  const ratio = renderedWidth / picture.width;
  const editable = fill.order.filter((entry) => entry.page.objectNumber === page.ref.objectNumber);
  if (fill.results.size) {
    for (const widget of fill.widgets.get(String(page.ref.objectNumber)) ?? []) {
      const preview = fill.results.get(fieldKey(widget.fieldInfo));
      if (preview?.entry && visibleFormWidget(widget)) editable.push({ widget, preview, key: annotationKey(widget.ref) });
    }
  }
  const group = previewOnly ? { inert: true, 'aria-hidden': true, 'data-preview': true } :
    { role: 'group', 'aria-label': t('页面上的可填写字段', 'Fillable fields on the page') };
  return <div className="page-form-fields" {...group}>
    {editable.map((entry) => {
      const { widget, key, preview } = entry;
      const field = widget.fieldInfo;
      const changed = Boolean(preview) || fill.drafts.has(fieldKey(field));
      if (previewOnly && !changed) return null;
      const value = fill.value(field);
      const box = picture.transform.pageToPixels(widget.rect);
      const rotate = ((widget.rotation ?? 0) + page.rotation) % 360;
      const crosswise = rotate % 180 !== 0;
      const width = ratio * (crosswise ? box.height : box.width);
      const height = ratio * (crosswise ? box.width : box.height);
      const style = { ...pixelStyle(box), '--form-width': width + 'px', '--form-height': height + 'px',
        '--form-angle': rotate + 'deg', '--form-font': Math.max(12, Math.min(22, (widget.fontSize || 11) * ratio * picture.width /
          (page.rotation % 180 ? page.size.height : page.size.width))) + 'px',
        '--form-background': widget.interiorColor || '#ffffff',
        '--form-ink': preview?.entry.numberAppearance?.fontColor === '#ff0000' ? '#ba1f27' : widget.fontColor || '#26352e',
        '--form-text-align': widget.textAlign ?? 'left' };
      const name = entry.reset ? widget.caption || fieldLabel(field) : fieldLabel(field);
      const picker = !previewOnly && !preview && !entry.reset && formDatePicker(field);
      const pickerButton = picker && width >= 116 && height >= 24;
      const openPicker = () => pickDate(field, () => fill.visit(entry));
      const keyboard = (event) => {
        if (event.key === 'Tab' && fill.move(key, event.shiftKey ? -1 : 1)) event.preventDefault();
        if (picker && event.altKey && event.key === 'ArrowDown') { event.preventDefault(); openPicker(); }
        if (field.kind !== 'radio') return;
        const direction = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 :
          ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
        if (direction && fill.arrow(entry, direction)) event.preventDefault();
      };
      return <div className="page-form-field" key={key} data-kind={field.kind} data-draft={changed || undefined}
        data-calculated={Boolean(preview) || undefined} data-date-control={pickerButton ? value ? 'filled' : 'empty' : undefined} style={style}
        onPointerDown={(event) => event.stopPropagation()}>
        <div className="page-form-control">
          {preview ? <output className="page-form-calculation" aria-label={name} aria-live="off">{preview.entry.appearance}</output> :
            entry.reset ? <button type="button" className="page-form-reset-button" aria-label={name} title={name} disabled={disabled}
            ref={target === key ? input : undefined} onFocus={() => fill.focused(entry)} onKeyDown={keyboard}
            onClick={() => fill.resetForm(entry)} /> :
            <FieldControl keepOverflow field={field} value={value} draft={changed} pending={fill.drafts.get(fieldKey(field))}
            onValue={(next, chosen) => fill.change(field, next, chosen)} widget={widget}
            inputRef={target === key ? input : undefined} disabled={disabled} tabIndex={!previewOnly && fill.stopKeys.has(key) ? 0 : -1}
            data-form-control={previewOnly ? undefined : 'widget:' + key} title={name} aria-keyshortcuts={picker ? 'Alt+ArrowDown' : undefined} onFocus={() => fill.focused(entry)} onKeyDown={keyboard} />}
          {pickerButton && <IconButton className="page-form-date-button" icon={datePickerIcon(picker.rule)} label={datePickerLabel(picker.rule, t)}
            tabIndex={-1} disabled={disabled} onFocus={() => fill.focused(entry)} onKeyDown={keyboard} onClick={openPicker} />}
          {field.kind === 'combobox' && !field.edit && <ChevronDown className="page-form-arrow" size={11} aria-hidden="true" />}
        </div>
      </div>;
    })}
  </div>;
}

function FormDateButton({ field, busy, pickDate }) {
  const { t } = useLanguage();
  const [trigger, focus] = useFocusRequest();
  const picker = formDatePicker(field);
  if (!picker) return null;
  return <Button ref={trigger} className="form-date-button" icon={datePickerIcon(picker.rule)} disabled={busy} onClick={() => pickDate(field, focus)}>
    {datePickerLabel(picker.rule, t)}
  </Button>;
}

function FormField({ field, fill, busy, location, save, pickDate }) {
  const { t } = useLanguage();
  const key = fieldKey(field);
  const calculated = fill.calculations?.targets.has(key);
  const problem = fill.results.get(key);
  const pending = fill.drafts.get(key);
  const hint = fieldHint(field, t);
  const control = <FieldControl keepOverflow field={field} value={fill.value(field)} draft={Boolean(pending)} pending={pending} disabled={busy || calculated}
    data-form-control={'field:' + key} onValue={(value, selection) => fill.change(field, value, selection)} />;
  return <form className="pdf-form-field" onSubmit={(event) => { event.preventDefault(); save(field); }}>
    {location && <small className="form-field-location">{location}</small>}
    <label className="field">{fieldLabel(field)}{field.kind === 'checkbox' ?
      <span className="check-label">{control}</span> : control}</label>
    {hint && <small className="muted">{hint}</small>}
    {!calculated && <FormDateButton field={field} busy={busy} pickDate={pickDate} />}
    {problem?.issue && <small className="error-text">{formCalculationIssue(problem, t)}</small>}
    {calculated ? <small>{t('自动计算', 'Calculated field')}</small> :
      field.readOnly ? <small>{field.signatureLocked ? t('签名已锁定', 'Locked by a signature') : t('只读字段', 'Read-only field')}</small> :
      <button type="submit" className="button" disabled={busy || !pending}>{t('应用', 'Apply')}</button>}
  </form>;
}

function PageFieldNavigator({ fill, page, disabled, pickDate }) {
  const { t, formatNumber } = useLanguage();
  const [limit, setLimit] = useState(24);
  const fields = fill.stops.filter((entry) => entry.page.objectNumber === page.ref.objectNumber);
  const index = fill.stops.findIndex((entry) => entry.key === fill.active);
  const required = fill.required.length;
  const positions = fill.stops.length;
  const focusedField = fill.stops[index]?.widget.fieldInfo;
  const hint = focusedField && fieldHint(focusedField, t);
  return <>
    {required > 0 && <Button disabled={disabled} onClick={() => fill.visit(fill.required[0])}>
      {required === 1 ? t('还有 {count} 个必填字段', '{count} required field left', { count: formatNumber(required) }) :
        t('还有 {count} 个必填字段', '{count} required fields left', { count: formatNumber(required) })}</Button>}
    {positions > 0 && <div className="form-field-nav">
      <span aria-live="polite">{index >= 0 ? t('字段 {index} / {count}', 'Field {index} of {count}',
        { index: formatNumber(index + 1), count: formatNumber(positions) }) :
        t('{count} 个可填写位置', '{count} fillable positions', { count: formatNumber(positions) })}</span>
      <IconButton icon={ArrowUp} label={t('上一个表单字段', 'Previous form field')} disabled={disabled || index <= 0}
        onClick={() => fill.move(fill.active, -1)} />
      <IconButton icon={ArrowDown} label={t('下一个表单字段', 'Next form field')} disabled={disabled || index >= positions - 1}
        onClick={() => fill.move(fill.active, 1)} />
    </div>}
    {hint && <p className="muted" aria-live="polite">{hint}</p>}
    {focusedField && <FormDateButton field={focusedField} busy={disabled} pickDate={pickDate} />}
    {fields.length ? <div className="form-field-links">
      {fields.slice(0, limit).map((entry) => <button key={entry.key} type="button" disabled={disabled}
        aria-current={entry.key === fill.active || undefined} onClick={() => fill.visit(entry)}>
        <span>{fieldLabel(entry.widget.fieldInfo)}</span>
        {fill.drafts.has(fieldKey(entry.widget.fieldInfo)) && <Pencil size={13} aria-hidden="true" />}
      </button>)}
      {fields.length > limit && <Button disabled={disabled} onClick={() => setLimit(limit + 24)}>{t('显示更多字段', 'Show more fields')}</Button>}
    </div> :
      <p className="muted">{t('本页没有可直接填写的字段。', 'This page has no editable fields.')}</p>}
  </>;
}

export function formFieldLocations(fields, pages) {
  const numbers = new Map(pages.map((entry) => [pageKey(entry.ref), entry.index + 1]));
  return new Map(fields.map((field) => [fieldKey(field),
    [...new Set(field.widgets.map((widget) => numbers.get(pageKey(widget.page))).filter(Boolean))]]));
}

export function FormPanel({ fields, locations, pages, page, pending, error, busy, save, saveAll, writeOnPage, design, fill, pickDate,
  fixCopy, fixCopyTrigger, formData, dataTrigger, formReset, resetTrigger, printNoteId, screenOnlyCount }) {
  const { t, locale, formatNumber } = useLanguage();
  const [limit, setLimit] = useState(20);
  const [scope, setScope] = useState('all');
  const onPage = fill.surface === 'page';
  const forms = useMemo(() => fields.filter(supportedFormField).map((field) => ({
    field, locations: locations.get(fieldKey(field)) ?? [],
  })), [fields, locations]);
  const visible = scope === 'page' && pages.length > 1 ? forms.filter(({ locations }) => locations.includes(page.index + 1)) : forms;
  const draftCount = fill.drafts.size;
  const overLimit = draftCount && forms.find(({ field }) => {
    const draft = fill.drafts.get(fieldKey(field));
    return draft && (field.kind === 'text' || (field.kind === 'combobox' && field.edit)) &&
      reviewFormText(draft.display, field, true).issue === 'length';
  })?.field;
  function fieldLocation(fieldPages) {
    if (pages.length < 2 || !fieldPages.length) return null;
    if (fieldPages.length === 1) return t('第 {page} 页', 'Page {page}', { page: formatNumber(fieldPages[0]) });
    const labeled = new Intl.ListFormat(locale).format(fieldPages.map(formatNumber));
    return t('第 {pages} 页', 'Pages {pages}', { pages: labeled });
  }
  return <section className="pdf-tool-section form-fill-panel" aria-label={t('填写表单', 'Fill forms')}>
    {overLimit ? <p role="alert" className="error-text">
      {fieldLabel(overLimit)} · {t('字符上限', 'Character limit')} {formatNumber(formTextLimit(overLimit))}
    </p> : null}
    <div className="form-fill-heading"><h3>{t('填写表单', 'Fill forms')}</h3>
      {forms.length > 0 && <Button icon={onPage ? List : Eye} disabled={busy}
        onClick={() => fill.setSurface(onPage ? 'list' : 'page')}>
        {onPage ? t('字段列表', 'Field list') : t('在页面填写', 'Fill on page')}</Button>}
    </div>
    {screenOnlyCount > 0 && <p id={printNoteId} className="pdf-form-print-note" role="status">
      {screenOnlyCount === 1 ? t('有 1 个已填写字段设为仅屏幕显示。下载的 PDF 会保留该值。',
        'One filled field is set to appear on screen only. The downloaded PDF keeps its value.') :
        t('有 {count} 个已填写字段设为仅屏幕显示。下载的 PDF 会保留这些值。',
          '{count} filled fields are set to appear on screen only. The downloaded PDF keeps their values.',
          { count: formatNumber(screenOnlyCount) })}
    </p>}
    {pending && <Loader>{t('正在读取表单…', 'Reading form fields…')}</Loader>}
    {error && <p className="error-text" role="alert">{error}</p>}
    <OtherPdfCalculations present={fill.calculations?.unsupported} />
    {!pending && !error && !forms.length && <Empty icon={Pencil} title={t('没有可填写的字段', 'There are no fillable fields')}
      action={(writeOnPage || design) && <div className="pdf-tool-stack">
        {writeOnPage && <Button variant="primary" disabled={busy} onClick={writeOnPage}>{t('在页面上填写', 'Fill on the page')}</Button>}
        {design && <Button disabled={busy} onClick={design}>{t('制作表单', 'Design form')}</Button>}
      </div>} />}
    {forms.length > 0 && (onPage ? <PageFieldNavigator key={pageKey(page.ref)} fill={fill} page={page} disabled={busy} pickDate={pickDate} /> : <>
      {pages.length > 1 && <label className="field">{t('显示的字段', 'Show fields')}
        <select value={scope} onChange={(event) => { setScope(event.target.value); setLimit(20); }}>
          <option value="all">{t('整个文档', 'Entire document')}</option>
          <option value="page">{t('当前第 {page} 页', 'Current page ({page})', { page: formatNumber(page.index + 1) })}</option>
        </select></label>}
      {!visible.length && <p className="muted">{t('本页没有可填写字段。', 'This page has no fillable fields.')}</p>}
      {visible.slice(0, limit).map(({ field, locations }) => <FormField key={fieldKey(field)} field={field} fill={fill} busy={busy} save={save} pickDate={pickDate}
        location={fieldLocation(locations)} />)}
      {visible.length > limit && <Button disabled={busy} onClick={() => setLimit(limit + 20)}>{t('显示更多字段', 'Show more fields')}</Button>}
    </>)}
    {onPage && <FormCalculationReview rows={fill.preview.review} />}
    {draftCount > 0 && <div className="form-fill-apply">
      <p aria-live="polite">{draftCount === 1 ? t('{count} 个字段待应用', '{count} field edited', { count: formatNumber(draftCount) }) :
        t('{count} 个字段待应用', '{count} fields edited', { count: formatNumber(draftCount) })}</p>
      <Button icon={Check} variant="primary" disabled={busy} onClick={saveAll}>{t('应用全部字段', 'Apply all fields')}</Button>
    </div>}
    {forms.length > 0 && formReset && <Button icon={RotateCcw} disabled={busy} ref={resetTrigger} onClick={formReset}>
      {t('恢复默认值', 'Restore defaults')}</Button>}
    {forms.length > 0 && formData && <Button icon={FileJson} disabled={busy} ref={dataTrigger} onClick={formData}>{t('表单数据', 'Form data')}</Button>}
    {fields.length > 0 && fixCopy && <Button icon={FileCheck2} disabled={busy} ref={fixCopyTrigger} onClick={fixCopy}>
      {t('固定表单副本', 'Fixed form copy')}</Button>}
  </section>;
}
