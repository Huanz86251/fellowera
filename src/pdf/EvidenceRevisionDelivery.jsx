import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useState } from 'react';
import { Download } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, DownloadCopyNotice, StartupNotice } from '../shared/ui.jsx';
import { EvidencePdfDelivery } from './EvidencePdfDelivery.jsx';
import { usePdfRequest } from './usePdfValue.js';

export function EvidenceRevisionDelivery({ draft, prepare, signal, dismiss, openCopy, onDownload, current, revision, reviewZip, locateNote, findNote }) {
  const { t } = useLanguage();
  const [attempt, retry] = useState(0);
  const [saveError, setSaveError] = useState('');
  const [requested, setRequested] = useState(false);
  const prepared = usePdfRequest(attempt, signal, (running) => prepare(draft, running));
  const title = revision ? t('交付编辑后的稿件', 'Deliver the edited manuscript') : t('导出论文版本', 'Export manuscript versions');
  if (prepared.value) return <EvidencePdfDelivery revision={revision} current={current} source={{ file: prepared.value.file }}
    target={prepared.value.target} notes={prepared.value.notes} signal={signal}
    reviewZip={reviewZip && ((notes, running) => reviewZip(prepared.value, notes, running))}
    locateNote={locateNote && ((note, running) => locateNote(prepared.value, note, running))}
    findNote={findNote} dismiss={dismiss} openCopy={openCopy} onDownload={onDownload} />;
  async function download() {
    setSaveError('');
    setRequested(false);
    try {
      const result = await saveCopy(draft.name, draft.size, () => draft, signal);
      signal.throwIfAborted();
      if (revision && result === 'requested') setRequested(true);
      onDownload?.(result);
    } catch (failure) {
      if (!signal.aborted && failure.name !== 'AbortError') setSaveError(failure.message);
    }
  }
  return <Dialog title={title} dismiss={dismiss}>
    <StartupNotice label={title} loading={prepared.pending}
      message={prepared.pending ? revision ? t('正在核对旧证据在编辑稿中的位置…', 'Checking the evidence locations in the edited PDF…') :
        t('正在核对编译稿中的证据位置…', 'Checking evidence locations in the compiled manuscript…') :
        prepared.error || t('当前编辑稿无法确认原证据附件。', 'The previous evidence attachment could not be verified in the edited PDF.')}
      retry={prepared.error ? { label: t('重试', 'Retry'), run: () => retry((value) => value + 1) } : undefined}
      dismiss={{ label: revision ? t('返回编辑', 'Back to editing') : t('返回预览', 'Back to preview'), run: dismiss }} />
    {requested && <p className="muted" role="status"><DownloadCopyNotice name={draft.name} /></p>}
    {saveError && <p className="error-text" role="alert"><FailureMessage failure={saveError} /></p>}
    {!prepared.pending && <div className="dialog-actions">
      <Button icon={Download} onClick={download}>
        {t('下载当前工作副本', 'Download the working copy')}</Button>
      {openCopy && <Button onClick={() => openCopy(draft)}>{t('打开当前工作副本', 'Open the working copy')}</Button>}
    </div>}
  </Dialog>;
}
