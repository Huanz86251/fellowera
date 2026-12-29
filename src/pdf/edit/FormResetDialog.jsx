import { useDeferredValue, useMemo, useState } from 'react';
import { RotateCcw, Search } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, Loader, number, Pagination, Segmented } from '../../shared/ui.jsx';
import { FormCalculationReview, OtherPdfCalculations } from './FormCalculationReview.jsx';
import { calculateFormValues } from './form-calculations.js';
import { fieldLabel, fieldOptions, formValueDraft, listValueIndices } from './form-values.js';
import './form-reset.css';

const pageSize = 12;

function Answer({ field, answer, placements, indices }) {
  const { t, locale, formatNumber } = useLanguage();
  if (answer === null) return <span className="muted">{t('默认值无效', 'Unavailable default')}</span>;
  if (typeof answer === 'boolean') return answer ? t('已勾选', 'Checked') : t('未勾选', 'Unchecked');
  if (Array.isArray(answer) ? !answer.length : !answer) return <span className="muted">{t('空白', 'Empty')}</span>;
  if (field.kind === 'text' && field.password) return <span aria-label={t('密码已隐藏', 'Hidden password')}>••••••</span>;
  const values = Array.isArray(answer) ? answer : [answer];
  const options = field.kind === 'combobox' || field.kind === 'listbox' ? fieldOptions(field) : [];
  if (field.kind === 'listbox') {
    const rows = indices ?? listValueIndices(options, values);
    if (rows.length === values.length) return rows.map((index) => options[index].label).join(' · ');
  }
  const label = values.map((value) => options.find((option) => option.value === value)?.label ?? value).join(' · ');
  return placements?.length ? label + ' · ' + new Intl.ListFormat(locale).format(placements.map(formatNumber)) : label;
}

export function FormResetDialog({ rows, calculations, locations, page, pages, button, pending, issue, busy, apply, dismiss }) {
  const { t } = useLanguage();
  const [scope, setScope] = useState('document');
  const [skipped, setSkipped] = useState(() => new Set());
  const [query, setQuery] = useState('');
  const search = useDeferredValue(query.trim().toLocaleLowerCase());
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  const scoped = useMemo(() => scope === 'page' ? rows.filter(({ key }) => locations.get(key)?.includes(page)) : rows,
    [scope, rows, locations, page]);
  const filtered = useMemo(() => search ? scoped.filter(({ field }) =>
    (fieldLabel(field) + '\n' + field.name).toLocaleLowerCase().includes(search)) : scoped, [scoped, search]);
  const chosen = pending || issue ? [] : scoped.filter((row) => !row.issue && !skipped.has(row.key));
  const result = calculateFormValues(calculations, chosen.filter(({ writes }) => writes).map(({ field, after }) => formValueDraft(field, after)));
  const available = filtered.filter((row) => !row.issue);
  const first = Math.min(offset, Math.max(0, Math.ceil(filtered.length / pageSize) - 1) * pageSize);
  const allMatching = available.length > 0 && available.every(({ key }) => !skipped.has(key));
  const select = (keys, checked) => setSkipped((current) => {
    const next = new Set(current);
    for (const key of keys) {
      if (checked) next.delete(key);
      else next.add(key);
    }
    return next;
  });
  const messages = {
    signature: t('已被签名锁定', 'Locked by a signature'),
    readonly: t('只读字段', 'Read-only field'),
    default: t('默认值无法应用', 'The default cannot be applied'),
  };
  const limitScope = button ? t('此按钮指定的字段', 'Fields specified by this button') :
    t('选择要恢复的答案。没有默认值的字段会清空。', 'Choose the answers to restore. A field without a default will become empty.');
  return <Dialog title={t('恢复表单默认值', 'Restore form defaults')} wide className="form-reset-dialog"
    description={button ? `${button} · ${limitScope}` : limitScope} dismiss={busy ? undefined : dismiss}>
    {pending && <Loader>{t('正在读取表单字段…', 'Reading form fields…')}</Loader>}
    {(error || issue) && <p className="error-text" role="alert">{error || issue}</p>}
    {!pending && !issue && <>
      {pages > 1 && !button && <Segmented label={t('重置范围', 'Reset scope')} value={scope} onChange={(value) => { setScope(value); setOffset(0); }} items={[
        { id: 'document', label: t('整个文档', 'Entire document'), disabled: busy },
        { id: 'page', label: t('当前第 {page} 页', 'Current page ({page})', { page }), disabled: busy },
      ]} />}
      <div className="form-reset-filter">
        <label className="form-reset-search"><Search size={16} aria-hidden="true" />
          <input aria-label={t('查找字段', 'Find a field')} type="search" value={query} disabled={busy}
            placeholder={t('查找字段', 'Find a field')} onChange={(event) => { setQuery(event.target.value); setOffset(0); }} /></label>
        <Button disabled={busy || !available.length} onClick={() => select(available.map(({ key }) => key), !allMatching)}>
          {search ? (allMatching ? t('取消勾选匹配项', 'Deselect matching fields') : t('勾选匹配项', 'Select matching fields')) :
            (allMatching ? t('取消全选', 'Deselect all') : t('全选', 'Select all'))}</Button>
      </div>
      {!filtered.length && <p className="muted">{search ? t('没有匹配的字段。', 'No matching fields.') :
        t('此范围内的答案已是默认值。', 'The answers in this scope are already at their defaults.')}</p>}
      <ul className="form-reset-rows">
        {filtered.slice(first, first + pageSize).map(({ key, field, before, after, beforeIndices, beforePlacements, afterPlacements, draft, issue: blocked }) => <li key={key}>
          <label className="form-reset-field">
            <input type="checkbox" checked={!blocked && !skipped.has(key)} disabled={busy || Boolean(blocked)}
              aria-label={t('恢复 {value}', 'Restore {value}', { value: fieldLabel(field) })} onChange={(event) => select([key], event.target.checked)} />
            <span><strong>{fieldLabel(field)}</strong> <small className="muted">{locations.get(key)?.length ?
              t('第 {pages} 页', 'Pages {pages}', { pages: locations.get(key).join(', ') }, 'Page {pages}', locations.get(key).length) : t('无页面控件', 'No page widget')}</small></span>
          </label>
          {blocked ? <small className="muted form-reset-reason">{messages[blocked]}</small> : <dl className="form-reset-answer">
            <div><dt>{draft ? t('当前草稿', 'Current draft') : t('当前', 'Current')}</dt><dd><Answer field={field} answer={before} indices={beforeIndices} placements={beforePlacements} /></dd></div>
            <div><dt>{t('重置后', 'After reset')}</dt><dd><Answer field={field} answer={after} placements={afterPlacements} /></dd></div>
          </dl>}
        </li>)}
      </ul>
      {filtered.length > pageSize && <Pagination offset={first} total={filtered.length} size={pageSize} onChange={setOffset}
        countLabel={t('个字段', 'fields')} />}
      <OtherPdfCalculations present={chosen.length && calculations?.unsupported} />
      <FormCalculationReview rows={result.review} />
    </>}
    <footer className="form-reset-actions">
      <small className="muted" aria-live="polite">{t('已选 {count} 个字段', '{count} fields selected', { count: chosen.length }, '{count} field selected')}</small>
      <Button disabled={busy} onClick={dismiss}>{t('取消', 'Cancel')}</Button>
      <Button icon={RotateCcw} variant="primary" disabled={busy || pending || Boolean(issue) || !chosen.length || result.review.some(({ issue }) => issue)}
        onClick={() => { setError(''); apply(chosen, setError); }}>{t('应用重置', 'Apply reset')}</Button>
    </footer>
  </Dialog>;
}
