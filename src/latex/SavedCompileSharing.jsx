import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import * as Y from 'yjs';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { accountApiRequest } from './accountEndpoint.js';
import { selectSavedCompileReportDiagnostics } from './compileReportDiagnostics.js';
import { compileDiagnosticSourceNotes } from './diagnosticText.js';
import { newId, sameTypesetting, snapshot } from './project.js';
import { sha256 } from './reviewExchange.js';

export function SavedCompileSharing({ room, doc, project, compiledProject, issues }) {
  const { locale, t, formatNumber } = useLanguage();
  const { connection, saver } = room;
  const { checkpoint } = connection;
  const saved = useSyncExternalStore(saver.subscribe, saver.getState);
  const capability = useSyncExternalStore(checkpoint.subscribe, checkpoint.getCapability);
  const status = useSyncExternalStore(connection.subscribe, connection.getStatus);
  const [sharing, setSharing] = useState(null);
  const [saveAttempt, setSaveAttempt] = useState(null);
  const request = useRef(null);
  const diagnostics = useMemo(() => selectSavedCompileReportDiagnostics(issues, compiledProject), [issues, compiledProject]);

  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, [room, compiledProject, issues]);

  const revision = saved.revision;
  const savedVersion = saved.status === 'saved';
  const savingVersion = saved.status === 'saving';
  const retrySave = ['retry', 'snapshot-writes-busy', 'snapshot-storage-unavailable'].includes(saved.status);
  // The collected issues can revert to the first error while still referring to this build's source.
  const attemptedSave = saveAttempt?.room === room && saveAttempt.compiledProject === compiledProject;
  const currentShare = savedVersion && sharing?.room === room && sharing.capability === capability &&
    sharing.revision === revision && sharing.diagnostics === diagnostics ? sharing : null;
  const outcome = currentShare?.outcome;
  const path = '/api/latex/projects/' + encodeURIComponent(room.project.id) + '/compilation';
  if (!capability?.checkpointOwner || status !== 'synced' || !['owner', 'editor'].includes(room.project.role) ||
      saved.status === 'session-changed' || saved.status === 'closed' || saved.available === false || checkpoint.hasSessionChanged()) return null;
  if (!sameTypesetting(compiledProject, project)) return attemptedSave
    ? <p role="status">{t('源码已更改。请重新编译后再共享诊断。', 'The source changed. Compile again before sharing diagnostics.')}</p>
    : null;
  if (!diagnostics.length) return null;

  function currentDraft() {
    return !doc.isDestroyed && !doc.store.pendingStructs && !doc.store.pendingDs && connection.getStatus() === 'synced' &&
      checkpoint.getCapability() === capability && !checkpoint.hasSessionChanged() && sameTypesetting(compiledProject, snapshot(doc));
  }

  function saveVersion() {
    const before = saver.getState();
    if (request.current || before.available === false || ['saving', 'saved', 'session-changed', 'closed'].includes(before.status)) return;
    setSaveAttempt({ room, compiledProject });
    if (currentDraft()) void saver.save();
  }

  function currentShareScope(signal) {
    const confirmed = saver.getState();
    return !signal.aborted && confirmed.status === 'saved' && confirmed.revision === revision &&
      confirmed.available !== false && currentDraft();
  }

  function report(outcome, details) {
    setSharing({ room, capability, revision, diagnostics, outcome, ...details });
  }

  async function share() {
    if (request.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    let operationId;
    report('sharing');
    try {
      if (!currentShareScope(signal)) throw new Error('Saved compilation changed.');
      // A room checkpoint can encode the same Yjs document differently from its browser replica.
      const savedDigest = saver.getConfirmedSavedDigest?.() ?? await sha256(Y.encodeStateAsUpdate(doc));
      if (!currentShareScope(signal)) throw new Error('Saved compilation changed.');
      operationId = newId();
      const response = await accountApiRequest(fetch, path, {
        method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operationId, 'X-Strata-Checkpoint-Owner': capability.checkpointOwner },
        body: JSON.stringify({ revision, savedDigest, roomEpoch: capability.roomEpoch, diagnostics }),
      });
      if (!currentShareScope(signal)) return;
      if (!response.ok) {
        if (response.status === 408 || (response.status >= 500 && response.status !== 507)) report('unconfirmed', { operationId });
        else report('failed');
        return;
      }
      const { compilation, aiReadback } = await response.json();
      if (!currentShareScope(signal)) return;
      if (compilation?.projectId !== room.project.id || compilation.revision !== revision || compilation.outcome !== 'failed' ||
          JSON.stringify(compilation.diagnostics) !== JSON.stringify(diagnostics)) throw new Error('Saved compilation could not be confirmed.');
      const count = aiReadback?.diagnosticCount;
      const readable = Number.isSafeInteger(count) && count >= 0 && count <= diagnostics.length ? count : undefined;
      report('recorded', { readable });
    } catch {
      if (currentShareScope(signal)) report(operationId ? 'unconfirmed' : 'failed', { operationId });
    } finally { if (request.current === controller) request.current = null; }
  }

  async function checkShare() {
    const operationId = currentShare?.operationId;
    if (!operationId || request.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    if (!currentShareScope(signal)) return;
    request.current = controller;
    report('checking', { operationId });
    try {
      const response = await accountApiRequest(fetch, path + '?operationId=' + encodeURIComponent(operationId), {
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        headers: { 'X-Strata-Checkpoint-Owner': capability.checkpointOwner },
      });
      if (!currentShareScope(signal)) return;
      if (response.status === 400 || response.status === 404) {
        report('unknown');
        return;
      }
      if (!response.ok) throw new Error('Saved compilation receipt could not be checked.');
      const { operation } = await response.json();
      if (!currentShareScope(signal)) return;
      if (operation?.status === 'unknown') {
        report('unknown');
        return;
      }
      if (operation?.revision !== revision || typeof operation.reportId !== 'string' || !/^[a-f0-9]{32}$/u.test(operation.reportId) ||
          typeof operation.reportedAt !== 'string' || !Number.isFinite(Date.parse(operation.reportedAt))) {
        throw new Error('Saved compilation receipt could not be verified.');
      }
      if (operation.status === 'current') report('recorded');
      else if (operation.status === 'superseded') report('superseded', { reportedAt: operation.reportedAt });
      else throw new Error('Saved compilation receipt status could not be verified.');
    } catch {
      if (currentShareScope(signal)) report('unconfirmed', { operationId });
    } finally { if (request.current === controller) request.current = null; }
  }

  const checkReceipt = outcome === 'unconfirmed' || outcome === 'checking';
  const sharingLocked = ['sharing', 'checking', 'recorded', 'superseded'].includes(outcome);
  const supersededAt = outcome === 'superseded' ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(currentShare.reportedAt)) : null;
  const readable = currentShare?.readable;
  const aiAvailability = readable === undefined ? null : readable === 0
    ? t('核对时，项目的文件访问设置未向 AI 开放这些诊断。',
      'The project’s file access settings withheld all of these diagnostics from AI at the time of this check.')
    : t('核对时，拥有整个项目源码访问权限的 AI 连接可读取 {total} 条诊断中的 {readable} 条。',
      'At the time of this check, AI connections with whole-project source access could read {readable} of {total} diagnostics.',
      { readable: formatNumber(readable), total: formatNumber(diagnostics.length) });

  return <details open={!savedVersion || attemptedSave ? true : undefined}>
    <summary>{t('与 AI 共享编译诊断', 'Share compile diagnostics with AI')}</summary>
    {savedVersion ? <>
      <p>{t('FellowEra 会为已保存的第 {revision} 版记录这些诊断。拥有整个项目源码访问权限的 AI 连接仅可读取文件访问设置允许的诊断。',
        'FellowEra records these diagnostics for saved version {revision}. AI connections with whole-project source access can read only the diagnostics permitted by the project’s file access settings.',
        { revision: formatNumber(revision) })}</p>
      <ul>{diagnostics.map((issue, index) => <li key={index}>
        {issue.severity === 'error' ? t('错误', 'Error') : t('警告', 'Warning')}{' '}
        {issue.path && <><bdi dir="ltr">{issue.path}{issue.line && ':' + issue.line}</bdi>{' '}</>}{issue.message}
        {compileDiagnosticSourceNotes(issue, t, formatNumber).map((note, detail) => <div dir="auto" key={detail}>{
              issue.commandLocation && note.endsWith(issue.commandLocation.command)
                ? <>{note.slice(0, -issue.commandLocation.command.length)}<bdi dir="ltr">{issue.commandLocation.command}</bdi></>
                : note}</div>)}
      </li>)}</ul>
    </> : <p>{t('请先保存当前云端版本，再与 AI 共享这些诊断。', 'Save the current cloud version before sharing these diagnostics with AI.')}</p>}
    <Button type="button" onClick={savedVersion ? () => {
      if (!sharingLocked) void (checkReceipt ? checkShare() : share());
    } : saveVersion} aria-disabled={savingVersion || sharingLocked || undefined}>
      {savedVersion ? checkReceipt ? t('重新核对', 'Check again') : outcome === 'unknown' ? t('再次共享', 'Share again')
        : t('共享诊断', 'Share diagnostics') : retrySave
        ? t('重试云端保存', 'Retry cloud save') : t('保存云端版本', 'Save cloud version')}
    </Button>
    {savingVersion && <p role="status">{t('保存云端中…', 'Saving to cloud…')}</p>}
    {attemptedSave && !savedVersion && !savingVersion && saved.status !== 'changed' && saved.status !== 'idle' &&
      <p className="error-text" role="alert">{saved.status === 'snapshot-storage-unavailable'
        ? t('云端存储空间暂时已满。本机草稿仍可编辑。', 'Cloud storage is temporarily full. Your local draft stays open.')
        : t('请核对云端保存', 'Check cloud save')}</p>}
    {outcome === 'sharing' && <p role="status">{t('正在共享诊断…', 'Sharing diagnostics…')}</p>}
    {outcome === 'checking' && <p role="status">{t('正在核对共享回执…', 'Checking the sharing receipt…')}</p>}
    {outcome === 'recorded' && <div role="status">
      <p>{t('已记录已保存版本的诊断。', 'Diagnostics recorded for the saved version.')}</p>
      {aiAvailability && <p>{aiAvailability}</p>}
    </div>}
    {outcome === 'failed' && <p className="error-text" role="alert">{t('无法共享诊断。请核对当前保存的版本。',
      'Could not share the diagnostics. Check the current saved version.')}</p>}
    {outcome === 'unconfirmed' && <p className="error-text" role="alert">{t('暂时无法确认这些诊断是否已共享。',
      'Could not confirm whether these diagnostics were shared.')}</p>}
    {outcome === 'unknown' && <p className="error-text" role="alert">{t('无法核实上一次共享操作。', 'Could not verify the earlier sharing attempt.')}</p>}
    {supersededAt && <p role="status">{t('你为已保存的第 {revision} 版共享的诊断已于 {time} 记录，现已不是当前报告。',
      'Your diagnostic report for saved version {revision} was recorded at {time}. It is no longer current.',
      { revision: formatNumber(revision), time: supersededAt })}</p>}
  </details>;
}

export function SavedCompileWithdrawal({ room, doc, compiledProject }) {
  const { t, formatNumber } = useLanguage();
  const { connection, saver, project } = room;
  const { checkpoint } = connection;
  const saved = useSyncExternalStore(saver.subscribe, saver.getState);
  const capability = useSyncExternalStore(checkpoint.subscribe, checkpoint.getCapability);
  const status = useSyncExternalStore(connection.subscribe, connection.getStatus);
  const digest = saver.getConfirmedSavedDigest?.();
  const canCheck = project.role === 'owner' && status === 'synced' && saved.status === 'saved' &&
    capability?.checkpointOwner && !checkpoint.hasSessionChanged() && typeof digest === 'string';
  const scope = useMemo(() => canCheck ? {
    projectId: project.id, revision: saved.revision, digest, capability, compiledProject,
  } : null, [canCheck, project.id, saved.revision, digest, capability, compiledProject]);
  const [view, setView] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const pending = useRef(null);

  const route = '/api/latex/projects/' + encodeURIComponent(project.id) + '/compilation';
  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function check() {
      try {
        const response = await accountApiRequest(fetch, route, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
          headers: { 'X-Strata-Checkpoint-Owner': scope.capability.checkpointOwner },
        });
        if (!response.ok) return;
        const { compilation } = await response.json();
        if (!signal.aborted && compilation?.projectId === scope.projectId && compilation.revision === scope.revision &&
            compilation.outcome === 'failed' && typeof compilation.reportId === 'string' && /^[a-f0-9]{32}$/u.test(compilation.reportId)) {
          setView({ scope, attempt, reportId: compilation.reportId });
        }
      } catch { /* Successful local compilation is still available on an older or interrupted account service. */ }
    }
    void check();
    return () => {
      controller.abort();
      pending.current?.abort();
      pending.current = null;
    };
  }, [scope, attempt, route]);

  const current = view?.scope === scope && view.attempt === attempt ? view : null;
  if (!scope || !current?.reportId) return null;

  function sameSavedBuild() {
    return !doc.isDestroyed && connection.getStatus() === 'synced' && !checkpoint.hasSessionChanged() &&
      checkpoint.getCapability() === scope.capability && saver.getState().revision === scope.revision &&
      saver.getConfirmedSavedDigest?.() === scope.digest && sameTypesetting(scope.compiledProject, snapshot(doc));
  }

  async function withdraw() {
    if (pending.current || !sameSavedBuild()) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setView({ ...current, phase: 'working' });
    try {
      const response = await accountApiRequest(fetch, route, {
        method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': current.reportId, 'X-Strata-Checkpoint-Owner': scope.capability.checkpointOwner },
        body: JSON.stringify({ type: 'withdraw', revision: scope.revision, savedDigest: scope.digest,
          roomEpoch: scope.capability.roomEpoch, reportId: current.reportId }),
      });
      if (signal.aborted || !sameSavedBuild()) return;
      if (response.status === 409) {
        setView({ ...current, phase: 'changed' });
        return;
      }
      if (!response.ok) throw new Error('Shared compilation could not be withdrawn.');
      const { compilation } = await response.json();
      if (signal.aborted || !sameSavedBuild()) return;
      if (compilation?.projectId !== scope.projectId || compilation.revision !== scope.revision || compilation.outcome !== 'unreported') {
        throw new Error('Shared compilation withdrawal could not be confirmed.');
      }
      setView({ ...current, phase: 'withdrawn' });
    } catch {
      if (!signal.aborted) setView({ ...current, phase: 'failed' });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  const phase = current.phase;
  return <details className="latex-help">
    <summary>{t('已共享的编译诊断', 'Shared compile diagnostics')}</summary>
    {phase === 'withdrawn' ? <p role="status">{t('已撤回共享的编译诊断。', 'Shared compile diagnostics withdrawn.')}</p>
      : phase === 'changed' ? <>
        <p role="status">{t('共享报告已发生变化，请重新核对。', 'The shared report changed. Check it again.')}</p>
        <Button onClick={() => setAttempt((value) => value + 1)}>{t('重新核对', 'Check again')}</Button>
      </> : <>
        <p>{t('已保存的第 {revision} 版现已编译成功。可以撤回此前向 AI 共享的失败诊断。',
          'Saved version {revision} now compiles. You can withdraw the previous failure shared with AI.',
          { revision: formatNumber(scope.revision) })}</p>
        {phase === 'failed' && <p role="status">{t('暂时无法确认是否已撤回，请重试。', 'Could not confirm withdrawal. Try again.')}</p>}
        <Button type="button" disabled={phase === 'working'} onClick={() => void withdraw()}>
          {t('撤回共享诊断', 'Withdraw shared diagnostics')}</Button>
      </>}
  </details>;
}
