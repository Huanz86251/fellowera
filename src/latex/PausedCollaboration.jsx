import { useLanguage } from '../shared/locale.jsx';
import { Button, WaitProgress } from '../shared/ui.jsx';
import { accountRoomConnectionLabel, pausedRoomMessages, roomDraftResumeUnavailable } from './accountRoomCopy.js';
import { accountQuotaMessage } from './accountStorageQuota.js';
import './account-room-status.css';
import './paused-collaboration.css';

export default function PausedCollaboration({ status = 'paused', issue, resume, leave, openAccountProjects, cancel, startedAt }) {
  const { t, locale } = useLanguage();
  const copy = pausedRoomMessages(locale);
  const waking = status === 'waking';
  const capacityMessage = issue === 'room-full' ? copy.busy : issue === 'room-busy' ? copy.serviceBusy : null;
  const label = accountRoomConnectionLabel({ status, issue: capacityMessage ? null : issue }, t, locale);
  const recoveryReadOnly = issue === 'project-recovery-read-only';
  const resumeUnavailable = issue === 'room-resume-unavailable';
  const failure = recoveryReadOnly ? accountQuotaMessage(issue, t)
    : capacityMessage ? capacityMessage
      : resumeUnavailable ? roomDraftResumeUnavailable(locale)
        : issue === 'local-draft-unavailable' ? copy.saveLocalDraft : issue && copy.checkAccess;
  return <aside className="latex-account-room-status latex-paused-collaboration" aria-label={t('实时协作', 'Live collaboration')} data-connection={status}>
    <div className="latex-paused-collaboration-message">
      <strong role="status">{label}</strong>
      {waking && startedAt !== undefined && <WaitProgress label={label} inline startedAt={startedAt} />}
      {!resumeUnavailable && <span className="latex-account-room-draft">{copy.localDraft}</span>}
      {failure && <span role="alert">{failure}</span>}
    </div>
    <div className="latex-paused-collaboration-actions">
      {resume && <Button variant="primary" onClick={resume} disabled={waking}>{copy.resume}</Button>}
      {cancel && <Button onClick={cancel}>{t('取消', 'Cancel')}</Button>}
      {recoveryReadOnly && openAccountProjects && <Button onClick={openAccountProjects}>{t('在线项目', 'Online projects')}</Button>}
      {leave && <Button onClick={leave}>{t('离开协作', 'Leave live room')}</Button>}
    </div>
  </aside>;
}
