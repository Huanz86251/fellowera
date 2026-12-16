import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../shared/ui.jsx';
import { pageImageExportTitle } from './tool-catalog.js';

const loadImages = createFeatureLoader('PageImageExportDialog', ['PageImageExportDialog'], () => import('./PageImageExportDialog.jsx'));

export function PageImageExportEntry(props) {
  const { t, direction } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadImages, 'PageImageExportDialog', props.source.signal);
  if (View) return <View {...props} />;
  const title = t(...pageImageExportTitle);
  return <Dialog title={title} dir={direction} dismiss={props.close}>
    <StartupNotice label={title} loading={!failed}
      message={failed ? t('图片导出工具加载失败，可以重试。', 'The image export tool could not load. You can retry.') :
        t('正在打开图片导出工具…', 'Opening the image export tool…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
