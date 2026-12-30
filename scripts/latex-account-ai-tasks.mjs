import { sharedCapacity } from './latex-account-capacity.mjs';
import { projectFiles } from '../src/latex/projectFiles.js';
import { createHash, randomBytes } from 'node:crypto';
import { readVarUint8Array } from 'lib0/decoding';
import * as Y from 'yjs';
import { previewPointPrefix } from '../src/shared/text-segments.js';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { intakeRows, normalizeDoi } from '../src/latex/bibliographyPlan.js';
import { firstBibliographyEntryKind, isFirstBibliographyEntryChange } from '../src/latex/bibliographyProposal.js';
import { bibtexBlocks, bibtexFieldLiteral, bibtexKeyList } from '../src/latex/bibtexEntries.js';
import { validReferenceKey } from '../src/latex/citationSyntax.js';
import { acceptedCompileReportPaths, validCompileReportDiagnostics } from '../src/latex/compileReportDiagnostics.js';
import { exactPreparedEvidenceText, maxPreparedSourceUnits, taskSourceExcerpt } from '../src/latex/preparedEvidence.js';
import { cloudReviewAnchorSourceId, locateReviewSelection, projectMaps, projectPath, resolveCloudReviewAnchor, texFile } from '../src/latex/project.js';
import { resolveProjectPath } from '../src/latex/projectPaths.js';
import { savedManuscriptReadLimits } from '../src/latex/savedManuscriptReadLimits.js';
import { taskCitationDocumentScope } from '../src/latex/scopedBibliography.js';
import { literalSource, sourceCommands, sourceLineRange, sourceSpanForLines, splitsSurrogatePair, texGroup } from '../src/latex/sourceSyntax.js';
import { validReviewTaskMode, normalizeReviewReplyConclusion, normalizeStructuredReviewReply, structuredReviewReplyEvidence } from '../src/latex/structuredReviewReply.js';
import { manuscriptBundle, manuscriptFileList, manuscriptFileListPageSize, manuscriptLabelLookup, manuscriptOutline, manuscriptOverview,
  locateUniqueSavedQuote, manuscriptPage, manuscriptSearch, openGrantedManuscriptFile, openProjectManuscriptFile,
  projectManuscriptFileIdentity, savedManuscriptFileEntries,
  savedWorkspaceCompanionFileEntries } from './latex-account-mcp-file-context.mjs';
import { maxMcpReferenceBibtexBytes, normalizeReferenceDoi } from './latex-account-mcp-reference-lookup.mjs';
import { validReportedMcpClient } from '../src/latex/taskHostConnection.js';
import { accountProjectMemberId } from './latex-account-sessions.mjs';
import { latexMcpProjectWriterReference } from './latex-account-mcp-authorization.mjs';
import { mcpReviewAnchorVisible, mcpReviewThreadAllowsAi, mcpSuggestionOperationPrefix, mcpTaskThreadsAllowAi, prepareReviewThreadResolution,
  projectReviewReplyDetails, reviewAiAccessNotice, reviewEventWithoutClientIdentity, taskReviewActorId } from './latex-cloud-reviews.mjs';
import { cloudTaskEvidenceSchema, prepareCloudTaskEvidence } from './latex-cloud-task-evidence.mjs';
import { reviewEventRows } from './latex-review-archive-storage.mjs';
import { savedEvidenceFileEntries } from './latex-cloud-file-evidence.mjs';
import { prepareProposalApplication, proposalChangeAnchors, resolveEarlierThreadContinuation, resolveMemberProposalChanges, resolveProposalChanges,
  resolveThreadContinuation } from './latex-proposal-application.mjs';
import { prepareProjectHosts, projectHostSchema } from './latex-project-hosts.mjs';
import { resolveLatexTaskCitation } from './latex-task-citation.mjs';

const pageSize = 20;
export const maxLatexProjectTasks = 100;
const ownerTaskLimit = 200;
const ownerTaskBytes = 512_000;
const serviceTaskLimit = 4_000;
const serviceTaskBytes = 16_000_000;
// Retained proposals share one disk budget across active and decided rounds.
// Allow ten large (~94 KB) proposals per owner over four rounds, and four
// rounds of ~40 KB per project in a 400-project cohort. Charge actual bytes.
const ownerProposalBytes = 4_000_000;
const serviceProposalBytes = 64_000_000;
export { ownerTaskLimit, ownerTaskBytes, ownerProposalBytes };
const latestRound = `(SELECT max(round) FROM latex_ai_task_proposals AS r
    WHERE r.project_id = t.project_id AND r.task_id = t.task_id)`;
const activeTask = `t.canceled_at IS NULL AND NOT EXISTS (SELECT 1 FROM latex_ai_proposal_decisions AS d
    WHERE d.project_id = t.project_id AND d.task_id = t.task_id AND d.round = ${latestRound})`;
export const taskUsageSql = `SELECT count(*) FILTER (WHERE ${activeTask}) AS entries, coalesce(sum(t.byte_length), 0) AS bytes FROM latex_ai_tasks AS t`;

const hostAccessLifetime = 15 * 60 * 1000;
const recentDiscussionLimit = 3;
const expandedDiscussionBytes = 16_384;
const mcpTaskDiscussionBytes = 40_960;
const updateNoticeLimit = 16;
const proposalRoundLimit = 4;
const evidenceGrantLimit = 8;
const mcpProjectGrantPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

const proposalRoundSchema = `
  CREATE TABLE IF NOT EXISTS latex_ai_task_proposals (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    round INTEGER NOT NULL DEFAULT 1 CHECK (round BETWEEN 1 AND ${proposalRoundLimit}),
    operation_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    submitted_at TEXT NOT NULL,
    byte_length INTEGER NOT NULL CHECK (byte_length > 0),
    proposal TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id, round),
    UNIQUE (project_id, task_id, operation_id),
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id)
  );
  CREATE INDEX IF NOT EXISTS latex_ai_proposal_sizes
    ON latex_ai_task_proposals(project_id, task_id, byte_length);
  CREATE TABLE IF NOT EXISTS latex_ai_proposal_decisions (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    round INTEGER NOT NULL DEFAULT 1,
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    decision TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id, round),
    UNIQUE (project_id, actor_id, operation_id),
    FOREIGN KEY (project_id, task_id, round) REFERENCES latex_ai_task_proposals(project_id, task_id, round)
  );
  CREATE TABLE IF NOT EXISTS latex_ai_compilation_reports (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    round INTEGER NOT NULL DEFAULT 1,
    outcome TEXT NOT NULL CHECK (outcome IN ('compiled', 'failed')),
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    receipt TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id, round, outcome),
    UNIQUE (project_id, actor_id, operation_id),
    FOREIGN KEY (project_id, task_id, round) REFERENCES latex_ai_proposal_decisions(project_id, task_id, round)
  );
`;

// The account store runs this inside its startup transaction with foreign keys enabled.
export function migrateLatexProposalRounds(db) {
  const columns = db.prepare('PRAGMA table_info(latex_ai_task_proposals)').all();
  if (!columns.length || columns.some(({ name }) => name === 'round')) return;
  const hasTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");
  const reports = hasTable.get('latex_ai_compilation_reports');
  const decisions = hasTable.get('latex_ai_proposal_decisions');
  db.exec(`
    ${reports ? 'ALTER TABLE latex_ai_compilation_reports RENAME TO legacy_ai_compilation_reports;' : ''}
    ${decisions ? 'ALTER TABLE latex_ai_proposal_decisions RENAME TO legacy_ai_proposal_decisions;' : ''}
    ALTER TABLE latex_ai_task_proposals RENAME TO legacy_ai_task_proposals;
    ${proposalRoundSchema}
    INSERT INTO latex_ai_task_proposals (project_id, task_id, operation_id, digest, submitted_at, byte_length, proposal)
      SELECT project_id, task_id, operation_id, digest, submitted_at, byte_length, proposal FROM legacy_ai_task_proposals;
    ${decisions ? `INSERT INTO latex_ai_proposal_decisions (project_id, task_id, actor_id, operation_id, digest, decided_at, decision)
      SELECT project_id, task_id, actor_id, operation_id, digest, decided_at, decision FROM legacy_ai_proposal_decisions;` : ''}
    ${reports ? `INSERT INTO latex_ai_compilation_reports (project_id, task_id, outcome, actor_id, operation_id, digest, receipt)
      SELECT project_id, task_id, outcome, actor_id, operation_id, digest, receipt FROM legacy_ai_compilation_reports;
      DROP TABLE legacy_ai_compilation_reports;` : ''}
    ${decisions ? 'DROP TABLE legacy_ai_proposal_decisions;' : ''}
    DROP TABLE legacy_ai_task_proposals;
  `);
}

const revokeDecisionDelegationsForMember = (member) => `
  DELETE FROM latex_ai_task_decision_delegates WHERE project_id = ${member}.project_id
    AND (delegate_id = ${member}.account_id OR (grantor_id = ${member}.account_id AND grantor_id <>
      (SELECT owner_id FROM latex_projects WHERE id = ${member}.project_id)));
`;

export const aiTaskSchema = `
  CREATE TABLE IF NOT EXISTS latex_ai_tasks (
    project_id TEXT NOT NULL REFERENCES latex_projects(id),
    task_id INTEGER NOT NULL,
    owner_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    create_operation TEXT NOT NULL,
    create_digest TEXT NOT NULL,
    byte_length INTEGER NOT NULL CHECK (byte_length > 0),
    waiting_task TEXT NOT NULL,
    canceled_at TEXT,
    cancel_actor TEXT,
    cancel_operation TEXT,
    cancel_digest TEXT,
    PRIMARY KEY (project_id, task_id),
    UNIQUE (project_id, actor_id, create_operation),
    UNIQUE (project_id, cancel_actor, cancel_operation)
  );
  CREATE INDEX IF NOT EXISTS latex_ai_tasks_owner ON latex_ai_tasks(owner_id, byte_length);
  CREATE TABLE IF NOT EXISTS latex_ai_task_decision_delegates (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    grantor_id TEXT NOT NULL,
    delegate_id TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id),
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_ai_task_hosts (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    grantor_id TEXT NOT NULL,
    audience TEXT NOT NULL,
    digest TEXT NOT NULL UNIQUE,
    expires_ms INTEGER NOT NULL,
    claimed_at TEXT,
    claimed_revision INTEGER,
    review_cursor INTEGER,
    PRIMARY KEY (project_id, task_id),
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id)
  );
  CREATE TABLE IF NOT EXISTS latex_ai_task_source_reads (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    thread_id INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    path TEXT NOT NULL,
    from_line INTEGER NOT NULL,
    to_line INTEGER NOT NULL,
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id, thread_id),
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id)
  );
  CREATE TABLE IF NOT EXISTS latex_ai_task_source_read_spans (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    thread_id INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    from_offset INTEGER NOT NULL CHECK (from_offset >= 0),
    to_offset INTEGER NOT NULL CHECK (to_offset > from_offset),
    PRIMARY KEY (project_id, task_id, thread_id),
    FOREIGN KEY (project_id, task_id, thread_id)
      REFERENCES latex_ai_task_source_reads(project_id, task_id, thread_id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_ai_task_citation_reads (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    thread_id INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    citation_key TEXT NOT NULL,
    path TEXT NOT NULL,
    from_line INTEGER NOT NULL,
    to_line INTEGER NOT NULL,
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id, thread_id),
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id)
  );
  CREATE TABLE IF NOT EXISTS latex_ai_task_citation_read_spans (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    thread_id INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    citation_key TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    from_offset INTEGER NOT NULL CHECK (from_offset >= 0),
    to_offset INTEGER NOT NULL CHECK (to_offset > from_offset),
    PRIMARY KEY (project_id, task_id, thread_id),
    FOREIGN KEY (project_id, task_id, thread_id)
      REFERENCES latex_ai_task_citation_reads(project_id, task_id, thread_id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_ai_task_evidence_origins (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    thread_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('source', 'citation')),
    revision INTEGER NOT NULL,
    selection TEXT NOT NULL,
    grants TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id, thread_id, kind),
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id) ON DELETE CASCADE,
    FOREIGN KEY (project_id, revision) REFERENCES latex_snapshots(project_id, revision) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS latex_ai_task_origins_by_snapshot ON latex_ai_task_evidence_origins(project_id, revision);
  CREATE TRIGGER IF NOT EXISTS latex_ai_task_origins_snapshot_released AFTER UPDATE OF payload ON latex_snapshots
  WHEN NEW.payload IS NULL AND OLD.payload IS NOT NULL BEGIN
    DELETE FROM latex_ai_task_evidence_origins WHERE project_id = NEW.project_id AND revision = NEW.revision;
  END;
  CREATE TABLE IF NOT EXISTS latex_ai_task_prepared_versions (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    evidence TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id, revision),
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id) ON DELETE CASCADE,
    FOREIGN KEY (project_id, revision) REFERENCES latex_snapshots(project_id, revision) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS latex_ai_task_prepared_by_snapshot ON latex_ai_task_prepared_versions(project_id, revision);
  CREATE TRIGGER IF NOT EXISTS latex_ai_task_prepared_snapshot_released AFTER UPDATE OF payload ON latex_snapshots
  WHEN NEW.payload IS NULL AND OLD.payload IS NOT NULL BEGIN
    DELETE FROM latex_ai_task_prepared_versions WHERE project_id = NEW.project_id AND revision = NEW.revision;
  END;
  CREATE TABLE IF NOT EXISTS latex_ai_restored_citation_saves (
    project_id TEXT NOT NULL,
    logical_revision INTEGER NOT NULL CHECK (logical_revision > snapshot_revision),
    snapshot_revision INTEGER NOT NULL CHECK (snapshot_revision > 0),
    snapshot_id TEXT NOT NULL,
    snapshot_digest TEXT NOT NULL CHECK (length(snapshot_digest) = 64),
    history_id TEXT NOT NULL CHECK (length(history_id) BETWEEN 1 AND 128),
    PRIMARY KEY (project_id, logical_revision),
    FOREIGN KEY (project_id, snapshot_revision) REFERENCES latex_snapshots(project_id, revision) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS latex_ai_restored_citation_saves_by_snapshot
    ON latex_ai_restored_citation_saves(project_id, snapshot_revision, snapshot_id);
  CREATE TABLE IF NOT EXISTS latex_ai_restored_citations (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    logical_revision INTEGER NOT NULL,
    thread_id INTEGER NOT NULL,
    citation_key TEXT NOT NULL CHECK (length(citation_key) BETWEEN 1 AND 128),
    path TEXT NOT NULL CHECK (length(path) BETWEEN 1 AND 240),
    from_line INTEGER NOT NULL CHECK (from_line > 0),
    to_line INTEGER NOT NULL CHECK (to_line >= from_line),
    recorded_at TEXT NOT NULL,
    from_offset INTEGER NOT NULL CHECK (from_offset >= 0),
    to_offset INTEGER NOT NULL CHECK (to_offset > from_offset),
    grants TEXT NOT NULL CHECK (length(grants) <= 1024 AND json_valid(grants) AND json_type(grants) = 'array'
      AND json_array_length(grants) <= ${evidenceGrantLimit}),
    PRIMARY KEY (project_id, task_id, logical_revision, thread_id),
    FOREIGN KEY (project_id, logical_revision) REFERENCES latex_ai_restored_citation_saves(project_id, logical_revision) ON DELETE CASCADE,
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS latex_ai_restored_citations_by_save ON latex_ai_restored_citations(project_id, logical_revision);
  CREATE INDEX IF NOT EXISTS latex_ai_restored_citations_by_thread
    ON latex_ai_restored_citations(project_id, task_id, thread_id, logical_revision);
  CREATE TRIGGER IF NOT EXISTS latex_ai_restored_citations_snapshot_released AFTER UPDATE OF payload ON latex_snapshots
  WHEN NEW.payload IS NULL AND OLD.payload IS NOT NULL BEGIN
    DELETE FROM latex_ai_restored_citations
    WHERE project_id = NEW.project_id AND logical_revision IN (
      SELECT logical_revision FROM latex_ai_restored_citation_saves
      WHERE project_id = NEW.project_id AND snapshot_revision = NEW.revision AND snapshot_id = NEW.id
    ) AND (EXISTS (
      SELECT 1 FROM latex_ai_restored_citations AS newer
      WHERE newer.project_id = latex_ai_restored_citations.project_id AND newer.task_id = latex_ai_restored_citations.task_id
        AND newer.thread_id = latex_ai_restored_citations.thread_id AND newer.logical_revision > latex_ai_restored_citations.logical_revision
    ) OR EXISTS (
      SELECT 1 FROM latex_ai_task_citation_reads AS newer
      WHERE newer.project_id = latex_ai_restored_citations.project_id AND newer.task_id = latex_ai_restored_citations.task_id
        AND newer.thread_id = latex_ai_restored_citations.thread_id AND newer.revision > latex_ai_restored_citations.logical_revision
    ));
    UPDATE latex_ai_restored_citations SET grants = '[]'
    WHERE project_id = NEW.project_id AND grants <> '[]' AND logical_revision IN (
      SELECT logical_revision FROM latex_ai_restored_citation_saves
      WHERE project_id = NEW.project_id AND snapshot_revision = NEW.revision AND snapshot_id = NEW.id
    );
  END;
  ${proposalRoundSchema}
  CREATE TABLE IF NOT EXISTS latex_ai_proposal_reversals (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    round INTEGER NOT NULL,
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    receipt TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id, round),
    UNIQUE (project_id, actor_id, operation_id),
    FOREIGN KEY (project_id, task_id, round) REFERENCES latex_ai_proposal_decisions(project_id, task_id, round) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_ai_proposal_reversal_continuations (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    round INTEGER NOT NULL,
    continuations TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id, round),
    FOREIGN KEY (project_id, task_id, round) REFERENCES latex_ai_proposal_reversals(project_id, task_id, round) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_ai_proposal_reconsiderations (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    round INTEGER NOT NULL CHECK (round BETWEEN 1 AND ${proposalRoundLimit - 1}),
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    receipt TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id, round),
    UNIQUE (project_id, actor_id, operation_id),
    FOREIGN KEY (project_id, task_id, round) REFERENCES latex_ai_proposal_decisions(project_id, task_id, round) ON DELETE CASCADE
  );
  ${projectHostSchema}
  ${cloudTaskEvidenceSchema}
  CREATE TABLE IF NOT EXISTS latex_ai_mcp_client_observations (
    digest TEXT PRIMARY KEY,
    name TEXT,
    version TEXT
  );
  CREATE TABLE IF NOT EXISTS latex_ai_review_writers (
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    grant_id TEXT NOT NULL,
    connection_number INTEGER NOT NULL CHECK (connection_number > 0),
    PRIMARY KEY (project_id, grant_id),
    UNIQUE (project_id, connection_number)
  );
  CREATE TRIGGER IF NOT EXISTS latex_ai_mcp_client_task_removed AFTER DELETE ON latex_ai_task_hosts BEGIN
    DELETE FROM latex_ai_mcp_client_observations WHERE digest = OLD.digest;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_ai_mcp_client_task_replaced AFTER UPDATE OF digest ON latex_ai_task_hosts
  WHEN OLD.digest <> NEW.digest BEGIN
    DELETE FROM latex_ai_mcp_client_observations WHERE digest = OLD.digest;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_ai_mcp_client_project_removed AFTER DELETE ON latex_ai_project_hosts BEGIN
    DELETE FROM latex_ai_mcp_client_observations WHERE digest = OLD.digest;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_ai_revoke_removed_editor AFTER DELETE ON latex_project_members
  WHEN OLD.role = 'editor' BEGIN
    DELETE FROM latex_ai_task_hosts WHERE project_id = OLD.project_id AND grantor_id = OLD.account_id
      AND grantor_id <> (SELECT owner_id FROM latex_projects WHERE id = OLD.project_id);
  END;
  CREATE TRIGGER IF NOT EXISTS latex_ai_revoke_demoted_editor AFTER UPDATE ON latex_project_members
  WHEN OLD.role = 'editor' AND (NEW.role <> OLD.role OR NEW.account_id <> OLD.account_id OR NEW.project_id <> OLD.project_id) BEGIN
    DELETE FROM latex_ai_task_hosts WHERE project_id = OLD.project_id AND grantor_id = OLD.account_id
      AND grantor_id <> (SELECT owner_id FROM latex_projects WHERE id = OLD.project_id);
  END;
  CREATE TRIGGER IF NOT EXISTS latex_ai_revoke_replaced_editor AFTER INSERT ON latex_project_members
  WHEN NEW.role = 'viewer' BEGIN
    DELETE FROM latex_ai_task_hosts WHERE project_id = NEW.project_id AND grantor_id = NEW.account_id
      AND grantor_id <> (SELECT owner_id FROM latex_projects WHERE id = NEW.project_id);
  END;
  CREATE TRIGGER IF NOT EXISTS latex_ai_revoke_transferred_project AFTER UPDATE OF owner_id ON latex_projects
  WHEN OLD.owner_id <> NEW.owner_id BEGIN
    DELETE FROM latex_ai_task_hosts WHERE project_id = OLD.id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_ai_revoke_decision_delegate_removed AFTER DELETE ON latex_project_members BEGIN
    ${revokeDecisionDelegationsForMember('OLD')}
  END;
  CREATE TRIGGER IF NOT EXISTS latex_ai_revoke_decision_delegate_demoted AFTER UPDATE OF role ON latex_project_members
  WHEN NEW.role = 'viewer' BEGIN
    ${revokeDecisionDelegationsForMember('NEW')}
  END;
  CREATE TRIGGER IF NOT EXISTS latex_ai_revoke_decision_delegate_replaced AFTER INSERT ON latex_project_members
  WHEN NEW.role = 'viewer' BEGIN
    ${revokeDecisionDelegationsForMember('NEW')}
  END;
  CREATE TRIGGER IF NOT EXISTS latex_ai_revoke_decision_delegate_transferred AFTER UPDATE OF owner_id ON latex_projects
  WHEN OLD.owner_id <> NEW.owner_id BEGIN
    DELETE FROM latex_ai_task_decision_delegates WHERE project_id = OLD.id;
  END;
`;

function fail(code, details) {
  throw Object.assign(new Error(code), { code }, details);
}

const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
const nonnegativeId = (value) => Number.isSafeInteger(value) && value >= 0;
const roundMetadata = (round) => round > 1 ? { round } : {};

function validSourceLines(lines, keys) {
  return lines && typeof lines === 'object' && !Array.isArray(lines) && Object.keys(lines).length === keys &&
    positiveId(lines.fromLine) && positiveId(lines.toLine) && lines.fromLine <= lines.toLine;
}

function parseAction(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('ai-task-input');
  if (input.type === 'cancel') {
    if (Object.keys(input).length !== 2 || !positiveId(input.taskId)) fail('ai-task-input');
    return { type: 'cancel', taskId: input.taskId };
  }
  const { type, threadIds, revision, instructions, mode, useLatestIfUnchanged, sourceRange: requestedRange, decisionDelegateThreadId } = input;
  const keys = 4 + Number(mode !== undefined) + Number(useLatestIfUnchanged === true) + Number(requestedRange !== undefined) +
    Number(decisionDelegateThreadId !== undefined);
  if (type !== 'create' || !validReviewTaskMode(mode) || Object.keys(input).length !== keys ||
      (useLatestIfUnchanged !== undefined && useLatestIfUnchanged !== true) || !Array.isArray(threadIds) ||
      !threadIds.length || threadIds.length > 8 || !threadIds.every(positiveId) ||
      new Set(threadIds).size !== threadIds.length || !positiveId(revision) ||
      typeof instructions !== 'string' || instructions.length > 4_000 || !instructions.isWellFormed() ||
      !instructions.trim()) fail('ai-task-input');
  if (decisionDelegateThreadId !== undefined && !threadIds.includes(decisionDelegateThreadId)) fail('ai-task-input');
  let sourceRange;
  if (requestedRange !== undefined) {
    if (!validSourceLines(requestedRange, 3) || !threadIds.includes(requestedRange.threadId)) fail('ai-task-input');
    const { threadId, fromLine, toLine } = requestedRange;
    sourceRange = { threadId, fromLine, toLine };
  }
  return { type, threadIds, revision, instructions: instructions.trim(), ...(mode && { mode }), ...(useLatestIfUnchanged && { useLatestIfUnchanged }),
    ...(sourceRange && { sourceRange }), ...(decisionDelegateThreadId && { decisionDelegateThreadId }) };
}

function readTask({ waiting_task, canceled_at, claimed_at, proposal_submitted_at, proposal_decided_at, proposal_round }) {
  const task = JSON.parse(waiting_task);
  if (proposal_submitted_at) task.proposalSubmittedAt = proposal_submitted_at;
  if (proposal_round > 1) task.proposalRound = proposal_round;
  if (canceled_at) return { ...task, status: 'canceled', canceledAt: canceled_at };
  if (proposal_decided_at) return { ...task, status: 'reviewed', proposalDecidedAt: proposal_decided_at };
  if (proposal_submitted_at) return { ...task, status: 'review' };
  return claimed_at ? { ...task, status: 'processing', claimedAt: claimed_at } : task;
}

function visibleDecision(value) {
  const { threadContinuations, ...decision } = JSON.parse(value);
  return decision;
}

function mcpDiscussionEvent(row, projectId, taskId, visibleEvidence, includeReplies) {
  const event = JSON.parse(row.event);
  const { actor, body, anchor, revision, committedAt, reviewDecision } = event;
  const writer = row.writer && JSON.parse(row.writer);
  const structuredReply = row.reply && JSON.parse(row.reply);
  const replyConclusion = row.conclusion && JSON.parse(row.conclusion);
  const details = writer && projectReviewReplyDetails(projectId, event, { writer, structuredReply, replyConclusion }, visibleEvidence);
  return { id: row.event_id, threadId: row.thread_id, type: row.type, body, committedAt,
    ...(writer ? { actor: { ...(details.replyAuthorId && { id: details.replyAuthorId }), role: writer.role, displayName: writer.displayName, kind: 'ai', mcpClient: writer.mcpClient } }
      : actor && { actor: { role: actor.role, displayName: actor.displayName } }),
    // A plain follow-up may refer to an older save. Keep the event's own
    // revision even when the app didn't send a structured recommendation.
    ...(writer && { revision, ...details }),
    ...(reviewDecision && reviewDecision.taskId === taskId && { reviewDecision, revision,
      ...(includeReplies && event.unselectedOptions && { unselectedOptions: event.unselectedOptions }) }),
    ...(row.type === 'thread' && anchor && { revision, anchor: { path: anchor.path, quote: anchor.quote } }) };
}

function shortReviewText(value) {
  const text = value.trim().replace(/\s+/gu, ' ');
  return previewPointPrefix(text, 160) === text ? text : previewPointPrefix(text, 159) + '…';
}

function mcpReviewUpdate(row, projectId, includeReplies) {
  const { actor, body, committedAt, replyAuthorId, conclusion, position, agreesWithReplyId, disagreesWithReplyId,
    structuredReply, reviewDecision } = mcpDiscussionEvent(row, projectId, row.task_id, undefined, includeReplies);
  const pointStances = [...new Set(structuredReply?.points?.map(point => point.stance))];
  return { taskId: row.task_id, threadId: row.thread_id, replyId: row.event_id, revision: row.revision, committedAt, actor,
    kind: reviewDecision ? 'author-decision' : row.writer ? 'task-reply' : 'thread-reply',
    ...(row.canceled_at && { taskCanceled: true }), preview: shortReviewText(body),
    ...(replyAuthorId && { replyAuthorId }), ...(conclusion && { conclusion: shortReviewText(conclusion) }),
    ...(position && { position }), ...(pointStances.length && { pointStances }),
    ...(agreesWithReplyId && { agreesWithReplyId }), ...(disagreesWithReplyId && { disagreesWithReplyId }),
    ...(reviewDecision && { outcome: reviewDecision.outcome, ...(includeReplies && reviewDecision.selectedReplyId &&
      { selectedReplyId: reviewDecision.selectedReplyId, pointIndex: reviewDecision.pointIndex }) }) };
}

function decisionOutcome(accepted, reverted) {
  if (reverted) return 'reverted';
  return accepted ? 'accepted' : 'declined';
}

function selectPreparedEvidence(evidence, include) {
  const sourceReads = evidence.sourceReads?.filter(include) ?? [];
  const citationReads = evidence.citationReads?.filter(include) ?? [];
  const matchingSpans = (spans = [], reads) => spans.filter(({ threadId }) =>
    reads.some((read) => read.threadId === threadId));
  const sourceReadSpans = matchingSpans(evidence.sourceReadSpans, sourceReads);
  const citationReadSpans = matchingSpans(evidence.citationReadSpans, citationReads);
  const evidenceOrigins = evidence.evidenceOrigins?.filter(({ kind, threadId }) =>
    (kind === 'source' ? sourceReads : citationReads).some((read) => read.threadId === threadId));
  return { ...(sourceReads.length && { sourceReads }), ...(sourceReadSpans.length && { sourceReadSpans }),
    ...(citationReads.length && { citationReads }), ...(citationReadSpans.length && { citationReadSpans }),
    ...(evidenceOrigins?.length && { evidenceOrigins }) };
}

function preparedSelection({ path, key = null }, { from, to }) {
  return createHash('sha256').update(JSON.stringify([path, key, from, to])).digest('base64url');
}

function readTaskEvidence(row, include = () => true) {
  const sourceReads = JSON.parse(row.source_reads);
  const sourceReadSpans = JSON.parse(row.source_read_spans);
  const citationReads = JSON.parse(row.citation_reads);
  const citationReadSpans = JSON.parse(row.citation_read_spans);
  const evidenceOrigins = [];
  for (const { kind, threadId, revision, selection, grants } of JSON.parse(row.evidence_origins)) {
    const read = (kind === 'source' ? sourceReads : citationReads).find((item) => item.threadId === threadId);
    const span = (kind === 'source' ? sourceReadSpans : citationReadSpans).find((item) => item.threadId === threadId);
    // Older servers can overwrite the shared receipt without writing an origin.
    if (read?.revision === revision && span && preparedSelection(read, span) === selection) {
      evidenceOrigins.push({ kind, threadId, grants });
    }
  }
  return selectPreparedEvidence({ sourceReads, sourceReadSpans, citationReads, citationReadSpans, evidenceOrigins }, include);
}

function includeRestoredCitations(evidence, rows) {
  if (!rows.length) return evidence;
  const { citationReads = [], citationReadSpans = [], evidenceOrigins = [], ...sourceEvidence } = evidence;
  const restoredThreads = new Set(rows.map(row => row.threadId));
  const isOtherThread = ({ threadId }) => !restoredThreads.has(threadId);
  const byThread = (left, right) => left.threadId - right.threadId;
  const reads = citationReads.filter(isOtherThread);
  const spans = citationReadSpans.filter(isOtherThread);
  const origins = evidenceOrigins.filter(origin => origin.kind !== 'citation' || isOtherThread(origin));
  for (const { from, to, grants, ...read } of rows) {
    reads.push(read);
    spans.push({ threadId: read.threadId, from, to });
    const recordedGrants = JSON.parse(grants);
    if (recordedGrants.length) origins.push({ kind: 'citation', threadId: read.threadId, grants: recordedGrants });
  }
  origins.sort((left, right) => Number(left.kind === 'citation') - Number(right.kind === 'citation') || byThread(left, right));
  return { ...sourceEvidence, citationReads: reads.sort(byThread), citationReadSpans: spans.sort(byThread),
    ...(origins.length && { evidenceOrigins: origins }) };
}

function parseProposal({ operationId, baseRevision, rationale, questions = [], changes, allowUnchangedBaseline, round }) {
  if (!/^[A-Za-z0-9_-]{1,128}$/u.test(operationId) || !positiveId(baseRevision) ||
      (round !== undefined && (!positiveId(round) || round > proposalRoundLimit)) ||
      !rationale.isWellFormed() || !rationale.trim() ||
      questions.some((question) => !question.isWellFormed() || !question.trim())) fail('proposal-input');
  const edits = changes.map(({ threadId, from, to, occurrence, before, after }, index) => {
    const offsets = from !== undefined || to !== undefined;
    if (offsets && (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to <= from || occurrence !== undefined) ||
        !before.isWellFormed() || !after.isWellFormed() || before === after) {
      fail('proposal-input', { changeId: index + 1, reason: 'invalid-change' });
    }
    return { threadId, ...(offsets && { from, to }), ...(occurrence !== undefined && { occurrence }), before, after };
  });
  return { baseRevision, ...(round > 1 && { round }), ...(allowUnchangedBaseline && { allowUnchangedBaseline }), rationale: rationale.trim(),
    questions: questions.map((question) => question.trim()), changes: edits };
}

const suggestionEditKeys = ['path', 'quote', 'replacement'];
const suggestionEditUnits = 2_048;
const suggestionChangeLimit = 8;
const suggestionText = (value, length) => typeof value === 'string' && value.length <= length && value.isWellFormed();

function parseMcpSuggestionEdit(edit) {
  if (!edit || typeof edit !== 'object' || Array.isArray(edit) || Object.keys(edit).length !== suggestionEditKeys.length) fail('suggest-input');
  const { path, quote, replacement } = edit;
  if (!suggestionText(path, 240) || !suggestionText(quote, suggestionEditUnits) || !quote.length ||
      !suggestionText(replacement, suggestionEditUnits) || replacement === quote) fail('suggest-input');
  try { projectPath(path); } catch { fail('suggest-input'); }
  return { path, quote, replacement };
}

function parseMcpSuggestion(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('suggest-input');
  const { operationId, expectedRevision, path, quote, replacement, changes, rationale, questions = [] } = input;
  const allowed = ['operationId', 'expectedRevision', ...suggestionEditKeys, 'changes', 'rationale', 'questions'];
  if (Object.keys(input).some(key => !allowed.includes(key)) || typeof operationId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/u.test(operationId) || !positiveId(expectedRevision) ||
      !suggestionText(rationale, 2_000) || !rationale.trim() || !Array.isArray(questions) || questions.length > 4 ||
      [...questions].some(question => !suggestionText(question, 500) || !question.trim())) fail('suggest-input');
  const grouped = Object.hasOwn(input, 'changes');
  if (grouped && (suggestionEditKeys.some(key => Object.hasOwn(input, key)) ||
      !Array.isArray(changes) || changes.length < 1 || changes.length > suggestionChangeLimit)) fail('suggest-input');
  const edits = grouped ? { changes: [...changes].map(parseMcpSuggestionEdit) } : parseMcpSuggestionEdit({ path, quote, replacement });
  return { operationId, expectedRevision, ...edits, rationale: rationale.trim(),
    questions: questions.map(question => question.trim()) };
}

const referenceInputKeys = ['operationId', 'expectedRevision', 'bibPath', 'bibtex', 'doi', 'rationale'];
const referenceLibraryLimit = 16;
const referenceLibraryBytes = 128 * 1024;
const referenceAnchorUnits = 512;
const referenceMainScanUnits = 64 * 1024;
const bibFile = /\.bib$/iu;
const linkedReferenceFields = new Set(['crossref', 'xref', 'xdata', 'related', 'entryset', 'ids']);

function parseMcpReference(input, probe) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('reference-input');
  const { operationId, expectedRevision, bibPath, bibtex, doi: rawDoi, rationale } = input;
  const validEntry = probe ? rawDoi !== undefined && bibtex === undefined
    : suggestionText(bibtex, maxMcpReferenceBibtexBytes) && Buffer.byteLength(bibtex) <= maxMcpReferenceBibtexBytes;
  if (Object.keys(input).some(key => !referenceInputKeys.includes(key)) || typeof operationId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/u.test(operationId) || !positiveId(expectedRevision) ||
      !validEntry || rationale !== undefined && (!suggestionText(rationale, 2_000) || !rationale.trim())) fail('reference-input');
  if (bibPath !== undefined) {
    if (!suggestionText(bibPath, 240) || !bibFile.test(bibPath)) fail('reference-input');
    try { projectPath(bibPath); } catch { fail('reference-input'); }
  }
  const doi = rawDoi === undefined ? undefined : normalizeReferenceDoi(rawDoi);
  // Keep the digest of older operations without rationale stable across upgrades.
  return { operationId, expectedRevision, reference: { ...(bibPath !== undefined && { bibPath }),
    ...(doi ? { doi } : { bibtex }), ...(rationale !== undefined && { customRationale: true }) },
    rationale: rationale?.trim() ?? 'Review this bibliography entry.', questions: [] };
}

function referenceBlocks(source, errorCode) {
  try { return bibtexBlocks(source); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    fail(errorCode);
  }
}

function readMcpReferenceEntry(bibtex, requestedDoi) {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]|\r(?!\n)/u.test(bibtex)) fail('reference-entry-invalid');
  const source = bibtex.trim();
  const [entry, extra] = referenceBlocks(source, 'reference-entry-invalid');
  if (!entry?.key || extra || entry.from !== 0 || entry.to !== source.length || !validReferenceKey(entry.key) ||
      entry.key.length > 128 || ['xdata', 'set'].includes(entry.type) || !entry.fields.length ||
      entry.fields.some(field => linkedReferenceFields.has(field.name) || !bibtexFieldLiteral(field)) ||
      new Set(entry.fields.map(({ name }) => name)).size !== entry.fields.length) fail('reference-entry-invalid');
  const field = entry.fields.find(({ name }) => name === 'doi');
  const doi = field && normalizeDoi(bibtexFieldLiteral(field)?.contents);
  if (field && !doi || requestedDoi && doi !== requestedDoi) fail('reference-entry-invalid');
  return { source, key: entry.key, keyFrom: entry.keyFrom, doi };
}

function readMcpReferenceLibrary(doc, bibPath, doi) {
  const choices = [];
  const entries = [];
  let fileCount = 0;
  let bytes = 0;
  for (const path of projectMaps(doc).files.keys()) {
    if (!bibFile.test(path)) continue;
    const file = openProjectManuscriptFile(doc, path);
    if (!file || ++fileCount > referenceLibraryLimit || file.length > referenceLibraryBytes - bytes) fail('reference-library-unavailable');
    const source = file.toString();
    bytes += Buffer.byteLength(source);
    if (bytes > referenceLibraryBytes || !source.isWellFormed() || /\r(?!\n)/u.test(source)) fail('reference-library-unavailable');
    if (source.length && !source.trim()) continue;
    if (bibPath === undefined || path === bibPath) choices.push({ path, source });
    for (const { key, fields } of referenceBlocks(source, 'reference-library-unavailable')) {
      if (!key) continue;
      const entry = { key, path };
      entries.push(entry);
      for (const field of fields) {
        if (field.name === 'ids') {
          const aliases = bibtexKeyList(field);
          if (!aliases) fail('reference-library-unavailable');
          for (const alias of aliases) entries.push({ key: alias, path, alias: true });
        }
        if (doi && field.name === 'doi') {
          const literal = bibtexFieldLiteral(field);
          if (!literal) fail('reference-library-unavailable');
          if (normalizeDoi(literal.contents) === doi) entry.doi = doi;
        }
      }
    }
  }
  if (choices.length !== 1) fail('reference-library-unavailable');
  return { ...choices[0], entries, bytes };
}

function planMcpReferenceAppend({ path, source, entries, bytes }, entry) {
  const parsed = { blocks: [], entries: [{ key: entry.key, details: {} }] };
  const [{ proposed: key }] = intakeRows(parsed, { entries, damaged: [] });
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const record = entry.source.slice(0, entry.keyFrom) + key + entry.source.slice(entry.keyFrom + entry.key.length);
  const separator = source ? source.endsWith('\n') ? newline : newline.repeat(2) : '';
  const addition = separator + record.replace(/\r?\n/gu, newline) + newline;
  if (bytes + Buffer.byteLength(addition) > referenceLibraryBytes) fail('reference-library-unavailable');
  if (!source.length) return { key, edit: { path, quote: '', replacement: addition } };
  const anchorUnits = Math.min(referenceAnchorUnits, suggestionEditUnits - addition.length);
  // Keep the anchor on the tail of the saved file. Grow it only when a
  // repeated suffix would be ambiguous. Never split a UTF-16 pair or CRLF.
  for (const units of [48, 96, 192, 384, anchorUnits]) {
    let start = Math.max(0, source.length - Math.min(units, anchorUnits));
    if (splitsSurrogatePair(source, start) || source[start - 1] === '\r' && source[start] === '\n') start++;
    const quote = source.slice(start);
    if (quote.trim() && source.indexOf(quote) === start) return { key, edit: { path, quote, replacement: quote + addition } };
  }
  fail('reference-library-unavailable');
}

// The discussion uses actual saved TeX. The first-entry change has its own private file identity.
function firstMcpReferenceDiscussion(doc, bibPath) {
  const path = projectMaps(doc).settings.get('main');
  const file = typeof path === 'string' && texFile(path) && openProjectManuscriptFile(doc, path);
  if (!file?.length) fail('reference-library-unavailable');
  const source = file.toString();
  if (source.length <= referenceMainScanUnits) {
    const code = literalSource(source);
    let declaration;
    for (const { name, from, to } of sourceCommands(code)) {
      const classic = name === 'bibliography';
      if (!classic && name !== 'addbibresource') continue;
      const options = !classic && texGroup(code, to, '[', ']');
      const group = texGroup(code, options?.to ?? to);
      if (!group || group.to - from > referenceAnchorUnits) continue;
      const names = classic ? group.text.split(',') : [group.text];
      if (!names.some((argument) => {
        const name = argument.trim();
        if (!name || /[\\#{}$]/u.test(name)) return false;
        const relative = classic && !bibFile.test(name) ? name + '.bib' : name;
        return resolveProjectPath(path, relative) === bibPath;
      })) continue;
      const quote = source.slice(from, group.to);
      if (quote.isWellFormed()) {
        if (declaration) { declaration = null; break; }
        declaration = { file, path, from, quote };
      }
    }
    if (declaration) return declaration;
  }
  const from = source.search(/\S/u);
  let to = Math.min(source.length, from + referenceAnchorUnits);
  if (splitsSurrogatePair(source, to) || source[to - 1] === '\r' && source[to] === '\n') to--;
  const quote = from >= 0 && source.slice(from, to);
  if (!quote || !quote.isWellFormed() || locateUniqueSavedQuote(file, quote).from !== from) fail('reference-library-unavailable');
  return { file, path, from, quote };
}

// The member feed only needs the proposed entry's display fields. The saved
// quote is an insertion anchor and may describe a completely unrelated work.
function referenceCard(change) {
  const { path, before, after } = JSON.parse(change);
  if (!after.startsWith(before)) return;
  const [entry] = bibtexBlocks(after.slice(before.length).trim());
  if (!entry?.key) return;
  const field = name => bibtexFieldLiteral(entry.fields.find(item => item.name === name))?.contents ?? '';
  const title = field('title').replace(/[{}]/gu, '').replace(/\\([%#$&_])/gu, '$1').replace(/\s+/gu, ' ').trim();
  const year = /^(\d{4})(?:-|$)/u.exec((field('year') || field('date')).trim())?.[1];
  const preview = previewPointPrefix(title, 240);
  return { key: entry.key, path, ...(preview && { title: preview }), ...(year && { year }) };
}

function storedMcpReference(proposal) {
  const [change, extra] = proposal.changes;
  if (!change || extra || !change.after.startsWith(change.before)) fail('reference-library-unavailable');
  const { key, doi } = readMcpReferenceEntry(change.after.slice(change.before.length));
  return { path: change.path, key, ...(doi && { doi }) };
}

function verifyAppliedMcpReference(doc, { path, key, doi }) {
  const { entries } = readMcpReferenceLibrary(doc, path, doi);
  const foldedKey = key.toLowerCase();
  const matches = entries.filter(entry => entry.key.toLowerCase() === foldedKey);
  const [entry] = matches;
  return matches.length === 1 && entry.key === key && entry.path === path && !entry.alias &&
    (!doi || entry.doi === doi && entries.filter(item => item.doi === doi).length === 1);
}

function validateMcpReferenceApplication(savedDoc, liveDoc, proposal, currentRevision) {
  const conflict = () => fail('proposal-apply-conflict', { currentRevision, conflictingChangeIds: [1] });
  const reference = proposal.anchors.referenceAddition;
  let valid;
  try {
    const expected = storedMcpReference(proposal);
    valid = expected.path === reference.path && expected.key === reference.key && expected.doi === reference.doi &&
      verifyAppliedMcpReference(savedDoc, expected) && verifyAppliedMcpReference(liveDoc, expected);
  } catch (error) {
    if (!['reference-entry-invalid', 'reference-library-unavailable'].includes(error.code)) throw error;
  }
  if (!valid) conflict();
}

function overlapsProposalChange(changes, path, from, to) {
  return changes.some(previous => previous.path === path && previous.from < to && from < previous.to);
}

function locateProposalChange(change, target, id) {
  const { before, occurrence } = change;
  const { source, from: start, to: end } = target;
  const conflict = (reason) => fail('proposal-change-conflict', { changeId: id, reason });
  let { from, to } = change;
  if (from === undefined) {
    const selected = source.slice(start, end);
    let match = selected.indexOf(before);
    if (occurrence === undefined && match !== -1 && selected.includes(before, match + 1)) conflict('ambiguous-quote');
    for (let index = 1; index < occurrence && match !== -1; index++) match = selected.indexOf(before, match + 1);
    if (match === -1) conflict('quote-not-in-selection');
    from = start + match;
    to = from + before.length;
  }
  if (from < start || to > end) conflict('outside-selection');
  if (splitsSurrogatePair(source, from) || splitsSurrogatePair(source, to)) conflict('invalid-character-boundary');
  if (source.slice(from, to) !== before) conflict('source-text-changed');
  return { from, to };
}

function parseDecision(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('proposal-decision-input');
  const { acceptedChangeIds, expectedRevision, roomEpoch, round } = input;
  if (Object.keys(input).length !== (round === undefined ? 3 : 4) ||
      (round !== undefined && (!positiveId(round) || round > proposalRoundLimit))) fail('proposal-decision-input');
  if (!Array.isArray(acceptedChangeIds) || acceptedChangeIds.length > 8 || !acceptedChangeIds.every(positiveId) ||
      new Set(acceptedChangeIds).size !== acceptedChangeIds.length || !positiveId(expectedRevision) ||
      typeof roomEpoch !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(roomEpoch)) fail('proposal-decision-input');
  return { acceptedChangeIds: [...acceptedChangeIds].sort((a, b) => a - b), expectedRevision, roomEpoch,
    ...(round > 1 && { round }) };
}

function parseProposalDecisionAction(input, actionType, inputError) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(inputError);
  const { type, decisionOperationId, expectedRevision, roomEpoch, round } = input;
  if (Object.keys(input).length !== 5 || type !== actionType || !Number.isInteger(round) || round < 1 || round > proposalRoundLimit ||
      typeof decisionOperationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(decisionOperationId) || !positiveId(expectedRevision) ||
      typeof roomEpoch !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(roomEpoch)) fail(inputError);
  return { type, decisionOperationId, expectedRevision, roomEpoch, round };
}

function parseCompilationReport(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('compilation-report-input');
  const { roomEpoch, decisionOperationId, revision, outcome, diagnostics } = input;
  if (Object.keys(input).length !== (diagnostics === undefined ? 4 : 5) ||
      (diagnostics !== undefined && (outcome !== 'failed' || !validCompileReportDiagnostics(diagnostics)))) fail('compilation-report-input');
  if (typeof roomEpoch !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(roomEpoch) ||
      typeof decisionOperationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(decisionOperationId) ||
      !positiveId(revision) || !['compiled', 'failed'].includes(outcome)) fail('compilation-report-input');
  return { roomEpoch, decisionOperationId, revision, outcome, ...(diagnostics && { diagnostics }) };
}

function compilationReceipt(row, includeDiagnostics) {
  const receipt = JSON.parse(row.receipt);
  if (!includeDiagnostics) delete receipt.diagnostics;
  return receipt;
}

function hostDigest(audience, token) {
  return createHash('sha256').update('fellow/latex/host/v1\0').update(audience).update('\0').update(token).digest('hex');
}

function hostGrantId(digest) {
  return createHash('sha256').update('fellow/latex/host/grant-id/v1\0').update(digest, 'hex').digest('base64url');
}

function hostScopeDigest(audience, token) {
  return hostDigest(audience, typeof token === 'string' ? token : token.token);
}

function hostGrantOrigin(token, digest) {
  return { kind: typeof token === 'string' ? 'task' : 'project', grantId: hostGrantId(digest) };
}

export function mcpProjectAttribution(projectId, accountId, role, { grantId, kind, name, displayName = null } = {}) {
  const validLabel = value => typeof value === 'string' && value.length <= 120 && value.trim() && value.isWellFormed();
  if ((kind !== 'oauth' && kind !== 'personal') || typeof grantId !== 'string' || !mcpProjectGrantPattern.test(grantId) ||
      !validLabel(name) || (displayName !== null && !validLabel(displayName))) fail('access-denied');
  const reference = latexMcpProjectWriterReference(kind, grantId);
  return {
    submittingGrant: { kind: 'project', grantId: reference },
    submittedBy: { id: accountProjectMemberId(projectId, accountId), role, displayName },
    mcpClient: { kind, name },
  };
}

function sourceRangeExcerpt(source, { fromLine, toLine }) {
  let line = 1;
  let from = 0;
  let to = source.length;
  for (const end of source.matchAll(/\r\n?|\n/gu)) {
    if (line === toLine) {
      to = end.index;
      break;
    }
    line++;
    if (line === fromLine) from = end.index + end[0].length;
  }
  if (line !== toLine || to <= from || to - from > maxPreparedSourceUnits) return null;
  return { from, to, text: source.slice(from, to) };
}

// SQLite returns an owned snapshot. A synchronous manuscript projection only
// returns text and metadata, so inline figures can borrow its bytes until the
// temporary document is destroyed. Keep normal V1 copies for other consumers.
class ManuscriptReadDecoder extends Y.UpdateDecoderV1 {
  readBuf() {
    return readVarUint8Array(this.restDecoder);
  }
}

function withSourceDocument(payload, read, Decoder = Y.UpdateDecoderV1) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdateV2(doc, payload, undefined, Decoder);
    return read(doc);
  } finally { doc.destroy(); }
}

const grantBelongsToCurrentMember = `h.audience = $audience AND t.canceled_at IS NULL
  AND (h.grantor_id = p.owner_id OR (h.grantor_id = t.actor_id AND EXISTS (
    SELECT 1 FROM latex_project_members AS m WHERE m.project_id = t.project_id AND m.account_id = h.grantor_id AND m.role = 'editor'
  )))`;
const grantIsCurrent = `${grantBelongsToCurrentMember} AND h.expires_ms > $now`;

const mcpTaskRootFileVisible = mcpReviewAnchorVisible('root.event_frame', '$visibleFiles');
const mcpTaskVisibility = task => mcpTaskThreadsAllowAi(task, mcpTaskRootFileVisible);

// Keep only short, detached responses, never Yjs documents, grants or source
// slices that could pin an entire manuscript. A hit cannot extend the lifetime.
function recentManuscriptPages() {
  const pages = new Map();
  let retained = 0;
  let age = 0;
  let timer;
  function drop(key) {
    const page = pages.get(key);
    if (!page) return;
    retained -= page.serialized.byteLength;
    pages.delete(key);
  }
  // GreedyDual-Size under byte pressure. A tiny outline can save a large
  // snapshot decode. Age the scores as pages leave so an old expensive
  // result cannot permanently displace newly requested pages. The Map
  // remains ordered by creation time for expiry and ties.
  function evict(now) {
    let victim;
    let lowest;
    for (const [key, page] of pages) {
      if (page.expires <= now) return drop(key);
      if (victim === undefined || page.priority < lowest) {
        lowest = page.priority;
        victim = key;
      }
    }
    age = lowest;
    drop(victim);
  }
  function expire() {
    timer = undefined;
    for (const [key, page] of pages) {
      const delay = page.expires - performance.now();
      if (delay > 0) {
        timer = setTimeout(expire, Math.ceil(delay));
        timer.unref();
        break;
      }
      drop(key);
    }
  }
  return {
    get(key) {
      const page = pages.get(key);
      if (page && page.expires > performance.now()) {
        page.priority = age + page.cost;
        return page;
      }
      drop(key);
    },
    set(key, entry, snapshotBytes) {
      drop(key);
      const size = Buffer.byteLength(entry.serialized);
      if (size > 64 * 1024) return;
      const now = performance.now();
      while (retained + size > 4 * 1024 * 1024) evict(now);
      if (pages.size >= 512) drop(pages.keys().next().value);
      const cost = snapshotBytes / size;
      const serialized = Buffer.from(entry.serialized);
      retained += size;
      pages.set(key, { ...entry, serialized, cost, priority: age + cost, expires: now + 30_000 });
      if (!timer) expire();
    },
    clear() {
      clearTimeout(timer);
      timer = undefined;
      retained = 0;
      age = 0;
      pages.clear();
    },
  };
}

export function prepareLatexAiTasks(db, {
  readGeneration,
  transaction, access, editingAccess, ownerAccess, memberProjectFor, snapshotWithBytes, saveProposalSnapshot, commitTaskReply, commitMcpSuggestionThread,
  fileVisibility, visibleSavedFileVisibility, sourceFormat, now, requireReviewWrite, canRecordReviewEvidence,
  mcpActivityAttribution, recordProposalAdoption,
}) {
  const projectHosts = prepareProjectHosts(db, { transaction, editingAccess, now, hostDigest, hostGrantId,
    readableTasks(projectId, taskIds) {
      const visibleFiles = mcpVisibleTaskFiles(projectId);
      return taskIds.filter(taskId => permittedMcpTask(projectId, taskId, visibleFiles));
    },
  });
  const thread = db.prepare("SELECT actor_id FROM latex_review_events WHERE project_id = ? AND event_id = ? AND type = 'thread'");
  const threadAllowsAi = db.prepare(`SELECT 1 FROM ${reviewEventRows} AS root
    WHERE root.project_id = ? AND root.event_id = ? AND root.type = 'thread' AND ${mcpReviewThreadAllowsAi('root')}`);
  const isProjectEditor = db.prepare("SELECT 1 FROM latex_project_members WHERE project_id = ? AND account_id = ? AND role = 'editor'");
  const storeDecisionDelegate = db.prepare(`INSERT INTO latex_ai_task_decision_delegates
    (project_id, task_id, grantor_id, delegate_id) VALUES (?, ?, ?, ?)`);
  const removeDecisionDelegate = db.prepare('DELETE FROM latex_ai_task_decision_delegates WHERE project_id = ? AND task_id = ?');
  const decisionDelegate = db.prepare(`SELECT g.grantor_id FROM latex_ai_task_decision_delegates AS g
    JOIN latex_ai_tasks AS task USING (project_id, task_id)
    WHERE g.project_id = ? AND g.task_id = ? AND g.delegate_id = ? AND task.canceled_at IS NULL`);
  const source = db.prepare('SELECT format FROM latex_snapshots WHERE project_id = ? AND id = ?');
  const lastTask = db.prepare('SELECT task_id FROM latex_ai_tasks WHERE project_id = ? ORDER BY task_id DESC LIMIT 1');
  const latestProposalJoin = `LEFT JOIN latex_ai_task_proposals AS s
    ON s.project_id = t.project_id AND s.task_id = t.task_id AND s.round = ${latestRound}`;
  const automatedSuggestion = `t.create_operation GLOB '${mcpSuggestionOperationPrefix}*'`;
  // A pending addition already has a public key in its receipt. Reserve it
  // across files and authors until a decision or cancellation releases it.
  const pendingReferences = db.prepare(`SELECT
      json_extract(s.proposal, '$.anchors.referenceAddition.key') AS key,
      json_extract(s.proposal, '$.anchors.referenceAddition.doi') AS doi
    FROM latex_ai_tasks AS t ${latestProposalJoin}
    LEFT JOIN latex_ai_proposal_decisions AS d ON d.project_id = t.project_id AND d.task_id = t.task_id AND d.round = s.round
    WHERE t.project_id = ? AND t.canceled_at IS NULL AND d.round IS NULL
      AND json_type(s.proposal, '$.anchors.referenceAddition.key') = 'text'`);
  const pendingReviews = db.prepare(`SELECT t.task_id, t.actor_id, s.round AS proposal_round,
      ${automatedSuggestion} AS automated_suggestion
    FROM latex_ai_tasks AS t ${latestProposalJoin}
    LEFT JOIN latex_ai_proposal_decisions AS d ON d.project_id = t.project_id AND d.task_id = t.task_id AND d.round = s.round
    WHERE t.project_id = ? AND t.canceled_at IS NULL AND s.round IS NOT NULL AND d.round IS NULL
    ORDER BY t.task_id`);
  const projectUsage = db.prepare(`SELECT count(*) AS entries FROM latex_ai_tasks AS t WHERE t.project_id = ? AND ${activeTask}`);
  const ownerUsage = db.prepare(taskUsageSql + ' WHERE t.owner_id = ?');
  const serviceUsage = db.prepare(taskUsageSql);
  const taskCapacity = sharedCapacity('Active AI tasks', serviceTaskLimit);
  const taskBytes = sharedCapacity('AI task bytes', serviceTaskBytes);
  const proposalBytes = sharedCapacity('AI proposal bytes', serviceProposalBytes);
  const evidenceColumns = `
      (SELECT json_group_array(json_object('threadId', r.thread_id, 'revision', r.revision, 'path', r.path,
          'fromLine', r.from_line, 'toLine', r.to_line, 'recordedAt', r.recorded_at) ORDER BY r.thread_id)
        FROM latex_ai_task_source_reads AS r WHERE r.project_id = t.project_id AND r.task_id = t.task_id) AS source_reads,
      (SELECT json_group_array(json_object('threadId', s.thread_id, 'from', s.from_offset, 'to', s.to_offset) ORDER BY s.thread_id)
        FROM latex_ai_task_source_read_spans AS s JOIN latex_ai_task_source_reads AS r
          USING (project_id, task_id, thread_id, revision)
        WHERE s.project_id = t.project_id AND s.task_id = t.task_id) AS source_read_spans,
      (SELECT json_group_array(json_object('threadId', r.thread_id, 'revision', r.revision, 'key', r.citation_key, 'path', r.path,
          'fromLine', r.from_line, 'toLine', r.to_line, 'recordedAt', r.recorded_at) ORDER BY r.thread_id)
        FROM latex_ai_task_citation_reads AS r WHERE r.project_id = t.project_id AND r.task_id = t.task_id) AS citation_reads,
      (SELECT json_group_array(json_object('threadId', s.thread_id, 'from', s.from_offset, 'to', s.to_offset) ORDER BY s.thread_id)
        FROM latex_ai_task_citation_read_spans AS s JOIN latex_ai_task_citation_reads AS r
          USING (project_id, task_id, thread_id, revision, citation_key, recorded_at)
        WHERE s.project_id = t.project_id AND s.task_id = t.task_id) AS citation_read_spans,
      (SELECT json_group_array(json_object('kind', o.kind, 'threadId', o.thread_id, 'revision', o.revision,
          'selection', o.selection, 'grants', json(o.grants)) ORDER BY (o.kind = 'citation'), o.thread_id)
        FROM latex_ai_task_evidence_origins AS o WHERE o.project_id = t.project_id AND o.task_id = t.task_id) AS evidence_origins`;
  const taskEvidence = db.prepare(`SELECT ${evidenceColumns} FROM latex_ai_tasks AS t
    WHERE t.project_id = ? AND t.task_id = ?`);
  const preparedVersion = db.prepare(`SELECT evidence FROM latex_ai_task_prepared_versions
    WHERE project_id = ? AND task_id = ? AND revision = ?`);
  const savePreparedVersion = db.prepare(`INSERT INTO latex_ai_task_prepared_versions (project_id, task_id, revision, evidence)
    SELECT $project, $task, $revision, $evidence FROM latex_snapshots
    WHERE project_id = $project AND revision = $revision AND payload IS NOT NULL
    ON CONFLICT(project_id, task_id, revision) DO NOTHING`);
  const page = db.prepare(`SELECT t.task_id, t.waiting_task, t.canceled_at, t.actor_id, h.claimed_at, h.expires_ms, h.digest AS host_digest,
      ${evidenceColumns}, ${automatedSuggestion} AS automated_suggestion,
      CASE WHEN json_type(s.proposal, '$.anchors.referenceAddition') = 'object'
        THEN json_extract(s.proposal, '$.changes[0]') END AS reference_change,
      s.round AS proposal_round, s.submitted_at AS proposal_submitted_at, d.decided_at AS proposal_decided_at,
      r.receipt AS reversal_receipt
    FROM latex_ai_tasks AS t JOIN latex_projects AS p ON p.id = t.project_id
    LEFT JOIN latex_ai_task_hosts AS h ON h.project_id = t.project_id AND h.task_id = t.task_id AND ${grantIsCurrent}
    ${latestProposalJoin}
    LEFT JOIN latex_ai_proposal_decisions AS d ON d.project_id = t.project_id AND d.task_id = t.task_id AND d.round = s.round
    LEFT JOIN latex_ai_proposal_reversals AS r ON r.project_id = d.project_id AND r.task_id = d.task_id AND r.round = d.round
    WHERE t.project_id = $project AND t.task_id > $after
      AND ($mine IS NULL OR t.actor_id = $mine)
      AND ($pending IS NULL OR t.task_id IN (SELECT value FROM json_each($pending)))
    ORDER BY t.task_id LIMIT $limit`);
  const byId = db.prepare(`SELECT t.waiting_task, t.canceled_at, t.actor_id, t.owner_id,
      s.round AS proposal_round, s.submitted_at AS proposal_submitted_at, d.decided_at AS proposal_decided_at FROM latex_ai_tasks AS t
    ${latestProposalJoin}
    LEFT JOIN latex_ai_proposal_decisions AS d ON d.project_id = t.project_id AND d.task_id = t.task_id AND d.round = s.round
    WHERE t.project_id = ? AND t.task_id = ?`);
  const savedHead = db.prepare('SELECT id AS project_id, revision, head_snapshot_id FROM latex_projects WHERE id = ?');
  const currentManuscriptSource = db.prepare(`SELECT snapshot.id, snapshot.revision, snapshot.digest,
      project.history_id, project.history_revision,
      CASE WHEN $maxRestoredBytes IS NULL OR snapshot.revision = project.revision
        OR snapshot.byte_length BETWEEN 1 AND $maxRestoredBytes THEN snapshot.payload END AS payload
    FROM latex_projects AS project JOIN latex_snapshots AS snapshot
      ON snapshot.project_id = project.id AND snapshot.id = project.head_snapshot_id
    WHERE project.id = $project AND project.revision = $revision AND project.head_snapshot_id = $head
      AND snapshot.format = $format AND snapshot.payload IS NOT NULL AND snapshot.revision BETWEEN 1 AND project.revision`);
  const mcpTaskSummaryRows = `SELECT t.task_id, t.waiting_task, t.canceled_at, h.claimed_at,
      s.round AS proposal_round, s.submitted_at AS proposal_submitted_at, d.decided_at AS proposal_decided_at,
      json_array_length(d.decision, '$.acceptedChangeIds') AS accepted_changes, r.round AS reversed
    FROM latex_ai_tasks AS t JOIN latex_projects AS p ON p.id = t.project_id
    LEFT JOIN latex_ai_task_hosts AS h ON h.project_id = t.project_id AND h.task_id = t.task_id AND ${grantIsCurrent}
    ${latestProposalJoin}
    LEFT JOIN latex_ai_proposal_decisions AS d ON d.project_id = t.project_id AND d.task_id = t.task_id AND d.round = s.round
    LEFT JOIN latex_ai_proposal_reversals AS r ON r.project_id = d.project_id AND r.task_id = d.task_id AND r.round = d.round`;
  const mcpProjectTasks = db.prepare(`${mcpTaskSummaryRows}
    WHERE t.project_id = $project AND t.task_id > $after AND ($includeCanceled OR t.canceled_at IS NULL) AND ${mcpTaskVisibility('t')}
    ORDER BY t.task_id LIMIT $limit`);
  const mcpSelectedTasks = db.prepare(`${mcpTaskSummaryRows}
    WHERE t.project_id = $project AND t.task_id IN (SELECT value FROM json_each($taskIds))
      AND t.canceled_at IS NULL AND ${mcpTaskVisibility('t')}
    ORDER BY t.task_id`);
  const mcpTaskAllowed = db.prepare(`SELECT 1 FROM latex_ai_tasks AS t WHERE t.project_id = $project AND t.task_id = $task
    AND ${mcpTaskVisibility('t')}`);
  const taskAllowsAi = db.prepare(`SELECT 1 FROM latex_ai_tasks AS t WHERE t.project_id = ? AND t.task_id = ?
    AND ${mcpTaskThreadsAllowAi('t')}`);
  const replay = db.prepare(`SELECT waiting_task, NULL AS canceled_at, create_digest AS digest, NULL AS proposal_submitted_at, NULL AS proposal_round FROM latex_ai_tasks
    WHERE project_id = $project AND actor_id = $actor AND create_operation = $operation
    UNION ALL
    SELECT t.waiting_task, t.canceled_at, t.cancel_digest, s.submitted_at, s.round FROM latex_ai_tasks AS t
    ${latestProposalJoin}
    WHERE t.project_id = $project AND t.cancel_actor = $actor AND t.cancel_operation = $operation`);
  const insert = db.prepare(`INSERT INTO latex_ai_tasks
    (project_id, task_id, owner_id, actor_id, create_operation, create_digest, byte_length, waiting_task)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const cancel = db.prepare(`UPDATE latex_ai_tasks SET canceled_at = ?, cancel_actor = ?, cancel_operation = ?, cancel_digest = ?
    WHERE project_id = ? AND task_id = ?`);
  const revokeHost = db.prepare('DELETE FROM latex_ai_task_hosts WHERE project_id = ? AND task_id = ?');
  const setHost = db.prepare(`INSERT INTO latex_ai_task_hosts (project_id, task_id, grantor_id, audience, digest, expires_ms)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, task_id) DO UPDATE SET grantor_id = excluded.grantor_id,
    audience = excluded.audience, digest = excluded.digest, expires_ms = excluded.expires_ms,
    claimed_at = NULL, claimed_revision = NULL, review_cursor = NULL`);
  const grant = db.prepare(`SELECT t.project_id, t.task_id, t.owner_id, t.waiting_task, h.claimed_at, h.claimed_revision, h.review_cursor,
      p.owner_id AS project_owner_id, p.revision, p.head_snapshot_id
    FROM latex_ai_task_hosts AS h JOIN latex_ai_tasks AS t ON h.project_id = t.project_id AND h.task_id = t.task_id
    JOIN latex_projects AS p ON p.id = t.project_id WHERE h.digest = $digest AND ${grantIsCurrent}`);
  const taskCredentialAdmission = db.prepare(`SELECT h.grantor_id, h.expires_ms FROM latex_ai_task_hosts AS h
    JOIN latex_ai_tasks AS t USING (project_id, task_id) JOIN latex_projects AS p ON p.id = t.project_id
    WHERE h.digest = $digest AND ${grantBelongsToCurrentMember} AND ${mcpTaskThreadsAllowAi('t')}`);
  const observeClient = db.prepare(`INSERT INTO latex_ai_mcp_client_observations (digest, name, version) VALUES (?, ?, ?)
    ON CONFLICT(digest) DO UPDATE SET name = NULL, version = NULL
    WHERE name IS NOT excluded.name OR version IS NOT excluded.version`);
  const observedClient = db.prepare(`SELECT name, version FROM latex_ai_mcp_client_observations WHERE digest = ? AND name IS NOT NULL`);
  const reviewWriterNumber = db.prepare(`SELECT connection_number FROM latex_ai_review_writers
    WHERE project_id = ? AND grant_id = ?`);
  const addReviewWriter = db.prepare(`INSERT INTO latex_ai_review_writers (project_id, grant_id, connection_number)
    VALUES ($project, $grant, (SELECT coalesce(max(connection_number), 0) + 1 FROM latex_ai_review_writers WHERE project_id = $project))
    RETURNING connection_number`);
  const markClaimed = db.prepare(`UPDATE latex_ai_task_hosts SET claimed_at = ?, claimed_revision = ?, review_cursor = ?
    WHERE project_id = ? AND task_id = ?`);
  const recordedSource = db.prepare(`SELECT r.revision, r.path, s.from_offset, s.to_offset FROM latex_ai_task_source_reads AS r
    LEFT JOIN latex_ai_task_source_read_spans AS s USING (project_id, task_id, thread_id, revision)
    WHERE r.project_id = ? AND r.task_id = ? AND r.thread_id = ?`);
  const saveSourceReceipt = db.prepare(`INSERT INTO latex_ai_task_source_reads
    (project_id, task_id, thread_id, revision, path, from_line, to_line, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, task_id, thread_id) DO UPDATE SET
    revision = excluded.revision, path = excluded.path, from_line = excluded.from_line,
    to_line = excluded.to_line, recorded_at = excluded.recorded_at`);
  const saveSourceSpan = db.prepare(`INSERT INTO latex_ai_task_source_read_spans
    (project_id, task_id, thread_id, revision, from_offset, to_offset)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, task_id, thread_id) DO UPDATE SET
    revision = excluded.revision, from_offset = excluded.from_offset, to_offset = excluded.to_offset`);
  const recordedCitation = db.prepare(`SELECT r.revision, r.path, r.citation_key, r.from_line, r.to_line, s.from_offset, s.to_offset
    FROM latex_ai_task_citation_reads AS r LEFT JOIN latex_ai_task_citation_read_spans AS s
      USING (project_id, task_id, thread_id, revision, citation_key, recorded_at)
    WHERE r.project_id = ? AND r.task_id = ? AND r.thread_id = ?`);
  const saveCitationReceipt = db.prepare(`INSERT INTO latex_ai_task_citation_reads
    (project_id, task_id, thread_id, revision, citation_key, path, from_line, to_line, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, task_id, thread_id) DO UPDATE SET
    revision = excluded.revision, citation_key = excluded.citation_key, path = excluded.path,
    from_line = excluded.from_line, to_line = excluded.to_line, recorded_at = excluded.recorded_at`);
  const saveCitationSpan = db.prepare(`INSERT INTO latex_ai_task_citation_read_spans
    (project_id, task_id, thread_id, revision, citation_key, recorded_at, from_offset, to_offset)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, task_id, thread_id) DO UPDATE SET
    revision = excluded.revision, citation_key = excluded.citation_key, recorded_at = excluded.recorded_at,
    from_offset = excluded.from_offset, to_offset = excluded.to_offset`);
  const recordedOrigins = db.prepare(`SELECT grants FROM latex_ai_task_evidence_origins
    WHERE project_id = ? AND task_id = ? AND thread_id = ? AND kind = ? AND revision = ? AND selection = ?`);
  const saveOrigins = db.prepare(`INSERT INTO latex_ai_task_evidence_origins
    (project_id, task_id, thread_id, kind, revision, selection, grants) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, task_id, thread_id, kind) DO UPDATE SET
    revision = excluded.revision, selection = excluded.selection, grants = excluded.grants`);
  const physicalCitationRevision = db.prepare('SELECT 1 FROM latex_snapshots WHERE project_id = ? AND revision = ?');
  const saveRestoredCitationSave = db.prepare(`INSERT INTO latex_ai_restored_citation_saves
    (project_id, logical_revision, snapshot_revision, snapshot_id, snapshot_digest, history_id) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, logical_revision) DO NOTHING`);
  const restoredCitationSave = db.prepare(`SELECT snapshot_revision, snapshot_id, snapshot_digest, history_id
    FROM latex_ai_restored_citation_saves WHERE project_id = ? AND logical_revision = ?`);
  const restoredCitation = db.prepare(`SELECT citation_key, path, from_line, to_line, recorded_at, from_offset, to_offset, grants
    FROM latex_ai_restored_citations WHERE project_id = ? AND task_id = ? AND logical_revision = ? AND thread_id = ?`);
  const saveRestoredCitation = db.prepare(`INSERT INTO latex_ai_restored_citations
    (project_id, task_id, logical_revision, thread_id, citation_key, path, from_line, to_line, recorded_at, from_offset, to_offset, grants)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, task_id, logical_revision, thread_id) DO UPDATE SET
    citation_key = excluded.citation_key, path = excluded.path, from_line = excluded.from_line, to_line = excluded.to_line,
    recorded_at = excluded.recorded_at, from_offset = excluded.from_offset, to_offset = excluded.to_offset, grants = excluded.grants`);
  const pruneReleasedRestoredCitations = db.prepare(`DELETE FROM latex_ai_restored_citations
    WHERE project_id = $project AND task_id = $task AND thread_id = $thread AND logical_revision < $revision AND logical_revision IN (
      SELECT binding.logical_revision FROM latex_ai_restored_citation_saves AS binding
      JOIN latex_snapshots AS snapshot ON snapshot.project_id = binding.project_id AND snapshot.revision = binding.snapshot_revision
        AND snapshot.id = binding.snapshot_id
      WHERE binding.project_id = $project AND snapshot.payload IS NULL
    )`);
  const restoredCitationColumns = `r.thread_id AS threadId, r.logical_revision AS revision, r.citation_key AS key, r.path,
    r.from_line AS fromLine, r.to_line AS toLine, r.recorded_at AS recordedAt, r.from_offset AS "from", r.to_offset AS "to", r.grants`;
  const latestRestoredCitations = db.prepare(`SELECT ${restoredCitationColumns}
    FROM json_each($threads) AS selected CROSS JOIN latex_ai_restored_citations AS r
    WHERE r.project_id = $project AND r.task_id = $task AND r.thread_id = selected.value AND r.logical_revision = (
      SELECT max(other.logical_revision) FROM latex_ai_restored_citations AS other
      WHERE other.project_id = $project AND other.task_id = $task AND other.thread_id = selected.value
    ) AND NOT EXISTS (
      SELECT 1 FROM latex_ai_task_citation_reads AS legacy
      WHERE legacy.project_id = r.project_id AND legacy.task_id = r.task_id AND legacy.thread_id = r.thread_id
        AND legacy.revision >= r.logical_revision
    ) ORDER BY r.thread_id`);
  const currentPreparedRestoredCitations = db.prepare(`SELECT ${restoredCitationColumns} FROM latex_ai_restored_citations AS r
    JOIN latex_ai_restored_citation_saves AS binding USING (project_id, logical_revision)
    JOIN latex_projects AS project ON project.id = binding.project_id AND project.revision = binding.logical_revision
      AND project.head_snapshot_id = binding.snapshot_id AND project.history_id = binding.history_id
      AND project.history_revision = project.revision
    JOIN latex_snapshots AS snapshot ON snapshot.project_id = binding.project_id AND snapshot.revision = binding.snapshot_revision
      AND snapshot.id = binding.snapshot_id AND snapshot.digest = binding.snapshot_digest AND snapshot.payload IS NOT NULL
    WHERE r.project_id = ? AND r.task_id = ? AND r.logical_revision = ? ORDER BY r.thread_id`);
  const latestTaskEvent = db.prepare(`SELECT max(event_id) AS cursor FROM ${reviewEventRows}
    WHERE project_id = ? AND thread_id IN (SELECT value FROM json_each(?)) AND NOT ${reviewAiAccessNotice()}`);
  const original = db.prepare(`SELECT event FROM ${reviewEventRows} WHERE project_id = ? AND event_id = ?`);
  const linkedEvidencePaths = db.prepare(`SELECT json_extract(event, '$.anchor.path') AS path FROM ${reviewEventRows}
    WHERE project_id = ? AND event_id IN (SELECT value FROM json_each(?))`);
  // The saved task assistant actor ID predates grant attribution.
  const taskUpdates = db.prepare(`SELECT event_id AS id, thread_id AS threadId, type FROM ${reviewEventRows}
    WHERE project_id = ? AND event_id > ? AND thread_id IN (SELECT value FROM json_each(?))
      AND (? = 1 OR actor_id NOT GLOB 'ai-task:*') AND NOT ${reviewAiAccessNotice()}
    ORDER BY event_id LIMIT ?`);
  const latestThreadEvent = db.prepare(`SELECT event_id FROM ${reviewEventRows} WHERE project_id = ? AND thread_id = ?
    AND NOT ${reviewAiAccessNotice()} ORDER BY event_id DESC LIMIT 1`);
  const threadResolved = prepareReviewThreadResolution(db);
  const capacityResolvedThreads = db.prepare(`SELECT thread_id AS id FROM latex_review_capacity_resolutions
    WHERE project_id = ? AND thread_id IN (SELECT value FROM json_each(?)) ORDER BY thread_id`);
  const discussion = db.prepare(`SELECT e.event, c.receipt AS conclusion FROM ${reviewEventRows} AS e
    LEFT JOIN latex_mcp_review_reply_conclusions AS c
      ON e.project_id = c.project_id AND e.event_id = c.event_id AND e.actor_id = ?
    WHERE e.project_id = ? AND e.thread_id = ? AND e.event_id > ? AND e.event_id <= ? AND NOT ${reviewAiAccessNotice('e.')}
    ORDER BY e.event_id DESC LIMIT ?`);
  const reviewWriterJoins = taskActor => `
    LEFT JOIN latex_mcp_review_reply_writers AS w
      ON e.project_id = w.project_id AND e.event_id = w.event_id AND e.actor_id = ${taskActor}
      AND json_type(w.actor, '$.mcpClient') = 'object'
    LEFT JOIN latex_mcp_review_reply_details AS d ON w.project_id = d.project_id AND w.event_id = d.event_id
    LEFT JOIN latex_mcp_review_reply_conclusions AS c ON w.project_id = c.project_id AND w.event_id = c.event_id`;
  const readableReviewMessage = `NOT ${reviewAiAccessNotice('e.')}
    AND ((e.type IN ('thread', 'reply') AND e.actor_id NOT GLOB 'ai-task:*'
        AND coalesce(json_extract(e.event_frame, '$.actor.kind'), '') <> 'ai')
        OR (e.type = 'reply' AND w.actor IS NOT NULL))`;
  const reviewMessageFields = 'e.event_id, e.thread_id, e.type, e.event, w.actor AS writer, d.reply, c.receipt AS conclusion';
  // Members can see replies from task-specific hosts. Project connections
  // see only attributed project replies, never sibling tasks on the same thread.
  const taskReplies = db.prepare(`SELECT count(*) AS total,
      count(*) FILTER (WHERE json_type(w.actor, '$.mcpClient') = 'object') AS attributed
    FROM ${reviewEventRows} AS e
    LEFT JOIN latex_mcp_review_reply_writers AS w ON w.project_id = e.project_id AND w.event_id = e.event_id
    WHERE e.project_id = ? AND e.actor_id = ? AND e.type = 'reply'`);
  const mcpTaskDiscussion = db.prepare(`SELECT ${reviewMessageFields} FROM ${reviewEventRows} AS e
    ${reviewWriterJoins('$taskActor')}
    WHERE e.project_id = $project AND e.event_id > $after AND e.thread_id IN (SELECT value FROM json_each($threads))
      AND ${readableReviewMessage}
    ORDER BY e.event_id LIMIT $limit`);
  // An up-to-date poll need not build the project's task graph. Inspect at most one page
  // of event metadata. A full page is inconclusive: an older reply may still be in range.
  const reviewUpdateWindow = db.prepare(`SELECT count(*) = ${pageSize} OR count(*) FILTER (WHERE type = 'reply') > 0 AS mayHaveReplies
    FROM (SELECT type FROM ${reviewEventRows}
      WHERE project_id = $project AND event_id > $after AND event_id < $before
      ORDER BY event_id DESC LIMIT ${pageSize})`);
  // Tasks often share anchors. Check each original root once, then retain a task only if every link passed.
  const mcpReviewUpdates = db.prepare(`WITH task_links AS MATERIALIZED (
      SELECT t.task_id, t.canceled_at, thread.value AS thread_id
      FROM latex_ai_tasks AS t, json_each(t.waiting_task, '$.threadIds') AS thread
      WHERE t.project_id = $project
    ), allowed_roots AS MATERIALIZED (
      SELECT root.event_id AS thread_id FROM (SELECT DISTINCT thread_id FROM task_links) AS linked
      JOIN ${reviewEventRows} AS root ON root.project_id = $project AND root.event_id = linked.thread_id
      WHERE root.type = 'thread' AND ${mcpReviewThreadAllowsAi('root')} AND ${mcpTaskRootFileVisible}
    ), allowed_tasks AS (
      SELECT task_links.task_id FROM task_links LEFT JOIN allowed_roots USING (thread_id) GROUP BY task_links.task_id
      HAVING count(*) = count(allowed_roots.thread_id)
    ), links AS MATERIALIZED (
      SELECT task_links.* FROM task_links JOIN allowed_tasks USING (task_id)
    ), routes AS MATERIALIZED (
      SELECT thread_id, coalesce(min(task_id) FILTER (WHERE canceled_at IS NULL), min(task_id)) AS task_id
      FROM links GROUP BY thread_id
    )
    SELECT ${reviewMessageFields}, link.task_id, link.canceled_at, json_extract(e.event_frame, '$.revision') AS revision
    FROM ${reviewEventRows} AS e JOIN routes ON routes.thread_id = e.thread_id
    JOIN links AS link ON link.thread_id = e.thread_id AND link.task_id = CASE WHEN e.actor_id GLOB 'ai-task:*'
      THEN CAST(substr(e.actor_id, length('ai-task:') + 1) AS INTEGER)
      ELSE coalesce(json_extract(e.event_frame, '$.reviewDecision.taskId'), routes.task_id) END
    ${reviewWriterJoins("CASE WHEN $includeReplies THEN 'ai-task:' || link.task_id END")}
    WHERE e.project_id = $project AND e.type = 'reply' AND e.event_id > $after AND e.event_id < $before
      AND ${readableReviewMessage}
      AND ($filter IS NULL OR CASE WHEN $filter = 'decision' THEN json_type(e.event_frame, '$.reviewDecision') = 'object'
        ELSE json_extract(c.receipt, '$.position') = $filter OR EXISTS (
          SELECT 1 FROM json_each(d.reply, '$.points') AS p WHERE json_extract(p.value, '$.stance') = $filter) END)
    ORDER BY e.event_id DESC LIMIT $limit`);
  const storedProposal = db.prepare(`SELECT proposal FROM latex_ai_task_proposals
    WHERE project_id = ? AND task_id = ? AND round = ?`);
  // Project review grants can compare one round. Keep legacy task-only grants
  // on the summary and never fetch private rationale, evidence or actor metadata.
  const mcpProposalSummary = db.prepare(`SELECT
      p.proposal -> '$.baseRevision' AS baseRevision, p.proposal -> '$.submittedAt' AS submittedAt,
      p.proposal -> '$.questions' AS questions, d.round AS decisionRound,
      CASE WHEN $includeChanges THEN p.proposal -> '$.changes' END AS changes,
      CASE WHEN $includeChanges THEN p.proposal -> '$.changeLines' END AS changeLines,
      CASE WHEN $includeChanges THEN p.proposal -> '$.anchors.ranges[0].emptyFileIdentity' END AS emptyIdentity,
      d.decision -> '$.acceptedChangeIds' AS accepted, d.decision -> '$.declinedChangeIds' AS declined,
      d.decision -> '$.decidedAt' AS decidedAt, d.decision -> '$.revision' AS revision
    FROM latex_ai_task_proposals AS p LEFT JOIN latex_ai_proposal_decisions AS d USING (project_id, task_id, round)
    WHERE p.project_id = $project AND p.task_id = $task AND p.round = $round`);
  const previousProposal = db.prepare(`SELECT digest, proposal FROM latex_ai_task_proposals
    WHERE project_id = ? AND task_id = ? AND operation_id = ?`);
  const proposalStatus = db.prepare(`SELECT round, submitted_at, json_extract(proposal, '$.baseRevision') AS base_revision
    FROM latex_ai_task_proposals WHERE project_id = ? AND task_id = ? ORDER BY round DESC LIMIT 1`);
  const proposalHistory = db.prepare(`SELECT s.round, s.submitted_at AS submittedAt, d.decided_at AS decidedAt
    FROM latex_ai_task_proposals AS s JOIN latex_ai_proposal_decisions AS d USING (project_id, task_id, round)
    WHERE s.project_id = ? AND s.task_id = ? AND s.round < ? ORDER BY s.round DESC`);
  const insertProposal = db.prepare(`INSERT INTO latex_ai_task_proposals
    (project_id, task_id, round, operation_id, digest, submitted_at, byte_length, proposal) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const proposalOwnerUsage = db.prepare(`SELECT coalesce(sum(s.byte_length), 0) AS bytes FROM latex_ai_tasks AS t
    JOIN latex_ai_task_proposals AS s ON s.project_id = t.project_id AND s.task_id = t.task_id WHERE t.owner_id = ?`);
  const proposalServiceUsage = db.prepare('SELECT coalesce(sum(byte_length), 0) AS bytes FROM latex_ai_task_proposals');
  const storedDecision = db.prepare(`SELECT actor_id, operation_id, decision FROM latex_ai_proposal_decisions
    WHERE project_id = ? AND task_id = ? AND round = ?`);
  const appliedDecisions = db.prepare(`SELECT d.round, d.decision, s.proposal, r.round AS reversed,
    c.continuations AS reversal_continuations FROM latex_ai_proposal_decisions AS d
    JOIN latex_ai_task_proposals AS s USING (project_id, task_id, round)
    LEFT JOIN latex_ai_proposal_reversals AS r ON r.project_id = d.project_id AND r.task_id = d.task_id AND r.round = d.round
      AND json_extract(r.receipt, '$.revision') <= $revision
    LEFT JOIN latex_ai_proposal_reversal_continuations AS c ON c.project_id = r.project_id AND c.task_id = r.task_id AND c.round = r.round
    WHERE d.project_id = $project AND d.task_id = $task AND json_extract(d.decision, '$.revision') <= $revision
      AND json_extract(d.decision, '$.snapshotId') IS NOT NULL ORDER BY d.round DESC`);
  const reviewedThreadDecision = db.prepare(`SELECT d.decision, s.proposal, r.round AS reversed FROM latex_ai_proposal_decisions AS d
    JOIN latex_ai_task_proposals AS s USING (project_id, task_id, round)
    LEFT JOIN latex_ai_proposal_reversals AS r ON r.project_id = d.project_id AND r.task_id = d.task_id AND r.round = d.round
      AND json_extract(r.receipt, '$.revision') <= $revision
    WHERE d.project_id = $project AND json_extract(d.decision, '$.revision') <= $revision
      AND json_extract(d.decision, '$.snapshotId') IS NOT NULL AND EXISTS (
        SELECT 1 FROM json_each(s.proposal, '$.changes') AS change
        JOIN json_each(d.decision, '$.acceptedChangeIds') AS accepted ON accepted.value = json_extract(change.value, '$.id')
        WHERE json_extract(change.value, '$.threadId') = $thread
      )
    ORDER BY json_extract(d.decision, '$.revision') DESC, d.decided_at DESC, d.task_id DESC, d.round DESC LIMIT 1`);
  const previousDecision = db.prepare('SELECT task_id, digest, decision FROM latex_ai_proposal_decisions WHERE project_id = ? AND actor_id = ? AND operation_id = ?');
  const insertDecision = db.prepare(`INSERT INTO latex_ai_proposal_decisions
    (project_id, task_id, round, actor_id, operation_id, digest, decided_at, decision) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const storedReversal = db.prepare('SELECT receipt FROM latex_ai_proposal_reversals WHERE project_id = ? AND task_id = ? AND round = ?');
  const previousReversal = db.prepare(`SELECT task_id, round, digest, receipt FROM latex_ai_proposal_reversals
    WHERE project_id = ? AND actor_id = ? AND operation_id = ?`);
  const insertReversal = db.prepare(`INSERT INTO latex_ai_proposal_reversals
    (project_id, task_id, round, actor_id, operation_id, digest, receipt) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const insertReversalContinuations = db.prepare(`INSERT INTO latex_ai_proposal_reversal_continuations
    (project_id, task_id, round, continuations) VALUES (?, ?, ?, ?)`);
  const storedReconsideration = db.prepare(`SELECT receipt FROM latex_ai_proposal_reconsiderations
    WHERE project_id = ? AND task_id = ? AND round = ?`);
  const previousReconsideration = db.prepare(`SELECT task_id, round, digest, receipt FROM latex_ai_proposal_reconsiderations
    WHERE project_id = ? AND actor_id = ? AND operation_id = ?`);
  const insertReconsideration = db.prepare(`INSERT INTO latex_ai_proposal_reconsiderations
    (project_id, task_id, round, actor_id, operation_id, digest, receipt) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const reversalSource = db.prepare(`SELECT 1 FROM latex_snapshots
    WHERE project_id = ? AND id = ? AND revision = ? AND format = ? AND payload IS NOT NULL`);
  const retainedProposalSource = db.prepare(`SELECT id FROM latex_snapshots
    WHERE project_id = ? AND revision = ? AND format = ? AND payload IS NOT NULL`);
  const latestCompilation = db.prepare(`SELECT outcome, receipt FROM latex_ai_compilation_reports
    WHERE project_id = ? AND task_id = ? AND round = ? ORDER BY (outcome = 'compiled') DESC LIMIT 1`);
  const previousCompilation = db.prepare(`SELECT task_id, digest, receipt FROM latex_ai_compilation_reports
    WHERE project_id = ? AND actor_id = ? AND operation_id = ?`);
  const insertCompilation = db.prepare(`INSERT INTO latex_ai_compilation_reports
    (project_id, task_id, round, outcome, actor_id, operation_id, digest, receipt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const proposalBaseline = db.prepare(`SELECT id, format, payload FROM latex_snapshots
    WHERE project_id = ? AND revision = ? AND payload IS NOT NULL`);
  const restoredCitationBaseline = db.prepare(`SELECT binding.snapshot_id AS id, snapshot.format, binding.snapshot_digest AS digest,
      CASE WHEN snapshot.byte_length BETWEEN 1 AND $maxBytes AND snapshot.id IS NOT $head THEN snapshot.payload END AS payload
    FROM latex_ai_restored_citation_saves AS binding LEFT JOIN latex_snapshots AS snapshot
      ON snapshot.project_id = binding.project_id AND snapshot.revision = binding.snapshot_revision
      AND snapshot.id = binding.snapshot_id AND snapshot.digest = binding.snapshot_digest AND snapshot.format = $format
    WHERE binding.project_id = $project AND binding.logical_revision = $revision`);

  function granted(audience, token) {
    const current = typeof token === 'string'
      ? grant.get({ $digest: hostDigest(audience, token), $audience: audience, $now: now() })
      : projectHosts.grant(audience, token);
    if (!current) return current;
    const visibleFiles = mcpVisibleTaskFiles(current.project_id);
    if (!permittedMcpTask(current.project_id, current.task_id, visibleFiles)) fail('access-denied');
    if (visibleFiles !== null) current.mcpFileRestricted = true;
    return current;
  }

  function credentialAdmission(audience, token) {
    const row = token.startsWith('fe_project_') ? projectHosts.credentialAdmission(audience, token)
      : taskCredentialAdmission.get({ $digest: hostDigest(audience, token), $audience: audience });
    return row ? { state: row.expires_ms > now() ? 'active' : 'expired', accountId: row.grantor_id } : null;
  }

  function credentialState(audience, token) {
    return credentialAdmission(audience, token)?.state ?? 'unknown';
  }

  function canManage(project, accountId, task) {
    return project.owner_id === accountId || project.role === 'editor' && task.actor_id === accountId;
  }

  function insertWaitingTask(project, projectId, accountId, operationId, digest, task) {
    requireReviewWrite(project.owner_id, projectId);
    const value = JSON.stringify(task);
    // Reserve the cancellation fields with the task so a full queue never prevents cancellation.
    const bytes = Buffer.byteLength(value) + 512;
    const owner = ownerUsage.get(project.owner_id);
    if (owner.entries >= ownerTaskLimit || owner.bytes + bytes > ownerTaskBytes) fail('ai-task-owner-limit');
    const service = serviceUsage.get();
    if (!taskCapacity(service.entries, 1, owner.entries < ownerTaskLimit / 10) ||
        !taskBytes(service.bytes, bytes, owner.bytes + bytes <= ownerTaskBytes / 10)) fail('ai-task-service-limit');
    insert.run(projectId, task.id, project.owner_id, accountId, operationId, digest, bytes, value);
    return value;
  }

  function hasDecisionDelegation(project, projectId, taskId, accountId) {
    if (project.role !== 'editor') return false;
    const saved = decisionDelegate.get(projectId, taskId, accountId);
    return Boolean(saved && (saved.grantor_id === project.owner_id || isProjectEditor.get(projectId, saved.grantor_id)));
  }

  function authoredAllChanges(projectId, accountId, changes) {
    return changes.length > 0 && changes.every(({ threadId }) => thread.get(projectId, threadId)?.actor_id === accountId);
  }

  function mayRevisitProposalDecision(project, taskId, task, accountId, decision, changes) {
    if (!task || task.canceled_at) return false;
    if (project?.role === 'owner') return true;
    return project?.role === 'editor' && decision.actor_id === accountId &&
      (canManage(project, accountId, task) || hasDecisionDelegation(project, project.id, taskId, accountId) &&
        authoredAllChanges(project.id, accountId, changes));
  }

  function reversibleProposalChanges(project, round, latestRound, decision, changes) {
    const { id, revision, head_snapshot_id: headId } = project;
    if (round !== latestRound || decision.revision !== revision || decision.snapshotId !== headId ||
        !reversalSource.get(id, headId, revision, sourceFormat)) return null;
    const accepted = changes.filter(({ id }) => decision.acceptedChangeIds.includes(id));
    // A deletion has no inserted Yjs range to verify in both the saved head and live room.
    if (!accepted.length || accepted.length !== decision.acceptedChangeIds.length ||
        accepted.some(change => (!change.before && !isFirstBibliographyEntryChange(change)) ||
          !change.after || !decision.appliedAnchors?.[change.id])) return null;
    return accepted;
  }

  function reconsiderableProposal(project, round, latestRound, decision, proposal) {
    const { changes, baseRevision } = proposal;
    if (round !== latestRound || round >= proposalRoundLimit || decision.revision !== project.revision ||
        decision.snapshotId || !changes.length || decision.acceptedChangeIds.length || decision.declinedChangeIds.length !== changes.length ||
        !changes.every(({ id }) => decision.declinedChangeIds.includes(id))) return false;
    const head = retainedProposalSource.get(project.id, project.revision, sourceFormat);
    return head?.id === project.head_snapshot_id &&
      (baseRevision === project.revision || Boolean(retainedProposalSource.get(project.id, baseRevision, sourceFormat)));
  }

  function awaitingMyDecision(project, projectId, accountId, row) {
    if (row.automated_suggestion && project.owner_id === accountId) return true;
    if (row.actor_id === accountId && canManage(project, accountId, row)) return true;
    if (!hasDecisionDelegation(project, projectId, row.task_id, accountId)) return false;
    const proposal = row.proposal ?? storedProposal.get(projectId, row.task_id, row.proposal_round)?.proposal;
    return Boolean(proposal && authoredAllChanges(projectId, accountId, JSON.parse(proposal).changes));
  }

  function pendingReviewsForMember(project, projectId, accountId) {
    return pendingReviews.all(projectId).filter((row) => awaitingMyDecision(project, projectId, accountId, row));
  }

  function claimedGrant(audience, token) {
    const grant = granted(audience, token);
    if (!grant) fail('access-denied');
    if (!grant.claimed_at) fail('task-not-claimed');
    return grant;
  }

  // A later save alone says nothing about a review outcome. Project only the
  // human reversal for this exact round, without internal operation or actor IDs.
  function taskReversal(projectId, taskId, round) {
    const record = storedReversal.get(projectId, taskId, round);
    if (!record) return;
    const { fromRevision, revision, reversedChangeIds, reversedAt } = JSON.parse(record.receipt);
    return { fromRevision, revision, reversedChangeIds, reversedAt };
  }

  function taskStatus(grant) {
    const { project_id: projectId, task_id: taskId, revision: currentRevision } = grant;
    const proposal = proposalStatus.get(projectId, taskId);
    const status = { projectId, taskId, status: 'processing', currentRevision };
    if (!proposal) return status;
    status.status = 'review';
    const { round } = proposal;
    status.proposal = { baseRevision: proposal.base_revision, submittedAt: proposal.submitted_at, ...roundMetadata(round) };
    const record = storedDecision.get(projectId, taskId, round);
    if (!record) return status;
    const { acceptedChangeIds, declinedChangeIds, decidedAt, revision, actor, snapshotId } = JSON.parse(record.decision);
    status.status = 'reviewed';
    const reversal = taskReversal(projectId, taskId, round);
    if (reversal) status.reversal = reversal;
    status.decision = { acceptedChangeIds, declinedChangeIds, decidedAt, revision, actor, ...(snapshotId && { snapshotId }) };
    const report = latestCompilation.get(projectId, taskId, round);
    if (report) {
      const { revision, outcome, reportedAt, actor, diagnostics } = JSON.parse(report.receipt);
      status.compilation = { revision, outcome, reportedAt, actor, ...(!grant.mcpFileRestricted && diagnostics && { diagnostics }) };
    }
    return status;
  }

  function recentDiscussion(projectId, taskId, threadId, after, through, limit = recentDiscussionLimit) {
    const rows = discussion.all(taskReviewActorId(taskId), projectId, threadId, Math.max(threadId, after), through, limit + 1);
    const events = [];
    let bytes = 0;
    for (const { event, conclusion } of rows.slice(0, limit)) {
      const visible = { ...reviewEventWithoutClientIdentity(JSON.parse(event)), ...(conclusion && JSON.parse(conclusion)) };
      bytes += Buffer.byteLength(JSON.stringify(visible));
      if (limit > recentDiscussionLimit && events.length && bytes > expandedDiscussionBytes) break;
      events.push(visible);
    }
    return { recentDiscussion: events.reverse(), hasEarlierDiscussion: rows.length > events.length };
  }

  function readMcpTaskRow(row, projectId, audience, time) {
    const claimed = row.claimed_at ?? (audience && !row.canceled_at && !row.proposal_submitted_at
      ? projectHosts.claimed(projectId, row.task_id, audience, time)?.claimed_at : null);
    return readTask({ ...row, claimed_at: claimed });
  }

  function responseDetails(projectId, { id, mode, status }, includeReplies) {
    const replyCount = includeReplies ? taskReplies.get(projectId, taskReviewActorId(id)).attributed : 0;
    const replied = replyCount && ['waiting', 'processing'].includes(status);
    return { ...(mode && { mode }), ...(replyCount && { replyCount }), status: replied ? 'replied' : status };
  }

  function summarizeMcpTask(row, projectId, audience, time, includeReplies) {
    const task = readMcpTaskRow(row, projectId, audience, time);
    const { id, threadIds } = task;
    return { id, threadIds, ...responseDetails(projectId, task, includeReplies), ...(row.proposal_round && { round: row.proposal_round }),
      ...(row.proposal_decided_at && { outcome: decisionOutcome(row.accepted_changes, row.reversed) }) };
  }

  function mcpDiscussionPage(projectId, threadIds, after, limit, { taskId, includeReplies, visibleReplyEvidence }) {
    const rows = mcpTaskDiscussion.all({ $project: projectId, $after: after, $threads: JSON.stringify(threadIds),
      $taskActor: includeReplies ? taskReviewActorId(taskId) : null, $limit: limit + 1 });
    const discussion = [];
    let bytes = 0;
    for (const row of rows.slice(0, limit)) {
      const event = mcpDiscussionEvent(row, projectId, taskId, visibleReplyEvidence, includeReplies);
      const size = Buffer.byteLength(JSON.stringify(event)) + 1;
      if (discussion.length && bytes + size > mcpTaskDiscussionBytes) break;
      discussion.push(event);
      bytes += size;
    }
    const reviewCursor = discussion.at(-1)?.id ?? after;
    return { discussion, reviewCursor, ...(rows.length > discussion.length && { nextAfter: reviewCursor }) };
  }

  // SQLite -> returns SQL NULL for an absent field and the JSON text "null" for explicit null.
  function summaryField(json) {
    return json === null ? undefined : JSON.parse(json);
  }

  // Older records contain absolute offsets only. Never infer a historical line
  // from today's manuscript. An expired baseline still leaves the exact edit.
  function historicalChangeLines(projectId, baseRevision, changes) {
    if (!changes.length) return [];
    const saved = proposalBaseline.get(projectId, baseRevision);
    if (saved?.format !== sourceFormat || saved.payload.length > maxRoomUpdateBytes) return [];
    return withSourceDocument(saved.payload, doc => changes.map(({ path, from, to, before }) => {
      const source = openProjectManuscriptFile(doc, path)?.toString();
      return source?.slice(from, to) === before ? sourceLineRange(source, from, to) : null;
    }), ManuscriptReadDecoder);
  }

  function mcpProposalReview(projectId, task, round, latest, wholeProject, visibility) {
    if (round === undefined) return {};
    const { id: taskId, threadIds, status } = task;
    const row = mcpProposalSummary.get({ $project: projectId, $task: taskId, $round: round, $includeChanges: Number(Boolean(wholeProject)) });
    if (!row) fail('ai-task-missing');
    const proposal = { round, baseRevision: summaryField(row.baseRevision), submittedAt: summaryField(row.submittedAt),
      questions: summaryField(row.questions) };
    const result = { proposal, commentResolution: 'independent' };
    const acceptedChangeIds = summaryField(row.accepted);
    const declinedChangeIds = summaryField(row.declined);
    if (row.decisionRound !== null) {
      const reversal = taskReversal(projectId, taskId, round);
      result.decision = { round, outcome: decisionOutcome(acceptedChangeIds.length, reversal), acceptedChangeIds, declinedChangeIds,
        decidedAt: summaryField(row.decidedAt), revision: summaryField(row.revision) };
      if (reversal) result.reversal = reversal;
      if (status === 'reviewed' && round === latest && round < proposalRoundLimit) result.nextRound = round + 1;
    }
    if (!wholeProject) return result;

    // The task query checks every linked thread and file identity. A first
    // bibliography entry can target a different file from its discussion.
    const edits = summaryField(row.changes) ?? [];
    function readableChange(change) {
      if (!threadIds.includes(change.threadId) || !suggestionText(change.before, suggestionEditUnits) ||
          !suggestionText(change.after, suggestionEditUnits)) return false;
      if (!visibility) return true;
      const identity = visibility.sources.get(change.path);
      return Boolean(identity) && (!isFirstBibliographyEntryChange(change) || identity === summaryField(row.emptyIdentity));
    }
    if (edits.length > suggestionChangeLimit || !edits.every(readableChange)) {
      proposal.changesRestricted = true;
      return result;
    }
    const lines = summaryField(row.changeLines) ?? historicalChangeLines(projectId, proposal.baseRevision, edits);
    proposal.changes = edits.map(({ id: changeId, threadId, path, before, after }, index) => {
      const { fromLine = null, toLine = null } = lines[index] ?? {};
      const state = result.reversal?.reversedChangeIds.includes(changeId) ? 'reverted' :
        acceptedChangeIds?.includes(changeId) ? 'accepted' : declinedChangeIds?.includes(changeId) ? 'declined' :
        status === 'canceled' ? 'canceled' : 'pending';
      return { changeId, threadId, path, fromLine, toLine, before, after, status: state };
    });
    return result;
  }

  function savedSourcePayload(grant) {
    const head = snapshotWithBytes.get(grant.project_id, grant.head_snapshot_id);
    if (head?.format !== sourceFormat || head.revision !== grant.revision) fail('review-source-unavailable');
    return head.payload;
  }

  function withSavedSource(grant, read) {
    return withSourceDocument(savedSourcePayload(grant), read);
  }

  function currentManuscriptSnapshot(head, maxRestoredBytes = null) {
    if (!db.isTransaction) throw new TypeError('Saved manuscript reads require the current MCP authorization transaction.');
    // Restoring a retained save advances the logical revision while pointing at earlier saved bytes.
    const saved = head?.head_snapshot_id && currentManuscriptSource.get({
      $project: head.project_id, $revision: head.revision, $head: head.head_snapshot_id, $format: sourceFormat,
      $maxRestoredBytes: maxRestoredBytes,
    });
    if (!saved?.payload) fail('review-source-unavailable');
    return saved;
  }

  function matchesSavedDigest(saved) {
    return createHash('sha256').update(saved.payload).digest('hex') === saved.digest;
  }

  function withVerifiedCurrentManuscriptSource(head, read) {
    const saved = currentManuscriptSnapshot(head);
    if (saved.revision < head.revision && !matchesSavedDigest(saved)) fail('review-source-unavailable');
    return withSourceDocument(saved.payload, read);
  }

  function withRecordableTaskSource(head, read) {
    const saved = currentManuscriptSnapshot(head);
    if (saved.revision !== head.revision) {
      // Prepared receipts still require a physical snapshot row for their logical revision.
      fail('review-source-unavailable', matchesSavedDigest(saved) ? { restoredReceiptRevision: head.revision } : undefined);
    }
    return withSourceDocument(saved.payload, read);
  }

  function withMcpCitationSource(head, read) {
    const saved = currentManuscriptSnapshot(head, maxRoomUpdateBytes);
    if (saved.revision === head.revision) return withSourceDocument(saved.payload, read);
    if (!saved.history_id || saved.history_id.length > 128 || saved.history_revision !== head.revision ||
        physicalCitationRevision.get(head.project_id, head.revision) || !matchesSavedDigest(saved)) fail('review-source-unavailable');
    return withSourceDocument(saved.payload, doc => read(doc, saved));
  }

  function withGrantedManuscriptSource(head, wholeProject, read) {
    const payload = wholeProject === true ? currentManuscriptSnapshot(head).payload : savedSourcePayload(head);
    return withSourceDocument(payload, read, ManuscriptReadDecoder);
  }

  // Directory metadata is separate from the short-lived excerpts above.
  const directoryPages = new Map();
  const manuscriptPages = recentManuscriptPages();
  // A local draft flush changes total_changes() but cannot change the saved
  // bytes. Watch every snapshot mutation on this connection, including writes
  // through other triggers. A new token also invalidates on a later rollback.
  // No manuscript data or triggers are persisted in the account database.
  let snapshotEpoch = {};
  db.function('latex_invalidate_snapshot_pages', () => {
    snapshotEpoch = {};
    return null;
  });
  for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
    db.exec(`CREATE TEMP TRIGGER latex_invalidate_pages_${event} AFTER ${event} ON main.latex_snapshots
      BEGIN SELECT latex_invalidate_snapshot_pages(); END`);
  }
  // External connections do not run the TEMP triggers. Check their changes
  // against the same WAL view already pinned by this request's authorization.
  const projectionVersion = db.prepare('PRAGMA main.data_version');
  function readProjection(head, wholeProject, visibility, selection, read, pages = directoryPages) {
    if (wholeProject !== true) return withGrantedManuscriptSource(head, wholeProject, read);
    if (!db.isTransaction || !head?.head_snapshot_id) fail('review-source-unavailable');
    const generation = readGeneration();
    const version = generation === null ? null : { local: snapshotEpoch, data_version: projectionVersion.get().data_version };
    if (!version && pages === manuscriptPages) return withGrantedManuscriptSource(head, wholeProject, read);
    const key = createHash('sha256').update(JSON.stringify([
      head.project_id, head.head_snapshot_id, head.revision, selection,
      visibility && [visibility.epoch, [...visibility.sources]],
    ])).digest('hex');
    const cached = pages.get(key);
    const sameView = cached && version && cached.generation === generation &&
      cached.version.local === version.local && cached.version.data_version === version.data_version;
    const payload = sameView ? null : currentManuscriptSnapshot(head).payload;
    const digest = sameView ? cached.digest : createHash('sha256').update(payload).digest('hex');
    if (cached?.digest === digest) {
      cached.version = version;
      cached.generation = generation;
      if (pages === directoryPages) {
        pages.delete(key);
        pages.set(key, cached);
      }
      return JSON.parse(cached.serialized);
    }
    const result = withSourceDocument(payload, read, ManuscriptReadDecoder);
    const serialized = JSON.stringify(result);
    const entry = { serialized, digest, version, generation };
    if (pages === manuscriptPages) {
      pages.set(key, entry, payload.byteLength);
    } else {
      pages.delete(key);
      if (Buffer.byteLength(serialized) <= 4096) {
        if (pages.size >= 512) pages.delete(pages.keys().next().value);
        pages.set(key, entry);
      }
    }
    return result;
  }

  function savedMcpFileChoices(projectId, read, readSavedSource = withSavedSource) {
    const head = savedHead.get(projectId);
    if (!head?.head_snapshot_id) return [];
    try { return readSavedSource(head, read); }
    catch (error) { if (error.code === 'review-source-unavailable') return []; throw error; }
  }

  function mcpVisibleTaskFiles(projectId, options) {
    return visibleSavedFileVisibility(projectId, options)?.serializedSources ?? null;
  }

  function reviewReplyEvidenceVisibility(projectId, threadIds, allowFullReplyEvidence, visibility) {
    // Most follow-up reads contain only text or no new replies. Resolve the
    // roots once per request, only if an actual citation needs the check.
    let linkedPaths;
    return ({ path }) => {
      if (visibility && !visibility.sources.has(path)) return false;
      if (allowFullReplyEvidence) return true;
      linkedPaths ??= new Set(linkedEvidencePaths.all(projectId, JSON.stringify(threadIds)).map(row => row.path));
      return linkedPaths.has(path);
    };
  }

  function verifyReviewReplyEvidence(projectId, structuredReply, visibility, visibleEvidence) {
    const references = structuredReviewReplyEvidence(structuredReply);
    if (!references.length) return;
    withVerifiedCurrentManuscriptSource(savedHead.get(projectId), doc => {
      const sources = new Map();
      for (const ref of references) {
        const { path, fromLine, toLine } = ref;
        if (!visibleEvidence(ref)) fail('review-reply-evidence-unavailable');
        if (!sources.has(path)) sources.set(path, openProjectManuscriptFile(doc, path, visibility)?.toString());
        const span = sourceSpanForLines(sources.get(path), fromLine, toLine);
        if (!span || span.from === span.to) fail('review-reply-evidence-unavailable');
      }
    });
  }

  function permittedMcpTask(projectId, taskId, visibleFiles = mcpVisibleTaskFiles(projectId)) {
    return Boolean(mcpTaskAllowed.get({ $project: projectId, $task: taskId, $visibleFiles: visibleFiles }));
  }

  function hostConnectionNumber(projectId, grantId) {
    // Assign the number within the authorized write transaction and retain it with historical receipts.
    return (reviewWriterNumber.get(projectId, grantId) ?? addReviewWriter.get({ $project: projectId, $grant: grantId })).connection_number;
  }

  function reviewWriter(projectId, audience, token) {
    const digest = hostScopeDigest(audience, token);
    const submittingGrant = hostGrantOrigin(token, digest);
    const number = hostConnectionNumber(projectId, submittingGrant.grantId);
    const reportedHostClient = observedClient.get(digest);
    return { submittingGrant, hostConnectionNumber: number, ...(reportedHostClient && { reportedHostClient }) };
  }

  function resolveTaskAnchor(doc, projectId, threadId, unavailable = 'review-anchor-unavailable') {
    const { anchor } = JSON.parse(original.get(projectId, threadId).event);
    const resolved = resolveCloudReviewAnchor(doc, anchor);
    if (!resolved) fail(unavailable);
    return { ...resolved, path: anchor.path };
  }

  function currentTaskAnchor(doc, { projectId, taskId, threadId, revision }, { fullSelectionOnly = false } = {}) {
    const event = original.get(projectId, threadId);
    if (!event) return null;
    const { anchor } = JSON.parse(event.event);
    const resolveOriginal = () => {
      const match = resolveCloudReviewAnchor(doc, anchor);
      return match && { ...match, path: anchor.path };
    };
    const exactOriginal = fullSelectionOnly && resolveOriginal();
    if (exactOriginal) return exactOriginal;
    const decisions = appliedDecisions.all({ $project: projectId, $task: taskId, $revision: revision });
    // A later continuation can inherit a replacement-only selection from an older decision.
    if (fullSelectionOnly && decisions.some(({ decision, proposal }) => {
      const { threadContinuations, acceptedChangeIds } = JSON.parse(decision);
      return !Object.hasOwn(threadContinuations ?? {}, threadId) && JSON.parse(proposal).changes.some(change =>
        change.threadId === threadId && acceptedChangeIds.includes(change.id));
    })) return null;
    for (const row of decisions) {
      const { threadContinuations, acceptedChangeIds, appliedAnchors } = JSON.parse(row.decision);
      if (row.reversed) {
        const affected = threadContinuations ? Object.hasOwn(threadContinuations, threadId) :
          JSON.parse(row.proposal).changes.some(change => change.threadId === threadId && acceptedChangeIds.includes(change.id));
        if (!affected) continue;
        const original = resolveOriginal();
        if (original) return original;
        const restored = row.reversal_continuations && JSON.parse(row.reversal_continuations)[threadId];
        if (restored) return resolveThreadContinuation(doc, restored);
        continue;
      }
      if (threadContinuations) {
        if (!Object.hasOwn(threadContinuations, threadId)) continue;
        const match = resolveThreadContinuation(doc, threadContinuations[threadId]);
        return match && { ...match, continuedFromRound: row.round };
      }
      const { changes } = JSON.parse(row.proposal);
      const approved = changes.filter((change) => change.threadId === threadId && acceptedChangeIds.includes(change.id));
      if (!approved.length) continue;
      const original = resolveOriginal();
      if (original) return original;
      const match = resolveEarlierThreadContinuation(doc, approved, appliedAnchors);
      return match && { ...match, continuedFromRound: row.round };
    }
    return resolveOriginal();
  }

  function proposalReviewScopes(payload, scope, changes) {
    const threadIds = [...new Set(changes.map(({ threadId }) => threadId))];
    return withSourceDocument(payload, doc => threadIds.map(threadId => [threadId, currentTaskAnchor(doc, { ...scope, threadId })]));
  }

  function requireCurrentTaskAnchor(doc, scope) {
    const match = currentTaskAnchor(doc, scope);
    if (!match) fail('review-anchor-unavailable');
    return match;
  }

  function withMcpTaskSource({ projectId, taskIds, wholeProject }, { taskId, threadId, expectedRevision }, read,
    { allowRestoredHead = false, readSource = allowRestoredHead ? withVerifiedCurrentManuscriptSource : withRecordableTaskSource } = {}) {
    if (!wholeProject && !taskIds.includes(taskId)) fail('access-denied');
    const row = byId.get(projectId, taskId);
    if (!row || row.canceled_at) fail('access-denied');
    const visibleFiles = mcpVisibleTaskFiles(projectId, { allowRestoredHead });
    if (!permittedMcpTask(projectId, taskId, visibleFiles)) fail('access-denied');
    if (!readTask(row).threadIds.includes(threadId)) fail('review-thread-not-authorized');
    const head = savedHead.get(projectId);
    const { revision } = head;
    if (expectedRevision !== undefined && expectedRevision !== revision) fail('revision-conflict', { currentRevision: revision });
    const scope = { projectId, taskId, threadId, revision };
    return readSource(head, (doc, restoredSave) => read(doc, scope, requireCurrentTaskAnchor(doc, scope), restoredSave));
  }

  function retainPreparedVersion(projectId, taskId, previous, currentRevision) {
    if (!previous || previous.revision === currentRevision || preparedVersion.get(projectId, taskId, previous.revision)) return;
    // The first read that replaces a receipt for this revision can still see all of its recorded reads.
    const { revision } = previous;
    const evidence = readTaskEvidence(taskEvidence.get(projectId, taskId), (read) => read.revision === revision);
    savePreparedVersion.run({ $project: projectId, $task: taskId, $revision: revision, $evidence: JSON.stringify(evidence) });
  }

  function rememberEvidenceOrigin(kind, { projectId, taskId, threadId, revision }, read, span, origin) {
    const context = [projectId, taskId, threadId, kind, revision, preparedSelection(read, span)];
    const grants = JSON.parse(recordedOrigins.get(...context)?.grants ?? '[]');
    if (grants.some(({ grantId }) => grantId === origin.grantId)) return false;
    saveOrigins.run(...context, JSON.stringify([...grants.slice(1 - evidenceGrantLimit), origin]));
    return true;
  }

  function recordTaskCitation(scope, citation, origin, { requireSpan = false } = {}) {
    const { projectId, taskId, threadId, revision } = scope;
    const { from, to, ...reference } = citation;
    const result = { ...scope, ...reference };
    if (!canRecordReviewEvidence(projectId)) return { result, changed: false };
    const { key, path, fromLine, toLine } = reference;
    const previous = recordedCitation.get(projectId, taskId, threadId);
    const sameSpan = previous?.from_offset === from && previous.to_offset === to;
    const changed = previous?.revision !== revision || previous.citation_key !== key || previous.path !== path ||
      previous.from_line !== fromLine || previous.to_line !== toLine || (!sameSpan && (requireSpan || previous.from_offset !== null));
    if (changed) {
      retainPreparedVersion(projectId, taskId, previous, revision);
      const recordedAt = new Date(now()).toISOString();
      saveCitationReceipt.run(projectId, taskId, threadId, revision, key, path, fromLine, toLine, recordedAt);
      saveCitationSpan.run(projectId, taskId, threadId, revision, key, recordedAt, from, to);
    }
    const attributed = (changed || sameSpan) && rememberEvidenceOrigin('citation', scope, reference, { from, to }, origin);
    return { result, changed: changed || attributed };
  }

  function recordRestoredTaskCitation(scope, citation, origin, saved) {
    const { projectId, taskId, threadId, revision } = scope;
    const { from, to, ...reference } = citation;
    const result = { ...scope, ...reference };
    const record = canRecordReviewEvidence(projectId);
    if (record) saveRestoredCitationSave.run(projectId, revision, saved.revision, saved.id, saved.digest, saved.history_id);
    const pin = restoredCitationSave.get(projectId, revision);
    if ((record && !pin) || (pin && (pin.snapshot_revision !== saved.revision || pin.snapshot_id !== saved.id ||
        pin.snapshot_digest !== saved.digest || pin.history_id !== saved.history_id))) fail('review-source-unavailable');
    if (!record) return { result, changed: false };

    const { key, path, fromLine, toLine } = reference;
    const previous = restoredCitation.get(projectId, taskId, revision, threadId);
    const same = previous?.citation_key === key && previous.path === path && previous.from_line === fromLine &&
      previous.to_line === toLine && previous.from_offset === from && previous.to_offset === to;
    const grants = same ? JSON.parse(previous.grants) : [];
    if (grants.some(({ grantId }) => grantId === origin.grantId)) return { result, changed: false };
    const recordedAt = same ? previous.recorded_at : new Date(now()).toISOString();
    saveRestoredCitation.run(projectId, taskId, revision, threadId, key, path, fromLine, toLine, recordedAt, from, to,
      JSON.stringify([...grants.slice(1 - evidenceGrantLimit), origin]));
    if (!previous) pruneReleasedRestoredCitations.run({ $project: projectId, $task: taskId, $thread: threadId, $revision: revision });
    return { result, changed: true };
  }

  function readSelectedSource(audience, token, { threadId, expectedRevision, lines }, read) {
    return transaction('BEGIN IMMEDIATE', () => {
      const grant = claimedGrant(audience, token);
      const task = readTask(grant);
      if (!task.threadIds.includes(threadId)) fail('review-thread-not-authorized');
      const { project_id: projectId, task_id: taskId, revision } = grant;
      if (expectedRevision !== undefined && expectedRevision !== revision) fail('revision-conflict', { currentRevision: revision });
      const range = task.sourceRange?.threadId === threadId ? task.sourceRange : undefined;
      if (lines !== undefined) {
        if (!range || expectedRevision === undefined || !validSourceLines(lines, 2) ||
            lines.fromLine < range.fromLine || lines.toLine > range.toLine) fail('review-source-range-not-authorized');
        if (task.revision !== revision) fail('review-source-range-unavailable');
      }
      const readSource = lines === undefined ? withRecordableTaskSource : withSavedSource;
      return readSource(grant, (doc) => {
        const scope = { projectId, taskId, threadId, revision };
        const span = requireCurrentTaskAnchor(doc, scope);
        const excerpt = lines === undefined ? taskSourceExcerpt(span.source, span.from, span.to) : sourceRangeExcerpt(span.source, lines);
        if (!excerpt || (lines !== undefined && span.path !== range.path)) fail('review-source-range-unavailable');
        const origin = hostGrantOrigin(token, hostScopeDigest(audience, token));
        return read(doc, scope, span, excerpt, origin, range !== undefined);
      });
    });
  }

  function proposalQueueLimit(projectId, ownerId) {
    if (projectUsage.get(projectId).entries >= maxLatexProjectTasks) return 'ai-task-project-limit';
    const count = ownerUsage.get(ownerId).entries;
    if (count >= ownerTaskLimit) return 'ai-task-owner-limit';
    if (!taskCapacity(serviceUsage.get().entries, 1, count < ownerTaskLimit / 10)) return 'ai-task-service-limit';
    return null;
  }

  function requireProposalQueueCapacity(projectId, ownerId) {
    const limit = proposalQueueLimit(projectId, ownerId);
    if (limit) fail(limit);
  }

  function proposalStorageLimit(ownerId, bytes) {
    const next = proposalOwnerUsage.get(ownerId).bytes + bytes;
    if (next > ownerProposalBytes) return 'proposal-storage-limit';
    if (!proposalBytes(proposalServiceUsage.get().bytes, bytes, next <= ownerProposalBytes / 10)) return 'proposal-service-limit';
    return null;
  }

  // Reopening preserves the submitted anchors even when they are omitted from the reader's response.
  function reopenedPayload(proposal, round) {
    return JSON.stringify({ ...proposal, round });
  }

  function writeProposal({ projectId, taskId, ownerId, round, operationId, digest, submittedAt, payload }) {
    const bytes = Buffer.byteLength(payload);
    const limit = proposalStorageLimit(ownerId, bytes);
    if (limit) fail(limit);
    insertProposal.run(projectId, taskId, round, operationId, digest, submittedAt, bytes, payload);
  }

  function storeAiTaskProposal(grant, operationId, proposal, getWriter, {
    currentOwnerId, operationBinding, referenceAddition, emptyFileIdentity, activityApproval,
  }) {
    const { project_id: projectId, task_id: taskId, revision } = grant;
    const task = readTask(grant);
    if (task.mode === 'comments') fail('ai-task-comments-only');
    const { baseRevision, round = 1 } = proposal;
    if (proposal.changes.some(({ threadId }) => !task.threadIds.includes(threadId))) fail('review-thread-not-authorized');
    if (operationBinding && baseRevision < task.revision) fail('revision-conflict', { currentRevision: revision });
    const digest = createHash('sha256').update(JSON.stringify(operationBinding ? [operationBinding, proposal] : proposal)).digest('hex');
    const previous = previousProposal.get(projectId, taskId, operationId);
    if (previous) {
      if (previous.digest !== digest) fail('operation-conflict');
      return { receipt: { projectId, taskId, baseRevision, submittedAt: JSON.parse(previous.proposal).submittedAt, ...roundMetadata(round) } };
    }
    requireReviewWrite(currentOwnerId, projectId);
    const latest = proposalStatus.get(projectId, taskId);
    if (round !== (latest?.round ?? 0) + 1) fail('proposal-already-submitted');
    if (latest) {
      const decision = storedDecision.get(projectId, taskId, latest.round);
      if (!decision) fail('proposal-already-submitted');
      if (baseRevision < JSON.parse(decision.decision).revision) fail('revision-conflict', { currentRevision: revision });
      requireProposalQueueCapacity(projectId, grant.owner_id);
    }
    const stale = baseRevision !== revision;
    const older = stale && proposal.allowUnchangedBaseline && baseRevision < revision && proposal.changes.length
      ? proposalBaseline.get(projectId, baseRevision) : null;
    if (stale && older?.format !== sourceFormat) fail('revision-conflict', { currentRevision: revision });
    if (source.get(projectId, grant.head_snapshot_id)?.format !== sourceFormat) fail('review-source-unavailable');

    const verifyChanges = (doc) => {
      if (emptyFileIdentity) {
        const [entry] = proposal.changes;
        const { path } = referenceAddition;
        const { threadId, before, after } = entry;
        const change = { id: 1, threadId, path, kind: firstBibliographyEntryKind, from: 0, to: 0, before, after };
        if (proposal.changes.length !== 1 || !isFirstBibliographyEntryChange(change) ||
            openProjectManuscriptFile(doc, path)?.length !== 0 || projectManuscriptFileIdentity(doc, path) !== emptyFileIdentity) {
          fail('reference-library-unavailable');
        }
        requireCurrentTaskAnchor(doc, { projectId, taskId, threadId, revision: baseRevision });
        return { changes: [change], anchors: [{ emptyFileIdentity }], changeLines: [{ fromLine: 1, toLine: 1 }] };
      }
      const accepted = [];
      const changeLines = [];
      for (const change of proposal.changes) {
        const id = accepted.length + 1;
        const { threadId, before, after } = change;
        const target = requireCurrentTaskAnchor(doc, { projectId, taskId, threadId, revision: baseRevision });
        const { path } = target;
        const { from, to } = locateProposalChange(change, target, id);
        if (overlapsProposalChange(accepted, path, from, to)) {
          fail('proposal-change-conflict', { changeId: id, reason: 'overlapping-changes' });
        }
        accepted.push({ id, threadId, from, to, before, after, path });
        changeLines.push(sourceLineRange(target.source, from, to));
      }
      return { changes: accepted, changeLines, anchors: proposalChangeAnchors(doc, accepted) };
    };
    const details = !proposal.changes.length ? { changes: [] } : stale ?
      withSourceDocument(older.payload, verifyChanges) : withSavedSource(grant, verifyChanges);
    if (stale) {
      withSavedSource(grant, (doc) => {
        const changes = resolveProposalChanges(doc, details.changes, details.anchors, revision);
        for (const { id, from, to } of changes) {
          const { threadId } = details.changes[id - 1];
          const target = requireCurrentTaskAnchor(doc, { projectId, taskId, threadId, revision });
          if (from < target.from || to > target.to) {
            fail('proposal-change-conflict', { changeId: id, reason: 'outside-selection' });
          }
        }
      });
    }
    const submittedAtMs = now();
    const submittedAt = new Date(submittedAtMs).toISOString();
    const { submittingGrant, hostConnectionNumber, ...attribution } = getWriter();
    // Per-field limits cover the human edits. Charge the full serialized record once
    // against shared storage below, regardless of how many bytes a script uses.
    const visible = { baseRevision, rationale: proposal.rationale, questions: proposal.questions, taskId, submittedAt, ...roundMetadata(round),
      changes: details.changes, ...attribution };
    const version = stale && preparedVersion.get(projectId, taskId, baseRevision);
    const recordedBySubmission = (read) => read.revision === baseRevision && Date.parse(read.recordedAt) <= submittedAtMs;
    const legacyEvidence = version ? selectPreparedEvidence(JSON.parse(version.evidence), recordedBySubmission) :
      readTaskEvidence(taskEvidence.get(projectId, taskId), recordedBySubmission);
    const restored = stale ? [] : currentPreparedRestoredCitations.all(projectId, taskId, baseRevision).filter(recordedBySubmission);
    const { evidenceOrigins, ...preparedEvidence } = includeRestoredCitations(legacyEvidence, restored);
    // Older writers cannot apply a reference without checking its library. The private anchor envelope has no legacy index.
    const anchors = referenceAddition ? { ranges: details.anchors, referenceAddition } : details.anchors;
    // Keep the verified activity origin in the existing private, rollback-compatible anchor array.
    if (activityApproval && anchors?.[0]) anchors[0] = { ...anchors[0], activityApproval };
    const payload = JSON.stringify({ ...visible, submittingGrant, hostConnectionNumber, preparedEvidence, ...(evidenceOrigins && { evidenceOrigins }),
      ...(anchors && { anchors, changeLines: details.changeLines }) });
    writeProposal({ projectId, taskId, ownerId: grant.owner_id, round, operationId, digest, submittedAt, payload });
    return { receipt: { projectId, taskId, baseRevision, submittedAt, ...roundMetadata(round) }, changed: true };
  }

  // The caller checks both source and proposal permissions in the credential's immediate transaction.
  function storeMcpSuggestion({ accountId, projectId, role, wholeProject }, input, writer, { reference = false, probe = false } = {}) {
    if (!db.isTransaction) throw new TypeError('An authenticated MCP proposal write transaction is required.');
    if (wholeProject !== true) fail('access-denied');
    const project = editingAccess(accountId, projectId);
    const liveRole = project.owner_id === accountId ? 'owner' : project.role;
    if (role !== liveRole) fail('access-denied');
    const attribution = mcpProjectAttribution(projectId, accountId, liveRole, writer);
    const { submittingGrant, submittedBy } = attribution;
    const { operationId, ...suggestion } = reference ? parseMcpReference(input, probe) : parseMcpSuggestion(input);
    const { expectedRevision, changes, questions } = suggestion;
    let { rationale } = suggestion;
    const receiptThreads = (threadIds) => changes ? { threadIds } : { threadId: threadIds[0] };
    const binding = [submittingGrant.grantId, submittedBy.id];
    const operation = mcpSuggestionOperationPrefix +
      createHash('sha256').update(JSON.stringify([...binding, operationId])).digest('base64url');
    const digest = createHash('sha256').update(JSON.stringify(suggestion)).digest('hex');
    if (reference && fileVisibility(projectId) !== undefined) fail('reference-library-unavailable');
    const previous = replay.get({ $project: projectId, $actor: accountId, $operation: operation });
    if (previous) {
      const { id: taskId, threadIds, revision: baseRevision } = readTask(previous);
      if (!permittedMcpTask(projectId, taskId)) fail('access-denied');
      if (previous.digest !== digest) fail('operation-conflict');
      const stored = storedProposal.get(projectId, taskId, 1);
      if (!stored) fail('ai-task-missing');
      const proposal = JSON.parse(stored.proposal);
      const { submittedAt } = proposal;
      const receipt = { projectId, taskId, ...receiptThreads(threadIds), baseRevision, submittedAt };
      if (reference) receipt.key = storedMcpReference(proposal).key;
      return { receipt, changed: false };
    }
    const { revision, head_snapshot_id } = project;
    if (revision !== expectedRevision) fail('revision-conflict', { currentRevision: revision });
    if (projectUsage.get(projectId).entries >= maxLatexProjectTasks) fail('ai-task-project-limit');
    if (reference) requireReviewWrite(project.owner_id, projectId);
    const taskId = (lastTask.get(projectId)?.task_id ?? 0) + 1;
    const grant = { project_id: projectId, task_id: taskId, owner_id: project.owner_id, revision, head_snapshot_id };
    const visibility = reference ? undefined : fileVisibility(projectId);
    let referenceAddition;
    let emptyFileIdentity;
    function commitSuggestion({ file, path, from, quote, replacement }, index, before = quote) {
      const threadOperation = changes ? operation + '/' + (index + 1) : operation;
      const { id, committedAt } = commitMcpSuggestionThread(project, projectId, taskId, threadOperation, { file, path, from, quote, rationale });
      return { change: { threadId: id, before, after: replacement }, committedAt };
    }
    const linked = withSavedSource(grant, doc => {
      let edits = changes ?? [suggestion];
      if (reference) {
        const { bibPath, doi } = suggestion.reference;
        const entry = probe ? null : readMcpReferenceEntry(input.bibtex, doi);
        const entryDoi = entry?.doi ?? doi;
        const library = readMcpReferenceLibrary(doc, bibPath, entryDoi);
        if (entryDoi && library.entries.some(item => item.doi === entryDoi)) fail('reference-entry-duplicate');
        const pending = pendingReferences.all(projectId);
        if (entryDoi && pending.some(item => item.doi === entryDoi)) fail('reference-entry-pending');
        library.entries.push(...pending);
        const discussion = library.source === '' ? firstMcpReferenceDiscussion(doc, library.path) : null;
        if (probe) return null;
        const planned = planMcpReferenceAppend(library, entry);
        referenceAddition = { path: library.path, key: planned.key, ...(entryDoi && { doi: entryDoi }) };
        if (input.rationale === undefined) rationale = 'Add ' + planned.key + ' to ' + library.path + '.';
        if (discussion) {
          emptyFileIdentity = projectManuscriptFileIdentity(doc, library.path);
          if (!emptyFileIdentity) fail('reference-library-unavailable');
          return [commitSuggestion({ ...discussion, replacement: planned.edit.replacement }, 0, '')];
        }
        edits = [planned.edit];
      }
      const located = [];
      for (const { path, quote, replacement } of edits) {
        const file = openProjectManuscriptFile(doc, path, visibility);
        if (!file) fail('manuscript-file-unavailable');
        const { from, to, problem } = locateUniqueSavedQuote(file, quote);
        if (reference && problem) fail('reference-library-unavailable');
        if (problem === 'missing') fail('suggest-quote-missing');
        if (problem === 'ambiguous') fail('suggest-quote-ambiguous');
        if (problem) fail('suggest-input');
        if (overlapsProposalChange(located, path, from, to)) {
          fail('proposal-change-conflict', { changeId: located.length + 1, reason: 'overlapping-changes' });
        }
        located.push({ file, path, from, to, quote, replacement });
      }
      return located.map((edit, index) => commitSuggestion(edit, index));
    });
    if (probe) return { needsResolution: true, projectId, doi: suggestion.reference.doi };
    const connectionNumber = hostConnectionNumber(projectId, submittingGrant.grantId);
    const proposalChanges = linked.map(({ change }) => change);
    const threadIds = proposalChanges.map(({ threadId }) => threadId);
    const task = { id: taskId, threadIds, revision, instructions: rationale, status: 'waiting',
      createdAt: linked[0].committedAt,
      actor: { ...submittedBy, kind: 'ai', mcpClient: attribution.mcpClient, hostConnectionNumber: connectionNumber } };
    const waitingTask = insertWaitingTask(project, projectId, accountId, operation, digest, task);
    const proposalInput = { baseRevision: revision, rationale, questions, changes: proposalChanges };
    const proposal = emptyFileIdentity ? proposalInput : parseProposal({ ...proposalInput, operationId });
    const activityApproval = !reference && writer.kind === 'oauth'
      ? mcpActivityAttribution?.(projectId, accountId, liveRole, writer) : undefined;
    const { receipt, changed } = storeAiTaskProposal({ ...grant, waiting_task: waitingTask }, operation, proposal, () => ({
      ...attribution, hostConnectionNumber: connectionNumber,
    }), { currentOwnerId: project.owner_id, operationBinding: binding, referenceAddition, emptyFileIdentity, activityApproval });
    return { receipt: { ...receipt, ...receiptThreads(threadIds), ...(referenceAddition && { key: referenceAddition.key }) }, changed };
  }

  const sharedEvidence = prepareCloudTaskEvidence(db, {
    transaction, access, editingAccess, ownerAccess, memberProjectFor, snapshotWithBytes, getTask: (projectId, taskId) => byId.get(projectId, taskId),
    readTask, claimedGrant, fileVisibility, visibleSavedFileVisibility, permittedMcpTask, sourceFormat, now, requireReviewWrite,
    resolveChartThread: (doc, scope) => currentTaskAnchor(doc, scope, { fullSelectionOnly: true }),
    resolveProposalThread: (doc, projectId, threadId) => resolveTaskAnchor(doc, projectId, threadId, 'cloud-evidence-source-changed'),
  });

  return {
    ...sharedEvidence,
    readReviewedThreadLocations(principal, projectId, { threadId, expectedRevision }) {
      if (!positiveId(threadId) || !positiveId(expectedRevision)) fail('review-input');
      return transaction('BEGIN', () => {
        const { revision, head_snapshot_id } = access(principal?.accountId, projectId);
        if (revision !== expectedRevision) fail('revision-conflict', { currentRevision: revision });
        const originalEvent = original.get(projectId, threadId);
        const event = originalEvent && JSON.parse(originalEvent.event);
        if (event?.type !== 'thread') fail('review-thread-missing');
        const result = { threadId, revision, replacements: [] };
        const sourceId = cloudReviewAnchorSourceId(event.anchor);
        if (!sourceId) return result;
        const record = reviewedThreadDecision.get({ $project: projectId, $revision: revision, $thread: threadId });
        if (!record || record.reversed) return result;
        const { revision: acceptedRevision, acceptedChangeIds, appliedAnchors } = JSON.parse(record.decision);
        const { changes } = JSON.parse(record.proposal);
        return withSavedSource({ project_id: projectId, revision, head_snapshot_id }, doc => {
          const replacements = changes.flatMap(({ id, threadId: linked, path, after }) => {
            const anchor = appliedAnchors?.[id];
            if (linked !== threadId || path !== event.anchor.path || !after || !acceptedChangeIds.includes(id) ||
                anchor?.sourceId !== sourceId) return [];
            const match = locateReviewSelection(doc, { ...anchor, path, quote: after });
            return match ? [{ path: match.path, sourceId, start: anchor.start, end: anchor.end, from: match.from, to: match.to, quote: after }] : [];
          });
          return replacements.length ? { ...result, acceptedRevision, replacements, sourceMarksVerified: true } : result;
        });
      });
    },
    // Readers run inside the transaction that authenticates the token and its current grant.
    listMcpConnectionTasks({ projectId, taskIds, wholeProject, allowAssistantReplies }, { after = 0, limit = pageSize } = {}, audience = null) {
      const time = now();
      const visibleFiles = mcpVisibleTaskFiles(projectId, { allowRestoredHead: true });
      const scope = { $project: projectId, $audience: audience, $now: time, $visibleFiles: visibleFiles };
      const summary = row => summarizeMcpTask(row, projectId, audience, time, wholeProject && allowAssistantReplies === true);
      if (wholeProject) {
        if (!nonnegativeId(after) || !positiveId(limit) || limit > pageSize) fail('ai-task-input');
        const rows = mcpProjectTasks.all({ ...scope, $after: after, $limit: limit + 1, $includeCanceled: 0 });
        const tasks = rows.slice(0, limit).map(summary);
        return { projectId, revision: savedHead.get(projectId).revision, tasks,
          ...(rows.length > tasks.length && { nextAfter: tasks.at(-1).id }) };
      }
      const tasks = mcpSelectedTasks.all({ ...scope, $taskIds: JSON.stringify(taskIds) }).map(summary);
      return { projectId, revision: savedHead.get(projectId).revision, tasks };
    },
    listMcpReviewUpdates({ projectId, wholeProject, allowAssistantReplies }, { after = 0, before = Number.MAX_SAFE_INTEGER,
      limit = pageSize, filter } = {}) {
      if (wholeProject !== true) fail('access-denied');
      if (!nonnegativeId(after) || !positiveId(before) || !positiveId(limit) || limit > pageSize ||
          (filter !== undefined && !['disagree', 'partial', 'decision'].includes(filter))) fail('ai-task-input');
      const head = savedHead.get(projectId);
      if (!head) fail('access-denied');
      const includeReplies = allowAssistantReplies === true;
      const visibleFiles = mcpVisibleTaskFiles(projectId, { allowRestoredHead: true });
      const window = { $project: projectId, $after: after, $before: before };
      const rows = reviewUpdateWindow.get(window).mayHaveReplies ? mcpReviewUpdates.all({ ...window,
        $limit: limit + 1, $filter: filter ?? null, $includeReplies: Number(includeReplies), $visibleFiles: visibleFiles }) : [];
      const updates = rows.slice(0, limit).map(row => mcpReviewUpdate(row, projectId, includeReplies));
      return { projectId, revision: head.revision, includesAssistantReplies: includeReplies,
        updates, newestReplyId: updates[0]?.replyId ?? after,
        ...(rows.length > limit && { nextBefore: updates.at(-1).replyId }) };
    },
    readMcpConnectionTask({ projectId, taskIds, wholeProject, allowAssistantReplies, allowFullReplyEvidence }, {
      taskId, threadId, after = 0, limit = pageSize, round, expectedRevision, includeAssistantReplies,
    }, audience = null) {
      if (!positiveId(taskId) || (threadId !== undefined && !positiveId(threadId)) || !nonnegativeId(after) ||
          !positiveId(limit) || limit > pageSize || (round !== undefined && (!positiveId(round) || round > proposalRoundLimit)) ||
          (expectedRevision !== undefined && !positiveId(expectedRevision)) ||
          (includeAssistantReplies !== undefined && typeof includeAssistantReplies !== 'boolean')) fail('ai-task-input');
      if (!wholeProject && !taskIds?.includes(taskId)) fail('access-denied');
      if (includeAssistantReplies && (wholeProject !== true || allowAssistantReplies !== true)) fail('access-denied');
      const includeReplies = wholeProject === true && allowAssistantReplies === true && includeAssistantReplies !== false;
      const head = savedHead.get(projectId);
      if (!head) fail('access-denied');
      const { revision } = head;
      const time = now();
      // Read the same verified file identities as the task list, even after a restore.
      const visibility = visibleSavedFileVisibility(projectId, { allowRestoredHead: true });
      const row = mcpProjectTasks.get({ $project: projectId, $after: taskId - 1, $limit: 1, $includeCanceled: Number(Boolean(wholeProject)),
        $audience: audience, $now: time, $visibleFiles: visibility?.serializedSources ?? null });
      if (row?.task_id !== taskId) fail('access-denied');
      const task = readMcpTaskRow(row, projectId, audience, time);
      if (threadId !== undefined && !task.threadIds.includes(threadId)) fail('review-thread-not-authorized');
      if (expectedRevision !== undefined && expectedRevision !== revision) fail('revision-conflict', { currentRevision: revision });
      const selected = threadId === undefined ? task.threadIds : [threadId];
      const capacityResolvedThreadIds = capacityResolvedThreads.all(projectId, JSON.stringify(selected)).map(({ id }) => id);
      const latest = row.proposal_round ?? undefined;
      const visibleReplyEvidence = includeReplies && reviewReplyEvidenceVisibility(projectId, task.threadIds, allowFullReplyEvidence, visibility);
      return { projectId, revision, taskId, taskRevision: task.revision, threadIds: task.threadIds,
        instructions: task.instructions, ...responseDetails(projectId, task, includeReplies),
        ...(capacityResolvedThreadIds.length && { capacityResolvedThreadIds }),
        ...mcpProposalReview(projectId, task, round ?? latest, latest, wholeProject, visibility),
        ...mcpDiscussionPage(projectId, selected, after, limit, { taskId: wholeProject ? taskId : undefined, includeReplies, visibleReplyEvidence }) };
    },
    readMcpConnectionSource(context, selection) {
      return withMcpTaskSource(context, selection, (_doc, scope, { path, source, from, to, continuedFromRound }) => {
        const excerpt = taskSourceExcerpt(source, from, to);
        if (context.wholeProject) {
          const left = excerpt.text.slice(0, from - excerpt.from).match(/\r\n?|\n/u);
          const right = Math.max(source.lastIndexOf('\r', excerpt.to - 1), source.lastIndexOf('\n', excerpt.to - 1));
          const start = excerpt.from > 0 && !/[\r\n]/u.test(source[excerpt.from - 1]) && left
            ? excerpt.from + left.index + left[0].length : excerpt.from;
          const end = excerpt.to < source.length && right >= to ? right + 1 : excerpt.to;
          const anchorLines = sourceLineRange(source, from, to);
          return { ...scope, path, ...sourceLineRange(source, start, end), anchorLines,
            ...((start > 0 && !/[\r\n]/u.test(source[start - 1])) && { startsMidLine: true }),
            ...((end < source.length && !/[\r\n]/u.test(source[end - 1]) && !/[\r\n]/u.test(source[end])) && { endsMidLine: true }),
            ...(continuedFromRound && { continuedFromRound }), excerpt: source.slice(start, end) };
        }
        return { ...scope, path, ...sourceLineRange(source, excerpt.from, excerpt.to),
          ...(continuedFromRound && { continuedFromRound }), excerpt: excerpt.text };
      }, { allowRestoredHead: true });
    },
    readMcpConnectionCitation(context, selection, writer) {
      if (!db.isTransaction) throw new TypeError('MCP citation reads require the authorization transaction.');
      const { accountId, projectId, role, wholeProject } = context;
      if (wholeProject !== true) fail('access-denied');
      const { submittingGrant } = mcpProjectAttribution(projectId, accountId, role, writer);
      return withMcpTaskSource(context, selection, (doc, scope, span, restoredSave) => {
        const citation = resolveLatexTaskCitation(doc, span, span, selection.key, fileVisibility(projectId));
        return restoredSave ? recordRestoredTaskCitation(scope, citation, submittingGrant, restoredSave) :
          recordTaskCitation(scope, citation, submittingGrant, { requireSpan: true });
      }, { readSource: withMcpCitationSource });
    },
    clearManuscriptPages: manuscriptPages.clear,
    readCommentLines(head, anchors, read) {
      // Only the selection hash and line numbers enter the bounded directory cache.
      // Visibility and message contents are checked afresh by the review reader.
      return readProjection(head, true, undefined, { commentLines: anchors }, read);
    },
    listManuscriptFileChoices(projectId, visibility) {
      return savedMcpFileChoices(projectId, doc => savedManuscriptFileEntries(doc, visibility));
    },
    listProjectVisibilityFileChoices(projectId, { allowRestoredHead = false } = {}) {
      return savedMcpFileChoices(projectId, doc => {
        const entries = new Map(savedWorkspaceCompanionFileEntries(doc).map(file => [file.path, file]));
        for (const file of [...savedManuscriptFileEntries(doc), ...savedEvidenceFileEntries(doc)]) entries.set(file.path, file);
        return [...entries.values()].sort((left, right) => left.path.localeCompare(right.path, 'en'));
      },
      allowRestoredHead ? withVerifiedCurrentManuscriptSource : withSavedSource);
    },
    readMcpManuscriptOverview({ projectId, sourceFiles, wholeProject }) {
      const head = savedHead.get(projectId);
      const visibility = fileVisibility(projectId);
      return readProjection(head, wholeProject, visibility, null, doc => ({
        projectId, revision: head.revision, ...manuscriptOverview(doc, sourceFiles ?? [], wholeProject, visibility),
      }));
    },
    listMcpManuscriptFiles({ projectId, sourceFiles = [], wholeProject }, {
      prefix = '', expectedRevision, cursor, limit = manuscriptFileListPageSize,
    }, grantId) {
      if (!db.isTransaction || typeof grantId !== 'string' || (!wholeProject && !sourceFiles.length)) fail('access-denied');
      if (prefix) {
        try {
          projectPath(prefix.endsWith('/') ? prefix.slice(0, -1) : prefix);
        } catch {
          fail('manuscript-files-input');
        }
      }
      const head = savedHead.get(projectId);
      if (!head) fail('access-denied');
      const { revision } = head;
      if (expectedRevision !== undefined && expectedRevision !== revision) fail('revision-conflict', { currentRevision: revision });
      const visibility = fileVisibility(projectId);
      const binding = [grantId, projectId, head.head_snapshot_id, revision, visibility?.epoch ?? 0, prefix, wholeProject ? null : sourceFiles];
      const keyFor = after => createHash('sha256').update(JSON.stringify([...binding, after])).digest('hex');
      if (cursor && (expectedRevision === undefined || cursor.key !== keyFor(cursor.after))) fail('manuscript-files-cursor');
      const page = { prefix, after: cursor?.after, limit };
      const { files, nextPath } = readProjection(head, wholeProject, visibility, page, doc =>
        manuscriptFileList(doc, sourceFiles, wholeProject, visibility, page));
      return { projectId, revision, files, nextCursor: nextPath === null ? null : { after: nextPath, key: keyFor(nextPath) } };
    },
    lookupMcpManuscriptLabel({ projectId, sourceFiles = [], wholeProject }, { key, path, expectedRevision }) {
      if (!db.isTransaction || (!wholeProject && !sourceFiles.length)) fail('access-denied');
      const head = savedHead.get(projectId);
      if (!head) fail('access-denied');
      const { revision } = head;
      if (expectedRevision !== revision) fail('revision-conflict', { currentRevision: revision });
      const visibility = fileVisibility(projectId);
      return withGrantedManuscriptSource(head, wholeProject, doc => ({
        projectId, revision, kind: 'label', key,
        ...manuscriptLabelLookup(doc, sourceFiles, wholeProject, visibility, { key, path }),
      }));
    },
    readMcpManuscriptBundle({ projectId, wholeProject }, { expectedRevision, cursor }) {
      if (!wholeProject) fail('access-denied');
      const head = savedHead.get(projectId);
      const { revision } = head;
      if (expectedRevision !== undefined && expectedRevision !== revision) fail('revision-conflict', { currentRevision: revision });
      const visibility = fileVisibility(projectId);
      if (cursor && cursor.visibilityEpoch !== visibility?.epoch) fail('manuscript-bundle-cursor');
      return withGrantedManuscriptSource(head, true, doc => {
        const { next, ...bundle } = manuscriptBundle(doc, cursor, visibility);
        return { projectId, revision, ...bundle,
          next: next && visibility ? { ...next, visibilityEpoch: visibility.epoch } : next };
      });
    },
    searchMcpManuscript({ accountId, projectId, wholeProject }, {
      query, path, expectedRevision, cursor, case: caseSensitive = false, limit, context = 1,
    }, discussionStamp, decodedHead) {
      if (!db.isTransaction || !wholeProject) fail('access-denied');
      const head = savedHead.get(projectId);
      const { revision } = head;
      if (expectedRevision !== undefined && expectedRevision !== revision) fail('revision-conflict', { currentRevision: revision });
      const binding = [accountId, projectId, revision, head.head_snapshot_id, query, path ?? null, caseSensitive, context];
      if (discussionStamp !== undefined) binding.push(discussionStamp);
      const mcpFileVisibility = fileVisibility(projectId);
      if (mcpFileVisibility) binding.push(['file-visibility', mcpFileVisibility.epoch]);
      const keyFor = ({ path, offset }) => createHash('sha256').update(JSON.stringify([...binding, path, offset])).digest('hex');
      if (cursor && (expectedRevision === undefined || cursor.key !== keyFor(cursor))) fail('manuscript-search-cursor');
      function read(doc) {
        const { matches, next } = manuscriptSearch(doc, { query, path, caseSensitive, limit, context, cursor,
          mcpFileVisibility, ...(discussionStamp !== undefined && { kind: 'source' }) });
        return { projectId, revision, matches, nextCursor: next ? { ...next, key: keyFor(next) } : null };
      }
      if (discussionStamp !== undefined && decodedHead?.projectId === projectId &&
          decodedHead.revision === revision && decodedHead.snapshotId === head.head_snapshot_id) {
        return read(decodedHead.doc);
      }
      return withGrantedManuscriptSource(head, true, read);
    },
    readMcpManuscriptFile({ projectId, sourceFiles, wholeProject }, selection, outline = false, observeActivity) {
      const { path, expectedRevision, offset = 0, fromLine, maxUnits = savedManuscriptReadLimits.units } = selection;
      const grantedFile = sourceFiles?.find(file => file.path === path);
      if (!wholeProject && !grantedFile) fail('manuscript-file-unavailable');
      const head = savedHead.get(projectId);
      const { revision } = head;
      if (expectedRevision !== undefined && expectedRevision !== revision) fail('revision-conflict', { currentRevision: revision });
      const visibility = fileVisibility(projectId);
      const read = doc => {
        const file = wholeProject ? openProjectManuscriptFile(doc, path, visibility) : openGrantedManuscriptFile(doc, grantedFile, visibility);
        const identity = observeActivity && wholeProject && projectManuscriptFileIdentity(doc, path);
        if (!file) {
          if (visibility && identity) observeActivity({ status: 'blocked' });
          fail('manuscript-file-unavailable');
        }
        const source = file.toString();
        const result = outline ? manuscriptOutline(source, offset) : manuscriptPage(source, { offset, fromLine },
          { lines: savedManuscriptReadLimits.lines, units: maxUnits });
        if (identity) observeActivity({ status: 'read', revision, path, identity,
          ...(result.text.length > 0 && { fromLine: result.fromLine, toLine: result.toLine }) });
        return { projectId, revision, path, ...result };
      };
      if (observeActivity || wholeProject !== true) return withGrantedManuscriptSource(head, wholeProject, read);
      const page = outline ? { path, offset, outline: true } : { path, offset, fromLine, maxUnits };
      return readProjection(head, wholeProject, visibility, page, read, manuscriptPages);
    },
    readAiReviewQueue(principal, projectId) {
      return transaction('BEGIN', () => {
        const { accountId } = principal;
        const pending = pendingReviewsForMember(access(accountId, projectId), projectId, accountId);
        return { taskIds: pending.map(({ task_id }) => task_id),
          ...(pending.some(({ proposal_round }) => proposal_round > 1) && {
            proposalRounds: pending.map(({ proposal_round }) => proposal_round),
          }) };
      });
    },

    readAiTasks(principal, projectId, after, displayName, audience,
      { taskId, verifiedCheckpoint, includeDiagnostics, reviewQueueSupported, reviewFilter, standardMcp } = {}) {
      return transaction('BEGIN', () => {
        const { accountId } = principal;
        const project = access(accountId, projectId);
        const role = project.owner_id === accountId ? 'owner' : project.role;
        const member = { id: accountProjectMemberId(projectId, accountId), role, displayName };
        const time = now();
        const queued = reviewFilter === 'pending'
          ? new Set(pendingReviewsForMember(project, projectId, accountId).map(({ task_id }) => task_id)) : null;
        const rows = page.all({ $project: projectId, $after: taskId === undefined ? after : taskId - 1,
          $limit: taskId === undefined ? pageSize + 1 : 1, $audience: audience ?? null, $now: time,
          $mine: reviewFilter === 'mine' ? accountId : null, $pending: queued && JSON.stringify([...queued]) });
        if (taskId !== undefined && rows[0]?.task_id !== taskId) fail('ai-task-missing');
        const tasks = rows.slice(0, pageSize).map((row) => {
          const projectClaim = projectHosts.claimed(projectId, row.task_id, audience, time);
          const task = readTask({ ...row, claimed_at: row.claimed_at ?? projectClaim?.claimed_at });
          if (verifiedCheckpoint && row.reference_change) task.reference = referenceCard(row.reference_change);
          const report = verifiedCheckpoint && taskId !== undefined && row.proposal_decided_at &&
            latestCompilation.get(projectId, taskId, row.proposal_round);
          const pendingForMember = task.status === 'review' && (queued?.has(task.id) ||
            reviewQueueSupported && verifiedCheckpoint && awaitingMyDecision(project, projectId, accountId, row));
          const restored = latestRestoredCitations.all({ $project: projectId, $task: task.id, $threads: JSON.stringify(task.threadIds) });
          const evidence = includeRestoredCitations(readTaskEvidence(row), restored);
          const replyCount = verifiedCheckpoint && taskReplies.get(projectId, taskReviewActorId(task.id)).total;
          return { ...task, ...evidence, ...(replyCount && { replyCount }),
            ...(pendingForMember && { awaitingMyDecision: true }),
            ...(task.status === 'processing' && {
              processingExpiresInMs: Math.max(
                row.claimed_at ? Math.min(hostAccessLifetime, Math.ceil(row.expires_ms - time)) : 0,
                projectClaim?.claimed_at ? Math.min(8 * 60 * 60_000, Math.ceil(projectClaim.expires_ms - time)) : 0,
              ),
            }),
            // Both a single room notice and a reconnect page can update an already open proposal.
            ...(verifiedCheckpoint && row.reversal_receipt && { reversal: JSON.parse(row.reversal_receipt) }),
            ...(report && { compilation: compilationReceipt(report, includeDiagnostics) }),
            ...(row.expires_ms && canManage(project, accountId, row) && {
              hostAccessExpiresAt: new Date(row.expires_ms).toISOString(),
              ...(verifiedCheckpoint && { hostAccessGrantId: hostGrantId(row.host_digest) }),
            }),
          };
        });
        return { tasks, hasMore: rows.length > pageSize, member, ...(audience && { hostAccessEnabled: true }),
          ...((audience || standardMcp) && verifiedCheckpoint && { taskCitationScope: taskCitationDocumentScope }),
          ...(audience && verifiedCheckpoint && role === 'owner' && { projectHostAccessEnabled: true }) };
      });
    },

    updateAiHostAccess(principal, projectId, taskId, audience, issue) {
      const { accountId } = principal;
      return transaction('BEGIN IMMEDIATE', () => {
        const project = editingAccess(accountId, projectId);
        const task = byId.get(projectId, taskId);
        if (!task) fail('ai-task-missing');
        if (!canManage(project, accountId, task)) fail('ai-task-cancel-access');
        if (!issue) {
          return { grant: null, changed: revokeHost.run(projectId, taskId).changes > 0 };
        }
        if (task.canceled_at) fail('ai-task-state-conflict');
        if (!taskAllowsAi.get(projectId, taskId)) fail('review-ai-access-required');
        const token = 'fe_task_' + randomBytes(32).toString('base64url');
        const expires = now() + hostAccessLifetime;
        const digest = hostDigest(audience, token);
        setHost.run(projectId, taskId, accountId, audience, digest, expires);
        return { grant: { endpoint: audience, token, expiresAt: new Date(expires).toISOString(), grantId: hostGrantId(digest) },
          changed: true };
      });
    },

    readProjectAiHostAccess: projectHosts.read,
    changeProjectAiHostAccess: projectHosts.change,
    listProjectAiTasks: projectHosts.list,

    aiHostCredentialAdmission: credentialAdmission,
    aiHostCredentialState: credentialState,

    observeAiHostClient(audience, token, { name, version }) {
      // MCP identifies the implementation by self-report, so conflicting reports retire the label for this grant.
      const acceptable = validReportedMcpClient({ name, version });
      transaction('BEGIN IMMEDIATE', () => {
        if (credentialState(audience, token) === 'active') {
          observeClient.run(hostDigest(audience, token), acceptable ? name : null, acceptable ? version : null);
        }
      });
    },

    claimAiTask(audience, token) {
      return transaction('BEGIN IMMEDIATE', () => {
        const grant = granted(audience, token);
        if (!grant) fail('access-denied');
        const { project_id: projectId, task_id: taskId } = grant;
        const row = byId.get(projectId, taskId);
        const allowedCursor = latestTaskEvent.get(projectId, JSON.stringify(readTask(row).threadIds)).cursor;
        const changed = !grant.claimed_at;
        if (changed) {
          if (source.get(projectId, grant.head_snapshot_id)?.format !== sourceFormat) fail('review-source-unavailable');
          grant.claimed_at = new Date(now()).toISOString();
          grant.claimed_revision = grant.revision;
          grant.review_cursor = allowedCursor;
          const args = [grant.claimed_at, grant.claimed_revision, grant.review_cursor, projectId, taskId];
          if (typeof token === 'string') markClaimed.run(...args);
          else projectHosts.markClaimed(...args);
        }
        const task = readTask({ ...row, claimed_at: grant.claimed_at });
        const reviewCursor = Math.min(allowedCursor, grant.review_cursor);
        const threads = task.threadIds.map((id) => {
          const { anchor: { path, from, to, quote }, aiAccess: _aiAccess, ...thread } = JSON.parse(original.get(projectId, id).event);
          return { thread: { ...thread, anchor: { path, from, to, quote } },
            ...recentDiscussion(projectId, taskId, id, id, reviewCursor) };
        });
        return { claim: { projectId, task: { ...task, claimedAt: grant.claimed_at },
          baseRevision: grant.claimed_revision, reviewCursor, threads }, changed };
      });
    },

    readAiTaskDiscussion(audience, token, { threadId, after = 0, before, limit }) {
      return transaction('BEGIN', () => {
        const grant = claimedGrant(audience, token);
        if (!readTask(grant).threadIds.includes(threadId)) fail('review-thread-not-authorized');
        const { project_id: projectId, task_id: taskId, revision: currentRevision } = grant;
        const reviewCursor = latestThreadEvent.get(projectId, threadId)?.event_id;
        if (!reviewCursor) fail('review-thread-not-authorized');
        const through = before === undefined ? reviewCursor : Math.min(reviewCursor, before - 1);
        return {
          projectId, taskId, threadId, currentRevision, reviewCursor,
          resolved: threadResolved(projectId, threadId),
          ...recentDiscussion(projectId, taskId, threadId, after, through, limit),
        };
      });
    },

    readAiTaskStatus(audience, token) {
      return transaction('BEGIN', () => taskStatus(claimedGrant(audience, token)));
    },

    readAiTaskUpdates(audience, token, after, includeTaskAssistantReplies = false) {
      return transaction('BEGIN', () => {
        const grant = claimedGrant(audience, token);
        const status = taskStatus(grant);
        const threadIds = JSON.stringify(readTask(grant).threadIds);
        const rows = taskUpdates.all(status.projectId, after, threadIds,
        Number(includeTaskAssistantReplies === true), updateNoticeLimit + 1);
        const events = rows.slice(0, updateNoticeLimit);
        const evidenceIds = grant.mcpFileRestricted ? [] : sharedEvidence.sharedEvidenceIds(status.projectId, status.taskId);
        const capacityResolvedThreadIds = capacityResolvedThreads.all(status.projectId, threadIds).map(({ id }) => id);
        const current = { ...status, ...(evidenceIds.length && { sharedEvidenceIds: evidenceIds }),
          ...(capacityResolvedThreadIds.length && { capacityResolvedThreadIds }) };
        const statusCursor = createHash('sha256').update(JSON.stringify(current)).digest('base64url');
        return { ...current, statusCursor, events, nextAfter: events.at(-1)?.id ?? after, hasMore: rows.length > updateNoticeLimit };
      });
    },

    postAiTaskReply(audience, token, { operationId, threadId, body, expectedRevision, ...input }) {
      const replyConclusion = normalizeReviewReplyConclusion(input);
      if (replyConclusion === null || (expectedRevision !== undefined && !positiveId(expectedRevision)) ||
          Boolean(replyConclusion) !== (expectedRevision !== undefined)) fail('review-reply-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const grant = claimedGrant(audience, token);
        if (!readTask(grant).threadIds.includes(threadId)) fail('review-thread-not-authorized');
        const project = { owner_id: grant.project_owner_id, revision: grant.revision };
        const identifyWriter = () => reviewWriter(grant.project_id, audience, token);
        const attribution = replyConclusion && { expectedRevision, replyConclusion,
          grantId: hostGrantOrigin(token, hostScopeDigest(audience, token)).grantId };
        const { event, replayed, replyConclusion: receipt } = commitTaskReply(project, grant.project_id, grant.task_id, operationId,
          threadId, body === undefined ? replyConclusion?.conclusion : body, identifyWriter, attribution);
        return { projectId: grant.project_id, taskId: grant.task_id,
          event: { ...reviewEventWithoutClientIdentity(event), ...receipt }, replayed };
      });
    },

    readAiTaskSource(audience, token, selection) {
      return readSelectedSource(audience, token, selection, (_doc, scope, { source, path, from, to, continuedFromRound }, excerpt, origin, hasRange) => {
        const { projectId, taskId, threadId, revision } = scope;
        const result = { ...scope, path, anchor: { from, to }, excerpt, ...(continuedFromRound && { continuedFromRound }) };
        if (!canRecordReviewEvidence(projectId)) return { result, changed: false };
        const previous = recordedSource.get(projectId, taskId, threadId);
        const sameSpan = previous?.path === path && previous.from_offset === excerpt.from && previous.to_offset === excerpt.to;
        const changed = previous?.revision !== revision || (hasRange && !sameSpan);
        if (changed) {
          retainPreparedVersion(projectId, taskId, previous, revision);
          const { fromLine, toLine } = sourceLineRange(source, excerpt.from, excerpt.to);
          saveSourceReceipt.run(projectId, taskId, threadId, revision, path, fromLine, toLine, new Date(now()).toISOString());
          saveSourceSpan.run(projectId, taskId, threadId, revision, excerpt.from, excerpt.to);
        }
        const attributed = (changed || sameSpan) && rememberEvidenceOrigin('source', scope, { path }, excerpt, origin);
        return { result, changed: changed || attributed };
      });
    },

    readAiTaskCitation(audience, token, selection) {
      const { threadId, expectedRevision } = selection;
      return readSelectedSource(audience, token, { threadId, expectedRevision }, (doc, scope, span, excerpt, origin) => {
        const citation = resolveLatexTaskCitation(doc, span, excerpt, selection.key, fileVisibility(scope.projectId));
        return recordTaskCitation(scope, citation, origin);
      });
    },

    readAiTaskProposal(principal, projectId, taskId, requestedRound, includeDiagnostics) {
      return transaction('BEGIN', () => {
        const { accountId } = principal;
        const project = access(accountId, projectId);
        const { revision: currentRevision } = project;
        const head = proposalStatus.get(projectId, taskId);
        const round = requestedRound ?? head?.round;
        const saved = round && storedProposal.get(projectId, taskId, round);
        if (!saved) fail('ai-task-missing');
        const original = JSON.parse(saved.proposal);
        const { anchors, changeLines, ...proposal } = original;
        const history = head.round > 1 ? { previousRounds: proposalHistory.all(projectId, taskId, head.round) } : {};
        const reopenedFrom = round > 1 && storedReconsideration.get(projectId, taskId, round - 1);
        const result = { currentRevision, proposal, compilationSharing: true, historicalEvidenceReadback: true,
          ...(reopenedFrom && { reopenedFrom: JSON.parse(reopenedFrom.receipt) }),
          ...(includeDiagnostics && { compilationDiagnostics: true }), ...history };
        const savedDecision = storedDecision.get(projectId, taskId, round);
        if (!savedDecision) {
          // Only editor-visible relative text positions belong in the review UI.
          // In particular, never serialize the private activity or reference envelope.
          if (round === head.round && (project.owner_id === accountId || project.role === 'editor')) {
            const ranges = Array.isArray(anchors) ? anchors : anchors?.ranges;
            const liveAnchors = {};
            for (const { id, before } of proposal.changes) {
              const point = ranges?.[id - 1];
              if (!before && point?.emptyFileIdentity) {
                liveAnchors[id] = { emptyFileIdentity: point.emptyFileIdentity };
              } else if (before && point?.sourceId && point.start && point.end) {
                liveAnchors[id] = { sourceId: point.sourceId, start: point.start, end: point.end };
              }
            }
            if (Object.keys(liveAnchors).length) result.liveAnchors = liveAnchors;
          }
          const mayDecideAsThreadAuthor = round === head.round && hasDecisionDelegation(project, projectId, taskId, accountId) &&
            authoredAllChanges(projectId, accountId, proposal.changes);
          return mayDecideAsThreadAuthor ? { ...result, mayDecideAsThreadAuthor } : result;
        }
        const decision = visibleDecision(savedDecision.decision);
        const reversal = storedReversal.get(projectId, taskId, round);
        const reconsideration = storedReconsideration.get(projectId, taskId, round);
        const mayRevisit = mayRevisitProposalDecision(memberProjectFor(accountId, projectId), taskId,
          byId.get(projectId, taskId), accountId, savedDecision, proposal.changes);
        const mayRevert = mayRevisit && !reversal && Boolean(reversibleProposalChanges(project, round, head.round, decision, proposal.changes));
        const mayReconsider = mayRevisit && !reconsideration && reconsiderableProposal(project, round, head.round, decision, proposal) &&
          !proposalQueueLimit(projectId, project.owner_id) &&
          !proposalStorageLimit(project.owner_id, Buffer.byteLength(reopenedPayload(original, round + 1)));
        const compilation = decision.snapshotId && latestCompilation.get(projectId, taskId, round);
        return { ...result, decision,
          ...(reversal && { reversal: JSON.parse(reversal.receipt) }),
          ...(mayRevert && { mayRevert }),
          ...(reconsideration && { reconsideration: JSON.parse(reconsideration.receipt) }),
          ...(mayReconsider && { mayReconsider }),
          ...(compilation && { compilation: compilationReceipt(compilation, includeDiagnostics) }) };
      });
    },

    readAiTaskProposalEvidence(principal, projectId, taskId, { kind, threadId, round }) {
      return transaction('BEGIN', () => {
        const project = access(principal.accountId, projectId);
        const selectedRound = round ?? proposalStatus.get(projectId, taskId)?.round;
        const saved = selectedRound && storedProposal.get(projectId, taskId, selectedRound);
        if (!saved) fail('ai-task-missing');
        const { baseRevision, preparedEvidence } = JSON.parse(saved.proposal);
        if (!preparedEvidence || baseRevision >= project.revision) fail('proposal-evidence-unavailable');
        const reads = kind === 'citation' ? preparedEvidence.citationReads : preparedEvidence.sourceReads;
        const spans = kind === 'citation' ? preparedEvidence.citationReadSpans : preparedEvidence.sourceReadSpans;
        const read = reads?.find((item) => item.threadId === threadId);
        const span = spans?.find((item) => item.threadId === threadId);
        if (read?.revision !== baseRevision || !span) fail('proposal-evidence-unavailable');

        const restored = kind === 'citation' && restoredCitationBaseline.get({
          $project: projectId, $revision: baseRevision, $head: project.head_snapshot_id, $format: sourceFormat, $maxBytes: maxRoomUpdateBytes,
        });
        const baseline = restored || proposalBaseline.get(projectId, baseRevision);
        if (baseline?.format !== sourceFormat || baseline.id === project.head_snapshot_id ||
            (restored && (!restored.payload || !matchesSavedDigest(restored)))) fail('proposal-evidence-unavailable');
        const text = withSourceDocument(baseline.payload, (doc) => {
          const file = projectFiles(doc).get(read.path);
          return file instanceof Y.Text ? exactPreparedEvidenceText(file.toString(), read, span) : null;
        });
        if (text === null) fail('proposal-evidence-unavailable');
        return { projectId, taskId, kind, read, text };
      });
    },

    reportAiTaskCompilation(principal, projectId, taskId, operationId, input, displayName, liveRoom) {
      const action = parseCompilationReport(input);
      const { roomEpoch, decisionOperationId, revision, outcome, diagnostics } = action;
      const digest = createHash('sha256').update(JSON.stringify(action)).digest('hex');
      const { accountId } = principal;
      return transaction('BEGIN IMMEDIATE', () => {
        const project = editingAccess(accountId, projectId);
        const task = byId.get(projectId, taskId);
        if (!task?.proposal_submitted_at) fail('ai-task-missing');
        if (!canManage(project, accountId, task)) fail('compilation-report-access');
        const previous = previousCompilation.get(projectId, accountId, operationId);
        if (previous) {
          if (previous.task_id !== taskId || previous.digest !== digest) fail('operation-conflict');
          return { compilation: JSON.parse(previous.receipt) };
        }
        const round = task.proposal_round;
        const record = storedDecision.get(projectId, taskId, round);
        const decision = record && JSON.parse(record.decision);
        if (!decision?.snapshotId || decision.operationId !== decisionOperationId || decision.revision !== revision ||
            project.revision !== revision || project.head_snapshot_id !== decision.snapshotId) fail('compilation-report-version');
        if (!liveRoom(roomEpoch)) fail('proposal-room-changed');
        const latest = latestCompilation.get(projectId, taskId, round);
        if (latest?.outcome === 'compiled' || latest?.outcome === outcome) fail('compilation-report-complete');
        if (diagnostics) {
          const { proposal } = storedProposal.get(projectId, taskId, round);
          const paths = acceptedCompileReportPaths(JSON.parse(proposal), decision);
          if (diagnostics.some(({ path }) => path !== undefined && !paths.has(path))) fail('compilation-report-input');
        }

        const role = project.owner_id === accountId ? 'owner' : project.role;
        const compilation = { projectId, taskId, operationId, decisionOperationId, revision, outcome, ...roundMetadata(round),
          ...(diagnostics && { diagnostics }),
          reportedAt: new Date(now()).toISOString(), actor: { id: accountProjectMemberId(projectId, accountId), role, displayName } };
        insertCompilation.run(projectId, taskId, round, outcome, accountId, operationId, digest, JSON.stringify(compilation));
        return { compilation, changed: true };
      });
    },

    decideAiTaskProposal(principal, projectId, taskId, operationId, input, displayName, liveRoom) {
      const action = parseDecision(input);
      const { acceptedChangeIds, expectedRevision, roomEpoch, round = 1 } = action;
      const digest = createHash('sha256').update(JSON.stringify(action)).digest('hex');
      const { accountId } = principal;
      return transaction('BEGIN IMMEDIATE', () => {
        const project = editingAccess(accountId, projectId);
        const task = byId.get(projectId, taskId);
        if (!task?.proposal_submitted_at) fail('ai-task-missing');
        let proposal;
        if (!canManage(project, accountId, task)) {
          if (!hasDecisionDelegation(project, projectId, taskId, accountId)) fail('proposal-decision-access');
          const saved = storedProposal.get(projectId, taskId, round);
          proposal = saved && JSON.parse(saved.proposal);
          if (!proposal || !authoredAllChanges(projectId, accountId, proposal.changes)) fail('proposal-decision-access');
        }
        const previous = previousDecision.get(projectId, accountId, operationId);
        if (previous) {
          if (previous.task_id !== taskId || previous.digest !== digest) fail('operation-conflict');
          return { decision: visibleDecision(previous.decision) };
        }
        if (task.canceled_at || task.proposal_round !== round || task.proposal_decided_at) fail('proposal-already-decided');
        const { revision: currentRevision } = project;
        if (currentRevision !== expectedRevision) fail('revision-conflict', { currentRevision });
        proposal ??= JSON.parse(storedProposal.get(projectId, taskId, round).proposal);
        const { changes, baseRevision, anchors } = proposal;
        const accepted = changes.filter(({ id }) => acceptedChangeIds.includes(id));
        if (accepted.length !== acceptedChangeIds.length) fail('proposal-decision-input');
        const activityApproval = recordProposalAdoption && Array.isArray(anchors) ? anchors[0]?.activityApproval : undefined;
        const room = liveRoom(roomEpoch);
        if (!room) fail('proposal-room-changed');
        let snapshot;
        let application;
        if (accepted.length) {
          const head = snapshotWithBytes.get(projectId, project.head_snapshot_id);
          if (head?.format !== sourceFormat || head.revision !== currentRevision) fail('review-source-unavailable');
          const reference = anchors?.referenceAddition;
          let positions = reference ? anchors.ranges : anchors;
          if (!positions) {
            const baseline = baseRevision === currentRevision ? head : proposalBaseline.get(projectId, baseRevision);
            if (baseline?.format !== sourceFormat) fail('proposal-base-unavailable');
            const doc = new Y.Doc();
            try {
              Y.applyUpdate(doc, baseline.payload);
              positions = proposalChangeAnchors(doc, changes);
            } finally { doc.destroy(); }
          }
          const reviewScopes = proposalReviewScopes(head.payload, { projectId, taskId, revision: currentRevision }, accepted);
          application = prepareProposalApplication({ changes: accepted, anchors: positions,
            ...(!reference && { resolveChanges: resolveMemberProposalChanges }),
            savedPayload: head.payload, liveDoc: room.doc, currentRevision, reviewScopes,
            ...(activityApproval && { maxSavedLocations: suggestionChangeLimit }),
            ...(reference && { referenceChange: true, validateProjection: (saved, live) => validateMcpReferenceApplication(saved, live, proposal, currentRevision) }) });
          snapshot = saveProposalSnapshot(principal, { projectId, operationId, expectedRevision, application });
        }
        const decidedAt = new Date(now()).toISOString();
        const role = project.owner_id === accountId ? 'owner' : project.role;
        const decision = { projectId, taskId, operationId, acceptedChangeIds, ...roundMetadata(round),
          declinedChangeIds: changes.filter(({ id }) => !acceptedChangeIds.includes(id)).map(({ id }) => id),
          decidedAt, revision: snapshot?.headRevision ?? currentRevision,
          actor: { id: accountProjectMemberId(projectId, accountId), role, displayName },
          ...(snapshot && { snapshotId: snapshot.snapshotId }),
          ...(application && Object.keys(application.appliedAnchors).length > 0 && { appliedAnchors: application.appliedAnchors }),
        };
        const stored = application ? { ...decision, threadContinuations: application.threadContinuations } : decision;
        insertDecision.run(projectId, taskId, round, accountId, operationId, digest, decidedAt, JSON.stringify(stored));
        if (activityApproval && snapshot?.status === 'committed' && snapshot.snapshotRevision === currentRevision + 1 &&
            snapshot.headRevision === snapshot.snapshotRevision) {
          recordProposalAdoption(projectId, activityApproval, decision, application.savedLocations);
        }
        return { decision, changed: true, ...(application && { publish: () => room.publish(application, snapshot) }) };
      });
    },

    reverseAiTaskProposal(principal, projectId, taskId, operationId, input, displayName, liveRoom) {
      const action = parseProposalDecisionAction(input, 'revert', 'proposal-reversal-input');
      const { decisionOperationId, expectedRevision, roomEpoch, round } = action;
      const digest = createHash('sha256').update(JSON.stringify(action)).digest('hex');
      const { accountId } = principal;
      return transaction('BEGIN IMMEDIATE', () => {
        const project = memberProjectFor(accountId, projectId);
        if (!project) fail('access-denied');
        const task = byId.get(projectId, taskId);
        if (!task || task.canceled_at) fail('ai-task-missing');
        const savedDecision = storedDecision.get(projectId, taskId, round);
        const savedProposal = storedProposal.get(projectId, taskId, round);
        if (!savedDecision || !savedProposal) fail('proposal-reversal-unavailable');
        const { changes, anchors: originalAnchors } = JSON.parse(savedProposal.proposal);
        if (!mayRevisitProposalDecision(project, taskId, task, accountId, savedDecision, changes)) fail('proposal-decision-access');

        const previous = previousReversal.get(projectId, accountId, operationId);
        if (previous) {
          if (previous.task_id !== taskId || previous.round !== round || previous.digest !== digest) fail('operation-conflict');
          return { reversal: JSON.parse(previous.receipt) };
        }
        if (storedReversal.get(projectId, taskId, round)) fail('proposal-already-reversed');
        const decision = visibleDecision(savedDecision.decision);
        const { revision: currentRevision, head_snapshot_id: headId } = project;
        if (currentRevision !== expectedRevision) fail('revision-conflict', { currentRevision });
        const accepted = savedDecision.operation_id === decisionOperationId &&
          reversibleProposalChanges(project, round, task.proposal_round, decision, changes);
        if (!accepted) fail('proposal-reversal-unavailable');
        const head = snapshotWithBytes.get(projectId, headId);
        const room = liveRoom(roomEpoch);
        if (!room) fail('proposal-room-changed');
        const anchors = changes.map(({ id }) => decision.appliedAnchors?.[id]);
        const inverse = accepted.map(({ kind: _kind, ...change }) => ({ ...change, before: change.after, after: change.before }));
        const reviewScopes = proposalReviewScopes(head.payload, { projectId, taskId, revision: currentRevision }, accepted);
        const application = prepareProposalApplication({ changes: inverse, anchors, referenceChange: Boolean(originalAnchors?.referenceAddition),
          resolveChanges: resolveMemberProposalChanges, savedPayload: head.payload, liveDoc: room.doc, currentRevision, reviewScopes });
        const snapshot = saveProposalSnapshot(principal, { projectId, operationId, expectedRevision, application, reversal: true });
        if (snapshot.status !== 'committed' || snapshot.headRevision !== currentRevision + 1) fail('proposal-reversal-unavailable');
        const reversal = { projectId, taskId, ...roundMetadata(round), operationId, decisionOperationId,
          reversedChangeIds: decision.acceptedChangeIds, fromRevision: currentRevision, revision: snapshot.headRevision,
          snapshotId: snapshot.snapshotId, reversedAt: snapshot.committedAt,
          actor: { id: accountProjectMemberId(projectId, accountId), role: project.role, displayName } };
        insertReversal.run(projectId, taskId, round, accountId, operationId, digest, JSON.stringify(reversal));
        if (Object.values(application.threadContinuations).some(Boolean)) {
          insertReversalContinuations.run(projectId, taskId, round, JSON.stringify(application.threadContinuations));
        }
        return { reversal, changed: true, publish: () => room.publish(application, snapshot) };
      });
    },

    reconsiderAiTaskProposal(principal, projectId, taskId, operationId, input, displayName, liveRoom) {
      const action = parseProposalDecisionAction(input, 'reconsider', 'proposal-reconsideration-input');
      const { decisionOperationId, expectedRevision, roomEpoch, round } = action;
      if (operationId === decisionOperationId) fail('proposal-reconsideration-input');
      const digest = createHash('sha256').update(JSON.stringify(action)).digest('hex');
      const { accountId } = principal;
      return transaction('BEGIN IMMEDIATE', () => {
        const project = memberProjectFor(accountId, projectId);
        if (!project) fail('access-denied');
        const task = byId.get(projectId, taskId);
        if (!task || task.canceled_at) fail('ai-task-missing');
        const savedDecision = storedDecision.get(projectId, taskId, round);
        const savedProposal = storedProposal.get(projectId, taskId, round);
        if (!savedDecision || !savedProposal) fail('proposal-reconsideration-unavailable');
        const proposal = JSON.parse(savedProposal.proposal);
        if (!mayRevisitProposalDecision(project, taskId, task, accountId, savedDecision, proposal.changes)) fail('proposal-decision-access');
        const previous = previousReconsideration.get(projectId, accountId, operationId);
        if (previous) {
          if (previous.task_id !== taskId || previous.round !== round || previous.digest !== digest) fail('operation-conflict');
          return { reconsideration: JSON.parse(previous.receipt) };
        }
        if (storedReconsideration.get(projectId, taskId, round)) fail('proposal-already-reconsidered');
        const { revision: currentRevision } = project;
        if (currentRevision !== expectedRevision) fail('revision-conflict', { currentRevision });
        const decision = visibleDecision(savedDecision.decision);
        if (savedDecision.operation_id !== decisionOperationId ||
            !reconsiderableProposal(project, round, task.proposal_round, decision, proposal)) fail('proposal-reconsideration-unavailable');
        if (!liveRoom(roomEpoch)) fail('proposal-room-changed');
        requireProposalQueueCapacity(projectId, project.owner_id);
        const reopenedRound = round + 1;
        const { submittedAt } = proposal;
        // A human reopens the original attributed submission. The next decision uses the ordinary round path.
        writeProposal({ projectId, taskId, ownerId: project.owner_id, round: reopenedRound, operationId: `reconsider:${round}`,
          digest, submittedAt, payload: reopenedPayload(proposal, reopenedRound) });
        const reconsideration = { projectId, taskId, round, decisionOperationId, operationId, revision: currentRevision,
          reconsideredAt: new Date(now()).toISOString(), actor: { id: accountProjectMemberId(projectId, accountId), role: project.role, displayName },
          reopenedRound };
        insertReconsideration.run(projectId, taskId, round, accountId, operationId, digest, JSON.stringify(reconsideration));
        return { reconsideration, changed: true };
      });
    },

    submitAiTaskProposal(audience, token, input) {
      const proposal = parseProposal(input);
      return transaction('BEGIN IMMEDIATE', () => {
        const grant = claimedGrant(audience, token);
        return storeAiTaskProposal(grant, input.operationId, proposal, () => reviewWriter(grant.project_id, audience, token),
          { currentOwnerId: grant.project_owner_id });
      });
    },

    postMcpProjectReply({ accountId, projectId, role, wholeProject, allowFullReplyEvidence }, {
      taskId, threadId, expectedRevision, operationId, body, structuredReply: rawStructuredReply, ...input
    }, writer) {
      if (!db.isTransaction) throw new TypeError('An authenticated MCP reply write transaction is required.');
      if (wholeProject !== true || role === 'viewer') fail('access-denied');
      if (!positiveId(taskId) || !positiveId(threadId) || !positiveId(expectedRevision) ||
          typeof operationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(operationId)) fail('review-input');
      const structuredReply = rawStructuredReply === undefined ? undefined : normalizeStructuredReviewReply(rawStructuredReply);
      const replyConclusion = normalizeReviewReplyConclusion(input);
      if (structuredReply === null || replyConclusion === null || (body !== undefined && rawStructuredReply !== undefined) ||
          (body === undefined && rawStructuredReply === undefined && !replyConclusion)) fail('review-reply-input');
      const project = editingAccess(accountId, projectId);
      const liveRole = project.owner_id === accountId ? 'owner' : project.role;
      if (role !== liveRole) fail('access-denied');
      const task = byId.get(projectId, taskId);
      const visibility = visibleSavedFileVisibility(projectId);
      if (!task || task.canceled_at || !permittedMcpTask(projectId, taskId, visibility?.serializedSources ?? null)) fail('access-denied');
      const { threadIds } = readTask(task);
      if (!threadIds.includes(threadId)) fail('review-thread-not-authorized');

      const { submittingGrant, submittedBy, mcpClient } = mcpProjectAttribution(projectId, accountId, liveRole, writer);
      const operation = 'mcp-reply/' + createHash('sha256').update(JSON.stringify([submittingGrant.grantId, operationId])).digest('base64url');
      const visibleEvidence = structuredReply && reviewReplyEvidenceVisibility(projectId, threadIds, allowFullReplyEvidence, visibility);
      const { event, replayed, ...metadata } = commitTaskReply(project, projectId, taskId, operation, threadId,
        structuredReply?.summary ?? (body === undefined ? replyConclusion?.conclusion : body),
        () => ({ submittingGrant, hostConnectionNumber: hostConnectionNumber(projectId, submittingGrant.grantId) }),
        { expectedRevision, actor: { ...submittedBy, kind: 'ai', mcpClient }, structuredReply, replyConclusion,
          verifyEvidence: () => verifyReviewReplyEvidence(projectId, structuredReply, visibility, visibleEvidence) });
      const details = projectReviewReplyDetails(projectId, event, metadata, visibleEvidence);
      return { projectId, taskId, operationId, replayed,
        event: { ...reviewEventWithoutClientIdentity(event), actor: { ...metadata.writer, id: details.replyAuthorId ?? event.actor.id },
          ...details } };
    },

    // The outer write transaction verifies the credential and project scope before calling this method.
    submitMcpProjectProposal({ accountId, projectId, role, wholeProject }, { taskId, ...input }, writer) {
      if (!db.isTransaction) throw new TypeError('An authenticated MCP proposal write transaction is required.');
      if (wholeProject !== true) fail('access-denied');
      if (!positiveId(taskId)) fail('proposal-input');
      const project = editingAccess(accountId, projectId);
      const liveRole = project.owner_id === accountId ? 'owner' : project.role;
      if (role !== liveRole) fail('access-denied');
      const task = byId.get(projectId, taskId);
      if (!task || task.canceled_at || !permittedMcpTask(projectId, taskId)) fail('access-denied');
      const attribution = mcpProjectAttribution(projectId, accountId, liveRole, writer);
      const { submittingGrant, submittedBy } = attribution;
      const operationBinding = [submittingGrant.grantId, submittedBy.id];
      const grant = { ...task, project_id: projectId, task_id: taskId, revision: project.revision, head_snapshot_id: project.head_snapshot_id };
      return storeAiTaskProposal(grant, input.operationId, parseProposal(input), () => ({
        ...attribution, hostConnectionNumber: hostConnectionNumber(projectId, submittingGrant.grantId),
      }), { currentOwnerId: project.owner_id, operationBinding });
    },

    suggestMcpProjectReview(context, input, writer) {
      return storeMcpSuggestion(context, input, writer);
    },

    probeMcpReference(context, input, writer) {
      return storeMcpSuggestion(context, input, writer, { reference: true, probe: true });
    },

    suggestMcpReference(context, input, writer) {
      return storeMcpSuggestion(context, input, writer, { reference: true });
    },

    commitAiTask(principal, projectId, operationId, input, displayName) {
      const { accountId } = principal;
      const action = parseAction(input);
      const digest = createHash('sha256').update(JSON.stringify(action)).digest('hex');
      return transaction('BEGIN IMMEDIATE', () => {
        const project = editingAccess(accountId, projectId);
        const previous = replay.get({ $project: projectId, $actor: accountId, $operation: operationId });
        if (previous) {
          if (previous.digest !== digest) fail('operation-conflict');
          return { task: readTask(previous), created: false };
        }

        const isOwner = project.owner_id === accountId;
        if (action.type === 'cancel') {
          const current = byId.get(projectId, action.taskId);
          if (!current) fail('ai-task-missing');
          if (!canManage(project, accountId, current)) fail('ai-task-cancel-access');
          if (current.canceled_at || current.proposal_decided_at) fail('ai-task-state-conflict');
          const canceledAt = new Date(now()).toISOString();
          cancel.run(canceledAt, accountId, operationId, digest, projectId, action.taskId);
          revokeHost.run(projectId, action.taskId);
          removeDecisionDelegate.run(projectId, action.taskId);
          projectHosts.removeTask(projectId, action.taskId);
          return { task: readTask({ ...current, canceled_at: canceledAt }), created: false, changed: true };
        }

        const { revision, head_snapshot_id: headId } = project;
        const advanced = revision !== action.revision;
        const conflict = () => fail('revision-conflict', { currentRevision: revision });
        if (advanced && (action.sourceRange || action.decisionDelegateThreadId || !action.useLatestIfUnchanged || action.revision > revision)) conflict();
        if (source.get(projectId, headId)?.format !== sourceFormat) fail('review-source-unavailable');
        if (action.threadIds.some((id) => !thread.get(projectId, id))) fail('review-thread-missing');
        if (action.threadIds.some(id => !threadAllowsAi.get(projectId, id))) fail('review-ai-access-required');
        if (advanced) {
          const baseline = proposalBaseline.get(projectId, action.revision);
          if (baseline?.format !== sourceFormat) conflict();
          const anchors = action.threadIds.map((id) => {
            const event = JSON.parse(original.get(projectId, id).event);
            if (event.revision > action.revision || threadResolved(projectId, id)) conflict();
            return event.anchor;
          });
          const matches = (doc) => anchors.every((anchor) => resolveCloudReviewAnchor(doc, anchor));
          const head = snapshotWithBytes.get(projectId, headId);
          if (!head || !withSourceDocument(baseline.payload, matches) || !withSourceDocument(head.payload, matches)) conflict();
        }
        const id = (lastTask.get(projectId)?.task_id ?? 0) + 1;
        if (projectUsage.get(projectId).entries >= maxLatexProjectTasks) fail('ai-task-project-limit');
        const sourceRange = action.sourceRange && withSavedSource({ project_id: projectId, head_snapshot_id: headId, revision }, (doc) => {
          const { threadId } = action.sourceRange;
          const { source: text, path } = resolveTaskAnchor(doc, projectId, threadId, 'review-anchor-mismatch');
          if (!sourceRangeExcerpt(text, action.sourceRange)) fail('ai-task-input');
          return { ...action.sourceRange, path };
        });
        const { decisionDelegateThreadId } = action;
        const delegateId = decisionDelegateThreadId && thread.get(projectId, decisionDelegateThreadId).actor_id;
        if (delegateId && (delegateId === project.owner_id || !isProjectEditor.get(projectId, delegateId))) fail('proposal-decision-access');
        const task = {
          id, threadIds: action.threadIds, revision, ...(advanced && { requestedRevision: action.revision }),
          ...(sourceRange && { sourceRange }),
          ...(decisionDelegateThreadId && { decisionDelegateThreadId }),
          instructions: action.instructions, ...(action.mode && { mode: action.mode }),
          status: 'waiting', createdAt: new Date(now()).toISOString(),
          actor: { id: accountProjectMemberId(projectId, accountId), role: isOwner ? 'owner' : project.role, displayName },
        };
        insertWaitingTask(project, projectId, accountId, operationId, digest, task);
        if (delegateId) storeDecisionDelegate.run(projectId, id, accountId, delegateId);
        return { task, created: true, changed: true };
      });
    },
  };
}
