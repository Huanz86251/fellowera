import { useCallback, useRef, useState } from 'react';
import { CircleCheck } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { SharedCompilationPreview } from './SharedCompilationPreview.jsx';
import './project-compilation-success.css';

function shareFailure(error, retrying, retryingShare, t) {
  switch (error?.code ?? error) {
    case 'compilation-success-version':
    case 'revision-changed':
      return t('保存的版本已变化。', 'The saved version changed.');
    case 'compilation-success-room':
    case 'review-session-changed':
      return t('请重新加入实时协作后再共享编译结果。', 'Rejoin the live room to share the compilation result.');
    case 'compilation-success-access':
    case 'not-authorized':
    case 'access-denied':
      return t('当前账户无法共享编译结果。请核对项目权限。',
        'This account cannot share the compilation result. Check your project access.');
    default:
      if (!retrying) return t('未能共享编译结果。', 'Could not share the compilation result.');
      return retryingShare ? t('无法确认是否已共享编译结果。', 'Could not confirm that the compilation result was shared.')
        : t('无法核对已共享的编译结果。', 'Could not check the shared compilation result.');
  }
}

export function ProjectCompilationSuccess({ receipt, canShare, status, error, share, retry, retryingShare, compile, stage,
  progress, groupRef, notify, setNotify }) {
  const { t, locale, formatNumber } = useLanguage();
  const localGroup = useRef(null);
  const group = groupRef ?? localGroup;
  const [checkingAgain, setCheckingAgain] = useState(false);
  const action = useCallback((button) => {
    if (!button) return;
    return () => {
      if (button === document.activeElement) group.current?.focus({ preventScroll: true });
    };
  }, [group]);
  const retrying = status === 'retry';
  const sharing = status === 'sharing';
  const checking = checkingAgain && status === 'checking';
  const reading = checking || retrying && !retryingShare;
  const busy = sharing || checking;
  const explanation = t('本次进入房间后，手动编译已保存版本成功时通知协作者。PDF 和日志留在本机。',
    'For this visit, notify collaborators when you compile a saved version successfully. The PDF and log stay on your device.');
  const preference = setNotify && <label className="latex-compilation-notify" title={explanation}>
    <input type="checkbox" checked={notify} onChange={event => setNotify(event.target.checked)} aria-description={explanation} />
    {t('通知协作者', 'Notify collaborators')}
  </label>;
  if (status === 'unavailable') return null;
  if (!receipt && !canShare && !busy && !retrying && !error) {
    return preference ? <div className="latex-compilation-preference">{preference}</div> : null;
  }

  const actor = receipt?.actor;
  const buttonLabel = reading ? t('重新核对', 'Check again')
    : retrying ? t('重试共享', 'Retry sharing') : t('共享编译成功结果', 'Share successful compilation');

  async function checkAgain() {
    setCheckingAgain(true);
    try { await retry(); }
    finally { setCheckingAgain(false); }
  }

  function runAction() {
    if (busy) return;
    if (reading) void checkAgain();
    else void (retrying ? retry() : share());
  }

  return <section className="latex-project-compilation-success" role="group" ref={group} tabIndex={-1}
    aria-label={t('项目编译结果', 'Project compilation result')}>
    {receipt ? <>
      <div className="latex-compilation-summary">
        <div role="status" aria-atomic="true" className="latex-project-compilation-receipt">
          <CircleCheck aria-hidden="true" size={16} />
          <p>{t('已报告保存的第 {revision} 版在浏览器中编译成功。',
            'Successful browser compilation reported for saved version {revision}.', { revision: formatNumber(receipt.revision) })}</p>
          <div className="latex-project-compilation-actor">
            <strong><bdi>{actor.displayName || t('项目成员 {member}', 'Project member {member}', { member: actor.id.slice(0, 8) })}</bdi></strong>
            <span>{actor.role === 'owner' ? t('所有者', 'Owner') : t('编辑者', 'Editor')}</span>
            <time dateTime={receipt.reportedAt}>
              {new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(receipt.reportedAt))}
            </time>
          </div>
        </div>
        {preference}
      </div>
      {compile && <SharedCompilationPreview key={receipt.id} revision={receipt.revision} compile={compile} stage={stage} progress={progress} />}
    </> : <>
      {(canShare || busy || retrying) && <div className="latex-inline-actions">
        <Button ref={action} aria-disabled={busy || undefined} onClick={runAction}>{buttonLabel}</Button>
        {preference}
      </div>}
      {sharing && <p className="muted" role="status">{t('正在共享编译结果…', 'Sharing compilation result…')}</p>}
      {checking && <p className="muted" role="status">{t('正在加载…', 'Loading…')}</p>}
      {!busy && (error || retrying) && <p className="error-text" role="alert">{shareFailure(error, retrying, retryingShare, t)}</p>}
    </>}
  </section>;
}
