import { Fragment, useEffect, useRef, useState } from 'react';
import { webLocale } from '../app/web-locales.js';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader } from '../shared/ui.jsx';
import { AiReviewAuthorization, AiReviewIdentity } from './AiReviewIdentity.jsx';
import { readAutomaticCompilationActivity } from './accountAutomaticCompilation.js';
import { accountApiUrl } from './accountEndpoint.js';
import { readCompileActivity, readMcpActivity, readMcpReadActivity } from './accountReview.js';
import { activityAuthorship, activityConfirmerName, activityConnection, activityConnections, projectActivityExport } from './reviewActivity.js';

const refreshMs = 15_000;
const loading = { pending: true, rows: null };

function SourceActivityDetails({ entry, t, formatNumber, openReportedLines, verifiedSourceRevision }) {
  const [failed, setFailed] = useState(false);
  if (entry.status === 'blocked') return <p>{t('读取已被阻止', 'Read blocked')}</p>;
  const write = entry.kind === 'write';
  const adopted = entry.kind === 'adopt';
  const locations = write || adopted ? entry.locations : [entry];
  const canOpen = openReportedLines && entry.revision === verifiedSourceRevision;
  const [beforeName, afterName] = adopted ? t('由 {name} 采纳', 'Accepted by {name}').split('{name}') : [];
  return <>
    <p>{adopted ? <>{beforeName}<bdi>{activityConfirmerName(entry, t)}</bdi>{afterName}</>
      : write ? t('修改了已保存的项目', 'Changed saved project') : t('读取了已保存的源文件', 'Read saved source')}</p>
    <p><bdi>{t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(entry.revision) })}</bdi>
      {locations.map(({ path, fromLine, toLine }, index) => {
        const lines = fromLine === undefined ? null : fromLine === toLine
          ? t('第 {line} 行', 'Line {line}', { line: formatNumber(fromLine) })
          : t('第 {from}–{to} 行', 'Lines {from}–{to}', { from: formatNumber(fromLine), to: formatNumber(toLine) });
        const location = <><bdi>{path}</bdi>{lines && <>{' · '}<bdi>{lines}</bdi></>}</>;
        return <Fragment key={index}>{' · '}{canOpen && lines ? <button type="button" className="latex-link-button"
          aria-label={t('打开回执所列行', 'Open reported lines') + ' · ' + path + ' · ' + lines}
          onClick={() => setFailed(!openReportedLines({ path, fromLine, toLine, revision: entry.revision }))}>{location}</button>
          : location}</Fragment>;
      })}
    </p>
    {canOpen && failed && <p role="alert">{t('无法从已核对的草稿打开回执所列的行。',
      'Could not open these reported lines from the verified draft.')}</p>}
  </>;
}

export function CompileActivity({ projectId, checkpointOwner, compileEnabled = true, readEnabled = false, mcpEnabled = false, summaryEnabled = false,
  openReportedLines, verifiedSourceRevision }) {
  const { t, locale, formatNumber } = useLanguage();
  const [state, setState] = useState(loading);
  const [filter, setFilter] = useState('');
  const refresh = useRef(null);

  useEffect(() => {
    if (!compileEnabled && !readEnabled && !mcpEnabled && !summaryEnabled) {
      setState({ rows: [] });
      return;
    }
    let request = null;
    let timer;
    let accessDenied = false;
    let recovering = navigator.onLine === false;
    setState(loading);
    async function read(showProgress = false) {
      if (document.hidden || request) return;
      clearTimeout(timer);
      const controller = new AbortController();
      request = controller;
      if (showProgress) setState(current => ({ ...current, pending: true, error: false }));
      try {
        const options = { checkpointOwner, signal: controller.signal };
        const errors = [];
        function failed(error) {
          if (controller.signal.aborted) return [];
          if (error?.code === 'review-session-changed' || [401, 403, 404].includes(error?.status)) {
            // Do not keep displaying old rows while waiting for a slower feed.
            accessDenied = true;
            recovering = false;
            pause();
            setState({ rows: null, error: true });
          } else errors.push(error);
          return [];
        }
        const feeds = [
          ...(compileEnabled ? [readCompileActivity(projectId, options).then(entries =>
            entries.map(entry => ({ ...entry, kind: 'compile', at: entry.requestedAt })))] : []),
          ...(mcpEnabled ? [readMcpActivity(projectId, options).then(entries =>
            entries.map(entry => ({ ...entry, at: entry.occurredAt })))] : readEnabled ? [readMcpReadActivity(projectId, options).then(entries =>
            entries.map(entry => ({ ...entry, kind: 'read', at: entry.occurredAt })))] : []),
          ...(summaryEnabled ? [readAutomaticCompilationActivity(projectId, options).then(entries =>
            entries.map(({ id, revision, readAt }) => ({ id, revision, kind: 'compile-read', at: readAt })))] : []),
        ];
        const results = await Promise.all(feeds.map(feed => feed.catch(failed)));
        if (controller.signal.aborted) return;
        accessDenied = false;
        recovering = errors.length > 0 && errors.every(error =>
          [408, 500, 502, 503, 504].includes(error?.status) ||
          (error?.status === undefined && (error instanceof TypeError || error?.name === 'TimeoutError')));
        const rows = results.flat();
        rows.sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
        setState({ rows: errors.length && !rows.length ? null : rows, error: errors.length > 0 });
        if (!errors.length || recovering) timer = setTimeout(read, refreshMs);
      } finally {
        if (request === controller) request = null;
      }
    }
    function pause() {
      clearTimeout(timer);
      request?.abort();
      request = null;
    }
    function visibilityChanged() {
      if (document.hidden) {
        pause();
        if (!accessDenied) setState(loading);
      } else if (!accessDenied) void read(true);
    }
    function online() {
      if (recovering) void read(true);
    }
    refresh.current = () => void read(true);
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('online', online);
    void read();
    return () => {
      pause();
      refresh.current = null;
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener('online', online);
    };
  }, [projectId, checkpointOwner, compileEnabled, readEnabled, mcpEnabled, summaryEnabled]);

  const rows = state.rows ?? [];
  const filtered = mcpEnabled && filter ? rows.filter(entry => activityConnection(entry) === filter) : rows;
  const connections = mcpEnabled ? activityConnections(rows, t) : [];
  const mcpConnections = connections.filter(option => !option.legacy);
  const compileConnections = connections.filter(option => option.legacy);
  const noMatches = t('没有匹配的 AI 活动。', 'No matching AI activity.');
  function downloadActivity() {
    const body = JSON.stringify(projectActivityExport(filtered, t), null, 2) + '\n';
    downloadBlob(new Blob([body], { type: 'application/json;charset=utf-8' }), 'ai-activity.json');
  }
  const status = {
    queued: t('等待允许代编译的浏览器', 'Waiting for an opted-in browser'),
    running: t('浏览器已领取', 'Picked up by a browser'),
    compiled: t('编译完成', 'Compilation finished'),
    failed: t('编译失败', 'Compilation failed'),
    'access-ended': t('访问权限已结束', 'Access ended'),
    superseded: t('已有更新的保存版本', 'Superseded by a newer save'),
    expired: t('请求已过期', 'Request expired'),
  };
  const dayTime = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const localeId = webLocale(locale).id;
  return <section aria-label={t('AI 活动', 'AI activity')}>
    <div className="latex-cloud-review-toolbar">
      <Button disabled={state.pending} onClick={() => refresh.current?.()}>{t('刷新 AI 活动', 'Refresh AI activity')}</Button>
      {mcpEnabled && <>
        <Button disabled={state.pending || !filtered.length} onClick={downloadActivity}>{t('下载 AI 活动', 'Download AI activity')}</Button>
        <select className="latex-activity-filter" aria-label={t('筛选 AI 活动', 'Filter AI activity')}
          value={filter} onChange={event => setFilter(event.target.value)} disabled={!state.rows}>
          <option value="">{t('全部活动', 'All activity')}</option>
          {filter && !connections.some(option => option.id === filter) && <option value={filter} disabled>{noMatches}</option>}
          {mcpConnections.length > 0 && <optgroup label={t('AI 连接', 'AI connections')}>
            {mcpConnections.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </optgroup>}
          {compileConnections.length > 0 && <optgroup label={t('编译请求', 'Compile requests')}>
            {compileConnections.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </optgroup>}
        </select>
      </>}
      {state.pending && !state.rows && <Loader>{t('正在加载…', 'Loading…')}</Loader>}
      {state.error && <p role="alert">{t('未能加载 AI 活动。', 'Could not load AI activity.')}</p>}
    </div>
    {state.rows && !filtered.length && <p className="muted">{mcpEnabled && filter ? noMatches : readEnabled || mcpEnabled || summaryEnabled
      ? t('还没有 AI 活动。', 'No AI activity yet.') : t('还没有 AI 编译请求。', 'No AI compile requests yet.')}</p>}
    {filtered.length > 0 && <ol role="list" className="latex-comments latex-cloud-threads latex-compile-activity">
      {filtered.map(entry => {
        const { id, kind, at, connectionReference, revision, status: value } = entry;
        if (kind === 'compile-read') return <li key={kind + ':' + id}>
          <time dateTime={at} className="muted">{dayTime.format(new Date(at))}</time>
          <p>{t('AI 读取了第 {revision} 版的编译结果。', 'AI read the compile result for version {revision}.',
            { revision: formatNumber(revision) })}</p>
        </li>;
        const approvalHref = mcpEnabled && kind !== 'compile' && entry.manageApproval === true
          ? accountApiUrl('/oauth/connections?' + new URLSearchParams({
            locale: localeId, project_id: projectId, activity_connection: entry.connectionId,
          })) : null;
        return <li key={kind + ':' + id}>
          <div className="latex-cloud-review-actor">
            <AiReviewIdentity authorship={activityAuthorship(entry)} />
            <time dateTime={at} className="muted">{dayTime.format(new Date(at))}</time>
          </div>
          {kind !== 'compile' ? <SourceActivityDetails entry={entry} t={t} formatNumber={formatNumber}
            openReportedLines={openReportedLines} verifiedSourceRevision={verifiedSourceRevision} /> : <>
            <p>{t('请求编译版本 {revision}', 'Requested compilation of version {revision}', { revision: formatNumber(revision) })}</p>
            <span className="latex-cloud-review-state" data-resolved={value === 'compiled'}>{status[value]}</span>
          </>}
          {approvalHref && <a className="button ghost" href={approvalHref} target="_blank" rel="noopener noreferrer">
            {t('项目授权', 'Project authorization')}
          </a>}
          {connectionReference && <AiReviewAuthorization>
            <p>{t('授权编号', 'Approval reference')} <bdi>{connectionReference}</bdi></p>
          </AiReviewAuthorization>}
        </li>;
      })}
    </ol>}
  </section>;
}
