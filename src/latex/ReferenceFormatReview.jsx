import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, Check, Copy, FileText } from 'lucide-react';
import { downloadBlob } from '../shared/io.js';
import { useScopedCopy } from '../shared/use-scoped-copy.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton, Loader, useFocusRequest } from '../shared/ui.jsx';
import { sourceLines } from './authoring.js';
import { focusTrialPdf, revealTrialPdf, TrialPdf, TrialZoom, trialZoomLevels, useTextPosition, useTrialDocument } from './ReviewTrialComparison.jsx';
import { reviewSourceLine } from './reviewTrialLocations.js';
import { SourceReviewEditor } from './SourceEditor.jsx';
import { SourceLocationDisclosure } from './SourceExcerpt.jsx';
import { preparedTrialResult } from './usePreparedTrial.js';

const referenceZoomLevels = [...trialZoomLevels, 400];

function TrialActionLabel({ full, compact }) {
  if (!compact) return full;
  return <>
    <span className="latex-trial-full-action">{full}</span>
    <span className="latex-trial-compact-action" aria-hidden="true">{compact}</span>
  </>;
}

function TrialSourcePanel({ source, back }) {
  const { t } = useLanguage();
  const title = t('试编源码', 'Trial source');
  const readonlyTitle = t('试编源码（只读）', 'Trial source (read-only)');
  const backLabel = t('返回试编', 'Back to trial');
  const copyLabel = t('复制完整报错行', 'Copy reported line');
  const clipboard = useScopedCopy(source);
  const [copyStatus, setCopyStatus] = useState('');
  const copied = copyStatus === 'copied';
  const copyFailed = copyStatus === 'unavailable';
  const copiedMessage = t('已复制完整报错行', 'Reported line copied');

  async function copyLine() {
    const { raw } = sourceLines(source.value)[source.line - 1];
    try {
      if (await clipboard.copy(raw.replace(/\r$/, ''), true)) setCopyStatus('copied');
    } catch { setCopyStatus('unavailable'); }
  }

  return <section className="latex-trial-source-panel" aria-label={title}>
    <header>
      <h3 aria-label={readonlyTitle}><TrialActionLabel full={readonlyTitle} compact={title} /></h3>
      <Button icon={copied ? Check : Copy} onClick={copyLine} aria-label={copyLabel} title={copyLabel}>
        <TrialActionLabel full={copied ? copiedMessage : copyLabel}
          compact={copied ? t('已复制', 'Copied') : t('复制', 'Copy')} />
      </Button>
      <Button icon={ArrowLeft} onClick={back} aria-label={backLabel}>
        <TrialActionLabel full={backLabel} compact={t('返回', 'Back')} />
      </Button>
      <SourceLocationDisclosure path={source.path} line={source.line} files={source.attempt.plan.draft.files}
        label={t('完整试编源码路径', 'Full trial source path')} />
      <span className="sr-only" role="status">{copied && copiedMessage}</span>
      {copyFailed && <p className="latex-help" role="alert">{t('剪贴板暂不可用。可在源码窗内手动选择和复制。',
        'Clipboard access is unavailable. Select and copy the text in the source view.')}</p>}
    </header>
    <SourceReviewEditor path={source.path} value={source.value} line={source.line} />
  </section>;
}

export function PreparedTrialDialog({ attempt, stale, busy, back, retry, apply, title, backLabel, applyLabel,
  staleNotice, failureMessage, locateText, recovery, zoomLevel, onZoomChange, downloadName, showDownloadLabel,
  inspectionTitle, previewRequest, previewContext, retainView, restore, describeFailure, retryLabel, compactActionLabels, children }) {
  const { t } = useLanguage();
  const [returnButton, focusReturn] = useFocusRequest();
  const [sourceButton, focusSourceButton] = useFocusRequest();
  const previewViewport = useRef(null);
  const fields = useRef(null);
  const returnView = useRef(null);
  const [reviewedSource, setReviewedSource] = useState(null);
  const source = reviewedSource?.attempt === attempt ? reviewedSource : null;
  useLayoutEffect(() => {
    const region = fields.current;
    if (source) {
      if (getComputedStyle(region).visibility === 'visible') revealTrialPdf(previewViewport.current);
    } else {
      if (reviewedSource) setReviewedSource(null);
      if (returnView.current?.paper) focusTrialPdf(previewViewport.current);
      else if (returnView.current) region.scrollTop = returnView.current.top;
      returnView.current = null;
    }
  }, [source, reviewedSource]);
  const [defaultLevel] = useState(() => {
    if (window.innerWidth <= 360) return 3;
    return window.innerWidth <= 520 ? 2 : 0;
  });
  const [zoom, setZoom] = useState(null);
  const [error, setError] = useState('');
  const { pending, verified, problem, previous } = attempt;
  const ownResult = preparedTrialResult(attempt);
  const showingPrevious = Boolean(previous && !ownResult);
  const shown = showingPrevious ? previous : attempt;
  const { plan, previewTarget, inspection } = shown;
  const result = ownResult ?? preparedTrialResult(previous);
  const data = useTrialDocument(result);
  const hasPreviewContext = Boolean(previewContext);
  const sourceTarget = useMemo(() => {
    if (previewTarget) return previewTarget;
    if (inspection || hasPreviewContext) return null;
    const target = result && reviewSourceLine(result, plan.path, plan.focus.line);
    if (!plan.focusCell?.part || !target?.pages.length) return target;
    const preferred = target.pages.find(({ page }) => page === plan.focusPage);
    if (!preferred && target.pages.length > 1) return target;
    const first = preferred ?? target.pages[0];
    return { ...target, pages: [first, ...target.pages.filter((page) => page !== first)], withinPage: first.page };
  }, [result, plan, previewTarget, inspection, hasPreviewContext]);
  const textTarget = useMemo(() => locateText && !inspection && !hasPreviewContext
    ? { ...sourceTarget, pages: sourceTarget?.pages ?? [], literal: locateText } : null, [sourceTarget, locateText, inspection, hasPreviewContext]);
  const { position: printedTarget } = useTextPosition(data, textTarget);
  const target = printedTarget || sourceTarget;
  const foundPrinted = sourceTarget?.revealViewport || printedTarget?.pages.some(({ phrase }) => phrase === locateText);
  const level = zoomLevel ?? zoom ?? (locateText !== undefined && !foundPrinted ? 0 : defaultLevel);
  const failed = problem || data?.error;
  const compact = showingPrevious && problem && !pending ? compactActionLabels : null;
  const retryText = retryLabel || t('重试', 'Retry');
  const restoreText = pending ? t('停止试编', 'Stop preview') : t('恢复上次试编', 'Restore previous preview');
  const canApply = Boolean(verified && !showingPrevious && data?.pdf && !failed && !pending && !stale && !busy);
  const previewTitle = showingPrevious ? t('上次试编 PDF', 'Previous trial PDF')
    : inspection ? inspectionTitle : t('试编译 PDF', 'Trial PDF');
  const progress = pending && <div role="status"><Loader>{t('正在本机试编译…', 'Compiling a local preview…')}</Loader></div>;
  const diagnostic = failed && (describeFailure
    ? describeFailure({ issue: failed, attempt, showingPrevious, pdfError: !problem, sourceButton, inspectSource, focusReturn })
    : <p className="error-text" role="alert">
      {problem?.path && <><code>{problem.path}{problem.line ? ':' + problem.line : ''}</code> · </>}
      {failed.message || failureMessage}
    </p>);
  const zoomTools = <TrialZoom level={level} setLevel={onZoomChange || setZoom} levels={referenceZoomLevels}>
    {verified && downloadName && (showDownloadLabel
      ? <Button icon={ArrowDownToLine} className="latex-trial-download" aria-label={t('下载试编译 PDF', 'Download trial PDF')}
        onClick={() => downloadBlob(result.pdf, downloadName)}>PDF</Button>
      : <IconButton icon={ArrowDownToLine} label={t('下载试编译 PDF', 'Download trial PDF')}
        onClick={() => downloadBlob(result.pdf, downloadName)} />)}
  </TrialZoom>;
  function confirm() {
    if (!canApply) return;
    try { apply(attempt.plan, verified); }
    catch (failure) { setError(failure.message); }
  }
  function returnToPreview() {
    restore();
    setError('');
    focusReturn();
  }

  function inspectSource(location) {
    const region = fields.current;
    setReviewedSource({ ...location, attempt, top: region.scrollTop, width: region.getBoundingClientRect().width });
  }

  function closeSource() {
    returnView.current = { top: source.top };
    setReviewedSource(null);
    focusSourceButton();
  }

  function showPdf() {
    if (source) {
      returnView.current = { paper: true };
      setReviewedSource(null);
    } else focusTrialPdf(previewViewport.current);
  }

  return <Dialog wide title={title} initialFocus={returnButton} dismiss={source ? closeSource : back}
    className="latex-writing-dialog latex-content-dialog latex-reference-dialog latex-prepared-trial">
    <div className="latex-dialog-form latex-content-form">
      {compact?.preview && data?.pdf && <div className="latex-trial-paper-shortcut">
        <Button icon={FileText} onClick={showPdf}>{compact.preview}</Button>
      </div>}
      <div className="latex-trial-workarea" data-source-open={Boolean(source)}
        style={source && { '--latex-trial-fields-width': source.width + 'px' }}>
        {source && <TrialSourcePanel source={source} back={closeSource} />}
        <div className="latex-content-fields" ref={fields}>
          {children}
          {(!showingPrevious || data?.error) && <>{progress}{diagnostic}</>}
          {result && !data?.error && (!failed || inspection || showingPrevious) && <>
            {!retainView && zoomTools}
            <TrialPdf data={data} title={previewTitle} active zoom={referenceZoomLevels[level]} target={target}
              toolbar={retainView ? zoomTools : null} retained={showingPrevious}
              request={previewRequest} context={showingPrevious ? <>{progress}{diagnostic}{previewContext}</> : previewContext}
              pending={pending} retainView={retainView} viewportRef={previewViewport} skipSinglePageControls />
          </>}
          {stale && <p className="latex-help" role="status">
            {staleNotice}
          </p>}
          {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
        </div>
      </div>
      <div className="dialog-actions">
        <Button ref={returnButton} onClick={back} aria-label={compact?.back ? backLabel : undefined}>
          <TrialActionLabel full={backLabel} compact={compact?.back} />
        </Button>
        {showingPrevious ? <>
          {!pending && <Button onClick={() => { setError(''); retry(); }} disabled={stale || busy}
            aria-label={compact?.retry ? retryText : undefined}>
            <TrialActionLabel full={retryText} compact={compact?.retry} />
          </Button>}
          <Button onClick={returnToPreview} variant={compact ? 'primary' : undefined} aria-label={compact?.restore ? restoreText : undefined}>
            <TrialActionLabel full={restoreText} compact={compact?.restore} />
          </Button>
        </> : recovery || <>
          {failed && <Button onClick={() => { setError(''); retry(); }} disabled={stale || busy}>{retryText}</Button>}
          <Button variant="primary" onClick={confirm} disabled={!canApply}>
            {applyLabel}
          </Button>
        </>}
      </div>
    </div>
  </Dialog>;
}

export function ReferenceFormatReview(props) {
  const { t } = useLanguage();
  const { plan, problem } = props.attempt;
  return <PreparedTrialDialog {...props} title={t('引用预览', 'Reference preview')} backLabel={t('返回选引用', 'Back to references')}
    applyLabel={t('应用引用', 'Apply reference')}
    staleNotice={t('项目已变化。请重新选择插入位置并试编译。', 'The project changed. Choose the insertion location and preview again.')}
    failureMessage={problem?.type === 'unverified'
      ? t('编译器无法确认所选标签支持此格式。请返回选择其他格式。', 'The compiler could not verify this style for the selected labels. Go back to choose another style.')
      : t('引用试编译未完成。可重试或返回调整。', 'The reference preview did not compile. Retry or adjust the selection.')}>
    <details className="latex-reference-format-source">
      <summary>{t('查看待写入源码', 'Review source changes')}
        {plan.packageChange && <small>{t('添加宏包 ', 'Add package ')}<code>{plan.package}</code></small>}
      </summary>
      <div className="latex-reference-format-changes" aria-label={t('待写入的源码', 'Proposed source')} role="group">
        <div><span>{t('引用位置', 'Reference location')} <code>{plan.path}:{plan.line}</code></span><code>{plan.command}</code></div>
        {plan.packageChange && <div><span>{t('宏包位置', 'Preamble location')} <code>{plan.current.main}</code></span>
          <code>{plan.packageChange.insert.trim()}</code></div>}
      </div>
    </details>
  </PreparedTrialDialog>;
}
