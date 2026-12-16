import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../shared/ui.jsx';
import { pdfReviewExchangeTitle } from './tool-catalog.js';

const load = createFeatureLoader('ReviewExchangeDialog', ['ReviewExchangeDialog'], () => import('./ReviewExchangeDialog.jsx'));

export function ReviewExchangeEntry(props) {
  const { t } = useLanguage();
  const { View, failed, retry } = useFeatureView(load, 'ReviewExchangeDialog', props.signal);
  if (View) return <View {...props} />;
  const title = t(...pdfReviewExchangeTitle);
  return <Dialog title={title} dismiss={props.close}>
    <StartupNotice label={title} loading={!failed}
      message={failed ? t('无法打开批注交换工具，可以重试。', 'The comments tool could not open. You can retry.') :
        t('正在打开批注交换工具…', 'Opening the comments tool…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
