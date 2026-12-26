import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { link, mkdtemp, mkdir, readFile, rm, stat, truncate, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import { webLocales, toolHref } from '../src/app/web-locales.js';
import { prepareCloudflareRelease, siteRecoveryFiles } from '../tools/cloudflare-release.mjs';
import { cloudflareWorker, runtimeBrotliPath } from '../tools/cloudflare-worker.mjs';

const path = 'latex/runtime/releases/tl2026-a/cm-super.data.gz';
const origin = 'https://tools.test';
const payload = Uint8Array.of(31, 139, 8, 0, 5, 9);
const record = { path, bytes: payload.length, sha256: 'a'.repeat(64) };

function fixture(entry = record, options, objects = new Map([[entry.path, payload]])) {
  const reads = [];
  const env = {
    ASSETS: {
      fetch(request) {
        const route = new URL(request.url).pathname;
        const exists = ['/index.html', '/latex/index.html', '/pdf-viewer-en.html'].includes(route);
        return new Response(route, { status: exists ? 200 : 404 });
      },
    },
    TEX_RATE_LIMIT: { limit: async () => ({ success: true }) },
    TEX_RUNTIME: {
      async head(key) {
        reads.push(['head', key]);
        const body = objects.get(key);
        return body ? { size: body.length } : null;
      },
      async get(key, { range } = {}) {
        reads.push(['get', key, range]);
        const body = objects.get(key);
        return body ? { size: body.length, ...(range && { range }),
          body: range ? body.slice(range.offset, range.offset + range.length) : body } : null;
      },
    },
  };
  const worker = cloudflareWorker([entry], options);
  return { reads, env, get: (route, options) => worker.fetch(new Request(origin + route, options), env) };
}

test('passes non-runtime requests to asset routing without touching R2', async () => {
  const { reads, get } = fixture();
  assert.equal(await (await get('/index.html')).text(), '/index.html');
  assert.equal(await (await get('/latex/index.html')).text(), '/latex/index.html');
  assert.equal(await (await get('/pdf-viewer-en.html')).text(), '/pdf-viewer-en.html');
  assert.equal((await get('/missing')).status, 404);
  assert.equal(reads.length, 0);
});

test('serves only opted-in pilot runtime aliases through the original R2 entry', async () => {
  const route = '/' + path;
  const pilot = '/latex-pilot/' + path.slice('latex/'.length);
  const normal = fixture();
  assert.equal((await normal.get(pilot)).status, 404);
  assert.deepEqual(normal.reads, []);

  const { env, get, reads } = fixture(record, { latexPilot: true });
  const keys = [];
  env.TEX_RATE_LIMIT.limit = async ({ key }) => { keys.push(key); return { success: true }; };
  const headers = { 'CF-Connecting-IP': '192.0.2.1' };
  const original = await get(route, { method: 'HEAD', headers });
  const etag = original.headers.get('ETag');
  const alias = await get(pilot, { headers: { ...headers, Range: 'bytes=1-3', 'If-Range': etag } });
  assert.equal(alias.status, 206);
  assert.equal(alias.headers.get('etag'), etag);
  assert.deepEqual(new Uint8Array(await alias.arrayBuffer()), payload.slice(1, 4));
  assert.equal((await get(pilot, { headers: { ...headers, 'If-None-Match': etag } })).status, 304);
  assert.equal((await get(pilot, { method: 'POST' })).status, 405);
  assert.equal((await get('/latex-pilot/sw.js')).status, 404);
  assert.equal((await get(pilot + '/extra')).status, 404);
  assert.deepEqual(keys, Array(3).fill('192.0.2.1'));
  assert.deepEqual(reads, [['head', path], ['get', path, { offset: 1, length: 3 }], ['head', path]]);
});

test('serves full and single-range runtime bytes, including suffixes', async () => {
  const { reads, get } = fixture();
  const route = '/' + path;
  const full = await get(route);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'application/gzip');
  assert.equal(full.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(full.headers.get('content-encoding'), null);
  assert.match(full.headers.get('cache-control'), /no-transform/);
  assert.deepEqual(new Uint8Array(await full.arrayBuffer()), payload);
  for (const [request, offset, length] of [['bytes=1-3', 1, 3], ['bytes=3-', 3, 3], ['bytes=-2', 4, 2],
    ['bytes=5-100', 5, 1], ['Bytes=2-3', 2, 2]]) {
    const result = await get(route, { headers: { Range: request } });
    assert.equal(result.status, 206);
    assert.equal(result.headers.get('content-range'), 'bytes ' + offset + '-' + (offset + length - 1) + '/6');
    assert.equal(result.headers.get('content-length'), String(length));
    assert.deepEqual(new Uint8Array(await result.arrayBuffer()), payload.slice(offset, offset + length));
    assert.deepEqual(reads.at(-1), ['get', path, { offset, length }]);
  }
  assert.equal(reads.length, 6);
});

test('checks presence for validators and bounds and gives a full response on a stale If-Range', async () => {
  const { reads, get } = fixture();
  const route = '/' + path;
  const head = await get(route, { method: 'HEAD', headers: { Range: 'bytes=0-1' } });
  const etag = head.headers.get('etag');
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '6');
  assert.equal(await head.text(), '');
  assert.equal((await get(route, { headers: { 'If-None-Match': 'W/' + etag } })).status, 304);
  const invalid = await get(route, { headers: { Range: 'bytes=6-' } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), 'bytes */6');
  assert.equal((await get(route, { headers: { Range: 'bytes=1-2', 'If-Range': '"earlier"' } })).status, 200);
  assert.equal((await get(route, { headers: { Range: 'bytes=1-2', 'If-Range': etag } })).status, 206);
  assert.deepEqual(reads.map(([operation]) => operation), ['head', 'head', 'head', 'get', 'get']);
});

test('keeps Wasm ranges in the unencoded representation', async () => {
  const wasm = { ...record, path: 'latex/runtime/releases/tl2026-a/wasm/busytex.wasm' };
  const { get } = fixture(wasm);
  const result = await get('/' + wasm.path, { headers: { Range: 'bytes=1-2', 'Accept-Encoding': 'gzip' } });
  assert.equal(result.status, 206);
  assert.equal(result.headers.get('content-type'), 'application/wasm');
  assert.equal(result.headers.get('content-encoding'), 'identity');
  assert.equal(result.headers.get('content-length'), '2');
  assert.deepEqual(new Uint8Array(await result.arrayBuffer()), payload.slice(1, 3));
});

const wasmPath = 'latex/runtime/releases/tl2026-a/wasm/busytex.wasm';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const rawWasm = Buffer.alloc(256, 3);
const encodedWasm = brotliCompressSync(rawWasm);
const wasm = { path: wasmPath, bytes: rawWasm.length, sha256: sha256(rawWasm),
  brotli: { bytes: encodedWasm.length, sha256: sha256(encodedWasm) } };
const encodedPath = runtimeBrotliPath(wasmPath, wasm.brotli.sha256);
const wasmObjects = new Map([[wasmPath, rawWasm], [encodedPath, encodedWasm]]);
const originalTag = '"sha256-' + wasm.sha256 + '"';
const encodedTag = '"sha256-' + wasm.brotli.sha256 + '"';

test('negotiates the precompressed full Wasm with a representation-specific validator', async () => {
  const { reads, get, env } = fixture(wasm, { latexPilot: true }, wasmObjects);
  const route = '/' + wasmPath;
  const offered = { 'Accept-Encoding': 'gzip, br' };
  const full = await get(route, { headers: offered });
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'application/wasm');
  assert.equal(full.headers.get('content-encoding'), 'br');
  assert.equal(full.headers.get('content-length'), String(encodedWasm.length));
  assert.equal(full.headers.get('x-strata-decoded-length'), String(rawWasm.length));
  assert.equal(full.headers.get('accept-ranges'), 'none');
  assert.equal(full.headers.get('etag'), encodedTag);
  assert.equal(full.headers.get('vary'), 'Accept-Encoding, Range');
  assert.match(full.headers.get('cache-control'), /immutable, no-transform/u);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), encodedWasm);
  assert.deepEqual(reads, [['get', encodedPath, undefined]]);

  const pilot = '/latex-pilot/' + wasmPath.slice('latex/'.length);
  const head = await get(pilot, { method: 'HEAD', headers: offered });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), String(encodedWasm.length));
  assert.equal(head.headers.get('x-strata-decoded-length'), String(rawWasm.length));
  assert.equal(head.headers.get('etag'), encodedTag);
  assert.equal(await head.text(), '');
  assert.deepEqual(reads.at(-1), ['head', encodedPath]);

  for (const offer of ['identity', '', 'gzip', 'br;q=0, *;q=1', 'br;q=0.2, identity;q=0.8']) {
    const raw = await get(route, { headers: { 'Accept-Encoding': offer } });
    assert.equal(raw.headers.get('content-encoding'), 'identity', offer);
    assert.equal(raw.headers.get('vary'), 'Accept-Encoding, Range', offer);
    assert.equal(raw.headers.get('etag'), originalTag, offer);
    assert.deepEqual(Buffer.from(await raw.arrayBuffer()), rawWasm, offer);
  }
  const adjusted = new Request(origin + route, { headers: offered });
  Object.defineProperty(adjusted, 'cf', { value: { clientAcceptEncoding: null } });
  const raw = await cloudflareWorker([wasm]).fetch(adjusted, env);
  assert.equal(raw.headers.get('content-encoding'), 'identity');
  await raw.body.cancel();

  const unchanged = await get(route, { headers: { ...offered, 'If-None-Match': 'W/' + encodedTag } });
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.headers.get('vary'), 'Accept-Encoding, Range');
  assert.equal(unchanged.headers.get('etag'), encodedTag);
  assert.equal(unchanged.headers.get('x-strata-decoded-length'), null);
  assert.equal((await get(route, { headers: { ...offered, 'If-None-Match': originalTag } })).status, 200);
  const readsBeforeDirect = reads.length;
  assert.equal((await get('/' + encodedPath)).status, 404);
  assert.equal(reads.length, readsBeforeDirect);
});

test('keeps original Wasm ranges, strong If-Range and failures when a Brotli object exists', async () => {
  const { get, reads, env } = fixture(wasm, undefined, wasmObjects);
  const route = '/' + wasmPath;
  const request = { 'Accept-Encoding': 'br', Range: 'bytes=1-2' };
  const ranged = await get(route, { headers: { ...request, 'If-Range': originalTag } });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('content-range'), 'bytes 1-2/256');
  assert.equal(ranged.headers.get('x-strata-decoded-length'), null);
  assert.equal(ranged.headers.get('content-encoding'), 'identity');
  assert.equal(ranged.headers.get('etag'), originalTag);
  assert.equal(ranged.headers.get('vary'), 'Accept-Encoding, Range');
  assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), rawWasm.subarray(1, 3));
  for (const tag of [encodedTag, 'W/' + originalTag, '"old"']) {
    const result = await get(route, { headers: { ...request, 'If-Range': tag } });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('etag'), originalTag);
    assert.equal(result.headers.get('content-encoding'), 'identity');
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), rawWasm);
  }
  const invalid = await get(route, { headers: { ...request, Range: 'bytes=256-' } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), 'bytes */256');
  assert.deepEqual(reads, [['get', wasmPath, { offset: 1, length: 2 }],
    ['get', wasmPath, undefined], ['get', wasmPath, undefined], ['get', wasmPath, undefined], ['head', wasmPath]]);

  env.TEX_RUNTIME.get = async () => null;
  const missing = await get(route, { headers: { 'Accept-Encoding': 'br' } });
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
  env.TEX_RUNTIME.get = async () => ({ size: encodedWasm.length + 1, body: new ReadableStream() });
  const invalidSize = await get(route, { headers: { 'Accept-Encoding': 'br' } });
  assert.equal(invalidSize.status, 502);
  assert.equal(invalidSize.headers.get('cache-control'), 'no-store');
});

test('keeps missing or mismatched runtime objects out of the public cache', async () => {
  const { env, reads, get } = fixture();
  env.TEX_RUNTIME.get = async () => null;
  const missing = await get('/' + path);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
  env.TEX_RUNTIME.head = async () => ({ size: 100 });
  const mismatch = await get('/' + path, { method: 'HEAD' });
  assert.equal(mismatch.status, 502);
  assert.equal(mismatch.headers.get('cache-control'), 'no-store');
  assert.equal((await get('/' + path, { method: 'POST' })).status, 405);
  assert.equal((await get('/latex/runtime/releases/tl2026-z/private.raw')).status, 404);
  assert.equal(reads.length, 0);
});

test('rejects runtime data when the storage reply reports different bytes or omits the body', async () => {
  const { env, get } = fixture();
  const requests = [];
  let cancellations = 0;
  for (const [header, returned] of [['bytes=-2', { offset: 1, length: 2 }],
    ['bytes=-2', { offset: 4, length: 1 }], ['bytes=-2', undefined], [undefined, { offset: 1, length: 5 }]]) {
    env.TEX_RUNTIME.get = async (key, { range } = {}) => {
      requests.push([key, range]);
      return { size: payload.length, range: returned, body: new ReadableStream({ cancel() { cancellations++; } }) };
    };
    const result = await get('/' + path, header ? { headers: { Range: header } } : {});
    assert.equal(result.status, 502);
    assert.equal(result.headers.get('content-range'), null);
    assert.equal(result.headers.get('etag'), null);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(await result.text(), '');
  }
  assert.deepEqual(requests, [...Array(3).fill([path, { offset: 4, length: 2 }]), [path, undefined]]);
  assert.equal(cancellations, 4);
  env.TEX_RUNTIME.get = async () => ({ size: payload.length, range: { offset: 0, length: payload.length } });
  assert.equal((await get('/' + path)).status, 502);

  env.TEX_RUNTIME.get = async () => ({ size: payload.length + 1, body: new ReadableStream({
    cancel() { cancellations++; throw new Error('The storage stream already failed.'); },
  }) });
  const failedCleanup = await get('/' + path);
  assert.equal(cancellations, 5);
  assert.equal(failedCleanup.status, 502);
  assert.equal(failedCleanup.headers.get('cache-control'), 'no-store');
  assert.equal(await failedCleanup.text(), '');
});

test('gives a retry hint for an unavailable runtime object without repeating the storage request', async () => {
  const { env, reads, get } = fixture();
  const available = env.TEX_RUNTIME;
  const attempted = [];
  env.TEX_RUNTIME = {
    async get(key, { range } = {}) { attempted.push(['get', key, range]); throw new Error('Storage unavailable'); },
    async head(key) { attempted.push(['head', key]); throw new Error('Storage unavailable'); },
  };
  const route = '/' + path;
  for (const options of [{ headers: { Range: 'bytes=1-2' } }, { method: 'HEAD' }]) {
    const response = await get(route, options);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('retry-after'), '5');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('etag'), null);
    assert.equal(await response.text(), '');
  }
  assert.deepEqual(attempted, [['get', path, { offset: 1, length: 2 }], ['head', path]]);
  assert.equal((await get('/pdf-viewer-en.html')).status, 200);
  env.TEX_RUNTIME = available;
  const retried = await get(route, { headers: { Range: 'bytes=1-2' } });
  assert.equal(retried.status, 206);
  assert.deepEqual(new Uint8Array(await retried.arrayBuffer()), payload.slice(1, 3));
  assert.deepEqual(reads, [['get', path, { offset: 1, length: 2 }]]);
});

test('applies the runtime limit ahead of R2 and leaves public tools available', async () => {
  const { env, reads, get } = fixture();
  const keys = [];
  env.TEX_RATE_LIMIT.limit = async ({ key }) => {
    keys.push(key);
    return { success: false };
  };
  const blocked = await get('/' + path, { headers: { 'CF-Connecting-IP': '192.0.2.10', Range: 'bytes=1-2' } });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('retry-after'), '60');
  assert.equal(blocked.headers.get('cache-control'), 'no-store');
  assert.equal((await get('/' + path, { method: 'HEAD' })).status, 429);
  assert.deepEqual(keys, ['192.0.2.10', 'unknown-client']);
  assert.equal((await get('/pdf-viewer-en.html')).status, 200);
  env.TEX_RATE_LIMIT.limit = async () => { throw new Error('Limiter unavailable'); };
  const unavailable = await get('/' + path);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get('retry-after'), '5');
  assert.deepEqual(reads, []);
});

test('stages a private content-addressed counterpart for the large BusyTeX binary', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'strata-cloudflare-brotli-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const dist = join(tmp, 'dist');
  const stage = join(tmp, 'stage');
  const input = join(dist, wasmPath);
  await mkdir(dirname(input), { recursive: true });
  await writeFile(join(dist, 'index.html'), 'directory');
  await writeFile(join(dist, 'latex/index.html'), '<meta name="strata-collaboration" content="local-only">editor');
  await writeFile(join(dist, 'robots.txt'), 'Allow: /\n');
  await writeFile(input, Buffer.of(0, 97, 115, 109, 1, 0, 0, 0));
  await truncate(input, 25 * 1024 * 1024 + 1);

  const result = await prepareCloudflareRelease(dist, stage, 'public-tex-runtime', [], { shareImmutableInputs: true });
  const [entry] = result.objects;
  assert.equal(entry.path, wasmPath);
  const variant = runtimeBrotliPath(entry.path, entry.brotli.sha256);
  const encoded = await readFile(join(stage, 'r2', variant));
  assert.equal(encoded.length, entry.brotli.bytes);
  assert.equal(sha256(encoded), entry.brotli.sha256);
  assert.equal(sha256(brotliDecompressSync(encoded)), entry.sha256);
  assert.equal((await stat(input)).size, entry.bytes);
  await assert.rejects(stat(join(stage, 'assets', variant)), { code: 'ENOENT' });
  const config = JSON.parse(await readFile(join(stage, 'wrangler.json'), 'utf8'));
  assert.deepEqual(config.assets.run_worker_first, ['/' + wasmPath]);
});

test('stages only oversized public TeX files in R2 and preserves an earlier manifest', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'strata-cloudflare-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const dist = join(tmp, 'dist');
  const stage = join(tmp, 'stage');
  const input = join(dist, path);
  await mkdir(dirname(input), { recursive: true });
  await writeFile(join(dist, 'index.html'), 'directory');
  await writeFile(join(dist, 'latex/index.html'), 'editor');
  await writeFile(join(dist, 'robots.txt'), 'Allow: /\n');
  await assert.rejects(prepareCloudflareRelease(dist, stage, 'public-tex-runtime'), /STRATA_PUBLIC_RELEASE=1/);
  await writeFile(join(dist, 'latex/index.html'), '<meta name="strata-collaboration" content="local-only">editor');
  await writeFile(input, payload);
  const size = 25 * 1024 * 1024 + 1;
  await truncate(input, size);
  const prior = { ...record, path: path.replace('tl2026-a', 'tl2026-old'), bytes: size };
  const priorPath = join(tmp, 'previous.json');
  await writeFile(priorPath, JSON.stringify({ objects: [prior] }));
  const result = await prepareCloudflareRelease(dist, stage, 'public-tex-runtime', [priorPath]);
  assert.equal(result.staticFiles, 4);
  assert.equal(result.objects.length, 2);
  assert.deepEqual(result.objects.find((entry) => entry.path === prior.path), prior);
  assert.equal((await stat(join(stage, 'r2', path))).size, size);
  assert.equal((await stat(input)).size, size);
  assert.equal(await readFile(join(stage, 'assets/index.html'), 'utf8'), 'directory');
  const fallback = await readFile(join(stage, 'assets/404.html'), 'utf8');
  assert.match(fallback, /<h1>Page not found<\/h1>/);
  assert.match(fallback, /<meta name="robots" content="noindex">/);
  assert.match(fallback, /<form role="search"/);
  assert.match(fallback, /href="\/latex\/"/);
  assert.match(fallback, /href="\/pdf-editor-en\.html"/);
  assert.doesNotMatch(fallback, /rel="canonical"|(?:src|href)="(?!\/(?!\/))/);
  await assert.rejects(stat(join(dist, '404.html')), { code: 'ENOENT' });
  assert.equal(await readFile(join(stage, 'assets/_redirects'), 'utf8'),
    '/ /index.html 200\n/latex/ /latex/index.html 200\n/latex /latex/ 308\n');
  const htmlCache = '  Cache-Control: public, max-age=0, must-revalidate, no-transform\n';
  const headers = await readFile(join(stage, 'assets/_headers'), 'utf8');
  assert.ok(headers.startsWith("/*\n  Content-Security-Policy: frame-ancestors 'none'\n"));
  for (const header of ['X-Frame-Options: DENY', 'X-Content-Type-Options: nosniff',
    'Referrer-Policy: strict-origin-when-cross-origin', 'Permissions-Policy: geolocation=(), microphone=(), payment=(), usb=()']) {
    assert.ok(headers.includes('  ' + header + '\n'));
  }
  for (const route of ['/', '/latex/', '/*.html', '/latex/sw.js']) assert.ok(headers.includes(route + '\n' + htmlCache));
  assert.doesNotMatch(headers, /immutable/u);
  await assert.rejects(stat(join(stage, 'assets', path)), { code: 'ENOENT' });
  const config = JSON.parse(await readFile(join(stage, 'wrangler.json'), 'utf8'));
  assert.equal(config.assets.html_handling, 'none');
  assert.equal(config.assets.not_found_handling, '404-page');
  assert.deepEqual(config.assets.run_worker_first, [path, prior.path].map((name) => '/' + name));
  assert.deepEqual(config.ratelimits[0].simple, { limit: 30, period: 60 });
  assert.equal(config.routes, undefined);
  await assert.rejects(prepareCloudflareRelease(dist, join(dist, 'staged'), 'public-tex-runtime'), /outside the compiled release/);
  await assert.rejects(prepareCloudflareRelease(dist, stage, 'public-tex-runtime'), { code: 'EEXIST' });
  await writeFile(join(dist, '_redirects'), '/* /index.html 200\n');
  await assert.rejects(prepareCloudflareRelease(dist, join(tmp, 'custom-routing'), 'public-tex-runtime'), /supplies its own asset redirects/);
  await unlink(join(dist, '_redirects'));
  await writeFile(join(dist, '_headers'), '/\n  Cache-Control: no-store\n');
  await assert.rejects(prepareCloudflareRelease(dist, join(tmp, 'custom-headers'), 'public-tex-runtime'), /supplies its own asset headers/);
  await unlink(join(dist, '_headers'));
  await writeFile(priorPath, JSON.stringify({ objects: [{ ...record, bytes: size }] }));
  await assert.rejects(prepareCloudflareRelease(dist, join(tmp, 'conflict'), 'public-tex-runtime', [priorPath]), /immutable runtime URL changed/);
  await writeFile(join(dist, 'unexpected.bin'), payload);
  await truncate(join(dist, 'unexpected.bin'), size);
  await assert.rejects(prepareCloudflareRelease(dist, join(tmp, 'invalid'), 'public-tex-runtime'), /outside the public TeX runtime/);
});

const stager = fileURLToPath(new URL('../tools/cloudflare-release.mjs', import.meta.url));
const publicBucket = 'public-tex-runtime';
const oldScript = 'assets/reader-OLD12345.js';
const newScript = 'assets/reader-NEW12345.js';
const sharedStyle = 'assets/shared-APP12345.css';

async function compiledVersion(root, label, additionalFiles = {}) {
  const files = {
    'index.html': label + ' directory',
    'latex/index.html': '<meta name="strata-collaboration" content="local-only">' + label,
    'robots.txt': label + ' crawl rules',
    ...additionalFiles,
  };
  for (const [path, bytes] of Object.entries(files)) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
  return root;
}

test('stages an explicitly account-enabled public build with matching HTTPS and WebSocket policies', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'strata-public-account-stage-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const api = 'https://api.fellowera.com';
  const csp = (sources) => `<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; connect-src &#39;self&#39; ${sources}; object-src &#39;none&#39;">`;
  const marker = '<meta name="strata-collaboration" content="account-enabled">';
  const pilotMarker = '<meta name="strata-collaboration" content="account-preview">';
  const dist = await compiledVersion(join(directory, 'account-build'), 'account fixture', {
    'index.html': csp(api) + '<link rel="canonical" href="https://fellowera.com/">',
    'latex/index.html': '<head>' + marker + csp(api + ' wss://api.fellowera.com https://raw.githubusercontent.com') +
      '<link rel="canonical" href="https://fellowera.com/latex/"></head>',
    'latex-mcp/index.html': '<head><link rel="canonical" href="https://fellowera.com/latex-mcp/"></head>',
    'robots.txt': 'Sitemap: https://fellowera.com/sitemap.xml',
    'sitemap.xml': '<urlset><loc>https://fellowera.com/</loc><loc>https://fellowera.com/latex/</loc>' +
      '<loc>https://fellowera.com/latex-mcp/</loc></urlset>',
  });
  const pilot = await compiledVersion(join(directory, 'pilot'), 'pilot fixture', {
    'latex/index.html': '<head>' + pilotMarker + '<meta name="robots" content="noindex"></head>',
  });
  const stage = join(directory, 'stage');
  const releaseInputs = join(directory, 'private-inputs');
  const config = { customDomain: 'fellowera.com', latexPilotBuild: pilot, sourceRevision: 'a'.repeat(40), releaseInputs };
  const challenge = '.well-known/openai-apps-challenge';
  const naver = 'naver' + 'b'.repeat(32) + '.html';
  const verification = 'naver-site-verification: ' + naver;
  await mkdir(join(releaseInputs, '.well-known'), { recursive: true });
  await writeFile(join(releaseInputs, '.env'), 'unrelated-local-file');
  await writeFile(join(releaseInputs, naver), verification);
  await writeFile(join(releaseInputs, challenge), 'x'.repeat(43));
  await writeFile(join(releaseInputs, 'release-test-ipv4-prefix.txt'), '198.51.');
  await assert.rejects(prepareCloudflareRelease(dist, stage, publicBucket, [], config), /IPv4 prefix/);
  await writeFile(join(releaseInputs, 'release-test-ipv4-prefix.txt'), '198.51.100.\n');
  const receipt = await prepareCloudflareRelease(dist, stage, publicBucket, [], config);
  assert.equal(receipt.publicAccountApi, api);
  const workerConfig = JSON.parse(await readFile(join(stage, 'wrangler.json'), 'utf8'));
  assert.deepEqual(workerConfig.vars, { RELEASE_TEST_IPV4_PREFIX: '198.51.100.' });
  assert.deepEqual(workerConfig.routes.map(r => r.pattern), ['fellowera.com/*', 'api.fellowera.com/' + challenge]);
  assert.equal(await readFile(join(stage, 'assets', challenge), 'utf8'), 'x'.repeat(43));
  assert.equal(await readFile(join(stage, 'assets', naver), 'utf8'), verification);
  for (const file of ['.env', 'release-test-ipv4-prefix.txt']) {
    await assert.rejects(stat(join(stage, 'assets', file)), { code: 'ENOENT' });
  }
  await assert.rejects(stat(join(dist, challenge)), { code: 'ENOENT' });
  for (const file of ['.env.production', '.dev.vars', 'release-test-ipv4-prefix.txt', 'account.sqlite-wal']) {
    await writeFile(join(dist, file), 'private fixture');
    await assert.rejects(prepareCloudflareRelease(dist, join(directory, 'private-data'), publicBucket, [], config),
      /Remove private configuration/);
    await unlink(join(dist, file));
  }
  await writeFile(join(releaseInputs, challenge), 'invalid fixture');
  await assert.rejects(prepareCloudflareRelease(dist, join(directory, 'bad-proof'), publicBucket, [], config), /verification files/);
  const manifest = JSON.parse(await readFile(join(stage, 'runtime-objects.json'), 'utf8'));
  assert.equal(manifest.publicAccountApi, api);
  const editor = await readFile(join(stage, 'assets/latex/index.html'), 'utf8');
  assert.match(editor, /content="account-enabled"/u);
  assert.match(editor, /wss:\/\/api\.fellowera\.com https:\/\/raw\.githubusercontent\.com;/u);
  assert.doesNotMatch(await readFile(join(stage, 'assets/index.html'), 'utf8'), /raw\.githubusercontent\.com/u);
  assert.match(await readFile(join(stage, 'assets/latex-pilot/index.html'), 'utf8'), /content="account-preview".*content="noindex"/u);
  const headers = await readFile(join(stage, 'assets/_headers'), 'utf8');
  assert.match(headers, /\/latex-pilot\/\n  X-Robots-Tag: noindex/u);
  const guideHeaders = headers.match(/^\/latex-mcp\/\n(?:  .+\n)+/mu)[0];
  assert.doesNotMatch(guideHeaders, /X-Robots-Tag/iu);
  const redirects = await readFile(join(stage, 'assets/_redirects'), 'utf8');
  assert.deepEqual(redirects.split('\n').filter(line => line.startsWith('/latex-mcp')), [
    '/latex-mcp/ /latex-mcp/index.html 200', '/latex-mcp /latex-mcp/ 308', '/latex-mcp/index.html /latex-mcp/ 308',
  ]);
  const rejected = join(directory, 'rejected');
  await writeFile(join(dist, 'latex/index.html'), marker + csp(api));
  await assert.rejects(prepareCloudflareRelease(dist, rejected, publicBucket, [], config), /account API must match/);
  await writeFile(join(dist, 'latex/index.html'), marker + csp(api + ' wss://foreign.test'));
  await assert.rejects(prepareCloudflareRelease(dist, rejected, publicBucket, [], config), /account API must match/);
  await writeFile(join(dist, 'latex/index.html'), marker + pilotMarker);
  await assert.rejects(prepareCloudflareRelease(dist, rejected, publicBucket, [], config), /single public collaboration policy/);
});

test('stages a noindex pilot without replacing public pages, worker or stored runtime bytes', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'strata-cloudflare-pilot-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const assets = { [sharedStyle]: 'shared', 'latex/runtime/releases/tl2026-a/pinned.js': 'runtime',
    'assets/embedpdf-NEW12345.wasm.gz': 'compressed pdf engine',
    'latex/sample.pdf': 'sample', 'engines/pdf/cmaps/pinned.bcmap': 'engine', 'latex/sw.js': 'public worker', [path]: payload };
  const dist = await compiledVersion(join(tmp, 'dist'), 'public', assets);
  const pilotHtml = '<meta name="strata-collaboration" content="account-preview"><meta name="robots" content="noindex">pilot' +
    '<a href="../site-recovery.html?lang=en&amp;from=latex">Open site recovery</a>' +
    '<a href="../site-recovery.html?lang=zh&amp;from=latex">打开站点恢复</a>';
  const pilotWorker = 'latex/runtime/workers/workbook.worker-NEW12345.js';
  const pilot = await compiledVersion(join(tmp, 'pilot'), 'account', { ...assets, [newScript]: 'pilot script',
    [pilotWorker]: 'pilot workbook worker', 'latex/index.html': pilotHtml });
  for (const root of [dist, pilot]) await truncate(join(root, path), 25 * 1024 * 1024 + 1);
  const normal = join(tmp, 'normal');
  const stage = join(tmp, 'stage');
  const baseline = await prepareCloudflareRelease(dist, normal, publicBucket);
  const sourceRevision = 'a'.repeat(40);
  const candidate = await prepareCloudflareRelease(dist, stage, publicBucket, [], { latexPilotBuild: pilot, sourceRevision });
  assert.deepEqual(candidate.objects, baseline.objects);
  assert.equal(candidate.staticFiles, baseline.staticFiles + 6);
  assert.equal(await readFile(join(stage, 'assets/assets/embedpdf-NEW12345.wasm.gz'), 'utf8'), 'compressed pdf engine');
  assert.deepEqual(JSON.parse(await readFile(join(stage, 'assets/latex-pilot/version.json'), 'utf8')),
    { commit: sourceRevision, component: 'latex-pilot' });
  await assert.rejects(stat(join(stage, 'assets/version.json')), { code: 'ENOENT' });
  await assert.rejects(prepareCloudflareRelease(dist, join(tmp, 'invalid-version'), publicBucket, [], { sourceRevision: 'local' }),
    /full source commit/u);
  for (const publicPath of ['index.html', 'latex/index.html', 'robots.txt', 'latex/sw.js', sharedStyle]) {
    assert.deepEqual(await readFile(join(stage, 'assets', publicPath)), await readFile(join(normal, 'assets', publicPath)));
  }
  assert.equal(await readFile(join(stage, 'assets/latex-pilot/index.html'), 'utf8'), pilotHtml.replaceAll('from=latex', 'from=pilot'));
  assert.equal(await readFile(join(pilot, 'latex/index.html'), 'utf8'), pilotHtml);
  assert.equal(await readFile(join(stage, 'assets/latex-pilot/runtime/releases/tl2026-a/pinned.js'), 'utf8'), 'runtime');
  assert.equal(await readFile(join(stage, 'assets', newScript), 'utf8'), 'pilot script');
  assert.equal(await readFile(join(stage, 'assets', pilotWorker), 'utf8'), 'pilot workbook worker');
  const headers = await readFile(join(stage, 'assets/_headers'), 'utf8');
  assert.match(headers, /\/assets\/\*\n  Cache-Control: public, max-age=31536000, immutable, no-transform/u);
  assert.match(headers, /\/latex-pilot\/\n  X-Robots-Tag: noindex\n  Cache-Control: private, no-store, no-transform\n  Referrer-Policy: no-referrer/u);
  assert.match(await readFile(join(stage, 'assets/_redirects'), 'utf8'), /\/latex-pilot\/ \/latex-pilot\/index\.html 200/u);
  await assert.rejects(stat(join(stage, 'assets/latex-pilot/sw.js')), { code: 'ENOENT' });
  await assert.rejects(stat(join(stage, 'r2/latex-pilot')), { code: 'ENOENT' });
  assert.deepEqual(JSON.parse(await readFile(join(stage, 'wrangler.json'), 'utf8')).assets.run_worker_first,
    ['/' + path, '/latex-pilot/' + path.slice('latex/'.length)]);

  await writeFile(join(pilot, sharedStyle), 'changed shared bytes');
  await assert.rejects(prepareCloudflareRelease(dist, join(tmp, 'conflict'), publicBucket, [], { latexPilotBuild: pilot }),
    /different bytes at a shared asset URL/);
  await writeFile(join(pilot, 'latex/index.html'), '<meta name="strata-collaboration" content="account-preview">');
  await assert.rejects(prepareCloudflareRelease(dist, join(tmp, 'noindex'), publicBucket, [], { latexPilotBuild: pilot }), /noindex/);
});

test('guide video supports seeking without buffering the whole file for each range', async () => {
  const route = '/media/paper.mp4';
  const worker = cloudflareWorker([], { videos: { [route]: payload.length } });
  const env = { ASSETS: { fetch(request) {
    assert.equal(request.headers.has('Range'), false);
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(payload.subarray(0, 3));
        controller.enqueue(payload.subarray(3));
        controller.close();
      },
    });
    if (request.headers.has('If-None-Match')) return new Response(null, { status: 304 });
    return new Response(request.method === 'HEAD' ? null : body, {
      headers: { ETag: '"v1"', 'Content-Type': 'video/mp4', 'Content-Length': String(payload.length) },
    });
  } } };
  const fetchVideo = (headers, method = 'GET') => worker.fetch(new Request(origin + route, { method, headers }), env);
  for (const [range, first, end] of [['0-', 0, 5], ['1-3', 1, 3], ['-2', 4, 5], ['3-9', 3, 5]]) {
    const res = await fetchVideo({ Range: 'bytes=' + range, 'If-Range': '"v1"' });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('Content-Type'), 'video/mp4');
    assert.equal(res.headers.get('Content-Range'), 'bytes ' + first + '-' + end + '/6');
    assert.equal(res.headers.get('Content-Length'), String(end - first + 1));
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), payload.slice(first, end + 1));
  }
  const head = await fetchVideo({ Range: 'bytes=1-2' }, 'HEAD');
  assert.equal(head.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  for (const tag of ['"old"', 'W/"v1"']) {
    const stale = await fetchVideo({ Range: 'bytes=3-', 'If-Range': tag });
    assert.equal(stale.status, 200);
    assert.deepEqual(new Uint8Array(await stale.arrayBuffer()), payload);
  }
  const invalid = await fetchVideo({ Range: 'bytes=6-' });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('Content-Range'), 'bytes */6');
  assert.equal((await fetchVideo({ 'If-None-Match': '"v1"' })).status, 304);
});

test('stages both FellowEra LaTeX entries and version markers on the existing apex Worker', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'strata-cloudflare-apex-pilot-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const apex = 'https://fellowera.com';
  const sourceRevision = 'c'.repeat(40);
  const publicHtml = '<head><meta name="strata-collaboration" content="local-only">' +
    '<link rel="canonical" href="' + apex + '/latex/">';
  const pilotHtml = '<head><meta name="strata-collaboration" content="account-preview"><meta name="robots" content="noindex">' +
    '<a href="../site-recovery.html?lang=fr&amp;from=latex">Recovery</a>';
  const sitemap = '<urlset><url><loc>' + apex + '/</loc></url><url><loc>' + apex + '/latex/</loc></url></urlset>';
  const dist = await compiledVersion(join(tmp, 'apex'), 'public', {
    '.well-known/openai-apps-challenge': 'public-challenge-sample',
    'media/paper.mp4': 'sample recording', 'media/paper.vtt': 'WEBVTT',
    'privacy/index.html': 'Privacy', 'learn/latex/index.html': 'Learning centre',
    'learn/latex/equations/example.pdf': 'sample output', 'other/example.pdf': 'unrelated file',
    'index.html': '<link rel="canonical" href="' + apex + '/">',
    'latex/index.html': publicHtml, 'latex/sw.js': 'public only',
    'robots.txt': 'User-agent: *\nSitemap: ' + apex + '/sitemap.xml\n', 'sitemap.xml': sitemap,
    ...Object.fromEntries(siteRecoveryFiles.map((file) => [file, 'Recovery fixture ' + file])),
    [path]: payload, [sharedStyle]: 'same style',
  });
  const pilot = await compiledVersion(join(tmp, 'pilot'), 'account', {
    'latex/index.html': pilotHtml, [newScript]: 'pilot module', [sharedStyle]: 'same style',
  });
  const size = 25 * 1024 * 1024 + 1;
  await truncate(join(dist, path), size);
  await mkdir(dirname(join(pilot, path)), { recursive: true });
  await link(join(dist, path), join(pilot, path));
  const former = await compiledVersion(join(tmp, 'former'), 'former', { [oldScript]: 'retained component' });
  const history = join(tmp, 'history');
  await prepareCloudflareRelease(former, history, publicBucket);
  const options = { customDomain: 'fellowera.com', sourceRevision, latexPilotBuild: pilot, previousStage: history, shareImmutableInputs: true };
  const feedbackDatabase = '00000000-0000-4000-a000-000000000001';
  const stage = join(tmp, 'stage');
  const manifest = JSON.parse(execFileSync(process.execPath, [stager, dist, stage, publicBucket, '--custom-domain', options.customDomain,
    '--feedback-database', feedbackDatabase,
    '--source-revision', sourceRevision, '--latex-pilot-build', pilot, '--previous-stage', history, '--share-immutable-inputs'],
  { encoding: 'utf8' }));
  const read = (file) => readFile(join(stage, 'assets', file), 'utf8');
  const config = JSON.parse(await readFile(join(stage, 'wrangler.json'), 'utf8'));
  assert.equal(config.name, 'strata-public-apex');
  assert.deepEqual(config.routes, [
    { pattern: 'fellowera.com/*', zone_name: 'fellowera.com' },
    { pattern: 'api.fellowera.com/.well-known/openai-apps-challenge', zone_name: 'fellowera.com' },
  ]);
  assert.equal(await read('.well-known/openai-apps-challenge'), 'public-challenge-sample');
  assert.ok((await read('_headers')).includes('/learn/latex/equations/example.pdf\n  X-Robots-Tag: noindex\n'));
  assert.doesNotMatch(await read('_headers'), /\/other\/example\.pdf|\/learn\/latex\/\*/u);
  assert.ok((await read('_headers')).includes('/.well-known/openai-apps-challenge\n  Content-Type: text/plain; charset=utf-8'));
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.r2_buckets, [{ binding: 'TEX_RUNTIME', bucket_name: publicBucket }]);
  const publicRuntime = '/' + path;
  const pilotRuntime = publicRuntime.replace('/latex/', '/latex-pilot/');
  const homes = webLocales.map(({ id }) => toolHref(null, id).slice(1));
  assert.deepEqual(config.assets.run_worker_first, [publicRuntime, pilotRuntime, ...homes, '/_activity/start', '/media/paper.mp4', '/api/feedback']);
  const headers = await read('_headers');
  for (const route of ['/', '/*.html', '/latex/', '/privacy/', '/learn/latex/', '/version.json']) {
    assert.ok(headers.includes('\n' + route + '\n  Cache-Control: public, max-age=0, must-revalidate\n'), route);
  }
  assert.match(headers, /^\/latex\/sw\.js\n  Cache-Control: public, max-age=0, must-revalidate, no-transform$/mu);
  assert.match(headers, /^\/\.well-known\/openai-apps-challenge\n  Content-Type: text\/plain; charset=utf-8\n  Cache-Control: no-store, no-transform$/mu);
  assert.deepEqual(config.d1_databases, [{ binding: 'FEEDBACK_DB', database_name: 'fellowera-feedback', database_id: feedbackDatabase }]);
  assert.deepEqual(config.triggers.crons, ['11 * * * *']);
  assert.deepEqual(config.ratelimits.slice(1).map(rule => rule.name), ['FEEDBACK_RATE_LIMIT', 'FEEDBACK_BURST_LIMIT']);
  assert.deepEqual(config.analytics_engine_datasets, [{ binding: 'SITE_EVENTS', dataset: 'fellowera_public' }]);
  assert.match(await read('_headers'), /^\/assets\/\*\n  Cache-Control: public, max-age=31536000, immutable$/mu);
  assert.deepEqual(manifest.objects.map(({ path, bytes }) => ({ path, bytes })), [{ path, bytes: size }]);
  assert.equal((await stat(join(stage, 'r2', path))).size, size);
  await assert.rejects(stat(join(stage, 'r2/latex-pilot')), { code: 'ENOENT' });
  const built = (html) => html.replace('<head>', '<head>\n    <meta name="build" content="' + sourceRevision + '">');
  assert.equal(await read('latex/index.html'), built(publicHtml));
  assert.equal(await read('latex/sw.js'), 'public only');
  assert.equal(await read('latex-pilot/index.html'), built(pilotHtml.replace('from=latex', 'from=pilot')));
  await assert.rejects(read('latex-pilot/sw.js'), { code: 'ENOENT' });
  assert.equal(await read('sitemap.xml'), sitemap);
  assert.equal(await read(newScript), 'pilot module');
  assert.equal(await read(oldScript), 'retained component');
  assert.equal(manifest.retainedStaticFiles, 1);
  assert.deepEqual(JSON.parse(await read('version.json')), { commit: sourceRevision, component: 'public' });
  assert.deepEqual(JSON.parse(await read('latex-pilot/version.json')), { commit: sourceRevision, component: 'latex-pilot' });
  assert.match(headers, /^  Strict-Transport-Security: max-age=31536000$/mu);
  assert.match(headers, /^\/latex-pilot\/\n  X-Robots-Tag: noindex\n  Cache-Control: private, no-store, no-transform\n  Referrer-Policy: no-referrer$/mu);
  assert.match(headers, /^\/latex-pilot\/version\.json\n  X-Robots-Tag: noindex\n  Cache-Control: private, no-store$/mu);
  assert.deepEqual((await read('_redirects')).trim().split('\n'), [
    '/ /index.html 200',
    '/latex/ /latex/index.html 200',
    '/latex /latex/ 308',
    '/index.html / 301', '/en.html / 301', '/latex/index.html /latex/ 301',
    ...webLocales.map(({ id }) => {
      const suffix = id === 'zh' ? '.html' : '-' + id + '.html';
      return '/document-evidence-review' + suffix + ' /pdf-viewer' + suffix + ' 301';
    }),
    '/privacy/ /privacy/index.html 200', '/privacy /privacy/ 308', '/privacy/index.html /privacy/ 308',
    '/learn/latex/ /learn/latex/index.html 200', '/learn/latex /learn/latex/ 308', '/learn/latex/index.html /learn/latex/ 308',
    '/latex-pilot/ /latex-pilot/index.html 200',
    '/latex-pilot /latex-pilot/ 308',
    '/latex-pilot/index.html /latex-pilot/ 308',
  ]);
  const { default: worker } = await import(join(stage, 'index.mjs'));
  const { env, reads } = fixture();
  env.TEX_RUNTIME = {
    async head(key) { reads.push(['head', key]); return { size }; },
    async get(key, { range }) {
      reads.push(['get', key, range]);
      return { size, range, body: payload.slice(range.offset, range.offset + range.length) };
    },
  };
  assert.equal(typeof worker.scheduled, 'function');
  assert.equal((await worker.fetch(new Request(apex + '/api/feedback'), env)).status, 405);
  const publicHead = await worker.fetch(new Request(apex + publicRuntime, { method: 'HEAD' }), env);
  assert.equal(publicHead.status, 200);
  const etag = publicHead.headers.get('etag');
  assert.equal(etag, '"sha256-' + manifest.objects[0].sha256 + '"');
  const alias = await worker.fetch(new Request(apex + pilotRuntime, { headers: { Range: 'bytes=1-3', 'If-Range': etag } }), env);
  assert.equal(alias.status, 206);
  assert.equal(alias.headers.get('etag'), etag);
  assert.equal(alias.headers.get('content-range'), 'bytes 1-3/' + size);
  assert.deepEqual(new Uint8Array(await alias.arrayBuffer()), payload.slice(1, 4));
  assert.deepEqual(reads, [['head', path], ['get', path, { offset: 1, length: 3 }]]);
  assert.equal((await worker.fetch(new Request(apex + pilotRuntime + '/unregistered'), env)).status, 404);
  const rejected = join(tmp, 'rejected');
  await assert.rejects(prepareCloudflareRelease(dist, rejected, publicBucket, [], { ...options, sourceRevision: undefined }), /combined FellowEra release/);
  await assert.rejects(prepareCloudflareRelease(dist, join(pilot, 'inside'), publicBucket, [], options), /outside the compiled release/);
  for (const hidden of ['/latex-pilot', '/latex-pilot/?lang=fr', '/latex-pilot/version.json']) {
    await writeFile(join(dist, 'sitemap.xml'), sitemap.replace('</urlset>', '<url><loc>' + apex + hidden + '</loc></url></urlset>'));
    await assert.rejects(prepareCloudflareRelease(dist, rejected, publicBucket, [], options), /apex sitemap/);
  }
  await writeFile(join(dist, 'sitemap.xml'), sitemap);
  await writeFile(join(dist, 'version.json'), 'preexisting marker');
  await assert.rejects(prepareCloudflareRelease(dist, rejected, publicBucket, [], options), /stage supplies its own release version/);
  assert.equal(await readFile(join(dist, 'version.json'), 'utf8'), 'preexisting marker');
  await assert.rejects(stat(rejected), { code: 'ENOENT' });
  assert.deepEqual(JSON.parse(await read('version.json')), { commit: sourceRevision, component: 'public' });
});

test('removes a failed Cloudflare stage and allows retry at the same output', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'strata-cloudflare-retry-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const previous = join(tmp, 'previous-stage');
  const earlier = await compiledVersion(join(tmp, 'previous-dist'), 'previous', { [oldScript]: 'earlier immutable script' });
  await prepareCloudflareRelease(earlier, previous, publicBucket);
  const dist = await compiledVersion(join(tmp, 'dist'), 'current', { [newScript]: 'current immutable script' });
  const stage = join(tmp, 'stage');
  const source = join(dist, newScript);
  const retained = join(previous, 'assets', oldScript);
  const mode = async (path) => (await stat(path)).mode;
  const inputModes = await Promise.all([source, retained].map(mode));
  const fault = join(tmp, 'late-write.cjs');
  await writeFile(fault, `
const fs = require('node:fs/promises');
const { syncBuiltinESMExports } = require('node:module');
const { basename, dirname, join } = require('node:path');
const write = fs.writeFile;
const remove = fs.rm;
fs.writeFile = async (file, ...args) => {
  if (basename(file) === 'wrangler.json') {
    await fs.stat(join(dirname(file), 'assets', ${JSON.stringify(oldScript)}));
    throw Object.assign(new Error('Fixture staging write ran out of space'), { code: 'ENOSPC' });
  }
  return write(file, ...args);
};
fs.rm = async (file, ...args) => {
  if (basename(file) === 'cleanup-blocked') throw Object.assign(new Error('Fixture cleanup is unavailable'), { code: 'EACCES' });
  return remove(file, ...args);
};
syncBuiltinESMExports();
`);
  function fail(output) {
    return execFileSync(process.execPath, ['--require', fault, stager, dist, output, publicBucket, '--previous-stage', previous],
      { encoding: 'utf8', stdio: 'pipe' });
  }
  assert.throws(() => fail(stage), /Fixture staging write ran out of space/);
  await assert.rejects(stat(stage), { code: 'ENOENT' });

  const cleanupBlocked = join(tmp, 'cleanup-blocked');
  assert.throws(() => fail(cleanupBlocked), (error) => {
    assert.match(error.stderr, /Error: Fixture staging write ran out of space/);
    assert.match(error.stderr, /code: 'ENOSPC'/);
    assert.match(error.stderr, /cleanupError: Error: Fixture cleanup is unavailable/);
    return true;
  });

  const prepared = await prepareCloudflareRelease(dist, stage, publicBucket, [], { previousStage: previous });
  assert.equal(prepared.retainedStaticFiles, 1);
  assert.equal(await readFile(join(stage, 'assets', newScript), 'utf8'), 'current immutable script');
  assert.equal(await readFile(join(stage, 'assets', oldScript), 'utf8'), 'earlier immutable script');
  assert.equal(await readFile(retained, 'utf8'), 'earlier immutable script');
  assert.equal(await readFile(source, 'utf8'), 'current immutable script');
  assert.deepEqual(await Promise.all([source, retained].map(mode)), inputModes);
  const manifest = join(stage, 'runtime-objects.json');
  const saved = await readFile(manifest, 'utf8');
  const manifestMode = await mode(manifest);
  await assert.rejects(prepareCloudflareRelease(dist, stage, publicBucket, [], { previousStage: previous }), { code: 'EEXIST' });
  assert.equal(await readFile(manifest, 'utf8'), saved);
  assert.equal(await mode(manifest), manifestMode);
  await writeFile(source, 'separate source file edit');
  assert.equal(await readFile(join(stage, 'assets', newScript), 'utf8'), 'current immutable script');
});

test('keeps a supplied 404 and rejects more than 100 exact Worker-first routes before staging', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'strata-cloudflare-routes-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const fallback = '<h1>Custom missing page</h1>';
  const dist = await compiledVersion(join(tmp, 'dist'), 'public', { '404.html': fallback });
  const stage = join(tmp, 'stage');
  const manifest = join(tmp, 'retained.json');
  const routes = Array.from({ length: 101 }, (_, index) => ({ ...record,
    path: path.replace('tl2026-a', 'tl2026-' + String(index).padStart(3, '0')), bytes: 26 * 1024 * 1024,
  }));
  await writeFile(manifest, JSON.stringify({ objects: routes.slice(0, 100) }));
  const result = await prepareCloudflareRelease(dist, stage, publicBucket, [manifest]);
  assert.equal(result.staticFiles, 4);
  assert.equal(await readFile(join(stage, 'assets/404.html'), 'utf8'), fallback);
  const config = JSON.parse(await readFile(join(stage, 'wrangler.json'), 'utf8'));
  assert.deepEqual(config.assets.run_worker_first, routes.slice(0, 100).map(({ path }) => '/' + path));

  await writeFile(manifest, JSON.stringify({ objects: routes }));
  const rejected = join(tmp, 'too-many');
  await assert.rejects(prepareCloudflareRelease(dist, rejected, publicBucket, [manifest]), /100 Cloudflare Worker-first paths/);
  await assert.rejects(stat(rejected), { code: 'ENOENT' });
});

test('rejects Cloudflare control file aliases without changing shareable inputs', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'strata-cloudflare-aliases-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const dist = await compiledVersion(join(tmp, 'dist'), 'public');
  const stage = join(tmp, 'stage');
  for (const [name, error] of [
    ['404.HTML', /exact filename 404.html/],
    ['_HEADERS', /supplies its own asset headers/],
    ['_REDIRECTS', /supplies its own asset redirects/],
  ]) {
    const input = join(dist, name);
    await writeFile(input, 'frozen original');
    await assert.rejects(prepareCloudflareRelease(dist, stage, publicBucket, [], { shareImmutableInputs: true }), error);
    await assert.rejects(stat(stage), { code: 'ENOENT' });
    assert.equal(await readFile(input, 'utf8'), 'frozen original');
    await unlink(input);
  }
});

test('sets the production custom domain only when it matches the staged canonical origin', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'strata-domain-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const hostname = 'tools.example.test';
  const canonical = '<link rel="canonical" href="https://' + hostname + '/">';
  const dist = await compiledVersion(join(tmp, 'dist'), 'public', { 'index.html': canonical });
  const stage = join(tmp, 'stage');
  execFileSync(process.execPath, [stager, dist, stage, publicBucket, '--custom-domain', hostname]);
  const config = JSON.parse(await readFile(join(stage, 'wrangler.json'), 'utf8'));
  assert.deepEqual(config.routes, [{ pattern: hostname, custom_domain: true }]);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);

  const rejected = join(tmp, 'rejected');
  for (const customDomain of ['*.example.test', 'https://' + hostname, hostname + '/latex/']) {
    await assert.rejects(prepareCloudflareRelease(dist, rejected, publicBucket, [], { customDomain }), /hostname without a scheme/);
  }
  await assert.rejects(prepareCloudflareRelease(dist, rejected, publicBucket, [], { customDomain: 'other.example.test' }), /STRATA_SITE_URL/);
  await writeFile(join(dist, 'index.html'), canonical.replace(hostname + '/', hostname + '/tools/'));
  await assert.rejects(prepareCloudflareRelease(dist, rejected, publicBucket, [], { customDomain: hostname }), /STRATA_SITE_URL/);
  await assert.rejects(stat(rejected), { code: 'ENOENT' });
});

test('carries only the previous build’s Vite assets and keeps current pages and routing', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'strata-retain-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const oldOnly = {
    [oldScript]: 'old reader',
    'assets/pdf-PDF12345.wasm': 'old wasm',
    'assets/font-ABC12345.woff2': 'old font',
  };
  const oldDist = await compiledVersion(join(tmp, 'old-dist'), 'old', {
    ...oldOnly,
    [sharedStyle]: 'shared style',
    'assets/scratch-SVG12345.html': 'older HTML',
    'assets/legacy.js': 'unhashed script',
    'removed-tool.html': 'retired route',
    'latex/runtime/workers/tex.worker-WRK12345.js': 'old scoped worker',
  });
  const oldStage = join(tmp, 'old-stage');
  await prepareCloudflareRelease(oldDist, oldStage, publicBucket);
  await unlink(join(oldStage, 'static-assets.json'));

  const newDist = await compiledVersion(join(tmp, 'new-dist'), 'new', {
    [newScript]: 'new reader',
    [sharedStyle]: 'shared style',
  });
  const newStage = join(tmp, 'new-stage');
  const olderRuntime = { ...record, bytes: 26 * 1024 * 1024 };
  const priorManifest = join(tmp, 'runtime-before.json');
  await writeFile(priorManifest, JSON.stringify({ objects: [olderRuntime] }));
  const receipt = JSON.parse(execFileSync(process.execPath, [stager, newDist, newStage, publicBucket, priorManifest,
    '--previous-stage', oldStage], { encoding: 'utf8' }));
  assert.deepEqual(receipt, { staticFiles: 9, retainedStaticFiles: 3, objects: [olderRuntime] });
  for (const [path, bytes] of Object.entries(oldOnly)) {
    assert.equal(await readFile(join(newStage, 'assets', path), 'utf8'), bytes);
    await assert.rejects(stat(join(newDist, path)), { code: 'ENOENT' });
  }
  for (const path of ['index.html', 'latex/index.html', 'robots.txt', newScript, sharedStyle]) {
    assert.deepEqual(await readFile(join(newStage, 'assets', path)), await readFile(join(newDist, path)));
  }
  for (const path of ['removed-tool.html', 'assets/legacy.js', 'assets/scratch-SVG12345.html',
    'latex/runtime/workers/tex.worker-WRK12345.js', 'static-assets.json']) {
    await assert.rejects(stat(join(newStage, 'assets', path)), { code: 'ENOENT' });
  }
  assert.deepEqual(JSON.parse(await readFile(join(newStage, 'static-assets.json'), 'utf8')), { paths: [newScript, sharedStyle] });

  const thirdDist = await compiledVersion(join(tmp, 'third-dist'), 'third', { [sharedStyle]: 'shared style' });
  const thirdStage = join(tmp, 'third-stage');
  const third = await prepareCloudflareRelease(thirdDist, thirdStage, publicBucket, [], { previousStage: newStage });
  assert.equal(third.retainedStaticFiles, 1);
  assert.equal(await readFile(join(thirdStage, 'assets', newScript), 'utf8'), 'new reader');
  await assert.rejects(stat(join(thirdStage, 'assets', oldScript)), { code: 'ENOENT' });

  await unlink(join(newStage, 'static-assets.json'));
  await assert.rejects(prepareCloudflareRelease(thirdDist, join(tmp, 'missing-inventory'), publicBucket, [], { previousStage: newStage }),
    /The previous stage is missing the static inventory/);
});

test('rejects conflicting immutable paths and oversized retained Vite assets before writing a stage', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'strata-retain-invalid-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const previousDist = await compiledVersion(join(tmp, 'previous-dist'), 'previous', { [oldScript]: 'prior' });
  const previousStage = join(tmp, 'previous-stage');
  await prepareCloudflareRelease(previousDist, previousStage, publicBucket);
  const current = await compiledVersion(join(tmp, 'current'), 'current', { [oldScript]: 'later' });
  const failedStage = join(tmp, 'failed-stage');
  await assert.rejects(prepareCloudflareRelease(current, failedStage, publicBucket, [], { previousStage }),
    /An immutable static asset URL changed bytes: assets\/reader-OLD12345\.js/);
  await assert.rejects(stat(failedStage), { code: 'ENOENT' });

  await unlink(join(current, oldScript));
  await truncate(join(previousStage, 'assets', oldScript), 25 * 1024 * 1024 + 1);
  await assert.rejects(prepareCloudflareRelease(current, failedStage, publicBucket, [], { previousStage }),
    /A retained static asset exceeds 25 MiB: assets\/reader-OLD12345\.js/);
  await assert.rejects(stat(failedStage), { code: 'ENOENT' });
});

test('keeps the full contents of a published compiler URL while permitting a new version', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'strata-compiler-pin-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const compiler = 'latex/runtime/releases/tl2026-a/strata-compiler-v19.js';
  const nextCompiler = compiler.replace('v19.js', 'v20.js');
  const oldDist = await compiledVersion(join(tmp, 'old-dist'), 'old', { [compiler]: 'original' });
  const previousStage = join(tmp, 'old-stage');
  await prepareCloudflareRelease(oldDist, previousStage, publicBucket);
  const current = await compiledVersion(join(tmp, 'new-dist'), 'new', { [compiler]: 'original', [nextCompiler]: 'new worker' });
  const currentStage = join(tmp, 'new-stage');
  await prepareCloudflareRelease(current, currentStage, publicBucket, [], { previousStage });
  assert.equal(await readFile(join(currentStage, 'assets', compiler), 'utf8'), 'original');
  assert.equal(await readFile(join(currentStage, 'assets', nextCompiler), 'utf8'), 'new worker');

  await writeFile(join(current, compiler), 'modified');
  const failedStage = join(tmp, 'failed-stage');
  await assert.rejects(prepareCloudflareRelease(current, failedStage, publicBucket, [], { previousStage }),
    { message: 'An immutable compiler worker URL changed bytes: ' + compiler });
  await assert.rejects(stat(failedStage), { code: 'ENOENT' });
});

test('unions explicitly selected previous stages by immutable path without inheriting older cohorts', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'strata-retain-multiple-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const olderStyle = 'assets/older-STYLE123.css';
  const unselectedScript = 'assets/reader-ANCESTOR.js';
  const selectedWorker = 'latex/runtime/workers/workbook.worker-WBK12345.js';
  const unselectedWorker = 'latex/runtime/workers/workbook.worker-WBK12346.js';
  const ancestor = join(tmp, 'ancestor');
  const older = join(tmp, 'older');
  const previous = join(tmp, 'previous');
  const ancestorBuild = await compiledVersion(join(tmp, 'ancestor-dist'), 'ancestor', {
    [unselectedScript]: 'unselected reader', [unselectedWorker]: 'unselected worker',
  });
  await prepareCloudflareRelease(ancestorBuild, ancestor, publicBucket);
  const both = { [olderStyle]: 'older style A', [sharedStyle]: 'current style' };
  const olderBuild = await compiledVersion(join(tmp, 'older-dist'), 'older', { ...both, [oldScript]: 'older reader' });
  await prepareCloudflareRelease(olderBuild, older, publicBucket, [], { previousStage: ancestor });
  const previousBuild = await compiledVersion(join(tmp, 'previous-dist'), 'previous', {
    ...both, [newScript]: 'previous reader', [selectedWorker]: 'previous workbook worker',
  });
  await prepareCloudflareRelease(previousBuild, previous, publicBucket, [], { previousStage: older });

  // Frozen stages can share physically identical files while dist contains an independent copy.
  for (const path of [sharedStyle, olderStyle]) {
    await unlink(join(previous, 'assets', path));
    await link(join(older, 'assets', path), join(previous, 'assets', path));
  }
  const input = await compiledVersion(join(tmp, 'current-dist'), 'current', { [sharedStyle]: both[sharedStyle] });
  const output = join(tmp, 'output');
  const receipt = JSON.parse(execFileSync(process.execPath, [stager, input, output, publicBucket,
    '--previous-stage', previous, '--previous-stage', older], { encoding: 'utf8' }));
  assert.deepEqual(receipt, { staticFiles: 9, retainedStaticFiles: 4, objects: [] });
  assert.equal(await readFile(join(output, 'assets', oldScript), 'utf8'), 'older reader');
  assert.equal(await readFile(join(output, 'assets', newScript), 'utf8'), 'previous reader');
  assert.equal(await readFile(join(output, 'assets', olderStyle), 'utf8'), both[olderStyle]);
  assert.equal(await readFile(join(output, 'assets', selectedWorker), 'utf8'), 'previous workbook worker');
  assert.equal(await readFile(join(output, 'assets/index.html'), 'utf8'), 'current directory');
  assert.deepEqual(JSON.parse(await readFile(join(output, 'static-assets.json'), 'utf8')), { paths: [sharedStyle] });
  await assert.rejects(stat(join(output, 'assets', unselectedScript)), { code: 'ENOENT' });
  await assert.rejects(stat(join(output, 'assets', unselectedWorker)), { code: 'ENOENT' });

  const shared = join(tmp, 'shared-output');
  const sharedReceipt = JSON.parse(execFileSync(process.execPath, [stager, input, shared, publicBucket,
    '--previous-stage', previous, '--previous-stage', older, '--share-immutable-inputs'], { encoding: 'utf8' }));
  assert.deepEqual(sharedReceipt, receipt);
  for (const [path, source] of [[sharedStyle, input], [newScript, join(previous, 'assets')], [oldScript, join(older, 'assets')]]) {
    const sourceFile = await stat(join(source, path), { bigint: true });
    const stagedFile = await stat(join(shared, 'assets', path), { bigint: true });
    assert.equal(stagedFile.ino, sourceFile.ino);
    assert.equal(stagedFile.dev, sourceFile.dev);
    assert.notEqual((await stat(join(output, 'assets', path), { bigint: true })).ino, sourceFile.ino);
  }
  for (const file of ['assets/_headers', 'assets/_redirects', 'worker.mjs', 'wrangler.json', 'runtime-objects.json', 'static-assets.json']) {
    assert.deepEqual(await readFile(join(shared, file)), await readFile(join(output, file)));
  }

  const rejected = join(tmp, 'conflicting');
  await unlink(join(older, 'assets', olderStyle));
  await writeFile(join(older, 'assets', olderStyle), 'older style B');
  await assert.rejects(prepareCloudflareRelease(input, rejected, publicBucket, [], { previousStages: [previous, older] }),
    /An immutable static asset URL changed bytes: assets\/older-STYLE123\.css/u);
  await assert.rejects(stat(rejected), { code: 'ENOENT' });
  await writeFile(join(previous, 'assets', olderStyle), 'older style C');
  assert.equal(await readFile(join(output, 'assets', olderStyle), 'utf8'), both[olderStyle]);
});

test('charges retained Vite files against the merged Workers Free asset limit', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'strata-retain-limit-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const previousDist = await compiledVersion(join(tmp, 'previous-dist'), 'previous', { [oldScript]: 'reader' });
  const previousStage = join(tmp, 'previous-stage');
  await prepareCloudflareRelease(previousDist, previousStage, publicBucket);
  const olderDist = await compiledVersion(join(tmp, 'older-dist'), 'older', { [newScript]: 'second reader' });
  const olderStage = join(tmp, 'older-stage');
  await prepareCloudflareRelease(olderDist, olderStage, publicBucket);
  const current = await compiledVersion(join(tmp, 'current'), 'current');
  const bulk = join(current, 'bulk');
  await mkdir(bulk);
  // The three required entries, generated 404 and 19,995 bulk files leave room for one retained asset.
  for (let start = 0; start < 19_995; start += 500) {
    const length = Math.min(500, 19_995 - start);
    await Promise.all(Array.from({ length }, (_, index) => writeFile(join(bulk, String(start + index)), '')));
  }
  const failedStage = join(tmp, 'failed-stage');
  await assert.rejects(prepareCloudflareRelease(current, failedStage, publicBucket, [], { previousStage, previousStages: [olderStage] }),
    /The static asset inventory exceeds the Cloudflare Workers Free plan limit/);
  await assert.rejects(stat(failedStage), { code: 'ENOENT' });
});
