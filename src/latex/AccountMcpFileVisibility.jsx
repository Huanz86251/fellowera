import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Eye, EyeOff, File } from 'lucide-react';
import './account-mcp-file-visibility.css';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog } from '../shared/ui.jsx';
import { isCheckpointOwner } from './accountCheckpoint.js';
import { confirmAccountMcpFileVisibility, readAccountMcpFileVisibility, setAccountMcpFileVisibility } from './accountMcpFileVisibility.js';

const emptyCapability = () => null;
const noSubscription = () => () => {};

export function useMcpFileVisibilityOwner(room) {
  const project = room?.project;
  const checkpoint = project?.role === 'owner' && project.sharedAccess !== true ? room.connection.checkpoint : null;
  const admission = useSyncExternalStore(checkpoint?.subscribe ?? noSubscription, checkpoint?.getCapability ?? emptyCapability, emptyCapability);
  const checkpointOwner = isCheckpointOwner(admission?.checkpointOwner) && !checkpoint?.hasSessionChanged() ? admission.checkpointOwner : null;
  const projectId = project?.id;
  const [opening, setOpening] = useState(null);
  const [confirmed, setConfirmed] = useState(null);
  useEffect(() => {
    if (!checkpointOwner || opening?.projectId !== projectId) return;
    const controller = new AbortController();
    const { signal } = controller;
    void confirmAccountMcpFileVisibility({ projectId, checkpointOwner }, { signal }).then(supported => {
      if (supported && !signal.aborted) setConfirmed({ admission, opening });
    }, () => {});
    return () => controller.abort();
  }, [admission, checkpointOwner, opening, projectId]);
  const owner = confirmed?.admission === admission && confirmed?.opening === opening ? checkpointOwner : null;
  return [owner, () => { if (checkpoint) setOpening({ projectId }); }];
}

function VisibilityControl({ projectId, checkpointOwner, path, firstHideNotice }) {
  const { t, formatNumber } = useLanguage();
  const current = useRef(null);
  const [view, setView] = useState(null);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState(null);
  const request = useCallback(async change => {
    if (current.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const scope = { projectId, checkpointOwner };
    current.current = controller;
    setBusy(true);
    setNotice(null);
    try {
      let next;
      let reloaded = false;
      if (change) {
        try {
          next = await setAccountMcpFileVisibility(scope, change, { signal });
        } catch (error) {
          if (signal.aborted || error.status !== 409) throw error;
          next = await readAccountMcpFileVisibility(scope, { signal });
          reloaded = true;
        }
      } else next = await readAccountMcpFileVisibility(scope, { signal });
      if (!signal.aborted) {
        setView(next);
        if (reloaded) setNotice('changed');
      }
    } catch {
      if (!signal.aborted) {
        setView(null);
        setNotice('failed');
      }
    } finally {
      if (current.current === controller) {
        current.current = null;
        setBusy(false);
      }
    }
  }, [projectId, checkpointOwner]);

  useEffect(() => {
    void request();
    return () => {
      const abandoned = current.current;
      current.current = null;
      abandoned?.abort();
    };
  }, [request]);

  const entry = view?.files.find(file => file.path === path);
  const Icon = entry?.visible ? Eye : EyeOff;
  return <>
    <section className="latex-access-file">
      <div>
        <File size={16} aria-hidden="true" />
        <bdi dir="ltr">{path}</bdi>
        {view?.revision > 0 && <span>{t('云端版本 {revision}', 'Cloud version {revision}',
          { revision: formatNumber(view.revision) })}</span>}
      </div>
      <div role="status" aria-atomic="true" data-visible={entry?.visible}>
        {entry && !busy && <Icon size={16} aria-hidden="true" />}
        {busy ? t('正在查看 AI 文件权限…', 'Checking AI file access…')
          : entry ? entry.visible ? t('已授权的 AI 可以读取', 'Available to authorized AI') : t('AI 无法读取', 'Unavailable to AI')
            : view ? t('请先保存受支持的文件，再更改 AI 访问权限。', 'Save a supported file before changing AI access.') : null}
      </div>
    </section>
    {entry && !view.restricted && <p className="muted">{firstHideNotice}</p>}
    {notice === 'changed' && <p role="alert">{t('已刷新 AI 文件权限。请核对文件后重试。', 'AI file access refreshed. Check the file and try again.')}</p>}
    {notice === 'failed' && <p role="alert">{t('暂时无法确认项目访问权限。请重试。', 'Could not confirm access. Try again.')}</p>}
    {entry && <Button aria-disabled={busy || undefined} onClick={() => void request({ path, visible: !entry.visible, revision: view.revision, epoch: view.epoch })}>
      {entry.visible ? t('对 AI 隐藏', 'Hide from AI') : t('允许已授权的 AI 读取', 'Allow authorized AI to read')}
    </Button>}
    {!busy && !view && <Button onClick={() => void request()}>{t('重试', 'Retry')}</Button>}
    <details>
      <summary>{t('详情', 'Details')}</summary>
      {(!entry || view.restricted) && <p>{firstHideNotice}</p>}
      <FileAccessDetails />
    </details>
  </>;
}

export function AccountMcpFileVisibility({ projectId, checkpointOwner, path, dismiss }) {
  const { direction, t } = useLanguage();
  const title = t('AI 文件访问', 'AI file access');
  const description = t(
    '你仍可在浏览器中打开文件。首次隐藏文件后，新建、替换或重命名的文件需由项目所有者允许后，AI 才能读取。',
    'You can still open files in the browser. After you first hide a file, the project owner must allow AI access to new, replaced, or renamed files.',
  );
  return <Dialog title={title} className="latex-file-access" dismiss={dismiss} dir={direction}>
    {checkpointOwner ? <VisibilityControl key={checkpointOwner + ':' + path} projectId={projectId} checkpointOwner={checkpointOwner} path={path} firstHideNotice={description} />
      : <p role="alert">{t('暂时无法确认项目访问权限。请重试。', 'Could not confirm access. Try again.')}</p>}
  </Dialog>;
}

function FileAccessDetails() {
  const { t } = useLanguage();
  return <>
    <p>{t(
      '此设置适用于已保存的 {source} 源文件和受支持的 {attachments} 证据文件。证据文件必须明确分享至某项任务。首次隐藏文件后，只有共享副本仍与保存的文件一致，AI 才能读取。',
      'This setting covers saved {source} source files and supported {attachments} evidence files. An evidence file must be explicitly shared with a task. After the first file is hidden, AI can read a shared copy only if it still matches the saved file.',
      { source: '\u2066.tex, .bib, .sty, .cls, .csv\u2069', attachments: '\u2066.txt, .png\u2069' },
    )}</p>
    <p>{t('如果无法验证来源，部分编译结果和证据可能不会提供给 AI。',
      'Some compilation results and evidence may be withheld from AI if their source cannot be verified.')}</p>
  </>;
}
