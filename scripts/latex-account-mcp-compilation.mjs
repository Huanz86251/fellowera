import { projectFiles } from '../src/latex/projectFiles.js';
import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { maxCompileReportDiagnosticBytes, savedCompileDiagnosticApplies, savedCompileDiagnosticDetailsApply,
  validSavedCompileReportDiagnostics } from '../src/latex/compileReportDiagnostics.js';
import { openProjectManuscriptFile } from './latex-account-mcp-file-context.mjs';

export const latexMcpSavedCompilationSchema = `
  CREATE TABLE IF NOT EXISTS latex_mcp_saved_compilations (
    project_id TEXT PRIMARY KEY REFERENCES latex_projects(id) ON DELETE CASCADE,
    snapshot_id TEXT NOT NULL REFERENCES latex_snapshots(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK (revision > 0),
    reported_at TEXT NOT NULL,
    diagnostics TEXT NOT NULL CHECK (length(CAST(diagnostics AS BLOB)) <= 4096)
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_saved_compilation_identities (
    project_id TEXT PRIMARY KEY REFERENCES latex_mcp_saved_compilations(project_id) ON DELETE CASCADE,
    report_id TEXT NOT NULL UNIQUE
  );
  INSERT INTO latex_mcp_saved_compilation_identities (project_id, report_id)
    SELECT project_id, lower(hex(randomblob(16))) FROM latex_mcp_saved_compilations AS report
    WHERE NOT EXISTS (SELECT 1 FROM latex_mcp_saved_compilation_identities WHERE project_id = report.project_id);
  CREATE TRIGGER IF NOT EXISTS latex_mcp_saved_compilation_identity_insert
  AFTER INSERT ON latex_mcp_saved_compilations
  BEGIN
    INSERT INTO latex_mcp_saved_compilation_identities (project_id, report_id)
      VALUES (NEW.project_id, lower(hex(randomblob(16))));
  END;
  -- Keep identities changing even if an older account runtime writes an existing report.
  CREATE TRIGGER IF NOT EXISTS latex_mcp_saved_compilation_identity_update
  AFTER UPDATE OF snapshot_id, revision, reported_at, diagnostics ON latex_mcp_saved_compilations
  BEGIN
    UPDATE latex_mcp_saved_compilation_identities
      SET report_id = lower(hex(randomblob(16))) WHERE project_id = NEW.project_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_saved_compilation_head_changed
  AFTER UPDATE OF revision, head_snapshot_id, owner_id ON latex_projects
  WHEN NEW.revision IS NOT OLD.revision OR NEW.head_snapshot_id IS NOT OLD.head_snapshot_id OR NEW.owner_id IS NOT OLD.owner_id
  BEGIN
    DELETE FROM latex_mcp_saved_compilations WHERE project_id = OLD.id;
  END;
  CREATE TABLE IF NOT EXISTS latex_mcp_saved_compilation_operations (
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    snapshot_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    request_digest TEXT NOT NULL,
    report_id TEXT NOT NULL,
    reported_at TEXT NOT NULL,
    PRIMARY KEY (project_id, actor_id, operation_id)
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_saved_compilation_operations_head_changed
  AFTER UPDATE OF revision, head_snapshot_id ON latex_projects
  WHEN NEW.revision IS NOT OLD.revision OR NEW.head_snapshot_id IS NOT OLD.head_snapshot_id
  BEGIN
    DELETE FROM latex_mcp_saved_compilation_operations WHERE project_id = OLD.id;
  END;
`;

const operationIdPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const maxCompilationOperationsPerHead = 1_024;

function fail(code, details) {
  throw Object.assign(new Error(code), { code }, details);
}

function parseSavedVersion(input, fields) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== fields) fail('saved-compilation-input');
  const { revision, savedDigest, roomEpoch } = input;
  if (!Number.isSafeInteger(revision) || revision < 1 || typeof savedDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(savedDigest) ||
      typeof roomEpoch !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(roomEpoch)) fail('saved-compilation-input');
  return { revision, savedDigest, roomEpoch };
}

function withDiagnosticDocument(payload, read, fallback) {
  const doc = new Y.Doc();
  try {
    try { Y.applyUpdate(doc, payload); }
    catch (error) {
      if (fallback !== undefined) return fallback;
      throw error;
    }
    return read(doc);
  } finally { doc.destroy(); }
}

function validateDiagnosticLocations(doc, diagnostics) {
  const source = projectFiles(doc);
  const sourceFiles = Object.fromEntries([...new Set(diagnostics.map(({ path }) => path))].flatMap(path => {
    if (path === undefined) return [];
    const file = source.get(path);
    return file instanceof Y.Text ? [[path, file.toString()]] : [];
  }));
  if (diagnostics.some(issue => !savedCompileDiagnosticApplies(issue, sourceFiles) || !savedCompileDiagnosticDetailsApply(issue, sourceFiles))) {
    fail('saved-compilation-input');
  }
}

function verifiedDiagnostics(doc, candidates, mcpFileVisibility) {
  if (doc.store.pendingStructs || doc.store.pendingDs) return [];
  const files = Object.fromEntries([...new Set(candidates.map(({ path }) => path))].flatMap(path => {
    const file = openProjectManuscriptFile(doc, path, mcpFileVisibility);
    return file ? [[path, file.toString()]] : [];
  }));
  const diagnostics = [];
  for (const issue of candidates) {
    if (!savedCompileDiagnosticApplies(issue, files) || !savedCompileDiagnosticDetailsApply(issue, files)) continue;
    const { path, line, commandLocation, possibleCause } = issue;
    // A reported compiler message may quote inaccessible files, even at a visible location.
    const projected = commandLocation
      ? { severity: 'error', message: 'Undefined LaTeX command.', path, line, commandLocation }
      : { severity: 'error', message: 'Possible unclosed inline math.', path, line, possibleCause };
    if (Buffer.byteLength(JSON.stringify([...diagnostics, projected])) > maxCompileReportDiagnosticBytes) break;
    diagnostics.push(projected);
  }
  return diagnostics;
}

function projectDiagnostics(diagnostics, mcpFileVisibility, readDocument) {
  if (mcpFileVisibility === undefined) return diagnostics;
  if (!(mcpFileVisibility?.sources instanceof Map) || !mcpFileVisibility.sources.size) return [];
  const candidates = diagnostics.filter(({ path, line, commandLocation, possibleCause }) =>
    path !== undefined && line !== undefined && (commandLocation || possibleCause));
  return candidates.length ? readDocument(doc => verifiedDiagnostics(doc, candidates, mcpFileVisibility)) : [];
}

export function prepareLatexMcpSavedCompilation(db, { transaction, mcpMemberAccess, snapshotWithBytes, fileVisibility, sourceFormat, now }) {
  const read = db.prepare(`SELECT reported_at, diagnostics FROM latex_mcp_saved_compilations
    WHERE project_id = ? AND snapshot_id = ? AND revision = ?`);
  const record = db.prepare(`INSERT INTO latex_mcp_saved_compilations (project_id, snapshot_id, revision, reported_at, diagnostics)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET snapshot_id = excluded.snapshot_id,
    revision = excluded.revision, reported_at = excluded.reported_at, diagnostics = excluded.diagnostics`);

  const identify = db.prepare(`SELECT identity.report_id, report.reported_at
    FROM latex_mcp_saved_compilations AS report JOIN latex_mcp_saved_compilation_identities AS identity USING (project_id)
    WHERE report.project_id = ? AND report.snapshot_id = ? AND report.revision = ?`);
  const withdraw = db.prepare('DELETE FROM latex_mcp_saved_compilations WHERE project_id = ?');
  const findOperation = db.prepare(`SELECT snapshot_id, revision, request_digest, report_id, reported_at
    FROM latex_mcp_saved_compilation_operations WHERE project_id = ? AND actor_id = ? AND operation_id = ?`);
  const recordOperation = db.prepare(`INSERT INTO latex_mcp_saved_compilation_operations
    (project_id, actor_id, operation_id, snapshot_id, revision, request_digest, report_id, reported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const countOperations = db.prepare('SELECT count(*) AS total FROM latex_mcp_saved_compilation_operations WHERE project_id = ?');

  function reportingMember(accountId, projectId) {
    const project = mcpMemberAccess(accountId, projectId);
    if (project.role === 'viewer') fail('compilation-report-access');
    return project;
  }

  function retainedHeadSnapshot(projectId, snapshotId, revision) {
    const snapshot = snapshotWithBytes.get(projectId, snapshotId);
    // A logical rewind can point the current head at an earlier retained save.
    if (!snapshot?.payload || snapshot.format !== sourceFormat || !Number.isSafeInteger(snapshot.revision) ||
        snapshot.revision < 1 || snapshot.revision > revision) return null;
    return snapshot;
  }

  function currentSavedHead(projectId, project, { revision, savedDigest, roomEpoch }, liveRoom) {
    if (project.revision !== revision || !liveRoom(roomEpoch)) fail('saved-compilation-version');
    const head = retainedHeadSnapshot(projectId, project.head_snapshot_id, revision);
    if (head?.digest !== savedDigest) fail('saved-compilation-version');
    return head;
  }

  function visible(projectId, revision, row) {
    if (!row) return { projectId, revision, outcome: 'unreported' };
    return { projectId, revision, outcome: 'failed', reportedAt: row.reported_at, diagnostics: JSON.parse(row.diagnostics) };
  }

  function restricted(projectId, revision, snapshotId, row, mcpFileVisibility) {
    const withheld = { projectId, revision, outcome: 'withheld' };
    if (!row) return withheld;
    let stored;
    try { stored = JSON.parse(row.diagnostics); } catch { return withheld; }
    if (!validSavedCompileReportDiagnostics(stored)) return withheld;
    const diagnostics = projectDiagnostics(stored, mcpFileVisibility, readDocument => {
      const head = retainedHeadSnapshot(projectId, snapshotId, revision);
      if (!head) return [];
      return withDiagnosticDocument(head.payload, readDocument, []);
    });
    return diagnostics.length ? { projectId, revision, outcome: 'failed', reportedAt: row.reported_at, diagnostics } : withheld;
  }

  return {
    shareSavedMcpCompilation({ accountId }, projectId, operationId, input, liveRoom, { includeAiReadback = false } = {}) {
      const version = parseSavedVersion(input, 4);
      const { revision } = version;
      const { diagnostics } = input;
      if (typeof operationId !== 'string' || !operationIdPattern.test(operationId) || !validSavedCompileReportDiagnostics(diagnostics) ||
          !diagnostics.some(({ severity }) => severity === 'error')) fail('saved-compilation-input');
      const requestDigest = createHash('sha256').update(JSON.stringify({ ...version, diagnostics })).digest('hex');
      return transaction('BEGIN IMMEDIATE', () => {
        const project = reportingMember(accountId, projectId);
        const head = currentSavedHead(projectId, project, version, liveRoom);
        const value = JSON.stringify(diagnostics);
        const previous = read.get(projectId, head.id, revision);
        const operation = findOperation.get(projectId, accountId, operationId);
        function receipt(row, readDocument) {
          const compilation = visible(projectId, revision, row);
          if (!includeAiReadback) return compilation;
          const projected = projectDiagnostics(compilation.diagnostics, fileVisibility(projectId), readDocument);
          return { compilation, aiReadback: { diagnosticCount: projected.length } };
        }
        const existingReceipt = () => receipt(previous, readDocument => withDiagnosticDocument(head.payload, readDocument, []));
        if (operation) {
          if (operation.request_digest !== requestDigest) fail('operation-conflict');
          if (operation.report_id !== identify.get(projectId, head.id, revision)?.report_id) fail('saved-compilation-report-superseded');
          return existingReceipt();
        }
        // Keep every acknowledged operation until the saved head changes.
        if (countOperations.get(projectId).total >= maxCompilationOperationsPerHead) fail('saved-compilation-operation-limit');
        function confirm() {
          const { report_id, reported_at } = identify.get(projectId, head.id, revision);
          recordOperation.run(projectId, accountId, operationId, head.id, revision, requestDigest, report_id, reported_at);
        }
        if (previous?.diagnostics === value) {
          confirm();
          return existingReceipt();
        }
        return withDiagnosticDocument(head.payload, doc => {
          validateDiagnosticLocations(doc, diagnostics);
          const reportedAt = new Date(now()).toISOString();
          record.run(projectId, head.id, revision, reportedAt, value);
          confirm();
          return receipt({ reported_at: reportedAt, diagnostics: value }, readDocument => readDocument(doc));
        });
      });
    },

    readSavedMcpCompilationOperation({ accountId }, projectId, operationId) {
      if (typeof operationId !== 'string' || !operationIdPattern.test(operationId)) fail('saved-compilation-input');
      return transaction('BEGIN', () => {
        const project = reportingMember(accountId, projectId);
        const operation = findOperation.get(projectId, accountId, operationId);
        if (!operation || operation.snapshot_id !== project.head_snapshot_id || operation.revision !== project.revision) {
          return { status: 'unknown' };
        }
        const current = identify.get(projectId, operation.snapshot_id, operation.revision);
        return { status: current?.report_id === operation.report_id ? 'current' : 'superseded', reportId: operation.report_id,
          revision: operation.revision, reportedAt: operation.reported_at };
      });
    },

    readOwnerSavedMcpCompilation({ accountId }, projectId) {
      return transaction('BEGIN', () => {
        const project = mcpMemberAccess(accountId, projectId);
        if (project.role !== 'owner') fail('compilation-report-access');
        const { revision, head_snapshot_id: snapshotId } = project;
        const row = identify.get(projectId, snapshotId, revision);
        return row ? { projectId, revision, outcome: 'failed', reportId: row.report_id, reportedAt: row.reported_at }
          : { projectId, revision, outcome: 'unreported' };
      });
    },

    withdrawSavedMcpCompilation({ accountId }, projectId, input, liveRoom) {
      const version = parseSavedVersion(input, 5);
      const { revision } = version;
      const { type, reportId } = input;
      if (type !== 'withdraw' || typeof reportId !== 'string' || !/^[a-f0-9]{32}$/u.test(reportId)) fail('saved-compilation-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const project = mcpMemberAccess(accountId, projectId);
        if (project.role !== 'owner') fail('compilation-report-access');
        const head = currentSavedHead(projectId, project, version, liveRoom);
        const row = identify.get(projectId, head.id, revision);
        if (row && row.report_id !== reportId) fail('saved-compilation-report-changed');
        if (row) withdraw.run(projectId);
        return { projectId, revision, outcome: 'unreported' };
      });
    },

    // The modern connection has already verified its whole-project saved-source permission in this transaction.
    readMcpSavedCompilation({ accountId, projectId, wholeProject }, { expectedRevision }) {
      if (!db.isTransaction || wholeProject !== true) fail('access-denied');
      const project = mcpMemberAccess(accountId, projectId);
      const { revision, head_snapshot_id: snapshotId } = project;
      if (expectedRevision !== undefined && revision !== expectedRevision) fail('revision-conflict', { currentRevision: revision });
      const mcpFileVisibility = fileVisibility(projectId);
      const row = read.get(projectId, snapshotId, revision);
      return mcpFileVisibility === undefined
        ? visible(projectId, revision, row)
        : restricted(projectId, revision, snapshotId, row, mcpFileVisibility);
    },
  };
}
