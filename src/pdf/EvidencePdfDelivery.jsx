import { previewPrefix } from '../shared/text-segments.js';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useId, useRef, useState } from 'react';
import { Download, FileArchive, LocateFixed, Search } from 'lucide-react';
import { savedEvidenceWording } from '../evidence/evidence-archive.js';
import { downloadBlob, saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, DownloadCopyNotice, Loader, useFocusRequest } from '../shared/ui.jsx';
import { DeliveryComparison } from './DeliveryComparison.jsx';
import { prepareEvidencePdf } from './evidence-delivery.js';
import { startPdf } from './engine.js';
import { viewportBox } from './viewport.js';
import '../evidence/evidence.css';

const comparisonLabels = { section: ['证据稿对照', 'Evidence PDF comparison'],
  copy: ['带证据稿', 'Evidence PDF'], divider: ['普通稿与带证据稿分界', 'Manuscript and evidence PDF comparison divider'] };
const transferIssues = {
  bibliography: ['历史证据 · 书目需复核', 'Earlier evidence · bibliography needs review'],
  'read-failed': ['历史证据 · 当前稿读取失败', 'Earlier evidence · the current manuscript could not be read'],
  location: ['历史证据 · 原句待定位', 'Earlier evidence · passage needs a new location'],
};

export function EvidencePdfDelivery({ source, target, notes, current, signal, dismiss, revision, openCopy, onDownload,
  reviewZip, locateNote, findNote }) {
  const { t } = useLanguage();
  const locationId = useId();
  const [checked, setChecked] = useState(() => new Set(notes.filter(({ historical }) => !historical).map(({ id }) => id)));
  const [pending, setPending] = useState(null);
  const [prepared, setPrepared] = useState(null);
  const [error, setError] = useState('');
  const [requestedName, setRequestedName] = useState(null);
  const [ready, setReady] = useState(false);
  const [findingNote, setFindingNote] = useState(null);
  const [findAction, focusFindAction] = useFocusRequest();
  const reading = useRef(null);
  const file = source.archive?.original ?? source.file;
  const fileBase = file.name.replace(/\.pdf$/iu, '');
  const selected = notes.filter(({ id }) => checked.has(id));
  const isCurrent = current?.() !== false && source.archive?.originalIsCurrent !== false;
  useEffect(() => () => reading.current?.abort(), []);

  function toggle(id, on) {
    const next = new Set(checked);
    if (on) next.add(id);
    else next.delete(id);
    setChecked(next);
    setPrepared(null);
    setReady(false);
    setError('');
  }

  async function deliveryTask(kind, action) {
    if (!isCurrent || reading.current) return;
    const controller = new AbortController();
    reading.current = controller;
    const running = AbortSignal.any([signal, controller.signal]);
    setError('');
    setPending(kind);
    try { await action(running); }
    catch (failure) { if (!running.aborted) setError(failure.message); }
    finally {
      reading.current = null;
      if (!running.aborted) setPending(null);
    }
  }

  function confirmCurrent(running) {
    running.throwIfAborted();
    if (current?.() === false) throw new Error(t('文件版本已改变。', 'The file version changed.'));
  }

  function prepare() {
    if (!selected.length) return;
    return deliveryTask('pdf', async (running) => {
      setPrepared(null);
      setReady(false);
      const base = source.archive || !source.pdf ? startPdf(file, running, undefined, { assetBase: source.assetBase }) : null;
      try {
        const pdf = base ?? source.pdf;
        const revision = source.archive?.base.revision ?? target.revision;
        const copy = await prepareEvidencePdf({ ...source, file, pdf, target: { ...target, revision },
          notes: selected.map((note) => ({ ...note, target: { ...note.target, revision } })) }, running);
        const { total } = await pdf.info;
        confirmCurrent(running);
        const located = selected.filter(({ historical }) => !historical);
        const first = located.find((note) => note.target.page === target.page) ?? located[0];
        const region = first && ((view) => {
          const area = viewportBox(view, first.target.bounds);
          if (!area) return null;
          const x = Math.max(0, area.left - 32);
          const y = Math.max(0, area.top - 32);
          return { x, y, width: area.left + area.width + 32 - x, height: area.top + area.height + 32 - y };
        });
        setPrepared({ copy, total, region, firstPage: first?.target.page ?? target.page ?? 1,
          onlyOnePage: located.length > 0 && located.every((note) => note.target.page === first.target.page) });
      } finally { base?.close(); }
    });
  }

  function downloadReviewZip() {
    if (!selected.length) return;
    return deliveryTask('zip', async (running) => {
      const { blob, name } = await reviewZip(selected, running);
      confirmCurrent(running);
      await saveVersion(blob, name);
    });
  }

  async function saveVersion(blob, name) {
    setRequestedName(null);
    try {
      let result = 'requested';
      if (revision) {
        result = await saveCopy(name, blob.size, () => blob, signal);
        signal.throwIfAborted();
        if (result === 'requested') setRequestedName(name);
      } else downloadBlob(blob, name);
      onDownload?.(result);
    } catch (failure) {
      if (!signal.aborted && failure.name !== 'AbortError') setError(failure.message);
    }
  }

  function downloadPrepared() {
    if (current?.() === false || !isCurrent || pending || !ready || !prepared) return;
    return saveVersion(prepared.copy, fileBase + '-evidence.pdf');
  }

  function manuscript() {
    return saveVersion(file, fileBase + '-manuscript.pdf');
  }

  return <Dialog wide title={revision ? t('交付编辑后的稿件', 'Deliver the edited manuscript') :
    t('导出论文版本', 'Export manuscript versions')} dismiss={dismiss} className="evidence-original evidence-delivery">
    <div className="evidence-delivery-original">
      <div><strong>{t('普通稿', 'Manuscript')}</strong><p>{revision ?
        t('保存当前已应用的编辑。', 'Contains the current applied edits.') : t('当前选区对应的 PDF 版本。', 'The PDF version used in this review.')}</p></div>
      <div className="evidence-actions">
        <Button icon={Download} onClick={manuscript}>{t('下载普通稿', 'Download manuscript')}</Button>
        {openCopy && <Button onClick={() => openCopy(file)}>{t('打开普通稿', 'Open manuscript')}</Button>}
      </div>
    </div>
    <fieldset className="evidence-delivery-notes" disabled={pending || !isCurrent}>
      <legend>{reviewZip ? t('选择要随稿交接的证据', 'Evidence to share') :
        t('带证据稿 · 随稿交付的批注', 'Evidence PDF · Notes to include')}</legend>
      {notes.map((note) => {
        const { id, label, text, target: selection, origin, historical, transferIssue, evidence } = note;
        const description = locationId + '-' + id;
        const wording = historical && findNote && savedEvidenceWording(origin?.location ?? selection);
        const quote = evidence?.author === 'assistant' && selection.quote?.replace(/\s+/gu, ' ').trim();
        const page = origin ?
          t('保留原审阅记录 · 当前第 {page} 页', 'Earlier review retained · current page {page}', { page: selection.page }) :
          t('稿件 PDF 第 {page} 页', 'Manuscript PDF page {page}', { page: selection.page });
        return <div className="evidence-delivery-note" key={id}>
          <label className="evidence-check"><input type="checkbox" checked={checked.has(id)} aria-describedby={description}
            onChange={(event) => toggle(id, event.target.checked)} />{label}</label>
          <div className="evidence-delivery-note-location" id={description}>
            <p className={historical ? 'evidence-issue' : 'muted'}>
              {historical ? t(...(transferIssues[transferIssue] ?? transferIssues.location)) : page}</p>
            {origin ? <blockquote>{selection.quote}</blockquote> : quote && <p className="evidence-delivery-passage">
              {quote.length > 180 ? previewPrefix(quote, 180) + '…' : quote}</p>}
          </div>
          {wording && <div className="evidence-delivery-note-location evidence-actions">
            <Button icon={Search} ref={findingNote === id ? findAction : undefined} onClick={() => {
              setFindingNote(id);
              findNote(wording, focusFindAction);
            }}>{t('在当前 PDF 查找原句', 'Find saved wording in this PDF')}</Button>
          </div>}
          {reviewZip && note.reviewZipHistory && <p className="evidence-delivery-note-location muted">
            {t('此条在审阅 ZIP 中作为历史证据保留。', 'The review ZIP will keep this note as earlier evidence.')}</p>}
          <details><summary>{t('查看批注全文', 'Read complete note')}</summary><blockquote>{text}</blockquote></details>
          {locateNote && !historical && <div className="evidence-delivery-note-location evidence-actions">
            <Button icon={LocateFixed} onClick={() => deliveryTask('locate', (running) => locateNote(note, running))}>
              {t('定位并继续核对', 'Locate and continue reviewing')}
            </Button>
          </div>}
        </div>;
      })}
    </fieldset>
    {notes.length === 0 && <p className="muted">{t('加入一条核对记录后可生成带证据稿。', 'Add a review note to prepare the evidence PDF.')}</p>}
    {!isCurrent && <p className="evidence-issue" role="status">{source.archive?.originalIsCurrent === false ?
      t('这份 PDF 在加入证据后又有编辑。普通稿对应当时的稿件，当前编辑可从阅读器下载。', 'This PDF was edited after the evidence was attached. The manuscript download is the reviewed version. Save the newer PDF from the reader.') :
      t('文件版本已改变。请在新版本中重新定位。', 'The file changed. Locate the passage in the current version.')}</p>}
    {requestedName && <p className="muted" role="status"><DownloadCopyNotice name={requestedName} /></p>}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    {pending && <Loader>{pending === 'zip' ? t('正在验证并打包审阅 ZIP…', 'Preparing and reopening the review ZIP…') :
      pending === 'locate' ? t('正在定位原句…', 'Locating the passage…') :
        t('正在生成并读回证据稿…', 'Preparing and reopening the evidence PDF…')}</Loader>}
    {prepared && <DeliveryComparison original={file} reader={source.archive ? undefined : source.pdf} copy={prepared.copy} signal={signal}
      initialPage={prepared.firstPage} pages={prepared.total} ready={setReady} labels={comparisonLabels}
      pageNavigation={!prepared.onlyOnePage && prepared.total > 1}
      region={prepared.onlyOnePage ? prepared.region : undefined}
      initialFullPage={false} initialSplit={0} />}
    <div className="dialog-actions">
      <Button onClick={dismiss}>{revision ? t('返回编辑', 'Back to editing') : t('返回核对', 'Back to review')}</Button>
      {reviewZip && <Button icon={FileArchive} onClick={downloadReviewZip} disabled={pending || !isCurrent || !selected.length}>
        {t('下载带证据的审阅 ZIP', 'Download review ZIP with evidence')}
      </Button>}
      {!prepared && <Button onClick={prepare} variant="primary" disabled={pending || !isCurrent || !selected.length}>
        {t('预览带证据稿', 'Preview evidence PDF')}</Button>}
      {prepared && openCopy && <Button onClick={() => openCopy(prepared.copy)} disabled={pending || !ready || !isCurrent}>
        {t('打开带证据稿', 'Open evidence PDF')}</Button>}
      {prepared && <Button icon={Download} variant="primary" onClick={downloadPrepared} disabled={pending || !ready || !isCurrent}>
        {t('下载带证据稿', 'Download evidence PDF')}</Button>}
    </div>
  </Dialog>;
}
