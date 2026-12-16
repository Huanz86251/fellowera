import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateSavedImagePng } from './latex-saved-image-png.mjs';

const resultLifetime = 5 * 60_000;
const artifactLimit = 8;
const pdfLimit = 1024 * 1024;
const pageLimit = 40;
const digestPattern = /^[a-f0-9]{64}$/u;

function deny(code = 'trusted-pdf-unavailable') {
  throw Object.assign(new Error(code), { code });
}

function matchesArtifact(artifact, input, pageCount, manifestSha256) {
  if (!artifact?.attestation || artifact.pageCount !== pageCount || pageCount > pageLimit ||
      !Number.isSafeInteger(artifact.byteLength) || artifact.byteLength < 1 || artifact.byteLength > pdfLimit ||
      !digestPattern.test(artifact.pdfSha256) || artifact.attestation.pdfSha256 !== artifact.pdfSha256 ||
      artifact.attestation.manifestSha256 !== manifestSha256) return false;
  return ['requestId', 'projectId', 'revision', 'snapshotId', 'snapshotSha256', 'engine', 'main']
    .every(key => input[key] === artifact.attestation[key]);
}

function admittedPage(value, artifact, page) {
  const { png, runs, width, height, pdfSha256, pngSha256, source } = value ?? {};
  if (value?.page !== page || value.pageCount !== artifact.pageCount || pdfSha256 !== artifact.pdfSha256 ||
      !(png instanceof Uint8Array) || png.byteLength > 300_000 || !Array.isArray(runs) || runs.length > 64 ||
      ![width, height].every(size => Number.isSafeInteger(size) && size >= 1 && size <= 1200) ||
      source !== 'pdf-text-layer' || !digestPattern.test(pngSha256)) deny();
  const image = Buffer.from(png);
  let dimensions;
  try { dimensions = validateSavedImagePng(image, { canonical: true }); }
  catch { deny(); }
  if (dimensions.width !== width || dimensions.height !== height || createHash('sha256').update(image).digest('hex') !== pngSha256) deny();
  let textBytes = 0;
  const positionedText = runs.map(({ text, box } = {}) => {
    if (typeof text !== 'string' || !text || text.length > 16_384 || !box) deny();
    const { x, y, width: w, height: h } = box;
    if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 ||
        x + w > 1 + Number.EPSILON || y + h > 1 + Number.EPSILON) deny();
    const run = { text, box: { x, y, width: w, height: h } };
    textBytes += Buffer.byteLength(JSON.stringify(run)) + 1;
    if (textBytes > 16_384) deny();
    return run;
  });
  return { image, page, width, height, pageCount: artifact.pageCount, text: positionedText, source };
}

export function prepareTrustedPdfPages({ requests, runner, now }) {
  const saved = new Map();
  let active;
  let closed = false;

  function forget(entry) {
    if (saved.get(entry.head.requestId) !== entry) return;
    clearTimeout(entry.timer);
    saved.delete(entry.head.requestId);
  }

  function remember(head, artifact) {
    const prior = saved.get(head.requestId);
    if (prior) forget(prior);
    for (const entry of saved.values()) {
      if (entry.expires <= now() || (entry.head.accountId === head.accountId &&
          entry.head.projectId === head.projectId && entry.head.grantId === head.grantId)) forget(entry);
    }
    if (saved.size >= artifactLimit) forget(saved.values().next().value);
    const expires = Math.min(head.expiresAt, now() + resultLifetime);
    if (expires <= now()) return;
    const entry = { head, artifact, expires };
    entry.timer = setTimeout(() => forget(entry), expires - now());
    entry.timer.unref();
    saved.set(head.requestId, entry);
  }

  function start(head, source) {
    const input = {
      requestId: head.requestId, projectId: head.projectId, revision: head.revision,
      snapshotId: head.snapshotId, snapshotSha256: head.snapshotSha256, ...source,
    };
    const manifest = input.files.map(({ path, bytes, sha256 }) => ({ path, sha256, bytes: bytes.byteLength }))
      .sort((a, b) => a.path === b.path ? 0 : a.path < b.path ? -1 : 1);
    const manifestSha256 = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
    active = new AbortController();
    const job = active;
    // Return the pending receipt before the native job begins. No credential enters the runner.
    void Promise.resolve().then(() => {
      if (closed || job.signal.aborted || !requests.stillAllowsTrustedPdf(head)) return null;
      return runner.compile(input, { signal: job.signal });
    }).then(artifact => {
      if (!closed && !job.signal.aborted && requests.stillAllowsTrustedPdf(head)) {
        remember(head, matchesArtifact(artifact, input, head.pageCount, manifestSha256) ? artifact : null);
      }
    }).catch(() => {
      if (!closed && !job.signal.aborted) {
        try {
          if (requests.stillAllowsTrustedPdf(head)) remember(head, null);
        } catch {
          // A failed authorization read cannot publish a result.
        }
      }
    }).finally(() => { if (active === job) active = undefined; });
  }

  return {
    async read(token, { projectId, expectedRevision, page }, deliver, signal) {
      if (closed || signal?.aborted || !Number.isSafeInteger(page) || page < 1 || page > pageLimit) deny();
      const selection = { projectId, expectedRevision };
      const { head } = requests.readTrustedPdfHead(token, selection);
      const status = (state, retryAfterSeconds) => ({ status: state, projectId, revision: expectedRevision,
        ...(retryAfterSeconds && { retryAfterSeconds }) });
      if (!head) return deliver({ ...status('compile-required'),
        next: { tool: 'request_compile', arguments: { projectId, expectedRevision } } });
      if (page > head.pageCount || head.pageCount > pageLimit) deny();
      let entry = saved.get(head.requestId);
      if (entry && (entry.expires <= now() || !isDeepStrictEqual(entry.head, head))) {
        forget(entry);
        entry = undefined;
      }
      if (active) return deliver(status('pending', 2));
      if (!entry) {
        const captured = requests.readTrustedPdfHead(token, selection, { includeSource: true });
        if (!captured.source || !isDeepStrictEqual(captured.head, head)) deny('access-denied');
        start(head, captured.source);
        return deliver(status('pending', 2));
      }
      if (!entry.artifact) deny();

      const lease = new AbortController();
      const abort = () => lease.abort();
      signal?.addEventListener('abort', abort, { once: true });
      active = lease;
      try {
        const value = await runner.projectPage(entry.artifact, { page, signal: lease.signal });
        const projection = admittedPage(value, entry.artifact, page);
        const current = requests.readTrustedPdfHead(token, selection);
        if (closed || lease.signal.aborted || saved.get(head.requestId) !== entry || entry.expires <= now() ||
            !isDeepStrictEqual(current.head, head)) deny('access-denied');
        return deliver({ ...status('ready'), provenance: 'trusted-saved-compile', ...projection });
      } finally {
        signal?.removeEventListener('abort', abort);
        if (active === lease) active = undefined;
      }
    },
    close() {
      closed = true;
      active?.abort();
      for (const entry of saved.values()) forget(entry);
    },
  };
}
