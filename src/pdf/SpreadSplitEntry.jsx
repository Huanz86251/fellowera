import { useLanguage } from '../shared/locale.jsx';
import { createFeatureLoader } from '../shared/feature-module.js';
import { Button, Dialog, Loader, useFeatureView } from '../shared/ui.jsx';

const loadDialog = createFeatureLoader('SpreadSplitDialog', ['SpreadSplitDialog'], () => import('./SpreadSplitDialog.jsx'));

export function SpreadSplitEntry(props) {
  const { direction, t } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadDialog, 'SpreadSplitDialog', props.source.signal);
  if (View) return <View {...props} />;
  return <Dialog title={t('拆开扫描跨页', 'Split two-page scans')} dismiss={props.close} dir={direction}>
    {failed ? <><p role="alert">{t('跨页拆分工具加载失败。', 'The spread splitter could not load.')}</p>
      <Button onClick={retry}>{t('重试', 'Retry')}</Button></> : <Loader>{t('正在加载跨页拆分…', 'Loading the spread splitter…')}</Loader>}
  </Dialog>;
}
