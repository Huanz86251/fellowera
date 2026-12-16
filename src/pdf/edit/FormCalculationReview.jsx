import { useState } from 'react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button } from '../../shared/ui.jsx';
import { formCalculationIssue } from './form-calculations.js';
import { fieldLabel } from './form-values.js';
import './form-calculation.css';

export function OtherPdfCalculations({ present }) {
  const { t } = useLanguage();
  return Boolean(present) && <p className="muted form-calc-note">{t(
    '部分字段使用自定义计算。请核对这些字段保存的结果。',
    'Some fields use custom calculations. Check their saved results.')}</p>;
}

export function FormCalculationReview({ rows }) {
  const { t } = useLanguage();
  const [limit, setLimit] = useState(6);
  if (!rows.length) return null;
  const title = t('计算结果', 'Calculated results');
  return <section className="form-calc-review" aria-label={title}>
    <strong>{title}</strong>
    <dl>{rows.slice(0, limit).map((row) => <div key={row.key}>
      <dt>{fieldLabel(row.field)}</dt>
      <dd>{row.issue ? <span className="error-text">{formCalculationIssue(row, t)}</span> :
        <bdi>{row.entry.appearance || row.display}</bdi>}</dd>
    </div>)}</dl>
    {rows.length > limit && <Button onClick={() => setLimit(limit + 12)}>{t('显示更多结果', 'Show more results')}</Button>}
  </section>;
}
