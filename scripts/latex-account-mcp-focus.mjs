import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { resolveCloudReviewAnchor } from '../src/latex/project.js';
import { projectPath } from '../src/latex/projectPaths.js';
import { sourceLineRange } from '../src/latex/sourceSyntax.js';
import { openProjectManuscriptFile, savedManuscriptFileEntries } from './latex-account-mcp-file-context.mjs';
import { verifyTextAnchor } from './latex-cloud-reviews.mjs';

const maxMarks = 5;
const maxQuoteUnits = 512;
const maxNoteUnits = 400;
const maxFocusBytes = 16_384;
const focusLifetimeMs = 15 * 60 * 1000;
const savedDigestPattern = /^[a-f0-9]{64}$/u;
const operationPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const sourceIdPattern = /^\d{1,16}:\d{1,16}$/u;
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;

export const latexMcpFocusSchema = `
  CREATE TABLE IF NOT EXISTS latex_mcp_focus (
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    generation INTEGER NOT NULL CHECK (generation > 0),
    operation_id TEXT NOT NULL,
    request_digest TEXT NOT NULL,
    snapshot_id TEXT REFERENCES latex_snapshots(id) ON DELETE SET NULL,
    revision INTEGER,
    saved_digest TEXT,
    expires_ms INTEGER,
    selection TEXT CHECK (length(CAST(selection AS BLOB)) <= ${maxFocusBytes}),
    PRIMARY KEY (project_id, account_id)
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_focus_expiry ON latex_mcp_focus(expires_ms) WHERE selection IS NOT NULL;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_focus_head_changed
  AFTER UPDATE OF revision, head_snapshot_id, owner_id ON latex_projects
  WHEN NEW.revision IS NOT OLD.revision OR NEW.head_snapshot_id IS NOT OLD.head_snapshot_id OR NEW.owner_id IS NOT OLD.owner_id
  BEGIN
    UPDATE latex_mcp_focus SET selection = NULL WHERE project_id = OLD.id AND selection IS NOT NULL;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_focus_editor_removed
  AFTER DELETE ON latex_project_members WHEN OLD.role = 'editor'
  BEGIN
    UPDATE latex_mcp_focus SET selection = NULL WHERE project_id = OLD.project_id AND account_id = OLD.account_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_focus_editor_demoted
  AFTER UPDATE OF role ON latex_project_members WHEN OLD.role = 'editor' AND NEW.role <> 'editor'
  BEGIN
    UPDATE latex_mcp_focus SET selection = NULL WHERE project_id = OLD.project_id AND account_id = OLD.account_id;
  END;
`;

function fail(code, details) {
  throw Object.assign(new Error(code), { code }, details);
}

function hasOnlyKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
}

function parseMark(mark) {
  if (!hasOnlyKeys(mark, ['path', 'from', 'to', 'quote', 'sourceId'])) fail('focus-input');
  const { path, from, to, quote, sourceId } = mark;
  if (!nonnegative(from) || !nonnegative(to) || to <= from || to - from > maxQuoteUnits ||
      typeof quote !== 'string' || quote.length !== to - from || !quote.isWellFormed() ||
      typeof sourceId !== 'string' || !sourceIdPattern.test(sourceId)) fail('focus-input');
  try { projectPath(path); } catch { fail('focus-input'); }
  return { path, from, to, quote, sourceId };
}

function parseAction(input) {
  const { type, expectedGeneration } = input ?? {};
  if (!nonnegative(expectedGeneration)) fail('focus-input');
  if (type === 'clear' && hasOnlyKeys(input, ['type', 'expectedGeneration'])) return { type, expectedGeneration };
  if (type !== 'share' || !hasOnlyKeys(input, ['type', 'expectedGeneration', 'revision', 'savedDigest', 'marks', 'note'])) fail('focus-input');
  const { revision, savedDigest, marks, note } = input;
  if (!nonnegative(revision) || revision < 1 || typeof savedDigest !== 'string' || !savedDigestPattern.test(savedDigest) ||
      !Array.isArray(marks) || marks.length < 1 || marks.length > maxMarks ||
      (note !== undefined && (typeof note !== 'string' || note.length > maxNoteUnits || !note.isWellFormed()))) fail('focus-input');
  return { type, expectedGeneration, revision, savedDigest, marks: [...marks].map(parseMark), note: note?.trim() || null };
}

const digest = value => createHash('sha256').update(value).digest('hex');

function verifyMarks(payload, marks) {
  const doc = new Y.Doc();
  try {
    try { Y.applyUpdate(doc, payload); }
    catch { fail('review-source-unavailable'); }
    if (doc.store.pendingStructs || doc.store.pendingDs) fail('review-source-unavailable');
    return marks.map(mark => {
      const file = openProjectManuscriptFile(doc, mark.path);
      const anchor = verifyTextAnchor(file, mark);
      const range = resolveCloudReviewAnchor(doc, anchor);
      if (!range) fail('review-anchor-mismatch');
      return { path: anchor.path, from: range.from, to: range.to, quote: anchor.quote,
        ...sourceLineRange(range.source, range.from, range.to) };
    });
  } finally { doc.destroy(); }
}

export function prepareLatexMcpFocus(db, { transaction, memberAccess, snapshotMeta, snapshotWithBytes, fileVisibility, sourceFormat, now }) {
  const read = db.prepare('SELECT * FROM latex_mcp_focus WHERE project_id = ? AND account_id = ?');
  const expire = db.prepare('UPDATE latex_mcp_focus SET selection = NULL WHERE expires_ms <= ? AND selection IS NOT NULL');
  const write = db.prepare(`INSERT INTO latex_mcp_focus
    (project_id, account_id, generation, operation_id, request_digest, snapshot_id, revision, saved_digest, expires_ms, selection)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, account_id) DO UPDATE SET generation = excluded.generation, operation_id = excluded.operation_id,
    request_digest = excluded.request_digest, snapshot_id = excluded.snapshot_id, revision = excluded.revision,
    saved_digest = excluded.saved_digest, expires_ms = excluded.expires_ms, selection = excluded.selection`);

  function editableProject(accountId, projectId) {
    const project = memberAccess(accountId, projectId);
    if (project.role !== 'editor' && project.role !== 'owner') fail('access-denied');
    return project;
  }

  function visible(project, row, time) {
    const result = { projectId: project.id, revision: project.revision, generation: row?.generation ?? 0 };
    if (!row?.selection || row.expires_ms <= time || row.revision !== project.revision || row.snapshot_id !== project.head_snapshot_id ||
        snapshotMeta.get(project.id, row.snapshot_id)?.digest !== row.saved_digest) {
      return { ...result, state: 'not-shared' };
    }
    const { marks, note } = JSON.parse(row.selection);
    return { ...result, state: 'shared', savedDigest: row.saved_digest, expiresAt: new Date(row.expires_ms).toISOString(), marks,
      ...(note && { note }) };
  }

  return {
    readMyFocus({ accountId }, projectId) {
      return transaction('BEGIN', () => visible(editableProject(accountId, projectId), read.get(projectId, accountId), now()));
    },

    commitMyFocus({ accountId }, projectId, operationId, input) {
      if (typeof operationId !== 'string' || !operationPattern.test(operationId)) fail('focus-input');
      const action = parseAction(input);
      const requestDigest = digest(JSON.stringify(action));
      return transaction('BEGIN IMMEDIATE', () => {
        const project = editableProject(accountId, projectId);
        const time = now();
        expire.run(time);
        const previous = read.get(projectId, accountId);
        const generation = previous?.generation ?? 0;
        if (previous?.operation_id === operationId) {
          if (previous.request_digest !== requestDigest) fail('operation-conflict');
          return { receipt: { operationId, generation }, focus: visible(project, previous, time), replayed: true };
        }
        if (action.expectedGeneration !== generation) fail('focus-version-conflict');
        if (action.type === 'clear') {
          write.run(projectId, accountId, generation + 1, operationId, requestDigest, null, null, null, null, null);
        } else {
          if (action.revision !== project.revision) fail('revision-conflict', { currentRevision: project.revision });
          const head = snapshotMeta.get(projectId, project.head_snapshot_id);
          if (head?.format !== sourceFormat || head.digest !== action.savedDigest || head.byte_length > maxRoomUpdateBytes) {
            fail('focus-saved-version');
          }
          const { payload } = snapshotWithBytes.get(projectId, head.id);
          if (digest(payload) !== head.digest) fail('review-source-unavailable');
          const marks = verifyMarks(payload, action.marks);
          const selection = JSON.stringify({ marks, note: action.note });
          if (Buffer.byteLength(selection) > maxFocusBytes) fail('focus-input');
          write.run(projectId, accountId, generation + 1, operationId, requestDigest, head.id, project.revision, head.digest,
            time + focusLifetimeMs, selection);
        }
        const current = read.get(projectId, accountId);
        return { receipt: { operationId, generation: current.generation }, focus: visible(project, current, time), replayed: false };
      });
    },

    readMcpFocus({ accountId, projectId, wholeProject }, { expectedRevision } = {}) {
      if (!db.isTransaction || wholeProject !== true) fail('access-denied');
      const project = editableProject(accountId, projectId);
      if (expectedRevision !== undefined && expectedRevision !== project.revision) {
        fail('revision-conflict', { currentRevision: project.revision });
      }
      const focus = visible(project, read.get(projectId, accountId), now());
      const visibility = fileVisibility(projectId);
      if (!visibility || focus.state !== 'shared') return focus;

      const saved = snapshotWithBytes.get(projectId, project.head_snapshot_id);
      const hidden = { projectId, revision: focus.revision, generation: focus.generation, state: 'not-shared' };
      if (saved?.format !== sourceFormat) return hidden;
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, saved.payload);
        if (doc.store.pendingStructs || doc.store.pendingDs) return hidden;
        const paths = new Set(savedManuscriptFileEntries(doc, visibility).map(({ path }) => path));
        return focus.marks.every(({ path }) => paths.has(path)) ? focus : hidden;
      } finally { doc.destroy(); }
    },
  };
}
