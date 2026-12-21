import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { cloudflareWorker, latexPilotRuntimePath, runtimeBrotliPath, runtimeObjectVersionHeader } from '../tools/cloudflare-worker.mjs';
import { verifyCloudflareRelease } from '../tools/verify-cloudflare-release.mjs';

const command = promisify(execFile);
const verifier = fileURLToPath(new URL('../tools/verify-cloudflare-release.mjs', import.meta.url));
const siteUrl = 'https://tools.example.test/';
const toolPath = '/jsonl-viewer-en.html';
const arabicHome = '/ar.html';
const arabicTool = '/jsonl-viewer-ar.html';
const archivePath = 'latex/runtime/releases/tl2026-a/cm-super.data.gz';
const wasmPath = 'latex/runtime/releases/tl2026-a/wasm/busytex.wasm';
const retainedPath = 'latex/runtime/releases/tl2026-a/cm-super.raw';
const policy = '<meta name="strata-collaboration" content="local-only">';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

function metadata(path, language, alternate) {
  return '<link rel="canonical" href="' + new URL(path, siteUrl).href + '">\n' +
    '<link rel="alternate" hreflang="' + language + '" href="' + new URL(alternate, siteUrl).href + '">';
}

const pages = {
  '/index.html': ['text/html', metadata('/', 'ar', arabicHome) + '\n<script type="module" src="./assets/reader-abc.js"></script>'],
  [toolPath]: ['text/html', metadata(toolPath, 'ar', arabicTool)],
  [arabicHome]: ['text/html', '<html lang="ar" dir="rtl">\n' + metadata(arabicHome, 'en', '/') + '\n<h1>ملفات</h1>'],
  [arabicTool]: ['text/html', '<html lang="ar" dir="rtl">\n' + metadata(arabicTool, 'en', toolPath) + '\n<h1>عارض JSONL</h1>'],
  '/latex/index.html': ['text/html', policy + '\n<script type="module" src="../assets/latex-xyz.js"></script>'],
  '/robots.txt': ['text/plain', 'User-agent: *\nAllow: /\n\nSitemap: ' + siteUrl + 'sitemap.xml\n'],
  '/sitemap.xml': ['application/xml', '<urlset>' + ['/', toolPath, arabicHome, arabicTool]
    .map((path) => '<url><loc>' + new URL(path, siteUrl).href + '</loc></url>').join('') + '</urlset>'],
  '/assets/reader-abc.js': ['text/javascript', 'export const reader = true;'],
  '/assets/latex-xyz.js': ['application/javascript', 'export const latex = true;'],
};
const combinedPages = {
  ...pages,
  '/latex-pilot/index.html': ['text/html', '<meta name="strata-collaboration" content="account-preview"><meta name="robots" content="noindex">'],
};

async function write(root, path, bytes) {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, bytes);
}

async function sealRuntimeReceipt(stage, receipt, name = 'runtime-receipt.json') {
  const bytes = JSON.stringify(receipt);
  await write(stage, name, bytes);
  return { file: join(stage, name), sha256: digest(bytes) };
}

function wholeRuntimeRequests(requests) {
  return requests.filter(({ method, path, headers }) => method === 'GET' && path.includes('/runtime/') && !headers.range);
}

async function preview(t, rewrite = (_request, result) => result, { builtPages = pages, publicAccountApi, encodedWasm } = {}) {
  const stage = await mkdtemp(join(tmpdir(), 'strata-readback-'));
  t.after(() => rm(stage, { recursive: true, force: true }));
  for (const [path, [, body]] of Object.entries(builtPages)) await write(stage, 'assets' + path, body);
  const objects = [];
  const uploads = new Map();
  for (const [index, path] of [archivePath, wasmPath, retainedPath].entries()) {
    const payload = path === wasmPath && encodedWasm ? Buffer.alloc(256, 7) :
      Buffer.from(Array.from({ length: 256 }, (_, byte) => (byte + index) % 256));
    const sha256 = createHash('sha256').update(payload).digest('hex');
    const entry = { path, bytes: payload.length, sha256 };
    if (path === wasmPath && encodedWasm) {
      const encoded = brotliCompressSync(encodedWasm === 'different' ? Buffer.alloc(payload.length, 8) : payload);
      entry.brotli = { bytes: encoded.length, sha256: createHash('sha256').update(encoded).digest('hex') };
      const key = runtimeBrotliPath(path, entry.brotli.sha256);
      uploads.set(key, encoded);
      await write(stage, 'r2/' + key, encoded);
    }
    objects.push(entry);
    uploads.set(path, payload);
    if (path !== retainedPath) await write(stage, 'r2/' + path, payload);
  }
  await write(stage, 'runtime-objects.json', JSON.stringify({ staticFiles: Object.keys(builtPages).length, objects, publicAccountApi }));
  await write(stage, 'worker.mjs', await readFile(new URL('../tools/cloudflare-worker.mjs', import.meta.url)));
  await write(stage, 'client-network.mjs', await readFile(new URL('../src/shared/client-network.js', import.meta.url)));
  await write(stage, 'index.mjs', "import { cloudflareWorker } from './worker.mjs';\n");
  const latexPilot = '/latex-pilot/index.html' in builtPages;
  const runtimePaths = objects.map(({ path }) => '/' + path);
  if (latexPilot) runtimePaths.push(...runtimePaths.map(latexPilotRuntimePath));
  await write(stage, 'wrangler.json', JSON.stringify({ name: 'release-fixture', assets: { run_worker_first: runtimePaths } }));
  await write(stage, 'assets/_headers', '/*\n  X-Content-Type-Options: nosniff\n');
  await write(stage, 'assets/_redirects', '/latex /latex/ 308\n');

  const worker = cloudflareWorker(objects, { latexPilot });
  const versions = new Map([...uploads.keys()].map((path, index) => [path, 'version-' + index + '-initial']));
  const env = {
    ASSETS: {
      fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/latex') {
          url.pathname += '/';
          return Response.redirect(url.href, 308);
        }
        const aliases = { '/': '/index.html', '/latex/': '/latex/index.html' };
        const path = aliases[url.pathname] ?? url.pathname;
        if (!(path in builtPages)) return new Response(null, { status: 404 });
        const [type, body] = builtPages[path];
        const compressed = path === '/index.html';
        const headers = { 'Content-Type': type + '; charset=utf-8' };
        if (compressed) headers['Content-Encoding'] = 'gzip';
        return new Response(compressed ? gzipSync(body) : body, { headers });
      },
    },
    TEX_RATE_LIMIT: { limit: async () => ({ success: true }) },
    TEX_RUNTIME: {
      async head(path) {
        const body = uploads.get(path);
        return body ? { size: body.length, version: versions.get(path) } : null;
      },
      async get(path, { range } = {}) {
        const body = uploads.get(path);
        return { size: body.length, version: versions.get(path), ...(range && { range }),
          body: range ? body.subarray(range.offset, range.offset + range.length) : body };
      },
    },
  };
  const requests = [];
  const server = createServer(async (incoming, outgoing) => {
    const { method, headers } = incoming;
    const path = incoming.url;
    requests.push({ path, method, headers });
    try {
      const request = new Request(origin + path, { method, headers });
      const result = rewrite(request, await worker.fetch(request, env));
      outgoing.writeHead(result.status, Object.fromEntries(result.headers));
      outgoing.end(result.body ? Buffer.from(await result.arrayBuffer()) : undefined);
    } catch (error) {
      outgoing.writeHead(500).end(error.message);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  return { stage, origin, requests, uploads, versions };
}

test('verifies both Wasm representations and the decoded body of the served Brotli object', async (t) => {
  const { stage, origin, requests } = await preview(t, undefined, { encodedWasm: true });
  const receipt = await verifyCloudflareRelease(stage, origin, { fullRuntime: true });
  const { brotli, encoding, fullSha256, etag, ranges } = receipt.runtime.find(({ path }) => path === wasmPath);
  assert.equal(encoding, 'identity');
  assert.equal(brotli.encoding, 'br');
  assert.equal(brotli.decodedSha256, fullSha256);
  assert.equal(brotli.fullSha256, brotli.sha256);
  assert.notEqual(brotli.etag, etag);
  assert.equal(ranges[0].ifRange, etag);
  assert(requests.some(({ path, method, headers }) => path === '/' + wasmPath && method === 'GET' && headers['accept-encoding'] === 'br'));

  await unlink(join(stage, 'r2', runtimeBrotliPath(wasmPath, brotli.sha256)));
  await assert.rejects(verifyCloudflareRelease(stage, origin), /missing its staged Brotli object/);
});

test('rejects a staged Brotli digest whose decoded bytes differ from the original', async (t) => {
  const { stage, origin, requests } = await preview(t, undefined, { encodedWasm: 'different' });
  await assert.rejects(verifyCloudflareRelease(stage, origin), /Staged R2 file .*\.br: Body SHA-256 differs/);
  assert.deepEqual(requests, []);
});

test('prints a bounded anonymous release receipt with exact asset and range responses', async (t) => {
  const { stage, origin, requests } = await preview(t, (request, result) => new URL(request.url).pathname === '/latex'
    ? new Response(null, { status: 308, headers: { Location: '/latex/?lang=en' } }) : result);
  const { stdout, stderr } = await command(process.execPath, [verifier, stage, origin]);
  const receipt = JSON.parse(stdout);
  assert.equal(stderr, '');
  assert.equal(receipt.origin, origin);
  assert.equal(receipt.siteUrl, siteUrl);
  assert.equal(receipt.redirect.location, origin + '/latex/?lang=en');
  assert.equal(receipt.missing.status, 404);
  assert.deepEqual(receipt.staticResponses.map(({ path }) => path), [
    '/', toolPath, arabicHome, arabicTool, '/latex/', '/robots.txt', '/sitemap.xml', '/assets/reader-abc.js', '/assets/latex-xyz.js',
  ]);
  assert.equal(receipt.runtimeMode, 'ranges');
  assert.deepEqual(receipt.runtime.map(({ path, type }) => [path, type]), [[archivePath, 'application/gzip'], [wasmPath, 'application/wasm']]);
  assert.deepEqual(receipt.runtime[1].ranges, [
    { contentRange: 'bytes 0-63/256', bytes: 64, requestRange: 'bytes=0-63', ifRange: receipt.runtime[1].etag },
    { contentRange: 'bytes 192-255/256', bytes: 64, requestRange: 'Bytes=-64', ifRange: null },
  ]);
  assert.ok(receipt.runtime.every(({ fullSha256 }) => !fullSha256));
  assert.deepEqual(receipt.retainedRuntimePaths, [retainedPath]);
  assert.deepEqual(receipt.retainedRuntime.map(({ path, type, bytes }) => [path, type, bytes]), [
    [retainedPath, 'application/octet-stream', 256],
  ]);
  assert.equal(requests.length, 18);
  assert.ok(requests.every(({ headers }) => !headers.authorization && !headers.cookie));
  assert.ok(requests.slice(0, 5).every(({ headers }) => headers.accept === 'text/html'));
  assert.deepEqual(requests.filter(({ path }) => path === '/' + archivePath)
    .map(({ method, headers }) => [method, headers.range, headers['if-range']]), [
    ['HEAD', undefined, undefined], ['GET', 'bytes=0-63', receipt.runtime[0].etag], ['GET', 'Bytes=-64', undefined],
  ]);
  assert.deepEqual(requests.filter(({ path }) => path === '/' + retainedPath).map(({ method }) => method), ['HEAD']);
  assert.ok(requests.filter(({ headers }) => headers.range).every(({ headers }) => headers['accept-encoding'].includes('gzip')));
});

test('fails readback if a retained runtime object is missing or has the wrong size', async (t) => {
  const { stage, origin, uploads, requests } = await preview(t);
  uploads.set(retainedPath, Buffer.alloc(255));
  await assert.rejects(verifyCloudflareRelease(stage, origin), /HEAD .*cm-super\.raw: Expected HTTP 200, received 502/);
  uploads.delete(retainedPath);
  await assert.rejects(verifyCloudflareRelease(stage, origin), /HEAD .*cm-super\.raw: Expected HTTP 200, received 404/);
  assert.deepEqual(requests.filter(({ path }) => path === '/' + retainedPath).map(({ method }) => method), ['HEAD', 'HEAD']);
});

test('fails the command for stale HTML despite a successful status and MIME', async (t) => {
  const { stage, origin, requests } = await preview(t, (request, result) => {
    if (new URL(request.url).pathname !== toolPath || request.headers.get('accept') !== 'text/html') return result;
    return new Response(pages[toolPath][1].replace('jsonl', 'jsonx'), { headers: result.headers });
  });
  await assert.rejects(command(process.execPath, [verifier, stage, origin]), {
    code: 1, stderr: /GET \/jsonl-viewer-en\.html: Body SHA-256 differs/,
  });
  assert.deepEqual(requests.map(({ path }) => path), ['/', toolPath]);
});

test('fails when the host redirects an Arabic homepage or falls back to the English task', async (t) => {
  let invalidPath = arabicHome;
  const { stage, origin } = await preview(t, (request, result) => {
    if (new URL(request.url).pathname !== invalidPath) return result;
    return invalidPath === arabicHome
      ? new Response(null, { status: 308, headers: { Location: '/' } })
      : new Response(pages[toolPath][1], { headers: result.headers });
  });
  await assert.rejects(verifyCloudflareRelease(stage, origin), /GET \/ar\.html: Expected HTTP 200, received 308/);
  invalidPath = arabicTool;
  await assert.rejects(verifyCloudflareRelease(stage, origin), /GET \/jsonl-viewer-ar\.html: Expected \d+ body bytes, received \d+/);
});

test('keeps an unlisted Arabic task reachable while enforcing consistent robots, sitemap and alternate links', async (t) => {
  const scope = '<div data-index-languages="en de"></div>';
  const noindex = '<meta name="robots" content="noindex, follow">';
  const english = pages[toolPath][1].split('\n')[0] + scope;
  const arabic = pages[arabicTool][1].split('\n').slice(0, 2).join('\n') + noindex + scope;
  const sitemap = pages['/sitemap.xml'][1].replace('<url><loc>' + new URL(arabicTool, siteUrl).href + '</loc></url>', '');
  const builtPages = { ...pages, [toolPath]: ['text/html', english], [arabicTool]: ['text/html', arabic],
    '/sitemap.xml': ['application/xml', sitemap] };
  const { stage, origin, requests } = await preview(t, undefined, { builtPages });
  await verifyCloudflareRelease(stage, origin);
  const count = requests.length;
  for (const [path, invalid] of [[arabicTool, arabic.replace(noindex, '')], [arabicTool, arabic.replace(scope, '')],
    [toolPath, pages[toolPath][1] + scope], ['/sitemap.xml', pages['/sitemap.xml'][1]]]) {
    await write(stage, 'assets' + path, invalid);
    await assert.rejects(verifyCloudflareRelease(stage, origin), /Staged Arabic route lacks matching/u);
    await write(stage, 'assets' + path, builtPages[path][1]);
    assert.equal(requests.length, count);
  }
});

test('requires the Arabic task to point to its equivalent English page before HTTP readback', async (t) => {
  const { stage, origin, requests } = await preview(t);
  const html = pages[arabicTool][1].replace(new URL(toolPath, siteUrl).href, siteUrl);
  await write(stage, 'assets' + arabicTool, html);
  await assert.rejects(verifyCloudflareRelease(stage, origin), /Staged Arabic route lacks matching .*: \/jsonl-viewer-ar\.html/);
  assert.equal(requests.length, 0);
});

test('rejects an indexing exclusion on the staged HTML responses even when their bodies match', async (t) => {
  let route = '/';
  let robots = 'index, max-image-preview:none';
  const { stage, origin } = await preview(t, (request, result) => {
    if (new URL(request.url).pathname === route) result.headers.set('X-Robots-Tag', robots);
    return result;
  });
  await verifyCloudflareRelease(stage, origin);
  for (const [path, directive] of [
    ['/', 'noindex, follow'],
    [toolPath, 'Googlebot: nofollow, NOINDEX'],
    [arabicHome, 'noindex'],
    ['/latex/', 'Bingbot: NONE'],
  ]) {
    route = path;
    robots = directive;
    await assert.rejects(verifyCloudflareRelease(stage, origin), {
      message: 'GET ' + path + ': X-Robots-Tag excludes the public HTML from search indexing.',
    });
  }
});

test('accepts a Cloudflare managed prefix only when selected and the staged crawler policy remains intact', async (t) => {
  const robotText = pages['/robots.txt'][1];
  const managed = (content) => '# Managed crawler preferences\n\n# BEGIN Cloudflare Managed content\n\n' +
    content + '\n# END Cloudflare Managed Content\n\n';
  const openSearch = 'User-agent: *\nContent-Signal: search=yes,ai-train=no,use=reference\nAllow: /\n\n' +
    'User-agent: Google-Extended\nDisallow: /\n';
  let prefix = managed(openSearch);
  let footer = robotText;
  const { stage, origin } = await preview(t, (request, result) => new URL(request.url).pathname === '/robots.txt'
    ? new Response(prefix + footer, { headers: result.headers }) : result);
  await assert.rejects(verifyCloudflareRelease(stage, origin), /Body exceeds the expected/);
  const options = { cloudflareManagedRobots: true };
  const { staticResponses } = await verifyCloudflareRelease(stage, origin, options);
  const robots = staticResponses.find(({ path }) => path === '/robots.txt');
  assert.equal(robots.hostedPolicy, 'cloudflare-managed');
  assert.equal(robots.stagedSha256, createHash('sha256').update(robotText).digest('hex'));
  assert.notEqual(robots.sha256, robots.stagedSha256);

  prefix = managed(openSearch + '\nUser-agent: Googlebot # search crawler\nDisallow: /\n');
  await assert.rejects(verifyCloudflareRelease(stage, origin, options), /restrict ordinary search crawling/);
  prefix = managed(openSearch + '\nUser-agent: Bingbot\nContent-Signal: search = no\n');
  await assert.rejects(verifyCloudflareRelease(stage, origin, options), /restrict ordinary search crawling/);
  prefix = managed(openSearch);
  footer = robotText.replace('sitemap.xml', 'other.xml');
  await assert.rejects(verifyCloudflareRelease(stage, origin, options), /does not retain the staged crawler policy/);
});

test('rejects an encoded runtime range even if the range status and length look valid', async (t) => {
  const { stage, origin, requests } = await preview(t, (request, result) => {
    if (!request.headers.has('range')) return result;
    result.headers.set('Content-Encoding', 'gzip');
    return result;
  });
  await assert.rejects(verifyCloudflareRelease(stage, origin), /GET .*cm-super\.data\.gz: Unexpected transport Content-Encoding gzip/);
  assert.deepEqual(requests.slice(-2).map(({ method }) => method), ['HEAD', 'GET']);
});

test('full mode streams each object once and detects corruption outside either sample', async (t) => {
  const { stage, origin, requests, uploads } = await preview(t);
  const fullOptions = { fullRuntime: true };
  const receipt = await verifyCloudflareRelease(stage, origin, fullOptions);
  assert.equal(receipt.runtimeMode, 'full');
  assert.ok(receipt.runtime.every(({ fullSha256, etag }) => etag === '"sha256-' + fullSha256 + '"'));
  assert.deepEqual(requests.filter(({ method, path, headers }) => method === 'GET' && !headers.range && path.includes('/runtime/')).map(({ path }) => path), [
    '/' + archivePath, '/' + wasmPath,
  ]);

  uploads.get(archivePath)[128] ^= 255;
  assert.equal((await verifyCloudflareRelease(stage, origin)).runtimeMode, 'ranges');
  await assert.rejects(verifyCloudflareRelease(stage, origin, fullOptions), /GET .*cm-super\.data\.gz: Body SHA-256 differs/);
});

test('adaptive runtime carries a sealed whole-body proof across site releases with only 256 bytes of current ranges', async (t) => {
  const versionPage = (commit) => ['application/json', JSON.stringify({ commit, component: 'public' })];
  const builtPages = { ...pages, '/version.json': versionPage('a'.repeat(40)) };
  const { stage, origin, requests, versions } = await preview(t, undefined, { builtPages, encodedWasm: true });
  const releaseA = await (await fetch(origin + '/version.json')).json();
  const initial = await verifyCloudflareRelease(stage, origin, { adaptiveRuntime: true });
  const seed = await sealRuntimeReceipt(stage, initial);
  assert.equal(initial.runtimeAttestationVersion, 1);
  assert.match(initial.runtimeDistributionSha256, /^[a-f0-9]{64}$/u);
  assert.equal(initial.runtime[0].providerVersion, digest(versions.get(archivePath)));
  assert.equal(initial.runtime[1].brotli.providerVersion, digest(versions.get(initial.runtime[1].brotli.objectPath)));
  assert.equal(initial.runtime[1].brotli.verification, 'full');
  assert.equal(initial.runtime[1].brotli.fullSha256, initial.runtime[1].brotli.sha256);
  assert.equal(initial.runtimeBodyBytes, 256 + 512 + initial.runtime[1].brotli.bytes);
  assert.equal(wholeRuntimeRequests(requests).length, 3);

  const successor = await mkdtemp(join(tmpdir(), 'strata-readback-successor-'));
  t.after(() => rm(successor, { recursive: true, force: true }));
  await cp(stage, successor, { recursive: true });
  const nextEntry = '/assets/reader-def.js';
  builtPages['/index.html'] = ['text/html', pages['/index.html'][1].replace('reader-abc.js', 'reader-def.js')];
  builtPages['/version.json'] = versionPage('b'.repeat(40));
  builtPages[nextEntry] = ['text/javascript', 'export const reader = "successor";'];
  for (const path of ['/index.html', '/version.json', nextEntry]) await write(successor, 'assets' + path, builtPages[path][1]);
  const releaseB = await (await fetch(origin + '/version.json')).json();
  assert.notEqual(releaseB.commit, releaseA.commit);
  requests.length = 0;
  const { stdout, stderr } = await command(process.execPath,
    [verifier, successor, origin, '--adaptive-runtime', '--runtime-history', seed.sha256 + ':' + seed.file]);
  const receipt = JSON.parse(stdout);
  assert.equal(stderr, '');
  assert.equal(receipt.runtimeMode, 'adaptive');
  assert.equal(receipt.runtimeDistributionSha256, initial.runtimeDistributionSha256);
  assert.notEqual(receipt.staticResponses[0].sha256, initial.staticResponses[0].sha256);
  assert(receipt.staticResponses.some(({ path }) => path === nextEntry));
  assert(receipt.runtime.every(({ verification, reusedFrom, fullSha256 }) =>
    verification === 'reused' && reusedFrom === seed.sha256 && !fullSha256));
  assert.equal(receipt.runtime[1].brotli.reusedFrom, seed.sha256);
  assert.equal(receipt.runtime[1].brotli.fullSha256, undefined);
  assert.equal(receipt.runtime[1].brotli.decodedSha256, undefined);
  assert.equal(receipt.runtimeBodyBytes, 256);
  assert.equal(receipt.runtime.flatMap(({ ranges }) => ranges).reduce((bytes, range) => bytes + range.bytes, 0), 256);
  assert.deepEqual(wholeRuntimeRequests(requests), []);
  assert.equal(requests.filter(({ method, path }) => method === 'HEAD' && path === '/' + wasmPath).length, 2);
  assert(requests.filter(({ path }) => path.includes('/runtime/')).every(({ headers }) => headers['cache-control'] === 'no-cache'));

  const sampledOnly = await sealRuntimeReceipt(successor, receipt, 'sampled-receipt.json');
  requests.length = 0;
  const third = await verifyCloudflareRelease(successor, origin, { adaptiveRuntime: true, runtimeHistory: [sampledOnly] });
  assert(third.runtime.every(({ verification }) => verification === 'full'));
  assert.equal(wholeRuntimeRequests(requests).length, 3);
});

test('verifies both runtime routes of a combined release with four ranges per object and no duplicate whole reads', async (t) => {
  const { stage, origin, requests } = await preview(t, undefined, { builtPages: combinedPages, encodedWasm: true });
  const first = await verifyCloudflareRelease(stage, origin, { adaptiveRuntime: true });
  assert.equal(first.runtimeBodyBytes, 512 + 512 + first.runtime[1].brotli.bytes);
  assert.equal(wholeRuntimeRequests(requests).length, 3);
  assert(wholeRuntimeRequests(requests).every(({ path }) => path.startsWith('/latex/')));
  const seed = await sealRuntimeReceipt(stage, first);

  requests.length = 0;
  const { stdout } = await command(process.execPath,
    [verifier, stage, origin, '--adaptive-runtime', '--runtime-history', seed.sha256 + ':' + seed.file]);
  const receipt = JSON.parse(stdout);
  assert.equal(receipt.runtimeBodyBytes, 512);
  assert.deepEqual(wholeRuntimeRequests(requests), []);
  assert(receipt.runtime.every(({ verification }) => verification === 'reused'));
  assert.equal(receipt.runtime[1].brotli.verification, 'reused');
  for (const [index, original] of receipt.runtime.entries()) {
    const alias = receipt.pilotRuntime[index];
    const path = latexPilotRuntimePath('/' + original.path);
    assert.equal('/' + alias.path, path);
    assert.deepEqual(alias.ranges, original.ranges);
    assert.equal(alias.providerVersion, original.providerVersion);
    assert.equal(alias.brotli?.providerVersion, original.brotli?.providerVersion);
    assert.equal(alias.brotli?.objectPath, original.brotli?.objectPath);
    assert.equal(requests.filter((request) => request.path === path && request.method === 'HEAD').length, original.brotli ? 2 : 1);
    assert.deepEqual(requests.filter((request) => request.path === path && request.method === 'GET')
      .map(({ headers }) => [headers.range, headers['if-range']]), [['bytes=0-63', original.etag], ['Bytes=-64', undefined]]);
  }
  const retainedAlias = latexPilotRuntimePath('/' + retainedPath);
  assert.equal('/' + receipt.retainedPilotRuntime[0].path, retainedAlias);
  assert.deepEqual(requests.filter(({ path }) => path === retainedAlias).map(({ method }) => method), ['HEAD']);
});

test('a combined release rejects a missing, short or wrong pilot range or conflicting provider version before whole reads', async (t) => {
  const alias = latexPilotRuntimePath('/' + archivePath);
  let injected;
  const { stage, origin, requests } = await preview(t, (request, result) => {
    if (new URL(request.url).pathname !== alias || !injected) return result;
    if (injected === 'missing') return new Response(null, { status: 404 });
    if (injected === 'provider' || (injected === 'suffix provider' && request.headers.get('range') === 'Bytes=-64')) {
      result.headers.set(runtimeObjectVersionHeader, digest('different alias object version'));
    }
    if (!request.headers.has('if-range')) return result;
    if (injected === 'bad range') result.headers.set('Content-Range', 'bytes 1-64/256');
    if (injected === 'short') {
      const headers = new Headers(result.headers);
      headers.set('Content-Length', '63');
      return new Response(Buffer.alloc(63), { status: 206, headers });
    }
    return result;
  }, { builtPages: combinedPages });

  for (const [fault, message] of [
    ['missing', /HEAD \/latex-pilot\/.*: Expected HTTP 200, received 404/],
    ['short', /GET \/latex-pilot\/.*: Expected Content-Length 64, received 63/],
    ['bad range', /GET \/latex-pilot\/.*: Expected Content-Range bytes 0-63\/256, received bytes 1-64\/256/],
    ['provider', /\/latex-pilot\/.*: R2 object version differs from the public runtime/],
    ['suffix provider', /GET \/latex-pilot\/.*: R2 object version differs from the runtime HEAD/],
  ]) {
    injected = fault;
    requests.length = 0;
    await assert.rejects(verifyCloudflareRelease(stage, origin, { adaptiveRuntime: true }), message);
    assert.deepEqual(wholeRuntimeRequests(requests), []);
  }
});

test('adaptive runtime detects a provider overwrite that preserves length, ETag and both ranges', async (t) => {
  const { stage, origin, requests, uploads, versions } = await preview(t);
  const seed = await sealRuntimeReceipt(stage, await verifyCloudflareRelease(stage, origin, { fullRuntime: true }));
  const before = await verifyCloudflareRelease(stage, origin);
  uploads.get(archivePath)[128] ^= 255;
  versions.set(archivePath, 'replacement-object');
  const after = await verifyCloudflareRelease(stage, origin);
  assert.equal(after.runtime[0].etag, before.runtime[0].etag);
  assert.notEqual(after.runtime[0].providerVersion, before.runtime[0].providerVersion);
  assert.deepEqual(after.runtime[0].ranges, before.runtime[0].ranges);
  requests.length = 0;
  await assert.rejects(verifyCloudflareRelease(stage, origin, { adaptiveRuntime: true, runtimeHistory: [seed] }),
    /GET .*cm-super\.data\.gz: Body SHA-256 differs/);
  assert.deepEqual(wholeRuntimeRequests(requests).map(({ path }) => path), ['/' + archivePath]);
});

test('adaptive runtime detects a distinct Brotli wire body with the same length and decoded bytes', async (t) => {
  const { stage, origin, requests, uploads, versions } = await preview(t, undefined, { encodedWasm: true });
  const original = await verifyCloudflareRelease(stage, origin, { fullRuntime: true });
  const seed = await sealRuntimeReceipt(stage, original);
  const { objectPath } = original.runtime[1].brotli;
  const alternative = brotliCompressSync(uploads.get(wasmPath), {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 3, [zlibConstants.BROTLI_PARAM_LGWIN]: 10 },
  });
  assert.equal(alternative.length, uploads.get(objectPath).length);
  assert.notDeepEqual(alternative, uploads.get(objectPath));
  uploads.set(objectPath, alternative);
  versions.set(objectPath, 'replacement-encoded-object');
  requests.length = 0;
  await assert.rejects(verifyCloudflareRelease(stage, origin, { adaptiveRuntime: true, runtimeHistory: [seed] }),
    /GET .*busytex\.wasm: Encoded body SHA-256 differs/);
  assert.deepEqual(wholeRuntimeRequests(requests).map(({ path, headers }) => [path, headers['accept-encoding']]), [
    ['/' + wasmPath, 'br'],
  ]);
});

test('adaptive runtime streams only the affected resource when provider identity is absent or disagrees across probes', async (t) => {
  let version = null;
  const { stage, origin, requests } = await preview(t, (request, result) => {
    if (new URL(request.url).pathname === '/' + archivePath && request.headers.get('range')?.startsWith('Bytes=')) {
      if (version) result.headers.set(runtimeObjectVersionHeader, version);
      else result.headers.delete(runtimeObjectVersionHeader);
    }
    return result;
  });
  version = digest('different version on suffix');
  const initial = await verifyCloudflareRelease(stage, origin, { fullRuntime: true });
  assert.equal(initial.runtime[0].providerVersion, null);
  // Establish a known full-body proof for both objects with matching probe attestations.
  version = digest('version-0-initial');
  const seed = await sealRuntimeReceipt(stage, await verifyCloudflareRelease(stage, origin, { fullRuntime: true }));
  const options = { adaptiveRuntime: true, runtimeHistory: [seed] };
  for (const suffixVersion of [null, digest('changed between HEAD and suffix')]) {
    version = suffixVersion;
    requests.length = 0;
    const receipt = await verifyCloudflareRelease(stage, origin, options);
    assert.deepEqual(receipt.runtime.map(({ verification }) => verification), ['full', 'reused']);
    assert.equal(receipt.runtime[0].providerVersion, null);
    assert.equal(receipt.runtime[0].reuseUnavailable, 'provider-version-unestablished');
    assert.deepEqual(wholeRuntimeRequests(requests).map(({ path }) => path), ['/' + archivePath]);
  }
});

test('adaptive runtime requires pinned history from the same authority, stage routing and exact asset tuple', async (t) => {
  const { stage, origin, requests } = await preview(t);
  const initial = await verifyCloudflareRelease(stage, origin, { fullRuntime: true });
  const seed = await sealRuntimeReceipt(stage, initial);
  const cases = [
    { ...seed, sha256: '0'.repeat(64) },
    { ...seed, file: join(stage, 'missing-prior.json') },
    await sealRuntimeReceipt(stage, { ...initial, origin: 'https://another.example.test' }, 'wrong-origin.json'),
    await sealRuntimeReceipt(stage, { ...initial, siteUrl: 'https://another.example.test/' }, 'wrong-canonical.json'),
    await sealRuntimeReceipt(stage, { ...initial, runtimeAttestationVersion: undefined }, 'old-receipt.json'),
    await sealRuntimeReceipt(stage, { ...initial, runtime: initial.runtime.map((entry) => ({ ...entry, etag: 'W/' + entry.etag })) }, 'weak-etags.json'),
    await sealRuntimeReceipt(stage, { ...initial, runtime: [...initial.runtime, ...initial.runtime] }, 'duplicate-entries.json'),
  ];
  const expectFull = async (pinned) => {
    requests.length = 0;
    const receipt = await verifyCloudflareRelease(stage, origin, { adaptiveRuntime: true, runtimeHistory: [pinned] });
    assert(receipt.runtime.every(({ verification }) => verification === 'full'));
    assert.equal(wholeRuntimeRequests(requests).length, 2);
    return receipt;
  };
  for (const pinned of cases) await expectFull(pinned);
  await write(stage, 'assets/_redirects', '/latex /latex/ 308\n/changed / 302\n');
  assert.notEqual((await expectFull(seed)).runtimeDistributionSha256, initial.runtimeDistributionSha256);
  await unlink(join(stage, 'index.mjs'));
  assert.equal((await expectFull(seed)).runtimeDistributionSha256, undefined);
});

test('adaptive runtime refuses ignored or transformed ranges before reading whole files', async (t) => {
  let rewriteStatus = false;
  let encode = false;
  const { stage, origin, requests } = await preview(t, (request, result) => {
    if (new URL(request.url).pathname !== '/' + wasmPath || !request.headers.has('range')) return result;
    if (rewriteStatus) return new Response(Buffer.alloc(256), { status: 200, headers: result.headers });
    if (encode) result.headers.set('Content-Encoding', 'gzip');
    return result;
  }, { encodedWasm: true });
  const seed = await sealRuntimeReceipt(stage, await verifyCloudflareRelease(stage, origin, { fullRuntime: true }));
  requests.length = 0;
  rewriteStatus = true;
  await assert.rejects(verifyCloudflareRelease(stage, origin, { adaptiveRuntime: true, runtimeHistory: [seed] }),
    /GET .*busytex\.wasm: Expected HTTP 206, received 200/);
  assert.deepEqual(wholeRuntimeRequests(requests), []);
  requests.length = 0;
  rewriteStatus = false;
  encode = true;
  await assert.rejects(verifyCloudflareRelease(stage, origin, { adaptiveRuntime: true }),
    /GET .*busytex\.wasm: Unexpected transport Content-Encoding gzip/);
  assert.deepEqual(wholeRuntimeRequests(requests), []);
});

test('checks the stage and origin before making any request', async (t) => {
  const { stage, origin, requests } = await preview(t);
  await assert.rejects(verifyCloudflareRelease(stage, 'http://tools.example.test'), /Supply an HTTPS origin/);
  await assert.rejects(verifyCloudflareRelease(stage, origin.replace('//', '//name:pass@')), /without credentials/);
  await write(stage, 'r2/' + archivePath, Buffer.alloc(256));
  await assert.rejects(verifyCloudflareRelease(stage, origin), /Staged R2 file .*cm-super\.data\.gz: Body SHA-256 differs/);
  await write(stage, 'assets/latex/index.html', 'Self-hosted');
  await assert.rejects(verifyCloudflareRelease(stage, origin), /missing its public collaboration policy marker/);
  assert.equal(requests.length, 0);
});

test('verifies the account-enabled entry and rejects a divergent tool policy before requesting hosted assets', async (t) => {
  const api = 'https://api.tools.example.test';
  const build = Object.fromEntries(Object.entries(pages).map(([path, [type, body]]) => {
    if (type !== 'text/html') return [path, [type, body]];
    const latex = path === '/latex/index.html';
    const sources = latex ? api + ' wss://api.tools.example.test' : api;
    return [path, [type, `<meta http-equiv="Content-Security-Policy" content="connect-src 'self' ${sources};">` +
      (latex ? body.replace('local-only', 'account-enabled') : body)]];
  }));
  const { stage, origin, requests } = await preview(t, undefined, { builtPages: build, publicAccountApi: api });
  const receipt = await verifyCloudflareRelease(stage, origin);
  assert.equal(receipt.publicAccountApi, api);
  assert.equal(receipt.staticResponses.some(response => response.path === '/latex/'), true);
  const count = requests.length;
  const manifest = JSON.parse(await readFile(join(stage, 'runtime-objects.json'), 'utf8'));
  await write(stage, 'runtime-objects.json', JSON.stringify({ ...manifest, publicAccountApi: 'https://other.test' }));
  await assert.rejects(verifyCloudflareRelease(stage, origin), /does not match the release manifest/);
  await write(stage, 'runtime-objects.json', JSON.stringify(manifest));
  await write(stage, 'assets' + toolPath, build[toolPath][1].replace(api, 'https://other.test'));
  await assert.rejects(verifyCloudflareRelease(stage, origin), /account API must match/);
  assert.equal(requests.length, count);
});

test('checks the full selected static history locally and reads at most two distinct scripts per stage', async (t) => {
  const first = 'assets/reader-OLD00001.js';
  const shared = 'assets/shared-SHARE001.js';
  const other = 'assets/reader-OLD00002.js';
  const style = 'assets/tools-STYLE001.css';
  const current = 'assets/current-NEW00001.js';
  const content = new Map([[first, 'export const old = 1;'], [shared, 'export const shared = 1;'],
    [other, 'export const other = 2;'], [style, 'body { color: red; }'], [current, 'export const current = 3;']]);
  const hosted = new Map(content);
  const { stage, origin, requests } = await preview(t, (request, response) => {
    const path = new URL(request.url).pathname.slice(1);
    return hosted.has(path) ? new Response(hosted.get(path), { headers: { 'Content-Type': 'application/javascript' } }) : response;
  });
  const earlier = join(stage, 'earlier');
  const later = join(stage, 'later');
  for (const [root, paths] of [[earlier, [first, shared, style]], [later, [shared, other, current]]]) {
    await write(root, 'runtime-objects.json', JSON.stringify({ retainedStaticFiles: 0 }));
    await write(root, 'static-assets.json', JSON.stringify({ paths }));
    for (const path of paths) await write(root, 'assets/' + path, content.get(path));
  }
  const currentManifest = await readFile(join(stage, 'runtime-objects.json'), 'utf8');
  await write(stage, 'runtime-objects.json', JSON.stringify({ ...JSON.parse(currentManifest), retainedStaticFiles: 4 }));
  await write(stage, 'static-assets.json', JSON.stringify({ paths: [current] }));
  for (const [path, bytes] of content) await write(stage, 'assets/' + path, bytes);

  const { stdout } = await command(process.execPath, [verifier, stage, origin, '--previous-stage', earlier, '--previous-stage', later]);
  const { retainedStatic } = JSON.parse(stdout);
  assert.equal(retainedStatic.retainedFiles, 4);
  assert.deepEqual(retainedStatic.stages.map(({ verifiedFiles, sampledPaths }) => [verifiedFiles, sampledPaths]), [
    [3, ['/' + first, '/' + shared]], [3, ['/' + other, '/' + current]],
  ]);
  assert.ok(retainedStatic.stages.every(({ inventorySha256 }) => /^[a-f0-9]{64}$/u.test(inventorySha256)));
  assert.deepEqual(retainedStatic.checked.map(({ path }) => path), ['/' + first, '/' + shared, '/' + other, '/' + current]);
  assert.equal(requests.length, 22);
  assert.equal(requests.filter(({ path }) => path === '/' + shared).length, 1);
  assert.equal(requests.some(({ path }) => path === '/' + style), false);

  requests.length = 0;
  await assert.rejects(verifyCloudflareRelease(stage, origin, { previousStages: [earlier] }), /account for 3.*expected 4/);
  await assert.rejects(verifyCloudflareRelease(stage, origin, { previousStages: [earlier, earlier] }), /must be distinct/);
  await write(stage, 'assets/' + style, 'body { color: blu; }');
  const options = { previousStages: [earlier, later] };
  await assert.rejects(verifyCloudflareRelease(stage, origin, options), /retained static asset changed bytes: assets\/tools-STYLE001\.css/);
  assert.equal(requests.length, 0);

  await write(stage, 'assets/' + style, content.get(style));
  hosted.set(other, 'export const other = 9;');
  await assert.rejects(verifyCloudflareRelease(stage, origin, options), /GET .*reader-OLD00002\.js.*Body SHA-256 differs/);
});
