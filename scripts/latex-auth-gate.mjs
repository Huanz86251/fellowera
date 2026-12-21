import { createServer, request as requestOrigin } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { authRateClock, authRateMinute, defaultAccountAuthRates, minuteRateBudget, trustedCloudflareAddress } from './latex-account-auth-rate.mjs';
import { clientNetworkKey } from '../src/shared/client-network.js';
import { accountReturnPath } from './latex-account-return.mjs';
import { acceptsLoginRecoveryDocument, loginRecoveryDocument, loginRecoveryDocumentHeaders,
  loginRecoveryLocale, loginRetryDocumentHeaders, loginRetryMessage } from './latex-auth-recovery.mjs';

const hostname = 'api.fellowera.com';
const loginPath = '/api/latex/auth/login';
const callbackPath = '/api/latex/auth/callback';
const linkGooglePath = '/api/latex/auth/google/link';
const routes = new Set([loginPath, callbackPath, linkGooglePath]);
const maxInvitationBody = 1_024;
const loginCookie = '__Host-strata-latex-login=';
const requestFields = ['accept', 'cookie', 'origin', 'sec-fetch-dest', 'content-type',
  'access-control-request-method', 'access-control-request-headers'];
const responseFields = ['location', 'set-cookie', 'content-type', 'content-length', 'content-security-policy',
  'retry-after', 'referrer-policy', 'x-content-type-options', 'x-robots-tag', 'vary', 'access-control-allow-origin',
  'access-control-allow-credentials', 'access-control-allow-methods', 'access-control-allow-headers',
  'access-control-expose-headers', 'access-control-max-age'];
const gateHeaders = {
  'cache-control': 'private, no-store',
  'connection': 'close',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};

function reply(response, status, headers = {}, body = '') {
  response.writeHead(status, { ...gateHeaders, 'content-length': Buffer.byteLength(body), ...headers });
  response.end(body);
}

function signInRecovery(request, response, siteOrigin, loginStart, reason, retryAfter = 0) {
  const limited = reason === 'busy';
  const status = limited ? 429 : reason === 'closed' ? 503 : 502;
  const query = new URLSearchParams(loginStart ? request.url.slice(loginPath.length) : '');
  const languages = query.getAll('lang');
  const retryHeaders = limited ? { 'retry-after': String(retryAfter) } : {};
  if (request.method !== 'GET' || !acceptsLoginRecoveryDocument(request)) {
    if (!limited) return reply(response, status);
    return reply(response, status, { ...retryHeaders, 'content-type': 'text/plain; charset=utf-8' },
      loginRetryMessage(languages[0], retryAfter));
  }

  const locales = query.getAll('locale');
  const locale = loginRecoveryLocale(languages.length === 1 ? languages[0] : undefined,
    languages.length === 1 && locales.length === 1 ? locales[0] : undefined);
  const returns = query.getAll('return');
  const returnPath = returns.length === 1 ? accountReturnPath(returns[0]) : null;
  const destination = new URL(returnPath ?? '/latex-pilot/', siteOrigin);
  if (!returnPath) {
    destination.searchParams.set('lang', locale.id);
    if (limited) destination.searchParams.set('view', 'account');
  }
  const recoveryHeaders = limited ? loginRetryDocumentHeaders : loginRecoveryDocumentHeaders;
  return reply(response, status, { ...retryHeaders, ...recoveryHeaders }, loginRecoveryDocument({
    locale, reason, seconds: limited ? retryAfter : undefined,
    destination: destination.href, back: returnPath ? 'fellowEra' : limited ? 'projects' : 'workbench',
  }));
}

function selectHeaders(headers, fields) {
  const hopFields = new Set((headers.connection ?? '').toLowerCase().split(',').map((name) => name.trim()));
  return Object.fromEntries(fields.filter((name) => headers[name] !== undefined && !hopFields.has(name))
    .map((name) => [name, headers[name]]));
}

function forward(request, response, port, body, clientAddress, reportUnavailable = () => reply(response, 502)) {
  function unavailable() {
    if (response.destroyed || response.writableEnded) return;
    if (response.headersSent) response.destroy();
    else reportUnavailable();
  }

  const origin = requestOrigin({
    hostname: '127.0.0.1', port, method: request.method, path: request.url, agent: false,
    headers: { host: hostname, ...selectHeaders(request.headers, requestFields),
      ...(clientAddress && { 'cf-connecting-ip': clientAddress }), ...(body && { 'content-length': body.byteLength }) },
    signal: AbortSignal.timeout(20_000),
  }, (result) => {
    result.once('error', unavailable);
    response.writeHead(result.statusCode, { ...gateHeaders, ...selectHeaders(result.headers, responseFields) });
    result.pipe(response);
  });
  origin.once('error', unavailable);
  response.once('close', () => origin.destroy());
  origin.end(body);
}

function invitationCallback(request) {
  // This is only an ingress selector. SQLite authenticates the exact token, state and invitation.
  const cookies = (request.headers.cookie ?? '').split(';').map(cookie => cookie.trim()).filter(cookie => cookie.startsWith(loginCookie));
  return cookies.length === 1 && /^invite\.[A-Za-z0-9_-]{43}$/u.test(cookies[0].slice(loginCookie.length));
}

async function readInvitationBody(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxInvitationBody) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

export function createLatexAuthGate({
  loginEnabled = false, maxLoginStartsPerMinute = 60, now = Date.now, upstreamPort = 4191,
  openUntil, monotonicNow = () => performance.now(), invitationLoginEnabled = false, siteOrigin = 'https://fellowera.com',
  maxActiveInvitationStarts = 8, invitationBodyTimeoutMs = 5_000,
  maxLoginStartsPerIp = defaultAccountAuthRates.loginPerIp, trustCloudflareAuthAddress = false,
  rateNow = now === Date.now ? authRateClock(now, monotonicNow) : now,
} = {}) {
  const site = typeof siteOrigin === 'string' && URL.parse(siteOrigin);
  if (typeof loginEnabled !== 'boolean' || typeof invitationLoginEnabled !== 'boolean' || !site ||
      site.protocol !== 'https:' || siteOrigin !== site.origin ||
      !Number.isSafeInteger(maxLoginStartsPerMinute) || maxLoginStartsPerMinute < 1 ||
      !Number.isSafeInteger(maxLoginStartsPerIp) || maxLoginStartsPerIp < 1 ||
      typeof trustCloudflareAuthAddress !== 'boolean' || typeof rateNow !== 'function' ||
      !Number.isSafeInteger(maxActiveInvitationStarts) || maxActiveInvitationStarts < 1 ||
      !Number.isSafeInteger(invitationBodyTimeoutMs) || invitationBodyTimeoutMs < 1 ||
      typeof now !== 'function' || typeof monotonicNow !== 'function' ||
      !Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65_535) {
    throw new TypeError('The LaTeX auth gate requires a boolean switch, a positive login limit, clocks and a loopback port.');
  }
  if (openUntil !== undefined && (!Number.isSafeInteger(openUntil) || openUntil <= 0)) {
    throw new TypeError('The LaTeX auth gate deadline must be a positive Unix timestamp in milliseconds.');
  }

  let loginOpen = loginEnabled;
  let monotonicDeadline;
  if (loginOpen && openUntil !== undefined) {
    const started = monotonicNow();
    const remaining = openUntil - now();
    loginOpen = remaining > 0;
    monotonicDeadline = started + remaining;
  }
  const startupLimits = Object.freeze({
    loginEnabled,
    loginOpenAtStartup: loginOpen,
    loginOpenUntilEpochMs: openUntil ?? null,
    googleLoginStartsPerMinute: maxLoginStartsPerMinute,
    googleLoginStartsPerIp: maxLoginStartsPerIp,
    trustCloudflareAuthAddress,
    invitationLoginEnabled,
    invitation: Object.freeze({
      concurrentStarts: maxActiveInvitationStarts,
      requestBodyBytes: maxInvitationBody,
      requestBodyTimeoutMs: invitationBodyTimeoutMs,
    }),
  });

  let loginBudget;
  const sources = new Map();
  let activeInvitationStarts = 0;
  function loginRetryAfter(address) {
    const time = rateNow();
    const budget = minuteRateBudget(loginBudget, time, maxLoginStartsPerMinute);
    if (budget.minute !== loginBudget?.minute) sources.clear();
    const count = sources.get(address) ?? 0;
    if (budget.retryAfterSeconds || count >= maxLoginStartsPerIp) {
      return Math.ceil(((budget.minute + 1) * authRateMinute - time) / 1000);
    }
    loginBudget = { minute: budget.minute, starts: budget.starts + 1 };
    sources.set(address, count + 1);
    return 0;
  }

  async function forwardInvitation(request, response, clientAddress) {
    if (request.headers.origin !== siteOrigin) return reply(response, 403);
    if (request.method === 'OPTIONS') {
      if (request.headers['access-control-request-method'] !== 'POST') return reply(response, 403);
      return forward(request, response, upstreamPort, undefined, clientAddress);
    }
    const cors = { 'access-control-allow-origin': siteOrigin, 'access-control-allow-credentials': 'true', vary: 'Origin' };
    const type = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    if (type !== 'application/json') return reply(response, 415, cors);
    if (Number(request.headers['content-length']) > maxInvitationBody) return reply(response, 413, cors);
    // Only the account transaction counts verified invitation starts. Here we bound transport work.
    if (activeInvitationStarts >= maxActiveInvitationStarts) {
      return reply(response, 503, { ...cors, 'retry-after': '1', 'access-control-expose-headers': 'Retry-After' });
    }
    activeInvitationStarts++;
    response.once('close', () => { activeInvitationStarts--; });
    const deadline = setTimeout(() => {
      if (!response.destroyed && !response.writableEnded) reply(response, 408, cors);
    }, invitationBodyTimeoutMs);
    deadline.unref();
    if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
    try {
      const body = await readInvitationBody(request);
      if (response.destroyed || response.writableEnded) return;
      if (!body) return reply(response, 413, cors);
      forward(request, response, upstreamPort, body, clientAddress);
    } catch {
      if (!response.destroyed && !response.writableEnded) reply(response, 400, cors);
    } finally { clearTimeout(deadline); }
  }

  function handle(request, response) {
    const [path] = request.url.split('?', 1);
    if (request.headers.host !== hostname || !routes.has(path)) return reply(response, 404);
    const loginStart = path === loginPath && request.method === 'GET';
    const time = loginOpen && openUntil !== undefined ? now() : undefined;
    const clientAddress = trustedCloudflareAddress(request, trustCloudflareAuthAddress);
    // Once either clock reaches the deadline, a later clock correction cannot reopen this process.
    if (loginOpen && openUntil !== undefined) loginOpen = time < openUntil && monotonicNow() < monotonicDeadline;
    if (invitationLoginEnabled && request.url === loginPath && ['OPTIONS', 'POST'].includes(request.method)) {
      return void forwardInvitation(request, response, clientAddress);
    }
    if (path === linkGooglePath) {
      if (request.url !== path) return reply(response, 404);
      if (!['OPTIONS', 'POST'].includes(request.method)) return reply(response, 405, { allow: 'POST' });
      if (!loginOpen && request.method === 'POST') {
        if (request.headers.origin !== siteOrigin) return reply(response, 403);
        return reply(response, 503, { 'access-control-allow-origin': siteOrigin, 'access-control-allow-credentials': 'true', vary: 'Origin' });
      }
      return void forwardInvitation(request, response, clientAddress);
    }
    if (!loginOpen && !(invitationLoginEnabled && path === callbackPath && request.method === 'GET' && invitationCallback(request))) {
      return signInRecovery(request, response, siteOrigin, loginStart, 'closed');
    }
    if (request.method !== 'GET') return reply(response, 405, { allow: 'GET' });
    // Count peers locally when the trusted proxy address is absent. Forward only verified addresses.
    const retryAfter = loginStart ? loginRetryAfter(clientNetworkKey(clientAddress ?? request.socket.remoteAddress) ?? 'unknown') : 0;
    if (retryAfter > 0) return signInRecovery(request, response, siteOrigin, loginStart, 'busy', retryAfter);
    forward(request, response, upstreamPort, undefined, clientAddress,
      () => signInRecovery(request, response, siteOrigin, loginStart, 'unavailable'));
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, handle);
  server.maxConnections = 1024;
  server.on('checkContinue', handle);
  server.startupLimits = startupLimits;
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const reportOnly = process.argv[2] === '--report-limits';
  if (reportOnly && process.argv.length !== 3) throw new TypeError('Run --report-limits without arguments.');
  const open = process.env.STRATA_LATEX_AUTH_GATE_OPEN ?? '0';
  const invitations = process.env.STRATA_LATEX_AUTH_GATE_INVITATIONS ?? '0';
  const starts = process.env.STRATA_LATEX_AUTH_GATE_LOGIN_STARTS_PER_MINUTE;
  const startsPerIp = process.env.STRATA_LATEX_ACCOUNT_LOGIN_STARTS_PER_IP;
  const trustAuth = process.env.FELLOWERA_LATEX_AUTH_TRUST_CLOUDFLARE_IP ?? '0';
  if (trustAuth !== '0' && trustAuth !== '1') throw new TypeError('FELLOWERA_LATEX_AUTH_TRUST_CLOUDFLARE_IP must be 0 or 1.');
  const cutoff = process.env.STRATA_LATEX_AUTH_GATE_OPEN_UNTIL;
  if (open !== '0' && open !== '1') throw new TypeError('STRATA_LATEX_AUTH_GATE_OPEN must be 0 or 1.');
  if (invitations !== '0' && invitations !== '1') throw new TypeError('STRATA_LATEX_AUTH_GATE_INVITATIONS must be 0 or 1.');
  if (starts !== undefined && !/^\d+$/u.test(starts)) {
    throw new TypeError('STRATA_LATEX_AUTH_GATE_LOGIN_STARTS_PER_MINUTE must be a positive integer.');
  }
  let openUntil;
  if (cutoff !== undefined) {
    openUntil = Date.parse(cutoff);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u.test(cutoff) || !Number.isSafeInteger(openUntil) || openUntil <= 0 ||
        new Date(openUntil).toISOString() !== cutoff.slice(0, -1) + '.000Z') {
      throw new TypeError('STRATA_LATEX_AUTH_GATE_OPEN_UNTIL must be a UTC deadline in YYYY-MM-DDTHH:mm:ssZ format after the Unix epoch.');
    }
  }
  const server = createLatexAuthGate({ loginEnabled: open === '1', invitationLoginEnabled: invitations === '1',
    maxLoginStartsPerMinute: starts === undefined ? undefined : Number(starts), openUntil,
    siteOrigin: process.env.STRATA_LATEX_ACCOUNT_ORIGIN,
    ...(startsPerIp !== undefined && { maxLoginStartsPerIp: Number(startsPerIp) }),
    trustCloudflareAuthAddress: trustAuth === '1' });
  const report = source => console.log(JSON.stringify({ event: 'latex-auth-gate-limits', source, ...server.startupLimits }));
  if (reportOnly) report('launch-environment');
  else server.listen(4192, '127.0.0.1', () => report('started-listener'));
}
