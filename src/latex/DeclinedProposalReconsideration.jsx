import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, useFocusRequest } from '../shared/ui.jsx';
import { postAccountAiTaskProposalReconsideration } from './accountAiTasks.js';
import { newId } from './project.js';

export function ProposalReopeningReceipt({ receipt, Actor }) {
  const { t } = useLanguage();
  return <section className="latex-cloud-proposal-receipt" aria-label={t('重开审阅回执', 'Reopening receipt')}>
    <p role="status">{t('提案已重新开放审阅。', 'Proposal reopened for review.')}</p>
    <Actor actor={receipt.actor} committedAt={receipt.reconsideredAt} />
  </section>;
}

export function DeclinedProposalReconsideration({ projectId, task, memberId, owner, roomEpoch, currentRevision,
  result, canRequest, refresh, sessionChanged, retireTaskSession, startReopening, reopened }) {
  const { t } = useLanguage();
  const [confirmationRoom, setConfirmationRoom] = useState(null);
  const [write, setWrite] = useState(null);
  const writing = useRef(null);
  const [actionFocus, focusAction] = useFocusRequest();
  const [confirmationFocus, focusConfirmation] = useFocusRequest();
  useEffect(() => () => writing.current?.abort(), []);

  const { decision, mayReconsider } = result;
  const available = Boolean(canRequest && memberId && roomEpoch && mayReconsider && currentRevision === decision.revision);
  const confirming = available && confirmationRoom === roomEpoch;
  const pending = write?.operation;
  const canSend = Boolean(canRequest && memberId && roomEpoch && (pending || confirming));

  async function send() {
    if (!canSend || writing.current) return;
    const operation = pending ?? { id: newId(), action: { type: 'reconsider', decisionOperationId: decision.operationId,
      expectedRevision: decision.revision, roomEpoch, round: task.proposalRound ?? 1 } };
    const controller = new AbortController();
    const { signal } = controller;
    writing.current = controller;
    startReopening(operation.id);
    setWrite({ operation, busy: true });
    setConfirmationRoom(null);
    try {
      const receipt = await postAccountAiTaskProposalReconsideration(projectId, task, decision, operation, { checkpointOwner: owner, signal });
      if (signal.aborted) return;
      if (receipt.actor.id !== memberId) throw new Error('The reopening reviewer could not be confirmed.');
      setWrite(null);
      reopened(receipt);
    } catch (error) {
      if (signal.aborted || retireTaskSession?.(error)) return;
      if (error.code === 'review-session-changed') { sessionChanged(); return; }
      const uncertain = !error.status || [408, 429].includes(error.status) || error.status >= 500 && error.status !== 507;
      setWrite({ error, operation: uncertain ? operation : null });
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

  if (!available && !write && !confirmationRoom) return null;
  return <section className="latex-cloud-proposal-build" aria-label={t('重新开放审阅', 'Reopen for review')}>
    {write?.busy ? <Loader>{t('正在重新开放审阅…', 'Reopening proposal…')}</Loader>
      : write?.error || confirmationRoom && !confirming ? <>
        <p role="alert">{pending
          ? t('尚未确认是否已重新开放审阅。可以重试同一请求，或刷新提案。',
            'The reopening is unconfirmed. Retry the same request or refresh the proposal.')
          : t('无法重新开放审阅。请刷新提案，查看最新审阅状态。',
            'Could not reopen the proposal. Refresh to check the latest review.')}</p>
        <div className="latex-inline-actions">
          <Button ref={pending ? undefined : actionFocus} onClick={reload}>{t('刷新提案', 'Refresh proposal')}</Button>
          {pending && <Button ref={actionFocus} disabled={!canSend} onClick={() => void send()}>
            {t('重试重新开放审阅', 'Retry reopening')}</Button>}
        </div>
      </> : confirming ? <>
        <p>{t('重新开放此提案的审阅，稿件内容保持不变。原决定仍可在历史中查看。',
          'Reopen this proposal without changing the manuscript. The original decision stays in the history.')}</p>
        <div className="latex-inline-actions">
          <Button ref={confirmationFocus} onClick={() => { setConfirmationRoom(null); focusAction(); }}>{t('取消', 'Cancel')}</Button>
          <Button variant="primary" onClick={() => void send()}>{t('确认重新开放', 'Confirm reopening')}</Button>
        </div>
      </> : <Button ref={actionFocus} onClick={() => { setConfirmationRoom(roomEpoch); focusConfirmation(); }}>
        {t('重新开放审阅', 'Reopen for review')}</Button>}
  </section>;
}
