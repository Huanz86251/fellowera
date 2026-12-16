import { randomUUID, timingSafeEqual } from 'node:crypto';
import { proposalDisplayName, validAiTaskSourcePath } from '../src/latex/accountAiTasks.js';
import { legacyMcpReadActivityLines, savedManuscriptReadLimits } from '../src/latex/savedManuscriptReadLimits.js';
import { mcpProjectAttribution } from './latex-account-ai-tasks.mjs';
import { isAccountDatabaseContention, withoutAccountDatabaseWait } from './latex-account-db-contention.mjs';
import { latexMcpOAuthApprovalReference, latexMcpReadActivityConnectionId } from './latex-account-mcp-authorization.mjs';
import { maxMcpWriteActivityLocations } from './latex-account-mcp-project-file-edits.mjs';
import { accountToken, prepareAccountSessionRead } from './latex-account-session-credentials.mjs';

const projectActivityLimit = 20;
const serviceActivityLimit = 4_096;
const activityLaneOrder = { read: 0, write: 1, adopt: 2 };
const approvalReferencePattern = /^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/u;

export const latexMcpReadActivitySchema = `
  CREATE TABLE IF NOT EXISTS latex_mcp_read_activity (
    sequence INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    connection_id TEXT NOT NULL CHECK (length(connection_id) = 43),
    connection_reference TEXT NOT NULL CHECK (length(connection_reference) = 19),
    actor TEXT NOT NULL CHECK (length(CAST(actor AS BLOB)) <= 2048),
    occurred_ms INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('read', 'blocked')),
    revision INTEGER CHECK (revision > 0),
    path TEXT CHECK (length(CAST(path AS BLOB)) BETWEEN 1 AND 960),
    source_identity TEXT CHECK (length(source_identity) BETWEEN 3 AND 33),
    from_line INTEGER CHECK (from_line > 0),
    to_line INTEGER CHECK (to_line >= from_line),
    CHECK ((status = 'read') = (revision IS NOT NULL)),
    CHECK ((revision IS NULL) = (path IS NULL)),
    CHECK ((path IS NULL) = (source_identity IS NULL)),
    CHECK ((from_line IS NULL) = (to_line IS NULL)),
    CHECK (revision IS NOT NULL OR from_line IS NULL)
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_read_activity_project ON latex_mcp_read_activity(project_id, sequence);
  CREATE TABLE IF NOT EXISTS latex_mcp_write_activity (
    sequence INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    snapshot_id TEXT NOT NULL UNIQUE,
    connection_id TEXT NOT NULL CHECK (length(connection_id) = 43),
    connection_reference TEXT NOT NULL CHECK (length(connection_reference) = 19),
    actor TEXT NOT NULL CHECK (length(CAST(actor AS BLOB)) <= 2048),
    occurred_ms INTEGER NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    locations TEXT NOT NULL CHECK (json_valid(locations) AND json_type(locations) = 'array'
      AND json_array_length(locations) <= ${maxMcpWriteActivityLocations} AND length(CAST(locations AS BLOB)) <= 12288)
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_write_activity_project ON latex_mcp_write_activity(project_id, sequence);
  CREATE TABLE IF NOT EXISTS latex_mcp_adoption_activity (
    sequence INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    snapshot_id TEXT NOT NULL UNIQUE,
    connection_id TEXT NOT NULL CHECK (length(connection_id) = 43),
    connection_reference TEXT NOT NULL CHECK (length(connection_reference) = 19),
    actor TEXT NOT NULL CHECK (length(CAST(actor AS BLOB)) <= 2048),
    confirmed_by TEXT NOT NULL CHECK (length(CAST(confirmed_by AS BLOB)) <= 2048),
    occurred_ms INTEGER NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    locations TEXT NOT NULL CHECK (json_valid(locations) AND json_type(locations) = 'array'
      AND json_array_length(locations) <= ${maxMcpWriteActivityLocations} AND length(CAST(locations AS BLOB)) <= 12288)
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_adoption_activity_project ON latex_mcp_adoption_activity(project_id, sequence);
`;

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

export function mcpActivityAttribution(projectId, accountId, role, writer) {
  if (writer?.kind !== 'oauth') throw new TypeError('Activity requires a standard OAuth connection.');
  const { submittingGrant, submittedBy, mcpClient } = mcpProjectAttribution(projectId, accountId, role, writer);
  const connectionId = latexMcpReadActivityConnectionId(projectId, submittingGrant.grantId);
  const actor = { ...submittedBy, kind: 'ai', displayName: proposalDisplayName(submittedBy.displayName) || null,
    mcpClient: { kind: mcpClient.kind, name: proposalDisplayName(mcpClient.name) || 'FellowEra client' } };
  return { connectionId, actor, connectionReference: latexMcpOAuthApprovalReference(writer.grantId) };
}

function activityEditor(member) {
  const { id, role, displayName } = member ?? {};
  if (!accountToken(id) || (role !== 'owner' && role !== 'editor')) {
    throw new TypeError('Proposal adoption activity requires a named editor or owner.');
  }
  return { id, role, displayName: proposalDisplayName(displayName) || null };
}

function adoptionLocations(locations) {
  if (!Array.isArray(locations) || locations.length > maxMcpWriteActivityLocations) {
    throw new TypeError('Proposal adoption activity requires a bounded list of saved locations.');
  }
  return locations.map(({ path, identity, fromLine, toLine }) => {
    if (!validAiTaskSourcePath(path) || typeof identity !== 'string' || !/^\d{1,16}:\d{1,16}$/u.test(identity) ||
        !Number.isSafeInteger(fromLine) || fromLine < 1 || !Number.isSafeInteger(toLine) || toLine < fromLine) {
      throw new TypeError('Proposal adoption activity requires verified saved location metadata.');
    }
    return { path, identity, fromLine, toLine };
  });
}

function activityFields(row) {
  return { id: row.id, connectionId: row.connection_id, connectionReference: row.connection_reference,
    actor: JSON.parse(row.actor), occurredAt: new Date(row.occurred_ms).toISOString() };
}

function projectReadActivity(row, maxReadLines) {
  return { ...activityFields(row), status: row.status,
    ...(row.status === 'read' && { revision: row.revision, path: row.path }),
    ...(row.from_line !== null && row.to_line - row.from_line < maxReadLines && { fromLine: row.from_line, toLine: row.to_line }) };
}

function projectWriteActivity(row, visibility) {
  const locations = JSON.parse(row.locations)
    .filter(({ path, identity }) => !visibility || visibility.sources.get(path) === identity)
    .map(({ path, fromLine, toLine }) => ({ path, fromLine, toLine }));
  return { kind: row.kind, ...activityFields(row), revision: row.revision, locations,
    ...(row.kind === 'adopt' && { confirmedBy: JSON.parse(row.confirmed_by) }) };
}

function prepareActivityPruning(db, table) {
  const project = db.prepare(`DELETE FROM ${table} WHERE project_id = ? AND sequence <= (
    SELECT sequence FROM ${table} WHERE project_id = ? ORDER BY sequence DESC LIMIT 1 OFFSET ?
  )`);
  const service = db.prepare(`DELETE FROM ${table} WHERE sequence <= (
    SELECT sequence FROM ${table} ORDER BY sequence DESC LIMIT 1 OFFSET ?
  )`);
  return projectId => {
    project.run(projectId, projectId, projectActivityLimit);
    service.run(serviceActivityLimit);
  };
}

export function prepareLatexMcpReadActivity(db, {
  transaction, mcpMemberAccess, currentFileVisibility, workspaceFileVisibility, readManuscriptFile, now,
}) {
  const sessions = prepareAccountSessionRead(db);
  // Every lane allocates an order while holding the same writer lock, even for equal timestamps.
  const nextSequence = `max(coalesce((SELECT max(sequence) FROM latex_mcp_read_activity), 0),
    coalesce((SELECT max(sequence) FROM latex_mcp_write_activity), 0),
    coalesce((SELECT max(sequence) FROM latex_mcp_adoption_activity), 0)) + 1`;
  const append = db.prepare(`INSERT INTO latex_mcp_read_activity (
    sequence, id, project_id, connection_id, connection_reference, actor, occurred_ms, status, revision, path, source_identity, from_line, to_line
  ) VALUES (${nextSequence}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const appendWrite = db.prepare(`INSERT INTO latex_mcp_write_activity (
    sequence, id, project_id, snapshot_id, connection_id, connection_reference, actor, occurred_ms, revision, locations
  ) VALUES (${nextSequence}, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const appendAdoption = db.prepare(`INSERT INTO latex_mcp_adoption_activity (
    sequence, id, project_id, snapshot_id, connection_id, connection_reference, actor, confirmed_by, occurred_ms, revision, locations
  ) VALUES (${nextSequence}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const pruneReads = prepareActivityPruning(db, 'latex_mcp_read_activity');
  const pruneWrites = prepareActivityPruning(db, 'latex_mcp_write_activity');
  const pruneAdoptions = prepareActivityPruning(db, 'latex_mcp_adoption_activity');
  const list = db.prepare(`SELECT 'read' AS kind, sequence, id, connection_id, connection_reference, actor, occurred_ms, status,
      revision, path, source_identity, from_line, to_line
    FROM latex_mcp_read_activity WHERE project_id = ? ORDER BY sequence DESC LIMIT ?`);
  const listWrites = db.prepare(`SELECT 'write' AS kind, sequence, id, connection_id, connection_reference, actor, occurred_ms, revision, locations
    FROM latex_mcp_write_activity WHERE project_id = ? ORDER BY sequence DESC LIMIT ?`);
  const listAdoptions = db.prepare(`SELECT 'adopt' AS kind, sequence, id, connection_id, connection_reference, actor, confirmed_by,
    occurred_ms, revision, locations FROM latex_mcp_adoption_activity WHERE project_id = ? ORDER BY sequence DESC LIMIT ?`);

  return {
    withAvailableWriter(run) {
      // A contended activity record must not stall the account event loop or return unaudited source.
      try { return withoutAccountDatabaseWait(db, run); }
      catch (error) {
        if (isAccountDatabaseContention(error)) fail('mcp-read-activity-busy');
        throw error;
      }
    },

    recordManuscriptRead(context, selection, writer) {
      if (!db.isTransaction || !context.wholeProject || writer.kind !== 'oauth') {
        throw new TypeError('Read activity requires the current standard OAuth project transaction.');
      }
      let observation;
      let result;
      let refusal;
      try {
        result = readManuscriptFile(context, selection, false, data => { observation = data; });
      } catch (error) {
        if (observation?.status !== 'blocked' || error.code !== 'manuscript-file-unavailable') throw error;
        // The caller surfaces the original tool error only after this refusal is committed.
        refusal = error;
      }
      if (!observation) throw new TypeError('Read activity requires a resolved saved source observation.');
      const { projectId, accountId, role } = context;
      const { connectionId, connectionReference, actor } = mcpActivityAttribution(projectId, accountId, role, writer);
      const { status, revision = null, path = null, identity = null, fromLine = null, toLine = null } = observation;
      append.run(randomUUID(), projectId, connectionId, connectionReference, JSON.stringify(actor), now(),
        status, revision, path, identity, fromLine, toLine);
      pruneReads(projectId);
      return { result, refusal };
    },

    recordManuscriptWrite({ projectId, accountId, role }, writer, { snapshotId, snapshotRevision, committedAt }, locations) {
      if (!db.isTransaction || writer.kind !== 'oauth') {
        throw new TypeError('Write activity requires the current standard OAuth project transaction.');
      }
      const { connectionId, connectionReference, actor } = mcpActivityAttribution(projectId, accountId, role, writer);
      appendWrite.run(randomUUID(), projectId, snapshotId, connectionId, connectionReference, JSON.stringify(actor),
        Date.parse(committedAt), snapshotRevision, JSON.stringify(locations));
      pruneWrites(projectId);
    },

    recordProposalAdoption(projectId, approval, decision, savedLocations) {
      if (!db.isTransaction) throw new TypeError('Proposal adoption activity requires the current decision transaction.');
      const { connectionId, connectionReference, actor: proposer } = approval ?? {};
      if (!accountToken(connectionId) || typeof connectionReference !== 'string' || !approvalReferencePattern.test(connectionReference) ||
          proposer?.kind !== 'ai' || proposer.mcpClient?.kind !== 'oauth') {
        throw new TypeError('Proposal adoption activity requires a recorded standard OAuth approval.');
      }
      const { actor: reviewer, snapshotId, revision, decidedAt } = decision ?? {};
      const occurredMs = Date.parse(decidedAt);
      if (typeof snapshotId !== 'string' || !snapshotId || !Number.isSafeInteger(revision) || revision < 1 || !Number.isFinite(occurredMs)) {
        throw new TypeError('Proposal adoption activity requires a committed decision.');
      }
      const actor = { ...activityEditor(proposer), kind: 'ai',
        mcpClient: { kind: 'oauth', name: proposalDisplayName(proposer.mcpClient.name) || 'FellowEra client' } };
      const confirmedBy = activityEditor(reviewer);
      appendAdoption.run(randomUUID(), projectId, snapshotId, connectionId, connectionReference, JSON.stringify(actor),
        JSON.stringify(confirmedBy), occurredMs, revision, JSON.stringify(adoptionLocations(savedLocations)));
      pruneAdoptions(projectId);
    },

    readActivity({ token, confirmation }, { projectId, version = 1, extendedReadRange = false }) {
      return transaction('BEGIN', () => {
        const principal = sessions.current(token, now());
        if (!principal) fail('sign-in-required');
        if (!accountToken(confirmation) ||
            !timingSafeEqual(Buffer.from(confirmation), Buffer.from(principal.checkpointOwner))) {
          fail('review-session-changed');
        }
        mcpMemberAccess(principal.accountId, projectId);
        const visibility = currentFileVisibility(projectId);
        const reads = list.all(projectId, projectActivityLimit)
          .filter(row => row.status === 'blocked' || !visibility || visibility.sources.get(row.path) === row.source_identity);
        const maxReadLines = extendedReadRange ? savedManuscriptReadLimits.lines : legacyMcpReadActivityLines;
        if (version === 1) return { version: 1, projectId, activity: reads.map(row => projectReadActivity(row, maxReadLines)) };
        const writes = listWrites.all(projectId, projectActivityLimit);
        const adoptions = version === 3 ? listAdoptions.all(projectId, projectActivityLimit) : [];
        const rows = reads.concat(writes, adoptions)
          // Older binaries can reuse a sequence from a lane that they cannot see.
          .sort((left, right) => right.sequence - left.sequence || activityLaneOrder[right.kind] - activityLaneOrder[left.kind])
          .slice(0, projectActivityLimit);
        const writeVisibility = visibility && rows.some(row => row.kind !== 'read' && row.locations !== '[]')
          ? workspaceFileVisibility(projectId) : undefined;
        return { version: version === 3 ? 3 : 2, projectId, activity: rows.map(row => row.kind === 'read'
          ? { kind: 'read', ...projectReadActivity(row, maxReadLines) } : projectWriteActivity(row, writeVisibility)) };
      });
    },
  };
}
