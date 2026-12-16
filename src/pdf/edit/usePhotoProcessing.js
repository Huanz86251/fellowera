import { useEffect, useRef, useState } from 'react';
import { openPhotoProcessor } from './photo-processor.js';

export function usePhotoProcessing(file, settings) {
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(null);
  const [original, setOriginal] = useState(null);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [detecting, setDetecting] = useState(false);
  const current = useRef(null), settingsRef = useRef(settings);
  settingsRef.current = settings;
  useEffect(() => {
    if (!file) return;
    const client = openPhotoProcessor();
    const session = { client, file };
    current.current = session;
    setReady(null); setOriginal((previous) => previous?.file === file ? previous : null); setPreview(null); setError(''); setDetecting(false);
    const initial = settingsRef.current;
    client.call('process', { file, settings: initial, preview: true }).then((result) => {
      if (current.current !== session) return;
      setReady(session);
      setOriginal({ blob: result.original, width: result.originalWidth, height: result.originalHeight,
        sourceWidth: result.sourceWidth, sourceHeight: result.sourceHeight, file });
      setPreview({ ...result, settings: initial, session });
    }, (failure) => { if (current.current === session && failure.name !== 'AbortError') setError(failure.message); });
    return () => { current.current = null; client.close(); };
  }, [file, attempt]);
  useEffect(() => {
    const session = current.current;
    if (!session || ready !== session || preview?.settings === settings) return;
    let active = true;
    setError('');
    const pending = setTimeout(() => {
      session.client.call('process', { settings, preview: true }).then((result) => {
        if (active && current.current === session) setPreview({ ...result, settings, session });
      }, (failure) => { if (active && current.current === session && failure.name !== 'AbortError') setError(failure.message); });
    }, 145);
    return () => { active = false; clearTimeout(pending); };
  }, [file, ready, settings]);

  async function detect() {
    const session = current.current;
    if (!session || ready !== session || detecting) return null;
    setDetecting(true); setError('');
    try {
      const result = await session.client.call('detect', {});
      return current.current === session ? result : null;
    } catch (failure) { if (current.current === session && failure.name !== 'AbortError') setError(failure.message); return null; }
    finally { if (current.current === session) setDetecting(false); }
  }
  async function prepare(thumbnail = false) {
    const session = current.current;
    if (!session || ready !== session) throw new Error('Wait for the image preview or retry it.');
    const result = await session.client.call('process', { settings: settingsRef.current, preview: thumbnail, thumbnail });
    if (current.current !== session) throw new DOMException('Image replaced.', 'AbortError');
    return result;
  }
  const opened = ready?.file === file && ready === current.current;
  return { original: original?.file === file ? original : null, preview: opened ? preview : null, opened,
    previewReady: opened && preview?.session === ready && preview?.settings === settings,
    error, detecting, detect, fullResolution: () => prepare(), thumbnail: () => prepare(true), retry: () => setAttempt((value) => value + 1) };
}
