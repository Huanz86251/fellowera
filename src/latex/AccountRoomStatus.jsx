import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CloudUpload, FileArchive, Info, LogOut, RefreshCw, Users } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, useFocusRequest } from '../shared/ui.jsx';
import { proposalAuthorship } from './accountAiTasks.js';
import { roomFileSizeIssue } from './accountRoomLimits.js';
import { accountRoomConnectionLabel, missingSharedEditsMessage, workingDraftLabel } from './accountRoomCopy.js';
import { accountQuotaMessage } from './accountStorageQuota.js';
import { authoredReviewColor } from './reviewIdentity.js';
import { AuthoredClientName } from './AiReviewIdentity.jsx';
import { LocalDraftStatus } from './DraftSaveNotice.jsx';
import { fileSize } from './project.js';
import './account-room-status.css';

const compactQuery = '(max-width: 520px) and (max-height: 600px)';

function subscribeLayout(change) {
  const query = matchMedia(compactQuery);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
}

const compactLayout = () => matchMedia(compactQuery).matches;

export function CloudSaveActions({ status, cloud, save, saveFresh, disabled, saveControl }) {
  const { t } = useLanguage();
  const retrying = ['retry', 'snapshot-writes-busy', 'snapshot-storage-unavailable'].includes(cloud.status);
  const checkReceipt = cloud.status === 'retry' && cloud.canRetryOffline === true;
  const canSave = Boolean(save) && !disabled && cloud.available !== false &&
    (status === 'synced' || checkReceipt) && !['saving', 'saved', 'closed', 'session-changed', 'project-recovery-read-only'].includes(cloud.status);
  const canSaveFresh = status === 'synced' && cloud.canSaveFresh && saveFresh;
  const ignoreRepeat = (event) => {
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
  };
  return <div className="latex-account-room-save-actions">
    <Button ref={saveControl} icon={CloudUpload} variant="primary" aria-disabled={!canSave || undefined}
      onKeyDown={ignoreRepeat} onClick={() => { if (canSave) void save(); }}>
      {retrying ? t('重试云端保存', 'Retry cloud save') : t('保存云端版本', 'Save cloud version')}
    </Button>
    {canSaveFresh && <Button disabled={!canSave} onKeyDown={ignoreRepeat} onClick={() => void saveFresh()}>
      {t('保存云端版本', 'Save cloud version')}
    </Button>}
  </div>;
}

export default function AccountRoomStatus({ status, issue, retryState, cloud, workingDraft, presence, projectFiles, save, saveFresh, leave, retry, overlayOpen, manageStorage,
  openAccountProjects, localDraft, persistent, downloadSource, detailsRef, headerStatus, openVersions }) {
  const { t, locale, formatNumber } = useLanguage();
  const draft = useId();
  const cloudState = useId();
  const compact = useSyncExternalStore(subscribeLayout, compactLayout);
  const [details, setDetails] = useState(false);
  const [peopleRoom, setPeopleRoom] = useState(null);
  const detailsLauncher = useRef(null);
  const [saveControl, focusSave] = useFocusRequest({ preventScroll: true });
  const [detailsControl, focusDetails] = useFocusRequest({ preventScroll: true });
  const [leaveControl, focusLeave] = useFocusRequest({ preventScroll: true });
  const openDetails = useCallback((launcher) => {
    if (details || overlayOpen || peopleRoom || !launcher?.isConnected || launcher.ownerDocument.querySelector('dialog[open]')) return false;
    detailsLauncher.current = launcher;
    launcher.focus({ preventScroll: true });
    setDetails(true);
    return true;
  }, [details, overlayOpen, peopleRoom]);
  useImperativeHandle(detailsRef, () => openDetails, [openDetails]);
  useLayoutEffect(() => {
    if (details) return;
    const launcher = detailsLauncher.current;
    detailsLauncher.current = null;
    if (launcher?.isConnected && !overlayOpen && !launcher.ownerDocument.querySelector('dialog[open]')) {
      launcher.focus({ preventScroll: true });
    }
  }, [details, overlayOpen]);
  useEffect(() => { setDetails(false); }, [compact]);
  const transferLimited = issue === 'frame-too-large';
  const accessLost = issue === 'access-lost';
  const historyChanged = issue === 'history-changed';
  const sessionUnverified = issue === 'session-unverified';
  const recoveryReadOnly = issue === 'project-recovery-read-only';
  const localOnly = transferLimited || accessLost || historyChanged || sessionUnverified || issue === 'session-changed' || recoveryReadOnly;
  const label = recoveryReadOnly ? accountQuotaMessage(issue, t) : accountRoomConnectionLabel({ status, issue, retryState }, t, locale);
  const cloudStatus = cloud.status;
  const showCloud = cloudStatus !== 'closed' && !accessLost && !historyChanged &&
    (!recoveryReadOnly || cloud.canRetryOffline || ['saving', 'historical', 'unconfirmed'].includes(cloudStatus));
  const showRetry = retry && status !== 'synced' && !recoveryReadOnly;
  const showSourceDownload = localOnly && downloadSource;
  const checkSize = cloudStatus === 'too-large' || issue === 'frame-too-large' && cloudStatus !== 'session-changed';
  const sizeIssue = useMemo(() => checkSize ? roomFileSizeIssue(Object.entries(projectFiles).flatMap(([path, data]) =>
    typeof data === 'string' || data instanceof Uint8Array ? [[path, fileSize(data)]] : [])) : null, [checkSize, projectFiles]);
  const sizeMessage = sizeIssue?.kind === 'file' ? t('“{name}”单独就超出云端保存的大小上限。',
    '{name} alone exceeds the cloud save size limit.', { name: sizeIssue.path }) : sizeIssue ?
    t('项目文件合计超出云端保存的大小上限。', 'The project files together exceed the cloud save size limit.') : '';
  const checkingCloud = cloud.available === false;
  const revision = cloud.revision === null ? '' : formatNumber(cloud.revision);
  const retryTime = Number.isFinite(cloud.retryAt) &&
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(cloud.retryAt);
  const waitMessage = retryTime ? t('可于 {time} 后重试云端保存。', 'Try saving again after {time}.', { time: retryTime }) : '';
  const withWait = (message) => waitMessage ? message + ' ' + waitMessage : message;
  const busy = t('云端保存服务暂时繁忙。', 'The cloud save service is busy.');
  const storageUnavailable = t('云端存储空间暂时已满。本机草稿仍可编辑。',
    'Cloud storage is temporarily full. Your local draft stays open.');
  const dailyLimit = t('项目所有者已用完今日的云端保存次数。', 'The project owner has reached the daily cloud save limit.');
  const serviceDailyLimit = t('账户服务已用完今日的共享云端保存次数。', 'The account service has reached its shared daily cloud save limit.');
  const serviceStorageLimit = t('账户服务的共享云端存储空间已满。', 'Shared cloud storage for the account service is full.');
  const workingLabel = status === 'synced' && workingDraftLabel(workingDraft, t);
  const savedVersion = t('云端已保存版本 {revision}。', 'Cloud version {revision} saved.', { revision });
  const authorship = !localOnly && !checkingCloud && (cloudStatus === 'saved' || cloudStatus === 'changed') && cloud.actor &&
    proposalAuthorship({ submittedBy: cloud.actor, mcpClient: cloud.actor.mcpClient });
  const sessionNotice = t('无法确认当前协作会话。请重新加入协作后再保存。本机草稿仍可编辑。',
    'This live room could not verify your session. Join the live room again to save. Your local draft stays open.');
  const quotaMessage = cloudStatus === 'account-quota-limit' && !openAccountProjects
    ? t('项目所有者的账户已达到 100 MB 存储上限。请让所有者腾出空间。',
      'The project owner’s account is at its 100 MB storage limit. Ask the owner to free space.')
    : accountQuotaMessage(cloudStatus, t);
  const message = sessionUnverified ? sessionNotice : checkingCloud ? t('正在核对云端保存…', 'Checking cloud save…') : ({
    saving: t('正在保存云端版本…', 'Saving cloud version…'),
    saved: savedVersion,
    changed: cloud.contentMatches ? t('内容与云端版本 {revision} 一致。', 'Content matches cloud version {revision}.', { revision })
      : workingLabel && compact ? savedVersion : t('上次保存的是版本 {revision}。当前改动尚未存为新版本。',
      'Cloud version {revision} saved. New changes are pending.', { revision }),
    retry: withWait(t('未收到云端保存确认。重试可核对同一笔保存。', 'Cloud save unconfirmed. Retry to check the same save.')),
    'snapshot-writes-busy': withWait(busy),
    'snapshot-storage-unavailable': storageUnavailable,
    historical: transferLimited ? t('上次云端 v{revision} · 当前待保存', 'Prior cloud v{revision} · pending', { revision })
      : t('先前保存的云端版本 {revision} 已确认。请另行保存当前草稿。',
      'Cloud version {revision} was saved earlier. Save the current draft separately.', { revision }),
    unconfirmed: t('尚未查到上次保存的已提交回执。可以将当前稿保存为云端版本。',
      'Could not find a committed receipt for the earlier save. You can save the current draft as a cloud version.'),
    'revision-changed': t('云端版本已有变化。再次保存将检查当前稿。', 'The cloud version changed. Save again to check this draft.'),
    'head-not-covered': missingSharedEditsMessage(t),
    'snapshot-main-missing': t('云端保存需要主 .tex 文件。请打开现有的 .tex 文件，在“文件操作”中选择“设为主文件”，然后再次保存。',
      'Cloud save needs a main .tex file. Open an existing .tex file and choose Set as main document in File actions, then save again.'),
    conflict: t('保存遇到版本冲突。请从项目列表核对最新版本。', 'A save conflicted with another version. Check the latest version in the project list.'),
    access: t('请使用有编辑权限的账户登录后保存。', 'Sign in with editing access to save.'),
    'session-changed': sessionNotice,
    'daily-limit': withWait(dailyLimit),
    'storage-limit': t('项目所有者的云端存储空间已满。', 'The project owner has reached the cloud storage limit.'),
    'service-daily-limit': withWait(serviceDailyLimit),
    'service-storage-limit': openAccountProjects ? [serviceStorageLimit,
      t('可在在线项目中释放所拥有项目的旧版本。', 'Free space by releasing an older version of a project you own.')].join(' ') : serviceStorageLimit,
    'too-large': sizeMessage || t('当前稿超出单次云端保存的大小限制。', 'This draft exceeds the cloud save size limit.'),
    failed: t('未能保存云端版本。请重试。', 'Could not save a cloud version. Try again.'),
  })[cloudStatus] ?? quotaMessage;
  const cloudNotes = [(checkingCloud || cloudStatus !== 'too-large') && transferLimited && sizeMessage, workingLabel].filter(Boolean).join(' · ');
  const shortLabel = compact && (recoveryReadOnly ? label : accountRoomConnectionLabel({ status, issue, retryState, compact }, t, locale));
  const shortSaved = t('云端 v{revision} 已保存', 'Cloud saved v{revision}', { revision });
  const writer = authorship && <strong className="latex-cloud-writer" style={{ '--writer-color': authoredReviewColor(authorship) }}>
    <AuthoredClientName {...authorship} />
  </strong>;
  const writerDetail = writer && <span className="latex-cloud-writer-detail"><bdi>v{revision}</bdi> {t('保存人', 'Saved by')} {writer}</span>;
  const cloudMessage = message || cloudNotes ? <>
    {writer && cloudStatus === 'saved' ? <>{shortSaved} {writer}</> : message}
    {message && cloudNotes && ' · '}{cloudNotes}
  </> : null;
  const shortCloud = checkingCloud ? t('核对云端中…', 'Checking cloud…') : ({
    idle: '',
    closed: '',
    saving: t('保存云端中…', 'Saving to cloud…'),
    saved: shortSaved,
    changed: cloud.contentMatches ? message : workingLabel ? [shortSaved, workingLabel].join(' · ')
      : t('云端 v{revision} · 待保存', 'Cloud v{revision} · pending', { revision }),
    retry: withWait(t('云端需重试', 'Cloud retry needed')),
    'snapshot-writes-busy': withWait(busy),
    'snapshot-storage-unavailable': storageUnavailable,
    historical: t('上次云端 v{revision} · 当前待保存', 'Prior cloud v{revision} · pending', { revision }),
    unconfirmed: t('云端保存待确认', 'Cloud save unconfirmed'),
    'session-changed': t('协作会话无法确认', 'Room session unverified'),
    'daily-limit': waitMessage || t('今日云端保存次数已用完', 'Daily cloud save limit reached'),
    'service-daily-limit': waitMessage || serviceDailyLimit,
    'service-storage-limit': serviceStorageLimit,
    'snapshot-main-missing': t('请选择主 .tex 文件', 'Choose a main .tex file'),
    'too-large': t('超出云端保存大小限制', 'Cloud save size limit'),
  })[cloudStatus] ?? quotaMessage ?? t('请核对云端保存', 'Check cloud save');
  const compactMessage = authorship || workingDraft === 'unavailable' ? cloudMessage : shortCloud || workingLabel;
  const cloudIndicator = checkingCloud || cloudStatus === 'saving' || cloudStatus === 'idle' ? 'checking'
    : !issue && (cloudStatus === 'saved' || cloud.contentMatches) ? 'saved' : 'attention';
  const detailsTitle = t('协作详情', 'Room details');
  const cloudSaveTitle = t('云端保存', 'Cloud save');
  const cloudLauncher = !compact && showCloud;
  const launcher = cloudLauncher ? cloudSaveTitle : detailsTitle;
  const singleRow = !compact && status === 'synced' && !localOnly && !checkingCloud &&
    ['idle', 'saving', 'saved', 'changed'].includes(cloudStatus);
  const summaryInHeader = headerStatus && singleRow && !issue && workingDraft !== 'unavailable';
  const showInlineMessage = !summaryInHeader || authorship;
  const online = status === 'synced' && !localOnly ? presence : null;
  const count = online && formatNumber(online.count);
  const peopleTitle = online && t('房间在线成员（{count}）', 'Online room members ({count})', { count });
  useEffect(() => {
    if (!peopleRoom || (!compact && online?.roomEpoch === peopleRoom)) return;
    setPeopleRoom(null);
    if (!compact && !overlayOpen) focusLeave();
  }, [peopleRoom, compact, online?.roomEpoch, overlayOpen, focusLeave]);

  const people = online && <>
    <ul className="latex-account-room-people">
      {online.members.map((member) => <li key={member.id}>
        <span><bdi>{member.displayName ?? t('项目成员 {member}', 'Project member {member}', { member: member.id.slice(0, 8) })}</bdi>
          {member.id === online.selfId && <> · {t('你', 'You')}</>}</span>
        <span className="muted">{member.role === 'owner' ? t('所有者', 'Owner') : t('编辑者', 'Editor')}</span>
      </li>)}
    </ul>
    {online.members.length < online.count && <p className="muted">{t('显示 {shown} / {count}', 'Showing {shown} of {count}', {
      shown: formatNumber(online.members.length), count,
    })}</p>}
  </>;

  const detailsButton = <Button ref={detailsControl} icon={compact ? undefined : cloudLauncher ? CloudUpload : Info}
    aria-label={launcher} title={launcher} aria-haspopup="dialog" aria-describedby={cloudLauncher && cloudMessage && showInlineMessage ? cloudState : undefined}
    onClick={(event) => openDetails(event.currentTarget)}>{cloudLauncher ? cloudSaveTitle : compact && t('详情', 'Details')}</Button>;

  const saveActions = showCloud && <CloudSaveActions status={status} cloud={cloud} save={save} saveFresh={saveFresh} saveControl={saveControl} />;
  const recoveryActions = (restoreFocus) => <>
    {manageStorage && <Button aria-haspopup="dialog" onClick={() => manageStorage(restoreFocus)}>{t('云端存储', 'Cloud storage')}</Button>}
    {openAccountProjects && <Button aria-haspopup="dialog" onClick={({ currentTarget }) => {
      currentTarget.focus({ preventScroll: true });
      openAccountProjects();
    }}>{t('在线项目', 'Online projects')}</Button>}
  </>;

  const showDraftState = localOnly || (!compact && status === 'offline');
  const controls = <>
    <div className="latex-account-room-connection">
      {!summaryInHeader && <strong role={localOnly ? 'alert' : 'status'}>{label}</strong>}
      {!compact && detailsButton}
      {!compact && online && <Button icon={Users} aria-label={peopleTitle} title={peopleTitle} aria-haspopup="dialog" onClick={(event) => {
        event.currentTarget.focus({ preventScroll: true });
        setPeopleRoom(online.roomEpoch);
      }}>{count}</Button>}
    </div>
    <span id={draft} className={'latex-account-room-draft' + (showDraftState ? '' : ' latex-account-room-reassurance')}>{showDraftState
      ? <LocalDraftStatus draft={localDraft} persistent={persistent} />
      : t('离开后仍可编辑本机稿。', 'The local draft stays open.')}</span>
    <Button ref={leaveControl} icon={LogOut} className="latex-account-room-leave" aria-label={t('离开协作', 'Leave live room')} aria-describedby={draft}
      onClick={(event) => {
        // Release modal focus before the workbench focuses its project list.
        if (compact) event.currentTarget.closest('dialog')?.close();
        leave();
      }}>
      {t('离开协作', 'Leave live room')}
    </Button>
    {(showCloud || showRetry || showSourceDownload || recoveryReadOnly && openAccountProjects) && <div className="latex-account-cloud" data-cloud-save={showCloud ? cloudStatus : undefined}
      data-cloud-revision={showCloud ? cloud.revision : undefined}>
      {showRetry && <Button icon={RefreshCw} onClick={retry} disabled={status === 'connecting' || retryState != null}>{t('重试连接', 'Retry')}</Button>}
      {showSourceDownload && <Button icon={FileArchive} onClick={downloadSource}>{t('下载源码 ZIP', 'Download source ZIP')}</Button>}
      {showCloud && showInlineMessage && <span id={cloudState} role="status">
        {cloudMessage}
        {compact && cloudStatus === 'changed' && writerDetail}
      </span>}
      {compact && saveActions}
      {(compact || !details) && recoveryActions(compact ? focusSave : focusDetails)}
    </div>}
    {compact && online && <section aria-label={peopleTitle}>
      <h3>{peopleTitle}</h3>{people}
    </section>}
  </>;
  return <aside className="latex-account-room-status" aria-label={t('实时协作', 'Live collaboration')} data-connection={status}
    data-single-row={singleRow || undefined}>
    {compact ? <>
      <div className="latex-account-room-summary" role={localOnly ? undefined : 'status'}>
        <strong role={localOnly ? 'alert' : undefined}>{shortLabel}</strong>
        {localOnly && <LocalDraftStatus draft={localDraft} persistent={persistent} />}
        {online && <span>{peopleTitle}</span>}
        {showCloud && compactMessage && <span>{compactMessage}</span>}</div>
      {detailsButton}
    </> : <>
      {controls}
      {online && online.roomEpoch === peopleRoom && <Dialog title={peopleTitle} active={!overlayOpen} dismiss={() => setPeopleRoom(null)}>
        {people}
      </Dialog>}
    </>}
    {details && <Dialog title={detailsTitle} className="latex-account-room-dialog" active={!overlayOpen}
      initialFocus={saveControl} dismiss={() => setDetails(false)}>
      {compact ? controls : <>
        <ol className="latex-save-timeline">
          <li>
            <strong>{t('本机草稿', 'Local draft')}</strong>
            <LocalDraftStatus draft={localDraft} persistent={persistent} />
          </li>
          <li data-indicator={issue || workingDraft === 'unavailable' ? 'attention'
            : status !== 'synced' || workingDraft === 'pending' ? 'checking' : 'saved'}>
            <strong>{t('实时协作', 'Live collaboration')}</strong>
            <span>{label}</span>
            {workingLabel && <span>{workingLabel}</span>}
          </li>
          {showCloud && <li data-indicator={cloudIndicator}>
            <strong>{cloudSaveTitle}</strong>
            <span role="status">{message || t('云端保存待确认', 'Cloud save unconfirmed')}
              {transferLimited && cloudStatus !== 'too-large' && sizeMessage && ' · ' + sizeMessage}
              {writerDetail}
            </span>
          </li>}
        </ol>
        {saveActions}
        {openVersions && <Button onClick={() => {
          const origin = detailsLauncher.current;
          setDetails(false);
          openVersions(origin);
        }}>{t('版本历史', 'Version history')}</Button>}
        {(manageStorage || openAccountProjects) && <div className="latex-account-room-save-actions">{recoveryActions(focusSave)}</div>}
      </>}
    </Dialog>}
  </aside>;
}
