const cacheName = 'strata-latex-offline-v2:' + self.registration.scope;
const home = new URL('./', self.registration.scope);
const documentKey = new URL('?strata-offline-document=2', home).href;
const base = new URL('../', home);
const assets = new URL('assets/', base).pathname;
const enginePaths = ['engines/pdf/', 'engines/pdf-edit/', 'engines/latex/'].map((entry) => new URL(entry, base).pathname);
const latex = home.pathname;
const recoveryPath = latex + 'sample.offline.html';
const sharedFonts = new Set(['NotoSansCJKsc-Regular.otf', 'Noto-Sans-CJK-OFL.txt']
  .map(name => new URL('engines/pdf-edit/' + name, base).pathname));
const templateFontDirectory = new URL('engines/latex/fonts/', base).pathname;
const templateFonts = new Set([
  ...['NotoSerifCJKsc-Regular.otf', 'NotoSansCJKsc-Bold.otf', 'OFL.txt'].map(name => 'noto-cjk-sc-v2/' + name),
  ...['FellowEraTemplateSong-Regular.otf', 'FellowEraTemplateHei-Bold.otf', 'OFL.txt']
    .map(name => 'chinese-template-subset-v1/' + name),
].map(path => templateFontDirectory + path));

function asset(url) {
  if (url.origin !== home.origin || url.pathname === latex + 'sw.js' || url.pathname.includes('/@')) return false;
  if (url.pathname.startsWith(templateFontDirectory)) return templateFonts.has(url.pathname);
  return url.pathname.startsWith(assets) || enginePaths.some((prefix) => url.pathname.startsWith(prefix))
    || url.pathname.startsWith(latex + 'runtime/') || url.pathname.startsWith(latex + 'sample.')
    || url.pathname === base.pathname + 'favicon.svg';
}

function assetKey(url) {
  const key = new URL(url);
  // Shared feature loading retries immutable bundles at a fresh browser URL.
  // Save the response at its original address for a later offline page load.
  if (versionedAsset(key)) key.searchParams.delete('strata-retry');
  return key.href;
}

function isRuntimeWorker(url, name) {
  const directory = latex + 'runtime/workers/';
  if (url.origin !== home.origin || !url.pathname.startsWith(directory)) return false;
  const match = /^([\w-]+)\.worker-[\w-]{8}\.js$/.exec(url.pathname.slice(directory.length));
  return !!match && (name === undefined || match[1] === name);
}

const xeWorker = /^runtime\/workers\/tectonic\.worker-[\w-]{8}\.js$/;
const biberWorker = /^runtime\/workers\/biber\.worker-[\w-]{8}\.js$/;
const xeWasm = /^engines\/latex\/glyphtex-\d+\.\d+\.\d+(?:-sync\d+)?\/tectonic_wasm\.wasm$/;
const xeBundle = /^engines\/latex\/glyphtex-\d+\.\d+\.\d+\/tectonic-bundle\.tar\.gz$/;
const xeIndexedPack = /^engines\/latex\/glyphtex-\d+\.\d+\.\d+\/packs\/(?:packs-index\.json|pack-[a-z0-9-]+\.tar\.gz)$/;
const xeOptionalPack = /^engines\/latex\/glyphtex-\d+\.\d+\.\d+(?:-sync\d+)?\/(?:companion-references|east-asian-macros(?:-v2)?|(?:unicode-math|qrcode|chemfig)-local|index-(?:basics|glossaries|symbols))\.tar\.gz$/;
const earlierXeAddons = new Map([['east-asian-macros-v2.tar.gz', 'east-asian-macros.tar.gz']]);
// Match the static asset limit used by release staging.
const maxXeAddonBytes = 25 * 1024 * 1024;
const wordBinary = /^engines\/latex\/pandoc-\d+\.\d+\/pandoc\.wasm\.gz$/;
const mathFontFile = /^KaTeX_[\w-]+-[\w-]{8}\.woff2$/;
// Vite keeps package names such as zip.js in hashed chunk filenames.
const builtChunk = /^[\w-]+(?:\.[\w-]+)*-[\w-]{8}\.(?:js|css)$/;
const pdfTeXWorker = /^runtime\/releases\/tl\d{4}-[0-9a-f]{16}\/strata-compiler-v\d+\.js$/;
const pdfTeXBootstrap = /^runtime\/releases\/tl\d{4}-[0-9a-f]{16}\/wasm\/busytex\.js$/;
const pdfTeXRuntimeBody = /^runtime\/releases\/tl\d{4}-[0-9a-f]{16}\/(?:wasm\/busytex\.wasm|cm-super\.data\.gz)$/;
const biberDataSidecar = /^runtime\/releases\/tl\d{4}-[0-9a-f]{16}\/biber-[\w.-]+\/biber\.data\.[a-f0-9]{64}\.gz$/u;
const latinModernType1 = /^runtime\/releases\/tl2026-0cc2592f50103429\/fonts-lm-type1\.data\.gz$/;
const computerModern = /^runtime\/releases\/tl2026-0cc2592f50103429\/(fonts-cm(?:-common-v1)?)\.data\.gz$/;
const siglumBundleIndex = /^runtime\/releases\/tl\d{4}-[0-9a-f]{16}\/(?:bundles|bundles\/(?:file-to-package|font-name-to-package))\.json$/u;
const siglumXzDecoder = /^runtime\/releases\/tl\d{4}-[0-9a-f]{16}\/xzwasm\.js$/u;
const texLivePackage = /^runtime\/releases\/tl\d{4}-[0-9a-f]{16}\/api\/texlive\/[a-z0-9_-]+$/u;

function isPdfTeXWorker(url) {
  return url.origin === home.origin && url.pathname.startsWith(latex) && pdfTeXWorker.test(url.pathname.slice(latex.length));
}

function isPdfTeXRuntimeBody(url) {
  return url.pathname.startsWith(latex) && pdfTeXRuntimeBody.test(url.pathname.slice(latex.length));
}

function isLatinModernType1(url) {
  return url.pathname.startsWith(latex) && latinModernType1.test(url.pathname.slice(latex.length));
}

function computerModernName(url) {
  if (!url.pathname.startsWith(latex)) return null;
  return computerModern.exec(url.pathname.slice(latex.length))?.[1] || null;
}

function isXeBinary(url) {
  return url.origin === home.origin && url.pathname.startsWith(base.pathname) &&
    xeWasm.test(url.pathname.slice(base.pathname.length));
}

function isXeRuntime(url) {
  return isXeBinary(url) || url.origin === home.origin && url.pathname.startsWith(latex) &&
    xeWorker.test(url.pathname.slice(latex.length));
}

function isXeBundle(url) {
  return url.pathname.startsWith(base.pathname) && xeBundle.test(url.pathname.slice(base.pathname.length));
}

function compilerOwnsRuntime(url) {
  return isPdfTeXRuntimeBody(url) || isXeBundle(url) || isXeBinary(url) ||
    computerModernName(url) === 'fonts-cm-common-v1' ||
    (url.pathname.startsWith(latex) && biberDataSidecar.test(url.pathname.slice(latex.length)));
}

function isXePackage(url) {
  if (!url.pathname.startsWith(base.pathname)) return false;
  const path = url.pathname.slice(base.pathname.length);
  return xeIndexedPack.test(path) || xeOptionalPack.test(path);
}

function isWordRuntime(url) {
  return url.pathname.startsWith(base.pathname) && wordBinary.test(url.pathname.slice(base.pathname.length));
}

function versionedAsset(url) {
  return isWordRuntime(url) || isRuntimeWorker(url) || isPdfPreviewWorker(url) || isPdfTeXWorker(url) ||
    (url.pathname.startsWith(latex) && pdfTeXBootstrap.test(url.pathname.slice(latex.length))) || isXeRuntime(url) ||
    url.pathname.startsWith(assets) && (builtChunk.test(url.pathname.slice(assets.length)) ||
      mathFontFile.test(url.pathname.slice(assets.length)));
}

function spellingPack(url) {
  return url.pathname.startsWith(latex + 'runtime/spelling/') && /\/index\.(?:aff|dic)$/.test(url.pathname);
}

function isTeXLivePackage(url) {
  return url.pathname.startsWith(latex) && texLivePackage.test(url.pathname.slice(latex.length));
}

function compilerOwnsTexLivePackage(url) {
  return isTeXLivePackage(url) && /^\?tlYear=\d{4}$/u.test(url.search);
}

function isSiglumBundleIndex(url) {
  return url.pathname.startsWith(latex) && siglumBundleIndex.test(url.pathname.slice(latex.length));
}

function isSiglumXzDecoder(url) {
  return url.pathname.startsWith(latex) && siglumXzDecoder.test(url.pathname.slice(latex.length));
}

function isSharedFont(url) {
  return url.origin === home.origin && (sharedFonts.has(url.pathname) || templateFonts.has(url.pathname));
}

function isPdfPreviewWorker(url) {
  return url.origin === home.origin && url.pathname.startsWith(assets) &&
    /^pdf\.(?:worker|renderer)-[\w-]{8}\.js$/.test(url.pathname.slice(assets.length));
}

function htmlResponse(response) {
  return /^(?:text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get('Content-Type') ?? '');
}

async function remember(cache, key, response) {
  const url = new URL(key);
  const rejectsHtml = spellingPack(url) || isTeXLivePackage(url) || isXePackage(url) || isSiglumBundleIndex(url) ||
    isSiglumXzDecoder(url) || isSharedFont(url);
  if (response.status === 200 && (!versionedAsset(url) || validReleaseAsset(response, url.pathname))
    && (!rejectsHtml || !htmlResponse(response))) {
    await cache.put(key, response.clone()).catch(() => {});
  }
  return response;
}

const pdfPreviewDownloads = new Map();

function downloadPdfPreviewWorker(url) {
  const key = assetKey(url);
  let pending = pdfPreviewDownloads.get(key);
  if (!pending) {
    // A canceled preview must not cancel the renderer shared with another preview.
    pending = (async () => {
      const cache = await caches.open(cacheName);
      const saved = await cache.match(key, { ignoreVary: true });
      if (validReleaseAsset(saved, url.pathname)) return saved;
      return remember(cache, key, await fetch(key));
    })().finally(() => pdfPreviewDownloads.delete(key));
    pdfPreviewDownloads.set(key, pending);
  }
  return pending;
}

async function pdfPreviewResponse(url) {
  const warmup = pdfPreviewDownloads.get(assetKey(url));
  if (warmup) {
    const response = await warmup.catch(() => null);
    if (validReleaseAsset(response, url.pathname)) return response.clone();
  }
  return (await downloadPdfPreviewWorker(url)).clone();
}

function releaseAssets(html, section) {
  const content = new RegExp('<meta name="strata-latex-offline-' + section + '" content="([^"]+)">').exec(html)?.[1];
  if (!content) return [];
  const files = content.split(' ');
  const directory = '../assets/';
  if (section === 'math-fonts') {
    if (!files.every(file => file.startsWith(directory) && mathFontFile.test(file.slice(directory.length)))) return [];
    return files.map(file => new URL(file, home).href);
  }
  if (!files.every((file) => file.startsWith(directory) && builtChunk.test(file.slice(directory.length)) ||
    section === 'workbook' && /^\.\.\/latex\/runtime\/workers\/workbook\.worker-[\w-]{8}\.js$/.test(file) ||
    section === 'compiler' && (
      file.startsWith('../latex/') && [pdfTeXWorker, xeWorker, biberWorker].some(pattern => pattern.test(file.slice('../latex/'.length))) ||
      file.startsWith('../engines/') && xeWasm.test(file.slice(3))
    ))) return [];
  return files.map((file) => new URL(file, home).href);
}

function releaseXeAddons(html, directory) {
  const pins = new Map();
  const content = /<meta name="strata-latex-offline-xe-addons" content="([^"]+)">/.exec(html)?.[1];
  if (!content) return pins;
  for (const declaration of content.split(' ')) {
    const [file, size, sha256, extra] = declaration.split(':');
    const bytes = Number(size);
    const name = file.slice(file.lastIndexOf('/') + 1);
    if (extra !== undefined || !file.startsWith('../') || !xeOptionalPack.test(file.slice(3)) ||
        !/^[1-9]\d*$/.test(size ?? '') || !Number.isSafeInteger(bytes) || bytes > maxXeAddonBytes ||
        !/^[a-f0-9]{64}$/.test(sha256 ?? '') || pins.has(name)) {
      throw new Error('An offline XeLaTeX archive pin is invalid.');
    }
    const url = new URL(file, home).href;
    if (url !== new URL(name, directory).href) throw new Error('An offline XeLaTeX archive is outside its runtime directory.');
    pins.set(name, { url, bytes, sha256 });
  }
  return pins;
}

function xeAddonResponse(response) {
  return response?.status === 200 && response.body && !response.redirected &&
    !response.headers.has('Content-Range') && !htmlResponse(response);
}

async function verifiedXeAddon(response, pin) {
  if (!xeAddonResponse(response)) {
    void response?.body?.cancel().catch(() => {});
    return null;
  }
  const bytes = new Uint8Array(pin.bytes);
  const reader = response.body.getReader();
  let used = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (used + value.byteLength > bytes.length) return null;
      bytes.set(value, used);
      used += value.byteLength;
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (used !== bytes.length || bytes[0] !== 31 || bytes[1] !== 139 || bytes[2] !== 8) return null;
  return await byteFingerprint(bytes) === pin.sha256 ? bytes : null;
}

async function cacheXeAddon(cache, pin, signal) {
  const existing = await cache.match(pin.url, { ignoreVary: true });
  if (await verifiedXeAddon(existing, pin).catch(() => null)) return;
  const response = await fetch(pin.url, { cache: 'reload', redirect: 'error', signal });
  const bytes = await verifiedXeAddon(response, pin);
  if (!bytes) throw new Error('The offline XeLaTeX archive is unavailable: ' + pin.url);
  signal.throwIfAborted();
  await cache.put(pin.url, new Response(bytes, { headers: {
    'Content-Type': 'application/gzip', 'Content-Length': String(bytes.length),
  } }));
}

async function stageUsedXeAddons(cache, html, compiler, cached, signal) {
  const runtime = compiler.find(file => isXeBinary(new URL(file)));
  if (!runtime) return;
  const pins = releaseXeAddons(html, new URL('./', runtime));
  if (!pins.size) return;
  const saved = await cache.match(documentKey);
  const previousHtml = await saved?.text() || '';
  const previous = releaseAssets(previousHtml, 'compiler').find(file => isXeBinary(new URL(file)));
  if (!previous) return;
  const directory = new URL('./', previous);
  const previousPins = releaseXeAddons(previousHtml, directory);
  const cachedUrls = new Set(cached.map(({ url }) => url));
  const staged = await Promise.allSettled([...pins].map(async ([name, pin]) => {
    const previousName = earlierXeAddons.get(name);
    const names = previousName ? [previousName, name] : [name];
    for (const candidate of names) {
      // Historic workbenches have no archive manifest. Their saved runtime directory and exact cached URL identify use.
      const earlier = previousPins.get(candidate);
      if (!earlier && previousPins.size) continue;
      const url = earlier?.url ?? new URL(candidate, directory).href;
      if (!cachedUrls.has(url)) continue;
      if (url === pin.url) {
        if (earlier && (earlier.bytes !== pin.bytes || earlier.sha256 !== pin.sha256)) {
          throw new Error('A versioned XeLaTeX archive changed bytes: ' + url);
        }
        return;
      }
      const response = await cache.match(url, { ignoreVary: true });
      const used = xeAddonResponse(response);
      void response?.body?.cancel().catch(() => {});
      if (!used) continue;
      await cacheXeAddon(cache, pin, signal);
      return;
    }
  }));
  const failed = staged.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
}

function isCompilerModule(entry) {
  const url = new URL(entry);
  return url.origin === home.origin && url.pathname.startsWith(assets)
    && /^compiler-[\w-]{8}\.js$/.test(url.pathname.slice(assets.length));
}

function cachedMathModule(source, entry) {
  const url = new URL(source);
  if (url.origin !== home.origin || !url.pathname.startsWith(assets)) return false;
  return entry.test(url.pathname.slice(assets.length));
}

function validReleaseAsset(response, url) {
  if (response?.status !== 200) return false;
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  // Static hosts may infer the WASM type from the inner extension of the gzip file.
  if (url.endsWith('.wasm.gz')) return ['application/gzip', 'application/x-gzip', 'application/octet-stream', 'application/wasm'].includes(type);
  if (url.endsWith('.wasm')) return type === 'application/wasm';
  if (url.endsWith('.woff2')) return ['font/woff2', 'application/font-woff2', 'application/woff2', 'application/octet-stream'].includes(type);
  return url.endsWith('.css') ? type === 'text/css' : /^(?:text|application)\/(?:x-)?(?:java|ecma)script$/.test(type);
}

async function cacheReleaseAsset(cache, url, signal) {
  if (validReleaseAsset(await cache.match(url, { ignoreVary: true }), url)) return;
  const response = await fetch(url, { redirect: 'error', signal });
  if (!validReleaseAsset(response, url)) throw new Error('The offline release asset is unavailable: ' + url);
  await cache.put(url, response);
}

async function cacheReleaseFiles(cache, files, signal = AbortSignal.timeout(12_000)) {
  const queue = files.values();
  // A static host may have few free sockets while the page is also loading.
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (const url of queue) await cacheReleaseAsset(cache, url, signal);
  }));
}

function compilerReleaseFiles(compiler, cached, native) {
  const warmedXe = cached.some(({ url }) => isXeBinary(new URL(url)));
  const warmedBiber = cached.some(({ url }) => isRuntimeWorker(new URL(url), 'biber'));
  const files = compiler.filter((entry) => {
    const url = new URL(entry);
    return (warmedXe || !isXeRuntime(url)) && (warmedBiber || !isRuntimeWorker(url, 'biber'));
  });
  const runtime = native && compiler.find(entry => isPdfTeXWorker(new URL(entry)));
  if (runtime) files.push(new URL('wasm/busytex.js', runtime).href);
  return files;
}

async function warmUsedTool(cache, group, entry, native, fonts) {
  const prepared = await cache.match(documentKey);
  const html = await prepared?.text() || '';
  const files = releaseAssets(html, group);
  if (!files.length || files[0] !== new URL(entry, home).href) return false;
  if (fonts && (group === 'math-tools' || group === 'visual-math')) files.push(...releaseAssets(html, 'math-fonts'));
  await cacheReleaseFiles(cache, group === 'compiler' ? compilerReleaseFiles(files, await cache.keys(), native) : files);
  return true;
}

async function saveOfflineDocument(cache, document, retry) {
  const html = await document.clone().text();
  const shell = releaseAssets(html, 'shell');
  // The compiler graph includes the versioned pdfTeX loader when the release ships it.
  const compiler = releaseAssets(html, 'compiler');
  // A preceding release can still be served while the new worker is installing.
  if (!shell.length || !compiler.length || !isCompilerModule(compiler[0])) return false;
  if (retry && compiler[0] !== retry.compiler) return false;
  const cached = await cache.keys();
  const previouslyLoaded = retry || cached.some(({ url }) => isCompilerModule(url) || isXeBinary(new URL(url)) || isRuntimeWorker(new URL(url), 'biber'));
  const neededCompiler = previouslyLoaded ? compilerReleaseFiles(compiler, cached, retry?.native) : [];
  const signal = AbortSignal.timeout(12_000);
  await cacheReleaseFiles(cache, new Set([...shell, ...neededCompiler]), signal);
  await stageUsedXeAddons(cache, html, neededCompiler, cached, signal);
  const tools = new Set();
  if (cached.some(({ url }) => cachedMathModule(url, /^(?:MathPalette|FormulaPreview)-[\w-]{8}\.js$/))) {
    for (const url of releaseAssets(html, 'math-tools')) tools.add(url);
  }
  if (cached.some(({ url }) => cachedMathModule(url, /^VisualMathEditor-[\w-]{8}\.js$/))) {
    for (const url of releaseAssets(html, 'visual-math')) tools.add(url);
    for (const url of releaseAssets(html, 'math-fonts')) tools.add(url);
  }
  if (cached.some(({ url }) => isRuntimeWorker(new URL(url), 'workbook'))) {
    for (const url of releaseAssets(html, 'workbook')) tools.add(url);
  }
  // The manuscript and compiler remain available if an optional request fails.
  const toolsSignal = AbortSignal.timeout(4_000);
  await Promise.allSettled([...tools].map((url) => cacheReleaseAsset(cache, url, toolsSignal)));
  if (retry) {
    const saved = await cache.match(documentKey);
    const savedCompiler = releaseAssets(await saved?.text(), 'compiler')[0];
    if (savedCompiler && savedCompiler !== retry.compiler && savedCompiler !== retry.previous) return false;
  }
  await cache.put(documentKey, document);
  return true;
}

let requestedDocument = 0;
let cachedDocument = 0;
let documentWrite = Promise.resolve();
// Only the latest ordinary navigation may supply the new tab's first shell request.
// Keep a completion flag, never a response body or a list of open clients.
let navigationShell;

function onlineDocument(cache, request, retry) {
  const order = ++requestedDocument;
  const response = fetch(request, { cache: 'reload', signal: retry ? AbortSignal.timeout(8000) : undefined });
  const ready = response.then((result) => {
    if (result.status !== 200) return;
    const candidate = result.clone();
    // A background shell request in an older tab may finish after a navigation.
    const stored = documentWrite.then(async () => {
      if (order < cachedDocument) return false;
      const saved = await saveOfflineDocument(await cache, candidate, retry);
      if (saved) cachedDocument = order;
      return saved;
    });
    documentWrite = stored.catch(() => {});
    return stored;
  });
  return { response, ready };
}

self.addEventListener('install', (event) => {
  // Prime the current document before claiming pages that loaded under an old worker.
  const { ready } = onlineDocument(caches.open(cacheName), home.href);
  event.waitUntil(ready.catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('message', (event) => {
  if (event.data?.type === 'check-prepared-document') {
    const { digest } = event.data;
    if (typeof digest !== 'string') return;
    event.waitUntil(preparedOfflineDocument([digest]).then(response => response.ok, () => false)
      .then(ok => event.ports[0]?.postMessage({ ok })));
    return;
  }
  if (event.data?.type === 'warm-pdf-preview') {
    const address = event.data.url;
    if (typeof address !== 'string') return;
    let url;
    try { url = new URL(address); }
    catch { return; }
    if (!isPdfPreviewWorker(url)) return;
    event.waitUntil(downloadPdfPreviewWorker(url).then(async () => {
      const cache = await caches.open(cacheName);
      return validReleaseAsset(await cache.match(assetKey(url), { ignoreVary: true }), url.pathname);
    }).catch(() => false).then((ok) => event.ports[0]?.postMessage({ ok })));
    return;
  }
  if (event.data?.type === 'prepare-release') {
    const { compiler, previous, native } = event.data;
    const name = /^\.\.\/assets\/compiler-[\w-]{8}\.js$/;
    if (typeof compiler !== 'string' || !name.test(compiler)) return;
    const { ready } = onlineDocument(caches.open(cacheName), home.href, {
      compiler: new URL(compiler, home).href,
      previous: typeof previous === 'string' && name.test(previous) ? new URL(previous, home).href : null,
      native: native === true,
    });
    event.waitUntil(ready.catch(() => false).then((saved) => event.ports[0]?.postMessage({ ok: Boolean(saved) })));
    return;
  }
  if (event.data?.type === 'warm-used-tool') {
    const { group, entry, native, fonts } = event.data;
    if (!['workbook', 'compiler', 'math-tools', 'visual-math'].includes(group) || typeof entry !== 'string') return;
    event.waitUntil(caches.open(cacheName).then(cache => warmUsedTool(cache, group, entry, native === true, fonts === true))
      .catch(() => false).then(ok => event.ports[0]?.postMessage({ ok })));
    return;
  }
  if (event.data?.type !== 'cache-shell' || !Array.isArray(event.data.urls)) return;
  const navigation = event.source?.id && navigationShell?.id === event.source.id ? navigationShell : null;
  if (navigation) navigationShell = null;
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const urls = new Set(event.data.urls.slice(0, 100));
    const prepare = Array.from(urls, async (item) => {
      try {
        const url = new URL(item);
        // The compiler requests these large runtime bodies on use. Resource timing can include failed downloads.
        if (!asset(url) || templateFonts.has(url.pathname) || compilerOwnsRuntime(url) || compilerOwnsTexLivePackage(url) ||
          isLatinModernType1(url) || computerModernName(url)) return;
        const key = assetKey(url);
        // Installation can already have populated the release graph, even without an HTTP cache.
        if (versionedAsset(url) && !url.searchParams.has('strata-retry')) {
          const stored = await cache.match(key, { ignoreVary: true });
          if (validReleaseAsset(stored, url.pathname)) return;
        }
        await remember(cache, key, await fetch(url.href));
      } catch { /* Existing entries remain available on a disconnected device. */ }
    });
    const prepared = event.data.preferPrepared || (navigation && await navigation.ready);
    const saved = prepared && await cache.match(documentKey);
    const ready = saved ? Promise.resolve() : onlineDocument(cache, home.href).ready;
    await Promise.all([ready.catch(() => {}), ...prepare]);
    event.ports[0]?.postMessage({ ok: true });
  })());
});

async function byteFingerprint(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function offlineDocumentFingerprint(response) {
  return byteFingerprint(await response.arrayBuffer());
}

function offlineNavigation(response) {
  const headers = new Headers(response.headers);
  // Mark this navigation without modifying the saved document or its fingerprint.
  headers.append('Server-Timing', 'fellowera-offline-document');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function preparedOfflineDocument(tokens) {
  if (tokens.length !== 1 || !/^[a-f0-9]{64}$/u.test(tokens[0]) || !await caches.has(cacheName)) return Response.error();
  const cache = await caches.open(cacheName);
  const prepared = await cache.match(documentKey);
  return prepared?.ok && await offlineDocumentFingerprint(prepared.clone()) === tokens[0] ? prepared : Response.error();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  // The local compiler and font reader cache complete bodies after verification.
  if (request.cache === 'no-store' && (isSharedFont(url) || url.origin === home.origin && compilerOwnsTexLivePackage(url))) return;
  // A browser with caching disabled can turn no-store into reload. The Word
  // worker still owns the download and verifies it before saving a copy.
  if (url.origin === home.origin && isWordRuntime(url) &&
    (request.cache === 'no-store' || request.headers.get('X-FellowEra-Runtime-Bundle') === 'pandoc')) return;
  if (isPdfPreviewWorker(url)) {
    event.respondWith(pdfPreviewResponse(url));
    return;
  }
  if (url.origin === home.origin && url.pathname === recoveryPath && url.searchParams.has('strata-prepared')) {
    const prepared = preparedOfflineDocument(url.searchParams.getAll('strata-prepared'));
    event.respondWith(request.mode === 'navigate' ? prepared.then(response => response.ok ? offlineNavigation(response) : response) : prepared);
    return;
  }
  const canonicalEntry = [latex, latex + 'index.html'].includes(url.pathname);
  const localizedEntry = url.pathname.startsWith(latex) &&
    /^editor-[a-z]{2,3}(?:-[a-z]{2,4})?\.html$/u.test(url.pathname.slice(latex.length));
  if (request.mode === 'navigate' && url.origin === home.origin && (canonicalEntry || localizedEntry)) {
    const cache = caches.open(cacheName);
    let response;
    if (canonicalEntry) {
      const online = onlineDocument(cache, request);
      response = online.response;
      const ready = online.ready.catch(() => false);
      navigationShell = event.resultingClientId && [...url.searchParams.keys()].every(key => key === 'lang')
        ? { id: event.resultingClientId, ready } : null;
      event.waitUntil(ready);
    } else response = fetch(request, { cache: 'reload' });
    const cached = () => cache.then((store) => store.match(documentKey)).catch(() => null);
    event.respondWith(response.then(async (online) => {
      if (online.status !== 503) return online;
      const offline = await cached();
      if (!offline) return online;
      void online.body?.cancel().catch(() => {});
      return offlineNavigation(offline);
    }, async () => {
      const offline = await cached();
      return offline ? offlineNavigation(offline) : Response.error();
    }));
  } else if (asset(url)) {
    const pinnedFont = isLatinModernType1(url) ? 'fonts-lm-type1' : computerModernName(url);
    const verifyFont = pinnedFont && request.headers.get('X-FellowEra-Runtime-Bundle') === pinnedFont;
    if (verifyFont && request.cache === 'reload') {
      event.respondWith(fetch(request));
      return;
    }
    const fandolArchive = isTeXLivePackage(url) && !url.search && url.pathname.endsWith('/fandol');
    const streamPackage = (isXePackage(url) && url.pathname.endsWith('.tar.gz')) || fandolArchive;
    const decoder = isSiglumXzDecoder(url);
    const delivery = (async () => {
      const cache = await caches.open(cacheName);
      // Static files are identical for shell prefetches and module requests.
      const key = assetKey(url);
      const saved = await cache.match(key, { ignoreVary: true });
      if (verifyFont) {
        // Keep valid offline entries accessible. The compiler checks legacy bytes before use and owns new admission.
        return { response: saved || await fetch(request) };
      }
      const staleHtml = saved && (isXePackage(url) || isSiglumBundleIndex(url) || decoder || isSharedFont(url)) && htmlResponse(saved);
      const reload = request.cache === 'reload' && (spellingPack(url) || isWordRuntime(url) || isSiglumBundleIndex(url) ||
        isXeBundle(url) || isXeBinary(url) || streamPackage || isSharedFont(url));
      if (saved && (!versionedAsset(url) || validReleaseAsset(saved, url.pathname))
        && (!isTeXLivePackage(url) || !htmlResponse(saved)) && !staleHtml && !reload) {
        return { response: request.mode === 'navigate' && url.pathname === recoveryPath && saved.ok
          ? offlineNavigation(saved) : saved };
      }
      // Let the compiler stream, cancel and cache the complete runtime bodies.
      if (compilerOwnsRuntime(url)) return { response: await fetch(request) };
      // A failed decoder response can also have entered the ordinary HTTP cache.
      const cacheMode = decoder ? 'no-store' : staleHtml ? 'reload' : undefined;
      let response;
      try { response = await fetch(request, cacheMode && { cache: cacheMode }); }
      catch (error) {
        // A forced reload can also apply to requests made by a restored tab.
        // Only reuse a readable index for this exact TeX release on network loss.
        if (!reload || !isSiglumBundleIndex(url) || request.signal?.aborted || error?.name === 'AbortError' ||
            saved?.status !== 200 || staleHtml) throw error;
        const index = await saved.clone().json().catch(() => null);
        const entries = url.pathname.endsWith('/bundles.json') ? index?.bundles : index;
        if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw error;
        return { response: saved };
      }
      if (decoder && htmlResponse(response)) {
        // The script loader can reuse a cacheable success within the same page.
        void response.body?.cancel().catch(() => {});
        return { response: new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } }) };
      }
      const ready = remember(cache, key, response);
      // Stream cold XeLaTeX archives while the complete copy is saved for offline use.
      return streamPackage ? { response, ready } : { response: await ready };
    })();
    event.respondWith(delivery.then(({ response }) => response));
    if (streamPackage) event.waitUntil(delivery.then(({ ready }) => ready).catch(() => {}));
  }
});
