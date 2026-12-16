import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { projectPath } from '../src/latex/projectPaths.js';
import { latexMcpOAuthApprovalReference, latexMcpReadScope } from './latex-account-mcp-authorization.mjs';
import { maxSavedDiffPageBytes, maxSavedDiffPageLines, savedComparisonApprovalMs } from './latex-account-mcp-saved-changes.mjs';
import { maxSavedChangeSnapshotBytes, savedChangeProof } from './latex-account-mcp-saved-changes-worker.mjs';
import { accountToken, prepareAccountSessionRead } from './latex-account-session-credentials.mjs';

const maxReportBytes = 16 * 1024;
const maxPageBytes = 4096;
const maxSourceLines = 4096;
const maxGroups = 160;
const maxEdits = 1600;
const maxFromSaves = 20;
// Leave time for a cold worker to start on a busy CPU. Waiting never
// occupies a worker or holds decoded manuscripts on the HTTP thread.
const maxWorkMs = 3000;
const maxWaitMs = 5000;
const maxWaiting = 32;
const projectKey = /^[A-Za-z0-9_-]{1,128}$/u;
const grantKey = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const sourceIdentity = /^(?:0|[1-9]\d{0,15}):(?:0|[1-9]\d{0,15})$/u;
const cursorPattern = /^([1-9][0-9]{0,3})\.([A-Za-z0-9_-]{43})$/u;
// FIFO across stores. Only the first entry may load snapshots or start a worker.
const jobs = new Set();

async function waitForTurn(job, signal) {
  requireActive(signal);
  const deadline = performance.now() + maxWaitMs;
  const abort = () => job.turn.resolve(false);
  const timer = setTimeout(abort, maxWaitMs);
  signal.addEventListener('abort', abort, { once: true });
  try {
    const admitted = await job.turn.promise;
    requireActive(signal);
    if (!admitted || performance.now() >= deadline) fail('saved-changes-busy');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

export const latexMcpSavedChangesSchema = `
  CREATE TABLE IF NOT EXISTS latex_mcp_saved_change_reports (
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    grant_id TEXT NOT NULL REFERENCES latex_mcp_oauth_project_grants(grant_id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK (state IN ('pending', 'ready')),
    owner_id TEXT NOT NULL,
    nonce TEXT NOT NULL CHECK (length(nonce) = 43),
    session_hash TEXT,
    pins TEXT NOT NULL CHECK (json_valid(pins) AND json_type(pins) = 'object' AND length(CAST(pins AS BLOB)) <= 4096),
    source_identity TEXT,
    report TEXT CHECK (json_valid(report) AND json_type(report) = 'object' AND length(CAST(report AS BLOB)) <= ${maxReportBytes}),
    expires_ms INTEGER NOT NULL,
    PRIMARY KEY (project_id, grant_id, state),
    CHECK (
      (state = 'pending' AND session_hash IS NOT NULL AND source_identity IS NULL AND report IS NULL) OR
      (state = 'ready' AND session_hash IS NULL AND source_identity IS NOT NULL AND report IS NOT NULL)
    )
  ) STRICT;
  CREATE INDEX IF NOT EXISTS latex_mcp_saved_change_reports_expiry ON latex_mcp_saved_change_reports(expires_ms);
`;

const positive = number => Number.isSafeInteger(number) && number > 0;
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

function fail(code = 'saved-changes-unavailable', details) {
  throw Object.assign(new Error(code), { code }, details);
}

function validateProject(projectId) {
  if (typeof projectId !== 'string' || !projectKey.test(projectId)) fail('saved-changes-input');
}

function validateGrant(grantId) {
  if (typeof grantId !== 'string' || !grantKey.test(grantId)) fail('saved-changes-input');
}

function validatePair(input, diff = false) {
  const { projectId, path, fromSave, toSave, expectedRevision } = input ?? {};
  validateProject(projectId);
  if (!positive(fromSave) || !positive(toSave) || fromSave === toSave ||
      (!positive(expectedRevision) && !(diff && expectedRevision === undefined))) fail('saved-changes-input');
  if (diff && path === undefined) return;
  try { projectPath(path); } catch { fail('saved-changes-input'); }
  if (!path.isWellFormed() || !/\.(?:tex|bib)$/iu.test(path)) fail('saved-changes-input');
}

function validatedReport(changed, changes) {
  if (!Array.isArray(changes) || changes.length > maxGroups || changed !== Boolean(changes.length)) fail();
  const ends = { before: 0, after: 0 };
  const ranges = [];
  let edits = 0;
  for (const group of changes) {
    if (!exact(group, ['before', 'after']) || (group.before === null && group.after === null)) fail();
    const entry = { before: null, after: null };
    for (const side of ['before', 'after']) {
      const range = group[side];
      if (range === null) continue;
      if (!exact(range, ['fromLine', 'toLine'])) fail();
      const { fromLine, toLine } = range;
      if (!positive(fromLine) || !positive(toLine) || fromLine <= ends[side] || toLine < fromLine || toLine > maxSourceLines) fail();
      ends[side] = toLine;
      edits += toLine - fromLine + 1;
      entry[side] = { fromLine, toLine };
    }
    ranges.push(entry);
  }
  if (edits > maxEdits) fail();
  return { changed, changes: ranges };
}

function cursorTag(row, index, purpose = 'cursor') {
  return createHmac('sha256', Buffer.from(row.nonce, 'base64url'))
    .update('fellowera/latex/saved-changes/' + purpose + '/v1\0')
    .update(JSON.stringify([row.owner_id, row.pins, row.source_identity, index])).digest('base64url');
}

function cursorIndex(cursor, row, count, purpose) {
  if (cursor === undefined) return 0;
  const match = typeof cursor === 'string' && cursor.length <= 68 && cursorPattern.exec(cursor);
  const index = match && Number(match[1]);
  if (!index || index >= count || !timingSafeEqual(Buffer.from(match[2]), Buffer.from(cursorTag(row, index, purpose)))) fail('saved-changes-cursor');
  return index;
}

function changePage(report, row, pins, limit, cursor) {
  const { projectId, path, fromSave, toSave, expectedRevision: headRevision } = pins;
  const start = cursorIndex(cursor, row, report.changes.length);
  const changes = report.changes.slice(start, start + limit);
  const result = { projectId, path, fromSave, toSave, headRevision, changed: report.changed, changes, nextCursor: null };
  while (true) {
    const next = start + changes.length;
    result.nextCursor = next < report.changes.length ? next + '.' + cursorTag(row, next) : null;
    if (Buffer.byteLength(JSON.stringify(result)) <= maxPageBytes) return result;
    if (changes.length <= 1) fail();
    changes.pop();
  }
}

function diffLineCount(changes) {
  return changes.reduce((sum, group) => sum + [group.before, group.after].reduce((count, range) =>
    count + (range === null ? 0 : range.toLine - range.fromLine + 1), 0), 0);
}

function requireActive(signal) {
  if (signal?.aborted) fail('saved-changes-aborted');
}

function runWorker(kind, work, transferList, signal) {
  requireActive(signal);
  const deadline = performance.now() + maxWorkMs;
  let worker;
  try {
    worker = new Worker(new URL('./latex-account-mcp-saved-changes-worker.mjs', import.meta.url), {
      workerData: { type: 'latex-saved-changes', kind, ...work },
      transferList,
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 64, stackSizeMb: 4 },
    });
  } catch {
    fail('saved-changes-busy');
  }
  let timer;
  let abort;
  return new Promise((resolve, reject) => {
    const error = code => reject(Object.assign(new Error(code), { code }));
    timer = setTimeout(() => error('saved-changes-busy'), Math.max(0, deadline - performance.now()));
    abort = () => error('saved-changes-aborted');
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    worker.once('message', result => {
      if (performance.now() >= deadline) error('saved-changes-busy');
      else resolve(result);
    });
    worker.once('exit', () => error('saved-changes-unavailable'));
    worker.once('error', () => error('saved-changes-unavailable'));
  }).finally(async () => {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    await worker.terminate();
  });
}

export function prepareLatexMcpSavedChanges(db, { transaction, ownerAccess, currentFileVisibility, readEligibleConnection, requireReviewWrite, now }) {
  let closed = false;
  const sessions = prepareAccountSessionRead(db);
  const snapshotFields = 'id, revision AS save, digest, byte_length AS bytes, committed_at AS savedAt';
  const boundedSnapshot = `format = 'yjs-v1' AND payload IS NOT NULL AND typeof(payload) = 'blob'
    AND byte_length BETWEEN 1 AND ${maxSavedChangeSnapshotBytes} AND length(payload) = byte_length`;
  const snapshotBySave = db.prepare(`SELECT ${snapshotFields} FROM latex_snapshots WHERE project_id = ? AND revision = ? AND ${boundedSnapshot}`);
  const snapshotById = db.prepare(`SELECT ${snapshotFields} FROM latex_snapshots WHERE project_id = ? AND id = ? AND ${boundedSnapshot}`);
  const previousSaves = db.prepare(`SELECT revision AS save, committed_at AS savedAt FROM latex_snapshots INDEXED BY latex_snapshot_retained_history
    WHERE project_id = ? AND revision <= ? AND id <> ? AND ${boundedSnapshot} ORDER BY revision DESC LIMIT ?`);
  const snapshotPayload = db.prepare('SELECT payload FROM latex_snapshots WHERE project_id = ? AND id = ? AND digest = ?');
  const upsert = db.prepare(`INSERT INTO latex_mcp_saved_change_reports
    (project_id, grant_id, state, owner_id, nonce, session_hash, pins, source_identity, report, expires_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, grant_id, state) DO UPDATE SET
    owner_id = excluded.owner_id, nonce = excluded.nonce, session_hash = excluded.session_hash, pins = excluded.pins,
    source_identity = excluded.source_identity, report = excluded.report, expires_ms = excluded.expires_ms`);
  const pending = db.prepare(`SELECT pins FROM latex_mcp_saved_change_reports
    WHERE project_id = ? AND grant_id = ? AND state = 'pending' AND nonce = ? AND owner_id = ? AND session_hash = ? AND expires_ms > ?`);
  const preparing = db.prepare(`SELECT nonce FROM latex_mcp_saved_change_reports
    WHERE project_id = ? AND grant_id = ? AND state = 'pending' AND owner_id = ? AND expires_ms > ?`);
  const ready = db.prepare(`SELECT owner_id, nonce, pins, source_identity, report, expires_ms FROM latex_mcp_saved_change_reports
    WHERE project_id = ? AND grant_id = ? AND state = 'ready' AND owner_id = ? AND expires_ms > ?`);
  const removePending = db.prepare(`DELETE FROM latex_mcp_saved_change_reports
    WHERE project_id = ? AND grant_id = ? AND state = 'pending' AND nonce = ?`);
  const prune = db.prepare('DELETE FROM latex_mcp_saved_change_reports WHERE expires_ms <= ?');
  const withdraw = db.prepare(`DELETE FROM latex_mcp_saved_change_reports
    WHERE project_id = ? AND grant_id = ? AND owner_id = ? RETURNING state, nonce`);

  function signedOwner({ token, confirmation } = {}, projectId, time) {
    const principal = sessions.current(token, time);
    if (!principal) fail('sign-in-required');
    const { accountId, hash: sessionHash, checkpointOwner: expected } = principal;
    if (!accountToken(confirmation) || !timingSafeEqual(Buffer.from(confirmation), Buffer.from(expected))) fail('review-session-changed');
    return { accountId, sessionHash, project: ownerAccess(accountId, projectId) };
  }

  function connectionFor(projectId, grantId, ownerId, time) {
    const connection = readEligibleConnection({ projectId, grantId, ownerId, time });
    if (!connection) fail();
    return connection;
  }

  function comparisonPins(input, owner, connection, visibility, head) {
    const { projectId, grantId, path, fromSave, toSave, expectedRevision, includeDiffText } = input;
    const { revision, history_id: historyId, history_revision: historyRevision } = owner.project;
    if (!historyId || historyRevision !== revision || Math.max(fromSave, toSave) > revision ||
        (visibility && !visibility.sources.has(path))) return null;
    const from = snapshotBySave.get(projectId, fromSave);
    const to = snapshotBySave.get(projectId, toSave);
    if (!from || !to || !digestPattern.test(from.digest) || !digestPattern.test(to.digest)) return null;
    return { projectId, grantId, path, fromSave, toSave, expectedRevision, historyId, visibilityEpoch: visibility?.epoch ?? 0,
      clientId: connection.clientId, historyEpoch: connection.historyEpoch, from, to,
      // Older reports implicitly pin the comparison target as the current head.
      ...(head && head.id !== to.id && { head }),
      ...(includeDiffText === true && { includeDiffText }),
    };
  }

  function checkedComparisonPins(row, owner, connection, visibility) {
    if (!row) return null;
    const saved = JSON.parse(row.pins);
    const pins = comparisonPins(saved, owner, connection, visibility, saved.head);
    return pins && JSON.stringify(pins) === row.pins ? pins : null;
  }

  function checkedReportPins(row, owner, connection, visibility) {
    const pins = checkedComparisonPins(row, owner, connection, visibility);
    return pins && (!visibility || visibility.sources.get(pins.path) === row.source_identity) ? pins : null;
  }

  function matchesCurrentHead(pins, headId) {
    if (!pins.head) return pins.to.id === headId;
    return pins.head.id === headId && JSON.stringify(pins.head) === JSON.stringify(snapshotById.get(pins.projectId, headId));
  }

  function loadSnapshot(projectId, saved) {
    const payload = snapshotPayload.get(projectId, saved.id, saved.digest)?.payload;
    if (!payload || payload.byteLength !== saved.bytes || payload.byteLength > maxSavedChangeSnapshotBytes) fail();
    return { ...saved, payload: payload.byteOffset === 0 && payload.buffer.byteLength === payload.byteLength ? payload : Uint8Array.from(payload) };
  }

  function comparisonWork(pins, nonce, visibility) {
    const { projectId, path } = pins;
    const head = pins.head ?? pins.to;
    const from = loadSnapshot(projectId, pins.from);
    const to = loadSnapshot(projectId, pins.to);
    const current = head.id === to.id ? to : head.id === from.id ? from : loadSnapshot(projectId, head);
    return { nonce, path, from, to, head: current,
      visibility: visibility && { epoch: visibility.epoch, sources: new Map([[path, visibility.sources.get(path)]]) } };
  }

  function runComparisonWorker(kind, work, signal) {
    const buffers = [...new Set([work.from.payload.buffer, work.to.payload.buffer, work.head.payload.buffer])];
    return runWorker(kind, work, buffers, signal);
  }

  function approvalReceipt(pins, expires) {
    return { path: pins.path, fromSave: pins.fromSave, toSave: pins.toSave, expiresAt: new Date(expires).toISOString(),
      ...(pins.includeDiffText && { includeDiffText: true }) };
  }

  function approvalReplayInRecovery(owner, connection, visibility, pins, time) {
    try {
      requireReviewWrite(owner.accountId, pins.projectId);
    } catch (error) {
      if (error.code !== 'project-recovery-read-only') throw error;
      const previous = ready.get(pins.projectId, pins.grantId, owner.accountId, time);
      if (!checkedReportPins(previous, owner, connection, visibility) || previous.pins !== JSON.stringify(pins)) throw error;
      return approvalReceipt(pins, previous.expires_ms);
    }
  }

  function discard({ projectId, grantId, nonce }) {
    removePending.run(projectId, grantId, nonce);
  }

  async function withWorker({ projectId, grantId }, signal, use) {
    requireActive(signal);
    if (closed) fail('saved-changes-aborted');
    if (jobs.size > maxWaiting) fail('saved-changes-busy');
    // A second settings request for the same approval must not overwrite
    // its pending confirmation. Unrelated connections can wait their turn.
    if (grantId && [...jobs].some(job => job.grantId === grantId && job.projectId === projectId && !job.controller.signal.aborted)) fail('saved-changes-busy');
    const controller = new AbortController();
    const job = { database: db, controller, ticket: null, projectId, grantId, turn: jobs.size ? Promise.withResolvers() : null };
    jobs.add(job);
    try {
      const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      return await use(job, combined);
    } finally {
      try {
        if (job.ticket && !closed) discard(job.ticket);
      } finally {
        const running = jobs.values().next().value === job;
        jobs.delete(job);
        if (running) jobs.values().next().value?.turn.resolve(true);
      }
    }
  }

  function optionsContext(browser, projectId, grantId) {
    const time = now();
    const owner = signedOwner(browser, projectId, time);
    const connection = connectionFor(projectId, grantId, owner.accountId, time);
    const { revision: headRevision, head_snapshot_id: headId, history_id: historyId, history_revision: historyRevision } = owner.project;
    const head = snapshotById.get(projectId, headId);
    if (!head || !historyId || historyRevision !== headRevision || !positive(head.save) || head.save > headRevision) fail();
    const visibility = currentFileVisibility(projectId);
    const binding = JSON.stringify([owner.accountId, owner.sessionHash, connection.clientId, connection.historyEpoch,
      headRevision, historyId, head, visibility?.epoch ?? 0]);
    return { owner, connection, visibility, headRevision, head, time, binding };
  }

  function capture(browser, input, queued) {
    const { projectId, grantId, expectedRevision } = input;
    return transaction('BEGIN IMMEDIATE', () => {
      const time = now();
      const owner = signedOwner(browser, projectId, time);
      const connection = connectionFor(projectId, grantId, owner.accountId, time);
      const { revision, head_snapshot_id: headId } = owner.project;
      if (expectedRevision !== revision) fail('revision-conflict', { currentRevision: revision });
      const visibility = currentFileVisibility(projectId);
      const head = snapshotById.get(projectId, headId);
      if (!head || !positive(head.save) || head.save > revision || !digestPattern.test(head.digest)) fail();
      const pins = comparisonPins(input, owner, connection, visibility, head);
      if (!pins) fail();
      const receipt = approvalReplayInRecovery(owner, connection, visibility, pins, time);
      if (receipt) return { receipt };
      prune.run(time);
      const nonce = randomBytes(32).toString('base64url');
      upsert.run(projectId, grantId, 'pending', owner.accountId, nonce, owner.sessionHash, JSON.stringify(pins), null, null,
        time + maxWorkMs + (queued ? maxWaitMs : 0));
      return { ticket: { projectId, grantId, nonce }, work: queued ? null : comparisonWork(pins, nonce, visibility) };
    });
  }

  function pendingApproval(browser, { projectId, grantId, nonce }) {
    const time = now();
    const owner = signedOwner(browser, projectId, time);
    const active = pending.get(projectId, grantId, nonce, owner.accountId, owner.sessionHash, time);
    if (!active) fail();
    const connection = connectionFor(projectId, grantId, owner.accountId, time);
    if (owner.project.revision !== JSON.parse(active.pins).expectedRevision) {
      fail('revision-conflict', { currentRevision: owner.project.revision });
    }
    const visibility = currentFileVisibility(projectId);
    const pins = checkedComparisonPins(active, owner, connection, visibility);
    if (!pins || owner.project.revision !== pins.expectedRevision || !matchesCurrentHead(pins, owner.project.head_snapshot_id)) fail();
    return { owner, connection, visibility, pins, time, encodedPins: active.pins };
  }

  function publish(browser, { projectId, grantId, nonce }, projected, signal) {
    if (!exact(projected, ['identity', 'proof', 'changed', 'changes'])) fail();
    const { identity, proof, changed, changes } = projected;
    if (typeof identity !== 'string' || !sourceIdentity.test(identity)) fail();
    const report = JSON.stringify(validatedReport(changed, changes));
    if (Buffer.byteLength(report) > maxReportBytes) fail();

    return transaction('BEGIN IMMEDIATE', () => {
      requireActive(signal);
      const { owner, connection, visibility, pins, time, encodedPins } = pendingApproval(browser, { projectId, grantId, nonce });
      if (proof !== savedChangeProof(nonce, pins.path, pins.from, pins.to, pins.head ?? pins.to) ||
          (visibility && visibility.sources.get(pins.path) !== identity)) fail();
      const receipt = approvalReplayInRecovery(owner, connection, visibility, pins, time);
      const expires = time + savedComparisonApprovalMs;
      if (!receipt) upsert.run(projectId, grantId, 'ready', owner.accountId, nonce, null, encodedPins, identity, report, expires);
      discard({ projectId, grantId, nonce });
      return receipt ?? approvalReceipt(pins, expires);
    });
  }

  function approvedComparison(scope, selection, diff = false) {
    if (!db.isTransaction) throw new TypeError('Saved changes require the current OAuth authorization transaction.');
    validatePair(selection, diff);
    const { projectId, path, fromSave, toSave, expectedRevision, cursor } = selection;
    if (scope?.allowHistory !== true || scope.allProjects || scope.permissions !== undefined ||
        !Array.isArray(scope.projectIds) || !scope.projectIds.includes(projectId) ||
        typeof scope.scope !== 'string' || !scope.scope.split(' ').includes(latexMcpReadScope) ||
        typeof scope.grantId !== 'string' || typeof scope.accountId !== 'string') fail();
    const time = now();
    const connection = connectionFor(projectId, scope.grantId, scope.accountId, time);
    if (connection.clientId !== scope.clientId) fail();
    const owner = { accountId: scope.accountId, project: ownerAccess(scope.accountId, projectId) };
    const row = ready.get(projectId, scope.grantId, scope.accountId, time);
    const visibility = currentFileVisibility(projectId);
    const pins = checkedReportPins(row, owner, connection, visibility);
    const approvalReference = latexMcpOAuthApprovalReference(scope.grantId);
    if (!pins || (path !== undefined && path !== pins.path) || fromSave !== pins.fromSave || toSave !== pins.toSave) {
      fail('saved-changes-unavailable', { approvalReference });
    }
    if (diff && pins.includeDiffText !== true) fail('saved-diff-approval-required', { approvalReference });
    const { changed, changes } = JSON.parse(row.report);
    const report = validatedReport(changed, changes);
    const { revision, head_snapshot_id: headId } = owner.project;
    const savedChangesApprovalStale = revision !== pins.expectedRevision;
    const count = diff ? diffLineCount(report.changes) : report.changes.length;
    if (savedChangesApprovalStale || (expectedRevision !== undefined && revision !== expectedRevision)) {
      cursorIndex(cursor, row, count, diff ? 'diff-cursor' : undefined);
      fail('revision-conflict', { currentRevision: revision, savedChangesApprovalStale });
    }
    if (!matchesCurrentHead(pins, headId)) fail();
    return { pins, row, report, count, visibility };
  }

  const savedChanges = {
    async options(browser, { projectId, grantId }, signal) {
      validateProject(projectId);
      validateGrant(grantId);
      requireActive(signal);
      if (closed) fail('saved-changes-aborted');
      // The owner can reopen the settings in another tab to withdraw a
      // pending comparison, even when it has not reached the worker yet.
      const inFlight = [...jobs].find(job => job.ticket?.grantId === grantId && job.projectId === projectId);
      if (inFlight && transaction('BEGIN', () => {
        const time = now();
        const { accountId } = signedOwner(browser, projectId, time);
        connectionFor(projectId, grantId, accountId, time);
        return preparing.get(projectId, grantId, accountId, time)?.nonce === inFlight.ticket.nonce;
      })) return { preparing: true };
      return withWorker({ projectId, grantId }, signal, async (job, combined) => {
        if (job.turn) {
          transaction('BEGIN', () => optionsContext(browser, projectId, grantId));
          await waitForTurn(job, combined);
        }
        const { binding, headRevision: capturedRevision, work } = transaction('BEGIN', () => {
          const captured = optionsContext(browser, projectId, grantId);
          return { binding: captured.binding, headRevision: captured.headRevision,
            work: { head: loadSnapshot(projectId, captured.head), visibility: captured.visibility } };
        });
        const files = await runWorker('files', work, [work.head.payload.buffer], combined);
        requireActive(combined);
        if (!Array.isArray(files)) fail();
        return transaction('BEGIN', () => {
          const { binding: liveBinding, owner, connection, visibility, headRevision, head, time } = optionsContext(browser, projectId, grantId);
          if (headRevision !== capturedRevision) fail('revision-conflict', { currentRevision: headRevision });
          if (binding !== liveBinding) fail();
          const fromSaves = previousSaves.all(projectId, headRevision, head.id, maxFromSaves).map(({ save, savedAt }) => ({ save, savedAt }));
          const toSaves = [{ save: head.save, savedAt: head.savedAt }, ...fromSaves];
          const row = ready.get(projectId, grantId, owner.accountId, time);
          const pins = checkedReportPins(row, owner, connection, visibility);
          const report = pins && pins.expectedRevision === headRevision && matchesCurrentHead(pins, head.id) && files.includes(pins.path)
            ? approvalReceipt(pins, row.expires_ms) : null;
          return { headRevision, toSave: head.save, fromSaves, toSaves, files, ...(report && { report }) };
        });
      });
    },

    async approve(browser, input, signal) {
      validatePair(input);
      validateGrant(input.grantId);
      if (input.includeDiffText !== undefined && typeof input.includeDiffText !== 'boolean') fail('saved-changes-input');
      return withWorker(input, signal, async (job, combined) => {
        const captured = capture(browser, input, Boolean(job.turn));
        if (captured.receipt) return captured.receipt;
        const { ticket } = captured;
        job.ticket = ticket;
        // Record the revocable ticket immediately. Recheck its exact pins
        // before loading any payloads, including after a queued withdrawal.
        if (job.turn) await waitForTurn(job, combined);
        const work = captured.work ?? transaction('BEGIN', () => {
          const { pins, visibility } = pendingApproval(browser, ticket);
          return comparisonWork(pins, ticket.nonce, visibility);
        });
        const projected = await runComparisonWorker('compare', work, combined);
        requireActive(combined);
        const result = publish(browser, ticket, projected, combined);
        job.ticket = null;
        return result;
      });
    },

    withdraw(browser, { projectId, grantId }) {
      validateProject(projectId);
      validateGrant(grantId);
      const removed = transaction('BEGIN IMMEDIATE', () => {
        const { accountId } = signedOwner(browser, projectId, now());
        return withdraw.all(projectId, grantId, accountId);
      });
      const pendingRow = removed.find(row => row.state === 'pending');
      if (pendingRow) {
        for (const job of jobs) if (job.ticket?.nonce === pendingRow.nonce) job.controller.abort();
      }
      return removed.length > 0;
    },

    page(scope, selection) {
      const { limit = 20, cursor } = selection;
      if (!positive(limit) || limit > 40) fail('saved-changes-input');
      const { report, row, pins } = approvedComparison(scope, selection);
      return changePage(report, row, pins, limit, cursor);
    },

    async diff(selection, authorize, signal) {
      const { limit = 120, cursor } = selection;
      if (!positive(limit) || limit > maxSavedDiffPageLines) fail('saved-changes-input');
      return withWorker({ projectId: selection.projectId }, signal, async (job, combined) => {
        let nonce;
        if (job.turn) {
          nonce = authorize(scope => approvedComparison(scope, selection, true).row.nonce);
          await waitForTurn(job, combined);
        }
        const captured = authorize(scope => {
          const { pins, row, report, count, visibility } = approvedComparison(scope, selection, true);
          if (nonce !== undefined && row.nonce !== nonce) fail();
          const start = cursorIndex(cursor, row, count, 'diff-cursor');
          const work = { ...comparisonWork(pins, row.nonce, visibility), changes: report.changes, start, limit };
          return { row, count, start, work };
        });
        const projected = await runComparisonWorker('diff', captured.work, combined);
        requireActive(combined);
        const unsupportedLineEndings = exact(projected, ['identity', 'proof', 'lineEndings']) && projected.lineEndings === 'standalone-cr';
        if (!unsupportedLineEndings && !exact(projected, ['identity', 'proof', 'diff', 'lineCount', 'next'])) fail('saved-diff-too-large');
        const { identity, proof, diff, lineCount, next } = projected;
        return authorize(scope => {
          const { row, pins, report } = approvedComparison(scope, selection, true);
          if (row.nonce !== captured.row.nonce || row.pins !== captured.row.pins || row.report !== captured.row.report ||
              identity !== row.source_identity || proof !== savedChangeProof(row.nonce, pins.path, pins.from, pins.to, pins.head ?? pins.to)) fail();
          if (unsupportedLineEndings) {
            const { projectId, path, fromSave, toSave, expectedRevision } = pins;
            fail('saved-diff-unsupported-line-endings', { rangeSelection: { projectId, path, fromSave, toSave, expectedRevision } });
          }
          const end = captured.start + lineCount;
          if (typeof diff !== 'string' || !diff.isWellFormed() || Buffer.byteLength(diff) > maxSavedDiffPageBytes ||
              (diff.match(/\n/gu)?.length ?? 0) > maxSavedDiffPageLines ||
              !Number.isSafeInteger(lineCount) || lineCount < 0 || lineCount > limit || end > captured.count ||
              (captured.count > 0 && !lineCount) || (captured.count === 0 && diff !== '') ||
              next !== (end < captured.count ? end : null)) fail();
          return { projectId: pins.projectId, path: pins.path, from: pins.fromSave, to: pins.toSave, headRevision: pins.expectedRevision,
            changed: report.changed, diff, lineCount, nextCursor: next === null ? null : next + '.' + cursorTag(row, next, 'diff-cursor') };
        });
      });
    },
  };

  return {
    savedChanges,
    close() {
      closed = true;
      for (const job of jobs) {
        if (job.database !== db) continue;
        job.controller.abort();
        if (job.ticket) discard(job.ticket);
      }
    },
  };
}
