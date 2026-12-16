import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { automaticCompilationLimit, maxAutomaticCompileSummaryBytes, validAutomaticCompileSummary } from '../src/latex/automaticCompileSummary.js';
import { savedCompileDiagnosticApplies } from '../src/latex/diagnosticSourceDetails.js';
import { openProjectManuscriptFile } from './latex-account-mcp-file-context.mjs';

export const automaticCompilationSchema = `
  CREATE TABLE IF NOT EXISTS latex_mcp_compile_summary_policies (
    project_id TEXT PRIMARY KEY REFERENCES latex_projects(id) ON DELETE CASCADE,
    generation INTEGER NOT NULL CHECK (generation > 0),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_compile_summaries (
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK (revision > 0),
    history_id TEXT NOT NULL,
    snapshot_id TEXT NOT NULL REFERENCES latex_snapshots(id) ON DELETE CASCADE,
    operation_id TEXT NOT NULL,
    summary TEXT NOT NULL CHECK (json_valid(summary) AND length(CAST(summary AS BLOB)) <= ${maxAutomaticCompileSummaryBytes}),
    PRIMARY KEY (project_id, revision)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS latex_mcp_compile_summary_reads (
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    history_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    id TEXT NOT NULL UNIQUE,
    read_at TEXT NOT NULL,
    PRIMARY KEY (project_id, history_id, revision)
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_compile_summary_head_changed
  AFTER UPDATE OF revision, owner_id ON latex_projects
  BEGIN
    DELETE FROM latex_mcp_compile_summaries WHERE project_id = OLD.id
      AND (revision <= NEW.revision - ${automaticCompilationLimit} OR NEW.owner_id IS NOT OLD.owner_id);
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_compile_summary_snapshot_released
  AFTER UPDATE OF payload ON latex_snapshots WHEN NEW.payload IS NULL AND OLD.payload IS NOT NULL
  BEGIN
    DELETE FROM latex_mcp_compile_summaries WHERE snapshot_id = OLD.id;
  END;
`;

const identifier = /^[A-Za-z0-9_-]{1,128}$/u;
const savedDigest = /^[a-f0-9]{64}$/u;
const positive = value => Number.isSafeInteger(value) && value > 0;

function fail(code, details) {
  throw Object.assign(new Error(code), { code, ...details });
}

function checkLocations(payload, diagnostics) {
  if (!diagnostics.length) return;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, payload);
    if (doc.store.pendingStructs || doc.store.pendingDs) fail('saved-compilation-version');
    const paths = new Set(diagnostics.map(({ path }) => path));
    const files = Object.fromEntries([...paths].flatMap(path => {
      const file = openProjectManuscriptFile(doc, path);
      return file ? [[path, file.toString()]] : [];
    }));
    if (diagnostics.some(issue => !savedCompileDiagnosticApplies(issue, files))) fail('saved-compilation-input');
  } finally { doc.destroy(); }
}

export function prepareAutomaticCompilation(db, { transaction, mcpMemberAccess, projectHistory, snapshotMeta, snapshotWithBytes,
  sourceFormat, fileVisibility, now }) {
  const policy = db.prepare('SELECT enabled, generation FROM latex_mcp_compile_summary_policies WHERE project_id = ?');
  const writePolicy = db.prepare(`INSERT INTO latex_mcp_compile_summary_policies (project_id, enabled, generation) VALUES (?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET enabled = excluded.enabled, generation = excluded.generation`);
  const discard = db.prepare('DELETE FROM latex_mcp_compile_summaries WHERE project_id = ?');
  const read = db.prepare(`SELECT snapshot_id, operation_id, summary FROM latex_mcp_compile_summaries
    WHERE project_id = ? AND revision = ? AND history_id = ?`);
  const write = db.prepare(`INSERT INTO latex_mcp_compile_summaries (project_id, revision, history_id, snapshot_id, operation_id, summary)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, revision) DO UPDATE SET
    history_id = excluded.history_id, snapshot_id = excluded.snapshot_id, operation_id = excluded.operation_id, summary = excluded.summary`);
  const seen = db.prepare(`SELECT 1 AS seen FROM latex_mcp_compile_summary_reads WHERE project_id = ? AND history_id = ? AND revision = ?`);
  const observe = db.prepare(`INSERT INTO latex_mcp_compile_summary_reads (project_id, history_id, revision, id, read_at)
    VALUES (?, ?, ?, ?, ?)`);
  const pruneReads = db.prepare(`DELETE FROM latex_mcp_compile_summary_reads WHERE project_id = ? AND (history_id, revision) IN (
    SELECT history_id, revision FROM latex_mcp_compile_summary_reads WHERE project_id = ?
    ORDER BY read_at DESC, revision DESC, history_id DESC LIMIT -1 OFFSET ${automaticCompilationLimit})`);
  const activity = db.prepare(`SELECT id, revision, read_at FROM latex_mcp_compile_summary_reads WHERE project_id = ?
    ORDER BY read_at DESC, revision DESC LIMIT ${automaticCompilationLimit}`);

  function member(principal, projectId, roles) {
    if (!principal?.accountId || principal.projectId !== undefined) fail('access-denied');
    const project = mcpMemberAccess(principal.accountId, projectId);
    if (roles && !roles.includes(project.role)) fail('compilation-report-access');
    return project;
  }

  function settings(projectId) {
    const row = policy.get(projectId);
    return { enabled: row?.enabled !== 0, generation: row?.generation ?? 0, available: fileVisibility(projectId) === undefined };
  }

  function readSummary(context, { expectedRevision, revision: selected }, observeRead) {
    if (!db.isTransaction || context.wholeProject !== true) fail('access-denied');
    const { projectId, accountId } = context;
    const project = mcpMemberAccess(accountId, projectId);
    if (expectedRevision !== undefined && project.revision !== expectedRevision) {
      fail('revision-conflict', { currentRevision: project.revision });
    }
    const revision = selected ?? project.revision;
    const stale = revision < project.revision;
    const identity = { projectId, revision, ...(stale && { stale: true }) };
    const { enabled, available } = settings(projectId);
    if (!enabled || !available) return { ...identity, outcome: 'withheld' };
    const historyId = projectHistory.get(projectId)?.history_id;
    const row = historyId && revision <= project.revision ? read.get(projectId, revision, historyId) : null;
    if (!row || !stale && row.snapshot_id !== project.head_snapshot_id) return { ...identity, outcome: 'unreported' };
    const summary = JSON.parse(row.summary);
    if (!validAutomaticCompileSummary(summary)) return { ...identity, outcome: 'withheld' };
    if (!seen.get(projectId, historyId, revision)) {
      if (!observeRead) return null;
      observe.run(projectId, historyId, revision, randomUUID(), new Date(now()).toISOString());
      pruneReads.run(projectId, projectId);
    }
    return { ...identity, ...summary, reportedBy: 'browser' };
  }

  return {
    readAutomaticCompilationSettings(principal, projectId) {
      return transaction('BEGIN', () => {
        member(principal, projectId, ['owner', 'editor']);
        return settings(projectId);
      });
    },
    setAutomaticCompilationSettings(principal, projectId, input, liveRoom) {
      const { enabled, generation, roomEpoch } = input;
      if (Object.keys(input).length !== 4 || typeof enabled !== 'boolean' || !Number.isSafeInteger(generation) ||
          generation < 0 || generation >= Number.MAX_SAFE_INTEGER || typeof roomEpoch !== 'string' || !identifier.test(roomEpoch)) {
        fail('saved-compilation-input');
      }
      return transaction('BEGIN IMMEDIATE', () => {
        member(principal, projectId, ['owner']);
        if (!liveRoom(roomEpoch)) fail('saved-compilation-version');
        const current = settings(projectId);
        if (current.generation !== generation) fail('saved-compilation-version');
        if (enabled === current.enabled) return current;
        writePolicy.run(projectId, Number(enabled), generation + 1);
        if (!enabled) discard.run(projectId);
        return { ...current, enabled, generation: generation + 1 };
      });
    },
    shareAutomaticCompilation(principal, projectId, operationId, input, liveRoom) {
      const { revision, savedDigest: digest, roomEpoch, generation, summary } = input;
      if (Object.keys(input).length !== 6 || !positive(revision) || typeof digest !== 'string' || !savedDigest.test(digest) ||
          typeof roomEpoch !== 'string' || !identifier.test(roomEpoch) || !Number.isSafeInteger(generation) || generation < 0 ||
          typeof operationId !== 'string' || !identifier.test(operationId) || !validAutomaticCompileSummary(summary)) fail('saved-compilation-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const project = member(principal, projectId, ['owner', 'editor']);
        const current = settings(projectId);
        if (!current.enabled || !current.available) fail('compilation-report-access');
        if (current.generation !== generation || revision !== project.revision || !liveRoom(roomEpoch)) fail('saved-compilation-version');
        const head = snapshotMeta.get(projectId, project.head_snapshot_id);
        const historyId = projectHistory.get(projectId)?.history_id;
        if (!historyId || head?.format !== sourceFormat || !positive(head.revision) || head.revision > revision ||
            head.digest !== digest) fail('saved-compilation-version');
        const value = JSON.stringify(summary);
        const previous = read.get(projectId, revision, historyId);
        if (previous?.operation_id === operationId && previous.summary !== value) fail('operation-conflict');
        if (previous?.summary !== value || previous.snapshot_id !== head.id) {
          if (summary.diagnostics.length) {
            const body = snapshotWithBytes.get(projectId, project.head_snapshot_id);
            if (!body?.payload) fail('saved-compilation-version');
            checkLocations(body.payload, summary.diagnostics);
          }
          write.run(projectId, revision, historyId, project.head_snapshot_id, operationId, value);
        }
        return { projectId, revision, recorded: true };
      });
    },
    readMcpAutomaticCompilation: readSummary,
    readAutomaticCompilationActivity(principal, projectId) {
      return transaction('BEGIN', () => {
        member(principal, projectId);
        return { projectId, activity: activity.all(projectId).map(({ id, revision, read_at }) => ({ id, revision, readAt: read_at })) };
      });
    },
  };
}
