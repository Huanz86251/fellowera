import { isCheckpointOwner, isSavedDigest } from './accountCheckpoint.js';
import { accountApiRequest } from './accountEndpoint.js';
import { isSavedPdfEvidencePath, isSavedPdfExcerptQuote, maxSavedPdfEvidencePage, savedPdfExcerptSource } from './savedPdfEvidence.js';

const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => nonnegative(value) && value > 0;
const pageNumber = value => positive(value) && value <= maxSavedPdfEvidencePage;
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const invalidResponse = () => new Error('The saved PDF evidence response could not be verified.');

function previewSelection(selection) {
  const { threadId, snapshotId, revision, epoch, path, page, quote } = selection;
  return { threadId, snapshotId, revision, epoch, path, page, quote };
}

function validSelection({ task }, { threadId, revision, snapshotId, epoch, path, page, quote }) {
  return task.threadIds.includes(threadId) && positive(revision) && identifier(snapshotId) && nonnegative(epoch) &&
    isSavedPdfEvidencePath(path) && pageNumber(page) && isSavedPdfExcerptQuote(quote);
}

function validPreview(result, target) {
  return exactKeys(result, [...Object.keys(target), 'sha256', 'source', 'projectionSha256']) &&
    Object.entries(target).every(([key, value]) => result[key] === value) && result.source === savedPdfExcerptSource &&
    isSavedDigest(result.sha256) && isSavedDigest(result.projectionSha256);
}

function receiptMatches(record, { projectId, task }, mayBeRevoked = false) {
  if (!record || !exactKeys(record, ['id', 'projectId', 'taskId', 'threadId', 'path', 'revision', 'page', 'kind', 'source',
    'sha256', 'projectionSha256', 'sharedAt', 'actor', ...(mayBeRevoked && Object.hasOwn(record, 'revokedAt') ? ['revokedAt'] : [])])) return false;
  const { actor } = record;
  return record.projectId === projectId && record.taskId === task.id && task.threadIds.includes(record.threadId) &&
    identifier(record.id) && record.kind === 'pdf_excerpt' && record.source === savedPdfExcerptSource &&
    isSavedPdfEvidencePath(record.path) && positive(record.revision) && pageNumber(record.page) &&
    isSavedDigest(record.sha256) && isSavedDigest(record.projectionSha256) && timestamp(record.sharedAt) &&
    exactKeys(actor, ['id', 'role', 'displayName']) && actor.role === 'owner' &&
    typeof actor.id === 'string' && typeof actor.displayName === 'string' && actor.displayName.isWellFormed() &&
    (record.revokedAt === undefined || timestamp(record.revokedAt));
}

async function pdfRequest(scope, suffix, method, { body, operationId, signal, request = fetch } = {}) {
  const { projectId, task, checkpointOwner } = scope;
  if (!identifier(projectId) || !positive(task?.id) || !isCheckpointOwner(checkpointOwner)) throw new TypeError('A verified task is required.');
  const path = '/api/latex/projects/' + projectId + '/ai-tasks/' + task.id + '/shared-pdf-evidence' + suffix;
  const headers = { 'X-Strata-Checkpoint-Owner': checkpointOwner };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (operationId !== undefined) headers['Idempotency-Key'] = operationId;
  const response = await accountApiRequest(request, path, { method, headers, signal, body });
  if (!response.ok) {
    const issue = await response.json().catch(() => null);
    throw Object.assign(new Error('The saved PDF evidence request failed.'), { status: response.status, code: issue?.error });
  }
  if (response.status !== 200 && !(method === 'POST' && suffix === '' && response.status === 201)) throw invalidResponse();
  return response.json();
}

export async function readSavedPdfEvidence(scope, options) {
  const result = await pdfRequest(scope, '', 'GET', options);
  if (!result || !exactKeys(result, ['projectId', 'taskId', 'attachments', 'epoch', ...(Object.hasOwn(result, 'savedHead') ? ['savedHead'] : [])]) ||
      result.projectId !== scope.projectId || result.taskId !== scope.task.id || !nonnegative(result.epoch) ||
      result.savedHead !== undefined && (!exactKeys(result.savedHead, ['snapshotId', 'revision']) ||
        !identifier(result.savedHead.snapshotId) || !positive(result.savedHead.revision)) ||
      !Array.isArray(result.attachments) || result.attachments.some(record => !receiptMatches(record, scope)) ||
      new Set(result.attachments.map(record => record.id)).size !== result.attachments.length) throw invalidResponse();
  return result;
}

export async function readSavedPdfEvidenceQuote(scope, receipt, options) {
  if (!receiptMatches(receipt, scope)) throw new TypeError('A verified PDF evidence receipt is required.');
  const result = await pdfRequest(scope, '/' + receipt.id, 'GET', options);
  if (!exactKeys(result, ['receipt', 'quote']) || !receiptMatches(result.receipt, scope) ||
      !isSavedPdfExcerptQuote(result.quote) ||
      Object.entries(receipt).some(([key, value]) => key !== 'actor' && result.receipt[key] !== value) ||
      Object.entries(receipt.actor).some(([key, value]) => result.receipt.actor[key] !== value)) throw invalidResponse();
  return result.quote;
}

export async function previewSavedPdfEvidence(scope, selection, options) {
  const target = previewSelection(selection);
  if (!validSelection(scope, target)) throw new TypeError('An exact saved PDF page and quote are required.');
  const result = await pdfRequest(scope, '/preview', 'POST', { ...options, body: JSON.stringify(target) });
  if (!validPreview(result, target)) throw invalidResponse();
  return result;
}

export function savedPdfEvidenceAction(preview) {
  return { ...previewSelection(preview), sha256: preview.sha256, projectionSha256: preview.projectionSha256 };
}

export async function shareSavedPdfEvidence(scope, operation, preview, options) {
  const target = preview && previewSelection(preview);
  if (!target || !validSelection(scope, target) || !validPreview(preview, target) ||
      !identifier(operation?.id) || operation.body !== JSON.stringify(savedPdfEvidenceAction(preview))) {
    throw new TypeError('An exact saved PDF preview is required.');
  }
  const result = await pdfRequest(scope, '', 'POST', { ...options, operationId: operation.id, body: operation.body });
  if (!exactKeys(result, ['receipt']) || !receiptMatches(result.receipt, scope, true) ||
      ['path', 'threadId', 'revision', 'page', 'sha256', 'source', 'projectionSha256'].some(key => result.receipt[key] !== preview[key])) {
    throw invalidResponse();
  }
  return result.receipt;
}

export async function revokeSavedPdfEvidence(scope, id, options) {
  if (!identifier(id)) throw new TypeError('A PDF evidence receipt is required.');
  const result = await pdfRequest(scope, '/' + id, 'DELETE', options);
  if (!exactKeys(result, ['id', 'revokedAt']) || result.id !== id || !timestamp(result.revokedAt)) throw invalidResponse();
  return result;
}
