import { workspaceSignInOptions } from '../app/workspaceAccount.js';
import { accountApiRead } from '../shared/account-retry.js';
import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountProjectCatalogAccept, isAccountProjectCatalogCursor } from './accountEndpoint.js';
import { readInvitationSession, readRecipientProjectCatalog } from './accountInvitations.js';
import { isLocalDraftOwner } from './accountLocalDrafts.js';
import { validAccountProject } from './accountProjectSharing.js';

const catalogPath = '/api/latex/projects';
const pageLimit = 100;

function signedCatalogHeaders(checkpointOwner) {
  return { Accept: accountProjectCatalogAccept, 'X-Strata-Checkpoint-Owner': checkpointOwner };
}

function catalogPage(catalog, after = '') {
  const { projects, hasMore, nextCursor } = catalog ?? {};
  if (!Array.isArray(projects) || projects.length > pageLimit || !projects.every(validAccountProject) || typeof hasMore !== 'boolean') {
    throw new Error('unavailable');
  }
  if (nextCursor === undefined) return { projects, hasMore };
  if (projects.some(({ id }, index) => id <= (index === 0 ? after : projects[index - 1].id)) ||
      (hasMore ? projects.length !== pageLimit || nextCursor !== projects.at(-1).id : nextCursor !== null)) {
    throw new Error('unavailable');
  }
  return { projects, hasMore, nextCursor };
}

export function pinAccountCatalogProject(catalog, project) {
  const projects = [project, ...catalog.projects.filter(({ id }) => id !== project.id)];
  return catalog.nextCursor === undefined ? projects.slice(0, pageLimit) : projects;
}

// Fetch one row beyond the first page with the same named-account scope and
// transfer controls as the paged catalogue. Never open a shared-link session.
export async function readAccountProjectRow(checkpointOwner, id, signal, onRetry) {
  if (!isCheckpointOwner(checkpointOwner) || !isAccountProjectCatalogCursor(id)) throw new TypeError('Invalid project row request.');
  const { response, result } = await accountApiRead(fetch, catalogPath + '/' + id, {
    signal, headers: signedCatalogHeaders(checkpointOwner), onRetry,
  });
  if (!response.ok) throw Object.assign(new Error('unavailable'), { status: response.status, code: result?.error });
  if (!validAccountProject(result) || result.sharedAccess || result.id !== id) throw new Error('unavailable');
  return result;
}

export async function readAccountProjectPage(checkpointOwner, after, signal, onRetry) {
  if (!isCheckpointOwner(checkpointOwner) || !isAccountProjectCatalogCursor(after)) throw new TypeError('Invalid project catalog request.');
  return readCatalogPage(checkpointOwner, after, { request: fetch, signal, onRetry });
}

export async function readAccountBackupCatalog(checkpointOwner, { signal, request = fetch } = {}) {
  if (!isCheckpointOwner(checkpointOwner)) throw new TypeError('Invalid project catalog request.');
  const projects = [];
  let after = '';
  do {
    const page = await readCatalogPage(checkpointOwner, after, { request, signal });
    projects.push(...page.projects);
    after = page.nextCursor;
  } while (after);
  return projects;
}

async function readCatalogPage(checkpointOwner, after, { request, signal, onRetry }) {
  const query = after ? '?' + new URLSearchParams({ after }) : '';
  const { response, result } = await accountApiRead(request, catalogPath + query,
    { signal, headers: signedCatalogHeaders(checkpointOwner), onRetry });
  if (!response.ok) throw Object.assign(new Error('unavailable'), { status: response.status, code: result?.error });
  const page = catalogPage(result, after);
  if (page.nextCursor === undefined) throw new Error('unavailable');
  return page;
}

export async function accountProjects(signal, previous, onRetry) {
  const { response: session, result: sessionStatus } = await accountApiRead(fetch,
    '/api/latex/auth/session?include=checkpoint-owner&recipient-invitations=1&draft-scope=1', { signal, onRetry });
  if (!session.ok) throw new Error('unavailable');
  const { signedIn, checkpointOwner, localDraftOwner, recipientInvitationsEnabled, projectQuotaAvailable } = sessionStatus;
  const signInOptions = workspaceSignInOptions(sessionStatus);
  const signedOut = { status: 'signed-out', signInOptions };
  if (signedIn === false) return signedOut;
  if (signedIn !== true || (checkpointOwner !== undefined && !isCheckpointOwner(checkpointOwner))) throw new Error('unavailable');
  const recentOwner = checkpointOwner && isLocalDraftOwner(localDraftOwner) ? localDraftOwner : checkpointOwner;

  const readInbox = Boolean(checkpointOwner) && recipientInvitationsEnabled === true;
  let catalog;
  let inboxState = { status: 'legacy' };
  if (readInbox) {
    try {
      catalog = await readRecipientProjectCatalog(checkpointOwner, signal, accountProjectCatalogAccept, onRetry);
      inboxState = catalog.recipientInvitations;
    } catch (error) {
      signal.throwIfAborted();
      if (error.status === 401) return signedOut;
      if (error.status === 403 || error.status === 409) throw error;
      inboxState = { status: 'unavailable' };
    }
  } else if (checkpointOwner && checkpointOwner === previous?.checkpointOwner && !previous.deletionEnabled) {
    return { ...previous, recentOwner, recipientInvitations: inboxState, signInOptions };
  }

  if (!catalog) {
    const { response, result } = await accountApiRead(fetch, catalogPath, {
      signal, onRetry, ...(checkpointOwner && { headers: signedCatalogHeaders(checkpointOwner) }),
    });
    if (response.status === 401) return signedOut;
    if (!response.ok) throw Object.assign(new Error('unavailable'), { status: response.status });
    catalog = result;
    // The legacy endpoint has no checkpoint requirement. A fallback after inbox failure must recheck its scope.
    if (readInbox && !Object.hasOwn(catalog ?? {}, 'nextCursor') && await readInvitationSession(signal) !== checkpointOwner) {
      throw Object.assign(new Error('review-session-changed'), { code: 'review-session-changed' });
    }
  }
  const { projects, hasMore, nextCursor } = catalogPage(catalog);
  const { creationEnabled, deletionEnabled } = catalog;
  return { status: 'ready', projects, hasMore, checkpointOwner, recentOwner, creationEnabled: creationEnabled === true,
    ...(checkpointOwner && nextCursor !== undefined && { nextCursor }),
    ...(checkpointOwner && deletionEnabled === true && { deletionEnabled: true }),
    ...(checkpointOwner && projectQuotaAvailable === true && { projectQuotaAvailable: true }),
    signInOptions, recipientInvitations: inboxState };
}
