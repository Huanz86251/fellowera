import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountApiRequest } from './accountEndpoint.js';
import { exactCloudEvidenceShape, normalizeCloudTaskEvidence, normalizeCloudTaskEvidenceAnchor } from './cloudTaskEvidence.js';

const positive = (value) => Number.isSafeInteger(value) && value > 0;

function confirmReceipt(receipt, { projectId, task }) {
  const actor = receipt?.actor;
  if (!positive(receipt?.id) || receipt.projectId !== projectId || receipt.taskId !== task.id ||
      !task.threadIds.includes(receipt.threadId) || !positive(receipt.revision) ||
      typeof receipt.label !== 'string' || !receipt.label.trim() || receipt.label.length > 600 ||
      !['workbook', 'calculation', 'chart'].includes(receipt.kind) || typeof receipt.sharedAt !== 'string' ||
      !Number.isFinite(Date.parse(receipt.sharedAt)) || !isCheckpointOwner(actor?.id) || !['owner', 'editor'].includes(actor.role) ||
      !(actor.displayName === null || typeof actor.displayName === 'string' && actor.displayName.length <= 120)) {
    throw new Error('The shared evidence receipt could not be confirmed.');
  }
  const { id, threadId, revision, label, kind, sharedAt } = receipt;
  return { id, threadId, revision, label, kind, sharedAt, actor: { id: actor.id, role: actor.role, displayName: actor.displayName } };
}

async function taskEvidenceRequest(scope, { signal, method = 'GET', id, query, operation, request = fetch } = {}) {
  const { projectId, task, checkpointOwner } = scope;
  if (!isCheckpointOwner(checkpointOwner) || !positive(task.id)) throw new TypeError('A verified task is required.');
  const route = '/api/latex/projects/' + encodeURIComponent(projectId) + '/ai-tasks/' + task.id + '/shared-evidence' +
    (id === undefined ? '' : '/' + id) + (query ? '?' + query : '');
  const headers = { 'X-Strata-Checkpoint-Owner': checkpointOwner };
  if (operation) Object.assign(headers, { 'Content-Type': 'application/json', 'Idempotency-Key': operation.id });
  const response = await accountApiRequest(request, route, { method, signal, headers,
    ...(operation && { body: operation.body }) });
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    throw Object.assign(new Error('The shared evidence request failed.'), { method, status: response.status, code: failure?.error });
  }
  if (method === 'DELETE') {
    if (response.status !== 204) throw new Error('Revocation could not be confirmed.');
    return;
  }
  if (method === 'POST' && response.status !== 200 && response.status !== 201) throw new Error('Sharing could not be confirmed.');
  return response.json();
}

export async function readCloudTaskEvidenceList(scope, options) {
  const result = await taskEvidenceRequest(scope, options);
  if (result?.projectId !== scope.projectId || result.taskId !== scope.task.id || !Array.isArray(result.evidence) ||
      result.evidence.length > 8 || new Set(result.evidence.map((item) => item?.id)).size !== result.evidence.length) {
    throw new Error('The task evidence list could not be confirmed.');
  }
  return result.evidence.map((record) => confirmReceipt(record, scope));
}

export async function readCloudTaskEvidence(scope, id, options) {
  if (!positive(id)) throw new TypeError('An evidence record is required.');
  const result = await taskEvidenceRequest(scope, { ...options, id });
  const receipt = confirmReceipt(result, scope);
  const evidence = normalizeCloudTaskEvidence(result.evidence);
  if (receipt.id !== id || evidence.label !== receipt.label || evidence.source.kind !== receipt.kind) {
    throw new Error('The shared evidence record could not be confirmed.');
  }
  const chartAnchorVerified = receipt.kind === 'chart' && result.chartAnchorVerified === true;
  return { ...receipt, evidence, ...(chartAnchorVerified && { chartAnchorVerified }) };
}

export async function readCloudTaskChartAnchor(scope, { threadId, revision }, options) {
  if (!positive(threadId) || !scope.task.threadIds.includes(threadId) || !positive(revision)) {
    throw new TypeError('A linked thread and saved revision are required.');
  }
  const query = new URLSearchParams({ chartThreadId: threadId, revision });
  const result = await taskEvidenceRequest(scope, { ...options, query });
  const anchor = normalizeCloudTaskEvidenceAnchor(result?.anchor);
  if (!exactCloudEvidenceShape(result, { projectId: scope.projectId, taskId: scope.task.id, threadId, revision, anchor })) {
    throw new Error('The chart location could not be confirmed.');
  }
  return anchor;
}

export async function shareCloudTaskEvidence(scope, operation, options) {
  const result = await taskEvidenceRequest(scope, { ...options, method: 'POST', operation });
  const receipt = confirmReceipt(result?.receipt, scope);
  const { threadId, revision, evidence } = JSON.parse(operation.body);
  if (receipt.threadId !== threadId || receipt.revision !== revision || receipt.label !== evidence.label || receipt.kind !== evidence.source.kind) {
    throw new Error('Sharing could not be confirmed.');
  }
  return receipt;
}

export function revokeCloudTaskEvidence(scope, id, options) {
  if (!positive(id)) throw new TypeError('An evidence record is required.');
  return taskEvidenceRequest(scope, { ...options, method: 'DELETE', id });
}
