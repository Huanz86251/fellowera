import { useEffect, useRef, useState } from 'react';
import { createWorkerClient } from '../data/client.js';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, DiagnosticDetails, Dialog, Loader, sizeLabel } from '../shared/ui.jsx';
import { GeneratedPdfPreview } from './GeneratedPdfPreview.jsx';
import { pdfCopyMessages } from './pdf-copy-messages.js';
import { qpdfRuntimeUrl } from './qpdf-runtime.js';

async function rebuild(file, signal) {
  const client = createWorkerClient(new Worker(new URL('./pdf-repair.worker.js', import.meta.url), { type: 'module' }));
  const stop = () => client.close();
  signal.addEventListener('abort', stop, { once: true });
  const deadline = setTimeout(stop, 90_000);
  try { return await client.call('repair', { file, engine: qpdfRuntimeUrl() }); }
  finally { clearTimeout(deadline); signal.removeEventListener('abort', stop); stop(); }
}

export function PdfCopyDialog({ mode, title, file, reader, close }) {
  const { locale, t } = useLanguage();
  const text = pdfCopyMessages(locale);
  const [result, setResult] = useState(null);
  const [ready, setReady] = useState(false);
  const [progress, setProgress] = useState(null);
  const [failure, setFailure] = useState('');
  const [saving, setSaving] = useState(false);
  const [lifetime] = useState(() => new AbortController());
  const task = useRef(null);
  useEffect(() => () => lifetime.abort(), [lifetime]);
  const output = file.name.replace(/\.pdf$/i, '') + (mode === 'repair' ? '.repaired.pdf' : '.grayscale.pdf');
  async function prepare() {
    if (task.current) return;
    const control = new AbortController();
    task.current = control;
    const signal = AbortSignal.any([lifetime.signal, control.signal]);
    setFailure('');
    setProgress({});
    try {
      const { bytes, pages } = mode === 'repair' ? await rebuild(file, signal) :
        await (await import('./grayscale-pdf.js')).grayscalePdf(reader, signal, setProgress);
      signal.throwIfAborted();
      setResult({ blob: new Blob([bytes], { type: 'application/pdf' }), pages });
    } catch (issue) {
      if (!signal.aborted) setFailure(issue.message || text.error);
    } finally {
      task.current = null;
      if (!lifetime.signal.aborted) setProgress(null);
    }
  }
  async function download() {
    setSaving(true);
    setFailure('');
    try { await saveCopy(output, result.blob.size, () => result.blob, lifetime.signal); }
    catch (issue) { if (issue.name !== 'AbortError') setFailure(issue.message); }
    finally { setSaving(false); }
  }
  return <Dialog title={title} wide description={text[mode]} dismiss={close}>
    <p><bdi>{result ? output : file.name}</bdi> · {sizeLabel((result?.blob ?? file).size, locale)}</p>
    {progress && <Loader value={progress.done} max={progress.total}>{t('正在准备…', 'Preparing…')}</Loader>}
    {result && <GeneratedPdfPreview file={result.blob} total={result.pages} ready={setReady} signal={lifetime.signal} />}
    {failure && <><p role="alert" className="error-text">{text.error}</p>
      <DiagnosticDetails label={t('技术详情', 'Technical details')} message={failure} /></>}
    <div className="dialog-actions">
      <Button onClick={close}>{t('关闭', 'Close')}</Button>
      {progress ? <Button onClick={() => task.current?.abort()}>{t('取消', 'Cancel')}</Button> :
        result ? <Button variant="primary" disabled={!ready || saving} onClick={download}>{t('下载 PDF 副本', 'Download PDF copy')}</Button> :
        <Button variant="primary" onClick={prepare}>{t('生成 PDF', 'Create PDF')}</Button>}
    </div>
  </Dialog>;
}
