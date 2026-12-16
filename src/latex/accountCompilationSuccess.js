import { isCheckpointOwner, isSavedDigest } from './accountCheckpoint.js';
import { accountApiRequest } from './accountEndpoint.js';

const identifier = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
const positiveRevision = (value) => Number.isSafeInteger(value) && value > 0;
const namedEditor = (role) => role === 'owner' || role === 'editor';

function resultError(code, status) {
  return Object.assign(new Error('The shared compilation result could not be confirmed.'), { code, status });
}

function validActor(actor) {
  return actor && Object.keys(actor).length === 3 && isCheckpointOwner(actor.id) && namedEditor(actor.role) &&
    (actor.displayName === null || typeof actor.displayName === 'string' && actor.displayName.length <= 120);
}

function readReceipt(value, projectId, allowEmpty) {
  if (value?.version !== 1 || Object.keys(value).length !== 2) throw resultError('compilation-success-response');
  const { receipt } = value;
  if (allowEmpty && receipt === null) return receipt;
  if (receipt?.projectId !== projectId || Object.keys(receipt).length !== 6 || !identifier(receipt.id) ||
      !positiveRevision(receipt.revision) || !isSavedDigest(receipt.savedDigest) || !validActor(receipt.actor) ||
      typeof receipt.reportedAt !== 'string' || !Number.isFinite(Date.parse(receipt.reportedAt)) ||
      new Date(receipt.reportedAt).toISOString() !== receipt.reportedAt) throw resultError('compilation-success-response');
  return receipt;
}

async function compilationSuccessRequest(projectId, capability, signal, request, operation) {
  if (!identifier(projectId) || !isCheckpointOwner(capability?.checkpointOwner)) {
    throw new TypeError('A verified project session is required.');
  }
  const { checkpointOwner, roomEpoch } = capability;
  const headers = { 'X-Strata-Checkpoint-Owner': checkpointOwner };
  const path = '/api/latex/projects/' + encodeURIComponent(projectId) + '/compilation-success';
  if (operation && (!identifier(operation.id) || !identifier(roomEpoch) || !positiveRevision(operation.revision) ||
      !isSavedDigest(operation.savedDigest))) throw new TypeError('A confirmed saved build is required.');
  const response = await accountApiRequest(request, path, { signal, headers, ...(operation && {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': operation.id },
    body: JSON.stringify({ revision: operation.revision, savedDigest: operation.savedDigest, roomEpoch }),
  }) });
  const body = await response.json().catch(() => null);
  if (response.status !== 200 && !(operation && response.status === 201)) {
    throw resultError(identifier(body?.error) ? body.error : 'compilation-success-request', response.status);
  }
  const receipt = readReceipt(body, projectId, !operation);
  if (operation && (receipt.revision !== operation.revision || receipt.savedDigest !== operation.savedDigest)) {
    throw resultError('compilation-success-response');
  }
  return receipt;
}

export function readProjectCompilationSuccess(projectId, capability, { signal, request = fetch } = {}) {
  return compilationSuccessRequest(projectId, capability, signal, request);
}

export async function postProjectCompilationSuccess(projectId, capability, operation, { signal, request = fetch } = {}) {
  if (!operation) throw new TypeError('A confirmed saved build is required.');
  return compilationSuccessRequest(projectId, capability, signal, request, operation);
}
