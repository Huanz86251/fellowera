import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Check, Search } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, IconButton, useFocusRequest } from '../../shared/ui.jsx';
import { calculateFormDrafts, formCalculationError, formCalculationRule } from './form-calculations.js';
import { canDesignFormCalculation, canMoveFormCalculation, formCalculationChoices, formCalculationDraft, formCalculationOperations,
  moveFormCalculation, planFormCalculation } from './form-calculation-design.js';
import { FieldControl } from './FormFill.jsx';
import { FormCalculationReview } from './FormCalculationReview.jsx';
import { fieldKey, fieldLabel, fieldValue, formValueDraft } from './form-values.js';
import './form-calculation-design.css';

const operationNames = {
  '': ['手动填写', 'Manual entry'], SUM: ['求和', 'Sum'], PRD: ['相乘', 'Product'],
  AVG: ['平均值', 'Average'], MIN: ['最小值', 'Minimum'], MAX: ['最大值', 'Maximum'],
};
const issues = {
  sources: ['请选择参与计算的字段。', 'Select the fields to calculate from.'],
  reference: ['有字段无法在这份 PDF 中找到。', 'A selected field could not be found in this PDF.'],
  cycle: ['字段之间形成了循环引用。请改选参与计算的字段。', 'The selected fields create a circular dependency. Choose different inputs.'],
  custom: ['此字段使用自定义计算。你可以选择其他结果字段。', 'This field has a custom calculation. You can select a different result field.'],
  order: ['这份表单的计算顺序包含无法识别的字段。', 'The calculation order contains a field the editor cannot identify.'],
};
const emptyTrial = new Map();

function CalculationOrder({ plan, reorder, busy }) {
  const { t } = useLanguage();
  if (!plan.order?.length) return null;
  const title = t('计算顺序', 'Calculation order');
  return <section className="calculation-order" aria-label={title}>
    <h3>{title}</h3>
    <ol>{plan.order.map((field, index) => {
      const label = fieldLabel(field);
      return <li key={fieldKey(field)}>
        <span><bdi>{label}</bdi>{field.actions?.calculate && !formCalculationRule(field) &&
          <small>{t('自定义计算', 'Custom calculation')}</small>}</span>
        {plan.order.length > 1 && <>
          <IconButton icon={ArrowUp} label={t('将 {label} 提前', 'Move {label} earlier', { label })}
            disabled={busy || !canMoveFormCalculation(plan, index, -1)} onClick={() => reorder(moveFormCalculation(plan, index, -1))} />
          <IconButton icon={ArrowDown} label={t('将 {label} 延后', 'Move {label} later', { label })}
            disabled={busy || !canMoveFormCalculation(plan, index, 1)} onClick={() => reorder(moveFormCalculation(plan, index, 1))} />
        </>}
      </li>;
    })}</ol>
  </section>;
}

export function FormCalculationDialog({ snapshot, selected, drafts, busy, error, dismiss, apply }) {
  const { t } = useLanguage();
  const fields = useMemo(() => snapshot.fields.filter(canDesignFormCalculation), [snapshot]);
  const [key, setKey] = useState(() => fields.find((field) => fieldKey(field) === selected)?.ref ?
    selected : fieldKey(fields.find((field) => formCalculationRule(field)) ?? fields[0]));
  const [edits, setEdits] = useState(() => new Map());
  const [trials, setTrials] = useState(() => new Map());
  const [query, setQuery] = useState('');
  const [targetInput, focusTarget] = useFocusRequest();
  const field = fields.find((entry) => fieldKey(entry) === key);
  const draft = useMemo(() => edits.get(key) ?? formCalculationDraft(field), [edits, key, field]);
  const trial = trials.get(key) ?? emptyTrial;
  const choices = useMemo(() => formCalculationChoices(snapshot, field, draft.sources), [snapshot, field, draft.sources]);
  const plan = useMemo(() => planFormCalculation(snapshot, key, draft, draft.order), [snapshot, key, draft]);
  const inputFields = useMemo(() => [...new Map(choices.filter((choice) => draft.sources.includes(choice.name))
    .flatMap((choice) => choice.fields).filter((source) => !source.readOnly && !source.actions?.calculate)
    .map((source) => [fieldKey(source), source])).values()], [choices, draft.sources]);
  const preview = useMemo(() => draft.operation && plan.graph ? calculateFormDrafts(plan.graph,
    new Map(inputFields.map(fieldKey).filter((id) => trial.has(id)).map((id) => [id, trial.get(id)])), [key]).review : [],
  [draft.operation, plan.graph, inputFields, trial, key]);
  const term = query.trim().toLocaleLowerCase();
  const visible = choices.filter(({ name, label }) => name.toLocaleLowerCase().includes(term) || label.toLocaleLowerCase().includes(term));
  const issue = plan.invalid ? formCalculationError(plan.invalid, t) : issues[plan.issue] && t(...issues[plan.issue]);
  useEffect(focusTarget, [focusTarget]);

  function edit(patch) { setEdits((previous) => new Map(previous).set(key, { ...draft, ...patch })); }
  function toggle(name, checked) {
    edit({ sources: checked ? [...draft.sources, name] : draft.sources.filter((input) => input !== name) });
  }
  function sample(source, value, selection) {
    const entry = formValueDraft(source, value, source.kind === 'listbox' ? selection : undefined);
    setTrials((previous) => new Map(previous).set(key, new Map(trial).set(fieldKey(source), { ...entry, localized: true })));
  }
  return <Dialog title={t('字段计算', 'Field calculations')} wide className="form-calculation-dialog" dismiss={busy ? () => {} : dismiss}>
    <div className="calculation-settings">
      <label className="field">{t('结果字段', 'Result field')}
        <select ref={targetInput} value={key} disabled={busy} onChange={(event) => { setKey(event.target.value); setQuery(''); }}>
          {fields.map((target) => <option key={fieldKey(target)} value={fieldKey(target)}>
            {fieldLabel(target)}{fieldLabel(target) !== target.name ? ' · ' + target.name : ''}
          </option>)}
        </select>
      </label>
      {plan.issue !== 'custom' && <>
        <label className="field">{t('计算方式', 'Calculation')}
          <select value={draft.operation} disabled={busy} onChange={(event) => {
            const operation = event.target.value;
            edit({ operation, readOnly: Boolean(operation) !== Boolean(draft.operation) ? Boolean(operation) : draft.readOnly });
          }}>
            {['', ...formCalculationOperations].map((operation) => <option key={operation} value={operation}>{t(...operationNames[operation])}</option>)}
          </select>
        </label>
        <label className="check-label calculation-readonly">
          <input type="checkbox" checked={draft.readOnly} disabled={busy} onChange={(event) => edit({ readOnly: event.target.checked })} />
          {t('将结果字段设为只读', 'Make the result field read-only')}
        </label>
      </>}
    </div>
    {plan.issue !== 'custom' && draft.operation && <div className="calculation-workspace">
      <section className="calculation-inputs" aria-label={t('参与计算的字段', 'Fields to calculate from')}>
        <h3>{t('参与计算的字段', 'Fields to calculate from')} {draft.sources.length > 0 &&
          <small>{t('已选 {count} 个', '{count} selected', { count: draft.sources.length })}</small>}</h3>
        <label className="searchbox"><Search size={16} aria-hidden="true" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} aria-label={t('搜索字段', 'Find input fields')}
            placeholder={t('搜索字段…', 'Find input fields…')} />
        </label>
        <div className="calculation-field-list">
          {visible.map(({ name, label, fields }) => <label className="check-label" key={name}>
            <input type="checkbox" disabled={busy} checked={draft.sources.includes(name)} onChange={(event) => toggle(name, event.target.checked)} />
            <span><bdi>{label}</bdi>{label !== name && <small><bdi>{name}</bdi></small>}
              {!fields.length && <small>{t('未找到', 'Unavailable')}</small>}</span>
          </label>)}
          {!visible.length && <span className="muted">{t('找不到匹配的字段。', 'No fields match this search.')}</span>}
        </div>
      </section>
      <div className="calculation-result">
        {inputFields.length > 0 && <details>
          <summary>{t('试算', 'Try sample values')}</summary>
          <p className="muted">{t('试算数字只用于预览。应用公式时使用 PDF 已保存的字段值。',
            'Sample values stay in this preview. Applying uses the saved PDF field values.')}</p>
          <div className="calculation-samples">{inputFields.map((source) => {
            const id = fieldKey(source);
            const entry = trial.get(id);
            return <label className="field" key={id}>
              {fieldLabel(source)}
              <FieldControl field={source} value={entry?.display ?? fieldValue(source)} draft={Boolean(entry)}
                pending={source.kind === 'listbox' ? entry : undefined} disabled={busy}
                onValue={(value, selection) => sample(source, value, selection)} />
            </label>;
          })}</div>
        </details>}
        <FormCalculationReview rows={preview} />
      </div>
    </div>}
    {draft.operation && drafts.has(key) && <p className="muted">{t('应用计算将替换此字段的未提交输入。', 'Applying the calculation replaces the pending answer in this result field.')}</p>}
    <CalculationOrder plan={plan} reorder={(order) => edit({ order })} busy={busy} />
    {(issue || error) && <p role="alert" className="error-text">{error || issue}</p>}
    <div className="dialog-actions">
      <Button disabled={busy} onClick={dismiss}>{t('取消', 'Cancel')}</Button>
      <Button icon={Check} variant="primary" disabled={busy || Boolean(plan.issue) || !plan.operations?.length} onClick={() => apply(plan)}>
        {t('应用字段计算', 'Apply calculation')}
      </Button>
    </div>
  </Dialog>;
}
