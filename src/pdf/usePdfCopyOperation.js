import { useEffect, useRef, useState } from 'react';

export function usePdfCopyOperation(sourceSignal) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const task = useRef(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; task.current?.abort(); };
  }, []);

  async function run(mode, operation) {
    if (task.current || sourceSignal.aborted) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([sourceSignal, controller.signal]);
    task.current = controller;
    setBusy(mode); setError('');
    try { await operation(signal); }
    catch (issue) { if (!signal.aborted) setError(issue.message); }
    finally {
      if (task.current === controller) task.current = null;
      if (alive.current && !sourceSignal.aborted) setBusy('');
    }
  }
  return { busy, error, setError, run, stop: () => task.current?.abort() };
}
