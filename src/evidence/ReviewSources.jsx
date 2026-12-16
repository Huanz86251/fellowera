import { Plus } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { loadWebCapture } from './web-evidence.js';
import { WebAccessTime, WebCaptureEntry } from './WebCaptureEntry.jsx';
import { worksheetContent } from './worksheet-scope.js';
import { defaultEvidenceRange, evidenceDocumentId, openEvidenceWorkbook, readEvidenceTable, sourceDigest } from './workbooks.js';

export function worksheetSnapshotKey({ documentId, revision, sheet, range }) {
  return JSON.stringify([documentId, revision, sheet.index, range]);
}

export function pdfSourceContent(proof, recognized) {
  const text = recognized?.text ?? proof.text;
  const { citations } = proof;
  return { status: text ? 'direct' : 'insufficient', target: proof.target, text,
    ...(citations && { bibliography: { status: citations.status, sourceText: 'unchecked',
      entries: citations.entries.map(({ key, page, basis, printedNumber }) => ({
        key, page, ...(basis && { basis }), ...(printedNumber && { printedNumber }),
      })),
      ...(citations.unconfirmedNumbers?.length && { unconfirmedNumbers: citations.unconfirmedNumbers }),
      ...(citations.candidates?.length && { candidates: citations.candidates.map(({ key, page }) => ({ key, page })) }) } }),
    ...(proof.target.requestedQuote && { locationStatus: 'needs-relocation' }),
    ...(recognized || proof.recognized ? { method: 'ocr', language: recognized?.language } : {}),
    truncated: recognized?.truncated ?? proof.truncated };
}

export async function openReviewSource(kind, file, signal, openPdf) {
  if (kind === 'workbook') {
    const workbook = await openEvidenceWorkbook(file, signal);
    return { id: workbook.documentId, kind, name: file.name, workbook, sheet: workbook.info.index,
      range: defaultEvidenceRange(workbook.info), header: workbook.info.height > 1, close: workbook.close };
  }
  if (kind === 'pdf') {
    const source = await openPdf(file, signal);
    return { id: source.reader.documentId, kind, name: file.name, page: '1', lastPage: '', ...source, close: source.reader.close };
  }
  const capture = await loadWebCapture(file);
  const revision = 'sha256:' + await sourceDigest(file, signal);
  return { id: evidenceDocumentId(), kind, name: capture.title, capture, revision };
}

export function reviewSourceKey(location) {
  return location?.kind === 'pdf' && JSON.stringify([location.documentId, location.revision, location.page, location.bounds ?? null,
    location.quote || null, location.requestedQuote || null]);
}

function pdfPageScope({ target, name, open, pdfProofs, record, status, search }) {
  const { page } = target;
  const key = reviewSourceKey(target);
  return { id: 'page-' + page, label: name + ' · ' + page, page,
    ...(status && { status: () => status(page) ?? 'pending' }),
    ...(search && { search }),
    async read(running, quote, passage) {
      let content;
      try {
        const requestKey = passage ? JSON.stringify([key, passage.quote, passage.bounds]) :
          quote ? JSON.stringify([key, quote]) : key;
        let entry = pdfProofs.get(requestKey);
        if (!entry) {
          entry = await open(page, running, quote, passage);
          running.throwIfAborted();
          if (!entry) return { status: 'insufficient', target };
          pdfProofs.set(requestKey, entry);
          pdfProofs.set(reviewSourceKey(entry.proof.target), entry);
        }
        content = pdfSourceContent(entry.proof);
      } catch (error) {
        running.throwIfAborted();
        content = { status: 'read-failed', target, message: error.message };
      }
      if (!quote && !passage) record?.(page, content.status);
      return content;
    },
  };
}

export async function prepareReviewSource(source, index, { signal, snapshots, pdfProofs }) {
  const { kind, id: documentId, name } = source;
  const material = (revision, scopes) => ({ kind, id: (kind === 'workbook' ? 'worksheet' : kind) + '-' + (index + 1),
    label: name, documentId, revision, scopes });
  if (kind === 'workbook') {
    const snapshot = await readEvidenceTable(source.workbook, source.range.trim(), signal, { sheet: source.sheet, header: source.header });
    snapshots.set(worksheetSnapshotKey(snapshot), snapshot);
    return material(snapshot.revision, [{ id: 'range', label: snapshot.sheet.name + '!' + snapshot.range,
      read: () => worksheetContent(snapshot), table: () => snapshot }]);
  }
  if (kind === 'pdf') {
    const { revision, pdf } = source.reader;
    const pages = reviewPages(source.page, source.lastPage || source.page, source.reader.total, name);
    const scopes = pages.map((page) => {
      const target = { kind, documentId, revision, page };
      const search = (quote, running) => source.reader.passages(page, quote, running);
      const reopenPassage = (position, running) => source.reader.reopenPassage({ page, quote: position.quote, position }, running);
      return pdfPageScope({ target, name, pdfProofs, search, async open(number, running, quote, passage) {
        const proof = passage ? await reopenPassage(passage, running) : await source.reader.read(number, running, quote);
        return proof && { View: source.view, proof, pdf, assetBase: source.assetBase,
          captureCrop: (running, location = proof.target) => source.reader.captureCrop(location, running),
          ...(!quote && !passage && { passages: search, reopenPassage }) };
      } });
    });
    return material(revision, scopes);
  }
  const { revision, capture } = source;
  const target = { kind, documentId, revision, url: capture.url };
  return material(revision, [{ id: 'capture', label: capture.title,
    read: () => ({ status: 'direct', target, capture, text: capture.excerpt }) }]);
}

export const assistantPageLimit = 250;

function reviewPages(from, to, total, name = 'the current PDF') {
  const first = Number(from);
  const last = Number(to);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first ||
      last > total || last - first + 1 > assistantPageLimit) {
    throw new Error('Choose up to ' + assistantPageLimit + ' consecutive physical pages in ' + name + '.');
  }
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

export function prepareDocumentPages({ request, target, from, to, pdfProofs, record, status }) {
  const { documentId, revision } = target;
  const name = request.name;
  const scopes = reviewPages(from, to, request.batch.total).map((page) => pdfPageScope({
    target: { kind: 'pdf', documentId, revision, page }, name, pdfProofs, record, status,
    async open(page, running, quote) {
      const { source: proof, ...view } = await request.batch.openPage(page, running, { quote, lazyPreview: true });
      return { ...view, proof };
    },
  }));
  return { id: 'current-pdf', kind: 'pdf', label: name, documentId, revision, scopes };
}

export function ReviewSources({ sources, pending, stage, update, remove, allowPdf }) {
  const { t } = useLanguage();
  const pickers = [
    ['workbook', t('添加授权工作簿', 'Add granted workbooks'), '.xlsx,.csv,.tsv'],
    ...(allowPdf ? [['pdf', t('添加授权 PDF', 'Add a granted PDF'), '.pdf']] : []),
    ['web', t('添加授权网页摘录', 'Add a granted web capture'), '.json'],
  ];
  return <>
    {sources.map(({ id, kind, name, workbook, sheet, range, header, reader, page, lastPage, capture }) => (
      <fieldset key={id} disabled={Boolean(pending)} className="evidence-source-fields">
        <legend>{name}</legend>
        {kind === 'workbook' && <>
          <label>{t('工作表', 'Worksheet')}<select value={sheet} onChange={(event) => update(id, { sheet: Number(event.target.value) })}>
            {workbook.info.sheets.map(({ name: title }, index) => <option key={index} value={index}>{title}</option>)}</select></label>
          <label>{t('授权工作表范围', 'Granted worksheet range')}<input required value={range} maxLength={28}
            onChange={(event) => update(id, { range: event.target.value })} /></label>
          <label className="evidence-check"><input type="checkbox" checked={header} onChange={(event) => update(id, { header: event.target.checked })} />
            {t('首行是表头', 'The first row is a header')}</label>
        </>}
        {kind === 'pdf' && <>
          <label>{t('起始或单一物理页', 'First or only physical page')}
            <input type="number" min="1" max={reader.total} step="1" required value={page}
              onChange={(event) => update(id, { page: event.target.value })} /></label>
          {reader.total > 1 && <label>{t('结束物理页（选填）', 'Last physical page (optional)')}
            <input type="number" min={page || 1} max={reader.total} step="1" value={lastPage}
              onChange={(event) => update(id, { lastPage: event.target.value })} /></label>}
        </>}
        {kind === 'web' && <div className="evidence-web-grant">
          <small>{capture.url}</small>
          <WebAccessTime value={capture.accessedAt} />
          <details>
            <summary>{t('查看将分享的网页摘录', 'Inspect the web excerpt')}</summary>
            <blockquote>{capture.excerpt}</blockquote>
            {capture.variant && <small>{t('规格', 'Variant')} · {capture.variant}</small>}
          </details>
        </div>}
        <Button onClick={() => remove(id)}>{t('移除资料', 'Remove source')}</Button>
      </fieldset>
    ))}
    {pickers.map(([kind, label, accept]) => <label key={kind} className="evidence-file-picker">
      <Plus size={15} aria-hidden="true" />{label}
      <input type="file" multiple accept={accept} disabled={Boolean(pending)} onChange={(event) => {
        const files = [...event.target.files];
        event.target.value = '';
        void stage(kind, files);
      }} />
    </label>)}
    <WebCaptureEntry disabled={Boolean(pending)} onCapture={(file) => stage('web', [file])} />
  </>;
}
