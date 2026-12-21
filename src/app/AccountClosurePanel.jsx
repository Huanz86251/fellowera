import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Cloud, RefreshCw } from 'lucide-react';
import { accountApiRequest } from '../shared/account-api.js';
import { accountApiRead } from '../shared/account-retry.js';
import { projectAccessCopy } from './projectAccessCopy.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader } from '../shared/ui.jsx';
import { accountProjectsHref, announceWorkspaceAccount, workspaceAccountRequest, workspaceAuthentication } from './workspaceAccount.js';

const member = value => ['viewer', 'commenter', 'editor'].includes(value?.role);

// A partial or outdated inventory must never look like an empty account.
function inventory(result) {
  if (result?.version !== 1 || !Array.isArray(result.ownedProjects) || !Array.isArray(result.joinedProjects) ||
    !Array.isArray(result.pendingTransfers) || !Array.isArray(result.blockers)) return null;
  const { ownedProjects, joinedProjects, pendingTransfers, blockers } = result;
  if (ownedProjects.length ? blockers.length !== 1 || blockers[0] !== 'owned-projects' : blockers.length) return null;
  const roles = new Map();
  for (const [list, owned] of [[ownedProjects, true], [joinedProjects, false]]) {
    for (const item of list) {
      if (typeof item?.id !== 'string' || !item.id || roles.has(item.id) || typeof item.title !== 'string' ||
          !Number.isSafeInteger(item.revision) || item.revision < 0) return null;
      if (owned ? !Array.isArray(item.collaborators) || !item.collaborators.every(person => member(person) &&
        (person.displayName === undefined || typeof person.displayName === 'string')) : !member(item)) return null;
      if (owned || item.role === 'editor' ? typeof item.hasWorkingDraft !== 'boolean' : item.hasWorkingDraft !== null) return null;
      roles.set(item.id, owned ? 'owner' : item.role);
    }
  }
  const transfers = new Map();
  for (const transfer of pendingTransfers) {
    const role = roles.get(transfer?.projectId);
    if (!role || transfers.has(transfer.projectId) || !Number.isSafeInteger(transfer.expiresAt) ||
        !Number.isFinite(new Date(transfer.expiresAt).valueOf()) ||
        !(role === 'owner' && transfer.direction === 'outgoing' || role === 'editor' && transfer.direction === 'incoming')) return null;
    transfers.set(transfer.projectId, transfer);
  }
  return { ownedProjects, joinedProjects, transfers, canRequest: result.canRequestClosure === true };
}

function ProjectGroup({ projects, owned, transfers, manage }) {
  const { t, locale, formatNumber } = useLanguage();
  if (!projects.length) return null;
  const roles = { viewer: t('查看者', 'Viewer'), commenter: t('评论者', 'Commenter'), editor: t('编辑者', 'Editor') };
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  return <section>
    <h3>{owned ? t('你拥有的项目', 'Projects you own') : t('他人与你共享的项目', 'Shared with you')}
      <span>{formatNumber(projects.length)}</span></h3>
    <p className="muted">{owned
      ? t('请先转让或删除每个项目。对方接受转让前，项目仍归你所有。', 'Transfer ownership or delete each project first. Pending transfers still count until accepted.')
      : t('退出共享项目不会删除其他人的项目。', 'Leaving a shared project does not delete it for anyone else.')}</p>
    <ul>{projects.map(project => {
      const transfer = transfers.get(project.id);
      const title = project.title || project.id;
      return <li key={project.id}>
        <div className="workspace-impact-description">
          <strong><bdi>{title}</bdi></strong>
          <div className="workspace-impact-meta">
            {!owned && <span>{roles[project.role]}</span>}
            {project.revision > 0 && <span>{t('保存版本', 'Saved version')} {formatNumber(project.revision)}</span>}
            {project.hasWorkingDraft && <span className="workspace-impact-draft">{t('云端工作稿', 'Cloud working draft')}</span>}
          </div>
          {transfer && <p className="workspace-impact-transfer">
            {owned ? t('已发起转让', 'Transfer sent') : t('有人向你转让项目', 'Transfer offered to you')}
            {' · '}{t('到期时间', 'Expires')} <bdi>{dates.format(transfer.expiresAt)}</bdi>
          </p>}
          {owned && project.collaborators.length > 0 && <details>
            <summary>{t('协作者', 'Collaborators')} · {formatNumber(project.collaborators.length)}</summary>
            {project.collaborators.map((person, index) => <p key={index}>
              <bdi>{person.displayName || t('一位协作者', 'A collaborator')}</bdi> · {roles[person.role]}
            </p>)}
          </details>}
        </div>
        {manage && <Button onClick={() => manage(project.id)} aria-label={t('管理项目', 'Manage project') + ' · ' + title}>
          {t('管理项目', 'Manage project')}<ArrowRight size={15} aria-hidden="true" />
        </Button>}
      </li>;
    })}</ul>
  </section>;
}

function validReceipt(receipt) {
  return typeof receipt?.requestId === 'string' && receipt.requestId.length > 0 &&
    typeof receipt.requestedAt === 'string' && typeof receipt.withdrawUntil === 'string' &&
    [receipt.verifiedEmail, receipt.displayName].every(value => value == null || typeof value === 'string') &&
    Date.parse(receipt.withdrawUntil) > Date.parse(receipt.requestedAt);
}

function Deadline({ receipt }) {
  const { t, locale } = useLanguage();
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'long' });
  return <div className="workspace-closure-deadline">
    <p>{projectAccessCopy(locale).closure}</p>
    <strong>{t('撤回截止时间', 'Withdrawal deadline')}</strong>
    <time dateTime={receipt.withdrawUntil}>{date.format(new Date(receipt.withdrawUntil))}</time>
  </div>;
}

export function AccountClosureReceipt({ receipt }) {
  const { t } = useLanguage();
  return <div className="workspace-closure" role="status">
    <p>{t('你已退出登录。如需撤回申请，请在截止时间前重新登录。', 'You are signed out. To withdraw your request, sign in again before the deadline.')}</p>
    <Deadline receipt={receipt} />
  </div>;
}

function ClosureRequest({ checkpointOwner, recent, onRequested }) {
  const { t, locale } = useLanguage();
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  async function submit() {
    if (!checked || busy || failure || !workspaceAuthentication.begin()) return;
    setBusy(true);
    try {
      const response = await accountApiRequest(fetch, '/api/latex/auth/closure', {
        method: 'POST', signal: AbortSignal.timeout(12_000),
        headers: { 'Content-Type': 'application/json', 'X-Strata-Checkpoint-Owner': checkpointOwner },
        body: JSON.stringify({ operationId: crypto.randomUUID(), confirm: true }),
      });
      const data = await response.json();
      if (response.status === 200 && validReceipt(data)) {
        onRequested(data);
        announceWorkspaceAccount();
      } else setFailure(data?.error || 'unknown');
    } catch { setFailure('unknown'); }
    finally { setBusy(false); workspaceAuthentication.end(); }
  }
  if (!recent) return <p>{t('请重新登录后再申请注销账号。', 'Sign in again before requesting account closure.')}</p>;
  return <div className="workspace-closure" aria-busy={busy}>
    <h3>{t('申请注销账号', 'Request account closure')}</h3>
    <p>{t('所有设备都会退出登录，AI 连接将被撤销。共享项目和其中的内容仍归原所有者。', 'All devices will sign out and AI connections will be revoked. Shared projects and their contents will stay with their owners.')}</p>
    <p>{t('你可以在 7 天内重新登录并撤回申请。AI 工具需要重新连接。', 'You have 7 days to sign in again and withdraw your request. You will need to reconnect your AI tools.')}</p>
    <p>{projectAccessCopy(locale).closure}</p>
    <label><input type="checkbox" checked={checked} disabled={busy || !!failure} onChange={e => setChecked(e.target.checked)} />
      {t('我知道账号会立即停用。', 'I understand that access stops immediately.')}</label>
    <Button className="workspace-closure-submit" disabled={!checked || busy || !!failure} onClick={submit}>
      {busy ? t('正在加载…', 'Loading…') : t('申请注销账号', 'Request account closure')}
    </Button>
    {failure && <p role="alert">{{
      'owned-projects': t('你仍拥有项目。请刷新列表核对。', 'You still own projects. Refresh the list to review them.'),
      'asset-work-in-flight': t('还有文件正在上传。请在上传完成后刷新。', 'An upload is still in progress. Wait for it to finish, then refresh.'),
      'working-draft-busy': t('工作稿自动保存未确认', 'Working draft autosave unconfirmed'),
      'account-reauthenticate': t('请重新登录后再申请注销账号。', 'Sign in again before requesting account closure.'),
    }[failure] ?? t('无法确认是否提交成功。请重新登录查看申请状态。', 'We could not confirm the request. Sign in again to check its status.')}</p>}
  </div>;
}

export function ClosureDecision({ onVerified, back }) {
  const { t } = useLanguage();
  const [receipt, setReceipt] = useState(null);
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]);
    workspaceAccountRequest('/closure', { signal }).then(data => {
      if (!validReceipt(data)) throw new Error();
      if (!request.signal.aborted) setReceipt(data);
    }).catch(() => { if (!request.signal.aborted) setFailure('proof'); });
    return () => request.abort();
  }, []);
  async function decide(withdraw) {
    if (busy || !workspaceAuthentication.begin()) return;
    setBusy(true);
    try {
      const result = await workspaceAccountRequest('/closure/decision', { body: { requestId: receipt.requestId, withdraw } });
      if (withdraw && result?.signedIn === true) {
        announceWorkspaceAccount();
        onVerified();
      } else if (!withdraw && result === null) back();
      else setFailure('unknown');
    } catch (error) { setFailure(error.code || 'unknown'); }
    finally { setBusy(false); workspaceAuthentication.end(); }
  }
  if (failure) return <div className="workspace-closure">
    <p role="alert">{failure === 'account-closure-expired' ? t('撤回期限已过。', 'The withdrawal period has ended.')
      : failure === 'proof' || failure === 'account-closure-proof'
        ? t('请重新登录查看这份申请。', 'Sign in again to check this request.')
        : t('无法确认更改是否成功。请重新登录查看账号状态。', 'We could not confirm the change. Sign in again to check your account.')}</p>
    <Button onClick={back}>{t('返回登录', 'Back to sign-in')}</Button>
  </div>;
  if (!receipt) return <Loader>{t('正在加载…', 'Loading…')}</Loader>;
  return <div className="workspace-closure" aria-busy={busy}>
    <h3>{t('账号正在等待注销', 'Your account is pending closure')}</h3>
    <strong><bdi>{receipt.verifiedEmail || receipt.displayName}</bdi></strong>
    <p>{t('身份已验证。账号仍处于停用状态。', 'Your identity is verified. Access is still paused.')}</p>
    <Deadline receipt={receipt} />
    <p className="muted">{t('AI 连接和其他设备将保持断开。', 'AI connections and other devices will stay disconnected.')}</p>
    <div className="workspace-account-actions">
      <Button variant="primary" disabled={busy} onClick={() => decide(true)}>{t('撤回申请并登录', 'Withdraw request and sign in')}</Button>
      <Button disabled={busy} onClick={() => decide(false)}>{t('保留申请并退出', 'Keep request and sign out')}</Button>
    </div>
  </div>;
}

export function AccountClosurePanel({ checkpointOwner, profileRead, refreshProfile, back, backButton, manage, locale, recent, onRequested }) {
  const { t } = useLanguage();
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setResult(null);
    if (profileRead !== 'ready') return;
    const request = new AbortController();
    const { signal } = request;
    accountApiRead(fetch, '/api/latex/auth/closure-preview', {
      signal, headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner },
    }).then(({ response, result }) => {
      if (signal.aborted) return;
      const list = response.status === 200 && inventory(result);
      setResult(list || { failed: true, changed: [401, 403, 409].includes(response.status) });
    }).catch(() => { if (!signal.aborted) setResult({ failed: true }); });
    return () => request.abort();
  }, [checkpointOwner, profileRead, attempt]);

  const failed = profileRead === 'failed' || result?.failed;
  const loading = profileRead === 'loading' || (!result && !failed);
  function retry() {
    setResult(null);
    if (profileRead === 'failed' || result?.changed || result?.canRequest) void refreshProfile();
    if (profileRead === 'ready') setAttempt(value => value + 1);
  }

  return <div className="workspace-impact">
    <div className="workspace-account-actions">
      <Button ref={backButton} icon={ArrowLeft} onClick={back}>{t('返回设置', 'Back to settings')}</Button>
      {!manage && <a className="button" target="_blank" rel="noopener" href={accountProjectsHref(locale)}>
        <Cloud size={16} aria-hidden="true" />{t('在线项目', 'Online projects')}
      </a>}
      <Button icon={RefreshCw} onClick={retry} disabled={loading}>{failed ? t('重试', 'Retry') : t('刷新', 'Refresh')}</Button>
    </div>
    {!result?.canRequest && <p className="muted">{t('此处只供核对，不会注销账号或更改访问权限。', 'This review does not close your account or change access.')}</p>}
    {loading ? <Loader>{t('正在加载…', 'Loading…')}</Loader>
      : failed ? <p role="alert">{result?.changed
        ? t('账号会话已更改。请登录或重试。', 'The account session changed. Sign in or try again.')
        : t('账号服务暂时不可用，请重试。', 'The account service is temporarily unavailable. Try again.')}</p>
        : !result.ownedProjects.length && !result.joinedProjects.length
          ? <p role="status">{t('没有需要核对的云端项目。', 'No cloud projects to review.')}</p>
          : <>
            <ProjectGroup projects={result.ownedProjects} owned transfers={result.transfers} manage={manage} />
            <ProjectGroup projects={result.joinedProjects} transfers={result.transfers} manage={manage} />
          </>}
    {!loading && !failed && result.canRequest && result.ownedProjects.length === 0 &&
      <ClosureRequest checkpointOwner={checkpointOwner} recent={recent} onRequested={onRequested} />}
  </div>;
}
