import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountApiRequest } from './accountEndpoint.js';
import { mcpWorkspaceTextVisibilityAccept } from './mcpWorkspaceTextVisibility.js';
import { projectFileLimit, textFile } from './project.js';
import { projectPath } from './projectPaths.js';
import { isSavedImageEvidencePath } from './savedImageEvidence.js';
import { isSavedWorksheetEvidencePath, savedWorksheetVisibilityAccept } from './savedWorksheetEvidence.js';
import { isSavedPdfEvidencePath, savedPdfVisibilityAccept } from './savedPdfEvidence.js';
import { isSavedTextEvidencePath } from './savedTextEvidence.js';

const projectIdPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;

export function mcpFileVisibilityKind(path) {
  if (isSavedPdfEvidencePath(path)) return 'pdf';
  if (isSavedWorksheetEvidencePath(path)) return 'worksheet';
  if (isSavedImageEvidencePath(path)) return 'image';
  if (isSavedTextEvidencePath(path)) return 'text';
  if (typeof path !== 'string' || !path.isWellFormed() || !textFile(path)) return null;
  try { return projectPath(path) === path ? 'text' : null; } catch { return null; }
}

function unconfirmed(status, code = 'mcp-file-visibility-unavailable') {
  return Object.assign(new Error('Could not confirm AI file access.'), { status, code });
}

function validScope(projectId, checkpointOwner) {
  return typeof projectId === 'string' && projectIdPattern.test(projectId) && isCheckpointOwner(checkpointOwner);
}

export async function confirmAccountMcpFileVisibility({ projectId, checkpointOwner }, { signal, request = fetch } = {}) {
  if (!validScope(projectId, checkpointOwner)) return false;
  const deadline = AbortSignal.timeout(12_000);
  const response = await accountApiRequest(request, '/api/latex/projects/' + encodeURIComponent(projectId), {
    method: 'GET', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner },
  });
  if (response.status !== 200) return false;
  const project = await response.json().catch(() => null);
  return project?.id === projectId && project.role === 'owner' && project.sharedAccess === undefined && project.mcpFileVisibility === true;
}

function checkedVisibility(value, status) {
  const { revision, epoch, restricted, files } = value ?? {};
  if (!nonnegative(revision) || !nonnegative(epoch) || typeof restricted !== 'boolean' ||
      restricted !== (epoch > 0) || !Array.isArray(files) || files.length > projectFileLimit) throw unconfirmed(status);
  const paths = new Set();
  const entries = files.map(file => {
    if (!mcpFileVisibilityKind(file?.path) || typeof file.visible !== 'boolean' || paths.has(file.path)) throw unconfirmed(status);
    paths.add(file.path);
    return { path: file.path, visible: file.visible };
  });
  return { revision, epoch, restricted, files: entries };
}

async function visibilityRequest({ projectId, checkpointOwner }, change, { signal, request = fetch } = {}) {
  if (!validScope(projectId, checkpointOwner)) {
    throw unconfirmed(409, 'review-session-changed');
  }
  const path = '/api/latex/projects/' + encodeURIComponent(projectId) + '/mcp-file-visibility';
  const headers = { 'X-Strata-Checkpoint-Owner': checkpointOwner,
    Accept: [savedWorksheetVisibilityAccept, savedPdfVisibilityAccept, mcpWorkspaceTextVisibilityAccept].join(', ') };
  const deadline = AbortSignal.timeout(12_000);
  const response = await accountApiRequest(request, path, {
    method: change ? 'POST' : 'GET', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    headers: change ? { ...headers, 'Content-Type': 'application/json' } : headers,
    ...(change && { body: JSON.stringify(change) }),
  });
  const result = await response.json().catch(() => null);
  if (response.status !== 200) throw unconfirmed(response.status, typeof result?.error === 'string' ? result.error : undefined);
  return checkedVisibility(result, response.status);
}

export function readAccountMcpFileVisibility(scope, options) {
  return visibilityRequest(scope, null, options);
}

export async function setAccountMcpFileVisibility(scope, { path, visible, revision, epoch }, options) {
  if (!mcpFileVisibilityKind(path) || typeof visible !== 'boolean' || !nonnegative(revision) || !nonnegative(epoch)) {
    throw unconfirmed(400, 'mcp-file-visibility-input');
  }
  const updated = await visibilityRequest(scope, { path, visible, revision, epoch }, options);
  if (updated.revision !== revision || updated.epoch < epoch || !updated.files.some(file => file.path === path && file.visible === visible)) {
    throw unconfirmed(200);
  }
  return updated;
}
