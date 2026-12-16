import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../shared/ui.jsx';
import { batchFillTitle } from './tool-catalog.js';

const loadDialog = createFeatureLoader('BatchFillDialog', ['BatchFillDialog'], () => import('./BatchFillDialog.jsx'));
export { batchFillTitle };

export function BatchFillEntry(props) {
  const { t, direction } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadDialog, 'BatchFillDialog', props.sessionSignal);
  if (View) return <View {...props} />;
  return <Dialog title={t(...batchFillTitle)} dir={direction} dismiss={props.close}>
    <StartupNotice label={t(...batchFillTitle)} loading={!failed}
      message={failed ? t('工具加载失败，可以重试。', 'The batch fill tool could not load. You can retry.') :
        t('正在打开批量填表…', 'Opening batch form fill…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
