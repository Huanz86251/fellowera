import { clientNetworkKey } from '../src/shared/client-network.js';
export const runtimeRateWindow = 60;
export const runtimeRequestLimit = 30;
export const runtimeObjectVersionHeader = 'X-FellowEra-Runtime-Object-Version';
const runtimeRetrySeconds = 5;

export function isPublicRuntimePath(path) {
  return /^latex\/runtime\/releases\/[a-z0-9-]+\/(?:wasm\/[a-z0-9-]+\.wasm|[a-z0-9-]+\.(?:data\.gz|raw))$/.test(path);
}

// A pilot URL aliases a public runtime path. R2 continues to use the public path as its key.
export function latexPilotRuntimePath(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || !isPublicRuntimePath(path.slice(1))) {
    throw new TypeError('A public runtime URL path is required for a LaTeX pilot alias.');
  }
  return '/latex-pilot' + path.slice('/latex'.length);
}

export function isBusyTexWasm(path) {
  return isPublicRuntimePath(path) && path.endsWith('/wasm/busytex.wasm');
}

export function runtimeBrotliPath(path, sha256) {
  return path + '.' + sha256 + '.br';
}

export function validRuntimeBrotli({ path, bytes, brotli }) {
  return brotli === undefined || Boolean(brotli && isBusyTexWasm(path) && Number.isSafeInteger(brotli.bytes) &&
    brotli.bytes > 0 && brotli.bytes < bytes && /^[a-f0-9]{64}$/u.test(brotli.sha256));
}

function acceptsEncoding(request, encoding) {
  const clientEncoding = request.cf?.clientAcceptEncoding;
  const offered = clientEncoding === undefined ? request.headers.get('Accept-Encoding') : clientEncoding;
  const weights = new Map();
  for (const token of (offered ?? '').toLowerCase().split(',')) {
    const coding = /^\s*(br|gzip|identity|\*)(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/u.exec(token);
    if (coding) weights.set(coding[1], Number(coding[2] ?? 1));
  }
  const wildcard = weights.get('*');
  const quality = weights.get(encoding) ?? wildcard ?? 0;
  const identity = weights.get('identity') ?? (wildcard === 0 ? 0 : 1);
  return quality > 0 && quality >= identity;
}

function contentType(path) {
  if (path.endsWith('.wasm')) return 'application/wasm';
  if (path.endsWith('.gz')) return 'application/gzip';
  return 'application/octet-stream';
}

function byteRange(header, size) {
  // Support one contiguous range. Other range units and multipart requests can use the full response.
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header?.trim() ?? '');
  if (!match || (!match[1] && !match[2])) return undefined;
  const offset = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return offset > end ? null : { offset, length: end - offset + 1 };
}

function runtimeUnavailable() {
  return new Response(null, {
    status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(runtimeRetrySeconds) },
  });
}

async function serveRuntime(request, env, entry) {
  const { path } = entry;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  // For public requests Cloudflare supplies this client address at the edge.
  const key = request.headers.get('CF-Connecting-IP') || 'unknown-client';
  let allowed;
  try { ({ success: allowed } = await env.TEX_RATE_LIMIT.limit({ key })); }
  catch { return runtimeUnavailable(); }
  if (!allowed) {
    return new Response(null, {
      status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(runtimeRateWindow) },
    });
  }
  const head = request.method === 'HEAD';
  const rangeHeader = request.headers.get('range');
  // Every Range request selects the original bytes, including a full response after a stale If-Range.
  const brotli = entry.brotli && rangeHeader === null && acceptsEncoding(request, 'br');
  const { bytes, sha256 } = brotli ? entry.brotli : entry;
  const objectPath = brotli ? runtimeBrotliPath(path, sha256) : path;
  const etag = '"sha256-' + sha256 + '"';
  const ifRange = request.headers.get('if-range');
  const cacheTags = request.headers.get('if-none-match')?.split(',').map((tag) => tag.trim().replace(/^W\//, ''));
  const currentTag = cacheTags?.includes('*') || cacheTags?.includes(etag);
  const range = !head && (!ifRange || ifRange === etag) ? byteRange(rangeHeader, bytes) : undefined;
  const metadataOnly = head || currentTag || range === null;
  const bucket = env.TEX_RUNTIME;
  let object;
  try { object = metadataOnly ? await bucket.head(objectPath) : await bucket.get(objectPath, range && { range }); }
  catch { return runtimeUnavailable(); }
  if (!object) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const delivered = object.range;
  const wrongRange = delivered ?
    delivered.offset !== (range?.offset ?? 0) || delivered.length !== (range?.length ?? bytes) : Boolean(range);
  if (object.size !== bytes || (!metadataOnly && (!object.body || wrongRange))) {
    try { await object.body?.cancel?.(); }
    catch { /* A failed cleanup leaves the rejection response unchanged. */ }
    return new Response(null, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }

  const headers = new Headers({
    'Accept-Ranges': brotli ? 'none' : 'bytes',
    'Cache-Control': 'public, max-age=31536000, immutable, no-transform',
    'Content-Type': contentType(path),
    'X-Content-Type-Options': 'nosniff',
    ETag: etag,
  });
  if (entry.brotli) headers.set('Vary', 'Accept-Encoding, Range');
  // Prevent automatic encoding of both the original Wasm and the precompressed body.
  if (path.endsWith('.wasm')) headers.set('Content-Encoding', brotli ? 'br' : 'identity');
  if (currentTag) return new Response(null, { status: 304, headers });
  if (range === null) {
    headers.set('Content-Range', 'bytes */' + bytes);
    return new Response(null, { status: 416, headers });
  }
  // The public ETag comes from the release manifest. Use R2's separate write identity for readback.
  if (typeof object.version === 'string' && object.version.length > 0 && object.version.length <= 256) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(object.version));
    headers.set(runtimeObjectVersionHeader, Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(''));
  }
  headers.set('Content-Length', String(range?.length ?? bytes));
  if (brotli) headers.set('X-Strata-Decoded-Length', String(entry.bytes));
  if (range) headers.set('Content-Range', 'bytes ' + range.offset + '-' + (range.offset + range.length - 1) + '/' + bytes);
  return new Response(head ? null : object.body, { status: range ? 206 : 200, headers, ...(brotli && { encodeBody: 'manual' }) });
}

const publicOrigin = 'https://fellowera.com';
const activityPath = '/_activity/start';

// Only these labels can enter Analytics Engine. Never store referrer hosts, paths or search terms.
export function publicReferral(referrer) {
  if (!referrer) return 'direct';
  try {
    const url = new URL(referrer);
    if (url.origin === publicOrigin) return 'internal';
    if (/^(?:www\.)?google\.(?:com|[a-z]{2}|(?:com|co)\.[a-z]{2})$/u.test(url.hostname)) return 'google';
    if (/^(?:www\.)?bing\.com$/u.test(url.hostname)) return 'bing';
  } catch { /* An unparsable referrer provides no source detail. */ }
  return 'other';
}

function isReleaseTestAddress(address, prefix) {
  if (!address || typeof prefix !== 'string') return false;
  const ipv4 = address.replace(/^::ffff:/iu, '');
  const octets = ipv4.split('.');
  return octets.length === 4 && octets.every(value => /^(?:0|[1-9]\d{0,2})$/u.test(value) && Number(value) <= 255) &&
    ipv4.slice(0, ipv4.lastIndexOf('.') + 1) === prefix;
}

export function publicActivityAllowed(request, releaseTestPrefix) {
  const url = new URL(request.url);
  const headers = request.headers;
  if (url.origin !== publicOrigin || url.search || url.hash || headers.has('Cookie') || headers.has('Authorization') ||
      headers.get('DNT') === '1' || headers.get('Sec-GPC') === '1' || headers.has('Purpose') ||
      headers.has('Sec-Purpose') || headers.has('X-Moz') || request.cf?.botManagement?.verifiedBot) return false;
  // Exclude the release verification network at the edge. No client address enters the data point.
  if (isReleaseTestAddress(headers.get('CF-Connecting-IP'), releaseTestPrefix)) return false;
  const agent = headers.get('User-Agent') ?? '';
  return /^Mozilla\/5\.0 /u.test(agent) && /(?:Chrome|Safari|Firefox|FxiOS|CriOS|Edg)\//u.test(agent) &&
    !/bot|crawl|spider|slurp|headless|curl|wget|preview|lighthouse|pagespeed|playwright|puppeteer|selenium|automation|release|readback|fellowera|strata|synthetic|monitor/iu.test(agent);
}

function writeActivity(dataset, page, event, source) {
  const [tool, locale] = page;
  // Workers Analytics Engine writes synchronously and flushes outside the request.
  dataset.writeDataPoint({ indexes: [tool], blobs: [event, locale, source], doubles: [1] });
}

async function countStart(request, env, catalog) {
  const headers = request.headers;
  const page = catalog.get(headers.get('X-FellowEra-Page'));
  const event = headers.get('X-FellowEra-Start');
  const view = event === 'view' && page && page[0] !== 'home';
  const referral = headers.get('X-FellowEra-Source');
  if (!page || (view ? !['google', 'bing', 'other', 'internal', 'direct'].includes(referral) :
      referral !== null || (event !== 'file_select' && event !== 'workbench_open')) ||
      headers.get('Origin') !== publicOrigin || headers.get('Sec-Fetch-Site') !== 'same-origin' ||
      headers.get('Sec-Fetch-Mode') !== 'same-origin' || headers.get('Sec-Fetch-Dest') !== 'empty' ||
      headers.has('Referer') || headers.has('Content-Type') || headers.has('Transfer-Encoding') ||
      (headers.has('Content-Length') ? headers.get('Content-Length') !== '0' : request.body !== null)) return;
  // Use a separate key space. Activity can never consume feedback slots.
  // No key is written to Analytics Engine or retained with the event.
  const network = clientNetworkKey(headers.get('CF-Connecting-IP'));
  if (!network || !env.FEEDBACK_RATE_LIMIT) return;
  const bytes = new TextEncoder().encode(Math.floor(Date.now() / 86400000) + ':' + network);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const key = (view ? 'view:' : 'activity:') + Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
  if ((await env.FEEDBACK_RATE_LIMIT.limit({ key })).success) writeActivity(env.SITE_EVENTS, page, event, view ? referral : 'none');
}

function publicHtmlResponse(request, asset, env, page) {
  const head = request.method === 'HEAD';
  const unchanged = asset.status === 304;
  if ((!head && request.method !== 'GET') || (!unchanged && (asset.status !== 200 ||
      !/^text\/html(?:;|$)/iu.test(asset.headers.get('Content-Type') ?? ''))) ||
      asset.headers.has('Content-Disposition') || asset.headers.has('Content-Range')) return asset;

  const headers = new Headers(asset.headers);
  const range = request.headers.has('Range');
  const varies = (headers.get('Vary') ?? '').toLowerCase().split(',').map(value => value.trim());
  for (const name of ['Accept-Encoding', 'Range']) {
    if (!varies.includes('*') && !varies.includes(name.toLowerCase())) headers.append('Vary', name);
  }
  if (!/\bno-transform\b/iu.test(headers.get('Cache-Control') ?? '')) headers.append('Cache-Control', 'no-transform');

  try {
    if (!head && !unchanged && !range && asset.body && env.SITE_EVENTS && !headers.has('Set-Cookie') &&
        request.headers.get('Sec-Fetch-Mode') === 'navigate' && request.headers.get('Sec-Fetch-Dest') === 'document' &&
        publicActivityAllowed(request, env.RELEASE_TEST_IPV4_PREFIX)) {
      writeActivity(env.SITE_EVENTS, page, 'view', publicReferral(request.headers.get('Referer')));
      // A constant per public page, never a visitor or request ID. The app sends nothing without it.
      headers.append('Server-Timing', 'fellowera-public;desc="' + page.join(':') + '"');
    }
  } catch { /* Measurement failures must not affect delivery or compression. */ }

  let body = head ? null : asset.body;
  const encoding = headers.get('Content-Encoding')?.toLowerCase();
  const gzip = !range && (!encoding || encoding === 'identity') && (head || unchanged || body) &&
    typeof CompressionStream === 'function' && acceptsEncoding(request, 'gzip');
  if (gzip) {
    // Strong validators and byte lengths describe the original representation only.
    const tag = headers.get('ETag');
    if (tag?.startsWith('"')) headers.set('ETag', 'W/' + tag);
    headers.delete('Content-Length');
    headers.delete('Content-MD5');
    headers.delete('Content-Digest');
    if (!unchanged) {
      headers.set('Content-Encoding', 'gzip');
      headers.set('Accept-Ranges', 'none');
      if (body) body = body.pipeThrough(new CompressionStream('gzip'));
    }
  }
  return new Response(body, { status: asset.status, statusText: asset.statusText, headers,
    ...(gzip && !unchanged && { encodeBody: 'manual' }) });
}

// Static Assets currently returns a full 200 even for bytes=0-. Browsers then
// treat the recording as a live stream and disable seeking, even after preload.
function videoSlice(body, { offset, length }) {
  // Workerd uses FixedLengthStream to put the exact length on the wire.
  const stream = typeof FixedLengthStream === 'function' ? new FixedLengthStream(length) : new TransformStream();
  const writer = stream.writable.getWriter();
  async function copy() {
    for await (const chunk of body) {
      if (offset >= chunk.byteLength) {
        offset -= chunk.byteLength;
        continue;
      }
      const part = chunk.subarray(offset, offset + length);
      await writer.write(part);
      length -= part.byteLength;
      offset = 0;
      if (length === 0) break;
    }
    if (length) throw new Error('Incomplete video asset.');
    await writer.close();
  }
  copy().catch((error) => writer.abort(error).catch(() => {}));
  return stream.readable;
}

async function serveVideo(request, assets, bytes) {
  const source = new Request(request);
  source.headers.delete('Range');
  source.headers.delete('If-Range');
  const asset = await assets.fetch(source);
  if (asset.status !== 200) return asset;
  const headers = new Headers(asset.headers);
  headers.set('Accept-Ranges', 'bytes');
  const validator = request.headers.get('If-Range');
  const matches = !validator || (validator.startsWith('"') && validator === headers.get('ETag'));
  const range = request.method === 'GET' && matches ? byteRange(request.headers.get('Range'), bytes) : undefined;
  if (range === null) {
    await asset.body?.cancel();
    headers.delete('Content-Length');
    headers.set('Content-Range', 'bytes */' + bytes);
    return new Response(null, { status: 416, headers });
  }
  if (!range) return new Response(asset.body, { headers });
  const { offset, length } = range;
  headers.set('Content-Range', 'bytes ' + offset + '-' + (offset + length - 1) + '/' + bytes);
  headers.set('Content-Length', String(length));
  const body = length === bytes ? asset.body : videoSlice(asset.body, range);
  return new Response(body, { status: 206, headers });
}

export function cloudflareWorker(entries, { latexPilot = false, videos = {} } = {}, publicPages = [], renderPage) {
  const runtime = new Map(entries.map((entry) => ['/' + entry.path, entry]));
  if (latexPilot === true) {
    for (const entry of entries) runtime.set(latexPilotRuntimePath('/' + entry.path), entry);
  }
  const pages = new Map();
  const catalog = new Map();
  for (const [path, tool, locale] of publicPages) {
    const page = [tool, locale];
    pages.set(path, page);
    catalog.set(page.join(':'), page);
  }
  return {
    async fetch(request, env, ctx) {
      const path = new URL(request.url).pathname;
      const entry = runtime.get(path);
      if (entry) return serveRuntime(request, env, entry);
      if (path === activityPath && request.method === 'POST') {
        try {
          if (env.SITE_EVENTS && publicActivityAllowed(request, env.RELEASE_TEST_IPV4_PREFIX)) {
            await countStart(request, env, catalog);
          }
        } catch { /* Collection is optional. Never log a rejected request or retry it. */ }
        return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
      }
      if (Object.hasOwn(videos, path) && (request.method === 'GET' || request.method === 'HEAD')) {
        return serveVideo(request, env.ASSETS, videos[path]);
      }
      const page = pages.get(path);
      const asset = page && renderPage ? await renderPage(request, env, ctx, page) : await env.ASSETS.fetch(request);
      return page ? publicHtmlResponse(request, asset, env, page) : asset;
    },
  };
}
