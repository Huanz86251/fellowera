import { webLocale } from '../app/web-locales.js';
import { accountApiRead, accountRetryAt, readAccountJson } from '../shared/account-retry.js';
import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountApiRequest, accountApiUrl } from './accountEndpoint.js';
import { validCloudProjectTitle } from './accountProjectCreation.js';

const projects = '/api/latex/projects/';
const tokenPattern = /^fe_share_[A-Za-z0-9_-]{43}$/u;
const projectPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const shareEntryPath = /^\/(?:latex|latex-pilot)\/(?:index\.html)?$/u;

const temporaryShareReadStatuses = new Set([408, 500, 502, 503, 504]);
const roles = new Set(['owner', 'editor', 'viewer', 'commenter']);
const formats = new Set([null, 'opaque', 'yjs-v1']);

function validProject(value) {
  return value && typeof value.id === 'string' && projectPattern.test(value.id) && roles.has(value.role) &&
    Number.isSafeInteger(value.revision) && value.revision >= 0 && formats.has(value.format) &&
    (value.title === undefined || validCloudProjectTitle(value.title)) &&
    (value.committedAt === null || typeof value.committedAt === 'string' && Number.isFinite(Date.parse(value.committedAt)));
}

export function validAccountProject(value) {
  return validProject(value) && (value.role !== 'commenter' || value.sharedAccess !== true);
}

export function guestCommenterProject(value) {
  return validProject(value) && value.role === 'commenter' && value.sharedAccess === true &&
    value.guestCommenterEnabled === true && value.format === 'yjs-v1' && value.revision > 0;
}

export function projectRoleName(role, t) {
  switch (role) {
    case 'owner': return t('所有者', 'Owner');
    case 'editor': return t('编辑者', 'Editor');
    case 'viewer': return t('查看者', 'Viewer');
    case 'commenter': return t('批注者', 'Commenter');
    default: return '';
  }
}

export function canReviewNamedCommenterProject(project) {
  return project.role === 'commenter' && project.sharedAccess !== true && project.format === 'yjs-v1' && project.revision > 0;
}

function viewerCopyServiceOrigin() {
  return new URL(accountApiUrl(projects), location.origin).origin;
}

export function viewerCopyReviewOrigin(project, checkpointOwner) {
  if (!isCheckpointOwner(checkpointOwner) || !validAccountProject(project) || project.role !== 'viewer' ||
      project.format !== 'yjs-v1' || project.revision < 1) return null;
  return { projectId: project.id, serviceOrigin: viewerCopyServiceOrigin(), checkpointOwner };
}

export async function readViewerCopyReviewProject(origin, signal) {
  if (origin.serviceOrigin !== viewerCopyServiceOrigin()) return null;
  const scope = await sharingRequest('/api/latex/auth/session?include=checkpoint-owner&project=' +
    encodeURIComponent(origin.projectId), { signal });
  // A guest sharing cookie for the same project can have a different session marker.
  if (scope.signedIn !== true || scope.checkpointOwner !== origin.checkpointOwner) return null;
  const project = await readSharedProject(origin.projectId, signal);
  if (!validAccountProject(project) || project.id !== origin.projectId) throw new Error('Invalid account project.');
  return project.role === 'viewer' && project.format === 'yjs-v1' && project.revision > 0 ? project : null;
}

function projectShareFragmentToken(hash) {
  const tokens = new URLSearchParams(hash.slice(1)).getAll('project-share');
  return tokens.length === 1 && tokenPattern.test(tokens[0]) ? tokens[0] : null;
}

export function projectShareLink(token, locale) {
  if (!tokenPattern.test(token)) throw new Error('Invalid project share token.');
  const path = /^\/latex-pilot\/(?:index\.html)?$/u.test(location.pathname) ? '/latex-pilot/' : '/latex/';
  const url = new URL(path, location.origin);
  url.searchParams.set('lang', webLocale(locale).id);
  url.hash = new URLSearchParams({ 'project-share': token });
  return url.href;
}

export function readProjectShare({ fragmentOnly = false } = {}) {
  const url = new URL(location.href);
  const token = projectShareFragmentToken(url.hash);
  if (token) return { token };
  const id = url.searchParams.get('project');
  if (!fragmentOnly && url.searchParams.get('view') === 'shared' && projectPattern.test(id ?? '')) {
    return { id, ...(url.searchParams.get('guest') === 'commenter' && { guestCommenter: true }) };
  }
  return null;
}

export function pastedProjectShareToken(text) {
  const value = text.trim();
  if (tokenPattern.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.origin !== location.origin || url.username || url.password || !shareEntryPath.test(url.pathname)) return null;
    return projectShareFragmentToken(url.hash);
  } catch { return null; }
}

export function setProjectShareAddress(id, guestCommenter = false) {
  const url = new URL(location.href);
  if (new URLSearchParams(url.hash.slice(1)).has('project-share')) url.hash = '';
  if (guestCommenter) url.searchParams.set('guest', 'commenter');
  else if (url.searchParams.get('guest') === 'commenter') url.searchParams.delete('guest');
  if (id) {
    url.searchParams.set('view', 'shared');
    url.searchParams.set('project', id);
  } else if (url.searchParams.get('view') === 'shared') {
    url.searchParams.delete('view');
    url.searchParams.delete('project');
  }
  history.replaceState(history.state, '', url);
}

async function sharingRequest(path, { body, method = body ? 'POST' : 'GET', signal, checkpointOwner, operation, request = fetch, onRetry } = {}) {
  const headers = { ...(body && { 'Content-Type': 'application/json' }), ...(checkpointOwner && { 'X-Strata-Checkpoint-Owner': checkpointOwner }),
    ...(operation && { 'Idempotency-Key': operation }) };
  // A room draft owns its retry budget. A single GET must let it restart at the signed session check.
  const read = method === 'GET' && onRetry ? await accountApiRead(request, path, { signal, headers, onRetry, retryStatuses: temporaryShareReadStatuses }) : undefined;
  const requestSignal = read ? signal : signal ?? AbortSignal.timeout(12_000);
  if (method === 'GET') requestSignal?.throwIfAborted();
  const response = read?.response ?? await accountApiRequest(request, path, {
    method, signal: requestSignal, headers,
    ...(body && { body: JSON.stringify(body) }),
  });
  const receivedAt = Date.now();
  let result;
  if (read) result = read.result;
  else if (method === 'GET') result = await readAccountJson(response, requestSignal, { invalidAsNull: true });
  else if (response.status !== 204) result = await response.json().catch(() => null);
  if (response.status === 204) return null;
  if (!response.ok || !result) {
    const code = result?.error ?? 'share-unavailable';
    const retryAt = response.status === 429 && code === 'share-rate'
      ? accountRetryAt(response.headers.get('Retry-After'), receivedAt) : undefined;
    const retryAfter = method === 'GET' && response.headers.get('Retry-After');
    throw Object.assign(new Error(code), { code, status: response.status, retryAt, ...(retryAfter && { retryAfter }) });
  }
  return result;
}

export function readSharedProject(id, signal, request, checkpointOwner, onRetry) {
  if (!projectPattern.test(id ?? '')) return Promise.reject(new Error('Invalid shared project.'));
  return sharingRequest(projects + id, { signal, request, checkpointOwner, onRetry });
}

export async function readGuestCommenterSession(id, { signal, request, checkpointOwner, onRetry } = {}) {
  const result = await sharingRequest('/api/latex/auth/session?include=checkpoint-owner&project=' +
    encodeURIComponent(id) + '&guest=commenter', { signal, request, checkpointOwner, onRetry });
  if (result.signedIn !== true || result.guestCommenterEnabled !== true || !isCheckpointOwner(result.checkpointOwner) ||
      (checkpointOwner !== undefined && result.checkpointOwner !== checkpointOwner)) {
    throw Object.assign(new Error('Guest session changed.'), { code: 'review-session-changed' });
  }
  return result.checkpointOwner;
}

export async function readGuestCommenterProject(id, { signal, request, checkpointOwner, onRetry } = {}) {
  if (!projectPattern.test(id ?? '') || !isCheckpointOwner(checkpointOwner)) throw new TypeError('A guest project and session are required.');
  const project = await sharingRequest(projects + id + '?guest=commenter', { signal, request, checkpointOwner, onRetry });
  if (!guestCommenterProject(project) || project.id !== id) {
    throw Object.assign(new Error('Guest project unavailable.'), { code: 'not-authorized' });
  }
  return project;
}

export function canLeaveProject(project, checkpointOwner) {
  return isCheckpointOwner(checkpointOwner) && project.sharedAccess !== true &&
    ['editor', 'viewer', 'commenter'].includes(project.role) && isCheckpointOwner(project.leaveId);
}

export async function leaveSharedProject(project, checkpointOwner, signal) {
  if (!canLeaveProject(project, checkpointOwner) || !projectPattern.test(project.id)) throw new TypeError('A named membership is required.');
  const result = await sharingRequest(projects + project.id + '/membership', {
    checkpointOwner, body: { action: 'leave', membershipId: project.leaveId }, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (result !== null) throw new Error('Unconfirmed project departure.');
}

export function projectTransferRequest(id, checkpointOwner, signal, body) {
  if (!projectPattern.test(id) || !isCheckpointOwner(checkpointOwner)) throw new TypeError('A signed project is required.');
  return sharingRequest(projects + id + '/transfer', { checkpointOwner, body, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
}

export async function projectAppsRequest(id, checkpointOwner, signal, body) {
  if (!projectPattern.test(id) || !isCheckpointOwner(checkpointOwner)) throw new TypeError('A signed project is required.');
  const result = await sharingRequest(projects + id + '/mcp-connections', {
    checkpointOwner, body, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (result?.projectId !== id || !['owner', 'editor', 'viewer'].includes(result.role) || !Array.isArray(result.apps) ||
      !result.apps.every(app => app?.id && typeof app.name === 'string' && (result.role === 'owner' || app.mine === true) &&
        ['edit', 'comment'].includes(app.ownerMode) && ['edit', 'comment'].includes(app.memberMode))) {
    throw new TypeError('Invalid project connection listing.');
  }
  return result;
}

export function readProjectSharing(id, options) {
  return sharingRequest(projects + id + '/sharing', options);
}

export function createProjectShare(id, input, options) {
  return sharingRequest(projects + id + '/sharing', { ...options, body: input });
}

export function revokeProjectShare(id, link, options) {
  return sharingRequest(projects + id + '/sharing/' + link, { ...options, method: 'DELETE' });
}

export function removeProjectMember(id, removalId, options) {
  return sharingRequest(projects + id + '/sharing/members/' + removalId, { ...options, method: 'DELETE' });
}

export function updateProjectMemberRole(id, removalId, role, options) {
  if (!projectPattern.test(id) || !isCheckpointOwner(removalId) || !['viewer', 'commenter', 'editor'].includes(role)) {
    return Promise.reject(new TypeError('Invalid project member role update.'));
  }
  return sharingRequest(projects + id + '/sharing/members/' + removalId, { ...options, method: 'PATCH', body: { role } });
}

export function openProjectShare(token, password, signal) {
  return sharingRequest('/api/latex/project-access/redeem', { body: { token, password },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000) });
}
