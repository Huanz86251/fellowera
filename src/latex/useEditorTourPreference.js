import { useLayoutEffect, useRef, useState } from 'react';
import { restoredOfflineDocument, watchWorkspaceAccountChanges } from '../app/workspaceAccount.js';
import { completeAccountOnboarding, readAccountOnboarding } from './accountOnboarding.js';

const preferenceKey = 'strata.latex.editor-tour.v1';
const anonymous = { scope: 'anonymous', status: 'anonymous' };

function anonymousCompleted() {
  try { return localStorage.getItem(preferenceKey) === 'complete'; }
  catch { return false; }
}

export function useEditorTourPreference(eligible, accountEnabled) {
  const [account, setAccount] = useState(null);
  const [seen, setSeen] = useState(() => new Set());
  const current = useRef(null);
  const pending = useRef(null);

  useLayoutEffect(() => {
    if (!eligible || !accountEnabled) return;
    function refresh(waitForConnection = false) {
      pending.current?.abort();
      current.current = null;
      setAccount(null);
      if (waitForConnection) return;
      const request = new AbortController();
      pending.current = request;
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]);
      void readAccountOnboarding({ signal }).then((result) => {
        if (request.signal.aborted || pending.current !== request) return;
        const preference = result.status === 'signed-in' ? { ...result, scope: result.checkpointOwner }
          : result.status === 'anonymous' ? anonymous : null;
        current.current = preference;
        setAccount(preference);
      }, () => {});
    }
    refresh(navigator.onLine === false && restoredOfflineDocument());
    const refreshConnected = () => refresh();
    const stop = watchWorkspaceAccountChanges(refreshConnected);
    window.addEventListener('online', refreshConnected);
    return () => {
      stop();
      window.removeEventListener('online', refreshConnected);
      pending.current?.abort();
      current.current = null;
    };
  }, [eligible, accountEnabled]);

  if (!eligible) return null;
  const preference = accountEnabled ? account : anonymous;
  const scope = preference?.scope;
  const completed = preference?.status === 'anonymous' ? anonymousCompleted() : preference?.completed;

  function recordShown(expected) {
    const active = accountEnabled ? current.current : anonymous;
    if (!expected || expected !== active?.scope) return false;
    setSeen(previous => previous.has(expected) ? previous : new Set([...previous, expected]));
    return true;
  }

  function complete(expected) {
    const active = accountEnabled ? current.current : anonymous;
    if (!active || active.scope !== expected) return;
    recordShown(expected);
    if (active.status === 'anonymous') {
      try { localStorage.setItem(preferenceKey, 'complete'); }
      catch { /* The current tab still remembers the choice. */ }
    } else if (!active.completed) {
      const signal = AbortSignal.any([pending.current.signal, AbortSignal.timeout(12_000)]);
      void completeAccountOnboarding(active.checkpointOwner, { signal }).then((result) => {
        if (signal.aborted || current.current !== active) return;
        current.current = { ...result, scope: active.scope };
        setAccount(current.current);
      }, () => {});
    }
  }

  return { scope, offer: Boolean(scope && !completed && !seen.has(scope)), recordShown, complete };
}
