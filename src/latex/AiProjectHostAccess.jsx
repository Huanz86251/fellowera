import { useEffect, useId, useRef, useState } from 'react';
import { copyText } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, useFocusRequest } from '../shared/ui.jsx';
import { ManualHostPrompt } from './ManualHostPrompt.jsx';
import { OriginalTaskComments } from './OriginalTaskComments.jsx';
import { AiHostGrantLabel, PausedTaskAccess } from './AiHostGrantLabel.jsx';
import { accountProjectHostAccess, maxProjectHostTasks } from './accountAiTasks.js';
import { projectHostConnection, reviewHostPrompt, taskHasPeopleOnlyComment } from './taskHostConnection.js';
import { watchHostAccessExpiry } from './watchHostAccessExpiry.js';

export function AiProjectHostAccess({ projectId, owner, tasks, openRequest, threads, Actor }) {
  const labelId = useId();
  const { t, locale, formatNumber } = useLanguage();
  const [opened, setOpened] = useState(false);
  const [settings, setSettings] = useState(null);
  const [grant, setGrant] = useState(null);
  const [expiredGrant, setExpiredGrant] = useState(null);
  const [selected, setSelected] = useState([]);
  const [host, setHost] = useState('codex');
  const [status, setStatus] = useState('loading');
  const [canCopyToken, setCanCopyToken] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const session = useRef(null);
  const secret = useRef(null);
  const working = useRef(false);
  const disclosure = useRef(null);
  const controls = useRef(null);
  const promptButton = useRef(null);
  const [issueButton, focusIssue] = useFocusRequest({ preventScroll: true });
  const [summary, focusSummary] = useFocusRequest({ preventScroll: true });
  const access = grant === expiredGrant ? null : grant;
  const expired = Boolean(grant && !access);

  useEffect(() => {
    if (openRequest) setOpened(true);
  }, [openRequest]);

  function forgetToken() {
    secret.current = null;
    setCanCopyToken(false);
  }

  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    const { signal } = controller;
    session.current = controller;
    setStatus('loading');
    setCanCopyToken(false);
    void Promise.all([projectHostConnection(projectId), accountProjectHostAccess(projectId, { checkpointOwner: owner, signal })])
      .then(([setup, { access }]) => {
        if (signal.aborted) return;
        setSettings(setup);
        setGrant(access);
        setSelected(access?.taskIds ?? []);
        setStatus('idle');
      }, () => { if (!signal.aborted) setStatus('failed'); });
    return () => {
      controller.abort();
      session.current = null;
      secret.current = null;
      working.current = false;
    };
  }, [opened, owner, projectId, attempt]);

  useEffect(() => {
    if (!opened || !grant || grant === expiredGrant) return;
    return watchHostAccessExpiry(grant.expiresAt, () => {
      const focused = document.activeElement;
      if (controls.current?.contains(focused) && focused.hasAttribute('data-project-host-expiring')) {
        if (issueButton.current?.disabled) focusSummary();
        else focusIssue();
      }
      if (secret.current?.id === grant.grantId && secret.current.expiresAt === grant.expiresAt) forgetToken();
      setExpiredGrant(grant);
    });
  }, [opened, grant, expiredGrant, issueButton, focusIssue, focusSummary]);

  function toggle(id) {
    setSelected((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
    setStatus('idle');
  }

  async function save(type) {
    const controller = session.current;
    if (!controller || working.current || controller.signal.aborted) return;
    const current = access && Date.parse(access.expiresAt) > Date.now() ? access : null;
    if (!current && type !== 'issue') return;
    const { signal } = controller;
    working.current = true;
    setStatus('saving');
    const previous = secret.current;
    forgetToken();
    try {
      const action = { type, grantId: current?.grantId ?? null, scopeVersion: current?.scopeVersion ?? 0,
        ...(type !== 'revoke' && { taskIds: selected }) };
      const result = await accountProjectHostAccess(projectId, { action, checkpointOwner: owner, signal });
      if (signal.aborted) return;
      const { access: confirmed } = await accountProjectHostAccess(projectId, { checkpointOwner: owner, signal });
      if (signal.aborted) return;
      if (confirmed?.grantId !== result.access?.grantId || confirmed?.scopeVersion !== result.access?.scopeVersion ||
          confirmed?.expiresAt !== result.access?.expiresAt || (confirmed && Date.parse(confirmed.expiresAt) <= Date.now())) {
        throw new Error('Unconfirmed grant');
      }
      const candidate = result.token ?? (type === 'update' && previous?.id === confirmed?.grantId ? previous.token : null);
      if (candidate) {
        secret.current = { token: candidate, id: confirmed.grantId, version: confirmed.scopeVersion, expiresAt: confirmed.expiresAt };
        setCanCopyToken(true);
      }
      setGrant(confirmed);
      setSelected(confirmed?.taskIds ?? []);
      setStatus('saved');
    } catch {
      if (!signal.aborted) setStatus('failed');
    } finally { if (session.current === controller) working.current = false; }
  }

  async function copy(kind) {
    const controller = session.current;
    if (!controller || working.current || controller.signal.aborted || !disclosure.current?.open) return;
    const { signal } = controller;
    const active = () => !signal.aborted && disclosure.current?.open;
    working.current = true;
    const prompt = kind === 'prompt' ? reviewHostPrompt(locale, settings.serverName) : null;
    setStatus(kind === 'prompt' ? 'copying-prompt' : 'copying');
    try {
      if (kind === 'token') {
        const original = secret.current;
        let confirmed;
        try {
          ({ access: confirmed } = await accountProjectHostAccess(projectId, { checkpointOwner: owner, signal }));
        } catch (error) {
          if (!active()) return;
          if (error.status === 401 && error.code === 'sign-in-required' ||
              error.status === 403 && error.code === 'ai-project-host-owner-required' ||
              error.status === 404 && error.code === 'not-found' ||
              error.status === 409 && error.code === 'review-session-changed') {
            forgetToken();
            setStatus('failed');
          } else {
            setStatus('token-check-failed');
          }
          return;
        }
        if (!active()) return;
        if (!original || secret.current !== original || confirmed?.grantId !== original.id ||
            confirmed.scopeVersion !== original.version || confirmed.expiresAt !== original.expiresAt ||
            Date.parse(original.expiresAt) <= Date.now()) {
          forgetToken();
          setStatus('failed');
          return;
        }
        await copyText(original.token, { allowFallback: () => false });
        if (!active() || secret.current !== original) return;
        forgetToken();
      } else {
        await copyText(prompt ?? settings.profiles[host].config, { allowFallback: active });
      }
      if (active()) {
        const receipt = kind === 'prompt' ? 'prompt-copied' : 'copied';
        setStatus(kind === 'setup' ? 'setup-copied' : receipt);
      }
    } catch {
      if (active()) {
        const failure = kind === 'prompt' ? { manualPrompt: prompt } : 'copy-failed';
        setStatus(kind === 'setup' ? 'setup-copy-failed' : failure);
      }
    } finally { if (session.current === controller) working.current = false; }
  }

  const availableTasks = new Map(tasks.filter(({ status }) => status !== 'canceled').map((task) => [task.id, task]));
  const rows = [...new Set([...availableTasks.keys(), ...selected])];
  const paused = new Set();
  for (const [id, task] of availableTasks) if (taskHasPeopleOnlyComment(task, threads)) paused.add(id);
  // An existing paused grant can still be removed. Updating unrelated tasks
  // can keep it, but issuing a replacement would try to grant access again.
  const hasPaused = selected.some(id => paused.has(id));
  const addingPaused = hasPaused && selected.some(id => paused.has(id) && !access?.taskIds.includes(id));
  const hasChange = selected.length !== access?.taskIds.length || selected.some((id) => !access?.taskIds.includes(id));
  const busy = ['saving', 'copying', 'copying-prompt'].includes(status);
  const promptLabel = t('复制项目提示', 'Copy project prompt');
  const waiting = opened && status === 'loading';
  const grantProblem = t('未能确认 AI 助手授权。请核对任务状态。', 'Could not confirm AI assistant access. Check the task status.');
  return <details open={opened} ref={disclosure} className="latex-cloud-host-access" onToggle={(event) => {
    if (event.target !== event.currentTarget) return;
    const next = event.currentTarget.open;
    if (!next) {
      session.current?.abort();
      forgetToken();
    }
    setOpened(next);
  }}>
    <summary ref={summary}>{t('项目 AI 连接', 'Project AI connection')}</summary>
    {waiting && <Loader>{t('正在准备连接配置…', 'Preparing connection setup…')}</Loader>}
    {status === 'failed' && <>
      <p role="alert">{grantProblem}</p>
      <Button onClick={() => { setStatus('loading'); setAttempt((count) => count + 1); }}>{t('重试', 'Retry')}</Button>
    </>}
    {opened && settings && !waiting && status !== 'failed' && <div className="latex-cloud-host-controls" ref={controls}>
      <p>{t('项目所有者可选任务并在同一个 AI 助手连接里使用。连接八小时后到期。', 'The project owner chooses which tasks this AI connection can access. Access expires after eight hours.')}</p>
      <fieldset disabled={busy}>
        <legend>{t('选择要共享的 AI 任务', 'Choose AI tasks to share')}</legend>
        <ul className="latex-cloud-task-threads">
          {rows.map((id) => <li key={id}><label id={labelId + id}>
            <input type="checkbox" checked={selected.includes(id)} onChange={() => toggle(id)}
              disabled={!selected.includes(id) && (paused.has(id) || selected.length >= maxProjectHostTasks)} />
            {t('任务 {number}', 'Task {number}', { number: formatNumber(id) })}
            {availableTasks.has(id) && <> · <bdi>{availableTasks.get(id).instructions}</bdi></>}
          </label>
            {paused.has(id) && <PausedTaskAccess hasGrant={access?.taskIds.includes(id)} />}
            {availableTasks.has(id) && <OriginalTaskComments threadIds={availableTasks.get(id).threadIds} threads={threads}
              Actor={Actor} describedBy={labelId + id} />}
          </li>)}
        </ul>
      </fieldset>
      <div className="latex-inline-actions">
        {access && <Button variant="primary" data-project-host-expiring disabled={busy || !hasChange || addingPaused} onClick={() => void save('update')}>
          {t('更新已共享任务', 'Update shared tasks')}</Button>}
        <Button ref={issueButton} variant={access ? undefined : 'primary'} disabled={busy || !selected.length || hasPaused} onClick={() => void save('issue')}>
          {access ? t('替换 AI 助手授权', 'Replace AI assistant access') : t('授权 AI 助手访问', 'Grant AI assistant access')}</Button>
        {access && <Button data-project-host-expiring disabled={busy} onClick={() => void save('revoke')}>{t('撤销 AI 助手授权', 'Revoke AI assistant access')}</Button>}
      </div>
      {access && <div className="latex-cloud-host-credential">
        <AiHostGrantLabel kind="project" grantId={access.grantId} />
        <time dateTime={access.expiresAt}>{t('此授权到期于 {date}', 'Access expires on {date}', {
          date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(access.expiresAt)),
        })}</time>
      </div>}
      {expired && <p role="status">{t('此 AI 助手授权已到期。', 'AI assistant access has expired.')}</p>}
      <label className="field">{t('AI 助手', 'AI assistant')}
        <select value={host} disabled={busy} onChange={(event) => {
          setHost(event.target.value);
          setStatus((current) => current === 'setup-copied' || current === 'setup-copy-failed' ? 'idle' : current);
        }}>
          {Object.entries(settings.profiles).map(([id, profile]) => <option key={id} value={id}>{profile.label}</option>)}
        </select>
      </label>
      <p>{t('在 AI 助手中添加此连接配置并设置 {variable}。用 list_review_tasks 查看已共享任务。', 'Add this connection in your AI assistant and set {variable}. Use list_review_tasks to see shared tasks.',
        { variable: settings.environmentVariable })}</p>
      <p className="muted"><code dir="ltr">{settings.profiles[host].path}</code></p>
      <pre className="latex-cloud-host-config" dir="ltr"><code>{settings.profiles[host].config}</code></pre>
      <p>{t('在已配置的客户端中粘贴项目提示，选定任务后再开始。',
        'In your configured client, paste the project prompt and choose a task before it starts work.')}</p>
      <div className="latex-inline-actions">
        <Button disabled={busy} onClick={() => void copy('setup')}>{t('复制连接配置', 'Copy connection setup')}</Button>
        {access && canCopyToken && <Button data-project-host-expiring disabled={busy} onClick={() => void copy('token')}>{t('复制项目令牌', 'Copy project token')}</Button>}
        <Button ref={promptButton} disabled={busy && status !== 'copying-prompt'} aria-disabled={status === 'copying-prompt' || undefined}
          onClick={() => void copy('prompt')}>{promptLabel}</Button>
      </div>
      {(status === 'copied' || status === 'setup-copied') && <p role="status">{t('已复制。', 'Copied.')}</p>}
      {status === 'prompt-copied' && <p role="status">{t('已复制项目提示。', 'Project prompt copied.')}</p>}
      {status === 'saved' && !expired && <p role="status">{t('已保存。', 'Saved.')}</p>}
      {status?.manualPrompt && <ManualHostPrompt text={status.manualPrompt} label={promptLabel} launcher={promptButton} />}
      {status === 'token-check-failed' && <p role="alert">{grantProblem}</p>}
      {(status === 'copy-failed' || status === 'setup-copy-failed') && <p role="alert">{t('无法写入剪贴板。请重试复制。', 'Clipboard access is unavailable. Try copying again.')}</p>}
    </div>}
  </details>;
}
