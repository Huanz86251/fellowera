import { previewPrefix } from '../shared/text-segments.js';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, Check, ClipboardPaste, FileUp, Search } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, Pagination, Segmented, useFocusRequest } from '../shared/ui.jsx';
import { FormCalculationReview, OtherPdfCalculations } from './edit/FormCalculationReview.jsx';
import { calculateFormValues } from './edit/form-calculations.js';
import { formNumberRange, formNumberRule } from './edit/form-number.js';
import { fieldLabel } from './edit/form-values.js';
import { createFormDataCopy, formDataLimit } from './form-data-io.js';
import { openFormData } from './form-data-client.js';
import { formDateIssues, formDateLabel, formDateRule } from './form-date.js';
import { exportableFormData, makeFormDataPlan } from './form-data-plan.js';
import './form-data.css';

const messages = {
  change: ['可应用', 'Ready'], blank: ['清空字段', 'Clears field'], same: ['值相同', 'Already matches'],
  missing: ['PDF 中没有此字段', 'Field absent from PDF'], ambiguous: ['PDF 中有同名字段', 'Ambiguous PDF field name'],
  readonly: ['只读字段', 'Read-only field'], locked: ['受签名保护', 'Locked by signature'], calculated: ['自动计算', 'Calculated field'],
  password: ['密码字段', 'Password field'], unsupported: ['不支持此字段类型', 'Unsupported field'],
  choice: ['PDF 中没有对应选项', 'Choice unavailable'], length: ['超出字段长度', 'Exceeds field length'],
  lines: ['此字段只支持单行', 'Single-line field'], type: ['数据类型不匹配', 'Value type mismatch'],
  ...formDateIssues,
  number: ['数字格式无效', 'Invalid number'], range: ['超出允许范围', 'Outside allowed range'],
};
const actionable = (row) => row.status === 'change' || row.status === 'blank';
const needsReview = (row) => !actionable(row) && row.status !== 'same' && row.status !== 'calculated';
const rowWindow = 10;

function ShownValue({ value }) {
  const { t } = useLanguage();
  if (value === undefined) return <span className="muted">—</span>;
  if (value === null || value === '' || Array.isArray(value) && !value.length) return <span className="muted">{t('空值', 'Empty')}</span>;
  if (typeof value === 'boolean') return value ? t('已勾选', 'Checked') : t('未勾选', 'Unchecked');
  const text = Array.isArray(value) ? value.join('\n') : value;
  const snippet = text.length > 180 ? previewPrefix(text, 180) + '…' : text;
  return text.length > 180 ? <details><summary>{snippet}</summary><bdi dir="auto">{text}</bdi></details> : <bdi dir="auto">{text}</bdi>;
}

function FormDataRow({ row, importing, checked, toggle, disabled }) {
  const { t } = useLanguage();
  const label = row.field ? fieldLabel(row.field) : row.name;
  const range = row.status === 'range' && formNumberRange(formNumberRule(row.field), t);
  const date = formDateIssues[row.status] && formDateLabel(formDateRule(row.field));
  const appearance = row.entry?.numberAppearance?.fallbackText;
  return <li className="form-data-row">
    <div className="form-data-name">
      <label className="form-data-field">
        <input type="checkbox" aria-label={t('选择 {field}', 'Select {field}', { field: row.name })} checked={checked} disabled={disabled} onChange={toggle} />
        <span><strong>{label}</strong>{label !== row.name && <small>{row.name}</small>}</span>
      </label>
      {importing && <span className={'form-data-status ' + row.status}>
        {t(...messages[row.status])}{date && ' · ' + date}
        {range && ' · ' + range}
      </span>}
    </div>
    <dl className={importing ? 'form-data-values compare' : 'form-data-values'}>
      <div><dt>{row.pending ? t('当前草稿', 'Current draft') : t('当前值', 'Current value')}</dt>
        <dd><ShownValue value={importing ? row.before : row.json} /></dd></div>
      {importing && <div><dt>{t('导入值', 'Incoming value')}</dt><dd><ShownValue value={row.incoming} /></dd>
        {appearance && appearance !== row.incoming && <dd className="form-data-appearance">
          <span>{checked ? t('应用后显示', 'PDF after applying') : t('若选中并应用', 'PDF if applied')}</span>
          <ShownValue value={appearance} />
        </dd>}
      </div>}
    </dl>
  </li>;
}

export function FormDataDialog({ fields, drafts, calculatedDrafts, calculations, pending, loadError, canImport, canExport, name, signal, close,
  apply, report }) {
  const { t, direction, formatNumber } = useLanguage();
  const [mode, setMode] = useState(canImport ? 'import' : 'export');
  const [data, setData] = useState(null);
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [offset, setOffset] = useState(0);
  const [includeEmpty, setIncludeEmpty] = useState(false);
  const [checkedImport, setCheckedImport] = useState(() => new Map());
  const [checkedExport, setCheckedExport] = useState(() => new Map());
  const input = useRef(null);
  const job = useRef(null);
  const [pasteInput, focusPaste] = useFocusRequest();
  const [reviewHeading, focusReview] = useFocusRequest();
  const listView = useRef(null);
  const importing = mode === 'import';
  const locked = status === 'apply' || status === 'download';
  const busy = Boolean(status || pending);

  useEffect(() => () => job.current?.abort(), []);
  useEffect(() => { if (listView.current) listView.current.scrollTop = 0; }, [offset, query, filter, mode]);
  const plan = useMemo(() => data ? makeFormDataPlan(fields, data.entries, drafts) : [], [data, fields, drafts]);
  const { offered, excluded } = useMemo(() => exportableFormData(fields, drafts, calculatedDrafts), [fields, drafts, calculatedDrafts]);
  const exported = useMemo(() => offered.filter((row) => includeEmpty || !row.blank), [offered, includeEmpty]);
  const rows = importing ? plan : exported;
  const choices = importing ? checkedImport : checkedExport;
  const setChoices = importing ? setCheckedImport : setCheckedExport;
  const selected = (row) => choices.get(row.name) ?? (!importing || row.status === 'change');
  const picked = rows.filter((row) => (!importing || actionable(row)) && selected(row));
  const incoming = useMemo(() => importing && data && calculations ? new Map(makeFormDataPlan(fields, data.entries, new Map())
    .map((row) => [row.name, row.entry])) : null, [fields, importing, data, calculations]);
  const proposed = calculateFormValues(calculations, incoming ? picked.map(({ name }) => incoming.get(name)).filter(Boolean) : []);
  const attention = plan.filter(needsReview).length;
  const term = query.trim().toLocaleLowerCase();
  const filtered = rows.filter((row) => (!importing || filter === 'all' || (filter === 'changes' ? actionable(row) : needsReview(row))) &&
    (!term || row.name.toLocaleLowerCase().includes(term) || row.field?.alternateName?.toLocaleLowerCase().includes(term)));
  const shown = Math.min(offset, Math.max(0, Math.floor((filtered.length - 1) / rowWindow) * rowWindow));

  function review(input, sourceName) {
    if (locked || !canImport) return;
    job.current?.abort();
    const controller = new AbortController();
    job.current = controller;
    const requestSignal = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(20_000)]);
    setData(null);
    setStatus('read');
    setError('');
    openFormData(input, requestSignal).then((result) => {
      if (job.current !== controller || requestSignal.aborted) return;
      setData({ ...result, sourceName });
      setCheckedImport(new Map());
      setQuery('');
      setFilter('all');
      setOffset(0);
      setPaste(false);
      setText('');
      focusReview();
    }, (issue) => {
      if (!signal.aborted && job.current === controller && !controller.signal.aborted) {
        setError(requestSignal.aborted ? t('读取超时，可以重新打开数据文件。', 'The data reader timed out. Open the file again to retry.') : issue.message);
      }
    }).finally(() => {
      if (!signal.aborted && job.current === controller) {
        job.current = null;
        setStatus('');
      }
    });
  }

  function fileInput(event) {
    const file = event.currentTarget.files[0];
    event.currentTarget.value = '';
    if (file) review({ file }, file.name);
  }

  function selectRows(next, checked) {
    setChoices((previous) => {
      const result = new Map(previous);
      for (const row of next) if (!importing || actionable(row)) result.set(row.name, checked);
      return result;
    });
  }

  async function save(format) {
    if (busy || !canExport || !picked.length) return;
    setStatus('download');
    setError('');
    try {
      const data = createFormDataCopy(picked, format);
      await saveCopy(name.replace(/\.pdf$/iu, '') + '-form-data.' + format, data.size, () => data, signal);
      if (!signal.aborted) report(t('已下载表单数据。', 'Form data downloaded.'));
    } catch (issue) {
      if (!signal.aborted && issue.name !== 'AbortError') setError(issue.message);
    } finally { if (!signal.aborted) setStatus(''); }
  }

  async function install() {
    if (busy || !canImport || !picked.length) return;
    setStatus('apply');
    setError('');
    try { await apply(picked, setError); }
    finally { if (!signal.aborted) setStatus(''); }
  }

  return <Dialog title={t('表单数据', 'Form data')} wide dir={direction} className="form-data-dialog"
    description={t('复用 PDF 的字段值。文件留在本机浏览器。', 'Reuse PDF field values on this device.')}
    dismiss={locked ? () => {} : close}>
    {canImport && canExport && <Segmented label={t('表单数据操作', 'Form data action')} value={mode}
      items={[{ id: 'import', label: t('导入数据', 'Import values'), disabled: locked },
        { id: 'export', label: t('导出数据', 'Export values'), disabled: locked }]}
      onChange={(next) => {
        setMode(next); setQuery(''); setOffset(0); setError('');
      }} />}
    {loadError && <p className="error-text" role="alert"><FailureMessage failure={loadError} /></p>}
    {pending && <Loader>{t('正在读取 PDF 字段…', 'Reading PDF fields…')}</Loader>}
    {importing ? <>
      <div className="form-data-intake" onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      }} onDrop={(event) => {
        event.preventDefault();
        if (event.dataTransfer.files.length === 1) review({ file: event.dataTransfer.files[0] }, event.dataTransfer.files[0].name);
        else if (event.dataTransfer.files.length) setError(t('请一次打开一个表单数据文件。', 'Open one form data file at a time.'));
      }}>
        <div className="form-data-controls">
          <Button icon={FileUp} disabled={locked} onClick={() => input.current.click()}>{t('打开数据文件', 'Open data file')}</Button>
          <input ref={input} type="file" hidden aria-label={t('选择表单数据文件', 'Choose form data file')}
            accept=".json,.xfdf,.xml,application/json,application/vnd.adobe.xfdf" onChange={fileInput} />
          <Button icon={ClipboardPaste} disabled={locked} onClick={() => { setPaste(!paste); if (!paste) focusPaste(); }}>
            {t('粘贴数据', 'Paste data')}</Button>
          <span className="muted">JSON · XFDF</span>
        </div>
        {paste && <label className="field">{t('JSON 或 XFDF 内容', 'JSON or XFDF contents')}
          <textarea ref={pasteInput} dir="ltr" rows={5} value={text} disabled={locked} maxLength={formDataLimit}
            onChange={(event) => setText(event.target.value)} spellCheck={false} /></label>}
        {paste && <Button disabled={locked || !text.trim()} onClick={() => review({ text }, t('粘贴的数据', 'Pasted data'))}>
          {t('检查粘贴的数据', 'Review pasted values')}</Button>}
      </div>
      {data && <div className="form-data-summary">
        <h3 ref={reviewHeading} tabIndex={-1}><bdi>{data.sourceName}</bdi></h3>
        <span>{t('{count} 个值 · {attention} 项需核对', '{count} values · {attention} need review', {
          count: formatNumber(plan.length), attention: formatNumber(attention),
        })}</span>
      </div>}
    </> : <>
      <p className="muted">{t('导出包含当前草稿。密码字段和限制导出的字段不在副本中。', 'Exports include current drafts and respect field export permissions.')}</p>
      <div className="form-data-summary">
        <label><input type="checkbox" checked={includeEmpty} disabled={locked} onChange={(event) => { setIncludeEmpty(event.target.checked); setOffset(0); }} />
          {t('包含空字段', 'Include blank fields')}</label>
        {excluded > 0 && <span>{t('{count} 个字段不可导出', '{count} unavailable for export', { count: formatNumber(excluded) })}</span>}
      </div>
    </>}
    {status === 'read' && <div className="form-data-controls"><Loader>{t('正在本机读取数据…', 'Reading data locally…')}</Loader>
      <Button onClick={() => job.current?.abort()}>{t('停止读取', 'Stop reading')}</Button></div>}
    {rows.length > 0 && <>
      <div className="form-data-controls">
        <label className="searchbox"><Search size={17} aria-hidden="true" /><input aria-label={t('查找字段', 'Find a field')}
          placeholder={t('查找字段…', 'Find a field…')} value={query} onChange={(event) => { setQuery(event.target.value); setOffset(0); }} /></label>
        {importing && <select aria-label={t('检查范围', 'Review filter')} value={filter} onChange={(event) => { setFilter(event.target.value); setOffset(0); }}>
          <option value="all">{t('全部字段', 'All fields')}</option>
          <option value="changes">{t('可应用的改动', 'Changes')}</option>
          <option value="attention">{t('需要核对', 'Needs review')}</option>
        </select>}
        <Button disabled={busy || !filtered.some((row) => (!importing || row.status === 'change') && !selected(row))}
          onClick={() => selectRows(importing ? filtered.filter((row) => row.status === 'change') : filtered, true)}>
          {t('选择当前结果', 'Select results')}</Button>
        <Button disabled={busy || !picked.length} onClick={() => selectRows(rows, false)}>{t('清除选择', 'Clear selection')}</Button>
      </div>
      <OtherPdfCalculations present={importing && picked.length && calculations?.unsupported} />
      {proposed.review.length > 0 && <div className="form-data-calculation">
        <FormCalculationReview rows={proposed.review} />
      </div>}
      <ul ref={listView} className="form-data-list" aria-label={t('字段值', 'Field values')}>
        {filtered.slice(shown, shown + rowWindow).map((row) => <FormDataRow key={row.name} row={row} importing={importing}
          checked={(!importing || actionable(row)) && selected(row)} disabled={busy || importing && !actionable(row)}
          toggle={(event) => selectRows([row], event.target.checked)} />)}
      </ul>
      {!filtered.length && <p className="muted">{t('没有符合条件的字段。', 'No fields match this search.')}</p>}
      {filtered.length > rowWindow && <Pagination offset={shown} total={filtered.length} size={rowWindow} onChange={setOffset}
        countLabel={t('个字段', 'fields')} />}
    </>}
    {!pending && !importing && !rows.length && <p className="muted">{t('当前没有选定范围内可导出的数据。', 'There are no exportable values in this view.')}</p>}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    {(importing ? data : rows.length > 0) && <div className="dialog-actions form-data-footer">
      <span aria-live="polite">{t('已选 {count} 个字段', '{count} selected', { count: formatNumber(picked.length) })}</span>
      {importing ? <Button icon={Check} variant="primary" disabled={busy || !picked.length || Boolean(loadError) || proposed.review.some(({ issue }) => issue)} onClick={install}>
        {t('应用所选值', 'Apply selected values')}</Button> : <>
        <Button icon={ArrowDownToLine} disabled={busy || !picked.length || Boolean(loadError)} onClick={() => save('json')}>{t('下载 JSON', 'Download JSON')}</Button>
        <Button icon={ArrowDownToLine} disabled={busy || !picked.length || Boolean(loadError)} onClick={() => save('xfdf')}>{t('下载 XFDF', 'Download XFDF')}</Button>
      </>}
    </div>}
  </Dialog>;
}
