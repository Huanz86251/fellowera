import { useEffect, useState } from 'react';

export function usePdfValue(key, load, retainKey) {
  const [state, setState] = useState(null);
  useEffect(() => {
    if (key == null) return;
    let current = true;
    let request;
    try { request = load(); }
    catch (error) { request = Promise.reject(error); }
    Promise.resolve(request).then((value) => { if (current) setState({ key, retainKey, value }); },
      (error) => { if (current && error.name !== 'AbortError') setState({ key, retainKey, error: error.message }); });
    return () => { current = false; request?.abort?.(); };
  }, [key, retainKey]);
  if (key == null) return {};
  if (state?.key === key) return state;
  const value = retainKey != null && state?.retainKey === retainKey ? state.value : undefined;
  return { pending: true, value };
}

export function usePdfRequest(key, signal, load, retainKey) {
  return usePdfValue(key, () => {
    const controller = new AbortController();
    const lifetime = AbortSignal.any([signal, controller.signal]);
    return Object.assign(Promise.resolve().then(() => load(lifetime)), { abort: () => controller.abort() });
  }, retainKey);
}
