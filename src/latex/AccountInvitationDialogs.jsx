import { isCompositionKey } from '../shared/keyboard.js';
import { projectAccessCopy } from '../app/projectAccessCopy.js';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Ban, Cloud, Ellipsis, Link2, LogIn, Mail, Plug, RefreshCw, UserPlus, Users } from 'lucide-react';
import * as Y from 'yjs';
import { AccountSignInOptions, WorkspaceAccount } from '../app/WorkspaceAccount.jsx';
import AccountHumanCheck, { useEmailChallenge } from '../app/AccountHumanCheck.jsx';
import { webLocale } from '../app/web-locales.js';
import { watchWorkspaceAccountChanges, workspaceAccountRequest } from '../app/workspaceAccount.js';
import { useActionTooltip } from '../shared/ActionTooltip.jsx';
import { accountReadRetryMessage } from '../shared/account-retry.js';
import { copyText } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, useFocusRequest } from '../shared/ui.jsx';
import { acceptProjectInvitation, canIssueNamedInvitationRole, createProjectInvitation, emailProjectInvitation, matchesProjectInvitationFragment,
  openInvitationCreationDraft, previewProjectInvitation, projectInvitationLink, readInvitationSession, readProjectInvitations, retainProjectInvitation, revokeProjectInvitation,
  startInvitationSignIn } from './accountInvitations.js';
import { isCheckpointOwner } from './accountCheckpoint.js';
import { watchLocalDraftAccount } from './accountLocalDrafts.js';
import { createPrivateCloudProject, preparePrivateCloudProject } from './accountPrivateProjectCreation.js';
import { cloudProjectCreationError, createCloudProject, openPrivateCloudCopyStorage } from './accountProjectCreation.js';
import { missingSharedEditsMessage, roomAccessPendingSave } from './accountRoomCopy.js';
import { maxRoomUpdateBytes, roomFileSizeIssue } from './accountRoomLimits.js';
import { CloudSaveActions } from './AccountRoomStatus.jsx';
import { createProjectShare, projectRoleName, projectShareLink, readProjectSharing, removeProjectMember, revokeProjectShare, updateProjectMemberRole } from './accountProjectSharing.js';
import { accountQuotaMessage } from './accountStorageQuota.js';
import { mailLimitMessage, mailRetryTimeThreshold } from '../app/mail-limit-copy.js';
import { fileSize, newId, projectMaps, putProject, snapshot } from './project.js';
import { sha256 } from './reviewExchange.js';
import { captureWorksheetBindings, writeWorksheetBindings } from './worksheetBindings.js';
import { ProjectAppAccess, useProjectAppCopy } from './ProjectAppAccess.jsx';
import './account-invitations.css';

const emptyInvitations = [];
const pendingInvitationRefreshMs = 15_000;
const emptyInvitationDraft = { email: '', role: 'viewer', pending: null };
const recipientLimits = new Set(['mail-cooldown', 'mail-email-hour']);
const sharedLimits = new Set(['mail-ip-hour', 'mail-inviter-day', 'mail-day', 'mail-month']);
const isMailLimit = error => error.status === 429 && (recipientLimits.has(error.code) || sharedLimits.has(error.code));
const recipientKey = email => email.trim().toLowerCase();

// Keep the full sharing dialog stable while the visible countdown ticks.
function InvitationMailWait({ wait }) {
  const { locale } = useLanguage();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.ceil((wait.retryAt - now) / 1000);
  const id = webLocale(locale).id;
  const showTime = seconds >= mailRetryTimeThreshold;
  return seconds > 0 && <p className="latex-invitation-wait error-text">
    <span role="alert">{mailLimitMessage(id, wait.code, showTime ? seconds : undefined, wait.retryAt)}</span>
    {!showTime && <> <span role="timer" aria-live="off">{mailLimitMessage(id, 'mail-countdown', seconds)}</span></>}
  </p>;
}

function observeInvitationTime(clock) {
  clock.current = Math.max(clock.current, Date.now());
  return clock.current;
}

function invitationAccessLost(error) {
  return error.code !== 'account-challenge-required' &&
    ([401, 403, 404].includes(error.status) || error.code === 'review-session-changed');
}

function invitationMessage(error, t, locale) {
  switch (error.code) {
    case 'working-draft-busy': return roomAccessPendingSave(locale);
    case 'invite-email-mismatch':
      return t('请用收到这条邀请的邮箱登录。', 'Sign in with the email address that received this invitation.');
    case 'invite-email-unverified':
      return t('请先验证受邀邮箱，再接受邀请。', 'Verify the invited email address before accepting.');
    case 'invite-unavailable':
      return t('此邀请已过期、已撤销或已使用。请向项目所有者索取新邀请。', 'This invitation has expired, was revoked, or was used. Ask the project owner for a new link.');
    case 'invite-already-pending':
      return t('这个邮箱已有一条待用邀请。你可以复制或撤销该链接。', 'This email already has a pending invitation. Copy or revoke the existing link.');
    case 'invite-input':
      return t('请核对邮箱地址和项目角色。', 'Check the email address and project role.');
    case 'invite-owner-capacity': return projectAccessCopy(locale).account;
    case 'invite-service-capacity': return projectAccessCopy(locale).service;
    case 'invite-capacity':
      return t('项目邀请已达到限额。', 'The project has reached its invitation limit.');
    case 'login-start-limit':
      return t('登录请求较多。请稍后重试。', 'Sign-in is busy. Try again shortly.');
    case 'invite-sign-in-unavailable':
      return t('暂时无法使用此邀请登录。请稍后重试。', 'Sign-in for this invitation is temporarily unavailable. Try again later.');
    case 'review-session-changed':
      return t('账户会话已变化。请重新打开在线项目。', 'The account session changed. Open online projects again.');
    case 'account-challenge-required':
      return t('请完成人机验证后再试。', 'Complete the human verification and try again.');
    case 'account-challenge-unavailable':
      return t('人机验证暂时无法完成。', 'The human verification could not be completed.');
    case 'invite-email-unavailable':
    case 'invite-email-unconfirmed':
    case 'invite-email-busy':
      return t('邮件暂时无法发送。你仍可以复制邀请链接。', 'Email is temporarily unavailable. You can still copy the invitation link.');
    case 'invite-email-in-progress':
      return t('正在发送这封邮件，请稍后核对。', 'This email is being sent. Check it again shortly.');
    case 'invite-email-retry-expired':
      return t('邮件回执无法确认。请直接复制邀请链接。', 'The email receipt could not be confirmed. Copy the invitation link to share it.');
    default:
      return [401, 403, 404].includes(error.status)
        ? t('当前账号无法访问此项目的邀请。', 'This account cannot access invitations for this project.')
        : t('未能确认邀请操作。请重试。', 'Could not confirm the invitation operation. Try again.');
  }
}

function InvitationRow({ row, busy, emailEnabled, emailReady, mailWait, dates, copy, revoke, email, revocation, selectRevocation, cancelRevocation }) {
  const { t } = useLanguage();
  const actionTooltip = useActionTooltip();
  const expiry = dates.format(row.expiresAt);
  const refreshing = busy === 'refresh';
  const mutationBusy = Boolean(busy) && !refreshing;
  const confirming = revocation?.id === row.id;
  const acknowledged = confirming && revocation.acknowledged;
  const actions = useRef(null);
  const [cancel, focusCancel] = useFocusRequest();
  const revokeLabel = t('撤销邀请', 'Revoke invitation');
  const actionsLabel = t('邀请操作', 'Invitation actions');
  return <li className="latex-invitation-row" data-invitation-id={row.id} data-invitation-expiry={row.expiresAt}>
    <div className="latex-invitation-recipient">
      <strong><bdi>{row.email}</bdi></strong>
      <span>{projectRoleName(row.role, t)} · <time dateTime={new Date(row.expiresAt).toISOString()}>
        {t('{time} 到期', 'Expires {time}', { time: expiry })}</time></span>
      {row.emailSentAt && <span>{t('邮件已提交发送', 'Email submitted')}</span>}
    </div>
    <div className="latex-invitation-actions">
      <Button icon={Link2} aria-label={t('复制邀请链接', 'Copy invitation link')}
        disabled={acknowledged || mutationBusy && busy !== 'email'} aria-disabled={refreshing || undefined} onClick={copy}>
        {t('复制链接', 'Copy link')}
      </Button>
      {emailEnabled && !row.emailSentAt && <Button icon={Mail} disabled={mutationBusy || acknowledged || !emailReady || Boolean(mailWait)}
        aria-disabled={refreshing || undefined} onClick={email}>
        {t('发送邮件', 'Send email')}
      </Button>}
      <details className="latex-invitation-menu">
        <summary ref={actions} className="button" aria-label={actionsLabel} {...actionTooltip(actionsLabel)}>
          <Ellipsis size={17} aria-hidden="true" />
        </summary>
        <div><Button icon={Ban} disabled={mutationBusy || Boolean(revocation)} aria-disabled={refreshing || undefined} onClick={(event) => {
          if (!selectRevocation(row, actions.current)) return;
          event.currentTarget.closest('details').open = false;
          focusCancel();
        }}>{revokeLabel}</Button></div>
      </details>
    </div>
    {emailEnabled && !row.emailSentAt && mailWait && <InvitationMailWait wait={mailWait} />}
    {confirming && <div className="latex-invitation-confirmation workspace-account-form" role="group" aria-label={revokeLabel}>
      <strong>{revokeLabel}</strong>
      <span><bdi>{row.email}</bdi> · {projectRoleName(row.role, t)}</span>
      <div className="workspace-account-actions">
        {!acknowledged && <Button ref={cancel} aria-disabled={busy === 'revoke'} onClick={cancelRevocation}>{t('取消', 'Cancel')}</Button>}
        <Button variant={acknowledged ? '' : 'danger'} aria-disabled={Boolean(busy)} onClick={revoke}>
          {acknowledged ? t('刷新邀请', 'Refresh invitations') : t('确认撤销', 'Confirm revocation')}
        </Button>
      </div>
    </div>}
  </li>;
}

export function ShareProjectDialog(props) {
  const { project, checkpointOwner, dismiss } = props;
  const { t } = useLanguage();
  const copy = useProjectAppCopy();
  if (['editor', 'viewer'].includes(project.role)) {
    return <Dialog title={copy.heading} dismiss={dismiss} className="latex-project-invitations">
      <p className="latex-invitation-project"><bdi>{project.title || project.id}</bdi></p>
      {checkpointOwner ? <ProjectAppAccess projectId={project.id} checkpointOwner={checkpointOwner} subscribe={props.subscribeApps} /> :
        <p role="status">{t('重新连接协作后即可管理邀请。', 'Reconnect to manage project invitations.')}</p>}
    </Dialog>;
  }
  return <OwnerShareDialog {...props} />;
}

function OwnerShareDialog({ project, initialApps = false, checkpointOwner, draftSlot, dismiss, viewerSave, subscribeAccessChange, subscribeApps }) {
  const [showApps, setShowApps] = useState(initialApps);
  const appCopy = useProjectAppCopy();
  const { t, locale } = useLanguage();
  const [view, setView] = useState(null);
  const [access, setAccess] = useState(null);
  const [accessReadFailed, setAccessReadFailed] = useState(false);
  const [recentlyJoined, setRecentlyJoined] = useState([]);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState('load');
  const [retrying, setRetrying] = useState(false);
  const [draft, setDraft] = useState(() => {
    const saved = draftSlot.current;
    return saved?.projectId === project.id && saved.checkpointOwner === checkpointOwner ? saved.draft : emptyInvitationDraft;
  });
  const { email, role, pending } = draft;
  const [mailWaits, setMailWaits] = useState(() => new Map());
  const [note, setNote] = useState('');
  const [uncopied, setUncopied] = useState(null);
  const [revocation, setRevocation] = useState(null);
  const [checkedAt, setCheckedAt] = useState(Date.now);
  const expiryClock = useRef(checkedAt);
  const [emailField, focusEmail] = useFocusRequest();
  const [copyField, focusCopy] = useFocusRequest();
  const [pendingList, focusPendingList] = useFocusRequest();
  const active = useRef(null);
  const firstAccessRead = useRef(null);
  const accessOperation = useRef(false);
  const revocationLauncher = useRef(null);
  const storage = useRef(null);
  const alive = useRef(true);
  const copyGeneration = useRef(0);
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const pendingInvitations = view?.invitations ?? emptyInvitations;
  const commenterInvitationsEnabled = view?.commenterInvitationsEnabled === true;
  const roleAvailable = canIssueNamedInvitationRole(role, commenterInvitationsEnabled);
  const canEmailNewInvitation = view?.emailDeliveryEnabled && !pending;
  const invitationSiteKey = view?.turnstileSiteKey;
  const emailChallenge = useEmailChallenge(invitationSiteKey, setFailure);
  const sharedWait = mailWaits.get(null);
  const formWait = sharedWait ?? mailWaits.get(recipientKey(email));
  const emailReady = emailChallenge.ready && !sharedWait;
  const refreshing = busy === 'refresh';
  const mutationBusy = Boolean(busy) && !refreshing;

  // Only the IP and service-wide quotas apply to every recipient. Link
  // creation, copying and revocation do not send mail and stay available.
  function rememberMailWait(email, code, retryAt) {
    if (!retryAt) return;
    const key = sharedLimits.has(code) ? null : recipientKey(email);
    setMailWaits(previous => new Map(previous).set(key, { code, retryAt }));
  }

  useEffect(() => {
    if (!mailWaits.size) return;
    const next = Math.min(...Array.from(mailWaits.values(), wait => wait.retryAt));
    const expire = () => {
      const now = Date.now();
      setMailWaits(previous => new Map([...previous].filter(([, wait]) => wait.retryAt > now)));
    };
    const timer = setTimeout(expire, Math.min(next - Date.now(), 2_147_483_647));
    document.addEventListener('visibilitychange', expire);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', expire);
    };
  }, [mailWaits]);

  function rememberDraft(next) {
    draftSlot.current = { projectId: project.id, checkpointOwner, draft: next };
    setDraft(next);
  }

  function clearDraft(next = emptyInvitationDraft) {
    const saved = draftSlot.current;
    if (saved?.projectId === project.id && saved.checkpointOwner === checkpointOwner) draftSlot.current = null;
    storage.current?.clear(project.id);
    setDraft(next);
  }

  async function run(kind, perform) {
    if (!checkpointOwner || active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const request = { kind, controller };
    active.current = request;
    if (kind !== 'email') copyGeneration.current += 1;
    setBusy(kind);
    setFailure(null);
    if (kind !== 'refresh') setNote('');
    if (kind !== 'refresh' && kind !== 'revoke') setUncopied(null);
    try {
      await perform({
        checkpointOwner, signal, ...(['load', 'refresh'].includes(kind) && { onRetry: () => setRetrying(true) }),
      });
    }
    catch (error) {
      if (!signal.aborted) {
        setFailure(error);
        if (kind === 'refresh') setAccessReadFailed(true);
        if (invitationAccessLost(error)) {
          clearDraft();
          copyGeneration.current += 1;
          setUncopied(null);
          setRevocation(null);
          setRecentlyJoined([]);
          setAccess(null);
          setView(null);
        }
      }
    } finally {
      if (active.current === request) active.current = null;
      if (!signal.aborted) {
        setBusy(null);
        setRetrying(false);
      }
      if (kind === 'refresh' || kind === 'revoke') controller.abort();
    }
  }

  function receiveInvitations(next) {
    const now = observeInvitationTime(expiryClock);
    const activeInvitations = next.invitations.filter(({ expiresAt }) => expiresAt > now);
    const remains = (id) => activeInvitations.some(row => row.id === id);
    const focusedRow = document.activeElement?.closest('[data-invitation-id]');
    if (focusedRow && pendingList.current?.closest('dialog')?.contains(focusedRow) &&
        !remains(focusedRow.dataset.invitationId)) focusPendingList();
    setCheckedAt(now);
    setUncopied((current) => current && remains(current.invitationId) ? current : null);
    setRevocation((current) => current && remains(current.id) ? current : null);
    setView(next);
    return activeInvitations;
  }

  async function loadInvitations(options) {
    try {
      const next = await readProjectInvitations(project.id, options);
      if (!options.signal.aborted) receiveInvitations(next);
      return next;
    } catch (error) {
      if (!options.signal.aborted) {
        setRevocation(null);
        setAccess(null);
        setView(null);
      }
      throw error;
    }
  }

  function refresh() {
    return run('load', async (options) => {
      const slot = await openInvitationCreationDraft(checkpointOwner, options.signal);
      if (options.signal.aborted) return;
      storage.current = slot;
      await loadInvitations(options);
      if (options.signal.aborted || !slot) return;
      slot.reconcile();
      const saved = draftSlot.current;
      if (saved?.projectId === project.id && saved.checkpointOwner === checkpointOwner && saved.draft.pending) return;
      const pending = slot.restore(project.id);
      if (pending) rememberDraft({ ...pending.body, pending });
    });
  }

  async function readSharing(options) {
    firstAccessRead.current?.abort();
    const { onRetry } = options;
    const signal = onRetry ? options.signal : AbortSignal.any([options.signal, AbortSignal.timeout(12_000)]);
    const [next, currentAccess] = await Promise.all([
      readProjectInvitations(project.id, { ...options, signal }),
      verifiedProjectSharing(project.id, options.checkpointOwner, signal, onRetry),
    ]);
    signal.throwIfAborted();
    if (access) {
      const previousMemberIds = new Set(access.members.map(member => member.id));
      const pendingEmails = new Set(pendingInvitations.map(invitation => invitation.email));
      const added = currentAccess.members.filter(member =>
        !previousMemberIds.has(member.id) && member.email && pendingEmails.has(member.email));
      if (added.length > 0) setRecentlyJoined(added.map(member => member.id));
    }
    setAccessReadFailed(false);
    setAccess(currentAccess);
    return receiveInvitations(next);
  }

  function refreshSharing() {
    return run('refresh', readSharing);
  }

  useEffect(() => {
    alive.current = true;
    const saved = draftSlot.current;
    if (checkpointOwner && saved && saved.checkpointOwner !== checkpointOwner) {
      draftSlot.current = null;
    }
    void refresh();
    return () => {
      alive.current = false;
      copyGeneration.current += 1;
      active.current?.controller.abort();
      active.current = null;
    };
  }, [project.id, checkpointOwner, draftSlot]);

  useEffect(() => {
    if (!pendingInvitations.length) return;
    let timer;
    function checkExpiry() {
      clearTimeout(timer);
      const now = observeInvitationTime(expiryClock);
      const focused = document.activeElement?.closest('[data-invitation-expiry]');
      if (focused && pendingList.current?.closest('dialog')?.contains(focused) &&
          Number(focused.dataset.invitationExpiry) <= now) focusPendingList();
      setCheckedAt(now);
      setUncopied((current) => current && current.expiresAt <= now ? null : current);
      setRevocation((current) => current && pendingInvitations.some(({ id, expiresAt }) => id === current.id && expiresAt > now) ? current : null);
      const next = pendingInvitations.reduce((earliest, { expiresAt }) =>
        expiresAt > now ? Math.min(earliest, expiresAt) : earliest, Infinity);
      if (Number.isFinite(next)) timer = setTimeout(checkExpiry, Math.min(next - now, 2_147_483_647));
    }
    checkExpiry();
    document.addEventListener('visibilitychange', checkExpiry);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', checkExpiry);
    };
  }, [pendingInvitations, pendingList, focusPendingList]);

  function selectInvitationRole(role) {
    if (!canIssueNamedInvitationRole(role, commenterInvitationsEnabled)) return;
    if (pending) storage.current?.clear(project.id);
    rememberDraft({ ...draft, role, pending: null });
  }

  function createInvitation({ deliver = false } = {}) {
    if (!view || active.current || !roleAvailable || (deliver && (!canEmailNewInvitation || !emailReady || formWait))) return;
    const operation = pending ?? { id: newId(), body: { email: email.trim(), role } };
    void run('create', async (options) => {
      rememberDraft({ ...draft, pending: operation });
      storage.current?.save(project.id, operation);
      let result;
      try {
        result = await createProjectInvitation(project.id, operation, { ...options, commenterInvitationsEnabled });
      } catch (error) {
        const confirmedRejection = ['invite-capacity', 'invite-owner-capacity', 'invite-service-capacity'].includes(error.code) ||
          error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status);
        if (!options.signal.aborted && confirmedRejection && !invitationAccessLost(error)) {
          if (operation.body.role === 'commenter' && error.code === 'invite-input') {
            const latest = await loadInvitations(options);
            if (options.signal.aborted || latest.commenterInvitationsEnabled !== true) throw error;
          }
          storage.current?.clear(project.id);
          rememberDraft({ ...draft, pending: null });
          if (error.code === 'invite-already-pending') await loadInvitations(options);
        }
        throw error;
      }
      if (options.signal.aborted) return;
      clearDraft({ ...emptyInvitationDraft, role });
      // A creation receipt can outlive a pending invitation. Confirm its current state before delivery.
      const latest = pending || deliver ? await loadInvitations(options) : null;
      if (options.signal.aborted) return;
      const current = latest ? latest.invitations.find(({ id }) => id === result.id) : result;
      if (!latest) {
        setView((current) => ({ ...current, invitations: [result, ...current.invitations.filter(({ id }) => id !== result.id)] }));
      }
      const linkPending = current && current.expiresAt > observeInvitationTime(expiryClock);
      setNote(linkPending ? t('邀请链接已创建。', 'Invitation link created.') :
        t('邀请请求已确认，链接已不再待用。', 'Invitation request confirmed. Its link is no longer pending.'));
      try {
        if (deliver && latest.emailDeliveryEnabled && linkPending && !result.emailSentAt && !current.emailSentAt &&
            current.email === result.email && current.role === result.role && current.token === result.token) {
          await deliverInvitationEmail(current, options, latest.turnstileSiteKey);
        }
      } finally {
        if (!options.signal.aborted) focusEmail();
      }
    });
  }

  async function copy(row) {
    const generation = copyGeneration.current;
    const canCopy = () => row.expiresAt > observeInvitationTime(expiryClock) && alive.current && generation === copyGeneration.current &&
      (!active.current || active.current.kind === 'email');
    if (!canCopy()) return;
    const link = projectInvitationLink(row.token, locale);
    const copied = t('邀请链接已复制。', 'Invitation link copied.');
    setNote((current) => current === copied ? '' : current);
    try {
      await copyText(link, { allowFallback: canCopy });
      if (!canCopy()) return;
      setUncopied(null);
      setNote(copied);
    } catch {
      if (!canCopy()) return;
      setUncopied({ link, expiresAt: row.expiresAt, invitationId: row.id });
      focusCopy();
    }
  }

  function selectRevocation(row, launcher) {
    if (active.current || revocation || row.expiresAt <= observeInvitationTime(expiryClock)) return false;
    revocationLauncher.current = launcher;
    setRevocation({ id: row.id, acknowledged: false });
    setFailure(null);
    setNote('');
    return true;
  }

  function cancelRevocation() {
    if (active.current?.kind === 'revoke' || revocation?.acknowledged) return;
    setRevocation(null);
    revocationLauncher.current?.focus();
  }

  async function revoke(row) {
    if (!checkpointOwner || revocation?.id !== row.id || active.current || accessOperation.current ||
        row.expiresAt <= observeInvitationTime(expiryClock)) return;
    accessOperation.current = true;
    try {
      await run('revoke', async (options) => {
        if (!revocation.acknowledged) {
          const signal = AbortSignal.any([options.signal, AbortSignal.timeout(12_000)]);
          await revokeProjectInvitation(project.id, row.id, { ...options, signal });
          signal.throwIfAborted();
          setRevocation((current) => current?.id === row.id ? { ...current, acknowledged: true } : current);
          setUncopied((current) => current?.invitationId === row.id ? null : current);
        }
        const current = await readSharing(options);
        if (current.some(({ id }) => id === row.id)) throw new Error('Could not confirm invitation revocation.');
        setNote(t('邀请请求已确认，链接已不再待用。', 'Invitation request confirmed. Its link is no longer pending.'));
      });
    } finally { accessOperation.current = false; }
  }

  async function deliverInvitationEmail(row, options, siteKey = invitationSiteKey) {
    const challengeToken = emailChallenge.token();
    if (siteKey !== invitationSiteKey || !challengeToken) {
      throw Object.assign(new Error('Human verification is required.'), { code: 'account-challenge-required' });
    }
    try {
      const { sentAt, retryAt } = await emailProjectInvitation(project.id, row.id, { ...options, locale, challengeToken });
      if (options.signal.aborted) return;
      rememberMailWait(row.email, 'mail-cooldown', retryAt);
      setView((current) => ({ ...current, invitations: current.invitations.map((item) =>
        item.id === row.id ? { ...item, emailSentAt: sentAt } : item) }));
      setNote(<span className="latex-invitation-sent"><bdi>{row.email}</bdi>{' '}
        {t('邮件服务已接受邀请邮件。', 'The mail service accepted the invitation email.')}</span>);
    } catch (error) {
      if (options.signal.aborted) return;
      if (!isMailLimit(error) || !error.retryAt) throw error;
      rememberMailWait(row.email, error.code, error.retryAt);
    } finally {
      if (!options.signal.aborted) emailChallenge.reset();
    }
  }

  function sendEmail(row) {
    if (!emailReady || mailWaits.has(recipientKey(row.email)) || row.expiresAt <= observeInvitationTime(expiryClock)) return;
    void run('email', (options) => deliverInvitationEmail(row, options));
  }

  const invitations = pendingInvitations.filter(({ expiresAt }) => expiresAt > checkedAt);
  const newMembers = access?.members.filter(member => recentlyJoined.includes(member.id)) ?? [];
  return <Dialog title={t('分享项目', 'Share project')} dismiss={dismiss} className="latex-project-invitations"
    onKeyDown={(event) => {
      if (isCompositionKey(event)) return;
      if (event.key !== 'Escape' || event.defaultPrevented || !revocation ||
          event.target.closest('[data-invitation-id]')?.dataset.invitationId !== revocation.id ||
          revocation.acknowledged || active.current?.kind === 'revoke') return;
      event.preventDefault();
      cancelRevocation();
    }}>
    <p className="latex-invitation-project"><bdi>{project.title || project.id}</bdi></p>
    {checkpointOwner && <div className="latex-app-choice latex-sharing-choice">
      <button type="button" aria-pressed={!showApps} onClick={() => setShowApps(false)}>
        <Users size={16} aria-hidden="true" />{appCopy.people}
      </button>
      <button type="button" aria-pressed={showApps} onClick={() => setShowApps(true)}>
        <Plug size={16} aria-hidden="true" />{appCopy.heading}
      </button>
    </div>}
    {showApps && checkpointOwner && <ProjectAppAccess projectId={project.id} checkpointOwner={checkpointOwner} subscribe={subscribeApps} />}
    <div hidden={showApps && Boolean(checkpointOwner)}>
    {!checkpointOwner && <p role="status">{t('重新连接协作后即可管理邀请。', 'Reconnect to manage project invitations.')}</p>}
    {checkpointOwner && busy === 'load' && <Loader>{retrying
      ? accountReadRetryMessage(webLocale(locale).id) : t('正在读取邀请…', 'Loading invitations…')}</Loader>}
    {refreshing && retrying && <p role="status">{accountReadRetryMessage(webLocale(locale).id)}</p>}
    {failure && <p className="error-text" role="alert">{isMailLimit(failure)
      ? mailLimitMessage(webLocale(locale).id, failure.code) : invitationMessage(failure, t, locale)}</p>}
    {failure && !view && <Button disabled={Boolean(busy)} onClick={refresh}>{t('刷新邀请', 'Refresh invitations')}</Button>}
    {view && <>
      <form className="latex-invitation-form" onSubmit={(event) => {
        event.preventDefault();
        createInvitation();
      }}>
        <label>{t('受邀邮箱', 'Invite by email')}
          <input ref={emailField} type="email" maxLength={254} autoComplete="off" placeholder="name@university.edu" required
            value={email} disabled={Boolean((busy && busy !== 'refresh') || pending)} onChange={(event) => rememberDraft({ ...draft, email: event.target.value })} />
        </label>
        <label>{t('角色', 'Role')}
          <select aria-label={t('角色', 'Role')} value={role} disabled={Boolean((busy && busy !== 'refresh') || (pending && roleAvailable))}
            onChange={(event) => selectInvitationRole(event.target.value)}>
            <option value="viewer">{projectRoleName('viewer', t)}</option>
            {(commenterInvitationsEnabled || role === 'commenter') &&
              <option value="commenter" disabled={!commenterInvitationsEnabled}>{projectRoleName('commenter', t)}</option>}
            <option value="editor">{projectRoleName('editor', t)}</option>
          </select>
        </label>
        {!roleAvailable && !failure && <p role="status">{invitationMessage({ code: 'invite-input' }, t)}</p>}
        {view.emailDeliveryEnabled && <AccountHumanCheck {...emailChallenge.widget} action="invite-email" />}
        <div className="latex-invitation-form-actions">
          {canEmailNewInvitation && <Button icon={Mail} variant="primary" type="button" disabled={mutationBusy || !roleAvailable || !email.trim() || !emailReady || Boolean(formWait)}
            aria-disabled={refreshing || undefined}
            onClick={(event) => {
              if (event.currentTarget.form?.reportValidity()) createInvitation({ deliver: true });
            }}>{t('发送邮件', 'Send email')}</Button>}
          <Button icon={Link2} variant={canEmailNewInvitation ? '' : 'primary'} type="submit"
            disabled={mutationBusy || !roleAvailable || !email.trim()} aria-disabled={refreshing || undefined}>
            {pending ? t('核对邀请请求', 'Retry invitation request') : t('创建邀请链接', 'Create invite link')}
          </Button>
        </div>
        {view.emailDeliveryEnabled && formWait && <InvitationMailWait wait={formWait} />}
      </form>
      {note && <p role="status">{note}</p>}
      <p className="muted">{t('链接有效期为 7 天。受邀者需要验证受邀邮箱。', 'Links expire in seven days. Invitees must verify the invited email address.')}</p>
      <div role="status">{newMembers.length > 0 && <>
        <p>{t('新加入的项目成员', 'New project members')}</p>
        <ul>{newMembers.map(member => <li key={member.id}><bdi>{member.displayName ?? member.email}</bdi></li>)}</ul>
      </>}</div>
      <section className="latex-invitation-pending" ref={pendingList} tabIndex={-1} aria-label={t('待用邀请', 'Pending invitations')}>
        {invitations.length > 0 && <h3>{t('待用邀请', 'Pending invitations')}</h3>}
        {invitations.length > 0 ? <ul>
          {invitations.map((row) => <InvitationRow key={row.id} row={row} busy={busy} dates={dates}
            mailWait={!sharedWait && mailWaits.get(recipientKey(row.email))}
            emailEnabled={view.emailDeliveryEnabled} emailReady={emailReady} copy={() => void copy(row)} revoke={() => void revoke(row)} email={() => sendEmail(row)}
            revocation={revocation} selectRevocation={selectRevocation} cancelRevocation={cancelRevocation} />)}
        </ul> : <p className="muted">{t('暂无待用邀请。', 'No pending invitations.')}</p>}
      </section>
      {uncopied && uncopied.expiresAt > checkedAt && <label className="latex-invitation-copy"
        data-invitation-id={uncopied.invitationId} data-invitation-expiry={uncopied.expiresAt}>
        {t('请手动复制邀请链接', 'Copy this invitation link manually')}
        <input ref={copyField} value={uncopied.link} readOnly onFocus={(event) => event.target.select()} />
      </label>}
      {view.emailDeliveryEnabled && <p className="muted">{t('邀请邮件由 invite@fellowera.com 发出。若收件人没有收到，请提醒对方检查垃圾邮件文件夹。',
        'Invitation emails come from invite@fellowera.com. If the email hasn’t arrived, ask the recipient to check their spam or junk folder.')}</p>}
      <ProjectAccessControls key={project.id + ':' + checkpointOwner} projectId={project.id} checkpointOwner={checkpointOwner}
        dates={dates} viewerSave={viewerSave} invitationBusy={busy} refreshSharing={refreshSharing} access={access}
        setAccess={setAccess} firstRead={firstAccessRead} operationActive={accessOperation}
        accessReadFailed={accessReadFailed} setAccessReadFailed={setAccessReadFailed}
        subscribeAccessChange={subscribeAccessChange} hasPendingInvitations={invitations.length > 0}
        invitationConfirming={Boolean(revocation)} />
    </>}
    </div>
  </Dialog>;
}

export function ConfirmedViewerVersion({ version, sharing = false }) {
  const { t, locale, formatNumber } = useLanguage();
  const revision = version?.revision;
  const savedAt = Date.parse(version?.committedAt);
  const saved = Number.isFinite(savedAt) && new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(savedAt);
  return <>
    {Number.isSafeInteger(revision) && revision > 0 && <p>
      {sharing ? <strong>{t('查看者看到的是版本 {revision}', 'Viewers see version {revision}', { revision: formatNumber(revision) })}</strong> :
        t('已确认云端版本 {revision}', 'Confirmed cloud version {revision}', { revision: formatNumber(revision) })}
      {saved && <> · <time dateTime={new Date(savedAt).toISOString()}>{t('保存于 {time}', 'Saved {time}', { time: saved })}</time></>}
    </p>}
    {version === null && <p>{t('当前没有可打开的已确认云端版本。', 'No confirmed cloud version is available.')}</p>}
    {!sharing && <p className="muted">{t('查看者打开的是上次确认的云端版本。编辑者保存新云端版本后，查看者才会看到工作稿的改动。',
      'Viewers open the last confirmed cloud version. Working edits appear after an editor saves a new version.')}</p>}
  </>;
}

async function verifiedProjectSharing(projectId, checkpointOwner, signal, onRetry) {
  const value = await readProjectSharing(projectId, { checkpointOwner, signal, onRetry });
  if (!Array.isArray(value?.members) || !Array.isArray(value?.links)) throw new TypeError('Invalid project sharing response.');
  return value;
}

function ProjectAccessControls({ projectId, checkpointOwner, dates, viewerSave, invitationBusy, refreshSharing, subscribeAccessChange,
  access, setAccess, accessReadFailed, setAccessReadFailed, firstRead, operationActive, hasPendingInvitations, invitationConfirming }) {
  const { t, locale, formatNumber } = useLanguage();
  const appCopy = useProjectAppCopy();
  const [accessChanged, setAccessChanged] = useState(false);
  const [accessRetrying, setAccessRetrying] = useState(false);
  const [working, setWorking] = useState(false);
  const [viewerSaveFailure, setViewerSaveFailure] = useState(false);
  const viewerSaveRead = useRef(null);
  const versionStatus = useRef(null);
  const refreshing = invitationBusy === 'refresh';
  const editingAccess = working || invitationBusy === 'revoke';
  const busy = editingAccess || refreshing;
  const [role, setRole] = useState('viewer');
  const [duration, setDuration] = useState('24h');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(false);
  const [manualCopy, setManualCopy] = useState(null);
  const [notice, setNotice] = useState(null);
  const [memberToRemove, setMemberToRemove] = useState(null);
  const [memberRoleEdit, setMemberRoleEdit] = useState(null);
  const [linkToRevoke, setLinkToRevoke] = useState(null);
  const [time, setTime] = useState(Date.now);
  const pending = useRef(null);
  const copying = useRef(null);
  const revokeLauncher = useRef(null);
  const memberRoleLauncher = useRef(null);
  const [copyField, focusCopyField] = useFocusRequest();
  const [people, focusPeople] = useFocusRequest();
  const [cancelRemoval, focusCancelRemoval] = useFocusRequest();
  const [memberRoleField, focusMemberRole] = useFocusRequest();
  const [cancelRevocation, focusCancelRevocation] = useFocusRequest();
  const [directSummary, focusDirectSummary] = useFocusRequest();
  const removedAccessFocus = useRef(null);
  const trackAccessControl = useCallback((control) => {
    if (!control) return;
    return () => {
      if (control.contains(control.ownerDocument.activeElement)) removedAccessFocus.current = control.dataset.accessFocus;
    };
  }, []);
  useLayoutEffect(() => {
    const removed = removedAccessFocus.current;
    removedAccessFocus.current = null;
    const fallback = removed === 'member' ? people.current : removed === 'link' ? directSummary.current : null;
    if (fallback?.isConnected && fallback.ownerDocument.activeElement === fallback.ownerDocument.body) fallback.focus();
  });

  useEffect(() => {
    const request = new AbortController();
    firstRead.current = request;
    verifiedProjectSharing(projectId, checkpointOwner, request.signal, () => setAccessRetrying(true)).then((value) => {
      if (request.signal.aborted) return;
      setAccessReadFailed(false);
      setAccess(value);
    }, () => {
      if (!request.signal.aborted) setAccessReadFailed(true);
    }).finally(() => setAccessRetrying(false));
    return () => request.abort();
  }, [projectId, checkpointOwner, firstRead, setAccess, setAccessReadFailed]);

  useEffect(() => () => viewerSaveRead.current?.abort(), [projectId, checkpointOwner]);

  useEffect(() => {
    const earliest = Math.min(...(access?.links ?? []).filter(link => link.expiresAt > time).map(link => link.expiresAt));
    if (!Number.isFinite(earliest)) return;
    const timer = setTimeout(() => setTime(Math.max(time, Date.now())), Math.max(0, earliest - Date.now()));
    return () => clearTimeout(timer);
  }, [access, time]);

  useEffect(() => {
    if (linkToRevoke && !access?.links.some(link => link.id === linkToRevoke && link.expiresAt > time)) {
      setLinkToRevoke(null);
      focusDirectSummary();
    }
  }, [access, linkToRevoke, time, focusDirectSummary]);

  // A clipboard permission prompt can outlive the link, or another device
  // may revoke access while it is open. Keep only the latest live receipt.
  useLayoutEffect(() => {
    const current = copying.current;
    if (!current || access?.links.some(link => link.id === current.id && link.expiresAt > time)) return;
    copying.current = null;
    setNotice(value => value === 'code' || value === 'link' ? null : value);
    setManualCopy(null);
  }, [access, time]);
  useLayoutEffect(() => () => { copying.current = null; }, []);

  function beginAccessOperation() {
    if (operationActive.current) return false;
    operationActive.current = true;
    copying.current = null;
    setManualCopy(null);
    setWorking(true);
    setError(false);
    setNotice(null);
    return true;
  }

  function endAccessOperation() {
    operationActive.current = false;
    setWorking(false);
  }

  async function readSharingLists() {
    if (invitationBusy || invitationConfirming || memberToRemove || memberRoleEdit || linkToRevoke || operationActive.current) return;
    operationActive.current = true;
    try { await refreshSharing(); }
    finally { operationActive.current = false; }
  }

  const recheckChangedAccess = useEffectEvent(() => {
    if (operationActive.current) return;
    setAccessChanged(false);
    if (!subscribeAccessChange && document.visibilityState !== 'visible') return;
    void readSharingLists();
  });
  useEffect(() => subscribeAccessChange?.(() => setAccessChanged(true)), [subscribeAccessChange]);
  useEffect(() => {
    if (subscribeAccessChange || !hasPendingInvitations) return;
    let timer;
    const stop = () => clearInterval(timer);
    const start = () => {
      timer = setInterval(() => setAccessChanged(true), pendingInvitationRefreshMs);
    };
    function visibilityChanged() {
      stop();
      if (document.visibilityState === 'visible') {
        setAccessChanged(true);
        start();
      }
    }
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  }, [hasPendingInvitations, subscribeAccessChange]);
  useEffect(() => {
    if (accessChanged && !busy && !invitationBusy && !invitationConfirming && !memberToRemove && !memberRoleEdit && !linkToRevoke) recheckChangedAccess();
  }, [accessChanged, busy, invitationBusy, invitationConfirming, memberToRemove, memberRoleEdit, linkToRevoke]);

  async function saveViewerVersion(saveVersion) {
    if (!viewerSave.current() || !beginAccessOperation()) return;
    const request = new AbortController();
    const { signal } = request;
    viewerSaveRead.current = request;
    const current = () => !signal.aborted && viewerSave.current();
    setViewerSaveFailure(false);
    let saved = false;
    // The save button disappears after a successful checkpoint. Keep keyboard
    // focus in the status area unless the user moves elsewhere.
    if (versionStatus.current?.contains(document.activeElement)) versionStatus.current.focus({ preventScroll: true });
    try {
      saved = await saveVersion();
      if (!current()) return;
      if (!saved) {
        setViewerSaveFailure(true);
        return;
      }
      const next = await verifiedProjectSharing(projectId, checkpointOwner, signal);
      if (current()) {
        setAccessReadFailed(false);
        setAccess(next);
      }
    } catch {
      // A missing readback after a successful save must only retry the read.
      if (current()) {
        if (saved) setAccessReadFailed(true);
        else setViewerSaveFailure(true);
      }
    } finally {
      if (viewerSaveRead.current === request) viewerSaveRead.current = null;
      endAccessOperation();
    }
  }

  async function create(event) {
    event.preventDefault();
    if (locked || !linkRoleAvailable || !beginAccessOperation()) return;
    pending.current ??= { operation: newId(), body: { role, duration, password } };
    try {
      const { operation, body } = pending.current;
      const { link } = await createProjectShare(projectId, body, { operation, checkpointOwner });
      setAccess(current => ({ ...current, links: [...current.links.filter(row => row.id !== link.id), link] }));
      pending.current = null;
      setPassword('');
    } catch (failure) {
      if (failure.status && failure.status < 500) pending.current = null;
      setError(true);
    } finally { endAccessOperation(); }
  }

  async function copy(link, asCode = false) {
    if (operationActive.current || link.expiresAt <= Math.max(time, Date.now())) return;
    const value = asCode ? link.token : projectShareLink(link.token, locale);
    setNotice(null);
    setManualCopy(null);
    const attempt = { value, asCode, id: link.id };
    copying.current = attempt;
    const current = () => copying.current === attempt && link.expiresAt > Date.now();
    try {
      await copyText(value, { allowFallback: current });
      if (current()) setNotice(asCode ? 'code' : 'link');
    } catch {
      if (current()) { setManualCopy(attempt); focusCopyField(); }
    }
  }

  async function revoke(link) {
    if (link.id !== linkToRevoke || link.expiresAt <= Math.max(time, Date.now()) || !beginAccessOperation()) return;
    try {
      await revokeProjectShare(projectId, link.id, { checkpointOwner });
      setAccess(current => ({ ...current, links: current.links.filter(row => row.id !== link.id) }));
      setLinkToRevoke(null);
      setNotice('revoked');
      focusDirectSummary();
    } catch (failure) { setError(failure.code === 'working-draft-busy' ? 'draft' : true); }
    finally { endAccessOperation(); }
  }

  function cancelMemberRole() {
    if (working || memberRoleEdit?.result) return;
    setMemberRoleEdit(null);
    setError(false);
    memberRoleLauncher.current?.focus();
  }

  async function updateMemberRole() {
    const edit = memberRoleEdit;
    if (!edit || invitationBusy || busy || edit.role === edit.member.role || !beginAccessOperation()) return;
    try {
      let result = edit.result;
      if (!result) {
        const member = access.members.find(({ id }) => id === edit.member.id);
        result = 'conflict';
        if (member?.removalId === edit.member.removalId) {
          try {
            await updateProjectMemberRole(projectId, edit.member.removalId, edit.role, { checkpointOwner });
            result = 'acknowledged';
          }
          catch (failure) {
            // The server declined the edit before the role transaction.
            // Keep the selection available for an explicit retry.
            if (failure.code === 'working-draft-busy') {
              setError('draft');
              focusMemberRole();
              return;
            }
            if (failure.status && failure.status < 500 && failure.status !== 409) throw failure;
            if (failure.status !== 409) result = 'unconfirmed';
          }
        }
        setMemberRoleEdit({ ...edit, result });
      }
      const current = await verifiedProjectSharing(projectId, checkpointOwner);
      setAccess(current);
      const member = current.members.find(({ id }) => id === edit.member.id);
      if (result === 'unconfirmed' && member?.removalId === edit.member.removalId) {
        setMemberRoleEdit({ ...edit, result: null });
        setError(true);
        focusMemberRole();
        return;
      }
      setMemberRoleEdit(null);
      if (member?.role !== edit.role) setError(true);
      focusPeople();
    } catch { setError(true); }
    finally { endAccessOperation(); }
  }

  async function removeMember() {
    if (!beginAccessOperation()) return;
    let acknowledged = false;
    try {
      await removeProjectMember(projectId, memberToRemove.removalId, { checkpointOwner });
      acknowledged = true;
      const current = await verifiedProjectSharing(projectId, checkpointOwner);
      setAccess(current);
      setMemberToRemove(null);
      if (!current.members.some(member => member.id === memberToRemove.id)) setNotice('member-removed');
      focusPeople();
    } catch (failure) {
      const refused = !acknowledged && failure?.status >= 400 && failure.status < 500;
      setError(!acknowledged && failure?.code === 'working-draft-busy' ? 'draft' : refused ? 'member' : true);
    }
    finally { endAccessOperation(); }
  }

  const links = access?.links.filter(link => link.expiresAt > time) ?? [];
  const confirming = Boolean(memberToRemove || memberRoleEdit || linkToRevoke);
  const roleLabel = t('角色', 'Role');
  const directAccess = t('直接访问链接', 'Direct access links');
  const guestCommenter = access?.guestCommenterEnabled === true;
  const linkRoleAvailable = role !== 'commenter' || guestCommenter;
  const showSave = viewerSave?.save && viewerSave.cloud.available !== false && !viewerSave.cloud.contentMatches &&
    !['saved', 'closed', 'session-changed', 'project-recovery-read-only'].includes(viewerSave.cloud.status);
  const locked = Boolean(busy || confirming || invitationBusy || invitationConfirming);
  return <section className="latex-project-access">
    {accessRetrying && !invitationBusy && <p role="status">{accountReadRetryMessage(webLocale(locale).id)}</p>}
    {accessReadFailed && <div className="latex-sharing-read-failure">
      <p role="alert">{t('暂时无法确认项目访问权限。请重试。', 'Could not confirm access. Try again.')}</p>
      <Button icon={RefreshCw} className="latex-refresh-access" aria-disabled={locked}
        onClick={() => { if (!locked) void readSharingLists(); }}>{t('刷新访问权限', 'Refresh access')}</Button>
    </div>}
    {access && <>
    {!accessReadFailed && (access.confirmedVersion !== undefined || showSave) &&
      <div ref={versionStatus} className="latex-sharing-version" tabIndex={-1}>
        <Cloud size={17} aria-hidden="true" />
        <div role="status">
          {viewerSave?.cloud.status === 'saving' ? <p>{t('正在保存云端版本…', 'Saving cloud version…')}</p> :
            <ConfirmedViewerVersion sharing version={access.confirmedVersion} />}
        </div>
        {showSave && <CloudSaveActions status={viewerSave.status} cloud={viewerSave.cloud} disabled={locked}
          save={() => saveViewerVersion(viewerSave.save)}
          saveFresh={viewerSave.saveFresh ? () => saveViewerVersion(viewerSave.saveFresh) : undefined} />}
        {viewerSaveFailure && showSave && <p role="alert">
          {viewerSave.cloud.status === 'head-not-covered' ? missingSharedEditsMessage(t)
            : t('未能保存云端版本。请重试。', 'Could not save a cloud version. Try again.')}
        </p>}
      </div>}
    <h3 ref={people} tabIndex={-1}>{t('已有访问权限', 'People with access')}</h3>
    <ul>{access.members.map(member => {
      const displayName = member.displayName ?? member.email;
      const currentRole = projectRoleName(member.role, t);
      const editing = memberRoleEdit?.member.id === member.id;
      return <li className="latex-project-access-row" key={member.id} data-access-focus="member" ref={trackAccessControl}>
        {displayName && <bdi>{displayName}</bdi>}
        {access.memberRoleEditingEnabled === true && member.role !== 'owner' && currentRole && member.removalId ? <Button
          aria-disabled={Boolean(busy || confirming || invitationBusy)} aria-expanded={editing}
          aria-label={[roleLabel, displayName, currentRole].filter(Boolean).join(' · ')} onClick={(event) => {
            if (busy || confirming || invitationBusy) return;
            memberRoleLauncher.current = event.currentTarget;
            setMemberRoleEdit({ member, role: member.role, result: null });
            setError(false);
            setNotice(null);
            focusMemberRole();
          }}>{currentRole}</Button> : currentRole}
        {member.removalId && <Button icon={Ban} disabled={editingAccess || confirming} aria-disabled={refreshing || undefined} onClick={() => {
          if (operationActive.current) return;
          setMemberToRemove(member); setError(false); setNotice(null); focusCancelRemoval();
        }}>{t('移除成员', 'Remove member')}</Button>}
        {editing && <div role="group" aria-label={roleLabel} className="workspace-account-form latex-member-role-edit"
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.defaultPrevented || working || memberRoleEdit.result) return;
            event.preventDefault();
            cancelMemberRole();
          }}>
          <label>{roleLabel}<select ref={memberRoleField} value={memberRoleEdit.role} disabled={busy || Boolean(memberRoleEdit.result)}
            onChange={(event) => setMemberRoleEdit({ ...memberRoleEdit, role: event.target.value })}>
            <option value="viewer">{projectRoleName('viewer', t)}</option>
            {(access.memberCommenterEnabled || member.role === 'commenter') &&
              <option value="commenter" disabled={!access.memberCommenterEnabled}>{projectRoleName('commenter', t)}</option>}
            <option value="editor">{projectRoleName('editor', t)}</option>
          </select></label>
          {member.role !== 'commenter' && memberRoleEdit.role === 'commenter' && <p className="muted" role="status">{appCopy.roleNotice}</p>}
          <div className="workspace-account-actions">
            {!memberRoleEdit.result && <Button disabled={busy} onClick={cancelMemberRole}>{t('取消', 'Cancel')}</Button>}
            <Button aria-disabled={Boolean(busy || invitationBusy || memberRoleEdit.role === memberRoleEdit.member.role)} onClick={() => void updateMemberRole()}>
              {memberRoleEdit.result ? t('刷新访问权限', 'Refresh access') : t('应用', 'Apply')}
            </Button>
          </div>
        </div>}
      </li>;
    })}</ul>
    {memberToRemove && <div className="workspace-account-form">
      <p>{projectRoleName(memberToRemove.role, t)} {(memberToRemove.displayName || memberToRemove.email) &&
        <bdi>{memberToRemove.displayName ?? memberToRemove.email}</bdi>}</p>
      <p className="muted">{t('单独发出的链接可在“{links}”中管理。', 'Manage separate links under {links}.', { links: directAccess })}</p>
      <div className="workspace-account-actions">
        <Button ref={cancelRemoval} disabled={busy} onClick={() => { setMemberToRemove(null); setError(false); focusPeople(); }}>
          {t('取消', 'Cancel')}
        </Button>
        <Button variant="danger" disabled={busy} onClick={() => void removeMember()}>{t('确认移除', 'Confirm removal')}</Button>
      </div>
    </div>}
    <details onToggle={(event) => {
      if (!event.currentTarget.open && !busy) setLinkToRevoke(null);
    }}>
      <summary ref={directSummary}>{directAccess}</summary>
      <p className="muted">{t('直接链接可以转发，最长 7 天后失效。如需长期协作，请用邮箱邀请。',
        'Anyone can forward a direct link. It expires within seven days. For longer access, invite by email.')}</p>
      <form className="workspace-account-form latex-direct-access-form" onSubmit={create}>
        <label>{t('链接角色', 'Link role')}<select value={role} disabled={working || Boolean(pending.current) && linkRoleAvailable}
          onChange={(event) => {
            if (!linkRoleAvailable) pending.current = null;
            setRole(event.target.value);
          }}>
          <option value="viewer">{projectRoleName('viewer', t)}</option>
          {(guestCommenter || role === 'commenter') && <option value="commenter" disabled={!guestCommenter}>{projectRoleName('commenter', t)}</option>}
          <option value="editor">{projectRoleName('editor', t)}</option>
        </select></label>
        <label>{t('链接有效期', 'Link expires after')}<select value={duration} disabled={working || Boolean(pending.current)} onChange={(event) => setDuration(event.target.value)}>
          <option value="1h">{t('1 小时', '1 hour')}</option><option value="24h">{t('24 小时', '24 hours')}</option><option value="7d">{t('7 天', '7 days')}</option>
        </select></label>
        {role === 'commenter' && <p className="muted">{t('访客可以批注已保存的版本。本次会话中，他们只能看到自己留下的批注。',
          'Guests can comment on the saved version. They see only their own comments during this session.')}</p>}
        <label>{t('可选密码（至少 8 个字符）', 'Optional password (at least 8 characters)')}
          <input type="password" autoComplete="new-password" minLength={8} maxLength={128} value={password}
            disabled={working || Boolean(pending.current)} onChange={(event) => setPassword(event.target.value)} />
        </label>
        <Button icon={Link2} type="submit" disabled={editingAccess || confirming || !linkRoleAvailable || invitationConfirming}
          aria-disabled={refreshing || undefined}>{pending.current ? t('重试创建链接', 'Retry creating link') : t('创建直接链接', 'Create direct link')}</Button>
      </form>
      {links.length > 0 && <>
        <p className="muted">{t('计数是上次核对时有访问权限的匿名浏览器数，闲置浏览器也包含在内。',
          'Counts show anonymous browsers with access at the last check, including idle browsers.')}</p>
        <Button icon={RefreshCw} className="latex-refresh-access" aria-disabled={locked}
          onClick={() => { if (!locked) void readSharingLists(); }}>{t('刷新会话数', 'Refresh session counts')}</Button>
        <ul>{links.map((link) => {
          const prefix = link.id.slice(0, 8);
          const reference = (links.some(other => other.id !== link.id && other.id.startsWith(prefix)) ? link.id : prefix).toUpperCase();
          const title = t('撤销链接 {reference}？', 'Revoke link {reference}?', { reference });
          const selected = linkToRevoke === link.id;
          return <li className="latex-project-access-row" key={link.id} data-access-focus="link" ref={trackAccessControl}>
            <span>{projectRoleName(link.role, t)} · <bdi>{reference}</bdi> · <time dateTime={new Date(link.expiresAt).toISOString()}>
              {t('{time} 到期', 'Expires {time}', { time: dates.format(link.expiresAt) })}</time>
              {link.passwordRequired && <> · {t('需要密码', 'Password required')}</>}</span>
            {Number.isSafeInteger(link.activeSessions) && link.activeSessions >= 0 && <span>
              {t('浏览器会话：{count}', 'Browser sessions: {count}', { count: formatNumber(link.activeSessions) })}
            </span>}
            <Button disabled={editingAccess || confirming} aria-disabled={refreshing || undefined} onClick={() => void copy(link)}>{t('复制直接链接', 'Copy direct link')}</Button>
            <Button disabled={editingAccess || confirming} aria-disabled={refreshing || undefined} onClick={() => void copy(link, true)}>{t('复制访问码', 'Copy access code')}</Button>
            <Button disabled={editingAccess || confirming && !selected} aria-disabled={refreshing || undefined} onClick={(event) => {
              if (operationActive.current) return;
              revokeLauncher.current = event.currentTarget;
              setLinkToRevoke(link.id);
              setError(false);
              setNotice(null);
              focusCancelRevocation();
            }}>{t('撤销链接', 'Revoke link')}</Button>
            {selected && <div role="group" aria-label={title} className="workspace-account-form">
              <strong>{title}</strong>
              <p>{t('撤销后，所有使用此链接的浏览器都会失去访问权限。',
                'Revoking this link ends access for every browser using it.')}</p>
              <div className="workspace-account-actions">
                <Button ref={cancelRevocation} disabled={busy} onClick={() => {
                  setLinkToRevoke(null);
                  setError(false);
                  revokeLauncher.current?.focus();
                }}>{t('取消', 'Cancel')}</Button>
                <Button variant="danger" disabled={busy} onClick={() => void revoke(link)}>{t('确认撤销', 'Confirm revocation')}</Button>
              </div>
            </div>}
          </li>;
        })}</ul>
      </>}
      {manualCopy && links.some(link => link.id === manualCopy.id) && <label data-access-focus="link" ref={trackAccessControl}>
        {manualCopy.asCode ? t('复制此访问码', 'Copy this access code') : t('复制此链接', 'Copy this link')}
        <input ref={copyField} readOnly dir="ltr" value={manualCopy.value} onFocus={event => event.currentTarget.select()} /></label>}
    </details>
    {notice && <p role="status">
      {notice === 'code' && t('已复制访问码。', 'Access code copied.')}
      {notice === 'link' && t('已复制项目链接。', 'Project link copied.')}
      {notice === 'revoked' && t('项目链接已撤销。', 'Project link revoked.')}
      {notice === 'member-removed' && t('成员的项目访问权限已移除。', 'Member access removed.')}
    </p>}
    {error && <p role="alert">{({
      member: t('无法移除成员的访问权限，请重试。', 'Could not remove member access. Try again.'),
      draft: roomAccessPendingSave(locale),
    })[error] ?? t('暂时无法确认项目访问权限。请重试。', 'Could not confirm access. Try again.')}</p>}
    </>}
  </section>;
}

export function RoomShareProjectDialog({ room: { connection, project, saver }, initialApps, title, draftSlot, dismiss }) {
  const capability = useSyncExternalStore(connection.checkpoint.subscribe, connection.checkpoint.getCapability);
  const status = useSyncExternalStore(connection.subscribe, connection.getStatus);
  const cloud = useSyncExternalStore(saver.subscribe, saver.getState);
  const checkpointOwner = connection.checkpoint.hasSessionChanged() ? undefined : capability?.checkpointOwner;
  const current = () => project.role === 'owner' && Boolean(checkpointOwner) && connection.getStatus() === 'synced' &&
    connection.checkpoint.getCapability() === capability && !connection.checkpoint.hasSessionChanged();
  async function saveVersion(run) {
    if (!current()) return false;
    const before = saver.getState();
    await run();
    const after = saver.getState();
    return current() && after !== before && ['saved', 'changed'].includes(after.status);
  }
  const viewerSave = checkpointOwner && project.role === 'owner' && {
    current, status, cloud,
    save: status === 'synced' ? () => saveVersion(saver.save) : undefined,
    saveFresh: status === 'synced' && cloud.canSaveFresh ? () => saveVersion(saver.saveFresh) : undefined,
  };
  return <ShareProjectDialog key={project.id + ':' + checkpointOwner} project={{ ...project, title }} checkpointOwner={checkpointOwner}
    draftSlot={draftSlot} dismiss={dismiss} viewerSave={viewerSave} initialApps={initialApps}
    subscribeApps={connection.checkpoint.subscribeProjectAppChange} subscribeAccessChange={connection.checkpoint.subscribeProjectAccessChange} />;
}

async function readCloudCopyAccount(signal) {
  let account;
  try { account = await workspaceAccountRequest('/session?include=checkpoint-owner', { signal }); }
  catch (error) {
    if (error.status === 401) return null;
    throw error;
  }
  if (account?.signedIn === false) return null;
  if (account?.signedIn !== true || !isCheckpointOwner(account.checkpointOwner)) {
    throw cloudProjectCreationError('review-session-changed');
  }
  return { checkpointOwner: account.checkpointOwner, privateProjectCreation: account.privateProjectCreation === true };
}

function localCloudCopy(doc, title, account, importedReviewData, restored) {
  const source = snapshot(doc);
  const entries = Object.entries(source.files);
  const bindings = captureWorksheetBindings(doc, source.files);
  let update;
  let clientId;
  // Raw inline bytes are a lower bound. Large binary imports can skip creating
  // and encoding another full Yjs document just to discover they exceed it.
  const tooLarge = roomFileSizeIssue(entries.map(([path, value]) => [path,
    typeof value === 'string' || value instanceof Uint8Array ? fileSize(value) : 0]));
  if (!tooLarge) {
    const fresh = new Y.Doc();
    try {
      // Only the disposable encoder reuses its original Yjs ID. The server
      // compares the exact update bytes, including this ID, on every retry.
      if (restored?.updateDigest) fresh.clientID = restored.clientId;
      clientId = fresh.clientID;
      putProject(fresh, { ...source, title });
      writeWorksheetBindings(fresh, bindings, source.files);
      update = Y.encodeStateAsUpdate(fresh);
    } finally { fresh.destroy(); }
  }
  const pending = { owner: account.checkpointOwner, doc, operation: { id: newId(), title } };
  if (update && update.byteLength <= maxRoomUpdateBytes) return { ...pending, update, clientId };
  if (!account.privateProjectCreation) {
    throw cloudProjectCreationError(restored?.manifestDigest ? 'private-creation-disabled' : 'snapshot-too-large');
  }

  const { comments, commentReplies, settings } = projectMaps(doc);
  if (importedReviewData || comments.size || commentReplies.size || settings.has('reviewExchange') || Object.keys(bindings).length) {
    throw cloudProjectCreationError('private-creation-special-draft');
  }
  if (!entries.some(([, value]) => value instanceof Uint8Array) ||
      entries.some(([, value]) => typeof value !== 'string' && !(value instanceof Uint8Array))) {
    throw cloudProjectCreationError('snapshot-too-large');
  }
  return { ...pending, staged: true, source };
}

function unconfirmedCloudCopy(t) {
  return t('未能确认云端副本。可以重试原请求。', 'Could not confirm the cloud copy. You can retry the same request.');
}

function cloudCopyFailure(failure, t, locale) {
  const quotaMessage = accountQuotaMessage(failure, t);
  if (quotaMessage) return quotaMessage;
  if (failure === 'read-account') return t('暂时无法核对登录状态。', 'Could not check your sign-in.');
  if (failure === 'project-creation-service-limit') return projectAccessCopy(locale).service;
  if (failure === 'project-creation-owner-limit') return projectAccessCopy(locale).account;
  if (failure === 'project-creation-limit') return t('云端项目已达到创建限额。', 'The cloud project limit has been reached.');
  if (['snapshot-too-large', 'review-payload-too-large', 'storage-limit'].includes(failure)) {
    return t('此项目超过云端存储限制。', 'This project exceeds the cloud storage limit.');
  }
  if (failure === 'private-creation-special-draft') return t(
    '此大型项目包含审阅数据或工作表链接，请继续使用本机草稿。',
    'This large project includes review data or worksheet links. Keep using the local draft.');
  if (failure === 'private-creation-input') return t(
    '此项目包含超出大型云端副本支持范围的文件或设置。', 'This project contains files or settings outside the large cloud copy format.');
  if (failure === 'copy-canceled') return t(
    '已取消上传。重试可继续创建此云端副本。', 'Upload canceled. Retry to continue this cloud copy.');
  if (failure === 'review-session-changed') return t(
    '登录状态已变化。请核对账户后再试。', 'Your sign-in changed. Check your account and try again.');
  if (failure === 'private-creation-disabled') return t(
    '当前账户暂时无法创建大型云端副本。', 'Large cloud copies are unavailable for this account.');
  if (failure === 'copy-draft-changed') return t(
    '本机草稿与上传开始时不同。恢复原文件和设置即可继续，也可以另建云端副本。',
    'This draft differs from the one you started uploading. Restore its files and settings to continue, or create a new cloud copy.');
  if (failure === 'copy-resume-unavailable') return t(
    '无法继续先前的云端副本。可以另建一个副本。', 'Could not resume the earlier cloud copy. You can create a new copy.');
  return unconfirmedCloudCopy(t);
}

export function LocalCloudShareDialog({ doc, title, draftSlot, copySlot, localDraftId, dismiss, openCloudCopy, openAccountProjects,
  importedReviewData = false }) {
  const { t, locale, formatNumber } = useLanguage();
  const [account, setAccount] = useState(undefined);
  const [copied, setCopied] = useState(null);
  const [manageCopy, setManageCopy] = useState(false);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [copyStartedAt, setCopyStartedAt] = useState();
  const [request, retry] = useState(0);
  const [resumeRecord, setResumeRecord] = useState(null);
  const activeCopy = useRef(null);
  const verifiedAccount = useRef(undefined);
  const resumeStorage = useRef(null);
  const checkpointOwner = account === null ? null : account?.checkpointOwner;

  useEffect(() => {
    let reading;
    async function refresh() {
      reading?.abort();
      const controller = new AbortController();
      reading = controller;
      try {
        const next = await readCloudCopyAccount(controller.signal);
        const storage = next && localDraftId
          ? await openPrivateCloudCopyStorage(localDraftId, next.checkpointOwner) : null;
        if (controller.signal.aborted) return;
        const owner = next?.checkpointOwner ?? null;
        const changedOwner = verifiedAccount.current?.checkpointOwner !== next?.checkpointOwner;
        const active = activeCopy.current;
        if (active && (active.owner !== owner || active.staged && !next?.privateProjectCreation)) {
          active.controller.abort();
          setFailure(active.owner !== owner ? 'review-session-changed' : 'private-creation-disabled');
        }
        if (copySlot.current && (copySlot.current.owner !== owner || copySlot.current.doc !== doc)) copySlot.current = null;
        verifiedAccount.current = next;
        resumeStorage.current = storage;
        setResumeRecord(storage?.read() ?? null);
        setAccount(next);
        setCopied(copySlot.current?.project ?? null);
        // A previous owner's recovery choice must never replace this owner's retry.
        setFailure(current => current === 'read-account' || changedOwner && current !== 'review-session-changed' ? null : current);
      } catch {
        if (!controller.signal.aborted && !activeCopy.current) {
          verifiedAccount.current = undefined;
          resumeStorage.current = null;
          setResumeRecord(null);
          setAccount(undefined);
          setFailure('read-account');
        }
      }
    }
    const stop = watchLocalDraftAccount(refresh, () => {
      const active = activeCopy.current;
      if (active) {
        active.controller.abort();
        setFailure('review-session-changed');
      }
      verifiedAccount.current = undefined;
      resumeStorage.current = null;
      setResumeRecord(null);
      setAccount(undefined);
    });
    void refresh();
    return () => { stop(); reading?.abort(); };
  }, [request, doc, copySlot, localDraftId]);

  useEffect(() => () => {
    const active = activeCopy.current;
    activeCopy.current = null;
    active?.controller.abort();
  }, [doc, copySlot]);

  function close() {
    const active = activeCopy.current;
    activeCopy.current = null;
    active?.controller.abort();
    dismiss();
  }

  function cancelCopy() {
    activeCopy.current?.controller.abort();
    setFailure('copy-canceled');
  }

  async function share(startFresh = false) {
    const verified = verifiedAccount.current;
    if (!checkpointOwner || verified?.checkpointOwner !== checkpointOwner || activeCopy.current) return;
    const attempt = { owner: checkpointOwner, controller: new AbortController() };
    const { signal } = attempt.controller;
    activeCopy.current = attempt;
    setBusy(true);
    setCopyStartedAt(performance.now());
    setFailure(null);
    const current = () => activeCopy.current === attempt && !signal.aborted &&
      verifiedAccount.current?.checkpointOwner === checkpointOwner && !doc.isDestroyed;
    let firstOrdinaryAttempt = false;
    let pending;
    const storage = resumeStorage.current;
    const record = storage?.read();
    try {
      if (startFresh || copySlot.current?.owner !== checkpointOwner || copySlot.current?.doc !== doc) {
        const restored = !startFresh && record;
        let candidate;
        try { candidate = localCloudCopy(doc, title, verified, importedReviewData, restored); }
        catch (error) {
          if (restored && ['private-creation-special-draft', 'snapshot-too-large'].includes(error.code)) {
            throw cloudProjectCreationError('copy-draft-changed');
          }
          throw error;
        }
        if (restored) {
          if (Boolean(candidate.staged) !== Boolean(restored.manifestDigest)) throw cloudProjectCreationError('copy-draft-changed');
          candidate.operation.id = restored.operationId;
          candidate.restored = restored;
          candidate.resumable = restored.resumable;
        }
        if (!candidate.staged && storage) {
          const updateDigest = await sha256(candidate.update);
          if (!current()) return;
          if (restored && restored.updateDigest !== updateDigest) throw cloudProjectCreationError('copy-draft-changed');
          if (startFresh && record) storage.clear(record.operationId);
          const marker = { operationId: candidate.operation.id, updateDigest, clientId: candidate.clientId };
          setResumeRecord(storage.save(marker) ? marker : null);
        }
        copySlot.current = candidate;
      }
      pending = copySlot.current;
      attempt.staged = pending.staged === true;
      let result;
      if (pending.staged) {
        if (!verified.privateProjectCreation) throw cloudProjectCreationError('private-creation-disabled');
        if (!pending.plan) {
          setProgress({ phase: 'prepare' });
          try { pending.plan = await preparePrivateCloudProject(pending.operation, pending.source, { signal }); }
          catch (error) {
            if (!signal.aborted && copySlot.current === pending) copySlot.current = null;
            if (pending.restored && !signal.aborted && ['private-creation-input', 'project-create-input', 'snapshot-too-large'].includes(error.code)) {
              throw cloudProjectCreationError('copy-draft-changed');
            }
            throw error;
          }
          pending.source = null;
        }
        if (!current()) return;
        if (pending.restored && pending.restored.manifestDigest !== pending.plan.manifestDigest) {
          copySlot.current = null;
          throw cloudProjectCreationError('copy-draft-changed');
        }
        function remember() {
          if (!current() || copySlot.current !== pending) return;
          const value = { operationId: pending.operation.id, manifestDigest: pending.plan.manifestDigest,
            resumable: Boolean(pending.resumable) };
          if (storage?.save(value)) setResumeRecord(value);
        }
        remember();
        result = await createPrivateCloudProject(pending.operation, checkpointOwner, signal, pending.plan, {
          resumed: Boolean(pending.restored), resumable: Boolean(pending.resumable),
          onResumable: () => { pending.resumable = true; remember(); },
          onProgress: (next) => { if (current()) setProgress(next); },
        });
      } else {
        firstOrdinaryAttempt = !pending.attempted && !pending.restored;
        // Cancellation or a missing reply can leave the original creation in flight.
        pending.attempted = true;
        setProgress({ phase: 'source' });
        result = await createCloudProject(pending.operation, checkpointOwner, signal, pending.update);
      }
      if (!current() || copySlot.current !== pending) return;
      if (!pending.staged) storage?.clear(pending.operation.id);
      pending.project = { id: result.projectId, title: result.title, role: 'owner' };
      pending.update = null;
      pending.plan = null;
      setCopied(pending.project);
      setManageCopy(true);
    } catch (error) {
      if (!current()) return;
      if (['project-creation-limit', 'project-creation-service-limit', 'project-creation-owner-limit'].includes(error.code) && error.status !== 507) { setFailure('copy'); return; }
      const initialRefusal = firstOrdinaryAttempt && error.status === 507 &&
        ['project-creation-limit', 'project-creation-owner-limit', 'project-creation-service-limit', 'account-quota-limit'].includes(error.code);
      if ((initialRefusal || error.reservationRefused) && copySlot.current === pending) {
        copySlot.current = null;
        storage?.clear(pending.operation.id);
        setResumeRecord(storage?.read() ?? null);
      }
      const unavailable = error.status === 410 && (error.code === 'project-deleted' ||
        pending?.staged && error.code === 'private-creation-stage-expired');
      setFailure(unavailable ? 'copy-resume-unavailable' : error.code ?? 'copy');
    } finally {
      if (activeCopy.current === attempt) {
        activeCopy.current = null;
        setBusy(false);
        setProgress(null);
      }
    }
  }

  const copyProgress = progress?.phase === 'upload' && progress.transferring
    ? t('正在上传附件', 'Uploading attachments')
    : progress?.phase === 'upload'
    ? t('已确认 {value} / {max} 字节', '{value} of {max} bytes confirmed',
      { value: formatNumber(progress.value), max: formatNumber(progress.max) })
    : progress?.phase === 'prepare' ? t('正在核对项目文件…', 'Checking project files…')
    : progress?.phase === 'reserve' ? t('正在准备附件上传…', 'Preparing attachment uploads…')
    : t('正在创建云端副本…', 'Creating cloud copy…');

  if (copied && checkpointOwner && manageCopy) return <ShareProjectDialog key={copied.id + ':' + checkpointOwner} project={copied} checkpointOwner={checkpointOwner}
    draftSlot={draftSlot} dismiss={close} />;
  const pending = copySlot.current;
  const attemptedOrdinary = pending?.attempted && pending.owner === checkpointOwner && pending.doc === doc;
  const resuming = Boolean(resumeRecord && (!pending || pending.restored));
  const startFresh = failure === 'copy-resume-unavailable' || resuming && failure === 'copy-draft-changed';
  let summary;
  if (copied) summary = t('已有一份云端副本。之后在此浏览器中的编辑属于本机草稿。',
    'A cloud copy is already available. Later edits in this browser belong to your local draft.');
  else if (attemptedOrdinary) summary = busy || startFresh ? '' : unconfirmedCloudCopy(t);
  else summary = t('创建云端副本后即可邀请他人查看或编辑。云端副本包含当前项目的文件和编译设置。',
    'Create a cloud copy to invite people to view or edit. The copy includes the current project files and typesetting settings.');
  const failureNotice = failure && cloudCopyFailure(failure, t, locale);
  return <Dialog title={t('分享项目', 'Share project')} dismiss={close} className="latex-project-invitations">
    <p className="latex-invitation-project"><bdi>{title}</bdi></p>
    {summary && summary !== failureNotice && <p>{summary}</p>}
    {failureNotice && <p role={failure === 'copy-canceled' ? 'status' : 'alert'}>{failureNotice}</p>}
    <div className="dialog-actions">
      {failure === 'read-account' && <Button onClick={() => { setFailure(null); retry((count) => count + 1); }}>{t('重试', 'Retry')}</Button>}
      {['project-creation-limit', 'project-creation-owner-limit', 'account-quota-limit'].includes(failure) && openAccountProjects &&
        <Button variant="ghost" onClick={() => { close(); openAccountProjects(); }}>{t('在线项目', 'Online projects')}</Button>}
      {checkpointOwner === null && <WorkspaceAccount preserveTab />}
      {copied && checkpointOwner && <>
        <Button variant="primary" onClick={() => setManageCopy(true)}>{t('分享云端副本', 'Share cloud copy')}</Button>
        <Button onClick={() => { close(); openCloudCopy(copied); }}>{t('打开云端副本', 'Open cloud copy')}</Button>
      </>}
      {checkpointOwner && !copied && <Button variant="primary" onClick={() => void share(startFresh)} disabled={busy}>
        {startFresh ? t('另建云端副本', 'Create a new cloud copy') : resuming ? t('继续创建云端副本', 'Continue cloud copy')
          : t('创建云端副本', 'Create cloud copy')}
      </Button>}
      {busy && progress && <Button onClick={cancelCopy}>{t('取消上传', 'Cancel upload')}</Button>}
    </div>
    {busy && <Loader value={progress?.value} max={progress?.max} startedAt={copyStartedAt} progressLabel={copyProgress}>{copyProgress}</Loader>}
  </Dialog>;
}

export function JoinProjectInvitationDialog({ invitation, dismiss, onJoined, checkProjects }) {
  const { t, locale } = useLanguage();
  const [session, setSession] = useState(undefined);
  const [signInOptions, setSignInOptions] = useState(null);
  const [preview, setPreview] = useState(null);
  const [previewFailure, setPreviewFailure] = useState(null);
  const [failure, setFailure] = useState(null);
  const [signInFailure, setSignInFailure] = useState(null);
  const [busy, setBusy] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [canReturn, setCanReturn] = useState(true);
  const [actionButton, focusAction] = useFocusRequest();
  const active = useRef(null);
  const token = invitation.token;
  const canPreview = signInOptions?.invitationPreviewEnabled === true;

  useEffect(() => {
    if (!canPreview) return;
    return watchWorkspaceAccountChanges(() => {
      active.current?.abort();
      setPreview(null);
      setSession(undefined);
      setBusy(true);
      setAttempt(value => value + 1);
    });
  }, [canPreview]);

  useEffect(() => {
    if (!token || !matchesProjectInvitationFragment(token)) return;
    const controller = new AbortController();
    let failedPreview = null;
    active.current = controller;
    setCanReturn(retainProjectInvitation(token, locale));
    setBusy(true);
    setPreview(null);
    setFailure(null);
    setSignInFailure(null);
    const current = () => !controller.signal.aborted && matchesProjectInvitationFragment(token);
    void readInvitationSession(controller.signal, { details: true }).then(async (owner) => {
      if (!current()) return;
      setSession(owner.checkpointOwner);
      setSignInOptions(owner);
      if (!owner.checkpointOwner || !owner.invitationPreviewEnabled) return;
      try {
        const result = await previewProjectInvitation(token, { checkpointOwner: owner.checkpointOwner, signal: controller.signal });
        if (current()) setPreview(result);
      } catch (error) {
        if (!current()) return;
        if (error.status === 401) { setSession(null); return; }
        if (error.code === 'review-session-changed') setSession(undefined);
        if (['review-session-changed', 'invite-email-mismatch', 'invite-email-unverified', 'invite-unavailable'].includes(error.code)) {
          setFailure(error);
        } else failedPreview = error;
      }
    }, (error) => {
      if (current()) {
        setSession(undefined);
        setFailure(error);
      }
    }).finally(() => {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) {
        setPreviewFailure(failedPreview);
        setBusy(false);
      }
    });
    return () => {
      active.current?.abort();
      if (active.current === controller) active.current = null;
    };
  }, [token, attempt, locale]);

  async function accept(event) {
    if (!session || !token || previewFailure || active.current || !matchesProjectInvitationFragment(token)) return;
    const button = event.currentTarget;
    const document = button.ownerDocument;
    const buttonHadFocus = document.activeElement === button;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setFailure(null);
    setSignInFailure(null);
    try {
      const joined = await acceptProjectInvitation(token, { checkpointOwner: session, signal: controller.signal });
      if (!controller.signal.aborted) onJoined(joined, session);
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error.code !== 'working-draft-busy') setPreview(null);
        if (error.status === 401) setSession(null);
        if (error.code === 'review-session-changed') setSession(undefined);
        if ((error.code === 'invite-unavailable' || error.code === 'working-draft-busy') && buttonHadFocus &&
            (document.activeElement === button || document.activeElement === document.body)) focusAction();
        setFailure(error);
      }
    } finally {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function signIn() {
    if (!token || active.current || !matchesProjectInvitationFragment(token)) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setSignInFailure(null);
    try {
      const destination = await startInvitationSignIn(token, locale, controller.signal);
      if (!controller.signal.aborted && matchesProjectInvitationFragment(token)) location.assign(destination);
    } catch (error) {
      if (!controller.signal.aborted) setSignInFailure(error);
    } finally {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const emailProblem = failure?.code === 'invite-email-mismatch' || failure?.code === 'invite-email-unverified';
  const needsEmailSignIn = session === null && invitation.accountLinkRequired;
  const problem = signInFailure ?? failure ?? (!busy && previewFailure);
  const canCheckProjects = !busy && Boolean(session) && failure?.code === 'invite-unavailable';
  const needsSignIn = session === null || emailProblem;
  return <Dialog title={t('项目邀请', 'Project invitation')} dismiss={dismiss} className="latex-project-invitations">
    {token ? <>
      {busy && <Loader>{t('正在核对项目邀请…', 'Checking project invitation…')}</Loader>}
      {!busy && !previewFailure && problem?.code !== 'invite-unavailable' && (needsSignIn ?
        <p>{signInOptions?.emailEnabled ? t('登录并验证受邀邮箱后即可加入。', 'Sign in and verify the invited email address to join.') :
          t('使用受邀邮箱对应的 Google 账号确认加入。', 'Use the Google account for your invited email to join.')}</p> : session && <>
          {preview?.projectTitle && <h3><bdi>{preview.projectTitle}</bdi></h3>}
          {preview && <dl>
            {preview.inviterName && <div><dt>{t('邀请人', 'Invited by')}</dt><dd><bdi>{preview.inviterName}</bdi></dd></div>}
            <div><dt>{t('角色', 'Role')}</dt><dd>{projectRoleName(preview.role, t)}</dd></div>
          </dl>}
          <p>{preview ? t('你已使用受邀账号登录。', 'You’re signed in with the invited account.') :
            t('你已登录。接受此邀请即可加入项目。', 'You’re signed in. Accept this invitation to join the project.')}</p>
        </>)}
      {problem && <p className="error-text" role="alert">{canCheckProjects
        ? t('此邀请已过期、已撤销或已使用。如果你已接受邀请，可以在在线项目中核对。',
          'This invitation has expired, was revoked, or was used. If you already accepted it, check your online projects.')
        : invitationMessage(problem, t, locale)}</p>}
      {canCheckProjects && <div className="dialog-actions">
        <Button ref={actionButton} variant="primary" onClick={checkProjects}>{t('在线项目', 'Online projects')}</Button>
      </div>}
      {needsEmailSignIn && !busy && <p className="error-text" role="alert">
        {t('请先使用邮箱验证码登录，然后在设置中关联 Google。', 'Sign in with your email code first, then connect Google in Settings.')}
      </p>}
      {!busy && problem?.code !== 'invite-unavailable' && needsSignIn &&
        <AccountSignInOptions capabilities={signInOptions} onVerified={() => setAttempt((value) => value + 1)}>
          {!needsEmailSignIn && <div className="dialog-actions">
            <Button icon={LogIn} variant="primary" onClick={signIn}>
              {emailProblem ? t('选择其他 Google 账号', 'Choose another Google account') : t('使用 Google 登录', 'Sign in with Google')}</Button>
          </div>}
        </AccountSignInOptions>}
      {!canReturn && <p className="muted">{t('登录完成后，请在此浏览器重新打开原邀请链接。', 'After signing in, reopen the original invitation link in this browser.')}</p>}
      {session !== null && !emailProblem && failure?.code !== 'invite-unavailable' && (!busy || previewFailure) && <div className="dialog-actions">
        {previewFailure ? <Button variant="primary" aria-disabled={busy} onClick={() => {
          if (!busy && !active.current) setAttempt((value) => value + 1);
        }}>{t('重试', 'Retry')}</Button> : session ? <Button ref={actionButton} icon={UserPlus} variant="primary" onClick={accept}>{t('接受项目邀请', 'Accept project invitation')}</Button>
          : <Button onClick={() => setAttempt((value) => value + 1)}>{t('重新核对登录', 'Check sign-in again')}</Button>}
      </div>}
    </> : <p role="alert">{invitation.unavailable ? invitationMessage({ code: 'invite-unavailable' }, t) :
      t('请重新打开项目所有者发给你的完整邀请链接。', 'Reopen the full invitation link from the project owner.')}</p>}
  </Dialog>;
}
