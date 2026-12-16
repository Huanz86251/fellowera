import { isCheckpointOwner } from './accountCheckpoint.js';
import { readAccountReviewFeed } from './accountReview.js';
import { isReviewEventId } from './cloudReviewAudience.js';

function isComment(event, viewerMemberId) {
  if (event.actor.id === viewerMemberId && event.actor.kind !== 'ai') return false;
  // Permission changes and recorded decisions also use the journal's reply type.
  return event.type === 'thread' ||
    (event.type === 'reply' && event.aiAccess === undefined && event.reviewDecision === undefined);
}

// One subscription per named room, independent of whether review is open.
export function watchRoomReviewNotices(connection, projectId, notify, onResolve) {
  const checkpoint = connection?.checkpoint;
  if (!checkpoint || !connection.subscribeReviewChange) {
    const noop = () => {};
    return Object.assign(noop, { acceptFeed: noop, releaseFeed: noop });
  }
  const pending = new Set();
  let identity;
  let viewer;
  let capability;
  let latest = 0;
  let timer;
  let reading;
  let panelFeed;
  let stopped = false;

  function current() {
    const proof = checkpoint.getCapability();
    if (stopped || connection.getStatus() !== 'synced' || connection.getIssue() ||
        !proof?.roomEpoch || !isCheckpointOwner(proof.checkpointOwner) ||
        checkpoint.getVerifiedCheckpointOwner() !== proof.checkpointOwner ||
        checkpoint.hasSessionChanged() || checkpoint.getHistoryIssue()) return null;
    identity ??= { owner: proof.checkpointOwner, history: proof.historyId };
    return identity.owner === proof.checkpointOwner && identity.history === proof.historyId ? proof : null;
  }

  function cancelRead() {
    clearTimeout(timer);
    timer = undefined;
    reading?.abort();
    reading = undefined;
  }

  function synchronize() {
    const next = current();
    if (next === capability) return;
    capability = next;
    panelFeed = undefined;
    pending.clear();
    cancelRead();
  }

  function schedule() {
    if (!panelFeed && !reading && pending.size && timer === undefined) timer = setTimeout(read, 80);
  }

  function consume(feed, through = 0) {
    const notices = [];
    const resolved = [];
    if (feed?.viewerMemberId && (!viewer || feed.viewerMemberId === viewer)) {
      viewer = feed.viewerMemberId;
      // Both a cumulative panel feed and an in-flight read can cover several frames.
      // Never announce journal entries without a matching notice from this room.
      if (pending.size) for (const event of feed.events) {
        if (!pending.delete(event.id)) continue;
        if (isComment(event, viewer)) notices.push(event);
        if (event.type === 'resolve') resolved.push(event.threadId);
      }
    } else if (panelFeed) pending.clear();
    for (const id of pending) if (id <= through) pending.delete(id);
    schedule();
    if (notices.length) notify(notices);
    for (const id of resolved) onResolve?.(id);
  }

  function acceptFeed(proof, viewerMemberId, events) {
    synchronize();
    if (!capability || proof !== capability) return;
    cancelRead();
    panelFeed = { viewerMemberId, events };
    consume(panelFeed);
  }

  function releaseFeed(proof) {
    synchronize();
    if (!panelFeed || proof !== capability) return;
    panelFeed = undefined;
    schedule();
  }

  async function read() {
    timer = undefined;
    synchronize();
    if (!capability || !pending.size) return;
    const controller = new AbortController();
    reading = controller;
    const through = latest;
    // Start at the first actual room notice, never the start of an older review history.
    const after = pending.values().next().value - 1;
    let feed;
    try {
      feed = await readAccountReviewFeed(projectId, after, {
        checkpointOwner: capability.checkpointOwner, signal: controller.signal,
      });
    } catch {
      // The review panel owns retries and error reporting for its authoritative feed.
    }
    if (controller.signal.aborted) return;
    synchronize();
    if (reading !== controller) return;
    reading = undefined;
    consume(feed, through);
  }

  synchronize();
  const unsubscribeRoom = connection.subscribe(synchronize);
  const unsubscribeProof = checkpoint.subscribe(synchronize);
  const unsubscribeReview = connection.subscribeReviewChange(id => {
    if (!isReviewEventId(id) || id <= latest) return;
    synchronize();
    if (!capability) return;
    latest = id;
    pending.add(id);
    if (panelFeed) consume(panelFeed);
    else schedule();
  });
  function dispose() {
    if (stopped) return;
    stopped = true;
    unsubscribeReview();
    unsubscribeProof();
    unsubscribeRoom();
    synchronize();
  }
  return Object.assign(dispose, { acceptFeed, releaseFeed });
}
