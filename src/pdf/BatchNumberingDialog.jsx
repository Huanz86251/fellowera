import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, ArrowDown, ArrowDownToLine, ArrowUp, Eye, FileText, GripVertical, ListOrdered, Pencil, Plus, RotateCcw, X } from 'lucide-react';
import { isPdf, saveCopy } from '../shared/io.js';
import { pastePageRange } from './delivery.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton, Loader, useFocusRequest } from '../shared/ui.jsx';
import { batchNumberingTitle } from './BatchNumberingEntry.jsx';
import { batchNumberingLimits, batchNumberingManifest, batchNumberingRange, defaultBatchNumbering, numberingManifestName, planBatchNumbers } from './batch-numbering.js';
import { writePdfBatchZip } from './compression-archive.js';
import { DeliveryComparison } from './DeliveryComparison.jsx';
import { openRunningLabels } from './running-label-client.js';
import { maxRunningNumber, runningLabelFileLimit } from './running-labels.js';
import { LabelNumberInput, RunningLabelAppearance, runningLabelPositions, runningLabelProblem } from './running-label-ui.jsx';
import './batch-compression.css';
import './running-labels.css';
import './batch-numbering.css';

const dragType = 'application/x-strata-numbering-file';
const labels = { section: ['编号后 PDF 预览', 'Numbered PDF preview'], copy: ['编号后', 'Numbered'],
  region: ['查看编号区域', 'Show number area'],
  divider: ['原件与编号后的对照分界', 'Original and numbered page divider'] };
const fileDrag = (event) => Array.from(event.dataTransfer.types).includes('Files');
const intakeLimit = ['请选择非空文件。每份最多 128 MiB，每批最多 40 份、总计 256 MiB。', 'Choose nonempty files. Use up to 128 MiB per PDF and 40 files or 256 MiB per batch.'];

function admittedNumberingFiles(files, rows) {
  const accepted = [];
  let bytes = rows.reduce((sum, row) => sum + (row.file?.size ?? row.original?.size ?? 0), 0);
  for (const file of files) {
    if (!file.size || file.size > runningLabelFileLimit || rows.length + accepted.length >= batchNumberingLimits.files ||
        bytes + file.size > batchNumberingLimits.inputBytes) continue;
    accepted.push(file);
    bytes += file.size;
  }
  return accepted;
}

function referenceRange({ firstText, lastText }) {
  return firstText === lastText ? firstText : firstText + ' – ' + lastText;
}

function NumberingSettings({ draft, setting, busy, input }) {
  const { t } = useLanguage();
  return <fieldset className="numbering-settings" disabled={busy}>
    <legend>{t('编号样式', 'Numbering')}</legend>
    <div className="numbering-fields">
      <label className="field">{t('前缀', 'Prefix')}<input ref={input} value={draft.prefix} maxLength={64}
        placeholder="CASE-" onChange={(event) => setting('prefix', event.target.value)} /></label>
      <label className="field">{t('后缀', 'Suffix')}<input value={draft.suffix} maxLength={64}
        placeholder="-A" onChange={(event) => setting('suffix', event.target.value)} /></label>
      <LabelNumberInput label={t('起始数字', 'Starting number')} value={draft.first} min={1} max={maxRunningNumber} set={(value) => setting('first', value)} />
      <LabelNumberInput label={t('最少位数', 'Minimum digits')} value={draft.padding} min={3} max={15} set={(value) => setting('padding', value)} />
      <label className="field numbering-position">{t('页面位置', 'Page position')}<select value={draft.position} onChange={(event) => setting('position', Number(event.target.value))}>
        {runningLabelPositions.map((copy, index) => <option key={index} value={index}>{t(...copy)}</option>)}</select></label>
    </div>
    <label className="running-check"><input type="checkbox" checked={draft.skipCovers} onChange={(event) => setting('skipCovers', event.target.checked)} />
      {t('多页文件默认跳过第 1 页', 'Skip page 1 in multi-page files by default')}</label>
    <label className="running-check"><input type="checkbox" checked={draft.rangesInNames} onChange={(event) => setting('rangesInNames', event.target.checked)} />
      {t('文件名附上数字范围', 'Add the numeric range to file names')}</label>
    <RunningLabelAppearance draft={draft} setting={setting} />
  </fieldset>;
}

function NumberingRow({ row, index, total, busy, entry, showRange, skipCovers, focus, drag, move, remove, updateRange, retry }) {
  const { t, formatNumber } = useLanguage();
  const problem = row.scan && runningLabelProblem(t, row.scan, formatNumber);
  return <li className="numbering-row" ref={focus} tabIndex={-1} draggable={!busy}
    onDragStart={(event) => {
      if (busy) return;
      drag.current = row.id;
      event.dataTransfer.setData(dragType, String(row.id));
      event.dataTransfer.effectAllowed = 'move';
    }}
    onDragEnd={() => { drag.current = null; }}
    onDragOver={(event) => {
      if (!busy && drag.current != null && event.dataTransfer.types.includes(dragType)) {
        event.preventDefault(); event.dataTransfer.dropEffect = 'move';
      }
    }}
    onDrop={(event) => {
      if (!busy && drag.current != null && event.dataTransfer.types.includes(dragType)) {
        event.preventDefault(); event.stopPropagation();
        move(drag.current, index); drag.current = null;
      }
    }}>
    <GripVertical className="numbering-grip" size={18} aria-hidden="true" />
    <div className="numbering-file-name">
      <strong><span aria-hidden="true">{formatNumber(index + 1)}. </span><bdi title={row.name}>{row.name}</bdi></strong>
      {row.scan?.status === 'ready' && <span>{t('{count} 页', '{count} pages', { count: formatNumber(row.scan.total) })}
        {row.scan.sequences?.length > 0 && ' · ' + t('更新已有批次编号', 'Replaces existing batch numbers')}</span>}
      {!row.scan && <span>{t('等待检查', 'Waiting to check')}</span>}
      {(problem || row.scan?.status === 'unreadable') && <span className="error-text">{problem || t('无法读取这份 PDF。', 'Could not read this PDF.')}</span>}
    </div>
    <div className="numbering-row-actions">
      {row.scan?.status === 'unreadable' && <IconButton icon={RotateCcw} label={t('重试 {name}', 'Retry {name}', { name: row.name })} disabled={busy} onClick={retry} />}
      <IconButton icon={ArrowUp} label={t('上移 {name}', 'Move up {name}', { name: row.name })} disabled={busy || index === 0} onClick={() => move(row.id, index - 1)} />
      <IconButton icon={ArrowDown} label={t('下移 {name}', 'Move down {name}', { name: row.name })} disabled={busy || index === total - 1} onClick={() => move(row.id, index + 1)} />
      <IconButton icon={X} label={t('移除 {name}', 'Remove {name}', { name: row.name })} disabled={busy} onClick={remove} />
    </div>
    {row.scan?.status === 'ready' && <div className="numbering-row-range">
      <label className="field">{t('页码范围', 'Pages')}<input aria-label={t('编号页码 {name}', 'Pages to number in {name}', { name: row.name })} dir="ltr" disabled={busy}
        value={row.range} onPaste={pastePageRange} placeholder={batchNumberingRange({ ...row, range: '' }, skipCovers)}
        aria-invalid={entry?.error === 'range' || undefined} onChange={(event) => updateRange(event.target.value)} /></label>
      {entry?.error === 'range' && <small className="error-text">{t('请在文件的页码范围内选择，例如 2- 或 1, 3-5。', 'Choose a range in this file, such as 2- or 1, 3-5.')}</small>}
      {showRange && entry?.labels && <output className="numbering-range" dir="auto">{referenceRange(entry)}</output>}
    </div>}
  </li>;
}

export function BatchNumberingDialog({ initial, initialFiles = [], sessionSignal, close, report }) {
  const { t, language, direction, formatNumber } = useLanguage();
  const [rows, setRows] = useState(() => initial ? [{ id: 1, name: initial.name, file: null, original: initial.original, range: '', initial: true }] :
    admittedNumberingFiles(initialFiles, []).map((file, index) => ({ id: index + 1, name: file.name, file, range: '' })));
  const [draft, setDraft] = useState(defaultBatchNumbering);
  const [activity, setActivity] = useState(null), [notice, setNotice] = useState(''), [error, setError] = useState('');
  const [prepared, setPrepared] = useState(null), [view, setView] = useState(null), [previewReady, setPreviewReady] = useState(false);
  const [dragging, setDragging] = useState(false), [descending, setDescending] = useState(false), [moved, setMoved] = useState(null);
  const input = useRef(null), drag = useRef(null), lifetime = useRef(null), operation = useRef(null);
  const sequence = useRef(rows.length);
  const [orderFocus, focusOrder] = useFocusRequest();
  const [settingsInput, focusSettings] = useFocusRequest();
  const [previewRef, focusPreview] = useFocusRequest();
  const plan = useMemo(() => planBatchNumbers(rows, draft), [rows, draft]);
  const busy = Boolean(activity), checking = activity?.kind === 'check', making = activity?.kind === 'prepare';
  const active = prepared?.results.find(({ id }) => id === view?.id);
  const numberArea = useCallback(({ width, height }) => {
    const { vertical, slots } = active.labels;
    const band = Math.min(height, Math.max(55, vertical * 72 / 25.4 + active.effectiveSize * 3));
    return { x: 0, y: slots.slice(0, 3).some(Boolean) ? 0 : height - band, width, height: band };
  }, [active]);
  const pending = rows.filter((row) => !row.scan);
  const validation = {
    settings: t('请检查起始数字、位数和字体设置。', 'Review the start number, minimum digits and text settings.'),
    pages: t('每批最多编号 12,000 页。请缩小页码范围或拆分批次。', 'Number up to 12,000 pages per batch. Reduce the ranges or split the batch.'),
    maximum: t('编号超出 15 位上限。请减小起始数字。', 'The sequence exceeds 15 digits. Choose a smaller start number.'),
  };

  useEffect(() => {
    const controller = new AbortController();
    const signal = sessionSignal ? AbortSignal.any([sessionSignal, controller.signal]) : controller.signal;
    lifetime.current = signal;
    if (rows.length) void checkRows(rows, initial ? 0 : initialFiles.length - rows.length);
    else if (initialFiles.length) setError(t(...intakeLimit));
    return () => {
      if (operation.current?.live === signal) operation.current = null;
      controller.abort();
    };
  }, [sessionSignal]);

  function begin(kind, count = 0) {
    const live = lifetime.current;
    if (operation.current || !live || live.aborted) return null;
    const controller = new AbortController();
    const request = { controller, live, signal: AbortSignal.any([live, controller.signal]) };
    operation.current = request;
    setNotice(''); setError('');
    setActivity({ kind, count, done: 0 });
    return request;
  }

  function end(request) {
    if (operation.current !== request) return;
    operation.current = null;
    if (!request.live.aborted) setActivity(null);
  }

  function change(update) {
    if (operation.current) return;
    update();
    setError(''); setNotice('');
  }

  function rowPatch(id, patch) {
    setRows((current) => current.map((row) => row.id === id ? { ...row, ...patch } : row));
  }

  function setting(key, value) {
    change(() => setDraft((current) => ({ ...current, [key]: value })));
  }

  function move(id, destination) {
    change(() => {
      const origin = rows.findIndex((row) => row.id === id);
      if (origin < 0 || origin === destination) return;
      const ordered = rows.slice();
      const [row] = ordered.splice(origin, 1);
      ordered.splice(destination, 0, row);
      setRows(ordered);
      setMoved(id); focusOrder();
    });
  }

  function sortRows() {
    change(() => {
      const collator = new Intl.Collator(language, { numeric: true, sensitivity: 'base' });
      setRows((items) => items.slice().sort((a, b) => (descending ? -1 : 1) * collator.compare(a.name, b.name)));
      setDescending(!descending);
    });
  }

  async function checkRows(items, rejected = 0) {
    const request = begin('check', items.length);
    if (!request) return;
    const { signal } = request;
    if (rejected) setNotice(t('有 {count} 份空文件或超限文件未加入。', '{count} empty or oversized files were left out.', { count: formatNumber(rejected) }));
    let worker;
    try {
      worker = openRunningLabels(signal);
      for (const [index, row] of items.entries()) {
        let file = row.file;
        setActivity({ kind: 'check', count: items.length, done: index, name: row.name });
        try {
          file ??= await initial.load(signal);
          signal.throwIfAborted();
          const scan = file.size && await isPdf(file) ? await worker.inspect(file, row.original) : { status: 'unreadable' };
          rowPatch(row.id, { file, scan });
        } catch {
          signal.throwIfAborted();
          rowPatch(row.id, { file, scan: { status: 'unreadable' } });
        }
      }
    } catch (issue) {
      if (!request.live.aborted) {
        if (request.controller.signal.aborted) setNotice(t('已停止检查，已选文件仍在列表中。', 'Check stopped. Your files are still in the list.'));
        else setError(issue.message);
      }
    } finally { worker?.close(); end(request); }
  }

  function addFiles(files) {
    if (operation.current || prepared || !files.length) return;
    const added = admittedNumberingFiles(files, rows).map((file) => ({ file, id: ++sequence.current, name: file.name, range: '' }));
    if (added.length) {
      setRows((current) => [...current, ...added]);
      void checkRows(added, files.length - added.length);
    } else {
      setError(t(...intakeLimit));
    }
  }

  function show(result, page = result.selected[0]) {
    setPreviewReady(false);
    setView((current) => ({ id: result.id, page, attempt: (current?.attempt ?? 0) + 1 }));
  }

  async function prepare() {
    const request = plan.valid && begin('prepare', rows.length);
    if (!request) return;
    const { signal } = request;
    const results = [];
    let worker, sourceName = '', outputBytes = 0;
    try {
      worker = openRunningLabels(signal);
      for (const [index, row] of rows.entries()) {
        sourceName = row.name;
        setActivity({ kind: 'prepare', count: rows.length, done: index, name: sourceName });
        const entry = plan.entries.get(row.id);
        const output = await worker.prepare({ file: row.file, original: row.original, settings: entry.labels, selected: entry.selected,
          clearOutside: true, base: document.baseURI });
        if (output.status !== 'ready') throw new Error(runningLabelProblem(t, output, formatNumber) || t('无法为此文件生成编号。', 'Could not number this file.'));
        outputBytes += output.bytes.byteLength;
        if (outputBytes > batchNumberingLimits.inputBytes) throw new Error(t('输出超过 256 MiB，请拆分批次。', 'The output exceeds 256 MiB. Split the batch.'));
        results.push({ ...entry, id: row.id, original: row.file, sourceName, total: row.scan.total,
          blob: new Blob([output.bytes], { type: 'application/pdf' }), sha256: output.sha256, effectiveSize: output.effectiveSize });
      }
      signal.throwIfAborted();
      setPrepared({ results, pages: plan.pages, next: plan.nextText, bytes: outputBytes,
        index: new Blob([batchNumberingManifest(results)], { type: 'text/csv;charset=utf-8' }) });
      show(results[0]); focusPreview();
    } catch (issue) {
      if (!request.live.aborted) {
        if (request.controller.signal.aborted) setNotice(t('已停止生成。文件顺序和编号设置仍在。', 'Preparation stopped. Your file order and settings are still available.'));
        else setError((sourceName ? sourceName + ' · ' : '') + issue.message);
      }
    } finally { worker?.close(); end(request); }
  }

  async function download(kind) {
    const request = previewReady && begin('download');
    if (!request) return;
    const { signal } = request;
    try {
      if (kind === 'zip') {
        await saveCopy('numbered-pdfs.zip', prepared.bytes + prepared.index.size, () => writePdfBatchZip([
          ...prepared.results, { name: numberingManifestName, blob: prepared.index }], signal), signal);
      } else if (kind === 'index') await saveCopy(numberingManifestName, prepared.index.size, () => prepared.index, signal);
      else await saveCopy(active.name, active.blob.size, () => active.blob, signal);
      report(t('已保存编号结果。', 'Saved the numbering result.'));
    } catch (issue) {
      if (!signal.aborted && issue.name !== 'AbortError') setError(issue.message);
    } finally { end(request); }
  }

  function edit() {
    change(() => { setPrepared(null); setView(null); setPreviewReady(false); focusSettings(); });
  }

  return <Dialog wide dir={direction} className="running-label-dialog batch-numbering-dialog" title={t(...batchNumberingTitle)}
    description={t('按文件顺序接续编号。每份 PDF 独立保存，可随整包下载编号清单。', 'Continue one sequence across the files in order. Each PDF stays separate, with a number index in the ZIP.')}
    dismiss={close} onPaste={(event) => {
      if (!event.clipboardData.files.length || prepared || busy) return;
      event.preventDefault(); event.stopPropagation(); addFiles(Array.from(event.clipboardData.files));
    }}>
    {!prepared ? <div className="numbering-setup" onDragOver={(event) => {
      if (!fileDrag(event)) return;
      event.preventDefault(); event.stopPropagation();
      event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
      if (!busy) setDragging(true);
    }} onDragLeave={(event) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
    }} onDrop={(event) => {
      if (!fileDrag(event)) return;
      event.preventDefault(); event.stopPropagation(); setDragging(false); addFiles(Array.from(event.dataTransfer.files));
    }}>
      <section className="numbering-files" aria-label={t('文件顺序', 'File order')}>
        <div className={'batch-intake' + (!rows.length ? ' empty' : '') + (dragging ? ' dragging' : '')}>
          <span className="batch-intake-icon" aria-hidden="true"><ListOrdered size={20} /></span>
          <div><strong>{t('选择或拖入多份 PDF', 'Choose or drop PDFs')}</strong>
            <small>{t('每份 128 MiB · 每批 40 份、共 256 MiB', '128 MiB per PDF · 40 files and 256 MiB per batch')}</small></div>
          <input ref={input} type="file" className="sr-only" multiple tabIndex={-1} aria-label={t('选择编号文件', 'Choose PDFs to number')}
            accept=".pdf,application/pdf" disabled={busy} onChange={(event) => {
              const files = Array.from(event.currentTarget.files); event.currentTarget.value = ''; addFiles(files);
            }} />
          <Button icon={Plus} disabled={busy} onClick={() => input.current.click()}>{t('添加 PDF', 'Add PDFs')}</Button>
        </div>
        {rows.length > 0 && <>
          <div className="numbering-list-heading"><h3>{t('文件顺序', 'File order')}</h3>
            {rows.length > 1 && <Button disabled={busy} onClick={sortRows}>{descending ? t('文件名降序', 'Sort by name Z–A') : t('文件名升序', 'Sort by name A–Z')}</Button>}</div>
          <ol className="numbering-list">{rows.map((row, index) => <NumberingRow key={row.id} row={row} index={index} total={rows.length}
            busy={busy} entry={plan.entries.get(row.id)} showRange={plan.valid} skipCovers={draft.skipCovers}
            focus={moved === row.id ? orderFocus : undefined} drag={drag} move={move}
            remove={() => change(() => setRows((items) => items.filter(({ id }) => id !== row.id)))}
            updateRange={(range) => change(() => rowPatch(row.id, { range }))} retry={() => void checkRows([row])} />)}</ol>
          {!busy && pending.length > 0 && <Button icon={RotateCcw} onClick={() => void checkRows(pending)}>{t('检查剩余文件', 'Check remaining PDFs')}</Button>}
        </>}
      </section>
      <NumberingSettings draft={draft} setting={setting} busy={busy} input={settingsInput} />
    </div> : <div className="numbering-result">
      <div className="numbering-result-tools">
        <label className="field">{t('预览文件', 'Preview file')}<select value={view.id} disabled={busy} onChange={(event) => show(prepared.results.find(({ id }) => id === Number(event.target.value)))}>
          {prepared.results.map((result, index) => <option key={result.id} value={result.id}>{formatNumber(index + 1)}. {result.sourceName}</option>)}</select></label>
        <div className="numbering-preview-pages">
          <Button disabled={busy} onClick={() => show(active)}>{t('首个编号页', 'First numbered page')}</Button>
          <Button disabled={busy || active.selected.length === 1} onClick={() => show(active, active.selected.at(-1))}>{t('最后编号页', 'Last numbered page')}</Button>
        </div>
        <Button icon={Pencil} disabled={busy} onClick={edit}>{t('返回设置', 'Edit batch')}</Button>
      </div>
      <div className="numbering-result-meta"><output className="numbering-range" dir="auto">{referenceRange(active)}</output>
        {active.effectiveSize < draft.size && <span>{t('适配字号 {size} 点', 'Fitted to {size} pt', { size: formatNumber(active.effectiveSize) })}</span>}
        <span>{t('输出文件', 'Output file')} <bdi>{active.name}</bdi></span></div>
      <DeliveryComparison key={view.attempt} original={active.original} copy={active.blob} signal={lifetime.current}
        initialPage={view.page} pages={active.total} ready={setPreviewReady} labels={labels} focusRef={previewRef} region={numberArea} initialSplit={0} />
    </div>}
    {(checking || making) && <div className="numbering-progress">
      <Loader value={activity.done} max={activity.count} progressLabel={t('批次进度', 'Batch progress')}>
        {checking ? t('正在检查 PDF…', 'Checking PDFs…') : t('正在本机生成编号…', 'Numbering on this device…')}</Loader>
      {activity.name && <span dir="auto">{activity.name}</span>}
    </div>}
    {error && <p className="error-text numbering-message" role="alert"><FailureMessage failure={error} /></p>}
    {notice && <p className="muted numbering-message" role="status">{notice}</p>}
    {!prepared && rows.length > 0 && validation[plan.error] && <p className="error-text numbering-message" role="status">{validation[plan.error]}</p>}
    <div className="dialog-actions numbering-actions">
      {prepared && <div className="numbering-totals" role="status">{t('{files} 份 PDF · {pages} 页已编号', '{files} PDFs · {pages} pages numbered',
        { files: formatNumber(prepared.results.length), pages: formatNumber(prepared.pages) })}
        {prepared.next && <span>{t('下一批从', 'Next reference')} <bdi>{prepared.next}</bdi></span>}</div>}
      {checking || making ? <Button onClick={() => operation.current?.controller.abort()}>{checking ? t('停止检查', 'Stop checking') : t('停止生成', 'Stop preparing')}</Button> :
        <Button disabled={busy} onClick={close}>{t('关闭', 'Close')}</Button>}
      {prepared ? <>
        <Button icon={ArrowDownToLine} disabled={!previewReady || busy} onClick={() => void download('file')}>{t('下载当前 PDF', 'Download this PDF')}</Button>
        <Button disabled={!previewReady || busy} onClick={() => void download('index')}>{t('下载编号清单', 'Download index')}</Button>
        <Button icon={Archive} variant="primary" disabled={!previewReady || busy} onClick={() => void download('zip')}>{t('下载 PDF 整包', 'Download ZIP')}</Button>
      </> : <Button icon={Eye} variant="primary" disabled={busy || !plan.valid} onClick={() => void prepare()}>{t('生成并预览', 'Prepare and preview')}</Button>}
    </div>
  </Dialog>;
}
