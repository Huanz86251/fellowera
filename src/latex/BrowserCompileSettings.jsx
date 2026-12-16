import { useEffect, useEffectEvent, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { readBrowserCompileDevice, runNextBrowserCompileRequest, setBrowserCompileDevice } from './browserCompileRequests.js';

const noopSubscribe = () => () => {};
const noValue = () => null;
const pollInterval = 5_000;

export function useBrowserCompileSettings(room, compileLocalTrial, isIdle) {
  const { connection } = room ?? {};
  const checkpoint = connection?.checkpoint;
  const status = useSyncExternalStore(connection?.subscribe ?? noopSubscribe, connection?.getStatus ?? noValue);
  const capability = useSyncExternalStore(checkpoint?.subscribe ?? noopSubscribe, checkpoint?.getCapability ?? noValue);
  const { browserCompileRequests, checkpointOwner, roomEpoch } = capability ?? {};
  const scope = useMemo(() => browserCompileRequests === true && status === 'synced' &&
    checkpointOwner && roomEpoch ? { room, checkpointOwner, roomEpoch } : null,
  [browserCompileRequests, status, checkpointOwner, roomEpoch, room]);
  const [attempt, setAttempt] = useState(0);
  const [preference, setPreference] = useState(null);
  const [running, setRunning] = useState(null);
  const pendingWrite = useRef(null);
  const activePoll = useRef(null);

  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    const { signal } = controller;
    setPreference({ scope, state: 'reading' });
    void readBrowserCompileDevice(scope.room, { signal }).then(enabled => {
      if (!signal.aborted) setPreference({ scope, state: 'ready', enabled });
    }).catch(() => {
      if (!signal.aborted) setPreference({ scope, state: 'read-failed' });
    });
    return () => {
      controller.abort();
      pendingWrite.current?.abort();
      pendingWrite.current = null;
    };
  }, [scope, attempt]);

  const current = preference?.scope === scope ? preference : null;
  async function change(enabled) {
    if (!current || typeof current.enabled !== 'boolean' || pendingWrite.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    pendingWrite.current = controller;
    if (!enabled) activePoll.current?.abort();
    setPreference({ ...current, state: 'saving' });
    try {
      const saved = await setBrowserCompileDevice(scope.room, enabled, { signal });
      if (!signal.aborted) setPreference({ scope, state: 'ready', enabled: saved });
    } catch {
      if (!signal.aborted) setPreference({ ...current, state: 'write-failed' });
    } finally {
      if (pendingWrite.current === controller) pendingWrite.current = null;
    }
  }

  const run = useEffectEvent((scope, signal) => runNextBrowserCompileRequest({
    room: scope.room, isIdle, compileLocalTrial, signal,
    onStart: revision => setRunning({ scope, signal, revision }),
  }));
  const optedIn = current?.state === 'ready' && current.enabled;
  useEffect(() => {
    if (!scope || !optedIn) return;
    const controller = new AbortController();
    const { signal } = controller;
    activePoll.current = controller;
    let timer;
    let active = false;
    async function poll() {
      if (signal.aborted || document.hidden || active) return;
      active = true;
      try { await run(scope, signal); }
      catch (error) {
        if (!signal.aborted && error.code === 'not-found') {
          const enabled = await readBrowserCompileDevice(scope.room, { signal }).catch(() => null);
          if (!signal.aborted && enabled === false) setPreference({ scope, state: 'ready', enabled: false });
        }
      } finally {
        setRunning(previous => previous?.signal === signal ? null : previous);
        active = false;
        if (!signal.aborted && !document.hidden) timer = setTimeout(poll, pollInterval);
      }
    }
    function visible() {
      clearTimeout(timer);
      if (!document.hidden) void poll();
    }
    document.addEventListener('visibilitychange', visible);
    visible();
    return () => {
      document.removeEventListener('visibilitychange', visible);
      clearTimeout(timer);
      controller.abort();
      if (activePoll.current === controller) activePoll.current = null;
    };
  }, [scope, optedIn]);

  return scope && { preference: current, change, readAgain: () => setAttempt(previous => previous + 1),
    runningRevision: optedIn && running?.scope === scope ? running.revision : null };
}

export function BrowserCompileSettings({ controls }) {
  const id = useId();
  const { t, formatNumber } = useLanguage();
  if (!controls) return null;
  const { preference, runningRevision } = controls;
  return <>
    <label className="latex-checkbox">
      <input type="checkbox" aria-describedby={id} checked={preference?.enabled === true}
        disabled={typeof preference?.enabled !== 'boolean'} aria-disabled={preference?.state === 'saving' || undefined}
        onChange={event => { void controls.change(event.target.checked); }} />
      {t('允许此浏览器处理 AI 编译请求', 'Allow AI compile requests on this browser')}
    </label>
    <p id={id} className="latex-help">{t(
      '工作台打开时，此浏览器可在本机编译获准的已保存版本，并发送页数或相关错误。',
      'While the workbench is open, this browser can compile approved saved versions locally and send the page count or relevant errors.',
    )}</p>
    {runningRevision && <p role="status">{t('正在为 AI 编译已保存的第 {revision} 版。', 'Compiling saved version {revision} for AI.',
      { revision: formatNumber(runningRevision) })}</p>}
    {preference?.state === 'read-failed' && <>
      <p role="alert">{t('无法核对此浏览器的编译设置。', 'Could not check this browser’s compile setting.')}</p>
      <Button type="button" onClick={controls.readAgain}>{t('重试', 'Retry')}</Button>
    </>}
    {preference?.state === 'write-failed' && <p role="alert">
      {t('无法确认编译设置的更改。请重试。', 'Could not confirm the compile setting change. Try again.')}
    </p>}
  </>;
}
