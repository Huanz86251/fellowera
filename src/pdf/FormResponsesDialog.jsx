import { previewPrefix } from '../shared/text-segments.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowDownToLine, ArrowUp, FileSpreadsheet, FileUp, LockKeyhole, RotateCcw, Search, X } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, DiagnosticDetails, IconButton, Loader, Pagination, Segmented, sizeLabel, useFocusRequest } from '../shared/ui.jsx';
import { formResponseFileAccept, formResponsesTitle } from './FormResponsesEntry.jsx';
import { createFormResponseReader } from './form-response-reader.js';
import { responseCell, responseColumns, responseLimits, responseSourceHeading, responseWorkbookSheets } from './form-responses.js';
import './form-responses.css';

const rowWindow = 10;
const columnWindow = 6;
const choicesWindow = 8;
const fileTimeout = 45_000;
const format = { 'no-form': ['没有可填写的 PDF 字段', 'No fillable PDF fields'], 'no-values': ['没有可导出的字段', 'No exportable fields'],
  'password': ['需要打开密码', 'Opening password required'], 'restricted': ['PDF 限制提取内容', 'PDF restricts extraction'],
  'format': ['请选择 PDF、XFDF 或 JSON 文件', 'Choose a PDF, XFDF or JSON file'],
  'file-limit': ['超过单份文件的大小或字段数上限', 'File exceeds the size or field limit'],
  'batch-limit': ['超过本批次的数据上限。移除其他文件后可重试。', 'Batch limit reached. Remove another file to retry.'],
  'timeout': ['读取超时，可以重试。', 'Reading timed out. You can retry.'],
  'unreadable': ['无法读取此文件', 'Could not read this file'] };
const cellStates = { filled: ['有值', 'Filled'], blank: ['空白', 'Blank'], missing: ['无此字段', 'Missing'],
  unavailable: ['不可导出', 'Unavailable'], oversized: ['超出单元格长度', 'Too long'] };
const retryable = new Set(['batch-limit', 'timeout', 'unreadable']);
const normalized = (value) => value.normalize('NFKC').toLocaleLowerCase();
const fileLimit = ['一次最多汇总 120 份文件。', 'Collect up to 120 files at a time.'];
const workbookFailure = ['无法创建 Excel 工作簿，可以重试。', 'Could not create the workbook. You can retry.'];

function responseFileRows(files, available, sequence) {
  return files.slice(0, available).map((file, index) => ({ file, name: file.name, id: sequence + index + 1 }));
}

function fitsBatch(rows, id, result) {
  const names = new Set(result.values.keys());
  let cost = result.cost;
  for (const row of rows) {
    if (row.id === id || !row.result?.values) continue;
    cost += row.result.cost;
    for (const name of row.result.values.keys()) names.add(name);
  }
  return cost <= responseLimits.characters && names.size <= responseLimits.fields;
}

function ResponseFiles({ rows, active, busy, limitReached, add, move, include, remove, inspect, unlocking, unlock, password, prompt, drag, dropRow }) {
  const { t, formatNumber, locale } = useLanguage();
  const input = useRef(null);
  return <>
    <div className="response-intake" onDragOver={(event) => {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault();
    }} onDrop={(event) => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      add([...event.dataTransfer.files]);
    }}>
      <input type="file" hidden ref={input} aria-label={t('选择响应文件', 'Choose response files')} multiple
        accept={formResponseFileAccept}
        onChange={(event) => { add([...event.target.files]); event.target.value = ''; }} />
      <Button icon={FileUp} variant={rows.length ? undefined : 'primary'} disabled={busy} onClick={() => input.current.click()}>
        {t('添加文件', 'Add files')}</Button>
      <span className="muted">{t('可拖入 PDF、XFDF 或 JSON', 'Drop PDF, XFDF or JSON files here')}</span>
    </div>
    {limitReached && <p role="alert" className="error-text">{t(...fileLimit)}</p>}
    {rows.length > 0 && <ol className="response-files" aria-label={t('响应文件', 'Response files')}>
      {rows.map((row, position) => <li key={row.id} className="response-file" draggable={!busy && unlocking !== row.id}
        onDragStart={(event) => drag(event, row.id)} onDragOver={(event) => {
          if (!busy && event.dataTransfer.types.includes('application/x-strata-response')) event.preventDefault();
        }} onDrop={(event) => dropRow(event, position)}>
        <div className="response-file-info">
          <strong dir="auto">{row.name}</strong>
          <span className="muted">{row.file ? sizeLabel(row.file.size, locale) : t('当前 PDF', 'Current PDF')}</span>
          {active?.id === row.id ? <span className="response-file-state working">{t('正在读取', 'Reading')}</span> : row.result?.values ?
            <span className="response-file-state ready">{t('{count} 个已填值', '{count} filled', { count: formatNumber(row.result.answered) })}</span> :
            <span className={'response-file-state' + (row.result?.issue ? ' problem' : '')}>
              {row.result?.incorrect ? t('密码未解锁文件', 'Password did not unlock the file') :
                row.result?.issue ? t(...format[row.result.issue]) : t('等待读取', 'Ready to read')}</span>}
          {Boolean(row.result?.unavailable) && <span className="muted">{t('{count} 个值不可导出',
            '{count} values unavailable', { count: formatNumber(row.result.unavailable) })}</span>}
        </div>
        <div className="response-file-actions">
          {row.result?.values && <label className="response-include"><input type="checkbox"
            aria-label={t('纳入 {name}', 'Include {name}', { name: row.name })} checked={row.included !== false} disabled={busy}
            onChange={(event) => include(row.id, event.target.checked)} />{t('纳入', 'Include')}</label>}
          {row.result?.password && unlocking !== row.id && <Button icon={LockKeyhole} disabled={busy} onClick={() => unlock(row.id)}>
            {row.result.issue === 'restricted' ? t('权限密码', 'Permission password') : t('输入密码', 'Enter password')}</Button>}
          {retryable.has(row.result?.issue) && <IconButton icon={RotateCcw} disabled={busy} onClick={() => inspect([row])}
            label={t('重试 {name}', 'Retry {name}', { name: row.name })} />}
          <IconButton icon={ArrowUp} disabled={busy || position === 0} onClick={() => move(row.id, position - 1)} label={t('上移 {name}', 'Move up {name}', { name: row.name })} />
          <IconButton icon={ArrowDown} disabled={busy || position === rows.length - 1} onClick={() => move(row.id, position + 1)} label={t('下移 {name}', 'Move down {name}', { name: row.name })} />
          <IconButton icon={X} disabled={busy} onClick={() => remove(row.id)} label={t('移除 {name}', 'Remove {name}', { name: row.name })} />
        </div>
        {unlocking === row.id && <form className="response-password" autoComplete="off" onSubmit={(event) => {
          event.preventDefault();
          const pass = password.current.value;
          password.current.value = '';
          unlock(null);
          inspect([row], pass);
        }}>
          <label className="field">{row.result.issue === 'restricted' ? t('权限密码', 'Permissions password') : t('PDF 密码', 'PDF password')}
            <input ref={password} type="password" required spellCheck={false} autoComplete="off" /></label>
          <Button type="submit" disabled={busy}>{t('解锁并读取', 'Unlock and read')}</Button>
          <Button onClick={prompt}>{t('取消', 'Cancel')}</Button>
        </form>}
      </li>)}
    </ol>}
  </>;
}

function PreviewValue({ cell }) {
  const { t } = useLanguage();
  if (cell.state !== 'filled') return <span className={'response-cell-state ' + cell.state}>{t(...cellStates[cell.state])}</span>;
  if (typeof cell.content === 'boolean') return cell.content ? t('已勾选', 'Checked') : t('未勾选', 'Unchecked');
  const value = Array.isArray(cell.content) ? cell.content.join(' · ') : cell.content;
  return value.length > 120 ? <details><summary>{previewPrefix(value, 120)}…</summary><bdi>{value}</bdi></details> : <bdi>{value}</bdi>;
}

function ResponsePreview({ rows, fields, omitted, choose, busy, includeStatus, setIncludeStatus }) {
  const { t, formatNumber } = useLanguage();
  const [query, setQuery] = useState('');
  const [selectionPage, setSelectionPage] = useState(0);
  const [columnPage, setColumnPage] = useState(0);
  const [rowPage, setRowPage] = useState(0);
  const chosen = fields.filter(({ name }) => !omitted.has(name));
  const term = normalized(query.trim());
  const matches = fields.filter(({ name, label }) => normalized(name).includes(term) || normalized(label).includes(term));
  const choiceOffset = Math.min(selectionPage, Math.max(0, Math.floor((matches.length - 1) / choicesWindow) * choicesWindow));
  const columnOffset = Math.min(columnPage, Math.max(0, Math.floor((chosen.length - 1) / columnWindow) * columnWindow));
  const rowOffset = Math.min(rowPage, Math.max(0, Math.floor((rows.length - 1) / rowWindow) * rowWindow));
  const columns = chosen.slice(columnOffset, columnOffset + columnWindow);
  return <div className="response-review">
    <details className="response-columns">
      <summary>{t('选择列', 'Choose columns')} <span className="muted">{formatNumber(chosen.length)} / {formatNumber(fields.length)}</span></summary>
      <label className="searchbox"><Search size={17} aria-hidden="true" /><input value={query}
        aria-label={t('查找表单字段', 'Find response fields')} placeholder={t('查找字段…', 'Find a field…')}
        onChange={(event) => { setQuery(event.target.value); setSelectionPage(0); }} /></label>
      <div className="response-column-actions">
        <Button disabled={busy || !matches.some(({ name }) => omitted.has(name))} onClick={() => choose(matches, true)}>{t('选择结果', 'Select results')}</Button>
        <Button disabled={busy || !matches.some(({ name }) => !omitted.has(name))} onClick={() => choose(matches, false)}>{t('取消选择', 'Deselect results')}</Button>
      </div>
      {matches.length > 0 ? <>
        <div className="response-column-list">{matches.slice(choiceOffset, choiceOffset + choicesWindow).map(({ name, label }) =>
          <label key={name}><input type="checkbox" checked={!omitted.has(name)} disabled={busy}
            aria-label={t('导出字段 {field}', 'Export field {field}', { field: name })} onChange={(event) => choose([{ name }], event.target.checked)} />
            <span>{label}{label !== name && <small>{name}</small>}</span></label>)}</div>
        {matches.length > choicesWindow && <Pagination offset={choiceOffset} total={matches.length} size={choicesWindow}
          countLabel={t('个字段', 'matching fields')} onChange={setSelectionPage} />}
      </> : <p className="muted">{t('没有匹配的字段。', 'No matching fields.')}</p>}
    </details>
    <div className="response-grid-panel">
      {columns.length ? <>
        {columns.length > 1 && <p className="muted response-grid-hint">{t('左右滑动查看这一组字段。', 'Swipe across to see more fields.')}</p>}
        <div className="response-grid" role="region" aria-label={t('工作簿预览表格', 'Workbook preview table')} tabIndex={0}>
          <table><thead><tr><th scope="col">{responseSourceHeading(t('来源文件', 'Source file'), chosen)}</th>{columns.map(({ name, label }) =>
            <th scope="col" key={name}>{label}{label !== name && <small>{name}</small>}</th>)}</tr></thead>
          <tbody>{rows.slice(rowOffset, rowOffset + rowWindow).map((row) => <tr key={row.id}>
            <th scope="row"><bdi>{row.name}</bdi></th>{columns.map(({ name }) => <td key={name}>
              <PreviewValue cell={responseCell(row.result, name)} /></td>)}</tr>)}</tbody></table>
        </div>
        {chosen.length > columnWindow && <Pagination offset={columnOffset} total={chosen.length} size={columnWindow}
          countLabel={t('列', 'columns')} onChange={setColumnPage} />}
        {rows.length > rowWindow && <Pagination offset={rowOffset} total={rows.length} size={rowWindow}
          countLabel={t('份响应', 'responses')} onChange={setRowPage} />}
      </> : <p className="muted">{t('请选择要导出的字段。', 'Select fields to include in the workbook.')}</p>}
      <label className="response-status-option"><input type="checkbox" checked={includeStatus} disabled={busy}
        onChange={(event) => setIncludeStatus(event.target.checked)} />
        <span>{t('包含字段状态工作表', 'Include a field status sheet')}
          <small>{t('记录每份文件中哪些字段是空白、缺失或不可导出。', 'Records blank, missing and unavailable values for each source file.')}</small></span></label>
    </div>
  </div>;
}

export function FormResponsesDialog({ initial, initialFiles = [], sessionSignal, workbookCodec, tableWorkspace, close, report }) {
  const { t, direction, formatNumber } = useLanguage();
  const [rows, setRows] = useState(() => initial ? [{ id: 1, ...initial }] :
    responseFileRows(initialFiles, responseLimits.files, 0));
  const [mode, setMode] = useState('files');
  const [omitted, setOmitted] = useState(() => new Set());
  const [includeStatus, setIncludeStatus] = useState(true);
  const [activity, setActivity] = useState(null);
  const [active, setActive] = useState(null);
  const [unlocking, setUnlocking] = useState(null);
  const [error, setError] = useState(() => !initial && initialFiles.length > responseLimits.files ? { type: 'intake' } : null);
  const [stopped, setStopped] = useState(false);
  const sequence = useRef(rows.length);
  const lifetime = useRef(null);
  const operation = useRef(null);
  const [password, focusPassword] = useFocusRequest();
  const busy = Boolean(activity);
  const ready = useMemo(() => rows.filter(({ result, included }) => result?.values && included !== false), [rows]);
  const fields = useMemo(() => responseColumns(ready), [ready]);
  const selected = fields.filter(({ name }) => !omitted.has(name));
  const pending = rows.filter(({ result }) => !result);
  const attention = rows.filter(({ result }) => result?.issue).length;

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = sessionSignal ? AbortSignal.any([sessionSignal, controller.signal]) : controller.signal;
    return () => controller.abort();
  }, [sessionSignal]);

  function begin(next) {
    const live = lifetime.current;
    if (operation.current || !live || live.aborted) return null;
    const controller = new AbortController();
    const request = { live, controller, signal: AbortSignal.any([live, controller.signal]) };
    operation.current = request;
    setActivity(next); setError(null); setStopped(false);
    return request;
  }

  function finish(request) {
    if (operation.current !== request) return;
    operation.current = null;
    if (!request.live.aborted) { setActive(null); setActivity(null); }
  }

  function add(files) {
    if (operation.current || !files.length) return;
    const available = responseLimits.files - rows.length;
    const added = responseFileRows(files, available, sequence.current);
    sequence.current += added.length;
    setRows([...rows, ...added]);
    setError(files.length > available ? { type: 'intake' } : null);
  }

  function move(id, position) {
    if (busy) return;
    const from = rows.findIndex((row) => row.id === id);
    if (from === -1 || position === from || position < 0 || position >= rows.length) return;
    const next = rows.slice();
    next.splice(position, 0, next.splice(from, 1)[0]);
    setRows(next);
  }

  async function inspect(targets, pass) {
    const request = targets.length && begin('read');
    if (!request) return;
    const { signal, live } = request;
    const reader = createFormResponseReader(workbookCodec.maxText);
    let nextRows = rows;
    try {
      for (const [index, row] of targets.entries()) {
        signal.throwIfAborted();
        setActive({ id: row.id, name: row.name, index, count: targets.length });
        const deadline = AbortSignal.timeout(fileTimeout);
        let result;
        try {
          result = await reader.read(row, pass ?? row.password, AbortSignal.any([signal, deadline]));
          signal.throwIfAborted();
          if (result.values && !fitsBatch(nextRows, row.id, result)) result = { issue: 'batch-limit' };
        } catch {
          signal.throwIfAborted();
          result = { issue: deadline.aborted ? 'timeout' : 'unreadable' };
        }
        nextRows = nextRows.map((item) => item.id === row.id ? { ...item, result } : item);
        setRows(nextRows);
      }
    } catch {
      if (!live.aborted) setStopped(true);
    } finally {
      await reader.close().catch(() => {});
      finish(request);
    }
  }

  function choose(columns, include) {
    setOmitted((current) => {
      const next = new Set(current);
      for (const { name } of columns) {
        if (include) next.delete(name);
        else next.add(name);
      }
      return next;
    });
  }

  async function write(open) {
    const request = ready.length && selected.length && begin('write');
    if (!request) return;
    const { signal } = request;
    const name = t('PDF 表单响应.xlsx', 'PDF form responses.xlsx');
    const names = { source: t('来源文件', 'Source file'), responses: t('表单响应', 'Responses'), status: t('字段状态', 'Field status'),
      states: Object.fromEntries(Object.entries(cellStates).map(([state, labels]) => [state, t(...labels)])) };
    const sheets = responseWorkbookSheets(ready, selected, { names, includeStatus, stringCell: workbookCodec.stringCell, signal });
    const create = async () => (await workbookCodec.write({ name, sheets })).blob;
    try {
      if (open) await tableWorkspace.open(await create(), name, signal);
      else {
        await saveCopy(name, 0, create, signal);
        report(t('已准备 Excel 工作簿。', 'Excel workbook ready.'));
      }
    } catch (issue) {
      if (!signal.aborted) setError({ type: 'workbook', detail: issue.message });
    } finally { finish(request); }
  }

  return <Dialog title={t(...formResponsesTitle)} description={t('把本机表单汇总为 Excel，每份文件一行。', 'Build an Excel workbook on this device with one row per form.')}
    className="form-responses-dialog" dir={direction} wide dismiss={close} active={!tableWorkspace?.visible}>
    {rows.some(({ result }) => result) && <Segmented label={t('响应汇总视图', 'Response collection view')} value={mode} onChange={setMode}
      items={[{ id: 'files', label: t('文件', 'Files'), disabled: busy },
        { id: 'review', label: t('工作簿预览', 'Workbook preview'), disabled: busy || !ready.length }]} />}
    <div hidden={mode !== 'files'}>
      <ResponseFiles rows={rows} active={active} busy={busy} limitReached={error?.type === 'intake'}
        add={add} move={move} unlocking={unlocking} password={password}
        include={(id, included) => setRows(rows.map((row) => row.id === id ? { ...row, included } : row))} inspect={inspect}
        remove={(id) => { if (id === unlocking) setUnlocking(null); setRows(rows.filter((row) => row.id !== id)); }}
        unlock={(id) => { setUnlocking(id); if (id !== null) focusPassword(); }} prompt={() => setUnlocking(null)}
        drag={(event, id) => event.dataTransfer.setData('application/x-strata-response', String(id))}
        dropRow={(event, position) => {
          const id = Number(event.dataTransfer.getData('application/x-strata-response'));
          if (id) { event.preventDefault(); move(id, position); }
        }} />
    </div>
    {(ready.length > 0 || mode === 'review') && <div hidden={mode !== 'review'}>
      <ResponsePreview rows={ready} fields={fields} omitted={omitted} choose={choose} busy={busy}
        includeStatus={includeStatus} setIncludeStatus={setIncludeStatus} />
    </div>}
    {active && <div className="response-progress"><Loader value={active.index} max={active.count}>
      {t('正在读取 {current} / {total}', 'Reading {current} of {total}',
        { current: formatNumber(active.index + 1), total: formatNumber(active.count) })}</Loader>
      <bdi>{active.name}</bdi></div>}
    {activity === 'write' && <Loader>{t('正在生成工作簿…', 'Creating the workbook…')}</Loader>}
    {stopped && <p role="status" className="muted">{t('已停止。已经读完的文件仍可使用。', 'Stopped. Files already read are still available.')}</p>}
    {error?.type === 'workbook' && <div>
      <p role="alert" className="error-text">{t(...workbookFailure)}</p>
      {error.detail && <DiagnosticDetails label={t('技术详情', 'Technical details')} message={error.detail} />}
    </div>}
    {rows.length > 0 && <div className="dialog-actions response-footer">
      <span aria-live="polite">{t('已纳入 {count} 份 · {attention} 份需核对',
        '{count} included · {attention} need attention',
        { count: formatNumber(ready.length), attention: formatNumber(attention) })}</span>
      {activity === 'read' ? <Button onClick={() => operation.current?.controller.abort()}>{t('停止读取', 'Stop reading')}</Button> :
        activity === 'write' ? <Button onClick={() => operation.current?.controller.abort()}>{t('停止导出', 'Stop export')}</Button> :
          mode === 'files' ? <>
            {ready.length > 0 && <Button onClick={() => setMode('review')}>{t('预览工作簿', 'Preview workbook')}</Button>}
            {pending.length > 0 && <Button icon={FileSpreadsheet} variant="primary" onClick={() => inspect(pending)}>{t('读取响应', 'Read responses')}</Button>}
          </> : <>
            {tableWorkspace && !tableWorkspace.hasWorkbook && <Button disabled={!selected.length} onClick={() => write(true)}>{t('在工作区打开', 'Open in workspace')}</Button>}
            <Button icon={ArrowDownToLine} variant="primary" disabled={!selected.length} onClick={() => write(false)}>{t('下载 Excel', 'Download Excel')}</Button>
          </>}
    </div>}
  </Dialog>;
}
