import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, FileCode2, LocateFixed } from 'lucide-react';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton, Loader, useFocusRequest } from '../shared/ui.jsx';
import { sourcePoint } from './authoring.js';
import { compilePackageRepair } from './diagnosticRepairs.js';
import { TrialPdf, TrialZoom, trialZoomLevels, useTrialDocument } from './ReviewTrialComparison.jsx';
import { locatePackageTrialPassages } from './packageTrialLocations.js';
import { SourceChangePreview } from './SourceChangePreview.jsx';
import { TrialSource } from './TrialSource.jsx';
import { IssuePanel } from './WorkbenchDialogs.jsx';

function TrialDiagnostics({ build }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [location, setLocation] = useState(null);
  const [focus, requestFocus] = useFocusRequest();
  return <details className="latex-compile-repair-diagnostics" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{t('查看本次试编的报错和日志', 'See trial errors and log')}</summary>
    {open && <>
      <IssuePanel issues={build.issues} log={build.log} logTruncated={build.logTruncated}
        logTruncatedAtEnd={build.logTruncatedAtEnd} bibliographyLog={build.bibliographyLog}
        project={build.project} select={(next) => { setLocation(next); requestFocus(); }} />
      {location && <TrialSource issue={location} project={build.project} focus={focus} />}
    </>}
  </details>;
}

function repairSourceLocation(project, { path, offset, command }) {
  const source = project.files[path];
  if (typeof source !== 'string' || source.slice(offset, offset + command.length) !== command) return null;
  return { path, ...sourcePoint(source, offset), selectionLength: command.length };
}

export function CompilePackageDialog({ project, first, compile, busy, stage, compileProgress, stale, visible, apply, dismiss, refresh, openSource }) {
  const { t, formatNumber } = useLanguage();
  const [attempt, setAttempt] = useState(null);
  const [level, setLevel] = useState(0);
  const [located, setLocated] = useState(null);
  const [passage, setPassage] = useState(null);
  const [visit, setVisit] = useState(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState('');
  const [status, focusStatus] = useFocusRequest();
  const [refreshButton, focusRefresh] = useFocusRequest();
  const passageDescription = useId();
  const initialFocus = useRef(null);
  const active = useRef(null);
  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);
  useEffect(() => {
    if (!stale) return;
    active.current?.abort();
    if (visible) focusRefresh();
  }, [stale, visible, focusRefresh]);

  const build = attempt?.build;
  const error = build?.issues.find(({ severity }) => severity === 'error');
  const ready = build?.result && !error;
  const proof = useTrialDocument(ready ? build.result : null);
  const plan = attempt?.plan;
  const sources = useMemo(() => plan?.anchors.map((anchor) => repairSourceLocation(project, anchor)) ?? [], [plan, project]);
  useEffect(() => {
    if (stale || !proof?.pdf || !plan) return;
    const controller = new AbortController();
    const receive = (findings) => {
      if (!controller.signal.aborted) setLocated({ proof, findings });
    };
    locatePackageTrialPassages(plan, proof.result, proof, controller.signal).then(receive, () => receive([]));
    return () => controller.abort();
  }, [proof, plan, stale]);
  const locations = located?.proof === proof ? located : null;
  const firstLocated = locations?.findings.findIndex(({ position }) => position) ?? -1;
  const selectedPassage = passage ?? Math.max(0, firstLocated);
  const finding = locations?.findings[selectedPassage];
  const position = finding?.position;
  const printed = position?.pages[0];
  const sourceLine = sources[selectedPassage];
  const next = build ? compilePackageRepair(project, error, plan) : first;
  const shown = next || attempt?.plan || first;
  const suggestion = next?.issue.packageRepair;
  const issue = next?.issue ?? error;
  const causeValues = suggestion && { '{command}': suggestion.command, '{package}': suggestion.package };
  const causeParts = suggestion && t('{command} 由宏包 {package} 提供。', '{command} is provided by {package}.')
    .split(/(\{command\}|\{package\})/u);
  const canApply = Boolean(proof?.pdf) && !stale && !pending && !busy;
  const canTrial = !stale && !pending && !busy;

  async function run(plan) {
    if (active.current || !canTrial) return;
    const job = new AbortController();
    active.current = job;
    setPending(true);
    setFailure('');
    try {
      const trial = await compile(plan.draft, job.signal);
      job.signal.throwIfAborted();
      if (!trial) throw new Error(t('试编已中断。可重新试编。', 'The trial was interrupted. Try it again.'));
      setAttempt({ plan, build: trial });
      focusStatus();
    } catch (problem) {
      if (!job.signal.aborted) {
        setFailure(problem.message);
        focusStatus();
      }
    } finally {
      if (active.current === job) {
        active.current = null;
        setPending(false);
      }
    }
  }

  function locate() {
    setLevel(Math.max(level, 2));
    setVisit((last) => ({ proof, position, request: (last?.request ?? 0) + 1 }));
  }

  function selectPassage(event) {
    setPassage(Number(event.target.value));
    setVisit((last) => last && { ...last, position: undefined });
  }

  function inspectSource() {
    const problem = openSource(sourceLine);
    if (problem) {
      setFailure(problem);
      focusStatus();
    }
  }

  function accept() {
    if (!canApply) return;
    const problem = apply(attempt.plan, build);
    if (problem) {
      setFailure(problem);
      focusStatus();
    }
  }

  return <Dialog title={t('试编宏包修复', 'Try a package fix')} dismiss={dismiss} initialFocus={initialFocus} active={visible}
    className="latex-insertion-dialog latex-diagnostic-repair-dialog latex-compile-repair-dialog">
    <div className="latex-dialog-form">
      {stale ? <p role="alert">{t('稿件有更新。请重新编译以核对当前源码。', 'The draft changed. Recompile to check the current source.')}</p> : <>
        {suggestion && <p className="latex-compile-repair-cause">
          {causeParts.map((part) => Object.hasOwn(causeValues, part) ? <code key={part}>{causeValues[part]}</code> : part)}
          <br /><code>{issue.path}:{issue.line}</code>
        </p>}
        <section className="latex-compile-repair-plan" aria-label={t('导言区改动', 'Preamble change')}>
          <strong>{t('导言区改动', 'Preamble change')}</strong>
          <code className="latex-repair-path">{shown.path}:{shown.line}</code>
          <SourceChangePreview source={project.files[shown.path]} from={shown.patch.from} to={shown.patch.to} insert={shown.patch.insert} inline />
        </section>
        {pending ? <Loader {...compileProgress}>{stage || t('正在本机试编…', 'Running a local trial…')}</Loader>
          : failure || build ? <p ref={status} tabIndex={-1} role={failure || error ? 'alert' : 'status'}
            className={failure || error && !next ? 'error-text' : undefined}>
            {failure || (next ? t('这次试编发现还需另一个宏包。可继续试编合并后的改动。', 'The trial found another package. Try the combined change.')
              : ready ? t('试编通过。核对 PDF 后可应用这次修复。', 'Trial passed. Review the PDF, then apply the repair.')
                : error?.message || t('本次试编未通过。', 'The trial did not pass.'))}
          </p> : null}
        {!pending && build && !ready && <TrialDiagnostics key={attempt.plan.packages.join(',')} build={build} />}
        {ready && !pending && <TrialPdf data={proof} title={t('试编 PDF', 'Trial PDF')} active={visible} zoom={trialZoomLevels[level]}
          target={visit?.proof === proof ? visit.position : undefined} request={visit?.request}
          skipSinglePageControls retainView toolbar={proof?.pdf && <>
            <TrialZoom level={level} setLevel={setLevel}>
              <IconButton icon={ArrowDownToLine} label={t('下载试编 PDF', 'Download trial PDF')}
                onClick={() => downloadBlob(build.result.pdf, 'package-repair-trial.pdf')} />
            </TrialZoom>
            {locations && <div className="latex-compile-repair-location">
              {sources.length > 1 && <select value={selectedPassage} aria-label={t('受影响的源码行', 'Affected source line')} onChange={selectPassage}>
                {plan.anchors.map(({ path, offset, package: name }, index) => <option key={path + ':' + offset + ':' + name} value={index}>
                  {path}{sources[index] && ':' + sources[index].line} · {name}
                </option>)}
              </select>}
              {position ? <>
                <Button icon={LocateFixed} onClick={locate} aria-describedby={printed?.wording ? passageDescription : undefined}>
                  {t('定位修复正文', 'Locate repaired text')}
                </Button>
                {printed?.wording && <p id={passageDescription} className="latex-compile-repair-passage" role="status">
                  <span>{t('第 {page} 页', 'Page {page}', { page: formatNumber(printed.page) })}</span>
                  <strong><bdi>{printed.segments?.map(({ text, superscript }, index) =>
                    superscript ? <sup key={index}>{text}</sup> : text) ?? printed.wording}</bdi></strong>
                </p>}
              </> : <div className="latex-compile-repair-fallback">
                <p id={passageDescription} role="status">
                  {finding?.status === 'ambiguous'
                    ? t('试编 PDF 有多处匹配，无法确认要跳到哪一处。', 'Several places match in the trial PDF.')
                    : t('无法确认修复内容在试编 PDF 中的位置。', 'The location of the repaired content could not be verified in the trial PDF.')}
                  {sourceLine && <code>{sourceLine.path}:{sourceLine.line}</code>}
                </p>
                {sourceLine && <Button icon={FileCode2} onClick={inspectSource} aria-describedby={passageDescription}>
                  {t('打开源码行', 'Open source line')}
                </Button>}
              </div>}
            </div>}
          </>} />}
      </>}
    </div>
    <div className="dialog-actions">
      <Button onClick={dismiss}>{pending ? t('取消试编', 'Cancel trial') : t('关闭', 'Close')}</Button>
      {stale ? <Button ref={refreshButton} variant="primary" onClick={refresh}>{t('重新编译', 'Recompile current source')}</Button> : <>
        {!ready && <Button ref={initialFocus} disabled={!canTrial} onClick={() => { void run(next || attempt.plan); }}>
          {next ? t('试编修复', 'Preview fix') : t('重试试编', 'Retry trial')}
        </Button>}
        <Button variant="primary" disabled={!canApply} onClick={accept}>{t('应用修复', 'Apply repair')}</Button>
      </>}
    </div>
  </Dialog>;
}
