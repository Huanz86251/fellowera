import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../shared/ui.jsx';
import { pageSizeTitle } from './tool-catalog.js';

const loadSize = createFeatureLoader('PageSizeDialog', ['PageSizeDialog'], () => import('./PageSizeDialog.jsx'));

export function PageSizeEntry(props) {
  const { t, direction } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadSize, 'PageSizeDialog', props.source.signal);
  if (View) return <View {...props} />;
  const title = t(...pageSizeTitle);
  return <Dialog title={title} dismiss={props.close} dir={direction}>
    <StartupNotice label={title} loading={!failed}
      message={failed ? t('纸张尺寸工具加载失败。', 'The paper size tool could not load.') : t('正在打开纸张尺寸工具…', 'Opening the paper size tool…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
