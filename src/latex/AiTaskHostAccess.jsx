import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { copyText } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, useFocusRequest } from '../shared/ui.jsx';
import { ManualHostPrompt } from './ManualHostPrompt.jsx';
import { AiHostGrantLabel, PausedTaskAccess } from './AiHostGrantLabel.jsx';
import { postAccountAiTaskHostAccess } from './accountAiTasks.js';
import { reviewHostPrompt, taskHasPeopleOnlyComment, taskHostConnection } from './taskHostConnection.js';
import { antigravityTaskTokenHint } from './taskHostSetupCopy.js';
import { watchHostAccessExpiry } from './watchHostAccessExpiry.js';

function matchesHostAccess(grant, task) {
  return Boolean(grant && task && grant.expiresAt === task.hostAccessExpiresAt && grant.grantId === task.hostAccessGrantId);
}

export function AiTaskHostAccess({ task, threads, projectId, owner, disabled, refresh }) {
  const paused = taskHasPeopleOnlyComment(task, threads);
  const { t, locale } = useLanguage();
  const [issued, setIssued] = useState(null);
  const [expiredGrant, setExpiredGrant] = useState(null);
  const [status, setStatus] = useState(null);
  const [guideOpened, setGuideOpened] = useState(false);
  const [connection, setConnection] = useState(null);
  const [host, setHost] = useState('codex');
  const [setupStatus, setSetupStatus] = useState(null);
  const [copyingKind, setCopyingKind] = useState(null);
  const promptButton = useRef(null);
  const secret = useRef(null);
  const writing = useRef(null);
  const copying = useRef(null);
  const disclosure = useRef(null);
  const controls = useRef(null);
  const lastControl = useRef(null);
  const [issueButton, focusIssue] = useFocusRequest({ preventScroll: true });
  const [connectionSummary, focusConnection] = useFocusRequest({ preventScroll: true });
  const { hostAccessExpiresAt, hostAccessGrantId } = task;
  const expired = Boolean(expiredGrant && (!hostAccessExpiresAt || matchesHostAccess(expiredGrant, task)));
  const credential = !paused && !expired && matchesHostAccess(issued, task) ? issued : null;
  const mayRevoke = Boolean(hostAccessExpiresAt && !expired);
  const setup = connection && connection.projectId === projectId && connection.taskId === task.id ? connection.setup : undefined;
  const profile = setup?.profiles?.[host];

  function forget() {
    secret.current = null;
    setIssued(null);
  }

  useLayoutEffect(() => () => {
    secret.current = null;
    writing.current?.controller.abort();
    copying.current?.abort();
    copying.current = null;
  }, []);

  useLayoutEffect(() => {
    if (secret.current && !matchesHostAccess(secret.current, task)) forget();
  }, [hostAccessExpiresAt, hostAccessGrantId]);

  useEffect(() => {
    if (!hostAccessExpiresAt || expired) return;
    return watchHostAccessExpiry(hostAccessExpiresAt, () => {
      const focused = document.activeElement;
      if (controls.current?.contains(focused) && focused.hasAttribute('data-task-host-expiring')) {
        if (!issueButton.current || issueButton.current.disabled) focusConnection();
        else focusIssue();
      }
      if (secret.current?.expiresAt === hostAccessExpiresAt && secret.current.grantId === hostAccessGrantId) forget();
      setExpiredGrant({ expiresAt: hostAccessExpiresAt, grantId: hostAccessGrantId });
    });
  }, [hostAccessExpiresAt, hostAccessGrantId, expired, issueButton, focusIssue, focusConnection]);

  // A withdrawal blocks the existing grant without revoking it. Never restore
  // a one-time token or an in-flight issue response when the audience changes back.
  useLayoutEffect(() => {
    if (!paused) return;
    if (disclosure.current?.open && lastControl.current && !lastControl.current.isConnected &&
        document.activeElement === document.body) connectionSummary.current?.focus();
    lastControl.current = null;
    if (writing.current?.type === 'issue') {
      writing.current.controller.abort();
      writing.current = null;
      refresh(task.id);
    }
    copying.current?.abort();
    copying.current = null;
    setCopyingKind(null);
    forget();
    if (!writing.current) setStatus(null);
    setSetupStatus(null);
  }, [paused]);

  useEffect(() => {
    if (!guideOpened || paused) return;
    let active = true;
    const publish = (value) => {
      if (active) setConnection({ projectId, taskId: task.id, setup: value });
    };
    taskHostConnection(projectId, task.id).then(publish, () => publish(null));
    return () => { active = false; };
  }, [guideOpened, paused, projectId, task.id]);

  function toggleConnection(event) {
    if (event.currentTarget.open) {
      if (guideOpened) refresh(task.id);
      else setGuideOpened(true);
      return;
    }
    writing.current?.controller.abort();
    writing.current = null;
    copying.current?.abort();
    copying.current = null;
    setCopyingKind(null);
    forget();
    setStatus(null);
    setSetupStatus(null);
  }

  async function update(type) {
    if ((paused && type !== 'revoke') || disabled || !disclosure.current?.open || writing.current || copying.current) return;
    if (type === 'revoke' && (!mayRevoke || Date.parse(hostAccessExpiresAt) <= Date.now())) return;
    forget();
    const controller = new AbortController();
    const { signal } = controller;
    writing.current = { controller, type };
    setStatus('saving');
    let checking = false;
    try {
      const grant = await postAccountAiTaskHostAccess(projectId, task.id, type, { checkpointOwner: owner, signal });
      if (signal.aborted || !disclosure.current?.open) return;
      if (grant) {
        const { endpoint, expiresAt, grantId } = grant;
        checking = true;
        const confirmedGrant = await refresh(task.id, { confirmHostAccess: true });
        if (signal.aborted || !disclosure.current?.open) return;
        if (!matchesHostAccess(grant, confirmedGrant) || Date.parse(expiresAt) <= Date.now()) {
          setStatus('unconfirmed');
          return;
        }
        secret.current = grant;
        setIssued({ endpoint, expiresAt, grantId });
      }
      setStatus(grant ? null : 'revoked');
    } catch {
      if (!signal.aborted && disclosure.current?.open) setStatus('unconfirmed');
    } finally {
      if (writing.current?.controller === controller) writing.current = null;
      if (!signal.aborted && !checking) refresh(task.id);
    }
  }

  async function copy(kind) {
    const setupCopy = kind === 'setup' || kind === 'prompt';
    const text = kind === 'setup' ? profile?.config
      : kind === 'prompt' && setup?.serverName ? reviewHostPrompt(locale, setup.serverName, task.id) : null;
    const grant = setupCopy ? null : credential && secret.current;
    if (paused || !disclosure.current?.open || copying.current || writing.current ||
        (setupCopy ? !text : disabled || !grant || Date.parse(grant.expiresAt) <= Date.now())) return;
    const controller = new AbortController();
    const active = () => !controller.signal.aborted && disclosure.current?.open;
    copying.current = controller;
    setCopyingKind(kind);
    setSetupStatus(null);
    try {
      if (setupCopy) {
        setStatus((value) => ['copied', 'token-copied', 'copy-failed'].includes(value) ? null : value);
        await copyText(text, { allowFallback: active });
        if (active()) setSetupStatus(kind === 'prompt' ? 'prompt-copied' : 'copied');
        return;
      }
      setStatus(null);
      // The bearer never enters the document through the legacy selection fallback.
      const { endpoint, token, expiresAt } = grant;
      await copyText(kind === 'token' ? token : JSON.stringify({ endpoint, token, expiresAt }), { allowFallback: () => false });
      if (!active() || secret.current !== grant) return;
      forget();
      setStatus(kind === 'token' ? 'token-copied' : 'copied');
      if (kind === 'token') focusConnection();
      else focusIssue();
    } catch {
      if (!active()) return;
      if (setupCopy) setSetupStatus(kind === 'prompt' ? { manualPrompt: text } : 'copy-failed');
      else if (secret.current === grant) setStatus('copy-failed');
    } finally {
      if (copying.current === controller) {
        copying.current = null;
        setCopyingKind(null);
      }
    }
  }

  const busy = status === 'saving' || Boolean(copyingKind);
  const message = expired && !busy ? t('此 AI 助手授权已到期。', 'AI assistant access has expired.') :
    status === 'copied' ? t('已复制 AI 助手授权。', 'AI assistant access copied.') :
      status === 'token-copied' ? t('已复制任务令牌。', 'Task token copied.') :
        status === 'revoked' ? t('已撤销 AI 助手授权。', 'AI assistant access revoked.') : '';
  const promptLabel = t('复制任务提示', 'Copy task prompt');
  const clipboardProblem = t('无法写入剪贴板。请重试复制。', 'Clipboard access is unavailable. Try copying again.');
  return <details className="latex-cloud-host-access" ref={disclosure} onToggle={toggleConnection}>
    <summary className={paused ? 'button' : 'button primary'} ref={connectionSummary}>
      {paused ? <>{t('AI 访问权限', 'AI access')} · {t('仅人类', 'People only')}</> : t('连接 AI 助手', 'Connect an AI assistant')}
      <ChevronDown size={15} aria-hidden="true" />
    </summary>
    <div className="latex-cloud-host-controls" ref={controls}
      onFocus={event => { lastControl.current = event.target; }}
      onBlur={event => { if (event.relatedTarget) lastControl.current = null; }}>
      {paused && <PausedTaskAccess hasGrant={mayRevoke} />}
      <div className="latex-inline-actions">
        {!paused && <Button ref={issueButton} disabled={disabled || busy} onClick={() => void update('issue')}>
          {mayRevoke ? t('替换 AI 助手授权', 'Replace AI assistant access') : t('授权 AI 助手访问', 'Grant AI assistant access')}
        </Button>}
        {mayRevoke && <Button data-task-host-expiring disabled={disabled || busy} onClick={() => void update('revoke')}>{t('撤销 AI 助手授权', 'Revoke AI assistant access')}</Button>}
      </div>
      {!paused && mayRevoke && <div className="latex-cloud-host-credential">
        {hostAccessGrantId && <AiHostGrantLabel kind="task" grantId={hostAccessGrantId} />}
        {credential && <code dir="ltr">{credential.endpoint}</code>}
        <time dateTime={hostAccessExpiresAt}>{t('此授权到期于 {date}', 'Access expires on {date}', {
          date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(hostAccessExpiresAt)),
        })}</time>
        {credential && <Button data-task-host-expiring disabled={disabled || busy} onClick={() => void copy('grant')}>{t('复制 AI 助手授权', 'Copy AI assistant access')}</Button>}
      </div>}
      {!paused && <div className="latex-cloud-host-setup">
        <p>{t('任务令牌仅授权远程访问当前已保存的云端任务。请通过 AI 助手登录模型。',
          'The task token grants remote access to this saved cloud task. Sign in to the model through your AI assistant.')}</p>
        {guideOpened && setup === undefined && <p role="status">{t('正在准备连接配置…', 'Preparing connection setup…')}</p>}
        {setup === null && <p role="alert">{t('未能准备连接配置。', 'Could not prepare connection setup.')}</p>}
        {profile && <>
          <label className="field">{t('AI 助手', 'AI assistant')}
            <select value={host} disabled={Boolean(copyingKind)} onChange={(event) => { setHost(event.target.value); setSetupStatus(null); }}>
              {Object.entries(setup.profiles).map(([id, entry]) => <option key={id} value={id}>{entry.label}</option>)}
            </select>
          </label>
          <p>{host === 'codex' ? t('将此服务器段添加到 {path}。', 'Add this server section to {path}.', { path: profile.path })
            : host === 'claude' ? t('将服务器条目合并到项目根目录 {path} 的 mcpServers 对象中。首次启动 Claude Code 时，请批准此服务器。',
              'Merge the server entry into mcpServers in {path} at the project root. Approve this server the first time you start Claude Code.',
              { path: profile.path })
              : t('将服务器条目合并到用户设置 {path} 的 mcpServers 对象中。',
                'Merge the server entry into mcpServers in your user settings at {path}.', { path: profile.path })}</p>
          <pre className="latex-cloud-host-config" dir="ltr"><code>{profile.config}</code></pre>
          <p>{profile.tokenPlaceholder ? antigravityTaskTokenHint(locale, profile.tokenPlaceholder) :
            t('启动客户端前，在同一个终端中把 {variable} 设为任务令牌。用完后清除该变量。',
              'Set {variable} to the task token in the same shell before starting this client. Clear the variable after use.', { variable: setup.environmentVariable })}</p>
          <p>{t('启动已配置的客户端后，将任务提示粘贴到客户端的对话中。',
            'After starting the configured client, paste the task prompt into its chat.')}</p>
        </>}
        {(profile || credential) && <div className="latex-inline-actions">
          {profile && <Button disabled={busy} onClick={() => void copy('setup')}>{t('复制连接配置', 'Copy connection setup')}</Button>}
          {profile && <Button ref={promptButton} disabled={busy && copyingKind !== 'prompt'} aria-disabled={copyingKind === 'prompt' || undefined}
            onClick={() => void copy('prompt')}>{promptLabel}</Button>}
          {credential && <Button data-task-host-expiring disabled={disabled || busy} onClick={() => void copy('token')}>{t('复制任务令牌', 'Copy task token')}</Button>}
        </div>}
        {setupStatus === 'copied' && <p role="status">{t('已复制连接配置。', 'Connection setup copied.')}</p>}
        {setupStatus === 'prompt-copied' && <p role="status">{t('已复制任务提示。', 'Task prompt copied.')}</p>}
        {setupStatus?.manualPrompt && profile && <ManualHostPrompt text={setupStatus.manualPrompt} label={promptLabel} launcher={promptButton} />}
        {setupStatus === 'copy-failed' && <p role="alert">{clipboardProblem}</p>}
      </div>}
      {message && <p role="status">{message}</p>}
      {status === 'unconfirmed' && <p role="alert">{t('未能确认 AI 助手授权。请核对任务状态。', 'Could not confirm AI assistant access. Check the task status.')}</p>}
      {status === 'copy-failed' && !expired && <p role="alert">{clipboardProblem}</p>}
    </div>
  </details>;
}
