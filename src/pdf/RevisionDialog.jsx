import { FailureMessage } from '../shared/FailureMessage.jsx';
import { RecognitionLoader } from './RecognitionLoader.jsx';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDownUp, FileText, GitCompareArrows, Upload } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { pastePageRange } from './delivery.js';
import { Button, Dialog, Loader, sizeLabel } from '../shared/ui.jsx';
import { downloadBlob, isPdf } from '../shared/io.js';
import { startPdf } from './engine.js';
import { readerPdfByteLimit } from './engine-limits.js';
import { adjustRevisionPair, comparePdfRevisions, revisionPageLimit, revisionPages } from './revision-analysis.js';
import { RevisionResults } from './RevisionResults.jsx';
import { OcrLanguage } from './OcrLanguage.jsx';
import { defaultOcrLanguage } from './ocr-languages.js';
import { reportFindings } from './revision-findings.js';
import { revisionReportLabels } from './revision-report-labels.js';
import { exportRevisionReport } from './revision-report-client.js';
import './revisions.css';

function useRevisionFile(entry, source, loadFile) {
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!entry) return undefined;
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    let reader;
    const stop = () => reader?.close();
    signal.addEventListener('abort', stop, { once: true });
    const update = (value) => { if (!signal.aborted) setState({ entry, ...value }); };
    (async () => {
      const file = entry.current ? new File([await loadFile()], entry.name, { type: 'application/pdf' }) : entry.file;
      signal.throwIfAborted();
      if (!await isPdf(file)) { update({ error: 'invalid' }); return; }
      signal.throwIfAborted();
      if (!file.size || file.size > readerPdfByteLimit) { update({ error: 'size' }); return; }
      reader = startPdf(file, signal, (submit, retry) => {
        if ((entry.current || entry.fromCurrent) && source.password && !retry) submit(source.password);
        else update({ password: { submit, retry } });
      });
      const info = await reader.info;
      update({ reader, info });
    })().catch((issue) => {
      stop();
      update({ error: issue?.name === 'InvalidPDFException' ? 'invalid' : 'unreadable' });
    });
    return () => { controller.abort(); signal.removeEventListener('abort', stop); };
  }, [entry, source.signal]);
  return state?.entry === entry ? state : null;
}

function RevisionFile({ slot, entry, opened, choose, range, updateRange, disabled }) {
  const { t, locale, direction, formatNumber } = useLanguage();
  const input = useRef(null);
  const id = useId();
  const headingId = id + '-version';
  const actionId = id + '-action';
  const failureId = id + '-file-error';
  const rangeId = id + '-range';
  const rangeErrorId = id + '-range-error';
  const [password, setPassword] = useState('');
  const [dragging, setDragging] = useState(false);
  const earlier = slot === 'earlier';
  const label = earlier ? t('较早版本', 'Earlier') : t('修订版本', 'Revised');
  const total = opened?.info?.total;
  const selected = total && revisionPages(range, total);
  const failure = opened?.error;
  const fileAction = entry && !failure ? t('替换', 'Replace') : t('选择 PDF', 'Choose PDF');
  const example = direction === 'rtl' ? '\u20661-10, 15\u2069' : '1-10, 15';
  const openError = failure === 'invalid' ? t('该文件不是完整有效的 PDF。请选择其他 PDF。',
    'The file is not a complete, valid PDF. Choose another PDF.') : failure === 'size' ?
    t('当前 PDF 为空或超过 {size}。请选择其他 PDF。', 'The current PDF is empty or larger than {size}. Choose another PDF.',
      { size: sizeLabel(readerPdfByteLimit, locale, { exact: true }) }) : t('文件打开失败', 'Could not open file');
  function chooseFile(file) {
    setPassword('');
    choose(file);
  }
  const allowDrop = (event) => {
    if (disabled || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDragging(true);
  };
  return <section className={'revision-file' + (dragging ? ' dragging' : '')} aria-labelledby={headingId}
    onDragOver={allowDrop} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false); }}
    onDrop={(event) => {
      event.preventDefault();
      setDragging(false);
      const file = event.dataTransfer.files[0];
      if (!disabled && file) chooseFile(file);
    }}>
    <div className="revision-file-heading"><FileText size={19} aria-hidden="true" /><h3 id={headingId}>{label}</h3></div>
    {entry ? <div className="revision-file-name">
      <strong dir="auto" title={entry.name}>{entry.name}</strong>
      {total ? <span>{t('{count} 页', total === 1 ? '{count} page in this version' : '{count} pages', { count: formatNumber(total) })}</span> :
        !opened?.error && !opened?.password && <Loader>{t('正在读取本地 PDF…', 'Reading the local PDF…')}</Loader>}
    </div> : <p className="muted">{t('拖入一个 PDF，或从设备选择。', 'Drop a PDF here or choose a file.')}</p>}
    <input ref={input} type="file" accept=".pdf,application/pdf" className="sr-only" tabIndex={-1}
      aria-labelledby={headingId} disabled={disabled}
      onChange={(event) => { const file = event.target.files[0]; event.target.value = ''; if (file) chooseFile(file); }} />
    <Button icon={Upload} disabled={disabled} aria-labelledby={actionId + ' ' + headingId}
      aria-describedby={failure ? failureId : undefined} onClick={() => input.current.click()}>
      <span id={actionId}>{fileAction}</span>
    </Button>
    {failure && <p id={failureId} className="error-text" role="alert"><FailureMessage failure={openError} /></p>}
    {opened?.password && <form className="revision-password" onSubmit={(event) => {
      event.preventDefault();
      opened.password.submit(password);
      setPassword('');
    }}>
      <label className="field">{t('PDF 密码', 'PDF password')}<input type="password" value={password} autoComplete="off"
        onChange={(event) => setPassword(event.target.value)} /></label>
      <button type="submit" className="button">{t('解锁', 'Unlock')}</button>
      {opened.password.retry && <p className="error-text" role="alert">{t('密码不正确，请重试。', 'Incorrect password. Try again.')}</p>}
    </form>}
    {total > 1 && <label className="field revision-range">
      <span id={rangeId}>{t('页码范围', 'Page range')}</span>
      <input dir="ltr" aria-labelledby={rangeId + ' ' + headingId} aria-describedby={selected ? undefined : rangeErrorId}
        placeholder={total > revisionPageLimit ? '1-' + revisionPageLimit : t('所有页', 'All pages')}
        value={range} onPaste={pastePageRange} disabled={disabled} aria-invalid={!selected} onChange={(event) => updateRange(event.target.value)} />
      {!selected && <small id={rangeErrorId} className="error-text">{t('每版最多选 {count} 页，例如 {example}。',
        'Enter up to {count} pages, such as {example}.', { count: formatNumber(revisionPageLimit), example })}</small>}
    </label>}
  </section>;
}

export function RevisionDialog({ source, filename, loadFile, earlierFile, revisedFile, close }) {
  const { t, language, locale, direction, formatNumber } = useLanguage();
  const [entries, setEntries] = useState(() => earlierFile ?
    [{ file: earlierFile, name: earlierFile.name, fromCurrent: true }, { current: true, name: filename }] :
    [{ current: true, name: filename }, revisedFile ? { file: revisedFile, name: revisedFile.name } : null]);
  const [ranges, setRanges] = useState(['', '']);
  const [swapped, setSwapped] = useState(false);
  const [appearance, setAppearance] = useState(true);
  const [continuousText, setContinuousText] = useState(false);
  const [ocrMode, setOcrMode] = useState('off');
  const [ocrLanguage, setOcrLanguage] = useState(() => defaultOcrLanguage(locale));
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const operation = useRef(null);
  const first = useRevisionFile(entries[0], source, loadFile);
  const second = useRevisionFile(entries[1], source, loadFile);
  const readers = [first, second];
  const left = swapped ? 1 : 0;
  const right = 1 - left;
  const earlier = readers[left];
  const revised = readers[right];
  const earlierTotal = earlier?.info?.total;
  const revisedTotal = revised?.info?.total;
  const selection = {
    earlier: earlierTotal && revisionPages(ranges[left], earlierTotal),
    revised: revisedTotal && revisionPages(ranges[right], revisedTotal),
  };
  const textAllowed = Boolean(earlier?.info?.extractAllowed && revised?.info?.extractAllowed);
  const ready = Boolean(selection.earlier && selection.revised);
  const options = { appearance: appearance || ready && !textAllowed, text: textAllowed, continuousText: textAllowed && continuousText,
    ocr: textAllowed && ocrMode !== 'off' ? { mode: ocrMode, language: ocrLanguage } : null };
  const findings = useMemo(() => result?.wording ? [...result.wording.rows, ...result.pairs] : result?.pairs, [result]);
  useEffect(() => () => {
    operation.current?.abort();
    operation.current = null;
  }, []);

  function run(work, firstStage, done) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    const signal = AbortSignal.any([source.signal, controller.signal]);
    setError('');
    setProgress(firstStage);
    return (async () => {
      try {
        const pairs = await work(signal);
        signal.throwIfAborted();
        done(pairs);
      } catch (issue) { if (!signal.aborted) setError(issue.message); }
      finally {
        if (operation.current === controller) {
          operation.current = null;
          if (!source.signal.aborted) setProgress(null);
        }
      }
    })();
  }

  function start() {
    if (!ready) return;
    run((signal) => comparePdfRevisions(earlier.reader, revised.reader, selection, options, signal, setProgress),
      { stage: 'read', current: 0, total: selection.earlier.length + selection.revised.length },
      (compared) => setResult({ ...compared, initial: compared.pairs }));
  }

  function adjust(replacement, done) {
    run((signal) => adjustRevisionPair(result, replacement, earlier.reader, revised.reader, options, signal),
      { stage: 'adjust' }, (pairs) => { setResult({ ...result, pairs }); done(pairs); });
  }

  const names = [entries[left]?.name, entries[right]?.name];
  const slots = [['earlier', left], ['revised', right]];
  function exportReport({ scope, filter, query, filterLabel, includeImages }) {
    const rows = reportFindings(findings, { scope, filter, query, textAllowed });
    const wording = result.wording && { coverage: result.wording.coverage, limited: result.wording.limited, hidden: result.wording.hidden };
    const labels = revisionReportLabels(t);
    const model = { names, selection, rows, scope, filter, filterLabel, options, language, locale, direction, wording, labels };
    run((signal) => exportRevisionReport({ model, readers: { earlier: earlier.reader, revised: revised.reader }, includeImages, signal,
      progress: (current, total) => setProgress({ stage: 'report', current, total }) }),
    { stage: 'report', current: 0, total: rows.length }, (blob) => downloadBlob(blob, t('PDF版本对比报告.pdf', 'PDF-comparison-report.pdf')));
  }
  const wordingLabel = t('文字对比方式', 'Compare wording');
  const recognitionLabel = t('扫描识别', 'Scan recognition');
  return <Dialog wide dir={direction} title={t('比较 PDF 版本', 'Compare PDF versions')} dismiss={close}
    className={'pdf-revision-dialog' + (result ? ' has-results' : '')}
    description={!result ? t('选择较早和修订的 PDF，逐处检查变化。文件在此设备上处理。', 'Select the earlier and revised PDFs to review changes on this device.') : undefined}>
    {!result && <>
      <div className="revision-files">{slots.map(([slot, index]) => <RevisionFile key={index} slot={slot} entry={entries[index]}
        opened={readers[index]} range={ranges[index]} disabled={Boolean(progress)}
        choose={(file) => {
          setError('');
          setEntries((value) => value.map((entry, i) => i === index ? { file, name: file.name } : entry));
          setRanges((value) => value.map((range, i) => i === index ? '' : range));
        }}
        updateRange={(range) => setRanges((value) => value.map((entry, i) => i === index ? range : entry))} />)}</div>
      <div className="revision-options">
        <Button icon={ArrowDownUp} disabled={Boolean(progress) || !entries[1]} onClick={() => setSwapped(!swapped)}>{t('交换版本', 'Swap versions')}</Button>
        <label><input type="checkbox" checked={options.appearance} disabled={Boolean(progress) || ready && !textAllowed}
          onChange={(event) => setAppearance(event.target.checked)} />{t('对比图像和版面', 'Include images and layout')}</label>
      </div>
      {ready && textAllowed && <div className="revision-text-options">
        <label className="field">{wordingLabel}
          <select aria-label={wordingLabel} value={continuousText ? 'continuous' : 'pages'} disabled={Boolean(progress)} onChange={(event) => setContinuousText(event.target.value === 'continuous')}>
            <option value="pages">{t('按匹配的页面对比', 'By matching pages')}</option>
            <option value="continuous">{t('跨页比较连续正文', 'Across page breaks')}</option>
          </select>
        </label>
        <label className="field">{recognitionLabel}
          <select aria-label={recognitionLabel} value={ocrMode} disabled={Boolean(progress)} onChange={(event) => setOcrMode(event.target.value)}>
            <option value="off">{t('使用 PDF 现有文字', 'Use existing PDF text')}</option>
            <option value="missing">{t('识别无文字层的页', 'Recognize pages without text')}</option>
            <option value="all">{t('识别全部所选页', 'Recognize all selected pages')}</option>
          </select>
        </label>
        {ocrMode !== 'off' && <OcrLanguage value={ocrLanguage} change={setOcrLanguage} disabled={Boolean(progress)} />}
      </div>}
      {ready && !textAllowed && <p className="muted">{t('其中一份 PDF 限制了文字提取。将对比页面外观。', 'One PDF restricts text extraction. Page appearance will be compared.')}</p>}
      <div className="dialog-actions">
        {progress ? <Button onClick={() => operation.current?.abort()}>{t('取消对比', 'Cancel comparison')}</Button> :
          <Button variant="primary" icon={GitCompareArrows} disabled={!ready} onClick={start}>{t('开始对比', 'Compare versions')}</Button>}
      </div>
    </>}
    {progress && <div className="revision-progress">
      <RecognitionLoader ocrLoad={progress.ocrLoad} value={progress.current} max={progress.total} phase={progress.stage === 'ocr' ? 'read' : progress.stage}
        progressLabel={progress.total > 0 && (progress.stage === 'read' || progress.stage === 'ocr')
          ? t('已处理页数', 'Pages processed') : undefined}>
        {progress.stage === 'read' ? t('正在读取页面…', 'Reading pages…') :
        progress.stage === 'ocr' ? t(
          progress.side === 'earlier' ? '正在识别较早版本第 {page} 页…' : '正在识别修订版本第 {page} 页…',
          progress.side === 'earlier' ? 'Recognizing earlier page {page}…' : 'Recognizing revised page {page}…',
          { page: formatNumber(progress.page) }) :
        progress.stage === 'align' ? (options.continuousText ? t('正在匹配页面并比较正文…', 'Matching pages and comparing wording…') :
          t('正在配对…', 'Matching pages…')) :
          progress.stage === 'report' ? t('正在生成报告…', 'Creating report…') :
          progress.stage === 'adjust' ? t('正在更新配对…', 'Updating pairing…') : t('正在检查页面外观…', 'Checking appearance…')}</RecognitionLoader>
      {progress.total > 0 && <bdi dir="ltr">{formatNumber(progress.current)} / {formatNumber(progress.total)}</bdi>}
      {progress.stage === 'report' && <Button onClick={() => operation.current?.abort()}>{t('取消导出', 'Cancel export')}</Button>}
    </div>}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    {result && <RevisionResults findings={findings} wording={result.wording} earlier={earlier.reader} revised={revised.reader} signal={source.signal}
      names={names} selection={selection} options={options} busy={Boolean(progress)} adjust={adjust} exportReport={exportReport}
      reset={result.initial !== result.pairs ? () => setResult({ ...result, pairs: result.initial }) : undefined}
      setup={() => { setResult(null); setError(''); }} />}
  </Dialog>;
}
