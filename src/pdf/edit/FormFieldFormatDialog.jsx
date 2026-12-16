import { useEffect, useId, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, useFocusRequest } from '../../shared/ui.jsx';
import { exampleFormDate, formDateIssues, formDatePatterns, formDateRule } from '../form-date.js';
import { FormDatePatternControl, formDateTypes } from './FormDateControls.jsx';
import { planFormDateFormat } from './form-date-design.js';
import { formNumberDraft, planFormNumberFormat } from './form-number-design.js';
import { editFormNumber, formNumberAppearance, formNumberRange } from './form-number.js';
import { formTextInputLimit, reviewFormText } from './form-text.js';
import { canDesignFieldFormat, fieldKey, fieldLabel, fieldValue } from './form-values.js';
import './form-text.css';

const categories = {
  plain: ['纯文本', 'Plain text'], number: ['数字', 'Number'], currency: ['货币', 'Currency'], percent: ['百分比', 'Percentage'],
  ...formDateTypes,
};
const separateExamples = ['1,234.56', '1234.56', '1.234,56', '1234,56', "1'234.56"];
const negativeLabels = [['减号', 'Minus sign'], ['红色', 'Red'], ['括号', 'Parentheses'], ['红色括号', 'Red parentheses']];
const issues = {
  custom: ['此字段已有自定义格式或输入规则。请选择其他字段。', 'This field has a custom format or input rule. Choose another field.'],
  places: ['请输入 0 到 100 之间的整数。', 'Use a whole number from 0 to 100 for the decimal places.'],
  symbol: ['请输入货币符号或简称，例如 ¥ 或 CHF。', 'Enter a currency symbol or abbreviation such as ¥ or CHF.'],
  saved: ['已保存的答案需要能按数字读取。请先在填写面板中调整。', 'The saved answer needs a numeric value. Edit it in Fill form first.'],
  default: ['重置默认值需要能按数字读取。请先在文字字段设置中调整。', 'The reset default needs a numeric value. Edit it in Text field settings first.'],
  draft: ['未提交的答案与这个格式不兼容。请先在填写面板中调整。', 'The unsubmitted answer cannot be shown in this format. Edit it in Fill form first.'],
  settings: ['请选择有效的数字格式。', 'Choose a valid number format.'],
  min: ['最低值需要是数字。', 'Enter a number for the minimum.'],
  max: ['最高值需要是数字。', 'Enter a number for the maximum.'],
  'min-precision': ['最低值超出标准 PDF 数字规则的精度。可试着缩短小数。', 'The minimum exceeds standard PDF number precision. Try fewer digits.'],
  'max-precision': ['最高值超出标准 PDF 数字规则的精度。可试着缩短小数。', 'The maximum exceeds standard PDF number precision. Try fewer digits.'],
  'range-order': ['最低值应小于或等于最高值。', 'The minimum must be less than or equal to the maximum.'],
  'range-length': ['这个 PDF 范围规则过长。请缩短边界数值。', 'The PDF range rule is too long. Use shorter bounds.'],
  'temporal-custom': ['此字段已有其他格式或自定义输入规则。请先在当前设置中清除格式，或选择其他字段。',
    'This field has another format or a custom input rule. Clear the format in its current settings or choose another field.'],
  'temporal-conflict': ['此字段已有数字范围或计算规则。日期和时间格式会与现有规则冲突。',
    'This field has a numeric range or calculation rule that conflicts with a date or time format.'],
  'temporal-settings': ['请选择有效的日期或时间格式。', 'Choose a valid date or time format.'],
  'temporal-length': ['字符上限无法容纳此格式。请在文字字段设置中提高上限。',
    'This format can exceed the character limit. Raise the limit in Text field settings.'],
  'temporal-saved': ['无法在保留原信息的情况下转换已保存的答案。请先在填写表单中调整答案。',
    'The saved answer cannot be converted without losing information. Adjust it in Fill form first.'],
  'temporal-default': ['无法在保留原信息的情况下转换重置默认值。请先在文字字段设置中调整。',
    'The reset default cannot be converted without losing information. Adjust it in Text field settings first.'],
  'temporal-draft': ['未提交的答案无法转换。请先返回填写表单修正。',
    'The unsubmitted answer cannot be converted. Correct it in Fill form first.'],
};

function NumberRangeSettings({ draft, plan, busy, edit }) {
  const { t } = useLanguage();
  const hint = useId();
  return <details className="form-number-bounds">
    <summary>{t('填写范围', 'Input range')}</summary>
    {plan.customRange ? <p className="muted">{t('这个字段使用自定义验证规则。', 'This field uses a custom validation rule.')}</p> : <>
      <div className="form-number-settings">
        <label className="field">{t('最低值', 'Minimum')}
          <input value={draft.min} disabled={busy} inputMode="decimal" maxLength={512} aria-describedby={hint}
            aria-invalid={plan.issue?.startsWith('min') || plan.issue === 'range-order' || undefined}
            placeholder={t('不限', 'No limit')} onChange={(event) => edit({ min: event.target.value })} />
        </label>
        <label className="field">{t('最高值', 'Maximum')}
          <input value={draft.max} disabled={busy} inputMode="decimal" maxLength={512} aria-describedby={hint}
            aria-invalid={plan.issue?.startsWith('max') || plan.issue === 'range-order' || undefined}
            placeholder={t('不限', 'No limit')} onChange={(event) => edit({ max: event.target.value })} />
        </label>
      </div>
      <p id={hint} className="muted">{t('包含边界。留空表示不限。数字不加千位分隔符，25% 等同于 0.25。',
        'Endpoints are inclusive. Leave either blank for no limit. Use ungrouped numbers. 25% means 0.25.')}</p>
    </>}
  </details>;
}

function FormatPreview({ plan, field, pending, sample, setSample, busy }) {
  const { t } = useLanguage();
  const empty = t('留空', 'Empty');
  const saved = plan.value ?? fieldValue(field);
  const savedInk = formNumberAppearance(plan.rule, saved);
  const answer = reviewFormText(sample, plan.field, true);
  const tryInk = formNumberAppearance(plan.rule, answer.value);
  const samplePlaceholder = plan.date ? exampleFormDate(plan.date) :
    plan.rule ? editFormNumber(plan.rule, plan.rule.format?.percent ? '0.125' : '1234.56') : '1234.56';
  const range = plan.rule && formNumberRange(plan.rule, t);
  const subjects = {
    saved: t('已保存的答案', 'Saved answer'),
    default: t('重置默认值', 'Reset default'),
    draft: t('未提交的答案', 'Unsubmitted answer'),
  };
  return <section className="form-text-trial form-number-review" aria-label={t('页面显示预览', 'Page appearance preview')}>
    <div>
      <h3>{t('页面显示预览', 'Page preview')}</h3>
      <output className={savedInk?.fontColor === '#ff0000' ? 'negative-number' : undefined}
        aria-label={t('保存值的显示效果', 'Saved answer appearance')} aria-live="polite">
        <bdi>{(savedInk?.text ?? saved) || empty}</bdi>
      </output>
    </div>
    <dl className="form-text-current">
      <div><dt>{plan.valueChanged ? t('应用后保存的值', 'Value after saving') : t('PDF 中保存的值', 'Stored answer')}</dt>
        <dd><bdi>{saved || empty}</bdi></dd></div>
      {pending && <div><dt>{t('仍未提交的答案', 'Answer kept as a draft')}</dt>
        <dd><bdi>{(plan.nextDraft?.display ?? pending.display) || empty}</bdi></dd></div>}
    </dl>
    {Boolean(plan.attention?.length) && <ul className="form-number-attention" aria-live="polite">
      {plan.attention.map(({ name, issue }) => <li key={name}>
        <strong>{subjects[name]}</strong> {issue === 'range' ? t('超出新范围。', 'is outside the new range.') :
          t('需要按数字填写。', 'requires a number.')}
      </li>)}
    </ul>}
    <label className="field">{t('试填一个值', 'Try a value')}
      <input inputMode={plan.rule ? 'decimal' : undefined} autoComplete="off" spellCheck={false} value={sample} disabled={busy}
        maxLength={formTextInputLimit} placeholder={samplePlaceholder} aria-invalid={sample && Boolean(answer.issue) || undefined}
        onChange={(event) => setSample(event.target.value)} />
    </label>
    {sample && <output aria-label={t('试填显示效果', 'Sample appearance')}
      className={answer.issue ? 'invalid-number-sample' : tryInk?.fontColor === '#ff0000' ? 'negative-number' : undefined} aria-live="polite">
      <bdi>{answer.issue === 'range' ? t('超出填写范围', 'Outside allowed range') :
        formDateIssues[answer.issue] ? t(...formDateIssues[answer.issue]) :
          answer.issue ? t('请输入有效值。', 'Enter a valid value.') : tryInk?.text ?? answer.value}</bdi>
    </output>}
    {range && <small className="muted">{t('允许填写的数值', 'Allowed values')} · {range}</small>}
  </section>;
}

export function FormFieldFormatDialog({ snapshot, selected, drafts, busy, error, dismiss, apply }) {
  const { t } = useLanguage();
  const fields = useMemo(() => snapshot.fields.filter(canDesignFieldFormat), [snapshot]);
  const [key, setKey] = useState(() => fields.some((field) => fieldKey(field) === selected) ? selected : fieldKey(fields[0]));
  const [query, setQuery] = useState('');
  const [edits, setEdits] = useState(() => new Map());
  const [samples, setSamples] = useState(() => new Map());
  const [fieldInput, focusField] = useFocusRequest();
  useEffect(focusField, [focusField]);
  const field = fields.find((candidate) => fieldKey(candidate) === key);
  const originalDate = formDateRule(field);
  const draft = edits.get(key) ?? {
    ...formNumberDraft(field),
    ...(originalDate && { category: originalDate.kind, pattern: originalDate.pattern }),
  };
  const pending = drafts.get(key);
  const patterns = formDatePatterns[draft.category];
  const temporal = Boolean(originalDate || patterns);
  const plan = temporal ? planFormDateFormat(field, draft, pending) : planFormNumberFormat(field, draft, pending);
  const issue = issues[plan.issue];
  const term = query.trim().toLocaleLowerCase();
  const options = fields.filter((candidate) => fieldKey(candidate) === key ||
    [fieldLabel(candidate), candidate.name].some((name) => name.toLocaleLowerCase().includes(term)));
  const number = !temporal && draft.category !== 'plain';
  const currency = draft.category === 'currency';
  function edit(patch) { setEdits((previous) => new Map(previous).set(key, { ...draft, ...patch })); }
  return <Dialog title={t('字段格式', 'Field formats')} className="form-number-dialog" wide
    dismiss={() => { if (!busy) dismiss(); }}>
    <div className="form-text-heading">
      {fields.length > 12 && <label className="searchbox"><Search size={16} aria-hidden="true" />
        <input aria-label={t('搜索表单字段', 'Find a form field')} placeholder={t('搜索表单字段…', 'Find a form field…')}
          disabled={busy} value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>}
      <label className="field">{t('要设置的字段', 'Field to format')}
        <select ref={fieldInput} value={key} disabled={busy} onChange={(event) => setKey(event.target.value)}>
          {options.map((candidate) => <option value={fieldKey(candidate)} key={fieldKey(candidate)}>
            {fieldLabel(candidate)}{fieldLabel(candidate) !== candidate.name ? ' · ' + candidate.name : ''}
          </option>)}
        </select>
      </label>
      {term && options.length === 1 && ![fieldLabel(field), field.name].some((name) => name.toLocaleLowerCase().includes(term)) &&
        <small className="muted">{t('找不到匹配的字段。', 'No fields match this search.')}</small>}
    </div>
    {plan.issue !== 'custom' && <div className="form-text-layout">
      <div className="form-text-options">
        <label className="field">{t('显示格式', 'Display format')}
          <select value={draft.category} disabled={busy} onChange={(event) => {
            const category = event.target.value;
            if (category === 'currency' && !draft.symbol) edit({ category, symbol: t('¥', '$'), separated: false });
            else edit({ category, pattern: originalDate?.kind === category ? originalDate.pattern : formDatePatterns[category]?.[0] });
          }}>
            {Object.entries(categories).map(([value, label]) => <option key={value} value={value}
              disabled={Boolean(originalDate && value !== 'plain' && !formDatePatterns[value])}>{t(...label)}</option>)}
          </select>
        </label>
        {patterns && <FormDatePatternControl kind={draft.category} value={draft.pattern} disabled={busy}
          onChange={(pattern) => edit({ pattern })} />}
        {number && <>
          <div className="form-number-settings">
            <label className="field">{t('小数位数', 'Decimal places')}
              <input value={draft.places} disabled={busy} inputMode="numeric" maxLength={3} aria-invalid={plan.issue === 'places' || undefined}
                onChange={(event) => edit({ places: event.target.value.normalize('NFKC') })} />
            </label>
            <label className="field">{t('分隔符示例', 'Separators')}
              <select value={draft.separator} disabled={busy} onChange={(event) => edit({ separator: Number(event.target.value) })}>
                {separateExamples.map((example, index) => <option key={example} value={index}>{example}</option>)}
              </select>
            </label>
          </div>
          {currency && <>
            <div className="form-number-settings">
              <label className="field">{t('货币符号', 'Currency symbol')}
                <input value={draft.symbol} disabled={busy} maxLength={32} spellCheck={false} placeholder="CHF"
                  aria-invalid={plan.issue === 'symbol' || undefined} onChange={(event) => edit({ symbol: event.target.value })} />
              </label>
              <label className="field">{t('符号位置', 'Symbol position')}
                <select value={draft.prepend ? 'prefix' : 'suffix'} disabled={busy} onChange={(event) => edit({ prepend: event.target.value === 'prefix' })}>
                  <option value="prefix">{t('数值之前', 'Before value')}</option>
                  <option value="suffix">{t('数值之后', 'After value')}</option>
                </select>
              </label>
            </div>
            <label className="check-label">
              <input type="checkbox" checked={draft.separated} disabled={busy} onChange={(event) => edit({ separated: event.target.checked })} />
              {t('符号与数值之间加空格', 'Space between symbol and value')}
            </label>
          </>}
          {draft.category !== 'percent' && <label className="field">{t('负数样式', 'Negative numbers')}
            <select value={draft.negative} disabled={busy} onChange={(event) => edit({ negative: Number(event.target.value) })}>
              {negativeLabels.map((label, index) => <option key={index} value={index}>{t(...label)}</option>)}
            </select>
          </label>}
        </>}
        {!temporal && <NumberRangeSettings key={key} draft={draft} plan={plan} busy={busy} edit={edit} />}
      </div>
      {plan.field && <FormatPreview plan={plan} field={field} pending={pending} sample={samples.get(key) ?? ''}
        setSample={(value) => setSamples((previous) => new Map(previous).set(key, value))} busy={busy} />}
    </div>}
    {issue && <p className="error-text" role="status">{t(...issue)}</p>}
    {error && <p className="error-text" role="alert">{error}</p>}
    <div className="dialog-actions">
      <Button onClick={dismiss} disabled={busy}>{t('取消', 'Cancel')}</Button>
      <Button variant="primary" disabled={busy || !plan.patch || Boolean(plan.issue)} onClick={() => apply(plan)}>
        {busy ? t('正在保存…', 'Saving…') : temporal ? t('应用字段格式', 'Apply field format') : t('应用数字设置', 'Apply number settings')}
      </Button>
    </div>
  </Dialog>;
}
