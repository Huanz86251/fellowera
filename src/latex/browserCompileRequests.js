import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountApiRequest } from './accountEndpoint.js';
import { isolatedProposalCompileOutcome, savedCompileDiagnosticApplies, selectCompileReportDiagnostics } from './compileReportDiagnostics.js';
import { compileSharedSavedPreview, currentManualCompilationProof } from './savedCompilationPreview.js';

const identifier = /^[A-Za-z0-9_-]{1,128}$/u;
const legacyAttemptMs = 115_000;
const renewalWindowMs = 60_000;
const retryableResponse = new Set([502, 503, 504]);

function compileRequestError(code) {
  return Object.assign(new Error('The browser compile request could not be verified.'), { code });
}

async function compileRequest(request, projectId, checkpointOwner, action, fields, signal) {
  const path = '/api/latex/projects/' + encodeURIComponent(projectId) + '/browser-compilations/' + action;
  const deadline = AbortSignal.timeout(12_000);
  const response = await accountApiRequest(request, path, {
    method: fields ? 'POST' : 'GET', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner, ...(fields && { 'Content-Type': 'application/json' }) },
    ...(fields && { body: JSON.stringify(fields) }),
  });
  const body = response.ok ? await response.json() : await response.json().catch(() => null);
  if (!response.ok || !body) {
    throw Object.assign(compileRequestError(body?.error ?? 'compile-request-unavailable'), { status: response.status });
  }
  return body;
}

async function writeCompileRequest(request, projectId, checkpointOwner, action, fields, signal) {
  try {
    return await compileRequest(request, projectId, checkpointOwner, action, fields, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (error.name !== 'TimeoutError' && !(error instanceof TypeError) && !retryableResponse.has(error.status)) throw error;
    // Claim, renew and result carry the same binding on retry, including the observed lease deadline.
    return compileRequest(request, projectId, checkpointOwner, action, fields, signal);
  }
}

function keepCompileLease(job, initial, sentAt, parent, renew) {
  const retired = new AbortController();
  const signal = AbortSignal.any([parent, retired.signal]);
  const queueExpiry = Date.parse(job.expiresAt);
  const expired = () => retired.abort(compileRequestError('compile-request-lease-expired'));
  let timer;
  let expiry;
  let pending;
  let confirmedUntil;
  let submitting = false;

  function checkDeadline() {
    if (performance.now() >= confirmedUntil) expired();
    signal.throwIfAborted();
  }

  function arm(lease, started) {
    if (!Number.isSafeInteger(lease?.deadline) || lease.deadline <= 0 || !Number.isSafeInteger(lease.remainingMs) ||
        lease.remainingMs <= 0 || lease.remainingMs > 120_000 || !Number.isFinite(queueExpiry) || lease.deadline > queueExpiry) {
      throw compileRequestError('compile-request-receipt');
    }
    confirmedUntil = started + lease.remainingMs;
    const remaining = confirmedUntil - performance.now();
    clearTimeout(expiry);
    if (remaining <= 0) {
      expired();
      return;
    }
    expiry = setTimeout(expired, remaining);
    if (!submitting && lease.deadline < queueExpiry) {
      timer = setTimeout(function renewCurrentLease() {
        pending = extend(lease.deadline);
      }, Math.max(1000, remaining - renewalWindowMs));
    }
  }

  async function extend(leaseDeadline) {
    if (signal.aborted) return;
    try {
      checkDeadline();
      const started = performance.now();
      const { compilation, lease } = await renew(leaseDeadline, signal);
      checkDeadline();
      if (compilation?.requestId !== job.requestId || compilation.projectId !== job.projectId ||
          compilation.revision !== job.revision || compilation.status !== 'running' || lease?.deadline < leaseDeadline) {
        throw compileRequestError('compile-request-receipt');
      }
      arm(lease, started);
    } catch (error) {
      if (!signal.aborted) retired.abort(error);
    }
  }

  arm(initial, sentAt);
  return {
    signal,
    async stopRenewing() {
      submitting = true;
      clearTimeout(timer);
      await pending;
      checkDeadline();
    },
    close() {
      clearTimeout(timer);
      clearTimeout(expiry);
      retired.abort();
    },
  };
}

export async function setBrowserCompileDevice(room, enabled, { request = fetch, signal } = {}) {
  const capability = room?.connection.checkpoint.getCapability();
  if (!capability?.browserCompileRequests || !isCheckpointOwner(capability.checkpointOwner)) throw compileRequestError('review-session-changed');
  const { enabled: confirmed } = await compileRequest(request, room.project.id, capability.checkpointOwner,
    'device', { enabled, ...(enabled && { roomEpoch: capability.roomEpoch }) }, signal);
  if (confirmed !== enabled) throw compileRequestError('compile-request-unavailable');
  return confirmed;
}

export async function readBrowserCompileDevice(room, { request = fetch, signal } = {}) {
  const capability = room?.connection.checkpoint.getCapability();
  if (!capability?.browserCompileRequests || !isCheckpointOwner(capability.checkpointOwner)) throw compileRequestError('review-session-changed');
  const action = 'device?roomEpoch=' + encodeURIComponent(capability.roomEpoch);
  const { enabled } = await compileRequest(request, room.project.id, capability.checkpointOwner, action, null, signal);
  if (typeof enabled !== 'boolean') throw compileRequestError('compile-request-unavailable');
  return enabled;
}

async function openBrowserCompilePdf(pdf, signal) {
  const { openCompiledPdf } = await import('./compiledPdf.js');
  return openCompiledPdf(pdf, signal);
}

// This adapter uses a background trial. Its caller supplies a local-only compiler and controls the polling lifetime.
export async function runNextBrowserCompileRequest({
  room, compileLocalTrial, isIdle = () => true, request = fetch, signal, openPdf = openBrowserCompilePdf, onStart,
}) {
  if (room?.project.format !== 'yjs-v1' || !isIdle()) return null;
  const proof = currentManualCompilationProof(room);
  if (!proof?.capability.browserCompileRequests || !identifier.test(proof.capability.roomEpoch ?? '')) return null;
  const { projectId, revision, savedDigest, capability } = proof;
  const { checkpointOwner, roomEpoch } = capability;
  const { project, connection, saver } = room;
  const { checkpoint } = connection;
  const retired = new AbortController();
  const attempt = signal ? AbortSignal.any([retired.signal, signal]) : retired.signal;
  const legacy = AbortSignal.any([attempt, AbortSignal.timeout(legacyAttemptMs)]);
  let leaseKeeper;
  function check() {
    const latest = currentManualCompilationProof(room);
    if (latest?.capability !== capability || latest.revision !== revision || latest.savedDigest !== savedDigest) {
      retired.abort(compileRequestError('compile-request-version'));
    }
  }

  // The active browser attempt retains this nonce for both ends of its lease.
  const random = crypto.getRandomValues(new Uint8Array(32));
  const leaseNonce = btoa(String.fromCharCode(...random)).replaceAll('+', '-').replaceAll('/', '_').replace(/=$/u, '');
  const binding = { roomEpoch, revision, savedDigest, leaseNonce };
  const subscriptions = [connection.subscribe(check), checkpoint.subscribe(check), saver.subscribe(check)];
  try {
    check();
    legacy.throwIfAborted();
    const sentAt = performance.now();
    const { compilation: job, lease } = await writeCompileRequest(request, projectId, checkpointOwner, 'claim', binding, legacy);
    if (job === null) return null;
    if (job?.projectId !== projectId || job.revision !== revision || job.status !== 'running' ||
        typeof job.requestId !== 'string' || !identifier.test(job.requestId)) throw compileRequestError('compile-request-receipt');
    if (lease !== undefined) {
      leaseKeeper = keepCompileLease(job, lease, sentAt, attempt, (leaseDeadline, renewalSignal) =>
        writeCompileRequest(request, projectId, checkpointOwner, 'renew', {
          ...binding, requestId: job.requestId, leaseDeadline,
        }, renewalSignal));
    }
    const current = leaseKeeper?.signal ?? legacy;
    current.throwIfAborted();

    let draft;
    const build = await compileSharedSavedPreview({
      project, connection, checkpoint, saver, capability, expectedDigest: savedDigest,
      compile(snapshot, buildSignal, _background, { materializeProject }) {
        if (!isIdle()) return null;
        draft = snapshot;
        onStart?.(revision);
        return compileLocalTrial(snapshot, buildSignal, { materializeProject });
      },
    }, revision, current, request);
    const outcome = isolatedProposalCompileOutcome(build, draft);
    if (!outcome) return null;
    let result;
    if (outcome === 'compiled') {
      const reader = await openPdf(build.result.pdf, current);
      try {
        const { total } = await reader.info;
        if (!Number.isSafeInteger(total) || total < 1 || total > 10_000) throw compileRequestError('compile-request-page-count');
        result = { pageCount: total };
      } finally { reader.close(); }
    } else {
      const issues = build.issues.filter(issue => issue.severity === 'error' && issue.path !== undefined &&
        savedCompileDiagnosticApplies(issue, draft.files));
      const diagnostics = selectCompileReportDiagnostics(issues, new Set(Object.keys(draft.files)));
      if (diagnostics.length) result = { diagnostics };
    }

    await leaseKeeper?.stopRenewing();
    check();
    current.throwIfAborted();
    const { compilation } = await writeCompileRequest(request, projectId, checkpointOwner, 'result', {
      ...binding, requestId: job.requestId, outcome, ...result,
    }, current);
    if (compilation?.projectId !== projectId || compilation.revision !== revision ||
        compilation.requestId !== job.requestId || compilation.status !== outcome) throw compileRequestError('compile-request-receipt');
    current.throwIfAborted();
    return compilation;
  } finally {
    leaseKeeper?.close();
    for (const unsubscribe of subscriptions) unsubscribe();
  }
}
