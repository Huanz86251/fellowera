import { isCompositionKey } from '../shared/keyboard.js';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpRight, X } from 'lucide-react';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, Loader, useBlobUrl } from '../shared/ui.jsx';

const pdfType = 'application/pdf';

export function NativePrintDialog({ filename, source, loadFile, close, restoreFocus }) {
  const { t } = useLanguage();
  const [file, setFile] = useState(null);
  const [error, setError] = useState('');
  const viewerEnabled = navigator.pdfViewerEnabled;
  const [mode, setMode] = useState(viewerEnabled && !source.password ? 'opening' : 'manual');
  const [helpAvailable, setHelpAvailable] = useState(false);
  const requestSignal = useRef(null);
  const requested = useRef(false);
  const notice = useRef(null);
  const focusBeforePrint = useRef(null);
  const url = useBlobUrl(file);
  const dismissNotice = useCallback(() => {
    const active = document.activeElement;
    if (active === document.body || notice.current?.contains(active)) {
      if (restoreFocus) restoreFocus();
      else if (focusBeforePrint.current?.isConnected) focusBeforePrint.current.focus({ preventScroll: true });
    }
    close();
  }, [close, restoreFocus]);

  useEffect(() => {
    focusBeforePrint.current = document.activeElement;
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    requestSignal.current = signal;
    (async () => {
      const blob = await loadFile();
      signal.throwIfAborted();
      setFile(blob.type === pdfType ? blob : new Blob([blob], { type: pdfType }));
    })().catch((issue) => { if (!signal.aborted) setError(issue.message); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!url) return;
    const helper = window.setTimeout(() => setHelpAvailable(true), 2_500);
    return () => window.clearTimeout(helper);
  }, [url]);

  useEffect(() => {
    if (!url || mode !== 'opening') return;
    const expired = window.setTimeout(() => setMode('manual'), 10_000);
    return () => window.clearTimeout(expired);
  }, [url, mode]);

  useEffect(() => {
    if (mode !== 'requested') return;
    function resume(event) {
      if (!notice.current?.contains(event.target)) close();
    }
    function escape(event) {
      if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event) || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      event.stopPropagation();
      dismissNotice();
    }
    window.addEventListener('pointerdown', resume);
    window.addEventListener('keydown', escape, { capture: true });
    return () => {
      window.removeEventListener('pointerdown', resume);
      window.removeEventListener('keydown', escape, { capture: true });
    };
  }, [mode, close, dismissNotice]);

  function openPrint(event) {
    const signal = requestSignal.current;
    if (!signal || signal.aborted || requested.current || mode !== 'opening') return;
    const viewer = event.currentTarget.contentWindow;
    try {
      if (viewer?.document.contentType !== pdfType) { setMode('manual'); return; }
      requested.current = true;
      viewer.addEventListener('afterprint', close, { once: true, signal });
      // Chromium's PDF viewer can open print preview without emitting afterprint here.
      viewer.print();
      setMode('requested');
    } catch {
      setMode('manual');
    }
  }

  function stopOpening() {
    if (mode === 'opening') setMode('manual');
  }

  const fallback = url && (mode === 'manual' || helpAvailable);
  const preparing = !error && !fallback && (!url || mode === 'opening');
  const preferViewer = viewerEnabled && Boolean(source.password);
  const title = t('PDF 打印', 'PDF printing');
  return <>
    {url && mode !== 'manual' && <iframe className="native-print-frame" title={t('打印用 PDF', 'PDF for printing')}
      src={url} tabIndex={-1} aria-hidden="true" onLoad={openPrint} onError={() => setMode('manual')} />}
    {(preparing || error || fallback) && <aside ref={notice} className="native-print-notice" aria-label={title}>
      <div className="native-print-message">
        {preparing && <Loader>{t('正在打开浏览器打印…', 'Opening browser print preview…')}</Loader>}
        {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
        {fallback && <p role="status">{preferViewer ?
          t('在浏览器里打开并解锁 PDF，再点打印。', 'Open and unlock the PDF in your browser, then choose Print.') :
          t('如果没有弹出打印预览，请下载 PDF，用 Chrome 或设备上的 PDF 查看器打开后打印。',
            'If print preview did not open, download the PDF and print it from Chrome or another PDF viewer.')}</p>}
        <IconButton icon={X} label={t('关闭打印提示', 'Dismiss print help')} onClick={dismissNotice} />
      </div>
      {fallback && <div className="native-print-actions">
        {preferViewer && <a className="button primary" href={url} target="_blank" rel="noopener">
          <ArrowUpRight size={16} aria-hidden="true" />{t('在浏览器中打开 PDF', 'Open PDF in browser')}</a>}
        <Button icon={ArrowDownToLine} variant={preferViewer ? undefined : 'primary'} onClick={() => { stopOpening(); downloadBlob(file, filename); }}>
          {t('下载 PDF', 'Download PDF')}</Button>
      </div>}
    </aside>}
  </>;
}
