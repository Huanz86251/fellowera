import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { readAutomaticCompilationSettings, reportAutomaticCompilation, setAutomaticCompilationSettings } from './accountAutomaticCompilation.js';

export function useAutomaticCompilation(room, doc, compilation) {
  const [failed, setFailed] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!room || !compilation?.proof.capability.automaticCompilation) return;
    const controller = new AbortController();
    void reportAutomaticCompilation(room, doc, compilation, { signal: controller.signal }).catch(error => {
      if (!controller.signal.aborted && error.name !== 'AbortError') setFailed(compilation.proof);
    });
    return () => controller.abort();
  }, [room, doc, compilation, attempt]);
  return failed && compilation?.proof === failed ? () => {
    setFailed(null);
    setAttempt(value => value + 1);
  } : null;
}

export function AutomaticCompileSettings({ room }) {
  if (room?.project.role !== 'owner' || room.project.sharedAccess) return null;
  return <OwnerAutomaticCompileSettings key={room.project.id} room={room} />;
}

function OwnerAutomaticCompileSettings({ room }) {
  const { t } = useLanguage();
  const helpId = useId();
  const { connection, project } = room;
  const { checkpoint } = connection;
  const capability = useSyncExternalStore(checkpoint.subscribe, checkpoint.getCapability);
  const status = useSyncExternalStore(connection.subscribe, connection.getStatus);
  const scope = status === 'synced' && capability?.automaticCompilation && !checkpoint.hasSessionChanged() ? capability : null;
  const [view, setView] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const active = useRef(null);

  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    active.current = controller;
    readAutomaticCompilationSettings(project.id, scope.checkpointOwner, { signal: controller.signal }).then(settings => {
      if (!controller.signal.aborted) setView({ scope, settings, state: 'ready' });
    }).catch(() => {
      if (!controller.signal.aborted) setView({ scope, state: 'failed' });
    });
    return () => {
      controller.abort();
      if (active.current === controller) active.current = null;
    };
  }, [scope, project.id, attempt]);

  const current = view?.scope === scope ? view : null;
  if (!scope) return null;

  async function change(enabled) {
    const controller = active.current;
    if (!controller || controller.signal.aborted || current?.state !== 'ready') return;
    setView({ ...current, state: 'saving' });
    try {
      const settings = await setAutomaticCompilationSettings(project.id, scope, enabled, current.settings.generation,
        { signal: controller.signal });
      if (!controller.signal.aborted) setView({ scope, settings, state: 'ready' });
    } catch {
      if (!controller.signal.aborted) setView({ scope, state: 'failed' });
    }
  }

  return <>
    <label className="latex-checkbox">
      <input type="checkbox" aria-describedby={helpId} checked={current?.settings?.enabled === true}
        disabled={current?.state !== 'ready'} onChange={event => { void change(event.target.checked); }} />
      {t('自动与 AI 共享保存版本的编译摘要', 'Automatically share saved compile summaries with AI')}
    </label>
    <p id={helpId} className="latex-help">{t('项目成员编译已保存的版本时，获准的 AI 连接可读取结果、编译器、用时、页数和最多五条诊断。',
      'When a member compiles a saved version, approved AI connections can read the outcome, engine, duration, page count and up to five diagnostics.')} {' '}
      {t('包括打开项目和编辑后的自动编译。', 'This includes automatic compilation when opening a project or after editing.')}</p>
    {current?.settings?.available === false && <p className="latex-help">{t('此项目的文件访问设置限制自动编译摘要。',
      'This project’s file access settings restrict automatic compile summaries.')}</p>}
    {current?.state === 'failed' && <>
      <p role="alert">{t('无法确认此项目的编译摘要设置。', 'Could not confirm this project’s compile summary setting.')}</p>
      <Button type="button" onClick={() => { setView(null); setAttempt(previous => previous + 1); }}>{t('重试', 'Retry')}</Button>
    </>}
  </>;
}
