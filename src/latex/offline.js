import { publicLatexLocale, webLocale } from '../app/web-locales.js';
import { pdfRendererUrl, pdfWorkerUrl } from '../pdf/engine.js';
import { warmTabPdfWorker } from './compiledPdf.js';
import { reviewProposalWorkerUrl } from './reviewProposalClient.js';
import { projectSearchWorkerUrl } from './projectSearchClient.js';
import { paletteSymbolsWorkerUrl } from './paletteSymbolsClient.js';
import sourceFoldWorkerUrl from './source-fold-ranges.worker.js?worker&url';
import sourceLiveSyntaxWorkerUrl from './liveSourceSyntax.worker.js?worker&url';
import manuscriptCountWorkerUrl from './manuscript-count.worker.js?worker&url';
import { spellingWorkerUrl } from './spellingClient.js';
import { runtimeRelease } from './runtime-config.js';
import { formulaToolsUsedEvent, workbookOpenedEvent } from './authoring.js';

let shell;
let previewWarmup;
const usedOfflineTools = new Map();
let activeCompiles = 0;
let preparingRelease = false;
let releaseRetryRequested = false;
let nativeCompilerUsed;
let verifiedCompiler;

const releaseDirectory = () => new URL('./', document.baseURI);
const releaseCacheName = (home) => 'strata-latex-offline-v2:' + home.href;
const documentKey = '?strata-offline-document=2';
const xeWorker = /^\.\.\/latex\/runtime\/workers\/tectonic\.worker-[\w-]{8}\.js$/;
const biberWorker = /^\.\.\/latex\/runtime\/workers\/biber\.worker-[\w-]{8}\.js$/;
const xeWasm = /\/engines\/latex\/glyphtex-\d+\.\d+\.\d+(?:-sync\d+)?\/tectonic_wasm\.wasm$/;

function xeAsset(file) {
  return xeWorker.test(file) || file.startsWith('../engines/') && xeWasm.test(file);
}

async function cachedModules(cache, home, assets) {
  if (!assets?.length || !assets.every((file) => /^\.\.\/assets\/[\w-]+(?:\.[\w-]+)*-[\w-]{8}\.(?:js|css)$/.test(file) ||
    /^\.\.\/latex\/runtime\/releases\/tl\d{4}-[0-9a-f]{16}\/strata-compiler-v\d+\.js$/.test(file) ||
    xeAsset(file) || biberWorker.test(file))) return false;
  const cached = await cache.keys();
  const warmedXe = cached.some(({ url }) => xeWasm.test(new URL(url).pathname));
  const biberPath = new URL('../latex/runtime/workers/', home).pathname;
  const warmedBiber = cached.some(({ url }) => {
    const address = new URL(url);
    return address.origin === home.origin && address.pathname.startsWith(biberPath) &&
      biberWorker.test('../latex/runtime/workers/' + address.pathname.slice(biberPath.length));
  });
  const required = assets.filter((file) => (warmedXe || !xeAsset(file)) && (warmedBiber || !biberWorker.test(file)));
  const files = await Promise.all(required.map((file) => cache.match(new URL(file, home), { ignoreVary: true })));
  return files.every((file) => file?.ok && !file.headers.get('Content-Type')?.includes('text/html'));
}

function offlineCompilerFiles(html) {
  return /<meta name="strata-latex-offline-compiler" content="([^"]+)">/.exec(html)?.[1].split(' ');
}

async function offlineDocumentFingerprint(response) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await response.arrayBuffer()));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function offlineReleaseRecovery() {
  if (!import.meta.env.PROD || !globalThis.caches) return null;
  const home = releaseDirectory();
  if (!await caches.has(releaseCacheName(home))) return null;
  const cache = await caches.open(releaseCacheName(home));
  const prepared = await cache.match(new URL(documentKey, home));
  const assets = offlineCompilerFiles(await prepared?.clone().text());
  const saved = await cachedModules(cache, home, assets) ? prepared : null;
  if (!saved) return null;
  // Serve the verified cached document through the workbench service worker.
  const address = new URL('sample.offline.html', home);
  const entry = new URL(location.href);
  const language = entry.searchParams.get('lang') ?? publicLatexLocale(entry.pathname);
  if (language !== undefined) address.searchParams.set('lang', language);
  try { await cache.put(address, saved.clone()); }
  catch (error) {
    if (error?.name !== 'QuotaExceededError') throw error;
    const digest = await offlineDocumentFingerprint(saved);
    address.searchParams.set('strata-prepared', digest);
    // Ask the controller directly. A cache-only fetch can crash Chromium
    // under storage pressure, and must never depend on another network read.
    const worker = navigator.serviceWorker?.controller;
    if (!worker || !await askWorker(worker, { type: 'check-prepared-document', digest }, 2500) ||
        worker !== navigator.serviceWorker.controller) return null;
  }
  return address.href;
}

function askWorker(worker, message, timeout) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const finish = (ok) => {
      clearTimeout(deadline);
      channel.port1.close();
      resolve(ok);
    };
    const deadline = setTimeout(() => finish(false), timeout);
    channel.port1.onmessage = ({ data }) => finish(Boolean(data?.ok));
    channel.port1.onmessageerror = () => finish(false);
    try { worker.postMessage(message, [channel.port2]); }
    catch { finish(false); }
  });
}

async function prepareBuiltRelease(service, compiler, native) {
  const home = releaseDirectory();
  const cache = await caches.open(releaseCacheName(home));
  const prepared = await cache.match(new URL(documentKey, home));
  const files = offlineCompilerFiles(await prepared?.text());
  const previous = files?.[0] || null;
  if (previous === compiler) {
    if (verifiedCompiler?.entry === compiler && (verifiedCompiler.native || !native)) return true;
    if (await cachedModules(cache, home, files)) {
      const bootstrap = native ? await cache.match(new URL('runtime/releases/' + runtimeRelease + '/wasm/busytex.js', home)) : null;
      const type = bootstrap?.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
      if (!native || bootstrap?.status === 200 && /^(?:text|application)\/(?:x-)?(?:java|ecma)script$/.test(type ?? '')) return true;
    }
    return askWorker(service.controller, { type: 'warm-used-tool', group: 'compiler', entry: compiler, native }, 15_000);
  }
  const registration = await service.getRegistration(home.href);
  if (!registration) return false;
  if (!registration.waiting && !registration.installing) await registration.update().catch(() => {});
  const replacement = registration.waiting || registration.installing;
  const worker = replacement || registration.active || service.controller;
  if (!worker) return false;
  return askWorker(worker, { type: 'prepare-release', compiler, previous, native }, 22_000);
}

function resumeAfterClaim() {
  warmOfflinePdfPreview(true);
  resumeOfflineRelease();
}

export function resumeOfflineRelease(native = false) {
  const service = navigator.serviceWorker;
  if (!import.meta.env.PROD || !service || !globalThis.caches || location.pathname.endsWith('/sample.offline.html')) return;
  const compiler = document.querySelector('meta[name="strata-latex-offline-compiler"]')?.content.split(' ')[0];
  if (!compiler) return;
  nativeCompilerUsed ||= native;
  if (!service.controller) {
    service.addEventListener('controllerchange', resumeAfterClaim, { once: true });
    return;
  }
  if (preparingRelease) {
    releaseRetryRequested = true;
    return;
  }
  preparingRelease = true;
  const includeBootstrap = nativeCompilerUsed;
  void prepareBuiltRelease(service, compiler, includeBootstrap).catch(() => false).then((ready) => {
    if (ready) verifiedCompiler = { entry: compiler, native: includeBootstrap };
    const retry = releaseRetryRequested && (!ready || includeBootstrap !== nativeCompilerUsed);
    releaseRetryRequested = false;
    preparingRelease = false;
    if (retry) resumeOfflineRelease();
  });
}

async function prepareBundlesOffline(requested, signal) {
  const root = new URL('./runtime/releases/' + runtimeRelease + '/', document.baseURI);
  const service = navigator.serviceWorker;
  const cacheName = releaseCacheName(releaseDirectory());
  async function read(name) {
    const url = new URL(name, root);
    const beforeClaim = import.meta.env.PROD && service && !service.controller && globalThis.caches;
    const response = await fetch(url, { signal });
    if (response.status !== 200 || /^(?:text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get('Content-Type') ?? '')) {
      throw new Error('A local typesetting resource is unavailable.');
    }
    const saved = beforeClaim && !response.redirected && response.url === url.href ? response.clone() : null;
    try {
      let content;
      if (name.endsWith('.json')) {
        content = await response.json();
        if (name === 'bundles.json' && !requested.every(bundle => content?.bundles?.[bundle])) {
          throw new Error('A local typesetting package is unavailable.');
        }
      } else {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes[0] !== 31 || bytes[1] !== 139 || bytes[2] !== 8) {
          throw new Error('A local typesetting archive is unavailable.');
        }
      }
      signal?.throwIfAborted();
      // A completed request that began before the first claim bypassed the worker's cache.
      if (saved) await caches.open(cacheName).then(cache => cache.put(url, saved)).catch(() => {});
      return content;
    } finally {
      if (saved && !saved.bodyUsed) void saved.body?.cancel().catch(() => {});
    }
  }
  const index = await read('bundles.json');
  const names = new Set();
  function add(name) {
    if (names.has(name)) return;
    const entry = index.bundles[name];
    if (!entry) throw new Error('A local typesetting package is unavailable.');
    names.add(name);
    for (const dependency of entry.requires || []) add(dependency);
  }
  requested.forEach(add);
  await Promise.all([...names].flatMap(name => ['.meta.json', '.data.gz'].map(extension => read(name + extension))));
}

export const prepareMathOffline = (signal) => prepareBundlesOffline(['amsmath'], signal);
// The pinned pdfTeX graphics configuration also loads epstopdf and its helpers.
export const prepareFiguresOffline = (signal) => prepareBundlesOffline(['tex-latex-misc', 'hyperref'], signal);

function controlReady(service, previous = null) {
  if (service.controller && service.controller !== previous) return Promise.resolve(service.controller);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      service.removeEventListener('controllerchange', done);
      resolve(service.controller);
    };
    const timer = setTimeout(done, previous ? 6500 : 2500);
    service.addEventListener('controllerchange', done);
  });
}

function reconnectOffline() {
  shell = undefined;
  void enableOffline().then(warmUsedTools);
}

export function warmOfflinePdfPreview(firstClaim = false) {
  const worker = navigator.serviceWorker?.controller;
  if (!import.meta.env.PROD) return;
  if (!worker) return warmTabPdfWorker();
  if (!firstClaim && !navigator.onLine) return;
  if (previewWarmup?.worker === worker && (previewWarmup.firstClaim || !firstClaim)) return;
  const attempt = { worker, firstClaim };
  previewWarmup = attempt;
  const urls = firstClaim ? [pdfWorkerUrl, pdfRendererUrl] : [pdfWorkerUrl];
  void Promise.all(urls.map(url => askWorker(worker, { type: 'warm-pdf-preview', url: new URL(url, document.baseURI).href }, 6500)))
    .then((ready) => { if (!ready.every(Boolean) && previewWarmup === attempt) previewWarmup = undefined; });
}

function warmOptionalTool(group, includeFonts = false) {
  const service = navigator.serviceWorker;
  if (!import.meta.env.PROD || !service || location.pathname.endsWith('/sample.offline.html')) return;
  const entry = document.querySelector('meta[name="strata-latex-offline-' + group + '"]')?.content.split(' ')[0];
  if (!entry) return;
  const use = usedOfflineTools.get(group) ?? { fonts: false };
  use.fonts ||= includeFonts;
  usedOfflineTools.set(group, use);
  const worker = service.controller;
  if (!worker) {
    service.addEventListener('controllerchange', warmUsedTools, { once: true });
    return;
  }
  // The visual editor prepares the same fonts as the palette.
  const fonts = use.fonts && (group !== 'math-tools' || !usedOfflineTools.has('visual-math'));
  if (use.attempt?.worker === worker && (use.attempt.fonts || !fonts)) return;
  const attempt = { worker, fonts };
  use.attempt = attempt;
  void askWorker(worker, { type: 'warm-used-tool', group, entry, fonts }, 15_000)
    .then((ready) => { if (!ready && use.attempt === attempt) use.attempt = undefined; });
}

export function warmOfflineWorkbook() {
  warmOptionalTool('workbook');
}

function warmOfflineFormula({ detail }) {
  const { group, fonts } = detail ?? {};
  if (group === 'math-tools' || group === 'visual-math') warmOptionalTool(group, fonts === true);
}

function warmUsedTools() {
  for (const group of usedOfflineTools.keys()) warmOptionalTool(group);
  if (nativeCompilerUsed !== undefined) resumeOfflineRelease();
}

export function beginOfflineCompile() {
  activeCompiles++;
  return () => {
    activeCompiles--;
    if (!activeCompiles) warmOfflinePdfPreview();
  };
}

export function enableOffline() {
  const service = navigator.serviceWorker;
  if (!import.meta.env.PROD || !service) return Promise.resolve(false);
  if (location.pathname.endsWith('/sample.offline.html')) return Promise.resolve(Boolean(service.controller));
  const hasReleaseManifest = Boolean(document.querySelector('meta[name="strata-latex-offline-shell"]'));
  if (hasReleaseManifest) {
    window.addEventListener('online', reconnectOffline);
    document.addEventListener(formulaToolsUsedEvent, warmOfflineFormula);
    document.addEventListener(workbookOpenedEvent, warmOfflineWorkbook);
  }
  if (!shell) shell = (async () => {
    const previous = service.controller;
    const registration = await service.register('./sw.js', hasReleaseManifest ? { updateViaCache: 'none' } : undefined);
    if (navigator.onLine && previous && hasReleaseManifest && !registration.installing && !registration.waiting) {
      await registration.update().catch(() => {});
    }
    const worker = await controlReady(service, registration.installing || registration.waiting ? previous : null);
    if (worker) return cacheWorkbenchShell(worker);
    service.addEventListener('controllerchange', warmAfterClaim, { once: true });
    return false;
  })().catch(() => false);
  return shell;
}

function warmAfterClaim() {
  const worker = navigator.serviceWorker.controller;
  if (!worker) return;
  shell = cacheWorkbenchShell(worker, false).catch(() => false);
  void shell.then(warmUsedTools);
}

async function cacheWorkbenchShell(worker, includeObserved = true) {
  const previewPath = new URL(pdfWorkerUrl, document.baseURI).pathname;
  const urls = [
    new URL(reviewProposalWorkerUrl, document.baseURI).href,
    new URL(projectSearchWorkerUrl, document.baseURI).href,
    new URL(paletteSymbolsWorkerUrl, document.baseURI).href,
    new URL(sourceFoldWorkerUrl, document.baseURI).href,
    new URL(sourceLiveSyntaxWorkerUrl, document.baseURI).href,
    new URL(manuscriptCountWorkerUrl, document.baseURI).href,
    new URL(spellingWorkerUrl, document.baseURI).href,
    new URL('sample.pdf', document.baseURI).href,
    new URL('sample.synctex', document.baseURI).href,
  ];
  // A late first claim can miss the initial language imports, even if resource timing was cleared.
  const entry = new URL(location.href);
  const locale = webLocale(entry.searchParams.get('lang') ?? publicLatexLocale(entry.pathname)
    ?? document.getElementById('root')?.dataset.language);
  const files = group => document.querySelector('meta[name="strata-latex-offline-' + group + '"]')?.content;
  const dictionary = files('locale-' + locale.id);
  if (dictionary) {
    const assets = [dictionary, files('translation')].filter(Boolean).flatMap(list => list.split(' '));
    urls.push(...assets.map(file => new URL(file, document.baseURI).href));
  }
  // Worker requests made before the first claim may have already cached large runtime files themselves.
  if (includeObserved) urls.push(...performance.getEntriesByType('resource').map((entry) => entry.name)
    .filter((url) => new URL(url).pathname !== previewPath));
  const ready = await askWorker(worker, { type: 'cache-shell', urls, preferPrepared: !includeObserved }, 6500);
  if (ready && !activeCompiles) warmOfflinePdfPreview();
  return ready;
}
