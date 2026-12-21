import { PdfCopyEntry } from './PdfCopyEntry.jsx';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDownToLine, FileStack, Minimize2, Undo2 } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, DiagnosticDetails, Dialog, Loader, sizeLabel, useFocusRequest } from '../shared/ui.jsx';
import { BatchCompressionEntry } from './BatchCompressionEntry.jsx';
import { CompressionDetailRisk, CompressionPhoneTip } from './CompressionAdvice.jsx';
import { balancedCompression, clearerCompression, CompressionSettings, compressionComparisonLabels, compressionEdge, compressionProgressMessage, compressionSaving } from './CompressionSettings.jsx';
import { DeliveryComparison } from './DeliveryComparison.jsx';
import { compressPdf } from './compression-client.js';

import compressionLabels from './compression-labels.json';
import { compressionLimitFromLocation, compressionSizeUnits, compressionTarget } from './compression-target.js';

export function CompressionDialog({ filename, page, pages, source, reader, loadFile, close, report, encrypted }) {
  const language = useLanguage();
  const copy = compressionLabels[language.language] ?? compressionLabels.en;
  const { t, direction, formatNumber, locale } = language;
  const [settings, setSettings] = useState(balancedCompression);
  const [initialLimit] = useState(() => compressionLimitFromLocation(globalThis.location, locale));
  const [targetInput, setTargetInput] = useState(initialLimit?.input ?? '');
  const [targetUnit, setTargetUnit] = useState(initialLimit?.unit ?? 'KB');
  useEffect(() => {
    if (initialLimit && window.location.hash.startsWith('#max=')) {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    }
  }, [initialLimit]);
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);
  const [previous, setPrevious] = useState(null);
  const [warning, focusWarning] = useFocusRequest();
  const summary = useRef(null);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [batchFile, setBatchFile] = useState(null);
  const [gray, setGray] = useState(false);
  const original = useRef(null);
  const task = useRef(null);
  const lifetime = useRef(null);
  const cancelControl = useRef(null);
  const [prepareButton, focusPrepare] = useFocusRequest();
  const targetHelp = useId();
  const targetBytes = compressionTarget(targetInput, targetUnit, locale);
  const invalidTarget = Number.isNaN(targetBytes);
  const outputName = filename.replace(/\.pdf$/i, '') + '.compressed.pdf';
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => { controller.abort(); task.current?.abort(); };
  }, []);

  // The loaded comparison makes the dialog taller. On small screens bring
  // the warning and preview into view together, unless the user moved on.
  useLayoutEffect(() => {
    const note = warning.current;
    if (ready && note && note === document.activeElement) {
      const dialog = note.closest('dialog');
      if (dialog.scrollHeight > dialog.clientHeight) {
        const start = dialog.clientHeight < 570 ? note : summary.current;
        start.scrollIntoView({ block: 'start', behavior: 'instant' });
      }
    }
  }, [ready, warning]);

  function change(next) {
    setSettings(next);
    clearPreparation();
  }

  function clearPreparation() {
    setPrevious(null);
    setResult(null);
    setReady(false);
    setError('');
  }

  async function withSource(run, restoreOnCancel) {
    if (task.current || saving) return;
    const controller = new AbortController();
    const dialogSignal = lifetime.current.signal;
    const signal = AbortSignal.any([source.signal, dialogSignal, controller.signal]);
    task.current = controller;
    setError('');
    setProgress({ phase: 'read' });
    try {
      const file = original.current ?? (encrypted || source.password ? source.file : await loadFile(signal));
      signal.throwIfAborted();
      original.current = file;
      await run(file, signal);
    } catch (issue) {
      if (!signal.aborted) setError(issue.message);
    } finally {
      if (task.current === controller) {
        task.current = null;
        const canceled = cancelControl.current;
        cancelControl.current = null;
        if (!source.signal.aborted && !dialogSignal.aborted) {
          const returnFocus = canceled && canceled.ownerDocument.activeElement === canceled;
          setProgress(null);
          if (returnFocus) restoreOnCancel?.();
        }
      }
    }
  }

  function cancel(event) {
    const controller = task.current;
    if (!controller || controller.signal.aborted) return;
    cancelControl.current = event.currentTarget;
    controller.abort();
  }

  function prepare(next = settings, limit = targetBytes) {
    const edge = compressionEdge(next);
    if (Number.isNaN(edge) || invalidTarget) return;
    if (encrypted || source.password) { setResult({ status: 'encrypted' }); return; }
    return withSource(async (file, signal) => {
      setResult(null);
      setReady(false);
      const outcome = await compressPdf(file, { ...next, edge, targetBytes: limit ?? undefined }, signal, (value) => {
        if (!signal.aborted) setProgress(value);
      });
      setResult({ ...outcome, original: file, targetBytes: limit });
      if (outcome.detailRisk) focusWarning();
    }, focusPrepare);
  }

  function tryClearerCopy() {
    const next = clearerCompression(settings, result.detailRisk);
    setPrevious({ settings, targetInput, result });
    setSettings(next);
    setTargetInput('');
    // A null limit explicitly opts out of the automatic lower-quality trials.
    void prepare(next, null);
  }

  function undoRetry() {
    setSettings(previous.settings);
    setTargetInput(previous.targetInput);
    setError('');
    setReady(false);
    setResult(previous.result);
    setPrevious(null);
    focusWarning();
  }

  function openBatch() {
    return withSource((file) => {
      setResult(null);
      setPrevious(null);
      setBatchFile(new File([file], filename, { type: 'application/pdf', lastModified: file.lastModified }));
    });
  }

  async function download() {
    if (!result?.compressed || !ready || saving) return;
    const signal = AbortSignal.any([source.signal, lifetime.current.signal]);
    setSaving(true);
    try {
      await saveCopy(outputName, result.compressed.size, () => result.compressed, signal);
      if (!signal.aborted) report(t('已下载压缩副本。', 'Downloaded the compressed copy.'));
    } catch (issue) {
      if (!signal.aborted && issue.name !== 'AbortError') setError(issue.message);
    } finally { if (!signal.aborted) setSaving(false); }
  }

  const busy = progress !== null || saving;
  const stats = result?.stats;
  // Keep the selected decimal unit throughout the comparison. A one-byte
  // overrun must not round down to the same displayed size as the target.
  const factor = compressionSizeUnits[targetUnit];
  const amount = result && new Intl.NumberFormat(locale, { maximumFractionDigits: Math.log10(factor) }).format;
  const displaySize = (bytes) => result?.targetBytes ? amount(bytes / factor) + ' ' + targetUnit : sizeLabel(bytes, locale);
  const byteCount = result?.targetBytes && new Intl.NumberFormat(locale, { style: 'unit', unit: 'byte', unitDisplay: 'long' }).format;
  const exactSize = (bytes) => targetUnit === 'B' ? byteCount(bytes) : displaySize(bytes) + ' (' + byteCount(bytes) + ')';
  const targetSize = byteCount ? { limit: exactSize(result.targetBytes),
    actual: exactSize(result.compressed?.size ?? result.original.size) } : null;
  const targetHint = invalidTarget ? (targetUnit === 'B' ?
    t('请输入正整数字节数。', 'Enter a positive whole number of bytes.') :
    t('请输入正数，最多三位小数。', 'Enter a positive size with up to three decimal places.')) :
    targetBytes && settings.quality > 0 ? t('为达到上限，预览可能会尝试降低图像质量及分辨率。',
      'The preview may try lower image quality and resolution to meet the limit.') : null;
  if (gray) return <PdfCopyEntry file={source.file} reader={reader} mode="gray" close={() => setGray(false)} />;
  if (batchFile) return <BatchCompressionEntry initialFile={batchFile} initialSettings={settings} sessionSignal={source.signal} close={close} />;
  return <Dialog className="compress-dialog" wide dir={direction} title={t('压缩 PDF', 'Compress PDF')} dismiss={close}
    description={t('在浏览器里生成较小的副本。下载前可以对照同一页。', 'Make a smaller copy on this device and compare the same page before saving.')}>
    {!result && <CompressionPhoneTip bytes={original.current?.size ?? source.file?.size} />}
    <form onSubmit={(event) => { event.preventDefault(); void prepare(); }}>
      <CompressionSettings settings={settings} change={change} busy={busy} />
      <div className="compress-target">
        <label className="field">
          {t('文件大小上限（可选）', 'Maximum file size (optional)')}
          <input type="text" inputMode={targetUnit === 'B' ? 'numeric' : 'decimal'} dir="ltr" value={targetInput} maxLength={16} disabled={busy}
            aria-invalid={invalidTarget || undefined} aria-describedby={targetHint ? targetHelp : undefined}
            onChange={(event) => { setTargetInput(event.target.value); clearPreparation(); }} />
        </label>
        <label className="field">
          {t('大小单位', 'File size unit')}
          <select value={targetUnit} dir="ltr" disabled={busy} onChange={(event) => { setTargetUnit(event.target.value); clearPreparation(); }}>
            {Object.keys(compressionSizeUnits).map((unit) => <option value={unit} key={unit}>{unit}</option>)}
          </select>
        </label>
      </div>
      {targetHint && <small id={targetHelp} className={invalidTarget ? 'error-text' : 'muted'}>{targetHint}</small>}
      {!result && <div className="compress-start">
        <button ref={prepareButton} type="submit" className="button primary" disabled={busy || invalidTarget || Number.isNaN(compressionEdge(settings))}><Minimize2 size={16} />
          {t('生成压缩预览', 'Prepare preview')}</button>
        {progress && <Button onClick={cancel}>{t('取消压缩', 'Cancel compression')}</Button>}
        {progress && <Loader value={progress.done} max={progress.total} phase={`${progress.attempt ?? 0}-${progress.phase}`}>
          {(progress.attempt ? t('第 {attempt} / {total} 次尝试', 'Attempt {attempt} of {total}', {
            attempt: formatNumber(progress.attempt), total: formatNumber(progress.attempts),
          }) + ' · ' : '') + compressionProgressMessage(progress, language)}</Loader>}
      </div>}
    </form>
    {previous && !progress && <Button className="compression-undo" icon={Undo2} onClick={undoRetry} disabled={saving}>
      {t('撤销', 'Undo')} <bdi aria-hidden="true" dir="ltr">{sizeLabel(previous.result.compressed.size, locale)}</bdi>
    </Button>}
    {error && <div className="error-text" role="alert">
      <p>{t('无法生成或保存压缩副本。', 'Could not prepare or save the compressed copy.')}</p>
      <DiagnosticDetails label={t('技术详情', 'Technical details')} message={error} />
    </div>}
    {result?.status === 'signed' && <p role="status" className="compression-note">
      {t('这份 PDF 包含数字签名。请下载原件来保留签名验证。', 'This PDF has a digital signature. Download the original to retain signature verification.')}</p>}
    {result?.status === 'encrypted' && <p role="status" className="compression-note">
      {t('这份 PDF 受到加密保护，压缩副本适用于未加密的 PDF。', 'Compression is available for unencrypted PDFs. This file is encrypted.')}</p>}
    {result?.status === 'already-within-limit' && <p role="status" className="compression-note">
      {t('原件为 {actual}，符合 {limit} 的大小上限。', 'The original is {actual}, within the limit of {limit}.', targetSize)}</p>}
    {result?.status === 'same' && <p role="status" className="compression-note">{targetSize ?
      t('未生成更小的副本。原件为 {actual}，超出 {limit} 的大小上限。',
        'No smaller copy was made. The original is {actual}, above the limit of {limit}.', targetSize) :
      result.imageFree ? copy.unchanged :
      t('当前设置未缩小文件。可以尝试更小的档位，或继续使用原件。', 'These settings did not reduce file size. Try a smaller preset or keep the original.')}
      {result.imageFree && ' ' + copy.imageFree}</p>}
    {result?.compressed && <>
      <div ref={summary} className="compress-result" aria-live="polite">
        <div><small>{t('原件', 'Original')}</small><strong><bdi dir="ltr">{displaySize(result.original.size)}</bdi></strong></div>
        <div><small>{t('压缩副本', 'Compressed copy')}</small><strong><bdi dir="ltr">{displaySize(result.compressed.size)}</bdi></strong></div>
        <div><small>{t('节省体积', 'Size saved')}</small><strong>
          <bdi dir="ltr">{displaySize(result.original.size - result.compressed.size)}</bdi>
          {' · '}<bdi>{compressionSaving(result.original.size, result.compressed.size, locale)}</bdi></strong></div>
      </div>
      <p className="muted compress-count">
        {stats.packedStreams > 0 && <span>{copy.streams} · {formatNumber(stats.packedStreams)} </span>}
        {stats.sharedPrograms > 0 && <span>{copy.shared} · {formatNumber(stats.sharedPrograms)} </span>}
        {!result.imageFree && <>{stats.compressed === 1 ?
        t('{count} 张图像已压缩', '{count} image compressed', { count: formatNumber(stats.compressed) }) :
        t('{count} 张图像已压缩', '{count} images compressed', { count: formatNumber(stats.compressed) })}
        {' · ' + t('{count} 张降低分辨率', '{count} downsampled', { count: formatNumber(stats.resampled) })}
        {stats.masked > 0 && ' · ' + t('保留蒙版图像：{count}', 'Masked images kept: {count}', { count: formatNumber(stats.masked) })}
        {stats.unsupported > 0 && ' · ' + t('保留不支持的图像：{count}', 'Unsupported images kept: {count}', { count: formatNumber(stats.unsupported) })}</>}
        {result.imageFree && !stats.packedStreams && !stats.sharedPrograms && copy.imageFree}</p>
      {targetSize && <p role="status" className="compression-note" data-over-limit={result.compressed.size > result.targetBytes || undefined}>{result.compressed.size <= result.targetBytes ?
        t('副本为 {actual}，符合 {limit} 的大小上限。', 'The copy is {actual}, within the limit of {limit}.', targetSize) :
        t('试得的最小副本为 {actual}，超出 {limit} 的大小上限。',
          'The smallest copy found is {actual}, above the limit of {limit}.', targetSize)}
        {result.imageFree && result.compressed.size > result.targetBytes && ' ' + copy.imageFree}</p>}
      <CompressionDetailRisk risk={result.detailRisk} focusRef={warning}>
        {!previous && <Button onClick={tryClearerCopy} disabled={busy}>{result.targetBytes ?
          t('取消大小上限，尝试更高清晰度', 'Try higher quality without the size limit') :
          t('尝试更高清晰度', 'Try higher quality')}</Button>}
      </CompressionDetailRisk>
      <DeliveryComparison original={result.original} copy={result.compressed} reader={reader} signal={source.signal} pages={pages}
        initialPage={result.firstPage ?? page} ready={setReady} labels={compressionComparisonLabels} />
    </>}
    <div className="dialog-actions">
      <Button onClick={close}>{t('关闭', 'Close')}</Button>
      {reader && !encrypted && !source.password && <Button disabled={busy} onClick={() => setGray(true)}>{t('灰度', 'Grayscale')} PDF</Button>}
      <Button icon={FileStack} disabled={busy} onClick={openBatch}>{t('添加更多 PDF', 'Add more PDFs')}</Button>
      {result?.compressed && !targetSize && <small className="muted"><bdi dir="ltr">{displaySize(result.compressed.size)}</bdi></small>}
      <Button icon={ArrowDownToLine} variant="primary" disabled={!ready || !result?.compressed || saving} onClick={download}>
        {t('下载压缩 PDF', 'Download compressed PDF')}</Button>
    </div>
  </Dialog>;
}
