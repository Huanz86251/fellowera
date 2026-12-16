import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../shared/ui.jsx';
import { bookletTitle } from './tool-catalog.js';

const loadBooklet = createFeatureLoader('BookletDialog', ['BookletDialog'], () => import('./BookletDialog.jsx'));

export function BookletEntry(props) {
  const { t, direction } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadBooklet, 'BookletDialog', props.source.signal);
  if (View) return <View {...props} />;
  const title = t(...bookletTitle);
  return <Dialog title={title} dismiss={props.close} dir={direction}>
    <StartupNotice label={title} loading={!failed}
      message={failed ? t('无法生成小册子 PDF。', 'The booklet PDF could not be prepared.') : t('正在加载…', 'Loading…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
