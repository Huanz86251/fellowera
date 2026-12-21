import { useEffect, useState } from 'react';
import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader } from '../shared/ui.jsx';

const loadCopy = createFeatureLoader('PdfCopyDialog', ['PdfCopyDialog'], () => import('./PdfCopyDialog.jsx'));

export function PdfCopyEntry({ close, mode = 'repair', ...props }) {
  const { t } = useLanguage();
  const [View, setView] = useState(null);
  const [failed, setFailed] = useState(false);
  const title = mode === 'repair' ? t('修复 PDF', 'Repair PDF') : t('灰度', 'Grayscale') + ' PDF';
  useEffect(() => {
    const control = new AbortController();
    if (!failed) loadCopy(control.signal).then(({ PdfCopyDialog }) => {
      if (!control.signal.aborted) setView(() => PdfCopyDialog);
    }).catch(() => { if (!control.signal.aborted) setFailed(true); });
    return () => control.abort();
  }, [failed]);
  if (View) return <View {...props} title={title} mode={mode} close={close} />;
  return <Dialog title={title} dismiss={close}>{failed
    ? <Button onClick={() => setFailed(false)}>{t('重试', 'Retry')}</Button>
    : <Loader>{t('正在加载…', 'Loading…')}</Loader>}</Dialog>;
}
