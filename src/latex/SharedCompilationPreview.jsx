import { useId, useLayoutEffect, useRef, useState } from 'react';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader } from '../shared/ui.jsx';
import { TrialPdf, TrialZoom, trialZoomLevels, useTrialDocument } from './ReviewTrialComparison.jsx';

function previewFailure(code, t, version) {
  if (code === 'busy') return t('此浏览器正在进行另一项编译。', 'Another browser compilation is running.');
  if (code === 'revision-changed' || code === 'revision-conflict') return t('保存的版本已变化。', 'The saved version changed.');
  if (code === 'snapshot-invalid' || code === 'snapshot-read-timeout') {
    return t('未能加载已保存的源码。', 'Could not load the saved source.');
  }
  if (code === 'not-authorized' || code === 'saved-selection-access-denied' || code === 'review-session-changed') {
    return t('当前账户无法访问此云端审阅。请核对项目权限。', 'Cloud review is unavailable for this account. Check your project access.');
  }
  return t('此浏览器未能编译云端版本 {revision}。', 'Browser compilation failed for cloud version {revision}.', version);
}

export function SharedCompilationPreview({ revision, compile, stage, progress, compileLabel, downloadFilename, startDisabled, onClose }) {
  const { t, formatNumber } = useLanguage();
  const controls = useId();
  const request = useRef(null);
  const [view, setView] = useState(null);
  const [level, setLevel] = useState(0);
  const pdf = useTrialDocument(view?.result);
  const version = { revision: formatNumber(revision) };
  const expanded = Boolean(view?.pending || view?.result);
  const compiling = view?.compiling;

  useLayoutEffect(() => () => request.current?.abort(), []);

  function close() {
    request.current?.abort();
    request.current = null;
    setView(null);
    setLevel(0);
    onClose?.();
  }

  async function open() {
    if (request.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    const startedAt = performance.now();
    const update = (compiling, reading) => {
      if (!signal.aborted) setView({ pending: true, compiling, reading, startedAt });
    };
    update(false, { phase: 'download' });
    try {
      const build = await compile(revision, signal, (active = true) => {
        update(active, active ? undefined : { phase: 'verify' });
      }, reading => update(false, reading));
      if (!signal.aborted) setView(build?.result?.pdf ? { result: build.result } : { failure: build === undefined ? 'busy' : 'failed' });
    } catch (error) {
      if (!signal.aborted) setView({ failure: error?.code ?? 'failed' });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  return <>
    <div className="latex-inline-actions">
      <Button aria-expanded={expanded} aria-controls={controls} disabled={!expanded && startDisabled}
        onClick={expanded ? close : () => void open()}>
        {expanded ? t('关闭预览', 'Close preview') : compileLabel ?? t('预览已保存的版本 {revision}', 'Preview saved version {revision}', version)}
      </Button>
      {downloadFilename && view?.result && <Button onClick={() => downloadBlob(view.result.pdf, downloadFilename)}>
        {t('下载 PDF', 'Download PDF')}
      </Button>}
    </div>
    <div id={controls} hidden={!expanded}>
      {view?.pending ? <Loader {...(compiling ? progress : view.reading)} startedAt={view.startedAt}>{compiling
        ? stage ?? t('正在此浏览器中编译云端版本 {revision}…', 'Compiling cloud version {revision} in this browser…', version)
        : view.reading?.phase === 'verify' ? t('正在核对保存版本…', 'Checking the saved version…')
          : view.reading?.phase === 'attachments' ? t('正在下载附件…', 'Downloading attachments…')
            : t('正在下载已保存的源码…', 'Downloading saved source…')}</Loader>
        : view?.result && <TrialPdf data={pdf} title={t('基于云端版本 {revision}', 'Based on cloud version {revision}', version)}
          active zoom={trialZoomLevels[level]} skipSinglePageControls
          toolbar={pdf?.pdf ? <TrialZoom level={level} setLevel={setLevel} /> : undefined} />}
    </div>
    {view?.failure && <p role={view.failure === 'busy' ? 'status' : 'alert'}>{previewFailure(view.failure, t, version)}</p>}
  </>;
}
