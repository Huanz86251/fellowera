import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { z } from 'zod/v4';
import { applySourceEdit, applySourcePatches, createProjectFolder, engines, fileType, projectMaps, snapshot, texFile, textByteLimit,
  textFile, validateFiles } from '../src/latex/project.js';
import { applyProjectTreePlan, planProjectTreeOperation } from '../src/latex/projectTreeOperations.js';
import { sourceLineRange, splitsSurrogatePair } from '../src/latex/sourceSyntax.js';
import { sourceAnchor } from './latex-proposal-application.mjs';
import { mcpProjectAttribution } from './latex-account-ai-tasks.mjs';
import { manuscriptPage, projectWorkspaceTextIdentity } from './latex-account-mcp-file-context.mjs';
import { maxMcpWorkspaceInputBytes, mcpProjectBase64Input, mcpProjectPathInput, readMcpProjectFile,
  readMcpProjectFilePath } from './latex-account-mcp-project-files.mjs';

const maxEditOperations = 16;
const maxQuoteBytes = 16 * 1024;
const maxListedFiles = 32;
export const maxMcpWriteActivityLocations = 8;
const operationKey = /^[A-Za-z0-9_-]{1,128}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const expectedDigest = z.string().regex(digestPattern);

const replaceText = z.strictObject({
  kind: z.literal('replaceText'), path: mcpProjectPathInput, oldText: z.string().min(1).max(maxQuoteBytes),
  newText: z.string().max(textByteLimit),
});
const putFile = { kind: z.literal('putFile'), path: mcpProjectPathInput, expectedDigest: expectedDigest.nullable() };
const moveFields = { path: mcpProjectPathInput, destination: mcpProjectPathInput };
const setSettings = z.strictObject({
  kind: z.literal('setSettings'), main: mcpProjectPathInput.optional(), engine: z.enum(engines).optional(),
});
export const mcpProjectFileEditInput = z.strictObject({
  operationId: z.string().regex(operationKey), expectedRevision: z.int().positive(),
  operations: z.array(z.union([
    replaceText,
    z.strictObject({ ...putFile, text: z.string().max(textByteLimit) }),
    z.strictObject({ ...putFile, base64: mcpProjectBase64Input }),
    z.strictObject({ kind: z.literal('moveFile'), ...moveFields, expectedDigest }),
    z.strictObject({ kind: z.literal('deleteFile'), path: mcpProjectPathInput, expectedDigest }),
    z.strictObject({ kind: z.literal('createFolder'), path: mcpProjectPathInput }),
    z.strictObject({ kind: z.literal('moveFolder'), ...moveFields }),
    z.strictObject({ kind: z.literal('deleteFolder'), path: mcpProjectPathInput }),
    setSettings,
  ])).min(1).max(maxEditOperations),
});

export const mcpWorkspaceFileListInput = z.strictObject({
  expectedRevision: z.int().positive().optional(), after: mcpProjectPathInput.optional(),
  limit: z.int().min(1).max(maxListedFiles).optional(), includeFolders: z.boolean().optional(),
});

export const mcpWorkspaceFileReadInput = z.strictObject({
  path: mcpProjectPathInput, expectedRevision: z.int().positive(), offset: z.int().nonnegative().optional(),
  fromLine: z.int().positive().optional(),
});

export const latexMcpProjectWriteSchema = `
  CREATE TABLE IF NOT EXISTS latex_mcp_project_writes (
    snapshot_id TEXT PRIMARY KEY REFERENCES latex_snapshots(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('create', 'edit')),
    operation_id TEXT NOT NULL,
    input_digest TEXT,
    actor TEXT NOT NULL CHECK (json_valid(actor)),
    changes TEXT NOT NULL CHECK (json_valid(changes))
  );
`;

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const bytesOf = content => typeof content === 'string' ? Buffer.byteLength(content) : content.byteLength;

export function mcpProjectWriteActor(projectId, accountId, role, credentials) {
  const { submittedBy, submittingGrant, mcpClient } = mcpProjectAttribution(projectId, accountId, role, credentials);
  const applicationId = createHash('sha256').update('fellow/latex/mcp/project-application/v1\0')
    .update(projectId).update('\0').update(submittingGrant.grantId).digest('base64url');
  return { ...submittedBy, kind: 'ai', mcpClient: { id: applicationId, ...mcpClient } };
}

export function prepareMcpProjectWriteMetadata(db) {
  const write = db.prepare(`INSERT INTO latex_mcp_project_writes (snapshot_id, kind, operation_id, input_digest, actor, changes)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const bySnapshot = db.prepare('SELECT kind, operation_id, input_digest, actor, changes FROM latex_mcp_project_writes WHERE snapshot_id = ?');
  const byRevision = db.prepare(`SELECT writes.kind, writes.operation_id, writes.actor FROM latex_snapshots AS snapshots
    JOIN latex_mcp_project_writes AS writes ON writes.snapshot_id = snapshots.id
    WHERE snapshots.project_id = ? AND snapshots.revision = ?`);
  const attribution = ({ kind, operation_id: operationId, actor }) => ({ kind, operationId, actor: JSON.parse(actor) });

  return {
    record(snapshotId, kind, operationId, inputDigest, actor, changes = []) {
      write.run(snapshotId, kind, operationId, inputDigest, JSON.stringify(actor), JSON.stringify(changes));
    },
    read(snapshotId) {
      const row = bySnapshot.get(snapshotId);
      return row && { ...attribution(row), inputDigest: row.input_digest, changes: JSON.parse(row.changes) };
    },
    attribution(projectId, revision) {
      const row = byRevision.get(projectId, revision);
      return row ? attribution(row) : null;
    },
  };
}

export function parseMcpProjectFileEdit(input) {
  const parsed = mcpProjectFileEditInput.safeParse(input);
  if (!parsed.success) {
    fail('project-file-edit-input', 'Provide an operation ID, a current saved revision, and up to 16 file edits.');
  }
  const { operationId, expectedRevision, operations } = parsed.data;
  const groups = new Map();
  const folderAdds = [];
  const treeOperations = [];
  const managedPaths = new Set();
  const fingerprint = [expectedRevision];
  let remaining = maxMcpWorkspaceInputBytes;
  let settings;
  for (const operation of operations) {
    const { kind } = operation;
    if (kind === 'setSettings') {
      const { main, engine } = operation;
      if (settings || (main === undefined && engine === undefined)) {
        fail('project-file-edit-input', 'Provide the main document or engine in one settings operation.');
      }
      if (main !== undefined) readMcpProjectFilePath(main);
      settings = { main, engine };
      fingerprint.push([kind, main ?? null, engine ?? null]);
      continue;
    }
    const path = readMcpProjectFilePath(operation.path);
    if (kind !== 'replaceText' && kind !== 'putFile') {
      const { destination, expectedDigest } = operation;
      if (destination !== undefined) readMcpProjectFilePath(destination);
      const paths = new Set([path, destination].filter(value => value !== undefined).map(value => value.toLowerCase()));
      for (const target of paths) {
        if (managedPaths.has(target)) fail('project-file-edit-input', 'Choose one tree operation for each source and destination path.');
        managedPaths.add(target);
      }
      if (kind === 'createFolder') folderAdds.push(path);
      else treeOperations.push({ kind, path, destination, expectedDigest });
      fingerprint.push([kind, path, destination ?? null, expectedDigest ?? null]);
      continue;
    }
    const group = groups.get(path) ?? [];
    if (group.length && (kind === 'putFile' || group[0].kind === 'putFile')) {
      fail('project-file-edit-input', 'A full file write must be the only edit for its path.');
    }
    if (kind === 'replaceText') {
      const { oldText, newText } = operation;
      if (!textFile(path) || !oldText.isWellFormed() || !newText.isWellFormed()) {
        fail('project-file-edit-input', 'Supply well-formed UTF-8 text for a text project file.');
      }
      const oldBytes = bytesOf(oldText);
      const newBytes = bytesOf(newText);
      if (oldBytes > maxQuoteBytes || newBytes > textByteLimit || oldBytes + newBytes > remaining) {
        fail('project-file-too-large', 'The replacement text exceeds the edit byte limit.');
      }
      remaining -= oldBytes + newBytes;
      fingerprint.push([kind, path, digest(oldText), digest(newText)]);
      group.push(operation);
    } else {
      const { expectedDigest } = operation;
      const file = Object.hasOwn(operation, 'text') ? { path, text: operation.text } : { path, base64: operation.base64 };
      const content = readMcpProjectFile(file, { maxBytes: remaining });
      remaining -= bytesOf(content);
      fingerprint.push([kind, path, expectedDigest, digest(content)]);
      group.push({ kind, expectedDigest, content });
    }
    groups.set(path, group);
  }
  for (const path of groups.keys()) {
    if (managedPaths.has(path.toLowerCase())) fail('project-file-edit-input', 'Separate content and tree edits for the same path.');
  }
  return { operationId, expectedRevision, edits: { groups, folderAdds, treeOperations, settings }, inputDigest: digest(JSON.stringify(fingerprint)) };
}

function targetUnavailable() {
  fail('project-file-edit-target', 'The requested file is unavailable for this edit or does not match the expected file.');
}

function quotePatches(source, operations) {
  const patches = operations.map(({ oldText, newText }) => {
    const from = source.indexOf(oldText);
    const to = from + oldText.length;
    if (from < 0 || source.indexOf(oldText, from + 1) !== -1 || splitsSurrogatePair(source, from) || splitsSurrogatePair(source, to)) {
      fail('project-file-edit-quote-conflict', 'Each exact quote must occur once in its saved text file.');
    }
    return { from, to, insert: newText };
  }).sort((left, right) => left.from - right.from);
  if (patches.some(({ from }, index) => index && from < patches[index - 1].to)) {
    fail('project-file-edit-quote-conflict', 'The quoted edits in a file overlap.');
  }
  return patches;
}

const previousPoint = (text, at) => at - (splitsSurrogatePair(text, at - 1) ? 2 : 1);
const nextPoint = (text, at) => at + (splitsSurrogatePair(text, at + 1) ? 2 : 1);

function withinWord(text, at) {
  if (at === 0 || at === text.length) return false;
  const pair = text.slice(previousPoint(text, at), nextPoint(text, at));
  return /^[\p{Letter}\p{Mark}\p{Number}]{2}$/u.test(pair);
}

// Keep shared context outside the change. A substitution like alpha → omega
// should include the last letter, while an insertion keeps its exact gap.
function wholeFilePatch(before, after) {
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from++;
  if (splitsSurrogatePair(before, from) || splitsSurrogatePair(after, from)) from--;
  let to = before.length;
  let end = after.length;
  while (from < to && from < end && before[to - 1] === after[end - 1]) { to--; end--; }
  if (splitsSurrogatePair(before, to) || splitsSurrogatePair(after, end)) { to++; end++; }
  if (from < to && from < end) {
    // Expand the shared prefix and suffix by complete code points, up to
    // 64 UTF-16 units on either side.
    const startLimit = Math.max(0, from - 64);
    const endLimit = Math.min(before.length, to + 64);
    while (from > startLimit && (withinWord(before, from) || withinWord(after, from))) {
      const previous = previousPoint(before, from);
      if (previous < startLimit) break;
      from = previous;
    }
    while (to < endLimit && (withinWord(before, to) || withinWord(after, end))) {
      const next = nextPoint(before, to);
      if (next > endLimit) break;
      end += next - to;
      to = next;
    }
  }
  return { from, to, insert: after.slice(from, end) };
}

function sameContent(before, after) {
  return before === after || (before instanceof Uint8Array && after instanceof Uint8Array && Buffer.compare(before, after) === 0);
}

function fileDetails(path, content) {
  return { path, kind: typeof content === 'string' ? 'text' : 'binary', byteLength: bytesOf(content), sha256: digest(content) };
}

function isFileContent(content) {
  return typeof content === 'string' || content instanceof Uint8Array;
}

function visibleWorkspaceFile(visibility, path) {
  return !visibility || visibility.sources.has(path);
}

function collectWriteLocations(locations, doc, path, before, source, patches) {
  const identity = projectWorkspaceTextIdentity(doc, path);
  if (!identity || !source.isWellFormed()) return;
  let delta = 0;
  for (const { from, to, insert } of patches) {
    if (locations.length === maxMcpWriteActivityLocations) break;
    const start = from + delta;
    delta += insert.length - (to - from);
    // Deletions have no postimage range. A later replacement still includes their offset shift.
    if (!insert || insert === before.slice(from, to) || source.slice(start, start + insert.length) !== insert) continue;
    locations.push({ path, identity, ...sourceLineRange(source, start, start + insert.length) });
  }
}

function minimalPatches(before, patches) {
  const result = [];
  for (const { from, to, insert } of patches) {
    const patch = wholeFilePatch(before.slice(from, to), insert);
    if (patch.from === patch.to && !patch.insert) continue;
    const next = { from: from + patch.from, to: from + patch.to, insert: patch.insert };
    const prior = result.at(-1);
    // An empty postimage depends on both surviving neighbours. A directly
    // adjacent edit would change one of those identities on individual undo.
    if (prior?.to === next.from && (!prior.insert || !next.insert)) {
      prior.to = next.to;
      prior.insert += next.insert;
    } else result.push(next);
  }
  // A deletion and an adjacent insertion can cancel after merging. Preserve
  // the original Yjs items and omit these spans from the review list.
  return result.filter(({ from, to, insert }) => before.slice(from, to) !== insert);
}

function applyContentEdits(doc, groups, visibility, locations, directEdits) {
  const saved = snapshot(doc);
  const contents = Object.assign(Object.create(null), saved.files);
  const plan = [];
  for (const [path, operations] of groups) {
    const existing = Object.hasOwn(saved.files, path);
    const before = saved.files[path];
    const first = operations[0];
    if (existing && !visibleWorkspaceFile(visibility, path)) targetUnavailable();
    let patches;
    if (first.kind === 'replaceText') {
      if (!existing || typeof before !== 'string') targetUnavailable();
      patches = quotePatches(before, operations);
      applySourcePatches(contents, { [path]: patches });
    } else {
      const { expectedDigest, content } = first;
      if (expectedDigest === null) {
        if (existing) targetUnavailable();
      } else if (!existing || !isFileContent(before) || digest(before) !== expectedDigest) {
        targetUnavailable();
      }
      contents[path] = content;
    }
    const after = contents[path];
    if (!sameContent(before, after)) plan.push({ path, existing, before, after, patches });
  }
  if (!plan.length) return [];
  try { validateFiles(contents, saved.folders); }
  catch { fail('project-file-edit-project-limits', 'The edited project exceeds its file limits or contains conflicting project paths.'); }

  const { files } = projectMaps(doc);
  for (const { path, before, after, patches } of plan) {
    if (typeof before === 'string' && typeof after === 'string') {
      const edits = patches ? minimalPatches(before, patches) : [wholeFilePatch(before, after)];
      // Trimming adjacent quotes can leave two patches at one offset. Apply
      // the right quote first even when the offset sort sees them as equal.
      if (files.get(path) instanceof Y.Text) applySourceEdit(doc, path, before, edits.toReversed());
      else files.set(path, fileType(after));
      const file = files.get(path);
      if (file.toString() !== after) fail('project-file-edit-quote-conflict', 'The edited passage could not be verified.');
      let delta = 0;
      for (const { from, to, insert } of edits) {
        const start = from + delta;
        directEdits.push({ path, before: before.slice(from, to), after: insert,
          anchor: sourceAnchor(file, start, start + insert.length, !insert) });
        delta += insert.length - (to - from);
      }
      if (patches && locations && locations.length < maxMcpWriteActivityLocations) {
        collectWriteLocations(locations, doc, path, before, after, patches);
      }
    } else files.set(path, fileType(after));
  }
  return plan.map(({ path, existing, after }) => ({ ...fileDetails(path, after), status: existing ? 'updated' : 'created' }));
}

function validateWorkspaceMain(project, main, visibility) {
  if (!main || !texFile(main) || !visibleWorkspaceFile(visibility, main) || !Object.hasOwn(project.files, main) ||
      typeof project.files[main] !== 'string') {
    fail('project-file-edit-settings', 'Choose an available text .tex file as the main document.');
  }
}

function ensureEmptyWorkspaceFolder(project, path, visibility) {
  const folders = project.folders ?? [];
  if (visibility || !folders.includes(path)) targetUnavailable();
  const prefix = path.toLowerCase() + '/';
  if ([...Object.keys(project.files), ...folders].some(candidate => candidate.toLowerCase().startsWith(prefix))) {
    fail('project-file-edit-folder-not-empty', 'Move or remove the entries in this folder first.');
  }
}

function applyTreeEdit(doc, { kind, path, destination, expectedDigest }, visibility, requestedMain) {
  const before = snapshot(doc);
  const folder = kind.endsWith('Folder');
  if (folder) ensureEmptyWorkspaceFolder(before, path, visibility);
  else {
    const content = before.files[path];
    if (!visibleWorkspaceFile(visibility, path) || !Object.hasOwn(before.files, path) || !isFileContent(content) ||
        digest(content) !== expectedDigest) targetUnavailable();
    if (kind === 'deleteFile' && path === before.main && requestedMain !== undefined && requestedMain !== path) {
      validateWorkspaceMain(before, requestedMain, visibility);
      projectMaps(doc).settings.set('main', requestedMain);
      before.main = requestedMain;
    }
  }
  let plan;
  try { plan = planProjectTreeOperation(before, { kind: destination === undefined ? 'delete' : 'rename',
    entry: { path, kind: folder ? 'folder' : 'file' }, destination }); }
  catch (error) {
    if (error.code === 'project-tree-main-delete') fail('project-file-edit-settings', error.message);
    if (error.code === 'project-tree-file-type' || error.code === 'project-tree-descendant') fail('project-file-edit-input', error.message);
    if (error.code === 'project-tree-collision' || error.code === 'project-tree-missing-entry') targetUnavailable();
    fail('project-file-edit-project-limits', 'The edited project exceeds its file limits or contains conflicting project paths.');
  }
  if (plan.target === path) return [];
  applyProjectTreePlan(doc, before, plan);
  const move = destination !== undefined;
  const target = plan.target ?? path;
  return [{ ...(folder ? { path: target, kind: 'folder' } : fileDetails(target, before.files[path])),
    status: move ? 'moved' : 'deleted', ...(move && { from: path }) }];
}

export function stageMcpProjectFileEdits(doc, { groups, folderAdds, treeOperations, settings: requested }, visibility, { captureLocations } = {}) {
  const { settings } = projectMaps(doc);
  const originalMain = settings.get('main');
  const originalEngine = settings.get('engine');
  const changes = [];
  const directEdits = [];
  const locations = captureLocations ? [] : undefined;
  let update;
  doc.once('update', bytes => { update = bytes; });
  doc.transact(() => {
    for (const path of folderAdds) {
      try { createProjectFolder(doc, path); }
      catch { targetUnavailable(); }
      changes.push({ path, kind: 'folder', status: 'created' });
    }
    if (groups.size) changes.push(...applyContentEdits(doc, groups, visibility, locations, directEdits));
    for (const operation of treeOperations) changes.push(...applyTreeEdit(doc, operation, visibility, requested?.main));
    if (requested) {
      const before = snapshot(doc);
      validateWorkspaceMain(before, requested.main ?? before.main, requested.main === undefined ? undefined : visibility);
      if (requested.main !== undefined && requested.main !== before.main) settings.set('main', requested.main);
      if (requested.engine !== undefined && requested.engine !== before.engine) settings.set('engine', requested.engine);
    }
  });
  const main = settings.get('main');
  const engine = settings.get('engine');
  if (main !== originalMain || engine !== originalEngine) changes.push({ kind: 'settings', status: 'updated',
    ...(main !== originalMain && { main }), ...(engine !== originalEngine && { engine }) });
  if (!changes.length) fail('project-file-edit-unchanged', 'The requested edits already match the saved project.');
  return { update, changes, directEdits, ...(locations && { locations }) };
}

export function visibleMcpProjectEditChanges(changes, visibility) {
  if (!visibility) return changes;
  return changes.flatMap(change => {
    if (change.kind === 'settings') {
      const { main, ...rest } = change;
      if (main === undefined || visibleWorkspaceFile(visibility, main)) return [change];
      return rest.engine !== undefined ? [rest] : [];
    }
    if (change.kind === 'folder' || !visibleWorkspaceFile(visibility, change.path)) return [];
    const { from, ...rest } = change;
    return [from === undefined || visibleWorkspaceFile(visibility, from) ? change : rest];
  });
}

export function parseMcpWorkspaceFileList(input) {
  const parsed = mcpWorkspaceFileListInput.safeParse(input);
  if (!parsed.success || (parsed.data.after !== undefined && parsed.data.expectedRevision === undefined)) {
    fail('workspace-files-input', 'Continue a file list with its saved revision and the last returned path.');
  }
  const { after } = parsed.data;
  if (after !== undefined) readMcpProjectFilePath(after);
  return parsed.data;
}

// A legacy draft can contain names that cannot be submitted as the next cursor.
function canListWorkspacePath(path) {
  try { readMcpProjectFilePath(path); return true; }
  catch { return false; }
}

export function listMcpWorkspaceDocumentFiles(doc, { after, limit = maxListedFiles, includeFolders = false }, visibility) {
  const { files, folders, main, engine } = snapshot(doc);
  const filePaths = Object.keys(files).filter(path =>
    visibleWorkspaceFile(visibility, path) && isFileContent(files[path]) && canListWorkspacePath(path));
  const visibleFolders = includeFolders && !visibility ? (folders ?? []).filter(canListWorkspacePath) : [];
  const paths = [...filePaths, ...visibleFolders].sort();
  const start = after === undefined ? 0 : paths.indexOf(after) + 1;
  if (after !== undefined && start === 0) fail('workspace-files-cursor', 'Start the workspace file list again.');
  const page = paths.slice(start, start + limit);
  return {
    files: page.filter(path => Object.hasOwn(files, path)).map(path => fileDetails(path, files[path])),
    nextAfter: start + page.length < paths.length ? page.at(-1) : null,
    ...(includeFolders && { folders: page.filter(path => !Object.hasOwn(files, path)),
      settings: { engine, ...(filePaths.includes(main) && { main }) } }),
  };
}

export function parseMcpWorkspaceFileRead(input) {
  const parsed = mcpWorkspaceFileReadInput.safeParse(input);
  if (!parsed.success || (parsed.data.offset !== undefined && parsed.data.fromLine !== undefined)) {
    fail('workspace-file-input', 'Choose one file, its saved revision, and at most one page position.');
  }
  readMcpProjectFilePath(parsed.data.path);
  return parsed.data;
}

export function readMcpWorkspaceDocumentFile(doc, { path, offset, fromLine }, visibility) {
  const item = projectMaps(doc).files.get(path);
  if (!textFile(path) || !visibleWorkspaceFile(visibility, path) ||
      (typeof item !== 'string' && !(item instanceof Y.Text))) {
    fail('workspace-file-unavailable', 'The saved text file is unavailable for workspace access.');
  }
  const source = item.toString();
  const page = manuscriptPage(source, { offset, fromLine });
  return { ...fileDetails(path, source), ...page, text: source.slice(page.offset, page.nextOffset ?? source.length) };
}
