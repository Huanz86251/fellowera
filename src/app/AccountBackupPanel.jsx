import { useCallback, useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, useFocusRequest } from '../shared/ui.jsx';
import { watchAccountDelivery, watchWorkspaceAccountChanges } from './workspaceAccount.js';

export function AccountBackupPanel({ checkpointOwner, back, loadBackup }) {
  const { t, formatNumber } = useLanguage();
  const [plan, setPlan] = useState(null);
  const [history, setHistory] = useState(false);
  const [reviews, setReviews] = useState(false);
  const [progress, setProgress] = useState(null);
  const [failure, setFailure] = useState(null);
  const [result, setResult] = useState(null);
  const [backButton, focusBack] = useFocusRequest();
  const [control, focusControl] = useFocusRequest();
  const active = useRef(null);

  const abort = useCallback(() => {
    active.current?.abort();
    active.current = null;
  }, []);

  const run = useCallback(async (selection) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setResult(null);
    setFailure(null);
    setProgress(selection ? {} : null);
    if (selection) focusControl();
    const delivery = watchAccountDelivery(checkpointOwner, signal);
    try {
      const { prepareAccountBackup, readAccountBackupPlan } = await loadBackup();
      signal.throwIfAborted();
      if (selection) {
        const { archive, incompleteHistory } = await prepareAccountBackup(checkpointOwner, selection.plan, {
          ...selection.options, signal, onProgress: value => { if (!signal.aborted) setProgress(value); },
        });
        await delivery.confirm();
        downloadBlob(archive, 'FellowEra-' + new Date().toISOString().slice(0, 10) + '.zip');
        setResult({ incompleteHistory });
      } else {
        const preview = await readAccountBackupPlan(checkpointOwner, { signal });
        await delivery.confirm();
        setPlan(preview);
      }
    } catch (error) {
      if (signal.aborted) return;
      setPlan(null);
      setFailure([401, 403, 409].includes(error.status) ||
        ['backup-changed', 'revision-changed', 'not-authorized', 'review-session-changed', 'saved-version-unavailable', 'saved-versions-access'].includes(error.code)
        ? 'changed' : 'unavailable');
    } finally {
      delivery.stop();
      if (active.current === controller) {
        active.current = null;
        setProgress(null);
        if (selection) focusControl();
      }
    }
  }, [checkpointOwner, focusControl, loadBackup]);

  useEffect(() => {
    focusBack();
    void run();
    // A previous session's final catalog read can arrive before the new profile.
    const stop = watchWorkspaceAccountChanges(() => {
      abort();
      setProgress(null);
      setPlan(null);
      setResult(null);
      setFailure('changed');
      if (document.activeElement === control.current) focusControl();
    });
    return () => {
      stop();
      abort();
    };
  }, [run, focusBack, abort, control, focusControl]);

  const status = progress?.checking ? t('正在检查备份…', 'Checking your backup…')
    : progress?.current ? t('正在准备第 {current} 个项目，共 {total} 个', 'Preparing project {current} of {total}',
      { current: formatNumber(progress.current), total: formatNumber(progress.total) }) : t('正在加载…', 'Loading…');

  return <section className="workspace-backup">
    <p>{t('包含你的姓名、邮箱、已保存的项目和云端工作稿。本机文件不会导出。',
      'Includes your name, email, saved projects and cloud drafts. Files on this device stay here.')}</p>
    {failure ? <p role="alert">{failure === 'changed'
      ? t('项目或账号已变更，请重新导出。', 'A project or your account changed. Please start the export again.')
      : t('无法准备备份，请检查网络连接后重试。', 'Could not prepare the backup. Check your connection and try again.')}</p>
      : !plan ? <Loader /> : <>
        <dl>
          <div><dt>{t('你拥有的项目', 'Projects you own')}</dt><dd>{formatNumber(plan.owned.length)}</dd></div>
          <div><dt>{t('他人共享给你（仅清单）', 'Shared with you (list only)')}</dt><dd>{formatNumber(plan.shared.length)}</dd></div>
        </dl>
        {plan.owned.some(item => !item.source) && <p>{t('部分项目没有可导出的源码，会在索引中列出。',
          'Some projects have no exportable source. They will be listed in the index.')}</p>}
        {plan.owned.some(item => item.source) && <div className="workspace-backup-options">
          <label><input type="checkbox" disabled={!!progress} checked={history} onChange={event => setHistory(event.target.checked)} />
            {t('包含可用的版本历史', 'Include available version history')}</label>
          <label><input type="checkbox" disabled={!!progress} checked={reviews} onChange={event => setReviews(event.target.checked)} />
            {t('包含审阅讨论', 'Include review discussions')}</label>
        </div>}
        <p className="muted">{t('先解压备份，再在 LaTeX 中打开项目 ZIP。', 'Extract the backup, then open a project ZIP in LaTeX.')}</p>
      </>}
    {progress && (progress.attachment
      ? <Loader {...progress.attachment} phase="attachments">{status + ' · ' + t('正在下载附件…', 'Downloading attachments…')}</Loader>
      : <Loader value={progress.current && progress.current - 1} max={progress.total}>{status}</Loader>)}
    {result && <div role="status">
      <p>{t('备份已交给浏览器下载。', 'Backup sent to your browser for download.')}</p>
      {result.incompleteHistory && <p>{t('部分版本历史不可用，详情见 index.json。',
        'Some version histories are unavailable. See index.json for details.')}</p>}
    </div>}
    <div className="workspace-account-actions">
      {progress ? <Button ref={control} onClick={() => {
        abort();
        setProgress(null);
        focusControl();
      }}>{t('取消', 'Cancel')}</Button> : <>
        {failure && <Button variant="primary" ref={control} onClick={() => { focusBack(); void run(); }}>{t('重试', 'Retry')}</Button>}
        {plan && <Button ref={control} icon={Download} variant="primary" onClick={() => void run({ plan, options: { history, reviews } })}>
          {t('下载 ZIP', 'Download ZIP')}</Button>}
        <Button ref={backButton} onClick={back}>{t('返回设置', 'Back to settings')}</Button>
      </>}
    </div>
  </section>;
}
