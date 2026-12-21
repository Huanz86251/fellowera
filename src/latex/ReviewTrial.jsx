import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, scrollItemIntoView, useFocusRequest } from '../shared/ui.jsx';
import { sameTypesetting } from './project.js';
import { ReviewTrialComparison } from './ReviewTrialComparison.jsx';
import { ReviewImpactPanel } from './ReviewImpactPanel.jsx';
import { ReviewRepairPane } from './ReviewRepairPane.jsx';
import { reviewTrialImpact } from './reviewTrialImpact.js';
import { TrialSource } from './TrialSource.jsx';
import { IssuePanel } from './WorkbenchDialogs.jsx';

export function useReviewTrial(plan, compile, currentBuild, prepared, { prepare, isCurrent, verify, resultScrollContainer } = {}) {
  const { t } = useLanguage();
  const [review, setReview] = useState(() => plan && prepared?.trial?.result &&
    sameTypesetting(prepared.trial.project, plan.draft) && sameTypesetting(prepared.baseline?.project, plan.current) ? prepared : null);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [focus, requestFocus] = useFocusRequest({ preventScroll: Boolean(resultScrollContainer) });
  const active = useRef(null);
  const typesetting = Boolean(prepare) || !sameTypesetting(plan.current, plan.draft);
  const cancel = () => {
    const job = active.current;
    if (!job) return;
    active.current = null;
    job.controller.abort();
    // A cancelled retry does not invalidate an earlier failure for this selection.
    setReview(job.review);
    setError(job.error);
    setPending('');
  };
  useLayoutEffect(() => () => {
    active.current?.controller.abort();
    active.current = null;
  }, []);

  async function run() {
    if (active.current || !typesetting) return;
    const job = { controller: new AbortController(), review, error };
    active.current = job;
    setPending('candidate');
    setReview(null);
    setError('');
    const { signal } = job.controller;
    try {
      const verified = prepare ? await prepare(signal) : plan;
      signal.throwIfAborted();
      const trial = await compile(verified.draft, signal);
      signal.throwIfAborted();
      if (!trial) throw new Error(t('试编译已中断，可以再次试编译。', 'The trial was interrupted. Try compiling the selection again.'));
      let baseline = null;
      let baselineFailure = null;
      if (trial.result) {
        if (sameTypesetting(currentBuild?.project, verified.current)) baseline = currentBuild;
        else if (verified.current.main) {
          setPending('baseline');
          const before = await compile(verified.current, signal);
          signal.throwIfAborted();
          baseline = before?.result || null;
          baselineFailure = before?.result ? null : before;
        }
      }
      if (verify) {
        setPending('verify');
        await verify(signal);
      }
      signal.throwIfAborted();
      if (isCurrent && !isCurrent()) return;
      setReview({ trial, baseline, baselineFailure, ...(prepare && { plan: verified }) });
      requestFocus();
    } catch (failure) {
      if (!signal.aborted && (!isCurrent || isCurrent())) setError(failure.message);
    } finally {
      if (active.current === job) {
        active.current = null;
        setPending('');
      }
    }
  }

  return { review, pending, error, focus, typesetting, run, cancel, resultScrollContainer };
}

function BuildIssues({ build, edit, repair }) {
  const [issue, setIssue] = useState(null);
  const [focus, requestFocus] = useFocusRequest();
  return <>
    <IssuePanel issues={build.issues} log={build.log} bibliographyLog={build.bibliographyLog}
      project={build.project} select={(next) => { setIssue(next); requestFocus(); }} repair={repair} />
    {issue && <TrialSource issue={issue} project={build.project} edit={edit?.(issue.path)} focus={focus} />}
  </>;
}

function BuildLog({ label, build, edit, repair }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{label}</summary>
    {open && <BuildIssues build={build} edit={edit} repair={repair} />}
  </details>;
}

export function ReviewTrial({ trial, plan, savedVersion, task, stage, compileProgress, disabled, edit, revise, navigation }) {
  const { t } = useLanguage();
  const { review, pending, error, focus, typesetting, run, cancel, resultScrollContainer } = trial;
  useLayoutEffect(() => {
    if (!review || !focus.current) return;
    if (resultScrollContainer) {
      const container = focus.current.closest(resultScrollContainer);
      if (container) scrollItemIntoView(container, focus.current);
    } else if (review.trial.result) focus.current.scrollIntoView({ block: 'start' });
  }, [review, focus, resultScrollContainer]);
  const build = review?.trial;
  const impact = useMemo(() => build?.result ? reviewTrialImpact(plan.current, review.baseline, build.result) : null,
    [plan?.current, review, build]);
  const [repairTopic, setRepairTopic] = useState(null);
  const [repairFocus, requestRepairFocus] = useFocusRequest();
  const [returnFocus, requestReturnFocus] = useFocusRequest();
  function repair(next, button) {
    returnFocus.current = button;
    setRepairTopic(next);
    requestRepairFocus();
  }
  function returnToDiagnostics() {
    setRepairTopic(null);
    requestReturnFocus();
  }
  const [pdfTarget, setPdfTarget] = useState(null);
  const target = pdfTarget?.build === build && pdfTarget?.selection === navigation.request ? pdfTarget : null;
  const [pdfFocus, requestPdfFocus] = useFocusRequest();
  useLayoutEffect(() => {
    if (target) pdfFocus.current?.scrollIntoView({ block: 'start' });
  }, [target, pdfFocus]);
  function showPdf(side, issue, position) {
    setPdfTarget({ side, issue, position, build, selection: navigation.request });
    requestPdfFocus();
  }
  if (!typesetting) return <p className="latex-help">{t('这次选择只改项目名或讨论，无需重新排版。',
    'These choices only change the project name or discussions. The PDF stays the same.')}</p>;
  const diagnose = revise && repair;
  const baselineLabel = savedVersion && t('云端版本 {revision}', 'Cloud version {revision}', savedVersion);
  const baselineStage = savedVersion ? t('正在此浏览器中编译云端版本 {revision}…', 'Compiling cloud version {revision} in this browser…', savedVersion)
    : t('正在用当前源码生成对照稿…', 'Building the current draft for comparison…');
  return <section className="latex-review-proof" aria-label={t('试编译所选修改', 'Trial compile selected changes')}>
    {repairTopic && <ReviewRepairPane plan={plan} topic={repairTopic} revise={revise} back={returnToDiagnostics} focus={repairFocus} />}
    <div className="latex-review-trial-overview" hidden={Boolean(repairTopic)}>
      {(savedVersion || !build) && <p className="latex-help">{savedVersion
        ? t('基于云端版本 {revision}', 'Based on cloud version {revision}', savedVersion)
        : t('先用勾选的改动生成一份临时 PDF。确认应用前，当前稿保持原样。',
          'Generate a temporary PDF from the selected changes before applying them to your draft.')}</p>}
      <div className="latex-review-proof-actions">
        {!build?.result && (pending
          ? <Button onClick={cancel}>{t('取消试编译', 'Cancel trial compile')}</Button>
          : <Button icon={Play} onClick={() => void run()} disabled={disabled || Boolean(task)}>
            {build ? t('重新试编译', 'Retry trial compile') : t('试编译所选修改', 'Compile selected changes')}</Button>)}
        {pending === 'verify' ? <Loader>{t('正在核对项目访问权限…', 'Checking project access…')}</Loader>
          : pending ? <Loader {...compileProgress} progressLabel={stage}>{pending === 'baseline'
          ? baselineStage : stage ?? t('正在加载…', 'Loading…')}</Loader>
          : !build && task && <small>{t('正在编译当前稿，完成后可试编译。', 'Trial compilation is available after the current build.')}</small>}
      </div>
      {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
      {build && <>
        <h4 ref={focus} tabIndex={-1}>{build.result ? t('试编译完成', 'Trial compile complete') : t('试编译失败', 'Trial compile failed')}</h4>
        {!build.result && <BuildIssues build={build} edit={edit} repair={diagnose} />}
        {build.result && <>
          <ReviewImpactPanel impact={impact} current={review.baseline} currentProject={plan.current}
            baselineLabel={baselineLabel} candidate={build.result} edit={edit} showPdf={showPdf} repair={diagnose}>
            {build.log && <BuildLog label={t('试编译稿日志', 'Trial draft log')} build={build} edit={edit} repair={diagnose} />}
            {review.baseline?.log && <BuildLog label={baselineLabel ?? t('当前稿日志', 'Current draft log')} build={review.baseline} />}
          </ReviewImpactPanel>
          {!review.baseline && <details>
            <summary>{savedVersion ? t('此浏览器未能编译云端版本 {revision}。', 'Browser compilation failed for cloud version {revision}.', savedVersion)
              : t('当前稿没有可对照的 PDF', 'Current draft has no PDF to compare')}</summary>
            {review.baselineFailure ? <BuildIssues build={review.baselineFailure} />
              : <p>{t('下方显示的是所选修改生成的试编译稿。', 'Only the PDF generated from the selected changes is shown below.')}</p>}
          </details>}
          <ReviewTrialComparison current={review.baseline} baselineLabel={baselineLabel} candidate={build.result}
            download={() => downloadBlob(build.result.pdf, 'fellowera-review-trial.pdf')}
            navigation={navigation} inspect={target} inspectFocus={pdfFocus} />
        </>}
      </>}
    </div>
  </section>;
}
