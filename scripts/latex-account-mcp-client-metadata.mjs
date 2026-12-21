import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP, SocketAddress } from 'node:net';
import { checkServerIdentity } from 'node:tls';
import { parseJson } from '../src/data/json.js';
import { validMcpRedirect } from './latex-account-mcp-authorization.mjs';
import { CLIENT_ASSERTION_ALGORITHMS } from './latex-account-mcp-client-assertion.mjs';

const documentLimit = 32 * 1024;
const requestLifetime = 4_000;
const maxCacheEntries = 128;
const maxInFlight = 4;
const fetchBudget = 90;
const sourceBudget = 18;
const hostBudget = 30;
const failureBackoff = 5_000;
const jwksRefreshInterval = 30_000;
const maxCacheAge = 5 * 60_000;
const defaultCacheAge = 60_000;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const networkFailures = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ERR_STREAM_PREMATURE_CLOSE']);
const ipv4 = new BlockList();
const ipv6 = new BlockList();
const globalIPv6 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.31.196.0', 24], ['192.52.193.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['192.175.48.0', 24], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) ipv4.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['2620:4f:8000::', 48], ['3fff::', 20]]) {
  ipv6.addSubnet(address, prefix, 'ipv6');
}
globalIPv6.addSubnet('2000::', 3, 'ipv6');

function fail(code = 'mcp-client-metadata-invalid') {
  throw Object.assign(new Error('MCP client metadata could not be verified.'), { code });
}

function publicAddress(address) {
  const family = isIP(address);
  if (family === 4 && !ipv4.check(address, 'ipv4')) return 4;
  if (family === 6 && !address.includes('%') && globalIPv6.check(address, 'ipv6') && !ipv6.check(address, 'ipv6')) return 6;
  return 0;
}

function targetUrl(value, clientIdentifier) {
  if (typeof value !== 'string' || value.length > 2048 || /[^\x21-\x7e]|[<>"{}^|\\]|%(?![\da-f]{2})/iu.test(value)) fail();
  const parts = /^https:\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?$/iu.exec(value);
  if (!parts || parts[1].includes('@') || !URL.canParse(value)) fail();
  const [, , path = '/', query = ''] = parts;
  if ((clientIdentifier && path === '/') || path.split('/').some(part => /^(?:\.|%2e){1,2}$/iu.test(part))) fail();
  const url = new URL(value);
  const hostname = url.hostname.replace(/^\[|\]$/gu, '');
  const literal = isIP(hostname);
  if (url.port === '0' ||
      (literal ? !publicAddress(hostname) : !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.?$/iu.test(hostname))) fail();
  return { hostname, literal, host: url.host, port: url.port === '' ? 443 : Number(url.port), path: path + query };
}

export function validLatexMcpMetadataClientId(value) {
  try {
    targetUrl(value, true);
    return true;
  } catch (error) {
    if (error.code !== 'mcp-client-metadata-invalid') throw error;
    return false;
  }
}

async function resolveAddresses(host, signal) {
  const resolver = new Resolver({ timeout: 1_250, tries: 2 });
  const cancel = () => resolver.cancel();
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const answers = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
    signal.throwIfAborted();
    return answers.flatMap(result => {
      if (result.status === 'fulfilled') return result.value;
      if (['ENODATA', 'ENOTFOUND'].includes(result.reason.code)) return [];
      fail('mcp-client-metadata-unavailable');
    });
  } finally { signal.removeEventListener('abort', cancel); }
}

function pinnedAddress(address) {
  const family = publicAddress(address);
  if (!family) fail();
  return new SocketAddress({ address, family: family === 4 ? 'ipv4' : 'ipv6' }).address;
}

function requestPinned(target, address, signal) {
  const host = pinnedAddress(address);
  return new Promise((resolve, reject) => {
    const outgoing = request({
      hostname: host, port: target.port, path: target.path, method: 'GET', signal, agent: false,
      ...(target.literal ? {} : { servername: target.hostname }),
      rejectUnauthorized: true, checkServerIdentity: (_, cert) => checkServerIdentity(target.hostname, cert),
      maxHeaderSize: 16 * 1024, joinDuplicateHeaders: true,
      headers: { Host: target.host, Accept: 'application/json', 'Accept-Encoding': 'identity' },
    }, reply => resolve({ statusCode: reply.statusCode, headers: reply.headers, body: reply }));
    outgoing.on('error', reject);
    outgoing.on('socket', socket => {
      socket.once('connect', () => {
        try { if (pinnedAddress(socket.remoteAddress) !== host) outgoing.destroy(new Error('Metadata peer changed.')); }
        catch (error) { outgoing.destroy(error); }
      });
    });
    outgoing.end();
  });
}

function cacheAge(headers) {
  const directives = String(headers['cache-control'] ?? '').toLowerCase().split(',').map(value => value.trim());
  if (directives.some(value => /^(?:no-store|no-cache|private)(?:=|$)/u.test(value))) return 0;
  const maxAge = directives.find(value => /^s-maxage=/u.test(value)) ?? directives.find(value => /^max-age=/u.test(value));
  const seconds = maxAge === undefined ? defaultCacheAge / 1000 : /=(?:"(\d+)"|(\d+))$/u.exec(maxAge)?.slice(1).find(Boolean);
  const age = headers.age ?? '0';
  if (seconds === undefined || !/^\d+$/u.test(age)) return 0;
  return Math.max(0, Math.min(maxCacheAge, (Number(seconds) - Number(age)) * 1_000));
}

async function jsonResponse({ statusCode, headers = {}, body }, signal) {
  try {
    if (statusCode === 429 || (statusCode >= 500 && statusCode <= 599)) fail('mcp-client-metadata-unavailable');
    const media = String(headers['content-type'] ?? '').split(';', 1)[0].trim();
    const length = headers['content-length'];
    if (statusCode !== 200 || !/^application\/(?:json|[\w.+-]+\+json)$/iu.test(media) ||
        (headers['content-encoding'] && headers['content-encoding'] !== 'identity') ||
        (length !== undefined && (!/^\d+$/u.test(length) || Number(length) > documentLimit))) fail();
    let bytes = 0;
    const chunks = [];
    for await (const chunk of body) {
      signal.throwIfAborted();
      bytes += chunk.byteLength;
      if (bytes > documentLimit) fail();
      chunks.push(chunk);
    }
    if (length !== undefined && bytes !== Number(length)) fail();
    const value = parseJson(utf8.decode(Buffer.concat(chunks, bytes)), () => fail());
    return { value, age: cacheAge(headers) };
  } finally { body?.destroy?.(); }
}

function values(input, { limit = 16, size = 128 } = {}) {
  if (!Array.isArray(input) || !input.length || input.length > limit || new Set(input).size !== input.length ||
      input.some(value => typeof value !== 'string' || !value.length || value.length > size || /[^\x21-\x7e]/u.test(value))) fail();
  return input;
}

function publicKeys(jwks) {
  if (!Array.isArray(jwks?.keys) || !jwks.keys.length || jwks.keys.length > 24 || jwks.keys.some(key =>
    !key || Array.isArray(key) || typeof key.kty !== 'string' || ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'].some(part => Object.hasOwn(key, part)))) fail();
  return jwks;
}

function clientProfile(document, clientId) {
  if (typeof document?.client_id !== 'string') fail();
  if (document.client_id !== clientId) fail('mcp-client-metadata-id-mismatch');
  if (typeof document.client_name !== 'string' || !document.client_name.trim() ||
      document.client_name.length > 120 || !document.client_name.isWellFormed() || /[\p{Cc}\p{Cf}]/u.test(document.client_name) ||
      ['client_secret', 'client_secret_expires_at', 'software_statement'].some(key => Object.hasOwn(document, key))) fail();
  const preferred = document.token_endpoint_auth_method;
  const methods = values(Object.hasOwn(document, 'token_endpoint_auth_methods_supported')
    ? document.token_endpoint_auth_methods_supported : [preferred === undefined ? 'none' : preferred]);
  if ((preferred !== undefined && !methods.includes(preferred)) || methods.some(method => method.startsWith('client_secret'))) fail();
  // A singular preference does not exclude another method in the published list.
  const authMethods = ['private_key_jwt', 'none'].filter(method => methods.includes(method));
  const [authMethod] = authMethods;
  const grantTypes = values(Object.hasOwn(document, 'grant_types') ? document.grant_types : ['authorization_code']);
  const responseTypes = values(Object.hasOwn(document, 'response_types') ? document.response_types : ['code']);
  const redirects = values(document.redirect_uris, { size: 2048 });
  if (!authMethod || !grantTypes.includes('authorization_code') || !responseTypes.includes('code') ||
      redirects.some(uri => !URL.canParse(uri) || uri.includes('#') || new URL(uri).username || new URL(uri).password)) fail();
  const redirectUris = new Set(redirects.filter(uri => validMcpRedirect(uri, true, false)));
  if (!redirectUris.size) fail();
  const jwksUri = document.jwks_uri;
  if (jwksUri !== undefined) targetUrl(jwksUri, false);
  const jwks = document.jwks === undefined ? undefined : publicKeys(document.jwks);
  const signingAlg = document.token_endpoint_auth_signing_alg;
  if ((jwksUri !== undefined && jwks !== undefined) || (authMethod === 'private_key_jwt' &&
      ((!jwks && !jwksUri) || (signingAlg !== undefined && !CLIENT_ASSERTION_ALGORITHMS.includes(signingAlg))))) fail();
  return { clientId, name: document.client_name.trim(), redirectUris, authMethod, authMethods,
    canRefresh: grantTypes.includes('refresh_token'), jwksUri, jwks, signingAlg };
}

export function createLatexMcpClientMetadata({ resolve = resolveAddresses, dial = requestPinned, now = () => performance.now() } = {}) {
  const cache = new Map();
  const inFlight = new Map();
  const nextRefresh = new Map();
  const failures = new Map();
  // Only admitted work enters these maps, so neither can exceed fetchBudget.
  const sources = new Map();
  const hosts = new Map();
  let windowStart = -Infinity;
  let starts = 0;

  async function connect(target, addresses, signal) {
    const first = addresses[0];
    const alternate = addresses.find(address => isIP(address) !== isIP(first)) ?? addresses[1];
    try { return await dial(target, pinnedAddress(first), signal); }
    catch (error) {
      signal.throwIfAborted();
      if (!alternate || !networkFailures.has(error?.code)) throw error;
      return dial(target, pinnedAddress(alternate), signal);
    }
  }

  async function fetchDocument(target, signal) {
    try {
      const addresses = target.literal ? [target.hostname] : await resolve(target.hostname, signal);
      signal.throwIfAborted();
      if (!Array.isArray(addresses) || !addresses.length || addresses.length > 32 || addresses.some(address => !publicAddress(address))) fail();
      return await jsonResponse(await connect(target, addresses, signal), signal);
    } catch (error) {
      if (typeof error?.code === 'string' && error.code.startsWith('mcp-client-metadata-')) throw error;
      if (signal.aborted || networkFailures.has(error?.code)) {
        fail('mcp-client-metadata-unavailable');
      }
      fail();
    }
  }

  async function get(value, kind, validate, refresh, source = 'unknown') {
    const target = targetUrl(value, kind === 'client');
    const key = kind + ' ' + value;
    const current = now();
    const known = cache.get(key);
    if (!refresh && known?.until > current) {
      cache.delete(key);
      cache.set(key, known);
      return known.value;
    }
    if (inFlight.has(key)) return inFlight.get(key).work;
    if (refresh && nextRefresh.get(key) > current) {
      if (known?.until > current) return known.value;
      fail('mcp-client-metadata-unavailable');
    }
    const failure = failures.get(key);
    if (failure?.until > current) fail(failure.code);
    failures.delete(key);
    if (current - windowStart >= 60_000) {
      windowStart = current;
      starts = 0;
      sources.clear();
      hosts.clear();
    }
    const host = target.hostname.replace(/\.$/u, '');
    const fromSource = sources.get(source) ?? 0;
    const toHost = hosts.get(host) ?? 0;
    // Check before DNS. Cache hits and joins require no outbound work.
    const active = [...inFlight.values()];
    if (active.length >= maxInFlight || starts >= fetchBudget || fromSource >= sourceBudget || toHost >= hostBudget ||
        active.filter(item => item.source === source).length >= 2 ||
        active.filter(item => item.host === host).length >= 2) fail('mcp-client-metadata-unavailable');
    sources.set(source, fromSource + 1);
    hosts.set(host, toHost + 1);
    starts++;
    if (refresh) {
      nextRefresh.delete(key);
      nextRefresh.set(key, current + jwksRefreshInterval);
      if (nextRefresh.size > maxCacheEntries) nextRefresh.delete(nextRefresh.keys().next().value);
    }
    const signal = AbortSignal.timeout(requestLifetime);
    let expire;
    const timeout = new Promise((_, reject) => {
      expire = () => reject(Object.assign(new Error('MCP client metadata deadline.'), { code: 'mcp-client-metadata-unavailable' }));
      signal.addEventListener('abort', expire, { once: true });
    });
    const opened = Promise.race([fetchDocument(target, signal), timeout]).then(({ value: json, age }) => {
      const validated = validate(json);
      cache.delete(key);
      if (age > 0) {
        cache.set(key, { value: validated, until: now() + age });
        if (cache.size > maxCacheEntries) cache.delete(cache.keys().next().value);
      }
      return validated;
    }).catch(error => {
      // Store only the sanitized result class, never the document or error message.
      failures.set(key, { code: error.code, until: now() + failureBackoff });
      if (failures.size > maxCacheEntries) failures.delete(failures.keys().next().value);
      if (refresh && error.code !== 'mcp-client-metadata-unavailable') cache.delete(key);
      throw error;
    }).finally(() => {
      signal.removeEventListener('abort', expire);
      inFlight.delete(key);
    });
    inFlight.set(key, { work: opened, source, host });
    return opened;
  }

  return {
    client: (value, { source } = {}) => get(value, 'client', json => clientProfile(json, value), false, source),
    jwks: (value, { refresh = false, source } = {}) => get(value, 'jwks', publicKeys, refresh, source),
  };
}
