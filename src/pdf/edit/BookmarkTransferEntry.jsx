import { createFeatureLoader } from '../../shared/feature-module.js';
import { useLanguage } from '../../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../../shared/ui.jsx';
import { bookmarkTransferTitle } from '../tool-catalog.js';

const loader = createFeatureLoader('BookmarkTransferDialog', ['BookmarkTransferDialog'], () => import('./BookmarkTransferDialog.jsx'));

export function BookmarkTransferEntry(props) {
  const { t } = useLanguage();
  const { View, failed, retry } = useFeatureView(loader, 'BookmarkTransferDialog', props.source.signal);
  if (View) return <View {...props} />;
  const title = t(...bookmarkTransferTitle);
  return <Dialog title={title} dismiss={props.close}>
    <StartupNotice label={title} loading={!failed}
      message={failed ? t('书签迁移工具加载失败。', 'The bookmark transfer tool could not load.') :
        t('正在打开书签迁移…', 'Opening bookmark transfer…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
