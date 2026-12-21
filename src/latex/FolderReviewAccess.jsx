import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FolderOpen, FolderSync } from 'lucide-react';
import { Button, Loader, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { openProjectFolder } from './archive.js';

export const folderReadOptions = { mode: 'read' };
const canPickFolder = () => typeof globalThis.showDirectoryPicker === 'function';
const canDropFolder = () => typeof globalThis.DataTransferItem?.prototype.getAsFileSystemHandle === 'function';
export const canLinkProjectFolder = () => canPickFolder() || canDropFolder();

async function readFolder(input, signal) {
  const data = await openProjectFolder(input, signal);
  if (!data.main) throw Object.assign(new Error('No TeX source.'), { code: 'folder-without-source' });
  return data;
}

export function useFolderReviewAccess(session) {
  const canLink = Boolean(session?.persistent && canLinkProjectFolder());
  const canPick = canLink && canPickFolder();
  const canDrop = canLink && canDropFolder();
  const [selection, setSelection] = useState(null);
  const [record, setRecord] = useState(null);
  const [busy, setBusy] = useState(Boolean(session));
  const [waitingForDrop, setWaitingForDrop] = useState(false);
  const [access, setAccess] = useState(null);
  const [error, setError] = useState(null);
  const active = useRef(null);
  const cancel = useCallback(() => {
    active.current?.abort();
    active.current = null;
  }, []);
  const run = useCallback(async (operation) => {
    if (active.current) return;
    const job = new AbortController();
    const { signal } = job;
    active.current = job;
    setBusy(true);
    setError(null);
    try { await operation(signal); }
    catch (failure) {
      if (!signal.aborted && failure.name !== 'AbortError') setError(failure);
    } finally {
      if (active.current === job) {
        active.current = null;
        setBusy(false);
      }
    }
  }, []);

  const scan = useCallback(async (link, request, signal) => {
    const permission = await link.handle[request ? 'requestPermission' : 'queryPermission'](folderReadOptions);
    signal.throwIfAborted();
    setAccess(permission);
    if (permission !== 'granted') return;
    const data = await readFolder({ handle: link.handle }, signal);
    signal.throwIfAborted();
    setSelection({ data, linkId: link.id, expectedLinkId: link.id });
  }, []);

  const check = useCallback(() => run(async (signal) => {
    const link = await session.readFolderLink();
    signal.throwIfAborted();
    setRecord(link);
    setAccess(null);
    if (link) await scan(link, false, signal);
    else setSelection(null);
  }), [session, run, scan]);

  useEffect(() => {
    if (!session) return;
    void check();
    return cancel;
  }, [session, check, cancel]);

  function linkFolder(getHandle, dropped = false) {
    return run(async (signal) => {
      // Some browsers leave the handle promise pending for inaccessible drop locations.
      // Let the user switch to the file picker without cancelling a scan or a link commit.
      if (dropped) setWaitingForDrop(true);
      let handle;
      try { handle = await getHandle(); }
      finally { if (dropped && !signal.aborted) setWaitingForDrop(false); }
      signal.throwIfAborted();
      if (handle?.kind !== 'directory') {
        throw Object.assign(new Error('Choose one directory.'), { code: 'folder-link-input' });
      }
      const data = await readFolder({ handle }, signal);
      signal.throwIfAborted();
      const same = record && await record.handle.isSameEntry(handle).catch(() => false);
      signal.throwIfAborted();
      const link = await session.changeFolderLink(record?.id ?? null, handle, same);
      signal.throwIfAborted();
      setRecord(link);
      setAccess('granted');
      setSelection({ data, linkId: link.id, expectedLinkId: link.id });
    });
  }

  function readOnce(files) {
    return run(async (signal) => {
      const data = await readFolder({ files }, signal);
      signal.throwIfAborted();
      setSelection({ data, expectedLinkId: record?.id ?? null, external: Boolean(record) });
    });
  }

  function disconnect() {
    return run(async (signal) => {
      await session.changeFolderLink(record.id, null);
      signal.throwIfAborted();
      setRecord(null);
      setAccess(null);
      setSelection(null);
    });
  }

  return { canLink, canPick, canDrop, selection, record, busy, access, error, cancel, check, readOnce, disconnect,
    pick: () => linkFolder(() => globalThis.showDirectoryPicker(folderReadOptions)),
    drop: (transfer) => linkFolder(() => {
      const items = [...transfer.items].filter((item) => item.kind === 'file');
      return items.length === 1 ? items[0].getAsFileSystemHandle() : null;
    }, true),
    cancelDrop: waitingForDrop ? () => {
      cancel();
      setWaitingForDrop(false);
      setBusy(false);
    } : null,
    restore: () => run((signal) => scan(record, true, signal)) };
}

export function FolderReviewError({ error }) {
  const { t } = useLanguage();
  let issue = error?.message;
  if (error?.code === 'folder-without-source') issue = t('此文件夹没有 .tex 源文件。请选择含有主文档的项目目录。',
    'This folder has no .tex source. Choose the project directory containing the manuscript.');
  else if (error?.code === 'folder-link-input') issue = t('请拖入一个项目文件夹。', 'Drop one project folder.');
  else if (error?.code === 'folder-link-changed') issue = t('目录连接已在另一个标签页更改。重新核对即可载入当前连接。',
    'The folder connection changed in another tab. Check again to load the current connection.');
  else if (error?.name === 'NotAllowedError') issue = t('浏览器未授予目录读取权限。你可以恢复权限或单次选择目录。',
    'The browser denied folder access. Restore read access or choose a folder for this check.');
  else if (error?.name === 'NotFoundError') issue = t('找不到已连接的目录或其中的文件。请核对磁盘上的位置后重试。',
    'A linked directory or file could not be found. Check its location on disk and try again.');
  return issue ? <p role="alert" className="error-text"><FailureMessage failure={issue} /></p> : null;
}

export function FolderReviewAccess({ state, chooseOnce, back, focus, requestFocus, comparisonError }) {
  const { t } = useLanguage();
  const { record, busy, canLink, canPick, canDrop, access, error } = state;
  const canRestore = record && (access && access !== 'granted' || error?.name === 'NotAllowedError');
  const [onceFocus, focusOnce] = useFocusRequest();
  const focusedOnce = useRef(false);
  useEffect(() => {
    if (busy || record || canLink || !chooseOnce || focusedOnce.current) return;
    focusedOnce.current = true;
    const control = onceFocus.current;
    if (control?.closest('dialog')?.querySelector('.dialog-heading .icon-button') === document.activeElement) focusOnce();
  }, [busy, record, canLink, chooseOnce, onceFocus, focusOnce]);
  return <div className="latex-dialog-form latex-folder-access">
    {record ? <>
      <h3 ref={focus} tabIndex={-1}>{t('本机目录连接', 'Local folder connection')}</h3>
      <p className="latex-folder-access-name"><strong dir="auto">{record.handle.name}</strong> <small>{t('只读', 'Read only')}</small></p>
      {canRestore && <p role="status" className="latex-help">{access === 'denied'
        ? t('浏览器未授权读取此目录。你可以重试或单次选择目录。',
          'Read access was denied. You can try again or choose a folder for this check.')
        : t('再次读取时需要浏览器授权。当前草稿可以继续编辑。',
          'The browser needs your permission to read this folder again. You can keep editing the current draft.')}</p>}
    </> : <p ref={focus} tabIndex={-1}>{canLink
      ? t('连接本机目录，下次可直接核对。经确认的变更应用到当前草稿。',
        'Link a local folder for future checks. Confirmed changes are applied to the current draft.')
      : t('重新选择磁盘上的项目目录，逐项核对要带回当前草稿的修改。',
        'Choose the project folder on disk to review changes for the current draft.')}</p>}
    {busy && <Loader>{t('正在读取项目目录…', 'Reading the project folder…')}</Loader>}
    <FolderReviewError error={error} />
    {comparisonError && <p role="alert" className="error-text"><FailureMessage failure={comparisonError} /></p>}
    <div className="dialog-actions">
      {state.cancelDrop && <Button onClick={() => { state.cancelDrop(); requestFocus(); }}>{t('取消', 'Cancel')}</Button>}
      {back && <Button onClick={back} disabled={busy}>{t('返回对照', 'Back to comparison')}</Button>}
      {chooseOnce && <Button ref={onceFocus} icon={FolderOpen} onClick={chooseOnce} disabled={busy} variant={canLink || record ? undefined : 'primary'}
        title={t('仅用于本次核对', 'Use for this check only')}>
        {record ? t('单次选择目录', 'Choose folder once') : t('选择项目目录', 'Choose project folder')}</Button>}
      {canPick && <Button icon={FolderOpen} variant={record ? undefined : 'primary'} onClick={state.pick} disabled={busy}>
        {record ? t('更换连接目录', 'Change linked folder') : t('连接本机目录', 'Link a local folder')}</Button>}
      {record && <Button icon={FolderSync} variant="primary" onClick={canRestore ? state.restore : state.check} disabled={busy}>
        {canRestore ? t('恢复读取权限', 'Restore read access') : t('核对已连接目录', 'Check linked folder')}</Button>}
      {!record && error?.code === 'folder-link-changed' && <Button onClick={state.check} disabled={busy}>{t('重新读取连接', 'Reload folder connection')}</Button>}
    </div>
    {canDrop && <div className="latex-folder-link-drop" aria-disabled={busy || undefined} onDragOver={(event) => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
    }} onDrop={(event) => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!busy) void state.drop(event.dataTransfer);
    }}>
      {record ? t('拖入文件夹可替换当前目录连接', 'Drop a folder to change the connection')
        : t('将项目文件夹拖到这里连接', 'Drop a project folder here to link it')}
    </div>}
    {record && <Button className="ghost latex-forget-folder" disabled={busy}
      onClick={async () => { await state.disconnect(); requestFocus(); }}>
      {t('解除目录连接', 'Disconnect folder')}</Button>}
  </div>;
}
