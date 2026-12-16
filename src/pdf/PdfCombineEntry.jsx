import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../shared/ui.jsx';
import { combinePdfTitle } from './tool-catalog.js';

const loadCombine = createFeatureLoader('PdfCombineDialog', ['PdfCombineDialog'], () => import('./PdfCombineDialog.jsx'));

export function PdfCombineEntry(props) {
  const { t } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadCombine, 'PdfCombineDialog');
  if (View) return <View {...props} />;
  return <Dialog title={t(...combinePdfTitle)} active={props.active} dismiss={props.close}>
    <StartupNotice label={t(...combinePdfTitle)} loading={!failed}
      message={failed ? t('合并工具加载失败，可以重试。', 'The PDF combining tool could not load. You can retry.') :
        t('正在打开 PDF 合并工具…', 'Opening the PDF combining tool…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
