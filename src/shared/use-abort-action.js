import { useEffect, useRef } from 'react';

export function useAbortAction(signal, onAbort) {
  const latest = useRef({ signal, onAbort });
  latest.current = { signal, onAbort };
  useEffect(() => {
    if (!signal) return;
    const close = () => {
      if (latest.current.signal === signal) latest.current.onAbort();
    };
    if (signal.aborted) {
      close();
      return;
    }
    signal.addEventListener('abort', close, { once: true });
    return () => signal.removeEventListener('abort', close);
  }, [signal]);
}
