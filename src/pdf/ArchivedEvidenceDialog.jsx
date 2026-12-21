import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { Download, LocateFixed, Search } from 'lucide-react';
import { RecordedPdfSource } from '../evidence/RecordedPdfSource.jsx';
import { RecordedArchiveSources } from '../evidence/RecordedArchiveSources.jsx';
import { evidencePageInCurrentRevision, savedEvidenceWording } from '../evidence/evidence-archive.js';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, useBlobUrl } from '../shared/ui.jsx';
import { usePdfRequest } from './usePdfValue.js';

function ArchivedScanPreview({ note, preview, signal }) {
  const { t } = useLanguage();
  const [shown, setShown] = useState(false);
  const { value, error, pending } = usePdfRequest(shown ? note.id : null, signal, (running) => preview(note, running));
  const url = useBlobUrl(value);
  return <details className="pdf-archive-scan" onToggle={(event) => setShown(event.currentTarget.open)}>
    <summary>{t('预览扫描原图', 'Preview original scan area')}</summary>
    {pending && <Loader>{t('正在读取扫描区域…', 'Reading the scan area…')}</Loader>}
    {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
    {url && <img src={url} alt={t('随稿扫描原图', 'Original scan crop')} />}
  </details>;
}

export function ArchivedEvidenceDialog({ archive, open, findWording, initialNote, previewScan, openSource, signal, dismiss }) {
  const { t } = useLanguage();
  const [pending, setPending] = useState(null);
  const [error, setError] = useState(null);
  const locationRequest = useRef(null);
  const initialSummary = useRef(null);
  const workbookFiles = useRef(new Map()).current;
  const notes = [...(archive.value?.records ?? [])].sort((a, b) => a.location.page - b.location.page);
  useEffect(() => () => locationRequest.current?.abort(), []);

  async function locate(note) {
    if (locationRequest.current) return;
    const request = new AbortController();
    locationRequest.current = request;
    const running = AbortSignal.any([signal, request.signal]);
    setError(null);
    setPending(note.id);
    try { await open(note, running); }
    catch (failure) {
      if (!running.aborted) setError({ id: note.id, message: failure.message });
    } finally {
      locationRequest.current = null;
      if (!running.aborted) setPending(null);
    }
  }

  return <Dialog wide title={t('稿件证据', 'Manuscript evidence')} className="pdf-manuscript-evidence"
    initialFocus={initialSummary} dismiss={() => { locationRequest.current?.abort(); dismiss(); }}>
    {archive.pending && <Loader>{t('正在核对稿件版本和证据…', 'Checking the manuscript version and evidence…')}</Loader>}
    {archive.error && <p role="alert" className="error-text"><FailureMessage failure={archive.error} /></p>}
    {archive.value && <>
      {!archive.value.originalIsCurrent && <p className="evidence-issue" role="status">
        {t('这份 PDF 在记录证据后又有编辑。下方普通稿保留的是审阅时的版本。', 'This PDF has later edits. The manuscript download is the version used for this review.')}</p>}
      <div className="pdf-archive-header">
        <strong>{archive.value.base.name}</strong>
        <Button icon={Download} onClick={() => downloadBlob(archive.value.original, archive.value.base.name)}>
          {t('下载普通稿', 'Download manuscript')}</Button>
      </div>
      <ol className="pdf-archive-notes">
        {notes.map((note, index) => {
          const recorded = note.location.page;
          const current = note.historical ? undefined : evidencePageInCurrentRevision(archive.value, note.location);
          const page = note.historical ?
            t('原审阅第 {page} 页', 'Earlier page {page}', { page: recorded }) : current && current !== recorded ?
            t('审阅第 {previous} 页 · 当前第 {current} 页', 'Reviewed page {previous} · Current page {current}', { previous: recorded, current }) :
            t('第 {page} 页', 'Page {page}', { page: recorded });
          const previous = note.historical ? note.origin?.location ?? note.location : note.location;
          const wording = savedEvidenceWording(previous);
          const problem = error?.id === note.id ? error.message : null;
          const returning = initialNote === note.id;
          return <li key={note.id}>
            <details open={returning || (!initialNote && index === 0) || undefined}>
              <summary ref={returning ? initialSummary : undefined}><small>{page}</small> {note.label}</summary>
              {note.origin && <div className="pdf-archive-origin">
                <strong>{note.historical ?
                  t('历史证据 · 原句待定位', 'Earlier evidence · passage needs a new location') :
                  t('保留原审阅记录', 'Earlier review retained')}</strong>
                <p className="muted">{note.origin.name}{!note.historical && ' · ' + t('原审阅第 {page} 页', 'Originally reviewed on page {page}', { page: note.origin.location.page })}</p>
                {note.historical && <blockquote>{note.origin.location.quote}</blockquote>}
              </div>}
              {!current && !note.historical && <p className="evidence-issue" role="status">{t('当前页需要重新定位。', 'Locate this page again in the current file.')}</p>}
              {problem && <p role="alert" className="error-text">{problem}</p>}
              {wording && (!current || problem) && <div className="pdf-archive-recovery">
                <Button icon={Search} disabled={pending != null} onClick={() => findWording(note.id, wording)}>
                  {t('在当前 PDF 查找原句', 'Find saved wording in this PDF')}</Button>
              </div>}
              <RecordedArchiveSources {...{ note, workbookFiles, signal }} />
              {!note.historical && note.location.ocr && <ArchivedScanPreview {...{ note, signal }} preview={previewScan} />}
              {pending === note.id && <Loader>{t('正在定位原句…', 'Locating the passage…')}</Loader>}
              <div className="dialog-actions pdf-archive-actions">
                <RecordedPdfSource source={note.evidence.source} {...{ openSource, signal }} />
                {current && <Button icon={LocateFixed} disabled={pending != null} onClick={() => locate(note)}>
                  {t('在当前 PDF 中定位', 'Locate in this PDF')}</Button>}
              </div>
            </details>
          </li>;
        })}
      </ol>
    </>}
  </Dialog>;
}
