import { useEffect, useId, useState } from 'react';
import { Button, Dialog, Loader, number, useFocusRequest } from '../../shared/ui.jsx';
import { useLanguage } from '../../shared/locale.jsx';
import { fieldLabel, fieldValue } from './form-values.js';
import { formTextDraft, formTextLimit, formTextPlan } from './form-text.js';
import { FieldControl } from './FormFill.jsx';
import './form-text.css';

function textIssueMessage(issue, t) {
  if (issue.kind === 'limit') return t('请输入 1 到 10,000 之间的整数。', 'Enter a whole number from 1 to 10,000.');
  if (issue.kind === 'boxes') return t('请输入格数。每格填写一个字符。', 'Enter the number of boxes. Each box holds one character.');
  if (issue.kind === 'default-limit') return t('重置默认值最多可设 10,000 个字符。', 'Use up to 10,000 characters for the reset default.');
  if (issue.kind === 'temporal-mode') return t('日期和时间字段使用单行输入。可在字段格式中改为纯文本。',
    'Date and time fields use single-line input. Switch to plain text in Field formats to change the input style.');
  if (issue.kind === 'temporal-length') return t(issue.pattern + ' 需要更高的字符上限。', issue.pattern + ' needs a higher character limit.');
  const subject = {
    saved: t('已保存的答案', 'The saved answer'),
    draft: t('未提交的答案', 'The unsubmitted answer'),
    default: t('重置默认值', 'The reset default'),
  }[issue.subject];
  if (issue.pattern) return t(subject + '不符合 ' + issue.pattern + ' 格式。',
    subject + ' does not match the ' + issue.pattern + ' format.');
  return issue.kind === 'lines'
    ? t(subject + '里有换行。请选择多行，或先修改这段文字。',
      subject + ' contains a line break. Choose multiple lines or edit that text first.')
    : t(subject + '有 ' + number(issue.length) + ' 个字符。请提高上限，或先缩短文字。',
      subject + ' has ' + number(issue.length) + ' characters. Raise the limit or shorten that text first.');
}

export function FormTextOptions({ draft, change, busy, issue, modeRef, limitRef, layout }) {
  const { t } = useLanguage();
  const issueId = useId();
  const filePicker = layout?.value === true;
  const fixedMode = layout && layout.value !== false;
  const boxes = draft.textMode === 'boxes' && !filePicker;
  const limitIssue = issue && (['limit', 'boxes', 'temporal-length'].includes(issue.kind) || issue.kind === 'length' && issue.subject !== 'default');
  const defaultIssue = issue?.subject === 'default' || issue?.kind === 'default-limit';
  return <div className="form-text-options">
    <div className="form-text-option-row">
      <label className="field">{t('输入方式', 'Input style')}
        <select ref={modeRef} value={filePicker ? 'file' : draft.textMode} disabled={busy || fixedMode}
          onChange={(event) => change({ textMode: event.target.value })}
          aria-describedby={issue && !limitIssue && !defaultIssue ? issueId : undefined}>
          {filePicker && <option value="file">{t('文件选择', 'File picker')}</option>}
          <option value="single">{t('单行', 'Single line')}</option>
          <option value="multiline">{t('多行', 'Multiple lines')}</option>
          <option value="boxes">{t('每格一个字符', 'One character per box')}</option>
        </select>
      </label>
      <label className="field">{boxes ? t('格数', 'Number of boxes') : t('字符上限', 'Character limit')}
        <input ref={limitRef} value={draft.limit} inputMode="numeric" placeholder={boxes ? '6' : t('不限', 'No limit')} disabled={busy}
          aria-invalid={limitIssue || undefined} aria-describedby={limitIssue ? issueId : undefined}
          onChange={(event) => change({ limit: event.target.value })} />
      </label>
    </div>
    {layout?.pending && <small className="muted"><Loader>{t('正在读取字段类型…', 'Reading the original input type…')}</Loader></small>}
    {fixedMode && !layout.pending && !filePicker && <small className="muted">
      {t('原字段类型无法确认。仍可修改字符上限和重置默认值。', 'The original input type could not be verified. The limit and reset default remain editable.')}
    </small>}
    <label className="field">{t('重置默认值（可选）', 'Reset default (optional)')}
      <textarea value={draft.defaultValue} rows={draft.textMode === 'multiline' ? 3 : 2} disabled={busy}
        aria-invalid={defaultIssue || undefined} aria-describedby={defaultIssue ? issueId : undefined}
        onChange={(event) => change({ defaultValue: event.target.value })} />
    </label>
    <small className="muted">{t('执行表单重置时恢复这段文字。', 'The form restores this text on reset.')}</small>
    {issue && <p id={issueId} className="error-text" role="status">{textIssueMessage(issue, t)}</p>}
  </div>;
}

export function FormTextDialog({ field, pending, pages, layout, busy, dismiss, apply }) {
  const { t } = useLanguage();
  const [draft, setDraft] = useState(() => formTextDraft(field));
  const [sample, setSample] = useState('');
  const [error, setError] = useState('');
  const [modeRef, focusMode] = useFocusRequest();
  const [limitRef, focusLimit] = useFocusRequest();
  useEffect(() => {
    if (layout.pending) return;
    if (layout.value === false) focusMode();
    else focusLimit();
  }, [layout.pending, layout.value, focusMode, focusLimit]);
  const { patch, issue, format } = formTextPlan(field, draft, pending);
  const trialName = t('试填内容', 'Sample answer');
  const trial = { kind: 'text', name: trialName, widgets: [], ...format };
  const current = fieldValue(field);
  const pageList = pages.map(number).join(', ');
  const count = field.widgets.length;
  function change(next) {
    setError('');
    setDraft((previous) => ({ ...previous, ...next }));
  }
  return <Dialog wide className="form-text-dialog" title={t('文字字段设置', 'Text field settings')}
    dismiss={() => { if (!busy) dismiss(); }}>
    <div className="form-text-heading">
      <strong>{fieldLabel(field)}</strong>
      <span className="muted">{t(number(count) + ' 处填写位置', number(count) + (count === 1 ? ' placement' : ' linked placements'))}
        {pageList && (' · ' + t('页 ' + pageList, (pages.length === 1 ? 'Page ' : 'Pages ') + pageList))}</span>
    </div>
    <div className="form-text-layout">
      <FormTextOptions draft={draft} change={change} busy={Boolean(busy || layout.pending)} issue={issue}
        modeRef={modeRef} limitRef={limitRef} layout={layout} />
      <section className="form-text-trial" aria-label={layout.value === true ? t('字段答案', 'Field answers') : t('试填', 'Try the field')}>
        {layout.value !== true && <><div>
          <h3>{t('试填', 'Try the field')}</h3>
          <p className="muted">{t('这里输入的内容只用于预览。', 'Try an answer before applying the settings.')}</p>
        </div>
        <label className="field">{trialName}
          <FieldControl field={trial} value={sample} disabled={busy || !format || issue?.kind === 'boxes'}
            onValue={setSample} />
        </label>
        <small className="muted">{format?.maxLength
          ? number(sample.length) + ' / ' + number(formTextLimit(trial))
          : t(number(sample.length) + ' 个字符', number(sample.length) + (sample.length === 1 ? ' character' : ' characters'))}</small></>}
        <dl className="form-text-current">
          <div><dt>{t('已保存的答案', 'Saved answer')}</dt><dd>{current || t('留空', 'Empty')}</dd></div>
          {pending !== undefined && <div><dt>{t('未提交的答案', 'Unsubmitted answer')}</dt>
            <dd>{pending || t('留空', 'Empty')}</dd></div>}
        </dl>
      </section>
    </div>
    {error && <p className="error-text" role="alert">{error}</p>}
    <div className="dialog-actions">
      <Button disabled={busy} onClick={dismiss}>{t('取消', 'Cancel')}</Button>
      <Button variant="primary" disabled={busy || layout.pending || Boolean(issue) || !patch} onClick={() => { setError(''); apply(patch, setError); }}>
        {busy ? t('正在应用…', 'Applying…') : t('应用字段设置', 'Apply field settings')}
      </Button>
    </div>
  </Dialog>;
}
