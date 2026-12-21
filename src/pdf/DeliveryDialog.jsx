import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useId, useState } from 'react';
import { ArrowDownToLine, FileCheck2, LockKeyhole, MessageSquare, ScanSearch, Share2, ShieldCheck } from 'lucide-react';
import { Button, Dialog, DownloadCopyNotice, Loader } from '../shared/ui.jsx';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { CompressionDialog } from './CompressionDialog.jsx';
import { FixedFormDialog } from './FixedFormDialog.jsx';
import { NativePrintDialog } from './NativePrintDialog.jsx';
import { ProtectionDialog } from './ProtectionDialog.jsx';
import { PrivacyDialog } from './PrivacyDialog.jsx';
import { ReviewCopyDialog } from './ReviewCopyDialog.jsx';
import { SearchablePdfDialog } from './SearchablePdfDialog.jsx';
import { TableExtractDialog } from './TableExtractDialog.jsx';
import './delivery.css';

export function DeliveryDialog(props) {
  if (props.mode === 'compress') return <CompressionDialog {...props} />;
  if (props.mode === 'print') return <NativePrintDialog {...props} />;
  if (props.mode === 'searchable') return <SearchablePdfDialog {...props} />;
  if (props.mode === 'table-extract') return <TableExtractDialog {...props} />;
  if (props.mode === 'privacy' || props.mode === 'privacy-metadata') return <PrivacyDialog {...props} />;
  if (props.mode === 'protection' || props.mode === 'remove-protection') return <ProtectionDialog {...props} />;
  if (props.mode === 'fixed-form') return <FixedFormDialog {...props} />;
  if (props.mode === 'review-copy') return <ReviewCopyDialog {...props} />;
  if (props.mode === 'share') return <ShareDialog {...props} />;
  return null;
}

function ShareDialog({ filename, source, loadFile, close, report, checkPrivacy, checkDelivery, protect, fixForm, reviewCopy, reviewRedaction,
  redactionPending = Boolean(reviewRedaction) }) {
  const { t } = useLanguage();
  const warningId = useId();
  const sourceWarning = redactionPending ? warningId : undefined;
  const [file, setFile] = useState(null);
  const [error, setError] = useState('');
  const share = file && Boolean(navigator.share && navigator.canShare?.({ files: [file] }));
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    (async () => {
      const blob = await loadFile();
      signal.throwIfAborted();
      setFile(new File([blob], filename, { type: 'application/pdf' }));
    })().catch((issue) => { if (!signal.aborted) setError(issue.message); });
    return () => controller.abort();
  }, []);

  async function systemShare() {
    if (!share || source.signal.aborted) return;
    try {
      await navigator.share({ files: [file], title: filename });
      if (!source.signal.aborted) close();
    } catch (issue) {
      if (issue.name !== 'AbortError' && !source.signal.aborted) setError(t('系统分享未完成，你可以下载后发送。', 'System sharing could not finish. You can download the file to send it.'));
    }
  }
  return <Dialog title={redactionPending ? t('分享原工作副本', 'Share source PDF') : t('分享这份 PDF', 'Share this PDF')} dismiss={close}
    description={redactionPending ? <span id={warningId}>
      <strong>{t('隐去标记待应用', 'Redaction marks pending')}</strong><br />
      {t('此工作副本仍包含已标记为隐去的内容。', 'This working copy still contains the content marked for redaction.')}
    </span> : t('将当前 PDF 作为文件发送。', 'Send the current PDF as a file.')}>
    {!file && !error && <Loader>{t('正在准备 PDF…', 'Preparing the PDF…')}</Loader>}
    {file && <p className="delivery-filename">{file.name}</p>}
    {file && !share && <p className="muted">{t('下载后可以通过常用应用发送。', 'Download the file and send it with your preferred app.')}</p>}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    <div className="dialog-actions">
      <Button onClick={close}>{t('关闭', 'Close')}</Button>
      {reviewRedaction && <Button onClick={reviewRedaction}>{t('检查隐去副本', 'Review redacted copy')}</Button>}
      {checkPrivacy && <Button icon={ShieldCheck} onClick={checkPrivacy}>{t('检查 PDF 隐私', 'Check PDF privacy')}</Button>}
      {checkDelivery && <Button icon={ScanSearch} onClick={checkDelivery}>{t('检查交付要求', 'Check PDF delivery')}</Button>}
      {protect && <Button icon={LockKeyhole} onClick={protect}>{t('密码保护', 'Password protection')}</Button>}
      {fixForm && <Button icon={FileCheck2} onClick={fixForm}>{t('固定表单副本', 'Fixed form copy')}</Button>}
      {reviewCopy && <Button icon={MessageSquare} onClick={reviewCopy}>{t('制作审阅副本', 'Create review copy')}</Button>}
      <Button icon={ArrowDownToLine} disabled={!file} aria-describedby={sourceWarning}
        onClick={() => { downloadBlob(file, filename); report(<DownloadCopyNotice name={filename} />); close(); }}>
        {t('下载文件', 'Download file')}</Button>
      {share && <Button icon={Share2} variant="primary" aria-describedby={sourceWarning} onClick={systemShare}>{t('系统分享', 'Share file')}</Button>}
    </div>
  </Dialog>;
}
