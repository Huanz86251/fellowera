import { useEffect, useRef, useState } from 'react';
import { startPdf } from './engine.js';

export function usePdfExtractionSource({ source, reader, loadFile, attempt = 0 }) {
  const [opened, setOpened] = useState(null);
  const [locked, setLocked] = useState(false);
  const [sourceError, setSourceError] = useState('');
  const [sourceProgress, setSourceProgress] = useState(null);
  const lifetime = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    lifetime.current = signal;
    setOpened(null);
    setLocked(false);
    setSourceError('');
    setSourceProgress(null);
    let temporary;
    (async () => {
      const file = reader ? source.file : await loadFile();
      if (!reader) {
        signal.throwIfAborted();
        temporary = startPdf(file, signal, source.password, { sharedPreview: true, onProgress: ({ phase, read, total }) => {
          if (!signal.aborted) setSourceProgress({ phase, value: read, max: total });
        } });
      }
      const document = reader ?? temporary;
      const info = await document.info;
      signal.throwIfAborted();
      if (info.extractAllowed) setOpened({ document, file });
      else setLocked(true);
    })().catch((issue) => { if (!signal.aborted) setSourceError(issue.message); });
    return () => { controller.abort(); temporary?.close(); };
  }, [attempt]);
  return { opened: opened?.document, file: opened?.file, locked, sourceError, sourceProgress, lifetime };
}
