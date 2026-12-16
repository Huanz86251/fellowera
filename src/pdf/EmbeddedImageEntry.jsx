import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../shared/ui.jsx';
import { embeddedImagesTitle } from './tool-catalog.js';

const loadDialog = createFeatureLoader('EmbeddedImageDialog', ['EmbeddedImageDialog'], () => import('./EmbeddedImageDialog.jsx'));

export function EmbeddedImageEntry(props) {
  const { t, direction } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadDialog, 'EmbeddedImageDialog', props.signal);
  if (View) return <View {...props} />;
  const title = t(...embeddedImagesTitle);
  return <Dialog title={title} dir={direction} dismiss={props.close}>
    <StartupNotice label={title} loading={!failed} message={failed
      ? t('无法打开这份 PDF 来提取内嵌图片。', 'This PDF could not be opened for embedded image extraction.')
      : t('正在打开用于导出的 PDF…', 'Opening the PDF for export…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
