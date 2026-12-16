import { useEffect, useState } from 'react';
import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice } from '../shared/ui.jsx';
import { photoPdfTitle } from './tool-catalog.js';

const loadPhotos = createFeatureLoader('PhotoPdfDialog', ['PhotoPdfDialog'], () => import('./PhotoPdfDialog.jsx'));

export function PhotoPdfEntry(props) {
  const { t } = useLanguage();
  const [attempt, setAttempt] = useState(0), [View, setView] = useState(null), [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    loadPhotos(controller.signal).then(({ PhotoPdfDialog }) => { if (!controller.signal.aborted) setView(() => PhotoPdfDialog); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);
  if (View) return <View {...props} />;
  return <Dialog title={t(...photoPdfTitle)} active={props.active} dismiss={props.close}>
    <StartupNotice label={t('照片整理工具', 'Photo document tool')} loading={!failed}
      message={failed ? t('照片工具加载失败，可以重试。', 'The photo tool could not load. You can retry.') : t('正在打开照片工具…', 'Opening the photo tool…')}
      retry={failed ? { label: t('重试', 'Retry'), run: () => { setFailed(false); setAttempt((value) => value + 1); } } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
