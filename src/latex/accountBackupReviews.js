import { proposalAuthorship, proposalDisplayName, validAiTaskSourcePath } from './accountAiTasks.js';
import { isCheckpointOwner } from './accountCheckpoint.js';
import { readAccountReviewFeed } from './accountReview.js';
import { reviewEventLimit } from './cloudReviewAudience.js';

function unconfirmedReview() {
  return Object.assign(new Error('The project review backup could not be confirmed.'), { code: 'review-invalid-response' });
}

function attribution({ actor, assistantSuggestion, committedAt }) {
  const writer = assistantSuggestion?.actor ?? actor;
  const { displayName, role, kind } = writer;
  const authorship = kind === 'ai' && proposalAuthorship({ submittedBy: writer, mcpClient: writer.mcpClient });
  return { committedAt, author: {
    displayName: proposalDisplayName(displayName) ? displayName : null,
    role,
    ...(kind === 'ai' && { kind }),
    ...(authorship && { clientName: writer.mcpClient.name }),
  } };
}

function discussionSections(sections) {
  return sections.map(({ title, text }) => ({ title, text }));
}

function discussionReply(event) {
  const { body, conclusion, position, structuredReply } = event;
  const { points, sections } = structuredReply ?? {};
  return { body, ...attribution(event),
    ...(conclusion !== undefined && { conclusion }),
    ...(position !== undefined && { position }),
    ...(points && { points: points.map(({ stance, text, topic, option, sections }) => ({
      stance, text,
      ...(topic !== undefined && { topic }),
      ...(option !== undefined && { option }),
      ...(sections && { sections: discussionSections(sections) }),
    })) }),
    ...(sections && { sections: discussionSections(sections) }),
  };
}

// The account backup caller checks project ownership around the export. The review
// endpoint binds every page to that session and returns its named member projection.
export async function readAccountBackupReviews(projectId, checkpointOwner, { signal, request = fetch } = {}) {
  if (!isCheckpointOwner(checkpointOwner)) throw new TypeError('A valid review session marker is required.');
  let lastCursor = 0;
  const { events, aiAccessSupported, capacityResolutions } = await readAccountReviewFeed(projectId, 0, {
    signal, checkpointOwner, includeCapacityResolutions: true,
    request(url, init) {
      lastCursor = Number(new URL(url, 'https://review.invalid').searchParams.get('after'));
      return request(url, init);
    },
  });
  signal?.throwIfAborted();
  if (!aiAccessSupported || (lastCursor > 0 && events.length === lastCursor) ||
      (events.length === reviewEventLimit && capacityResolutions === undefined)) throw unconfirmedReview();

  const threads = new Map();
  for (const event of events) {
    if (event.type === 'thread') {
      const { path, from, to, quote } = event.anchor;
      if (!validAiTaskSourcePath(path)) throw unconfirmedReview();
      threads.set(event.id, { body: event.body, ...attribution(event),
        source: { path, revision: event.revision, from, to, quote }, status: 'open', replies: [] });
      continue;
    }
    const thread = threads.get(event.threadId);
    if (!thread) throw unconfirmedReview();
    if (event.type === 'reply') {
      // The journal represents permission changes as replies carrying aiAccess.
      if (event.aiAccess === undefined) thread.replies.push(discussionReply(event));
    } else {
      thread.status = event.type === 'resolve' ? 'resolved' : 'open';
      thread.lastStateChange = attribution(event);
    }
  }
  for (const receipt of capacityResolutions ?? []) {
    const thread = threads.get(receipt.threadId);
    if (!thread || thread.status === 'resolved') throw unconfirmedReview();
    thread.status = 'resolved';
    thread.lastStateChange = attribution(receipt);
  }
  return { threads: [...threads.values()].reverse() };
}
