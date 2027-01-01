import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { webLocale } from '../app/web-locales.js';
import { accountGoogleHref, watchWorkspaceAccountChanges } from '../app/workspaceAccount.js';
import { WorkspaceAccount } from '../app/WorkspaceAccount.jsx';
import { accountReadRetryMessage, accountRetryCopy, formatAccountRetryTime } from '../shared/account-retry.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, useFocusRequest } from '../shared/ui.jsx';
import { BrandWait } from '../shared/BrandWait.jsx';
import AccountProjectDialog, { AccountStorageDialog, CloudProjectDeleteConfirmation } from './AccountProjectDialog.jsx';
import { AccountProjectCreation } from './AccountProjectCreation.jsx';
import { ConfirmedViewerVersion, ShareProjectDialog } from './AccountInvitationDialogs.jsx';
import AccountReviewDialog from './AccountReviewDialog.jsx';
import AccountRoomStatus from './AccountRoomStatus.jsx';
import PausedCollaboration from './PausedCollaboration.jsx';
import { accountApiRequest } from './accountEndpoint.js';
import { rememberProjectOpened } from './projectCatalogRecents.js';
import { isCheckpointOwner } from './accountCheckpoint.js';
import { acceptRecipientInvitation, declineRecipientInvitations, openInvitationCreationDraft } from './accountInvitations.js';
import { accountProjects, pinAccountCatalogProject, readAccountProjectPage, readAccountProjectRow } from './accountProjectCatalog.js';
import { deleteCloudProject, openCloudProjectDeletion } from './accountProjectDeletion.js';
import { pausedRoomMessages, roomAccessPendingSave } from './accountRoomCopy.js';
import { accountQuotaMessage } from './accountStorageQuota.js';
import { localDraftAccountGeneration, readLocalDraftAccount } from './accountLocalDrafts.js';
import { canEditAccountRoom, connectAccountRoom, readAccountRoomAccess, readAccountRoomRefusal } from './accountRoom.js';
import { accountRoomMatchesSession, createAccountRoomIdleDraft, readAccountRoomDraftTarget } from './accountRoomDraft.js';
import { canReviewNamedCommenterProject, openProjectShare, pastedProjectShareToken, readGuestCommenterProject, readGuestCommenterSession,
  readSharedProject, validAccountProject, viewerCopyReviewOrigin } from './accountProjectSharing.js';
import { materializeSavedPrivateAssets } from './accountPrivateAssets.js';
import { createAccountSnapshotSaver, readSavedAccountDocument, validateAccountDocument } from './accountSave.js';
import { createSession, forgetProject } from './library.js';
import { exportReviews, newId } from './project.js';
import { captureRoomDraft, saveRoomDraft } from './useRecoveryJournal.js';
import { captureWorksheetBindings } from './worksheetBindings.js';

export { JoinProjectInvitationDialog } from './AccountInvitationDialogs.jsx';

const accountBase = '/api/latex';
const accountIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const pilotCodePattern = /^FE1\.([1-9a-z][0-9a-z]{0,8})\.[A-Za-z0-9_-]{22}$/u;
const cloudStorageChanges = new EventTarget();

function issue(code) {
  return Object.assign(new Error(code), { code });
}

function accountRequest(path, signal, method = 'GET', headers, body) {
  return accountApiRequest(fetch, accountBase + path, { method, headers, body, signal });
}

async function readPilotAccountCode(signal) {
  const response = await accountRequest('/auth/session?include=pilot-code', signal);
  if (response.status === 401) return null;
  if (!response.ok) throw issue('pilot-code-unavailable');
  const { signedIn, pilotCode, pilotCodeExpiresAt } = await response.json();
  if (signedIn === false) return null;
  const match = typeof pilotCode === 'string' && pilotCodePattern.exec(pilotCode);
  if (signedIn !== true || !match || !Number.isSafeInteger(pilotCodeExpiresAt) ||
      !Number.isFinite(new Date(pilotCodeExpiresAt).getTime()) || Number.parseInt(match[1], 36) * 1000 !== pilotCodeExpiresAt) {
    throw issue('pilot-code-unavailable');
  }
  return { value: pilotCode, expiresAt: pilotCodeExpiresAt };
}

function storageRetention(value) {
  if (typeof value?.enabled !== 'boolean' || value.keepVersions !== 3) return null;
  const { enabled, keepVersions, preview } = value;
  if (preview === undefined) return { enabled, keepVersions };
  const { count, byteLength, token } = preview ?? {};
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(byteLength) || byteLength < 0 ||
      typeof token !== 'string' || !/^[0-9a-f]{64}$/u.test(token)) return null;
  return { enabled, keepVersions, preview: { count, byteLength, token } };
}

function canChangeStorageRetention(storage, change) {
  const policy = storage?.retention;
  return policy && typeof change.enabled === 'boolean' && policy.enabled !== change.enabled &&
    change.previewToken === (change.enabled ? policy.preview?.token : undefined);
}

async function accountStorage(projectId, signal, change, checkpointOwner) {
  const project = '/projects/' + encodeURIComponent(projectId);
  const updateRetention = Boolean(change && typeof change !== 'string');
  const checkpoint = isCheckpointOwner(checkpointOwner) ? { 'X-Strata-Checkpoint-Owner': checkpointOwner } : undefined;
  const response = updateRetention
    ? await accountRequest(project + '/storage', signal, 'PATCH', { 'Content-Type': 'application/json', ...checkpoint }, JSON.stringify(change))
    : typeof change === 'string' ? await accountRequest(project + '/snapshots/' + encodeURIComponent(change), signal, 'DELETE', checkpoint)
      : await accountRequest(project + '/storage', signal, 'GET', checkpoint);
  if ([401, 403, 404].includes(response.status)) throw issue('storage-not-authorized');
  if (response.status === 409) {
    const failure = await response.json().catch(() => null);
    if (failure?.error === 'review-session-changed') throw issue('storage-not-authorized');
    if (!updateRetention && (typeof change !== 'string' || failure?.error !== 'snapshot-protected')) throw issue('storage-current');
    const latest = await accountStorage(projectId, signal, undefined, checkpointOwner);
    return { ...latest, retentionConflict: true };
  }
  if (!response.ok) throw issue('storage-unavailable');
  const { usedBytes, limitBytes, olderVersion, retention: policy, projectUsage: usage, retainedDownloads, projectQuotaAvailable, draftExportRevision } = await response.json();
  if (!Number.isSafeInteger(usedBytes) || usedBytes < 0 || !Number.isSafeInteger(limitBytes) || limitBytes < 0 ||
    (olderVersion !== null && !(typeof olderVersion?.snapshotId === 'string' && accountIdPattern.test(olderVersion.snapshotId) &&
      Number.isSafeInteger(olderVersion.revision) && olderVersion.revision > 0 && Number.isSafeInteger(olderVersion.byteLength) &&
      olderVersion.byteLength > 0 && typeof olderVersion.committedAt === 'string' && Number.isFinite(Date.parse(olderVersion.committedAt))))) {
    throw issue('storage-unavailable');
  }
  const retention = storageRetention(policy);
  if (updateRetention && retention?.enabled !== change.enabled) throw issue('storage-unavailable');
  const projectUsage = usage && ['retainedVersions', 'retainedBytes', 'workingDraftBytes'].every((key) =>
    Number.isSafeInteger(usage[key]) && usage[key] >= 0) ? {
      retainedVersions: usage.retainedVersions, retainedBytes: usage.retainedBytes, workingDraftBytes: usage.workingDraftBytes,
    } : null;
  return { usedBytes, limitBytes, olderVersion, ...(retention && { retention }), ...(projectUsage && { projectUsage }),
    ...(checkpoint && projectUsage?.workingDraftBytes > 0 && Number.isSafeInteger(draftExportRevision) && draftExportRevision > 0 &&
      { draftExportRevision }),
    ...(checkpoint && projectQuotaAvailable === true && { projectQuotaAvailable: true }),
    ...(checkpoint && retainedDownloads === true && { retainedDownloads: true }) };
}

async function localCopy(project, signal, checkpointOwner) {
  const { doc, draft } = await readSavedAccountDocument(project, { signal });
  try {
    const bindings = captureWorksheetBindings(doc, draft.files);
    const complete = await materializeSavedPrivateAssets(project, draft, { checkpointOwner, signal }).catch(() => {
      signal.throwIfAborted();
      throw issue('private-attachment-copy-unavailable');
    });
    return { ...complete, comments: exportReviews(doc, true),
      ...(Object.keys(bindings).length && { worksheetBindings: bindings }) };
  } catch (error) {
    if (error.code === 'private-attachment-copy-unavailable') throw error;
    signal.throwIfAborted();
    throw issue('snapshot-invalid');
  } finally { doc.destroy(); }
}

async function verifyInvitedProjectAccess(projectId, checkpointOwner, signal, sessionError = 'not-authorized') {
  const response = await accountRequest('/auth/session?include=checkpoint-owner&project=' + encodeURIComponent(projectId), signal,
    'GET', isCheckpointOwner(checkpointOwner) ? { 'X-Strata-Checkpoint-Owner': checkpointOwner } : undefined);
  if (!response.ok) throw issue('not-authorized');
  const data = await response.json();
  if (data.signedIn !== true || data.checkpointOwner !== checkpointOwner) throw issue(sessionError);
}

async function readAcceptedNamedProject({ projectId, checkpointOwner }, signal) {
  const project = await readSharedProject(projectId, signal, undefined, checkpointOwner);
  await verifyInvitedProjectAccess(projectId, checkpointOwner, signal, 'review-session-changed');
  signal.throwIfAborted();
  if (!validAccountProject(project) || project.id !== projectId || project.sharedAccess === true) throw issue('not-authorized');
  return project;
}

function createAccountRoomRecovery(session) {
  let latest = null;
  const listeners = new Set();
  function publish(value) {
    if (session.doc.isDestroyed) return;
    latest = value;
    for (const listener of listeners) listener();
  }
  function failed() { publish({ failed: true }); }
  return {
    captureDraft: base => captureRoomDraft(session, base),
    saveDraft: () => saveRoomDraft(session),
    savePeerDraft: originals => saveRoomDraft(session, originals),
    restored(saved) {
      void saved.then(entries => {
        if (entries?.[0]?.reason === 'before-room-sync') publish({ entry: entries[0] });
      }).catch(failed);
    },
    failed,
    getSnapshot: () => latest,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}

async function joinRoom(project, beginJoin, signal, {
  draft, expectedCheckpointOwner, expectedHistoryId, minimumRevision, admissionCheckpointOwner = expectedCheckpointOwner,
} = {}) {
  const adopt = beginJoin(draft, expectedCheckpointOwner);
  const selected = draft ?? await createSession();
  const recovery = selected.persistent ? createAccountRoomRecovery(selected) : undefined;
  let connection;
  let saver;
  let adopted = false;
  let compositionTarget;
  function beginComposition(event) { compositionTarget = event.target; }
  function endComposition(event) { if (compositionTarget === event.target) compositionTarget = null; }
  const idlePause = selected.persistent && project.sharedAccess !== true && createAccountRoomIdleDraft(selected, () =>
    adopted && !compositionTarget?.isConnected && !document.querySelector('dialog[open]') &&
    !['saving', 'retry'].includes(saver?.getState().status));
  const cancel = () => {
    document.removeEventListener('compositionstart', beginComposition, true);
    document.removeEventListener('compositionend', endComposition, true);
    document.removeEventListener('focusout', endComposition, true);
    saver?.close();
    connection?.close();
  };
  const releaseJoinCancellation = () => signal.removeEventListener('abort', cancel);
  const identity = new AbortController();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    if (draft) validateAccountDocument(selected.doc);
    if (idlePause) {
      document.addEventListener('compositionstart', beginComposition, true);
      document.addEventListener('compositionend', endComposition, true);
      document.addEventListener('focusout', endComposition, true);
    }
    // Only a bound room draft may start with local data. Other joins use an empty replica.
    connection = connectAccountRoom(selected.doc, project.id, undefined, { expectedCheckpointOwner, expectedHistoryId, minimumRevision, recovery,
      namedAccount: project.sharedAccess !== true, admissionCheckpointOwner, ...(idlePause && { idlePause }) });
    // A fresh named room starts empty. Its account lookup and socket can
    // run together, but adoption still checks the signed checkpoint owner.
    const [, initialAccount] = await Promise.all([
      connection.ready,
      !draft && project.sharedAccess !== true
        ? readLocalDraftAccount(AbortSignal.any([signal, identity.signal, AbortSignal.timeout(30_000)]), { retryUnavailable: true })
        : null,
    ]);
    signal.throwIfAborted();
    if (connection.getStatus() !== 'synced') throw issue('room-unavailable');
    validateAccountDocument(selected.doc);
    saver = createAccountSnapshotSaver(selected.doc, project, { checkpoint: connection.checkpoint });
    adopted = await adopt(selected, { connection, saver, project, recovery, Panel: AccountRoomPanel, leave: cancel },
      signal, releaseJoinCancellation, initialAccount);
    return adopted;
  } catch (error) {
    identity.abort();
    if (project.sharedAccess !== true) {
      const refusal = await readAccountRoomRefusal(error, project.id, admissionCheckpointOwner, signal);
      if (refusal) throw issue(refusal);
    }
    throw error;
  } finally {
    releaseJoinCancellation();
    if (!adopted) {
      cancel();
      if (!draft) {
        selected.close();
        if (selected.persistent) void forgetProject(selected.id).catch(() => {});
      }
    }
  }
}

export async function restoreAccountRoomDraft(draft, beginJoin, signal, { readSignal = signal, ...preflightOptions } = {}) {
  const preflightSignal = readSignal === signal ? signal : AbortSignal.any([signal, readSignal]);
  const target = await readAccountRoomDraftTarget(draft, preflightSignal, preflightOptions);
  preflightSignal.throwIfAborted();
  if (!target) return false;
  const { project, checkpointOwner, historyId } = target;
  return joinRoom(project, beginJoin, signal, {
    draft, expectedCheckpointOwner: checkpointOwner, expectedHistoryId: historyId, minimumRevision: project.revision,
  });
}

export function SharedProjectAccessError({ error }) {
  const { t, locale } = useLanguage();
  if (error.code === 'share-rate' || error.status === 429) {
    const time = formatAccountRetryTime(error.retryAt, locale);
    if (time) {
      const [before, after] = accountRetryCopy(webLocale(locale).id);
      return <p role="alert">{before}<bdi><time dateTime={new Date(error.retryAt).toISOString()}>{time}</time></bdi>{after}</p>;
    }
    return <p role="alert">{t('尝试次数过多。请稍后重试。', 'Too many attempts. Try again later.')}</p>;
  }
  const message = {
    'room-busy': pausedRoomMessages(locale).serviceBusy,
    'room-full': pausedRoomMessages(locale).busy,
    'project-recovery-read-only': accountQuotaMessage('project-recovery-read-only', t),
    'review-session-changed': t('账户会话已变化。请重新打开在线项目。', 'The account session changed. Open online projects again.'),
    'local-draft-locked': t('请先保存本机草稿，然后再打开共享项目。', 'Save your local draft before opening the shared project.'),
    'share-entry-invalid': t('请输入有效的 FellowEra 项目链接或访问码。', 'Enter a valid FellowEra share link or access code.'),
    'working-draft-busy': roomAccessPendingSave(locale),
    'share-password-invalid': t('密码有误，请重试。', 'Check the password and try again.'),
    'private-attachment-copy-unavailable': t('无法用当前访问权限下载此项目的私有附件。', 'This access link cannot download the project’s private attachments.'),
    'local-draft-unsaved': t('请先保存本机草稿，然后再打开共享项目。', 'Save your local draft before opening the shared project.'),
    'revision-changed': t('项目已有更新。请重新打开共享链接。', 'The project has changed. Open the share link again.'),
    'share-capacity': t('此链接的访客名额已满。请稍后重试或向所有者索取邀请。', 'This link is at guest capacity. Try again later or ask the owner for an invitation.'),
  }[error.code];
  const fallback = error.status === 410 && error.code === 'share-unavailable'
    ? t('无法打开此共享项目。可向项目所有者索取新链接。', 'Could not open this shared project. Ask the project owner for a new link.')
    : t('账号服务暂时不可用，请重试。', 'The account service is temporarily unavailable. Try again.');
  return <p role="alert">{message ?? fallback}</p>;
}

export function SharedProjectAccessDialog({ access, standalone, initialLookup, dismiss, onGranted, onAdopted, openCopy, beginJoin, requireSavedDraft }) {
  const { t, locale } = useLanguage();
  const [project, setProject] = useState(null);
  const [reviewCheckpoint, setReviewCheckpoint] = useState(null);
  const [attempt, retry] = useReducer(count => count + 1, 0);
  const [retrying, setRetrying] = useState(false);
  const [joining, setJoining] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [busy, setBusy] = useState(Boolean(access.id));
  const [error, setError] = useState(null);
  const [entry, setEntry] = useState('');
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [needsLink, setNeedsLink] = useState(false);
  const [entryField, focusEntry] = useFocusRequest();
  const [passwordField, focusPassword] = useFocusRequest();
  const action = useRef(null);
  const firstLookup = useRef(initialLookup);

  async function join(target, signal) {
    setJoining(true);
    try {
      if (await joinRoom(target, beginJoin, signal)) onAdopted();
      else if (!signal.aborted) throw issue('room-unavailable');
    } finally { if (!signal.aborted) setJoining(false); }
  }
  const joinMember = useEffectEvent(join);

  useEffect(() => {
    if (!access.id) return;
    const request = new AbortController();
    const { signal } = request;
    const onRetry = () => { if (!signal.aborted) setRetrying(true); };
    setBusy(true);
    setError(null);
    setNeedsLink(false);
    setProject(null);
    setReviewCheckpoint(null);
    void (async () => {
      try {
        if (access.guestCommenter) {
          const checkpointOwner = await readGuestCommenterSession(access.id, { signal, onRetry, checkpointOwner: access.guestCheckpoint });
          const target = await readGuestCommenterProject(access.id, { signal, onRetry, checkpointOwner });
          if (!signal.aborted) {
            setProject(target);
            setReviewCheckpoint(checkpointOwner);
          }
          return;
        }
        // A retry, sign-in, or account switch during the download needs a fresh read.
        const lookup = firstLookup.current?.generation === localDraftAccountGeneration() ? firstLookup.current : null;
        firstLookup.current = null;
        if (lookup?.error) throw lookup.error;
        const target = lookup ? lookup.project : await readSharedProject(access.id, signal, undefined, undefined, onRetry);
        signal.throwIfAborted();
        if (!validAccountProject(target) || target.id !== access.id) throw issue('share-unavailable');
        if (canReviewNamedCommenterProject(target)) {
          const account = await readLocalDraftAccount(AbortSignal.any([signal, AbortSignal.timeout(30_000)]), { retryUnavailable: true });
          signal.throwIfAborted();
          if (!account) throw issue('review-session-changed');
          setReviewCheckpoint(account.checkpointOwner);
        }
        // Only a named member following a direct URL can skip the extra click.
        // joinRoom without a draft starts with an empty, independent replica.
        if (standalone && (target.sharedAccess === false || target.sharedAccess === undefined) && target.format === 'yjs-v1' && canEditAccountRoom(target.role)) {
          setRetrying(false);
          await joinMember(target, signal);
        } else setProject(target);
      } catch (failure) {
        if (signal.aborted) return;
        if ([401, 403, 404].includes(failure.status) || access.guestCommenter && (failure.status === 410 ||
            ['not-authorized', 'review-session-changed'].includes(failure.code))) {
          setNeedsLink(true);
          focusEntry();
        } else setError(failure);
      } finally {
        if (!signal.aborted) { setRetrying(false); setBusy(false); }
      }
    })();
    return () => request.abort();
  }, [access.id, access.guestCommenter, access.guestCheckpoint, attempt, standalone, focusEntry]);

  useEffect(() => {
    if (needsLink && access.id && !access.guestCommenter) return watchWorkspaceAccountChanges(() => {
      if (!action.current) retry();
    });
  }, [needsLink, access.id, access.guestCommenter]);

  useEffect(() => () => action.current?.abort(), []);

  async function run(task) {
    if (action.current) return;
    const request = new AbortController();
    const { signal } = request;
    action.current = request;
    setBusy(true);
    setError(null);
    try { await task(signal); }
    catch (failure) {
      if (!signal.aborted) {
        if (failure.code === 'share-password-required' || failure.code === 'share-password-invalid') {
          setNeedsPassword(true);
          focusPassword();
        }
        if (failure.code !== 'share-password-required') setError(failure);
      }
    } finally {
      if (action.current === request) action.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  function enter(event) {
    event.preventDefault();
    const token = access.token ?? pastedProjectShareToken(entry);
    if (!token) { setError(issue('share-entry-invalid')); return; }
    void run(async (signal) => {
      const result = await openProjectShare(token, password, signal);
      if (!accountIdPattern.test(result.projectId ?? '')) throw issue('share-unavailable');
      const commenter = result.role === 'commenter';
      if (commenter && !isCheckpointOwner(result.checkpointOwner)) throw issue('share-unavailable');
      if (!signal.aborted) onGranted(result.projectId, commenter ? result.checkpointOwner : undefined);
    });
  }

  const canJoin = canEditAccountRoom(project?.role);
  const viewer = project?.role === 'viewer';
  const canOpen = project?.format === 'yjs-v1' && (canJoin || viewer || reviewCheckpoint);

  function open() {
    if (reviewCheckpoint) { setReviewOpen(true); return; }
    void run(async (signal) => {
      if (canJoin) {
        await join(project, signal);
      } else if (viewer) {
        requireSavedDraft();
        const data = await localCopy(project, signal);
        if (!signal.aborted && await openCopy(data, project.revision, (failure) => { throw failure; }, signal)) onAdopted();
      }
    });
  }

  if (reviewOpen) return <AccountReviewDialog active viewer project={project} checkpointOwner={reviewCheckpoint}
    dismiss={dismiss} onAccessLost={() => {
      setReviewOpen(false);
      setReviewCheckpoint(null);
      setProject(null);
      setNeedsLink(true);
      focusEntry();
    }} />;

  const loading = retrying ? accountReadRetryMessage(webLocale(locale).id)
    : joining ? t('正在打开在线项目…', 'Opening online projects…') : t('正在核对项目访问权限…', 'Checking project access…');
  if (standalone && access.id && busy && !project && !needsLink) return <BrandWait label={loading}>
    <Button onClick={dismiss}>{t('取消', 'Cancel')}</Button>
  </BrandWait>;
  return <Dialog title={t('共享项目', 'Shared project')} dismiss={dismiss} className="latex-project-invitations"
    initialFocus={access.id || access.token ? undefined : entryField}>
    {busy && <BrandWait label={loading} />}
    {needsLink && !access.guestCommenter && <WorkspaceAccount preserveTab />}
    {needsLink && <p>{t('请使用原分享链接或访问码重新打开此项目。', 'Use the original share link or access code to reopen this project.')}</p>}
    {error && <SharedProjectAccessError error={error} />}
    {!busy && access.id && !project && !needsLink && error &&
      <Button variant="primary" onClick={retry}>{t('重试', 'Retry')}</Button>}
    {project ? <>
      <h3><bdi>{project.title ?? project.id}</bdi></h3>
      {viewer && canOpen && <ConfirmedViewerVersion version={project} />}
      {!canOpen && <>
        <p>{project.format === 'opaque' ? t('此保存版本无法在编辑器中打开。', 'This saved version cannot be opened in the editor.')
          : t('当前没有可打开的已确认云端版本。', 'No confirmed cloud version is available.')}</p>
        <Button disabled={busy} onClick={retry}>{t('重试', 'Retry')}</Button>
      </>}
      {canJoin && project.format === 'yjs-v1' && <p>{t('你可以在线编辑此项目。', 'You can edit this project online.')}</p>}
      {reviewCheckpoint && access.guestCommenter && <p>{t('你的批注将发送给项目团队。你只能看到本次会话中自己留下的批注。',
        'Your comments go to the project team. You can only see comments you leave in this session.')}</p>}
      {canOpen && <div className="dialog-actions"><Button variant="primary" disabled={busy} onClick={open}>
        {reviewCheckpoint ? t('打开并批注', 'Open for comments')
          : canJoin ? t('在线打开', 'Open online') : t('在本机打开副本', 'Open a local copy')}
      </Button></div>}
    </> : (!access.id || needsLink) && <form className="workspace-account-form" onSubmit={enter}>
      {!access.token && <label>{t('项目链接或访问码', 'Share link or access code')}
        <input ref={entryField} type="text" dir="ltr" spellCheck={false} autoComplete="off" maxLength={2048} value={entry} required disabled={busy}
          onChange={(event) => { setEntry(event.target.value); setPassword(''); setNeedsPassword(false); setError(null); }} />
      </label>}
      {needsPassword && <label>{t('项目密码', 'Project password')}
        <input ref={passwordField} type="password" autoComplete="current-password" value={password} maxLength={128} required
          onChange={(event) => setPassword(event.target.value)} />
      </label>}
      <Button variant="primary" disabled={busy} type="submit">{t('打开共享项目', 'Open shared project')}</Button>
    </form>}
  </Dialog>;
}

function RoomStorage({ projectId, checkpointOwner, close, onStorage, onDenied }) {
  const [view, setView] = useState({ busy: true });
  const active = useRef(null);

  async function load(change) {
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setView((current) => ({ ...current, busy: true, updateRetention: Boolean(change && typeof change !== 'string') }));
    try {
      const next = await accountStorage(projectId, signal, change, checkpointOwner);
      if (!signal.aborted) {
        onStorage(next);
        setView({ storage: { ...next, released: change !== undefined && !next.retentionConflict } });
      }
    } catch (error) {
      if (!signal.aborted) {
        const failure = error.code ?? 'storage-unavailable';
        setView({ failure });
        if (failure === 'storage-not-authorized') onDenied();
      }
    } finally {
      if (active.current === controller) active.current = null;
    }
  }

  useEffect(() => {
    void load();
    return () => { active.current?.abort(); active.current = null; };
  }, [projectId, checkpointOwner]);

  return <AccountStorageDialog projectId={projectId} checkpointOwner={checkpointOwner} {...view} close={close} releaseVersion={(id) => {
    if (view.storage?.olderVersion?.snapshotId === id) return load(id);
  }} changeRetention={(change) => {
    if (canChangeStorageRetention(view.storage, change)) return load(change);
  }} />;
}

function AccountRoomPanel({ room: { connection, saver, project }, projectFiles, leave, accountCatalogOpen, openAccountProjects, localDraft,
  persistent, downloadSource, detailsRef, headerStatus, openVersions }) {
  const status = useSyncExternalStore(connection.subscribe, connection.getStatus);
  const issue = useSyncExternalStore(connection.subscribe, connection.getIssue);
  const canRetry = useSyncExternalStore(connection.subscribe, connection.canRetry);
  const retryState = useSyncExternalStore(connection.subscribe, connection.getRetryState);
  const workingDraft = useSyncExternalStore(connection.subscribeWorkingDraft, connection.getWorkingStatus);
  const presence = useSyncExternalStore(connection.checkpoint.subscribePresence, connection.checkpoint.getPresence);
  const cloud = useSyncExternalStore(saver.subscribe, saver.getState);
  const [storage, setStorage] = useState(null);
  const [storageCatalogFor, setStorageCatalogFor] = useState(null);
  const [storageAction, setStorageAction] = useState(null);
  const [storageGeneration, refreshStorage] = useReducer(count => count + 1, 0);
  const needsStorage = project.role === 'owner' && status === 'synced' && cloud.status === 'storage-limit';
  const needsSharedStorage = status === 'synced' && cloud.status === 'service-storage-limit';
  const needsQuotaCheck = project.role === 'owner' && ['account-quota-limit', 'project-recovery-read-only',
    'quota-source-unavailable', 'quota-objects-unavailable'].includes(cloud.status);
  const showAccountProjects = issue === 'project-recovery-read-only' || needsSharedStorage || needsQuotaCheck ||
    (needsStorage && storageCatalogFor === project.id);
  const storageOpen = needsStorage && storageAction !== null;

  useEffect(() => {
    if (!needsStorage) return;
    cloudStorageChanges.addEventListener('change', refreshStorage);
    return () => cloudStorageChanges.removeEventListener('change', refreshStorage);
  }, [needsStorage]);

  const updateRoomStorage = useCallback((next) => {
    setStorage(next);
    setStorageCatalogFor(next?.olderVersion === null ? project.id : null);
  }, [project.id]);

  useEffect(() => {
    // Recheck owner access without unmounting the catalog launcher. Closing
    // Online projects must restore focus even when a different project changed.
    setStorage(null);
    if (!needsStorage) {
      setStorageCatalogFor(null);
      setStorageAction(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    // The role from the project list can change while the room stays open.
    void accountStorage(project.id, signal).then((next) => {
      if (!signal.aborted) updateRoomStorage(next);
    }, (error) => {
      if (!signal.aborted) setStorageCatalogFor(error?.code === 'storage-not-authorized' ? null : project.id);
    });
    return () => controller.abort();
  }, [needsStorage, project.id, storageGeneration, updateRoomStorage]);

  function closeStorage() {
    setStorageAction(null);
    storageAction?.restoreFocus();
  }

  if (status === 'paused' || status === 'waking') {
    return <PausedCollaboration status={status} issue={issue} resume={connection.resumeIdle} leave={leave} openAccountProjects={openAccountProjects} />;
  }

  return <>
    <AccountRoomStatus status={status} issue={issue} retryState={retryState} cloud={cloud} workingDraft={workingDraft} presence={presence} projectFiles={projectFiles}
      save={saver.save} saveFresh={saver.saveFresh} leave={leave} retry={canRetry ? connection.retry : undefined}
      localDraft={localDraft} persistent={persistent} downloadSource={downloadSource} detailsRef={detailsRef} headerStatus={headerStatus} openVersions={openVersions}
      overlayOpen={storageOpen || accountCatalogOpen} openAccountProjects={showAccountProjects ? openAccountProjects : undefined}
      manageStorage={needsStorage && storage ? (restoreFocus) => setStorageAction({ restoreFocus }) : undefined} />
    {storageOpen && <RoomStorage projectId={project.id} checkpointOwner={connection.checkpoint.getCapability()?.checkpointOwner} close={closeStorage} onStorage={updateRoomStorage} onDenied={() => updateRoomStorage(null)} />}
  </>;
}

export default function AccountProjects({ manageTarget, close, openCopy, beginJoin, requireSavedDraft, onSignedOut, draft, persistent, shareDraft, joinedProject,
  onInvitationOpened, resumeDraft }) {
  const { locale } = useLanguage();
  const pilotWorkbench = /^\/latex-pilot\/(?:index\.html)?$/u.test(location.pathname);
  const [view, setView] = useState({ status: 'loading' });
  const [busy, setBusy] = useState(null);
  const [failure, setFailure] = useState(null);
  const [roomRecovery, setRoomRecovery] = useState(null);
  const [storage, setStorage] = useState(null);
  const [pilotCode, setPilotCode] = useState(null);
  const [reviewProject, setReviewProject] = useState(null);
  const [sharedProject, setSharedProject] = useState(null);
  const [creating, setCreating] = useState(false);
  const [createdProject, setCreatedProject] = useState(null);
  const [deletion, setDeletion] = useState(null);
  const [deletionPrompt, setDeletionPrompt] = useState(null);
  const active = useRef(null);
  const remembered = useRef(null);
  const nextRecoveryQuotaRead = useRef(0);
  const inboxRefocus = useRef(null);
  const inboxFocusRecovery = useRef(null);
  const manageRequest = useRef(isCheckpointOwner(manageTarget?.checkpointOwner) ? manageTarget : null);
  const invitationToOpen = useRef(isCheckpointOwner(joinedProject?.checkpointOwner) ? joinedProject : null);
  const [resumeScope, setResumeScope] = useState(null);
  const checkedResume = resumeScope?.draft === resumeDraft && resumeScope?.owner === view.checkpointOwner ? resumeScope : null;
  const checkingResume = Boolean(resumeDraft && view.checkpointOwner && !checkedResume);
  const recentAcceptance = view.recipientAcceptance ?? joinedProject;
  const deletionScope = view.deletionEnabled && deletion?.checkpointOwner === view.checkpointOwner ? deletion : null;
  const recoveryScope = roomRecovery?.checkpointOwner === view.checkpointOwner ? roomRecovery : null;

  const acceptQuotaRoomAccess = useCallback((checkpointOwner, version, projects) => {
    setRoomRecovery(current => {
      if (current?.checkpointOwner !== checkpointOwner) return current;
      const blocked = new Map(current.blocked);
      for (const { id, state } of projects) {
        const refusal = blocked.get(id);
        if (refusal?.quotaVersion && refusal.quotaVersion <= version && (state === 'kept' || state === 'temporary')) {
          blocked.delete(id);
        }
      }
      return blocked.size !== current.blocked.size ? { ...current, blocked } : current;
    });
  }, []);

  function markRoomReadOnly(project, checkpointOwner) {
    const catalog = remembered.current;
    if (project.sharedAccess === true || !isCheckpointOwner(checkpointOwner) || catalog?.checkpointOwner !== checkpointOwner) return false;
    const readVersion = project.role === 'owner' && catalog.projectQuotaAvailable === true ? ++nextRecoveryQuotaRead.current : null;
    setRoomRecovery(previous => {
      const current = previous?.checkpointOwner === checkpointOwner ? previous : null;
      const blocked = new Map(current?.blocked);
      blocked.set(project.id, { quotaVersion: readVersion });
      return { checkpointOwner, quotaVersion: readVersion ?? current?.quotaVersion ?? 0, blocked };
    });
    return true;
  }

  useEffect(() => {
    const owner = view.checkpointOwner;
    if (!owner || !resumeDraft) return;
    let current = true;
    async function findRoomDraft() {
      const binding = await resumeDraft.readAccountRoom();
      return await accountRoomMatchesSession(binding, owner) ? binding : null;
    }
    void findRoomDraft().catch(() => null).then(binding => {
      if (current) setResumeScope({ draft: resumeDraft, owner, binding });
    });
    return () => { current = false; };
  }, [resumeDraft, view.checkpointOwner]);

  async function run(action, task, onError) {
    if (active.current) return;
    inboxRefocus.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(action);
    setFailure(null);
    try { await task(controller.signal); }
    catch (error) { if (!controller.signal.aborted) onError(error); }
    finally {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  function loadProjects(previous) {
    return run(null, async (signal) => {
      const acceptance = manageRequest.current ? null : invitationToOpen.current;
      const recipientAcceptance = remembered.current?.recipientAcceptance;
      invitationToOpen.current = null;
      setStorage(null);
      setPilotCode(null);
      setReviewProject(null);
      setSharedProject(null);
      setCreating(false);
      setDeletionPrompt(null);
      setView({ status: 'loading' });
      const next = await accountProjects(signal, previous, () => setBusy('projects-retry'));
      if (signal.aborted) return;
      setRoomRecovery(current => current?.checkpointOwner === next.checkpointOwner ? current : null);
      if (next.status === 'signed-out') {
        onSignedOut();
      } else if (manageRequest.current && next.checkpointOwner !== manageRequest.current.checkpointOwner) {
        throw Object.assign(new Error('Account changed'), { code: 'review-session-changed' });
      } else if (next.checkpointOwner) {
        if (recipientAcceptance?.checkpointOwner === next.checkpointOwner) next.recipientAcceptance = recipientAcceptance;
        if (manageRequest.current) {
          // Reveal a row without accepting an invitation or entering a room.
          const { projectId } = manageRequest.current;
          const row = next.projects.find(project => project.id === projectId) ??
            await readAccountProjectRow(next.checkpointOwner, projectId, signal, () => setBusy('projects-retry'));
          if (signal.aborted) return;
          next.projects = pinAccountCatalogProject(next, row);
          next.manageProjectId = projectId;
        } else {
          const confirmed = next.recipientAcceptance ?? joinedProject;
          const targetId = !confirmed?.checkpointOwner || confirmed.checkpointOwner === next.checkpointOwner
            ? confirmed?.projectId : null;
          const listed = next.projects.find(({ id }) => id === targetId);
          const recheckCommenter = Boolean(acceptance && acceptance.checkpointOwner === next.checkpointOwner &&
            acceptance.projectId === targetId && (acceptance.role === 'commenter' || listed?.role === 'commenter'));
          if (targetId && (recheckCommenter || targetId !== next.projects[0]?.id)) {
            const target = recheckCommenter || (!listed && confirmed.fromInbox)
              ? await readAcceptedNamedProject(confirmed, signal).catch(error => {
                if (recheckCommenter && error.code === 'review-session-changed') throw error;
                return null;
              })
              : listed ?? await readSharedProject(targetId, signal, undefined, next.checkpointOwner).catch(() => null);
            if (target && validAccountProject(target) && target.id === targetId) {
              next.projects = pinAccountCatalogProject(next, target);
            } else if (recheckCommenter && !signal.aborted) {
              next.projects = next.projects.filter(({ id }) => id !== targetId);
              setFailure('not-authorized');
            }
          }
        }
        const slot = await openInvitationCreationDraft(next.checkpointOwner, signal);
        if (signal.aborted) return;
        function ownsProject(projectId) {
          const project = next.projects.find(({ id }) => id === projectId);
          return project ? project.role === 'owner' : next.hasMore;
        }
        const draft = shareDraft.current;
        if (draft && (draft.checkpointOwner !== next.checkpointOwner || !ownsProject(draft.projectId))) shareDraft.current = null;
        slot?.reconcile(ownsProject);
      }
      const deletionSlot = next.deletionEnabled ? await openCloudProjectDeletion(next.checkpointOwner) : null;
      if (signal.aborted) return;
      let pending = deletionSlot?.record ?? null;
      const pendingProject = pending && next.projects.find(({ id }) => id === pending.projectId);
      if (pendingProject && pendingProject.role !== 'owner') {
        deletionSlot.save(null);
        pending = null;
      }
      setDeletion(current => deletionSlot ? {
        checkpointOwner: next.checkpointOwner, slot: deletionSlot, pending,
        feedback: current?.checkpointOwner === next.checkpointOwner && current.feedback?.status === 'deleted' ? current.feedback
          : pending && { status: 'unconfirmed', ...pending },
      } : null);
      remembered.current = next;
      manageRequest.current = null;
      setView(next);
      if (acceptance && next.checkpointOwner === acceptance.checkpointOwner) {
        const project = next.projects.find(({ id }) => id === acceptance.projectId);
        if (project?.format === 'yjs-v1' && project.sharedAccess !== true) {
          await openAcceptedProject(project, acceptance, signal, next.recentOwner);
        }
      }
    }, error => {
      remembered.current = null;
      if (manageRequest.current && (error.code === 'review-session-changed' || [401, 403, 404].includes(error.status))) {
        setFailure(error.code === 'review-session-changed' || error.status === 401 ? 'review-session-changed' : 'not-authorized');
        manageRequest.current = null;
      }
      setView({ status: 'error' });
    });
  }

  function refresh() {
    return loadProjects();
  }

  async function loadMoreProjects(continueLoading) {
    let current = remembered.current;
    if (view !== current || !current?.nextCursor || document.hidden) return;
    let result;
    await run('projects-page', async signal => {
      do {
        setBusy('projects-page');
        const page = await readAccountProjectPage(current.checkpointOwner, current.nextCursor, signal, () => setBusy('projects-page-retry'));
        if (signal.aborted || remembered.current !== current || document.hidden) return;
        const received = new Map(page.projects.map(project => [project.id, project]));
        const projects = current.projects.map(project => {
          const fresh = received.get(project.id);
          received.delete(project.id);
          return fresh ?? project;
        });
        result = { firstProjectId: received.keys().next().value, hasMore: page.hasMore };
        const next = { ...current, ...page, projects: projects.concat([...received.values()]) };
        const pending = deletionScope?.pending;
        if (pending && page.projects.some(project => project.id === pending.projectId && project.role !== 'owner')) {
          deletionScope.slot.save(null);
          setDeletion({ ...deletionScope, pending: null, feedback: null });
        }
        remembered.current = next;
        setView(next);
        current = next;
      } while (current.nextCursor && continueLoading?.() && !signal.aborted && !document.hidden);
    }, error => {
      if ((error.status === 401 && error.code === 'sign-in-required') ||
          (error.status === 409 && error.code === 'review-session-changed')) {
        remembered.current = null;
        setStorage(null);
        setPilotCode(null);
        setDeletion(null);
        setDeletionPrompt(null);
        setRoomRecovery(null);
        setView({ status: 'error' });
        setFailure('review-session-changed');
        result = { hasMore: false };
      } else {
        result = undefined;
        setFailure('projects-page-unavailable');
      }
    });
    return result;
  }

  const refreshInboxOnFocus = useEffectEvent(async (accountChanged) => {
    const current = remembered.current;
    if (view !== current || !current?.checkpointOwner ||
        !['ready', 'unavailable'].includes(current.recipientInvitations?.status) ||
        active.current || inboxRefocus.current || reviewProject || sharedProject || creating || storage || deletionPrompt) return;

    const controller = new AbortController();
    const { signal } = controller;
    inboxRefocus.current = controller;
    const isCurrent = () => !signal.aborted && !document.hidden && document.hasFocus() && remembered.current === current;
    try {
      const next = await accountProjects(signal, current);
      if (!isCurrent()) return;
      if (next.status !== 'ready' || next.checkpointOwner !== current.checkpointOwner) {
        accountChanged();
        return;
      }
      const updated = { ...current, recentOwner: next.recentOwner, recipientInvitations: next.recipientInvitations };
      const control = document.activeElement;
      const section = control?.closest('.latex-recipient-inbox');
      if (section && control !== section) inboxFocusRecovery.current = { updated, section, control };
      remembered.current = updated;
      setView(updated);
    } catch (error) {
      if (isCurrent() && (error.code === 'review-session-changed' || [401, 403, 409].includes(error.status))) accountChanged();
    } finally {
      if (inboxRefocus.current === controller) inboxRefocus.current = null;
    }
  });

  useLayoutEffect(() => {
    const restore = inboxFocusRecovery.current;
    inboxFocusRecovery.current = null;
    if (restore?.updated === view && !restore.control.isConnected && restore.section.isConnected &&
        document.hasFocus() && document.activeElement === document.body) restore.section.focus({ preventScroll: true });
  }, [view]);

  useEffect(() => {
    let hidden = document.hidden;
    let blurredWhileVisible = false;
    if (!hidden) void refresh();
    function clearView() {
      inboxRefocus.current?.abort();
      active.current?.abort();
      active.current = null;
      setView({ status: 'loading' });
      setStorage(null);
      setPilotCode(null);
      setReviewProject(null);
      setSharedProject(null);
      setCreating(false);
      setDeletion(null);
      setDeletionPrompt(null);
      setFailure(null);
      setBusy(null);
    }
    function accountChanged() {
      remembered.current = null;
      invitationToOpen.current = null;
      setRoomRecovery(null);
      clearView();
      if (!document.hidden) void loadProjects();
    }
    function visibilityChanged() {
      if (document.hidden === hidden) return;
      hidden = document.hidden;
      blurredWhileVisible = false;
      if (hidden) {
        if (remembered.current?.status === 'ready') {
          const { recipientInvitations, ...previous } = remembered.current;
          remembered.current = previous;
        }
        clearView();
      } else void loadProjects(remembered.current);
    }
    function leftWindow() {
      blurredWhileVisible = !document.hidden;
    }
    function returnedToWindow() {
      if (!blurredWhileVisible) return;
      blurredWhileVisible = false;
      if (!document.hidden && document.hasFocus()) void refreshInboxOnFocus(accountChanged);
    }
    const stopWatching = watchWorkspaceAccountChanges(accountChanged);
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('blur', leftWindow);
    window.addEventListener('focus', returnedToWindow);
    return () => {
      stopWatching();
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener('blur', leftWindow);
      window.removeEventListener('focus', returnedToWindow);
      inboxRefocus.current?.abort();
      active.current?.abort();
      active.current = null;
    };
  }, []);

  useEffect(() => {
    if (!pilotCode?.value) return;
    let timer;
    function checkExpiry() {
      const remaining = pilotCode.expiresAt - Date.now();
      if (remaining > 0) {
        timer = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
        return;
      }
      setPilotCode((current) => current === pilotCode ? 'expired' : current);
    }
    checkExpiry();
    return () => clearTimeout(timer);
  }, [pilotCode]);

  function togglePilotCode() {
    if (!pilotWorkbench || view.status !== 'ready' || document.hidden || active.current) return;
    if (pilotCode?.value) {
      setPilotCode(null);
      return;
    }
    return run('pilot-code', async (signal) => {
      setPilotCode(null);
      const next = await readPilotAccountCode(signal);
      if (signal.aborted || document.hidden) return;
      if (!next) {
        remembered.current = null;
        onSignedOut();
        setStorage(null);
        setView(({ signInOptions }) => ({ status: 'signed-out', signInOptions }));
        return;
      }
      setPilotCode(next.expiresAt > Date.now() ? next : 'expired');
    }, () => setFailure('pilot-code-unavailable'));
  }

  async function openProjectCopy(project, checkpointOwner, signal, verifyCopyAccess) {
    requireSavedDraft();
    const data = await localCopy(project, signal, checkpointOwner);
    if (signal.aborted) return false;
    return openCopy(data, project.revision, (error) => {
      const code = error.code === 'local-draft-locked' ? 'local-draft-unsaved' : error.code;
      setFailure(['local-draft-unsaved', 'not-authorized'].includes(code) ? code : 'snapshot-invalid');
    }, signal, viewerCopyReviewOrigin(project, checkpointOwner), verifyCopyAccess);
  }

  async function openAcceptedProject(project, acceptance, signal, recentOwner = view.recentOwner) {
    const savedReview = project.role === 'commenter' || acceptance.role === 'commenter';
    const canJoin = !savedReview && canEditAccountRoom(project.role);
    if (savedReview && !canReviewNamedCommenterProject(project)) return;
    if (!savedReview && !canJoin && project.role !== 'viewer') return;
    const verifyAccess = () => verifyInvitedProjectAccess(project.id, acceptance.checkpointOwner, signal,
      acceptance.fromInbox ? 'review-session-changed' : undefined);
    setBusy(canJoin ? 'join' : 'open');
    try {
      if (savedReview) {
        await verifyAccess();
        signal.throwIfAborted();
        setReviewProject(project);
        onInvitationOpened(acceptance, project);
        return;
      }
      requireSavedDraft();
      await verifyAccess();
      signal.throwIfAborted();
      const opened = canJoin ? await joinRoom(project, (draft) => beginJoin(draft, acceptance.checkpointOwner), signal, {
        admissionCheckpointOwner: acceptance.checkpointOwner,
      }) : await openProjectCopy(project, acceptance.checkpointOwner, signal, verifyAccess);
      if (opened) {
        void rememberProjectOpened(recentOwner, project.id);
        onInvitationOpened(acceptance, project);
      }
      else if (canJoin && !signal.aborted) setFailure('room-unavailable');
    } catch (error) {
      if (error.code === 'review-session-changed' && !signal.aborted) throw error;
      if (!signal.aborted && error.code === 'project-recovery-read-only' && markRoomReadOnly(project, acceptance.checkpointOwner)) return;
      if (!signal.aborted) setFailure(error.code === 'local-draft-locked' ? 'local-draft-unsaved'
        : error.code ?? (canJoin ? 'room-unavailable' : 'unavailable'));
    }
  }

  function leftProject(project) {
    const current = remembered.current;
    if (current?.checkpointOwner !== view.checkpointOwner || !current.projects.includes(project)) return;
    inboxRefocus.current?.abort();
    const next = { ...current, projects: current.projects.filter(row => row !== project), leftProjectTitle: project.title || project.id };
    if (next.recipientAcceptance?.projectId === project.id) delete next.recipientAcceptance;
    remembered.current = next;
    setView(next);
  }

  function answerInboxInvitation(invitationIds, decline = false) {
    const [invitationId] = invitationIds;
    const { checkpointOwner, recipientInvitations } = view;
    if (document.hidden || view.status !== 'ready' || !checkpointOwner ||
        recipientInvitations?.status !== 'ready' || !invitationIds.length ||
        !invitationIds.every(itemId => recipientInvitations.items.some(({ id }) => id === itemId))) return;

    function updateCatalog(update) {
      const current = remembered.current;
      if (current?.checkpointOwner !== checkpointOwner) return;
      remembered.current = update(current);
      setView(remembered.current);
    }

    function removeRow(acceptance) {
      updateCatalog(current => ({ ...current, ...(acceptance && { recipientAcceptance: acceptance }),
        recipientInvitations: { ...current.recipientInvitations,
          items: current.recipientInvitations.items.filter(({ id }) => !invitationIds.includes(id)) },
      }));
    }

    let accepted = false;
    return run(decline ? 'decline-invitation' : 'accept-invitation', async (signal) => {
      setPilotCode(null);
      if (decline) {
        await declineRecipientInvitations(invitationIds, checkpointOwner, signal);
        signal.throwIfAborted();
        removeRow();
        return;
      }
      const receipt = await acceptRecipientInvitation(invitationId, checkpointOwner, signal);
      signal.throwIfAborted();
      accepted = true;
      const acceptance = { ...receipt, checkpointOwner, fromInbox: true };
      removeRow(acceptance);
      const project = await readAcceptedNamedProject(acceptance, signal);
      updateCatalog(current => ({ ...current,
        projects: pinAccountCatalogProject(current, project), leftProjectTitle: undefined,
      }));
      if (project.format === 'yjs-v1') await openAcceptedProject(project, acceptance, signal);
    }, (error) => {
      if (error.status === 401 || error.code === 'review-session-changed') {
        remembered.current = null;
        setView({ status: 'error' });
        setFailure('review-session-changed');
      } else if (decline) {
        // Batch declines are atomic. Never discard the remaining rows on a stale invitation.
        setFailure(error.status === 410 ? 'invite-unavailable' : 'unavailable');
      } else if (!accepted && error.status === 410) {
        removeRow();
        setFailure('invite-unavailable');
      } else if (!accepted && error.code === 'working-draft-busy') {
        setFailure('invite-draft-pending');
      } else setFailure(accepted ? error.code ?? 'unavailable' : 'invite-accept-unconfirmed');
    });
  }

  function openProject(project) {
    if (project.role === 'commenter') return;
    return run('open', async (signal) => {
      setPilotCode(null);
      if (await openProjectCopy(project, view.checkpointOwner, signal)) void rememberProjectOpened(view.recentOwner, project.id);
    }, (error) => setFailure(error.code ?? 'unavailable'));
  }

  const [recentRevision, setRecentRevision] = useState(0);
  async function reviewOpened() {
    if (await rememberProjectOpened(view.recentOwner, reviewProject.id)) setRecentRevision(current => current + 1);
  }

  function viewReview(project) {
    if (active.current || document.hidden || !view.checkpointOwner ||
        (project.role !== 'viewer' && !canReviewNamedCommenterProject(project))) return;
    setPilotCode(null);
    setReviewProject(project);
  }

  function shareProject(project) {
    if (active.current || document.hidden || project.sharedAccess === true || !['owner', 'editor', 'viewer'].includes(project.role) || !view.checkpointOwner || recoveryScope?.blocked.has(project.id)) return;
    setPilotCode(null);
    setSharedProject(project);
  }

  function newCloudProject() {
    if (active.current || document.hidden || !view.creationEnabled || !view.checkpointOwner) return;
    setPilotCode(null);
    setCreatedProject(null);
    setCreating(true);
  }

  function finishCreation(receipt) {
    setCreatedProject({ receipt, checkpointOwner: view.checkpointOwner });
    void refresh();
  }

  function updateStorage(project, change) {
    const action = typeof change === 'string' ? 'release-version' : change ? 'update-retention' : 'storage';
    return run(action, async (signal) => {
      const next = await accountStorage(project.id, signal, change, view.checkpointOwner);
      if (!signal.aborted) {
        setStorage({ ...next, projectId: project.id, released: change !== undefined && !next.retentionConflict });
        if (change !== undefined && !next.retentionConflict) cloudStorageChanges.dispatchEvent(new Event('change'));
      }
    }, (error) => {
      setStorage(null);
      setFailure(error.code ?? 'storage-unavailable');
    });
  }

  function toggleStorage(project) {
    if (project.role !== 'owner') return;
    if (storage?.projectId === project.id) setStorage(null);
    else return updateStorage(project);
  }

  function releaseVersion(project, snapshotId) {
    if (project.role === 'owner' && storage?.projectId === project.id && storage.olderVersion?.snapshotId === snapshotId) {
      return updateStorage(project, snapshotId);
    }
  }

  function changeRetention(project, change) {
    if (project.role === 'owner' && project.sharedAccess !== true && storage?.projectId === project.id && canChangeStorageRetention(storage, change)) {
      return updateStorage(project, change);
    }
  }

  function ownedDeletionProject(target) {
    return view.projects?.some(project => project.id === target.projectId && project.revision === target.revision &&
      project.role === 'owner' && project.sharedAccess !== true);
  }

  function confirmProjectDeletion(project) {
    const target = { projectId: project.id, revision: project.revision, title: project.title };
    if (!deletionScope || deletionScope.pending || active.current || document.hidden || !ownedDeletionProject(target)) return;
    setDeletionPrompt(target);
  }

  async function submitProjectDeletion(target, deletionToken) {
    if (!target || !deletionScope || active.current || document.hidden) return;
    const { checkpointOwner, slot, pending } = deletionScope;
    if (pending ? target !== pending : target !== deletionPrompt || !deletionToken || !ownedDeletionProject(target)) return;
    const operation = pending ?? { ...target, id: newId(), deletionToken };
    const feedback = status => setDeletion(current => current?.slot === slot ? {
      ...current, pending: status === 'unconfirmed' ? operation : null, feedback: { status, ...operation },
    } : current);
    let refreshCatalog = false;
    await run('delete-project', async (signal) => {
      setDeletionPrompt(null);
      setPilotCode(null);
      slot.save(operation);
      setDeletion(current => current?.slot === slot ? { ...current, pending: operation, feedback: null } : current);
      const result = await deleteCloudProject(operation, checkpointOwner, signal);
      if (signal.aborted) return;
      if (result !== 'unconfirmed' && result !== 'session-changed') slot.save(null);
      if (result === 'deleted') {
        setStorage(null);
        cloudStorageChanges.dispatchEvent(new Event('change'));
        refreshCatalog = true;
      } else if (result === 'session-changed') {
        remembered.current = null;
        setDeletion(null);
        refreshCatalog = true;
        return;
      }
      feedback(result);
      if (result === 'revision-changed') setFailure('delete-revision-changed');
      if (result === 'draft-changed') setFailure('delete-draft-changed');
      if (result === 'unavailable') setFailure('delete-unavailable');
    }, () => feedback('unconfirmed'));
    if (refreshCatalog && !document.hidden) await refresh();
  }

  function reviewDeletionDraft() {
    const project = view.projects.find(item => item.id === deletionPrompt.projectId);
    setDeletionPrompt(null);
    // Open the actual room. Never resume a detached copy as a side effect of reviewing a deletion.
    if (project && ownedDeletionProject(deletionPrompt)) void joinProject(project, false);
  }

  function joinProject(project, resume) {
    if (checkingResume || !canEditAccountRoom(project.role) || project.format !== 'yjs-v1' || recoveryScope?.blocked.has(project.id)) return;
    if (resume && checkedResume?.binding?.projectId !== project.id) return;
    const checkpointOwner = resume ? checkedResume.owner : view.checkpointOwner;
    return run('join', async (signal) => {
      setPilotCode(null);
      const opened = await joinRoom(project, beginJoin, signal, resume ? {
        draft: resumeDraft, expectedCheckpointOwner: checkedResume.owner, expectedHistoryId: checkedResume.binding.historyId,
        minimumRevision: project.revision,
      } : { admissionCheckpointOwner: view.checkpointOwner });
      if (opened) void rememberProjectOpened(view.recentOwner, project.id);
    }, (error) => {
      if (resume && error.code === 'room-source-conflict') { dismiss(error.code); return; }
      if (error.code === 'history-changed') {
        setResumeScope(current => current === checkedResume ? { ...current, binding: null } : current);
        setFailure('history-changed');
      } else if (error.code === 'project-recovery-read-only') {
        if (!markRoomReadOnly(project, checkpointOwner)) setFailure(error.code);
      } else if (['local-draft-unsaved', 'room-full', 'room-busy'].includes(error.code)) setFailure(error.code);
      else if (resume) setFailure('room-resume-unavailable');
      else setFailure(error.code === 'snapshot-invalid' ? error.code : 'room-unavailable');
    });
  }

  function checkRoomRecovery(project) {
    const refusal = recoveryScope?.blocked.get(project.id);
    const checkpointOwner = recoveryScope?.checkpointOwner;
    if (!refusal || project.sharedAccess === true || !canEditAccountRoom(project.role) ||
        (project.role === 'owner' && view.projectQuotaAvailable === true)) return;
    return run('check-room', async signal => {
      const writable = await readAccountRoomAccess(project.id, checkpointOwner, signal);
      signal.throwIfAborted();
      if (remembered.current?.checkpointOwner !== checkpointOwner) return;
      if (writable === null) return setFailure('unavailable');
      if (writable !== true) return;
      setRoomRecovery(current => {
        if (current?.checkpointOwner !== checkpointOwner || current.blocked.get(project.id) !== refusal) return current;
        const blocked = new Map(current.blocked);
        blocked.delete(project.id);
        return { ...current, blocked };
      });
    }, () => setFailure('unavailable'));
  }

  function dismiss(reason) {
    inboxRefocus.current?.abort();
    active.current?.abort();
    setPilotCode(null);
    close(reason);
  }

  return <>
    <AccountProjectDialog {...view} recentRevision={recentRevision} busy={busy} issue={failure} storage={storage}
      onLeft={leftProject} joinedProject={(!recentAcceptance?.checkpointOwner || recentAcceptance.checkpointOwner === view.checkpointOwner) &&
        view.projects?.some(row => row.id === recentAcceptance?.projectId) ? recentAcceptance : null}
      createdProject={createdProject?.checkpointOwner === view.checkpointOwner ? createdProject?.receipt : undefined}
      loginHref={accountGoogleHref(webLocale(locale))}
      draft={draft} persistent={persistent}
      close={dismiss} refresh={refresh} loadMore={view.nextCursor ? loadMoreProjects : undefined}
      openProject={openProject} joinProject={joinProject} checkingResume={checkingResume}
      roomRecovery={recoveryScope} checkRoomRecovery={checkRoomRecovery} acceptQuotaRoomAccess={acceptQuotaRoomAccess}
      answerInboxInvitation={answerInboxInvitation}
      resumeProjectId={checkedResume?.binding?.projectId}
      viewReview={view.checkpointOwner ? viewReview : undefined} shareProject={view.checkpointOwner ? shareProject : undefined}
      newProject={view.checkpointOwner && view.creationEnabled ? newCloudProject : undefined}
      toggleStorage={toggleStorage} releaseVersion={releaseVersion} changeRetention={changeRetention}
      confirmProjectDeletion={deletionScope && !deletionScope.pending ? confirmProjectDeletion : undefined}
      pendingDeletion={deletionScope?.pending} deletionFeedback={deletionScope?.feedback}
      deletionConfirmed={deletion?.feedback?.status === 'deleted'}
      retryDeletion={() => submitProjectDeletion(deletionScope?.pending)}
      pilotCode={pilotWorkbench ? pilotCode : null} togglePilotCode={pilotWorkbench ? togglePilotCode : undefined} />
    {reviewProject && view.status === 'ready' && <AccountReviewDialog active viewer project={reviewProject}
      checkpointOwner={view.checkpointOwner} onSavedReviewOpened={reviewOpened}
      dismiss={() => setReviewProject(null)} />}
    {sharedProject && view.status === 'ready' && <ShareProjectDialog key={sharedProject.id + ':' + view.checkpointOwner} project={sharedProject}
      checkpointOwner={view.checkpointOwner} draftSlot={shareDraft} dismiss={() => setSharedProject(null)} />}
    {creating && view.status === 'ready' && <AccountProjectCreation key={view.checkpointOwner} checkpointOwner={view.checkpointOwner}
      onCreated={finishCreation} dismiss={() => setCreating(false)} />}
    {deletionScope && deletionPrompt && <CloudProjectDeleteConfirmation target={deletionPrompt}
      checkpointOwner={deletionScope.checkpointOwner} refresh={refresh}
      review={!checkingResume && !recoveryScope?.blocked.has(deletionPrompt.projectId) ? reviewDeletionDraft : null}
      confirm={token => void submitProjectDeletion(deletionPrompt, token)} dismiss={() => setDeletionPrompt(null)} />}
  </>;
}
