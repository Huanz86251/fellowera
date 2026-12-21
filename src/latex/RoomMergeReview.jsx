import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { watchWorkspaceAccountChanges } from '../app/workspaceAccount.js';
import { exportIndexArchive } from './archive.js';
import { downloadBlob } from '../shared/io.js';
import { isPrivateAssetReference } from './privateAssetReference.js';
import { approveRoomText, takeRoomApproval } from './roomTextConflict.js';
import { roomSourceConflicts } from './roomSourceConflict.js';
import { Button, Dialog } from '../shared/ui.jsx';
import './room-merge-review.css';

function download(path, source, side) {
  const type = typeof source === 'string' ? 'text/plain;charset=utf-8' : 'application/octet-stream';
  downloadBlob(new Blob([source], { type }), side + '-' + path.split('/').at(-1));
}

function MergeDialog({ summary, current, handedOff, dismiss, compare, selectSource, minimize }) {
  const { t, formatNumber } = useLanguage();
  const [failure, setFailure] = useState(null);
  const [packing, setPacking] = useState(false);
  const archive = useRef(null);
  const [limit, setLimit] = useState(12);
  const id = current?.id;
  useLayoutEffect(() => {
    setPacking(false);
    setFailure(null);
    setLimit(12);
    return () => {
      archive.current?.abort();
      archive.current = null;
    };
  }, [summary]);
  async function downloadAll() {
    if (archive.current) return;
    const controller = new AbortController();
    archive.current = controller;
    setPacking(true);
    setFailure(null);
    try {
      const zip = await exportIndexArchive(Object.fromEntries(current.files), undefined, controller.signal);
      if (controller.signal.aborted) return;
      downloadBlob(zip, 'before-merge.zip');
      handedOff();
    } catch {
      if (!controller.signal.aborted) setFailure(t('无法生成 ZIP。请逐个下载文件。',
        'Could not create the ZIP. Download each file separately.'));
    } finally {
      if (archive.current === controller) {
        archive.current = null;
        setPacking(false);
      }
    }
  }
  const labels = {
    both: t('同一行', 'Same line'),
    room: t('房间', 'Room'),
    local: t('本机', 'Local'),
    unknown: t('待核对', 'Check'),
  };
  function jump(row) {
    try {
      selectSource({ path: row.path, line: row.line, selectionLength: row.length }, summary);
      minimize();
    } catch (error) { setFailure(error.message); }
  }
  return <Dialog wide title={t('合并摘要', 'Merge summary')} dismiss={id ? dismiss : minimize} className="latex-merge-dialog">
    <p>{t('离开期间的修改已合并。', 'Changes made while you were away have been merged.')}</p>
    {summary.resolved && <p className="latex-merge-counts">
      {t('已解决冲突 {count} 处 · 保留本机 {local} 处 · 保留房间 {room} 处',
        'Resolved conflicts · {count} · Kept local · {local} · Kept room · {room}', {
          count: formatNumber(summary.resolved.local + summary.resolved.room),
          local: formatNumber(summary.resolved.local), room: formatNumber(summary.resolved.room),
        })}
    </p>}
    {!summary.incomplete && !summary.resolved && <p className="latex-merge-counts">{t('本机修改 {local} 处，房间修改 {room} 处，其中 {both} 处在同一行。',
        'Local changes · {local} · Room changes · {room} · Same line · {both}', {
          local: formatNumber(summary.local), room: formatNumber(summary.room), both: formatNumber(summary.both),
        })}</p>}
    {summary.incomplete && id && <p className="muted">{t('部分修改无法准确区分来源或逐行列出。请对比合并前的本机稿。',
      'Some changes could not be attributed or listed by line. Compare with your local draft before the merge.')}</p>}
    {current?.files.length > 0 && <section className="latex-merge-originals">
      <div>
        <p role="alert"><strong>{t('未能保存合并前的本机版本。', 'Could not save a local version before the merge.')}</strong>{' '}
          {t('此处原文仅临时保留。请在确认关闭摘要、离开协作或再次合并前下载。',
            'These originals are temporary. Download them before dismissing this summary, leaving the room or merging again.')}</p>
        {current.files.length > 1 && <Button variant="primary" onClick={downloadAll} disabled={packing}>
          {packing ? t('正在生成 ZIP…', 'Building ZIP…') : t('下载全部 ZIP', 'Download all as ZIP')}
        </Button>}
      </div>
      <ul className="latex-merge-rows">
        {current.files.map(([path, source], index) => <li key={path}>
          <bdi>{path}</bdi>
          <Button variant={current.files.length === 1 ? 'primary' : ''} onClick={() => {
            // Keep same-named chapters distinct even outside the archive.
            download(path, source, current.files.length > 1 ? 'local-' + (index + 1) : 'local');
            handedOff(path);
          }}>{t('下载本机文件', 'Download local file')}</Button>
        </li>)}
      </ul>
    </section>}
    {failure && <p role="alert"><FailureMessage failure={failure} /></p>}
    <ol className="latex-merge-rows">
      {summary.rows.slice(0, limit).map((row, index) => <li className={'merge-' + row.side} key={index}>
        <div><strong>{labels[row.side]}</strong> <bdi>{row.path}</bdi>{' '}
          {row.line ? t('第 {line} 行', 'Line {line}', { line: formatNumber(row.line) })
            : row.removed ? t('已删除', 'Deleted') : null}
          {row.snippet && <code dir="auto">{row.snippet}</code>}</div>
        {row.line && <Button onClick={() => jump(row)}>
          {row.side === 'both' ? t('去看这一行', 'Go to this line') : t('查看', 'View')}
        </Button>}
      </li>)}
    </ol>
    {summary.rows.length > limit && <Button onClick={() => setLimit(limit + 12)}>{t('显示更多', 'Show more')}</Button>}
    {current && !current.files.length && (id
      ? <p className="muted">{t('合并前的草稿已保存到「本机版本」。', 'Your draft before the merge is in Local versions.')}</p>
      : <p role="alert">{t('未能保存合并前的本机版本。', 'Could not save a local version before the merge.')}</p>)}
    <div className="dialog-actions">
      {id && <Button onClick={() => { minimize(); compare(id); }}>{t('对比合并前的本机稿', 'Compare with local draft before merge')}</Button>}
      {current?.remaining.size
        ? <Button onClick={dismiss} disabled={packing}>{t('丢弃临时副本', 'Discard temporary copies')}</Button>
        : <Button variant="primary" onClick={dismiss} disabled={!current || packing}>{t('知道了', 'Got it')}</Button>}
    </div>
  </Dialog>;
}

function Review({ merge, disabled, ...actions }) {
  const { t, formatNumber } = useLanguage();
  const { summary, peer } = useSyncExternalStore(merge.subscribe, merge.getSnapshot);
  const [minimized, setMinimized] = useState(null);
  const [seen, setSeen] = useState(null);
  const [backup, setBackup] = useState(null);
  const replacement = peer?.replacement;
  const notice = summary ?? replacement;
  const current = backup?.notice === notice ? backup : null;
  useEffect(() => {
    setBackup(null);
    if (!notice) return;
    let active = true;
    void Promise.all([notice.backup, notice.unsaved]).then(([id, files]) => {
      if (active) setBackup({ notice, id, files, remaining: new Set(files.map(([path]) => path)) });
    });
    return () => { active = false; };
  }, [notice]);
  // A saved merged draft does not imply that the pre-merge copy was stored.
  // Even after handing a download to the browser we cannot confirm a disk write.
  const temporary = Boolean(notice && (!current || current.files.length));
  useLayoutEffect(() => {
    if (!temporary) return;
    function warn(event) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [temporary]);
  function handedOff(path) {
    setBackup(previous => {
      if (previous?.notice !== notice) return previous;
      const remaining = new Set(previous.remaining);
      if (path === undefined) remaining.clear();
      else remaining.delete(path);
      return { ...previous, remaining };
    });
  }
  useEffect(() => {
    if (minimized && minimized !== summary) setMinimized(null);
  }, [minimized, summary]);
  useEffect(() => watchWorkspaceAccountChanges(merge.clearNotices), [merge]);
  useEffect(() => {
    if (!peer || peer.replacement || disabled || summary) return;
    const timer = setTimeout(() => setSeen(peer), 6000);
    return () => clearTimeout(timer);
  }, [peer, disabled, summary]);
  if (disabled) return null;
  if (summary) return minimized === summary
    ? <Button className="latex-merge-toast" onClick={() => setMinimized(null)}>{t('查看合并摘要', 'Review merge summary')}</Button>
    : <MergeDialog summary={summary} current={current} handedOff={handedOff}
      dismiss={merge.dismiss} minimize={() => setMinimized(summary)} {...actions} />;
  return <div className="latex-merge-live" role="status" aria-live="polite" aria-atomic="true">
    {peer && seen !== peer && <div className="latex-merge-toast">
      <bdi>{peer.displayName || t('协作者', 'A collaborator')}</bdi>{' '}
      {peer.lines === null ? t('带回了离线期间的修改。', 'brought back offline changes.')
        : t('带回了离线期间的修改，涉及 {count} 行。', 'brought back offline changes. Lines affected · {count}',
          { count: formatNumber(peer.lines) })}
      {replacement && <div className="latex-merge-replaced">
        <strong>{t('房间中的文字已被替换。', 'Room text was replaced.')}</strong>{' '}
        <bdi>{replacement.path}</bdi>{' '}
        {replacement.line && t('第 {line} 行', 'Line {line}', { line: formatNumber(replacement.line) })}
        {current?.files.length > 0 && <>
          <p>{t('未能保存合并前的本机版本。', 'Could not save a local version before the merge.')}{' '}
            {t('此处原文仅临时保留。请在确认关闭摘要、离开协作或再次合并前下载。',
              'These originals are temporary. Download them before dismissing this summary, leaving the room or merging again.')}</p>
          {current.files.map(([path, source], index) => <Button key={path} onClick={() => {
            download(path, source, 'local-' + (index + 1));
            handedOff(path);
          }}>{t('下载本机文件', 'Download local file')} · <bdi>{path}</bdi></Button>)}
        </>}
        <div className="dialog-actions">
          {current?.id && <Button onClick={() => actions.compare(current.id)}>
            {t('对比合并前的本机稿', 'Compare with local draft before merge')}</Button>}
          <Button onClick={merge.dismissPeer} disabled={!current}>{current?.remaining.size
            ? t('丢弃临时副本', 'Discard temporary copies') : t('知道了', 'Got it')}</Button>
        </div>
      </div>}
    </div>}
  </div>;
}

function ConflictingFiles({ files, dismiss }) {
  const { t } = useLanguage();
  const deletion = files.some(({ local, room }) => local === undefined || room === undefined);
  const hasLocalFile = files.some(({ local }) => typeof local === 'string' || local instanceof Uint8Array);
  const privateFiles = files.some(({ local, room }) => isPrivateAssetReference(local) || isPrivateAssetReference(room));
  const title = deletion ? t('核对已删除的文件', 'Review deleted files') : t('同名文件冲突', 'Files with the same name');
  return <Dialog wide title={title} dismiss={dismiss} className="latex-merge-dialog">
    <p>{deletion ? t('如果重新加入，另一份稿件中改过的文件可能会被删除。两份稿件均未改变。',
      'Rejoining could erase a file that changed in the other draft. Both drafts are unchanged.')
      : t('已暂停重连。以下文件的两个版本无法自动合并。本机稿和房间稿都保留了原文。',
      'Rejoining stopped because these file versions could not be merged. Both drafts are unchanged.')}</p>
    <ol className="latex-merge-rows">
      {files.map(({ path, local, room }) => <li className="merge-both" key={path}>
        <div><strong><bdi>{path}</bdi></strong></div>
        {isPrivateAssetReference(local) ? <span>{t('本机私有附件', 'Local private attachment')}</span>
          : local !== undefined ? <Button onClick={() => download(path, local, 'local')}>
          {t('下载本机文件', 'Download local file')}</Button> : <span>{t('本机已删除', 'Deleted locally')}</span>}
        {isPrivateAssetReference(room) ? <span>{t('房间私有附件', 'Room private attachment')}</span>
          : room !== undefined ? <Button onClick={() => download(path, room, 'room')}>
          {t('下载房间文件', 'Download room file')}</Button> : <span>{t('房间已删除', 'Deleted in the room')}</span>}
      </li>)}
    </ol>
    {privateFiles && <p>{t('请使用拥有访问权限的账号打开项目，再下载私有附件。',
      'To download a private attachment, open the project with an account that has access.')}</p>}
    <p className="muted">{!hasLocalFile ? t('在新标签页打开云端项目，即可继续使用房间里的版本。',
      'Open the cloud project in a new tab to continue with the room’s copy.')
      : t('请先下载要保留的文件。可以在新的标签页打开云端项目，再用不同的文件名添加本机文件。',
      'Download the files you want to keep. You can open the cloud project in a new tab and add the local file under a different name.')}</p>
    <div className="dialog-actions"><Button variant="primary" onClick={dismiss}>
      {t('只在本机写', 'Keep editing locally')}</Button></div>
  </Dialog>;
}

function ConflictingText({ doc, review, dismiss, rejoin }) {
  const { t, formatNumber } = useLanguage();
  const [choices, setChoices] = useState([]);
  const labels = { local: t('本机', 'Local'), room: t('房间', 'Room') };
  function apply() {
    if (!approveRoomText(doc, review, choices)) return;
    const discardApproval = () => takeRoomApproval(doc);
    if (rejoin({ discardApproval })) dismiss();
    else discardApproval();
  }
  return <Dialog wide title={t('有房间更新待核对', 'Room changes to review')} dismiss={dismiss} className="latex-merge-dialog">
    <p>{t('已暂停重连。以下文件的两个版本无法自动合并。本机稿和房间稿都保留了原文。',
      'Rejoining stopped because these file versions could not be merged. Both drafts are unchanged.')}</p>
    <ol className="latex-merge-rows">
      {review.changes.map((change, index) => <li className="merge-choice" key={index}>
        <fieldset>
          <legend><bdi>{change.path}</bdi> · {t('如何处理这处冲突', 'Resolve this conflict')}</legend>
          {Object.entries(labels).map(([side, label]) => {
            const { line, before, text, after } = change[side];
            return <label key={side}>
              <input type="radio" name={'room-change-' + index} checked={choices[index] === side} onChange={() =>
                setChoices(previous => Object.assign([...previous], { [index]: side }))} />
              <span><strong>{label}</strong> {t('第 {line} 行', 'Line {line}', { line: formatNumber(line) })}
                <code dir="auto">{before}<mark>{text || t('已删除', 'Deleted')}</mark>{after}</code>
              </span>
            </label>;
          })}
        </fieldset>
      </li>)}
    </ol>
    <p className="muted">{t('这份本机稿尚未连接云端。回到协作后，其他成员就能看到你的本机修改。',
      'This draft is disconnected. Rejoining will share your local changes with collaborators.')}</p>
    <div className="dialog-actions">
      <Button onClick={dismiss}>{t('只在本机写', 'Keep editing locally')}</Button>
      <Button variant="primary" onClick={apply} disabled={!review.changes.every((_, index) => choices[index])}>
        {t('回到协作', 'Rejoin live room')}
      </Button>
    </div>
  </Dialog>;
}

export function RoomMergeReview({ room, doc, rejoin, ...props }) {
  const merge = room?.connection.merge;
  const notices = roomSourceConflicts(doc);
  const files = useSyncExternalStore(notices.subscribe, notices.getSnapshot);
  useEffect(() => {
    if (files) return watchWorkspaceAccountChanges(notices.dismiss);
  }, [files, notices]);
  if (files?.changes && !props.disabled) return <ConflictingText doc={doc} review={files} dismiss={notices.dismiss} rejoin={rejoin} />;
  if (files && !props.disabled) return <ConflictingFiles files={files} dismiss={notices.dismiss} />;
  return merge ? <Review merge={merge} {...props} /> : null;
}
