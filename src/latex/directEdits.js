import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { accountApiRequest, isCheckpointOwner } from '../shared/account-api.js';
import { accountApiRead } from '../shared/account-retry.js';
import { validAiTaskSourcePath } from './accountAiTasks.js';

/** @typedef {'keep'|'reject'} DirectEditDecision */
/** @typedef {{client: number, clock: number}} RelativePositionId */
/** @typedef {{type?: RelativePositionId, item?: RelativePositionId, tname?: string, assoc?: number}} RelativePosition */
/**
 * @typedef {{id: string, role: 'owner'|'editor', displayName: string|null, kind: 'ai',
 * mcpClient: {id: string, kind: 'oauth'|'personal', name: string}}} DirectEditActor
 */
/**
 * @typedef {{id: string, revision: number, createdAt: number, path: string, before: string, after: string,
 * actor: DirectEditActor, anchor: {start: RelativePosition, end: RelativePosition, sourceId: string},
 * from: number|null, to: number|null, conflict: boolean}} DirectEdit
 */
/** @typedef {{projectId: string, revision: number, changes: DirectEdit[]}} DirectEditsFeed */
/** @typedef {{projectId: string, id: string, decision: DirectEditDecision, revision: number, replayed: boolean}} DirectEditReceipt */

const isEditId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value);
const isActorId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value);
const isOffset = value => Number.isSafeInteger(value) && value >= 0;
const isRevision = value => isOffset(value) && value > 0;
const isPositionId = id => isOffset(id?.client) && isOffset(id?.clock);
const isName = value => typeof value === 'string' && value.length <= 120 && value.isWellFormed();

function validActor(actor) {
  const client = actor?.mcpClient;
  return actor?.kind === 'ai' && (actor.role === 'owner' || actor.role === 'editor') && isActorId(actor.id) &&
    (actor.displayName === null || isName(actor.displayName)) && isActorId(client?.id) &&
    (client.kind === 'oauth' || client.kind === 'personal') && isName(client.name) && Boolean(client.name.trim());
}

function validPosition(position) {
  return position && (isPositionId(position.type) || typeof position.tname === 'string' && position.tname.length > 0) &&
    (position.item === undefined || isPositionId(position.item)) && Number.isSafeInteger(position.assoc ?? 0);
}

function validChange(change, revision) {
  const { id, createdAt, path, before, after, actor, anchor, from, to, conflict } = change ?? {};
  if (!isEditId(id) || !isRevision(change.revision) || change.revision > revision || !isOffset(createdAt) ||
      !validAiTaskSourcePath(path) || typeof before !== 'string' || typeof after !== 'string' || before === after ||
      !validActor(actor) || !validPosition(anchor?.start) || !validPosition(anchor?.end) ||
      typeof anchor.sourceId !== 'string' || !/^\d{1,16}:\d{1,16}$/u.test(anchor.sourceId) || typeof conflict !== 'boolean') return false;
  if (conflict) return from === null && to === null;
  return isOffset(from) && isOffset(to) && to - from === after.length;
}

function directEditsUrl(projectId, checkpointOwner) {
  if (typeof projectId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(projectId) || !isCheckpointOwner(checkpointOwner)) {
    throw new TypeError('A verified project and review session are required.');
  }
  return '/api/latex/projects/' + encodeURIComponent(projectId) + '/direct-edits';
}

function invalidResponse() {
  return Object.assign(new Error('The direct edit review response could not be confirmed.'), { code: 'direct-edit-invalid-response' });
}

function requestFailed(response, body) {
  return Object.assign(new Error('The direct edit review request failed.'), {
    code: typeof body?.error === 'string' ? body.error : 'direct-edit-unavailable', status: response.status,
  });
}

/** @returns {Promise<DirectEditsFeed>} */
export async function readDirectEdits(projectId, checkpointOwner, { signal, request = fetch } = {}) {
  const url = directEditsUrl(projectId, checkpointOwner);
  const { response, result } = await accountApiRead(request, url, {
    headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner }, signal,
  }).catch(error => { throw error instanceof SyntaxError ? invalidResponse() : error; });
  if (!response.ok) throw requestFailed(response, result);
  if (result?.projectId !== projectId || !isOffset(result.revision) || !Array.isArray(result.changes)) throw invalidResponse();
  const ids = new Set();
  let previous = result.revision;
  for (const change of result.changes) {
    if (!validChange(change, previous) || ids.has(change.id)) throw invalidResponse();
    ids.add(change.id);
    previous = change.revision;
  }
  return result;
}

/** @returns {Promise<DirectEditReceipt>} */
export async function decideDirectEdit(projectId, checkpointOwner, id, decision, { signal, request = fetch } = {}) {
  const url = directEditsUrl(projectId, checkpointOwner);
  if (!isEditId(id) || (decision !== 'keep' && decision !== 'reject')) throw new TypeError('A direct edit and decision are required.');
  const deadline = AbortSignal.timeout(15_000);
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
  active.throwIfAborted();
  const response = await accountApiRequest(request, url, {
    method: 'POST', headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, decision }), signal: active,
  });
  const receipt = await response.json().catch(() => null);
  active.throwIfAborted();
  if (!response.ok) throw requestFailed(response, receipt);
  if (receipt?.projectId !== projectId || receipt.id !== id || receipt.decision !== decision ||
      !isRevision(receipt.revision) || typeof receipt.replayed !== 'boolean') throw invalidResponse();
  return receipt;
}

const empty = { changes: [], revision: null, pending: null, error: null };
const neverAdmitted = () => null;
const accessLost = error => error.code === 'review-session-changed' || error.status === 401 || error.status === 403;

export function useDirectEdits({ projectId, checkpointOwner, connection, enabled, revision }) {
  const subscribe = useCallback(listener => {
    if (!connection || !enabled) return () => {};
    const stopRoom = connection.subscribe(listener);
    const stopCheckpoint = connection.checkpoint.subscribe(listener);
    return () => { stopRoom(); stopCheckpoint(); };
  }, [connection, enabled]);
  const getAdmission = useCallback(() => {
    if (!projectId || !enabled || !isCheckpointOwner(checkpointOwner) || connection?.getStatus() !== 'synced') return null;
    const { checkpoint } = connection;
    const capability = checkpoint.getCapability();
    return capability?.checkpointOwner === checkpointOwner && !checkpoint.hasSessionChanged() && !checkpoint.getHistoryIssue()
      ? capability : null;
  }, [projectId, checkpointOwner, connection, enabled]);
  const admission = useSyncExternalStore(subscribe, getAdmission, neverAdmitted);
  const scope = useMemo(() => admission && { admission, projectId, checkpointOwner, connection },
    [admission, projectId, checkpointOwner, connection]);
  const [state, setState] = useState(null);
  const operation = useRef(null);

  useEffect(() => {
    if (!scope) { setState(null); return; }
    const { admission, projectId, checkpointOwner, connection } = scope;
    const controller = new AbortController();
    const { signal } = controller;
    let feed = empty;
    let generation = 0;
    let timer;
    let reading = false;
    let queued = false;

    const current = () => !signal.aborted && getAdmission() === admission;
    function publish(patch) {
      if (!current()) return;
      feed = { ...feed, ...patch };
      setState({ scope, feed });
    }

    function discard(error) {
      publish({ ...empty, error });
      controller.abort();
    }

    // A direct write can announce both a saved head and a review change in quick succession.
    function refresh(throughRevision) {
      if (!current() || isRevision(throughRevision) && feed.revision >= throughRevision) return;
      queued = true;
      if (!reading && timer === undefined) timer = setTimeout(load, 80);
    }

    async function load() {
      timer = undefined;
      if (!current()) return;
      queued = false;
      reading = true;
      const beforeDecision = generation;
      try {
        const result = await readDirectEdits(projectId, checkpointOwner, { signal });
        if (generation === beforeDecision && result.revision >= (feed.revision ?? 0)) {
          publish({ changes: result.changes, revision: result.revision, error: null });
        }
      } catch (error) {
        if (current() && (accessLost(error) || error.status === 404)) discard(error);
        else if (generation === beforeDecision) publish({ error });
      } finally {
        reading = false;
        if (queued) refresh();
      }
    }

    async function decide(id, decision) {
      if (!current()) throw new DOMException('The direct edit review session changed.', 'AbortError');
      if (feed.pending) throw Object.assign(new Error('A direct edit decision is in progress.'), { code: 'direct-edit-pending' });
      publish({ pending: id, error: null });
      try {
        const receipt = await decideDirectEdit(projectId, checkpointOwner, id, decision, { signal });
        if (!current()) throw new DOMException('The direct edit review session changed.', 'AbortError');
        // A feed read that began before this receipt can still contain the resolved edit.
        generation++;
        publish({ changes: feed.changes.filter(change => change.id !== id) });
        refresh();
        return receipt;
      } catch (error) {
        if (current() && accessLost(error)) discard(error);
        else {
          // A missing edit can also mean the account has lost access. Confirm the feed again.
          if (error.status === 404) {
            generation++;
            publish({ changes: [], revision: null, error });
          } else publish({ error });
          if (error.status === 404 || error.status === 409) refresh();
        }
        throw error;
      } finally {
        publish({ pending: null });
      }
    }

    operation.current = { scope, refresh, decide };
    const stopReview = connection.subscribeReviewChange(eventId => {
      if (eventId === undefined) refresh();
    });
    refresh();
    return () => {
      operation.current = null;
      stopReview();
      clearTimeout(timer);
      controller.abort();
    };
  }, [scope, getAdmission]);

  useEffect(() => { operation.current?.refresh(revision); }, [scope, revision]);

  const refresh = useCallback(() => {
    if (operation.current?.scope === scope) operation.current.refresh();
  }, [scope]);
  const decide = useCallback(async (id, decision) => {
    if (operation.current?.scope !== scope) throw new DOMException('The direct edit review session changed.', 'AbortError');
    return operation.current.decide(id, decision);
  }, [scope]);
  return { ...(state?.scope === scope ? state.feed : empty), refresh, decide };
}
