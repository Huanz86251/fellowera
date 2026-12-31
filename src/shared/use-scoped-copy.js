import { useLayoutEffect, useRef, useState } from 'react';
import { copyText } from './io.js';

// Structured views can stay mounted in hidden tabs. A pending permission prompt
// must not retry an old selection over a newer copy, including in another pane.
let latestRequest;

export function useScopedCopy(subject, { active = true, signal, format } = {}) {
  const request = useRef(null);
  const [pending, setPending] = useState(false);
  useLayoutEffect(() => {
    setPending(false);
    return () => { request.current = null; };
  }, [subject, active, signal, format]);

  function cancel() {
    request.current = null;
    setPending(false);
  }

  async function copy(value, exactText = false) {
    if (!active || signal?.aborted) return false;
    const id = Symbol();
    latestRequest = id;
    request.current = id;
    const current = () => request.current === id && latestRequest === id && !signal?.aborted;
    setPending(true);
    try {
      await copyText(value, { allowFallback: current, exactText });
      return current();
    } catch (error) {
      if (current()) throw error;
      return false;
    } finally {
      if (request.current === id) cancel();
    }
  }

  return { copy, cancel, pending };
}
