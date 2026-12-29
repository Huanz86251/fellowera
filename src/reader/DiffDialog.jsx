import { useEffect, useRef, useState } from 'react';
import { FileJson, GitCompareArrows } from 'lucide-react';
import { limits, pathLabel } from '../data/json.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Empty, Loader, useFocusRequest } from '../shared/ui.jsx';
import { DuplicateKeyDetails, recordMessage } from './ReaderFeedback.jsx';
import { StructuredDiagnostic } from './StructuredDiagnostic.jsx';
import { branchCount, recordLabel, TypeMark } from './value.jsx';
import './diff.css';

function comparisonError(issue, t, formatNumber, pasted) {
  switch (issue) {
    case 'diff-record': return t('请选择可读取的记录进行比较。', 'Choose a readable record to compare.');
    case 'diff-size': return t('请选择不超过 {size} MiB 的 JSON 对照文件。', 'Choose a JSON comparison file up to {size} MiB.',
      { size: formatNumber(limits.jsonBytes / 1024 ** 2) });
    case 'diff-format': return t('选择 JSONL/NDJSON 文件', 'Choose JSONL/NDJSON file');
    case 'diff-encoding': return t('对照文件须使用有效的 UTF-8 编码。', 'The comparison file must use valid UTF-8 text.');
    case 'json-depth': return recordMessage(issue, t);
    case 'diff-syntax': return pasted ?
      t('草稿不是有效的 JSON。请修正语法后重试。', 'The draft is not valid JSON. Correct its syntax and try again.') :
      t('对照文件不是有效的 JSON。请修正文件或选择另一份文件。', 'The comparison file is not valid JSON. Correct it or choose another file.');
    default: return t('无法比较内容。请重新选择文件或记录。', 'Could not compare the values. Choose the files or records again.');
  }
}

function DifferenceLocation({ item, left, whole, go, t, formatNumber }) {
  const recordOrder = whole && item.type === 'reordered' && item.leftLine === undefined && item.rightLine === undefined;
  const link = item.before && !recordOrder && (!whole || item.leftRow !== undefined);
  const lineLabel = (line) => t('第 {line} 行', 'Line {line}', { line: formatNumber(line) });
  const leftLine = item.leftLine !== undefined && lineLabel(item.leftLine);
  const rightLine = item.rightLine !== undefined && lineLabel(item.rightLine);
  const path = <bdi dir="ltr">{item.label}</bdi>;
  const jump = () => go(whole ? { row: item.leftRow, path: item.path } : { ...left, path: [...left.path, ...item.path] });
  return <>
    {whole && !recordOrder && <span className="diff-location-lines">
      {leftLine && <bdi>{leftLine}</bdi>}{leftLine && rightLine && leftLine !== rightLine && <> ↔ </>}
      {rightLine && leftLine !== rightLine && <bdi>{rightLine}</bdi>}
    </span>}
    {recordOrder ? t('记录顺序', 'Reordered') : link ? <button type="button" onClick={jump}>{path}</button> : path}
    {item.rightLabel && <span className="diff-location-after">↔ <bdi dir="ltr">{item.rightLabel}</bdi></span>}
    {item.match && <span className="diff-location-match"><bdi dir="ltr">{item.match.field} = {item.match.text}</bdi></span>}
    {item.field && <span className="diff-location-match"><bdi dir="ltr">{item.field}</bdi></span>}
  </>;
}

export function DiffDialog({ client, selected, rows, lines = false, fileName, close, go }) {
  const { t, direction, formatNumber, locale } = useLanguage();
  const fileInput = useRef(null);
  const active = useRef(null);
  const [stopButton, focusStop] = useFocusRequest();
  const [retryButton, focusRetry] = useFocusRequest();
  const [source, setSource] = useState(null);
  const [paste, setPaste] = useState('');
  const [resource, setResource] = useState(null);
  const [error, setError] = useState(null);
  const [type, setType] = useState('all');
  const [status, setStatus] = useState('idle');
  const [attempt, setAttempt] = useState(0);
  const [progress, setProgress] = useState(null);
  const [startedAt, setStartedAt] = useState();
  const [branch, setBranch] = useState(false);
  const [scope, setScope] = useState('file');
  const [alignment, setAlignment] = useState(lines ? 'position' : 'auto');
  const [firstRow, secondRow] = rows;
  const comparison = secondRow !== undefined;
  const whole = lines && !comparison && (scope === 'file' || !selected);
  const left = comparison ? { row: firstRow, path: [] } : whole ? { path: [] } : { ...selected, path: branch ? selected?.path ?? [] : [] };
  const right = comparison ? { row: secondRow, path: [] } : undefined;
  const labels = {
    added: t('新增', 'Added'),
    removed: t('移除', 'Removed'),
    changed: t('修改', 'Changed'),
    reordered: t('顺序变化', 'Reordered'),
  };
  const rowLabel = (row) => recordLabel(row, t, formatNumber);
  const leftTitle = left.row === undefined ? fileName : rowLabel(left.row);
  const chooseFile = whole ? t('选择 JSONL/NDJSON 文件', 'Choose JSONL/NDJSON file') :
    t('选择要比较的 JSON 文件', 'Choose a JSON file to compare');
  const format = whole ? 'JSONL' : 'JSON';
  const file = source?.file;
  const pasteTime = source?.time && new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(source.time);
  const pastedTitle = source?.time && <>{t('粘贴的内容', 'Pasted content')} · {format} · <time dateTime={source.time.toISOString()}>{pasteTime}</time></>;
  const rightTitle = comparison ? rowLabel(secondRow) : source?.time ? pastedTitle : file?.name;
  const leftPath = left.path.length > 0 && <> · <bdi dir="ltr">{pathLabel(left.path)}</bdi></>;

  useEffect(() => {
    if (!comparison && !file) return;
    const cancel = () => {
      if (active.current !== cancel) return;
      active.current = null;
      void client.call('cancelOperation').catch(() => {});
    };
    active.current = cancel;
    setStartedAt(performance.now());
    setStatus('running');
    setProgress(null);
    setResource(null);
    setError(null);
    setType('all');
    client.call('diff', { left, right, file, whole, alignment }, (value) => {
      if (active.current === cancel && value.phase) setProgress(value);
    }).then((value) => {
      if (active.current === cancel) setResource(value);
    }, (failure) => {
      if (active.current === cancel && failure.name !== 'AbortError') setError(failure);
    }).finally(() => {
      if (active.current !== cancel) return;
      active.current = null;
      setStatus('idle');
    });
    return cancel;
  }, [client, comparison, whole, file, selected, firstRow, secondRow, branch, attempt, alignment]);

  function stop() {
    if (!active.current) return;
    active.current();
    setStatus('stopped');
    setProgress(null);
    focusRetry();
  }

  function retry() {
    setStatus('running');
    setAttempt((count) => count + 1);
    focusStop();
  }

  function changeScope(event) {
    setScope(event.target.value);
    setSource(null);
    setResource(null);
    setError(null);
    setProgress(null);
    setStatus('idle');
  }

  function comparePaste(event) {
    event.preventDefault();
    if (!paste.trim()) return;
    setSource({ file: new File([paste], whole ? 'pasted.jsonl' : 'pasted.json', {
      type: whole ? 'application/x-ndjson' : 'application/json',
    }), time: new Date() });
  }

  function description(value, other) {
    if (value == null) return t('无', 'Absent');
    const { kind, text } = value;
    if (kind === 'blank') return t('空行', 'Blank line');
    if (kind === 'array' || kind === 'object') return branchCount(value, t, formatNumber);
    const showType = kind === 'string' ? ['number', 'boolean', 'null'].includes(other?.kind) : other?.kind === 'string';
    return <>{showType && <><TypeMark kind={kind} label />{' '}</>}<bdi>{kind === 'string' && text === '' ? '“”' : text}</bdi></>;
  }
  const total = resource ? Object.values(resource.totals).reduce((sum, value) => sum + value, 0) : 0;
  const visibleDifferences = (type === 'all' ? resource?.differences : resource?.byType[type]) ?? [];
  const visibleTotal = type === 'all' ? total : resource?.totals[type] ?? 0;
  const noMatches = total > 0 && visibleTotal === 0;
  const unchecked = resource?.unchecked;
  const partial = unchecked && unchecked.before + unchecked.after > 0;
  const matchField = resource && whole && resource.alignment !== 'position' ? resource.alignment : null;
  const arrayFallback = resource?.arrayPositionFallback;
  const duplicateKeys = resource?.duplicateKeys;
  return <Dialog wide className="structured-dialog diff-dialog" dir={direction} title={t('比较内容差异', 'Compare differences')} dismiss={close}>
    <div className="diff-input">
      <div className="diff-sources">
        {comparison ? <p>{rowLabel(firstRow)} ↔ {rowLabel(secondRow)}</p> : <>
          <p>{t('对照起点', 'Compare from')} · <bdi>{leftTitle}</bdi>{leftPath}</p>
          {lines && selected && <label className="field">{t('范围', 'Scope')}
            <select value={scope} onChange={changeScope}>
              <option value="file">{t('整份文件', 'Entire file')}</option>
              <option value="record">{t('选中的记录', 'Selected record')}</option>
            </select>
          </label>}
          {!whole && selected?.path.length > 0 && <label className="check-label"><input type="checkbox" checked={branch} onChange={(event) => setBranch(event.target.checked)} />
            {t('只比较选中的分支', 'Compare the selected branch')}</label>}
          <div className="diff-choose-file">
            <Button icon={FileJson} onClick={() => fileInput.current.click()}>{chooseFile}</Button>
            <input ref={fileInput} className="sr-only" type="file"
              accept={whole ? '.jsonl,.ndjson,.ldjson,.jsonlines,application/x-ndjson,application/jsonl' : '.json,application/json'}
              aria-label={chooseFile} aria-hidden="true" tabIndex={-1} onChange={(event) => {
                const picked = event.currentTarget.files[0];
                if (picked) setSource({ file: picked });
                event.currentTarget.value = '';
              }} />
            {file && <bdi>{rightTitle}</bdi>}
          </div>
        </>}
        <label className="field">{t('对齐方式', 'Align by')}
          <select value={alignment} onChange={(event) => setAlignment(event.target.value)}>
            <option value="auto">{whole ? t('自动识别唯一字段', 'Unique record key (automatic)') : t('自动', 'Automatic')}</option>
            <option value="position">{whole ? t('行号', 'Line') : t('数组位置', 'Array position')}</option>
          </select>
        </label>
      </div>
      {!comparison && <form className="file-tool-fields" onSubmit={comparePaste}>
        <label className="field">{whole ? t('粘贴 JSONL', 'Paste JSONL') : t('粘贴 JSON', 'Paste JSON')}
          <textarea dir="ltr" rows={3} spellCheck={false} value={paste} onChange={(event) => setPaste(event.target.value)} />
        </label>
        <div><Button type="submit" variant="primary" disabled={!paste.trim()}>{t('开始比较', 'Compare')}</Button></div>
      </form>}
    </div>
    {status === 'running' && <div className="dialog-actions">
      <Loader value={progress?.read === progress?.total ? undefined : progress?.read} max={progress?.total}
        phase={progress?.phase} startedAt={startedAt}>
        {['json-read', 'lines-read', 'records'].includes(progress?.phase) ? t('正在读取文件', 'Reading file') : t('正在比较…', 'Comparing…')}
      </Loader>
      <Button ref={stopButton} onClick={stop}>{t('停止', 'Stop')}</Button>
    </div>}
    {status === 'stopped' && <div className="dialog-actions">
      <p role="status">{t('已停止。', 'Stopped.')}</p>
      <Button ref={retryButton} onClick={retry}>{t('重试', 'Retry')}</Button>
    </div>}
    {error && <div role="alert" className="error-text structured-error">
      <p>{comparisonError(error.issue, t, formatNumber, source?.time)}</p>
      {error.message && (!error.issue || error.issue === 'diff-syntax') && <StructuredDiagnostic message={error.message} />}
    </div>}
    <section className="diff-results" aria-label={resource ? t('比较结果', 'Comparison') : undefined}>
      {duplicateKeys && [
        ['before', t('原始内容', 'Original'), leftTitle],
        ['after', t('对照内容', 'Comparison'), rightTitle],
      ].map(([side, label, title]) => duplicateKeys[side] &&
        <div className="duplicate-key-notice" key={side} role="status" aria-label={label}>
          <p><strong>{label}</strong> · <bdi>{title}</bdi></p>
          <DuplicateKeyDetails duplicates={duplicateKeys[side]} />
        </div>)}
      {matchField && <p className="muted">{t('对齐方式', 'Align by')} · <bdi dir="ltr">{matchField}</bdi></p>}
      {resource?.fallback && <p className="muted">{resource.fallback === 'size' ?
        t('记录数超过唯一字段对齐上限，已改按行号比较。', 'There are too many records for key matching. Compared by line number.') :
        t('未找到可用于两份文件的唯一字段，已按行号比较。', 'No shared unique record field was available. Compared by line number.')}</p>}
      {arrayFallback && <p role="status" className="diff-unreadable">{arrayFallback.count === 1 ?
        t('有一个数组超过唯一字段对齐上限（{limit} 条记录），已按数组位置比较。', 'An array exceeded the key matching limit ({limit} records). Compared that array by position.',
          { limit: formatNumber(arrayFallback.limit) }) :
        t('有 {count} 个数组超过唯一字段对齐上限（{limit} 条记录），这些数组已按位置比较。', '{count} arrays exceeded the key matching limit ({limit} records). Compared those arrays by position.',
          { count: formatNumber(arrayFallback.count), limit: formatNumber(arrayFallback.limit) })}</p>}
      {partial && <p role="status" className="diff-unreadable">{t('原文件有 {before} 行、对照文件有 {after} 行无法核对。', 'Could not check {before} original lines and {after} comparison lines.', {
        before: formatNumber(unchecked.before), after: formatNumber(unchecked.after),
      })}</p>}
      {total ? <>
        <div className="diff-filter" aria-label={t('按差异类型筛选', 'Filter by difference')} role="group">
          {['all', 'added', 'removed', 'changed', ...(resource.totals.reordered ? ['reordered'] : [])].map((item) =>
            <Button key={item} aria-pressed={type === item} className={type === item ? 'active-tool' : ''}
              onClick={() => setType(item)}>{item === 'all' ? t('全部', 'All') : labels[item]} <bdi>{formatNumber(item === 'all' ? total : resource.totals[item])}</bdi></Button>)}
        </div>
        {visibleTotal > visibleDifferences.length && <p className="muted">{t('显示找到的前 {count} 处差异。', 'Showing the first {count} differences.',
          { count: formatNumber(visibleDifferences.length) })}</p>}
        {!noMatches && <div className="diff-grid">
          <table role="table"><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">{t('位置', 'Location')}</th>
            <th scope="col" role="columnheader"><bdi>{leftTitle}</bdi>{leftPath}</th>
            <th scope="col" role="columnheader"><bdi>{rightTitle}</bdi></th></tr></thead>
            <tbody role="rowgroup">{visibleDifferences.map((item) => <tr key={JSON.stringify([item.leftRow, item.rightRow, item.type, item.label])} role="row">
              <th scope="row" role="rowheader">
                <small className={'diff-type diff-' + item.type}>{labels[item.type]}</small>
                <DifferenceLocation item={item} left={left} whole={whole} go={go} t={t} formatNumber={formatNumber} />
              </th>
              <td role="cell">{description(item.before, item.after)}</td><td role="cell">{description(item.after, item.before)}</td>
            </tr>)}</tbody></table>
        </div>}
      </> : null}
      <div aria-live="polite" aria-atomic="true">
        {resource && !total && !partial && <Empty icon={GitCompareArrows} title={t('内容相同', 'The values match')} />}
        {total > 0 && <span className="sr-only">{Object.keys(labels).filter((key) => resource.totals[key])
          .map((key) => labels[key] + ' ' + formatNumber(resource.totals[key])).join(' · ')}</span>}
      </div>
    </section>
    <p role="status" className={noMatches ? 'muted' : 'sr-only'}>{noMatches && t('没有匹配', 'No matches')}</p>
    <div className="dialog-actions"><Button onClick={close}>{t('关闭', 'Close')}</Button></div>
  </Dialog>;
}
