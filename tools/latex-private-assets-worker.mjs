import { accountHttpsOrigin } from '../src/shared/account-api.js';
import { accountUploadIdleMs, accountUploadTotalMs } from '../src/latex/accountRoomLimits.js';
import { isPrivateAssetReference, privateAssetMaxBytes, privateAssetRecoveryNamespaceHeader, privateAssetUploadPartBytes, privateAssetUploadProgressId,
  privateAssetWriteReceiptHeader } from '../src/latex/privateAssetReference.js';
import { projectPath } from '../src/latex/projectPaths.js';

const controlPath = '/_internal/latex/private-assets';
const controlLimit = 2048;
const checkpointHeader = 'X-Strata-Checkpoint-Owner';
const nativeAccessHeader = 'X-FellowEra-Mcp-Access-Token';
const sessionCookie = '__Host-strata-latex-session';
const writeReceiptMetadata = 'fellowera-write-receipt';
const uploadProgressInterval = 1024 * 1024;
const id = /^[A-Za-z0-9_-]{1,128}$/u;
const accountToken = /^[A-Za-z0-9_-]{43}$/u;
const uploadPath = /^\/api\/latex\/payload\/uploads\/([A-Za-z0-9_-]{1,128})(\/confirm)?$/u;
const partsPath = /^\/api\/latex\/payload\/uploads\/(create-[A-Za-z0-9_-]{1,121}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/parts(?:\/(0|[1-9]\d?))?$/u;
const nativeUploadPath = /^\/api\/latex\/payload\/mcp\/uploads\/(create-[A-Za-z0-9_-]{1,121})(\/confirm)?$/u;
const assetPath = /^\/api\/latex\/payload\/projects\/([A-Za-z0-9_-]{1,128})\/assets\/([A-Za-z0-9_-]{1,128})\/versions\/([A-Za-z0-9_-]{1,128})$/u;
const corsHeaders = new Set(['accept', 'content-type', checkpointHeader.toLowerCase()]);
const decoder = new TextDecoder('utf-8', { fatal: true });
const encoder = new TextEncoder();

function reply(status, origin, body = null, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      'Cache-Control': 'private, no-store, no-transform',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Origin',
      ...(origin && { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Expose-Headers': 'ETag, Retry-After' }),
      ...headers,
    },
  });
}

function unavailable(origin) {
  return reply(503, origin, null, { 'Retry-After': '5' });
}

function route(url) {
  const native = nativeUploadPath.exec(url.pathname);
  if (native && !url.search) {
    const [, uploadId, confirmation] = native;
    return { methods: [confirmation ? 'POST' : 'PUT'], scope: { uploadId }, native: true };
  }
  const parts = partsPath.exec(url.pathname);
  if (parts && !url.search) {
    const [, uploadId, index] = parts;
    return { methods: index === undefined ? ['GET', 'POST'] : ['PUT'], scope: { uploadId },
      resumable: true, index: index === undefined ? undefined : Number(index) };
  }
  const upload = uploadPath.exec(url.pathname);
  if (upload && !url.search) {
    const [, uploadId, confirmation] = upload;
    return { methods: [confirmation ? 'POST' : 'PUT'], scope: { uploadId } };
  }
  const asset = assetPath.exec(url.pathname);
  if (!asset) return null;
  const [, projectId, assetId, snapshotId] = asset;
  const query = url.searchParams;
  const scope = query.get('scope');
  if (!['current', 'retained', 'working', 'draft-export'].includes(scope)) return null;
  const names = ['path', 'revision', 'scope'];
  if (scope === 'working') names.push('roomEpoch');
  if (scope === 'draft-export') names.push('draftDigest');
  if (query.size !== names.length || names.some((name) => !query.has(name))) return null;
  const revisionText = query.get('revision');
  const revision = Number(revisionText);
  if (!/^[1-9][0-9]*$/u.test(revisionText) || !Number.isSafeInteger(revision)) return null;
  const path = query.get('path');
  if (!path.isWellFormed()) return null;
  try { projectPath(path); }
  catch { return null; }
  const roomEpoch = query.get('roomEpoch');
  if (scope === 'working' && !id.test(roomEpoch)) return null;
  const draftDigest = query.get('draftDigest');
  if (scope === 'draft-export' && !/^[a-f0-9]{64}$/u.test(draftDigest)) return null;
  return { methods: ['GET', 'HEAD'], scope: { projectId, assetId, snapshotId, path, revision, scope,
    ...(roomEpoch && { roomEpoch }), ...(draftDigest && { draftDigest }) } };
}

function preflight(request, origin, methods) {
  const method = request.headers.get('Access-Control-Request-Method');
  const raw = request.headers.get('Access-Control-Request-Headers');
  const headers = raw === null ? [] : raw.split(',').map((name) => name.trim().toLowerCase());
  const vary = 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers';
  if (!methods.includes(method) || !headers.every((name) => corsHeaders.has(name))) {
    return reply(403, null, null, { Vary: vary });
  }
  return reply(204, origin, null, {
    Vary: vary,
    'Access-Control-Allow-Methods': methods.join(', '),
    ...(headers.length && { 'Access-Control-Allow-Headers': headers.join(', ') }),
    'Access-Control-Max-Age': '600',
  });
}

function signedHeaders(request) {
  const cookies = (request.headers.get('Cookie') || '').split(';').map((part) => part.trim());
  const sessions = cookies.filter((cookie) => cookie.startsWith(sessionCookie + '='));
  const checkpoint = request.headers.get(checkpointHeader);
  if (sessions.length !== 1 || !accountToken.test(sessions[0].slice(sessionCookie.length + 1)) ||
      !accountToken.test(checkpoint || '')) return null;
  return { Cookie: sessions[0], [checkpointHeader]: checkpoint };
}

function nativeHeaders(request) {
  const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/u.exec(request.headers.get('Authorization') || '');
  if (!bearer || request.headers.has('Origin') || request.headers.has('Cookie') || request.headers.has(checkpointHeader)) return null;
  return { [nativeAccessHeader]: bearer[1] };
}

async function discard(stream) {
  try { await stream?.cancel(); }
  catch { /* A closed stream already stopped serving bytes. */ }
}

async function controlJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing private attachment decision.');
  const data = new Uint8Array(controlLimit);
  let length = 0;
  let complete = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        complete = true;
        return JSON.parse(decoder.decode(data.subarray(0, length)));
      }
      if (length + value.byteLength > data.length) throw new Error('Private attachment decision is too large.');
      data.set(value, length);
      length += value.byteLength;
    }
  } finally {
    if (!complete) {
      try { await reader.cancel(); }
      catch { /* A failed cleanup keeps the decision unavailable. */ }
    }
    reader.releaseLock();
  }
}

function ref(id, bytes, sha256) {
  return { kind: 'private-asset-v1', assetId: id, sha256, bytes };
}

function validDecision(value, { action, uploadId, assetId }) {
  const locator = uploadId ?? assetId;
  if (!value || typeof value !== 'object' || value.key !== 'staged/' + locator ||
      !isPrivateAssetReference(ref(locator, value.bytes, value.sha256))) return false;
  const keys = ['key', 'bytes', 'sha256'];
  const bound = value.r2Version !== undefined || value.etag !== undefined;
  if (bound) {
    if (typeof value.r2Version !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/u.test(value.r2Version) ||
        typeof value.etag !== 'string' || !/^[a-f0-9]{32}$/u.test(value.etag)) return false;
    keys.push('r2Version', 'etag');
  }
  if (!bound && ['authorize-read', 'confirm-read', 'commit-upload'].includes(action)) return false;
  if (action === 'authorize-read' || action === 'authorize-confirm') {
    if (typeof value.intent !== 'string' || !/^[1-9][0-9]{0,15}\.[A-Za-z0-9_-]{43}$/u.test(value.intent)) return false;
    keys.push('intent');
  }
  if (action === 'begin-upload' && !bound) {
    if (value.verifyOnly === true) keys.push('verifyOnly');
    else {
      if (typeof value.writeReceipt !== 'string' || !accountToken.test(value.writeReceipt)) return false;
      keys.push('writeReceipt');
    }
  }
  if (action === 'commit-upload') {
    if (value.assetId !== uploadId) return false;
    keys.push('assetId');
  }
  return keys.length === Object.keys(value).length && keys.every((key) => Object.hasOwn(value, key));
}

function controlDecision(env, origin, headers, request, recoveryNamespace) {
  const target = accountHttpsOrigin(env.ACCOUNT_CONTROL_ORIGIN) + controlPath;
  if (!accountToken.test(env.PRIVATE_ASSETS_CONTROL_KEY || '') || typeof env.ACCOUNT?.fetch !== 'function') {
    throw new Error('Private attachment authority is unavailable.');
  }
  return async function decide(message, observedWriteReceipt) {
    const body = JSON.stringify(message);
    if (encoder.encode(body).byteLength > controlLimit) throw new Error('Private attachment scope is too large.');
    const finishing = message.action === 'finish-upload';
    async function send() {
      const timeout = AbortSignal.timeout(8000);
      return env.ACCOUNT.fetch(new Request(target, {
        method: 'POST', redirect: 'manual',
        headers: { ...headers, ...(origin && { Origin: origin }),
          ...(observedWriteReceipt && { [privateAssetWriteReceiptHeader]: observedWriteReceipt }),
          ...(recoveryNamespace && { [privateAssetRecoveryNamespaceHeader]: recoveryNamespace }), 'Content-Type': 'application/json',
          Authorization: 'Bearer ' + env.PRIVATE_ASSETS_CONTROL_KEY },
        body, signal: finishing ? timeout : AbortSignal.any([request.signal, timeout]),
      }));
    }
    let response;
    try { response = await send(); }
    catch (error) { if (!finishing) throw error; }
    if (finishing && (!response || response.status >= 500)) {
      // Account settles the same receipt idempotently, including when its previous reply was lost.
      await discard(response?.body);
      response = await send();
    }
    if ((finishing || message.action === 'report-upload-progress') && response.status === 204) return true;
    if (response.status !== 200) {
      await discard(response.body);
      if (response.status === 404) return null;
      throw new Error('Private attachment decision is unavailable.');
    }
    const decision = await controlJson(response);
    if (!validDecision(decision, message)) throw new Error('Invalid private attachment decision.');
    return decision;
  };
}

function objectMetadata(object) {
  const bytes = object?.checksums?.sha256;
  if (!bytes || bytes.byteLength !== 32) return null;
  return {
    key: object.key, bytes: object.size, r2Version: object.version, etag: object.etag,
    sha256: Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join(''),
  };
}

function sameObject(observed, expected) {
  return observed && expected && observed.key === expected.key && observed.bytes === expected.bytes &&
    observed.sha256 === expected.sha256 && typeof observed.r2Version === 'string' && observed.r2Version.length > 0 &&
    typeof observed.etag === 'string' && observed.etag.length > 0 &&
    (!expected.r2Version || observed.r2Version === expected.r2Version) && (!expected.etag || observed.etag === expected.etag);
}

function measuredUploadInput(body, length, onProgress) {
  const fixed = new FixedLengthStream(length);
  const reader = body.getReader();
  const pump = new AbortController();
  let bytes = 0;
  let nextReport = uploadProgressInterval;
  let endedShort = false;
  let cancelled = false;
  let timedOut = false;
  let inputController;
  const deadline = Promise.withResolvers();
  function expire() {
    clearDeadlines();
    timedOut = true;
    endedShort = bytes < length;
    cancelled = true;
    const reason = new Error('Private attachment request body timed out.');
    deadline.reject(reason);
    inputController.error(reason);
    void reader.cancel(reason).catch(() => {});
    pump.abort(reason);
  }
  const total = setTimeout(expire, accountUploadTotalMs);
  let idle = setTimeout(expire, accountUploadIdleMs);
  function clearDeadlines() {
    clearTimeout(total);
    clearTimeout(idle);
  }
  const measured = new ReadableStream({
    start(controller) { inputController = controller; },
    async pull(controller) {
      let part;
      try { part = await reader.read(); }
      catch (error) {
        if (cancelled) return;
        endedShort = bytes < length;
        controller.error(error);
        return;
      }
      if (cancelled) return;
      if (part.done) {
        clearDeadlines();
        endedShort = bytes < length;
        controller.close();
      } else {
        bytes += part.value.byteLength;
        clearTimeout(idle);
        idle = setTimeout(expire, accountUploadIdleMs);
        if (onProgress && (bytes >= nextReport || bytes === length)) {
          nextReport = bytes + uploadProgressInterval;
          onProgress(bytes);
        }
        controller.enqueue(part.value);
      }
    },
    cancel(reason) {
      cancelled = true;
      return reader.cancel(reason);
    },
  });
  void measured.pipeTo(fixed.writable, { signal: pump.signal }).finally(() => reader.releaseLock()).catch(() => {});
  return {
    body: fixed.readable,
    deadline: deadline.promise,
    timedOut: () => timedOut,
    stop() {
      cancelled = true;
      clearDeadlines();
      pump.abort();
      return endedShort ? bytes : undefined;
    },
  };
}

function uploadProgressReporter(transferId, scope, decide, offset = 0) {
  if (!privateAssetUploadProgressId.test(transferId ?? '')) return undefined;
  return bytes => {
    // Progress is advisory. Provider verification and the final receipt still gate publication.
    void decide({ action: 'report-upload-progress', uploadId: scope.uploadId, transferId, bytes: offset + bytes }).catch(() => {});
  };
}

async function stage(request, origin, bucket, decide, scope, trackWrites) {
  const declared = request.headers.get('Content-Length');
  const length = Number(declared);
  if (!request.body || !/^[1-9][0-9]*$/u.test(declared) || !Number.isSafeInteger(length) ||
      request.headers.has('Transfer-Encoding') || request.headers.has('Content-Encoding')) return reply(400, origin);
  if (length > privateAssetMaxBytes) return reply(413, origin);
  const expected = await decide(trackWrites ? { ...scope, action: 'begin-upload', bytes: length }
    : { ...scope, action: 'authorize-upload' });
  if (!expected) return reply(404, origin);
  if (length !== expected.bytes) return reply(400, origin);
  if (expected.r2Version || expected.verifyOnly) {
    const current = objectMetadata(await bucket.head(expected.key));
    return sameObject(current, expected) ? reply(204, origin) : unavailable(origin);
  }
  let stored;
  let started = false;
  let settled = false;
  let input;
  try {
    request.signal.throwIfAborted();
    const mediaType = request.headers.get('Content-Type');
    const transferId = mediaType?.startsWith('application/octet-stream; transfer=')
      ? mediaType.slice('application/octet-stream; transfer='.length) : undefined;
    const report = origin && expected.writeReceipt ? uploadProgressReporter(transferId, scope, decide) : undefined;
    if (typeof FixedLengthStream === 'function') input = measuredUploadInput(request.body, length, report);
    started = true;
    const write = bucket.put(expected.key, input?.body ?? request.body, {
      onlyIf: new Headers({ 'If-None-Match': '*' }), sha256: expected.sha256,
      // Store the receipt in the same conditional write as the verified bytes.
      ...(expected.writeReceipt && { customMetadata: { [writeReceiptMetadata]: expected.writeReceipt } }),
    });
    // The request deadline also needs to settle when the provider is still awaiting an input cancellation.
    stored = await (input ? Promise.race([write, input.deadline]) : write);
    settled = true;
  } catch (error) {
    if (input?.timedOut()) return reply(408, origin);
    if (String(error.message).includes('checksum you specified did not match')) return reply(422, origin);
    throw error;
  } finally {
    const inputBytes = input?.stop();
    // Only the stopped, measured stream fed the checksum-checked, fixed-length PUT.
    // Once all input was available, a failed provider response cannot prove the result.
    const outcome = !started ? 'not-started' : settled ? 'settled' : inputBytes !== undefined ? 'input-incomplete' : null;
    if (expected.writeReceipt && outcome) {
      const acknowledged = await decide({ ...scope, action: 'finish-upload', writeReceipt: expected.writeReceipt,
        outcome, ...(outcome === 'input-incomplete' && { inputBytes }) });
      if (!acknowledged) throw new Error('Private attachment settlement was not recorded.');
    }
  }
  stored ??= await bucket.head(expected.key);
  return sameObject(objectMetadata(stored), expected) ? reply(204, origin) : unavailable(origin);
}

function uploadPartSlots(uploadId, bytes) {
  return Array.from({ length: Math.ceil(bytes / privateAssetUploadPartBytes) }, (_, index) => {
    const offset = index * privateAssetUploadPartBytes;
    return { index, offset, key: 'latex-upload-parts-v1/' + uploadId + '/' + index,
      bytes: Math.min(privateAssetUploadPartBytes, bytes - offset) };
  });
}

async function storeUploadPart(request, origin, scratch, decide, scope, slot, mayWrite) {
  const media = /^application\/octet-stream; sha256=([a-f0-9]{64})(?:; transfer=([a-f0-9]{48}))?$/u
    .exec(request.headers.get('Content-Type') ?? '');
  if (!slot || !request.body || request.headers.get('Content-Length') !== String(slot.bytes) || !media ||
      request.headers.has('Transfer-Encoding') || request.headers.has('Content-Encoding')) return reply(400, origin);
  const [, sha256, transferId] = media;
  const expected = { ...slot, sha256 };
  const before = await scratch.head(slot.key);
  if (!await mayWrite()) return reply(404, origin);
  if (before) return reply(sameObject(objectMetadata(before), expected) ? 204 : 409, origin);

  request.signal.throwIfAborted();
  const input = measuredUploadInput(request.body, slot.bytes, uploadProgressReporter(transferId, scope, decide, slot.offset));
  try {
    const written = scratch.put(slot.key, input.body, { sha256, onlyIf: new Headers({ 'If-None-Match': '*' }) });
    const observed = await Promise.race([written, input.deadline]) ?? await scratch.head(slot.key);
    return reply(sameObject(objectMetadata(observed), expected) ? 204 : 409, origin);
  } catch (error) {
    if (input.timedOut()) return reply(408, origin);
    if (String(error.message).includes('checksum you specified did not match')) return reply(422, origin);
    throw error;
  } finally { input.stop(); }
}

function uploadPartStream(scratch, parts) {
  let index = 0;
  let reader;
  let cancelled = false;
  return new ReadableStream({
    async pull(controller) {
      while (!cancelled) {
        if (!reader) {
          const part = parts[index++];
          if (!part) { controller.close(); return; }
          const object = await scratch.get(part.key, { onlyIf: { etagMatches: part.etag } });
          if (cancelled || !object?.body || !sameObject(objectMetadata(object), part)) {
            await discard(object?.body);
            if (!cancelled) controller.error(new Error('Resumable upload part changed before assembly.'));
            return;
          }
          reader = object.body.getReader();
        }
        const { done, value } = await reader.read();
        if (cancelled) return;
        if (!done) { controller.enqueue(value); return; }
        reader.releaseLock();
        reader = undefined;
      }
    },
    async cancel(reason) {
      cancelled = true;
      if (reader) {
        try { await reader.cancel(reason); }
        finally { reader.releaseLock(); }
      }
    },
  });
}

async function processUploadParts(request, origin, bucket, scratch, decide, selected) {
  const { scope, index } = selected;
  if (request.method === 'POST' && !emptyUploadRequest(request)) return reply(400, origin);
  const action = scope.uploadId.startsWith('create-') ? 'authorize-confirm' : 'authorize-upload-parts';
  const authorize = () => decide({ ...scope, action });
  const expected = await authorize();
  if (!expected || expected.bytes <= privateAssetUploadPartBytes) return reply(404, origin);
  async function currentUpload() {
    const current = await authorize();
    return current?.bytes === expected.bytes && current.sha256 === expected.sha256 ? current : null;
  }
  async function status(complete, parts) {
    if (!await currentUpload()) return reply(404, origin);
    return reply(200, origin, JSON.stringify({ complete, parts }), { 'Content-Type': 'application/json; charset=utf-8' });
  }
  const slots = uploadPartSlots(scope.uploadId, expected.bytes);
  const permanent = await bucket.head(expected.key);
  if (permanent || expected.r2Version) {
    if (!sameObject(objectMetadata(permanent), expected)) return unavailable(origin);
    if (request.method === 'PUT') return reply(409, origin);
    if (request.method === 'POST') return reply(await currentUpload() ? 204 : 404, origin);
    return status(true, []);
  }
  if (request.method === 'PUT') {
    return storeUploadPart(request, origin, scratch, decide, scope, slots[index], async () => {
      const current = await currentUpload();
      return current && !current.r2Version;
    });
  }

  const parts = await Promise.all(slots.map(async ({ key, bytes, index: partIndex }) => {
    const head = await scratch.head(key);
    if (!head) return null;
    const part = objectMetadata(head);
    if (!part || part.key !== key || part.bytes !== bytes) throw new Error('Resumable upload part is unavailable.');
    return { ...part, index: partIndex };
  }));
  if (request.method === 'GET') {
    return status(false, parts.filter(Boolean).map(({ index: number, sha256 }) => ({ index: number, sha256 })));
  }
  if (!parts.every(Boolean)) return reply(409, origin);
  // Publish only through the existing immutable, full-digest, tracked provider write.
  const source = new Request(request.url, { method: 'PUT', body: uploadPartStream(scratch, parts), signal: request.signal,
    duplex: 'half', headers: { 'Content-Length': String(expected.bytes) } });
  return stage(source, origin, bucket, decide, scope, true);
}

function emptyUploadRequest(request) {
  const declared = request.headers.get('Content-Length');
  return !request.headers.has('Transfer-Encoding') && (declared === null ? request.body === null : declared === '0');
}

async function confirm(request, origin, bucket, decide, scope, trackWrites, scratch, context) {
  if (!emptyUploadRequest(request)) return reply(400, origin);
  const expected = await decide({ ...scope, action: 'authorize-confirm' });
  if (!expected) return reply(404, origin);
  const object = await bucket.head(expected.key);
  if (!object && !expected.r2Version) return reply(409, origin);
  const observed = objectMetadata(object);
  if (!sameObject(observed, expected)) return unavailable(origin);
  request.signal.throwIfAborted();
  const receipt = object.customMetadata?.[writeReceiptMetadata];
  const observedWriteReceipt = trackWrites && typeof receipt === 'string' && accountToken.test(receipt) ? receipt : undefined;
  const committed = await decide({ ...scope, action: 'commit-upload', intent: expected.intent, observed }, observedWriteReceipt);
  if (!committed) return reply(404, origin);
  if (!sameObject(observed, committed)) return unavailable(origin);
  if (scratch && origin && committed.bytes > privateAssetUploadPartBytes) {
    const cleanup = scratch.delete(uploadPartSlots(scope.uploadId, committed.bytes).map(({ key }) => key)).catch(() => {});
    if (context) context.waitUntil(cleanup);
    else await cleanup;
  }
  return reply(200, origin, JSON.stringify(ref(committed.assetId, committed.bytes, committed.sha256)), {
    'Content-Type': 'application/json; charset=utf-8',
  });
}

async function read(request, origin, bucket, decide, scope) {
  if (request.headers.has('Range')) return reply(400, origin);
  const expected = await decide({ ...scope, method: request.method, action: 'authorize-read' });
  if (!expected) return reply(404, origin);
  const head = request.method === 'HEAD';
  const object = head ? await bucket.head(expected.key)
    : await bucket.get(expected.key, { onlyIf: { etagMatches: expected.etag } });
  const body = object?.body;
  let handedOff = false;
  try {
    const observed = objectMetadata(object);
    if ((!head && !body) || !sameObject(observed, expected)) return unavailable(origin);
    request.signal.throwIfAborted();
    const current = await decide({ ...scope, method: request.method, action: 'confirm-read', intent: expected.intent, observed });
    if (!current) return reply(404, origin);
    if (!sameObject(observed, current)) return unavailable(origin);
    request.signal.throwIfAborted();
    const response = reply(200, origin, head ? null : body, {
      'Content-Type': 'application/octet-stream', 'Content-Length': String(expected.bytes),
      'Accept-Ranges': 'none', ETag: '"' + expected.etag + '"',
    });
    handedOff = true;
    return response;
  } finally {
    if (!handedOff) await discard(body);
  }
}

export default {
  async fetch(request, env, context) {
    if (env.PRIVATE_ASSETS_ENABLED !== '1') return reply(404);
    const url = new URL(request.url);
    const selected = route(url);
    if (!selected) return reply(404);
    let origin;
    try {
      const recoveryNamespace = env.PRIVATE_ASSETS_RECOVERY_NAMESPACE_SHA256;
      if (recoveryNamespace !== undefined && (typeof recoveryNamespace !== 'string' ||
          !/^[a-f0-9]{64}$/u.test(recoveryNamespace) || url.origin !== accountHttpsOrigin(env.ACCOUNT_CONTROL_ORIGIN) ||
          selected.scope.scope !== 'retained' || env.PRIVATE_ASSETS_NATIVE_MCP_ENABLED === '1' ||
          env.PRIVATE_ASSETS_TRACK_WRITES === '1')) return reply(404);
      let headers;
      const scratch = env.PRIVATE_ASSETS_TRACK_WRITES === '1' && env.PRIVATE_RESUMABLE_UPLOADS === '1' && env.PRIVATE_UPLOAD_PARTS;
      if (selected.native) {
        if (env.PRIVATE_ASSETS_NATIVE_MCP_ENABLED !== '1') return reply(404);
        headers = nativeHeaders(request);
      } else {
        const workbench = accountHttpsOrigin(env.WORKBENCH_ORIGIN);
        if (request.headers.get('Origin') !== workbench) return reply(404);
        origin = workbench;
        if (selected.resumable && (!scratch || typeof FixedLengthStream !== 'function')) return reply(404, origin);
        if (request.method === 'OPTIONS') return preflight(request, origin, selected.methods);
        headers = signedHeaders(request);
      }
      if (!selected.methods.includes(request.method)) return reply(405, origin, null, { Allow: selected.methods.join(', ') });
      if (!headers) return reply(404, origin);
      const decide = controlDecision(env, origin, headers, request, recoveryNamespace);
      const bucket = env.PRIVATE_PAYLOADS;
      if (selected.resumable) {
        const result = processUploadParts(request, origin, bucket, scratch, decide, selected);
        context?.waitUntil(result.catch(() => {}));
        return await result;
      }
      if (request.method === 'PUT') {
        const tracked = env.PRIVATE_ASSETS_TRACK_WRITES === '1';
        const upload = stage(request, origin, bucket, decide, selected.scope, tracked);
        if (tracked) context?.waitUntil(upload.catch(() => {}));
        return await upload;
      }
      if (request.method === 'POST') return await confirm(request, origin, bucket, decide, selected.scope,
        env.PRIVATE_ASSETS_TRACK_WRITES === '1', scratch, context);
      return await read(request, origin, bucket, decide, selected.scope);
    } catch {
      return unavailable(origin);
    }
  },
};
