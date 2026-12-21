import { projectAccessCopy } from '../app/projectAccessCopy.js';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FileDiff, Paperclip, Plus, RefreshCw } from 'lucide-react';
import { webLocale } from '../app/web-locales.js';
import { accountReadRetryMessage } from '../shared/account-retry.js';
import { useLanguage } from '../shared/locale.jsx';
import { normalizeDigits } from '../shared/locale-number.js';
import { Button, IconButton, Loader, scrollItemIntoView, Segmented, useFocusRequest } from '../shared/ui.jsx';
import { AiProjectHostAccess } from './AiProjectHostAccess.jsx';
import { AiTaskHostAccess } from './AiTaskHostAccess.jsx';
import { AiHostGrantLabel, PausedTaskAccess } from './AiHostGrantLabel.jsx';
import { taskHasPeopleOnlyComment } from './taskHostConnection.js';
import { CloudTaskEvidenceDialog } from './CloudTaskEvidenceDialog.jsx';
import { AiTaskProposal } from './AiTaskProposal.jsx';
import { TaskDiscussion, discussionPreview } from './CloudDiscussion.jsx';
import { maxAiTaskInstructions, maxAiTaskThreads, postAccountAiTask, preferCompilation, readAccountAiTask, readAccountAiTasks,
  validAiTaskSourceRange } from './accountAiTasks.js';
import { accountQuotaMessage } from './accountStorageQuota.js';
import { newId } from './project.js';
import { taskSourceContextUnits } from './preparedEvidence.js';
import { taskCitationDocumentScope } from './scopedBibliography.js';

const emptyView = { tasks: [], after: 0, hasMore: false };
const emptyWrite = { status: 'idle' };
const expiryRetryDelays = [1_000, 2_000, 4_000];
const maxTimerDelay = 2_147_483_647;
const accessDenied = (error) => error && (error.code === 'review-session-changed' || [401, 403, 404].includes(error.status));
const taskCapacity = (error) => error.status === 507 &&
  ['ai-task-project-limit', 'ai-task-owner-limit', 'ai-task-service-limit'].includes(error.code);
const unconfirmed = (error) => !error.status || error.status === 408 || error.status === 429 || error.status >= 500 && !taskCapacity(error);
const canEdit = (member) => member?.role === 'owner' || member?.role === 'editor';
const canCancel = (member, creatorId) => member?.role === 'owner' || member?.role === 'editor' && member.id === creatorId;

function taskProblem(error, t, locale) {
  if (error.code === 'project-recovery-read-only') return accountQuotaMessage(error.code, t);
  if (error.code === 'review-session-changed') return t('账户会话已变化。请重新加入协作后重试。', 'The account session changed. Join the room again to review.');
  if (error.code === 'proposal-decision-access') return t('所选批注作者已经不能编辑此项目。请选择另一条批注或取消该权限。',
    'The selected comment author can no longer edit this project. Choose another comment or remove this permission.');
  if (accessDenied(error)) return t('当前账户无法执行此 AI 任务操作。请核对项目权限。', 'This account cannot perform the AI task action. Check your project access.');
  if (error.code === 'revision-conflict' || error.code === 'revision-changed') return t('云端稿件版本已变化。请先核对已保存版本。', 'The saved cloud version changed. Confirm the saved version before creating the task.');
  if (error.code === 'review-ai-access-required') return t('移除仅人类可见的批注后再启动 AI 任务。',
    'Remove people-only comments before starting an AI task.');
  if (error.code === 'review-anchor-mismatch') return t('原批注位置不可用', 'Original comment location unavailable');
  if (error.code === 'ai-task-state-conflict') return t('任务状态已变化。请刷新 AI 任务。', 'The task status changed. Refresh AI tasks.');
  if (error.code === 'ai-task-service-limit') return projectAccessCopy(locale).service;
  if (error.code === 'ai-task-owner-limit') return projectAccessCopy(locale).account;
  if (taskCapacity(error)) return t('AI 任务已达到存储限额。', 'AI tasks have reached their storage limit.');
  if (error.status === 429) return t('AI 任务服务当前限流。请稍后重试同一请求。', 'The AI task service is rate limited. Retry the same request later.');
  return t('未能完成 AI 任务请求。', 'Could not complete the AI task request.');
}

function lineNumber(text) {
  const digits = normalizeDigits(text).trim();
  return /^\d+$/u.test(digits) ? Number(digits) : NaN;
}

function sourceConsent(draft, threads, revision, preview) {
  if (!draft) return null;
  if (!revision || draft.revision !== revision) return { problem: 'revision' };
  const thread = threads.find(({ id }) => id === draft.threadId);
  const sourceRange = { threadId: draft.threadId, fromLine: lineNumber(draft.fromLine), toLine: lineNumber(draft.toLine) };
  if (!thread || !validAiTaskSourceRange(sourceRange, [thread.id])) return { problem: 'input' };
  const result = preview?.(thread, { ...sourceRange, revision }) ?? { problem: 'anchor' };
  return result.problem ? result : { ...result, sourceRange };
}

function SharedSourceRange({ path, fromLine, toLine, revision, showTitle = true }) {
  const { t, formatNumber } = useLanguage();
  return <p className="latex-cloud-shared-source muted">
    {showTitle && <><strong>{t('共享源码范围', 'Shared source range')}</strong> · </>}<bdi>{path}</bdi> · {
      fromLine === toLine ? t('第 {line} 行', 'Line {line}', { line: formatNumber(fromLine) })
        : t('第 {from}–{to} 行', 'Lines {from}–{to}', { from: formatNumber(fromLine), to: formatNumber(toLine) })}
    {revision && <> · {t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(revision) })}</>}
  </p>;
}

function SelectedTaskThread({ thread, revision, preview, citationScope }) {
  const { t, formatNumber } = useLanguage();
  const id = useId();
  const excerptView = useRef(null);
  const markedPassage = useRef(null);
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  useEffect(() => { setKey(''); }, [citationScope]);
  const context = useMemo(() => open && revision && preview ? preview(thread, revision, citationScope, key) : null,
    [open, revision, preview, thread, citationScope, key]);
  const { anchor } = thread;
  const entry = context?.entry;
  const available = Boolean(context);
  useLayoutEffect(() => {
    if (available && excerptView.current) scrollItemIntoView(excerptView.current, markedPassage.current);
  }, [available, revision, thread.id]);
  return <li>
    <span id={id}><bdi>{anchor.path}</bdi> · {t('线程 {number}', 'Thread {number}', { number: formatNumber(thread.id) })}</span>
    <p dir="auto">{thread.body}</p>
    <blockquote className="latex-cloud-selected-quote" dir="ltr"><code>{anchor.quote}</code></blockquote>
    {preview && <details onToggle={({ currentTarget }) => {
      setOpen(currentTarget.open);
      if (!currentTarget.open) setKey('');
    }}>
      <summary aria-describedby={id}>{t('预览附近源码', 'Preview nearby source')}</summary>
      {open && (context ? <>
        <p className="muted">{t('标记段落前后各最多 {count} 个 UTF-16 单元。', 'Up to {count} UTF-16 units on each side of the marked passage.', {
          count: formatNumber(taskSourceContextUnits),
        })}</p>
        <SharedSourceRange path={anchor.path} fromLine={context.fromLine} toLine={context.toLine} revision={revision} showTitle={false} />
        <pre className="latex-source-excerpt" dir="ltr" tabIndex={0} ref={excerptView}><code>{context.prefix}<mark ref={markedPassage}>{anchor.quote}</mark>{context.suffix}</code></pre>
        {context.keys.length > 0 && <label>BibTeX
          <select value={context.keys.includes(key) ? key : ''} onChange={(event) => setKey(event.target.value)}>
            <option value="">{t('选择', 'Select')}</option>
            {context.keys.map((citeKey) => <option key={citeKey} value={citeKey}>{citeKey}</option>)}
          </select>
        </label>}
        {entry && <>
          <SharedSourceRange path={entry.path} fromLine={entry.fromLine} toLine={entry.toLine} revision={revision} showTitle={false} />
          <pre className="latex-source-excerpt" dir="ltr" tabIndex={0}><code>{entry.entry}</code></pre>
        </>}
        {!entry && context.keys.includes(key) && <p role="status">{t('该引用键没有可读取的关联 BibTeX 条目。',
          'No readable linked BibTeX entry for this key.')}</p>}
      </> : <p className="muted" role="status">{revision ? t('原批注位置不可用', 'Original comment location unavailable')
        : t('请先确认当前云端保存版本。', 'Confirm the current saved cloud version first.')}</p>)}
    </details>}
  </li>;
}

function TaskSourceRange({ draft, selectedThreads, savedRevision, result, disabled, setDraft }) {
  const { t, formatNumber } = useLanguage();
  const reviewVersion = t('请先核对当前已保存的云端版本，再共享更多源码。', 'Confirm the current saved cloud version before sharing more source.');
  const problem = result?.problem;
  return <div className="latex-cloud-source-opt-in">
    <label className="latex-checkbox">
      <input type="checkbox" checked={Boolean(draft)} disabled={disabled || !draft && !savedRevision} onChange={(event) => setDraft(event.target.checked
        ? { threadId: null, fromLine: '', toLine: '', revision: savedRevision } : null)} />
      {t('向 AI 共享更多已保存的源码', 'Share more saved source with AI')}
    </label>
    {!draft && !savedRevision && !disabled && <p className="muted">{reviewVersion}</p>}
    {draft && <fieldset className="latex-cloud-source-range" disabled={disabled}>
      <legend>{t('共享源码范围', 'Shared source range')}</legend>
      <label>{t('源码批注', 'Source comment')}
        <select value={selectedThreads.some(({ id }) => id === draft.threadId) ? draft.threadId : ''}
          onChange={(event) => setDraft({ ...draft, threadId: Number(event.target.value) || null })}>
          <option value="">{t('选择云端批注线程', 'Choose cloud review threads')}</option>
          {selectedThreads.map(({ id, anchor }) => <option key={id} value={id}>
            {t('线程 {number}', 'Thread {number}', { number: formatNumber(id) })} · {anchor.path}
          </option>)}
        </select>
      </label>
      <div className="latex-cloud-source-lines">
        <label>{t('起始行', 'First line')}
          <input type="text" inputMode="numeric" dir="ltr" maxLength={16} value={draft.fromLine}
            onChange={(event) => setDraft({ ...draft, fromLine: event.target.value })} />
        </label>
        <label>{t('结束行', 'Last line')}
          <input type="text" inputMode="numeric" dir="ltr" maxLength={16} value={draft.toLine}
            onChange={(event) => setDraft({ ...draft, toLine: event.target.value })} />
        </label>
      </div>
      {problem === 'revision' && <>
        <p className="muted" role="status">{reviewVersion}</p>
        {savedRevision && <Button onClick={() => setDraft({ ...draft, revision: savedRevision })}>
          {t('使用当前已保存版本', 'Use current saved version')}</Button>}
      </>}
      {problem === 'input' && <p className="muted">{t('请从已选批注中选择一条，并输入有效的行范围。', 'Choose a selected comment and enter a valid line range.')}</p>}
      {problem === 'anchor' && <p className="muted" role="status">{t('原批注位置不可用', 'Original comment location unavailable')}</p>}
      {problem === 'lines' && <p className="muted" role="status">{t('行范围超出已保存文件或为空。', 'This line range is outside the saved file or empty.')}</p>}
      {problem === 'length' && <p className="muted" role="status">{t('此范围太长。请选择更少的行。', 'This range is too long. Choose fewer lines.')}</p>}
      {result?.sourceRange && <>
        <SharedSourceRange {...result.sourceRange} path={result.path} revision={draft.revision} showTitle={false} />
        <p className="muted">{t('AI 可以读取此版本中下方显示的源码。', 'The AI can read the lines shown below from this saved version.')}</p>
        <pre className="latex-source-excerpt" dir="ltr">{result.text}</pre>
      </>}
    </fieldset>}
  </div>;
}

function mergeTasks(previous, incoming, replace = false) {
  const earlier = new Map(previous.map((task) => [task.id, task]));
  const rows = replace ? new Map() : earlier;
  for (const task of incoming) {
    const prior = earlier.get(task.id);
    const sameDecision = prior?.status === 'reviewed' && task.status === 'reviewed' &&
      prior.proposalRound === task.proposalRound && prior.proposalSubmittedAt === task.proposalSubmittedAt &&
      prior.proposalDecidedAt === task.proposalDecidedAt;
    const compilation = sameDecision ? preferCompilation(prior.compilation, task.compilation) : task.compilation;
    const reversal = task.reversal ?? (sameDecision ? prior.reversal : undefined);
    rows.set(task.id, compilation === task.compilation && reversal === task.reversal ? task : { ...task, compilation, reversal });
  }
  return [...rows.values()].sort((a, b) => b.id - a.id);
}

function sameEvidenceRecord(previous, current) {
  if (previous === current) return true;
  if (!previous || !current) return false;
  const fields = Object.keys(previous);
  return fields.length === Object.keys(current).length &&
    fields.every((key) => Object.hasOwn(current, key) && previous[key] === current[key]);
}

function TaskReadDetails({ reads, spans, evidenceOrigins, citation = false, openTaskRead, previewTaskRead, verifiedReadRevision, readSavedBaseline }) {
  const { t, locale, formatNumber } = useLanguage();
  const id = useId();
  const [failedRead, setFailedRead] = useState(null);
  const [previewSelection, setPreviewSelection] = useState(null);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' });
  const count = formatNumber(reads.length);
  const kind = citation ? 'citation' : 'source';
  const verifiedNote = t('此预览从当前浏览器已核对的版本还原记录中的文字。',
    'This preview reconstructs the recorded text from the verified version in this browser.');
  const baselineNote = t('这段文字来自提案的已保存基准版本。', 'This text comes from the proposal’s saved base version.');
  const prepared = citation ? {
    show: t('预览已准备的文献条目', 'Preview prepared entry'),
    hide: t('收起条目预览', 'Hide prepared entry'),
    label: t('已准备的文献条目', 'Prepared reference entry'),
    note: verifiedNote,
    problem: t('无法从已核对的稿件预览这条文献记录。', 'Could not preview the prepared entry from the verified draft.'),
  } : {
    show: t('预览已准备的摘录', 'Preview prepared excerpt'),
    hide: t('收起摘录预览', 'Hide prepared excerpt'),
    label: t('已准备的源码摘录', 'Prepared source excerpt'),
    note: verifiedNote,
    problem: t('无法从已核对的稿件预览这段已准备的摘录。', 'Could not preview the prepared excerpt from the verified draft.'),
  };
  const reported = {
    show: t('预览回执所列行', 'Preview reported lines'),
    hide: t('收起行预览', 'Hide reported lines'),
    label: t('已核对稿件的行预览', 'Reported lines from the verified draft'),
    note: t('此处显示本机已核对稿件的整行上下文。MCP 结果的起点或终点可能在行内。',
      'This preview shows whole-line context from the verified draft in this browser. The MCP result may begin or end partway through a line.'),
    problem: t('无法预览已核对稿件中的这些行。', 'Could not preview these reported lines from the verified draft.'),
  };
  const savedBaseline = citation ? {
    show: t('预览已保存基准版本的条目', 'Preview saved baseline entry'),
    hide: t('收起基准条目预览', 'Hide saved baseline entry'),
    label: t('已保存基准版本的参考文献条目', 'Saved baseline reference entry'),
    note: baselineNote,
  } : {
    show: t('预览已保存基准版本的摘录', 'Preview saved baseline excerpt'),
    hide: t('收起基准摘录预览', 'Hide saved baseline excerpt'),
    label: t('已保存基准版本的源码摘录', 'Saved baseline source excerpt'),
    note: baselineNote,
  };

  function previewMode(read, span) {
    if (read.revision === verifiedReadRevision) return 'local';
    return readSavedBaseline && span ? 'historical' : null;
  }

  const selectedRead = previewSelection && reads.find((read) => sameEvidenceRecord(previewSelection.read, read));
  const selectedSpan = selectedRead && spans?.find(({ threadId }) => threadId === selectedRead.threadId);
  const selected = selectedRead && sameEvidenceRecord(previewSelection.span, selectedSpan) &&
    previewMode(selectedRead, selectedSpan) === previewSelection.mode ? previewSelection : null;
  const controller = selected?.controller;
  const savedBaselineProblem = selected?.unavailable
    ? t('该已保存基准版本的证据不可用。', 'This saved baseline evidence is unavailable.')
    : t('未能加载基准版本的证据。请收起预览后重试。', 'Could not load saved baseline evidence. Close the preview and try again.');
  // Abort superseded requests before the next scope becomes visible.
  useLayoutEffect(() => () => controller?.abort(), [controller]);

  useEffect(() => {
    if (previewSelection && !selected) {
      setPreviewSelection((current) => current === previewSelection ? null : current);
    }
  }, [previewSelection, selected]);

  function selectPreview(next) {
    controller?.abort();
    if (next?.mode !== 'historical') {
      setPreviewSelection(next);
      return;
    }
    const request = new AbortController();
    const pending = { ...next, controller: request, busy: true };
    setPreviewSelection(pending);

    function finish(outcome) {
      if (request.signal.aborted) return;
      setPreviewSelection((current) => current === pending ? { ...next, ...outcome } : current);
    }

    void readSavedBaseline(kind, next.read.threadId, request.signal).then(
      (text) => finish({ preview: { text } }), (error) => finish({ unavailable: error.status === 404 }),
    );
  }

  return <details className={citation ? 'latex-cloud-citation-reads' : 'latex-cloud-source-reads'}
    onToggle={({ currentTarget }) => { if (!currentTarget.open) selectPreview(null); }}>
    <summary onClick={({ currentTarget }) => { if (currentTarget.parentElement.open) selectPreview(null); }}>
      {citation ? t('已准备的参考文献（{count}）', 'Prepared references ({count})', { count })
        : t('已准备的源码摘录（{count}）', 'Prepared source excerpts ({count})', { count })}
    </summary>
    {!citation && reads.some(({ revision }) => revision === verifiedReadRevision) && <p className="latex-cloud-source-read-note">
      {t('行号标出已准备摘录的位置，摘录的起点或终点可能在行内。', 'The prepared excerpt can begin or end partway through a reported line.')}
    </p>}
    <ul className="latex-cloud-source-read-list" role="list">
      {reads.map((read) => {
        const { threadId, revision, key, path, fromLine, toLine, recordedAt } = read;
        const fileId = `${id}-file-${threadId}`;
        const linesId = `${id}-lines-${threadId}`;
        const previewId = `${id}-preview-${threadId}`;
        const locationIds = `${fileId} ${linesId}`;
        const available = revision === verifiedReadRevision;
        const span = spans?.find((item) => item.threadId === threadId);
        const grants = evidenceOrigins?.find((origin) => origin.kind === kind && origin.threadId === threadId)?.grants;
        const mode = previewMode(read, span);
        const historical = mode === 'historical';
        const previewing = selected !== null && selectedRead === read;
        const busy = previewing && selected.busy;
        const preview = previewing && (historical ? selected.preview : previewTaskRead(read, span));
        const copy = historical ? savedBaseline : span ? prepared : reported;
        return <li key={threadId}>
          {citation && <bdi className="latex-cloud-source-read-path"><strong>{key}</strong></bdi>}
          <bdi id={fileId} className="latex-cloud-source-read-path">{path}</bdi>
          <div className="latex-cloud-source-read-meta muted">
            <span>{t('线程 {number}', 'Thread #{number}', { number: formatNumber(threadId) })}</span>
            <span>{t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(revision) })}</span>
            <span id={linesId}>{fromLine === toLine ? t('第 {line} 行', 'Line {line}', { line: formatNumber(fromLine) })
              : t('第 {from}–{to} 行', 'Lines {from}–{to}', { from: formatNumber(fromLine), to: formatNumber(toLine) })}</span>
            <time dateTime={recordedAt}>{t('准备于 {date}', 'Prepared on {date}', { date: date.format(new Date(recordedAt)) })}</time>
          </div>
          {grants?.length > 0 && <div className="latex-cloud-source-read-meta muted">
            <span>{t('通过以下授权准备', 'Prepared under')}</span>
            {grants.map((grant) => <AiHostGrantLabel key={grant.grantId} {...grant} />)}
          </div>}
          {mode && <>
            <div className="latex-inline-actions">
              {available && openTaskRead && <Button className="latex-cloud-open-read" aria-describedby={locationIds}
                onClick={() => setFailedRead(openTaskRead(read) ? null : read)}>{t('打开回执所列行', 'Open reported lines')}</Button>}
              <Button className="latex-cloud-open-read" aria-describedby={locationIds} aria-expanded={previewing} aria-controls={previewId}
                onClick={() => selectPreview(previewing ? null : { read, span, mode })}>
                {previewing ? copy.hide : copy.show}
              </Button>
            </div>
            <div id={previewId} className="latex-cloud-task-read-preview" hidden={!previewing}
              role={preview ? 'region' : undefined} aria-label={preview ? copy.label : undefined}>
              {preview ? <>
                <p className="latex-cloud-source-read-note">{copy.note}</p>
                <pre className="latex-source-excerpt" dir="ltr" tabIndex={0}><code>{preview.text}</code></pre>
                {preview.truncated && <p className="latex-cloud-source-read-note">{t('本机预览已截断。', 'This local preview is truncated.')}</p>}
              </> : busy ? <Loader>{t('正在读取已保存基准版本的证据…', 'Loading saved baseline evidence…')}</Loader>
                : previewing && <p className="latex-cloud-source-read-error" role="alert">
                {historical ? savedBaselineProblem : copy.problem}
              </p>}
            </div>
          </>}
          {available && failedRead === read && <p className="latex-cloud-source-read-error" role="alert">
            {t('无法从已核对的草稿打开回执所列的行。', 'Could not open these reported lines from the verified draft.')}
          </p>}
        </li>;
      })}
    </ul>
  </details>;
}

function ProposalPreparedEvidence({ task, proposal, previewTaskRead, verifiedReadRevision, readSavedBaseline }) {
  const { t } = useLanguage();
  const heading = useId();
  const { preparedEvidence } = proposal;
  const recorded = preparedEvidence !== undefined;
  const evidence = preparedEvidence ?? task;
  const submittedAt = Date.parse(proposal.submittedAt);
  const eligible = (read) => read.revision === proposal.baseRevision && Date.parse(read.recordedAt) <= submittedAt;
  const sourceReads = recorded ? evidence.sourceReads : evidence.sourceReads?.filter(eligible);
  const citationReads = recorded ? evidence.citationReads : evidence.citationReads?.filter(eligible);
  if (!sourceReads?.length && !citationReads?.length) return null;

  const preview = { previewTaskRead, verifiedReadRevision, readSavedBaseline: recorded ? readSavedBaseline : null,
    evidenceOrigins: recorded ? proposal.evidenceOrigins : undefined };
  const label = recorded ? t('提交时的任务证据', 'Task evidence at submission') : t('这项提案的任务证据', 'Task evidence for this proposal');
  return <section className="latex-cloud-proposal-evidence" aria-labelledby={heading}>
    <h3 id={heading}>{label}</h3>
    <p className="latex-cloud-source-read-note">{recorded
      ? t('提交提案时保存了任务中与提案基准版本对应的最新读取记录。任务授权范围内的任何 AI 助手都可能进行了这些读取。',
        'The task’s latest reads for the proposal’s base version were saved at submission. Any AI assistant authorized for this task may have made those reads.')
      : t('这些任务回执对应提案的基准版本，在提案提交时或此前已记录。任务授权范围内的任何 AI 助手都可能进行了这些读取。',
        'These task receipts match the proposal’s base version and were recorded by submission. Any AI assistant authorized for this task may have made those reads.')}</p>
    {sourceReads?.length > 0 && <TaskReadDetails reads={sourceReads} spans={evidence.sourceReadSpans} {...preview} />}
    {citationReads?.length > 0 && <TaskReadDetails reads={citationReads} spans={evidence.citationReadSpans} {...preview} citation />}
  </section>;
}

function taskModes(t) {
  return {
    auto: t('由 AI 选择', 'Let AI choose'),
    comments: t('只留批注', 'Comments only'),
    propose: t('提出修改', 'Propose changes'),
    edit: t('直接改稿', 'Edit directly'),
  };
}

function TaskRecord({ task, Actor, threads, openThread, focus, mayCancel, cancel, disabled, hostAccess, reviewProposal, viewEvidence, openTaskRead, previewTaskRead, verifiedReadRevision }) {
  const { t, locale, formatNumber } = useLanguage();
  const canceled = task.status === 'canceled';
  const reviewed = task.status === 'reviewed';
  const claimed = task.status === 'processing';
  const replied = Boolean(task.replyCount && (claimed || task.status === 'waiting'));
  const reviewLabel = task.awaitingMyDecision === true
    ? t('待我决定', 'Awaiting my decision') : t('待审阅', 'Pending review');
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const readActions = { openTaskRead, previewTaskRead, verifiedReadRevision, evidenceOrigins: task.evidenceOrigins };
  const versionLabel = t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(task.revision) });
  const threadLabel = t('批注线程 {threads}', 'Review threads {threads}', {
    threads: new Intl.ListFormat(locale).format(task.threadIds.map(formatNumber)),
  });
  const passage = task.threadIds.length === 1 && threads.get(task.threadIds[0])?.anchor;
  const reference = task.reference;
  const title = reference && [reference.title || reference.key, reference.year && '(' + reference.year + ')'].filter(Boolean).join(' ');
  const taskActions = !canceled && mayCancel && (hostAccess || !reviewed) && <>
    {hostAccess && <AiTaskHostAccess task={task} threads={threads} disabled={disabled} {...hostAccess} />}
    {!reviewed && <div className="latex-inline-actions">
      <Button disabled={disabled} onClick={() => cancel(task)}>{t('取消任务', 'Cancel task')}</Button>
    </div>}
  </>;
  return <article className="latex-cloud-thread" data-review-task={task.id} aria-label={discussionPreview(title || task.instructions)} tabIndex={-1} ref={focus}>
    <header><Actor actor={task.actor} committedAt={task.createdAt} compact />
      <span className="latex-cloud-review-state" data-task-status={replied ? 'replied' : task.status}>
        {canceled ? t('已取消', 'Canceled') : task.reversal ? t('修改已撤回', 'Changes reverted')
          : reviewed ? t('已审阅', 'Reviewed') : task.status === 'review' ? reviewLabel
          : replied ? t('AI 已回复 · {count}', 'AI replied · {count}', { count: formatNumber(task.replyCount) })
          : claimed ? t('已由 AI 助手领取', 'Claimed by an AI assistant') : t('尚无稿件提案', 'No manuscript proposal yet')}
      </span></header>
    {reference ? <div className="latex-cloud-review-citation">
      <strong dir="auto">{title}</strong>
      <span><bdi>{reference.path}</bdi>{reference.title && <> · <bdi>{reference.key}</bdi></>}</span>
    </div> : passage?.quote && <div className="latex-cloud-review-citation">
      <span><bdi>{passage.path}</bdi></span>
      <blockquote className="latex-cloud-discussion-preview" dir="auto">{discussionPreview(passage.quote)}</blockquote>
    </div>}
    {task.mode && <small className="muted">{taskModes(t)[task.mode]}</small>}
    <p className="latex-cloud-task-instructions" dir="auto">{task.instructions}</p>
    {!canceled && !(mayCancel && hostAccess) && taskHasPeopleOnlyComment(task, threads) && <PausedTaskAccess />}
    <div className="latex-inline-actions">
      {task.proposalSubmittedAt && <Button className="latex-cloud-review-proposal" icon={FileDiff} aria-haspopup="dialog"
        onClick={(event) => reviewProposal(task, event.currentTarget)}>{t('审阅提案', 'Review proposal')}</Button>}
      <TaskDiscussion threadIds={task.threadIds} threads={threads} openThread={openThread} />
      <Button icon={Paperclip} aria-haspopup="dialog" aria-label={t('共享的稿件证据', 'Shared manuscript evidence')}
        onClick={(event) => viewEvidence(task, event.currentTarget)}>{t('证据', 'Evidence')}</Button>
    </div>
    <details className="latex-cloud-technical-details muted">
      <summary>{t('技术详情', 'Technical details')}</summary>
      <p>{t('任务 {number}', 'Task {number}', { number: formatNumber(task.id) })} · {threadLabel} · {versionLabel}</p>
    </details>
    {task.sourceRange && <SharedSourceRange {...task.sourceRange} />}
    {claimed && <time dateTime={task.claimedAt} className="muted">{t('领取于 {date}', 'Claimed on {date}', {
      date: date.format(new Date(task.claimedAt)),
    })}</time>}
    {canceled && <time dateTime={task.canceledAt} className="muted">{t('取消于 {date}', 'Canceled on {date}', {
      date: date.format(new Date(task.canceledAt)),
    })}</time>}
    {taskActions && task.proposalSubmittedAt
      ? <details><summary>{t('更多操作', 'More actions')}</summary>{taskActions}</details>
      : taskActions}
    {task.sourceReads?.length > 0 && <TaskReadDetails reads={task.sourceReads} spans={task.sourceReadSpans} {...readActions} />}
    {task.citationReads?.length > 0 && <TaskReadDetails reads={task.citationReads} spans={task.citationReadSpans} {...readActions} citation />}
  </article>;
}

export function CloudReviewTasks({
  active, projectId, projectRole, checkpoint, capability, revision, cloudRevision, threads, draft, openThreads, composerFocus, instructionFocus, updateDraft,
  reviewIssue, checkReview, checkingReview, reviewRetrying, Actor, confirmedSavedRevision, compileProposal, compileSharedPreview, compileBusy, proposalBuild, trialCompiler,
  openThread, openTaskRead,
  previewTaskRead, previewTaskSourceRange, previewTaskContext, openProposalSource, locateProposalChange, openProposalPdf, savedProposalSource,
  closeDock, readOnly = false, retireTaskSession,
  localEvidence, evidenceDoc, readSavedSource, readSavedBinary, canManageSavedExcerpts, canReadTeamWorksheet,
  openEvidenceSource, openEvidencePreview, locateCloudEvidence, focusMcp, focusPending,
  reviewQueue, taskTarget, worksheetHandoff, compileThreadCurrent, savedTaskRevision, verifySavedTaskThreads,
}) {
  const { t, locale, formatNumber } = useLanguage();
  const owner = capability?.checkpointOwner;
  const [view, setView] = useState(emptyView);
  const [write, setWrite] = useState(emptyWrite);
  const [composing, setComposing] = useState(false);
  const [reviewFilter, setReviewFilter] = useState('pending');
  const supportsReviewQueue = !readOnly && reviewQueue?.supported;
  const checkingReviewQueue = !readOnly && reviewQueue?.checking;
  const filter = supportsReviewQueue && !worksheetHandoff ? reviewFilter : 'all';
  const [proposalSelection, setProposalSelection] = useState(null);
  useEffect(() => { if (focusMcp) setProposalSelection(null); }, [focusMcp]);
  useEffect(() => {
    if (focusPending) setReviewFilter('pending');
    else if (focusMcp || taskTarget) setReviewFilter('all');
  }, [focusMcp, focusPending, taskTarget]);
  const [proposalOpener, focusProposalOpener] = useFocusRequest();
  const [evidenceSelection, setEvidenceSelection] = useState(null);
  const [evidenceOpener, focusEvidenceOpener] = useFocusRequest();
  const [tasksRegion, focusTasksRegion] = useFocusRequest({ preventScroll: true });
  const worksheetHeading = useRef(null);
  const worksheetHeadingId = useId();
  const savedVersionLabel = useId();
  const worksheetSource = worksheetHandoff?.selection;
  const proposalDrafts = useRef({ owner: null, projectId: null, entries: new Map() });
  const taskPages = useRef(null);
  const readRequest = useRef(null);
  const lastFocusedTarget = useRef(null);
  const writing = useRef(null);
  const savedTaskCheck = useRef(null);
  const instructionInput = useRef(null);
  const handledInstructionFocus = useRef(null);
  const verifiedView = owner && view.capability === capability ? view : emptyView;
  const currentView = verifiedView.filter === filter ? verifiedView : emptyView;
  const retryMessage = accountReadRetryMessage(webLocale(locale).id);
  const citationScope = currentView.busy ? undefined : currentView.taskCitationScope;
  const currentWrite = owner && write.owner === owner ? write : emptyWrite;
  const verifiedReadRevision = typeof previewTaskRead === 'function' && confirmedSavedRevision === cloudRevision ? confirmedSavedRevision : null;
  const { instructions, pending, sourceRange: rangeDraft, decisionDelegateThreadId, compileThread } = draft;
  const mode = (pending?.action.type === 'create' ? pending.action.mode : draft.mode) ?? 'auto';
  const shownIds = pending?.action.type === 'create' ? pending.action.threadIds : draft.threadIds;
  const selectedThreads = threads.filter(({ id }) => shownIds.includes(id));
  const hasPeopleOnlyComments = selectedThreads.some(({ aiAccess }) => aiAccess === false);
  const threadsById = useMemo(() => new Map(threads.map((thread) => [thread.id, thread])), [threads]);
  const savedRangeRevision = confirmedSavedRevision === revision && confirmedSavedRevision === cloudRevision ? revision : null;
  const compileThreadReady = active && compileThread && compileThreadCurrent?.(compileThread);
  const saving = currentWrite.status === 'saving';
  const checkingSavedTask = currentWrite.status === 'checking-saved';
  const savedThreadTask = !revision && savedTaskRevision && !compileThread && !rangeDraft &&
    decisionDelegateThreadId === undefined && selectedThreads.length > 0 && selectedThreads.length === draft.threadIds.length &&
    selectedThreads.every(({ actor }) => actor.kind !== 'ai');
  const member = verifiedView.member;
  const decisionThreads = selectedThreads.filter(({ actor }) => actor?.role === 'editor' && actor.id !== member?.id);
  const confirmedDelegate = decisionThreads.some(({ id }) => id === decisionDelegateThreadId);
  const accessLost = accessDenied(currentView.error) || currentWrite.error?.code === 'review-session-changed';
  const mayWrite = !readOnly && draft.owner === owner && !accessLost && !currentView.error && canEdit(member);
  useEffect(() => {
    const request = instructionFocus;
    if (!request || handledInstructionFocus.current === request) return;
    // A committed task form holds focus while the task service confirms the member's role.
    const input = instructionInput.current;
    const current = active && request.capability === capability && request.draft === draft &&
      request.role === projectRole && (!member || member.role === projectRole) &&
      !accessLost && !currentView.error && selectedThreads.length === 1;
    if (!current || !input || input.form !== input.ownerDocument.activeElement || !input.getClientRects().length) {
      handledInstructionFocus.current = request;
      return;
    }
    if (input.disabled) return;
    handledInstructionFocus.current = request;
    input.focus();
  });
  const worksheetReady = active && owner && canManageSavedExcerpts && worksheetHandoff?.isCurrent(verifiedReadRevision);
  const mayChooseWorksheet = worksheetReady && member?.role === 'owner' && draft.owner === owner && !accessLost && !currentView.error;
  function canChooseWorksheet(task, threadId) {
    return mayChooseWorksheet && task && task.status !== 'canceled' && task.threadIds.includes(threadId) &&
      worksheetHandoff.matchesThread(threadsById.get(threadId));
  }
  const evidenceRow = active && owner && member && !accessLost && evidenceSelection?.capability === capability &&
    currentView.tasks.find(({ id }) => id === evidenceSelection.taskId);
  const worksheetChoice = evidenceSelection?.worksheet;
  const evidenceTask = worksheetSource ?
    (worksheetChoice?.source === worksheetSource && worksheetChoice.revision === verifiedReadRevision &&
      canChooseWorksheet(evidenceRow, worksheetChoice.threadId) ? evidenceRow : null) : !worksheetChoice && evidenceRow;
  const pendingEvidence = evidenceTask && draft.evidenceOperations?.find(({ taskId }) => taskId === evidenceTask.id);
  useLayoutEffect(() => {
    if (active && worksheetSource) worksheetHeading.current?.focus();
  }, [active, worksheetSource]);
  useEffect(() => {
    if (!evidenceSelection || evidenceTask) return;
    setEvidenceSelection(null);
    const heading = worksheetHeading.current;
    if (worksheetChoice && heading?.ownerDocument.activeElement === heading?.ownerDocument.body) heading?.focus();
  }, [evidenceSelection, evidenceTask, worksheetChoice]);
  const proposalRow = active && owner && !accessLost && !worksheetSource && proposalSelection &&
    proposalSelection.projectId === projectId && proposalSelection.capability === capability &&
    currentView.tasks.find((task) => task.id === proposalSelection.task.id && task.proposalSubmittedAt);
  const followingReopened = proposalRow && proposalSelection.reopenedRound !== undefined &&
    proposalSelection.reopenedRound === proposalRow.proposalRound &&
    proposalRow.proposalSubmittedAt === proposalSelection.task.proposalSubmittedAt;
  const requestedProposal = followingReopened ? proposalRow : proposalSelection?.historical ?? proposalSelection?.task;
  const viewingEarlierRound = Boolean(proposalRow && (requestedProposal.proposalRound ?? 1) < (proposalRow.proposalRound ?? 1));
  const historicalProposal = useMemo(() => {
    if (!viewingEarlierRound) return null;
    // A later submission requires a decision on the previous round. Pin even a legacy first round on readback.
    if (requestedProposal.status === 'reviewed' && requestedProposal.proposalRound !== undefined) return requestedProposal;
    return { ...requestedProposal, proposalRound: requestedProposal.proposalRound ?? 1 };
  }, [requestedProposal, viewingEarlierRound]);
  const matchingCurrent = proposalRow && (requestedProposal.proposalRound ?? 1) === (proposalRow.proposalRound ?? 1) &&
    requestedProposal.proposalSubmittedAt === proposalRow.proposalSubmittedAt;
  const proposalTask = historicalProposal || (matchingCurrent ? requestedProposal : null);
  const proposalKey = proposalTask && JSON.stringify([owner, projectId, proposalTask.id, proposalTask.proposalRound ?? 1, proposalTask.proposalSubmittedAt]);
  const canRetainProposalDraft = Boolean(proposalTask && !historicalProposal && proposalRow.status !== 'canceled' && !readOnly && canEdit(member));
  const initialProposalDraft = canRetainProposalDraft && proposalDrafts.current.owner === owner && proposalDrafts.current.projectId === projectId
    ? proposalDrafts.current.entries.get(proposalKey) : undefined;

  useEffect(() => {
    if (proposalSelection && !proposalTask) setProposalSelection(null);
    else if (followingReopened) setProposalSelection({
      ...proposalSelection, task: proposalRow, historical: undefined, reopenedRound: undefined,
    });
  }, [followingReopened, proposalRow, proposalSelection, proposalTask]);
  useEffect(() => {
    if (owner && (proposalDrafts.current.owner !== owner || proposalDrafts.current.projectId !== projectId)) {
      proposalDrafts.current = { owner, projectId, entries: new Map() };
    }
  }, [owner, projectId]);

  useEffect(() => {
    if (!active) {
      taskPages.current = null;
      return;
    }
    if (!owner || checkingReviewQueue) return;
    if (taskPages.current?.owner !== owner || taskPages.current.projectId !== projectId ||
        taskPages.current.checkpoint !== checkpoint || taskPages.current.filter !== filter) {
      taskPages.current = { owner, projectId, checkpoint, filter, through: 0, individualIds: new Set() };
    }
    const pages = taskPages.current;
    const controller = new AbortController();
    const { signal } = controller;
    let retrying = false;
    const options = {
      signal, checkpointOwner: owner, supportsReviewQueue,
      onRetry() {
        retrying = true;
        report((state) => ({ ...state, retrying: true }));
      },
    };
    const pageOptions = { ...options, reviewFilter: filter };
    const queuedTasks = new Map();
    const expiryTimers = new Map();
    let readingConfirmations;
    let queuedPage;
    let reading = false;
    let targetedReads = false;
    let requestedTask;
    let pageEnd = 0;

    function clearExpiryTimers() {
      for (const timer of expiryTimers.values()) clearTimeout(timer);
      expiryTimers.clear();
    }

    function finishConfirmations(confirmations, hostAccess) {
      for (const confirm of confirmations ?? []) confirm(hostAccess);
    }

    function clearQueuedTasks() {
      for (const { confirmations } of queuedTasks.values()) finishConfirmations(confirmations);
      queuedTasks.clear();
    }

    function scheduleExpiryRead(id, delay, expiryAttempt) {
      clearTimeout(expiryTimers.get(id));
      expiryTimers.delete(id);
      if (delay > maxTimerDelay) return;
      expiryTimers.set(id, setTimeout(() => {
        expiryTimers.delete(id);
        refreshTask(id, { expiryAttempt });
      }, delay));
    }

    function scheduleExpiryRefresh({ id, processingExpiresInMs }) {
      if (processingExpiresInMs === undefined) {
        clearTimeout(expiryTimers.get(id));
        expiryTimers.delete(id);
        const queued = queuedTasks.get(id);
        if (queued?.expiryOnly) queuedTasks.delete(id);
        else if (queued) queued.expiryAttempt = undefined;
        return;
      }
      targetedReads = true;
      scheduleExpiryRead(id, processingExpiresInMs, 0);
    }

    function report(change) {
      setView((state) => {
        const previous = state.capability === capability ? state.filter === filter ? state : { ...emptyView, member: state.member } : emptyView;
        return { ...change(previous), capability, filter };
      });
    }

    async function readIndividual(id, retryRead) {
      const readOptions = { ...options, retryRead };
      const result = targetedReads ? await readAccountAiTask(projectId, id, readOptions) : await readAccountAiTasks(projectId, id - 1, readOptions);
      const task = result.tasks.find((row) => row.id === id);
      if (!task) throw new Error('The saved AI task could not be read.');
      return { ...result, tasks: [task] };
    }

    async function drain() {
      if (reading || signal.aborted) return;
      reading = true;
      try {
        while (!signal.aborted && (queuedPage !== undefined || queuedTasks.size)) {
          const after = queuedPage;
          const taskId = after === undefined ? queuedTasks.keys().next().value : undefined;
          queuedPage = undefined;
          // Notices arriving after this read starts must have a chance to read newer state.
          const taskRead = queuedTasks.get(taskId);
          readingConfirmations = taskRead?.confirmations;
          if (taskId) queuedTasks.delete(taskId);
          let confirmedGrant;
          try {
            // Expiry and grant confirmation already handle uncertain responses at the workflow level.
            const retryRead = taskRead?.expiryAttempt === undefined && !taskRead?.confirmations.length;
            let result = taskId ? await readIndividual(taskId, retryRead)
              : await readAccountAiTasks(projectId, after, pageOptions);
            const { tasks, hasMore } = result;
            let confirmedTasks = tasks;
            if (signal.aborted) return;
            if (taskId) {
              const [task] = tasks;
              const { member: currentMember, hostAccessEnabled, projectHostAccessEnabled, taskCitationScope } = result;
              if (taskId > pageEnd) pages.individualIds.add(taskId);
              scheduleExpiryRefresh(task);
              report((state) => ({ ...state, member: currentMember, hostAccessEnabled, projectHostAccessEnabled, taskCitationScope,
                tasks: mergeTasks(state.tasks, [task]), taskReadError: null }));
              if (hostAccessEnabled && canCancel(currentMember, task.actor.id)) {
                const { hostAccessExpiresAt, hostAccessGrantId } = task;
                confirmedGrant = { hostAccessExpiresAt, hostAccessGrantId };
              }
            } else {
              const end = tasks.at(-1)?.id ?? after;
              const displayed = [...tasks];
              let taskReadError;
              if (!after && hasMore) {
                // Recheck individually shown rows beyond the requested pages before replacing the visible list.
                for (const id of pages.individualIds) {
                  if (id <= Math.max(end, pages.through)) continue;
                  try {
                    result = await readAccountAiTask(projectId, id, options);
                    if (signal.aborted) return;
                    displayed.push(result.tasks[0]);
                  } catch (error) {
                    if (signal.aborted || accessDenied(error)) throw error;
                    taskReadError ??= error;
                  }
                }
              }
              pageEnd = end;
              for (const id of pages.individualIds) {
                if (!hasMore || id <= end) pages.individualIds.delete(id);
              }
              if (!after) {
                clearExpiryTimers();
                const loadedIds = new Set(displayed.map(({ id }) => id));
                for (const [id, { expiryOnly }] of queuedTasks) {
                  if (expiryOnly && !loadedIds.has(id)) queuedTasks.delete(id);
                }
              }
              confirmedTasks = displayed;
              displayed.forEach(scheduleExpiryRefresh);
              const { member: currentMember, hostAccessEnabled, projectHostAccessEnabled, taskCitationScope } = result;
              // Catch up the requested pages after verification using fresh rows and server cursors.
              if (after) pages.through = Math.max(pages.through, end);
              if (queuedPage === undefined && hasMore && end < pages.through) queuedPage = end;
              const busy = queuedPage !== undefined;
              report((state) => {
                // Automatic page recovery belongs to the same refresh as the individual reads.
                const readError = taskReadError ?? (after ? state.taskReadError : null);
                return { member: currentMember, hostAccessEnabled, projectHostAccessEnabled, taskCitationScope: readError ? undefined : taskCitationScope,
                  tasks: mergeTasks(state.tasks, displayed, !after), after: end, hasMore, busy, ...(readError && { taskReadError: readError }) };
              });
            }
            if (requestedTask && confirmedTasks.some(({ id }) => id === requestedTask.id)) {
              requestedTask = null;
              report((state) => ({ ...state, openedTask: taskTarget }));
            } else if (requestedTask && !taskId && queuedPage === undefined) {
              targetedReads = true;
              refreshTask(requestedTask.id);
            }
          } catch (error) {
            if (signal.aborted) return;
            if (accessDenied(error)) {
              retireTaskSession?.(error);
              pages.through = 0;
              pages.individualIds.clear();
              clearExpiryTimers();
              clearQueuedTasks();
              queuedPage = undefined;
              report(() => ({ ...emptyView, error }));
            } else if (taskId) {
              report((state) => ({ ...state, taskCitationScope: undefined, taskReadError: error }));
              const attempt = taskRead?.expiryAttempt;
              const backoff = expiryRetryDelays[attempt];
              if (backoff !== undefined && unconfirmed(error)) {
                scheduleExpiryRead(taskId, Math.max(backoff, error.retryAfterMs ?? 0), attempt + 1);
              }
            } else {
              const busy = queuedPage !== undefined;
              report((state) => ({ ...state, taskCitationScope: undefined, busy, error }));
            }
          } finally {
            if (retrying) {
              retrying = false;
              if (!signal.aborted) report((state) => ({ ...state, retrying: false }));
            }
            finishConfirmations(readingConfirmations, confirmedGrant);
            readingConfirmations = undefined;
          }
        }
      } finally { reading = false; }
    }

    function load(after = 0) {
      if (!after) requestedTask = taskTarget?.capability === capability ? taskTarget : null;
      queuedPage = after;
      report((state) => ({ ...state, busy: true, retrying, error: null, taskReadError: null }));
      void drain();
    }

    function refreshTask(taskId, { expiryAttempt, confirmHostAccess = false } = {}) {
      if (signal.aborted) return;
      // Preserve a room notice or explicit refresh already queued for this task.
      const expiryOnly = expiryAttempt !== undefined;
      const queued = queuedTasks.get(taskId) ?? { expiryOnly, confirmations: [] };
      if (expiryOnly) queued.expiryAttempt ??= expiryAttempt;
      else queued.expiryOnly = false;
      if (confirmHostAccess) targetedReads = true;
      const confirmation = confirmHostAccess ? new Promise((resolve) => queued.confirmations.push(resolve)) : undefined;
      queuedTasks.set(taskId, queued);
      void drain();
      return confirmation;
    }

    readRequest.current = { owner, projectId, capability, load, refreshTask };
    const unsubscribe = checkpoint?.subscribeAiTaskChange?.((taskId) => {
      targetedReads = true;
      refreshTask(taskId);
    });
    load();
    return () => {
      controller.abort();
      clearExpiryTimers();
      clearQueuedTasks();
      finishConfirmations(readingConfirmations);
      readingConfirmations = undefined;
      unsubscribe?.();
      if (readRequest.current?.load === load) readRequest.current = null;
    };
  }, [active, projectId, checkpoint, capability, owner, filter, checkingReviewQueue, supportsReviewQueue, taskTarget, retireTaskSession]);

  useEffect(() => () => writing.current?.abort(), []);
  useLayoutEffect(() => () => savedTaskCheck.current?.abort(), [active, capability, savedTaskRevision]);

  async function send(operation, verify) {
    if (!mayWrite || writing.current ||
        (operation.action.type === 'cancel' && !canCancel(member, operation.creatorId))) return;
    const checking = pending?.id === operation.id;
    const controller = new AbortController();
    const { signal } = controller;
    writing.current = controller;
    let beganWrite = false;
    try {
      if (verify) {
        savedTaskCheck.current = controller;
        setWrite({ owner, status: 'checking-saved' });
        await verify(signal);
        signal.throwIfAborted();
      }
      if (!updateDraft(owner, (current) => {
        if (current.pending && current.pending.id !== operation.id || operation.action.type === 'create' && current.compileThread !== compileThread ||
            verify && current !== draft) return null;
        return { pending: operation };
      })) return;
      if (savedTaskCheck.current === controller) savedTaskCheck.current = null;
      beganWrite = true;
      setWrite({ owner, status: 'saving' });
      const task = await postAccountAiTask(projectId, operation.id, operation.action, { signal, checkpointOwner: owner });
      if (signal.aborted) return;
      const created = operation.action.type === 'create';
      if (created && task.actor.id !== member.id) throw new Error('The AI task author could not be confirmed.');
      if (created && operation.sourcePath !== task.sourceRange?.path) throw new Error('The AI task source file could not be confirmed.');
      if (!updateDraft(owner, (current) => current.pending?.id === operation.id ? {
        pending: null,
        ...(created && { instructions: '', mode: undefined, sourceRange: null, decisionDelegateThreadId: undefined, compileThread: undefined,
          threadIds: current.threadIds.filter((id) => !operation.action.threadIds.includes(id)) }),
      } : null)) return;
      setWrite({ owner, status: created ? 'created' : 'canceled' });
      if (created && filter === 'pending') setReviewFilter('mine');
      // A replay can return the original waiting receipt after the task has moved on.
      if (readRequest.current?.owner === owner) readRequest.current.refreshTask(task.id);
    } catch (error) {
      if (signal.aborted) return;
      if (!beganWrite) {
        setWrite({ owner, status: 'rejected', error });
      }
      else if (unconfirmed(error) || checking && accessDenied(error) && error.code !== 'proposal-decision-access') {
        setWrite({ owner, status: 'retry', error });
      }
      else {
        updateDraft(owner, (current) => current.pending?.id === operation.id ? { pending: null } : null);
        setWrite({ owner, status: 'rejected', error });
      }
      if ((accessDenied(error) || error.code === 'ai-task-state-conflict') && readRequest.current?.owner === owner) readRequest.current.load();
    } finally {
      if (savedTaskCheck.current === controller) {
        savedTaskCheck.current = null;
        setWrite((current) => current.owner === owner && current.status === 'checking-saved' ? emptyWrite : current);
      }
      if (writing.current === controller) writing.current = null;
    }
  }

  function create(event) {
    event.preventDefault();
    const text = instructions.trim();
    const preference = mode === 'auto' ? {} : { mode };
    if (!mayWrite || pending || currentView.busy || hasPeopleOnlyComments || !(revision || savedThreadTask) ||
        !selectedThreads.length || !text || !text.isWellFormed()) return;
    if (compileThread) {
      if (selectedThreads.length !== 1 || selectedThreads[0].id !== compileThread.threadId ||
          !compileThreadCurrent?.(compileThread)) return;
      void send({ id: newId(), action: { type: 'create', threadIds: [compileThread.threadId], revision: compileThread.revision, instructions: text, ...preference } });
      return;
    }
    const consent = sourceConsent(rangeDraft, selectedThreads, savedRangeRevision, previewTaskSourceRange);
    if (rangeDraft && !consent?.sourceRange) return;
    if (decisionDelegateThreadId !== undefined && !confirmedDelegate) return;
    const threadIds = selectedThreads.map(({ id }) => id).sort((a, b) => a - b);
    if (savedThreadTask) {
      const action = { type: 'create', threadIds, revision: savedTaskRevision, instructions: text, ...preference };
      void send({ id: newId(), action }, (signal) => verifySavedTaskThreads(savedTaskRevision, selectedThreads, signal));
      return;
    }
    const action = { type: 'create', threadIds, revision, instructions: text, ...preference,
      ...(consent && { sourceRange: consent.sourceRange }),
      ...(decisionDelegateThreadId !== undefined ? { decisionDelegateThreadId } : !consent && { useLatestIfUnchanged: true }) };
    void send({ id: newId(), action, ...(consent && { sourcePath: consent.path }) });
  }

  function setRangeDraft(sourceRange) {
    if (updateDraft(owner, ({ pending }) => pending ? null : { sourceRange })) setWrite(emptyWrite);
  }

  function cancel(task) {
    if (!pending && !currentView.busy && task.status !== 'canceled' && task.status !== 'reviewed') {
      void send({ id: newId(), creatorId: task.actor.id, action: { type: 'cancel', taskId: task.id } });
    }
  }

  function rememberProposalDraft(draft) {
    const scope = proposalDrafts.current;
    if (!canRetainProposalDraft || scope.owner !== owner || scope.projectId !== projectId || !proposalKey) return;
    if (draft) scope.entries.set(proposalKey, draft);
    else scope.entries.delete(proposalKey);
  }

  function focusReplyTask(node) {
    if (node && lastFocusedTarget.current !== taskTarget) {
      lastFocusedTarget.current = taskTarget;
      node.focus();
    }
  }

  function rememberEvidenceOperation(operation, completedId) {
    if (!evidenceTask) return false;
    const taskId = evidenceTask.id;
    return updateDraft(owner, ({ evidenceOperations = [] }) => {
      const current = evidenceOperations.find((entry) => entry.taskId === taskId);
      if (operation) return current ? null : { evidenceOperations: [...evidenceOperations, { ...operation, taskId }] };
      return current?.id === completedId
        ? { evidenceOperations: evidenceOperations.filter((entry) => entry.taskId !== taskId) } : null;
    });
  }

  function showProposalRound(date) {
    if (!proposalRow) return;
    const historical = date ? { ...proposalRow, proposalRound: date.round, status: 'reviewed',
      proposalSubmittedAt: date.submittedAt, proposalDecidedAt: date.decidedAt } : undefined;
    setProposalSelection({ ...proposalSelection, task: proposalRow, historical, reopenedRound: undefined });
  }

  function showWorksheet(task, threadId, trigger) {
    if (!worksheetHandoff.isCurrent(verifiedReadRevision) || !canChooseWorksheet(task, threadId)) return;
    evidenceOpener.current = trigger;
    setEvidenceSelection({ capability, taskId: task.id,
      worksheet: { source: worksheetSource, revision: verifiedReadRevision, threadId } });
  }

  function continueInNormalTasks() {
    setReviewFilter('all');
    worksheetHandoff.close({ restoreFocus: false });
    focusTasksRegion();
  }

  if (!active) return null;
  const worksheetChoices = mayChooseWorksheet ? currentView.tasks.flatMap(task => task.threadIds
    .filter(threadId => canChooseWorksheet(task, threadId)).map(threadId => ({ task, threadId }))) : [];
  const worksheetPassage = worksheetHandoff && <section className="latex-cloud-thread" aria-labelledby={worksheetHeadingId}>
    <h3 id={worksheetHeadingId} ref={worksheetHeading} tabIndex={-1}>
      {t('选中的稿件段落', 'Selected manuscript passage')}
    </h3>
    {worksheetReady && <>
      <bdi>{worksheetSource.path}</bdi>
      <blockquote className="latex-cloud-task-instructions" dir="auto">{worksheetSource.quote}</blockquote>
    </>}
    {worksheetChoices.length > 0 && <>
      <p>{t('选择关联到此选区的任务和批注线程。', 'Choose a task and review thread linked to this selection.')}</p>
      <div className="latex-inline-actions">{worksheetChoices.map(({ task, threadId }) => <Button key={task.id + ':' + threadId}
        aria-haspopup="dialog" onClick={event => showWorksheet(task, threadId, event.currentTarget)}>
        {t('任务 {number}', 'Task {number}', { number: formatNumber(task.id) })} · {t('线程 {number}', 'Thread {number}', { number: formatNumber(threadId) })}
      </Button>)}</div>
    </>}
    {mayChooseWorksheet && !currentView.busy && !worksheetChoices.length && <p role="status">
      {t('在当前已加载的任务中找不到与该选区完全匹配的批注线程。', 'No loaded task has a review thread for this exact selection.')}
    </p>}
    {owner && !checkingReview && !worksheetReady && <p role="status">
      {t('无法核对此选区。请保存并编译当前稿件，再重新选择。',
        'This selection could not be verified. Save and compile the current manuscript, then select the passage again.')}
    </p>}
    <div className="latex-inline-actions">
      <Button onClick={() => worksheetHandoff.close({ restoreFocus: true })}>{t('返回', 'Back')}</Button>
      <Button onClick={continueInNormalTasks}>{t('全部任务', 'All tasks')}</Button>
      {!accessLost && currentView.hasMore && <Button aria-disabled={Boolean(currentView.busy)} onClick={() => {
        if (!currentView.busy) readRequest.current?.load(currentView.after);
      }}>{t('加载更多 AI 任务', 'Load more AI tasks')}</Button>}
    </div>
  </section>;

  const sendDisabled = !mayWrite || Boolean(pending) || checkingSavedTask || currentView.busy;
  const sourceRange = !pending && mayWrite ? sourceConsent(rangeDraft, selectedThreads, savedRangeRevision, previewTaskSourceRange) : null;
  const frozenRange = pending?.action.type === 'create' && pending.action.sourceRange;
  const displayedDelegate = pending?.action.type === 'create' ? pending.action.decisionDelegateThreadId : decisionDelegateThreadId;
  const hostAccess = !readOnly && currentView.hostAccessEnabled === true ? {
    owner, projectId, refresh: (taskId, options) => {
      const request = readRequest.current;
      if (request?.owner === owner && request.projectId === projectId && request.capability === capability) {
        return request.refreshTask(taskId, options);
      }
    },
  } : null;
  const taskPickupAvailable = Boolean(hostAccess) || currentView.taskCitationScope === taskCitationDocumentScope;
  const notice = checkingSavedTask ? t('正在加载…', 'Loading…')
    : saving ? t('正在保存 AI 任务请求…', 'Saving AI task request…')
    : pending ? t('未收到 AI 任务确认。请重试同一请求。', 'AI task request unconfirmed. Retry the same request.')
      : currentWrite.status === 'created' ? t('AI 任务已创建。', 'AI task created.')
        : currentWrite.status === 'canceled' ? t('AI 任务已取消。', 'AI task canceled.') : '';
  const showingDetails = Boolean(closeDock && (proposalTask || evidenceTask));
  const visibleTasks = currentView.tasks.filter((task) => filter === 'all' ||
    (filter === 'mine' ? task.actor.id === member?.id : task.status === 'review' &&
      (task.awaitingMyDecision || canEdit(member) && task.actor.id === member.id)));
  const showComposer = composing || filter !== 'pending' || !visibleTasks.length || instructions || pending || selectedThreads.length ||
    compileThread || rangeDraft || notice || currentWrite.error || decisionDelegateThreadId !== undefined;
  const noTasks = Boolean(currentView.member) && !visibleTasks.length && !currentView.error && !currentView.busy;
  const filters = [
    { id: 'pending', label: t('待我决定', 'Awaiting my decision') },
    { id: 'mine', label: t('我发起的', 'Started by me') },
    { id: 'all', label: t('全部任务', 'All tasks') },
  ];

  return <section ref={tasksRegion} tabIndex={-1} aria-label={t('AI 任务', 'AI tasks')}>
    <div className="latex-cloud-review-toolbar" hidden={showingDetails}>{owner ? <>
      {supportsReviewQueue && member && !worksheetHandoff && <Segmented items={filters} value={filter} onChange={setReviewFilter} label={t('筛选 AI 任务', 'Filter AI tasks')} />}
      <IconButton icon={RefreshCw} disabled={currentView.busy} onClick={() => readRequest.current?.load()}
        label={t('刷新 AI 任务', 'Refresh AI tasks')} />
      {(currentView.busy || currentView.retrying || checkingReviewQueue) && <Loader>{
        currentView.retrying && !checkingReviewQueue ? retryMessage : t('正在读取 AI 任务…', 'Loading AI tasks…')
      }</Loader>}
      {currentView.error && <p role="alert">{taskProblem(currentView.error, t, locale)}</p>}
      {!currentView.error && currentView.taskReadError && <p role="alert">{taskProblem(currentView.taskReadError, t, locale)}</p>}
    </> : <>
      {reviewIssue ? <p role="alert">{reviewIssue}</p>
        : checkReview ? <Loader>{reviewRetrying ? retryMessage : t('正在读取云端审阅…', 'Loading cloud review…')}</Loader>
          : <p role="status">{t('连接已核对的协作房间后可使用云端审阅。', 'Connect to a verified live room to use cloud review.')}</p>}
      {checkReview && <Button disabled={checkingReview} onClick={checkReview}>{t('刷新 AI 任务', 'Refresh AI tasks')}</Button>}
    </>}</div>
    {worksheetPassage && <div hidden={showingDetails}>{worksheetPassage}</div>}
    {owner && !worksheetHandoff && <div className={readOnly ? undefined : 'latex-cloud-review-grid'} hidden={showingDetails}>
      <section className="latex-comments latex-cloud-threads" aria-label={t('保存的 AI 任务', 'Saved AI tasks')}>
        {!showingDetails && !readOnly && !accessLost && filter === 'all' && member?.role === 'owner' && currentView.projectHostAccessEnabled &&
          <AiProjectHostAccess key={owner + ':' + projectId} owner={owner} projectId={projectId} tasks={currentView.tasks} openRequest={focusMcp}
            threads={threadsById} Actor={Actor} />}
        {!accessLost && visibleTasks.map((task) => <TaskRecord key={task.id} task={task} Actor={Actor} threads={threadsById} openThread={openThread} cancel={cancel}
          focus={taskTarget && currentView.openedTask === taskTarget && task.id === taskTarget.id ? focusReplyTask : undefined}
          mayCancel={!readOnly && canCancel(member, task.actor.id)} disabled={sendDisabled} hostAccess={hostAccess}
          openTaskRead={openTaskRead} previewTaskRead={previewTaskRead} verifiedReadRevision={verifiedReadRevision}
          viewEvidence={(task, trigger) => { evidenceOpener.current = trigger; setEvidenceSelection({ capability, taskId: task.id }); }}
          reviewProposal={(task, trigger) => { proposalOpener.current = trigger; setProposalSelection({ projectId, capability, task }); }} />)}
        {noTasks && <p>{filter === 'pending' ? t('目前没有提案等候你决定。', 'No proposals await your decision.') :
          t('还没有 AI 任务。', 'No AI tasks yet.')}</p>}
        {!accessLost && currentView.hasMore && <Button disabled={currentView.busy}
          onClick={() => readRequest.current?.load(currentView.after)}>{t('加载更多 AI 任务', 'Load more AI tasks')}</Button>}
      </section>
      {!readOnly && !showComposer && <Button icon={Plus} onClick={() => {
        setComposing(true);
        requestAnimationFrame(() => composerFocus.current?.querySelector('button')?.focus());
      }}>{t('创建 AI 任务', 'Create AI task')}</Button>}
      {!readOnly && Boolean(showComposer) && <form ref={composerFocus} tabIndex={-1} aria-label={t('AI 任务表单', 'AI task form')} className="latex-dialog-form latex-cloud-compose"
        onBlur={() => { handledInstructionFocus.current = instructionFocus; }} onSubmit={create}>
        {compileThread ? <>
          <p>{t('此任务使用云端版本 {revision}。', 'This task uses cloud version {revision}.', { revision: formatNumber(compileThread.revision) })}</p>
          {!pending && !compileThreadReady && <p role="status">{t('此批注对应的保存版本已变化。请重新编译后再准备任务。',
            'The saved version for this comment changed. Compile again to prepare a task.')}</p>}
          <Button type="button" disabled={Boolean(pending)} onClick={() => {
            if (updateDraft(owner, (current) => current.pending ? null : { compileThread: undefined, threadIds: [] })) setWrite(emptyWrite);
          }}>{t('移除编译错误关联', 'Remove compile-error link')}</Button>
        </> : <Button variant={noTasks && !selectedThreads.length ? 'primary' : ''} disabled={saving || checkingSavedTask} onClick={openThreads}>
          {t('选择云端批注线程', 'Choose cloud review threads')}</Button>}
        {!taskPickupAvailable && <p className="muted">{t('此预览会保存任务，暂不支持 AI 助手领取或通知。',
          'This preview saves tasks for later. AI assistant pickup and notifications are unavailable here.')}</p>}
        {selectedThreads.length > 0 && <ul className="latex-cloud-task-threads latex-cloud-selected-threads" role="list">
          {selectedThreads.map((thread) => <SelectedTaskThread key={thread.id} thread={thread}
            revision={compileThread ? compileThreadReady ? compileThread.revision : null : verifiedReadRevision}
            preview={taskPickupAvailable ? previewTaskContext : undefined} citationScope={citationScope} />)}
        </ul>}
        <p className="muted">{t('已选择 {count}/{max} 个线程', '{count}/{max} threads selected', {
          count: formatNumber(selectedThreads.length), max: formatNumber(maxAiTaskThreads),
        })}</p>
        <label>{t('给 AI 助手的指令', 'Instructions for the AI assistant')}
          <textarea dir="auto" ref={instructionInput} rows={4} maxLength={maxAiTaskInstructions} value={instructions} disabled={!mayWrite || Boolean(pending) || checkingSavedTask}
            onChange={(event) => {
              const instructions = event.target.value;
              updateDraft(owner, () => ({ instructions }));
              if (!pending) setWrite(emptyWrite);
            }} />
        </label>
        <fieldset className="latex-ai-writing-guide" disabled={!mayWrite || Boolean(pending) || checkingSavedTask}>
          <legend>{t('想让 AI 怎样帮忙？', 'How should AI help?')}</legend>
          <div>{Object.entries(taskModes(t)).map(([value, label]) => <label key={value}>
            <input type="radio" name="task-mode" value={value} checked={mode === value} onChange={() => {
              if (updateDraft(owner, current => current.pending ? null : {
                mode: value === 'auto' ? undefined : value, ...(value === 'comments' && { decisionDelegateThreadId: undefined }),
              })) setWrite(emptyWrite);
            }} />
            {label}
          </label>)}</div>
          {mode === 'comments' && <p>{t('只留批注。让 AI 指出问题并说明原因，不修改正文。', 'Comments only. Ask your AI to point out issues and explain why, without changing the text.')}</p>}
          {mode === 'propose' && <p>{t('提出修改。先看改稿，再决定是否采纳。', 'Propose changes. Review the wording before you accept it.')}</p>}
          {mode === 'edit' && <p>{t('直接改稿。只有希望具备写入权限的 AI 直接保存修改时，才这样要求。', 'Edit directly. Only ask for this if you want an AI with write access to save changes.')}</p>}
        </fieldset>
        {hostAccess && !savedThreadTask && (!compileThread || compileThreadReady) && selectedThreads.length > 0 && <p className="muted">{citationScope === taskCitationDocumentScope ? t(
          'AI 领取任务后，可读取这些讨论和当前已保存版本中的附近源码。打开预览即可查看它能读取的文字和已关联的 BibTeX 条目。',
          'Once your AI claims the task, it can read these discussions and the nearby source in the current saved version. Open a preview to see the text and linked BibTeX entries it can read.') : t(
          'AI 领取任务后，可读取这些讨论和预览中显示的附近已保存源码。它也可能读取已关联的 BibTeX 条目，当前服务无法确认具体是哪些条目。',
          'Once your AI claims the task, it can read these discussions and the nearby saved source shown in the preview. It may also read linked BibTeX entries. This service cannot confirm which ones.')}</p>}
        {frozenRange ? <SharedSourceRange {...frozenRange} path={pending.sourcePath} revision={pending.action.revision} />
          : !compileThread && !pending && previewTaskSourceRange && (rangeDraft || selectedThreads.length > 0) && <TaskSourceRange
            draft={rangeDraft} selectedThreads={selectedThreads} savedRevision={savedRangeRevision} result={sourceRange}
            disabled={sendDisabled} setDraft={setRangeDraft} />}
        {mode !== 'comments' && !compileThread && (decisionThreads.length > 0 || displayedDelegate !== undefined) && <label>
          {t('允许批注作者处理提案', 'Let a comment author decide on proposals')}
          <select value={displayedDelegate ?? ''} disabled={sendDisabled} onChange={(event) => {
            const id = Number(event.target.value) || undefined;
            if (updateDraft(owner, ({ pending: current }) => current ? null : { decisionDelegateThreadId: id })) setWrite(emptyWrite);
          }}>
            <option value="">{t('仅项目所有者与任务创建者', 'Project owner and task creator only')}</option>
            {displayedDelegate !== undefined && !decisionThreads.some(({ id }) => id === displayedDelegate) &&
              <option value={displayedDelegate}>{t('线程 {number}', 'Thread #{number}', { number: formatNumber(displayedDelegate) })}</option>}
            {decisionThreads.map(({ id, actor }) => <option key={id} value={id}>
              {actor.displayName ? `${actor.displayName} · ` : ''}{t('线程 {number}', 'Thread #{number}', { number: formatNumber(id) })}
            </option>)}
          </select>
          <small>{t('仅当本轮提案的所有改动都针对这位作者的批注时，作者才可采纳或拒绝。',
            'The author can accept or decline a round when all its changes address their comments.')}</small>
        </label>}
        {mayWrite && !pending && savedThreadTask && <p id={savedVersionLabel}>
          {t('此任务使用云端版本 {revision}。', 'This task uses cloud version {revision}.', { revision: formatNumber(savedTaskRevision) })}
          {hostAccess && <> {' '}
            {t('AI 领取此任务后，可读取所选讨论、附近的已保存源码，以及权限范围内的关联 BibTeX 条目。', 'Once your AI claims this task, it can read the selected discussions, nearby saved source, and any linked BibTeX entries allowed by its access.')}
          </>}
        </p>}
        {mayWrite && !compileThread && !pending && !selectedThreads.length &&
          <p className="muted">{t('请先选择至少一条批注。', 'Select at least one comment first.')}</p>}
        {mayWrite && !compileThread && !pending && selectedThreads.length > 0 && !revision && !savedThreadTask &&
          <p className="muted">{t('建立 AI 任务前请先保存云端版本。', 'Save a cloud version before creating an AI task.')}</p>}
        {hasPeopleOnlyComments && !pending && <p role="status">{t('移除仅人类可见的批注后再启动 AI 任务。',
          'Remove people-only comments before starting an AI task.')}</p>}
        <div className="dialog-actions">
          {pending && !saving ? <Button variant="primary" disabled={!mayWrite || currentView.busy ||
            (pending.action.type === 'cancel' && !canCancel(member, pending.creatorId))}
            onClick={() => void send(pending)}>{t('重试 AI 任务请求', 'Retry AI task request')}</Button>
            : <Button type="submit" variant="primary" aria-describedby={savedThreadTask ? savedVersionLabel : undefined}
              disabled={sendDisabled || hasPeopleOnlyComments || !selectedThreads.length || !(revision || savedThreadTask) || !instructions.trim() ||
                Boolean(compileThread && !compileThreadReady) || Boolean(rangeDraft && !sourceRange?.sourceRange) || decisionDelegateThreadId !== undefined && !confirmedDelegate}>
              {t('创建 AI 任务', 'Create AI task')}</Button>}
        </div>
        {notice && <p role="status">{notice}</p>}
        {!draft.retainedOnReload && (instructions || draft.threadIds.length > 0 || rangeDraft || decisionDelegateThreadId || pending) && <p role="status">
          {t('请保持此标签页打开，以保留 AI 任务草稿和未确认的操作。', 'Keep this tab open to preserve AI task drafts and unconfirmed actions.')}</p>}
        {currentWrite.error && <p role="alert">{rangeDraft && ['ai-task-input', 'review-anchor-mismatch'].includes(currentWrite.error.code)
          ? t('未能共享已保存的源码范围。请核对文件和行号。', 'The saved source range could not be shared. Check the file and lines.')
          : taskProblem(currentWrite.error, t, locale)}</p>}
      </form>}
    </div>}
    {evidenceTask && <CloudTaskEvidenceDialog key={owner + ':' + projectId + ':' + evidenceTask.id} projectId={projectId}
      task={evidenceTask} owner={owner} checkpoint={checkpoint} savedReview={readOnly} mayManage={!readOnly && canCancel(member, evidenceTask.actor.id)}
      mayShare={draft.owner === owner && evidenceTask.status !== 'canceled'} revision={verifiedReadRevision} doc={evidenceDoc}
      notes={localEvidence} linkedThreads={threads.filter(({ id }) => evidenceTask.threadIds.includes(id))}
      readSavedSource={readSavedSource} readSavedBinary={readSavedBinary} canManageSavedExcerpts={canManageSavedExcerpts}
      canReadTeamWorksheet={canReadTeamWorksheet && canEdit(member) && evidenceTask.status !== 'canceled'}
      openEvidenceSource={openEvidenceSource} openEvidencePreview={openEvidencePreview} locateCloudEvidence={locateCloudEvidence}
      worksheetHandoff={worksheetChoice && { threadId: worksheetChoice.threadId, isCurrent: () =>
        worksheetHandoff.isCurrent(worksheetChoice.revision) && canChooseWorksheet(evidenceTask, worksheetChoice.threadId) }}
      pending={pendingEvidence} rememberOperation={rememberEvidenceOperation}
      retainedOnReload={draft.retainedOnReload} Actor={Actor} closeDock={closeDock}
      close={(options) => {
        setEvidenceSelection(null);
        if (options?.threadId) openThread(options.threadId);
        else if (!options?.sourceOpened) focusEvidenceOpener();
      }} checkSession={() => {
        setEvidenceSelection(null);
        checkReview?.();
        readRequest.current?.load();
      }} />}
    {proposalTask && <AiTaskProposal key={proposalKey} liveDoc={!historicalProposal && !readOnly && !currentView.error && canEdit(member) ? evidenceDoc : null}
      closeDock={closeDock} task={proposalTask} projectId={projectId} owner={owner} roomEpoch={capability.roomEpoch} revision={cloudRevision}
      retireTaskSession={retireTaskSession}
      taskStatus={historicalProposal ? 'reviewed' : proposalRow.status} proposalDecidedAt={(historicalProposal || proposalRow).proposalDecidedAt}
      taskReversal={historicalProposal ? undefined : proposalRow.reversal}
      taskCompilation={historicalProposal ? undefined : proposalRow.compilation} memberId={member?.id}
      historical={Boolean(historicalProposal)} showProposalRound={showProposalRound}
      mayDecide={!historicalProposal && !readOnly && canCancel(member, proposalTask.actor.id) &&
        !(pending?.action.type === 'cancel' && pending.action.taskId === proposalTask.id)}
      mayUseThreadAuthorDecision={!historicalProposal && !readOnly && member?.role === 'editor' &&
        !(pending?.action.type === 'cancel' && pending.action.taskId === proposalTask.id)}
      retainDraft={canRetainProposalDraft} initialDraft={initialProposalDraft} rememberDraft={rememberProposalDraft} Actor={Actor}
      refreshTask={() => readRequest.current?.refreshTask(proposalTask.id)}
      followReopened={(receipt) => {
        setProposalSelection({ ...proposalSelection, reopenedRound: receipt.reopenedRound });
        readRequest.current?.refreshTask(proposalTask.id);
      }}
      confirmedSavedRevision={confirmedSavedRevision} compileBusy={compileBusy}
      compileSharedPreview={!historicalProposal && !readOnly && !currentView.error && canEdit(member) && proposalRow.status !== 'canceled'
        ? compileSharedPreview : undefined}
      trialCompiler={!readOnly && !historicalProposal && !currentView.error ? trialCompiler : null}
      renderPreparedEvidence={(proposal, currentRevision, readSavedBaseline) => <ProposalPreparedEvidence task={historicalProposal || proposalRow} proposal={proposal}
        readSavedBaseline={readSavedBaseline}
        previewTaskRead={previewTaskRead} verifiedReadRevision={verifiedReadRevision === currentRevision ? verifiedReadRevision : null} />}
      proposalBuild={!historicalProposal && proposalBuild?.capability === capability && proposalBuild.taskId === proposalTask.id ? proposalBuild : null}
      compileSavedVersion={!historicalProposal && compileProposal && (({ revision, operationId }) =>
        compileProposal({ capability, taskId: proposalTask.id, revision, operationId }))}
      linkedThreads={new Map(threads.filter(({ id }) => proposalTask.threadIds.includes(id)).map((thread) => [thread.id, thread]))}
      openThread={(id, options) => {
        if (openThread(id, options)) setProposalSelection(null);
      }}
      openProposalSource={openProposalSource && ((change, baseRevision, sourceAnchor) => {
        if (!openProposalSource(change, baseRevision, sourceAnchor)) return false;
        if (!closeDock) setProposalSelection(null);
        return true;
      })}
      locateProposalChange={locateProposalChange} openProposalPdf={openProposalPdf}
      savedProposalSource={!readOnly && !historicalProposal && !currentView.error && canEdit(member) ? savedProposalSource : null}
      dismiss={() => { setProposalSelection(null); if (closeDock) focusProposalOpener(); }} sessionChanged={() => {
        setProposalSelection(null);
        checkReview?.();
      }} />}
  </section>;
}
