import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { FolderSync } from 'lucide-react';
import { Button } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { openProjectFolder } from './archive.js';
import { folderReadOptions } from './FolderReviewAccess.jsx';
import { changedVersionFiles } from './versionRecovery.js';

const settleDelay = 400;
const minimumInterval = 1500;

async function checkFolder(session, signal) {
  const baselineId = session.folderBaselineId();
  if (!baselineId) return null;
  const link = await session.readFolderLink();
  signal.throwIfAborted();
  if (!link) return null;
  const baseline = await session.readFolderBaseline(baselineId);
  signal.throwIfAborted();
  if (baseline?.linkId !== link.id) return null;

  let notice;
  try {
    const permission = await link.handle.queryPermission(folderReadOptions);
    signal.throwIfAborted();
    if (permission === 'granted') {
      const disk = await openProjectFolder({ handle: link.handle }, signal);
      const count = changedVersionFiles(baseline.files, disk.files).length;
      notice = !disk.main ? { kind: 'no-source' } : count ? { kind: 'changes', count } : null;
    } else notice = { kind: 'permission' };
  } catch (error) {
    signal.throwIfAborted();
    notice = { kind: error.name === 'NotAllowedError' ? 'permission' : 'unavailable' };
  }

  signal.throwIfAborted();
  const current = await session.readFolderLink();
  signal.throwIfAborted();
  if (current?.id !== link.id || baselineId !== session.folderBaselineId()) return null;
  return notice && { ...notice, baselineId, linkId: link.id };
}

export function useFolderChangeNotice(session, enabled, reviewing) {
  const [notice, setNotice] = useState(null);
  const lastRead = useRef(-Infinity);
  useEffect(() => {
    if (!enabled || reviewing) return;
    let baseline = session.folderBaselineId();
    let timer;
    let active;
    let queued = false;

    function schedule() {
      if (document.hidden) return;
      if (active) {
        queued ||= active.signal.aborted;
        return;
      }
      if (!timer) timer = setTimeout(scan, Math.max(settleDelay, lastRead.current + minimumInterval - performance.now()));
    }

    async function scan() {
      timer = undefined;
      if (document.hidden) return;
      const job = new AbortController();
      active = job;
      lastRead.current = performance.now();
      try {
        const result = await checkFolder(session, job.signal);
        if (!job.signal.aborted) setNotice((previous) => previous?.kind === result?.kind && previous?.count === result?.count
          && previous?.baselineId === result?.baselineId && previous?.linkId === result?.linkId ? previous : result);
      } catch {
        if (!job.signal.aborted) setNotice(null);
      } finally {
        active = null;
        if (queued) { queued = false; schedule(); }
      }
    }

    function cancel() {
      clearTimeout(timer);
      timer = undefined;
      queued = false;
      active?.abort();
    }
    function onVisibilityChange() {
      if (document.hidden) cancel();
      else schedule();
    }
    function onUpdate() {
      const current = session.folderBaselineId();
      if (baseline === current) return;
      baseline = current;
      setNotice(null);
      cancel();
      schedule();
    }
    window.addEventListener('focus', schedule);
    document.addEventListener('visibilitychange', onVisibilityChange);
    session.doc.on('update', onUpdate);
    schedule();
    return () => {
      window.removeEventListener('focus', schedule);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      session.doc.off('update', onUpdate);
      cancel();
    };
  }, [session, enabled, reviewing]);

  return enabled && notice?.baselineId === session.folderBaselineId() ? notice : null;
}

export function FolderChangeNotice({ notice, review, focusFallback }) {
  const { t } = useLanguage();
  const description = useId();
  const action = useRef(null);
  const retainFocus = useCallback((node) => {
    if (!node && action.current && action.current === document.activeElement) focusFallback.current?.focus();
    action.current = node;
  }, [focusFallback]);
  let text = '';
  if (notice?.kind === 'changes') text = t(
    '磁盘上有 ' + notice.count + ' 个文件发生变更',
    notice.count === 1 ? '1 file changed on disk' : notice.count + ' files changed on disk',
  );
  else if (notice?.kind === 'permission') text = t('本机目录需要读取授权', 'The local folder needs read access');
  else if (notice?.kind === 'no-source') text = t('本机目录暂无 LaTeX 源文件', 'The local folder has no LaTeX source');
  else if (notice?.kind === 'unavailable') text = t('暂时无法核对本机目录', 'The local folder could not be checked');
  return <>
    <span className="sr-only" role="status" id={description}>{text}</span>
    {notice && <aside className="latex-folder-notice" aria-label={t('本机目录', 'Local folder')} aria-describedby={description}>
      <span aria-hidden="true"><FolderSync size={15} />{text}</span>
      <Button ref={retainFocus} onClick={review} aria-describedby={description}>{notice.kind === 'changes' ? t('核对磁盘变更', 'Review disk changes')
        : t('查看目录连接', 'Open folder connection')}</Button>
    </aside>}
  </>;
}
