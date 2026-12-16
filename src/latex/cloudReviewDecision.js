import { normalizeReviewReplyConclusion } from './structuredReviewReply.js';

const decisionKeys = ['type', 'taskId', 'threadId', 'expectedRevision', 'topic', 'throughEventId',
  'previousDecisionId', 'outcome', 'selectedReplyId', 'pointIndex', 'reason'];
const receiptKeys = decisionKeys.filter((key) => key !== 'type' && key !== 'threadId' && key !== 'expectedRevision');
const controls = /[\p{Bidi_Control}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

export const reviewDecisionReasonLimit = 1000;
export const defaultReviewTopic = 'discussion';

function id(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function cleanText(value, limit) {
  return typeof value === 'string' && value.length <= limit && value.isWellFormed() &&
    !controls.test(value) && value.trim() || null;
}

export function normalizedClaim(value) {
  return value.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

export function reviewTopic(value) {
  const label = cleanText(value, 120);
  if (!label || /[\r\n\t]/u.test(label)) return null;
  const topic = label.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
  return topic.length > 0 && topic.length <= 120 ? topic : null;
}

export function normalizeReviewDecision(action) {
  if (!action || Array.isArray(action) || Object.keys(action).some((key) => !decisionKeys.includes(key)) ||
      action.type !== 'decide' || !id(action.taskId) || !id(action.threadId) ||
      !id(action.expectedRevision) || !id(action.throughEventId) ||
      !(action.previousDecisionId === 0 || id(action.previousDecisionId))) return null;
  const { taskId, threadId, expectedRevision, throughEventId, previousDecisionId, outcome } = action;
  const topic = reviewTopic(action.topic);
  if (!topic) return null;
  const base = { type: 'decide', taskId, threadId, expectedRevision, topic, throughEventId, previousDecisionId, outcome };
  if (outcome === 'custom') {
    const reason = cleanText(action.reason, reviewDecisionReasonLimit);
    return reason && action.selectedReplyId === undefined && action.pointIndex === undefined ? { ...base, reason } : null;
  }
  if (outcome !== 'select' || !id(action.selectedReplyId) || action.selectedReplyId > throughEventId ||
      !Number.isSafeInteger(action.pointIndex) || action.pointIndex < 0 || action.pointIndex > 31 ||
      action.reason !== undefined) return null;
  return { ...base, selectedReplyId: action.selectedReplyId, pointIndex: action.pointIndex };
}

export function sameDecisionTopic(a, b) {
  return a.threadId === b.threadId && a.taskId === b.taskId &&
    a.expectedRevision === b.expectedRevision && a.topic === b.topic;
}

// Local notes are not queued writes. A successful choice or a late receipt
// for another draft must not consume the author's unsubmitted words.
export function remainingDecisionDrafts(drafts, action, receipt) {
  if (!drafts?.length || action.type !== 'decide' || action.outcome !== 'custom' ||
      !matchesReviewDecisionReceipt(receipt, action)) return drafts;
  return drafts.filter(item => !sameDecisionTopic(item, action) || item.reason.trim() !== action.reason ||
    item.previousDecisionId !== action.previousDecisionId || item.throughEventId !== action.throughEventId);
}

export function reviewDecisionReceipt(action) {
  const { type: _type, threadId: _thread, expectedRevision: _revision, ...receipt } = action;
  return receipt;
}

export function matchesReviewDecisionReceipt(event, action) {
  const decision = normalizeReviewDecision(action);
  const receipt = event?.reviewDecision;
  if (!decision || !receipt || Array.isArray(receipt) || event.type !== 'reply' || event.actor?.kind !== undefined ||
      event.actor?.role === 'commenter' || event.threadId !== decision.threadId || event.revision !== decision.expectedRevision ||
      !(decision.throughEventId < event.id && decision.previousDecisionId < event.id) ||
      (decision.outcome === 'custom' && event.body !== decision.reason)) return false;
  const expected = reviewDecisionReceipt(decision);
  return Object.keys(receipt).length === Object.keys(expected).length &&
    Object.keys(expected).every((key) => receipt[key] === expected[key]);
}

function validUnselectedOptions(options, decision) {
  if (options === undefined) return true;
  if (decision?.outcome !== 'select' || !Array.isArray(options) || !options.length) return false;
  const seen = new Set();
  for (const item of options) {
    if (!id(item?.replyId) || item.replyId > decision.throughEventId || item.replyId === decision.selectedReplyId ||
        !Number.isInteger(item.pointIndex) || item.pointIndex < 0 || item.pointIndex > 31 || seen.has(item.replyId)) return false;
    seen.add(item.replyId);
  }
  return true;
}

export function validReviewDecisionEvent(event) {
  const receipt = event?.reviewDecision;
  return receipt && validUnselectedOptions(event.unselectedOptions, receipt) && Object.keys(receipt).every((key) => receiptKeys.includes(key)) &&
    matchesReviewDecisionReceipt(event, { type: 'decide', threadId: event.threadId, expectedRevision: event.revision, ...receipt });
}

export function reviewPointOption(event, pointIndex, topic) {
  const point = event.structuredReply?.points?.[pointIndex];
  const option = cleanText(point?.option, 400);
  return option && reviewTopic(point.topic) === topic ? option : null;
}

// A follow-up replaces the named topics it covers. A reply without any
// named points resets the writer's prior options, including a summary alone.
// The author dashboard and the decision transaction use the same rule.
export function reviewTopicUpdates(reply) {
  const updates = new Map();
  for (const [pointIndex, point] of (reply.structuredReply?.points ?? []).entries()) {
    const topic = reviewTopic(point.topic);
    if (topic) updates.set(topic, { point, pointIndex, reply, option: reviewPointOption(reply, pointIndex, topic) });
  }
  return updates;
}

// Input is the chronological, verified writer log for ONE task, thread and
// revision through the author's snapshot. A comment or a vote is not a choice.
export function selectedReviewOption(replies, { topic, selectedReplyId, pointIndex }) {
  const live = new Map();
  for (const reply of replies) {
    const author = reviewWriterIdentity(reply.actor);
    if (!author) continue;
    const updates = reviewTopicUpdates(reply);
    const entry = updates.get(topic);
    if (entry?.option) live.set(author, entry);
    else if (!updates.size || entry) live.delete(author);
  }
  const entries = [...live.values()];
  const selected = entries.find(item => item.reply.id === selectedReplyId && item.pointIndex === pointIndex);
  if (!selected) return null;
  const text = normalizedClaim(selected.option);
  const unselectedOptions = entries.filter(item => normalizedClaim(item.option) !== text)
    .map(item => ({ replyId: item.reply.id, pointIndex: item.pointIndex }));
  return { body: selected.option, unselectedOptions };
}

export function unselectedReviewOptions(decision, repliesById) {
  if (!decision.unselectedOptions?.length) return [];
  const { taskId, topic } = decision.reviewDecision;
  return decision.unselectedOptions.flatMap(({ replyId, pointIndex }) => {
    const reply = repliesById.get(replyId);
    if (reply?.actor?.kind !== 'ai' || reply.assistantTaskId !== taskId || reply.threadId !== decision.threadId ||
        reply.revision !== decision.revision) return [];
    const option = reviewPointOption(reply, pointIndex, topic);
    return option ? [{ reply, option }] : [];
  });
}

export function reviewWriterIdentity(actor) {
  if (!actor?.id) return null;
  const { id, mcpClient } = actor;
  return JSON.stringify(mcpClient ? [id, mcpClient.kind, mcpClient.name] : [id]);
}

function replyIdentity(reply) {
  return reply.actor?.id && (reply.actor.mcpClient || reply.conclusion)
    ? reviewWriterIdentity(reply.actor)
    : reply.replyAuthorId ?? null;
}

// Preserve the precise statement a reviewer endorsed, even after its author
// posts a correction. Never infer a reference from names or nearby messages.
export function reviewEndorsements(thread) {
  const references = new Map();
  if (!thread.replies.some(reply => reply.agreesWithReplyId !== undefined || reply.disagreesWithReplyId !== undefined)) return references;
  const byId = new Map();
  const latest = new Map();
  for (const reply of thread.replies) {
    const writer = replyIdentity(reply);
    if (reply.actor?.kind !== 'ai' || !writer || reply.threadId !== thread.id ||
        !id(reply.assistantTaskId) || !id(reply.revision) || !id(reply.id)) continue;
    const scope = JSON.stringify([reply.assistantTaskId, reply.revision, writer]);
    byId.set(reply.id, { reply, scope });
    latest.set(scope, Math.max(reply.id, latest.get(scope) ?? 0));
  }
  for (const { reply, scope } of byId.values()) {
    const ref = reply.agreesWithReplyId ?? reply.disagreesWithReplyId;
    if (!ref || ref >= reply.id || !normalizeReviewReplyConclusion(reply)) continue;
    const original = byId.get(ref);
    if (!original || original.scope === scope || original.reply.assistantTaskId !== reply.assistantTaskId ||
        original.reply.revision !== reply.revision || !normalizeReviewReplyConclusion(original.reply)) continue;
    references.set(reply.id, { target: original.reply, earlier: latest.get(original.scope) > ref });
  }
  return references;
}

function fullConclusionAgreement(reviewers) {
  const replies = reviewers.filter((reply) => normalizeReviewReplyConclusion(reply));
  if (replies.length < 2 || replies.length !== reviewers.length) return null;
  const active = new Map(replies.map(reply => [reply.id, reply]));
  const endorsed = new Set(replies.filter(({ position, id, agreesWithReplyId }) =>
    position === 'agree' && agreesWithReplyId < id).map(({ agreesWithReplyId }) => agreesWithReplyId));
  const claims = replies.map(({ id, position, conclusion, agreesWithReplyId }) => {
    if (position === 'agree') {
      return agreesWithReplyId === undefined ? conclusion : agreesWithReplyId < id && active.get(agreesWithReplyId)?.conclusion;
    }
    return position === undefined && endorsed.has(id) ? conclusion : null;
  });
  return claims[0] && claims.every(claim => claim && normalizedClaim(claim) === normalizedClaim(claims[0])) ? claims[0] : null;
}

export function buildReviewOverview(thread, revision) {
  if (!id(revision)) return null;
  const groups = new Map();
  const replies = (thread.replies ?? []).filter((reply) =>
    reply.actor?.kind === 'ai' && reply.revision === revision && id(reply.assistantTaskId) && replyIdentity(reply));
  for (const reply of replies) {
    const taskId = reply.assistantTaskId;
    const group = groups.get(taskId) ?? { taskId, throughEventId: 0, reviewers: new Map(), topics: new Map() };
    const reviewer = replyIdentity(reply);
    group.throughEventId = Math.max(group.throughEventId, reply.id);
    group.reviewers.set(reviewer, reply);
    const updates = reviewTopicUpdates(reply);
    if (!updates.size) for (const issue of group.topics.values()) issue.entries.delete(reviewer);
    for (const [topic, entry] of updates) {
      const current = group.topics.get(topic) ?? { topic, label: entry.point.topic, entries: new Map() };
      current.entries.set(reviewer, entry);
      group.topics.set(topic, current);
    }
    groups.set(taskId, group);
  }
  const group = [...groups.values()].filter((entry) => entry.reviewers.size > 1)
    .sort((a, b) => b.throughEventId - a.throughEventId)[0];
  if (!group) return null;
  const reviewers = [...group.reviewers.values()];
  const conclusion = fullConclusionAgreement(reviewers);
  const shared = conclusion ? [{ topic: defaultReviewTopic, text: conclusion }] : [];
  const choices = [];
  for (const issue of group.topics.values()) {
    if (issue.entries.size < 2) continue;
    const entries = [...issue.entries.values()];
    const claim = normalizedClaim(entries[0].point.text);
    if (entries.length === reviewers.length && claim && (!conclusion || issue.topic !== defaultReviewTopic) &&
        entries.every(({ point }) => point.stance === 'agree' && normalizedClaim(point.text) === claim)) {
      shared.push({ topic: issue.topic, text: entries[0].point.text });
    }
    const options = new Map();
    for (const entry of entries) {
      if (entry.option) {
        const key = normalizedClaim(entry.option);
        const previous = options.get(key);
        if (previous) previous.authors.push(entry.reply);
        else options.set(key, { ...entry, authors: [entry.reply] });
      }
    }
    if (options.size > 1) {
      choices.push({ topic: issue.topic, label: issue.label, options: [...options.values()] });
    }
  }
  // A later reply may remove the last alternative. The author's recorded
  // decision remains part of this task and is needed to confirm any revision.
  const decisions = new Map();
  for (const reply of thread.replies) {
    const decision = reply.reviewDecision;
    if (decision?.taskId === group.taskId && reply.revision === revision) {
      decisions.set(decision.topic, reply);
    }
  }
  const topicLabels = new Map([...group.topics].map(([topic, issue]) => [topic, issue.label]));
  return { taskId: group.taskId, throughEventId: group.throughEventId, reviewers, shared, choices, decisions, topicLabels };
}
