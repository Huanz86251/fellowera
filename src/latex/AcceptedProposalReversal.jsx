import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, useFocusRequest } from '../shared/ui.jsx';
import { postAccountAiTaskProposalReversal } from './accountAiTasks.js';
import { liveProposalConflict } from './liveProposal.js';
import { useLiveProposalConflicts } from './useLiveProposalConflicts.js';
import { newId } from './project.js';
import { SourceChangePreview } from './SourceChangePreview.jsx';

function reversalProblem(error, t) {
  switch (error.code) {
    case 'revision-conflict':
      return t('已保存的版本发生了变化。请刷新提案，查看当前版本。', 'The saved version changed. Refresh the proposal to see the current version.');
    case 'proposal-apply-conflict':
      return t('协作草稿中的部分已采纳文字已改变。请在重试前核对当前源码。',
        'Some of the accepted text changed in the live draft. Review the current source before trying again.');
    case 'proposal-room-changed':
    case 'snapshot-head-not-covered':
      return t('协作房间已发生变化。请重新加入并刷新提案。', 'The live room changed. Rejoin it and refresh the proposal.');
    case 'proposal-already-reversed':
      return t('这些修改已撤回。请刷新查看新版本。', 'These changes have already been reverted. Refresh to see the new version.');
    case 'proposal-reversal-unavailable':
      return t('此版本中采纳的修改已无法撤回。', 'The accepted changes in this version can no longer be reverted.');
    case 'operation-conflict':
      return t('无法核对此次撤回请求。请刷新提案。', 'Could not confirm this reversal request. Refresh the proposal.');
    case 'proposal-decision-access':
      return t('当前账户无法撤回这些修改。请核对项目权限。', 'This account cannot revert these changes. Check your project access.');
    default:
      return t('未能撤回已采纳的修改。', 'Could not revert the accepted changes.');
  }
}

function uncertain(error) {
  return !error.status || [408, 429].includes(error.status) || error.status >= 500 && error.status !== 507;
}

export function AcceptedProposalReversal({ liveDoc, projectId, task, memberId, owner, roomEpoch, currentRevision, result,
  canRequest, Actor, refresh, onReversed, sessionChanged, retireTaskSession }) {
  const { t, formatNumber } = useLanguage();
  const [confirmationRoom, setConfirmationRoom] = useState(null);
  const [write, setWrite] = useState(null);
  const writing = useRef(null);
  const [actionFocus, focusAction] = useFocusRequest();
  const [confirmationFocus, focusConfirmation] = useFocusRequest();
  const [receiptFocus, focusReceipt] = useFocusRequest();
  useEffect(() => () => writing.current?.abort(), []);

  const { decision, proposal, reversal, mayRevert } = result;
  const available = Boolean(canRequest && memberId && roomEpoch && mayRevert && currentRevision === decision.revision);
  const confirming = available && confirmationRoom === roomEpoch;
  const pending = write?.operation;
  // Only accepted ranges have replacement anchors. An inserted first bibliography
  // entry is now ordinary text, not a request to check an empty bibliography.
  const inverse = useMemo(() => proposal.changes.filter(({ id }) => decision.acceptedChangeIds.includes(id))
    .map(({ id, path, before, after }) => ({ id, path, before: after, after: before })), [proposal, decision]);
  const conflicts = useLiveProposalConflicts(liveDoc, available && !write ? inverse : null, decision.appliedAnchors);
  const blocked = conflicts.size > 0;
  useLayoutEffect(() => {
    if (blocked && confirming) setConfirmationRoom(null);
  }, [blocked, confirming]);
  const canSend = Boolean(canRequest && memberId && roomEpoch && (pending || confirming));
  const staleConfirmation = canRequest && confirmationRoom && currentRevision !== decision.revision;

  async function send() {
    if (!canSend || writing.current) return;
    // A lost acknowledgement can mean the inverse is already in the room.
    // Let the server replay that operation even if the old text has disappeared.
    if (!pending && (blocked || liveDoc && inverse.some(change =>
      liveProposalConflict(liveDoc, change, decision.appliedAnchors?.[change.id])))) return;
    const operation = pending ?? { id: newId(), action: { type: 'revert', decisionOperationId: decision.operationId,
      expectedRevision: decision.revision, roomEpoch, round: task.proposalRound ?? 1 } };
    const controller = new AbortController();
    const { signal } = controller;
    writing.current = controller;
    setConfirmationRoom(null);
    setWrite({ busy: true, operation });
    try {
      const receipt = await postAccountAiTaskProposalReversal(projectId, task, decision, operation, { checkpointOwner: owner, signal });
      if (signal.aborted) return;
      if (receipt.actor.id !== memberId) throw new Error('The reversal actor could not be confirmed.');
      setWrite(null);
      onReversed(receipt);
      focusReceipt();
    } catch (error) {
      if (signal.aborted || retireTaskSession?.(error)) return;
      if (error.code === 'review-session-changed') { sessionChanged(); return; }
      setWrite({ error, operation: uncertain(error) ? operation : null });
      focusAction();
    } finally {
      if (writing.current === controller) writing.current = null;
    }
  }

  function reload(event) {
    setConfirmationRoom(null);
    if (!pending) setWrite(null);
    refresh(event);
  }

  if (reversal) return <section className="latex-cloud-proposal-receipt" tabIndex={-1} ref={receiptFocus}
    aria-label={t('撤回回执', 'Reversal receipt')}>
    <p role="status">{t('撤回已保存为云端版本 {revision}。', 'Reversal saved as cloud version {revision}.', {
      revision: formatNumber(reversal.revision),
    })}</p>
    <Actor actor={reversal.actor} committedAt={reversal.reversedAt} />
  </section>;

  if (!(available || write || staleConfirmation)) return null;
  return <section className="latex-cloud-proposal-build" aria-label={t('撤回已采纳的修改', 'Revert accepted changes')}>
    {write?.busy ? <Loader>{t('正在保存撤回…', 'Saving reversal…')}</Loader> : write?.error || staleConfirmation ? <>
      <p role="alert">{pending
        ? t('尚未确认撤回结果。可重试同一请求，或刷新提案。', 'The reversal is unconfirmed. Retry the same request or refresh the proposal.')
        : reversalProblem(write?.error ?? { code: 'revision-conflict' }, t)}</p>
      <div className="latex-inline-actions">
        <Button onClick={reload} ref={pending ? null : actionFocus}>{t('刷新提案', 'Refresh proposal')}</Button>
        {pending && <Button ref={actionFocus} disabled={!canSend} onClick={() => void send()}>{t('重试撤回', 'Retry reversal')}</Button>}
      </div>
    </> : blocked ? <>
      <h3>{t('撤回已采纳的修改', 'Revert accepted changes')}</h3>
      <div className="latex-cloud-proposal-stale" data-live-conflict="">
        <p role="status">{reversalProblem({ code: 'proposal-apply-conflict' }, t)}</p>
        {inverse.map(({ id, path, before }) => {
          const conflict = conflicts.get(id);
          if (!conflict) return null;
          return <details key={id}>
            <summary><bdi>{path}</bdi>{conflict.line && <> · {t('第 {line} 行', 'Line {line}', { line: formatNumber(conflict.line) })}</>}</summary>
            <strong>{t('已采纳', 'Accepted')}</strong>
            <code dir="auto">{before}</code>
            {conflict.line ? <>
              <strong>{t('当前稿', 'Current draft')}</strong>
              <code dir="auto">{conflict.text}</code>
            </> : <span>{conflict.missing ? t('协作稿中已没有这个文件。', 'The file is no longer in the live draft.')
              : t('无法在已核对的草稿中定位这项修改。', 'Could not open this change in the verified draft.')}</span>}
          </details>;
        })}
      </div>
    </> : confirming ? <>
      <h3>{t('核对要恢复的文字', 'Review the text to restore')}</h3>
      <p>{t('原文字将恢复到新的云端版本。与之不重叠的草稿编辑会保留。',
        'Earlier text will be restored in a new cloud version. Non-overlapping draft edits are kept.')}</p>
      <ul className="latex-cloud-proposal-changes">
        {inverse.map((change) => <li key={change.id}>
          <h4><bdi>{change.path}</bdi></h4>
          <SourceChangePreview source={change.before} from={0} to={change.before.length} insert={change.after} inline wordDiff />
        </li>)}
      </ul>
      <div className="latex-inline-actions">
        <Button ref={confirmationFocus} onClick={() => { setConfirmationRoom(null); focusAction(); }}>{t('取消', 'Cancel')}</Button>
        <Button variant="danger" onClick={() => void send()}>{t('确认撤回', 'Confirm reversal')}</Button>
      </div>
    </> : <Button ref={actionFocus} onClick={() => { setConfirmationRoom(roomEpoch); focusConfirmation(); }}>
      {t('撤回已采纳的修改', 'Revert accepted changes')}
    </Button>}
  </section>;
}
