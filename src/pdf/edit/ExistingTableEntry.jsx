import { createFeatureLoader } from '../../shared/feature-module.js';
import { useLanguage } from '../../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../../shared/ui.jsx';
import { existingTableTitle } from '../tool-catalog.js';

const loadTable = createFeatureLoader('ExistingTableDialog', ['ExistingTableDialog'], () => import('./ExistingTableDialog.jsx'));

export function ExistingTableEntry(props) {
  const { t } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadTable, 'ExistingTableDialog', props.source.signal);
  if (View) return <View {...props} />;
  const title = t(...existingTableTitle);
  return <Dialog title={title} dismiss={props.close}>
    <StartupNotice label={title} loading={!failed}
      message={failed ? t('表格更正工具加载失败。', 'The table correction tool could not load.') : t('正在打开表格更正…', 'Opening table corrections…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
