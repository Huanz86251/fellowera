import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { accountApiRequest, isCheckpointOwner } from '../shared/account-api.js';
import { accountApiRead, accountReadRetryMessage } from '../shared/account-retry.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, useFocusRequest } from '../shared/ui.jsx';
import { mcpGuideLabel, mcpGuidePath } from './privacy-policy.js';

const connectionsPath = '/api/latex/ai-connections';
const isTextList = value => Array.isArray(value) && value.every(item => typeof item === 'string');

function connectionPage(data) {
  if (!Array.isArray(data?.grants) || data.next !== null && typeof data.next !== 'string') {
    throw new Error('Invalid AI connections response.');
  }
  for (const grant of data.grants) {
    if (!grant || !['id', 'group', 'name', 'reference', 'accessLabel', 'expiresAt'].every(key => typeof grant[key] === 'string') ||
        typeof grant.allProjects !== 'boolean' || !isTextList(grant.projects) || !isTextList(grant.permissions)) {
      throw new Error('Invalid AI connection approval.');
    }
  }
  return data;
}

async function requestConnections({ locale, after, revocation, checkpointOwner, signal, onRetry }) {
  const headers = { 'X-Strata-Checkpoint-Owner': checkpointOwner };
  if (revocation) {
    const response = await accountApiRequest(fetch, connectionsPath, {
      credentials: 'include', method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(revocation), signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    });
    if (response.status === 204) return;
    if (response.status === 409 && revocation.unusedGrantIds) {
      const data = await response.json().catch(() => null);
      if (data?.error === 'connection-cleanup-changed') {
        throw Object.assign(new Error('Approval list changed.'), { changed: true });
      }
    }
    throw Object.assign(new Error('AI connections request failed.'), { status: response.status });
  }
  const query = new URLSearchParams({ locale });
  if (after) query.set('after', after);
  const { response, result } = await accountApiRead(fetch, connectionsPath + '?' + query, {
    credentials: 'include', headers, signal, onRetry,
  });
  if (response.status !== 200) {
    throw Object.assign(new Error('AI connections request failed.'), { status: response.status });
  }
  return connectionPage(result);
}

function mergeConnectionPage(previous, next) {
  const grants = new Map(previous?.grants.map(grant => [grant.id, grant]));
  for (const grant of next.grants) grants.set(grant.id, grant);
  return { ...next, grants: [...grants.values()] };
}

function ApprovalTime({ value, format }) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? <time dateTime={value}>{format(time)}</time> : '—';
}

function RevokeControl({ labels, confirming, pending, onConfirm, onCancel, onRevoke, batch }) {
  const { t, formatNumber } = useLanguage();
  const scopeDescription = useId();
  const [trigger, focusTrigger] = useFocusRequest({ preventScroll: true });
  const [cancel, focusCancel] = useFocusRequest();
  if (!confirming) return <Button type="button" ref={trigger} disabled={pending}
    onClick={() => { onConfirm(); focusCancel(); }}>
    {batch ? labels.clean + ' (' + formatNumber(batch.length) + ')' : labels.revoke}
  </Button>;
  return <div className="workspace-ai-revoke-confirmation">
    <div id={scopeDescription}>
      <p>{batch ? labels.cleanConfirm : labels.revokeScope}</p>
      {batch && <div className="workspace-ai-references">{batch.map(item =>
        <bdi key={item.id} dir="ltr">{item.reference}</bdi>)}</div>}
    </div>
    <div className="workspace-account-actions">
      <Button type="button" ref={cancel} disabled={pending}
        onClick={() => { onCancel(); focusTrigger(); }}>{t('取消', 'Cancel')}</Button>
      <Button type="button" variant="danger" disabled={pending} aria-describedby={scopeDescription}
        onClick={onRevoke}>{labels.revoke}</Button>
    </div>
  </div>;
}

function ConnectionApproval({ grant, labels, formatTime, initialOpen, ...control }) {
  const compact = isTextList(grant.permissionLabels) && grant.permissionLabels.length === grant.permissions.length;
  return <li className="workspace-ai-approval">
    <details open={initialOpen}>
      <summary>
        <bdi className="workspace-ai-short-id" dir="ltr" title={labels.reference + ' ' + grant.reference}>…{grant.reference.slice(-4)}</bdi>
        <span className="workspace-ai-projects">{grant.allProjects ? labels.allProjects :
          grant.projects.map((title, index) => <span key={index}>{index > 0 && ' · '}<bdi>{title}</bdi></span>)}</span>
        <span className="workspace-ai-last-use">{grant.lastUsedAt
          ? <>{labels.lastUsed} <ApprovalTime value={grant.lastUsedAt} format={formatTime} /></>
          : grant.lastVerifiedAt ? <>{labels.lastVerified} <ApprovalTime value={grant.lastVerifiedAt} format={formatTime} /></>
          : labels.noActivity}</span>
      </summary>
      <dl>
        {grant.permissions.length > 0 && <div className="workspace-ai-approval-scope">
          <dt className="sr-only">{labels.permissions}</dt>
          <dd>{grant.permissions.map((detail, index) => <span key={index} title={compact ? detail : undefined}>
            <Check size={13} aria-hidden="true" />{compact ? grant.permissionLabels[index] : detail}
          </span>)}</dd>
        </div>}
        <div><dt className="sr-only">{labels.projects}</dt><dd>{grant.accessLabel}</dd></div>
        <div><dt>{labels.expires}</dt><dd><ApprovalTime value={grant.expiresAt} format={formatTime} /></dd></div>
        {grant.lastUsedAt && grant.lastVerifiedAt &&
          <div><dt>{labels.lastVerified}</dt><dd><ApprovalTime value={grant.lastVerifiedAt} format={formatTime} /></dd></div>}
        <div><dt>{labels.reference}</dt><dd><bdi dir="ltr">{grant.reference}</bdi></dd></div>
      </dl>
      {grant.renewable && <p className="workspace-ai-renewal">{labels.renewal}</p>}
    </details>
    <RevokeControl labels={labels} {...control} />
  </li>;
}

function ConnectionGroup({ group, grants, labels, formatTime, pending, confirming, select, revoke }) {
  const { formatNumber } = useLanguage();
  // Show the exact set the owner is about to revoke. Never expand a confirmation
  // to later pages or infer that an older server tracked a grant's activity.
  const batch = grants.filter(grant => grant.cleanupEligible === true && !grant.lastUsedAt && !grant.lastVerifiedAt).slice(0, 20);
  const firstUsed = grants.find(grant => grant.lastUsedAt);
  const control = { labels, pending, onCancel: () => select(null), onRevoke: revoke };
  return <section className="workspace-ai-connection-group" aria-label={grants[0].name}>
    <div className="workspace-ai-group-heading">
      <h3><bdi>{grants[0].name}</bdi> <span>{formatNumber(grants.length)}</span></h3>
      {labels.clean && labels.cleanConfirm && batch.length > 1 && <RevokeControl {...control} confirming={confirming?.group === group} batch={batch}
        onConfirm={() => select({ group, unusedGrantIds: batch.map(item => item.id) })} />}
    </div>
    <ul role="list">{grants.map(grant => <ConnectionApproval key={grant.id} grant={grant} {...control}
      formatTime={formatTime} initialOpen={grant === firstUsed} confirming={confirming?.grantId === grant.id}
      onConfirm={() => select({ grantId: grant.id })} />)}</ul>
  </section>;
}

export function AiConnectionsPanel({ checkpointOwner, profileRead, refreshProfile, localeId, settingsHref, backButton, back }) {
  const { t, locale } = useLanguage();
  const request = useRef(null);
  const session = useRef(null);
  const [page, setPage] = useState(null);
  const [pending, setPending] = useState('load');
  const [confirming, setConfirming] = useState(null);
  const [failure, setFailure] = useState(null);
  const [revoked, setRevoked] = useState(false);
  const [result, focusResult] = useFocusRequest({ preventScroll: true });

  const load = useCallback(async ({ after = null, revocation = null, changedMessage } = {}) => {
    if (request.current || revocation && !session.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const onRetry = () => setPending('retry');
    request.current = controller;
    setPending(revocation ? 'revoke' : 'load');
    setFailure(null);
    setRevoked(false);
    try {
      if (!session.current) {
        const { response, result: account } = await accountApiRead(fetch,
          '/api/latex/auth/session?include=checkpoint-owner', { signal, onRetry });
        signal.throwIfAborted();
        if (!response.ok) throw Object.assign(new Error('AI connection session could not be read.'), { status: response.status });
        if (!account?.signedIn || !isCheckpointOwner(account.checkpointOwner)) {
          throw Object.assign(new Error('AI connections require a signed session.'), { status: 401 });
        }
        session.current = account.checkpointOwner;
      }
      const received = await requestConnections({ locale: localeId, after, revocation, checkpointOwner: session.current, signal, onRetry });
      signal.throwIfAborted();
      if (revocation) {
        const removed = new Set(revocation.unusedGrantIds ?? [revocation.grantId]);
        setPage(current => current && { ...current, grants: current.grants.filter(grant => !removed.has(grant.id)) });
        setConfirming(null);
        setRevoked(true);
        focusResult();
      } else {
        setPage(current => after ? mergeConnectionPage(current, received) : received);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const lostSession = [401, 403, 409].includes(error.status);
      if (lostSession) session.current = null;
      if (lostSession || revocation) {
        setPage(null);
        setConfirming(null);
      }
      setFailure({ lostSession, revoke: Boolean(revocation), changed: error.changed && changedMessage,
        after: lostSession ? null : after });
      focusResult();
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(null);
      }
    }
  }, [localeId, focusResult]);

  useLayoutEffect(() => {
    // The account menu owns foreground and account-change reads. Never show grants for a different profile.
    setPage(null);
    setConfirming(null);
    setRevoked(false);
    if (profileRead !== 'ready') {
      setFailure(profileRead === 'failed' ? { profile: true } : null);
      setPending(profileRead === 'loading' ? 'load' : null);
      return;
    }
    session.current = isCheckpointOwner(checkpointOwner) ? checkpointOwner : null;
    void load();
    return () => {
      request.current?.abort();
      request.current = null;
      session.current = null;
    };
  }, [load, checkpointOwner, profileRead]);

  const translated = key => typeof page?.labels?.[key] === 'string' ? page.labels[key] : undefined;
  const labels = {
    projects: translated('projects') ?? t('项目', 'Project'),
    permissions: translated('permissions') ?? t('权限', 'Permissions'),
    allProjects: translated('allProjects') ?? t('所有项目', 'All projects'),
    lastUsed: translated('lastUsed') ?? t('最近使用', 'Last used'),
    lastVerified: translated('lastVerified') ?? t('最近验证时间', 'Last verified'),
    expires: translated('expires') ?? t('到期时间', 'Expires'),
    revoke: translated('revoke') ?? t('撤销访问', 'Revoke access'),
    reference: translated('reference') ?? t('授权编号', 'Approval reference'),
    revokeScope: translated('revokeScope') ?? t('撤销这条审批将移除它授予的所有项目访问权限。', 'Revoking this approval removes all project access it grants.'),
    advanced: translated('advanced') ?? t('高级设置', 'Advanced settings'),
    more: translated('more') ?? t('加载更多', 'Load more'),
    noActivity: translated('noActivity') ?? '—',
    clean: translated('clean'),
    cleanConfirm: translated('cleanConfirm'),
    changed: translated('changed'),
    renewal: translated('renewal'),
    empty: translated('empty') ?? t('暂无已授权的 AI 连接。', 'No approved AI connections yet.'),
  };
  const formatTime = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format;
  const groups = new Map();
  for (const grant of page?.grants ?? []) {
    if (!groups.has(grant.group)) groups.set(grant.group, []);
    groups.get(grant.group).push(grant);
  }
  const status = failure
    ? failure.lostSession ? t('账号会话已变化。请重新登录或重试。', 'The account session changed. Sign in or try again.')
      : failure.changed ? failure.changed
      : failure.revoke ? t('无法确认是否已撤销。请重新读取连接列表。', 'Could not confirm revocation. Reload the connections.')
        : t('账号服务暂时不可用，请重试。', 'The account service is temporarily unavailable. Try again.')
    : revoked ? t('已撤销访问权限。', 'Access revoked.') : null;

  return <div className="workspace-ai-connections" aria-busy={Boolean(pending)}>
    <div className="workspace-account-actions">
      <Button type="button" ref={backButton} onClick={back}>{t('返回设置', 'Back to settings')}</Button>
      <a className="button" href={settingsHref} target="_blank" rel="noopener">{labels.advanced}</a>
    </div>
    <nav className="workspace-mcp-guides" lang="en" dir="ltr" aria-label={mcpGuideLabel(localeId)}>
      <a href={'/' + mcpGuidePath + '#connect'} hrefLang="en" target="_blank" rel="noopener noreferrer">{mcpGuideLabel(localeId)}</a>
      <a href={'/' + mcpGuidePath + '#claude'} hrefLang="en" target="_blank" rel="noopener noreferrer">Claude</a>
      <a href={'/' + mcpGuidePath + '#chatgpt'} hrefLang="en" target="_blank" rel="noopener noreferrer">ChatGPT</a>
    </nav>
    {status && <p ref={result} tabIndex={-1} role={failure ? 'alert' : 'status'}>{status}</p>}
    {pending && <Loader>{pending === 'revoke' ? t('正在撤销…', 'Revoking…')
      : pending === 'retry' ? accountReadRetryMessage(localeId) : t('正在加载…', 'Loading…')}</Loader>}
    {failure && !confirming && <Button type="button" onClick={() => {
      if (failure.profile || failure.lostSession) void refreshProfile();
      else void load({ after: failure.after });
    }}>{t('重试', 'Retry')}</Button>}
    {page && !groups.size && !page.next && <p>{labels.empty}</p>}
    {[...groups].map(([group, grants]) => <ConnectionGroup key={group} group={group} grants={grants} labels={labels}
      formatTime={formatTime} pending={Boolean(pending)} confirming={confirming} select={setConfirming}
      revoke={() => void load({ revocation: confirming, changedMessage: labels.changed })} />)}
    {page?.next && !failure && !confirming && <Button type="button" aria-disabled={Boolean(pending)}
      onClick={() => { if (!pending) void load({ after: page.next }); }}>{labels.more}</Button>}
  </div>;
}
