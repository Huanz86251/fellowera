import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountApiRequest } from './accountEndpoint.js';
import { mcpEvidenceProposalId, mcpEvidenceProposalKinds, normalizeMcpEvidenceData } from './mcpEvidenceProposal.js';
import { newId } from './project.js';
import { projectPath } from './projectPaths.js';

const positive = value => Number.isSafeInteger(value) && value > 0;
const validId = value => typeof value === 'string' && value.length === 36 && mcpEvidenceProposalId.test(value);
const activeStates = ['pending', 'approved'];

function unconfirmed() { throw new Error('The evidence proposal could not be confirmed.'); }

function confirmReceipt(value, scope) {
  const { submittedBy, mcpClient } = value ?? {};
  if (!validId(value?.id) || value.projectId !== scope.projectId || value.taskId !== scope.task.id ||
      !scope.task.threadIds.includes(value.threadId) || !positive(value.revision) || !mcpEvidenceProposalKinds.includes(value.kind) ||
      ![...activeStates, 'declined', 'revoked'].includes(value.state) || value.verification !== 'unverified' ||
      !isCheckpointOwner(submittedBy?.id) || !['owner', 'editor'].includes(submittedBy.role) ||
      (submittedBy.displayName !== null && (typeof submittedBy.displayName !== 'string' || submittedBy.displayName.length > 120)) ||
      !['oauth', 'personal'].includes(mcpClient?.kind) || typeof mcpClient.name !== 'string' || !mcpClient.name.trim() || mcpClient.name.length > 120) {
    unconfirmed();
  }
  return value;
}

function confirmTitle(value) {
  if (typeof value.title !== 'string' || !value.title.trim() || value.title.length > 80) unconfirmed();
  return value;
}

async function requestProposal(scope, { id, action, signal, request = fetch } = {}) {
  const { projectId, task, checkpointOwner } = scope;
  if (!isCheckpointOwner(checkpointOwner) || !positive(task.id) || (id !== undefined && !validId(id))) unconfirmed();
  const path = '/api/latex/projects/' + encodeURIComponent(projectId) + '/ai-tasks/' + task.id + '/evidence-proposals' + (id ? '/' + id : '');
  const response = await accountApiRequest(request, path, {
    method: action ? 'POST' : 'GET', signal,
    headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner,
      ...(action && { 'Content-Type': 'application/json', 'Idempotency-Key': newId() }) },
    ...(action && { body: JSON.stringify(action) }),
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    throw Object.assign(new Error('The evidence proposal request failed.'), { status: response.status, code: failure?.error });
  }
  return response.json();
}

export async function readAccountEvidenceProposals(scope, options) {
  const response = await requestProposal(scope, options);
  if (response?.projectId !== scope.projectId || response.taskId !== scope.task.id || !positive(response.currentRevision) ||
      typeof response.mayReview !== 'boolean' || !Array.isArray(response.attachments) || response.attachments.length > 8 ||
      new Set(response.attachments.map(item => item?.id)).size !== response.attachments.length) unconfirmed();
  for (const item of response.attachments) {
    confirmTitle(confirmReceipt(item, scope));
    if (!activeStates.includes(item.state) || (item.state === 'pending' && !response.mayReview)) unconfirmed();
  }
  return response;
}

export async function readAccountEvidenceProposal(scope, id, options) {
  const response = confirmTitle(confirmReceipt(await requestProposal(scope, { ...options, id }), scope));
  const { anchor, why } = response;
  if (response.id !== id || !activeStates.includes(response.state) || typeof why !== 'string' || !why.trim() || why.length > 300 ||
      !anchor || projectPath(anchor.path) !== anchor.path || !Number.isSafeInteger(anchor.from) || anchor.from < 0 ||
      !Number.isSafeInteger(anchor.to) || anchor.to <= anchor.from || typeof anchor.fileDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(anchor.fileDigest)) {
    unconfirmed();
  }
  return { ...response, data: normalizeMcpEvidenceData(response.kind, response.data) };
}

export async function reviewAccountEvidenceProposal(scope, id, action, options) {
  const { receipt } = await requestProposal(scope, { ...options, id, action });
  confirmReceipt(receipt, scope);
  const next = { approve: 'approved', decline: 'declined', revoke: 'revoked' }[action.decision];
  if (receipt.id !== id || receipt.state !== next) unconfirmed();
  return receipt;
}
