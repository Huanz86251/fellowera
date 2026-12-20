import { useEffect, useRef, useState } from 'react';
import { localTransferKey, takeLocalTransfer } from './local-file-transfer.js';

// Read once even if React replays the mounting effect. While the handoff is
// pending, don't allow a slow read to overwrite a subsequent manual choice.
export function useLocalFiles(kind, open, failed) {
  const [hash] = useState(() => globalThis.location?.hash);
  const [pending, setPending] = useState(() => !!localTransferKey(hash, kind));
  const read = useRef(null);
  useEffect(() => {
    if (!pending) return;
    let active = true;
    read.current ??= takeLocalTransfer(kind, hash);
    if (location.hash === hash) history.replaceState(history.state, '', location.pathname + location.search);
    read.current.then(files => {
      if (!active) return;
      if (!Array.isArray(files) || !files.length) throw new Error('The local file transfer expired.');
      return open(files);
    }).catch(() => {
      if (active) failed();
    }).finally(() => {
      if (active) {
        read.current = null;
        setPending(false);
      }
    });
    return () => { active = false; };
  }, [hash, kind, pending]);
  return pending;
}
