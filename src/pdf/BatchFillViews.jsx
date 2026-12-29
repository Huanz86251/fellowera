import { previewPrefix } from '../shared/text-segments.js';
import { useState } from 'react';
import { Search } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Pagination } from '../shared/ui.jsx';
import { FormCalculationReview, OtherPdfCalculations } from './edit/FormCalculationReview.jsx';
import { formCalculationRule } from './edit/form-calculations.js';
import { formNumberRange, formNumberRule } from './edit/form-number.js';
import { fieldKey, fieldLabel, listSelectionIndices } from './edit/form-values.js';
import { formDateIssues, formDateLabel, formDateRule } from './form-date.js';

const windowSize = 8;
const concerns = { retain: ['保留模板值', 'Keep template value'], change: ['可回填', 'Ready'], blank: ['清空字段', 'Clear field'],
  same: ['值相同', 'Already matches'], cell: ['单元格出错或公式无缓存值', 'Cell error or uncached formula'],
  choice: ['PDF 中没有对应选项', 'Choice unavailable'], length: ['值超出字段长度', 'Exceeds field length'],
  number: ['数字格式无效', 'Invalid number'], range: ['超出允许范围', 'Outside allowed range'],
  ...formDateIssues,
  lines: ['字段只支持单行', 'Single-line field'], type: ['值的类型不匹配', 'Value type mismatch'] };
const display = (value) => Array.isArray(value) ? value.join(' · ') : value;
const shownOffset = (offset, size) => Math.min(offset, Math.max(0, Math.floor((size - 1) / windowSize) * windowSize));

export function ColumnChoices({ columns, none }) {
  return <><option value="">{none}</option>{columns.map(({ index, address, label }) =>
    <option key={index} value={index}>{label ? `${label} (${address})` : address}</option>)}</>;
}

export function BatchFillMapping({ fields, columns, mapping, setMapping, auto, filename, setFilename, clearEmpty, setClearEmpty, busy }) {
  const { t } = useLanguage();
  const [filter, setFilter] = useState('');
  const [offset, setOffset] = useState(0);
  const query = filter.trim().toLowerCase();
  const matches = fields.filter(({ name, label }) => name.toLowerCase().includes(query) || label.toLowerCase().includes(query));
  const shown = shownOffset(offset, matches.length);
  return <section className="batch-fill-map" aria-label={t('字段匹配', 'Field mapping')}>
    <h3>{t('匹配 PDF 字段与表格列', 'Match PDF fields to worksheet columns')}</h3>
    <div className="batch-fill-controls">
      <label className="searchbox"><Search size={17} aria-hidden="true" /><input value={filter} aria-label={t('查找 PDF 字段', 'Find PDF fields')}
        placeholder={t('查找字段…', 'Find a field…')} onChange={(event) => { setFilter(event.target.value); setOffset(0); }} /></label>
      <Button disabled={busy} onClick={auto}>{t('自动匹配', 'Match automatically')}</Button>
    </div>
    <div className="batch-fill-field-list">{matches.slice(shown, shown + windowSize).map(({ field, name, label, allowed }) =>
      <label key={field.ref.objectNumber} className="batch-fill-field"><span>{label}{label !== name && <small>{name}</small>}</span>
        {allowed ? <select aria-label={t('匹配字段 {field}', 'Match field {field}', { field: name })} disabled={busy} value={mapping.get(name) ?? ''}
          onChange={(event) => setMapping(name, event.target.value)}><ColumnChoices columns={columns} none={t('保留模板值', 'Keep template value')} /></select> :
          <span className="muted">{formCalculationRule(field) ? t('自动计算', 'Calculated field') :
            field.readOnly ? t('只读字段', 'Read-only field') : field.password ? t('密码字段', 'Password field') : t('不可回填', 'Unavailable')}</span>}
      </label>)}</div>
    {!matches.length && <p className="muted">{t('没有匹配的字段。', 'No matching fields.')}</p>}
    {matches.length > windowSize && <Pagination offset={shown} total={matches.length} size={windowSize} onChange={setOffset}
      countLabel={t('个字段', 'fields')} />}
    <div className="batch-fill-controls batch-fill-options">
      <label className="field">{t('文件名取自', 'Name copies from')}
        <select aria-label={t('文件名取自', 'Name copies from')} value={filename} disabled={busy} onChange={(event) => setFilename(event.target.value)}>
          <ColumnChoices columns={columns} none={t('模板名称和行号', 'Template name and row number')} />
        </select></label>
      <label className="batch-fill-check"><input type="checkbox" checked={clearEmpty} disabled={busy} onChange={(event) => setClearEmpty(event.target.checked)} />
        <span>{t('用空白单元格清空已匹配字段', 'Clear mapped fields with empty cells')}</span></label>
    </div>
  </section>;
}

function listRowText(field, draft, values) {
  const indices = listSelectionIndices(field, draft);
  if (indices.length !== values.length || indices.some((row, i) => field.options[row].value !== values[i])) return display(values);
  return display(indices.map((row) => {
    const { label, value } = field.options[row];
    return label && value && label !== value ? `${label} (${value})` : label || value;
  }));
}

export function BatchFillRows({ rows, defaults, excluded, toggle, inspected, pick, outcomes, disabled, otherCalculations }) {
  const { t, formatNumber } = useLanguage();
  const [offset, setOffset] = useState(0);
  const [fieldOffset, setFieldOffset] = useState(0);
  const shown = shownOffset(offset, rows.length);
  const review = inspected?.review ?? [];
  const reviewFrom = shownOffset(fieldOffset, review.length);
  return <section className="batch-fill-rows" aria-label={t('核对待生成副本', 'Review copies')}>
    <ol className="batch-fill-row-list" aria-label={t('表格行', 'Worksheet rows')}>
      {rows.slice(shown, shown + windowSize).map((row) => <li key={row.row}>
        <input type="checkbox" disabled={disabled || Boolean(row.issues)} checked={!row.issues && !excluded.has(row.row)}
          aria-label={t('纳入第 {row} 行', 'Include row {row}', { row: formatNumber(row.row) })} onChange={(event) => toggle(row.row, event.target.checked)} />
        <button className="batch-fill-row-button" type="button" disabled={disabled} aria-pressed={inspected?.row === row.row}
          onClick={() => { pick(row.row); setFieldOffset(0); }}>
          <span>{t('第 {row} 行', 'Row {row}', { row: formatNumber(row.row) })}</span><strong dir="auto">{row.name}</strong>
          <span className={row.issues || outcomes.get(row.row) === false ? 'batch-fill-problem' : 'muted'}>
            {outcomes.has(row.row) ? outcomes.get(row.row) ? t('已生成', 'Generated') : t('生成失败', 'Could not generate') : row.issues ?
              t('{count} 项需核对', '{count} to review', { count: formatNumber(row.issues) }) : t('可生成', 'Ready')}</span>
        </button>
      </li>)}
    </ol>
    {rows.length > windowSize && <Pagination offset={shown} total={rows.length} size={windowSize} onChange={setOffset}
      countLabel={t('行', 'rows')} />}
    {inspected && <div className="batch-fill-row-detail">
      <h3>{t('第 {row} 行的字段', 'Fields for row {row}', { row: formatNumber(inspected.row) })}</h3>
      <dl>{review.slice(reviewFrom, reviewFrom + windowSize).map(({ field, before, incoming, worksheet, status, display: value, entry }) => {
        let old = display(before);
        let proposed = entry?.numberAppearance?.fallbackText ??
          display(status === 'change' || status === 'blank' ? value : status === 'retain' ? before : incoming);
        if (field.kind === 'listbox' && new Set(field.options.map((option) => option.value)).size < field.options.length) {
          old = listRowText(field, defaults.get(fieldKey(field)), before);
          if (entry) proposed = listRowText(field, entry, value);
          else if (status === 'retain' || status === 'same') proposed = old;
        }
        const range = status === 'range' && formNumberRange(formNumberRule(field), t);
        const date = formDateIssues[status] && formDateLabel(formDateRule(field));
        const render = (entry) => typeof entry === 'boolean' ? entry ? t('已勾选', 'Checked') : t('未勾选', 'Unchecked') :
          entry || t('空白', 'Empty');
        return <div key={field.name}><dt>{fieldLabel(field)}</dt><dd className={worksheet ? 'with-worksheet-value' : undefined}>
          <div><small>{t('模板值', 'Template value')}</small><ReviewedValue value={render(old)} /></div>
          {worksheet && <div><small>{t('工作表值', 'Worksheet value')}</small><ReviewedValue value={worksheet} /></div>}
          <div><small>{t('输出值', 'Output value')}</small><ReviewedValue value={render(proposed)} /></div>
          <small>{t(...(concerns[status] ?? concerns.type))}{(range || date) && ' · ' + (range || date)}</small></dd></div>;
      })}</dl>
      {review.length > windowSize && <Pagination offset={reviewFrom} total={review.length} size={windowSize} onChange={setFieldOffset}
        countLabel={t('个已匹配字段', 'mapped fields')} />}
      <FormCalculationReview rows={inspected.calculated} />
    </div>}
    <OtherPdfCalculations present={otherCalculations} />
  </section>;
}

function ReviewedValue({ value }) {
  return value.length > 120 ? <details><summary>{previewPrefix(value, 120)}…</summary><bdi>{value}</bdi></details> : <bdi>{value}</bdi>;
}
