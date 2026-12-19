import { useEffect, useState } from 'react';
import { CloudOff } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { pausedRoomMessages, roomDraftResumeUnavailable, roomHistoryChanged } from './accountRoomCopy.js';
import { accountRoomMatchesSession } from './accountRoomDraft.js';
import { localProjectModified } from './library.js';
import { useDraftState } from './DraftSaveNotice.jsx';
import './room-rejoin-notice.css';

export function RoomRejoinNotice({ draft, checkpointOwner, awaitingNetwork, failure, resume, openProjects, stayLocal }) {
  const { t, locale } = useLanguage();
  // Keep the last confirmed timestamp visible during the next local save.
  const modifiedAt = useDraftState(draft.draft, () => localProjectModified(draft.id)?.getTime());
  const modified = modifiedAt && new Date(modifiedAt);
  const [dismissed, setDismissed] = useState(false);
  const [scope, setScope] = useState(null);
  useEffect(() => {
    if (!checkpointOwner) return;
    let current = true;
    // The original account can read its local draft after signing back in.
    // Only the original sign-in can resume that draft's live history.
    Promise.resolve(draft.readAccountRoom()).then(binding => accountRoomMatchesSession(binding, checkpointOwner))
      .catch(() => false).then(matches => { if (current) setScope({ checkpointOwner, matches }); });
    return () => { current = false; };
  }, [draft, checkpointOwner]);
  if (dismissed) return null;
  const historyChanged = failure?.code === 'history-changed';
  const pause = pausedRoomMessages(locale);
  const retryMessage = failure?.code === 'room-full' ? pause.busy
    : failure?.code === 'room-busy' ? pause.serviceBusy : pause.checkAccess;
  const checking = checkpointOwner && scope?.checkpointOwner !== checkpointOwner;
  const separate = historyChanged || checkpointOwner && !checking && !scope.matches;
  const accessLost = failure?.code === 'access-lost' && !separate;
  const status = awaitingNetwork ? t('正在等待网络恢复。你可以继续在这里写作。', 'Waiting for the network. You can keep writing here.')
    : accessLost ? t('当前无法在线编辑此项目，本机稿仍在。恢复权限后，重新加入会共享你的修改。',
      'You can’t edit this project online. Your local draft is still here. If access returns, rejoining will share your changes.')
    : historyChanged ? roomHistoryChanged(locale)
      : separate ? roomDraftResumeUnavailable(locale)
        : t('这份本机稿尚未连接云端。回到协作后，其他成员就能看到你的本机修改。',
          'This draft is disconnected. Rejoining will share your local changes with collaborators.');
  return <div className="latex-room-rejoin">
    <div>
      <CloudOff size={17} aria-hidden="true" />
      <div>
        <span role={failure ? 'alert' : 'status'}>
          {failure && !separate && !accessLost && <strong>{retryMessage} </strong>}
          {status}
        </span>
        {modified && <div className="muted">{t('修改时间', 'Modified')} · <bdi>
          <time dateTime={modified.toISOString()}>{new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(modified)}</time>
        </bdi></div>}
      </div>
    </div>
    <div>
      {!awaitingNetwork && (separate ? <Button variant="primary" onClick={openProjects}>{t('在线项目', 'Online projects')}</Button>
        : <Button variant="primary" disabled={checking} onClick={resume}>{t('回到协作', 'Rejoin live room')}</Button>)}
      <button type="button" className="latex-link-button" onClick={() => {
        stayLocal();
        setDismissed(true);
      }}>{t('只在本机写', 'Keep editing locally')}</button>
    </div>
  </div>;
}
