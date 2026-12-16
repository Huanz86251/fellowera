import { createPortal } from 'react-dom';
import { LockKeyhole, Paperclip, TriangleAlert } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { runPdfTask } from './pdf-task-client.js';
import { usePdfRequest } from './usePdfValue.js';

export function usePdfFileIndicators(session, encrypted) {
  const { file, pdf } = session;
  return usePdfRequest(file, session.signal, async (signal) => {
    // The native reader still knows about named attachments and document scripts
    // when a second object walk is unavailable or too costly for the device.
    if (!encrypted && file.size <= 64 * 1024 * 1024) {
      try {
        // Let the initial page and editing controls paint ahead of the deeper
        // object walk. Keep a deadline even on continuously busy pages.
        if (window.requestIdleCallback) {
          await new Promise(resolve => window.requestIdleCallback(resolve, { timeout: 850 }));
          signal.throwIfAborted();
        }
        const indicators = await runPdfTask(() => new Worker(new URL('./privacy.worker.js', import.meta.url), { type: 'module' }),
          'The PDF privacy worker stopped.', 'indicators', { file }, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
        if (indicators) return indicators;
      } catch { signal.throwIfAborted(); }
    }
    return pdf.fileIndicators();
  }).value;
}

export function PdfFileNotices({ indicators, openAttachments, checkPrivacy, disabled, editRestriction, printRestriction, restrictionId }) {
  const { t, formatNumber } = useLanguage();
  const { attachments, active } = indicators ?? {};
  if (!attachments && !active && !editRestriction && !printRestriction) return null;
  return <div className="pdf-file-notices">
    {(editRestriction || printRestriction) && <span id={restrictionId}><LockKeyhole size={15} aria-hidden="true" />
      {[editRestriction, printRestriction].filter(Boolean).join(' ')}</span>}
    {active && <span role="status"><TriangleAlert size={16} aria-hidden="true" />
      {t('此 PDF 包含活动内容。其他应用可能会运行这些内容。', 'This PDF contains active content. Other apps may run it.')}</span>}
    {active && checkPrivacy && <Button disabled={disabled} onClick={checkPrivacy}>{t('检查 PDF 隐私', 'Check PDF privacy')}</Button>}
    {attachments > 0 && <Button icon={Paperclip} disabled={disabled || !openAttachments} onClick={openAttachments}>
      {t('文件附件', 'File attachments')} ({formatNumber(attachments)})</Button>}
  </div>;
}

// A browser download request cannot certify that the user actually kept the file.
export function ConfirmPdfDownload({ host, confirm, disabled }) {
  const { t } = useLanguage();
  return host && createPortal(<button type="button" className="confirm-pdf-download" onClick={confirm}
    disabled={disabled}>{t('已保存 PDF', 'I saved the PDF')}</button>, host);
}
