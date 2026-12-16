import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../shared/ui.jsx';

const load = createFeatureLoader('EvidenceRevisionDelivery', ['EvidenceRevisionDelivery'],
  () => import('./EvidenceRevisionDelivery.jsx'));

export function EvidenceRevisionEntry({ signal, dismiss, revision = true, ...props }) {
  const { t } = useLanguage();
  const { View, failed, retry } = useFeatureView(load, 'EvidenceRevisionDelivery', signal);
  if (View) return <View {...props} signal={signal} dismiss={dismiss} revision={revision} />;
  const title = revision ? t('交付编辑后的稿件', 'Deliver the edited manuscript') : t('导出论文版本', 'Export manuscript versions');
  return <Dialog title={title} dismiss={dismiss}>
    <StartupNotice label={title} loading={!failed}
      message={failed ? t('无法加载稿件证据工具。', 'The manuscript evidence tools could not load.') :
        t('正在打开稿件证据工具…', 'Opening the manuscript evidence tools…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: revision ? t('返回编辑', 'Back to editing') : t('返回预览', 'Back to preview'), run: dismiss }} />
  </Dialog>;
}
