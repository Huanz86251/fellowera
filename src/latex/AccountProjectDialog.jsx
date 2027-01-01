import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Cloud, Copy, LogIn, LogOut, MessageSquareText, Plug, RefreshCw, Trash2, UserPlus } from 'lucide-react';
import { AccountEmailForm, AccountSignInOptions } from '../app/WorkspaceAccount.jsx';
import { projectAccessCopy } from '../app/projectAccessCopy.js';
import { webLocale } from '../app/web-locales.js';
import { accountReadRetryMessage } from '../shared/account-retry.js';
import { copyText } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, useFocusRequest } from '../shared/ui.jsx';
import { canLeaveProject, canReviewNamedCommenterProject, leaveSharedProject, projectRoleName } from './accountProjectSharing.js';
import { pausedRoomMessages, roomAccessPendingSave, roomDraftResumeUnavailable, roomHistoryChanged } from './accountRoomCopy.js';
import { useDraftState } from './DraftSaveNotice.jsx';
import { previewCloudProjectDeletion } from './accountProjectDeletion.js';
import { isCheckpointOwner } from './accountCheckpoint.js';
import { AccountSavedVersions, WorkingDraftDownload } from './AccountSavedVersions.jsx';
import { RetainedCompilerContext } from './useCompile.js';
import { AccountStorageQuota, useAccountStorageQuota } from './AccountStorageQuota.jsx';
import { accountQuotaMessage } from './accountStorageQuota.js';
import { ProjectTransferButton, ProjectTransferDialog } from './ProjectTransfer.jsx';
import ProjectCatalog from './ProjectCatalog.jsx';
import leaveStrings from './project-leave-copy.json' with { type: 'json' };
import './account-project-dialog.css';

function AccountStorage({ id, projectId, checkpointOwner, storage, dates, disabled, release, changeRetention, deleteProject, transfer, quotaActive }) {
  const { t, formatNumber } = useLanguage();
  const retainedCompiler = useContext(RetainedCompilerContext);
  const compileSavedVersion = retainedCompiler && ((draft, signal, onProgress) =>
    (retainedCompiler.workbench ?? retainedCompiler.standalone)(draft, signal, onProgress));
  const [confirmation, setConfirmation] = useState(null);
  const [versionsKey, setVersionsKey] = useState(0);
  const [review, focusReview] = useFocusRequest();
  const [retentionAction, focusRetentionAction] = useFocusRequest();
  const warning = useId();
  const retentionWarning = useId();
  const { usedBytes, limitBytes, olderVersion, released, retention, retentionConflict, projectUsage } = storage;
  const preview = retention?.preview;
  const reviewingRelease = Boolean(confirmation?.snapshotId && olderVersion?.snapshotId === confirmation.snapshotId);
  const reviewingRetention = confirmation?.enableRetention === true && retention?.enabled === false &&
    confirmation.previewToken === preview?.token;
  const values = olderVersion && { revision: formatNumber(olderVersion.revision), bytes: formatNumber(olderVersion.byteLength) };

  function reviewRelease(next) {
    setConfirmation(next ? { snapshotId: olderVersion.snapshotId } : null);
    focusReview();
  }

  function confirmRelease() {
    setConfirmation(null);
    setVersionsKey(key => key + 1);
    return release(confirmation.snapshotId);
  }

  function reviewRetention(next) {
    setConfirmation(next ? { enableRetention: true, previewToken: preview?.token } : null);
    focusRetentionAction();
  }

  async function saveRetention(enabled) {
    const focused = document.activeElement;
    setConfirmation(null);
    if (enabled) setVersionsKey(key => key + 1);
    await changeRetention({ enabled, ...(enabled && preview && { previewToken: preview.token }) });
    if (document.activeElement === document.body || document.activeElement === focused) focusRetentionAction();
  }

  return <section id={id} className="latex-account-storage" aria-label={t('云端存储', 'Cloud storage')}>
    {!quotaActive && <p role="status">{t('此账户的项目已使用 {used} / {limit} 字节。', 'Projects owned by this account use {used} of {limit} bytes.',
      { used: formatNumber(usedBytes), limit: formatNumber(limitBytes) })}</p>}
    {projectUsage && <p>{t('此项目保留 {count} 个已保存版本，共占用 {bytes} 字节。', 'This project’s saved versions ({count}) use {bytes} bytes.', {
      count: formatNumber(projectUsage.retainedVersions), bytes: formatNumber(projectUsage.retainedBytes),
    })}{projectUsage.workingDraftBytes > 0 && <> {t('自动保存的工作稿占用 {bytes} 字节。', 'The autosaved working draft uses {bytes} bytes.', {
      bytes: formatNumber(projectUsage.workingDraftBytes),
    })}</>}</p>}
    {storage.draftExportRevision && isCheckpointOwner(checkpointOwner) && !reviewingRelease && !reviewingRetention &&
      <WorkingDraftDownload key={projectId + ':' + checkpointOwner + ':' + storage.draftExportRevision}
        projectId={projectId} checkpointOwner={checkpointOwner} revision={storage.draftExportRevision} disabled={disabled} />}
    {released && <p role="status">{t('已更新云端存储。', 'Cloud storage updated.')}</p>}
    {retentionConflict && <p role="status">{t('可清理的版本已变化。请核对最新信息后重新确认。',
      'The versions eligible for cleanup changed. Review the new information before confirming again.')}</p>}
    {retention && changeRetention && !reviewingRelease && <>
      <p><strong>{t('自动清理旧版本', 'Automatic version cleanup')}</strong></p>
      <p>{t('保留最近 {count} 个已保存版本（包括当前版本），以及仍供审阅或草稿使用的旧版本。',
        'Keeps the {count} latest saved versions, including the current one, and any older versions needed for active reviews or drafts.',
        { count: formatNumber(retention.keepVersions) })}</p>
      {reviewingRetention ? <>
        {preview?.count > 0 && <p>{quotaActive ? t('本次将清理 {count} 个旧版本。可刷新账户用量以核对当前计量。',
          '{count} versions will be removed. Refresh account usage to check how much storage is counted.',
          { count: formatNumber(preview.count) })
          : t('本次将清理 {count} 个旧版本，释放 {bytes} 字节。',
            '{count} to remove now · {bytes} bytes to free', { count: formatNumber(preview.count), bytes: formatNumber(preview.byteLength) })}</p>}
        <p id={retentionWarning}>{t('清理后，旧版源码无法恢复，已结束的审阅可能无法打开原版源码。讨论和证据回执会保留。',
          'Removed source versions cannot be recovered. Completed reviews may lose their original source previews. Discussions and evidence receipts are kept.')}</p>
        <div className="latex-account-project-actions">
          <Button ref={retentionAction} disabled={disabled} onClick={() => reviewRetention(false)}>{t('取消', 'Cancel')}</Button>
          <Button variant={preview?.count > 0 ? 'danger' : 'primary'} disabled={disabled} aria-describedby={retentionWarning}
            onClick={() => void saveRetention(true)}>{t('开启自动清理', 'Enable automatic cleanup')}</Button>
        </div>
      </> : <div className="latex-account-project-actions">
        {retention.enabled ? <Button ref={retentionAction} disabled={disabled} onClick={() => void saveRetention(false)}>
          {t('关闭自动清理', 'Turn off automatic cleanup')}
        </Button> : <Button ref={retentionAction} disabled={disabled} onClick={() => reviewRetention(true)}>
          {t('查看自动清理方案…', 'Review automatic cleanup…')}
        </Button>}
      </div>}
    </>}
    {!reviewingRetention && (olderVersion ? <>
      <p>{t('版本 {version}', 'Version {version}', { version: values.revision })}
        {' · '}{t('{bytes} 字节', '{bytes} bytes', values)}{' '}
        <time className="muted" dateTime={olderVersion.committedAt}>{dates.format(new Date(olderVersion.committedAt))}</time></p>
      {reviewingRelease ? <>
        <p id={warning}>{t('释放后无法恢复版本 {revision} 的已保存内容。', 'The saved contents of version {revision} cannot be recovered after release.', values)}</p>
        <div className="latex-account-project-actions">
          <Button ref={review} disabled={disabled} onClick={() => reviewRelease(false)}>{t('取消', 'Cancel')}</Button>
          <Button variant="danger" disabled={disabled} aria-describedby={warning} onClick={confirmRelease}>
            {t('永久释放版本 {revision}', 'Permanently release version {revision}', values)}
          </Button>
        </div>
      </> : <div className="latex-account-project-actions">
        <Button ref={review} disabled={disabled} onClick={() => reviewRelease(true)}>{t('释放旧版本…', 'Release older version…')}</Button>
      </div>}
    </> : <p className="muted">{t('此项目没有可释放的旧版本。', 'This project has no older saved versions to release.')}</p>)}
    {/* Confirming removal invalidates the list and cancels any download from that list. */}
    {storage.retainedDownloads && isCheckpointOwner(checkpointOwner) && <AccountSavedVersions
      key={projectId + ':' + checkpointOwner + ':' + versionsKey} projectId={projectId} checkpointOwner={checkpointOwner}
      dates={dates} disabled={disabled || reviewingRelease || reviewingRetention} compileSavedVersion={compileSavedVersion} />}
    {(deleteProject || transfer) && !reviewingRelease && !reviewingRetention && <div className="latex-account-project-actions">
      {transfer && <ProjectTransferButton state="available" open={transfer} disabled={disabled} />}
      {deleteProject && <Button icon={Trash2} aria-haspopup="dialog" disabled={disabled} onClick={deleteProject}>
        {t('删除云端项目', 'Delete cloud project')}…
      </Button>}
    </div>}
  </section>;
}

function storageIssues(t) {
  return {
    'storage-not-authorized': t('无法访问此项目的云端存储。请核对账户权限。',
      'Could not access cloud storage for this project. Check your account access.'),
    'storage-current': t('所选版本现在是当前版本。请重新打开云端存储核对可释放版本。',
      'The selected version is now current. Open cloud storage again to check older versions.'),
    'storage-unavailable': t('无法确认云端存储。请重新打开云端存储核对用量。',
      'Could not confirm cloud storage. Open it again to check space usage.'),
  };
}

export function AccountStorageDialog({ projectId, checkpointOwner, storage, failure, busy, updateRetention, close, releaseVersion, changeRetention }) {
  const { t, locale } = useLanguage();
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const issues = storageIssues(t);
  const quota = useAccountStorageQuota(storage?.projectQuotaAvailable ? checkpointOwner : null, storage?.released ? storage : null);
  return <Dialog title={t('云端存储', 'Cloud storage')} className="latex-account-project-dialog" dismiss={close}>
    <p><bdi>{projectId}</bdi></p>
    {busy && <Loader>{updateRetention ? t('正在更新云端存储…', 'Updating cloud storage…')
      : storage ? t('正在释放旧版本…', 'Releasing older version…') : t('正在查看云端存储…', 'Checking cloud storage…')}</Loader>}
    {failure && <p className="error-text" role="alert">{issues[failure] ?? issues['storage-unavailable']}</p>}
    {(quota.usage || quota.readFailed) && <AccountStorageQuota key={checkpointOwner} checkpointOwner={checkpointOwner} quota={quota} dates={dates} disabled={busy} expanded />}
    {storage && <AccountStorage projectId={projectId} checkpointOwner={checkpointOwner} storage={storage} dates={dates} disabled={busy}
      release={releaseVersion} changeRetention={changeRetention} quotaActive={quota.usage?.policyEnabled === true} />}
  </Dialog>;
}

export function CloudProjectDeleteConfirmation({ target, checkpointOwner, refresh, review, confirm, dismiss }) {
  const { t } = useLanguage();
  const cancel = useRef(null);
  const warning = useId();
  const draftWarning = useId();
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    previewCloudProjectDeletion(target, checkpointOwner, controller.signal).then(
      result => { if (!controller.signal.aborted) setPreview(result); },
      () => { if (!controller.signal.aborted) setPreview({ failed: true }); },
    );
    return () => controller.abort();
  }, [target, checkpointOwner, attempt]);
  return <Dialog title={t('删除云端项目', 'Delete cloud project')} className="latex-account-project-dialog"
    dismiss={dismiss} initialFocus={cancel}>
    <p><strong><bdi>{target.title ?? target.projectId}</bdi></strong></p>
    <p id={warning}>{t('此操作会永久删除云端草稿和全部已保存版本，并移除协作者的访问权限。此浏览器中的稿件会保留。',
      'This permanently deletes the cloud draft and all saved versions and removes collaborators’ access. Drafts in this browser are kept.')}</p>
    {!preview && <Loader>{t('正在检查最近的修改…', 'Checking for recent edits…')}</Loader>}
    {preview?.changed && <p role="alert">{t('保存的版本已有变化。请刷新项目列表，再决定是否删除。',
      'The saved version changed. Refresh projects before deleting.')}</p>}
    {preview?.failed && <p role="alert">{t('无法核对最新工作稿。请重试。', 'Could not check the latest draft. Try again.')}</p>}
    {preview?.hasWorkingDraft && <div className="latex-delete-draft-warning">
      <p role="alert" id={draftWarning}>{t('最新保存版本之外还有修改。删除项目也会清除这些修改。',
        'There are edits outside the latest saved version. Deleting this project will also erase them.')}</p>
      {review && <Button onClick={review}>{t('查看工作稿', 'Review draft')}</Button>}
    </div>}
    <div className="latex-account-project-actions">
      <Button ref={cancel} onClick={dismiss}>{t('取消', 'Cancel')}</Button>
      {preview?.changed ? <Button onClick={() => { dismiss(); void refresh(); }}>{t('刷新项目', 'Refresh projects')}</Button>
        : preview?.failed ? <Button onClick={() => { setPreview(null); setAttempt(count => count + 1); }}>
          {t('重试', 'Retry')}
        </Button> : <Button variant="danger" disabled={!preview?.deletionToken}
          aria-describedby={preview?.hasWorkingDraft ? warning + ' ' + draftWarning : warning} onClick={() => confirm(preview.deletionToken)}>
          {t('永久删除云端项目', 'Permanently delete cloud project')}
        </Button>}
    </div>
  </Dialog>;
}

function invitationProjectTitle(project) {
  return project?.title && project.title !== project.id ? project.title : null;
}

function LeaveProjectDialog({ project, checkpointOwner, dismiss, onLeft, copy }) {
  const { t } = useLanguage();
  const [stage, setStage] = useState('confirm');
  const [refreshButton, focusRefresh] = useFocusRequest();
  const cancel = useRef(null);
  const active = useRef(null);
  const busy = stage === 'pending';
  const failed = stage !== 'confirm' && !busy;

  useEffect(() => () => active.current?.abort(), []);

  async function confirm() {
    if (active.current || document.hidden || stage !== 'confirm') return;
    const controller = new AbortController();
    active.current = controller;
    setStage('pending');
    try {
      await leaveSharedProject(project, checkpointOwner, controller.signal);
      if (!controller.signal.aborted) onLeft(project);
    } catch (error) {
      if (controller.signal.aborted) return;
      active.current = null;
      setStage(error.code === 'working-draft-busy' ? 'draftBusy'
        : [401, 403, 404, 409].includes(error.status) ? 'changed' : 'failed');
      focusRefresh();
    }
  }

  const close = () => dismiss(failed || Boolean(active.current));
  return <Dialog className="latex-leave-dialog" title={copy.confirm} initialFocus={cancel} dismiss={close}>
    <strong><bdi>{project.title || project.id}</bdi></strong>
    {failed ? <p className="error-text" role="alert">{copy[stage]}</p> : <>
      <p>{copy.impact}</p>
      {project.role === 'editor' && <p className="latex-leave-note">{copy.offlineNote}</p>}
      <p className="muted">{copy.rejoin}</p>
    </>}
    {busy && <p role="status">{copy.pending}</p>}
    <div className="latex-account-project-actions">
      <Button ref={cancel} onClick={close}>{failed || busy ? t('关闭', 'Close') : t('取消', 'Cancel')}</Button>
      {failed ? <Button ref={refreshButton} icon={RefreshCw} variant="primary" onClick={close}>{copy.refresh}</Button>
        : <Button variant="danger" disabled={busy} onClick={confirm}>{copy.action}</Button>}
    </div>
  </Dialog>;
}

function AccountProjectRow({ project, invited, disabled, dates, openProject, joinProject, checkingResume, resumeDraft, projectControl, viewReview, shareProject, storage,
  toggleStorage, releaseVersion, changeRetention, confirmProjectDeletion, checkpointOwner, quotaActive, quotaState, roomReadOnly, checkRoomRecovery, pageHeading, transferProject, requestLeave, leaveCopy }) {
  const { t, formatNumber } = useLanguage();
  const name = useId();
  const draftHint = useId();
  const storageId = useId();
  const [storageToggle, focusStorageToggle] = useFocusRequest();
  const [projectName, focusProjectName] = useFocusRequest({ preventScroll: true });
  const roomAction = useRef(null);
  const { id, role, revision, format, committedAt } = project;
  const canOpen = format === 'yjs-v1';
  const canOpenCopy = canOpen && role !== 'commenter';
  const canReview = viewReview && canOpen && (role === 'viewer' || canReviewNamedCommenterProject(project));
  const readOnly = roomReadOnly || quotaState === 'recovery' || quotaState === 'purge-due';
  const canJoin = !readOnly && joinProject && (role === 'owner' || role === 'editor');
  const showResume = canOpen && canJoin && resumeDraft;
  const canManageStorage = role === 'owner' && toggleStorage;
  const transfer = isCheckpointOwner(checkpointOwner) && project.sharedAccess !== true && project.transfer;
  const canShare = !readOnly && project.sharedAccess !== true && ['editor', 'viewer', 'owner'].includes(role) && shareProject;
  const date = !format || committedAt == null ? null : new Date(committedAt);
  const title = invited ? invitationProjectTitle(project) ?? t('共享项目', 'Shared project') : project.title || id;

  useLayoutEffect(() => {
    if (disabled) return;
    const control = roomAction.current;
    roomAction.current = null;
    const doc = control?.ownerDocument;
    if (control && !control.isConnected && doc.hasFocus() && doc.activeElement === doc.body) focusProjectName();
  }, [disabled, readOnly, focusProjectName]);

  function rememberRoomControl(control) {
    if (control.ownerDocument.activeElement === control) roomAction.current = control;
  }

  async function release(id) {
    const focused = document.activeElement;
    await releaseVersion(project, id);
    if (document.activeElement === document.body || document.activeElement === focused) focusStorageToggle();
  }

  return <li className="latex-account-project">
    <div className="latex-account-project-detail">
      <div className="latex-account-project-name">
        <strong id={name} ref={pageHeading ? node => {
          projectName.current = node;
          pageHeading.current = node;
        } : projectName} tabIndex={-1}><bdi>{title}</bdi></strong>
        {canLeaveProject(project, checkpointOwner) && <Button className="latex-leave-project" icon={LogOut}
          aria-label={leaveCopy.action + ' · ' + title} aria-haspopup="dialog" disabled={disabled}
          onClick={() => requestLeave(project)}>{leaveCopy.action}</Button>}
      </div>
      <dl>
        <div><dt>{t('权限', 'Access')}</dt><dd>{projectRoleName(role, t)}</dd></div>
        {format && <div><dt>{t('保存版本', 'Saved version')}</dt><dd>{formatNumber(revision)}</dd></div>}
        {date && Number.isFinite(date.getTime()) && <div><dt>{t('保存时间', 'Saved at')}</dt>
          <dd><time dateTime={date.toISOString()}>{dates.format(date)}</time></dd></div>}
      </dl>
      {!format && <p className="muted">{t('当前没有可打开的已确认云端版本。', 'No confirmed cloud version is available.')}</p>}
      {showResume && <p id={draftHint} className="latex-project-hint">
        {t('继续使用此浏览器中已打开的草稿。', 'Continue with the draft open in this browser.')}
      </p>}
      {canOpen && canJoin && role === 'editor' && <p className="muted latex-project-hint">
        {t('只有所有者可以邀请他人。', 'Only the owner can invite people.')}
      </p>}
      {format && role === 'commenter' && !canReviewNamedCommenterProject(project) &&
        <p className="muted">{t('当前没有可打开的已确认云端版本。', 'No confirmed cloud version is available.')}</p>}
      {format === 'opaque' && role !== 'commenter' &&
        <p className="muted">{t('此保存版本无法在编辑器中打开。', 'This saved version cannot be opened in the editor.')}</p>}
      {readOnly && <p className="muted" role={roomReadOnly ? 'status' : undefined}>{roomReadOnly
        ? accountQuotaMessage('project-recovery-read-only', t)
        : t('项目当前为只读。你可以在本机打开一份副本。', 'This project is read-only. You can open a local copy.')}</p>}
    </div>
    {(canOpenCopy || canReview || canManageStorage || canShare) && <div className="latex-account-project-row-actions">
      {canReview && <Button ref={projectControl} icon={MessageSquareText} variant="primary"
        aria-describedby={name} aria-haspopup="dialog" disabled={disabled} onClick={() => viewReview(project)}>
        {t('查看云端审阅', 'View cloud review')}
      </Button>}
      {canOpen && canJoin && <Button ref={projectControl} icon={Cloud} variant="primary"
        aria-describedby={showResume ? name + ' ' + draftHint : name} disabled={disabled || checkingResume}
        onClick={({ currentTarget }) => { rememberRoomControl(currentTarget); void joinProject(project, resumeDraft); }}>
        {showResume ? t('继续在线编辑', 'Continue online') : t('在线打开', 'Open online')}
      </Button>}
      {roomReadOnly && checkRoomRecovery && <Button icon={RefreshCw} aria-describedby={name} disabled={disabled}
        onClick={({ currentTarget }) => { rememberRoomControl(currentTarget); void checkRoomRecovery(project); }}>
        {t('重新核对', 'Check again')}
      </Button>}
      {canShare && <Button icon={role === 'owner' ? UserPlus : Plug} aria-haspopup="dialog" aria-describedby={name} disabled={disabled} onClick={() => shareProject(project)}>
        {role === 'owner' ? t('分享项目', 'Share project') : 'MCP'}
      </Button>}
      {canOpenCopy && <Button ref={!canJoin && !canReview ? projectControl : undefined} icon={Copy}
        variant={!canJoin && !canReview ? 'primary' : undefined} aria-describedby={name} disabled={disabled} onClick={() => openProject(project)}>
        {t('在本机打开副本', 'Open a local copy')}
      </Button>}
      {['incoming', 'offered'].includes(transfer) && <ProjectTransferButton
        state={transfer} name={name} disabled={disabled} open={() => transferProject(project)} />}
      {canManageStorage && <Button ref={storageToggle} aria-expanded={Boolean(storage)} aria-controls={storage ? storageId : undefined}
        aria-describedby={name} disabled={disabled} onClick={() => toggleStorage(project)}>{t('云端存储', 'Cloud storage')}</Button>}
    </div>}
    {canManageStorage && storage && <AccountStorage id={storageId} projectId={id} checkpointOwner={checkpointOwner} storage={storage} dates={dates}
      disabled={disabled} release={release} quotaActive={quotaActive}
      changeRetention={changeRetention && project.sharedAccess !== true ? (change) => changeRetention(project, change) : undefined}
      transfer={!readOnly && transfer === 'available' ? () => transferProject(project) : undefined}
      deleteProject={confirmProjectDeletion && project.sharedAccess !== true ? () => confirmProjectDeletion(project) : undefined} />}
  </li>;
}

function AccountSignIn({ draft, persistent, loginHref, refresh, signInOptions }) {
  const { t } = useLanguage();
  const state = useDraftState(draft);
  const saving = persistent && (state === 'saving' || state === 'retrying');
  const separateTab = !persistent || (draft && state !== 'saved');
  return <>
    <p className="muted">{t('登录后可以查看账户中已保存的 LaTeX 项目。', 'Sign in to see your saved LaTeX projects.')}</p>
    <p className="muted">{t('如果收到项目邀请，请打开原邀请链接并验证受邀邮箱。',
      'If invited, open the original invitation link and verify the invited email address.')}</p>
    {saving && <p role="status">{t('正在保存本机草稿…', 'Saving local draft…')}</p>}
    <AccountSignInOptions capabilities={signInOptions} onVerified={refresh}>
      {!saving && <>
      {separateTab && <p role="alert">{t('此标签页还有未保存的稿件。保留此页，在新标签页登录后回来核对登录状态。',
        'Keep this tab open to retain your draft. Sign in in a new tab, then return here to check sign-in.')}</p>}
      <div className="latex-account-project-actions">
        {state === 'failed' && <Button onClick={draft.retry}>{t('重试本机保存', 'Retry local save')}</Button>}
        <a className="button primary" href={loginHref} target={separateTab ? '_blank' : undefined} rel={separateTab ? 'noopener' : undefined}
          onClick={(event) => { if (!separateTab && draft && draft.snapshot() !== 'saved') event.preventDefault(); }}>
          <LogIn size={16} aria-hidden="true" />{separateTab ? t('在新标签页登录', 'Open Google sign-in in a new tab') : t('使用 Google 登录', 'Sign in with Google')}
        </a>
        <Button onClick={refresh}>{t('核对登录状态', 'Check sign-in')}</Button>
      </div>
      </>}
    </AccountSignInOptions>
  </>;
}

function PilotAccountCode({ id, code, dates, disabled }) {
  const { t } = useLanguage();
  const input = useRef(null);
  const [copyStatus, setCopyStatus] = useState(null);
  const label = t('试点账号代码', 'Pilot account code');
  const expires = new Date(code.expiresAt);

  async function copy() {
    const field = input.current;
    const available = () => field?.isConnected && !document.hidden && code.expiresAt > Date.now();
    if (!available()) return;
    setCopyStatus('copying');
    try {
      await copyText(code.value, { allowFallback: () => false });
      if (available()) setCopyStatus('copied');
    } catch {
      if (!available()) return;
      field.focus();
      field.select();
      setCopyStatus('manual');
    }
  }

  return <section id={id} className="latex-account-storage" aria-label={label}>
    <p className="muted">{t('将代码交给试点主持人，用于分配项目权限。', 'Share this code with the pilot organizer so they can assign project access.')}</p>
    <label>{label}<input ref={input} readOnly dir="ltr" autoComplete="off" spellCheck={false} value={code.value}
      onFocus={(event) => event.currentTarget.select()} /></label>
    <p className="muted"><time dateTime={expires.toISOString()}>{t('有效期至 {date}', 'Expires {date}', { date: dates.format(expires) })}</time></p>
    <div className="latex-account-project-actions">
      <Button icon={Copy} disabled={disabled || copyStatus === 'copying'} onClick={copy}>{t('复制试点账号代码', 'Copy pilot account code')}</Button>
    </div>
    {copyStatus === 'copied' && <p role="status">{t('已复制试点账号代码。', 'Pilot account code copied.')}</p>}
    {copyStatus === 'manual' && <p role="status">{t('请手动复制选中的代码。', 'Copy the selected code manually.')}</p>}
  </section>;
}

function RecipientInvitationRow({ row, dates, disabled, answer }) {
  const { t, locale } = useLanguage();
  const name = useId();
  const expires = new Date(row.expiresAt);
  return <li className="latex-account-project latex-recipient-invitation">
    <div className="latex-account-project-detail">
      <strong id={name}><bdi>{row.projectTitle ?? t('共享项目', 'Shared project')}</bdi></strong>
      <dl>
        <div><dt>{t('权限', 'Access')}</dt><dd>{projectRoleName(row.role, t)}</dd></div>
        {row.inviterName && <div><dt>{t('邀请人', 'Invited by')}</dt><dd><bdi>{row.inviterName}</bdi></dd></div>}
        <div><dt>{t('过期时间', 'Expires')}</dt><dd><time dateTime={expires.toISOString()}>{dates.format(expires)}</time></dd></div>
      </dl>
    </div>
    <div className="latex-account-project-row-actions">
      <Button icon={UserPlus} aria-describedby={name} aria-disabled={disabled} onClick={event => {
        if (!disabled) void answer([row.id], event.currentTarget);
      }}>{t('接受项目邀请', 'Accept project invitation')}</Button>
      <Button aria-describedby={name} aria-disabled={disabled} onClick={event => {
        if (!disabled) void answer([row.id], event.currentTarget, true);
      }}>{projectAccessCopy(locale).decline}</Button>
    </div>
  </li>;
}

function RecipientInvitationInbox({ inbox, dates, disabled, signInOptions, answerInvitation }) {
  const { t, locale } = useLanguage();
  const heading = useId();
  const section = useRef(null);
  const [linkEmailOpened, setLinkEmailOpened] = useState(false);
  if (!inbox) return null;
  if (inbox.status === 'legacy') return <p className="muted">
    {t('如果收到项目邀请，请打开原邀请链接并验证受邀邮箱。',
      'If invited, open the original invitation link and verify the invited email address.')}
  </p>;

  async function answer(ids, control, decline = false) {
    const doc = control.ownerDocument;
    const focused = doc.activeElement === control;
    await answerInvitation(ids, decline);
    requestAnimationFrame(() => {
      if (focused && !control.isConnected && doc.hasFocus() && doc.activeElement === doc.body) {
        section.current?.focus({ preventScroll: true });
      }
    });
  }

  return <section className="latex-recipient-inbox" ref={section} tabIndex={-1} aria-labelledby={heading}>
    <h3 id={heading}>{t('收到的邀请', 'Received invitations')}</h3>
    {inbox.status === 'unavailable' && <p role="alert">
      {t('未能读取收到的邀请。请刷新项目列表后重试。', 'Could not load your invitations. Refresh projects to try again.')}
    </p>}
    {inbox.status === 'verification-required' && <>
      <p className="muted">{t('请验证受邀邮箱后查看邀请。', 'Verify the invited email address to see your invitations.')}</p>
      {signInOptions?.emailEnabled && <details onToggle={event => { if (event.currentTarget.open) setLinkEmailOpened(true); }}>
        <summary>{t('启用邮箱登录', 'Enable email sign-in')}</summary>
        {linkEmailOpened && <AccountEmailForm purpose="link-email" turnstileSiteKey={signInOptions.turnstileSiteKey} />}
      </details>}
    </>}
    {inbox.status === 'ready' && <>
      {inbox.items.length > 0 && <ul className="latex-account-projects" role="list">
        {inbox.items.map(row => <RecipientInvitationRow key={row.id} row={row} dates={dates} disabled={disabled} answer={answer} />)}
      </ul>}
      {inbox.items.length > 1 && <Button aria-disabled={disabled} onClick={event => {
        if (!disabled) void answer(inbox.items.map(row => row.id), event.currentTarget, true);
      }}>{projectAccessCopy(locale).declineAll}</Button>}
      {inbox.items.length === 0 && !inbox.hasMore && <p className="muted">{t('暂无待用邀请。', 'No pending invitations.')}</p>}
      {inbox.hasMore && <p className="muted">
        {t('还有更多邀请。处理当前邀请后可刷新项目列表。', 'More invitations are available. Refresh projects after responding to these invitations.')}
      </p>}
    </>}
  </section>;
}

export default function AccountProjectDialog({ manageProjectId, status, projects = [], hasMore = false, busy = null, issue = null, signInOptions,
  loginHref, draft, persistent, close, refresh, loadMore, openProject, joinProject, checkingResume, resumeProjectId, viewReview, shareProject, storage,
  toggleStorage, releaseVersion, changeRetention, pilotCode, togglePilotCode, joinedProject, newProject, createdProject, recipientInvitations, answerInboxInvitation,
  confirmProjectDeletion, pendingDeletion, deletionFeedback, deletionConfirmed, retryDeletion, checkpointOwner, projectQuotaAvailable,
  roomRecovery, checkRoomRecovery, acceptQuotaRoomAccess, onLeft, leftProjectTitle, recentOwner, recentRevision }) {
  const { t, locale } = useLanguage();
  const readRetryMessage = accountReadRetryMessage(webLocale(locale).id);
  const localDraftState = useDraftState(draft);
  const [refreshControl, focusRefresh] = useFocusRequest({ preventScroll: true });
  const [creationJoinControl, focusCreationJoin] = useFocusRequest();
  const [deleteRetryControl, focusDeleteRetry] = useFocusRequest();
  const leaveCopy = leaveStrings[webLocale(locale).id] ?? leaveStrings.en;
  const [departure, setDeparture] = useState(null);
  const [leftNotice, focusLeft] = useFocusRequest();
  const [beforeTitle, afterTitle] = leaveCopy.done.split('{project}');
  const [transfer, setTransfer] = useState(null);
  const transferTarget = transfer && transfer.account === checkpointOwner && projects.find(item => item.id === transfer.id);
  useEffect(() => {
    if (status !== 'ready') {
      setTransfer(null);
      setDeparture(null);
    }
  }, [status]);
  const [managedHeading, focusManagedHeading] = useFocusRequest();
  useEffect(() => {
    if (manageProjectId) focusManagedHeading();
  }, [manageProjectId, focusManagedHeading]);
  const focusedCreation = useRef(null);
  const focusedDeletion = useRef(null);
  const pilotCodeId = useId();
  const showingPilotCode = Boolean(pilotCode?.value);
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const unavailable = t('账户服务未能完成请求。请重试。', 'The account service could not complete the request. Try again.');
  const issues = {
    unavailable,
    'revision-changed': t('保存的版本已有变化。请刷新项目列表后重新选择。', 'The saved version changed. Refresh the list and choose the project again.'),
    'private-attachment-copy-unavailable': t('当前账号无法读取或下载此项目的私有附件。', 'Private attachments are unavailable for this account.'),
    'snapshot-invalid': t('无法将此快照打开为 FellowEra 项目。请刷新列表或选择其他项目。',
      'This snapshot could not be opened as a FellowEra project. Refresh the list or choose another project.'),
    'not-authorized': t('此账户无法打开这个项目。请刷新列表以核对访问权限。',
      'This account could not open the project. Refresh the list to check your access.'),
    'delete-revision-changed': t('保存的版本已有变化。请刷新项目列表，再决定是否删除。',
      'The saved version changed. Refresh projects before deleting.'),
    'delete-draft-changed': t('项目已有变化，未删除任何内容。请先查看最新工作稿，再决定是否删除。',
      'The project changed. Nothing was deleted. Review the latest draft before trying again.'),
    'delete-unavailable': t('无法删除此云端项目。请刷新项目列表以核对访问权限。',
      'Could not delete this cloud project. Refresh projects to check your access.'),
    'room-unavailable': t('无法加入协作。请重试，或在本机打开副本。', 'Could not join the live room. Try again or open a local copy.'),
    'room-busy': pausedRoomMessages(locale).serviceBusy,
    'room-full': t('协作房间已满。请稍后重试，或在本机打开副本。', 'The live room is full. Try again later or open a local copy.'),
    'room-resume-unavailable': roomDraftResumeUnavailable(locale),
    'project-recovery-read-only': accountQuotaMessage('project-recovery-read-only', t),
    'history-changed': roomHistoryChanged(locale),
    'local-draft-unsaved': t('请先保存当前的本机草稿，再切换项目。保留此标签页也可以在新标签页打开在线项目。',
      'Save the current local draft before switching projects, or keep this tab open and use online projects in a new tab.'),
    'review-session-changed': t('账户会话已变化。请重新打开在线项目。', 'The account session changed. Open online projects again.'),
    'invite-unavailable': t('此邀请已过期、已撤销或已使用。请向项目所有者索取新邀请。',
      'This invitation has expired, was revoked, or was used. Ask the project owner for a new link.'),
    'invite-draft-pending': roomAccessPendingSave(locale),
    'invite-accept-unconfirmed': t('未能确认是否已接受邀请。请刷新项目列表或重试此邀请。',
      'Could not confirm acceptance. Refresh projects or try this invitation again.'),
    'pilot-code-unavailable': t('无法获取试点账号代码。请重试。', 'Could not get a pilot account code. Try again.'),
    ...storageIssues(t),
  };
  const pageFailed = issue === 'projects-page-unavailable';
  const error = (issue && !pageFailed) || status === 'error' ? issues[issue] ?? unavailable : '';
  const needsRefresh = ['revision-changed', 'not-authorized', 'storage-not-authorized',
    'delete-revision-changed', 'delete-draft-changed', 'delete-unavailable'].includes(issue);
  const catalogRevision = projects.map(project => project.id + ':' + project.revision).join(',');
  const roomRecoveryVersion = roomRecovery?.quotaVersion ?? 0;
  const quota = useAccountStorageQuota(status === 'ready' && !needsRefresh && projectQuotaAvailable ? checkpointOwner : null,
    storage?.released ? storage : null, catalogRevision, roomRecoveryVersion);
  const { usage, recoveryReadVersion } = quota;
  const quotaStates = new Map(quota.usage?.projects.map(({ id, state }) => [id, state]));
  useEffect(() => {
    if (recoveryReadVersion > 0 && usage?.policyEnabled) acceptQuotaRoomAccess?.(checkpointOwner, recoveryReadVersion, usage.projects);
  }, [acceptQuotaRoomAccess, checkpointOwner, recoveryReadVersion, usage]);
  const createdId = createdProject?.projectId ?? (joinedProject?.fromInbox ? undefined : joinedProject?.projectId);
  const invited = joinedProject && joinedProject.status !== 'cloud-copy'
    ? projects?.find(({ id }) => id === joinedProject.projectId) : null;
  const joinedTitle = invitationProjectTitle(invited);
  useEffect(() => {
    if (status !== 'ready' || busy || needsRefresh || checkingResume || !createdId ||
        focusedCreation.current === createdId || !creationJoinControl.current) return;
    focusedCreation.current = createdId;
    focusCreationJoin();
  }, [status, busy, needsRefresh, checkingResume, createdId, projects, creationJoinControl, focusCreationJoin]);
  useEffect(() => {
    if (status === 'loading') focusedDeletion.current = null;
    if (status === 'error' && deletionConfirmed && document.hasFocus()) focusRefresh();
    if (busy || status !== 'ready' || !deletionFeedback || deletionFeedback === focusedDeletion.current || !document.hasFocus()) return;
    focusedDeletion.current = deletionFeedback;
    if (deletionFeedback.status === 'unconfirmed') focusDeleteRetry();
    else focusRefresh();
  }, [busy, status, deletionFeedback, deletionConfirmed, focusDeleteRetry, focusRefresh]);
  const progress = {
    join: t('正在加入协作…', 'Joining live room…'),
    open: t('正在打开本机副本…', 'Opening a local copy…'),
    storage: t('正在查看云端存储…', 'Checking cloud storage…'),
    'release-version': t('正在释放旧版本…', 'Releasing older version…'),
    'update-retention': t('正在更新云端存储…', 'Updating cloud storage…'),
    'delete-project': t('正在删除云端项目…', 'Deleting cloud project…'),
    'pilot-code': t('正在获取试点账号代码…', 'Getting a pilot account code…'),
    'accept-invitation': t('正在核对项目邀请…', 'Checking project invitation…'),
  }[busy];

  async function refreshProjects({ currentTarget }) {
    const doc = currentTarget.ownerDocument;
    const focused = doc.activeElement === currentTarget;
    await refresh();
    if (focused && !currentTarget.isConnected && doc.hasFocus() && doc.activeElement === doc.body) focusRefresh();
  }

  return <>
  <Dialog title={t('在线项目', 'Online projects')} className={projects.length >= 4 || hasMore
    ? 'latex-account-project-dialog latex-catalog-wide' : 'latex-account-project-dialog'} dismiss={close}>
    {status === 'loading' && <Loader>{busy === 'projects-retry'
      ? readRetryMessage : t('正在检查 FellowEra 账户…', 'Checking your FellowEra account…')}</Loader>}
    {error && <p className="error-text" role="alert">{error}</p>}
    {deletionConfirmed && status !== 'signed-out' && <p role="status">
      {t('已删除云端项目。', 'Cloud project deleted.')}
      {deletionFeedback?.status === 'deleted' && <> <bdi>{deletionFeedback.title ?? deletionFeedback.projectId}</bdi></>}
    </p>}
    {issue === 'local-draft-unsaved' && <div className="latex-account-project-actions">
      {localDraftState === 'failed' && <Button onClick={draft.retry}>{t('重试本机保存', 'Retry local save')}</Button>}
      <a className="button" href={'?view=account&lang=' + encodeURIComponent(locale)} target="_blank" rel="noopener">
        {t('在新标签页打开在线项目', 'Open online projects in a new tab')}
      </a>
    </div>}
    {status === 'error' && <div className="latex-account-project-actions">
      <Button ref={refreshControl} icon={RefreshCw} variant="primary" disabled={Boolean(busy)} onClick={refresh}>{t('重试', 'Retry')}</Button>
    </div>}
    {status === 'signed-out' && <AccountSignIn draft={draft} persistent={persistent} loginHref={loginHref} refresh={refresh} signInOptions={signInOptions} />}
    {status === 'ready' && <>
      <div className="latex-account-project-actions">
        {newProject && <Button icon={Cloud} variant="primary" aria-haspopup="dialog" disabled={Boolean(busy)}
          onClick={newProject}>{t('新建云端项目', 'New cloud project')}</Button>}
        <Button ref={refreshControl} icon={RefreshCw} onClick={refreshProjects} disabled={Boolean(busy)}>
          {t('刷新项目列表', 'Refresh projects')}
        </Button>
        {togglePilotCode && <Button aria-expanded={showingPilotCode} aria-controls={showingPilotCode ? pilotCodeId : undefined}
          onClick={togglePilotCode} disabled={Boolean(busy)}>
          {showingPilotCode ? t('收起试点账号代码', 'Hide pilot account code') : t('查看试点账号代码', 'Show pilot account code')}
        </Button>}
      </div>
      {progress && <Loader>{progress}</Loader>}
      {leftProjectTitle && <p ref={leftNotice} role="status" tabIndex={-1} className="latex-leave-receipt">
        {beforeTitle}<bdi>{leftProjectTitle}</bdi>{afterTitle}
      </p>}
      {pendingDeletion && busy !== 'delete-project' && <section className="latex-account-storage">
        <p role="alert">{t('未能确认是否已删除云端项目。重试会核对同一笔请求。',
          'Cloud project deletion is unconfirmed. Retry to check the same request.')}{' '}
          <bdi>{pendingDeletion.title ?? pendingDeletion.projectId}</bdi></p>
        <div className="latex-account-project-actions">
          <Button ref={deleteRetryControl} disabled={Boolean(busy) || needsRefresh} onClick={retryDeletion}>
            {t('重试删除请求', 'Retry deletion')}
          </Button>
        </div>
      </section>}
      {showingPilotCode && <PilotAccountCode key={pilotCode.value} id={pilotCodeId} code={pilotCode} dates={dates} disabled={Boolean(busy)} />}
      {pilotCode === 'expired' && <p role="status">{t('此试点账号代码已过期。', 'This pilot account code has expired.')}</p>}
      {createdProject && <p role="status">{t('云端项目已创建。', 'Cloud project created.')} <bdi>{createdProject.title}</bdi></p>}
      {joinedProject && joinedProject.status !== 'cloud-copy' && <p role="status">
        {joinedProject.status === 'already-member' ? t('你已拥有此项目的访问权限。', 'You already have access to this project.')
          : t('已加入项目。', 'You joined the project.')}{joinedTitle && <> <bdi>{joinedTitle}</bdi></>}
      </p>}
      <RecipientInvitationInbox inbox={recipientInvitations} dates={dates} signInOptions={signInOptions}
        disabled={Boolean(busy)} answerInvitation={answerInboxInvitation} />
      {(quota.usage || quota.readFailed) && <AccountStorageQuota key={checkpointOwner} checkpointOwner={checkpointOwner} quota={quota} dates={dates}
        projects={projects} disabled={Boolean(busy)} roomRecoveryVersion={roomRecoveryVersion} />}
      {projects.length || loadMore ? <>
        <p className="muted">{t('打开副本会在此浏览器中创建一份独立草稿。', 'Opening a copy creates a separate draft in this browser.')}</p>
        <ProjectCatalog key={JSON.stringify([checkpointOwner, createdId, joinedProject?.projectId])}
          projects={projects} recentOwner={recentOwner} recentRevision={recentRevision} busy={busy} needsRefresh={needsRefresh}
          hasMore={hasMore} loadMore={loadMore} pageFailed={pageFailed} readRetryMessage={readRetryMessage} focusRefresh={focusRefresh}>
          {(project, pageHeading) => <AccountProjectRow key={project.id} project={project} invited={project === invited} dates={dates}
            disabled={Boolean(busy) || needsRefresh} openProject={openProject} joinProject={joinProject} viewReview={viewReview} shareProject={shareProject}
            checkingResume={checkingResume} resumeDraft={project.id === resumeProjectId}
            requestLeave={setDeparture} leaveCopy={leaveCopy}
            transferProject={target => setTransfer({ id: target.id, account: checkpointOwner })}
            projectControl={project.id === createdId ? creationJoinControl : undefined}
            pageHeading={pageHeading ?? (project.id === manageProjectId ? managedHeading : undefined)}
            storage={storage?.projectId === project.id ? storage : null} toggleStorage={toggleStorage} releaseVersion={releaseVersion} changeRetention={changeRetention}
            roomReadOnly={roomRecovery?.blocked.has(project.id)} checkRoomRecovery={project.role === 'owner' && projectQuotaAvailable
              ? undefined : checkRoomRecovery}
            confirmProjectDeletion={confirmProjectDeletion} checkpointOwner={checkpointOwner}
            quotaActive={quota.usage?.policyEnabled === true} quotaState={quotaStates.get(project.id)} />}
        </ProjectCatalog>
      </> : <p>{t('此账户暂无已保存的项目。', 'There are no saved projects in this account.')}</p>}
    </>}
  </Dialog>
  {departure && status === 'ready' && projects.includes(departure) && <LeaveProjectDialog
    project={departure} checkpointOwner={checkpointOwner} copy={leaveCopy} dismiss={reload => {
      setDeparture(null);
      if (reload) void refresh();
    }} onLeft={project => {
      setDeparture(null);
      onLeft(project);
      focusLeft();
    }} />}
  {transferTarget && status === 'ready' && <ProjectTransferDialog key={transferTarget.id}
    project={transferTarget} checkpointOwner={checkpointOwner} dismiss={reload => {
      setTransfer(null);
      if (reload) void refresh();
    }} />}
  </>;
}
