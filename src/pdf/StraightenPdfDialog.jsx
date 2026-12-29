import { isCompositionKey } from '../shared/keyboard.js';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { RecognitionLoader } from './RecognitionLoader.jsx';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, RotateCcw, ScanLine } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, Pagination, useFocusRequest } from '../shared/ui.jsx';
import { normalizeDecimal } from '../shared/locale-number.js';
import { pageSelection, pastePageRange } from './delivery.js';
import { DeliveryComparison } from './DeliveryComparison.jsx';
import { ScanAnglePreview } from './ScanAnglePreview.jsx';
import { detectScanAngles } from './scan-angle.js';
import { scanAngleLimit, scanPageLimit } from './scan-geometry.js';
import { runScanCorrection } from './scan-correction-client.js';
import { usePdfExtractionSource } from './usePdfExtractionSource.js';
import './scan-correction.css';

const pageWindow = 12;
const comparisonLabels = { section: ['核对校正后的 PDF', 'Review the straightened PDF'],
  copy: ['校正副本', 'Straightened copy'], divider: ['对照校正前后', 'Compare before and after straightening'] };

function issueLabel(issue, t) {
  if (issue === 'page-geometry') return t('这页的裁切边界无法校正，保留原样。', 'This page has unusable crop bounds and stays unchanged.');
  if (issue === 'fillable-fields') return t('此页有可填写字段，保留原样。可先制作固定表单副本。',
    'This page has fillable fields and stays unchanged. A fixed form copy can be prepared first.');
  if (issue === 'xfa') return t('这份文件使用 XFA 表单，需使用静态源文件。', 'This document uses an XFA form. Use a static source.');
  return t('此页有暂不支持移动的批注，保留原样。可先制作审阅副本。',
    'This page has annotations that cannot be moved safely and stays unchanged. Prepare a review copy first.');
}

export function StraightenPdfDialog(props) {
  const { direction, t } = useLanguage();
  const [input, setInput] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const encrypted = props.encrypted || props.source.password;
  useEffect(() => {
    if (encrypted) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([props.source.signal, controller.signal]);
    setError('');
    Promise.resolve().then(() => props.loadFile()).then((file) => {
      signal.throwIfAborted(); setInput(file);
    }).catch((issue) => { if (!signal.aborted) setError(issue.message); });
    return () => controller.abort();
  }, [attempt]);
  return <Dialog wide className="straighten-pdf-dialog" dir={direction} title={t('校正扫描倾斜', 'Straighten scanned pages')} dismiss={props.close}
    description={t('逐页检查倾斜角度，在本机生成校正副本，保留原文件。',
      'Review each page angle and create a separate straightened copy on this device. Keep the original file.')}>
    <p className="delivery-filename">{props.filename}</p>
    {encrypted ? <p role="status">{t('请使用未加密的 PDF 生成校正副本。', 'Use an unencrypted PDF to create a straightened copy.')}</p> :
      input ? <ScanCorrectionWorkspace {...props} input={input} /> : error ? <>
        <p role="alert" className="error-text"><FailureMessage failure={error} /></p><Button onClick={() => setAttempt(attempt + 1)}>{t('重试打开', 'Retry opening')}</Button>
      </> : <Loader>{t('正在打开当前 PDF…', 'Opening the current PDF…')}</Loader>}
    {!input && <div className="dialog-actions"><Button onClick={props.close}>{t('关闭', 'Close')}</Button></div>}
  </Dialog>;
}

function AngleField({ angle, change, disabled, inputRef, reportInvalid }) {
  const { locale, t } = useLanguage();
  const format = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false }), [locale]);
  const note = useId();
  const [draft, setDraft] = useState(null);
  const current = draft?.angle === angle ? draft : null;
  function edit(text) {
    const normalized = normalizeDecimal(text, locale);
    const value = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(normalized) ? Number(normalized) : NaN;
    const valid = Math.abs(value) <= scanAngleLimit;
    const original = current?.original ?? angle;
    const next = valid ? Math.round(value * 10) / 10 : original;
    setDraft({ angle: next, original, text, invalid: Boolean(normalized) && !valid });
    reportInvalid(!valid);
    if (next !== angle) change(next);
  }
  function finish() { setDraft(null); reportInvalid(false); }
  return <div className="scan-angle-number">
    <label className="field">{t('校正角度（°）', 'Correction angle (°)')}
      <input ref={inputRef} type="text" maxLength={9} inputMode="decimal" dir="ltr" value={current?.text ?? format.format(angle)} disabled={disabled}
        aria-invalid={current?.invalid || undefined} aria-describedby={current?.invalid ? note : undefined}
        onChange={(event) => edit(event.target.value)} onBlur={finish} onKeyDown={(event) => {
          if (isCompositionKey(event)) return;
          if (event.key !== 'Enter') return;
          event.preventDefault();
          if (!current?.invalid) finish();
        }} />
    </label>
    {current?.invalid && <small id={note} role="status">{t('请输入有效数字。', 'Enter a valid number.')}
      {' '}<bdi dir="ltr"><bdi>{format.format(-scanAngleLimit)}°</bdi>{' – '}<bdi>{format.format(scanAngleLimit)}°</bdi></bdi></small>}
  </div>;
}

function ScanCorrectionWorkspace({ input, source, reader, filename, page, pages, close, report, fixForm, reviewCopy, onReadCopy }) {
  const { locale, formatNumber, t } = useLanguage();
  const integers = useMemo(() => new Intl.NumberFormat(locale, { useGrouping: false }), [locale]);
  const anglesLabel = useMemo(() => new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }), [locale]);
  const stepsLabel = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 1, signDisplay: 'always' }), [locale]);
  const [scope, setScope] = useState(pages > scanPageLimit ? 'current' : 'all');
  const [range, setRange] = useState(() => integers.format(page));
  const [active, setActive] = useState(page);
  const [angles, setAngles] = useState(new Map());
  const [excluded, setExcluded] = useState(new Set());
  const [detected, setDetected] = useState(new Map());
  const [invalidPage, setInvalidPage] = useState(null);
  const [fit, setFit] = useState(true);
  const [grid, setGrid] = useState(true);
  const [scan, setScan] = useState(null);
  const [error, setError] = useState('');
  const [inspectionAttempt, setInspectionAttempt] = useState(0);
  const [sourceAttempt, setSourceAttempt] = useState(0);
  const [progress, setProgress] = useState(null);
  const [output, setOutput] = useState(null);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const task = useRef(null);
  const [previewFocus, focusPreview] = useFocusRequest();
  const [angleFocus, focusAngle] = useFocusRequest();
  const { opened, sourceError, lifetime } = usePdfExtractionSource({ source,
    reader: input === source.file && sourceAttempt === 0 ? reader : undefined, loadFile: () => input, attempt: sourceAttempt });
  const selected = useMemo(() => pageSelection(scope === 'all' ? '1-' + pages : scope === 'current' ? String(page) : range, pages, scanPageLimit),
    [scope, range, page, pages]);
  const selectionKey = selected?.join(',') ?? '';
  const current = selected?.includes(active) ? active : selected?.[0] ?? page;
  const rows = scan?.key === selectionKey && scan.status === 'ready' ? scan.pages : [];
  const entry = rows.find((item) => item.page === current);
  const index = selected?.indexOf(current) ?? 0;
  const offset = Math.max(0, Math.floor(index / pageWindow) * pageWindow);
  const eligible = rows.filter((item) => !item.issue && !excluded.has(item.page));
  const changes = eligible.filter((item) => Math.abs(angles.get(item.page) ?? 0) >= .05).map((item) => [item.page, angles.get(item.page)]);
  const angle = angles.get(current) ?? 0;
  const busy = Boolean(progress || saving);
  const disabled = busy || !entry || Boolean(entry.issue) || excluded.has(current);
  const outputName = filename.replace(/(?:\.straightened)?\.pdf$/i, '') + '.straightened.pdf';

  useEffect(() => {
    if (!selected) { setScan(null); return; }
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    setScan(null);
    setError('');
    const pending = setTimeout(() => {
      runScanCorrection(input, source.file, null, signal, selected).then((result) => {
        if (!signal.aborted) setScan({ ...result, key: selectionKey });
      }).catch((issue) => { if (!signal.aborted) setError(issue.message); });
    }, 180);
    return () => { clearTimeout(pending); controller.abort(); };
  }, [input, selectionKey, inspectionAttempt]);
  useEffect(() => () => task.current?.abort(), []);

  function invalidate() { setOutput(null); setReady(false); setError(''); }
  function changeAngle(value) {
    invalidate(); setAngles((previous) => new Map(previous).set(current, Math.max(-scanAngleLimit, Math.min(scanAngleLimit, value))));
    setDetected((previous) => new Map(previous).set(current, 'manual'));
  }
  function include(number, checked) {
    invalidate(); setExcluded((previous) => { const next = new Set(previous); if (checked) next.delete(number); else next.add(number); return next; });
  }
  async function operate(phase, run) {
    if (task.current || busy || !lifetime.current) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([lifetime.current, controller.signal]);
    task.current = controller;
    setError(''); setProgress(phase === 'detect' ? { phase, done: 0, total: eligible.length } : { phase });
    try { await run(signal); }
    catch (issue) { if (!signal.aborted) setError(issue.message); }
    finally {
      if (task.current === controller) task.current = null;
      if (!source.signal.aborted) setProgress(null);
    }
  }
  function detect() {
    if (!opened || !eligible.length) return;
    invalidate();
    return operate('detect', (signal) => detectScanAngles(opened, eligible.map(({ page }) => page), signal, (result) => {
      if (signal.aborted) return;
      if (result.page === undefined) { setProgress({ ...result, phase: 'detect' }); return; }
      if (result.angle !== null) setAngles((previous) => new Map(previous).set(result.page, result.angle));
      setDetected((previous) => new Map(previous).set(result.page, result.angle === null ? 'uncertain' : result.angle ? 'suggested' : 'level'));
      setProgress({ ...result, phase: 'detect' });
    }));
  }
  function prepare() {
    if (!changes.length) return;
    return operate('write', async (signal) => {
      const result = await runScanCorrection(input, source.file, { angles: changes, fit }, signal, selected, (update) => {
        if (!signal.aborted) setProgress(update);
      });
      signal.throwIfAborted();
      if (result.status !== 'ready') throw new Error(t('无法为这份 PDF 生成校正副本。', 'The PDF could not be straightened.'));
      setOutput(result); setReady(false);
      focusPreview();
    });
  }
  async function download() {
    if (!output || !ready || busy) return;
    setSaving(true); setError('');
    try {
      await saveCopy(outputName, output.file.size, () => output.file, lifetime.current);
      if (!source.signal.aborted) report(t('已下载校正后的 PDF。', 'Downloaded the straightened PDF.'));
    } catch (issue) { if (!source.signal.aborted && issue.name !== 'AbortError') setError(issue.message); }
    finally { if (!source.signal.aborted) setSaving(false); }
  }
  async function readCopy() {
    if (!output || !ready || busy || !onReadCopy) return;
    setSaving(true); setError('');
    try { await onReadCopy(new File([output.file], outputName, { type: 'application/pdf' }), true,
      output.changed.includes(current) ? current : output.changed[0]); }
    catch (issue) { if (!source.signal.aborted) setError(issue.message); }
    finally { if (!source.signal.aborted) setSaving(false); }
  }

  const blocked = scan?.key === selectionKey && scan.status !== 'ready';
  return <>
    <div className="scan-page-scope">
      <label className="field">{t('校正哪些页', 'Pages to straighten')}
        <select disabled={busy} value={scope} onChange={(event) => { invalidate(); setScope(event.target.value); }}>
          <option value="all" disabled={pages > scanPageLimit}>{t('全部页面', 'All pages')}</option>
          <option value="current">{t('当前页（{page}）', 'Current page ({page})', { page: integers.format(page) })}</option>
          <option value="range">{t('指定页码', 'Page range')}</option>
        </select></label>
      {scope === 'range' && <label className="field">{t('页码范围', 'Page range')}
        <input value={range} onPaste={pastePageRange} disabled={busy} dir="ltr"
          placeholder={integers.format(1) + ', ' + integers.format(3) + '–' + integers.format(8)} onChange={(event) => { invalidate(); setRange(event.target.value); }} /></label>}
      <Button icon={ScanLine} disabled={busy || !opened || !eligible.length} onClick={detect}>{t('自动估算所选页角度', 'Detect tilt on selected pages')}</Button>
    </div>
    {!selected && <p role="status" className="muted">{t('请输入有效页码，每次最多校正 1,200 页。', 'Enter valid page numbers, up to 1,200 pages at a time.')}</p>}
    {(sourceError || error) && <div><p role="alert" className="error-text">{sourceError || error}</p>
      {sourceError && <Button onClick={() => setSourceAttempt(sourceAttempt + 1)}>{t('重试页面预览', 'Retry page preview')}</Button>}
      {!scan && !sourceError && <Button onClick={() => setInspectionAttempt(inspectionAttempt + 1)}>{t('重试检查', 'Retry inspection')}</Button>}</div>}
    {selected && !scan && !error && <Loader>{t('正在检查页面…', 'Checking page controls…')}</Loader>}
    {blocked && <p role="status" className="muted">{scan.status === 'too-large' ? t('校正副本支持 128 MiB 以内的 PDF。', 'Straightened copies support PDFs up to 128 MiB.') :
      scan.status === 'signed' ? t('这份 PDF 有数字签名。请使用未签名的源文件进行校正。', 'This PDF has a digital signature. Use the unsigned source for straightening.') :
        t('此文件无法生成校正副本，请继续使用原件。', 'This file cannot be rewritten. The original remains available.')}</p>}
    {rows.length > 0 && <>
      <div className="scan-correction-summary" role="status">{t('{changed} 页有校正 · {available} 页可调整', '{changed} pages adjusted · {available} pages available', {
        changed: formatNumber(changes.length), available: formatNumber(eligible.length),
      })}</div>
      {!output && <div className="scan-correction-layout">
        <nav className="scan-page-list" aria-label={t('校正页面', 'Pages for straightening')}>
          {rows.slice(offset, offset + pageWindow).map((row) => <div key={row.page} className={'scan-page-row' + (row.page === current ? ' current' : '')}>
            <input type="checkbox" disabled={busy || Boolean(row.issue)} checked={!row.issue && !excluded.has(row.page)}
              aria-label={t('校正第 {page} 页', 'Straighten page {page}', { page: integers.format(row.page) })} onChange={(event) => include(row.page, event.target.checked)} />
            <button type="button" disabled={busy} aria-current={row.page === current || undefined} onClick={() => setActive(row.page)}>
              <strong>{t('第 {page} 页', 'Page {page}', { page: integers.format(row.page) })}</strong>
              <span>{row.issue ? t('保留原样', 'Kept unchanged') :
                excluded.has(row.page) ? t('不校正', 'Excluded') : <bdi>{anglesLabel.format(angles.get(row.page) ?? 0)}°</bdi>}</span></button></div>)}
          {rows.length > pageWindow && <Pagination offset={offset} size={pageWindow} total={rows.length}
            onChange={(next) => setActive(rows[next].page)} countLabel={t('页面', 'pages')} />}
        </nav>
        <div className="scan-angle-workspace">
          <div className="scan-angle-toolbar"><h3>{t('第 {page} 页', 'Page {page}', { page: integers.format(current) })}</h3>
            <label className="check-label"><input type="checkbox" checked={grid} onChange={(event) => setGrid(event.target.checked)} />
              {t('对齐参考线', 'Alignment guides')}</label></div>
          {entry?.issue && <p className="scan-correction-note">{issueLabel(entry.issue, t)}
            {entry.issue === 'fillable-fields' && fixForm && <Button onClick={fixForm}>{t('制作固定表单副本', 'Create fixed form copy')}</Button>}
            {entry.issue !== 'fillable-fields' && entry.issue !== 'xfa' && reviewCopy && <Button onClick={reviewCopy}>{t('制作审阅副本', 'Create review copy')}</Button>}</p>}
          <div className="scan-angle-preview">
            <ScanAnglePreview opened={opened} page={current} crop={entry?.crop} angle={entry?.issue || excluded.has(current) ? 0 : angle}
              fit={fit} grid={grid} signal={source.signal} />
          </div>
          <div className="scan-angle-controls">
            <AngleField key={current} angle={angle} change={changeAngle} disabled={disabled} inputRef={angleFocus}
              reportInvalid={(invalid) => setInvalidPage(invalid ? current : null)} />
            <label className="field scan-angle-slider">{t('左右微调', 'Fine adjustment')}
              <input type="range" dir="ltr" min={-scanAngleLimit} max={scanAngleLimit} step="0.1" value={angle} disabled={disabled}
                onChange={(event) => changeAngle(Number(event.target.value))} /></label>
            <div className="button-cluster" dir="ltr">{[-.5, -.1, .1, .5].map((step) => <Button key={step} disabled={disabled}
              aria-label={t('调整 {degrees} 度', 'Adjust {degrees} degrees', { degrees: stepsLabel.format(step) })}
              onClick={() => changeAngle(Math.round((angle + step) * 10) / 10)}><bdi>{stepsLabel.format(step)}°</bdi></Button>)}</div>
            <Button icon={RotateCcw} disabled={disabled || !angle} onClick={() => changeAngle(0)}>{t('还原本页', 'Reset this page')}</Button>
          </div>
          {detected.get(current) === 'uncertain' && <p className="scan-correction-note">{t('未能估算可靠角度，请对照参考线手动调整。',
            'A reliable angle could not be estimated. Use the guides to adjust it manually.')}</p>}
          {detected.get(current) === 'level' && <small className="muted">{t('未检测到明显倾斜，也可以手动微调。', 'No clear tilt was detected. Manual adjustment is available.')}</small>}
        </div>
      </div>}
      <label className="check-label scan-fit-option"><input type="checkbox" checked={fit} disabled={busy} onChange={(event) => { invalidate(); setFit(event.target.checked); }} />
        {t('缩放到原纸张内，完整保留页边', 'Fit the complete page inside the original paper')}</label>
      {!fit && <p className="scan-correction-note">{t('保留原字号时，旋转后超出纸张的边角会被裁切。', 'At the original scale, rotated corners outside the paper are clipped.')}</p>}
      {output && <DeliveryComparison original={input} copy={output.file} reader={input === source.file ? reader : undefined}
        signal={source.signal} initialPage={output.changed.includes(current) ? current : output.changed[0]} pages={pages} ready={setReady}
        labels={comparisonLabels} focusRef={previewFocus} />}
      {output && <Button disabled={saving} onClick={() => {
        if (disabled) setActive(output.changed[0]);
        invalidate(); focusAngle();
      }}>{t('继续调整角度', 'Continue adjusting angles')}</Button>}
    </>}
    {progress && <div className="scan-correction-progress">
      <RecognitionLoader ocrLoad={progress.ocrLoad} value={progress.done} max={progress.total} phase={progress.phase}>{progress.phase === 'detect' ?
        t('正在估算扫描角度… {done} / {total}', 'Estimating scan angles… {done} of {total}', {
          done: formatNumber(progress.done), total: formatNumber(progress.total),
        }) : t('正在生成校正副本…', 'Preparing the straightened copy…')}</RecognitionLoader>
      <Button onClick={() => task.current?.abort()}>{t('停止', 'Stop')}</Button></div>}
    <div className="dialog-actions">
      <Button onClick={close}>{t('关闭', 'Close')}</Button>
      {!output && <Button variant="primary" disabled={busy || current === invalidPage || !changes.length} onClick={prepare}>{t('核对校正副本', 'Review straightened copy')}</Button>}
      {output && onReadCopy && <Button disabled={busy || !ready} onClick={readCopy}>{t('打开校正副本', 'Open straightened copy')}</Button>}
      {output && <Button icon={ArrowDownToLine} variant="primary" disabled={busy || !ready} onClick={download}>{t('下载校正 PDF', 'Download straightened PDF')}</Button>}
    </div>
  </>;
}
