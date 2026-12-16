import { useEffect, useMemo, useRef, useState } from 'react';
import { createSpellingSession } from './spellingClient.js';

export function useSourceSpelling(enabled, path, source, profile) {
  const { language, words } = profile;
  const [retry, setRetry] = useState(0);
  const [settled, setSettled] = useState(null);
  const [failure, setFailure] = useState(null);
  const queue = useRef(null);
  const host = useMemo(() => enabled ? { language } : null, [enabled, language, retry]);
  const draft = useMemo(() => host ? { host, path, source, words } : null, [host, path, source, words]);

  useEffect(() => {
    if (!host) return;
    let active = true;
    let pending = null;
    let session;
    let busy = false;
    let failed = false;

    async function check() {
      if (busy || failed) return;
      busy = true;
      try {
        while (active && pending) {
          const request = pending;
          pending = null;
          session ??= createSpellingSession(host.language);
          const { path, source, words } = request;
          const result = await session.scan({ main: path, files: { [path]: source } }, path, words);
          if (active && !pending) {
            const hits = result.groups.flatMap(({ occurrences }) => occurrences).sort((a, b) => a.from - b.from);
            setSettled({ draft: request, session, hits, capped: result.capped });
          }
        }
      } catch (error) {
        if (active) {
          failed = true;
          pending = null;
          session?.close();
          setFailure({ host, error });
        }
      } finally { busy = false; }
    }

    queue.current = (request) => { if (!failed) { pending = request; void check(); } };
    return () => {
      active = false;
      pending = null;
      queue.current = null;
      session?.close();
    };
  }, [host]);

  useEffect(() => {
    if (!draft) return;
    const timer = setTimeout(() => queue.current?.(draft), 420);
    return () => clearTimeout(timer);
  }, [draft]);

  const result = settled?.draft === draft ? settled : null;
  const error = failure?.host === host ? failure.error : null;
  return { result, error, checking: Boolean(draft && !result && !error), retry: () => setRetry((value) => value + 1) };
}
