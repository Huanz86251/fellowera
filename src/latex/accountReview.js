import { accountApiRead, readAccountJson } from '../shared/account-retry.js';
import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountApiRequest, commenterReviewAccept, mcpActivityAdoptionAccept, mcpActivityApprovalAccept } from './accountEndpoint.js';
import { proposalAuthorship, proposalDisplayName, validAiTaskSourcePath, validTaskActor } from './accountAiTasks.js';
import { validReviewHostIdentity } from './taskHostConnection.js';
import { matchesReviewDecisionReceipt, validReviewDecisionEvent } from './cloudReviewDecision.js';
import { isReviewAudienceId, isReviewEventId, journalAudienceId, reviewCapacityResolutionAccept, reviewEventLimit,
  withdrawalAudienceId } from './cloudReviewAudience.js';
import { extendedMcpReadActivityAccept, savedManuscriptReadLimits } from './savedManuscriptReadLimits.js';
import { normalizeReviewReplyConclusion, normalizeStructuredReviewReply } from './structuredReviewReply.js';

const pageLimit = 100;
const reviewTypes = new Set(['thread', 'reply', 'resolve', 'reopen']);
const reviewAuthorRoles = new Set(['owner', 'editor', 'commenter']);
const compileActivityStatuses = new Set(['queued', 'running', 'compiled', 'failed', 'access-ended', 'superseded', 'expired']);
const activityId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const activityApprovalReference = /^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/u;
const writeActivityLocationLimit = 8;

function reviewUrl(projectId, guestReview = false) {
  if (typeof projectId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(projectId)) {
    throw new TypeError('A valid account project ID is required.');
  }
  return '/api/latex/projects/' + encodeURIComponent(projectId) + (guestReview ? '/guest-review' : '/review');
}

const validSequence = isReviewEventId;
const validMemberId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value);

function validAnchor(anchor) {
  return typeof anchor?.path === 'string' && anchor.path.length > 0 && anchor.path.length <= 240 &&
    Number.isSafeInteger(anchor.from) && Number.isSafeInteger(anchor.to) && anchor.from >= 0 && anchor.from < anchor.to &&
    typeof anchor.quote === 'string' && anchor.quote.length === anchor.to - anchor.from && anchor.quote.length <= 2_048 &&
    anchor.start && typeof anchor.start === 'object' && anchor.end && typeof anchor.end === 'object' &&
    (anchor.sourceId === undefined || typeof anchor.sourceId === 'string' && /^\d{1,16}:\d{1,16}$/u.test(anchor.sourceId));
}

function validEventIdentity(event) {
  return Number.isSafeInteger(event?.revision) && event.revision >= 0 &&
    typeof event.committedAt === 'string' && Number.isFinite(Date.parse(event.committedAt)) &&
    validMemberId(event.actor?.id) && reviewAuthorRoles.has(event.actor.role) &&
    (event.actor.displayName === null || (typeof event.actor.displayName === 'string' && event.actor.displayName.length <= 120));
}

function validEvent(event) {
  if (!validSequence(event?.id) || !validSequence(event.threadId) || !reviewTypes.has(event.type) || !validEventIdentity(event)) return false;
  const isDiscussion = event.type === 'thread' || event.type === 'reply';
  if (event.actor.guest !== undefined && (event.actor.guest !== true || event.actor.role !== 'commenter' ||
      event.aiAccess === true || event.type === 'reply' && event.aiAccess !== undefined)) return false;
  if (event.actor.role === 'commenter' && (!isDiscussion || event.actor.kind !== undefined)) return false;
  if (isDiscussion && (typeof event.body !== 'string' || !event.body.length || event.body.length > 4_000)) return false;
  if (event.aiAccess !== undefined && (!isDiscussion || typeof event.aiAccess !== 'boolean' ||
      event.type === 'reply' && (event.actor.kind !== undefined || event.reviewDecision !== undefined))) return false;
  if ((event.reportedHostClient !== undefined || event.hostConnectionNumber !== undefined) &&
      (event.type !== 'reply' || event.actor.kind !== 'ai' || !validReviewHostIdentity(event))) return false;
  if ((event.reviewDecision !== undefined || event.unselectedOptions !== undefined) && !validReviewDecisionEvent(event)) return false;
  if (event.replyAuthorId !== undefined && (event.type !== 'reply' || event.actor.kind !== 'ai' ||
      typeof event.replyAuthorId !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(event.replyAuthorId))) return false;
  if (event.structuredReply !== undefined && (event.type !== 'reply' || event.actor.kind !== 'ai' ||
      normalizeStructuredReviewReply(event.structuredReply)?.summary !== event.body)) return false;
  const conclusion = normalizeReviewReplyConclusion(event);
  if (conclusion === null || conclusion && (event.type !== 'reply' || event.actor.kind !== 'ai' ||
      conclusion.conclusion !== event.conclusion || [conclusion.agreesWithReplyId, conclusion.disagreesWithReplyId].some(id =>
        id !== undefined && (id <= event.threadId || id >= event.id)))) return false;
  return event.type === 'thread' ? event.threadId === event.id && validAnchor(event.anchor) : event.threadId < event.id;
}

function validWithdrawals(value) {
  if (!Array.isArray(value) || value.length > reviewEventLimit) return false;
  const threads = new Set();
  for (const entry of value) {
    if (!isReviewAudienceId(entry?.aiAccessEventId, entry?.threadId) || entry.aiAccessEventId <= reviewEventLimit ||
        threads.has(entry.threadId)) return false;
    threads.add(entry.threadId);
  }
  return true;
}

function validCapacityResolution(entry) {
  return entry?.type === 'resolve-at-capacity' && Object.keys(entry).length === 5 &&
    validSequence(entry.threadId) && validEventIdentity(entry) && timestamp(entry.committedAt) &&
    entry.actor.role !== 'commenter' && Object.keys(entry.actor).length === 3 &&
    (entry.actor.displayName === null || entry.actor.displayName.isWellFormed());
}

function validCapacityResolutions(value) {
  if (!Array.isArray(value) || value.length > reviewEventLimit) return false;
  const threads = new Set();
  for (const entry of value) {
    if (!validCapacityResolution(entry) || threads.has(entry.threadId)) return false;
    threads.add(entry.threadId);
  }
  return true;
}

export function mergeCapacityResolutions(previous, incoming) {
  if (!incoming?.length) return previous;
  const byThread = new Map(previous?.map(entry => [entry.threadId, entry]));
  const known = byThread.size;
  for (const entry of incoming) {
    if (!byThread.has(entry.threadId)) byThread.set(entry.threadId, entry);
  }
  return byThread.size === known ? previous : [...byThread.values()];
}

function invalidResponse() {
  return Object.assign(new Error('The cloud review response could not be confirmed.'), { code: 'review-invalid-response' });
}

function verifiedReviewEvent(event, checkpointOwner) {
  if (event.assistantSuggestion === undefined) return event;
  const { assistantSuggestion, ...entry } = event;
  if (checkpointOwner && event.type === 'thread' && event.actor.kind === 'ai' &&
      Number.isSafeInteger(assistantSuggestion?.taskId) && assistantSuggestion.taskId > 0 &&
      assistantSuggestion.actor?.kind === 'ai' && assistantSuggestion.actor.mcpClient &&
      validTaskActor(assistantSuggestion.actor)) return event;
  return entry;
}

function sessionHeaders(checkpointOwner) {
  if (checkpointOwner === undefined) return {};
  if (!isCheckpointOwner(checkpointOwner)) throw new TypeError('A valid review session marker is required.');
  return { 'X-Strata-Checkpoint-Owner': checkpointOwner };
}

const reviewCapacityAccept = commenterReviewAccept + ', ' + reviewCapacityResolutionAccept;

function reviewResponseError(response, body) {
  const revisionHeader = response.headers.get('X-Strata-Project-Revision');
  const revision = revisionHeader === null ? NaN : Number(revisionHeader);
  return Object.assign(new Error('The cloud review request failed.'), {
    code: typeof body?.error === 'string' ? body.error : 'review-unavailable',
    status: response.status,
    ...(Number.isSafeInteger(revision) && revision >= 0 && { currentRevision: revision }),
  });
}

async function reviewRequest(path, request, options) {
  const deadline = AbortSignal.timeout(15_000);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  signal.throwIfAborted();
  const response = await accountApiRequest(request, path, { ...options, signal });
  const body = await readAccountJson(response, response.ok ? signal : options.signal).catch(error => {
    signal.throwIfAborted();
    // The activity panel can recover a broken read on reconnect. A lost
    // write receipt still needs confirmation, even if the server sent 201.
    if (options.method === 'POST' || error instanceof SyntaxError) throw invalidResponse();
    throw error;
  });
  if (!response.ok) throw reviewResponseError(response, body);
  if (response.status === 204) throw invalidResponse();
  return body;
}

function activityCapability(value, previous, checkpointOwner) {
  const enabled = value === true;
  if (value !== undefined && (!enabled || !checkpointOwner) || previous !== undefined && previous !== enabled) throw invalidResponse();
  return enabled;
}

export async function readAccountReviewFeed(projectId, after = 0, {
  signal, checkpointOwner, request = fetch, includeCapacityResolutions = false, onRetry, guestReview = false, guestActorId,
} = {}) {
  if (after !== 0 && !validSequence(after)) throw new TypeError('A valid review cursor is required.');
  if (guestReview && !isCheckpointOwner(checkpointOwner)) throw new TypeError('A guest session is required.');
  const url = reviewUrl(projectId, guestReview);
  const capacityProfile = !guestReview && includeCapacityResolutions === true && Boolean(checkpointOwner);
  const headers = { Accept: capacityProfile ? reviewCapacityAccept : commenterReviewAccept, ...sessionHeaders(checkpointOwner) };
  const events = [];
  let cursor = after;
  let aiAccessMember;
  let aiCompileActivity;
  let aiReadActivity;
  let aiActivity;
  for (;;) {
    const { response, result: page } = await accountApiRead(request, url + '?after=' + cursor, { signal, headers, onRetry })
      .catch(error => { throw error instanceof SyntaxError ? invalidResponse() : error; });
    if (!response.ok) throw reviewResponseError(response, page);
    if (!Array.isArray(page?.events) || page.events.length > pageLimit || typeof page.hasMore !== 'boolean' ||
        (page.hasMore && page.events.length !== pageLimit) || (page.commenterReviewEnabled !== undefined &&
          (page.commenterReviewEnabled !== true || !checkpointOwner))) throw invalidResponse();
    if (guestReview ? page.guestReview !== true || page.commenterReviewEnabled !== true || Object.keys(page).length !== 4
      : page.guestReview !== undefined) throw invalidResponse();
    const { aiAccessSupported, viewerMemberId, aiAccessWithdrawals } = page;
    if ((aiAccessSupported !== undefined || viewerMemberId !== undefined) &&
        (aiAccessSupported !== true || !checkpointOwner || !validMemberId(viewerMemberId)) ||
        (aiAccessWithdrawals !== undefined && (!checkpointOwner || !validWithdrawals(aiAccessWithdrawals))) ||
        aiAccessMember !== undefined && aiAccessMember !== (viewerMemberId ?? null)) throw invalidResponse();
    aiCompileActivity = activityCapability(page.aiCompileActivity, aiCompileActivity, checkpointOwner);
    aiReadActivity = activityCapability(page.aiReadActivity, aiReadActivity, checkpointOwner);
    aiActivity = activityCapability(page.aiActivity, aiActivity, checkpointOwner);
    aiAccessMember = viewerMemberId ?? null;
    for (const event of page.events) {
      if (!validEvent(event)) throw invalidResponse();
      // Guest pages omit all other authors, including team replies on these threads.
      if (guestReview) {
        guestActorId ??= event.actor.id;
        if (!event.actor.guest || event.actor.id !== guestActorId || event.id <= cursor) throw invalidResponse();
      } else if (event.id !== cursor + 1) throw invalidResponse();
      cursor = event.id;
      events.push(verifiedReviewEvent(event, checkpointOwner));
    }
    const { capacityResolutions, discussionSlots } = page;
    if (discussionSlots !== undefined && (!capacityProfile || page.hasMore || cursor >= reviewEventLimit ||
        (discussionSlots !== 0 && discussionSlots !== 1) || cursor * 2 + discussionSlots < reviewEventLimit)) throw invalidResponse();
    if (capacityResolutions !== undefined && (!capacityProfile || page.hasMore || cursor !== reviewEventLimit ||
        !validCapacityResolutions(capacityResolutions))) throw invalidResponse();
    if (!page.hasMore) return { events, commenterReviewEnabled: page.commenterReviewEnabled === true,
      ...(aiCompileActivity && { aiCompileActivity }),
      ...(aiReadActivity && { aiReadActivity }),
      ...(aiActivity && { aiActivity }),
      ...(aiAccessMember && { aiAccessSupported: true, viewerMemberId: aiAccessMember }),
      ...(aiAccessWithdrawals && { aiAccessWithdrawals }),
      ...(discussionSlots !== undefined && { discussionSlots }),
      ...(capacityResolutions !== undefined && { capacityResolutions }) };
    if (cursor === reviewEventLimit) throw invalidResponse();
  }
}

export async function readAccountReviews(projectId, after, options) {
  return (await readAccountReviewFeed(projectId, after, options)).events;
}

function timestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function validCompileActivity(entry) {
  const { id, revision, requestedAt, status, actor, completedAt } = entry ?? {};
  if (typeof id !== 'string' || !activityId.test(id) || !Number.isSafeInteger(revision) || revision < 1 ||
      !timestamp(requestedAt) || !compileActivityStatuses.has(status) || actor?.kind !== 'ai' ||
      !['owner', 'editor'].includes(actor.role) || actor.mcpClient?.kind !== 'oauth' ||
      !proposalAuthorship({ submittedBy: actor, mcpClient: actor.mcpClient }) ||
      actor.displayName !== null && proposalDisplayName(actor.displayName) !== actor.displayName) return false;
  const finished = status === 'compiled' || status === 'failed';
  return Object.keys(entry).length === (finished ? 6 : 5) && Object.keys(actor).length === 5 &&
    Object.keys(actor.mcpClient).length === 2 && (finished ? timestamp(completedAt) : completedAt === undefined);
}

function mcpActivityFieldCount(entry, versioned) {
  const { id, connectionId, connectionReference, occurredAt, actor } = entry ?? {};
  if (typeof id !== 'string' || !activityId.test(id) || !validMemberId(connectionId) || !timestamp(occurredAt) ||
      actor?.kind !== 'ai' || actor.mcpClient?.kind !== 'oauth' ||
      !proposalAuthorship({ submittedBy: actor, mcpClient: actor.mcpClient }) ||
      proposalDisplayName(actor.mcpClient.name) !== actor.mcpClient.name ||
      actor.displayName !== null && proposalDisplayName(actor.displayName) !== actor.displayName ||
      Object.keys(actor).length !== 5 || Object.keys(actor.mcpClient).length !== 2) return 0;
  const hasReference = Object.hasOwn(entry, 'connectionReference');
  if (hasReference && (typeof connectionReference !== 'string' || !activityApprovalReference.test(connectionReference))) return 0;
  const hasApproval = Object.hasOwn(entry, 'manageApproval');
  if (hasApproval && (!versioned || !hasReference || entry.manageApproval !== true)) return 0;
  return 4 + Number(hasReference) + Number(hasApproval);
}

function validActivityLines(fromLine, toLine) {
  return Number.isSafeInteger(fromLine) && fromLine >= 1 && Number.isSafeInteger(toLine) && toLine >= fromLine;
}

function validMcpReadActivity(entry, version) {
  const versioned = version > 1;
  const baseFields = mcpActivityFieldCount(entry, versioned);
  if (!baseFields) return false;
  const { status, revision, path, fromLine, toLine } = entry;
  const commonFields = baseFields + (versioned ? 2 : 1);
  if (status === 'blocked') return Object.keys(entry).length === commonFields;
  if (status !== 'read' || !Number.isSafeInteger(revision) || revision < 1 || !validAiTaskSourcePath(path)) return false;
  const hasLines = Object.hasOwn(entry, 'fromLine') || Object.hasOwn(entry, 'toLine');
  if (hasLines && (!validActivityLines(fromLine, toLine) || toLine - fromLine >= savedManuscriptReadLimits.lines)) return false;
  return Object.keys(entry).length === commonFields + (hasLines ? 4 : 2);
}

function validWriteLocation(location) {
  const { path, fromLine, toLine } = location ?? {};
  return validAiTaskSourcePath(path) && validActivityLines(fromLine, toLine) && Object.keys(location).length === 3;
}

function validActivityConfirmer(actor) {
  return validTaskActor(actor) && Object.keys(actor).length === 3 &&
    (actor.displayName === null || Boolean(actor.displayName) && proposalDisplayName(actor.displayName) === actor.displayName);
}

function validMcpActivity(entry, version) {
  if (entry?.kind === 'read') return validMcpReadActivity(entry, version);
  const adopted = entry?.kind === 'adopt';
  if (entry?.kind !== 'write' && (!adopted || version !== 3 || !validActivityConfirmer(entry.confirmedBy))) return false;
  if (!Object.hasOwn(entry, 'connectionReference')) return false;
  const baseFields = mcpActivityFieldCount(entry, true);
  if (!baseFields) return false;
  const { revision, locations } = entry;
  return Object.keys(entry).length === baseFields + 3 + Number(adopted) && Number.isSafeInteger(revision) && revision > 0 &&
    Array.isArray(locations) && locations.length <= writeActivityLocationLimit && locations.every(validWriteLocation);
}

async function readActivity(projectId, view, validateEntry, { signal, checkpointOwner, request = fetch } = {}) {
  if (!isCheckpointOwner(checkpointOwner)) throw new TypeError('A valid review session marker is required.');
  const headers = { ...sessionHeaders(checkpointOwner) };
  const unified = view === 'mcp-activity';
  if (unified) headers.Accept = [extendedMcpReadActivityAccept, mcpActivityApprovalAccept, mcpActivityAdoptionAccept].join(', ');
  if (view === 'mcp-read-activity') headers.Accept = extendedMcpReadActivityAccept;
  const result = await reviewRequest(reviewUrl(projectId) + '?view=' + view, request,
    { signal, headers });
  const { activity, version } = result ?? {};
  const supported = unified ? version === 2 || version === 3 : version === 1;
  if (!supported || result.projectId !== projectId || Object.keys(result).length !== 3 ||
      !Array.isArray(activity) || activity.length > 20 || !activity.every(entry => validateEntry(entry, version)) ||
      new Set(activity.map(({ id }) => id)).size !== activity.length) throw invalidResponse();
  return activity;
}

export function readCompileActivity(projectId, options) {
  return readActivity(projectId, 'ai-activity', validCompileActivity, options);
}

export function readMcpReadActivity(projectId, options) {
  return readActivity(projectId, 'mcp-read-activity', validMcpReadActivity, options);
}

export function readMcpActivity(projectId, options) {
  return readActivity(projectId, 'mcp-activity', validMcpActivity, options);
}

export async function readReviewedThreadLocations(projectId, { threadId, expectedRevision, checkpointOwner, signal, request = fetch } = {}) {
  if (!validSequence(threadId) || !Number.isSafeInteger(expectedRevision) || expectedRevision <= 0 || !isCheckpointOwner(checkpointOwner)) {
    throw new TypeError('A valid review thread, saved revision and session marker are required.');
  }
  const query = new URLSearchParams({ threadId: String(threadId), expectedRevision: String(expectedRevision) });
  const result = await reviewRequest(reviewUrl(projectId) + '?' + query, request, { signal, headers: sessionHeaders(checkpointOwner) });
  if (result?.threadId !== threadId || result.revision !== expectedRevision || !Array.isArray(result.replacements) ||
      result.replacements.length > 8 || !result.replacements.every(anchor => validAnchor(anchor) && anchor.sourceId) ||
      (result.sourceMarksVerified !== undefined && (result.sourceMarksVerified !== true || !result.replacements.length)) ||
      (result.replacements.length ? !Number.isSafeInteger(result.acceptedRevision) || result.acceptedRevision <= 0 ||
        result.acceptedRevision > expectedRevision : result.acceptedRevision !== undefined)) throw invalidResponse();
  return result;
}

export async function postAccountReview(projectId, operationId, action, {
  signal, checkpointOwner, request = fetch, guestReview = false, guestActorId,
} = {}) {
  if (guestReview && (!isCheckpointOwner(checkpointOwner) || !['thread', 'reply'].includes(action.type) ||
      action.aiAccess !== undefined || action.expectedAiAccessEventId !== undefined)) {
    throw new TypeError('Guest review requires a guest comment or reply.');
  }
  if (typeof operationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(operationId)) {
    throw new TypeError('A valid review operation ID is required.');
  }
  if (action.type === 'ai-access' && (!isReviewAudienceId(action.expectedAiAccessEventId, action.threadId) || typeof action.aiAccess !== 'boolean')) {
    throw new TypeError('The AI access change requires the current review event.');
  }
  const guardedReply = action.type === 'reply' && action.expectedAiAccessEventId !== undefined;
  if (guardedReply && !isReviewAudienceId(action.expectedAiAccessEventId, action.threadId)) {
    throw new TypeError('The reply requires the current AI access event.');
  }
  if ((action.type === 'ai-access' || action.aiAccess !== undefined || guardedReply) && !isCheckpointOwner(checkpointOwner)) {
    throw new TypeError('A verified review session is required to confirm AI access.');
  }
  const capacityResolution = action.type === 'resolve-at-capacity';
  if (capacityResolution && (!isCheckpointOwner(checkpointOwner) || !validSequence(action.threadId) ||
      Object.keys(action).length !== 2)) throw new TypeError('Resolving at capacity requires a verified review session and thread.');
  const event = await reviewRequest(reviewUrl(projectId, guestReview), request, {
    method: 'POST', headers: {
      Accept: capacityResolution ? reviewCapacityAccept : commenterReviewAccept,
      'Content-Type': 'application/json', 'Idempotency-Key': operationId, ...sessionHeaders(checkpointOwner),
    },
    body: JSON.stringify(action), signal,
  });
  if (guestReview ? event?.actor?.guest !== true || guestActorId && event.actor.id !== guestActorId
    : event?.actor?.guest !== undefined) throw invalidResponse();
  if (capacityResolution) {
    if (!validCapacityResolution(event) || event.threadId !== action.threadId) throw invalidResponse();
    return event;
  }
  if (action.type === 'ai-access') {
    if (event?.type === 'ai-access') {
      if (action.aiAccess !== false || event.aiAccess !== false || event.threadId !== action.threadId ||
          !validSequence(action.expectedAiAccessEventId) || event.id !== withdrawalAudienceId(action.expectedAiAccessEventId) ||
          !validEventIdentity(event) || event.actor.kind !== undefined) throw invalidResponse();
      return event;
    }
    if (!validEvent(event) || event.type !== 'reply' || event.threadId !== action.threadId || event.aiAccess !== action.aiAccess ||
        event.id <= journalAudienceId(action.expectedAiAccessEventId)) throw invalidResponse();
    return event;
  }
  if (action.type === 'decide') {
    if (!validEvent(event) || !matchesReviewDecisionReceipt(event, action)) throw invalidResponse();
    return event;
  }
  if (!validEvent(event) || event.type !== action.type || (action.threadId !== undefined && event.threadId !== action.threadId)) {
    throw invalidResponse();
  }
  if (action.body !== undefined && event.body !== action.body.trim() ||
      action.aiAccess !== undefined && event.aiAccess !== action.aiAccess ||
      action.type === 'reply' && event.aiAccess !== undefined || guardedReply && event.id <= journalAudienceId(action.expectedAiAccessEventId)) throw invalidResponse();
  if (action.type === 'thread') {
    const { path, from, to, quote, sourceId } = action.anchor;
    if (event.revision !== action.revision || event.anchor.path !== path || event.anchor.from !== from ||
        event.anchor.to !== to || event.anchor.quote !== quote || (sourceId && event.anchor.sourceId !== sourceId)) throw invalidResponse();
  }
  return event;
}
