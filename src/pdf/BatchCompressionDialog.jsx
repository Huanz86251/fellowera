import { useEffect, useRef, useState } from 'react';
import { Archive, ArrowDownToLine, FileStack, FileText, GitCompareArrows, Minimize2, Plus, RotateCcw, X } from 'lucide-react';
import { isPdf, saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, DiagnosticDetails, Dialog, IconButton, Loader, WaitProgress, sizeLabel, useFocusRequest } from '../shared/ui.jsx';
import { siteBrand } from '../shared/site-name.js';
import { batchCompressionLimits } from './compression-target.js';
import { batchCompressionTitle } from './tool-catalog.js';
import { CompressionDetailRisk, CompressionPhoneTip, CompressionRiskTotal } from './CompressionAdvice.jsx';
import { balancedCompression, CompressionSettings, compressionComparisonLabels, compressionEdge, compressionProgressMessage, compressionSaving } from './CompressionSettings.jsx';
import { DeliveryComparison } from './DeliveryComparison.jsx';
import { compressPdf } from './compression-client.js';
import { canKeepPdfOriginal, pdfBatchEntries, pdfCompressionName, writePdfBatchZip } from './compression-archive.js';
import compressionLabels from './compression-labels.json';
import './batch-compression.css';

const { maxFiles, maxFileBytes, maxBatchBytes } = batchCompressionLimits;
const fileDrag = (event) => Array.from(event.dataTransfer.types).includes('Files');
const optionalPreview = () => {};

function fileStatus(t, language, active, saving, outcome, error) {
  if (active) return t('正在压缩', 'Compressing');
  if (saving) return t('缩小了 {percent}', '{percent} smaller', { percent: saving });
  if (outcome?.status === 'same') return (compressionLabels[language] ?? compressionLabels.en).unchanged;
  if (outcome?.status === 'encrypted') return t('有密码保护', 'Password protected');
  if (outcome?.status === 'signed') return t('含数字签名', 'Digitally signed');
  return error ? t('需要处理', 'Needs attention') : t('待处理', 'Ready');
}

function BatchFeedback({ notice, oneFileLimit }) {
  const { t, formatNumber } = useLanguage();
  const { initial, invalid, tooLarge, exceedsBatch, failure, details } = notice;
  return <div className="batch-feedback error-text" role="alert">
    {initial && <p>{t('当前 PDF 为空或超过 {size}。请选择其他 PDF。',
      'The current PDF is empty or larger than {size}. Choose another PDF.', { size: oneFileLimit })}</p>}
    {invalid > 0 && <p>{t('已跳过非 PDF 或无法读取的文件（{count} 份）。',
      'Skipped non-PDF or unreadable files ({count}).', { count: formatNumber(invalid) })}</p>}
    {tooLarge > 0 && <p>{t('已跳过空文件或超大的文件（{count} 份）。每份最多 {size}。',
      'Skipped empty or oversized files ({count}). The limit is {size} per file.', { count: formatNumber(tooLarge), size: oneFileLimit })}</p>}
    {exceedsBatch > 0 && <p>{t('已跳过超过批次限额的文件（{count} 份）。',
      'Skipped files that exceeded the batch limits ({count}).', { count: formatNumber(exceedsBatch) })}</p>}
    {failure && <p>{failure === 'intake' ? t('无法添加这些文件。', 'Could not add these files.') :
      t('无法保存压缩结果。', 'Could not save the compression results.')}</p>}
    {details && <DiagnosticDetails label={t('技术详情', 'Technical details')} message={details} />}
  </div>;
}

function FileRow({ row, active, previewing, outdated, busy, compare, retry, download, remove, canRetry }) {
  const { t, locale, language } = useLanguage();
  const { file, outcome, error } = row;
  const compressed = outcome?.compressed;
  const saving = compressed && compressionSaving(file.size, compressed.size, locale);
  const name = file.name;
  return <li className={'batch-file' + (previewing ? ' selected' : '')}>
    <FileText className="batch-file-icon" size={19} aria-hidden="true" />
    <div className="batch-file-description">
      <strong dir="auto" title={name}>{name}</strong>
      <span className="batch-file-sizes" dir="ltr">{sizeLabel(file.size, locale)}{compressed && <> <span aria-hidden="true">→</span>
        <span className="sr-only">{t('压缩后', 'Compressed to')}</span> {sizeLabel(compressed.size, locale)}</>}</span>
      {compressed && <CompressionDetailRisk risk={outcome.detailRisk} compact />}
      {outdated && <small className="muted">{t('使用上次设置', 'Previous settings')}</small>}
      {error && <div className="batch-file-error">
        <small>{outcome ? t('重试失败。上次结果仍可下载。', 'Retry failed. The previous result is still available.') :
          t('无法读取或压缩这份 PDF。', 'Could not read or compress this PDF.')}</small>
        <DiagnosticDetails label={t('技术详情', 'Technical details')} message={error} />
      </div>}
    </div>
    <span className={'batch-file-status ' + (active ? 'working' : compressed ? 'smaller' : error ? 'problem' : '')}>
      {fileStatus(t, language, active, saving, outcome, error)}</span>
    <div className="batch-file-actions">
      {compressed && <Button icon={GitCompareArrows} aria-label={t('对照 {name}', 'Compare {name}', { name })} aria-expanded={previewing}
        disabled={busy} onClick={compare}>{t('对照页面', 'Compare pages')}</Button>}
      {error && <IconButton icon={RotateCcw} label={t('重试 {name}', 'Retry {name}', { name })} disabled={busy || !canRetry} onClick={retry} />}
      {outcome && <IconButton icon={ArrowDownToLine} disabled={busy} label={compressed ?
        t('下载压缩版 {name}', 'Download compressed {name}', { name }) :
        t('下载原件 {name}', 'Download original {name}', { name })} onClick={download} />}
      <IconButton icon={X} label={t('移除 {name}', 'Remove {name}', { name })} disabled={busy} onClick={remove} />
    </div>
  </li>;
}

export function BatchCompressionDialog({ initialFile, initialFiles, initialSettings = balancedCompression, sessionSignal, close }) {
  const language = useLanguage();
  const { t, direction, locale, formatNumber } = language;
  const oneFileLimit = sizeLabel(maxFileBytes, locale, { exact: true });
  const batchSizeLimit = sizeLabel(maxBatchBytes, locale, { exact: true });
  const initialFits = initialFile && initialFile.size > 0 && initialFile.size <= maxFileBytes;
  const [rows, setRows] = useState(() => initialFits ? [{ id: 1, file: initialFile }] : []);
  const [settings, setSettings] = useState(initialSettings);
  const edge = compressionEdge(settings);
  const validSettings = !Number.isNaN(edge);
  const [includeOriginals, setIncludeOriginals] = useState(true);
  const [activity, setActivity] = useState(null);
  const [progress, setProgress] = useState(null);
  const [previewId, setPreviewId] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [notice, setNotice] = useState(() => initialFile && !initialFits ? { initial: true } : null);
  const input = useRef(null);
  const settingsForm = useRef(null);
  const lifetime = useRef(null);
  const operation = useRef(null);
  const sequence = useRef(initialFits ? 1 : 0);
  const compareButton = useRef(null);
  const [previewFocus, focusPreview] = useFocusRequest();

  useEffect(() => {
    const controller = new AbortController();
    const live = sessionSignal ? AbortSignal.any([sessionSignal, controller.signal]) : controller.signal;
    lifetime.current = live;
    if (initialFiles?.length) void addFiles(initialFiles);
    return () => {
      controller.abort();
      if (operation.current?.live === live) operation.current = null;
    };
  }, [sessionSignal, initialFiles]);

  const busy = Boolean(activity);
  const inputBytes = rows.reduce((sum, row) => sum + row.file.size, 0);
  const copies = rows.filter(({ outcome }) => outcome?.compressed);
  const saved = copies.reduce((sum, { file, outcome }) => sum + file.size - outcome.compressed.size, 0);
  const archive = pdfBatchEntries(rows, includeOriginals);
  const preview = copies.find(({ id }) => id === previewId);
  const originalsAvailable = rows.some(({ outcome }) => canKeepPdfOriginal(outcome?.status));
  const targets = rows.filter(({ outcome, error, applied, unchangedWith }) => {
    if (!outcome) return !error;
    return (outcome.compressed || outcome.status === 'same') && applied !== settings && unchangedWith !== settings;
  });

  function begin(type) {
    const live = lifetime.current;
    if (operation.current || !live || live.aborted) return null;
    const controller = new AbortController();
    const request = { controller, live, signal: AbortSignal.any([live, controller.signal]) };
    operation.current = request;
    setActivity(type);
    setNotice(null);
    return request;
  }

  function finish(request) {
    if (operation.current !== request) return;
    operation.current = null;
    if (!request.live.aborted) setActivity(null);
  }

  async function addFiles(files) {
    const active = operation.current;
    if (active?.intake && !active.signal.aborted) {
      active.intake.push(files);
      return;
    }
    const request = begin('intake');
    if (!request) return;
    const { signal } = request;
    request.intake = [files];
    const accepted = [];
    let bytes = inputBytes;
    let invalid = 0, tooLarge = 0, exceedsBatch = 0;
    try {
      // Pasted and dropped inputs can arrive while an earlier file header is being read.
      for (const batch of request.intake) {
        for (const file of batch) {
          if (!file.size || file.size > maxFileBytes) { tooLarge++; continue; }
          if (rows.length + accepted.length >= maxFiles || bytes + file.size > maxBatchBytes) { exceedsBatch++; continue; }
          let pdf;
          try { pdf = await isPdf(file); } catch { pdf = false; }
          signal.throwIfAborted();
          if (!pdf) { invalid++; continue; }
          accepted.push({ file, id: ++sequence.current });
          bytes += file.size;
        }
      }
      if (accepted.length) setRows((current) => [...current, ...accepted]);
      if (invalid || tooLarge || exceedsBatch) setNotice({ invalid, tooLarge, exceedsBatch });
    } catch (issue) { if (!signal.aborted) setNotice({ failure: 'intake', details: issue.message }); }
    finally { finish(request); }
  }

  function updateRow(id, patch) {
    setRows((current) => current.map((row) => row.id === id ? { ...row, ...patch } : row));
  }

  async function run(selected) {
    const request = selected.length && validSettings && settingsForm.current.reportValidity() && begin('compression');
    if (!request) return;
    const { signal } = request;
    setStopped(false);
    setPreviewId(null);
    try {
      for (const [index, row] of selected.entries()) {
        signal.throwIfAborted();
        const state = { id: row.id, index, total: selected.length };
        setProgress({ ...state, step: { phase: 'read' } });
        try {
          const outcome = await compressPdf(row.file, { ...settings, edge }, signal, (step) => {
            if (!signal.aborted) setProgress({ ...state, step });
          });
          if (outcome.status === 'same' && row.outcome?.compressed) {
            updateRow(row.id, { unchangedWith: settings, error: '' });
          } else {
            updateRow(row.id, { outcome, applied: settings, unchangedWith: null, error: '' });
          }
        } catch (issue) {
          signal.throwIfAborted();
          updateRow(row.id, { error: issue.message || 'Compression failed.' });
        }
      }
    } catch {
      if (!request.live.aborted) setStopped(true);
    } finally {
      if (!request.live.aborted) setProgress(null);
      finish(request);
    }
  }

  async function save(row) {
    const zip = !row;
    const request = begin(zip ? 'archive' : 'download');
    if (!request) return;
    const { signal } = request;
    try {
      if (zip) {
        const size = archive.reduce((sum, { blob }) => sum + blob.size, 0);
        await saveCopy(siteBrand + '-compressed-pdfs.zip', size, () => {
          setProgress({ index: 0, total: archive.length });
          return writePdfBatchZip(archive, signal, (index) => {
            if (!signal.aborted) setProgress({ index, total: archive.length });
          });
        }, signal);
      } else {
        const { file, outcome } = row;
        const blob = outcome.compressed ?? file;
        await saveCopy(pdfCompressionName(file.name, Boolean(outcome.compressed)), blob.size, () => blob, signal);
      }
      if (!signal.aborted) setNotice({ downloaded: true });
    } catch (issue) { if (!signal.aborted && issue.name !== 'AbortError') setNotice({ failure: 'save', details: issue.message }); }
    finally {
      if (zip && !request.live.aborted) setProgress(null);
      finish(request);
    }
  }

  function closePreview() {
    setPreviewId(null);
    compareButton.current?.focus();
  }

  const count = formatNumber(rows.length);
  const targetCount = formatNumber(targets.length);
  return <Dialog wide dir={direction} className="batch-compression-dialog" title={t(...batchCompressionTitle)} dismiss={close}
    description={t('在本机逐份生成较小的副本，核对后可以单独下载或打包。', 'Make smaller copies on this device, review them, then download individual PDFs or a ZIP.')}
    onPaste={(event) => {
      if (!event.clipboardData.files.length) return;
      event.preventDefault();
      void addFiles(Array.from(event.clipboardData.files));
    }}>
    <div className="batch-compression-content" onDragOver={(event) => {
      if (fileDrag(event)) { event.preventDefault(); if (!busy || activity === 'intake') setDragging(true); }
    }} onDragLeave={(event) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
    }} onDrop={(event) => {
      if (!fileDrag(event)) return;
      event.preventDefault();
      setDragging(false);
      void addFiles(Array.from(event.dataTransfer.files));
    }}>
      <input ref={input} type="file" className="sr-only" tabIndex={-1} multiple accept=".pdf,application/pdf"
        aria-label={t('选择多份 PDF', 'Choose PDFs')} disabled={busy} onChange={(event) => {
          const files = Array.from(event.currentTarget.files);
          event.currentTarget.value = '';
          if (files.length) void addFiles(files);
        }} />
      <div className={'batch-intake' + (!rows.length ? ' empty' : '') + (dragging ? ' dragging' : '')}>
        <span className="batch-intake-icon"><FileStack size={22} aria-hidden="true" /></span>
        <div>
          <strong>{rows.length ? (rows.length === 1 ? t('{count} 份 PDF', '{count} PDF', { count }) :
            t('{count} 份 PDF', '{count} PDFs', { count })) :
            t('把多份 PDF 拖到这里', 'Drop PDFs here')}</strong>
          <small>{rows.length ? <bdi dir="ltr">{sizeLabel(inputBytes, locale)} / {batchSizeLimit}</bdi> :
            t('最多 {count} 份，每份 {each}，合计 {total}。',
              'Up to {count} files, {each} each, {total} total.',
              { count: formatNumber(maxFiles), each: oneFileLimit, total: batchSizeLimit })}</small>
        </div>
        <Button icon={Plus} variant={rows.length ? '' : 'primary'} disabled={busy || rows.length >= maxFiles || inputBytes >= maxBatchBytes}
          onClick={() => input.current.click()}>{rows.length ? t('添加 PDF', 'Add PDFs') : t('选择多份 PDF', 'Choose PDFs')}</Button>
      </div>
      <CompressionPhoneTip batch bytes={inputBytes} />
      {activity === 'intake' && <Loader>{t('正在检查文件…', 'Checking files…')}</Loader>}
      {rows.length > 0 && <>
        <form ref={settingsForm} onSubmit={(event) => { event.preventDefault(); void run(targets); }}>
          <CompressionSettings settings={settings} change={setSettings} busy={busy} />
        </form>
        <ul className="batch-files" aria-label={t('待压缩的文件和结果', 'PDF files and results')}>
          {rows.map((row) => <FileRow key={row.id} row={row} active={progress?.id === row.id} previewing={previewId === row.id}
            outdated={row.outcome?.compressed && row.applied !== settings} busy={busy} canRetry={validSettings}
            compare={(event) => {
              if (row.id === previewId) { closePreview(); return; }
              compareButton.current = event.currentTarget;
              setPreviewId(row.id);
              focusPreview();
            }} retry={() => run([row])} download={() => save(row)} remove={() => {
              if (previewId === row.id) setPreviewId(null);
              setRows((current) => current.filter(({ id }) => id !== row.id));
            }} />)}
        </ul>
      </>}
      {preview && <div className="batch-comparison">
        <div className="batch-comparison-heading">
          <h3 dir="auto" title={preview.file.name}>{preview.file.name}</h3>
          <IconButton icon={X} label={t('关闭对照', 'Close comparison')} onClick={closePreview} />
        </div>
        <CompressionDetailRisk risk={preview.outcome.detailRisk} />
        <DeliveryComparison key={preview.id} original={preview.file} copy={preview.outcome.compressed} signal={lifetime.current}
          pages={preview.outcome.pages} initialPage={preview.outcome.firstPage ?? 1} focusRef={previewFocus}
          ready={optionalPreview} labels={compressionComparisonLabels} />
      </div>}
      {notice && !notice.downloaded && <BatchFeedback notice={notice} oneFileLimit={oneFileLimit} />}
    </div>
    <div className="batch-footer">
      {activity === 'compression' && progress && <div className="batch-progress">
        <strong role="status">{t('正在处理第 {index} / {count} 份', 'Processing file {index} of {count}',
          { index: formatNumber(progress.index + 1), count: formatNumber(progress.total) })}</strong>
        <WaitProgress value={progress.index} max={progress.total} label={t('已处理文件数', 'Files processed')} />
        <small>{compressionProgressMessage(progress.step, language)}</small>
      </div>}
      {activity === 'archive' && <Loader value={progress?.index} max={progress?.total} progressLabel={t('已处理文件数', 'Files processed')}>
          {t('正在准备 ZIP…', 'Preparing ZIP…')}</Loader>}
      {stopped && !busy && <p role="status">{t('已停止。已完成的结果仍可下载。', 'Stopped. Finished results are still available.')}</p>}
      {!busy && <CompressionRiskTotal files={copies.filter(({ outcome }) => outcome.detailRisk)} />}
      {originalsAvailable && <label className="check-label batch-originals">
        <input type="checkbox" checked={includeOriginals} disabled={busy} onChange={(event) => setIncludeOriginals(event.target.checked)} />
        {t('在 ZIP 中包含保留的原件', 'Include kept originals in the ZIP')}
      </label>}
      {rows.length > 0 && <div className="batch-downloads">
        <span className="batch-total" role="status">
          {notice?.downloaded && <>{t('已下载到本机。', 'Downloaded to this device.')}<br /></>}
          {archive.length ?
          t('{count} 份可打包 · 节省 {size}', '{count} in ZIP · {size} saved',
            { count: formatNumber(archive.length), size: sizeLabel(saved, locale) }) :
          targets.length ? t('完成后可单独下载或打包', 'Downloads appear after processing') :
            t('没有可打包的文件', 'No files selected for the ZIP')}</span>
        <div className="batch-actions">
          {(activity === 'compression' || activity === 'archive') && <Button onClick={() => operation.current?.controller.abort()}>
            {activity === 'archive' ? t('取消打包', 'Cancel ZIP') : t('停止压缩', 'Stop compression')}</Button>}
          {targets.length > 0 && <Button icon={Minimize2} variant={archive.length ? '' : 'primary'} disabled={busy || !validSettings} onClick={() => run(targets)}>
            {targets.length === 1 ? t('压缩 {count} 份 PDF', 'Compress {count} PDF', { count: targetCount }) :
              t('压缩 {count} 份 PDF', 'Compress {count} PDFs', { count: targetCount })}</Button>}
          <Button icon={Archive} variant={archive.length ? 'primary' : ''} disabled={busy || !archive.length} onClick={() => save()}>
            {activity === 'archive' ? t('正在打包…', 'Preparing ZIP…') : t('下载 ZIP', 'Download ZIP')}</Button>
        </div>
      </div>}
    </div>
  </Dialog>;
}
