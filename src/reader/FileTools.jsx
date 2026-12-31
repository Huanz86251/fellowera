import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowRight, Check, Replace } from 'lucide-react';
import { documentCopyFilename, saveCopy, writeBlobToFile } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, DownloadCopyNotice, Loader } from '../shared/ui.jsx';
import { ReaderFailure } from './ReaderFeedback.jsx';
import { recordLabel } from './value.jsx';

export function FileTools({ initial, client, info, target, recordRef, filtered, orderToken, onInfo, onClose, report }) {
  const { t, direction, formatNumber } = useLanguage();
  const lines = info.mode === 'lines';
  const batch = initial === 'batch';
  const canUseResults = filtered && (lines || !batch && Boolean(recordRef));
  const [scope, setScope] = useState(canUseResults ? 'results' : 'file');
  const [action, setAction] = useState('replace');
  const [field, setField] = useState('');
  const [find, setFind] = useState('');
  const [replacement, setReplacement] = useState('');
  const [format, setFormat] = useState(lines ? 'csv' : 'pretty');
  const [fields, setFields] = useState('');
  const tabular = ['csv', 'xlsx'].includes(format);
  const [busy, setBusy] = useState('');
  const [startedAt, setStartedAt] = useState();
  const [progress, setProgress] = useState(null);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);
  const active = useRef(null);
  const committing = useRef(false);
  const scopeControl = useRef(null);
  const previewSummary = useRef(null);
  const reviewing = useRef(false);
  const title = batch ? t('批量修改', 'Edit multiple values') : t('下载其他格式', 'Download another format');
  const selected = target && (lines || target.path.length);
  const progressLabel = busy === 'plan' ? t('正在准备预览…', 'Preparing preview…') : busy === 'apply' ?
    t('正在应用…', 'Applying…') : progress?.phase === 'discover-columns' ?
      t('正在查找导出列…', 'Finding export columns…') : t('正在生成文件…', 'Creating download…');

  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);
  // The submit button disappears after planning. Keep Enter away from Apply
  // and preserve focus if the user moved to another control while waiting.
  useLayoutEffect(() => {
    if (preview) {
      reviewing.current = true;
      const summary = previewSummary.current;
      if (document.activeElement !== document.body && document.activeElement !== summary.closest('dialog')) return;
      summary.focus({ preventScroll: true });
      summary.scrollIntoView({ block: 'start' });
    } else if (reviewing.current) {
      reviewing.current = false;
      scopeControl.current.focus();
    }
  }, [preview]);

  function abortOperation() {
    active.current?.abort();
    active.current = null;
    void client.call('cancelOperation').catch(() => {});
  }
  function stopDownload() {
    if (committing.current) return;
    abortOperation();
    setBusy('');
  }
  function close() {
    abortOperation();
    onClose();
  }
  function changeScope(next) {
    setScope(next);
    if (lines && next !== 'selection' && ['pretty', 'compact', 'yaml'].includes(format)) setFormat('csv');
  }
  async function run(task, phase) {
    if (active.current) return;
    const control = new AbortController();
    active.current = control;
    setBusy(phase);
    setStartedAt(performance.now());
    setProgress(null);
    setError(null);
    const updateProgress = (value) => { if (active.current === control) setProgress(value); };
    try { await task(control.signal, updateProgress); }
    catch (failure) { if (active.current === control && failure.name !== 'AbortError') setError(failure); }
    finally {
      if (active.current === control) { active.current = null; committing.current = false; setBusy(''); }
    }
  }
  function plan(event) {
    event.preventDefault();
    void run(async (signal, updateProgress) => {
      const data = await client.call('prepareBatch', { scope, ref: target, action, field, find, replacement }, updateProgress);
      signal.throwIfAborted();
      setPreview(data);
    }, 'plan');
  }
  function apply() {
    void run(async (signal) => {
      const next = await client.call('applyBatch', { token: preview.token });
      signal.throwIfAborted();
      onInfo(next);
      report(t('已更新内容（{count} 处），可以撤销。', 'Values updated ({count}). You can undo this change.', { count: formatNumber(preview.changed) }));
      onClose();
    }, 'apply');
  }
  function download(event) {
    event.preventDefault();
    void run(async (signal, updateProgress) => {
      const extension = ['pretty', 'compact', 'json'].includes(format) ? 'json' : format;
      const name = documentCopyFilename(info.name, (scope === 'results' ? '-matches' : '') + '.' + extension);
      // Whitespace in an explicit JSON Pointer belongs to the field name.
      const columns = tabular ? fields.split(/\r?\n/u).map((item) => item.startsWith('/') ? item : item.trim()).filter(Boolean) : [];
      const orderedFile = scope === 'file' && !filtered && (lines ||
        tabular && info.root?.kind === 'array' && info.root.table && recordRef?.path.length === 0);
      let result;
      const delivery = await saveCopy(name, info.size, async () => {
        result = await client.call('convert', { format, scope, ref: target, fields: columns,
          recordRef: scope === 'results' ? recordRef : undefined,
          orderToken: scope === 'results' || orderedFile ? orderToken : undefined }, updateProgress);
        return result.blob;
      }, signal, (handle, blob) => writeBlobToFile(handle, blob, signal, undefined, () => {
        // The browser cannot roll back a file once close() starts.
        committing.current = true;
        setBusy('committing');
      }));
      signal.throwIfAborted();
      report(<>
        <DownloadCopyNotice name={name} written={delivery === 'written'} />
        {result.skipped > 0 && <><br />{t('跳过的记录（{count}）。', 'Skipped records ({count}).',
          { count: formatNumber(result.skipped) })}</>}
      </>);
      onClose();
    }, 'download');
  }
  return <Dialog wide className="structured-dialog" dir={direction}
    title={title} dismiss={busy ? () => {} : close}>
    <form className="file-tools" onSubmit={batch ? plan : download}>
      <fieldset disabled={Boolean(busy || preview)} className="file-tool-fields">
        <label className="field">{t('处理范围', 'Scope')}
          <select ref={scopeControl} aria-label={t('处理范围', 'Scope')} value={scope} onChange={(event) => changeScope(event.target.value)}>
            <option value="file">{t('整个文件', 'Entire file')}</option>
            {canUseResults && <option value="results">{t('当前筛选结果', 'Current results')}</option>}
            {selected && <option value="selection">{t('当前选中的内容', 'Current selection')}</option>}
          </select>
        </label>
        {batch ? <>
          <label className="field">{t('操作', 'Operation')}
            <select aria-label={t('操作', 'Operation')} value={action} onChange={(event) => { setAction(event.target.value); setReplacement(''); }}>
              <option value="replace">{t('替换文字', 'Replace text')}</option>
              <option value="field">{t('更新现有字段', 'Update an existing field')}</option>
            </select>
          </label>
          {action === 'field' ? <>
            <label className="field">{t('字段路径', 'Field path')}<input dir="ltr" value={field} onChange={(event) => setField(event.target.value)} placeholder="status" required /></label>
            <label className="field">{t('新的 JSON 值', 'New JSON value')}<textarea dir="ltr" value={replacement} rows={3} maxLength={1_000_000}
              placeholder={'"reviewed"'} onChange={(event) => setReplacement(event.target.value)} required /></label>
          </> : <>
            <label className="field">{t('查找文字', 'Find text')}<input dir="auto" value={find} maxLength={2000} onChange={(event) => setFind(event.target.value)} required /></label>
            <label className="field">{t('替换为', 'Replace with')}<input dir="auto" value={replacement} maxLength={20_000} onChange={(event) => setReplacement(event.target.value)} /></label>
            <p className="muted">{t('只替换文字值中的匹配内容。留空可以删除匹配到的文字。', 'Matches inside text values. Leave the replacement empty to remove matching text.')}</p>
          </>}
        </> : <>
          <label className="field">{t('文件格式', 'File format')}
            <select aria-label={t('文件格式', 'File format')} value={format} onChange={(event) => setFormat(event.target.value)}>
              {(!lines || scope === 'selection') && <>
                <option value="pretty">{t('JSON · 易读排版', 'JSON · Indented')}</option>
                <option value="compact">{t('JSON · 紧凑排版', 'JSON · Compact')}</option>
                <option value="yaml">YAML</option>
              </>}
              {lines && <option value="json">{t('JSON · 记录数组', 'JSON · Array of records')}</option>}
              <option value="jsonl">JSONL</option>
              <option value="csv">{t('CSV · 电子表格', 'CSV · Spreadsheet')}</option>
              <option value="xlsx">{t('Excel · XLSX', 'Excel · XLSX')}</option>
            </select>
          </label>
          {tabular && <>
            <label className="field">{t('列路径 · 每行一列，留空自动选择', 'Columns · One field per line, or leave empty')}
              <textarea dir="ltr" aria-label={t('列路径 · 每行一列，留空自动选择', 'Columns · One field per line, or leave empty')}
                value={fields} maxLength={20_000} rows={3} placeholder={'title\nstatus'} onChange={(event) => setFields(event.target.value)} />
            </label>
            <p className="muted">{t('留空会导出全部顶层字段。', 'Leave blank to include every top-level field.')} {' '}
              {t('导出最多支持 32 列。', 'Select up to 32 columns to export.')}</p>
          </>}
          {lines && <p className="muted">{t('转换会跳过空白或无法读取的记录。原格式下载会保留这些记录。', 'Conversion skips blank and unreadable records. Download a copy to preserve those records.')}</p>}
        </>}
      </fieldset>
      {batch && <section className={preview ? 'batch-preview' : 'sr-only'} aria-label={preview ? t('修改预览', 'Edit preview') : undefined}>
        <strong ref={previewSummary} tabIndex={-1} aria-live="polite" aria-atomic="true">{preview && (preview.changed ? t('待更新内容（{count} 处）', 'Values to update ({count})', { count: formatNumber(preview.changed) }) :
          t('没有需要修改的内容', 'No values to change'))}</strong>
        {preview && preview.records > 0 && <p>{t('涉及记录（{count} 条）', 'Affected records ({count})', { count: formatNumber(preview.records) })}</p>}
        {preview?.samples.map(({ path, row, before, after }) => <div key={String(row) + path}>
          <small>{row !== undefined && <>{recordLabel(row, t, formatNumber)} · </>}<bdi dir="ltr">{path}</bdi></small>
          <bdi>{before}</bdi><ArrowRight className="batch-direction" size={15} aria-hidden="true" /><bdi>{after}</bdi>
        </div>)}
      </section>}
      {busy && <div className="tool-progress">
        <Loader value={progress?.scanned} max={progress?.total} phase={progress?.phase ?? busy} startedAt={startedAt}>
          {progressLabel}{progress?.scanned > 0 && !progress.total && <> <bdi>{formatNumber(progress.scanned)}</bdi></>}
        </Loader>
      </div>}
      {error && <div className="error-text structured-error" role="alert"><ReaderFailure error={error} fallback={batch ?
        t('无法完成批量修改。', 'The batch edit could not be completed.') : t('无法生成下载文件。', 'The download could not be created.')} /></div>}
      <div className="dialog-actions">
        <Button onClick={busy && !batch ? stopDownload : close} disabled={busy === 'apply' || busy === 'committing'}>
          {busy ? t('停止', 'Stop') : t('关闭', 'Close')}
        </Button>
        {preview ? <>
          <Button disabled={Boolean(busy)} onClick={() => { setPreview(null); setError(null); }}>{t('调整设置', 'Change settings')}</Button>
          <Button variant="primary" icon={Check} onClick={apply} disabled={Boolean(busy || !preview.changed)}>{t('应用更改', 'Apply changes')}</Button>
        </> : <button type="submit" className="button primary" disabled={Boolean(busy)}>
          {batch ? <Replace size={16} /> : <ArrowDownToLine size={16} />}
          {batch ? t('预览修改', 'Preview changes') : t('生成并下载', 'Create download')}
        </button>}
      </div>
    </form>
  </Dialog>;
}
