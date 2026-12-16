import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../shared/ui.jsx';
import { batchCompressionTitle } from './tool-catalog.js';

const loadBatch = createFeatureLoader('BatchCompressionDialog', ['BatchCompressionDialog'], () => import('./BatchCompressionDialog.jsx'));

export function BatchCompressionEntry(props) {
  const { t, direction } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadBatch, 'BatchCompressionDialog', props.sessionSignal);

  if (View) return <View {...props} />;
  return <Dialog dir={direction} title={t(...batchCompressionTitle)} dismiss={props.close}>
    <StartupNotice label={t('批量压缩工具', 'Batch compression tool')} loading={!failed}
      message={failed ? t('压缩工具加载失败，可以重试。', 'The compression tool could not load. You can retry.') :
        t('正在打开压缩工具…', 'Opening the compression tool…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
