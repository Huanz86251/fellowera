import { projectFiles } from '../src/latex/projectFiles.js';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import * as Y from 'yjs';
import { savedCompileDiagnosticApplies, validCompileReportDiagnostics } from '../src/latex/compileReportDiagnostics.js';
import { isAccountDatabaseContention, withoutAccountDatabaseWait } from './latex-account-db-contention.mjs';

const requestLifetimeMs = 60 * 60_000;
const leaseLifetimeMs = 2 * 60_000;
const projectRequestLimit = 8;
const serviceRequestLimit = 512;
const projectActivityLimit = 20;
const serviceActivityLimit = 4_096;
const id = /^[A-Za-z0-9_-]{1,128}$/u;
const checkpoint = /^[A-Za-z0-9_-]{43}$/u;
const sha256 = /^[a-f0-9]{64}$/u;

export const latexMcpCompileRequestSchema = `
  CREATE TABLE IF NOT EXISTS latex_mcp_compile_requests (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    snapshot_id TEXT NOT NULL REFERENCES latex_snapshots(id) ON DELETE CASCADE,
    snapshot_digest TEXT NOT NULL,
    requester_id TEXT NOT NULL,
    grant_kind TEXT NOT NULL CHECK (grant_kind IN ('oauth', 'personal')),
    grant_id TEXT NOT NULL,
    grant_epoch TEXT NOT NULL,
    expires_ms INTEGER NOT NULL,
    lease_key TEXT,
    lease_until_ms INTEGER,
    outcome TEXT CHECK (outcome IN ('compiled', 'failed')),
    page_count INTEGER,
    completed_ms INTEGER,
    CHECK ((lease_key IS NULL) = (lease_until_ms IS NULL)),
    CHECK ((outcome IS NULL) = (completed_ms IS NULL)),
    CHECK ((outcome IS 'compiled') = (page_count IS NOT NULL)),
    UNIQUE (project_id, revision, requester_id, grant_kind, grant_id, grant_epoch)
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_compile_requests_expiry ON latex_mcp_compile_requests(expires_ms);
  CREATE TABLE IF NOT EXISTS latex_mcp_compile_request_diagnostics (
    request_id TEXT PRIMARY KEY REFERENCES latex_mcp_compile_requests(id) ON DELETE CASCADE,
    diagnostics TEXT NOT NULL CHECK (length(CAST(diagnostics AS BLOB)) <= 4096)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS latex_mcp_compile_activity (
    sequence INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    request_id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    snapshot_id TEXT NOT NULL,
    snapshot_digest TEXT NOT NULL,
    requester_id TEXT NOT NULL,
    grant_kind TEXT NOT NULL CHECK (grant_kind IN ('oauth', 'personal')),
    grant_id TEXT NOT NULL,
    grant_epoch TEXT NOT NULL,
    actor TEXT NOT NULL CHECK (length(CAST(actor AS BLOB)) <= 2048),
    requested_ms INTEGER NOT NULL,
    expires_ms INTEGER NOT NULL,
    outcome TEXT CHECK (outcome IN ('compiled', 'failed')),
    completed_ms INTEGER,
    CHECK ((outcome IS NULL) = (completed_ms IS NULL))
  );
  CREATE INDEX IF NOT EXISTS latex_mcp_compile_activity_project ON latex_mcp_compile_activity(project_id, sequence);
  CREATE TRIGGER IF NOT EXISTS latex_mcp_compile_activity_complete AFTER UPDATE OF outcome ON latex_mcp_compile_requests
    WHEN OLD.outcome IS NULL AND NEW.outcome IS NOT NULL BEGIN
      UPDATE latex_mcp_compile_activity SET outcome = NEW.outcome, completed_ms = NEW.completed_ms
      WHERE request_id = NEW.id AND outcome IS NULL;
    END;
`;

function fail(code, details) {
  throw Object.assign(new Error(code), { code }, details);
}

const matches = (value, pattern = id) => typeof value === 'string' && pattern.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;

function sameHead(job, head) {
  return head && job.owner_id === head.owner_id && job.revision === head.revision &&
    job.snapshot_id === head.snapshot_id && job.snapshot_digest === head.digest;
}

function requesterOf(job) {
  return { accountId: job.requester_id, grantKind: job.grant_kind, grantId: job.grant_id, grantEpoch: job.grant_epoch };
}

function ownsRequest(requester, job) {
  return job && job.requester_id === requester.accountId && job.grant_kind === requester.grantKind &&
    job.grant_id === requester.grantId && job.grant_epoch === requester.grantEpoch;
}

function diagnosticLocationsApply(payload, diagnostics) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, payload);
    if (doc.store.pendingStructs || doc.store.pendingDs) return false;
    const files = projectFiles(doc);
    const sources = Object.fromEntries([...new Set(diagnostics.map(({ path }) => path))].flatMap(path => {
      const source = files.get(path);
      return source instanceof Y.Text ? [[path, source.toString()]] : [];
    }));
    return diagnostics.every(issue => savedCompileDiagnosticApplies(issue, sources));
  } catch {
    return false;
  } finally {
    doc.destroy();
  }
}

// The account service supplies the live grant check and the signed browser's per-project opt-in.
// Call readers in an authorization transaction and writes in that transaction's immediate mode.
export function prepareLatexMcpCompileRequests(db, { allowsRequester, readBrowserConsent, now = Date.now }) {
  if (typeof allowsRequester !== 'function' || typeof readBrowserConsent !== 'function') {
    throw new TypeError('Compile requests require current grant and browser authorization checks.');
  }
  const headFor = db.prepare(`SELECT p.owner_id, p.revision, s.id AS snapshot_id, s.digest
    FROM latex_projects AS p JOIN latex_snapshots AS s ON s.project_id = p.id AND s.id = p.head_snapshot_id
    WHERE p.id = ? AND s.format = 'yjs-v1' AND s.payload IS NOT NULL AND s.revision BETWEEN 1 AND p.revision`);
  const byId = db.prepare('SELECT * FROM latex_mcp_compile_requests WHERE project_id = ? AND id = ?');
  const snapshotPayload = db.prepare('SELECT payload FROM latex_snapshots WHERE project_id = ? AND id = ?');
  const diagnosticResult = db.prepare('SELECT diagnostics FROM latex_mcp_compile_request_diagnostics WHERE request_id = ?');
  const saveDiagnostics = db.prepare('INSERT INTO latex_mcp_compile_request_diagnostics (request_id, diagnostics) VALUES (?, ?)');
  const byLease = db.prepare('SELECT * FROM latex_mcp_compile_requests WHERE project_id = ? AND revision = ? AND lease_key = ?');
  const byGrant = db.prepare(`SELECT * FROM latex_mcp_compile_requests WHERE project_id = ? AND revision = ?
    AND requester_id = ? AND grant_kind = ? AND grant_id = ? AND grant_epoch = ?`);
  const pendingAtHead = db.prepare(`SELECT * FROM latex_mcp_compile_requests WHERE project_id = ? AND revision = ?
    AND expires_ms > ? AND outcome IS NULL ORDER BY rowid`);
  const insert = db.prepare(`INSERT INTO latex_mcp_compile_requests (
    id, project_id, owner_id, revision, snapshot_id, snapshot_digest, requester_id, grant_kind, grant_id, grant_epoch, expires_ms
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`);
  const purgeExpired = db.prepare('DELETE FROM latex_mcp_compile_requests WHERE expires_ms <= ?');
  const expired = db.prepare('SELECT 1 FROM latex_mcp_compile_requests WHERE expires_ms <= ? LIMIT 1');
  const drop = db.prepare('DELETE FROM latex_mcp_compile_requests WHERE id = ?');
  const projectCount = db.prepare('SELECT count(*) AS total FROM latex_mcp_compile_requests WHERE project_id = ? AND revision = ?');
  const serviceCount = db.prepare('SELECT count(*) AS total FROM latex_mcp_compile_requests');
  const claimJob = db.prepare(`UPDATE latex_mcp_compile_requests SET lease_key = ?, lease_until_ms = ? WHERE id = ? RETURNING *`);
  const extendLease = db.prepare('UPDATE latex_mcp_compile_requests SET lease_until_ms = ? WHERE id = ? RETURNING *');
  const complete = db.prepare(`UPDATE latex_mcp_compile_requests SET outcome = ?, page_count = ?, completed_ms = ?
    WHERE id = ? RETURNING *`);
  // The history has no queue or snapshot foreign key, so completed activity survives their cleanup.
  const recordActivity = db.prepare(`INSERT INTO latex_mcp_compile_activity (
    id, request_id, project_id, owner_id, revision, snapshot_id, snapshot_digest, requester_id,
    grant_kind, grant_id, grant_epoch, actor, requested_ms, expires_ms
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const trimProjectActivity = db.prepare(`DELETE FROM latex_mcp_compile_activity WHERE project_id = ? AND sequence <= (
    SELECT sequence FROM latex_mcp_compile_activity WHERE project_id = ? ORDER BY sequence DESC LIMIT 1 OFFSET ?
  )`);
  const trimServiceActivity = db.prepare(`DELETE FROM latex_mcp_compile_activity WHERE sequence <= (
    SELECT sequence FROM latex_mcp_compile_activity ORDER BY sequence DESC LIMIT 1 OFFSET ?
  )`);
  const recentActivity = db.prepare(`SELECT a.*, q.lease_until_ms FROM latex_mcp_compile_activity AS a
    LEFT JOIN latex_mcp_compile_requests AS q ON q.id = a.request_id
    WHERE a.project_id = ? ORDER BY a.sequence DESC LIMIT ?`);
  const requestActivity = db.prepare(`SELECT requester_id, grant_kind, grant_id, grant_epoch, expires_ms
    FROM latex_mcp_compile_activity WHERE request_id = ? AND project_id = ?`);
  const readDiagnostics = requestId => JSON.parse(diagnosticResult.get(requestId)?.diagnostics ?? 'null');

  function receipt(job, now) {
    const { id: requestId, project_id: projectId, revision, outcome, page_count: pageCount, completed_ms: completedAt } = job;
    const status = outcome ?? (job.lease_until_ms > now ? 'running' : 'queued');
    const diagnostics = outcome === 'failed' && readDiagnostics(requestId);
    return { requestId, projectId, revision, status, expiresAt: new Date(job.expires_ms).toISOString(),
      ...(outcome && { completedAt: new Date(completedAt).toISOString() }), ...(outcome === 'compiled' && { pageCount }),
      ...(diagnostics && { diagnostics }) };
  }

  function browserReceipt(job, time) {
    const compilation = job ? receipt(job, time) : null;
    return { compilation, ...(compilation?.status === 'running' && {
      lease: { deadline: job.lease_until_ms, remainingMs: job.lease_until_ms - time },
    }) };
  }

  function requireTransaction() {
    if (!db.isTransaction) throw new TypeError('Compile requests require the current authorization transaction.');
  }

  function activityStatus(job, head, time) {
    if (job.outcome) return job.outcome;
    if (job.expires_ms <= time) return 'expired';
    if (allowsRequester(job.project_id, requesterOf(job)) !== true) return 'access-ended';
    if (!sameHead(job, head)) return 'superseded';
    return job.lease_until_ms > time ? 'running' : 'queued';
  }

  function requireRequester(requester, projectId) {
    if (!matches(projectId) || !matches(requester?.accountId) || !matches(requester.grantId) || !matches(requester.grantEpoch) ||
        !['oauth', 'personal'].includes(requester.grantKind) || allowsRequester(projectId, requester) !== true) fail('access-denied');
  }

  function authorizeBrowser(browser, projectId, leaseNonce) {
    if (!matches(projectId) || !matches(browser?.accountId) || !matches(browser.checkpointOwner, checkpoint) ||
        !matches(browser.roomEpoch) || !matches(leaseNonce, checkpoint) || !positive(browser.revision) ||
        !matches(browser.savedDigest, sha256)) fail('access-denied');
    const consent = readBrowserConsent(projectId, browser);
    if (!matches(consent)) fail('access-denied');
    const head = headFor.get(projectId);
    if (!head || head.revision !== browser.revision || head.digest !== browser.savedDigest) {
      fail('compile-request-version', head && { currentRevision: head.revision });
    }
    const leaseKey = createHash('sha256').update(JSON.stringify([projectId, browser.accountId,
      browser.checkpointOwner, browser.roomEpoch, consent, leaseNonce])).digest('hex');
    return { head, leaseKey };
  }

  function readClaimedJob(browser, { projectId, requestId, leaseNonce }) {
    const { head, leaseKey } = authorizeBrowser(browser, projectId, leaseNonce);
    const time = now();
    const job = byId.get(projectId, requestId);
    if (!job || job.expires_ms <= time || !sameHead(job, head) || allowsRequester(projectId, requesterOf(job)) !== true ||
        job.lease_key !== leaseKey) fail('access-denied');
    return { job, head, time };
  }

  return {
    sweepExpired() {
      if (db.isTransaction) throw new TypeError('Compile queue maintenance requires a separate SQLite transaction.');
      const time = now();
      // The timer yields to other SQLite writers immediately and retries at the next interval.
      try { return withoutAccountDatabaseWait(db, () => expired.get(time) ? purgeExpired.run(time).changes : 0); }
      catch (error) {
        if (isAccountDatabaseContention(error)) return 0;
        throw error;
      }
    },

    request(requester, { projectId, expectedRevision }, requestActor) {
      requireTransaction();
      requireRequester(requester, projectId);
      if (!positive(expectedRevision)) fail('compile-request-input');
      const head = headFor.get(projectId);
      if (!head || !matches(head.digest, sha256)) fail('review-source-unavailable');
      if (head.revision !== expectedRevision) fail('revision-conflict', { currentRevision: head.revision });
      const time = now();
      purgeExpired.run(time);
      const key = [projectId, expectedRevision, requester.accountId, requester.grantKind, requester.grantId, requester.grantEpoch];
      const previous = byGrant.get(...key);
      if (previous && sameHead(previous, head)) return receipt(previous, time);
      if (previous) drop.run(previous.id);
      if (projectCount.get(projectId, expectedRevision).total >= projectRequestLimit ||
          serviceCount.get().total >= serviceRequestLimit) fail('compile-request-limit');
      const job = insert.get(randomUUID(), projectId, head.owner_id, head.revision, head.snapshot_id, head.digest,
        requester.accountId, requester.grantKind, requester.grantId, requester.grantEpoch, time + requestLifetimeMs);
      recordActivity.run(randomUUID(), job.id, projectId, job.owner_id, job.revision, job.snapshot_id, job.snapshot_digest,
        job.requester_id, job.grant_kind, job.grant_id, job.grant_epoch, JSON.stringify(requestActor()), time, job.expires_ms);
      trimProjectActivity.run(projectId, projectId, projectActivityLimit);
      trimServiceActivity.run(serviceActivityLimit);
      return receipt(job, time);
    },

    readActivity(projectId) {
      requireTransaction();
      const head = headFor.get(projectId);
      const time = now();
      return recentActivity.all(projectId, projectActivityLimit).map(job => ({
        id: job.id, revision: job.revision, requestedAt: new Date(job.requested_ms).toISOString(),
        status: activityStatus(job, head, time),
        ...(job.outcome && { completedAt: new Date(job.completed_ms).toISOString() }),
        actor: JSON.parse(job.actor),
      }));
    },

    claim(browser, { projectId, leaseNonce }, { includeLease = false } = {}) {
      requireTransaction();
      const { head, leaseKey } = authorizeBrowser(browser, projectId, leaseNonce);
      const time = now();
      const response = job => includeLease ? browserReceipt(job, time) : job && receipt(job, time);
      const previous = byLease.get(projectId, head.revision, leaseKey);
      if (previous && previous.expires_ms > time && sameHead(previous, head) &&
          allowsRequester(projectId, requesterOf(previous)) === true && (previous.outcome || previous.lease_until_ms > time)) {
        return response(previous);
      }
      const pending = pendingAtHead.all(projectId, head.revision, time)
        .filter(job => sameHead(job, head) && allowsRequester(projectId, requesterOf(job)) === true);
      if (pending.some(job => job.lease_until_ms > time)) return response(null);
      const job = pending[0];
      if (!job) return response(null);
      return response(claimJob.get(leaseKey, Math.min(job.expires_ms, time + leaseLifetimeMs), job.id));
    },

    renew(browser, input) {
      requireTransaction();
      const { requestId, leaseDeadline } = input;
      if (!matches(requestId) || !positive(leaseDeadline)) fail('compile-request-input');
      const { job, time } = readClaimedJob(browser, input);
      if (job.outcome || job.lease_until_ms <= time || leaseDeadline > job.lease_until_ms) fail('compile-request-lease-expired');
      const next = Math.min(job.expires_ms, time + leaseLifetimeMs);
      // A lost receipt can read back the newer deadline without extending it a second time.
      if (leaseDeadline === job.lease_until_ms && leaseDeadline - time <= leaseLifetimeMs / 2 && next > leaseDeadline) {
        return browserReceipt(extendLease.get(next, job.id), time);
      }
      return browserReceipt(job, time);
    },

    finish(browser, input) {
      requireTransaction();
      const { projectId, requestId, outcome, pageCount, diagnostics } = input ?? {};
      if (!matches(requestId) || !['compiled', 'failed'].includes(outcome) ||
          Object.keys(input).length !== (outcome === 'compiled' || diagnostics !== undefined ? 5 : 4) ||
          (outcome === 'compiled' ? diagnostics !== undefined || !positive(pageCount) || pageCount > 10_000 : pageCount !== undefined) ||
          (diagnostics !== undefined && (!validCompileReportDiagnostics(diagnostics) ||
            diagnostics.some(issue => issue.severity !== 'error' || issue.path === undefined)))) fail('compile-request-input');
      const { job, head, time } = readClaimedJob(browser, input);
      if (job.outcome) {
        if (job.outcome !== outcome || job.page_count !== (pageCount ?? null) ||
            (job.outcome === 'failed' && !isDeepStrictEqual(readDiagnostics(requestId), diagnostics ?? null))) fail('operation-conflict');
        return receipt(job, time);
      }
      if (job.lease_until_ms <= time) fail('compile-request-lease-expired');
      if (diagnostics !== undefined) {
        const payload = snapshotPayload.get(projectId, head.snapshot_id)?.payload;
        if (!payload || !diagnosticLocationsApply(payload, diagnostics)) fail('compile-request-input');
        saveDiagnostics.run(requestId, JSON.stringify(diagnostics));
      }
      return receipt(complete.get(outcome, pageCount ?? null, time, job.id), time);
    },

    read(requester, { projectId, requestId }) {
      requireTransaction();
      requireRequester(requester, projectId);
      const time = now();
      const job = matches(requestId) && byId.get(projectId, requestId);
      if (!ownsRequest(requester, job) || job.expires_ms <= time || !sameHead(job, headFor.get(projectId))) fail('access-denied');
      return receipt(job, time);
    },

    trustedPdfHead(requester, { projectId, expectedRevision }, { requireCurrent = false } = {}) {
      requireTransaction();
      requireRequester(requester, projectId);
      const head = headFor.get(projectId);
      if (requireCurrent && !head) fail('review-source-unavailable');
      if (requireCurrent && head.revision !== expectedRevision) fail('revision-conflict', { currentRevision: head.revision });
      const job = byGrant.get(projectId, expectedRevision, requester.accountId, requester.grantKind, requester.grantId, requester.grantEpoch);
      if (!job || !sameHead(job, head) || job.expires_ms <= now() || job.outcome !== 'compiled') return null;
      return {
        requestId: job.id, projectId, revision: job.revision, snapshotId: job.snapshot_id, snapshotSha256: job.snapshot_digest,
        accountId: job.requester_id, grantId: job.grant_id, browserEpoch: job.grant_epoch, expiresAt: job.expires_ms,
        pageCount: job.page_count,
      };
    },

    poll(requester, { projectId, expectedRevision, requestId }) {
      requireTransaction();
      requireRequester(requester, projectId);
      const time = now();
      const head = headFor.get(projectId);
      if (!head || !matches(head.digest, sha256)) fail('review-source-unavailable');
      if (expectedRevision !== undefined && head.revision !== expectedRevision) {
        fail('revision-conflict', { currentRevision: head.revision });
      }
      if (requestId === undefined) {
        const job = byGrant.get(projectId, head.revision, requester.accountId, requester.grantKind, requester.grantId, requester.grantEpoch);
        return job && sameHead(job, head) && job.expires_ms > time ? receipt(job, time) : null;
      }
      const job = matches(requestId) && byId.get(projectId, requestId);
      if (!job && matches(requestId)) {
        const activity = requestActivity.get(requestId, projectId);
        if (ownsRequest(requester, activity) && activity.expires_ms <= time) fail('compile-request-expired');
      }
      if (!ownsRequest(requester, job)) fail('compile-request-unavailable');
      if (job.expires_ms <= time) fail('compile-request-expired');
      if (!sameHead(job, head)) fail('revision-conflict', { currentRevision: head.revision });
      return receipt(job, time);
    },
  };
}
