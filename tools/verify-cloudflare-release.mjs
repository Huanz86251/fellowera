import { learningPaths } from '../src/latex/lesson-slugs.js';
import { publicInfoPaths } from '../src/app/privacy-policy.js';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readFile, readdir, stat } from 'node:fs/promises';
import { get as getHttp } from 'node:http';
import { get as getHttps } from 'node:https';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { createBrotliDecompress } from 'node:zlib';
import { busyTexStaticPin } from '../src/latex/runtime-config.js';
import { publicLatexAccountApi, publicLatexPolicy, readStagedViteInventory, sameStaticAsset, stagedViteAsset, staticAssetHash } from './cloudflare-release.mjs';
import { isPublicRuntimePath, latexPilotRuntimePath, runtimeBrotliPath, runtimeObjectVersionHeader, validRuntimeBrotli } from './cloudflare-worker.mjs';

const toolRoute = '/jsonl-viewer-en.html';
const arabicRoutes = [
  { path: '/ar.html', englishPath: '/' },
  { path: '/jsonl-viewer-ar.html', englishPath: toolRoute },
];
const missingRoute = '/missing-strata-release-tool.html';
const sampleSize = 64;
const staticSamplesPerStage = 2;
const managedRobotsLimit = 16 * 1024;
const runtimeAttestationVersion = 1;
const runtimeHistoryLimit = 8;
const runtimeHistoryReceiptLimit = 512 * 1024;
const runtimeDistributionFiles = ['index.mjs', 'worker.mjs', 'client-network.mjs', 'wrangler.json', 'assets/_headers', 'assets/_redirects'];
const runtimeProbeHeaders = { 'Cache-Control': 'no-cache' };
const hexSha256 = /^[a-f0-9]{64}$/u;
const noIndexHeader = /(?:^|,)\s*(?:(?:googlebot|bingbot)\s*:\s*)?(?:noindex|none)\s*(?:,|$)/iu;
const staticRoutes = [
  ['/', 'index.html', ['text/html']],
  [toolRoute, toolRoute.slice(1), ['text/html']],
  ...arabicRoutes.map(({ path }) => [path, path.slice(1), ['text/html']]),
  ['/latex/', 'latex/index.html', ['text/html']],
  ['/robots.txt', 'robots.txt', ['text/plain']],
  ['/sitemap.xml', 'sitemap.xml', ['application/xml', 'text/xml']],
];

function releaseOrigin(address) {
  const url = new URL(address);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.href !== url.origin + '/') {
    throw new Error('Supply an HTTPS origin or loopback HTTP origin without credentials, a path, a query or a fragment.');
  }
  return url.origin;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function* verifiedBody(stream, length, expectedSha, { encoded = false } = {}) {
  const hash = createHash('sha256');
  const bodyLabel = encoded ? 'Encoded body' : 'Body';
  let received = 0;
  for await (const chunk of stream) {
    received += chunk.length;
    if (received > length) throw new Error(bodyLabel + ' exceeds the expected ' + length + ' bytes.');
    hash.update(chunk);
    yield chunk;
  }
  if (received !== length) {
    throw new Error('Expected ' + length + ' ' + bodyLabel.toLowerCase() + ' bytes, received ' + received + '.');
  }
  if (hash.digest('hex') !== expectedSha) throw new Error(bodyLabel + ' SHA-256 differs from the staged release.');
}

async function verifyBody(stream, length, expectedSha) {
  for await (const _ of verifiedBody(stream, length, expectedSha)) { /* Consume the verified stream. */ }
}

async function stagedRuntimeDistribution(stage) {
  try {
    const config = JSON.parse(await readFile(join(stage, 'wrangler.json'), 'utf8'));
    const distribution = config.d1_databases?.some(({ binding }) => binding === 'FEEDBACK_DB')
      ? [...runtimeDistributionFiles, 'feedback.mjs', 'rating-policy.mjs', 'rating-display.mjs', 'ratings-copy.json'] : runtimeDistributionFiles;
    const files = await Promise.all(distribution.map(async (name) => [name, sha256(await readFile(join(stage, name)))]));
    return sha256(JSON.stringify(files));
  } catch {
    return null;
  }
}

async function trustedRuntimeHistory(pinned, origin, siteUrl, distributionSha256) {
  if (!distributionSha256) return [];
  const receipts = await Promise.all(pinned.map(async ({ file, sha256: pinnedSha }) => {
    try {
      const info = await stat(file);
      if (!info.isFile() || info.size > runtimeHistoryReceiptLimit) return null;
      const chunks = [];
      for await (const chunk of createReadStream(file, { start: 0, end: runtimeHistoryReceiptLimit })) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      if (bytes.length > runtimeHistoryReceiptLimit || sha256(bytes) !== pinnedSha) return null;
      const receipt = JSON.parse(bytes);
      if (receipt?.runtimeAttestationVersion !== runtimeAttestationVersion || receipt.origin !== origin ||
          receipt.siteUrl !== siteUrl || receipt.runtimeDistributionSha256 !== distributionSha256 ||
          !['full', 'adaptive'].includes(receipt.runtimeMode) || !Array.isArray(receipt.runtime)) return null;
      return { sha256: pinnedSha, runtime: receipt.runtime, staticBusyTex: receipt.staticBusyTex };
    } catch {
      return null;
    }
  }));
  return receipts.filter(Boolean);
}

async function readManagedRobots(stream, expected) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > managedRobotsLimit) throw new Error('The managed robots response exceeds the verification limit.');
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks, size);
  if (body.equals(expected)) return { bytes: size, sha256: sha256(body) };
  const prefixLength = body.length - expected.length;
  if (prefixLength <= 0 || !body.subarray(prefixLength).equals(expected)) {
    throw new Error('The managed robots response does not retain the staged crawler policy.');
  }

  const lines = body.subarray(0, prefixLength).toString('utf8').split(/\r?\n/u).map((line) => line.trim().toLowerCase());
  const begin = '# begin cloudflare managed content';
  const end = '# end cloudflare managed content';
  const start = lines.indexOf(begin);
  const stop = lines.indexOf(end);
  if (start < 0 || stop <= start || lines.lastIndexOf(begin) !== start || lines.lastIndexOf(end) !== stop ||
      lines.slice(0, start).some((line) => line && !line.startsWith('#')) || lines.slice(stop + 1).some(Boolean)) {
    throw new Error('Expected one Cloudflare Managed Content prefix before the staged robots policy.');
  }
  let agents = [];
  let readingRules = false;
  let allowSearch = false;
  for (const raw of lines.slice(start + 1, stop)) {
    const line = raw.split('#', 1)[0].trim();
    if (!line) continue;
    const [, field, value] = /^(user-agent|allow|disallow|content-signal)\s*:\s*(.*)$/u.exec(line) ?? [];
    if (!field) throw new Error('Unexpected directive inside the managed robots prefix.');
    if (field === 'user-agent') {
      if (readingRules) agents = [];
      readingRules = false;
      agents.push(value);
      continue;
    }
    if (!agents.length) throw new Error('Expected a crawler group inside the managed robots prefix.');
    readingRules = true;
    if (!agents.some((agent) => ['*', 'googlebot', 'bingbot'].includes(agent))) continue;
    const search = field === 'content-signal' ? value.split(',').map((signal) =>
      /^search\s*=\s*(yes|no)$/u.exec(signal.trim())?.[1]) : [];
    if (field === 'disallow' && value || search.includes('no')) {
      throw new Error('Managed robots directives restrict ordinary search crawling.');
    }
    if (agents.includes('*') && search.includes('yes')) allowSearch = true;
  }
  if (!allowSearch) throw new Error('The managed robots prefix does not permit ordinary search indexing.');
  return { bytes: size, sha256: sha256(body), hostedPolicy: 'cloudflare-managed', stagedSha256: sha256(expected) };
}

function entryScript(origin, route, html) {
  const script = html.match(/<script\b[^>]*\btype="module"[^>]*>/)?.[0];
  const source = script?.match(/\bsrc="([^"]+)"/)?.[1];
  if (source) {
    const { origin: scriptOrigin, pathname, search, hash } = new URL(source, new URL(route, origin));
    if (scriptOrigin === origin && !search && !hash && /^\/assets\/[\w.-]+\.js$/.test(pathname)) return pathname;
  }
  throw new Error('Staged entry has no same-origin module script at ' + route + '.');
}

function alternateTag(language, url) {
  return '<link rel="alternate" hreflang="' + language + '" href="' + url + '">';
}

async function stagedStatic(stage, origin) {
  const assets = join(stage, 'assets');
  const files = new Map();
  for (const [route, file, types] of staticRoutes) {
    files.set(route, { bytes: await readFile(join(assets, file)), types });
  }
  const html = (route) => files.get(route).bytes.toString('utf8');
  const policy = publicLatexPolicy(html('/latex/'));
  if (!policy) throw new Error('Staged LaTeX entry is missing its public collaboration policy marker.');
  const siteUrl = html('/').match(/<link rel="canonical" href="(https:\/\/[^<>"&]+\/)">/)?.[1];
  if (!siteUrl || releaseOrigin(siteUrl) + '/' !== siteUrl ||
      !html(toolRoute).includes('<link rel="canonical" href="' + new URL(toolRoute, siteUrl).href + '">') ||
      !html('/robots.txt').includes('Sitemap: ' + new URL('/sitemap.xml', siteUrl).href + '\n') ||
      ![siteUrl, new URL(toolRoute, siteUrl).href].every((url) => html('/sitemap.xml').includes('<loc>' + url + '</loc>'))) {
    throw new Error('Staged public canonical, robots and sitemap URLs must agree on an HTTPS site at the origin root.');
  }
  for (const path of [...publicInfoPaths, ...learningPaths]) {
    const page = await readFile(join(assets, path, 'index.html')).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const canonical = new URL('/' + path, siteUrl).href;
    const listed = html('/sitemap.xml').includes('<loc>' + canonical + '</loc>');
    if (!page && !listed) continue;
    if (!listed || !page?.includes('<link rel="canonical" href="' + canonical + '">')) {
      throw new Error('Staged page is missing content, canonical or sitemap entry for ' + path);
    }
    files.set('/' + path, { bytes: page, types: ['text/html'] });
  }
  for (const { path, englishPath } of arabicRoutes) {
    const localizedUrl = new URL(path, siteUrl).href;
    const englishUrl = new URL(englishPath, siteUrl).href;
    // The Arabic directory remains in search. A localized tool can stay
    // functional without being listed in the English page's search alternates.
    const scope = englishPath === toolRoute && html(englishPath).match(/ data-index-languages="([^"]+)"/u)?.[1];
    const excluded = Boolean(scope && !scope.split(' ').includes('ar'));
    const listed = html('/sitemap.xml').includes('<loc>' + localizedUrl + '</loc>');
    const reciprocal = html(englishPath).includes(alternateTag('ar', localizedUrl));
    const translated = html(path).includes(alternateTag('en', englishUrl));
    const blocked = html(path).includes('<meta name="robots" content="noindex, follow">');
    if (!html(path).includes('<html lang="ar" dir="rtl">') ||
        !html(path).includes('<link rel="canonical" href="' + localizedUrl + '">') ||
        blocked !== excluded || listed === excluded || reciprocal === excluded || translated === excluded ||
        (excluded && (!html(path).includes(' data-index-languages="' + scope + '"') ||
          html(path).includes('<link rel="alternate" hreflang=')))) {
      throw new Error('Staged Arabic route lacks matching language, canonical, sitemap or reciprocal alternate metadata: ' + path);
    }
  }
  for (const route of ['/', '/latex/']) {
    const script = entryScript(origin, route, html(route));
    files.set(script, { bytes: await readFile(join(assets, script.slice(1))), types: ['text/javascript', 'application/javascript'] });
  }
  const publicAccountApi = policy === 'account-enabled' ? publicLatexAccountApi(html('/latex/'),
    ['/', toolRoute, ...arabicRoutes.map(({ path }) => path)].map(html), new URL(siteUrl).hostname) : null;
  const pilotEntry = await stat(join(assets, 'latex-pilot/index.html')).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  return { siteUrl, files, publicAccountApi, latexPilot: pilotEntry?.isFile() ?? false };
}

async function stagedRuntime(stage) {
  const source = await readFile(join(stage, 'runtime-objects.json'));
  const manifest = JSON.parse(source);
  if (!Array.isArray(manifest?.objects)) throw new Error('Staged runtime manifest is missing its object list.');
  const entries = new Map();
  for (const entry of manifest.objects) {
    if (!isPublicRuntimePath(entry?.path) || entries.has(entry.path) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 1 ||
        !/^[a-f0-9]{64}$/.test(entry.sha256) || !validRuntimeBrotli(entry)) throw new Error('Invalid staged runtime manifest entry: ' + entry?.path);
    entries.set(entry.path, entry);
  }
  const runtimeRoot = join(stage, 'r2');
  const variants = new Map([...entries.values()].filter(({ brotli }) => brotli)
    .map((entry) => [runtimeBrotliPath(entry.path, entry.brotli.sha256), entry]));
  const stagedVariants = new Set();
  const current = [];
  for (const member of await readdir(runtimeRoot, { recursive: true, withFileTypes: true })) {
    if (member.isDirectory()) continue;
    const file = join(member.parentPath, member.name);
    const path = relative(runtimeRoot, file).split(sep).join('/');
    const variant = variants.get(path);
    const entry = variant?.brotli ?? entries.get(path);
    if (!entry || !member.isFile()) throw new Error('Staged R2 file has no valid manifest entry: ' + path);
    try {
      await verifyBody(createReadStream(file), entry.bytes, entry.sha256);
      if (variant) await pipeline(createReadStream(file), createBrotliDecompress(),
        (decoded) => verifyBody(decoded, variant.bytes, variant.sha256));
    } catch (error) { throw new Error('Staged R2 file ' + path + ': ' + error.message, { cause: error }); }
    if (variant) stagedVariants.add(variant.path);
    else {
      current.push({ ...entry, file });
      entries.delete(path);
    }
  }
  if (!current.length) throw new Error('No current R2 runtime files were staged.');
  for (const { path, brotli } of current) {
    if (brotli && !stagedVariants.has(path)) throw new Error('Current Wasm is missing its staged Brotli object: ' + path);
  }
  for (const path of stagedVariants) {
    if (entries.has(path)) throw new Error('Staged Brotli object is missing its original Wasm: ' + path);
  }
  current.sort((left, right) => left.path.localeCompare(right.path));
  return { manifestSha256: sha256(source), current, retained: [...entries.values()], publicAccountApi: manifest.publicAccountApi ?? null };
}

async function planRetainedStatic(stage, previousStages, checkedRoutes) {
  const candidate = await readStagedViteInventory(stage);
  const own = new Set(candidate.paths);
  const stageDirectories = new Set([candidate.stage]);
  const retained = new Set();
  const sampled = new Set(checkedRoutes.map((route) => route.slice(1)));
  const target = new Map();
  const hashes = new Map();
  const stages = [];
  const samples = [];
  for (const previous of previousStages) {
    const { stage: directory, directory: assets, paths, inventorySha256 } = await readStagedViteInventory(previous);
    if (stageDirectories.has(directory)) throw new Error('Each previous static stage must be distinct: ' + directory);
    stageDirectories.add(directory);
    for (const path of paths) {
      const original = await stagedViteAsset(assets, path);
      if (!target.has(path)) target.set(path, await stagedViteAsset(candidate.directory, path));
      if (!(await sameStaticAsset(original, target.get(path), hashes))) throw new Error('A retained static asset changed bytes: ' + path);
      if (!own.has(path)) retained.add(path);
    }
    const available = paths.filter((path) => path.endsWith('.js') && !sampled.has(path)).sort();
    const selected = [...available.filter((path) => !own.has(path)), ...available.filter((path) => own.has(path))]
      .slice(0, staticSamplesPerStage);
    for (const path of selected) {
      sampled.add(path);
      const asset = target.get(path);
      samples.push({ path: '/' + path, bytes: asset.size, sha256: await staticAssetHash(asset, hashes) });
    }
    stages.push({ directory, inventorySha256, verifiedFiles: paths.length, sampledPaths: selected.map((path) => '/' + path) });
  }
  if (retained.size !== candidate.retainedStaticFiles) {
    throw new Error('Previous stages account for ' + retained.size + ' retained static files, expected ' + candidate.retainedStaticFiles + '.');
  }
  return { retainedFiles: retained.size, stages, samples };
}

async function rawResponse(url, { headers, signal }) {
  const get = url.protocol === 'https:' ? getHttps : getHttp;
  // Core HTTP preserves Content-Encoding bytes and uses the Node 24 environment proxy settings.
  const incoming = await new Promise((resolve, reject) => {
    get(url, { headers, signal }, resolve).once('error', reject);
  });
  return { status: incoming.statusCode, headers: new Headers(incoming.headers), body: incoming };
}

async function verifyResponse(origin, route, { status, method = 'GET', headers, timeout = 30_000, raw = false }, inspect) {
  let response;
  try {
    // Browser-like negotiation exposes accidental transport compression on the range routes.
    const url = new URL(route, origin);
    const options = {
      method, headers: { 'Accept-Encoding': 'gzip, br', ...headers }, redirect: 'manual', signal: AbortSignal.timeout(timeout),
    };
    response = await (raw ? rawResponse(url, options) : fetch(url, options));
    if (response.status !== status) throw new Error('Expected HTTP ' + status + ', received ' + response.status + '.');
    return await inspect?.(response);
  } catch (error) {
    throw new Error(method + ' ' + route + ': ' + error.message, { cause: error });
  } finally {
    if (raw) response?.body.destroy();
    else if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
  }
}

function requireType(response, expected) {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!expected.includes(type)) throw new Error('Expected Content-Type ' + expected.join(' or ') + ', received ' + (type ?? '(absent)') + '.');
  return type;
}

function requireHeader(response, name, expected) {
  const value = response.headers.get(name);
  if (value !== expected) throw new Error('Expected ' + name + ' ' + expected + ', received ' + (value ?? '(absent)') + '.');
}

function runtimeHeaders(response, type, etag, length, { brotli = false, varies = false } = {}) {
  requireType(response, [type]);
  requireHeader(response, 'Content-Length', String(length));
  requireHeader(response, 'Accept-Ranges', brotli ? 'none' : 'bytes');
  requireHeader(response, 'ETag', etag);
  const encoding = response.headers.get('content-encoding');
  if (brotli ? encoding !== 'br' : encoding && encoding !== 'identity') {
    throw new Error('Unexpected transport Content-Encoding ' + (encoding ?? '(absent)') + '.');
  }
  if (varies) {
    const vary = response.headers.get('vary')?.toLowerCase().split(',').map((name) => name.trim());
    if (!vary?.includes('accept-encoding') || !vary.includes('range')) {
      throw new Error('Expected Vary to include Accept-Encoding and Range.');
    }
  }
  const cache = response.headers.get('cache-control')?.split(',').map((directive) => directive.trim().toLowerCase());
  if (!cache?.includes('no-transform')) throw new Error('Expected Cache-Control to include no-transform.');
  const version = response.headers.get(runtimeObjectVersionHeader);
  return { encoding, providerVersion: version && hexSha256.test(version) ? version : null };
}

function brotliRuntimeHeaders(response, entry, etag) {
  const result = runtimeHeaders(response, 'application/wasm', etag, entry.brotli.bytes, { brotli: true, varies: true });
  requireHeader(response, 'X-Strata-Decoded-Length', String(entry.bytes));
  return result;
}

async function verifyRuntimeHead(origin, entry, path = entry.path) {
  const { bytes, sha256: expectedSha, brotli } = entry;
  const type = path.endsWith('.wasm') ? 'application/wasm' : path.endsWith('.gz') ? 'application/gzip' : 'application/octet-stream';
  const etag = '"sha256-' + expectedSha + '"';
  const headers = { ...runtimeProbeHeaders, ...(brotli && { 'Accept-Encoding': 'identity' }) };
  const checked = await verifyResponse(origin, '/' + path, { status: 200, method: 'HEAD', headers },
    (response) => runtimeHeaders(response, type, etag, bytes, { varies: Boolean(brotli) }));
  const head = { path, bytes, type, etag, ...checked };
  if (!brotli) return head;
  const brotliEtag = '"sha256-' + brotli.sha256 + '"';
  const brotliHeaders = { ...runtimeProbeHeaders, 'Accept-Encoding': 'br' };
  const encoded = await verifyResponse(origin, '/' + path, { status: 200, method: 'HEAD', headers: brotliHeaders },
    (response) => brotliRuntimeHeaders(response, entry, brotliEtag));
  return { ...head, brotli: { ...brotli, objectPath: runtimeBrotliPath(entry.path, brotli.sha256), etag: brotliEtag, ...encoded } };
}

async function sampleRuntime(origin, entry, head, { requireStableVersion = false } = {}) {
  const { bytes, file, brotli } = entry;
  const { path, type, etag } = head;
  const route = '/' + path;
  const length = Math.min(sampleSize, bytes);
  const samples = [{ offset: 0, headers: { Range: 'bytes=0-' + (length - 1), 'If-Range': etag } }];
  if (bytes > length) samples.push({ offset: bytes - length, headers: { Range: 'Bytes=-' + length } });
  const ranges = [];
  let providerVersion = head.providerVersion;
  const handle = await open(file, 'r');
  try {
    for (const { offset, headers } of samples) {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      if (bytesRead !== length) throw new Error('Unable to read the staged range for ' + path + '.');
      const contentRange = 'bytes ' + offset + '-' + (offset + length - 1) + '/' + bytes;
      const sampled = await verifyResponse(origin, route, { status: 206, headers: { ...runtimeProbeHeaders, ...headers } }, async (response) => {
        const checked = runtimeHeaders(response, type, etag, length, { varies: Boolean(brotli) });
        requireHeader(response, 'Content-Range', contentRange);
        await verifyBody(response.body, length, sha256(buffer));
        return checked;
      });
      if (sampled.providerVersion !== providerVersion) {
        if (requireStableVersion) throw new Error('GET ' + route + ': R2 object version differs from the runtime HEAD.');
        providerVersion = null;
      }
      ranges.push({ contentRange, bytes: length, requestRange: headers.Range, ifRange: headers['If-Range'] ?? null });
    }
  } finally { await handle.close(); }
  return { ...head, providerVersion, ranges };
}

async function verifyPilotRuntime(origin, entry, publicProbe) {
  const path = latexPilotRuntimePath('/' + entry.path).slice(1);
  const head = await verifyRuntimeHead(origin, entry, path);
  if (head.providerVersion !== publicProbe.providerVersion ||
      head.brotli?.providerVersion !== publicProbe.brotli?.providerVersion) {
    throw new Error('HEAD /' + path + ': R2 object version differs from the public runtime.');
  }
  return publicProbe.ranges ? sampleRuntime(origin, entry, head, { requireStableVersion: true }) : head;
}

function runtimeHistoryProof(history, entry, current, encoded = false) {
  const body = encoded ? current.brotli : current;
  if (!body.providerVersion) return undefined;
  for (const receipt of history) {
    const matching = receipt.runtime.filter((previous) => previous?.path === current.path);
    if (matching.length !== 1) continue;
    const [previous] = matching;
    if (previous.bytes !== current.bytes || previous.type !== current.type || previous.etag !== current.etag ||
        previous.encoding !== current.encoding) continue;
    if (!encoded) {
      if (previous.verification === 'full' && previous.fullSha256 === entry.sha256 &&
          previous.providerVersion === body.providerVersion) return receipt.sha256;
      continue;
    }
    const brotli = previous.brotli;
    if (brotli?.verification === 'full' && brotli.objectPath === body.objectPath && brotli.bytes === body.bytes &&
        brotli.encoding === body.encoding && brotli.etag === body.etag && brotli.sha256 === body.sha256 &&
        brotli.fullSha256 === body.sha256 && brotli.decodedSha256 === entry.sha256 &&
        brotli.providerVersion === body.providerVersion) return receipt.sha256;
  }
}

function fullRuntimeProof(previousVersion, downloadedVersion, history, adaptive, fullSha256) {
  const providerVersion = previousVersion === downloadedVersion ? previousVersion : null;
  const reuseUnavailable = !previousVersion || !providerVersion ? 'provider-version-unestablished' :
    history.length ? 'no-matching-full-verification' : 'no-trusted-history';
  return { verification: 'full', providerVersion, fullSha256, ...(adaptive && { reuseUnavailable }) };
}

async function verifyRuntime(origin, entry, sampled, mode, history) {
  if (mode === 'ranges') return sampled;
  const { path, bytes, sha256: expectedSha, brotli } = entry;
  const route = '/' + path;
  const { type, etag, providerVersion } = sampled;
  const adaptive = mode === 'adaptive';
  const reusedFrom = runtimeHistoryProof(history, entry, sampled);
  let verified = { ...sampled, verification: 'reused', reusedFrom };
  if (!reusedFrom) {
    const headers = { ...runtimeProbeHeaders, ...(brotli && { 'Accept-Encoding': 'identity' }) };
    const downloaded = await verifyResponse(origin, route, { status: 200, headers, timeout: 120_000 }, async (response) => {
      const checked = runtimeHeaders(response, type, etag, bytes, { varies: Boolean(brotli) });
      await verifyBody(response.body, bytes, expectedSha);
      return checked;
    });
    verified = { ...sampled, ...fullRuntimeProof(providerVersion, downloaded.providerVersion, history, adaptive, expectedSha) };
  }
  if (!brotli) return verified;
  const encoded = sampled.brotli;
  const reusedBrotliFrom = runtimeHistoryProof(history, entry, sampled, true);
  if (reusedBrotliFrom) {
    return { ...verified, brotli: { ...encoded, verification: 'reused', reusedFrom: reusedBrotliFrom } };
  }
  const headers = { ...runtimeProbeHeaders, 'Accept-Encoding': 'br' };
  const downloaded = await verifyResponse(origin, route, { status: 200, headers, timeout: 120_000, raw: true }, async (response) => {
    const checked = brotliRuntimeHeaders(response, entry, encoded.etag);
    await pipeline(response.body, (source) => verifiedBody(source, encoded.bytes, encoded.sha256, { encoded: true }),
      createBrotliDecompress(), (decoded) => verifyBody(decoded, bytes, expectedSha));
    return checked;
  });
  return { ...verified, brotli: { ...encoded, decodedSha256: expectedSha,
    ...fullRuntimeProof(encoded.providerVersion, downloaded.providerVersion, history, adaptive, encoded.sha256) } };
}

export async function verifyStaticBusyTex(stage, origin, history = []) {
  const { bytes, path, sha256: expectedSha } = busyTexStaticPin;
  const file = join(stage, 'assets', path);
  const info = await stat(file).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) {
    const { paths } = await readStagedViteInventory(stage);
    if (paths.includes(path)) throw new Error('The static inventory lists a missing BusyTeX rescue file.');
    return null;
  }
  if (!info.isFile()) throw new Error('Staged static BusyTeX must be a regular file.');
  await verifyBody(createReadStream(file), bytes, expectedSha);

  const route = '/' + path;
  const headers = { 'Accept-Encoding': 'identity' };
  function checkHeaders(response) {
    requireType(response, ['application/octet-stream']);
    const encoding = response.headers.get('content-encoding');
    if (encoding && encoding !== 'identity') throw new Error('Static BusyTeX must retain its opaque gzip bytes.');
    requireHeader(response, 'X-Strata-Encoded-Length', String(bytes));
    if (response.headers.has('Content-Length')) requireHeader(response, 'Content-Length', String(bytes));
    const directives = response.headers.get('cache-control')?.split(',').map(value => value.trim().toLowerCase());
    if (!directives?.includes('immutable') || !directives.includes('no-transform')) {
      throw new Error('Static BusyTeX must be served unchanged from an immutable URL.');
    }
  }
  const etag = await verifyResponse(origin, route, { status: 200, method: 'HEAD' }, response => {
    checkHeaders(response);
    const tag = response.headers.get('etag');
    if (!/^"[^"]+"$/u.test(tag ?? '')) throw new Error('Static BusyTeX needs a strong ETag.');
    return tag;
  });
  const before = history.find(({ staticBusyTex: proof }) =>
    proof?.path === path && proof.bytes === bytes && proof.etag === etag && proof.fullSha256 === expectedSha);
  if (before) {
    await verifyResponse(origin, route, { status: 304, headers: { ...headers, 'If-None-Match': etag } }, response => {
      requireHeader(response, 'ETag', etag);
    });
    return { path, bytes, etag, bodyBytes: 0, verifiedBy: before.sha256 };
  }
  await verifyResponse(origin, route, { status: 200, headers, raw: true }, async response => {
    checkHeaders(response);
    requireHeader(response, 'ETag', etag);
    await verifyBody(response.body, bytes, expectedSha);
  });
  return { path, bytes, etag, bodyBytes: bytes, fullSha256: expectedSha };
}

export async function verifyCloudflareRelease(stage, address, {
  fullRuntime = false, adaptiveRuntime = false, runtimeHistory = [], cloudflareManagedRobots = false, previousStages = [],
} = {}) {
  if (fullRuntime && adaptiveRuntime) throw new Error('Choose one runtime verification mode.');
  if (!Array.isArray(runtimeHistory) || runtimeHistory.length > runtimeHistoryLimit ||
      (runtimeHistory.length && !adaptiveRuntime) ||
      runtimeHistory.some((entry) => typeof entry?.file !== 'string' || !entry.file || !hexSha256.test(entry.sha256))) {
    throw new Error('Adaptive runtime verification accepts up to ' + runtimeHistoryLimit + ' SHA-256-pinned receipt files.');
  }
  const runtimeMode = fullRuntime ? 'full' : adaptiveRuntime ? 'adaptive' : 'ranges';
  const origin = releaseOrigin(address);
  const { siteUrl, files, publicAccountApi, latexPilot } = await stagedStatic(stage, origin);
  const { manifestSha256, current, retained, publicAccountApi: stagedAccountApi } = await stagedRuntime(stage);
  const runtimeDistributionSha256 = runtimeMode === 'ranges' ? null : await stagedRuntimeDistribution(stage);
  const history = await trustedRuntimeHistory(runtimeHistory, origin, siteUrl, runtimeDistributionSha256);
  if (publicAccountApi !== stagedAccountApi) throw new Error('The staged account API does not match the release manifest.');
  const retainedPlan = previousStages.length ? await planRetainedStatic(stage, previousStages, [...files.keys()]) : null;
  const staticResponses = [];
  for (const [path, { bytes, types }] of files) {
    const digest = sha256(bytes);
    const isHtml = types.includes('text/html');
    const headers = isHtml ? { Accept: 'text/html' } : undefined;
    const checked = await verifyResponse(origin, path, { status: 200, headers }, async (response) => {
      const type = requireType(response, types);
      if (isHtml && noIndexHeader.test(response.headers.get('x-robots-tag') ?? '')) {
        throw new Error('X-Robots-Tag excludes the public HTML from search indexing.');
      }
      if (path === '/robots.txt' && cloudflareManagedRobots) return { type, ...await readManagedRobots(response.body, bytes) };
      await verifyBody(response.body, bytes.length, digest);
      return { type, bytes: bytes.length, sha256: digest };
    });
    staticResponses.push({ path, status: 200, ...checked });
  }
  const redirectPath = '/latex?lang=en';
  const location = new URL('/latex/?lang=en', origin).href;
  await verifyResponse(origin, redirectPath, { status: 308 }, (response) => {
    const target = response.headers.get('location');
    if (!target || new URL(target, origin).href !== location) throw new Error('Expected the same-origin /latex/ redirect with its original query.');
  });
  await verifyResponse(origin, missingRoute, { status: 404 });
  const sampledRuntime = [];
  const pilotRuntime = [];
  for (const entry of current) {
    const sample = await sampleRuntime(origin, entry, await verifyRuntimeHead(origin, entry));
    sampledRuntime.push({ entry, sample });
    if (latexPilot) pilotRuntime.push(await verifyPilotRuntime(origin, entry, sample));
  }
  const retainedRuntime = [];
  const retainedPilotRuntime = [];
  for (const entry of retained) {
    const head = await verifyRuntimeHead(origin, entry);
    retainedRuntime.push(head);
    if (latexPilot) retainedPilotRuntime.push(await verifyPilotRuntime(origin, entry, head));
  }
  const retainedStatic = retainedPlan && { retainedFiles: retainedPlan.retainedFiles, stages: retainedPlan.stages, checked: [] };
  for (const sample of retainedPlan?.samples ?? []) {
    await verifyResponse(origin, sample.path, { status: 200 }, async (response) => {
      requireType(response, ['text/javascript', 'application/javascript']);
      await verifyBody(response.body, sample.bytes, sample.sha256);
    });
    retainedStatic.checked.push({ ...sample, status: 200 });
  }
  const runtime = [];
  for (const { entry, sample } of sampledRuntime) runtime.push(await verifyRuntime(origin, entry, sample, runtimeMode, history));
  const staticBusyTex = await verifyStaticBusyTex(stage, origin, history);
  const runtimeBodyBytes = [...runtime, ...pilotRuntime].reduce((total, { ranges, bytes, fullSha256, brotli }) =>
    total + ranges.reduce((sampled, range) => sampled + range.bytes, 0) +
    (fullSha256 ? bytes : 0) + (brotli?.fullSha256 ? brotli.bytes : 0), 0);
  return {
    origin, siteUrl, manifestSha256, staticResponses, ...(publicAccountApi && { publicAccountApi }),
    redirect: { path: redirectPath, status: 308, location },
    missing: { path: missingRoute, status: 404 },
    runtimeMode, runtime, runtimeBodyBytes,
    ...(staticBusyTex && { staticBusyTex }),
    ...(runtimeDistributionSha256 && { runtimeAttestationVersion, runtimeDistributionSha256 }),
    retainedRuntimePaths: retained.map(({ path }) => path), retainedRuntime,
    ...(latexPilot && { pilotRuntime, retainedPilotRuntime }),
    ...(retainedStatic && { retainedStatic }),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { positionals, values } = parseArgs({ allowPositionals: true, options: {
      'full-runtime': { type: 'boolean', multiple: true },
      'adaptive-runtime': { type: 'boolean', multiple: true },
      'runtime-history': { type: 'string', multiple: true },
      'cloudflare-managed-robots': { type: 'boolean', multiple: true },
      'previous-stage': { type: 'string', multiple: true },
    } });
    const [stage, address] = positionals;
    const previousStages = values['previous-stage'] ?? [];
    if (positionals.length !== 2 || !stage || !address || values['full-runtime']?.length > 1 ||
        values['adaptive-runtime']?.length > 1 ||
        values['cloudflare-managed-robots']?.length > 1 || previousStages.includes('')) {
      throw new Error('Usage: node tools/verify-cloudflare-release.mjs <stage-directory> <base-url> ' +
        '[--full-runtime | --adaptive-runtime [--runtime-history <sha256>:<file> ...]] ' +
        '[--cloudflare-managed-robots] [--previous-stage <directory> ...]');
    }
    const runtimeHistory = (values['runtime-history'] ?? []).map((pinned) => {
      const [, sha256, file] = /^([a-f0-9]{64}):(.+)$/u.exec(pinned) ?? [];
      return { sha256, file };
    });
    const result = await verifyCloudflareRelease(stage, address, { fullRuntime: values['full-runtime']?.[0],
      adaptiveRuntime: values['adaptive-runtime']?.[0], runtimeHistory,
      cloudflareManagedRobots: values['cloudflare-managed-robots']?.[0], previousStages });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
