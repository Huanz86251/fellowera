import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../shared/ui.jsx';
import { formResponsesTitle } from './tool-catalog.js';

const loadResponses = createFeatureLoader('FormResponsesDialog', ['FormResponsesDialog'], () => import('./FormResponsesDialog.jsx'));
export { formResponsesTitle };
export const formResponseFileAccept = '.pdf,.json,.xfdf,application/pdf,application/json,application/vnd.adobe.xfdf';

export function FormResponsesEntry(props) {
  const { t, direction } = useLanguage();
  const { View, failed, retry } = useFeatureView(loadResponses, 'FormResponsesDialog', props.sessionSignal);
  if (View) return <View {...props} />;
  return <Dialog title={t(...formResponsesTitle)} dir={direction} dismiss={props.close}>
    <StartupNotice label={t(...formResponsesTitle)} loading={!failed}
      message={failed ? t('汇总工具加载失败，可以重试。', 'The response collection tool could not load. You can retry.') :
        t('正在打开表单汇总工具…', 'Opening response collection…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
