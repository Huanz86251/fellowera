import { webLocale } from '../app/web-locales.js';
import { workspaceSignInOptions } from '../app/workspaceAccount.js';
import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountApiRequest } from './accountEndpoint.js';
import { accountApiRead, accountRetryAt } from '../shared/account-retry.js';
import { validCloudProjectTitle } from './accountProjectCreation.js';
import { validLocalId } from './project.js';
import { sha256 } from './reviewExchange.js';

const tokenPattern = /^fe_invite_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;
const identifier = /^[A-Za-z0-9_-]{1,128}$/u;
const recipientInvitationId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const invitationHash = '#project-invite=';
const invitationStatus = 'invite-status';
const standardInvitationRoles = new Set(['editor', 'viewer']);
const namedInvitationRoles = new Set([...standardInvitationRoles, 'commenter']);
const draftEncoder = new TextEncoder();

function entryPath(pathname) {
  return /^\/latex-pilot\/(?:index\.html)?$/u.test(pathname) ? '/latex-pilot/' : '/latex/';
}

function invitationSlot(pathname) {
  return 'strata.latex.project-invitation.v1' + entryPath(pathname);
}

function invitationCreationSlot() {
  return 'strata.latex.invitation-creation.v1' + entryPath(location.pathname);
}

function invitationCreationOperation(value) {
  const { email, role } = value?.body ?? {};
  if (!validLocalId(value?.id) || !namedInvitationRoles.has(role) || typeof email !== 'string' || !email.length ||
      email.length > 254 || email !== email.trim() || !email.isWellFormed() || /[\u0000-\u001F\u007F]/u.test(email)) return null;
  return { id: value.id, body: { email, role } };
}

function storedInvitationCreation(key) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw || raw.length > 1024) return null;
    const saved = JSON.parse(raw);
    const operation = invitationCreationOperation(saved?.operation);
    if (operation && typeof saved.owner === 'string' && /^[0-9a-f]{64}$/u.test(saved.owner) &&
        typeof saved.projectId === 'string' && identifier.test(saved.projectId)) {
      return { owner: saved.owner, projectId: saved.projectId, operation };
    }
  } catch { /* Page memory still works when tab storage is unavailable. */ }
  return null;
}

function removeInvitationCreation(key) {
  try { sessionStorage.removeItem(key); }
  catch { /* Tab storage is optional. */ }
}

export function clearInvitationCreationDraft() {
  removeInvitationCreation(invitationCreationSlot());
}

// The caller supplies a current owner verified by the account or room session.
export async function openInvitationCreationDraft(checkpointOwner, signal) {
  if (!isCheckpointOwner(checkpointOwner)) return null;
  const key = invitationCreationSlot();
  let owner;
  try { owner = await sha256(draftEncoder.encode(checkpointOwner)); }
  catch { return null; }
  if (signal?.aborted) return null;

  return {
    restore(projectId) {
      const saved = storedInvitationCreation(key);
      return saved?.owner === owner && saved.projectId === projectId ? saved.operation : null;
    },
    save(projectId, value) {
      const operation = invitationCreationOperation(value);
      if (!operation || !identifier.test(projectId)) return;
      try { sessionStorage.setItem(key, JSON.stringify({ owner, projectId, operation })); }
      catch { /* The shared page draft still holds the operation. */ }
    },
    clear(projectId) {
      const saved = storedInvitationCreation(key);
      if (saved?.owner === owner && (projectId === undefined || saved.projectId === projectId)) removeInvitationCreation(key);
    },
    reconcile(ownsProject = () => true) {
      const saved = storedInvitationCreation(key);
      if (saved && (saved.owner !== owner || !ownsProject(saved.projectId))) removeInvitationCreation(key);
    },
  };
}

export function projectInvitationLink(token, locale) {
  if (!tokenPattern.test(token)) throw new TypeError('Invalid project invitation.');
  const url = new URL(entryPath(location.pathname), location.origin);
  url.searchParams.set('view', 'invite');
  url.searchParams.set('lang', webLocale(locale).id);
  url.hash = invitationHash + token;
  return url.href;
}

export function readProjectInvitationFragment(hash = location.hash) {
  if (!hash.startsWith(invitationHash)) return null;
  const token = hash.slice(invitationHash.length);
  return { token: tokenPattern.test(token) ? token : null };
}

export function matchesProjectInvitationFragment(token, hash = location.hash) {
  const explicit = readProjectInvitationFragment(hash);
  return !explicit || explicit.token === token;
}

export function readProjectInvitation(url = new URL(location.href)) {
  const { hash, searchParams, pathname } = url;
  const explicit = readProjectInvitationFragment(hash);
  if (explicit) return explicit;
  // OAuth returns to the same workbench, where the initiating tab still holds the link.
  const view = searchParams.get('view');
  if (view !== null && view !== 'account' && view !== 'invite') return null;
  const unavailable = view === 'invite' && searchParams.get(invitationStatus) === 'unavailable';
  try {
    const slot = invitationSlot(pathname);
    const pending = sessionStorage.getItem(slot);
    if (tokenPattern.test(pending)) return {
      token: unavailable ? null : pending, locale: sessionStorage.getItem(slot + '.locale'), unavailable,
      accountLinkRequired: view === 'invite' && searchParams.get('account-status') === 'account-google-link-required',
    };
  } catch { /* A fresh invitation link can still be opened after sign-in. */ }
  return view === 'invite' ? { token: null, unavailable } : null;
}

export function resumeProjectInvitationLocale(url) {
  if (url.hash || url.searchParams.get('view') !== 'invite') return null;
  const saved = readProjectInvitation(url)?.locale;
  const requested = url.searchParams.get('lang');
  const locale = webLocale(saved);
  // The account callback returns the base language. Explicit localized links keep their own language.
  return locale.id === saved && locale.base === requested && locale.id !== requested ? locale : null;
}

export function retainProjectInvitation(token, locale) {
  if (!tokenPattern.test(token)) return false;
  try {
    const url = new URL(location.href);
    if (!matchesProjectInvitationFragment(token, url.hash)) return false;
    const slot = invitationSlot(url.pathname);
    if (sessionStorage.getItem(slot) !== token) sessionStorage.removeItem(slot + '.locale');
    sessionStorage.setItem(slot, token);
    try {
      sessionStorage.setItem(slot + '.locale', webLocale(url.searchParams.get('lang') ?? locale).id);
    } catch {
      // Keep the token and discard any previous locale if the new value does not fit.
      sessionStorage.removeItem(slot + '.locale');
    }
    if (url.hash.startsWith(invitationHash)) {
      url.hash = '';
      url.searchParams.delete(invitationStatus);
      if (url.searchParams.get('account-status') === 'account-google-link-required') url.searchParams.delete('account-status');
      history.replaceState(history.state, '', url);
    }
    return true;
  } catch { return false; }
}

export function clearProjectInvitation() {
  try {
    const slot = invitationSlot(location.pathname);
    sessionStorage.removeItem(slot);
    sessionStorage.removeItem(slot + '.locale');
  }
  catch { /* Storage is optional. */ }
  const url = new URL(location.href);
  if (url.hash.startsWith(invitationHash)) url.hash = '';
  if (url.searchParams.get('view') === 'invite') {
    url.searchParams.delete('view');
    url.searchParams.delete(invitationStatus);
    if (url.searchParams.get('account-status') === 'account-google-link-required') url.searchParams.delete('account-status');
  }
  if (url.href !== location.href) {
    try { history.replaceState(history.state, '', url); }
    catch { /* The browser can restrict history during navigation. */ }
  }
}

function invitationProblem(code, status) {
  return Object.assign(new Error(code), { code, status });
}

function validTime(value) {
  return Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime());
}

function validInvitation(value) {
  return value && typeof value.id === 'string' && identifier.test(value.id) &&
    typeof value.email === 'string' && value.email.length > 0 && value.email.length <= 254 && namedInvitationRoles.has(value.role) &&
    validTime(value.expiresAt) && tokenPattern.test(value.token) &&
    (value.emailSentAt === undefined || validTime(value.emailSentAt));
}

function validInvitationLabel(value) {
  return validCloudProjectTitle(value) && !/\p{Bidi_Control}/u.test(value);
}

function recipientInbox(value) {
  if (value?.version !== 1) return { status: 'legacy' };
  const { status, items, hasMore } = value;
  if (!Array.isArray(items) || items.length > 30 || typeof hasMore !== 'boolean') return { status: 'unavailable' };
  if (status === 'verification-required' && !items.length && !hasMore) return { status };
  if (status !== 'ready') return { status: 'unavailable' };
  const ids = new Set();
  const rows = [];
  for (const item of items) {
    const { id, role, expiresAt, projectTitle, inviterName } = item ?? {};
    if (typeof id !== 'string' || !recipientInvitationId.test(id) || ids.has(id) || !namedInvitationRoles.has(role) || !validTime(expiresAt)) {
      return { status: 'unavailable' };
    }
    ids.add(id);
    rows.push({ id, role, expiresAt, ...(validInvitationLabel(projectTitle) && { projectTitle }),
      ...(validInvitationLabel(inviterName) && { inviterName }) });
  }
  return { status, items: rows, hasMore };
}

function invitationPath(projectId) {
  if (!identifier.test(projectId)) throw new TypeError('Invalid invitation project.');
  return '/api/latex/projects/' + encodeURIComponent(projectId) + '/invitations';
}

async function inviteRequest(path, { checkpointOwner, signal, operationId, method = 'GET', body, expectedStatus = 200, accept, onRetry }) {
  if (!isCheckpointOwner(checkpointOwner)) throw invitationProblem('review-session-changed');
  const headers = { 'X-Strata-Checkpoint-Owner': checkpointOwner,
    ...(accept && { Accept: accept }),
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    ...(operationId === undefined ? {} : { 'Idempotency-Key': operationId }) };
  const read = method === 'GET' ? await accountApiRead(fetch, path, { signal, headers, onRetry }) : undefined;
  const response = read?.response ?? await accountApiRequest(fetch, path, {
    signal, method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.ok && response.status !== expectedStatus) throw invitationProblem('invalid-invitation-response');
  if (response.status === 204) return null;
  const result = read ? read.result : await response.json().catch(() => null);
  if (!response.ok) {
    const error = invitationProblem(typeof result?.error === 'string' ? result.error : 'invitation-unavailable', response.status);
    if (response.status === 429) {
      error.retryAt = accountRetryAt(result?.retryAfterSeconds) ?? accountRetryAt(response.headers.get('Retry-After'));
    }
    throw error;
  }
  return result;
}

export async function readInvitationSession(signal, { details = false } = {}) {
  const response = await accountApiRequest(fetch, '/api/latex/auth/session?include=checkpoint-owner', { signal });
  if (response.status === 401) return details ? { checkpointOwner: null, ...workspaceSignInOptions() } : null;
  if (!response.ok) throw invitationProblem('invitation-unavailable', response.status);
  const result = await response.json();
  if (result?.signedIn === false) return details ? { checkpointOwner: null, ...workspaceSignInOptions(result) } : null;
  if (result?.signedIn !== true || !isCheckpointOwner(result.checkpointOwner)) throw invitationProblem('review-session-changed');
  return details ? { checkpointOwner: result.checkpointOwner, ...workspaceSignInOptions(result),
    ...(result.invitationPreviewEnabled === true && { invitationPreviewEnabled: true }) } : result.checkpointOwner;
}

export async function startInvitationSignIn(token, localeId, signal) {
  if (!tokenPattern.test(token)) throw invitationProblem('invite-unavailable');
  const locale = webLocale(localeId);
  const response = await accountApiRequest(fetch, '/api/latex/auth/login', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, lang: locale.base, locale: locale.id, entry: entryPath(location.pathname) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw invitationProblem(typeof data?.error === 'string' ? data.error : 'invite-sign-in-unavailable', response.status);
  const url = typeof data?.authorizationUrl === 'string' && URL.parse(data.authorizationUrl);
  if (response.status !== 200 || !url || url.origin !== 'https://accounts.google.com' ||
      url.pathname !== '/o/oauth2/v2/auth' || url.username || url.password || url.hash || url.search.includes(token)) {
    throw invitationProblem('invite-sign-in-unavailable');
  }
  return url.href;
}

export async function readProjectInvitations(projectId, options) {
  const result = await inviteRequest(invitationPath(projectId), options);
  if (!Array.isArray(result?.invitations) || result.invitations.length > 100 || !result.invitations.every(validInvitation)) {
    throw invitationProblem('invalid-invitation-response');
  }
  const { emailEnabled: emailDeliveryEnabled, turnstileSiteKey } = workspaceSignInOptions({
    emailEnabled: result.emailDeliveryEnabled, turnstileSiteKey: result.turnstileSiteKey,
  });
  return { invitations: result.invitations, emailDeliveryEnabled, ...(turnstileSiteKey && { turnstileSiteKey }),
    ...(result.commenterInvitationsEnabled === true && { commenterInvitationsEnabled: true }) };
}

export function canIssueNamedInvitationRole(role, commenterInvitationsEnabled) {
  return standardInvitationRoles.has(role) || role === 'commenter' && commenterInvitationsEnabled === true;
}

export async function createProjectInvitation(projectId, operation, { commenterInvitationsEnabled, ...options } = {}) {
  const { id, body } = operation;
  if (!canIssueNamedInvitationRole(body?.role, commenterInvitationsEnabled)) throw invitationProblem('invite-input');
  const result = await inviteRequest(invitationPath(projectId), { ...options, method: 'POST', body, operationId: id, expectedStatus: 201 });
  if (!validInvitation(result?.invitation) || result.invitation.role !== body.role ||
      result.invitation.email.toLowerCase() !== body.email.toLowerCase()) throw invitationProblem('invalid-invitation-response');
  return result.invitation;
}

export async function revokeProjectInvitation(projectId, invitationId, options) {
  if (!identifier.test(invitationId)) throw new TypeError('Invalid invitation ID.');
  await inviteRequest(invitationPath(projectId) + '/' + encodeURIComponent(invitationId) + '/revoke', {
    ...options, method: 'POST', expectedStatus: 204,
  });
}

export async function emailProjectInvitation(projectId, invitationId, options) {
  if (!identifier.test(invitationId)) throw new TypeError('Invalid invitation ID.');
  const { challengeToken } = options;
  if (typeof challengeToken !== 'string' || !challengeToken.trim()) throw invitationProblem('account-challenge-required');
  const result = await inviteRequest(invitationPath(projectId) + '/' + encodeURIComponent(invitationId) + '/email', {
    ...options, method: 'POST', body: { locale: webLocale(options.locale).id, challengeToken },
  });
  if (!validTime(result?.sentAt)) throw invitationProblem('invalid-invitation-response');
  return { sentAt: result.sentAt, retryAt: accountRetryAt(result.mailCooldownSeconds ?? 60) };
}

export async function previewProjectInvitation(token, options) {
  if (!tokenPattern.test(token)) throw invitationProblem('invite-unavailable');
  let result;
  try {
    result = await inviteRequest('/api/latex/invitations/accept', { ...options, method: 'POST', body: { token, action: 'preview' } });
  } catch (error) {
    if (error.status === 400 && error.code === 'invite-input') return null;
    throw error;
  }
  if (!namedInvitationRoles.has(result?.role)) throw invitationProblem('invalid-invitation-response');
  const { role, projectTitle, inviterName } = result;
  return { role, ...(validInvitationLabel(projectTitle) && { projectTitle }), ...(validInvitationLabel(inviterName) && { inviterName }) };
}

async function acceptInvitation(body, options) {
  const result = await inviteRequest('/api/latex/invitations/accept', { ...options, method: 'POST', body });
  if (!result || typeof result.projectId !== 'string' || !identifier.test(result.projectId) ||
      (!namedInvitationRoles.has(result.role) && result.role !== 'owner') ||
      !['joined', 'already-member'].includes(result.status)) throw invitationProblem('invalid-invitation-response');
  return result;
}

export async function acceptProjectInvitation(token, options) {
  if (!tokenPattern.test(token)) throw invitationProblem('invite-unavailable');
  return acceptInvitation({ token }, options);
}

export async function readRecipientProjectCatalog(checkpointOwner, signal, accept, onRetry) {
  const result = await inviteRequest('/api/latex/projects?include=recipient-invitations', {
    checkpointOwner, signal, accept, onRetry,
  });
  if (!result || typeof result !== 'object') throw invitationProblem('invalid-invitation-response');
  return { ...result, recipientInvitations: recipientInbox(result.recipientInvitations) };
}

export async function acceptRecipientInvitation(invitationId, checkpointOwner, signal) {
  if (typeof invitationId !== 'string' || !recipientInvitationId.test(invitationId)) throw invitationProblem('invite-unavailable');
  const { projectId, role, status } = await acceptInvitation({ invitationId },
    { checkpointOwner, signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) });
  return { projectId, role, status };
}

export async function declineRecipientInvitations(invitationIds, checkpointOwner, signal) {
  if (!Array.isArray(invitationIds) || !invitationIds.length || invitationIds.length > 30 ||
      invitationIds.some(id => typeof id !== 'string' || !recipientInvitationId.test(id))) throw invitationProblem('invite-input');
  const result = await inviteRequest('/api/latex/invitations/accept', {
    method: 'POST', body: { action: 'decline', invitationIds }, checkpointOwner,
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  });
  if (result?.status !== 'declined') throw invitationProblem('invalid-invitation-response');
}
