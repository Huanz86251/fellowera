import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { Clock3, Cloud, FileArchive, FileDiff, FileText, FolderOpen, Link2, LockKeyhole, LogIn, Plus } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, useFocusRequest } from '../shared/ui.jsx';
import { webLocale } from '../app/web-locales.js';
import { BrowserStorage, DraftSize } from './BrowserStorage.jsx';
import localCopy from './local-drafts.json';
import { useScopedCopy } from '../shared/use-scoped-copy.js';
import { roomDraftLabel, roomOverlapMessages } from './accountRoomCopy.js';
import { checkRoomDestination, inviteCode, inviteLink, localInviteAddress, pastedInvite, relayAddress, roomConnectionIssue } from './collaboration.js';
import { liveRoomsEnabled, localProjectModified, rememberedRoom } from './library.js';

export function ProjectDialog({ current, rename, canDeleteCurrent, retained, items, id, dismiss, choose, newProject, remove, importZip, openZipWithOptions, importError, importActivity, openFolder,
  openAccountProjects, openSharedProject, publicAccountLink, lockedDraftNotice }) {
  const { t, locale } = useLanguage();
  const copy = localCopy[webLocale(locale).id] ?? localCopy.en;
  const [query, setQuery] = useState('');
  const [order, setOrder] = useState('newest');
  const [checked, setChecked] = useState([]);
  const [busy, setBusy] = useState(false);
  const [pendingId, setPending] = useState(null);
  const deleteTrigger = useRef(null);
  const [newTitle, setNewTitle] = useState(current || '');
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'medium' });
  const normalize = text => text.normalize('NFKC').toLocaleLowerCase(locale);
  const search = normalize(query.trim());
  const names = new Map();
  const times = new Map();
  for (const item of items) {
    names.set(item.title, (names.get(item.title) ?? 0) + 1);
    times.set(item.id, localProjectModified(item.id));
  }
  const filtered = items.filter(item => !search || normalize(item.title).includes(search) || normalize(item.id).includes(search))
    .sort((a, b) => {
      if (order === 'name') return a.title.localeCompare(b.title, locale, { numeric: true });
      const first = times.get(a.id);
      const second = times.get(b.id);
      if (!first || !second) return Number(Boolean(second)) - Number(Boolean(first));
      return order === 'newest' ? second - first : first - second;
    });
  const selected = filtered.filter(item => checked.includes(item.id) && (item.id !== id || canDeleteCurrent));
  const fromOverleaf = filtered.filter(item => item.importOrigin === 'overleaf');
  const labelFor = item => names.get(item.title) > 1 ? item.title + ' · ' + item.id.slice(-6) : item.title;
  function mark(itemId, value) {
    setPending(null);
    setChecked(value ? [...checked, itemId] : checked.filter(key => key !== itemId));
  }
  async function confirmDeletion(rows) {
    setBusy(true);
    try {
      await remove(rows.map(item => item.id));
      setChecked([]);
      setPending(null);
    } finally { setBusy(false); }
  }
  function projectRow(item) {
    const joined = Number.isSafeInteger(item.roomJoinedAt) ? new Date(item.roomJoinedAt) : null;
    const roomDate = joined && Number.isFinite(joined.getTime()) ? joined : null;
    const modified = times.get(item.id);
    const deletable = item.id !== id || canDeleteCurrent;
    const name = labelFor(item);
    const label = t('修改时间', 'Modified');
    const changed = modified ? dateFormat.format(modified) : '—';
    const room = roomDate && roomDraftLabel(locale) + ' · ' + dateFormat.format(roomDate);
    const description = [room, label + ' · ' + changed].filter(Boolean).join(' · ');
    return <div key={item.id}>
      {deletable && <label className="latex-draft-checkbox">
        <input type="checkbox" checked={selected.includes(item)} disabled={busy}
          aria-label={t('选择', 'Select') + ' ' + name} onChange={event => mark(item.id, event.target.checked)} />
      </label>}
      <button type="button" className="latex-project-row" onClick={() => choose(item.id)} aria-current={item.id === id || undefined}
        aria-label={item.title} disabled={busy} aria-description={name + ' · ' + description}>
        <FolderOpen size={18} aria-hidden="true" /><span>
          <strong><bdi>{item.title}</bdi>{name !== item.title && <> · <bdi>{item.id.slice(-6)}</bdi></>}</strong>
          {roomDate && <small>{roomDraftLabel(locale)} · <time className="latex-room-joined" dateTime={roomDate.toISOString()}>{dateFormat.format(roomDate)}</time></small>}
          <small>{label} · {modified ? <time className="latex-project-modified" dateTime={modified.toISOString()}>{changed}</time> : changed}<DraftSize id={item.id} modified={modified?.getTime()} /></small>
        </span>
        {item.id === id && <small>{t('当前项目', 'Current')}</small>}</button>
      {deletable && <Button variant="danger" disabled={busy} aria-description={name + ' · ' + description}
        aria-expanded={pendingId === item.id} onClick={event => {
          deleteTrigger.current = event.currentTarget;
          setPending(pendingId === item.id ? null : item.id);
        }}>{t('删除', 'Delete')}</Button>}
      {deletable && pendingId === item.id && <div className="latex-delete-project">
        <p>{t('从此浏览器删除项目 ', 'Delete from this browser? ') + name}</p>
        <Button autoFocus disabled={busy} onClick={() => { setPending(null); deleteTrigger.current?.focus(); }}>{t('取消', 'Cancel')}</Button>
        <Button variant="danger" disabled={busy} onClick={() => confirmDeletion([item])}>{t('删除项目', 'Delete project')}</Button>
      </div>}
    </div>;
  }
  return <Dialog title={t('LaTeX 项目', 'LaTeX projects')} wide dismiss={dismiss}>
    {(openAccountProjects || publicAccountLink) && <div className="latex-online-project-entry">
      {openAccountProjects ? <Button icon={Cloud} variant="primary" onClick={openAccountProjects}>{t('在线项目', 'Online projects')}</Button>
        : <a className="button" href={publicAccountLink.href} onClick={publicAccountLink.onClick}><Cloud size={16} aria-hidden="true" />{publicAccountLink.label}</a>}
      {openSharedProject && <Button icon={Link2} onClick={openSharedProject}>{t('打开共享项目', 'Open shared project')}</Button>}
      <h3>{t('本机稿件', 'Drafts on this device')}</h3>
    </div>}
    {items.length > 0 && <div className="latex-draft-tools">
      <input type="search" aria-label={t('搜索', 'Search')} placeholder={t('搜索', 'Search')} value={query} disabled={busy}
        onChange={event => { setQuery(event.target.value); setChecked([]); setPending(null); }} />
      <select aria-label={t('排序方式', 'Sort by field')} value={order} disabled={busy} onChange={event => setOrder(event.target.value)}>
        <option value="newest">{copy.newest}</option>
        <option value="oldest">{copy.oldest}</option>
        <option value="name">{t('按名称从 A 到 Z 排序', 'Sort by name A–Z')}</option>
      </select>
      {selected.length > 0 && pendingId !== 'bulk' && <Button variant="danger" disabled={busy} onClick={event => {
        deleteTrigger.current = event.currentTarget;
        setPending('bulk');
      }}>{t('删除所选项', 'Delete selected')} ({selected.length})</Button>}
    </div>}
    {selected.length > 0 && pendingId === 'bulk' && <div className="latex-delete-project">
      <p>{t('从此浏览器删除项目 ', 'Delete from this browser? ')} ({selected.length})</p>
      <ul>{selected.map(item => <li key={item.id}><bdi>{labelFor(item)}</bdi></li>)}</ul>
      <Button autoFocus disabled={busy} onClick={() => setPending(null)}>{t('取消', 'Cancel')}</Button>
      <Button disabled={busy} variant="danger" onClick={() => confirmDeletion(selected)}>{t('删除所选项', 'Delete selected')}</Button>
    </div>}
    {search && !filtered.length && <p role="status">{t('无结果', 'No results')}</p>}
    <div className="latex-project-list">
      {lockedDraftNotice && <div>
        <button type="button" className="latex-project-row" onClick={openAccountProjects}>
          <LockKeyhole size={18} aria-hidden="true" />{lockedDraftNotice}
        </button>
      </div>}
      {filtered.filter(item => item.importOrigin !== 'overleaf').map(projectRow)}
      {fromOverleaf.length > 0 && <>
        <h3 className="latex-overleaf-projects-heading">{t('从 Overleaf 导入', 'Imported from Overleaf')}</h3>
        {fromOverleaf.map(projectRow)}
      </>}

    </div>
    {current && <form className="latex-dialog-form" onSubmit={(event) => { event.preventDefault(); if (newTitle.trim()) rename(newTitle.trim()); }}>
      <div className="latex-form-row">
        <label>{t('当前项目名称', 'Current project name')}<input maxLength={120} value={newTitle} onChange={(event) => setNewTitle(event.target.value)} /></label>
        <Button className="latex-project-rename" type="submit" disabled={!newTitle.trim() || newTitle.trim() === current}>{t('更改项目名', 'Rename project')}</Button>
      </div>
    </form>}
    <BrowserStorage copy={copy} retained={retained} />
    {importError && <p className="error-text" role="alert"><FailureMessage failure={importError} /></p>}
    {importActivity}
    <div className="dialog-actions latex-project-actions"><Button icon={FileArchive} onClick={importZip}>{t('打开 ZIP / .tex', 'Open ZIP / .tex')}</Button>
      {openFolder && <Button icon={FolderOpen} onClick={openFolder}>{t('打开项目文件夹', 'Open project folder')}</Button>}
      <Button icon={Plus} variant={openAccountProjects ? undefined : 'primary'} onClick={newProject}>{t('新建项目', 'New project')}</Button></div>
    {openZipWithOptions && <button type="button" className="latex-link-button" onClick={openZipWithOptions}>
      {t('按文件名选项打开 ZIP', 'Open ZIP with file name options')}
    </button>}
  </Dialog>;
}

function JoinRoomForm({ invitation, entry, join, back, activeRoom }) {
  const { t } = useLanguage();
  const [value, setValue] = useState('');
  const [name, setName] = useState(() => invitation ? rememberedRoom(invitation.id)?.name || '' : '');
  const [error, setError] = useState('');
  const [opening, setOpening] = useState(false);
  const pending = useRef(null);
  const candidate = invitation || pastedInvite(value);
  const target = candidate && !candidate.invalid ? candidate : null;

  useEffect(() => () => pending.current?.abort(), []);

  async function submit(event) {
    event.preventDefault();
    if (pending.current) return;
    if (!target) {
      setError(t('请粘贴邀请链接或房间码。', 'Paste a valid invitation link or room code.'));
      return;
    }
    const request = new AbortController();
    pending.current = request;
    setError('');
    setOpening(true);
    try {
      checkRoomDestination(target, activeRoom);
      await join(target, name, request.signal);
    } catch (failure) { if (!request.signal.aborted) setError(roomConnectionIssue(failure, t)); }
    finally {
      pending.current = null;
      if (!request.signal.aborted) setOpening(false);
    }
  }

  return <form className="latex-dialog-form latex-room-join" onSubmit={submit}>
    {!invitation && <label>{t('邀请链接或房间码', 'Invitation link or room code')}
      <textarea ref={entry} rows={3} required value={value} spellCheck={false} autoComplete="off" disabled={opening}
        onChange={(event) => { setValue(event.target.value); setError(''); }} /></label>}
    {target && <p className="latex-room-destination">
      {t('加入后，此项目通过下方中继同步。', 'Joining syncs this project through the relay below.')}
      <code>{target.server}</code>
    </p>}
    <label>{t('显示名称', 'Display name')}
      <input value={name} onChange={(event) => setName(event.target.value)} maxLength={48} disabled={opening} /></label>
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    <div className="dialog-actions">
      {back && <Button type="button" onClick={() => { pending.current?.abort(); back(); }}>{t('返回', 'Back')}</Button>}
      <Button type="submit" variant="primary" disabled={opening}>{opening ? t('正在打开房间…', 'Opening room…') : t('加入项目', 'Join project')}</Button>
    </div>
  </form>;
}

export function RoomOverlapNotice({ overlap, reviewOverlap, keepCurrent }) {
  const { locale } = useLanguage();
  const { label, title, summary, compare, keep } = roomOverlapMessages(locale);
  return <aside className="latex-room-overlap" aria-label={label}>
    <strong role="status">{title}</strong>
    <p>{summary}</p>
    <small><bdi>{overlap.files.join(', ')}</bdi></small>
    <div className="latex-inline-actions">
      <Button icon={FileDiff} onClick={reviewOverlap}>{compare}</Button>
      <Button onClick={keepCurrent}>{keep}</Button>
    </div>
  </aside>;
}

export function ShareDialog({ session, room, displayName, dismiss, launcherLabel, connect, disconnect, join, report, canReview, reviewCopy, openReview,
  openVersions, openEvidence, evidenceReady, overlap, reviewOverlap, keepCurrent }) {
  const { t } = useLanguage();
  const [endpoint, setEndpoint] = useState(room?.server || '');
  const [name, setName] = useState(displayName);
  const [error, setError] = useState('');
  const [joining, setJoining] = useState(false);
  const [connectButton, focusConnect] = useFocusRequest();
  const [joinButton, focusJoinButton] = useFocusRequest();
  const [inviteField, focusInviteField] = useFocusRequest();
  const link = room?.server && inviteLink(room.server, session.id);
  const localRelay = room?.server && localInviteAddress(room.server);
  const code = link && !localRelay ? inviteCode(room.server, session.id) : '';
  const preferCode = Boolean(code && localInviteAddress(location.href));
  const joinLabel = t('加入房间', 'Join a room');
  const joinPath = launcherLabel + ' → ' + joinLabel;
  const offlineReview = t('离线审阅', 'Offline review');
  const invitation = useScopedCopy(link, { active: !joining && Boolean(link) });
  async function copyInvitation(value, message) {
    try {
      if (await invitation.copy(value)) report(message);
    } catch (failure) { setError(failure.message); }
  }
  return <Dialog title={liveRoomsEnabled ? t('实时协作', 'Live collaboration') : offlineReview} wide dismiss={dismiss}
    description={!liveRoomsEnabled || joining ? undefined : session.persistent
      ? t('房间通过主机上的中继同步。每位成员都在自己的浏览器中保有本机稿件和版本。', 'The room syncs through the host’s relay. Each member keeps a local draft and versions in their own browser.')
      : t('房间通过主机上的中继同步。当前浏览器仅在此会话中保留稿件。', 'The room syncs through the host’s relay. This browser keeps the draft for this session.')}>
    {liveRoomsEnabled && joining && <JoinRoomForm entry={inviteField} join={join} activeRoom={room && { id: session.id, server: room.server }}
      back={() => { setJoining(false); focusJoinButton(); }} />}
    {liveRoomsEnabled && !joining && <>
    {room && <div className="latex-share-state">
      <strong role="status">{room.synced ? t('已同步', 'Synced') : room.status === 'disconnected' ? t('已断线，等待重连', 'Disconnected. Reconnecting…') : t('正在连接…', 'Connecting…')}</strong>
      <span>{room.status === 'disconnected' && canReview
        ? session.persistent
          ? t('可以继续编辑。重连后自动接收房间更新，更新前的稿件可在本机版本中查看。', 'Keep editing here. Room updates arrive automatically on reconnect, with the previous draft in Local versions.')
          : t('此窗口可以继续编辑。重连后会收到房间更新。', 'You can keep editing in this window. Room updates arrive on reconnect.')
        : room.peers.length ? room.peers.join(' · ') : t('等待其他协作者', 'Waiting for collaborators')}</span>
      {session.persistent && canReview && <Button type="button" icon={Clock3} onClick={openVersions}>{t('查看本机版本', 'View local versions')}</Button>}
    </div>}
    {overlap && <RoomOverlapNotice overlap={overlap} reviewOverlap={reviewOverlap} keepCurrent={keepCurrent} />}
    <Button className="latex-join-room-action" ref={joinButton} icon={LogIn} type="button"
      onClick={() => { setJoining(true); focusInviteField(); }}>{joinLabel}</Button>
    <form className="latex-dialog-form" onSubmit={(event) => {
      event.preventDefault();
      try { connect(relayAddress(endpoint), name); setError(''); } catch (failure) { setError(failure.message); }
    }}>
      <label>{t('中继地址', 'Relay address')}<input disabled={Boolean(room)} value={endpoint} onChange={(event) => setEndpoint(event.target.value)}
        required placeholder="wss://your-domain.example/latex-sync" autoComplete="off" /></label>
      <label>{t('显示名称', 'Display name')}<input disabled={Boolean(room)} value={name} onChange={(event) => setName(event.target.value)} maxLength={48} /></label>
      {link && <label>{t('邀请链接（持有者可编辑）', 'Invite link (grants edit access)')}<input readOnly value={link} onFocus={(event) => event.target.select()} /></label>}
      {code && <label>{t('房间码（持有者可编辑）', 'Room code (grants edit access)')}<input readOnly value={code} onFocus={(event) => event.target.select()} /></label>}
      {localRelay && <p className="latex-help">{t('此中继仅在本设备可用。要让其他设备加入，请连接它们可以访问的 WSS 中继。',
        'This relay is on this device. To invite another device, connect to a WSS relay it can reach.')}</p>}
      {preferCode && <p className="latex-help">{t('邀请链接打开的是本机页面。把房间码发给对方，让对方在 FellowEra 中打开「{path}」。',
        'The link opens this device’s page. Send the room code so the recipient can use {path} in FellowEra.',
        { path: joinPath })}</p>}
      {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
      <div className="dialog-actions">
        {room ? <>
          <Button key="disconnect" type="button" onClick={(event) => {
            // The browser's default action still belongs to the outgoing control.
            event.preventDefault();
            disconnect();
            focusConnect();
          }}>{t('断开', 'Disconnect')}</Button>
          {code && <Button key="room-code" type="button" variant={preferCode ? 'primary' : undefined}
            onClick={() => copyInvitation(code, t('已复制房间码', 'Room code copied'))}>{t('复制房间码', 'Copy room code')}</Button>}
          <Button key="invite" type="button" variant={preferCode ? undefined : 'primary'} onClick={() => copyInvitation(link, t('已复制邀请链接', 'Invite link copied'))}>
            {t('复制邀请链接', 'Copy invite link')}</Button>
        </> : <Button key="connect" ref={connectButton} type="submit" variant="primary">{t('连接', 'Connect')}</Button>}
      </div>
    </form>
    </>}
    {!joining && canReview && <section className="latex-share-review" aria-label={liveRoomsEnabled ? offlineReview : undefined}>
      {liveRoomsEnabled && <strong>{offlineReview}</strong>}
      <p className="latex-help">{t('接收方可在已准备离线编译资源的 FellowEra 中打开 ZIP 续编。回传的修改可在这里核对。',
        'Recipients can edit the review ZIP offline after FellowEra has cached the required compiler resources. Review returned changes here.')}</p>
      <div className="latex-inline-actions">
        <Button onClick={() => openReview(reviewCopy ? 'return' : 'send')}>{reviewCopy
          ? t('下载还稿 ZIP', 'Download return ZIP') : t('发出审阅 ZIP', 'Send a review ZIP')}</Button>
        <Button onClick={() => openReview('incoming')}>{t('收回审阅修改', 'Review returned changes')}</Button>
        {openEvidence && <Button onClick={openEvidence} disabled={!evidenceReady}>
          {t('导出带证据的稿件', 'Export manuscript with evidence')}</Button>}
      </div>
      {openEvidence && !evidenceReady && <p className="latex-help">
        {t('编译当前稿件后，可导出带证据的 ZIP。', 'Compile this draft to export a ZIP with evidence.')}</p>}
    </section>}
  </Dialog>;
}

export function InviteScreen({ invitation, onJoin, onDismiss }) {
  const { t } = useLanguage();
  return <main className="latex-landing">
    <div className="latex-empty-file"><FileText size={32} strokeWidth={1.3} /></div>
    <h1>{invitation.invalid ? t('邀请链接无效', 'Invalid invitation') : t('加入 LaTeX 项目', 'Join a LaTeX project')}</h1>
    {!invitation.invalid && <JoinRoomForm invitation={invitation} join={onJoin} />}
    <Button onClick={onDismiss}>{t('返回本机项目', 'Back to local projects')}</Button>
  </main>;
}
