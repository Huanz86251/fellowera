import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../shared/ui.jsx';
import { batchNumberingTitle } from './tool-catalog.js';

const loadBatch = createFeatureLoader('BatchNumberingDialog', ['BatchNumberingDialog'], () => import('./BatchNumberingDialog.jsx'));
export { batchNumberingTitle };

export function BatchNumberingEntry(props) {
  const { t, direction } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadBatch, 'BatchNumberingDialog', props.sessionSignal);
  if (View) return <View {...props} />;
  return <Dialog dir={direction} title={t(...batchNumberingTitle)} dismiss={props.close}>
    <StartupNotice label={t(...batchNumberingTitle)} loading={!failed}
      message={failed ? t('编号工具加载失败，可以重试。', 'The numbering tool could not load. You can retry.') :
        t('正在打开编号工具…', 'Opening the numbering tool…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
