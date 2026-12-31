import { FailureMessage } from '../shared/FailureMessage.jsx';
import { learnLabels } from '../app/discovery-labels.js';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { mcpGuideLabel, mcpGuidePath, privacyPolicyLabel, privacyPolicyPath, publicInfoLabels } from '../app/privacy-policy.js';
import { WorkspaceAccount } from '../app/WorkspaceAccount.jsx';
import { watchWorkspaceAccountChanges } from '../app/workspaceAccount.js';
import { accountReadRetryMessage } from '../shared/account-retry.js';
import { webLocale } from '../app/web-locales.js';
import { isLatexFileEntry, takeLatexFile } from '../shared/latex-tool-file.js';
import { BrandWait } from '../shared/BrandWait.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { publicSiteName as siteName } from '../shared/site-name.js';
import { Button, Dialog } from '../shared/ui.jsx';
import { createFeatureLoader } from '../shared/feature-module.js';
import { clearInvitationCreationDraft, clearProjectInvitation, matchesProjectInvitationFragment, openInvitationCreationDraft, readProjectInvitation,
  readProjectInvitationFragment } from './accountInvitations.js';
import { allowsLocalDraft, localDraftAccountGeneration, offlineLocalDraftAccount, privateRoomDraft, readLocalDraftAccount,
  rememberLocalDraftAccount, verifyLocalDraftRoom, watchLocalDraftAccount } from './accountLocalDrafts.js';
import { readProjectShare, readSharedProject, setProjectShareAddress } from './accountProjectSharing.js';
import { roomOverlapMessages } from './accountRoomCopy.js';
import { accountRoomBinding, accountRoomMatchesSession, accountRoomPausedDraft, accountRoomReloadDraft,
  clearAccountRoomReloadFor, isCurrentAccountRoomPause, isCurrentRoomReload, rememberAccountRoomReload, rememberRoomLanguageChange } from './accountRoomDraft.js';
import { useDraftState } from './DraftSaveNotice.jsx';
import { RoomRejoinNotice } from './RoomRejoinNotice.jsx';
import PausedCollaboration from './PausedCollaboration.jsx';
import { formatProjectEncodingError, localFiles, openProjectFolder, projectFolderDrop } from './archive.js';
import { importArchive } from './importArchive.js';
import { checkRoomDestination, readInvite } from './collaboration.js';
import { accountProjectsEnabled, assignLegacyAccountDraftOwner, createSession, forgetProject, lastProject, liveRoomsEnabled,
  localProjectModified, projects, projectTemplate, readProjectAccountRoom, rememberedRoom, rememberProject, watchProjectCatalog } from './library.js';
import { blueHourTitle } from './sample.js';
import { projectMaps, sameTypesetting, snapshot } from './project.js';
import { importedMainChoice, importedProjectEngine } from './projectImport.js';
import { accountQuotaMessage } from './accountStorageQuota.js';
import { ProjectImportDialog } from './ProjectImportDialog.jsx';
import { InviteScreen, ProjectDialog } from './ProjectDialogs.jsx';
import { OverleafUploadDialog, OverleafWelcome, shouldShowOverleafIntro } from './OverleafImportPanels.jsx';
import { overleafArchivePlan } from './overleafImport.js';
import { publicLatexAccountHref, publicLatexAccountLabel } from './public-entry.js';
import { EditorGuideDialog, editorGuideLabel } from './LatexHelp.jsx';
import { AssistantReview, assistantReviewCopy } from './AssistantReview.jsx';
import { Workbench } from './Workbench.jsx';
import { WordProjectImport } from './WordManuscriptDialog.jsx';
import { isWordManuscript } from './wordManuscriptFormat.js';
import { suggestedTitle, TemplateGallery } from './TemplateGallery.jsx';
import { lessonSlugs } from './lesson-slugs.js';
import { useEditorTourPreference } from './useEditorTourPreference.js';
import { compileRetainedVersion, RetainedCompilerContext } from './useCompile.js';
import { readViewPreferences } from './viewPreferences.js';

const loadAccountProjects = accountProjectsEnabled
  ? createFeatureLoader('AccountProjects', ['default', 'JoinProjectInvitationDialog', 'SharedProjectAccessDialog', 'restoreAccountRoomDraft'],
    () => import('./AccountProjects.jsx'))
  : null;
const pilotEntry = accountProjectsEnabled && /^\/latex-pilot\/(?:index\.html)?$/u.test(location.pathname);

function compileWithoutEditor(draft, signal, onProgress) {
  return compileRetainedVersion(draft, signal, onProgress, readViewPreferences().externalPackages);
}

const projectArchiveMessages = new Map([
  ['The project archive exceeds 97 MiB.', '项目 ZIP 归档超过 97 MiB。'],
  ['The expanded project is too large.', '解压后的项目过大。'],
  ['The bundled template fonts could not be verified.', '无法验证项目包中的模板字体。'],
  ['Could not save the fonts from this ZIP. Keep the ZIP, then enable site storage or free space and try again.',
    '无法保存 ZIP 中的字体。请保留 ZIP，开启站点存储或腾出空间后重试。'],
]);

function hasCurrentDraftAccount(account) {
  return !account?.checkpointOwner || account.generation === localDraftAccountGeneration();
}

async function checkLocalDraftAccount(signal, options) {
  const account = await readLocalDraftAccount(signal, options);
  if (!account) return null;
  function requireCurrentAccount() {
    signal.throwIfAborted();
    if (!hasCurrentDraftAccount(account)) throw new DOMException('The signed-in account changed.', 'AbortError');
  }
  const legacy = new Set();
  for (const item of projects()) {
    if (!privateRoomDraft(item) || item.accountDraftOwner && account.owner) continue;
    const binding = await readProjectAccountRoom(item.id).catch(() => null);
    if (await accountRoomMatchesSession(binding, account.checkpointOwner)) {
      requireCurrentAccount();
      if (account.owner && !item.accountDraftOwner) assignLegacyAccountDraftOwner(item.id, account.owner);
      legacy.add(item.id);
    }
  }
  requireCurrentAccount();
  return { ...account, legacy };
}

function AccountCatalog({ manageTarget, close, openCopy, beginJoin, requireSavedDraft, onSignedOut, draft, persistent, shareDraft, invitation, onJoined, checkProjects, joinedProject,
  directAccess, standalone, onGranted, onAdopted, onInvitationOpened, resumeDraft }) {
  const { t, locale } = useLanguage();
  const [view, setView] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const sharedId = standalone && !directAccess?.guestCommenter && directAccess?.id;
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    // Start the safe metadata read alongside the account UI download. Token
    // redemption and guest comments still require their own entry flows.
    const generation = sharedId && localDraftAccountGeneration();
    const lookup = sharedId && readSharedProject(sharedId, signal, undefined, undefined, () => setRetrying(true))
      .then(project => ({ project, generation }), error => ({ error, generation }));
    Promise.all([loadAccountProjects(signal), lookup]).then(([module, initialLookup]) => {
      if (signal.aborted) return;
      const View = directAccess ? module.SharedProjectAccessDialog : invitation ? module.JoinProjectInvitationDialog : module.default;
      setView({ View, initialLookup });
    }, () => {
      if (!signal.aborted) {
        request.abort();
        setRetrying(false);
        setFailed(true);
      }
    });
    return () => request.abort();
  }, [attempt, Boolean(directAccess), invitation, sharedId]);
  if (view) {
    const { View, initialLookup } = view;
    if (directAccess) return <View access={directAccess} standalone={standalone} initialLookup={initialLookup} onGranted={onGranted} onAdopted={onAdopted}
      openCopy={openCopy} beginJoin={beginJoin} requireSavedDraft={requireSavedDraft} dismiss={close} />;
    if (invitation) return <View invitation={invitation} onJoined={onJoined} checkProjects={checkProjects} dismiss={close} />;
    return <View manageTarget={manageTarget} close={close} openCopy={openCopy} beginJoin={beginJoin} requireSavedDraft={requireSavedDraft} onSignedOut={onSignedOut}
      draft={draft} persistent={persistent} shareDraft={shareDraft} joinedProject={joinedProject} onInvitationOpened={onInvitationOpened}
      resumeDraft={resumeDraft} />;
  }
  if (standalone && !failed) return <BrandWait label={retrying ? accountReadRetryMessage(webLocale(locale).id) : t('正在核对项目访问权限…', 'Checking project access…')}>
    <Button onClick={close}>{t('取消', 'Cancel')}</Button>
  </BrandWait>;
  return <Dialog title={directAccess ? t('共享项目', 'Shared project') : invitation ? t('项目邀请', 'Project invitation') : t('在线项目', 'Online projects')} dismiss={close}>
    {failed ? <>
      <p role="alert">{t('未能加载在线项目。', 'Online projects could not load.')}</p>
      <Button onClick={() => { setFailed(false); setAttempt((value) => value + 1); }}>{t('重试', 'Retry')}</Button>
    </> : <BrandWait label={t('正在打开在线项目…', 'Opening online projects…')} />}
  </Dialog>;
}

// The landing page and the in-editor reader share the same article. Keep
// the text and its links in the page after the workbench has started.
function LandingGuide({ article }) {
  const mount = useRef(null);
  useLayoutEffect(() => {
    mount.current.append(article);
    return () => article.remove();
  }, [article]);
  return <div className="latex-landing-guide" ref={mount} />;
}

export function LatexApp({ onLanguage, entryCopy, editorGuide, theme }) {
  const retainedCompiler = useRef({ workbench: null, standalone: compileWithoutEditor }).current;
  const { t, locale } = useLanguage();
  const localeId = webLocale(locale).id;
  const [invitation, setInvitation] = useState(readInvite);
  // A pending sign-in can leave an invitation in this tab. A fresh local
  // file takes precedence without consuming or cancelling the invitation.
  const [projectInvitation, setProjectInvitation] = useState(() =>
    accountProjectsEnabled && !isLatexFileEntry(new URL(location.href)) ? readProjectInvitation() : null);
  const [directAccess, setDirectAccess] = useState(() => accountProjectsEnabled ? readProjectShare() : null);
  const [joinedProject, setJoinedProject] = useState(null);
  const [session, setSession] = useState(null);
  const [draftAccount, setDraftAccount] = useState(null);
  const [signedOutDraft, setSignedOutDraft] = useState(null);
  const [checkingDraft, setCheckingDraft] = useState(null);
  const [lastDraftAccess, setLastDraftAccess] = useState(null);
  const [restoring, setRestoring] = useState(true);
  const [readingGuide, setReadingGuide] = useState(false);
  const [openRoom, setOpenRoom] = useState(null);
  const [accountRoom, setAccountRoom] = useState(null);
  const [accountRoomResumeId, setAccountRoomResumeId] = useState(null);
  const [waitingRoomRestore, setWaitingRoomRestore] = useState(null);
  const [roomRestoreFailure, setRoomRestoreFailure] = useState(null);
  const [roomRestoreRetries, setRoomRestoreRetries] = useState(0);
  const [pausedReload, setPausedReload] = useState(null);
  const [pausedResume, setPausedResume] = useState(null);
  const [openedCatalog, setCatalog] = useState(null);
  const [templateQuery, setTemplateQuery] = useState('');
  const [projectImport, setProjectImport] = useState(null);
  const [overleafWelcome, setOverleafWelcome] = useState(null);
  const [openingProject, setOpeningProject] = useState(null);
  const [openingLocalDraft, setOpeningLocalDraft] = useState(false);
  const [returnPackage, setReturnPackage] = useState(null);
  const [reportedNotice, setNotice] = useState(null);
  const notice = reportedNotice?.source === 'room-recovery-failed'
    ? { ...reportedNotice, text: roomOverlapMessages(locale).failed } : reportedNotice;
  const [failure, setFailure] = useState('');
  const [lessonRetry, setLessonRetry] = useState(null);
  const [wordLaunch, setWordLaunch] = useState(null);
  const [, update] = useState(0);
  const requestedDraftStorage = useRef(false);
  const [retained, setRetained] = useState();
  function retainLocalDrafts() {
    if (requestedDraftStorage.current || typeof navigator.storage?.persist !== 'function') return;
    requestedDraftStorage.current = true;
    navigator.storage.persist().then(setRetained).catch(() => {});
  }
  const importer = useRef(null);
  const zipOptionsPicker = useRef(null);
  const zipFileNameOptions = useRef(false);
  const overleafPicker = useRef(null);
  const folderPicker = useRef(null);
  const importRead = useRef(null);
  const shareDraft = useRef(null);
  const request = useRef(0);
  const reloadDraft = useRef(null);
  const roomReload = useRef(null);
  const initialRestore = useRef(null);
  const localDraftOpen = useRef(null);
  const importRequest = useRef(0);
  const draftAccountRef = useRef(null);
  const draftAccountRead = useRef(null);
  const localDrafts = projects();
  const currentDraftAccount = hasCurrentDraftAccount(draftAccount) ? draftAccount : null;
  const visibleDrafts = localDrafts.filter(item => allowsLocalDraft(item, currentDraftAccount));
  const sessionEntry = session && localDrafts.find(item => item.id === session.id);
  const openedDraft = session?.localDraftAccess;
  const activeDraft = privateRoomDraft(openedDraft) ? openedDraft : sessionEntry ?? openedDraft;
  const visibleSession = session && allowsLocalDraft(activeDraft, currentDraftAccount) &&
    allowsLocalDraft(sessionEntry, currentDraftAccount) ? session : null;
  const hiddenDraftState = useDraftState(!visibleSession ? session?.draft : undefined);
  const lockedUnsavedDraft = session && !visibleSession && (!session.persistent || hiddenDraftState !== 'saved');
  const awaitingNetwork = Boolean(accountRoomResumeId && accountRoomResumeId === visibleSession?.id &&
    !navigator.onLine && !accountRoom && !waitingRoomRestore && !roomRestoreFailure);
  const disconnectedDraft = Boolean(loadAccountProjects && visibleSession && privateRoomDraft(activeDraft) &&
    !accountRoom && !pausedReload && accountRoomResumeId !== visibleSession.id);
  useLayoutEffect(() => {
    if (disconnectedDraft) return visibleSession.draft?.detachRoom();
  }, [disconnectedDraft, visibleSession]);
  const lockedDraftMessage = t('请使用原账号登录以打开本机协作稿。', 'Sign in to the original account to open its local collaboration draft.');
  const catalog = !restoring && directAccess ? 'direct-share' : projectInvitation && !restoring ? 'account-invitation' : openedCatalog?.kind ?? openedCatalog;
  function showAccountProjects(kind, target) {
    setCatalog(target?.projectId && target.checkpointOwner ? { kind, target } : kind);
  }
  const projectListNotice = reportedNotice?.source === 'project-list-import' || reportedNotice?.source === 'project-list-open';
  const tourEligible = Boolean(visibleSession && openedDraft?.importOrigin !== 'lesson' && !visibleSession.toolLaunch && !pausedReload && !openRoom && !rememberedRoom(visibleSession.id) &&
    !activeDraft?.sharedLinkCopy && !activeDraft?.sharedGuestRoom && !accountRoom?.project.sharedAccess &&
    (!accountRoom || ['owner', 'editor'].includes(accountRoom.project.role)));
  const editorTourPreference = useEditorTourPreference(tourEligible, accountProjectsEnabled);
  const report = (text, error = false, source) => setNotice(text ? { text, error, source } : null);
  const reportRoomRecoveryFailure = () => setNotice({ error: true, source: 'room-recovery-failed' });

  function rememberDraftAccount(account, id) {
    draftAccountRef.current = account;
    setDraftAccount(account);
    // Only a confirmed signed-out response for this draft may start the guest editor.
    setSignedOutDraft(account === null ? id ?? null : null);
    rememberLocalDraftAccount(account, id);
  }

  function canOpenDraft(id) {
    const account = draftAccountRef.current;
    return projects().some(item => item.id === id && allowsLocalDraft(item, hasCurrentDraftAccount(account) ? account : null));
  }

  function clearOrdinaryRoomResume(id) {
    if (!id) return;
    if (reloadDraft.current?.id === id) reloadDraft.current = null;
    clearAccountRoomReloadFor(id);
    setAccountRoomResumeId(current => current === id ? null : current);
    setRoomRestoreFailure(current => current?.id === id ? null : current);
  }

  function rejoinFromLocalDraft({ discardApproval } = {}) {
    const id = visibleSession?.id;
    if (!id || !canOpenDraft(id) || accountRoom || pausedReload || catalog || openingProject || projectImport ||
        reloadDraft.current || roomReload.current) return;
    try { requireSavedAccountDraft(); }
    catch { showDraftRecovery(visibleSession.draft?.snapshot()); return; }
    // An explicit rejoin uses the reload preflight, but only a verified live room can arm the next reload.
    reloadDraft.current = { id, revision: request.current, manual: true, discardApproval };
    setAccountRoomResumeId(id);
    setRoomRestoreFailure(null);
    setRoomRestoreRetries(current => current + 1);
    return true;
  }

  function retryOrdinaryRoomResume() {
    const attempt = roomRestoreFailure;
    if (!attempt || attempt.id !== visibleSession?.id || attempt.revision !== request.current ||
        attempt.id !== accountRoomResumeId || reloadDraft.current || roomReload.current) return;
    if (!isCurrentRoomReload(attempt.id)) return;
    reloadDraft.current = { ...attempt, retry: true };
    setRoomRestoreFailure(null);
    setRoomRestoreRetries(current => current + 1);
  }

  function adoptProject(selected, room, joinedAccountRoom = null, cloudCopyReview, localDraftAccess, compileOnOpen, restoredPause, guestEntry) {
    if (loadAccountProjects && !restoredPause && !guestEntry && (selected !== session || accountRoom !== joinedAccountRoom)) rememberAccountRoomReload(null);
    setAccountRoomResumeId(null);
    setRoomRestoreFailure(null);
    if (accountRoom !== joinedAccountRoom) accountRoom?.leave();
    if (privateRoomDraft(localDraftAccess)) selected.draft?.isolateRoom();
    if (selected !== session) {
      const { title } = snapshot(selected.doc);
      const state = selected.draft?.snapshot();
      const catalogPending = state === 'opening';
      const saved = catalogPending || state !== 'deleted' && (!title || rememberProject(selected.id, title, Boolean(joinedAccountRoom), localDraftAccess));
      setSession({ ...selected, persistent: selected.persistent && saved, catalogPending, cloudCopyReview, localDraftAccess, compileOnOpen });
      if (privateRoomDraft(localDraftAccess)) rememberLocalDraftAccount(draftAccountRef.current, selected.id);
    }
    setLastDraftAccess(guestEntry ? 'locked' : null);
    setOpenRoom(room);
    setAccountRoom(joinedAccountRoom);
    setPausedReload(restoredPause ?? null);
    setPausedResume(null);
    setCatalog(false);
    dismissImport();
    setFailure('');
    setLessonRetry(null);
    if (selected.reviewEvidenceUnavailable) report(selected.reviewEvidence.length ?
      t('随稿证据已打开。此浏览器未能保留证据，请保存原审阅 ZIP。', 'Manuscript evidence is open. Keep the review ZIP because this browser could not retain the evidence.') :
      t('项目已打开。随稿证据无法读取，请核对原审阅 ZIP。', 'The project opened. Check the review ZIP because its manuscript evidence could not be read.'), true);
    else setNotice(null);
  }

  function requireSavedAccountDraft() {
    if (lockedUnsavedDraft) throw Object.assign(new Error(lockedDraftMessage), { code: 'local-draft-locked' });
    if (visibleSession && (!visibleSession.persistent || visibleSession.draft?.snapshot() !== 'saved')) {
      throw Object.assign(new Error('The current local draft has unsaved changes.'), { code: 'local-draft-unsaved' });
    }
  }

  function followPublicAccountLink(event) {
    try { requireSavedAccountDraft(); }
    catch {
      event.preventDefault();
      if (lockedUnsavedDraft) report(lockedDraftMessage, true);
      else showDraftRecovery(visibleSession?.persistent ? visibleSession.draft?.snapshot() : 'unavailable');
    }
  }

  function beginAccountJoin(resuming, expectedCheckpointOwner) {
    requireSavedAccountDraft();
    if (resuming && (resuming !== session || accountRoom)) throw new Error('The current local draft changed.');
    const revision = ++request.current;
    return async (selected, room, signal, releaseJoinCancellation, initialAccount) => {
      if (revision !== request.current || signal.aborted || selected.doc.isDestroyed) return false;
      const sharedGuestRoom = room.project.sharedAccess === true;
      // Restored drafts must recheck their account after synchronization.
      const verify = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      const account = sharedGuestRoom ? null : resuming ? await readLocalDraftAccount(verify, { retryUnavailable: true }) : initialAccount;
      if (expectedCheckpointOwner && account?.checkpointOwner !== expectedCheckpointOwner) return false;
      const accountDraftOwner = await verifyLocalDraftRoom(room.connection.checkpoint, account, verify);
      if (revision !== request.current || verify.aborted || selected.doc.isDestroyed || room.connection.getStatus() !== 'synced') return false;
      if (!sharedGuestRoom) {
        if (!account || !hasCurrentDraftAccount(account)) return false;
        // A verified room join supersedes any background check for this draft.
        draftAccountRead.current?.abort();
        draftAccountRead.current = null;
        const earlier = draftAccountRef.current;
        const legacy = earlier?.checkpointOwner === account.checkpointOwner ? earlier.legacy : undefined;
        rememberDraftAccount({ ...account, legacy: new Set([...(legacy ?? []), selected.id]) }, selected.id);
      }
      // The open draft may already be saving the incoming room deltas after synchronization.
      if (!resuming) requireSavedAccountDraft();
      // The catalog or reload effect can close during the room's first render.
      releaseJoinCancellation();
      adoptProject(selected, null, room, undefined, { id: selected.id, roomJoinedAt: Date.now(), accountDraftOwner, sharedGuestRoom });
      return true;
    };
  }

  function leaveAccountRoom() {
    reloadDraft.current = null;
    roomReload.current?.abort();
    rememberAccountRoomReload(null);
    setAccountRoomResumeId(null);
    setRoomRestoreFailure(null);
    accountRoom?.leave();
    setAccountRoom(null);
    setPausedReload(null);
    setPausedResume(null);
  }

  function invalidateDraftAccount(signedOut = false) {
    draftAccountRead.current?.abort();
    draftAccountRead.current = null;
    ++request.current;
    clearOrdinaryRoomResume(session?.id);
    roomReload.current?.abort();
    rememberDraftAccount(null, signedOut ? session?.id : undefined);
    setReturnPackage(null);
    if (accountRoom && activeDraft?.sharedGuestRoom !== true) leaveAccountRoom();
  }

  function signedOutOfAccount() {
    shareDraft.current = null;
    clearInvitationCreationDraft();
    invalidateDraftAccount(true);
  }

  async function continuePausedDraft() {
    const marker = pausedReload;
    if (!marker || marker.id !== visibleSession?.id || !isCurrentAccountRoomPause(marker) || accountRoom || roomReload.current) return;
    try { requireSavedAccountDraft(); }
    catch { setPausedResume({ issue: 'local-draft-unavailable' }); return; }
    const controller = new AbortController();
    const stopWatching = watchWorkspaceAccountChanges(() => controller.abort());
    const signal = controller.signal;
    const readSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    const revision = request.current;
    roomReload.current = controller;
    setPausedResume({ status: 'waking', startedAt: performance.now() });
    let joined = false;
    let resumeIssue = 'resume-unavailable';
    try {
      const { restoreAccountRoomDraft } = await loadAccountProjects(readSignal);
      joined = await restoreAccountRoomDraft(visibleSession, (draft, owner) => {
        signal.throwIfAborted();
        if (revision !== request.current || !isCurrentAccountRoomPause(marker)) throw new Error('The paused local draft changed.');
        return beginAccountJoin(draft, owner);
      }, signal, { minimumRevision: marker.revision, readSignal });
    } catch (error) {
      if (error?.code === 'room-source-conflict' && !signal.aborted && roomReload.current === controller &&
          isCurrentAccountRoomPause(marker)) leaveAccountRoom();
      else if (error?.code === 'project-recovery-read-only' || error?.code === 'room-full' || error?.code === 'room-busy') resumeIssue = error.code;
    } finally {
      stopWatching();
      if (roomReload.current === controller) {
        roomReload.current = null;
        if (!joined) setPausedResume(signal.aborted ? null : { issue: resumeIssue });
      }
    }
  }

  function showDraftRecovery(state) {
    setCatalog(null);
    dismissImport();
    const message = state === 'deleted' || state === 'unavailable'
      ? t('此标签页已无法保存草稿。请下载草稿 ZIP 保留副本。', 'This tab can no longer save the draft. Download a draft ZIP to keep a copy.')
      : state === 'failed'
        ? t('请重试本机保存后再切换项目。', 'Retry local save before switching projects.')
        : t('请等当前草稿保存完成后重试。', 'Wait for the current draft to finish saving, then try again.');
    report(message, true);
  }

  async function open(id, data, room, onFailure, signal, {
    preserveAccountDraft, cloudCopyRevision, cloudCopyReview, verifyCopyAccess, importOrigin, compileOnOpen, sharedLinkCopy, restoredPause, waitForLocalStorage,
    verifiedDraftAccount, guestEntry, offerStart, toolLaunch,
  } = {}) {
    if (lockedUnsavedDraft) {
      report(lockedDraftMessage, true);
      return false;
    }
    function canOpenSelectedDraft() {
      if (!verifiedDraftAccount) return canOpenDraft(id);
      return hasCurrentDraftAccount(verifiedDraftAccount) &&
        projects().some(item => item.id === id && allowsLocalDraft(item, verifiedDraftAccount));
    }
    if (id && !room && !canOpenSelectedDraft()) return false;
    roomReload.current?.abort();
    const revision = ++request.current;
    const replaced = !preserveAccountDraft && session?.id !== id ? session : null;
    const localDraft = replaced?.persistent ? replaced.draft : null;
    const beforeOpen = localDraft?.snapshot();
    if (beforeOpen === 'failed' || room && (beforeOpen === 'opening' || beforeOpen === 'saving' || beforeOpen === 'retrying')) {
      showDraftRecovery(beforeOpen);
      return false;
    }
    try {
      if (preserveAccountDraft) requireSavedAccountDraft();
      const selected = await createSession(id, await data, { existingOnly: Boolean(id && !room), cloudCopyRevision,
        waitSignal: waitForLocalStorage ? signal : undefined });
      const discardUnadopted = () => {
        selected.close();
        if (!id && selected.persistent) void forgetProject(selected.id).catch(() => {});
      };
      if (revision !== request.current || signal?.aborted) { discardUnadopted(); return false; }
      if (restoredPause) {
        let binding;
        try { binding = await selected.readAccountRoom(); }
        catch { discardUnadopted(); return false; }
        if (!selected.persistent || binding?.projectId !== restoredPause.projectId || !isCurrentAccountRoomPause(restoredPause) ||
            revision !== request.current || signal?.aborted) { discardUnadopted(); return false; }
      }
      if (id && !room && !canOpenSelectedDraft()) { discardUnadopted(); return false; }
      if (preserveAccountDraft) {
        try {
          if (verifyCopyAccess) {
            await verifyCopyAccess();
            if (revision !== request.current || signal?.aborted) { discardUnadopted(); return false; }
          }
          requireSavedAccountDraft();
        }
        catch (error) { discardUnadopted(); throw error; }
      }
      if (id && !room && !projectMaps(selected.doc).settings.has('main')) {
        selected.close();
        throw new Error(t('无法打开本机项目。', 'Could not open the local project.'));
      }
      if (room) {
        try {
          checkRoomDestination({ id: selected.id, server: room.server });
          if (!selected.persistent && projects().some((item) => item.id === selected.id)) {
            throw Object.assign(new Error('The saved room draft could not be opened.'), { code: 'room-draft-unavailable' });
          }
        } catch (failure) { selected.close(); throw failure; }
      }
      const draftState = localDraft?.snapshot();
      const memoryOnly = !localDraft || draftState === 'opening' || draftState === 'deleted' || draftState === 'unavailable';
      if (!memoryOnly && draftState !== 'saved') {
        discardUnadopted();
        showDraftRecovery(draftState);
        return false;
      }
      if (replaced && memoryOnly && !window.confirm(t(
        '当前草稿只保留在此标签页。确定要切换项目吗？你可以取消，继续编辑或先下载草稿 ZIP。',
        'The current draft is only in this tab. Switch projects? Cancel to keep editing or download a project ZIP first.',
      ))) {
        discardUnadopted();
        setCatalog(null);
        dismissImport();
        return false;
      }
      const draftAccess = id && !room ? projects().find(item => item.id === id) :
        importOrigin || sharedLinkCopy ? { importOrigin, sharedLinkCopy } : undefined;
      if (verifiedDraftAccount) {
        if (signal?.aborted || !hasCurrentDraftAccount(verifiedDraftAccount)) { discardUnadopted(); return false; }
        rememberDraftAccount(verifiedDraftAccount, id);
      }
      if (toolLaunch) selected.toolLaunch = toolLaunch;
      adoptProject(selected, room, null, cloudCopyReview, draftAccess, compileOnOpen, restoredPause, guestEntry);
      if (offerStart && !draftAccess?.importOrigin && !draftAccess?.sharedLinkCopy) {
        // Older releases created this project automatically. Offer a choice
        // once without replacing, renaming or removing the local draft.
        const current = snapshot(selected.doc);
        if (current.title === blueHourTitle && !current.folders && !projectMaps(selected.doc).comments.size &&
            sameTypesetting(current, projectTemplate('blue-hour'))) {
          const key = 'strata.latex.blue-hour-choice.v1';
          try {
            if (!localStorage.getItem(key)) {
              showTemplates();
              localStorage.setItem(key, 'shown');
            }
          } catch { /* Storage is optional. Keep the existing draft open. */ }
        }
      }
      if (importOrigin === 'overleaf' && shouldShowOverleafIntro()) setOverleafWelcome(selected.id);
      return true;
    } catch (error) {
      if (revision !== request.current || signal?.aborted) return false;
      if (onFailure) onFailure(error);
      else if (session) report(<FailureMessage failure={error} />, true);
      else setFailure(error.message);
      return false;
    }
  }

  const cancelLocalDraftOpen = useCallback(() => {
    if (!localDraftOpen.current) return;
    localDraftOpen.current.abort();
    localDraftOpen.current = null;
    setOpeningLocalDraft(false);
  }, []);

  const dismissImport = useCallback(() => {
    ++importRequest.current;
    importRead.current?.abort();
    importRead.current = null;
    setProjectImport(null);
    setOpeningProject(null);
  }, []);

  useLayoutEffect(() => {
    if (catalog !== 'projects' && catalog !== 'templates') return;
    return () => {
      cancelLocalDraftOpen();
      // Closing or leaving the picker also cancels a pending file or storage read.
      if (importRead.current) dismissImport();
    };
  }, [catalog, cancelLocalDraftOpen, dismissImport]);

  const canDeleteCurrent = visibleSession?.persistent && !accountRoom && !openRoom && !pausedReload &&
    !privateRoomDraft(activeDraft) && visibleSession.draft?.snapshot() === 'saved';
  async function removeLocalDrafts(ids) {
    if (projectListNotice) report(null);
    const current = visibleSession?.id;
    try {
      if (ids.includes(current)) {
        // Move to a working editor before deleting anything. A failed switch,
        // pending edits or a lost account grant must preserve the draft.
        if (!canDeleteCurrent || !canOpenDraft(current)) return;
        requireSavedAccountDraft();
        const next = visibleDrafts.filter(item => !ids.includes(item.id) && !privateRoomDraft(item))
          .sort((a, b) => (localProjectModified(b.id)?.getTime() ?? 0) - (localProjectModified(a.id)?.getTime() ?? 0))[0];
        const switched = next ? await open(next.id, undefined, null,
          error => report(<FailureMessage failure={error} />, true, 'project-list-open'), AbortSignal.timeout(15_000),
          { waitForLocalStorage: true }) : await open(undefined, projectTemplate('blank'));
        if (!switched) return;
      }
      for (const id of ids) {
        if (canOpenDraft(id)) {
          await forgetProject(id);
          if (id === current) clearOrdinaryRoomResume(id);
        }
      }
    } catch (error) {
      report(<FailureMessage failure={error} />, true, 'project-list-open');
    } finally { update(count => count + 1); }
  }

  function dismissProjectList() {
    cancelLocalDraftOpen();
    setCatalog(null);
  }

  async function openFromProjectList(id) {
    if (id === visibleSession?.id) {
      dismissProjectList();
      return;
    }
    cancelLocalDraftOpen();
    if (importRead.current) dismissImport();
    if (projectListNotice) report(null);
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(15_000);
    const signal = AbortSignal.any([controller.signal, deadline]);
    localDraftOpen.current = controller;
    setOpeningLocalDraft(true);
    try {
      await open(id, undefined, null, (error) => report(error.message, true, 'project-list-open'), signal,
        { waitForLocalStorage: true });
      if (localDraftOpen.current === controller && deadline.aborted && !controller.signal.aborted) {
        report(t('无法打开本机项目。', 'Could not open the local project.'), true, 'project-list-open');
      }
    } finally {
      if (localDraftOpen.current === controller) {
        localDraftOpen.current = null;
        setOpeningLocalDraft(false);
      }
    }
  }

  function showTemplates(query) {
    report(null);
    setTemplateQuery(typeof query === 'string' ? query : '');
    setCatalog('templates');
  }

  async function openLesson(entry, slug, signal) {
    const revision = request.current;
    const retry = { href: entry.href, lesson: new URL('../learn/latex/' + slug + '/', entry).pathname };
    const failed = () => setLessonRetry(retry);
    try {
      // Consume the launch once. A reload must resume the edited draft, not import another copy.
      entry.searchParams.delete('lesson');
      history.replaceState(history.state, '', entry);
      const response = await fetch(retry.lesson + 'project.zip', {
        mode: 'same-origin', credentials: 'omit', redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      });
      if (!response.ok) throw new Error('Lesson ZIP unavailable.');
      const { files, main } = await importArchive(new File([await response.blob()], slug + '.zip'));
      if (main !== 'main.tex') throw new Error('Missing lesson source.');
      if (signal.aborted || revision !== request.current) return;
      const name = slug === 'figures-tables' ? 'Figures and Tables' : slug === 'ai-review' ? 'AI Review'
        : slug.replaceAll('-', ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase());
      const title = suggestedTitle('Lesson · ' + name, projects().filter(item => !privateRoomDraft(item)));
      // Use the same fresh local session as a manual import, never the previous project or room.
      await open(undefined, { title, files, main, engine: importedProjectEngine(files, main) },
        null, failed, signal, { importOrigin: 'lesson', compileOnOpen: true });
    } catch {
      if (!signal.aborted && revision === request.current) failed();
    } finally {
      if (!signal.aborted) setRestoring(false);
    }
  }

  async function openLocal(requestedView, signal = AbortSignal.timeout(30_000)) {
    const entry = new URL(location.href);
    const query = entry.searchParams;
    if (isLatexFileEntry(entry) && !invitation && !projectInvitation && !directAccess && !pilotEntry) {
      const revision = request.current;
      try {
        const file = await takeLatexFile(entry.hash);
        if (signal.aborted || request.current !== revision) return;
        entry.hash = '';
        history.replaceState(history.state, '', entry);
        if (!file) throw new Error();
        if (/\.(zip|tex)$/i.test(file.name)) return await importProject(file, { launchSignal: signal });
        // Always start a local draft. Never append to a restored draft or a shared project.
        const title = suggestedTitle(file.name.replace(/\.[^.]+$/, ''), projects().filter(item => !privateRoomDraft(item)));
        const data = projectTemplate('blank', title);
        const toolLaunch = {};
        if (isWordManuscript(file.name) || /\.pdf$/i.test(file.name)) {
          // Both importers supply the entire body, including the first page.
          data.files[data.main] = '\\documentclass{article}\n\\begin{document}\n\n\\end{document}\n';
          if (isWordManuscript(file.name)) {
            // Do not register a draft or replace the last project until Apply.
            setWordLaunch({ project: data, file });
            return;
          }
          toolLaunch.path = 'appendix.pdf';
          const asset = new File([file], toolLaunch.path, { type: 'application/pdf' });
          Object.assign(data.files, await localFiles([asset], { signal }));
          if (signal.aborted || request.current !== revision) return;
        } else toolLaunch.file = file;
        await open(undefined, data, null, undefined, signal, { toolLaunch });
      } catch {
        if (!signal.aborted && request.current === revision) report(t('无法打开文件', 'Could not open file'), true);
      } finally {
        if (!signal.aborted) setRestoring(false);
      }
      return;
    }
    const lesson = query.get('lesson');
    if (entry.pathname.endsWith('/latex/') && lessonSlugs.includes(lesson) && query.getAll('lesson').length === 1 &&
        !query.has('view') && !query.has('project') && !query.has('account-status') && !query.has('invite-status') &&
        !entry.hash && !invitation && !projectInvitation && !directAccess) {
      return openLesson(entry, lesson, signal);
    }
    // An account-only return needs a stable account dialog, never a project or template picker underneath it.
    if (['export', 'account-closure'].includes(requestedView) && accountProjectsEnabled && !entry.hash && !query.has('project') && !projectInvitation && !directAccess) {
      setRestoring(false);
      return;
    }
    // Directory links open a single action. Never start a live session or upload a draft on arrival.
    const featureView = ['review', 'overleaf', 'collaboration'].includes(requestedView) &&
      query.getAll('view').length === 1 && !entry.hash && !query.has('project') && !query.has('account-status') &&
      !query.has('invite-status') && !invitation && !projectInvitation && !directAccess;
    const sampleRequested = requestedView === 'sample' && query.getAll('view').length === 1 && !entry.hash &&
      !query.has('project') && !query.has('account-status') && !query.has('invite-status') &&
      !pilotEntry && !projectInvitation && !directAccess;
    const view = sampleRequested ? null : requestedView;
    let openSample = sampleRequested;
    if (sampleRequested) {
      // Consume the one-shot intent before local storage work while preserving the draft's history marker.
      query.delete('view');
      try { history.replaceState(history.state, '', entry); }
      catch (error) {
        if (error.name !== 'SecurityError') throw error;
        openSample = false;
      }
    }
    const eligible = loadAccountProjects && !invitation && !projectInvitation && !directAccess?.token;
    const marker = eligible ? accountRoomPausedDraft() : null;
    const sameSharedAddress = Boolean(marker && !directAccess?.guestCommenter && view === 'shared' && directAccess?.id === marker.projectId);
    const draftIntent = accountRoomReloadDraft();
    // A link addresses a cloud project. Never mount the last local editor behind it.
    // A reload in the same tab can reuse its own verified binding, preserving
    // offline edits and idle pauses without creating a second draft on each F5.
    const sharedReload = eligible && draftIntent && directAccess?.id && !directAccess.guestCommenter &&
      (await readProjectAccountRoom(draftIntent).catch(() => null))?.projectId === directAccess.id;
    if (signal.aborted) return;
    if (projectInvitation || (directAccess && !sameSharedAddress && !sharedReload)) {
      setRestoring(false);
      return;
    }
    const restoredPause = marker && (sameSharedAddress || !directAccess && (!view || view === 'account')) ? marker : null;
    const last = sharedReload ? draftIntent : restoredPause?.id ?? lastProject();
    const resumeId = sharedReload || (eligible && !directAccess && !restoredPause && !view && !sampleRequested) ? draftIntent : null;
    const chooseExistingDraft = sampleRequested && !last && Boolean(resumeId || projects().length);
    let opened = false;
    let accountUnavailable = false;
    let guestEntry = false;
    if (last) {
      const entry = projects().find(item => item.id === last);
      const needsAccount = privateRoomDraft(entry) && accountProjectsEnabled;
      const accountChanged = new AbortController();
      const stopWatching = needsAccount ? watchLocalDraftAccount(() => {}, () => {
        rememberDraftAccount(null);
        accountChanged.abort();
      }) : undefined;
      const opening = needsAccount ? AbortSignal.any([signal, accountChanged.signal]) : signal;
      try {
        let verifiedDraftAccount;
        let signedOut = false;
        if (needsAccount && navigator.onLine) {
          const verify = AbortSignal.any([opening, AbortSignal.timeout(10_000)]);
          const openingRevision = request.current;
          try {
            const account = await checkLocalDraftAccount(verify, { retryUnavailable: true });
            if (signal.aborted) return;
            if (openingRevision !== request.current) { setRestoring(false); return; }
            if (!opening.aborted && hasCurrentDraftAccount(account)) {
              signedOut = account === null;
              if (account && allowsLocalDraft(entry, account)) verifiedDraftAccount = account;
              else rememberDraftAccount(account);
            }
          } catch (error) {
            if (signal.aborted) return;
            if (openingRevision !== request.current) { setRestoring(false); return; }
            if (error?.status === 401 || error?.status === 403) {
              signedOut = error.status === 401;
              rememberDraftAccount(null);
            }
            else accountUnavailable = !opening.aborted && error?.name !== 'AbortError';
          }
        } else if (needsAccount) {
          const account = offlineLocalDraftAccount(last);
          if (account) {
            draftAccountRef.current = account;
            setDraftAccount(account);
          }
        }
        const revision = request.current;
        if (!opening.aborted && !accountUnavailable &&
            (verifiedDraftAccount || (!needsAccount || !navigator.onLine) && canOpenDraft(last))) {
          opened = await open(last, undefined, null, undefined, opening, {
            restoredPause, waitForLocalStorage: true, verifiedDraftAccount,
            offerStart: entry?.title === blueHourTitle && !view && !needsAccount && !restoredPause &&
              !resumeId && !invitation && !projectInvitation && !directAccess && !entry.roomJoinedAt,
          });
          if (signal.aborted) return;
          if (request.current > revision + 1) { setRestoring(false); return; }
        }
        if (!opened && signedOut && !session && !view && !directAccess && !projectInvitation && !opening.aborted) {
          // The guest works in a separate local draft. The protected room is still available to its original account.
          guestEntry = await open(undefined, projectTemplate('sample'), undefined, undefined, opening, { guestEntry: true });
          if (signal.aborted) return;
          if (request.current > revision + 1) { setRestoring(false); return; }
          opened = guestEntry;
        }
        if (!opened && needsAccount) setLastDraftAccess(accountUnavailable ? 'unavailable' : 'locked');
      } finally { stopWatching?.(); }
    } else if (openSample && !chooseExistingDraft) {
      const revision = request.current;
      opened = await open(undefined, projectTemplate('sample'), undefined, undefined, signal);
      if (signal.aborted) return;
      if (request.current > revision + 1) { setRestoring(false); return; }
    }
    if (opened && !guestEntry && last && last === resumeId) {
      reloadDraft.current = { id: resumeId, revision: request.current };
      // Keep the verified draft's intent while it waits for the original room.
      rememberAccountRoomReload(resumeId);
      setAccountRoomResumeId(resumeId);
    }
    if (opened && (sameSharedAddress || sharedReload)) setDirectAccess(null);
    setRestoring(false);
    if (!projectInvitation && !restoredPause) {
      if (featureView && view === 'review') setCatalog('assistant-review');
      else if (featureView && view === 'overleaf') showOverleafImport();
      else if (featureView && view === 'collaboration') setCatalog(accountProjectsEnabled ? 'room-account' : 'projects');
      else if (view === 'account' && accountProjectsEnabled || !view && !opened && pilotEntry && !accountUnavailable) setCatalog('account');
      else if (view === 'projects' || chooseExistingDraft) setCatalog('projects');
      else if (!opened && !last || view === 'templates') showTemplates();
    }
    if (featureView || view === 'templates' || view === 'projects') {
      const url = new URL(window.location.href);
      if (url.searchParams.get('view') !== view) return;
      url.searchParams.delete('view');
      try { window.history.replaceState(window.history.state, '', url); }
      catch (error) { if (error.name !== 'SecurityError') throw error; }
    }
  }

  function startLocalRestore() {
    initialRestore.current?.abort();
    const controller = new AbortController();
    initialRestore.current = controller;
    setRestoring(true);
    void openLocal(new URLSearchParams(location.search).get('view'), controller.signal);
  }

  useEffect(() => {
    if (!invitation) startLocalRestore();
    return () => {
      initialRestore.current?.abort();
      roomReload.current?.abort();
      ++request.current;
      importRead.current?.abort();
    };
  }, []);

  function cancelInitialRestore() {
    initialRestore.current?.abort();
    ++request.current;
    setRestoring(false);
  }

  // Leaving a room on an account change must not cancel and restart the
  // check that hid the private draft. Consult the current room on delivery.
  const draftAccountChanged = useEffectEvent(() => invalidateDraftAccount());
  const acceptDraftAccount = useEffectEvent(account => {
    if (account === null) {
      shareDraft.current = null;
      clearInvitationCreationDraft();
    }
    const changed = draftAccountRef.current?.checkpointOwner && draftAccountRef.current.checkpointOwner !== account?.checkpointOwner;
    if (changed) {
      clearOrdinaryRoomResume(session?.id);
      roomReload.current?.abort();
      if (accountRoom && activeDraft?.sharedGuestRoom !== true) leaveAccountRoom();
    }
    rememberDraftAccount(account, session?.id);
  });

  const isolatedEntry = !session && Boolean(directAccess || projectInvitation);
  useEffect(() => {
    if (!accountProjectsEnabled || restoring) return;
    function refresh() {
      if (isolatedEntry || !navigator.onLine || draftAccountRead.current || !projects().some(privateRoomDraft)) return;
      const controller = new AbortController();
      draftAccountRead.current = controller;
      if (session && !draftAccountRef.current && privateRoomDraft(activeDraft)) setCheckingDraft(controller);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      void checkLocalDraftAccount(signal).then(account => {
        if (signal.aborted || !hasCurrentDraftAccount(account)) return;
        acceptDraftAccount(account);
      }, () => {}).finally(() => {
        if (draftAccountRead.current === controller) draftAccountRead.current = null;
        setCheckingDraft(current => current === controller ? null : current);
      });
    }
    const stopWatching = watchLocalDraftAccount(refresh, draftAccountChanged);
    window.addEventListener('online', refresh);
    // A guest editor opened after confirmed sign-out has just checked access.
    // Focus, connectivity and subsequent account events still recheck it.
    const guestEntry = session && lastDraftAccess === 'locked';
    if (!draftAccountRef.current && !guestEntry && lastDraftAccess !== 'unavailable') refresh();
    return () => {
      stopWatching();
      window.removeEventListener('online', refresh);
      draftAccountRead.current?.abort();
      draftAccountRead.current = null;
    };
  }, [restoring, session, lastDraftAccess, isolatedEntry]);

  const openingGuestDraft = Boolean(session && signedOutDraft === session.id && !visibleSession && !lockedUnsavedDraft &&
    privateRoomDraft(activeDraft) && !restoring && !catalog && !openingProject && !projectImport && !accountRoom);
  useEffect(() => {
    if (!openingGuestDraft) return;
    const controller = new AbortController();
    void open(undefined, projectTemplate('sample'), undefined, undefined, controller.signal, { guestEntry: true }).then(opened => {
      if (!opened && !controller.signal.aborted) setSignedOutDraft(null);
    });
    return () => controller.abort();
  }, [openingGuestDraft, session]);

  useEffect(() => {
    if (restoring || !reloadDraft.current) return;
    const { id, revision, retry, manual, discardApproval } = reloadDraft.current;
    reloadDraft.current = null;
    if (id !== visibleSession?.id || !session.persistent || !session.draft ||
        accountRoom || catalog || openingProject || projectImport) {
      discardApproval?.();
      clearOrdinaryRoomResume(id);
      return;
    }
    const controller = new AbortController();
    roomReload.current = controller;
    let started = false;
    let waitTimer;
    let attemptRevision = revision;
    const { signal } = controller;
    const stopWatching = watchWorkspaceAccountChanges(() => {
      clearOrdinaryRoomResume(id);
      controller.abort();
    });
    const stopSaving = session.draft.subscribe(resume);

    function stopWaiting() {
      window.removeEventListener('online', resume);
      stopSaving();
    }

    function finish() {
      clearTimeout(waitTimer);
      if (roomReload.current !== controller) return;
      discardApproval?.();
      stopWaiting();
      stopWatching();
      roomReload.current = null;
      if (manual || signal.aborted && !retry) setAccountRoomResumeId(current => current === id ? null : current);
      setWaitingRoomRestore(current => current?.id === id ? null : current);
    }

    const active = () => roomReload.current === controller && attemptRevision === request.current && !session.doc.isDestroyed;

    function showWaiting() {
      if (waitTimer !== undefined) return;
      const startedAt = performance.now();
      waitTimer = setTimeout(() => {
        if (!active()) return;
        setWaitingRoomRestore({ id, startedAt, cancel: () => {
          if (retry && active()) setRoomRestoreFailure({ id, revision: attemptRevision });
          else clearOrdinaryRoomResume(id);
          controller.abort();
        } });
      }, 400);
    }

    function unavailable(code) {
      clearOrdinaryRoomResume(id);
      if (manual || code === 'history-changed' || code === 'access-lost') setRoomRestoreFailure({ id, revision: attemptRevision, disconnected: true, code });
    }

    async function attempt(readSignal) {
      try {
        if (!manual && !retry && await session.draft.hasLocalRoomEdits(readSignal)) {
          if (active()) clearOrdinaryRoomResume(id);
          return;
        }
        const { restoreAccountRoomDraft } = await loadAccountProjects(readSignal);
        const joined = await restoreAccountRoomDraft(session, (draft, owner) => {
          signal.throwIfAborted();
          if (!active()) throw new Error('The current local draft changed.');
          const adopt = beginAccountJoin(draft, owner);
          attemptRevision = request.current;
          return adopt;
        }, signal, { retryTransient: true, readSignal });
        if (!joined && active()) unavailable();
      } catch (error) {
        if (!active()) return;
        const code = error?.code;
        if (code === 'room-source-conflict') {
          // The source comparison explains the conflict. Keep this draft out of automatic retries.
          clearOrdinaryRoomResume(id);
        } else if (code === 'project-recovery-read-only') {
          clearOrdinaryRoomResume(id);
          report(accountQuotaMessage(code, t), true, 'room-recovery-read-only');
        } else if ((error?.status === 404 && code === 'not-found') ||
            (error?.status === 403 && ['access-denied', 'forbidden'].includes(code))) {
          // A verified project denial differs from a transient or unconfirmed session.
          unavailable('access-lost');
        } else if (manual || [401, 403, 404].includes(error?.status) ||
            ['session-changed', 'session-unverified', 'history-changed', 'access-lost', 'local-draft-locked',
              'frame-too-large', 'project-update-unavailable', 'snapshot-invalid'].includes(code)) {
          unavailable(code);
        } else setRoomRestoreFailure({ id, revision: attemptRevision, code });
      } finally { finish(); }
    }

    function resume() {
      if (started || controller.signal.aborted) return;
      const state = session.draft.snapshot();
      if (revision !== request.current || session.doc.isDestroyed ||
          state !== 'saved' && state !== 'saving' && state !== 'retrying') {
        clearOrdinaryRoomResume(id);
        controller.abort();
        return;
      }
      if (!navigator.onLine || state !== 'saved') return;
      started = true;
      stopWaiting();
      const readSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
      showWaiting();
      void attempt(readSignal);
    }

    controller.signal.addEventListener('abort', finish, { once: true });
    window.addEventListener('online', resume);
    if (retry || manual) showWaiting();
    resume();
    return () => controller.abort();
  }, [restoring, session, catalog, openingProject, projectImport, accountRoom, roomRestoreRetries]);

  useEffect(() => {
    if (!accountProjectsEnabled) return;
    function followInvitation() {
      const explicit = readProjectInvitationFragment();
      if (explicit) {
        setDirectAccess(null);
        setProjectInvitation((current) => ({ ...explicit, opening: (current?.opening ?? 0) + 1 }));
      } else {
        const direct = readProjectShare({ fragmentOnly: true });
        if (direct) {
          setProjectInvitation(null);
          setDirectAccess((current) => ({ ...direct, opening: (current?.opening ?? 0) + 1 }));
        }
      }
    }
    window.addEventListener('hashchange', followInvitation);
    return () => window.removeEventListener('hashchange', followInvitation);
  }, []);

  useEffect(() => {
    if (!editorGuide) return;
    const followGuide = () => setReadingGuide(location.hash === '#' + editorGuide.id);
    followGuide();
    window.addEventListener('hashchange', followGuide);
    return () => window.removeEventListener('hashchange', followGuide);
  }, [editorGuide]);

  function openEditorGuide({ currentTarget }) {
    currentTarget.focus({ preventScroll: true });
    setReadingGuide(true);
  }

  function closeEditorGuide() {
    setReadingGuide(false);
    const url = new URL(location.href);
    if (url.hash === '#' + editorGuide.id) {
      url.hash = '';
      history.replaceState(history.state, '', url);
    }
  }

  useEffect(() => () => accountRoom?.leave(), [accountRoom]);
  useEffect(() => {
    const connection = accountRoom?.connection;
    const checkpoint = connection?.checkpoint;
    if (!checkpoint || !session) return;
    const binding = new AbortController();
    let bindingAttempt;
    let reloadRemembered = false;
    let verifiedOwner;
    function hasRecoveryIssue() {
      const issue = connection.getIssue();
      return issue === 'project-recovery-read-only' || issue === 'frame-too-large';
    }
    function rememberBinding(proof = checkpoint.getCapability()) {
      if (binding.signal.aborted || checkpoint.hasSessionChanged() || !proof?.historyId ||
          !session.persistent || session.draft?.snapshot() === 'deleted') return;
      const previousProof = bindingAttempt?.proof;
      if (previousProof && (proof.checkpointOwner !== previousProof.checkpointOwner || proof.historyId !== previousProof.historyId)) {
        binding.abort();
        return;
      }
      if (connection.getStatus() !== 'synced' || hasRecoveryIssue()) return;
      if (bindingAttempt?.stored) {
        if (!reloadRemembered && !accountRoom.project.sharedAccess) {
          reloadRemembered = true;
          rememberAccountRoomReload(session.id, { consumeAccountEntry: true });
        }
        return;
      }
      // Each verified socket can start one write. A successful write still applies after a same-scope reconnect.
      if (bindingAttempt?.pending || bindingAttempt?.proof === proof) return;
      const attempt = { proof, pending: true, stored: false };
      bindingAttempt = attempt;
      void accountRoomBinding(accountRoom.project.id, proof).then(async (record) => {
        const stored = session.rememberAccountRoom(record, binding.signal);
        if (stored) {
          await stored;
          await session.draft.confirmRoomEdits(binding.signal);
          attempt.stored = true;
        }
      }).catch(() => {}).finally(() => {
        attempt.pending = false;
        rememberBinding();
      });
    }
    function checkShareScope() {
      const proof = checkpoint.getCapability();
      verifiedOwner = proof?.checkpointOwner ?? verifiedOwner;
      if (verifiedOwner && checkpoint.hasSessionChanged()) {
        rememberAccountRoomReload(null);
        binding.abort();
        if (shareDraft.current?.checkpointOwner === verifiedOwner) shareDraft.current = null;
        void openInvitationCreationDraft(verifiedOwner).then((slot) => slot?.clear());
        verifiedOwner = undefined;
      }
      if (checkpoint.getHistoryIssue?.()) binding.abort();
      rememberBinding(proof);
    }
    function checkRecovery() {
      if (connection.getIssue() === 'room-source-conflict') {
        // An automatic reconnect stopped on a conflict. The transport is now
        // closed, so the user's reviewed retry must start from the local draft.
        binding.abort();
        clearAccountRoomReloadFor(session.id);
        setAccountRoom(current => current === accountRoom ? null : current);
        return;
      }
      if (hasRecoveryIssue()) clearAccountRoomReloadFor(session.id);
      else if (connection.getIssue() === 'access-lost') binding.abort();
      else rememberBinding();
    }
    checkShareScope();
    checkRecovery();
    const unsubscribe = checkpoint.subscribe(checkShareScope);
    const unsubscribeStatus = connection.subscribe(checkRecovery);
    function rememberLanguageChange() {
      if (reloadRemembered && !binding.signal.aborted && !checkpoint.hasSessionChanged() &&
          connection.getStatus() === 'synced' && !hasRecoveryIssue() && session.draft.snapshot() === 'saved') {
        rememberRoomLanguageChange(session.id);
      }
    }
    window.addEventListener('pagehide', rememberLanguageChange);
    return () => {
      window.removeEventListener('pagehide', rememberLanguageChange);
      binding.abort();
      unsubscribe();
      unsubscribeStatus();
    };
  }, [accountRoom, session]);
  const closeSession = session?.close;
  useEffect(() => () => closeSession?.(), [closeSession]);

  useEffect(() => {
    if (!session?.catalogPending) return;
    const { doc, id, draft, localDraftAccess } = session;
    function publishAfterSave() {
      const state = draft.snapshot();
      if (!['saved', 'unavailable', 'deleted'].includes(state)) return;
      const { title } = snapshot(doc);
      const persistent = state === 'saved' && rememberProject(id, title, false, localDraftAccess);
      setSession(current => current?.draft === draft ? { ...current, persistent, catalogPending: false } : current);
    }
    const unsubscribe = draft.subscribe(publishAfterSave);
    publishAfterSave();
    return unsubscribe;
  }, [session]);
  useEffect(() => {
    if (catalog !== 'projects' && catalog !== 'templates') return;
    if (catalog === 'projects' && visibleDrafts.length) retainLocalDrafts();
    const refresh = () => update((count) => count + 1);
    const stopWatching = watchProjectCatalog(refresh);
    const draft = session?.draft;
    const stopSaving = draft?.subscribe(() => { if (draft.snapshot() === 'saved') refresh(); });
    return () => { stopWatching(); stopSaving?.(); };
  }, [catalog, session?.draft]);
  useLayoutEffect(() => {
    if (!session) return;
    const { draft, persistent } = session;
    const confirmLeave = (event) => {
      event.preventDefault();
      event.returnValue = true;
    };
    const updateWarning = () => {
      if (persistent && draft?.snapshot() === 'saved') window.removeEventListener('beforeunload', confirmLeave);
      else window.addEventListener('beforeunload', confirmLeave);
    };
    const unsubscribe = draft?.subscribe(updateWarning);
    updateWarning();
    return () => {
      unsubscribe?.();
      window.removeEventListener('beforeunload', confirmLeave);
    };
  }, [session]);
  useEffect(() => {
    if (!reportedNotice || projectListNotice && catalog === 'projects') return;
    const timer = setTimeout(() => setNotice(null), reportedNotice.error ? 11000 : 4200);
    return () => clearTimeout(timer);
  }, [reportedNotice, projectListNotice, catalog]);

  function importPickedProject(event, options) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    retainLocalDrafts();
    void importProject(file, options);
  }

  async function importProject(file, { launchSignal, inspectZip = false, reviewFileNames = false, fromOverleaf = false } = {}) {
    if (!file) return;
    cancelLocalDraftOpen();
    const noticeSource = catalog === 'projects' ? 'project-list-import' : undefined;
    if (notice?.source === 'project-list-import') report(null);
    dismissImport();
    const revision = importRequest.current;
    const projectRequest = request.current;
    const zip = /\.zip$/i.test(file.name);
    if (fromOverleaf && !zip) {
      setProjectImport({ revision, kind: 'zip', fromOverleaf, file, failureText: t('请选择一个 ZIP 文件。', 'Choose one ZIP file.') });
      return;
    }
    // A newer selection can fail before it reaches open(). Keep this request
    // cancelable through createSession so its late result cannot replace the draft.
    const controller = new AbortController();
    importRead.current = controller;
    const signal = launchSignal ? AbortSignal.any([launchSignal, controller.signal]) : controller.signal;
    const latest = () => !signal.aborted && revision === importRequest.current && projectRequest === request.current;
    setOpeningProject({ phase: zip ? 'scan' : 'open' });
    try {
      let data;
      let choice;
      if (zip) {
        const archive = await importArchive(file, { includeChoice: true, restorePublicFonts: true, signal,
          onProgress: (progress) => { if (latest()) setOpeningProject(progress); },
        });
        if (!latest()) return;
        const { alternateFilenameEncoding, ...plan } = archive;
        if (!fromOverleaf && !inspectZip && !reviewFileNames && !alternateFilenameEncoding && receiveReviewArchive(archive)) return;
        if (fromOverleaf || inspectZip || reviewFileNames || alternateFilenameEncoding || plan.bundledFontsInline || !plan.choice.main) {
          setProjectImport({ revision, kind: 'zip', file, plan: fromOverleaf ? overleafArchivePlan(plan) : plan,
            fromOverleaf, reviewFileNames, alternateFilenameEncoding });
          return;
        }
        ({ choice, ...data } = plan);
      } else {
        const files = await localFiles([file], { signal });
        if (!latest()) return;
        choice = importedMainChoice(files);
        if (!choice.paths.length) throw new Error('Choose a project ZIP or a .tex source file.');
        data = { title: file.name.replace(/\.tex$/i, ''), files, main: choice.main };
      }
      if (choice.main) {
        setOpeningProject({ phase: 'open' });
        await open(undefined, { ...data, engine: data.engine || importedProjectEngine(data.files, choice.main) },
          undefined, undefined, signal, launchSignal ? { toolLaunch: {}, compileOnOpen: true } : undefined);
      }
      else setProjectImport({ revision, kind: 'project', plan: { ...data, choice } });
    } catch (error) {
      if (latest()) {
        if (zip && (fromOverleaf || inspectZip || reviewFileNames || error.alternateFilenameEncoding || error.code === 'project-bibtex-encoding' || error.code === 'zip-no-source')) {
          setProjectImport({ revision, kind: 'zip', file, failure: error, fromOverleaf, reviewFileNames,
            alternateFilenameEncoding: error.alternateFilenameEncoding,
            failureText: projectArchiveMessages.has(error.message) ? t(projectArchiveMessages.get(error.message), error.message) : undefined });
        } else {
          const message = formatProjectEncodingError(error, t) ??
            t(projectArchiveMessages.get(error.message) ?? error.message, error.message);
          report(message, true, noticeSource);
        }
      }
    } finally {
      if (revision === importRequest.current) setOpeningProject(null);
    }
  }

  function receiveReviewArchive(archive) {
    if (archive.exchange?.kind !== 'response' || !visibleSession || !canOpenDraft(visibleSession.id)) return false;
    dismissImport();
    setCatalog(false);
    setReturnPackage({ project: session.id, archive });
    return true;
  }

  async function reviewZipEncoding(encoding, bibtexEncoding = projectImport?.bibtexEncoding) {
    if (projectImport?.kind !== 'zip' || projectImport.progress || projectImport.revision !== importRequest.current) return;
    const { revision, file, reviewFileNames, fromOverleaf } = projectImport;
    const projectRequest = request.current;
    importRead.current?.abort();
    const controller = new AbortController();
    importRead.current = controller;
    const latest = () => !controller.signal.aborted && revision === importRequest.current && projectRequest === request.current;
    const intake = { revision, kind: 'zip', file, encoding, bibtexEncoding, reviewFileNames, fromOverleaf };
    setProjectImport({ ...intake, progress: { phase: 'scan' } });
    try {
      const plan = await importArchive(file, { includeChoice: true, filenameEncoding: encoding || undefined, bibtexEncoding,
        restorePublicFonts: true, signal: controller.signal,
        onProgress: (progress) => { if (latest()) setProjectImport({ ...intake, progress }); },
      });
      if (latest()) setProjectImport({ ...intake, plan: fromOverleaf ? overleafArchivePlan(plan) : plan });
    } catch (failure) {
      if (latest()) setProjectImport({ ...intake, failure });
    }
  }

  async function importFolder(input, { bibtexEncoding } = {}) {
    cancelLocalDraftOpen();
    dismissImport();
    const controller = new AbortController();
    importRead.current = controller;
    const revision = importRequest.current;
    const projectRequest = request.current;
    const latest = () => importRead.current === controller && revision === importRequest.current && projectRequest === request.current;
    setProjectImport({ revision, kind: 'folder' });
    try {
      const plan = await openProjectFolder(input, controller.signal, { bibtexEncoding });
      if (latest()) setProjectImport({ revision, kind: 'folder', plan });
    } catch (error) {
      if (latest()) setProjectImport({ revision, kind: 'folder', input, failure: error });
    }
  }

  function allowProjectDrop(event) {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault();
  }

  function dropProject(event) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    if (restoring || openingProject) return;
    const folder = projectFolderDrop(event.dataTransfer);
    if (folder) {
      void importFolder(folder);
      return;
    }
    const [file, extra] = event.dataTransfer.files;
    if (file && !extra && /\.(zip|tex)$/i.test(file.name)) void importProject(file);
    else if (file) report(t('请拖入一个 ZIP、.tex 文件或项目文件夹。', 'Drop one ZIP, .tex file, or project folder.'), true);
  }

  function clearInvite() {
    history.replaceState(null, '', location.pathname + location.search);
    setInvitation(null);
  }

  function joinInvitation(invite, name, signal) {
    if (!liveRoomsEnabled) return false;
    return open(invite.id, undefined, { server: invite.server, name }, (failure) => { throw failure; }, signal);
  }

  function finishProjectInvitation(joined, { openProjects = false } = {}) {
    if (!matchesProjectInvitationFragment(projectInvitation.token)) return;
    clearProjectInvitation();
    setProjectInvitation(null);
    if (joined || openProjects) {
      setJoinedProject(joined);
      setCatalog('account');
    } else if (!session) showTemplates();
    else setCatalog(null);
  }

  function invitationOpened(receipt, project) {
    setJoinedProject((current) => current === receipt ? null : current);
    const message = receipt.status === 'already-member' ? t('你已拥有此项目的访问权限。', 'You already have access to this project.')
      : t('已加入项目。', 'You joined the project.');
    report(<>{message}{project.title && project.title !== project.id && <> <bdi>{project.title}</bdi></>}</>);
  }

  function openCloudCopy(project) {
    setJoinedProject({ projectId: project.id, status: 'cloud-copy' });
    setCatalog('room-account');
  }

  function finishDirectShare(adopted) {
    setDirectAccess(null);
    if (!adopted) setProjectShareAddress(null);
    if (adopted || session) setCatalog(null);
    else showTemplates();
  }

  const openSharedProject = accountProjectsEnabled ? () => setDirectAccess({}) : undefined;

  if (invitation && !visibleSession) return <InviteScreen invitation={invitation} onDismiss={() => { clearInvite(); void openLocal(); }}
    onJoin={async (invite, name, signal) => {
      if (await joinInvitation(invite, name, signal)) clearInvite();
    }} />;
  const chooseFolder = 'webkitdirectory' in HTMLInputElement.prototype ? () => folderPicker.current?.click() : undefined;
  const chooseProjectFile = () => importer.current?.click();
  function chooseTemplateZip(reviewFileNames = false) {
    zipFileNameOptions.current = reviewFileNames;
    zipOptionsPicker.current?.click();
  }
  const chooseZipWithOptions = () => chooseTemplateZip(true);
  const chooseOverleafZip = () => overleafPicker.current?.click();
  function showOverleafImport() {
    dismissImport();
    setProjectImport({ revision: importRequest.current, kind: 'overleaf-upload' });
  }
  const accountCatalogOpen = catalog === 'account' || catalog === 'room-account';
  // Restore chooses between the gallery, editor and landing page. Mount
  // the account control only at its destination to avoid a discarded read.
  const checkingAccess = checkingDraft && session && !visibleSession && !lockedUnsavedDraft && !catalog &&
    !projectImport && !openingProject && !restoring;
  const welcomeAccount = accountProjectsEnabled && !restoring && !checkingAccess && !openingGuestDraft && <WorkspaceAccount onProjects={target => showAccountProjects('account', target)} onSignedOut={signedOutOfAccount} />;
  const publicAccountLink = entryCopy && {
    href: publicLatexAccountHref(localeId),
    label: publicLatexAccountLabel(localeId, t('在线项目', 'Online projects')),
    onClick: followPublicAccountLink,
  };
  const publicLinks = (entryCopy || openSharedProject) && <div className="latex-landing-links">
    {editorGuide && <button type="button" className="latex-link-button" aria-haspopup="dialog" onClick={openEditorGuide}>
      {editorGuideLabel(locale)}
    </button>}
    {openSharedProject ? <Button onClick={openSharedProject}>{t('打开共享项目', 'Open shared project')}</Button>
      : <a href={publicAccountLink.href} rel="nofollow">{publicAccountLink.label}</a>}
    {entryCopy && accountProjectsEnabled && <>
      <button type="button" className="latex-link-button" aria-haspopup="dialog" onClick={() => setCatalog('assistant-review')}>{assistantReviewCopy(locale).review}</button>
      <button type="button" className="latex-link-button" aria-haspopup="dialog" onClick={() => setCatalog('room-account')}>{t('实时协作', 'Live collaboration')}</button>
    </>}
    {entryCopy && <a href="../learn/latex/" hrefLang="en">{learnLabels[localeId]}</a>}
    {entryCopy && <a href={'../' + mcpGuidePath} lang="en" hrefLang="en">{mcpGuideLabel(localeId)}</a>}
    {entryCopy && <a href={'../' + privacyPolicyPath} hrefLang="en">{privacyPolicyLabel(localeId)}</a>}
    {entryCopy && publicInfoLabels(localeId).map(({ path, label }) =>
      <a key={path} href={'../' + path} hrefLang="en">{label}</a>)}
  </div>;
  const importActivity = openingProject && <BrandWait {...openingProject}
    label={openingProject.phase === 'open' ? t('正在打开本机项目…', 'Opening local project…')
      : t('正在读取项目压缩包…', 'Reading project ZIP…')} />;
  const sharedEntry = loadAccountProjects && catalog === 'direct-share' &&
    <AccountCatalog key={directAccess.opening ?? 0} standalone={!session} directAccess={directAccess}
      onGranted={(id, guestCheckpoint) => {
        setProjectShareAddress(id, Boolean(guestCheckpoint));
        setDirectAccess(current => ({ id, guestCommenter: Boolean(guestCheckpoint), guestCheckpoint, opening: (current?.opening ?? 0) + 1 }));
      }}
      onAdopted={() => finishDirectShare(true)} close={() => finishDirectShare(false)}
      beginJoin={beginAccountJoin} requireSavedDraft={requireSavedAccountDraft}
      openCopy={(data, cloudCopyRevision, onFailure, signal) => open(undefined, data, undefined, onFailure, signal,
        { preserveAccountDraft: true, cloudCopyRevision, sharedLinkCopy: true })} />;
  return <RetainedCompilerContext.Provider value={retainedCompiler}>
    {visibleSession ? <>
      {pausedReload?.id === visibleSession.id && !accountRoom &&
        <PausedCollaboration {...pausedResume} resume={continuePausedDraft} leave={leaveAccountRoom}
          openAccountProjects={() => setCatalog('room-account')} />}
      {!accountRoom && !pausedReload && !catalog && (waitingRoomRestore?.id === visibleSession.id
        ? <PausedCollaboration status="waking" startedAt={waitingRoomRestore.startedAt} cancel={waitingRoomRestore.cancel} />
        : roomRestoreFailure?.id === visibleSession.id && !roomRestoreFailure.disconnected && roomRestoreFailure.revision === request.current &&
          <PausedCollaboration status="offline" issue={['room-full', 'room-busy'].includes(roomRestoreFailure.code) ? roomRestoreFailure.code : 'room-resume-unavailable'}
            resume={retryOrdinaryRoomResume} />)}
      <Workbench key={visibleSession.id} session={visibleSession} initialRoom={openRoom} report={report} notice={notice}
      reportRoomRecoveryFailure={reportRoomRecoveryFailure} openingProject={Boolean(openingProject)} importActivity={!catalog && importActivity}
      onRejoinRoom={rejoinFromLocalDraft}
      roomRejoinNotice={!directAccess && !projectInvitation && (disconnectedDraft || awaitingNetwork) && <RoomRejoinNotice draft={visibleSession}
        checkpointOwner={currentDraftAccount?.checkpointOwner} awaitingNetwork={awaitingNetwork}
        resume={rejoinFromLocalDraft} openProjects={() => setCatalog('room-account')}
        failure={roomRestoreFailure?.id === visibleSession.id && roomRestoreFailure.disconnected ? roomRestoreFailure : null}
        stayLocal={leaveAccountRoom} />}
      guestDraftNotice={lastDraftAccess === 'locked' && !currentDraftAccount ? lockedDraftMessage : undefined}
      editorTourPreference={editorTourPreference}
      openEditorGuide={editorGuide ? openEditorGuide : undefined}
      editorTourBlocked={Boolean(restoring || readingGuide || catalog || projectImport || openingProject || overleafWelcome === visibleSession.id)}
      accountRoom={accountRoom} shareDraft={shareDraft} onLeaveAccountRoom={leaveAccountRoom} onSignedOut={signedOutOfAccount} accountCatalogOpen={accountCatalogOpen}
      accountRoomResume={accountRoomResumeId === visibleSession.id}
      accountRecoveryReadOnly={pausedResume?.issue === 'project-recovery-read-only' || notice?.source === 'room-recovery-read-only'}
      onOpenRoomAccountProjects={target => showAccountProjects('room-account', target)} onOpenCloudCopy={openCloudCopy}
      onImport={importProject} onChooseProjectFile={chooseProjectFile} onImportOverleaf={showOverleafImport} onImportFolder={importFolder} openCopy={(data) => open(undefined, data)} onProjects={() => setCatalog('projects')}
      onJoinRoom={joinInvitation}
      returned={returnPackage?.project === visibleSession.id ? returnPackage.archive : null} readReturn={() => setReturnPackage(null)}
      onNewProject={showTemplates} onLanguage={onLanguage} theme={theme} />
      </> : sharedEntry ? <main className="latex-landing">{sharedEntry}</main> : <>
      {welcomeAccount && catalog !== 'templates' && <header className="latex-account-entry">{welcomeAccount}</header>}
      <main className="latex-landing" onDragOver={allowProjectDrop} onDrop={dropProject}>
      {restoring ? <BrandWait label={isolatedEntry ? t('正在核对项目访问权限…', 'Checking project access…')
        : t('正在打开本机项目…', 'Opening local project…')}>
        <Button onClick={cancelInitialRestore}>{t('取消', 'Cancel')}</Button>
      </BrandWait> : checkingAccess ? <BrandWait label={t('正在核对项目访问权限…', 'Checking project access…')}>
        <Button onClick={() => checkingDraft.abort()}>{t('取消', 'Cancel')}</Button>
      </BrandWait> : openingGuestDraft ? <BrandWait label={t('正在打开本机项目…', 'Opening local project…')} /> : <>
        <h1>{entryCopy?.heading ?? `${t('LaTeX 工作台', 'LaTeX workbench')} · ${siteName}`}</h1>
        {entryCopy && <div className="latex-landing-intro">
          <p>{entryCopy.summary}</p><p>{entryCopy.access}</p>
          {catalog !== 'templates' && catalog !== 'projects' && publicLinks}
        </div>}
        {(notice?.error || failure) && <p role="alert">{notice?.error ? notice.text : failure}</p>}
        {lessonRetry && <>
          <p role="alert">{t('无法打开本机项目。', 'Could not open the local project.')}</p>
          <Button onClick={() => location.replace(lessonRetry.href)}>{t('重试', 'Retry')}</Button>
          <a lang="en" href={lessonRetry.lesson}>Back to the lesson</a>
        </>}
        {lastDraftAccess === 'unavailable' && <>
          <p role="status">{t('账号服务暂时不可用，请重试。', 'The account service is temporarily unavailable. Try again.')}</p>
          <Button onClick={startLocalRestore}>{t('重试', 'Retry')}</Button>
        </>}
        {(lastDraftAccess === 'locked' || session && !visibleSession) && <p role="status">{lockedDraftMessage}</p>}
        <Button variant="primary" onClick={showTemplates}>{t('新建项目', 'New project')}</Button>
        <Button onClick={chooseProjectFile}>{t('打开 ZIP / .tex', 'Open ZIP / .tex')}</Button>
        {!catalog && importActivity}
        {(visibleDrafts.length > 0 || lastDraftAccess || session && !visibleSession) && <Button onClick={() => setCatalog('projects')}>{t('LaTeX 项目', 'LaTeX projects')}</Button>}
        {accountProjectsEnabled && <Button onClick={() => setCatalog('account')}>{t('在线项目', 'Online projects')}</Button>}
        {openSharedProject && <Button onClick={openSharedProject}>{t('打开共享项目', 'Open shared project')}</Button>}
      </>}
      </main>
      {!restoring && editorGuide && !readingGuide && <LandingGuide article={editorGuide} />}
    </>}
    {wordLaunch && <WordProjectImport {...wordLaunch} externalPackages={readViewPreferences().externalPackages}
      dismiss={() => setWordLaunch(null)} create={(plan, verified, selected, fail) => {
        const title = suggestedTitle(selected.name.replace(/\.docx$/i, '') || plan.draft.title, projects().filter(item => !privateRoomDraft(item)));
        return open(undefined, { ...plan.draft, title }, null, fail, undefined, { toolLaunch: { verified }, compileOnOpen: true });
      }} />}
    <input ref={importer} type="file" className="sr-only latex-project-picker" tabIndex={-1} accept=".zip,.tex" aria-label={t('选择 LaTeX 项目', 'Choose LaTeX project')}
      onChange={importPickedProject} />
    <input ref={zipOptionsPicker} type="file" className="sr-only latex-project-picker" tabIndex={-1} accept=".zip"
      aria-label={t('按文件名选项打开 ZIP', 'Open ZIP with file name options')}
      onChange={(event) => importPickedProject(event, { inspectZip: true, reviewFileNames: zipFileNameOptions.current })} />
    <input ref={overleafPicker} type="file" className="sr-only latex-project-picker" tabIndex={-1} accept=".zip"
      aria-label={t('选择 Overleaf 源码 ZIP', 'Choose Overleaf source ZIP')}
      onChange={(event) => importPickedProject(event, { fromOverleaf: true })} />
    {chooseFolder && <input ref={folderPicker} type="file" webkitdirectory="" multiple className="sr-only latex-project-picker" tabIndex={-1}
      aria-label={t('选择要打开的目录', 'Select project directory')} onChange={(event) => {
        const files = Array.from(event.currentTarget.files);
        event.currentTarget.value = '';
        if (files.length) void importFolder({ files });
      }} />}
    {catalog === 'projects' && <ProjectDialog current={visibleSession && snapshot(visibleSession.doc).title} rename={(value) => {
      if (!visibleSession) return;
      const deletedLocalCopy = visibleSession.draft?.snapshot() === 'deleted' && !accountRoom && !openRoom &&
        !privateRoomDraft(visibleSession.localDraftAccess);
      if (!deletedLocalCopy && !canOpenDraft(visibleSession.id)) return;
      projectMaps(visibleSession.doc).settings.set('title', value);
      update((count) => count + 1);
    }} id={visibleSession?.id} items={visibleDrafts} dismiss={dismissProjectList}
      lockedDraftNotice={accountProjectsEnabled && !currentDraftAccount && localDrafts.some(privateRoomDraft) ? lockedDraftMessage : null}
      choose={openFromProjectList}
      newProject={showTemplates}
      importZip={chooseProjectFile} openZipWithOptions={chooseZipWithOptions} openFolder={chooseFolder}
      importActivity={openingLocalDraft ? <BrandWait label={t('正在打开本机项目…', 'Opening local project…')} /> : importActivity}
      importError={projectListNotice ? notice.text : undefined}
      openAccountProjects={accountProjectsEnabled ? () => setCatalog('account') : undefined}
      openSharedProject={openSharedProject}
      publicAccountLink={publicAccountLink}
      canDeleteCurrent={canDeleteCurrent} retained={retained} remove={removeLocalDrafts} />}
    {loadAccountProjects && catalog === 'account-invitation' && <AccountCatalog key={projectInvitation.opening ?? 0} invitation={projectInvitation}
      onJoined={(receipt, checkpointOwner) => finishProjectInvitation({ ...receipt, checkpointOwner })}
      checkProjects={() => finishProjectInvitation(null, { openProjects: true })}
      close={() => finishProjectInvitation(null)} />}
    {visibleSession && sharedEntry}
    {catalog === 'assistant-review' && <AssistantReview dismiss={() => setCatalog(null)}
      openProjects={accountProjectsEnabled ? () => setCatalog('room-account') : undefined} />}
    {loadAccountProjects && accountCatalogOpen && <AccountCatalog manageTarget={openedCatalog?.target} joinedProject={joinedProject} close={reason => {
      setJoinedProject(null);
      const conflict = reason === 'room-source-conflict';
      if (conflict) clearOrdinaryRoomResume(visibleSession?.id);
      setCatalog(conflict || catalog === 'room-account' ? null : 'projects');
    }}
      beginJoin={beginAccountJoin} onSignedOut={signedOutOfAccount}
      onInvitationOpened={invitationOpened}
      draft={visibleSession?.draft} persistent={!visibleSession || visibleSession.persistent} shareDraft={shareDraft}
      resumeDraft={!accountRoom && visibleSession?.persistent ? visibleSession : null}
      requireSavedDraft={requireSavedAccountDraft}
      openCopy={(data, cloudCopyRevision, onFailure, signal, cloudCopyReview, verifyCopyAccess) => open(undefined, data, undefined, onFailure, signal,
        { preserveAccountDraft: true, cloudCopyRevision, cloudCopyReview, verifyCopyAccess })} />}
    {catalog === 'templates' && <TemplateGallery drafts={visibleDrafts} initialQuery={templateQuery} dismiss={() => setCatalog(null)}
      importZip={chooseProjectFile} openZipWithOptions={chooseZipWithOptions} openFolder={chooseFolder}
      importTemplateZip={() => chooseTemplateZip(false)} importOverleaf={showOverleafImport} importActivity={importActivity}
      publicLinks={!visibleSession && publicLinks} accountControl={!visibleSession && welcomeAccount}
      onDragOver={allowProjectDrop} onDrop={dropProject}
      error={notice?.error ? notice.text : !visibleSession ? failure : ''} onLanguage={!visibleSession ? onLanguage : undefined}
      create={(kind, title) => {
        retainLocalDrafts();
        return open(undefined, projectTemplate(kind, title));
      }} />}
    {projectImport?.kind === 'overleaf-upload' && <OverleafUploadDialog choose={chooseOverleafZip}
      importFile={(file) => importProject(file, { fromOverleaf: true })} dismiss={dismissImport} />}
    {projectImport && projectImport.kind !== 'overleaf-upload' && <ProjectImportDialog key={projectImport.revision} intake={projectImport}
      choose={projectImport.kind === 'folder' ? chooseFolder
        : projectImport.fromOverleaf ? chooseOverleafZip
          : projectImport.kind === 'zip' ? () => chooseTemplateZip(projectImport.reviewFileNames) : chooseProjectFile} dismiss={dismissImport}
      reviewZipEncoding={reviewZipEncoding}
      readLegacyBibliography={() => {
        if (projectImport.kind === 'folder') return importFolder(projectImport.input, { bibtexEncoding: 'windows-1252' });
        return reviewZipEncoding(projectImport.encoding, 'windows-1252');
      }}
      confirm={(data, onFailure, { compileOnOpen } = {}) => {
        if (projectImport.revision !== importRequest.current) return false;
        const importOrigin = projectImport.fromOverleaf ? 'overleaf' : undefined;
        if (!importOrigin && projectImport.kind === 'zip' && receiveReviewArchive(data)) return true;
        retainLocalDrafts();
        return open(undefined, data, undefined, onFailure, importRead.current?.signal, { importOrigin, compileOnOpen });
      }} />}
    {overleafWelcome && overleafWelcome === visibleSession?.id && <OverleafWelcome dismiss={() => setOverleafWelcome(null)} />}
    {!restoring && editorGuide && readingGuide && <EditorGuideDialog article={editorGuide} dismiss={closeEditorGuide} />}
  </RetainedCompilerContext.Provider>;
}
