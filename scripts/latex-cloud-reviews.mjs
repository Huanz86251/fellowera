import { projectFiles } from '../src/latex/projectFiles.js';
import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { isReviewAudienceId, isReviewEventId, reviewEventLimit, withdrawalAudienceId } from '../src/latex/cloudReviewAudience.js';
import { projectPath } from '../src/latex/projectPaths.js';
import { resolveCloudReviewAnchor, textReviewSourceId } from '../src/latex/project.js';
import { sourceLineRange } from '../src/latex/sourceSyntax.js';
import { filterStructuredReviewReplyEvidence } from '../src/latex/structuredReviewReply.js';
import { locateUniqueSavedQuote, mcpLiteralMatches, mcpSearchDetails, mcpSearchMatchBytes, mcpSearchResponseBytes, openProjectManuscriptFile,
  validMcpSearchOffset, validMcpSearchOptions, savedManuscriptFileEntries } from './latex-account-mcp-file-context.mjs';
import { proposalAuthorship } from '../src/latex/accountAiTasks.js';
import { accountProjectMemberId } from './latex-account-sessions.mjs';
import { normalizeReviewDecision, reviewWriterIdentity } from '../src/latex/cloudReviewDecision.js';
import { prepareReviewDecisions } from './latex-cloud-review-decisions.mjs';
import { reviewEventRows } from './latex-review-archive-storage.mjs';

const pageSize = 100;
// A shared link, including fresh browser sessions, can spend at most a fifth of a journal.
const guestLinkEventLimit = Math.floor(reviewEventLimit / 5);
const ownerEventLimit = 4_000;
const ownerByteLimit = 5_000_000;
export { ownerEventLimit, ownerByteLimit };
const serviceEventLimit = 30_000;
const serviceByteLimit = 50_000_000;
const reviewClosureByteLimit = 1024;
const reviewBodyUnits = 4_000;
const mcpCommentPageSize = 20;
const mcpCommentDetailBytes = 40_960;
const mcpCommentCursor = /^([a-f0-9]{64})\.([1-9]\d{0,8})$/u;
const mcpCommentSearchRows = 24;
const mcpCommentSearchCursor = /^([a-f0-9]{64})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,3})$/u;
const reviewCapacity = new Set(['review-project-limit', 'review-owner-limit', 'review-service-limit']);
export const reviewAiAccessNotice = (event = '') => `(${event}type = 'reply' AND json_type(${event}event_frame, '$.aiAccess') IS NOT NULL)`;
const publicCommentMessage = (prefix = '') =>
  `(${prefix}type = 'thread' OR (${prefix}type = 'reply' AND ${prefix}actor_id NOT GLOB 'ai-task:*' AND NOT ${reviewAiAccessNotice(prefix)}))`;

// New ACL changes are append-only review events. Historical roots without a setting keep their prior visibility.
const aiAccessSetting = root => `setting.project_id = ${root}.project_id AND setting.thread_id = ${root}.event_id
  AND json_type(setting.event_frame, '$.aiAccess') IS NOT NULL AND setting.type IN ('thread', 'reply')`;
export function mcpReviewThreadAllowsAi(root) {
  const latestSetting = `FROM ${reviewEventRows} AS setting WHERE ${aiAccessSetting(root)} ORDER BY setting.event_id DESC LIMIT 1`;
  return `coalesce((SELECT 0 FROM latex_review_ai_withdrawals AS withdrawn
    WHERE withdrawn.project_id = ${root}.project_id AND withdrawn.thread_id = ${root}.event_id
    AND withdrawn.after_event_id >= coalesce((SELECT setting.event_id ${latestSetting}), ${root}.event_id)),
    (SELECT json_type(setting.event_frame, '$.aiAccess') = 'true' ${latestSetting}), 1)`;
}

export function mcpTaskThreadsAllowAi(task, rootRequirement = '1') {
  return `(json_array_length(${task}.waiting_task, '$.threadIds') > 0 AND NOT EXISTS (
    SELECT 1 FROM json_each(${task}.waiting_task, '$.threadIds') AS linked
    WHERE NOT EXISTS (SELECT 1 FROM ${reviewEventRows} AS root
      WHERE root.project_id = ${task}.project_id AND root.event_id = linked.value AND root.type = 'thread'
        AND ${mcpReviewThreadAllowsAi('root')} AND ${rootRequirement})
  ))`;
}
// The server records both relative positions against the original saved Y.Text.
export function mcpReviewAnchorVisible(eventSql, visibilitySql) {
  const extract = field => `json_extract(${eventSql}, '$.anchor.${field}')`;
  const kind = field => `json_type(${eventSql}, '$.anchor.${field}')`;
  const client = extract('start.type.client');
  const clock = extract('start.type.clock');
  return `(${visibilitySql} IS NULL OR (
    (${extract('path')}, ${client} || ':' || ${clock}) IN (
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(${visibilitySql}))
    AND ${kind('start.type.client')} = 'integer'
    AND ${kind('start.type.clock')} = 'integer'
    AND ${kind('end.type.client')} = 'integer'
    AND ${kind('end.type.clock')} = 'integer'
    AND ${client} = ${extract('end.type.client')}
    AND ${clock} = ${extract('end.type.clock')}
  ))`;
}
const visibleCommentRoot = `${mcpReviewThreadAllowsAi('root')} AND ${mcpReviewAnchorVisible('root.event_frame', '$visible')}`;
export const taskReviewActorId = (taskId) => 'ai-task:' + taskId;
export const mcpSuggestionOperationPrefix = 'mcp-suggest/';

function reviewUsageFull(usage, eventLimit, byteLimit, eventBytes, closesThread) {
  // A normal event can create at most one open thread. At capacity only its bounded closure can use the reserve.
  const reserve = closesThread ? eventLimit : 0;
  return usage.entries >= eventLimit + reserve || usage.bytes + eventBytes > byteLimit + reserve * reviewClosureByteLimit;
}

export function reviewEventWithoutClientIdentity({ hostConnectionNumber: _number, reportedHostClient: _client, reviewDecision: _decision, unselectedOptions: _others, ...event }) {
  return event;
}

export function projectReviewReplyDetails(projectId, event, { writer, structuredReply, replyConclusion }, visible) {
  const number = event.hostConnectionNumber;
  const replyAuthorId = typeof writer?.id === 'string' && Number.isSafeInteger(number) && number > 0 &&
    createHash('sha256').update(JSON.stringify(['fellow/latex/review-reply-author/v1', projectId, writer.id, number])).digest('base64url');
  return { ...(replyAuthorId && { replyAuthorId }), ...replyConclusion, ...(structuredReply && {
    structuredReply: visible ? filterStructuredReviewReplyEvidence(structuredReply, visible) : structuredReply,
  }) };
}

export const reviewSchema = `
  CREATE TABLE IF NOT EXISTS latex_review_events (
    project_id TEXT NOT NULL REFERENCES latex_projects(id),
    event_id INTEGER NOT NULL,
    owner_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    thread_id INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('thread', 'reply', 'resolve', 'reopen')),
    byte_length INTEGER NOT NULL CHECK (byte_length > 0),
    event TEXT NOT NULL,
    PRIMARY KEY (project_id, event_id),
    UNIQUE (project_id, actor_id, operation_id)
  );
  CREATE INDEX IF NOT EXISTS latex_review_events_owner ON latex_review_events(owner_id, byte_length);
  CREATE INDEX IF NOT EXISTS latex_review_events_thread ON latex_review_events(project_id, thread_id, event_id);
  CREATE TABLE IF NOT EXISTS latex_review_capacity_resolutions (
    project_id TEXT NOT NULL,
    thread_id INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    event TEXT NOT NULL CHECK (json_valid(event) AND length(CAST(event AS BLOB)) <= 2_048),
    PRIMARY KEY (project_id, thread_id),
    UNIQUE (project_id, actor_id, operation_id),
    FOREIGN KEY (project_id, thread_id) REFERENCES latex_review_events(project_id, event_id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_review_ai_withdrawals (
    project_id TEXT NOT NULL,
    thread_id INTEGER NOT NULL,
    after_event_id INTEGER NOT NULL CHECK (after_event_id BETWEEN thread_id AND ${reviewEventLimit}),
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    event TEXT NOT NULL CHECK (json_valid(event) AND length(CAST(event AS BLOB)) <= 2_048),
    PRIMARY KEY (project_id, thread_id, after_event_id),
    UNIQUE (project_id, after_event_id),
    UNIQUE (project_id, actor_id, operation_id),
    FOREIGN KEY (project_id, thread_id) REFERENCES latex_review_events(project_id, event_id) ON DELETE CASCADE,
    FOREIGN KEY (project_id, after_event_id) REFERENCES latex_review_events(project_id, event_id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_review_reply_writers (
    project_id TEXT NOT NULL,
    event_id INTEGER NOT NULL,
    actor TEXT NOT NULL CHECK (json_valid(actor)),
    PRIMARY KEY (project_id, event_id),
    FOREIGN KEY (project_id, event_id) REFERENCES latex_review_events(project_id, event_id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_review_comment_writers (
    project_id TEXT NOT NULL,
    event_id INTEGER NOT NULL,
    actor TEXT NOT NULL CHECK (json_valid(actor)),
    PRIMARY KEY (project_id, event_id),
    FOREIGN KEY (project_id, event_id) REFERENCES latex_review_events(project_id, event_id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_review_reply_details (
    project_id TEXT NOT NULL,
    event_id INTEGER NOT NULL,
    reply TEXT NOT NULL CHECK (json_valid(reply)),
    PRIMARY KEY (project_id, event_id),
    FOREIGN KEY (project_id, event_id) REFERENCES latex_mcp_review_reply_writers(project_id, event_id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_review_reply_conclusions (
    project_id TEXT NOT NULL,
    event_id INTEGER NOT NULL,
    receipt TEXT NOT NULL CHECK (json_valid(receipt) AND length(CAST(receipt AS BLOB)) <= 1024),
    PRIMARY KEY (project_id, event_id),
    FOREIGN KEY (project_id, event_id) REFERENCES latex_review_events(project_id, event_id) ON DELETE CASCADE
  );
`;

function fail(code, details) {
  throw Object.assign(new Error(code), { code }, details);
}

function hasOnlyKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every((key) => keys.includes(key));
}

const isNonnegativeId = (value) => Number.isSafeInteger(value) && value >= 0;

function cleanBody(value, error = 'review-input') {
  if (typeof value !== 'string' || value.length > reviewBodyUnits || !value.isWellFormed()) fail(error);
  const body = value.trim();
  if (!body) fail(error);
  return body;
}

function parseAction(action) {
  const { type } = action ?? {};
  if (type === 'decide') {
    const decision = normalizeReviewDecision(action);
    if (!decision) fail('review-input');
    return decision;
  }
  if (type === 'thread') {
    const { revision, anchor, body, aiAccess } = action;
    if (!hasOnlyKeys(action, ['type', 'revision', 'anchor', 'body', 'aiAccess']) || !isNonnegativeId(revision) ||
        (aiAccess !== undefined && typeof aiAccess !== 'boolean') ||
        !hasOnlyKeys(anchor, ['path', 'from', 'to', 'quote', 'sourceId'])) fail('review-input');
    const { path, from, to, quote, sourceId } = anchor;
    if (!isNonnegativeId(from) || !isNonnegativeId(to) || to <= from || to - from > 2_048 ||
        typeof quote !== 'string' || quote.length !== to - from || !quote.isWellFormed() ||
        (sourceId !== undefined && (typeof sourceId !== 'string' || !/^\d{1,16}:\d{1,16}$/u.test(sourceId)))) fail('review-input');
    try { projectPath(path); } catch { fail('review-input'); }
    return { type, revision, anchor: { path, from, to, quote, ...(sourceId && { sourceId }) }, body: cleanBody(body),
      ...(aiAccess !== undefined && { aiAccess }) };
  }
  if (type === 'ai-access') {
    const { threadId, aiAccess, expectedAiAccessEventId } = action;
    if (!hasOnlyKeys(action, ['type', 'threadId', 'aiAccess', 'expectedAiAccessEventId']) || typeof aiAccess !== 'boolean' ||
        !isReviewAudienceId(expectedAiAccessEventId, threadId)) fail('review-input');
    return { type, threadId, aiAccess, expectedAiAccessEventId };
  }
  if (type === 'resolve-at-capacity') {
    if (!hasOnlyKeys(action, ['type', 'threadId']) || !isReviewEventId(action.threadId)) fail('review-input');
    return { type, threadId: action.threadId };
  }
  if (!['reply', 'resolve', 'reopen'].includes(type) || !isNonnegativeId(action.threadId) || action.threadId === 0 ||
      !hasOnlyKeys(action, type === 'reply' ? ['type', 'threadId', 'body', 'expectedAiAccessEventId'] : ['type', 'threadId'])) fail('review-input');
  const { threadId, expectedAiAccessEventId } = action;
  if (type !== 'reply') return { type, threadId };
  if (expectedAiAccessEventId !== undefined && !isReviewAudienceId(expectedAiAccessEventId, threadId)) {
    fail('review-input');
  }
  return { type, threadId, body: cleanBody(action.body), ...(expectedAiAccessEventId !== undefined && { expectedAiAccessEventId }) };
}

function assertRevision(project, expectedRevision) {
  if (project.revision !== expectedRevision) fail('revision-conflict', { currentRevision: project.revision });
}

export function verifyTextAnchor(file, anchor) {
  if (!(file instanceof Y.Text) || !isNonnegativeId(anchor.from) || !isNonnegativeId(anchor.to) ||
      anchor.to <= anchor.from || anchor.to > file.length || typeof anchor.quote !== 'string' ||
      file.toString().slice(anchor.from, anchor.to) !== anchor.quote) {
    fail('review-anchor-mismatch');
  }
  const sourceId = textReviewSourceId(file);
  if (anchor.sourceId && anchor.sourceId !== sourceId) fail('review-anchor-mismatch');
  return {
    ...anchor,
    ...(sourceId && { sourceId }),
    start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(file, anchor.from)),
    end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(file, anchor.to, -1)),
  };
}

function verifyAnchor(head, anchor, sourceFormat) {
  if (head?.format !== sourceFormat) fail('review-source-unavailable');
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, head.payload);
    return verifyTextAnchor(projectFiles(doc).get(anchor.path), anchor);
  } finally { doc.destroy(); }
}

const capacityResolved = (projectId, threadId) => `EXISTS (SELECT 1 FROM latex_review_capacity_resolutions AS closure
  WHERE closure.project_id = ${projectId} AND closure.thread_id = ${threadId})`;
const ordinaryResolution = (projectId, threadId) => `(SELECT type FROM latex_review_events
  WHERE project_id = ${projectId} AND thread_id = ${threadId} AND type IN ('resolve', 'reopen')
  ORDER BY event_id DESC LIMIT 1)`;

export function prepareReviewThreadResolution(db) {
  const resolution = db.prepare(`SELECT (${capacityResolved('$project', '$thread')} OR
    ${ordinaryResolution('$project', '$thread')} IS 'resolve') AS resolved`);
  return (projectId, threadId) => Boolean(resolution.get({ $project: projectId, $thread: threadId }).resolved);
}

// Stored member IDs also drive permissions. Give AI-authored project comments
// a separate public ID without changing stored ownership or proposal groups.
function assistantCommentId(memberId) {
  return createHash('sha256').update(JSON.stringify(['fellow/latex/ai-comment/v1', memberId])).digest('base64url');
}

function commentActor({ id, role, displayName, kind }) {
  return { id, role, displayName, kind: kind === 'ai' ? 'ai' : 'human' };
}

function commentAnchor({ anchor, revision }, lines) {
  return { path: anchor.path, revision, ...(lines
    ? { ...lines, location: 'verified' }
    : { location: 'unavailable' }) };
}

export function prepareLatexCloudReviews(db, {
  transaction, access, editingAccess, memberProjectFor, snapshotWithBytes, sourceFormat, now, fileVisibility, requireReviewWrite, reviewStorage, readCommentLines,
}) {
  const { active: archived, column } = reviewStorage;
  const lastEvent = db.prepare('SELECT event_id FROM latex_review_events WHERE project_id = ? ORDER BY event_id DESC LIMIT 1');
  const openThreads = db.prepare(`
    SELECT count(*) AS total FROM latex_review_events AS root
    WHERE root.project_id = ? AND root.type = 'thread'
      AND ${ordinaryResolution('root.project_id', 'root.event_id')} IS NOT 'resolve'
  `);
  const replay = db.prepare(`SELECT digest, CASE WHEN digest = ? THEN event END AS event
    FROM ${reviewEventRows} WHERE project_id = ? AND actor_id = ? AND operation_id = ?`);
  const replayFrame = db.prepare(`SELECT digest, event_frame AS event
    FROM ${reviewEventRows} WHERE project_id = ? AND actor_id = ? AND operation_id = ?`);
  const replayWithdrawal = db.prepare('SELECT digest, event FROM latex_review_ai_withdrawals WHERE project_id = ? AND actor_id = ? AND operation_id = ?');
  const replayCapacityResolution = db.prepare(`SELECT digest, event FROM latex_review_capacity_resolutions
    WHERE project_id = ? AND actor_id = ? AND operation_id = ?`);
  const projectCapacityResolutions = db.prepare(`SELECT event FROM latex_review_capacity_resolutions
    WHERE project_id = ? ORDER BY thread_id`);
  const saveCapacityResolution = db.prepare(`INSERT INTO latex_review_capacity_resolutions
    (project_id, thread_id, actor_id, operation_id, digest, event) VALUES (?, ?, ?, ?, ?, ?)`);
  const withdrawal = db.prepare(`SELECT after_event_id FROM latex_review_ai_withdrawals WHERE project_id = ? AND thread_id = ?
    ORDER BY after_event_id DESC LIMIT 1`);
  const projectWithdrawals = db.prepare(`SELECT thread_id AS threadId, max(after_event_id) + ${reviewEventLimit} AS aiAccessEventId
    FROM latex_review_ai_withdrawals WHERE project_id = ? GROUP BY thread_id ORDER BY thread_id`);
  const saveWithdrawal = db.prepare(`INSERT INTO latex_review_ai_withdrawals
    (project_id, thread_id, after_event_id, actor_id, operation_id, digest, event) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const thread = db.prepare("SELECT actor_id FROM latex_review_events WHERE project_id = ? AND event_id = ? AND type = 'thread'");
  const latestAiAccess = db.prepare(`SELECT setting.event_id, json_type(setting.event_frame, '$.aiAccess') = 'true' AS allowed
    FROM ${reviewEventRows} AS setting JOIN latex_review_events AS root
      ON root.project_id = setting.project_id AND root.event_id = setting.thread_id AND root.type = 'thread'
    WHERE root.project_id = ? AND root.event_id = ? AND ${aiAccessSetting('root')} ORDER BY setting.event_id DESC LIMIT 1`);
  const threadResolved = prepareReviewThreadResolution(db);
  const decisions = prepareReviewDecisions(db);
  const insertReplyWriter = db.prepare('INSERT INTO latex_mcp_review_reply_writers (project_id, event_id, actor) VALUES (?, ?, ?)');
  const insertCommentWriter = db.prepare('INSERT INTO latex_mcp_review_comment_writers (project_id, event_id, actor) VALUES (?, ?, ?)');
  const commentWriter = db.prepare('SELECT actor FROM latex_mcp_review_comment_writers WHERE project_id = ? AND event_id = ?');
  const insertReplyDetails = db.prepare('INSERT INTO latex_mcp_review_reply_details (project_id, event_id, reply) VALUES (?, ?, ?)');
  const insertReplyConclusion = db.prepare('INSERT INTO latex_mcp_review_reply_conclusions (project_id, event_id, receipt) VALUES (?, ?, ?)');
  const replyMetadata = db.prepare(`SELECT coalesce(w.actor, json_extract(e.event_frame, '$.actor')) AS actor, d.reply, c.receipt
    FROM ${reviewEventRows} AS e LEFT JOIN latex_mcp_review_reply_writers AS w USING (project_id, event_id)
    LEFT JOIN latex_mcp_review_reply_details AS d USING (project_id, event_id)
    LEFT JOIN latex_mcp_review_reply_conclusions AS c USING (project_id, event_id)
    WHERE e.project_id = ? AND e.event_id = ? AND (w.actor IS NOT NULL OR c.receipt IS NOT NULL)`);
  const readReplyMetadata = (projectId, eventId) => {
    const record = replyMetadata.get(projectId, eventId);
    return record && { writer: JSON.parse(record.actor), ...(record.reply && { structuredReply: JSON.parse(record.reply) }),
      ...(record.receipt && { replyConclusion: JSON.parse(record.receipt) }) };
  };
  const referencedConclusion = db.prepare(`SELECT e.event, coalesce(w.actor, json_extract(e.event_frame, '$.actor')) AS actor
    FROM ${reviewEventRows} AS e LEFT JOIN latex_mcp_review_reply_writers AS w USING (project_id, event_id)
    JOIN latex_mcp_review_reply_conclusions AS c USING (project_id, event_id)
    WHERE e.project_id = ? AND e.thread_id = ? AND e.actor_id = ? AND e.type = 'reply' AND e.event_id = ?`);
  const events = db.prepare(`SELECT event_id, actor_id, event FROM ${reviewEventRows} WHERE project_id = ? AND event_id > ? ORDER BY event_id LIMIT ?`);
  // Scope both sides of the discussion before pagination. Member activity can leave gaps in the IDs.
  const guestEvents = db.prepare(`SELECT message.event FROM ${reviewEventRows} AS message
    JOIN latex_review_events AS root ON root.project_id = message.project_id AND root.event_id = message.thread_id
    WHERE message.project_id = $project AND message.actor_id = $actor AND message.event_id > $after
      AND message.type IN ('thread', 'reply') AND root.type = 'thread' AND root.actor_id = $actor
    ORDER BY message.event_id LIMIT ${pageSize + 1}`);
  const reserveGuestEvent = db.prepare(`UPDATE latex_project_share_commenters SET writes = writes + 1
    WHERE link_id = ? AND writes < ${guestLinkEventLimit}`);
  const nextEvent = db.prepare('SELECT 1 FROM main.latex_review_events WHERE project_id = ? AND event_id > ? LIMIT 1');
  const suggestionTask = db.prepare(`SELECT actor_id, waiting_task FROM latex_ai_tasks
    WHERE project_id = ? AND task_id = ? AND create_operation GLOB '${mcpSuggestionOperationPrefix}*'`);
  const usage = `SELECT count(*) AS entries, coalesce(sum(byte_length), 0) AS bytes FROM main.latex_review_events
    WHERE ${archived ? 'archive_event_sha256 IS NULL' : '1'}`;
  const ownerUsage = db.prepare(usage + ' AND owner_id = ?');
  const serviceUsage = db.prepare(usage);
  const insert = db.prepare(`INSERT INTO main.latex_review_events
    (project_id, event_id, owner_id, actor_id, operation_id, digest, thread_id, type, byte_length, ${column})
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  const commentHead = db.prepare('SELECT id AS project_id, revision, head_snapshot_id FROM latex_projects WHERE id = ?');
  const visibleCommentRoots = db.prepare(`SELECT group_concat(event_id) AS ids FROM (
    SELECT root.event_id FROM ${reviewEventRows} AS root
    WHERE root.project_id = $project AND root.type = 'thread' AND ${visibleCommentRoot} ORDER BY root.event_id)`);
  const visibleCapacityResolutions = db.prepare(`SELECT closure.thread_id AS id
    FROM latex_review_capacity_resolutions AS closure JOIN ${reviewEventRows} AS root
      ON root.project_id = closure.project_id AND root.event_id = closure.thread_id
    WHERE closure.project_id = $project AND ($thread IS NULL OR root.event_id = $thread)
      AND root.type = 'thread' AND ${visibleCommentRoot} ORDER BY closure.thread_id`);
  const visibleCommentFeedHead = db.prepare(`SELECT message.event_id FROM ${reviewEventRows} AS message
    JOIN ${reviewEventRows} AS root ON root.project_id = message.project_id AND root.event_id = message.thread_id AND root.type = 'thread'
    WHERE message.project_id = $project AND message.event_id > 0
      AND (message.type = 'thread' OR message.actor_id NOT GLOB 'ai-task:*')
      AND NOT ${reviewAiAccessNotice('message.')}
      AND ${visibleCommentRoot} ORDER BY message.event_id DESC LIMIT 1`);
  const commentThread = db.prepare(`SELECT root.actor_id, root.event FROM ${reviewEventRows} AS root
    WHERE root.project_id = $project AND root.event_id = $thread AND root.type = 'thread' AND ${visibleCommentRoot}`);
  const aiCommentVisible = db.prepare(`SELECT 1 FROM ${reviewEventRows} AS root
    WHERE root.project_id = ? AND root.event_id = ? AND root.type = 'thread' AND ${mcpReviewThreadAllowsAi('root')}`);
  const commentMessages = db.prepare(`SELECT actor_id, event FROM ${reviewEventRows} WHERE project_id = ? AND thread_id = ? AND event_id > ?
    AND ${publicCommentMessage()} ORDER BY event_id LIMIT ?`);
  const commentSearchMessages = db.prepare(`SELECT message.event_id AS eventId, message.thread_id AS threadId, message.type,
    json_extract(root.event_frame, '$.anchor.path') AS path,
    CASE WHEN message.byte_length <= ${mcpCommentDetailBytes} THEN json_extract(message.event, '$.body') END AS body
    FROM ${reviewEventRows} AS message
    JOIN ${reviewEventRows} AS root ON root.project_id = message.project_id AND root.event_id = message.thread_id AND root.type = 'thread'
    WHERE message.project_id = $project AND message.event_id >= $first AND ${publicCommentMessage('message.')}
      AND ${visibleCommentRoot} ORDER BY message.event_id LIMIT $limit`);
  db.function('latex_ai_comment_author', { deterministic: true }, assistantCommentId);
  const commentList = db.prepare(`WITH roots AS (
    SELECT root.event_id, root.actor_id, root.event,
      CASE WHEN ${capacityResolved('root.project_id', 'root.event_id')} OR
        ${ordinaryResolution('root.project_id', 'root.event_id')} IS 'resolve'
        THEN 'resolved' ELSE 'open' END AS status
    FROM ${reviewEventRows} AS root WHERE root.project_id = $project AND root.type = 'thread' AND root.event_id > $after
      AND ${visibleCommentRoot}
      AND ($path IS NULL OR json_extract(root.event_frame, '$.anchor.path') = $path)
      AND ($author IS NULL OR CASE
        WHEN json_extract(root.event_frame, '$.actor.kind') = 'ai' AND root.actor_id NOT GLOB 'ai-task:*'
          THEN latex_ai_comment_author(json_extract(root.event_frame, '$.actor.id'))
        ELSE json_extract(root.event_frame, '$.actor.id') END = $author)
  ) SELECT roots.*, (SELECT count(*) FROM ${reviewEventRows} AS reply WHERE reply.project_id = $project
    AND reply.thread_id = roots.event_id AND reply.type = 'reply' AND reply.actor_id NOT GLOB 'ai-task:*'
    AND NOT ${reviewAiAccessNotice('reply.')}) AS reply_count
    FROM roots WHERE $status = 'all' OR status = $status ORDER BY event_id LIMIT $limit`);

  function withCommentFeed(projectId, expectedRevision, read) {
    if (expectedRevision !== undefined && !isNonnegativeId(expectedRevision)) fail('review-comments-input');
    const head = commentHead.get(projectId);
    if (!head) fail('access-denied');
    const revision = head.revision;
    if (expectedRevision !== undefined && expectedRevision !== revision) fail('revision-conflict', { currentRevision: revision });
    function readScope(visible, epoch, doc, snapshotRevision) {
      // Single-page reads and replies check the selected roots directly.
      // Only a cursor needs the whole feed, inside this same read transaction.
      function feedState() {
        const parameters = { $project: projectId, $visible: visible };
        const latest = visibleCommentFeedHead.get(parameters)?.event_id ?? 0;
        // An older root can become visible while the newest visible event stays the same.
        const visibleRoots = visibleCommentRoots.get(parameters).ids;
        return { latest, visibleRoots };
      }
      return read({ head, revision, visible, epoch, feedState }, doc, snapshotRevision);
    }
    const policy = fileVisibility?.(projectId);
    if (policy === undefined) return readScope(null);
    if (!Number.isSafeInteger(policy?.epoch) || policy.epoch <= 0 || !(policy.sources instanceof Map)) fail('review-source-unavailable');
    function readVisible(doc, snapshotRevision) {
      const entries = doc && !doc.store.pendingStructs && !doc.store.pendingDs ? savedManuscriptFileEntries(doc) : [];
      const identities = entries.filter(({ path, identity }) => policy.sources.get(path) === identity)
        .map(({ path, identity }) => [path, identity]);
      return readScope(JSON.stringify(identities), policy.epoch, doc, snapshotRevision);
    }
    return policy.sources.size ? withCommentHead(projectId, head, readVisible) : readVisible(null);
  }

  function withCommentPage({ projectId, wholeProject }, { cursor, expectedRevision, limit }, filters, read) {
    if (!db.isTransaction || wholeProject !== true) fail('access-denied');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > mcpCommentPageSize) fail('review-comments-input');
    return withCommentFeed(projectId, expectedRevision, ({ head, revision, visible, epoch, feedState }, doc) => {
      let key;
      function cursorKey(after = 0) {
        if (key) return key;
        const { latest, visibleRoots } = feedState();
        if (after > latest) fail('review-comments-cursor');
        const resolved = visibleCapacityResolutions.all({ $project: projectId, $visible: visible, $thread: filters[0] === 'detail' ? filters[1] : null });
        key = createHash('sha256').update(JSON.stringify([projectId, revision, head.head_snapshot_id, latest,
          visibleRoots, filters, epoch, ...(resolved.length ? [resolved.map(({ id }) => id)] : [])])).digest('hex');
        return key;
      }
      const decoded = cursor === undefined ? null : mcpCommentCursor.exec(cursor);
      const after = decoded ? Number(decoded[2]) : 0;
      if (cursor !== undefined && (!decoded || decoded[1] !== cursorKey(after))) fail('review-comments-cursor');
      function locations(events) {
        const anchors = events.map(event => event.anchor);
        const resolve = source => anchors.map(anchor => {
          const location = source && resolveCloudReviewAnchor(source, anchor);
          return location ? sourceLineRange(location.source, location.from, location.to) : null;
        });
        // A file policy has already opened the authorized document, or excluded it.
        if (doc !== undefined) return resolve(doc);
        if (!anchors.length || !head.head_snapshot_id) return resolve(null);
        try { return readCommentLines(head, anchors, resolve); }
        catch (error) {
          if (error.code !== 'review-source-unavailable') throw error;
          return withCommentHead(projectId, head, resolve);
        }
      }
      return read({ revision, after, next: id => cursorKey() + '.' + id, visible, locations });
    });
  }

  function withCommentSearch({ accountId, projectId, wholeProject }, { query, path, case: caseSensitive = false, limit = 30,
    context = 1, expectedRevision }, mode, read) {
    if (!db.isTransaction || wholeProject !== true || typeof accountId !== 'string' || !accountId) fail('access-denied');
    if (!['comments', 'all'].includes(mode) || !validMcpSearchOptions({ query, caseSensitive, limit, context })) fail('review-comments-input');
    if (path !== undefined) {
      try { projectPath(path); } catch { fail('review-comments-input'); }
    }
    return withCommentFeed(projectId, expectedRevision, ({ head, revision, visible, epoch, feedState }, doc, snapshotRevision) => {
      const { latest, visibleRoots } = feedState();
      const stamp = createHash('sha256').update(JSON.stringify(['mcp-comment-search', accountId, projectId, revision, head.head_snapshot_id,
        latest, visibleRoots, mode, query, path ?? null, caseSensitive, context, epoch])).digest('hex');
      const keyFor = (eventId, offset) => createHash('sha256').update(JSON.stringify([stamp, eventId, offset])).digest('hex');
      const next = (eventId, offset = 0) => keyFor(eventId, offset) + '.' + eventId + '.' + offset;
      return read({ stamp, revision, latest, keyFor, next, query, path, caseSensitive, limit, context, visible,
        snapshotId: head.head_snapshot_id, snapshotRevision }, doc);
    });
  }

  function withCommentHead(projectId, head, read) {
    const saved = head.head_snapshot_id && snapshotWithBytes.get(projectId, head.head_snapshot_id);
    if (saved?.format !== sourceFormat || !saved.payload) return read(null);
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, saved.payload);
      return read(doc, saved.revision);
    } finally { doc.destroy(); }
  }

  function guestReviewProject(principal, projectId) {
    const project = access(principal?.accountId, projectId);
    if (principal.projectId !== projectId || !project.share_link_id || project.share_link_id !== principal.linkId ||
        project.role !== 'commenter' || principal.role !== 'commenter') fail('access-denied');
    return project;
  }

  function reviewActionAccess(principal, projectId, type, { commenterProfile, verifiedCheckpoint, guestReview }) {
    const { accountId } = principal;
    if (guestReview === true) {
      if (!verifiedCheckpoint || !['thread', 'reply'].includes(type)) fail('access-denied');
      return guestReviewProject(principal, projectId);
    }
    if (principal.projectId === undefined && (type === 'thread' || type === 'reply' || type === 'ai-access')) {
      const project = memberProjectFor?.(accountId, projectId);
      if (project?.role === 'commenter') {
        if (!commenterProfile) fail('review-client-update-required');
        if (!verifiedCheckpoint) fail('review-session-changed');
        return project;
      }
    }
    return editingAccess(accountId, projectId);
  }

  function requireThreadAiAccessManager(project, projectId, accountId, threadId) {
    const root = thread.get(projectId, threadId);
    if (!root) fail('review-thread-missing');
    if (project.owner_id !== accountId && root.actor_id !== accountId) fail('review-ai-access-manager-required');
  }

  function requireCurrentAiAccess(projectId, { threadId, expectedAiAccessEventId }) {
    const current = latestAiAccess.get(projectId, threadId);
    const journalEventId = current?.event_id ?? threadId;
    const withdrawn = withdrawal.get(projectId, threadId);
    const stopped = withdrawn?.after_event_id >= journalEventId;
    const aiAccessEventId = stopped ? withdrawalAudienceId(withdrawn.after_event_id) : journalEventId;
    const aiAccess = !stopped && (current === undefined || Boolean(current.allowed));
    if (expectedAiAccessEventId === undefined) {
      if (current && aiAccess) fail('review-client-update-required');
    } else if (expectedAiAccessEventId !== aiAccessEventId) {
      fail('review-ai-access-conflict', { aiAccessEventId, aiAccess });
    }
    return { aiAccessEventId, aiAccess };
  }

  function replayEvent(projectId, accountId, operationId, digest) {
    const previous = replay.get(digest, projectId, accountId, operationId) ?? replayWithdrawal.get(projectId, accountId, operationId);
    if (!previous) return null;
    if (previous.digest !== digest) fail('operation-conflict');
    return { event: JSON.parse(previous.event), replayed: true };
  }

  // Each open thread needs one ordinary event to close. Starting or reopening
  // a thread also reserves its future close, while replying uses only one slot.
  function discussionSlots(projectId, cursor) {
    const left = reviewEventLimit - cursor;
    if (left >= cursor + 3) return left - cursor; // This lower bound also allows a reply after reopening.
    return Math.max(0, left - openThreads.get(projectId).total);
  }

  function requireOpenMcpDiscussion(projectId, threadId) {
    if (!threadResolved(projectId, threadId)) return;
    // A useful reopen needs one event to reopen, one for the reply and one
    // reserved for closing again. Do not expose private discussion counts.
    const cursor = lastEvent.get(projectId)?.event_id ?? 0;
    fail('review-state-conflict', { replyBlockedByCapacity: discussionSlots(projectId, cursor) < 3 });
  }

  function writeEvent(project, projectId, actorId, actor, operationId, action, digest, details, extraBytes = 0) {
    // The existing audience operation can still withdraw AI access while a manuscript is in recovery.
    if (action.type !== 'reply' || details?.aiAccess !== false) requireReviewWrite(project.owner_id, projectId);
    const previousId = lastEvent.get(projectId)?.event_id ?? 0;
    const id = previousId + 1;
    if (id > reviewEventLimit) fail('review-project-limit');
    if (action.type !== 'resolve') {
      const needed = action.type === 'thread' || action.type === 'reopen' ? 2 : 1;
      if (discussionSlots(projectId, previousId) < needed) fail('review-project-limit');
    }
    const event = {
      id, threadId: action.threadId ?? id, type: action.type, revision: project.revision,
      actor,
      committedAt: new Date(now()).toISOString(),
      ...(action.body && { body: action.body }), ...details,
    };
    const value = JSON.stringify(event);
    const bytes = Buffer.byteLength(value) + extraBytes;
    const closesThread = action.type === 'resolve' && bytes <= reviewClosureByteLimit;
    const owner = ownerUsage.get(project.owner_id);
    if (reviewUsageFull(owner, ownerEventLimit, ownerByteLimit, bytes, closesThread)) fail('review-owner-limit');
    const service = serviceUsage.get();
    if (reviewUsageFull(service, serviceEventLimit, serviceByteLimit, bytes, closesThread)) fail('review-service-limit');
    insert.run(projectId, id, project.owner_id, actorId, operationId, digest, event.threadId, event.type, bytes, value);
    return { event, replayed: false };
  }

  function changeAiAccess(project, projectId, accountId, actor, operationId, { threadId, aiAccess }, digest, current) {
    if (current.aiAccess === aiAccess) fail('review-ai-access-conflict', current);
    const notice = { type: 'reply', threadId, body: aiAccess ? 'AI access enabled.' : 'AI access disabled.' };
    try {
      return writeEvent(project, projectId, accountId, actor, operationId, notice, digest, { aiAccess });
    } catch (error) {
      if (aiAccess || !reviewCapacity.has(error.code)) throw error;
    }
    const base = current.aiAccessEventId;
    const event = { id: withdrawalAudienceId(base), threadId, type: 'ai-access', aiAccess: false,
      revision: project.revision, actor, committedAt: new Date(now()).toISOString() };
    // Each journal event can back at most one bounded withdrawal receipt.
    // A withdrawal keeps the ordinary review cursor in place.
    saveWithdrawal.run(projectId, threadId, base, accountId, operationId, digest, JSON.stringify(event));
    return { event, replayed: false };
  }

  function readSuggestion(projectId, taskId, event) {
    if (event.id !== event.threadId) return null;
    const row = suggestionTask.get(projectId, taskId);
    if (!row) return null;
    let task;
    try { task = JSON.parse(row.waiting_task); }
    catch { return null; }
    if (task?.id !== taskId || task.revision !== event.revision ||
        !Array.isArray(task.threadIds) || !task.threadIds.includes(event.threadId)) return null;
    const { id, role, displayName, kind, mcpClient, hostConnectionNumber } = task.actor ?? {};
    if (kind !== 'ai' || id !== accountProjectMemberId(projectId, row.actor_id) ||
        !['owner', 'editor'].includes(role) || !Number.isSafeInteger(hostConnectionNumber) || hostConnectionNumber < 1 ||
        (displayName !== null && (typeof displayName !== 'string' || displayName.length > 120 || !displayName.isWellFormed())) ||
        !['oauth', 'personal'].includes(mcpClient?.kind) ||
        typeof mcpClient.name !== 'string' || !mcpClient.name.trim() || mcpClient.name.length > 120 || !mcpClient.name.isWellFormed()) return null;
    return { taskId, actor: { id, role, displayName, kind, mcpClient: { kind: mcpClient.kind, name: mcpClient.name }, hostConnectionNumber } };
  }

  // A project connection with read-comments consent sees the same public labels as a member.
  // Do not publish task, grant or connection identifiers.
  function commentMetadata(projectId, event, actorId) {
    const actor = commentActor(event.actor);
    if (actor.kind !== 'ai') return { actor };
    const storedId = actor.id;
    if (!actorId.startsWith('ai-task:')) actor.id = assistantCommentId(storedId);
    if (storedId !== accountProjectMemberId(projectId, actorId)) return { actor };
    const taskId = Number(/^ai-task:([1-9]\d*)$/u.exec(actorId)?.[1]);
    let writer;
    const suggestion = Number.isSafeInteger(taskId);
    if (suggestion) {
      writer = readSuggestion(projectId, taskId, event)?.actor;
    } else {
      const record = commentWriter.get(projectId, event.id);
      if (!record) return { actor };
      writer = JSON.parse(record.actor);
      if (writer?.id !== storedId || writer.role !== actor.role) return { actor };
    }
    const identity = writer?.kind === 'ai' && proposalAuthorship({ submittedBy: writer, mcpClient: writer.mcpClient });
    if (!identity) return { actor };
    // Suggestion roots already share a project-scoped author filter. Never count hidden sibling anchors.
    return {
      actor: { ...actor, role: writer.role, displayName: identity.author || null,
        mcpClient: { kind: identity.kind, name: identity.client } },
      ...(suggestion && { origin: 'suggestion' }),
    };
  }

  // Both operations use the project comment journal. Task replies have their own grants and writer rows.
  function commitMcpComment({ accountId, projectId, role, wholeProject }, input, { submittingGrant, submittedBy, mcpClient }, reply) {
    if (!db.isTransaction || wholeProject !== true) fail('access-denied');
    const project = editingAccess(accountId, projectId);
    const liveRole = project.owner_id === accountId ? 'owner' : project.role;
    if (role !== liveRole || submittedBy.role !== liveRole || submittedBy.id !== accountProjectMemberId(projectId, accountId)) fail('access-denied');
    const error = reply ? 'review-input' : 'review-comment-create-input';
    const { operationId, expectedRevision, path, quote, id } = input;
    if (!hasOnlyKeys(input, ['operationId', 'expectedRevision', 'body', ...(reply ? ['id'] : ['path', 'quote'])]) ||
        typeof operationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(operationId) ||
        !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) fail(error);
    if (reply) {
      if (!isReviewEventId(id)) fail(error);
    } else {
      if (typeof quote !== 'string' || !quote.length || quote.length > 2_048 || !quote.isWellFormed()) fail(error);
      try { projectPath(path); } catch { fail(error); }
    }
    const body = cleanBody(input.body, error);
    const operation = (reply ? 'mcp-comment-reply/' : 'mcp-comment/') + createHash('sha256')
      .update(JSON.stringify([submittingGrant.grantId, submittedBy.id, operationId])).digest('base64url');
    const digest = createHash('sha256').update(JSON.stringify(reply
      ? [expectedRevision, id, body] : [expectedRevision, path, quote, body])).digest('hex');
    const previous = replayFrame.get(projectId, accountId, operation);
    let event = previous && JSON.parse(previous.event);

    function commit(action, details) {
      if (previous && previous.digest !== digest) fail('operation-conflict');
      if (!event) {
        const actor = { id: submittedBy.id, role: liveRole, kind: 'ai', displayName: 'FellowEra AI' };
        const author = JSON.stringify({ ...submittedBy, kind: 'ai', mcpClient });
        ({ event } = writeEvent(project, projectId, accountId, actor, operation, action, digest,
          details, Buffer.byteLength(author)));
        insertCommentWriter.run(projectId, event.id, author);
      }
      return { receipt: { projectId, commentId: event.threadId, ...(reply && { replyId: event.id }),
        revision: event.revision, committedAt: event.committedAt, operationId, replayed: Boolean(previous) }, changed: !previous };
    }

    if (reply) {
      // Check the same current audience and file identities as get_comment, even for a lost receipt.
      const threadId = event?.threadId ?? id;
      return withCommentFeed(projectId, previous ? undefined : expectedRevision, ({ visible }) => {
        if (!commentThread.get({ $project: projectId, $thread: threadId, $visible: visible })) fail('review-comment-missing');
        if (!previous) requireOpenMcpDiscussion(projectId, threadId);
        return commit({ type: 'reply', threadId, body });
      });
    }

    if (event && !aiCommentVisible.get(projectId, event.id)) fail('review-comment-missing');
    if (!previous) assertRevision(project, expectedRevision);
    const policy = fileVisibility(projectId);
    return withCommentHead(projectId, project, doc => {
      const file = doc && !doc.store.pendingStructs && !doc.store.pendingDs &&
        openProjectManuscriptFile(doc, event?.anchor.path ?? path, policy);
      if (!file || event && event.anchor.sourceId !== textReviewSourceId(file)) fail('manuscript-file-unavailable');
      if (event) return commit();
      const { from, to, problem, partialLineBreak } = locateUniqueSavedQuote(file, quote);
      if (problem === 'missing') fail('review-comment-quote-missing');
      if (problem === 'ambiguous') fail('review-comment-quote-ambiguous');
      if (problem || partialLineBreak) fail(error);
      const anchor = verifyTextAnchor(file, { path, from, to, quote });
      return commit({ type: 'thread', body }, { anchor, aiAccess: true });
    });
  }

  return {
    createMcpProjectComment: (context, input, writer) => commitMcpComment(context, input, writer, false),
    replyToMcpProjectComment: (context, input, writer) => commitMcpComment(context, input, writer, true),

    // Call only from the authenticated, whole-project comments read transaction.
    listMcpProjectComments(context, { status = 'open', path, author, cursor, expectedRevision, limit = mcpCommentPageSize }) {
      const { projectId } = context;
      if (!['open', 'resolved', 'all'].includes(status) ||
          (author !== undefined && (typeof author !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(author)))) fail('review-comments-input');
      if (path !== undefined) {
        try { projectPath(path); } catch { fail('review-comments-input'); }
      }
      return withCommentPage(context, { cursor, expectedRevision, limit }, ['list', status, path, author],
        ({ revision, after, next, visible, locations }) => {
          const rows = commentList.all({ $project: projectId, $after: after, $path: path ?? null, $author: author ?? null,
            $status: status, $limit: limit + 1, $visible: visible });
          const events = rows.slice(0, limit).map(row => JSON.parse(row.event));
          const lines = locations(events);
          const comments = events.map((event, index) => {
            const row = rows[index];
            const preview = Array.from(event.body);
            return { id: event.id, status: row.status, ...commentMetadata(projectId, event, row.actor_id), committedAt: event.committedAt,
              anchor: commentAnchor(event, lines[index]), preview: preview.slice(0, 80).join(''), ...(preview.length > 80 && { previewTruncated: true }),
              replyCount: row.reply_count };
          });
          return { projectId, revision, comments, ...(rows.length > comments.length && { nextCursor: next(comments.at(-1).id) }) };
        });
    },

    readMcpProjectComment(context, { id, cursor, expectedRevision, limit = mcpCommentPageSize }) {
      if (!isNonnegativeId(id) || id === 0) fail('review-comments-input');
      const { projectId } = context;
      return withCommentPage(context, { cursor, expectedRevision, limit }, ['detail', id], ({ revision, after, next, visible, locations }) => {
        const thread = commentThread.get({ $project: projectId, $thread: id, $visible: visible });
        if (!thread) fail('review-comment-missing');
        const event = JSON.parse(thread.event);
        const anchor = { ...commentAnchor(event, locations([event])[0]), quote: event.anchor.quote };
        const comment = { id, status: threadResolved(projectId, id) ? 'resolved' : 'open',
          ...commentMetadata(projectId, event, thread.actor_id), committedAt: event.committedAt, anchor };
        const result = { projectId, revision, comment, discussion: [] };
        let bytes = Buffer.byteLength(JSON.stringify(result));
        const rows = commentMessages.all(projectId, id, after, limit + 1);
        for (const row of rows.slice(0, limit)) {
          const entry = JSON.parse(row.event);
          const { id, type, revision, body, committedAt } = entry;
          const actor = id === comment.id ? comment.actor : commentMetadata(projectId, entry, row.actor_id).actor;
          const message = { id, type, revision, body, actor, committedAt };
          bytes += Buffer.byteLength(JSON.stringify(message)) + 1;
          if (bytes > mcpCommentDetailBytes - 128) break;
          result.discussion.push(message);
        }
        if (rows.length && !result.discussion.length) fail('review-comments-limit');
        if (rows.length > result.discussion.length) result.nextCursor = next(result.discussion.at(-1).id);
        return result;
      });
    },

    withMcpCommentSearchStart(context, selection, read) {
      return withCommentSearch(context, selection, 'all', ({ stamp, latest, next, revision, snapshotId, snapshotRevision }, doc) => {
        // The combined source phase can borrow this ordinary saved head until the callback returns.
        const decodedHead = doc && Number.isSafeInteger(revision) && revision > 0 && snapshotRevision === revision &&
          !doc.store.pendingStructs && !doc.store.pendingDs
          ? { projectId: context.projectId, revision, snapshotId, doc } : undefined;
        return read({ stamp, cursor: latest ? next(0) : null }, decodedHead);
      });
    },

    searchMcpProjectComments(context, selection, mode = 'comments') {
      const { projectId } = context;
      const { cursor, expectedRevision } = selection;
      return withCommentSearch(context, selection, mode, search => {
        const { revision, latest, keyFor, next, query, path, caseSensitive, limit, context: lines, visible } = search;
        const decoded = typeof cursor === 'string' && mcpCommentSearchCursor.exec(cursor);
        const eventId = decoded ? Number(decoded[2]) : 0;
        const offset = decoded ? Number(decoded[3]) : 0;
        if (cursor !== undefined && (expectedRevision === undefined || !decoded || eventId > latest ||
            (eventId === 0 && offset !== 0) || offset > reviewBodyUnits || decoded[1] !== keyFor(eventId, offset))) {
          fail('review-comments-cursor');
        }

        const matches = [];
        const result = nextCursor => ({ projectId, revision, matches, nextCursor });
        if (!latest) return result(null);
        const ranges = mcpLiteralMatches(query, caseSensitive);
        const rows = commentSearchMessages.all({ $project: projectId, $first: eventId, $limit: mcpCommentSearchRows + 1, $visible: visible });
        if (eventId && rows[0]?.eventId !== eventId) fail('review-comments-cursor');
        let bytes = mcpSearchResponseBytes;
        for (const row of rows.slice(0, mcpCommentSearchRows)) {
          const start = row.eventId === eventId ? offset : 0;
          if (path !== undefined && row.path !== path) {
            if (start) fail('review-comments-cursor');
            continue;
          }
          if (typeof row.body !== 'string' || row.body.length > reviewBodyUnits || !row.body.isWellFormed() ||
              typeof row.path !== 'string') fail('review-comments-limit');
          if (!validMcpSearchOffset(row.body, start)) fail('review-comments-cursor');

          let details;
          for (const range of ranges(row.body, start)) {
            if (matches.length === limit) return result(next(row.eventId, range.from));
            details ??= mcpSearchDetails(row.body, lines);
            const match = { kind: 'comment', threadId: row.threadId, eventId: row.eventId, type: row.type, path: row.path, ...details(range) };
            const cost = mcpSearchMatchBytes(match);
            if (cost > bytes) return result(next(row.eventId, range.from));
            matches.push(match);
            bytes -= cost;
          }
        }
        return result(rows.length > mcpCommentSearchRows ? next(rows[mcpCommentSearchRows].eventId) : null);
      });
    },

    // Only the proposal writer can create this AI anchor, in the same transaction as its pending proposal.
    commitMcpSuggestionThread(project, projectId, taskId, operationId, { file, path, from, quote, rationale }) {
      if (!db.isTransaction) throw new TypeError('An authenticated MCP proposal write transaction is required.');
      const actorId = taskReviewActorId(taskId);
      const actor = { id: accountProjectMemberId(projectId, actorId), role: 'editor', kind: 'ai', displayName: 'FellowEra AI' };
      const action = { type: 'thread', body: cleanBody(rationale) };
      const anchor = verifyTextAnchor(file, { path, from, to: from + quote.length, quote });
      const digest = createHash('sha256').update(JSON.stringify({ ...action, anchor })).digest('hex');
      return writeEvent(project, projectId, actorId, actor, operationId, action, digest, { anchor, aiAccess: true }).event;
    },

    // The task caller holds the immediate transaction and proves the active scope.
    commitTaskReply(project, projectId, taskId, operationId, threadId, body, identifyWriter, attribution) {
      const actorId = taskReviewActorId(taskId);
      const action = { type: 'reply', threadId, body: cleanBody(body) };
      const { structuredReply, replyConclusion } = attribution ?? {};
      const digest = createHash('sha256').update(JSON.stringify(attribution
        ? { ...action, expectedRevision: attribution.expectedRevision, ...(structuredReply && { structuredReply }), ...replyConclusion,
          ...(attribution.grantId && { grantId: attribution.grantId }) }
        : action)).digest('hex');
      const previous = replayEvent(projectId, actorId, operationId, digest);
      if (previous) return attribution ? { ...previous, ...readReplyMetadata(projectId, previous.event.id) } : previous;
      if (attribution && project.revision !== attribution.expectedRevision) {
        fail('revision-conflict', { currentRevision: project.revision });
      }
      if (!thread.get(projectId, threadId)) fail('review-thread-missing');
      requireOpenMcpDiscussion(projectId, threadId);
      const actor = { id: accountProjectMemberId(projectId, actorId), role: 'editor', kind: 'ai', displayName: 'FellowEra AI' };
      const writer = attribution?.actor ?? actor;
      const origin = identifyWriter();
      const referencedReplyId = replyConclusion?.agreesWithReplyId ?? replyConclusion?.disagreesWithReplyId;
      if (referencedReplyId) {
        const previous = referencedConclusion.get(projectId, threadId, actorId, referencedReplyId);
        const target = previous && JSON.parse(previous.event);
        const targetAuthor = previous && JSON.parse(previous.actor);
        const self = reviewWriterIdentity(writer);
        if (!target || target.revision !== project.revision || target.submittingGrant?.grantId === origin.submittingGrant.grantId ||
            (writer.mcpClient && !targetAuthor.mcpClient) ||
            (self && self === reviewWriterIdentity(targetAuthor))) fail('review-reply-reference-unavailable');
      }
      if (structuredReply) attribution.verifyEvidence();
      const detail = structuredReply ? JSON.stringify(structuredReply) : '';
      const conclusion = replyConclusion ? JSON.stringify(replyConclusion) : '';
      const result = writeEvent(project, projectId, actorId, actor, operationId, action, digest, origin,
        Buffer.byteLength(detail) + Buffer.byteLength(conclusion));
      if (!attribution) return result;
      // Published readers treat a writer row as authorization to return the body to a project connection.
      if (attribution.actor) insertReplyWriter.run(projectId, result.event.id, JSON.stringify(writer));
      if (detail) insertReplyDetails.run(projectId, result.event.id, detail);
      if (conclusion) insertReplyConclusion.run(projectId, result.event.id, conclusion);
      return { ...result, writer, structuredReply, replyConclusion };
    },

    readGuestReviewEvents(principal, projectId, after) {
      return transaction('BEGIN', () => {
        guestReviewProject(principal, projectId);
        const rows = guestEvents.all({ $project: projectId, $actor: principal.accountId, $after: after });
        return { guestReview: true, commenterReviewEnabled: true, hasMore: rows.length > pageSize,
          events: rows.slice(0, pageSize).map(row => JSON.parse(row.event)) };
      });
    },

    readReviewEvents(principal, projectId, after, { verifiedCheckpoint = false, commenterProfile = false, capacityResolutionProfile = false } = {}) {
      return transaction('BEGIN', () => {
        const accountId = principal?.accountId;
        if (access(accountId, projectId).share_link_id) fail('access-denied');
        const namedMember = verifiedCheckpoint && principal.projectId === undefined;
        const commenterReviewEnabled = namedMember && commenterProfile &&
          memberProjectFor?.(accountId, projectId)?.role === 'commenter';
        const rows = events.all(projectId, after, pageSize);
        const memberEvents = rows.map((row) => {
          const event = JSON.parse(row.event);
          if (!verifiedCheckpoint) return reviewEventWithoutClientIdentity(event);
          if (principal.projectId !== undefined) {
            delete event.reviewDecision;
            delete event.unselectedOptions;
          }
          if (event.actor.kind === 'ai') {
            const id = Number(/^ai-task:([1-9]\d*)$/u.exec(row.actor_id)?.[1]);
            if (Number.isSafeInteger(id) && event.actor.id === accountProjectMemberId(projectId, row.actor_id)) {
              // Expose writer attribution only through a checkpoint-verified member read.
              if (event.type === 'reply') {
                event.assistantTaskId = id;
                const metadata = readReplyMetadata(projectId, event.id);
                if (metadata) {
                  event.actor = metadata.writer;
                  if (principal.projectId === undefined) Object.assign(event,
                    projectReviewReplyDetails(projectId, event, metadata));
                }
              }
              if (event.type === 'thread') {
                const suggestion = readSuggestion(projectId, id, event);
                if (suggestion) event.assistantSuggestion = suggestion;
              }
            }
            if (namedMember && (event.type === 'thread' || event.type === 'reply') && !Number.isSafeInteger(id)) {
              const author = commentWriter.get(projectId, event.id);
              if (author) event.actor = JSON.parse(author.actor);
            }
          }
          return event;
        });
        const aiAccessWithdrawals = verifiedCheckpoint ? projectWithdrawals.all(projectId)
          .map(({ threadId, aiAccessEventId }) => ({ threadId, aiAccessEventId })) : [];
        const hasMore = rows.length === pageSize && Boolean(nextEvent.get(projectId, rows.at(-1).event_id));
        const cursor = after + rows.length;
        // Only advise a verified reader at the actual end of the feed. Full journals
        // keep their separate terminal-resolution protocol.
        const nearEnd = namedMember && capacityResolutionProfile && !hasMore && cursor < reviewEventLimit &&
          cursor * 2 + 1 >= reviewEventLimit && lastEvent.get(projectId)?.event_id === cursor;
        const slots = nearEnd ? discussionSlots(projectId, cursor) : undefined;
        return { events: memberEvents, hasMore,
          ...(slots < 2 && { discussionSlots: slots }),
          ...(namedMember && { aiAccessSupported: true, viewerMemberId: accountProjectMemberId(projectId, accountId) }),
          ...(aiAccessWithdrawals.length && { aiAccessWithdrawals }),
          ...(namedMember && capacityResolutionProfile && !hasMore && after + rows.length >= reviewEventLimit &&
            lastEvent.get(projectId)?.event_id === reviewEventLimit && {
            capacityResolutions: projectCapacityResolutions.all(projectId).map(({ event }) => JSON.parse(event)),
          }),
          ...(commenterReviewEnabled && { commenterReviewEnabled: true }) };
      });
    },

    commitReviewAction(principal, projectId, operationId, input, displayName, reviewClient = {}) {
      const { accountId } = principal;
      const action = parseAction(input);
      const digest = createHash('sha256').update(JSON.stringify(action)).digest('hex');
      const capacityResolution = action.type === 'resolve-at-capacity';
      const guest = reviewClient.guestReview === true;
      if (guest && action.aiAccess === true) fail('access-denied');
      function compatibleReplay() {
        if (capacityResolution) {
          const receipt = replayCapacityResolution.get(projectId, accountId, operationId);
          if (!receipt) return null;
          if (receipt.digest !== digest) fail('operation-conflict');
          return { event: JSON.parse(receipt.event), replayed: true };
        }
        const previous = replayEvent(projectId, accountId, operationId, digest);
        if (previous?.event.actor.role === 'commenter' && !guest && !reviewClient.commenterProfile) {
          fail('review-client-update-required');
        }
        return previous;
      }
      if (((action.type === 'decide' || action.type === 'ai-access' || capacityResolution) &&
          (!reviewClient.verifiedCheckpoint || principal.projectId !== undefined)) ||
          (action.type === 'thread' && action.aiAccess === true && principal.projectId !== undefined)) {
        fail('review-session-changed');
      }
      if (capacityResolution && !reviewClient.capacityResolutionProfile) fail('review-client-update-required');
      const admitted = reviewActionAccess(principal, projectId, action.type, reviewClient);
      if (action.type === 'decide') decisions.requireReviewer(admitted, projectId, accountId, action);
      if (action.type === 'ai-access') requireThreadAiAccessManager(admitted, projectId, accountId, action.threadId);
      // A guest lease may have been revoked while the body or a previous receipt was pending.
      const previous = guest ? transaction('BEGIN', () => {
        guestReviewProject(principal, projectId);
        return compatibleReplay();
      }) : compatibleReplay();
      if (previous) return previous;

      let anchor;
      if (action.type === 'thread') {
        assertRevision(admitted, action.revision);
        const head = snapshotWithBytes.get(projectId, admitted.head_snapshot_id);
        // Resolve the source position before taking the SQLite writer lock.
        anchor = verifyAnchor(head, action.anchor, sourceFormat);
      }

      return transaction('BEGIN IMMEDIATE', () => {
        const project = reviewActionAccess(principal, projectId, action.type, reviewClient);
        const decisionTask = action.type === 'decide' && decisions.requireReviewer(project, projectId, accountId, action);
        if (action.type === 'ai-access') requireThreadAiAccessManager(project, projectId, accountId, action.threadId);
        const previous = compatibleReplay();
        if (previous) return previous;
        if (action.type === 'thread') {
          assertRevision(project, action.revision);
          if (project.head_snapshot_id !== admitted.head_snapshot_id) fail('review-source-unavailable');
        } else if (guest) {
          if (thread.get(projectId, action.threadId)?.actor_id !== accountId) fail('review-thread-missing');
          if (threadResolved(projectId, action.threadId)) fail('review-state-conflict');
        } else if (!thread.get(projectId, action.threadId)) {
          fail('review-thread-missing');
        } else if (action.type === 'resolve' || action.type === 'reopen') {
          const resolved = threadResolved(projectId, action.threadId);
          if (resolved === (action.type === 'resolve')) fail('review-state-conflict');
        }

        // An ordinary human reply must still have the audience present when it was composed.
        const audience = (action.type === 'reply' || action.type === 'ai-access') && requireCurrentAiAccess(projectId,
          guest ? { ...action, expectedAiAccessEventId: action.expectedAiAccessEventId ?? action.threadId } : action);
        if (guest) {
          if (audience && (audience.aiAccess || audience.aiAccessEventId !== action.threadId)) fail('review-state-conflict');
          if (!reserveGuestEvent.run(project.share_link_id).changes) fail('guest-review-limit');
        }

        const actor = { id: accountProjectMemberId(projectId, accountId),
          role: project.owner_id === accountId ? 'owner' : project.role,
          ...(guest ? { guest: true, displayName: 'Guest commenter' } : { displayName }) };
        if (capacityResolution) {
          requireReviewWrite(project.owner_id, projectId);
          if (lastEvent.get(projectId)?.event_id !== reviewEventLimit || threadResolved(projectId, action.threadId)) {
            fail('review-state-conflict');
          }
          const event = { type: action.type, threadId: action.threadId, revision: project.revision,
            actor, committedAt: new Date(now()).toISOString() };
          saveCapacityResolution.run(projectId, action.threadId, accountId, operationId, digest, JSON.stringify(event));
          return { event, replayed: false };
        }
        if (action.type === 'ai-access') {
          return changeAiAccess(project, projectId, accountId, actor, operationId, action, digest, audience);
        }
        if (decisionTask) {
          assertRevision(project, action.expectedRevision);
          if (threadResolved(projectId, action.threadId)) fail('review-state-conflict');
          const decision = decisions.record(projectId, action, decisionTask);
          return writeEvent(project, projectId, accountId, actor, operationId, decision.action, digest, decision.details);
        }
        return writeEvent(project, projectId, accountId, actor, operationId, action, digest, anchor && { anchor, aiAccess: action.aiAccess ?? false });
      });
    },
  };
}
