import { Agent, createServer, request as httpRequest } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { evidenceTools } from '../src/evidence/review-tools.js';

const host = '127.0.0.1';
const bodyLimit = 196_608;
const browsersIdle = 14_000;
const pairingLifetime = 5000;
const cancelledPairingLimit = 32;
const jobLimit = 16;
const jobLifetime = 100_000;
const shutdownGrace = 1000;
const knownClients = new Set(['codex', 'claude-code', 'gemini-cli']);
const tools = new Set(evidenceTools.map(({ name }) => name));
const legacyEvidenceTools = evidenceTools.map(({ outputSchema, ...tool }) => tool);
const secret = () => randomBytes(24).toString('base64url');
const idPattern = /^[a-zA-Z0-9_-]{1,160}$/u;
const protocols = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
const resultError = (code, message) => ({ error: { code, message } });
const clientKeyMessage = 'The local review relay rejected the client key. Update STRATA_REVIEW_CLIENT_KEY and restart the MCP server.';
const copyReviewRequestMessage = 'Use Copy review request in the paired FellowEra browser to get the current review ID.';
const pausedMessage = 'Workspace access is paused. Resume the review before requesting or sending results.';
const closingMessage = 'The local workspace review relay is closing.';

class RouteError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function originFor(value) {
  const origin = new URL(value);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.origin !== value) {
    throw new Error('Choose the exact HTTP or HTTPS origin of the FellowEra workspace.');
  }
  return origin.origin;
}

function bearer(request, key) {
  const token = Buffer.from(request.headers.authorization ?? '');
  const expected = Buffer.from('Bearer ' + key);
  return token.length === expected.length && timingSafeEqual(token, expected);
}

async function readBody(request) {
  if (request.headers['content-type'] !== 'application/json' || Number(request.headers['content-length']) > bodyLimit) {
    throw new RouteError(400, 'bad-request', 'Use one bounded JSON object.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > bodyLimit) throw new RouteError(413, 'scope-limit', 'Use a smaller tool message.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  throw new RouteError(400, 'bad-request', 'Use one bounded JSON object.');
}

export async function startWorkspaceReview({ origin, port = 0 }) {
  const expectedOrigin = originFor(origin);
  const browserKey = secret();
  const clientKey = secret();
  const cancelledPairings = new Map();
  let active;
  let address;
  let closing;

  function endSession(reason = 'The browser disconnected from this review.') {
    if (!active) return;
    const prior = active;
    active = null;
    for (const job of prior.jobs.values()) job.finish(resultError('disconnected', reason));
  }

  function checkSession(now = Date.now()) {
    if (active && now - active.seen > browsersIdle) {
      endSession('The review connection expired. Return to FellowEra, enter the browser pairing code and choose Grant access and connect. ' +
        copyReviewRequestMessage);
    }
    return active;
  }

  function expireCancelledPairings(now) {
    for (const [runId, expiresAt] of cancelledPairings) {
      if (expiresAt <= now) cancelledPairings.delete(runId);
    }
  }

  function validateRunId(runId) {
    if (typeof runId !== 'string' || !idPattern.test(runId)) throw new RouteError(400, 'bad-request', 'A valid review run is required.');
  }

  function validatePairingDeadline(expiresAt, now) {
    if (!Number.isSafeInteger(expiresAt) || expiresAt - now > pairingLifetime) {
      throw new RouteError(400, 'bad-request', 'A valid pairing deadline is required.');
    }
  }

  function attach({ runId, expiresAt }) {
    const now = Date.now();
    validateRunId(runId);
    if (expiresAt !== undefined) {
      validatePairingDeadline(expiresAt, now);
      if (expiresAt <= now) throw new RouteError(409, 'pairing-expired', 'The pairing attempt expired. Grant access and connect again.');
      expireCancelledPairings(now);
      if (cancelledPairings.has(runId)) {
        throw new RouteError(409, 'pairing-cancelled', 'The pairing attempt was cancelled. Grant access and connect again.');
      }
    }
    if (checkSession(now)) throw new RouteError(409, 'paired', 'Disconnect the current workspace review first.');
    active = { id: randomUUID(), runId, expiresAt, seen: now, queued: [], jobs: new Map(), paused: false };
    return { sessionId: active.id, features: { pause: true, instructions: true } };
  }

  function cancelPairing({ runId, expiresAt }) {
    const now = Date.now();
    validateRunId(runId);
    validatePairingDeadline(expiresAt, now);
    expireCancelledPairings(now);
    if (expiresAt > now && !cancelledPairings.has(runId)) {
      if (cancelledPairings.size >= cancelledPairingLimit) {
        throw new RouteError(429, 'scope-limit', 'Wait for the cancelled pairing attempts to expire.');
      }
      cancelledPairings.set(runId, expiresAt);
    }
    const session = checkSession(now);
    // A response may be lost after the relay installs the run, even if its pairing deadline has since passed.
    if (session?.runId === runId && session.expiresAt === expiresAt) endSession();
    return { cancelled: true };
  }

  function browserSession(id) {
    const session = checkSession();
    if (!session || id !== session.id) throw new RouteError(409, 'disconnected', 'Pair an open workspace review.');
    session.seen = Date.now();
    return session;
  }

  function browserRequest(path, body) {
    if (path === '/browser/connect') return attach(body);
    if (path === '/browser/cancel') return cancelPairing(body);
    const session = browserSession(body.sessionId);
    if (path === '/browser/poll') return { requests: session.queued.splice(0, 8) };
    if (path === '/browser/state') {
      if (typeof body.paused !== 'boolean') throw new RouteError(400, 'bad-request', 'Choose whether the workspace is paused.');
      session.paused = body.paused;
      if (session.paused) {
        session.queued.length = 0;
        for (const job of session.jobs.values()) job.finish(resultError('review-paused', pausedMessage));
      }
      return { paused: session.paused };
    }
    if (path === '/browser/result') {
      const job = session.jobs.get(body.id);
      if (!job) return { accepted: false };
      const { value, error } = body;
      job.finish(error && typeof error.message === 'string' ?
        resultError(error.code ?? 'tool-error', error.message) : { value });
      return { accepted: true };
    }
    if (path === '/browser/disconnect') { endSession(); return { closed: true }; }
    throw new RouteError(404, 'missing', 'Choose a supported review operation.');
  }

  function enqueue(body, response) {
    const session = checkSession();
    if (!session) throw new RouteError(409, 'disconnected', 'Pair an open workspace review.');
    const registered = tools.has(body.name) && knownClients.has(body.client);
    const runId = body.input?.runId;
    if (!registered || runId !== session.runId) {
      const message = registered && !session.paused && typeof runId === 'string' && idPattern.test(runId) ?
        copyReviewRequestMessage :
        'Choose a registered tool for this open review run.';
      throw new RouteError(403, 'out-of-scope', message);
    }
    if (session.paused) throw new RouteError(409, 'review-paused', pausedMessage);
    if (session.jobs.size >= jobLimit) throw new RouteError(429, 'scope-limit', 'Wait for the pending browser calls.');
    const id = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(resultError('timeout', 'The workspace did not finish this request.'), true), jobLifetime);
      function interrupted() { finish(resultError('cancelled', 'The client cancelled this request.'), true); }
      function finish(value, cancelled = false) {
        if (!session.jobs.delete(id)) return;
        clearTimeout(timer);
        response.off('close', interrupted);
        if (cancelled) {
          const wasQueued = session.queued.some((request) => request.id === id);
          session.queued = session.queued.filter((request) => request.id !== id);
          if (!wasQueued) {
            if (session.queued.length >= jobLimit * 2) endSession();
            else session.queued.push({ id, cancel: true });
          }
        }
        resolve(value);
      }
      session.jobs.set(id, { finish });
      session.queued.push({ id, tool: body.name, input: body.input, client: body.client });
      response.once('close', interrupted);
    });
  }

  function send(response, status, body) {
    if (response.destroyed) return;
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  }

  async function route(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    if (request.headers.host !== address.host) throw new RouteError(403, 'host', 'Use the local pairing address.');
    const path = request.url;
    if (request.method === 'GET' && path === '/healthz') return send(response, 200, { status: 'ready' });
    const browser = typeof path === 'string' && path.startsWith('/browser/');
    if (browser) {
      if (request.headers.origin !== expectedOrigin) throw new RouteError(403, 'origin', 'Use the paired FellowEra origin.');
      response.setHeader('Access-Control-Allow-Origin', expectedOrigin);
      response.setHeader('Vary', 'Origin');
      if (request.method === 'OPTIONS') {
        response.writeHead(204, {
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Allow-Private-Network': 'true',
        });
        response.end();
        return;
      }
      if (!bearer(request, browserKey)) throw new RouteError(401, 'pair-code', 'Check the browser pairing code.');
    } else if (request.headers.origin || !bearer(request, clientKey)) {
      throw new RouteError(401, 'client-auth', 'Use the local MCP launcher with its client key.');
    }
    if (request.method !== 'POST') throw new RouteError(405, 'method', 'Use the supported review operation.');
    const body = await readBody(request);
    if (closing) throw new RouteError(503, 'disconnected', closingMessage);
    if (browser) return send(response, 200, browserRequest(path, body));
    if (path === '/client/info') {
      const session = checkSession();
      return send(response, 200, { runId: session?.runId ?? null, ...(session?.paused && { paused: true }) });
    }
    if (path === '/client/call') return send(response, 200, await enqueue(body, response));
    throw new RouteError(404, 'missing', 'Choose a supported review operation.');
  }

  const server = createServer((request, response) => {
    void route(request, response).catch((error) => {
      const known = error instanceof RouteError;
      send(response, known ? error.status : 500,
        resultError(known ? error.code : 'relay-error', known ? error.message : 'The local workspace connection failed.'));
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host, port }, resolve);
  });
  address = new URL('http://' + host + ':' + server.address().port);
  const sweep = setInterval(() => {
    const now = Date.now();
    checkSession(now);
    expireCancelledPairings(now);
  }, 2000);
  sweep.unref();
  return {
    endpoint: address.origin, origin: expectedOrigin, browserKey, clientKey,
    close() {
      if (closing) return closing;
      clearInterval(sweep);
      closing = new Promise((resolve) => {
        // Let paired calls receive their final status before closing any requests still arriving.
        const deadline = setTimeout(() => server.closeAllConnections(), shutdownGrace);
        deadline.unref();
        server.close(() => { clearTimeout(deadline); resolve(); });
      });
      endSession(closingMessage);
      return closing;
    },
  };
}

function loopbackEndpoint(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || url.hostname !== host || !url.port || url.origin !== value) {
    throw new Error('Use the HTTP address of the local review relay.');
  }
  return url.origin;
}

async function mcp(endpoint, client, key) {
  endpoint = loopbackEndpoint(endpoint);
  if (!knownClients.has(client) || !key) throw new Error('Choose a local review client and supply its key.');
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const calls = new Map();
  const clientCancellation = Symbol('MCP client cancellation');
  let supportsStructuredContent = false;
  // Keep workspace credentials on the validated loopback connection, even in a proxied Node process.
  const agent = new Agent({ keepAlive: true });
  const write = (id, value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...value }) + '\n');
  function relay(path, body, signal) {
    const payload = Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const request = httpRequest(endpoint + path, {
        agent, method: 'POST', signal,
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Content-Length': payload.length },
      }, (response) => {
        void readBody(response).then((result) => resolve({ status: response.statusCode, body: result }), reject);
      });
      request.once('error', reject);
      request.end(payload);
    });
  }
  async function handle({ method, params }, controller) {
    if (method === 'initialize') {
      const protocolVersion = protocols.has(params?.protocolVersion) ? params.protocolVersion : '2025-11-25';
      const response = await relay('/client/info', {}, AbortSignal.timeout(2000)).catch(() => null);
      const state = response?.body;
      if (response?.status === 401 && state?.error?.code === 'client-auth') {
        throw new RouteError(-32010, 'client-auth', clientKeyMessage);
      }
      const runId = state?.runId;
      if (response?.status !== 200 || (runId !== null && (typeof runId !== 'string' || !idPattern.test(runId)))) {
        throw new RouteError(-32011, 'relay-unavailable', 'The local review relay could not be reached. Start it and check the configured HTTP address.');
      }
      let instructions = 'Pair a FellowEra browser review and supply the run ID from its Assistant pane.';
      if (runId) {
        const guidance = state.paused === true ?
          'Access was paused when this client connected. After the reader chooses Resume access in FellowEra, use this same connection to read the review brief.' :
          'Review only explicitly granted materials. Read the review brief for the reader’s latest instructions. Submit each verified finding as it is ready and report brief progress when it helps the reader follow the review.';
        instructions = 'Use runId ' + runId + '. ' + guidance;
      }
      supportsStructuredContent = protocolVersion >= '2025-06-18';
      return { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'FellowEra Workspace Review', version: '1.1.0' }, instructions };
    }
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: supportsStructuredContent ? evidenceTools : legacyEvidenceTools };
    if (method !== 'tools/call') throw new RouteError(-32601, 'missing', 'Unsupported MCP method.');
    const includeStructuredContent = supportsStructuredContent;
    try {
      const { status, body } = await relay('/client/call', { client, name: params?.name, input: params?.arguments },
        AbortSignal.any([controller.signal, AbortSignal.timeout(jobLifetime + 2000)]));
      const error = status === 401 && body.error?.code === 'client-auth' ?
        { code: 'client-auth', message: clientKeyMessage } : body.error;
      if (error) return { isError: true, content: [{ type: 'text', text: JSON.stringify(error) }] };
      const value = body.value;
      return {
        content: [{ type: 'text', text: JSON.stringify(value) }],
        ...(includeStructuredContent && value && typeof value === 'object' && !Array.isArray(value) && { structuredContent: value }),
      };
    } catch {
      const code = controller.signal.aborted ? 'cancelled' : 'disconnected';
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code, message: 'The local review call ended.' }) }] };
    }
  }
  for await (const line of input) {
    let request;
    try { request = JSON.parse(line); }
    catch { write(null, { error: { code: -32700, message: 'Invalid JSON.' } }); continue; }
    if (request?.method === 'notifications/cancelled') {
      calls.get(request.params?.requestId)?.abort(clientCancellation);
      continue;
    }
    if (!request || !Object.hasOwn(request, 'id')) continue;
    const controller = request.method === 'tools/call' ? new AbortController() : null;
    if (controller) calls.set(request.id, controller);
    const reply = (value) => {
      // The client has already stopped waiting for an explicitly cancelled request.
      if (controller?.signal.reason !== clientCancellation) write(request.id, value);
    };
    void handle(request, controller).then((result) => reply({ result })).catch((error) => {
      reply({ error: { code: error instanceof RouteError ? error.status : -32603,
        message: error instanceof RouteError ? error.message : 'The review operation failed.' } });
    }).finally(() => {
      if (controller && calls.get(request.id) === controller) calls.delete(request.id);
    });
  }
  for (const controller of calls.values()) controller.abort();
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === 'serve') {
    const pairs = new Map();
    for (let i = 0; i < args.length; i += 2) pairs.set(args[i], args[i + 1]);
    const relay = await startWorkspaceReview({ origin: pairs.get('--origin'), port: Number(pairs.get('--port') ?? 0) });
    const { endpoint, origin, browserKey, clientKey } = relay;
    process.stdout.write(JSON.stringify({ endpoint, origin, browserKey, clientKey }) + '\n');
    process.once('SIGINT', () => void relay.close());
    process.once('SIGTERM', () => void relay.close());
  } else if (mode === 'mcp' && args.length === 2) {
    await mcp(args[0], args[1], process.env.STRATA_REVIEW_CLIENT_KEY);
  } else throw new Error(`Use serve --origin <origin> or mcp <endpoint> <${[...knownClients].join('|')}>.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
}
