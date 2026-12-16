import { address, readRange } from '../spreadsheet/cells.js';
import { isCheckpointOwner, isSavedDigest } from './accountCheckpoint.js';
import { accountApiRequest } from './accountEndpoint.js';
import { isSavedWorksheetEvidencePath, savedWorksheetProjectEditors, savedWorksheetTeamEvidenceMediaType } from './savedWorksheetEvidence.js';

export const savedWorksheetMaxRows = 2;
export const savedWorksheetMaxColumns = 12;
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => nonnegative(value) && value > 0;
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const validAudience = value => value === undefined || value === savedWorksheetProjectEditors;
const validSavedHead = head => identifier(head?.snapshotId) && positive(head.revision);

export function savedWorksheetRange(value) {
  try {
    const { top, left, bottom, right } = readRange(value);
    if (bottom - top >= savedWorksheetMaxRows || right - left >= savedWorksheetMaxColumns) return null;
    const first = address(top, left), last = address(bottom, right);
    return first === last ? first : first + ':' + last;
  } catch { return null; }
}

function exactSheet(sheet) {
  return nonnegative(sheet?.index) && typeof sheet.name === 'string' && sheet.name.length > 0 && sheet.name.isWellFormed();
}

function selectionMatches(result, selection) {
  return result?.path === selection.path && result.threadId === selection.threadId &&
    result.snapshotId === selection.snapshotId && result.revision === selection.revision && result.epoch === selection.epoch &&
    result.audience === selection.audience && isSavedDigest(result.sha256);
}

function receiptMatches(record, scope) {
  const { task, projectId } = scope;
  return record?.projectId === projectId && record.taskId === task.id && task.threadIds.includes(record.threadId) &&
    identifier(record.id) && record.kind === 'worksheet_range' && isSavedWorksheetEvidencePath(record.path) &&
    positive(record.revision) && exactSheet(record.sheet) && typeof record.range === 'string' &&
    savedWorksheetRange(record.range) === record.range && isSavedDigest(record.sha256) && isSavedDigest(record.projectionSha256) &&
    positive(record.cellCount) && timestamp(record.sharedAt) && record.actor?.role === 'owner' &&
    typeof record.actor.id === 'string' && typeof record.actor.displayName === 'string' &&
    validAudience(record.audience) && (record.revokedAt === undefined || timestamp(record.revokedAt));
}

function exactCells(cells, range) {
  if (!Array.isArray(cells)) return false;
  const { top, left, bottom, right } = readRange(range);
  const width = right - left + 1;
  return cells.length === width * (bottom - top + 1) && cells.every((cell, index) => {
    if (cell?.address !== address(top + Math.floor(index / width), left + index % width)) return false;
    const { value, formula, cacheStatus, type } = cell;
    if (cacheStatus === 'withheld' && (value !== undefined || formula !== undefined)) return false;
    return (value == null || typeof value === 'string' && value.isWellFormed() || typeof value === 'boolean' || Number.isFinite(value)) &&
      (formula === undefined || typeof formula === 'string' && formula.isWellFormed()) &&
      (cacheStatus === undefined || ['present', 'missing', 'withheld'].includes(cacheStatus)) &&
      (type === undefined || ['n', 's', 'b', 'd', 'e'].includes(type));
  });
}

const invalidResponse = () => new Error('The saved worksheet evidence response could not be verified.');

async function worksheetRequest(scope, suffix, { method = 'GET', body, operationId, accept, signal, request = fetch } = {}) {
  const { projectId, task, checkpointOwner } = scope;
  if (!identifier(projectId) || !positive(task?.id) || !isCheckpointOwner(checkpointOwner)) throw new TypeError('A verified task is required.');
  const path = '/api/latex/projects/' + projectId + '/ai-tasks/' + task.id + '/shared-worksheet-evidence' + suffix;
  const headers = { 'X-Strata-Checkpoint-Owner': checkpointOwner };
  if (accept) headers.Accept = accept;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (operationId) headers['Idempotency-Key'] = operationId;
  const response = await accountApiRequest(request, path, { method, headers, signal, body });
  if (!response.ok) {
    const issue = await response.json().catch(() => null);
    throw Object.assign(new Error('The saved worksheet evidence request failed.'), { status: response.status, code: issue?.error });
  }
  if (response.status !== 200 && !(method === 'POST' && response.status === 201)) throw invalidResponse();
  return response.json();
}

export async function readSavedWorksheetEvidence(scope, options) {
  const result = await worksheetRequest(scope, '', options);
  if (result?.projectId !== scope.projectId || result.taskId !== scope.task.id ||
      result.savedHead !== undefined && !validSavedHead(result.savedHead) ||
      !nonnegative(result.epoch) ||
      !Array.isArray(result.attachments) || new Set(result.attachments.map(record => record?.id)).size !== result.attachments.length ||
      result.attachments.some(record => !receiptMatches(record, scope) || record.revokedAt !== undefined)) throw invalidResponse();
  return result;
}

export async function previewSavedWorksheetEvidence(scope, selection, options) {
  const { threadId, revision, snapshotId, epoch, path, sheetIndex, range, audience } = selection;
  if (!scope.task.threadIds.includes(threadId) || !positive(revision) || !identifier(snapshotId) || !nonnegative(epoch) ||
      !isSavedWorksheetEvidencePath(path) || !validAudience(audience) || (range !== undefined || sheetIndex !== undefined) &&
      (!nonnegative(sheetIndex) || typeof range !== 'string' || savedWorksheetRange(range) !== range)) {
    throw new TypeError('A saved worksheet selection is required.');
  }
  const result = await worksheetRequest(scope, '/preview', { ...options, method: 'POST', body: JSON.stringify(selection) });
  if (!selectionMatches(result, selection)) throw invalidResponse();
  if (range === undefined) {
    if (!Array.isArray(result.sheets) || !result.sheets.every(exactSheet) ||
        new Set(result.sheets.map(({ index }) => index)).size !== result.sheets.length) throw invalidResponse();
  } else if (!exactSheet(result.sheet) || result.sheet.index !== sheetIndex || result.range !== range ||
      !isSavedDigest(result.projectionSha256) || !exactCells(result.cells, range)) throw invalidResponse();
  return result;
}

export function savedWorksheetEvidenceAction(preview) {
  const { threadId, revision, snapshotId, epoch, path, sha256, sheet, range, projectionSha256, audience } = preview;
  if (!validAudience(audience)) throw new TypeError('A valid worksheet sharing audience is required.');
  return { threadId, revision, snapshotId, epoch, path, sha256, sheetIndex: sheet.index, range, projectionSha256,
    ...(audience === savedWorksheetProjectEditors && { audience }) };
}

export async function shareSavedWorksheetEvidence(scope, operation, preview, options) {
  if (!identifier(operation?.id) || operation.body !== JSON.stringify(savedWorksheetEvidenceAction(preview))) {
    throw new TypeError('An exact worksheet preview is required.');
  }
  const { receipt } = await worksheetRequest(scope, '', { ...options, method: 'POST', operationId: operation.id, body: operation.body });
  if (!receiptMatches(receipt, scope) || receipt.path !== preview.path || receipt.threadId !== preview.threadId ||
      receipt.revision !== preview.revision || receipt.sha256 !== preview.sha256 || receipt.range !== preview.range ||
      receipt.audience !== preview.audience ||
      receipt.sheet.index !== preview.sheet.index || receipt.sheet.name !== preview.sheet.name ||
      receipt.projectionSha256 !== preview.projectionSha256 || receipt.cellCount !== preview.cells.length) throw invalidResponse();
  return receipt;
}

function teamReceipt(record, scope) {
  if (!receiptMatches(record, scope) || record.revokedAt !== undefined ||
      record.audience !== savedWorksheetProjectEditors || !identifier(record.snapshotId)) throw invalidResponse();
  const { id, projectId, taskId, threadId, kind, path, snapshotId, revision, sheet, range, sha256,
    projectionSha256, cellCount, actor, audience, sharedAt } = record;
  const { top, left, bottom, right } = readRange(range);
  if (cellCount !== (bottom - top + 1) * (right - left + 1)) throw invalidResponse();
  return { id, projectId, taskId, threadId, kind, path, snapshotId, revision, sheet: { index: sheet.index, name: sheet.name },
    range, sha256, projectionSha256, cellCount, actor: { id: actor.id, role: actor.role, displayName: actor.displayName }, audience, sharedAt };
}

export async function readTeamSavedWorksheetEvidence(scope, { signal, request } = {}) {
  const result = await worksheetRequest(scope, '', { accept: savedWorksheetTeamEvidenceMediaType, signal, request });
  if (!Array.isArray(result?.attachments)) throw invalidResponse();
  const attachments = result.attachments.map(record => teamReceipt(record, scope));
  if (new Set(attachments.map(record => record.id)).size !== attachments.length) throw invalidResponse();
  return { attachments };
}

export async function readTeamSavedWorksheetEvidenceItem(scope, id, { signal, request } = {}) {
  if (!identifier(id)) throw new TypeError('A worksheet evidence receipt is required.');
  const result = await worksheetRequest(scope, '/' + id, { accept: savedWorksheetTeamEvidenceMediaType, signal, request });
  const receipt = teamReceipt(result?.receipt, scope);
  const { savedHead } = result;
  if (receipt.id !== id || !exactCells(result.cells, receipt.range) ||
      savedHead !== undefined && !validSavedHead(savedHead)) throw invalidResponse();
  const cells = result.cells.map(({ address, value, formula, cacheStatus, type }) => ({ address,
    ...(value !== undefined && { value }), ...(formula !== undefined && { formula }),
    ...(cacheStatus !== undefined && { cacheStatus }), ...(type !== undefined && { type }) }));
  return { receipt, cells, ...(savedHead && { savedHead: { snapshotId: savedHead.snapshotId, revision: savedHead.revision } }) };
}

export async function revokeSavedWorksheetEvidence(scope, id, options) {
  if (!identifier(id)) throw new TypeError('A worksheet evidence receipt is required.');
  const result = await worksheetRequest(scope, '/' + id, { ...options, method: 'DELETE' });
  if (result?.id !== id || !timestamp(result.revokedAt)) throw invalidResponse();
  return result;
}
