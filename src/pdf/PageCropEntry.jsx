import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../shared/ui.jsx';
import { pageCropTitle } from './tool-catalog.js';
import './page-crop-entry.css';

const loadCrop = createFeatureLoader('PageCropDialog', ['PageCropDialog'], () => import('./PageCropDialog.jsx'));

export function PageCropEntry(props) {
  const { t } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadCrop, 'PageCropDialog', props.source.signal);
  const title = t(...pageCropTitle);
  return <Dialog wide className="trim-dialog" title={title} dismiss={props.close}>
    <p className="delivery-filename">{props.filename}</p>
    {View ? <View {...props} /> : <StartupNotice label={title} loading={!failed}
      message={failed ? t('页面裁切工具加载失败。', 'The page crop tool could not load.') : t('正在打开页面裁切…', 'Opening the page crop tool…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />}
  </Dialog>;
}
