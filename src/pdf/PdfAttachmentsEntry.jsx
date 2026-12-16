import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog, StartupNotice, useFeatureView } from '../shared/ui.jsx';
import { pdfAttachmentsTitle } from './tool-catalog.js';

const load = createFeatureLoader('PdfAttachmentsDialog', ['PdfAttachmentsDialog'], () => import('./PdfAttachmentsDialog.jsx'));
export const attachmentOpenFailure = ['无法打开附件，可以重试。', 'Attachments could not open. You can retry.'];

export function PdfAttachmentsEntry(props) {
  const { t, direction } = useLanguage();
  const { View, failed, retry } = useFeatureView(load, 'PdfAttachmentsDialog', props.signal);
  if (View) return <View {...props} />;
  const title = t(...pdfAttachmentsTitle);
  return <Dialog title={title} dir={direction} dismiss={props.close}>
    <StartupNotice label={title} loading={!failed}
      message={failed ? t(...attachmentOpenFailure) :
        t('正在打开附件…', 'Opening attachments…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('关闭', 'Close'), run: props.close }} />
  </Dialog>;
}
