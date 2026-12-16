import { useEffect, useRef, useState } from 'react';
import { openPdfTaskClient } from './pdf-task-client.js';

export function usePdfCopySource({ encrypted, source, loadFile, createWorker, onReady, onProgress, inspectOnly = false }) {
  const [scan, setScan] = useState(null);
  const [original, setOriginal] = useState(null);
  const [error, setError] = useState('');
  const request = useRef(null);
  useEffect(() => {
    if (encrypted || source.password) { setScan({ status: 'encrypted' }); return undefined; }
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    let worker;
    try { worker = openPdfTaskClient(createWorker); }
    catch (issue) { setError(issue.message); return; }
    request.current = { worker, signal };
    const stop = () => worker.close();
    signal.addEventListener('abort', stop, { once: true });
    (async () => {
      const file = await loadFile();
      signal.throwIfAborted();
      const result = await worker.call('inspect', { file, ...(file !== source.file && { original: source.file }) }, onProgress);
      signal.throwIfAborted();
      setScan(result);
      if (result.status === 'ready') { setOriginal(file); onReady?.(result); }
    })().catch((issue) => { if (!signal.aborted) setError(issue.message); }).finally(() => { if (inspectOnly) stop(); });
    return () => { controller.abort(); signal.removeEventListener('abort', stop); };
  }, []);
  return { scan, setScan, original, error, setError, request };
}
