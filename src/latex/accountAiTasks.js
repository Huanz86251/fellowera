import { validReviewTaskMode } from './structuredReviewReply.js';
import { accountApiRead } from '../shared/account-retry.js';
import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountApiRequest, accountMcpEndpoint, reviewQueueAccept } from './accountEndpoint.js';
import { isFirstBibliographyEntryChange } from './bibliographyProposal.js';
import { validReferenceKey } from './citationSyntax.js';
import { compileReportDiagnosticsAccept, validCompileReportDiagnostics } from './compileReportDiagnostics.js';
import { maxPreparedSourceUnits } from './preparedEvidence.js';
import { projectPath } from './projectPaths.js';
import { maxScopedBibtexEntryBytes, requireScopedBibtexEntry } from './scopedBibliography.js';
import { validHostGrantId, validHostGrantOrigin, validReviewHostIdentity } from './taskHostConnection.js';

export const maxAiTaskThreads = 8;
export const maxAiTaskInstructions = 4_000;
const maxGrantsPerRead = 8;
const evidenceFields = new Set(['sourceReads', 'sourceReadSpans', 'citationReads', 'citationReadSpans']);
const pageSize = 20;
const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
const validProposalRound = (round) => positiveId(round) && round <= 4;
const validDate = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const editing = (role) => role === 'owner' || role === 'editor';
const identifier = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
const compilationOutcome = (value) => value === 'compiled' || value === 'failed';

export function validAiTaskDecisionDelegate(threadId, threadIds) {
  return positiveId(threadId) && Array.isArray(threadIds) && threadIds.includes(threadId);
}

function validChangeIds(ids) {
  return Array.isArray(ids) && ids.length <= 8 && ids.every((id) => positiveId(id) && id <= 8) &&
    new Set(ids).size === ids.length;
}

function validMember(member) {
  return typeof member?.id === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(member.id) &&
    (editing(member.role) || member.role === 'viewer') &&
    (member.displayName === null || typeof member.displayName === 'string' && member.displayName.length <= 120);
}

export function validTaskActor(actor) {
  if (!validMember(actor) || !editing(actor.role)) return false;
  if (actor.mcpClient === undefined && actor.hostConnectionNumber === undefined) return true;
  const { mcpClient } = actor;
  return actor.kind === 'ai' && positiveId(actor.hostConnectionNumber) &&
    (mcpClient?.kind === 'oauth' || mcpClient?.kind === 'personal') &&
    boundedText(mcpClient.name, 120) && Boolean(mcpClient.name.trim());
}

export function validAiTaskSourceRange(range, threadIds) {
  return range && typeof range === 'object' && !Array.isArray(range) && positiveId(range.threadId) &&
    threadIds.includes(range.threadId) && positiveId(range.fromLine) && positiveId(range.toLine) &&
    range.toLine >= range.fromLine && range.toLine - range.fromLine <= maxPreparedSourceUnits;
}

export function validAiTaskSourcePath(path) {
  try { return projectPath(path).isWellFormed(); }
  catch { return false; }
}

function validTaskRead(read, task, previousThreadId, citation) {
  if (!read || Object.keys(read).length !== (citation ? 7 : 6) || !task.threadIds.includes(read.threadId) || read.threadId <= previousThreadId ||
      !positiveId(read.revision) || read.revision < task.revision || !positiveId(read.fromLine) ||
      !positiveId(read.toLine) || read.toLine < read.fromLine || !validDate(read.recordedAt) ||
      new Date(read.recordedAt).toISOString() !== read.recordedAt) return false;
  try {
    const path = projectPath(read.path);
    return path.isWellFormed() && (!citation || validReferenceKey(read.key) && read.key.length <= 128 && /\.bib$/iu.test(path));
  } catch { return false; }
}

function validTaskReads(reads, task, citation = false) {
  return reads === undefined || Array.isArray(reads) && reads.length <= task.threadIds.length &&
    reads.every((read, index) => validTaskRead(read, task, index ? reads[index - 1].threadId : 0, citation));
}

function validTaskReadSpans(spans, reads, maxUnits) {
  return spans === undefined || Array.isArray(spans) && spans.length <= (reads?.length ?? 0) && spans.every((span, index) =>
    span && Object.keys(span).length === 3 && positiveId(span.threadId) && span.threadId > (index ? spans[index - 1].threadId : 0) &&
    reads.some(({ threadId }) => threadId === span.threadId) &&
    Number.isSafeInteger(span.from) && span.from >= 0 && Number.isSafeInteger(span.to) && span.to > span.from &&
    span.to - span.from <= maxUnits);
}

function validTaskEvidence({ sourceReads, sourceReadSpans, citationReads, citationReadSpans }, task) {
  return validTaskReads(sourceReads, task) && validTaskReadSpans(sourceReadSpans, sourceReads, maxPreparedSourceUnits) &&
    validTaskReads(citationReads, task, true) && validTaskReadSpans(citationReadSpans, citationReads, maxScopedBibtexEntryBytes);
}

function validEvidenceOrigins(origins, evidence) {
  if (origins === undefined) return true;
  if (!Array.isArray(origins)) return false;
  const source = new Set(evidence?.sourceReads?.map(({ threadId }) => threadId));
  const citation = new Set(evidence?.citationReads?.map(({ threadId }) => threadId));
  const unmatched = new Map([['source', source], ['citation', citation]]);
  return origins.length <= source.size + citation.size && origins.every((origin) => origin && Object.keys(origin).length === 3 &&
    unmatched.get(origin.kind)?.delete(origin.threadId) && Array.isArray(origin.grants) &&
    origin.grants.length > 0 && origin.grants.length <= maxGrantsPerRead && origin.grants.every(validHostGrantOrigin) &&
    new Set(origin.grants.map(({ grantId }) => grantId)).size === origin.grants.length);
}

function validProposalEvidence({ preparedEvidence, evidenceOrigins, baseRevision, submittedAt }, task) {
  if (preparedEvidence === undefined) return validEvidenceOrigins(evidenceOrigins);
  if (!preparedEvidence || typeof preparedEvidence !== 'object' || Array.isArray(preparedEvidence) ||
      !Object.keys(preparedEvidence).every((field) => evidenceFields.has(field)) || !validTaskEvidence(preparedEvidence, task)) return false;
  const submitted = Date.parse(submittedAt);
  const preparedAtSubmission = ({ revision, recordedAt }) => revision === baseRevision && Date.parse(recordedAt) <= submitted;
  return (preparedEvidence.sourceReads?.every(preparedAtSubmission) ?? true) &&
    (preparedEvidence.citationReads?.every(preparedAtSubmission) ?? true) &&
    validEvidenceOrigins(evidenceOrigins, preparedEvidence);
}

function validTask(task) {
  return positiveId(task?.id) && positiveId(task.revision) &&
    (task.requestedRevision === undefined || positiveId(task.requestedRevision) && task.requestedRevision < task.revision) &&
    (task.proposalRound === undefined || validProposalRound(task.proposalRound) && validDate(task.proposalSubmittedAt)) &&
    Array.isArray(task.threadIds) && task.threadIds.length >= 1 && task.threadIds.length <= maxAiTaskThreads &&
    task.threadIds.every(positiveId) && new Set(task.threadIds).size === task.threadIds.length &&
    (task.decisionDelegateThreadId === undefined || task.requestedRevision === undefined &&
      validAiTaskDecisionDelegate(task.decisionDelegateThreadId, task.threadIds)) &&
    (task.sourceRange === undefined || validAiTaskSourceRange(task.sourceRange, task.threadIds) &&
      Object.keys(task.sourceRange).length === 4 && validAiTaskSourcePath(task.sourceRange.path) && task.requestedRevision === undefined) &&
    validReviewTaskMode(task.mode) && (task.replyCount === undefined || positiveId(task.replyCount)) &&
    (task.reference === undefined || validAiTaskSourcePath(task.reference?.path) && /\.bib$/iu.test(task.reference.path) &&
      typeof task.reference.key === 'string' && validReferenceKey(task.reference.key) &&
      (task.reference.title === undefined || typeof task.reference.title === 'string' && task.reference.title.length <= 480) &&
      (task.reference.year === undefined || typeof task.reference.year === 'string' && /^\d{4}$/u.test(task.reference.year))) &&
    typeof task.instructions === 'string' && task.instructions.length > 0 && task.instructions.length <= maxAiTaskInstructions &&
    ['waiting', 'processing', 'review', 'reviewed', 'canceled'].includes(task.status) &&
    (task.awaitingMyDecision === undefined || task.awaitingMyDecision === true && task.status === 'review') &&
    validTaskActor(task.actor) && validDate(task.createdAt) &&
    (task.status === 'processing' ? validDate(task.claimedAt) : task.claimedAt === undefined) &&
    (task.processingExpiresInMs === undefined ||
      task.status === 'processing' && positiveId(task.processingExpiresInMs) && task.processingExpiresInMs <= 8 * 60 * 60_000) &&
    (task.status === 'canceled' ? validDate(task.canceledAt) : task.canceledAt === undefined) &&
    (task.status === 'review' || task.status === 'reviewed' ? validDate(task.proposalSubmittedAt)
      : task.proposalSubmittedAt === undefined || task.status === 'canceled' && validDate(task.proposalSubmittedAt)) &&
    (task.status === 'reviewed' ? validDate(task.proposalDecidedAt) : task.proposalDecidedAt === undefined) &&
    (task.hostAccessExpiresAt === undefined || task.status !== 'canceled' && validDate(task.hostAccessExpiresAt)) &&
    (task.hostAccessGrantId === undefined || task.hostAccessExpiresAt !== undefined && validHostGrantId(task.hostAccessGrantId)) &&
    validTaskEvidence(task, task) && validEvidenceOrigins(task.evidenceOrigins, task);
}

function boundedText(value, limit) {
  return typeof value === 'string' && value.length <= limit && value.isWellFormed();
}

export function proposalDisplayName(value) {
  return boundedText(value, 120) && !/[\p{Cc}\p{Bidi_Control}]|[^\s@]+@[^\s@]+/u.test(value) ? value.trim() : '';
}

export function proposalAuthorship({ submittedBy, mcpClient }) {
  if (!validMember(submittedBy) || (mcpClient?.kind !== 'oauth' && mcpClient?.kind !== 'personal')) return null;
  const client = proposalDisplayName(mcpClient.name);
  return client ? { kind: mcpClient.kind, client, author: proposalDisplayName(submittedBy.displayName), memberId: submittedBy.id } : null;
}

function validProposalChange(change, id, threads, singleChange) {
  if (change?.id !== id || !threads.includes(change.threadId) || !boundedText(change.after, 2_048)) return false;
  if (change.kind === undefined) {
    if (!Number.isSafeInteger(change.from) || change.from < 0 || !Number.isSafeInteger(change.to) || change.to <= change.from ||
        !boundedText(change.before, 2_048) || change.before.length !== change.to - change.from) return false;
  } else if (!singleChange || !isFirstBibliographyEntryChange(change)) return false;
  try { return projectPath(change.path).isWellFormed(); } catch { return false; }
}

function validYjsId(id) {
  return Number.isSafeInteger(id?.client) && id.client >= 0 && Number.isSafeInteger(id.clock) && id.clock >= 0;
}

function validProposalAnchors(anchors, accepted, changes) {
  if (!anchors || typeof anchors !== 'object' || Array.isArray(anchors)) return false;
  return Object.entries(anchors).every(([key, anchor]) => {
    const change = changes.find(({ id }) => String(id) === key);
    if (!accepted && isFirstBibliographyEntryChange(change)) {
      return typeof anchor?.emptyFileIdentity === 'string' && /^\d{1,16}:\d{1,16}$/u.test(anchor.emptyFileIdentity);
    }
    return (accepted ? Boolean(change?.after) && accepted.includes(change.id) : Boolean(change?.before)) && typeof anchor?.sourceId === 'string' &&
      /^\d{1,16}:\d{1,16}$/u.test(anchor.sourceId) && anchor.start?.assoc === 0 && anchor.end?.assoc === -1 &&
      validYjsId(anchor.start.type) && validYjsId(anchor.start.item) && validYjsId(anchor.end.type) && validYjsId(anchor.end.item);
  });
}

function validProposalDecision(decision, projectId, task, changes) {
  if (decision?.projectId !== projectId || decision.taskId !== task.id || !identifier(decision.operationId) ||
      (decision.round ?? 1) !== (task.proposalRound ?? 1) ||
      !validDate(decision.decidedAt) || task.proposalDecidedAt && decision.decidedAt !== task.proposalDecidedAt ||
      !validMember(decision.actor) || !editing(decision.actor.role) || !positiveId(decision.revision) ||
      !validChangeIds(decision.acceptedChangeIds) || !validChangeIds(decision.declinedChangeIds) ||
      (decision.acceptedChangeIds.length ? !identifier(decision.snapshotId) : decision.snapshotId !== undefined)) return false;
  const decidedIds = [...decision.acceptedChangeIds, ...decision.declinedChangeIds];
  return decidedIds.length === changes.length && changes.every(({ id }) => decidedIds.includes(id)) &&
    (decision.appliedAnchors === undefined || validProposalAnchors(decision.appliedAnchors, decision.acceptedChangeIds, changes));
}

function validTaskReversal(reversal, projectId, task) {
  return reversal?.projectId === projectId && reversal.taskId === task.id &&
    (reversal.round ?? 1) === (task.proposalRound ?? 1) && identifier(reversal.operationId) &&
    identifier(reversal.decisionOperationId) && reversal.operationId !== reversal.decisionOperationId &&
    positiveId(reversal.fromRevision) && positiveId(reversal.revision) && reversal.revision === reversal.fromRevision + 1 &&
    identifier(reversal.snapshotId) && validDate(reversal.reversedAt) && validMember(reversal.actor) &&
    editing(reversal.actor.role) && validChangeIds(reversal.reversedChangeIds) && reversal.reversedChangeIds.length > 0;
}

export function reversalMatchesDecision(reversal, decision) {
  return Boolean(reversal && decision?.snapshotId && reversal.projectId === decision.projectId && reversal.taskId === decision.taskId &&
    (reversal.round ?? 1) === (decision.round ?? 1) && reversal.decisionOperationId === decision.operationId &&
    reversal.fromRevision === decision.revision && reversal.snapshotId !== decision.snapshotId &&
    reversal.reversedChangeIds.length === decision.acceptedChangeIds.length &&
    reversal.reversedChangeIds.every((id) => decision.acceptedChangeIds.includes(id)));
}

function validProposalReversal(reversal, projectId, task, decision) {
  return validTaskReversal(reversal, projectId, task) && reversalMatchesDecision(reversal, decision);
}

function allChangesDeclined(decision) {
  return Boolean(decision && !decision.snapshotId && decision.acceptedChangeIds?.length === 0 && decision.declinedChangeIds?.length);
}

function validProposalReconsideration(receipt, projectId, taskId) {
  return receipt?.projectId === projectId && receipt.taskId === taskId &&
    validProposalRound(receipt.round) && validProposalRound(receipt.reopenedRound) &&
    receipt.reopenedRound === receipt.round + 1 && positiveId(receipt.revision) &&
    identifier(receipt.operationId) && identifier(receipt.decisionOperationId) && receipt.operationId !== receipt.decisionOperationId &&
    validDate(receipt.reconsideredAt) && validMember(receipt.actor) && editing(receipt.actor.role);
}

function validCompilation(compilation, projectId, taskId) {
  const diagnostics = compilation?.diagnostics;
  return compilation?.projectId === projectId &&
    Object.keys(compilation).length === 8 + Number(compilation.round !== undefined) + Number(diagnostics !== undefined) &&
    (diagnostics === undefined || compilation.outcome === 'failed' && validCompileReportDiagnostics(diagnostics)) &&
    (compilation.round === undefined || validProposalRound(compilation.round)) && compilation.taskId === taskId &&
    identifier(compilation.operationId) && identifier(compilation.decisionOperationId) && positiveId(compilation.revision) &&
    compilationOutcome(compilation.outcome) && validDate(compilation.reportedAt) &&
    new Date(compilation.reportedAt).toISOString() === compilation.reportedAt && validMember(compilation.actor) && editing(compilation.actor.role);
}

export function compilationMatchesDecision(compilation, decision) {
  return Boolean(compilation && decision?.snapshotId && compilation.projectId === decision.projectId &&
    (compilation.round ?? 1) === (decision.round ?? 1) &&
    compilation.taskId === decision.taskId && compilation.decisionOperationId === decision.operationId && compilation.revision === decision.revision);
}

export function preferCompilation(previous, incoming) {
  if (!incoming) return previous;
  if (previous?.projectId === incoming.projectId && previous.taskId === incoming.taskId &&
      (previous.round ?? 1) === (incoming.round ?? 1) &&
      previous.decisionOperationId === incoming.decisionOperationId && previous.revision === incoming.revision &&
      (previous.outcome === 'compiled' || previous.outcome === incoming.outcome)) return previous;
  return incoming;
}

function unconfirmed() {
  return Object.assign(new Error('The AI task response could not be confirmed.'), { code: 'ai-task-invalid-response' });
}

function taskRoute(projectId, checkpointOwner) {
  if (!identifier(projectId) || !isCheckpointOwner(checkpointOwner)) {
    throw new TypeError('A verified account project is required for AI tasks.');
  }
  return '/api/latex/projects/' + encodeURIComponent(projectId) + '/ai-tasks';
}

function taskResponse(response, result, expectedStatus) {
  if (expectedStatus === 204 && response.status === 204) return;
  if (!response.ok) {
    const currentRevision = result?.currentRevision ?? Number(response.headers.get('X-Strata-Project-Revision'));
    const retryAfter = response.headers.get('Retry-After')?.trim();
    const retryAfterMs = /^\d+$/u.test(retryAfter ?? '') ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
    throw Object.assign(new Error('The AI task request failed.'), {
      code: typeof result?.error === 'string' ? result.error : 'ai-task-unavailable', status: response.status,
      ...(positiveId(currentRevision) && { currentRevision }),
      ...(Number.isSafeInteger(retryAfterMs) && retryAfterMs > 0 && { retryAfterMs }),
      ...(validChangeIds(result?.conflictingChangeIds) && { conflictingChangeIds: result.conflictingChangeIds }),
    });
  }
  if (!result || expectedStatus !== undefined && response.status !== expectedStatus) throw unconfirmed();
  return result;
}

async function requestTask(path, request, options, expectedStatus) {
  const deadline = AbortSignal.timeout(15_000);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const response = await accountApiRequest(request, path, { ...options, signal });
  const result = response.status === 204 ? null : await response.json().catch(() => null);
  return taskResponse(response, result, expectedStatus);
}

async function readTaskPage(path, request, options, expectedStatus) {
  const { response, result } = await accountApiRead(request, path, options)
    .catch(error => { throw error instanceof SyntaxError ? unconfirmed() : error; });
  return taskResponse(response, result, expectedStatus);
}

async function readTaskFeed(projectId, query, { checkpointOwner, signal, supportsReviewQueue, request = fetch, onRetry, retryRead = true } = {}) {
  const path = taskRoute(projectId, checkpointOwner);
  const accept = supportsReviewQueue ? compileReportDiagnosticsAccept + ', ' + reviewQueueAccept : compileReportDiagnosticsAccept;
  const headers = { Accept: accept, 'X-Strata-Checkpoint-Owner': checkpointOwner };
  const result = retryRead
    ? await readTaskPage(path + query, request, { signal, headers, onRetry })
    : await requestTask(path + query, request, { signal, headers });
  if (!Array.isArray(result.tasks) || typeof result.hasMore !== 'boolean' ||
      result.tasks.some(task => task?.reversal !== undefined &&
        (task.status !== 'reviewed' || !validTaskReversal(task.reversal, projectId, task))) ||
      (result.hostAccessEnabled !== undefined && typeof result.hostAccessEnabled !== 'boolean') ||
      (result.projectHostAccessEnabled !== undefined && (result.projectHostAccessEnabled !== true || result.member?.role !== 'owner')) ||
      !validMember(result.member)) throw unconfirmed();
  return result;
}

export const maxProjectHostTasks = 20;

export async function accountProjectHostAccess(projectId, { action, checkpointOwner, signal, request = fetch }) {
  taskRoute(projectId, checkpointOwner);
  const path = '/api/latex/projects/' + encodeURIComponent(projectId) + '/ai-host-access';
  const result = await requestTask(path, request, {
    signal, headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner, ...(action && { 'Content-Type': 'application/json' }) },
    ...(action && { method: 'POST', body: JSON.stringify(action) }),
  }, action?.type === 'issue' ? 201 : 200);
  const { access, token } = result;
  if (access !== null && (!validHostGrantId(access?.grantId) || !positiveId(access.scopeVersion) ||
      !validDate(access.expiresAt) || !Array.isArray(access.taskIds) || access.taskIds.length > maxProjectHostTasks ||
      !access.taskIds.every((id, index) => positiveId(id) && id > (index ? access.taskIds[index - 1] : 0)))) throw unconfirmed();
  if (action?.type === 'issue' ? !access || !/^fe_project_[A-Za-z0-9_-]{43}$/u.test(token) : token !== undefined) throw unconfirmed();
  if (action?.type === 'revoke' && access !== null || action?.type === 'update' && access?.grantId !== action.grantId) throw unconfirmed();
  if (action?.taskIds && (!access || action.taskIds.length !== access.taskIds.length ||
      !action.taskIds.every((id) => access.taskIds.includes(id)))) throw unconfirmed();
  return result;
}

export async function readAccountAiTasks(projectId, after, options) {
  if (after !== 0 && !positiveId(after)) throw new TypeError('A valid AI task cursor is required.');
  const reviewFilter = options?.reviewFilter;
  const filter = reviewFilter === 'pending' || reviewFilter === 'mine' ? '&reviewFilter=' + reviewFilter : '';
  const result = await readTaskFeed(projectId, '?after=' + after + filter, options);
  if (result.tasks.length > pageSize || (result.hasMore && result.tasks.length !== pageSize) ||
      !result.tasks.every((task, index) => validTask(task) && task.compilation === undefined &&
        task.id > (index ? result.tasks[index - 1].id : after))) throw unconfirmed();
  return result;
}

async function readReviewInbox(projectId, { checkpointOwner, signal, request = fetch } = {}) {
  const path = taskRoute(projectId, checkpointOwner).replace(/ai-tasks$/u, 'review-inbox');
  // This badge refreshes on task changes only. Recover one interrupted
  // read within the original deadline even if no other changes arrive.
  const deadline = AbortSignal.timeout(15_000);
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const result = await readTaskPage(path, request, { signal: active, headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner } }, 200);
  active.throwIfAborted();
  const { taskIds } = result;
  if (!Array.isArray(taskIds) || taskIds.length > 100 || !taskIds.every((id, index) => positiveId(id) && (index === 0 || id > taskIds[index - 1]))) {
    throw unconfirmed();
  }
  return result;
}

export async function readAccountAiReviewQueue(projectId, options) {
  return (await readReviewInbox(projectId, options)).taskIds;
}

export async function readAccountAiReviewInbox(projectId, options) {
  const { taskIds, proposalRounds } = await readReviewInbox(projectId, options);
  if (proposalRounds !== undefined && (!Array.isArray(proposalRounds) || proposalRounds.length !== taskIds.length ||
      !proposalRounds.every(validProposalRound))) throw unconfirmed();
  return taskIds.map((id, index) => ({ id, round: proposalRounds?.[index] ?? 1 }));
}

export async function readAccountAiTask(projectId, taskId, options) {
  if (!positiveId(taskId)) throw new TypeError('A valid AI task ID is required.');
  const result = await readTaskFeed(projectId, '?taskId=' + taskId, options);
  const [task] = result.tasks;
  if (result.hasMore || result.tasks.length !== 1 || !validTask(task) || task.id !== taskId ||
      (task.compilation !== undefined && (task.status !== 'reviewed' || !validCompilation(task.compilation, projectId, taskId) ||
        (task.compilation.round ?? 1) !== (task.proposalRound ?? 1)))) throw unconfirmed();
  return result;
}

export async function readAccountAiTaskProposal(projectId, task, { checkpointOwner, signal, request = fetch } = {}) {
  const path = proposalRoute(projectId, task, checkpointOwner) + '?round=' + (task.proposalRound ?? 1);
  const { currentRevision, proposal, liveAnchors, decision, compilationSharing, compilation, historicalEvidenceReadback, previousRounds,
    mayDecideAsThreadAuthor, compilationDiagnostics, reversal, mayRevert, reconsideration, reopenedFrom, mayReconsider } =
    await requestTask(path, request, { signal,
    headers: { Accept: compileReportDiagnosticsAccept, 'X-Strata-Checkpoint-Owner': checkpointOwner },
  }, 200);
  if (!positiveId(currentRevision) || proposal?.taskId !== task.id || proposal.submittedAt !== task.proposalSubmittedAt ||
      (proposal.round ?? 1) !== (task.proposalRound ?? 1) ||
      !positiveId(proposal.baseRevision) || proposal.baseRevision < task.revision || proposal.baseRevision > currentRevision ||
      !boundedText(proposal.rationale, 2_000) || !proposal.rationale.trim() ||
      !Array.isArray(proposal.questions) || proposal.questions.length > 4 ||
      !proposal.questions.every((question) => boundedText(question, 500) && question.trim()) ||
      !Array.isArray(proposal.changes) || proposal.changes.length > 8 ||
      !proposal.changes.every((change, index) => validProposalChange(change, index + 1, task.threadIds, proposal.changes.length === 1)) ||
      (liveAnchors !== undefined && !validProposalAnchors(liveAnchors, null, proposal.changes)) ||
      !validReviewHostIdentity(proposal) ||
      !validProposalEvidence(proposal, task)) throw unconfirmed();
  if (decision === undefined ? task.status === 'reviewed' :
    !validProposalDecision(decision, projectId, task, proposal.changes) || decision.revision > currentRevision) throw unconfirmed();
  if ((reversal !== undefined && (!validProposalReversal(reversal, projectId, task, decision) || reversal.revision > currentRevision)) ||
      (mayRevert !== undefined && (mayRevert !== true || reversal || !decision?.snapshotId || decision.revision !== currentRevision ||
        !proposal.changes.filter(({ id }) => decision.acceptedChangeIds.includes(id))
          .every(change => (change.before || isFirstBibliographyEntryChange(change)) && change.after &&
            decision.appliedAnchors?.[change.id])))) throw unconfirmed();
  const round = task.proposalRound ?? 1;
  if (reconsideration !== undefined &&
      (!validProposalReconsideration(reconsideration, projectId, task.id) || reconsideration.round !== round ||
        !allChangesDeclined(decision) || reconsideration.decisionOperationId !== decision.operationId ||
        reconsideration.revision !== decision.revision) ||
      reopenedFrom !== undefined && (!validProposalReconsideration(reopenedFrom, projectId, task.id) ||
        reopenedFrom.reopenedRound !== round || reopenedFrom.revision > currentRevision) ||
      mayReconsider !== undefined && (mayReconsider !== true || reconsideration || !validProposalRound(round + 1) ||
        !allChangesDeclined(decision) || decision.revision !== currentRevision)) throw unconfirmed();
  if ((mayDecideAsThreadAuthor !== undefined &&
        (mayDecideAsThreadAuthor !== true || task.decisionDelegateThreadId === undefined || decision || !proposal.changes.length)) ||
      (historicalEvidenceReadback !== undefined && historicalEvidenceReadback !== true) ||
      (compilationSharing !== undefined && compilationSharing !== true) ||
      (compilationDiagnostics !== undefined && (compilationDiagnostics !== true || compilationSharing !== true)) ||
      (previousRounds !== undefined && (!Array.isArray(previousRounds) || previousRounds.length > 3 ||
        !previousRounds.every((entry, index) => entry && entry.round === previousRounds.length - index &&
          validDate(entry.submittedAt) && validDate(entry.decidedAt)))) || (compilation !== undefined &&
      (!validCompilation(compilation, projectId, task.id) || !compilationMatchesDecision(compilation, decision)))) throw unconfirmed();
  return { currentRevision, proposal, ...(liveAnchors && { liveAnchors }), decision, ...(compilationSharing && { compilationSharing }), ...(compilation && { compilation }),
    ...(compilationDiagnostics && { compilationDiagnostics }),
    ...(mayDecideAsThreadAuthor && { mayDecideAsThreadAuthor }),
    ...(mayRevert && { mayRevert }), ...(reversal && { reversal }),
    ...(mayReconsider && { mayReconsider }), ...(reconsideration && { reconsideration }), ...(reopenedFrom && { reopenedFrom }),
    ...(historicalEvidenceReadback && { historicalEvidenceReadback }), ...(previousRounds && { previousRounds }) };
}

function proposalRoute(projectId, task, checkpointOwner) {
  if (!validTask(task) || !task.proposalSubmittedAt) throw new TypeError('A saved AI task proposal is required.');
  return taskRoute(projectId, checkpointOwner) + '/' + task.id + '/proposal';
}

export async function readAccountAiTaskProposalEvidence(projectId, task, proposal, kind, threadId,
  { checkpointOwner, signal, request = fetch } = {}) {
  const path = proposalRoute(projectId, task, checkpointOwner);
  const citation = kind === 'citation';
  if ((!citation && kind !== 'source') || !positiveId(threadId) || proposal?.taskId !== task.id ||
      proposal.submittedAt !== task.proposalSubmittedAt || (proposal.round ?? 1) !== (task.proposalRound ?? 1) ||
      !validProposalEvidence(proposal, task)) {
    throw new TypeError('A recorded proposal evidence selection is required.');
  }
  const evidence = proposal.preparedEvidence;
  const reads = citation ? evidence?.citationReads : evidence?.sourceReads;
  const spans = citation ? evidence?.citationReadSpans : evidence?.sourceReadSpans;
  const expected = reads?.find((item) => item.threadId === threadId);
  const span = spans?.find((item) => item.threadId === threadId);
  if (!expected || !span) throw new TypeError('An exact recorded proposal evidence range is required.');

  const evidencePath = `${path}/evidence?kind=${kind}&threadId=${threadId}`;
  const options = { signal, headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner } };
  let result;
  try {
    result = await requestTask(evidencePath + '&round=' + (task.proposalRound ?? 1), request, options, 200);
  } catch (error) {
    // The single-round service rejects the round parameter on its historical evidence route.
    if (task.proposalRound !== undefined || error.status !== 400 || error.code !== 'ai-task-input') throw error;
    signal?.throwIfAborted();
    result = await requestTask(evidencePath, request, options, 200);
  }
  const { read, text } = result;
  const units = span.to - span.from;
  if (Object.keys(result).length !== 5 || result.projectId !== projectId || result.taskId !== task.id || result.kind !== kind ||
      !read || Object.keys(read).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([field, value]) => read[field] === value) ||
      !boundedText(text, units) || text.length !== units) throw unconfirmed();
  if (citation) {
    try { requireScopedBibtexEntry(text, expected.key); }
    catch { throw unconfirmed(); }
  }
  return text;
}

export async function postAccountAiTaskProposalDecision(projectId, task, proposal, operation, { checkpointOwner, signal, request = fetch } = {}) {
  const path = proposalRoute(projectId, task, checkpointOwner);
  const { id, action } = operation;
  const { acceptedChangeIds, expectedRevision, roomEpoch } = action;
  if (!identifier(id) || !positiveId(expectedRevision) || !identifier(roomEpoch) || !validChangeIds(acceptedChangeIds) ||
      (action.round ?? 1) !== (task.proposalRound ?? 1) ||
      !acceptedChangeIds.every((id) => proposal.changes.some((change) => change.id === id))) {
    throw new TypeError('A valid AI proposal decision is required.');
  }
  const { decision } = await requestTask(path, request, { method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id, 'X-Strata-Checkpoint-Owner': checkpointOwner },
    body: JSON.stringify(action),
  });
  if (!validProposalDecision(decision, projectId, task, proposal.changes) || decision.operationId !== id ||
      decision.revision !== expectedRevision + (acceptedChangeIds.length ? 1 : 0) ||
      acceptedChangeIds.length !== decision.acceptedChangeIds.length ||
      !acceptedChangeIds.every((id) => decision.acceptedChangeIds.includes(id))) throw unconfirmed();
  return decision;
}

export async function postAccountAiTaskProposalReversal(projectId, task, decision, operation,
  { checkpointOwner, signal, request = fetch } = {}) {
  const path = proposalRoute(projectId, task, checkpointOwner);
  const { id, action: { type, roomEpoch, decisionOperationId, expectedRevision, round } } = operation;
  if (!identifier(id) || type !== 'revert' || !identifier(roomEpoch) || !identifier(decisionOperationId) ||
      !positiveId(expectedRevision) || round !== (task.proposalRound ?? 1) || decision?.projectId !== projectId ||
      decision.taskId !== task.id || (decision.round ?? 1) !== round || !identifier(decision.snapshotId) ||
      decision.operationId !== decisionOperationId || decision.revision !== expectedRevision) {
    throw new TypeError('A valid accepted AI proposal is required.');
  }
  const { reversal } = await requestTask(path, request, { method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id, 'X-Strata-Checkpoint-Owner': checkpointOwner },
    body: JSON.stringify({ type, decisionOperationId, expectedRevision, roomEpoch, round }),
  }, 200);
  if (!validProposalReversal(reversal, projectId, task, decision) || reversal.operationId !== id) throw unconfirmed();
  return reversal;
}

export async function postAccountAiTaskProposalReconsideration(projectId, task, decision, operation,
  { checkpointOwner, signal, request = fetch } = {}) {
  const path = proposalRoute(projectId, task, checkpointOwner);
  const { id, action: { type, roomEpoch, decisionOperationId, expectedRevision, round } } = operation;
  if (!identifier(id) || type !== 'reconsider' || !identifier(roomEpoch) || !identifier(decisionOperationId) ||
      !positiveId(expectedRevision) || round !== (task.proposalRound ?? 1) || !validProposalRound(round + 1) ||
      decision?.projectId !== projectId || decision.taskId !== task.id || (decision.round ?? 1) !== round ||
      !allChangesDeclined(decision) || decision.operationId !== decisionOperationId || decision.revision !== expectedRevision) {
    throw new TypeError('A declined AI proposal is required.');
  }
  const { reconsideration } = await requestTask(path, request, { method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id, 'X-Strata-Checkpoint-Owner': checkpointOwner },
    body: JSON.stringify({ type, decisionOperationId, expectedRevision, roomEpoch, round }),
  }, 200);
  if (!validProposalReconsideration(reconsideration, projectId, task.id) || reconsideration.round !== round ||
      reconsideration.decisionOperationId !== decisionOperationId || reconsideration.operationId !== id ||
      reconsideration.revision !== expectedRevision) throw unconfirmed();
  return reconsideration;
}

export async function postAccountAiTaskProposalCompilation(projectId, task, decision, operation, { checkpointOwner, signal, request = fetch } = {}) {
  const path = proposalRoute(projectId, task, checkpointOwner) + '/compilation';
  const { id, action: { roomEpoch, decisionOperationId, revision, outcome, diagnostics } } = operation;
  if (!identifier(id) || !identifier(roomEpoch) || !identifier(decisionOperationId) || !positiveId(revision) ||
      !compilationOutcome(outcome) || decision?.projectId !== projectId || decision.taskId !== task.id ||
      !identifier(decision.snapshotId) || decision.operationId !== decisionOperationId || decision.revision !== revision ||
      (diagnostics !== undefined && (outcome !== 'failed' || !validCompileReportDiagnostics(diagnostics)))) {
    throw new TypeError('A valid AI proposal compilation report is required.');
  }
  const { compilation } = await requestTask(path, request, { method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id, 'X-Strata-Checkpoint-Owner': checkpointOwner },
    body: JSON.stringify({ roomEpoch, decisionOperationId, revision, outcome, ...(diagnostics && { diagnostics }) }),
  }, 200);
  if (!validCompilation(compilation, projectId, task.id) || !compilationMatchesDecision(compilation, decision) ||
      compilation.operationId !== id || compilation.outcome !== outcome ||
      JSON.stringify(compilation.diagnostics) !== JSON.stringify(diagnostics)) throw unconfirmed();
  return compilation;
}

export async function postAccountAiTask(projectId, operationId, action, { checkpointOwner, signal, request = fetch } = {}) {
  const path = taskRoute(projectId, checkpointOwner);
  if (!identifier(operationId)) throw new TypeError('A valid AI task operation ID is required.');
  if (action.type === 'create' && action.decisionDelegateThreadId !== undefined &&
      (!validAiTaskDecisionDelegate(action.decisionDelegateThreadId, action.threadIds) || action.useLatestIfUnchanged !== undefined)) {
    throw new TypeError('A decision delegate must be selected from the current task threads.');
  }
  const { task } = await requestTask(path, request, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operationId, 'X-Strata-Checkpoint-Owner': checkpointOwner },
    body: JSON.stringify(action),
  });
  if (!validTask(task)) throw unconfirmed();
  if (action.type === 'cancel') {
    if (task.id !== action.taskId || task.status !== 'canceled') throw unconfirmed();
  } else {
    const requestedRevision = action.useLatestIfUnchanged === true ? task.requestedRevision ?? task.revision : task.revision;
    const range = action.sourceRange;
    if (task.status !== 'waiting' || requestedRevision !== action.revision || task.instructions !== action.instructions || task.mode !== action.mode ||
        task.decisionDelegateThreadId !== action.decisionDelegateThreadId ||
        task.threadIds.length !== action.threadIds.length || !task.threadIds.every((id, index) => id === action.threadIds[index]) ||
        (range === undefined ? task.sourceRange !== undefined : !task.sourceRange ||
          task.sourceRange.threadId !== range.threadId || task.sourceRange.fromLine !== range.fromLine || task.sourceRange.toLine !== range.toLine)) throw unconfirmed();
  }
  return task;
}

export async function postAccountAiTaskHostAccess(projectId, taskId, type, { checkpointOwner, signal, request = fetch } = {}) {
  if (!positiveId(taskId) || (type !== 'issue' && type !== 'revoke')) throw new TypeError('A valid AI host access action is required.');
  const endpoint = accountMcpEndpoint();
  const path = taskRoute(projectId, checkpointOwner) + '/' + taskId + '/host-access';
  const result = await requestTask(path, request, { method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'X-Strata-Checkpoint-Owner': checkpointOwner }, body: JSON.stringify({ type }),
  }, type === 'issue' ? 201 : 204);
  if (type === 'revoke') return;
  if (result.endpoint !== endpoint || typeof result.token !== 'string' || !/^fe_task_[A-Za-z0-9_-]{43}$/u.test(result.token) ||
      !validDate(result.expiresAt) || Date.parse(result.expiresAt) <= Date.now() ||
      (result.grantId !== undefined && !validHostGrantId(result.grantId))) throw unconfirmed();
  const { endpoint: confirmedEndpoint, token, expiresAt, grantId } = result;
  return { endpoint: confirmedEndpoint, token, expiresAt, ...(grantId !== undefined && { grantId }) };
}
