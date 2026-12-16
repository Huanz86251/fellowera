import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDownToLine, LocateFixed, Play, Square } from 'lucide-react';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton, Loader, useFocusRequest } from '../shared/ui.jsx';
import { engineNames, engines, sameTypesetting } from './project.js';
import { TrialPdf, TrialZoom, trialZoomLevels, useTrialDocument } from './ReviewTrialComparison.jsx';
import { fileTrialDraft, matchesFileTrial } from './useFileTrials.js';
import { IssuePanel } from './WorkbenchDialogs.jsx';

export function FileTrialDialog({ project, targets, initial, autoStart, readProject, trials, start, busy, stage, compileProgress, filename, dismiss, select, pick }) {
  const { t } = useLanguage();
  const { pin, pinnedDraft, entries, cancelManual } = trials;
  const [choice, setChoice] = useState({ path: initial, engine: '' });
  const unavailable = Boolean(choice.path && !targets.includes(choice.path));
  const target = unavailable ? '' : choice.path || targets[0];
  const override = choice.path === target ? choice.engine : '';
  const chosenEngine = override || (pin && pin.path === target ? pin.engine : '');
  const draft = fileTrialDraft(project, target, chosenEngine);
  const engine = draft?.engine;
  const [notice, setNotice] = useState('');
  const [level, setLevel] = useState(0);
  const [locate, setLocate] = useState(false);
  const startRequested = useRef(autoStart);
  const labels = useId();
  const field = useRef(null);
  const [outcome, focusOutcome] = useFocusRequest();
  const pending = matchesFileTrial(trials.pending?.draft, target, engine);
  const automatic = matchesFileTrial(draft, pin?.path, pin?.engine);
  const entry = entries.find(({ attempt }) => matchesFileTrial(attempt.project, target, engine));
  const report = !pending ? entry?.attempt : null;
  const result = entry?.result;
  const current = !pending && result && report?.result === result && sameTypesetting(result.project, draft);
  const pdf = useTrialDocument(result);
  const staleNotice = t('项目文件已有更新。再次试编译可刷新预览和源码定位。', 'Project files changed. Compile again to refresh the preview and source locations.');

  useEffect(() => cancelManual, [cancelManual]);

  async function run() {
    if (pending || !target || busy) return;
    const candidate = fileTrialDraft(readProject(), target, chosenEngine);
    if (!candidate) { setNotice(staleNotice); return; }
    setNotice('');
    setLocate(false);
    try {
      const build = await start(candidate);
      if (build) focusOutcome();
      else if (build !== null) setNotice(t('试编译已中断，可以重试。', 'The trial was interrupted. You can try again.'));
    } catch (error) {
      setNotice(error.message);
    }
  }

  useEffect(() => {
    if (!startRequested.current || !target) return;
    if (target !== initial) { startRequested.current = false; return; }
    if (pending) { startRequested.current = false; return; }
    if (busy) return;
    const timer = setTimeout(() => {
      startRequested.current = false;
      void run();
    }, 0);
    return () => clearTimeout(timer);
  }, [busy, initial, pending, target]);

  function stop() {
    trials.cancel();
    if (automatic) updateAutomatic(false);
    setNotice(t('已停止试编译。', 'Trial compile stopped.'));
  }

  function updateAutomatic(enabled) {
    if (!enabled && draft) setChoice({ path: draft.main, engine: draft.engine });
    trials.setAutomatic(enabled ? draft : null);
  }

  function navigate(build, move) {
    const input = fileTrialDraft(readProject(), build.project.main, build.project.engine);
    if (!sameTypesetting(input, build.project)) { setNotice(staleNotice); return; }
    if (!move()) setNotice(t('这处没有可定位的源码。', 'No source location was found here.'));
  }

  function change(path, nextEngine = '') {
    setChoice({ path, engine: nextEngine });
    setLocate(false);
    setNotice('');
  }

  const issues = report && <IssuePanel key={report.project.main} issues={report.issues} log={report.log} bibliographyLog={report.bibliographyLog}
    project={report.project} select={(location) => navigate(report, () => select(location))} />;
  const reportStatus = report?.runtimeDownload ? t('运行时暂不可用', 'Runtime temporarily unavailable')
    : report?.result ? t('试编译完成', 'Trial compile complete') : t('试编译失败', 'Trial compile failed');
  const downloadLabel = current ? t('下载试编译 PDF', 'Download trial PDF') : t('下载上次试编译 PDF', 'Download previous trial PDF');
  return <Dialog wide className="latex-file-trial" title={t('试编译文档', 'Trial compile a document')} initialFocus={field}
    dismiss={() => { cancelManual(); dismiss(); }}>
    <form className="latex-file-trial-settings" onSubmit={(event) => {
      event.preventDefault();
      if (pending) stop(); else void run();
    }}>
      <label><span id={labels + '-file'}>{t('试编译文件', 'Trial document')}</span>
        <select ref={field} aria-labelledby={labels + '-file'} value={target ?? ''} title={choice.path} disabled={pending || !targets.length}
          onChange={(event) => change(event.target.value)}>
          {unavailable && <option value="" disabled>{t('文件不可用', 'File unavailable')} · {choice.path}</option>}
          {!unavailable && !targets.length && <option value="">{t('暂无可试编译文件', 'No trial documents available')}</option>}
          {targets.map((path) => <option key={path} value={path}>{path}</option>)}
        </select>
      </label>
      <label><span id={labels + '-engine'}>{t('试编译引擎', 'Trial engine')}</span>
        <select aria-labelledby={labels + '-engine'} value={engine ?? ''} disabled={pending || !draft} onChange={(event) => change(target, event.target.value)}>
          {!engine && <option value="">—</option>}
          {engines.map((key) => <option key={key} value={key}>{engineNames[key]}</option>)}
        </select>
      </label>
      <Button type="submit" icon={pending ? Square : Play} variant={pending ? '' : 'primary'} disabled={!pending && (!draft || busy)}>
        {pending ? t('停止试编译', 'Stop trial compile') : t('试编译', 'Compile trial')}
      </Button>
    </form>
    <label className="latex-file-trial-automatic">
      <input type="checkbox" checked={automatic} disabled={!draft}
        onChange={(event) => { setNotice(''); updateAutomatic(event.target.checked); }} />
      <span>{t('停笔后自动试编译', 'Automatically refresh this trial')}</span>
    </label>
    {pin && !automatic && <div className="latex-file-trial-saved">
      <span>{pinnedDraft ? t('当前自动试稿', 'Current automatic trial') : t('已固定的试稿暂不可用', 'Saved trial is unavailable')}
        {' · '}<bdi>{pin.path}</bdi></span>
      <Button onClick={() => updateAutomatic(false)}>{t('关闭自动试编译', 'Turn off automatic trial')}</Button>
    </div>}
    {pending && <Loader {...compileProgress}>{stage}</Loader>}
    {!pending && busy && <p role="status">{t('正在等待当前编译结束…', 'Waiting for the current compile…')}</p>}
    {notice && <p role="status">{notice}</p>}
    {report && <p className="latex-file-trial-status" ref={outcome} tabIndex={-1} role="status">{reportStatus} · <bdi>{target}</bdi></p>}
    {report && !sameTypesetting(report.project, draft) && <p role="status">{staleNotice}</p>}
    {report?.result ? <details><summary>{t('查看试编译日志', 'View trial log')}</summary>{issues}</details> : issues}
    {result && <section className="latex-file-trial-output" aria-label={t('试编译结果', 'Trial output')}>
      <div className="latex-file-trial-actions">
        <Button icon={ArrowDownToLine} onClick={() => downloadBlob(result.pdf, filename(result.project.main.replace(/\.tex$/i, ''))
          + (current ? '-trial.pdf' : '-trial-previous.pdf'))}>{downloadLabel}</Button>
        <TrialZoom level={level} setLevel={setLevel}>
          <IconButton icon={LocateFixed} label={t('点 PDF 定位源码', 'Select trial PDF text to locate source')}
            aria-pressed={Boolean(current && locate)} disabled={!current} onClick={() => setLocate((state) => !state)} />
        </TrialZoom>
      </div>
      <TrialPdf data={pdf} title={current ? t('试编译 PDF', 'Trial PDF') : t('上次试编译 PDF', 'Previous trial PDF')}
        active zoom={trialZoomLevels[level]} locate={Boolean(current && locate)}
        onPick={current ? (candidates, click) => navigate(result, () => pick(result.project, candidates, click)) : undefined} />
    </section>}
  </Dialog>;
}
