import { useLanguage } from '../shared/locale.jsx';
import { AiHostGrantLabel } from './AiHostGrantLabel.jsx';
import { proposalAuthorship } from './accountAiTasks.js';
import { aiReviewHostColor, authoredReviewClientParts, authoredReviewColor, reviewDisplayActor } from './reviewIdentity.js';
import { validHostGrantOrigin } from './taskHostConnection.js';

const reportedName = (t, client) =>
  t('AI 助手自报为 {name}（{version}）', 'AI assistant reported client {name} ({version})', client);
const positiveId = value => Number.isSafeInteger(value) && value > 0;

export function AuthoredClientName(authorship) {
  const { t } = useLanguage();
  return <span>{authoredReviewClientParts(authorship, t).map(({ text, name }, index) =>
    name ? <bdi key={index}>{text}</bdi> : text)}</span>;
}

export function AiReviewIdentity({ reportedHostClient, hostConnectionNumber, displayName = 'FellowEra AI', authorship }) {
  const { t } = useLanguage();
  const color = authorship ? authoredReviewColor(authorship) : aiReviewHostColor(hostConnectionNumber);
  return <strong className="latex-ai-review-identity">
    {color && <span className="latex-ai-review-color" style={{ backgroundColor: color }} aria-hidden="true" />}
    {authorship ? <AuthoredClientName {...authorship} /> : <bdi>{reportedHostClient ? reportedName(t, reportedHostClient) : displayName}</bdi>}
  </strong>;
}

export function AiCommentIdentity({ actor, assistantSuggestion, reportedHostClient, hostConnectionNumber }) {
  const writer = reviewDisplayActor(actor, assistantSuggestion?.actor);
  const authorship = writer.mcpClient && proposalAuthorship({ submittedBy: writer, mcpClient: writer.mcpClient });
  return <AiReviewIdentity reportedHostClient={reportedHostClient}
    hostConnectionNumber={hostConnectionNumber ?? writer.hostConnectionNumber} authorship={authorship}
    displayName={writer.mcpClient ? undefined : writer.displayName || undefined} />;
}

export function AiReviewAuthorization({ grant, reportedHostClient, hostConnectionNumber, taskId, threadId, revision, openTask, children }) {
  const { t, formatNumber } = useLanguage();
  const validGrant = validHostGrantOrigin(grant);
  const connection = positiveId(hostConnectionNumber) && t('AI #{number}', 'AI #{number}', { number: formatNumber(hostConnectionNumber) });
  const task = positiveId(taskId) && t('任务 {number}', 'Task {number}', { number: formatNumber(taskId) });
  const thread = positiveId(threadId) && t('线程 {number}', 'Thread {number}', { number: formatNumber(threadId) });
  const version = positiveId(revision) && t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(revision) });
  if (!validGrant && !reportedHostClient && !connection && !task && !thread && !version && !children) return null;
  return <details className="latex-ai-review-authorization muted">
    <summary title={t('技术详情', 'Technical details')}><span>{t('技术详情', 'Technical details')}</span></summary>
    {validGrant && <p>{t('提交所用授权', 'Submitted using')} <AiHostGrantLabel {...grant} /></p>}
    {reportedHostClient && <p><bdi>{reportedName(t, reportedHostClient)}</bdi></p>}
    {connection && <p><bdi>{connection}</bdi></p>}
    {task && <p>{openTask ? <button type="button" className="latex-link-button" onClick={() => openTask(taskId)}><bdi>{task}</bdi></button>
      : <bdi>{task}</bdi>}</p>}
    {thread && <p><bdi>{thread}</bdi></p>}
    {version && <p><bdi>{version}</bdi></p>}
    {children}
  </details>;
}
