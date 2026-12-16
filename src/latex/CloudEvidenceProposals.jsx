import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { accountQuotaMessage } from './accountStorageQuota.js';
import { Button, Loader, useFocusRequest } from '../shared/ui.jsx';
import { readAccountEvidenceProposal, readAccountEvidenceProposals, reviewAccountEvidenceProposal } from './accountEvidenceProposals.js';
import { sourceDigest } from '../evidence/workbooks.js';
import { describePublicationSource } from '../evidence/publication-sources.js';
import { gitHubRepositorySource } from './repositoryEvidence.js';
import { RepositoryQuoteComparison } from './RepositoryQuoteComparison.jsx';

// Present the submitted figures as recorded. Sharing a calculation is
// independent of checking the arithmetic or running a spreadsheet formula.
export function CalculationEvidenceValues({ data, children }) {
  const { t } = useLanguage();
  const { result, inputs } = data;
  return <div className="latex-calculation-card">
    <div className="latex-calculation-result">
      <bdi>{data.name}</bdi>
      <strong><bdi dir="ltr">{result.display}</bdi>{result.unit && <> <bdi>{result.unit}</bdi></>}</strong>
      {data.formula && <code dir="ltr">{data.formula}</code>}
    </div>
    {inputs.length > 0 && <dl>{inputs.map(({ id, value, exact, location, unit, usedFormulaCache }, index) =>
      <div key={index}>
        <dt><bdi>{id}</bdi>
          {location && <small><bdi>{location.name}</bdi> · <bdi>{location.sheet.name ?? location.sheet}!{location.range}</bdi></small>}
          {usedFormulaCache && <small>{t('使用公式缓存', 'Used a formula cache')}</small>}
        </dt>
        <dd><bdi>{value || exact}</bdi>{unit && <> <bdi>{unit}</bdi></>}</dd>
      </div>)}</dl>}
    <details>
      <summary>{t('技术详情', 'Technical details')}</summary>
      <ul>{describePublicationSource({ ...data, kind: 'calculation' }, t).lines.map((line, index) =>
        <li key={index}><bdi>{line}</bdi></li>)}</ul>
      {children}
    </details>
  </div>;
}

function FileLocation({ location }) {
  const { t, formatNumber } = useLanguage();
  if (location.range) return <bdi dir="ltr">{location.sheet && <><bdi>{location.sheet}</bdi>!</>}{location.range}</bdi>;
  if (location.page) return t('第 {page} 页', 'Page {page}', { page: formatNumber(location.page) });
  return location.fromLine === location.toLine
    ? t('第 {line} 行', 'Line {line}', { line: formatNumber(location.fromLine) })
    : t('第 {from}–{to} 行', 'Lines {from}–{to}', { from: formatNumber(location.fromLine), to: formatNumber(location.toLine) });
}

function LocalFileReference({ data, children }) {
  const { t, formatNumber } = useLanguage();
  const notice = useId();
  const picker = useRef(null);
  const pending = useRef(null);
  const [result, setResult] = useState(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);

  async function compare(event) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setResult({ name: file.name, status: 'reading' });
    try {
      const same = file.size === data.bytes && await sourceDigest(file, controller.signal) === data.sha256;
      if (!controller.signal.aborted) setResult({ name: file.name, status: same ? 'match' : 'mismatch' });
    } catch {
      if (!controller.signal.aborted) setResult({ name: file.name, status: 'error' });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  const choose = t('与本地文件比对', 'Compare with a local file');
  return <div className="latex-file-reference">
    <div className="latex-file-reference-path">
      <bdi>{data.path}</bdi>
      {data.location && <strong><FileLocation location={data.location} /></strong>}
    </div>
    <small id={notice}>{t('只共享文件引用。比对时不会上传文件。', 'Only the reference is shared. Comparing a file does not upload it.')}</small>
    <input ref={picker} hidden type="file" aria-label={choose} onChange={compare} />
    <div><Button type="button" aria-describedby={notice} onClick={() => picker.current?.click()}>{choose}</Button></div>
    <div role="status">{result && <><bdi>{result.name}</bdi> · {result.status === 'reading'
      ? t('正在比对文件…', 'Comparing file…') : result.status === 'match'
        ? t('文件与记录的指纹一致。', 'The file matches the recorded fingerprint.') : result.status === 'mismatch'
          ? t('文件与记录的指纹不一致。', 'The file differs from the recorded fingerprint.')
          : t('无法读取此文件', 'Could not read this file')}</>}</div>
    <details>
      <summary>{t('技术详情', 'Technical details')}</summary>
      <div>{t('{bytes} 字节', '{bytes} bytes', { bytes: formatNumber(data.bytes) })}
        {data.modified && <> · <bdi>{data.modified}</bdi></>}</div>
      <div>SHA-256 <code dir="ltr">{data.sha256}</code></div>
      {children}
    </details>
  </div>;
}

export function EvidenceProposalDetails({ record }) {
  const { t, formatNumber } = useLanguage();
  const { data, kind } = record;
  const origin = <p><bdi>{record.anchor.path}</bdi> · {t('关联批注线程 {id}', 'Linked review thread {id}', { id: formatNumber(record.threadId) })}</p>;
  const repository = kind === 'link' && gitHubRepositorySource(data.url);
  const repositoryName = repository && 'GitHub · ' + repository.owner + '/' + repository.repository;
  return <div className="latex-cloud-proposal-evidence">
    <p><strong>{t('为什么这条证据相关', 'Why this evidence belongs here')}</strong></p>
    <p className="latex-cloud-task-instructions" dir="auto">{record.why}</p>
    {kind === 'note' && <p className="latex-cloud-task-instructions" dir="auto">{data.text}</p>}
    {kind === 'link' && <>
      <p><a href={data.url} target="_blank" rel="noreferrer noopener"><bdi>{data.title ?? (repositoryName || data.url)}</bdi></a></p>
      {repository ? <ul>
        {data.title && <li><bdi>{repositoryName}</bdi></li>}
        <li>{t('文件', 'File')} <bdi>{repository.path}</bdi> · {repository.fromLine === repository.toLine
          ? t('第 {line} 行', 'Line {line}', { line: formatNumber(repository.fromLine) })
          : t('第 {from}–{to} 行', 'Lines {from}–{to}', { from: formatNumber(repository.fromLine), to: formatNumber(repository.toLine) })}</li>
        <li>SHA-1 <code dir="ltr">{repository.commit}</code></li>
      </ul> : data.title && <p><bdi>{data.url}</bdi></p>}
      {data.quote && <blockquote className={repository ? 'latex-cloud-task-instructions' : undefined} dir="auto">{data.quote}</blockquote>}
      {repository && data.quote && <RepositoryQuoteComparison key={record.id} repository={repository} quote={data.quote} />}
      {data.accessed && <p>{t('访问日期', 'Date accessed')} <bdi>{data.accessed}</bdi></p>}
    </>}
    {kind === 'local_file' ? <LocalFileReference key={record.id} data={data}>{origin}</LocalFileReference> :
      kind === 'calculation' ? <CalculationEvidenceValues data={data}>{origin}</CalculationEvidenceValues> : origin}
  </div>;
}

export function CloudEvidenceProposals({ projectId, task, owner, checkpoint, checkSession, locateCloudEvidence }) {
  const { t, formatNumber } = useLanguage();
  const { id: taskId, threadIds } = task;
  const scope = useMemo(() => ({ projectId, task: { id: taskId, threadIds }, checkpointOwner: owner }), [projectId, taskId, threadIds, owner]);
  const [open, setOpen] = useState(false);
  const [generation, refresh] = useState(0);
  const [list, setList] = useState(null);
  const [selected, setSelected] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [completed, setCompleted] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [summary, focusSummary] = useFocusRequest({ preventScroll: true });
  const active = useRef(null);
  function handleScopeError(failure) {
    setError(failure);
    if ([401, 403].includes(failure.status) || failure.code === 'review-session-changed') {
      setList(null);
      setSelected(null);
      checkSession?.();
    }
  }
  const scopeError = useEffectEvent(handleScopeError);

  useEffect(() => {
    if (!open) return;
    return checkpoint?.subscribeAiTaskChange?.(id => { if (id === taskId) refresh(value => value + 1); });
  }, [checkpoint, open, taskId]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    void readAccountEvidenceProposals(scope, { signal }).then(result => {
      if (signal.aborted) return;
      setList(result);
      setSelected(previous => result.attachments.some(({ id, state }) => id === previous?.id && state === previous?.state) ? previous : null);
    }).catch(failure => { if (!signal.aborted) scopeError(failure); });
    return () => controller.abort();
  }, [scope, open, generation]);

  useEffect(() => () => { active.current?.abort(); active.current = null; }, [scope]);

  async function run(action) {
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setBusy(true);
    setError(null);
    try { await action(signal); }
    catch (failure) { if (!signal.aborted) handleScopeError(failure); }
    finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  function decide(decision) {
    if (!selected) return;
    if (decision !== 'approve' && confirm !== decision) { setConfirm(decision); return; }
    void run(async signal => {
      const action = { decision, ...(decision === 'approve' && { expectedRevision: selected.revision }) };
      await reviewAccountEvidenceProposal(scope, selected.id, action, { signal });
      signal.throwIfAborted();
      setSelected(null);
      setConfirm(null);
      setCompleted(decision);
      refresh(value => value + 1);
      focusSummary();
    });
  }

  return <details className="latex-cloud-ai-evidence" onToggle={event => {
    setOpen(event.currentTarget.open);
    if (!event.currentTarget.open) {
      active.current?.abort();
      setList(null);
      setSelected(null);
      setConfirm(null);
      setCompleted(null);
      setError(null);
    }
  }}>
    <summary ref={summary}>{t('AI 证据提案', 'AI evidence proposals')}</summary>
    {open && !list && !error && <Loader>{t('正在读取证据提案…', 'Loading evidence proposals…')}</Loader>}
    {error && <p role="alert">{error.code === 'project-recovery-read-only' ? accountQuotaMessage(error.code, t)
      : error.code === 'revision-conflict'
      ? t('已保存稿件已变更。请重新核对证据位置。', 'The saved manuscript changed. Review the evidence location again.')
      : error.code === 'cloud-evidence-location' ? t('无法在当前 PDF 中核实这条证据的位置。', 'Could not verify this evidence in the current PDF.')
      : t('无法确认此证据操作。', 'Could not confirm the evidence action.')}</p>}
    {completed && <p role="status">{completed === 'approve' ? t('已共享未核验证据。', 'Shared as unverified evidence.')
      : completed === 'decline' ? t('已拒绝证据提案。', 'Evidence proposal declined.') : t('已撤回证据。', 'Evidence withdrawn.')}</p>}
    {list?.attachments.length === 0 && <p>{t('此任务尚无 AI 证据提案。', 'This task has no AI evidence proposals.')}</p>}
    {list?.attachments.map(record => <article className="latex-cloud-thread" key={record.id}>
      <strong dir="auto">{record.title}</strong>
      <p>{record.submittedBy.displayName && <><bdi>{record.submittedBy.displayName}</bdi> · </>}<bdi>{record.mcpClient.name}</bdi> · {' '}
        {t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(record.revision) })} · {' '}
        {record.state === 'pending' ? t('待人工审阅', 'Awaiting human review') : t('已共享', 'Shared')} · {t('未核验', 'Unverified')}
      </p>
      <Button type="button" disabled={busy} aria-expanded={selected?.id === record.id} onClick={() => {
        setConfirm(null);
        if (selected?.id === record.id) { setSelected(null); return; }
        void run(async signal => {
          const detail = await readAccountEvidenceProposal(scope, record.id, { signal });
          signal.throwIfAborted();
          if (detail.state === record.state) setSelected(detail);
          else refresh(value => value + 1);
        });
      }}>{selected?.id === record.id ? t('收起证据', 'Hide evidence') : t('查看证据', 'View evidence')}</Button>
      {selected?.id === record.id && <>
        <EvidenceProposalDetails record={selected} />
        {locateCloudEvidence && selected.state === 'approved' && selected.revision === list.currentRevision &&
          <Button type="button" disabled={busy} onClick={() => void run(async signal => {
            if (!await locateCloudEvidence({ scope, record: selected }, signal)) {
              throw Object.assign(new Error('The PDF location could not be confirmed.'), { code: 'cloud-evidence-location' });
            }
          })}>{t('在 PDF 上查看', 'Show on PDF')}</Button>}
        {list.mayReview && <div className="latex-inline-actions">
          {record.state === 'pending' && <Button type="button" variant="primary"
            disabled={busy || selected.revision !== list.currentRevision || task.status === 'canceled'} onClick={() => decide('approve')}>
            {t('共享为未核验证据', 'Share as unverified evidence')}
          </Button>}
          <Button type="button" disabled={busy} variant={confirm ? 'danger' : undefined}
            onClick={() => decide(record.state === 'pending' ? 'decline' : 'revoke')}>
            {record.state === 'pending' ? confirm ? t('确认拒绝证据', 'Confirm decline') : t('拒绝证据', 'Decline evidence')
              : confirm ? t('确认撤回', 'Confirm revocation') : t('撤回证据共享', 'Revoke evidence sharing')}
          </Button>
          {confirm && <Button type="button" disabled={busy} onClick={() => setConfirm(null)}>{t('取消', 'Cancel')}</Button>}
        </div>}
      </>}
    </article>)}
  </details>;
}
