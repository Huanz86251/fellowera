import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useMemo, useState } from 'react';
import { ArrowDownToLine, FileCheck2 } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, Pagination, useFocusRequest } from '../shared/ui.jsx';
import { DeliveryComparison } from './DeliveryComparison.jsx';
import { fixedFormCalculationConflicts } from './fixed-form-selection.js';
import { usePdfCopySource } from './usePdfCopySource.js';
import './fixed-form.css';

const batchSize = 12;
const comparisonLabels = { section: ['表单固定前后对照', 'Fixed form comparison'], copy: ['固定副本', 'Fixed copy'],
  divider: ['原件与固定副本的分界', 'Original and fixed copy divider'] };
const reasons = {
  placement: ['无法核对字段在页面中的位置。', 'The field placement could not be verified.'],
  structure: ['此字段的辅助阅读标签无法安全移到页面。', 'The field’s accessibility tags could not be moved safely.'],
  appearance: ['无法核对字段的页面外观。', 'The field’s page appearance could not be verified.'],
  'print-only': ['此字段有一个仅在打印时显示的控件。为保持打印效果不变，此字段会保留在表单中。', 'This field has a print-only control. It stays in the form to preserve the printed copy.'],
  password: ['密码字段保留在表单中。', 'Password fields stay in the form.'],
  type: ['暂时保留此类字段。', 'This field type stays in the form.'],
};
const states = {
  encrypted: ['这份 PDF 受加密保护。请使用未加密的副本。', 'Use an unencrypted copy of this PDF.'],
  signed: ['这份 PDF 带有数字签名。请保留原件，以便验证签名。', 'Keep the original PDF to preserve its digital signature.'],
  xfa: ['这份 PDF 使用 XFA 表单。请保留原件，继续用支持 XFA 的阅读器处理。', 'This PDF uses XFA. Keep the original and use a reader that supports its form.'],
  'too-large': ['这份 PDF 超出了本机处理表单副本的文件或字段数量上限。', 'This PDF exceeds the local file size or form field limit.'],
};

export function FixedFormDialog({ filename, page, pages, source, reader, loadFile, close, report, encrypted }) {
  const { t, direction, locale, formatNumber } = useLanguage();
  const [selected, setSelected] = useState(new Set());
  const [filter, setFilter] = useState('');
  const [offset, setOffset] = useState(0);
  const [conflictOffset, setConflictOffset] = useState(0);
  const [buildConflicts, setBuildConflicts] = useState(null);
  const [output, setOutput] = useState(null);
  const [previewReady, setPreviewReady] = useState(false);
  const [building, setBuilding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [previewFocus, focusPreview] = useFocusRequest();

  const { scan, setScan, original, error, setError, request } = usePdfCopySource({ encrypted, source, loadFile,
    createWorker: () => new Worker(new URL('./fixed-form.worker.js', import.meta.url), { type: 'module' }),
    onReady: (result) => setSelected(new Set(result.fields.filter(({ reason, filled }) => !reason && filled).map(({ id }) => id))),
  });

  const fields = scan?.fields;
  const fieldNames = useMemo(() => new Map(fields?.map(({ id, name, label }) => [id, name || label])), [fields]);
  const listing = useMemo(() => {
    const query = filter.trim().toLocaleLowerCase();
    if (!query || !fields) return fields;
    return fields.filter(({ name, label, value }) => [name, label, value].some((text) => text.toLocaleLowerCase().includes(query)));
  }, [fields, filter]);
  const choice = useMemo(() => fields?.filter(({ id }) => selected.has(id)) ?? [], [fields, selected]);
  const inputConflicts = useMemo(() => buildConflicts ?? fixedFormCalculationConflicts(scan?.calculationDependencies ?? [], selected),
    [buildConflicts, scan?.calculationDependencies, selected]);
  const hidden = choice.reduce((count, field) => count + field.hidden, 0);
  const screenOnly = choice.reduce((count, field) => count + field.screenOnly, 0);
  const someCalculated = Boolean(choice.length && fields?.some(({ id, calculation }) => !selected.has(id) && calculation));
  const busy = building || saving;

  function select(next) {
    setSelected(next);
    setConflictOffset(0);
    setBuildConflicts(null);
    setOutput(null);
    setPreviewReady(false);
    setError('');
  }

  async function build() {
    if (!selected.size || inputConflicts.length || busy || !request.current) return;
    const { worker, signal } = request.current;
    setError('');
    setBuilding(true);
    try {
      const result = await worker.call('fix', { selected: [...selected], base: document.baseURI });
      signal.throwIfAborted();
      if (result.status === 'calculation-dependency') {
        setBuildConflicts(result.conflicts);
        setConflictOffset(0);
        return;
      }
      if (result.status !== 'ready') { setScan(result); return; }
      const availablePages = new Set(choice.flatMap((field) => field.pages));
      setOutput({ fixed: result.fixed, remaining: result.remaining, file: new Blob([result.bytes], { type: 'application/pdf' }),
        page: availablePages.has(page) ? page : Math.min(...availablePages) });
      focusPreview();
    } catch (issue) {
      if (!signal.aborted) setError(issue.message);
    } finally { if (!signal.aborted) setBuilding(false); }
  }

  async function download() {
    if (!output || !previewReady || busy) return;
    const { signal } = request.current;
    setSaving(true);
    try {
      const target = filename.replace(/(?:\.fields-fixed)?\.pdf$/i, '') + '.fields-fixed.pdf';
      await saveCopy(target, output.file.size, () => output.file, signal);
      if (!signal.aborted) report(t('已下载表单固定副本。', 'Downloaded the fixed form copy.'));
    } catch (issue) {
      if (!signal.aborted && issue.name !== 'AbortError') setError(issue.message);
    } finally { if (!signal.aborted) setSaving(false); }
  }

  const title = t('固定表单副本', 'Fixed form copy');
  const protection = states[scan?.status];
  const fieldCount = fields?.length ?? 0;
  const formatList = new Intl.ListFormat(locale);
  return <Dialog className="fixed-form-dialog" wide title={title} dismiss={close} dir={direction}
    description={t('把选中的填写结果放进 PDF 页面。其余字段仍可填写，你可继续编辑当前文件。',
      'Place selected field appearances on the PDF pages. The other fields stay available for filling, and you can keep editing the current file.')}>
    {!scan && !error && <Loader>{t('正在本机检查字段…', 'Checking form fields on this device…')}</Loader>}
    {protection && <p className="fixed-form-note" role="status">{t(...protection)}</p>}
    {scan?.status === 'ready' && !fieldCount && <p className="fixed-form-note" role="status">
      {t('这份 PDF 没有可固定的表单字段。', 'This PDF has no form fields available to fix.')}</p>}
    {Boolean(scan?.unlinked) && <p className="fixed-form-note">
      {t('有未关联到表单的控件，会保留在副本中。', 'Unlinked controls will stay in the copy.')}</p>}
    {Boolean(fieldCount) && <div className={'fixed-form-layout' + (output ? ' with-comparison' : '')}>
      <section className="fixed-form-choices" aria-label={t('要固定的字段', 'Fields to fix')}>
        <div className="fixed-form-selection">
          <strong aria-live="polite">{t('已选 {selected} / {total} 项', '{selected} of {total} fields selected', {
            selected: formatNumber(selected.size), total: formatNumber(fieldCount),
          })}</strong>
          <div className="fixed-form-bulk">
            <Button disabled={busy} onClick={() => select(new Set(fields.filter(({ filled, reason }) => filled && !reason).map(({ id }) => id)))}>
              {t('选已填写', 'Select filled')}</Button>
            <Button disabled={busy} onClick={() => select(new Set(fields.filter(({ reason }) => !reason).map(({ id }) => id)))}>
              {t('选全部', 'Select all fields')}</Button>
            <Button disabled={busy || !selected.size} onClick={() => select(new Set())}>{t('清空选择', 'Clear selection')}</Button>
          </div>
        </div>
        {inputConflicts.length > 0 && <div className="fixed-form-conflicts">
          <div role="status">
            <p><strong>{t('当前选择会使部分公式无法计算。', 'This selection would break calculations.')}</strong></p>
            <p>{t('请保留下列输入字段，或同时选择依赖它们的计算结果。',
              'Keep the inputs below editable, or also select the results that depend on them.')}</p>
          </div>
          <ul>
            {inputConflicts.slice(conflictOffset, conflictOffset + batchSize).map(({ target, inputs }) => <li key={target}>
              <strong><bdi>{fieldNames.get(target) || target}</bdi></strong>
              {' · '}{t('依赖', 'Depends on')}{' '}<bdi>{formatList.format(inputs.map((id) => fieldNames.get(id) || id))}</bdi>
            </li>)}
          </ul>
          {inputConflicts.length > batchSize && <Pagination offset={conflictOffset} total={inputConflicts.length} size={batchSize}
            onChange={setConflictOffset} countLabel={t('表单字段', 'form fields')} />}
        </div>}
        {fieldCount > 8 && <input type="search" className="fixed-form-filter" value={filter} aria-label={t('查找字段', 'Find fields')}
          placeholder={t('按字段名称或内容查找', 'Find by field name or value')} onChange={(event) => { setFilter(event.target.value); setOffset(0); }} />}
        <div className="fixed-form-list">
          {listing.slice(offset, offset + batchSize).map((field) => {
            const label = field.label || t('未命名字段', 'Unnamed field');
            const qualifiedName = field.name && field.name !== field.label ? field.name : undefined;
            const value = field.checkbox ? field.value ? t('已勾选', 'Checked') : t('未勾选', 'Unchecked') : field.value;
            const locations = formatList.format(field.pages.slice(0, 5).map(formatNumber)) + (field.pages.length > 5 ? '…' : '');
            return <label className="fixed-form-row" key={field.id}>
              <input type="checkbox" aria-label={label} aria-description={qualifiedName} checked={selected.has(field.id)}
                disabled={busy || Boolean(field.reason)}
                onChange={(event) => { const next = new Set(selected); if (event.target.checked) next.add(field.id); else next.delete(field.id); select(next); }} />
              <span className="fixed-form-value">
                <strong dir="auto">{label}</strong>
                {qualifiedName && <small dir="auto">{qualifiedName}</small>}
                <span title={value} dir="auto">{value || t('留空', 'Blank')}</span>
                {field.reason && <small>{t(...reasons[field.reason])}</small>}
                {!field.reason && field.regenerate && <small>{t('会从当前值重建外观。', 'Will rebuild the appearance from the current value.')}</small>}
              </span>
              {locations && <small>{field.pages.length === 1
                ? t('第 {page} 页', 'Page {page}', { page: locations })
                : t('第 {pages} 页', 'Pages {pages}', { pages: locations })}</small>}
            </label>;
          })}
          {!listing.length && <p className="muted">{t('没有匹配的字段。', 'No fields match.')}</p>}
        </div>
        {listing.length > batchSize && <Pagination offset={offset} total={listing.length} size={batchSize} onChange={setOffset}
          countLabel={t('表单字段', 'form fields')} />}
        {hidden > 0 && <p className="muted">{t('所选的屏幕隐藏控件不会画进副本。', 'Selected controls hidden on screen will be omitted from the page.')}</p>}
        {screenOnly > 0 && <p className="muted">{t('部分所选字段原来只在屏幕显示。固定后也会出现在打印件上。',
          'Some selected fields were screen-only. They will also appear when the copy is printed.')}</p>}
        {someCalculated && !inputConflicts.length && <p className="muted">{t('如果剩余字段的计算或脚本会读取所选字段，请在副本中核对。',
          'Check any calculations or scripts in the remaining fields that refer to the selection.')}</p>}
      </section>
      {output && <section className="fixed-form-result">
        <p className="fixed-form-note" role="status">{t('{fixed} 项已固定 · {remaining} 项保留在表单中',
          '{fixed} fields fixed · {remaining} fields remain in the form', {
            fixed: formatNumber(output.fixed), remaining: formatNumber(output.remaining),
          })}</p>
        <DeliveryComparison original={original} copy={output.file} reader={reader} signal={source.signal} pages={pages}
          initialPage={output.page} ready={setPreviewReady} labels={comparisonLabels} focusRef={previewFocus} />
      </section>}
    </div>}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    {building && <Loader>{t('正在生成并核对副本…', 'Creating and checking the copy…')}</Loader>}
    <div className="dialog-actions">
      <Button onClick={close}>{t('关闭', 'Close')}</Button>
      {!output && fieldCount > 0 && <Button icon={FileCheck2} variant="primary" disabled={!selected.size || Boolean(inputConflicts.length) || busy} onClick={build}>
        {t('生成固定副本', 'Prepare fixed copy')}</Button>}
      {output && <Button icon={ArrowDownToLine} variant="primary" disabled={!previewReady || busy} onClick={download}>
        {t('下载固定副本', 'Download fixed copy')}</Button>}
    </div>
  </Dialog>;
}
