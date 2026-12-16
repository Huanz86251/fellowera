import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, X } from 'lucide-react';
import { watchWorkspaceAccountChanges } from '../app/workspaceAccount.js';
import { readViewerCopyReviewProject } from './accountProjectSharing.js';
import { createFeatureLoader } from '../shared/feature-module.js';
import { isCompositionKey } from '../shared/keyboard.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton, Loader } from '../shared/ui.jsx';

const loadCloudReview = createFeatureLoader('CloudReview', ['CloudReview', 'SavedProjectReview'],
  () => import('./CloudReview.jsx'));

export function ReviewPanel({ active = true, title, dismiss, closeDock, showPreview, heading, className, children, back = false }) {
  const { direction, t } = useLanguage();
  const initialHeading = useRef(null);
  const headingRef = heading ?? initialHeading;
  useLayoutEffect(() => {
    if (!active || !back) return;
    headingRef.current?.closest('.latex-cloud-review-dock')?.scrollTo({ top: 0 });
    headingRef.current?.focus();
  }, [active, back, headingRef]);
  const backIcon = direction === 'rtl' ? ArrowRight : ArrowLeft;
  return <section role="dialog" aria-modal="false" aria-label={title} hidden={!active} className={className}
    onKeyDown={(event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event) || event.target.closest?.('dialog[open]')) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }}>
    <div className="latex-cloud-panel-heading">
      {back && <Button icon={backIcon} onClick={dismiss}>{t('返回', 'Back')}</Button>}
      <h2 tabIndex={-1} ref={headingRef}>{title}</h2>
      {showPreview && <Button aria-label={t('PDF 预览', 'PDF preview')} onClick={showPreview}>PDF</Button>}
      {(!back || closeDock) && <IconButton label={t('关闭窗口', 'Close dialog')} icon={X} onClick={closeDock ?? dismiss} />}
    </div>
    {children}
  </section>;
}

export function ViewerCopyReview({ origin, openProjects }) {
  const { t } = useLanguage();
  const [view, setView] = useState(null);
  const request = useRef(null);

  function close() {
    request.current?.abort();
    setView((current) => current === 'denied' || current === 'retired' ? 'retired' : null);
  }

  useEffect(() => {
    const stop = watchWorkspaceAccountChanges(() => {
      request.current?.abort();
      setView((current) => current && current !== 'retired' ? 'denied' : 'retired');
    });
    const hide = () => { if (document.hidden) close(); };
    document.addEventListener('visibilitychange', hide);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', hide);
      request.current?.abort();
    };
  }, [origin]);

  async function open() {
    if (document.hidden) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setView('loading');
    try {
      const project = await readViewerCopyReviewProject(origin, controller.signal);
      if (!controller.signal.aborted) setView(project ? { project } : 'denied');
    } catch (error) {
      if (!controller.signal.aborted) setView([401, 403, 404].includes(error.status) ? 'denied' : 'error');
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  const retired = view === 'retired';
  const label = t('查看云端审阅', 'View cloud review');
  return <>
    <Button aria-haspopup="dialog" onClick={(event) => {
      event.currentTarget.focus({ preventScroll: true });
      if (retired) openProjects(); else void open();
    }}>{retired ? t('在线项目', 'Online projects') : label}</Button>
    {view && !retired && createPortal(<AccountReviewDialog active viewer project={view.project}
      checkpointOwner={origin.checkpointOwner} onAccessLost={() => setView('denied')} dismiss={close}>
      {view === 'loading' ? <Loader>{t('正在读取云端审阅…', 'Loading cloud review…')}</Loader>
        : view === 'denied' || view === 'error' ? <>
          <p role="alert">{t('未能打开云端审阅。', 'Could not open cloud review.')}</p>
          {view === 'denied' ? <Button onClick={() => { setView('retired'); openProjects(); }}>{t('在线项目', 'Online projects')}</Button>
            : <Button onClick={open}>{t('重试', 'Retry')}</Button>}
        </> : null}
    </AccountReviewDialog>, document.body)}
  </>;
}

export default function AccountReviewDialog({ active, preload = false, dismiss, viewer, heading, showPreview, children, ...props }) {
  const { t } = useLanguage();
  const [View, setView] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if ((!active && !preload) || View) return;
    const controller = new AbortController();
    loadCloudReview(controller.signal).then(({ CloudReview, SavedProjectReview }) => {
      if (!controller.signal.aborted) setView(() => viewer ? SavedProjectReview : CloudReview);
    }, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [active, preload, attempt, View, viewer]);
  if (!View && !active) return null;

  const Surface = viewer ? Dialog : ReviewPanel;
  return <Surface wide active={active} className={viewer ? 'latex-cloud-review-dialog' : 'latex-cloud-review-dock'}
    heading={heading} showPreview={showPreview} title={viewer ? t('查看云端审阅', 'View cloud review') : t('审阅批注', 'Review comments')} dismiss={dismiss}>
    {children ?? (View ? <View {...props} active={active} docked={!viewer} dismiss={dismiss} /> : failed ? <>
      <p role="alert">{t('未能打开云端审阅。', 'Could not open cloud review.')}</p>
      <Button onClick={() => { setFailed(false); setAttempt((value) => value + 1); }}>{t('重试', 'Retry')}</Button>
    </> : <Loader>{t('正在打开云端审阅…', 'Opening cloud review…')}</Loader>)}
  </Surface>;
}
