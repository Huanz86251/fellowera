import { useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { useLanguage } from '../shared/locale.jsx';
import { Button, useFocusRequest } from '../shared/ui.jsx';
import { accountApiRequest } from './accountEndpoint.js';
import { newId } from './project.js';
import { sha256 } from './reviewExchange.js';

const markLimit = 5;
const markKey = ({ path, sourceId, from, to }) => `${path}:${sourceId}:${from}:${to}`;

export function MyAiMarks(props) {
  const { t } = useLanguage();
  const [openCount, setOpenCount] = useState(0);
  const [summary, focusSummary] = useFocusRequest({ preventScroll: true });
  return <details onToggle={event => { if (event.currentTarget.open) setOpenCount(count => count + 1); }}>
    <summary ref={summary}>{t('我的 AI 标记', 'My AI marks')}</summary>
    {openCount > 0 && <AiMarksForm {...props} openCount={openCount} focusSummary={focusSummary} />}
  </details>;
}

function AiMarksForm({ projectId, checkpointOwner, isCurrentRoom, hasVerifiedSavedRevision, getConfirmedSavedDigest,
  doc, anchor, revision, openCount, focusSummary }) {
  const { t, formatNumber } = useLanguage();
  const path = '/api/latex/projects/' + encodeURIComponent(projectId) + '/focus';
  const [focus, setFocus] = useState(null);
  const [draft, setDraft] = useState(null);
  const [note, setNote] = useState('');
  const [showError, setShowError] = useState(false);
  const [loading, setLoading] = useState(0);
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [announcement, setAnnouncement] = useState(null);
  const [recoveryButton, focusRecovery] = useFocusRequest({ preventScroll: true });
  const writing = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    setFocus(null);
    setShowError(false);
    void load();
    async function load() {
      try {
        const result = await request({ signal: controller.signal });
        if (!controller.signal.aborted) setFocus(result.focus);
      } catch { if (!controller.signal.aborted) setShowError(true); }
    }
    return () => controller.abort();
  }, [path, checkpointOwner, loading, revision, openCount]);

  useEffect(() => () => { writing.current?.abort(); }, [path, checkpointOwner]);

  async function request({ signal, operation }) {
    const headers = { 'X-Strata-Checkpoint-Owner': checkpointOwner };
    const response = await accountApiRequest(fetch, path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), headers,
      ...(operation && { method: 'POST', body: JSON.stringify(operation.action), headers: {
        ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': operation.id,
      } }),
    });
    if (!response.ok) throw Object.assign(new Error('AI marks request failed'), { retryable: response.status >= 500 });
    const result = await response.json();
    const current = result?.focus;
    if (current?.projectId !== projectId || !Number.isSafeInteger(current.generation) || current.generation < 0 ||
        !['shared', 'not-shared'].includes(current.state) ||
        (current.state === 'shared' && (!Array.isArray(current.marks) || current.marks.some(mark =>
          typeof mark?.path !== 'string' || typeof mark.quote !== 'string'))) ||
        (operation && (result.receipt?.operationId !== operation.id || result.receipt.generation !== current.generation))) {
      throw new Error('AI marks receipt did not match');
    }
    return result;
  }

  const currentMark = anchor?.sourceId && anchor.quote.length <= 512 && revision !== null ? anchor : null;
  const collected = draft && draft.revision === revision ? draft.marks : [];
  const selectedKey = currentMark && markKey(currentMark);
  const canAdd = currentMark && collected.length < markLimit && !collected.some(mark => markKey(mark) === selectedKey);
  const marks = collected.length ? collected : currentMark ? [currentMark] : [];

  async function write(type, trigger, retry) {
    if (!focus || writing.current || !isCurrentRoom()) return;
    const controller = new AbortController();
    const { signal } = controller;
    writing.current = controller;
    setBusy(true);
    setShowError(false);
    setAnnouncement(null);
    function stillOwnsFocus() {
      const document = trigger.ownerDocument;
      return document.activeElement === trigger || document.activeElement === document.body;
    }
    let operation = retry;
    try {
      if (!operation) {
        const action = { type, expectedGeneration: focus.generation };
        if (type === 'share') {
          if (!marks.length || !hasVerifiedSavedRevision(revision) || doc.store.pendingStructs || doc.store.pendingDs) {
            throw Object.assign(new Error('Save the source before sharing'), { retryable: false });
          }
          const savedDigest = getConfirmedSavedDigest?.() ?? await sha256(Y.encodeStateAsUpdate(doc));
          if (signal.aborted || !hasVerifiedSavedRevision(revision)) {
            throw Object.assign(new Error('Saved source changed'), { retryable: false });
          }
          Object.assign(action, { revision, savedDigest, marks, note });
        }
        operation = { id: newId(), action };
      }
      const result = await request({ signal, operation });
      if (signal.aborted || !isCurrentRoom()) return;
      setFocus(result.focus);
      setPending(null);
      if (type === 'share') { setDraft(null); setNote(''); }
      setAnnouncement(type === 'clear' ? 'cleared' : result.focus.state === 'not-shared' ? 'expired' : null);
      if (stillOwnsFocus()) focusSummary();
    } catch (error) {
      if (signal.aborted) return;
      setPending(error.retryable === false ? null : operation ?? null);
      setShowError(true);
      if (stillOwnsFocus()) focusRecovery();
    } finally {
      if (writing.current === controller) {
        writing.current = null;
        if (!signal.aborted) setBusy(false);
      }
    }
  }

  return <div className="latex-dialog-form">
    <p>{t('获准审阅此项目的同账户 AI 连接可读取你共享的标记，15 分钟后到期。重新共享会替换现有标记。',
      'AI connections for this account with review access to this project can read your shared marks for 15 minutes. Sharing replaces your current marks.')}</p>
    {focus?.state === 'shared' && <div className="latex-cloud-review-citation">
      <p role="status">{t('已共享标记。', 'Marks shared.')}</p>
      {focus.marks.map(({ path, from, to, quote }, index) => <blockquote dir="auto" key={`${path}:${from}:${to}:${index}`}>
        <bdi>{path}</bdi>{' '}<code>{quote}</code>
      </blockquote>)}
      {focus.note && <p dir="auto">{focus.note}</p>}
    </div>}
    {collected.length > 0 && <div className="latex-cloud-review-citation">
      <p>{t('我的 AI 标记', 'My AI marks')} · {formatNumber(collected.length)}/{formatNumber(markLimit)}</p>
      {collected.map((mark) => <div key={markKey(mark)}>
        <blockquote dir="auto"><bdi>{mark.path}</bdi>{' '}<code>{mark.quote}</code></blockquote>
        <Button disabled={busy || Boolean(pending)} aria-label={t('移除', 'Remove') + ' · ' + mark.quote}
          onClick={() => setDraft({ revision, marks: collected.filter(entry => entry !== mark) })}>{t('移除', 'Remove')}</Button>
      </div>)}
    </div>}
    {currentMark ? <div className="latex-cloud-review-citation">
      <span>{t('当前选区', 'Current selection')} · <bdi>{currentMark.path}</bdi></span><blockquote dir="auto"><code>{currentMark.quote}</code></blockquote>
      <Button disabled={!canAdd || busy || Boolean(pending)} onClick={() => setDraft({ revision, marks: [...collected, currentMark] })}>
        {t('添加', 'Add')}
      </Button>
    </div> : <p className="muted">{t('保存云端版本后，在编辑器中选择一小段源码。', 'Save a cloud version, then select a short passage in the editor.')}</p>}
    <label>{t('备注（可选）', 'Optional note')}
      <textarea dir="auto" rows={2} value={note} maxLength={400} disabled={busy || Boolean(pending)} onChange={event => setNote(event.target.value)} />
    </label>
    <div className="dialog-actions">
      {pending ? <Button ref={recoveryButton} disabled={busy} onClick={event => void write(pending.action.type, event.currentTarget, pending)}>{t('重试', 'Retry')}</Button>
        : <Button disabled={!focus || !marks.length || busy} onClick={event => void write('share', event.currentTarget)}>
          {collected.length > 0 ? t('共享', 'Share') : t('共享我的 AI 标记', 'Share my AI mark')}
        </Button>}
      {focus?.state === 'shared' && <Button disabled={busy || Boolean(pending)} onClick={event => void write('clear', event.currentTarget)}>
        {t('清除已共享标记', 'Clear shared marks')}
      </Button>}
      {showError && !pending && <Button ref={recoveryButton} disabled={busy} onClick={() => setLoading(value => value + 1)}>{t('刷新', 'Refresh')}</Button>}
    </div>
    {announcement === 'cleared' && <p role="status">{t('已清除共享标记。', 'Shared marks cleared.')}</p>}
    {announcement === 'expired' && <p role="status">{t('当前没有共享标记。', 'There are no shared marks.')}</p>}
    {showError && <p className="error-text" role="alert">{t('无法确认共享状态。请重试或刷新后核对。', 'Could not confirm shared marks. Retry or refresh to check.')}</p>}
  </div>;
}
