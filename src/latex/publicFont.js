import { accountHttpsOrigin } from '../shared/account-api.js';

export const publicFontReference = 'noto-sans-cjk-sc-v1';
export const chineseAcademicFontReference = 'noto-cjk-sc-v2';
export const publicFontPrivateRecoveryProfile = `${publicFontReference}; private`;
export const publicFontRecoveryHeader = 'X-FellowEra-Recovery-Public-Font';
export const publicFontAssets = Object.freeze([
  Object.freeze({ path: 'fonts/NotoSansCJKsc-Regular.otf', source: 'engines/pdf-edit/NotoSansCJKsc-Regular.otf',
    size: 16437364, sha256: '2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b' }),
  Object.freeze({ path: 'fonts/OFL.txt', source: 'engines/pdf-edit/Noto-Sans-CJK-OFL.txt',
    size: 4301, sha256: '6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2', text: true }),
]);
const academicFontAssets = Object.freeze([
  Object.freeze({ path: 'fonts/NotoSerifCJKsc-Regular.otf', source: 'engines/latex/fonts/noto-cjk-sc-v2/NotoSerifCJKsc-Regular.otf',
    size: 24543080, sha256: '2a2eae2628df83556c54018c41e20fa532c1b862c5256ae8b3f23feb918d12ca' }),
  Object.freeze({ path: 'fonts/NotoSansCJKsc-Bold.otf', source: 'engines/latex/fonts/noto-cjk-sc-v2/NotoSansCJKsc-Bold.otf',
    size: 17002248, sha256: 'b5f0d1a190a7f9b43c310a8850630af12553df32c4c050543f9059732d9b4c0a' }),
  Object.freeze({ ...publicFontAssets[1], source: 'engines/latex/fonts/noto-cjk-sc-v2/OFL.txt' }),
]);
export const chineseTemplateFontSubsetReference = 'chinese-template-subset-v1';
const templateSubsetDirectory = 'engines/latex/fonts/' + chineseTemplateFontSubsetReference + '/';
export const chineseTemplateFontAssets = Object.freeze([
  Object.freeze({ path: academicFontAssets[0].path, source: templateSubsetDirectory + 'FellowEraTemplateSong-Regular.otf',
    size: 4890812, sha256: 'b5002f4cca937f11aa86b1a073a62b7325c6c520dad5ac8a962fa23d905ebc66' }),
  Object.freeze({ path: academicFontAssets[1].path, source: templateSubsetDirectory + 'FellowEraTemplateHei-Bold.otf',
    size: 3629600, sha256: 'c8ea978451ad69c4a151e46529e0fa68eb210bd3dfea4dce45c0fc5bc57bfa89' }),
  Object.freeze({ source: templateSubsetDirectory + 'OFL.txt', size: 4528,
    sha256: 'e7cde8100d52708efa502a6bd2e2a8f2cf4b5b84415fe26baf98012de3c7c55b', text: true }),
]);
const versions = Object.freeze([
  Object.freeze({ reference: publicFontReference, assets: publicFontAssets, name: 'Noto Sans CJK SC',
    alternateLicensePath: 'fonts/FellowEra-Noto-Sans-CJK-OFL-v1.txt' }),
  Object.freeze({ reference: chineseAcademicFontReference, assets: academicFontAssets, name: 'Noto Serif CJK SC · Noto Sans CJK SC',
    alternateLicensePath: 'fonts/FellowEra-Noto-CJK-OFL-v2.txt' }),
]);
const registeredAssets = new Set(versions.flatMap(({ assets }) => assets));
export const publicFontVersions = Object.freeze(versions.map(({ reference }) => reference));

export function publicFontVersion(value) {
  return versions.find(({ reference }) => reference === value);
}

export function parsePublicFontRecoveryProfile(value) {
  if (typeof value !== 'string') return undefined;
  const privateSuffix = '; private';
  const privateAssets = value.endsWith(privateSuffix);
  const reference = privateAssets ? value.slice(0, -privateSuffix.length) : value;
  return publicFontVersion(reference) ? { reference, privateAssets } : undefined;
}

function fail(code, message, cause) {
  return Object.assign(new Error(message, { cause }), { code });
}

export function requirePublicFontVersion(value) {
  const version = publicFontVersion(value);
  if (!version) {
    throw fail('public-font-version', 'This workbench does not support the saved shared font version. Update it and try again.');
  }
  return version;
}

async function assetDigest(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function matchesPublicFontAsset(bytes, asset) {
  return bytes instanceof Uint8Array && bytes.byteLength === asset.size && await assetDigest(bytes) === asset.sha256;
}

async function readAssetResponse(response, url, asset, signal, { recovery = false, receive } = {}) {
  if (!response.ok || !response.body ||
      (recovery && (response.status !== 200 || response.redirected || (response.url && response.url !== url.href)))) {
    void response.body?.cancel().catch(() => {});
    throw fail('public-font-unavailable', 'Could not load the shared Chinese font or its license. Reconnect and try again.');
  }
  const bytes = new Uint8Array(asset.size);
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  let used = 0;
  let complete = false;
  try {
    signal?.throwIfAborted();
    while (!complete) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) { complete = true; break; }
      if (used + value.byteLength > bytes.byteLength) break;
      bytes.set(value, used);
      used += value.byteLength;
      receive?.(used);
    }
  } catch (cause) {
    signal?.throwIfAborted();
    throw fail('public-font-unavailable', 'Could not finish reading the shared Chinese font or its license. Try again.', cause);
  } finally {
    signal?.removeEventListener('abort', cancel);
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  signal?.throwIfAborted();
  if (!complete || used !== asset.size || !await matchesPublicFontAsset(bytes, asset)) {
    throw fail('public-font-integrity', 'The shared Chinese font or its license differs from the required version. Try again after updating the workbench.');
  }
  signal?.throwIfAborted();
  return bytes;
}

async function readAsset(url, asset, signal, cache, { request = fetch, recovery = false, receive } = {}) {
  signal?.throwIfAborted();
  let response;
  const options = recovery
    ? { method: 'GET', signal, mode: 'same-origin', credentials: 'omit', redirect: 'error' }
    : { signal, cache };
  try { response = await request(url, options); }
  catch (cause) {
    signal?.throwIfAborted();
    throw fail('public-font-unavailable', 'Could not load the shared Chinese font or its license. Reconnect and try again.', cause);
  }
  return readAssetResponse(response, url, asset, signal, { recovery, receive });
}

const fontSource = (root) => root ?? new URL('../', document.baseURI);

async function openFontCache(root) {
  // The public workbench and its account pilot share the same static font URLs.
  return globalThis.caches?.open('strata-latex-offline-v2:' + new URL('latex/', root).href);
}

function putPublicFont(store, url, asset, bytes) {
  return store.put(url.href, new Response(bytes, { headers: {
    'Content-Type': asset.text ? 'text/plain; charset=utf-8' : 'font/otf',
    'Content-Length': String(asset.size),
  } }));
}

export async function cacheArchivedPublicFonts(assets, { root } = {}) {
  if (!assets.length) return;
  // Archive intake checks each raw member against its registry pin before caching.
  for (const { asset, bytes } of assets) {
    if (!registeredAssets.has(asset) || !(bytes instanceof Uint8Array) || bytes.byteLength !== asset.size) {
      throw fail('public-font-integrity', 'The font or license in the ZIP does not match the required version.');
    }
  }
  try {
    const source = fontSource(root);
    const store = await openFontCache(source);
    if (!store) throw new Error('Browser Cache Storage is unavailable.');
    for (const { asset, bytes } of assets) {
      const url = new URL(asset.source, source);
      const cached = await store.match(url.href, { ignoreVary: true });
      if (cached && await readAssetResponse(cached, url, asset).catch(() => null)) continue;
      await putPublicFont(store, url, asset, bytes);
    }
  } catch (cause) {
    throw fail('public-font-cache', 'Could not save the fonts from this ZIP. Keep the ZIP, then enable site storage or free space and try again.', cause);
  }
}

async function waitForFont(pending, signal) {
  if (!signal) return pending;
  let stop;
  const interrupted = new Promise((_, reject) => {
    stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
  try { return await Promise.race([pending, interrupted]); }
  finally { signal.removeEventListener('abort', stop); }
}

async function checkCachedFont(plan, store, signal) {
  plan.store = store;
  let cached;
  try { cached = await store?.match(plan.url.href, { ignoreVary: true }); }
  catch { return; }
  signal?.throwIfAborted();
  if (!cached) return;
  try { plan.bytes = await readAssetResponse(cached, plan.url, plan.asset, signal); }
  catch {
    signal?.throwIfAborted();
    plan.reload = true;
  }
}

async function readCachedFonts(plans, store, signal, cache) {
  await waitForFont(Promise.all(plans.map(plan => checkCachedFont(plan, store, signal))), signal);
  signal?.throwIfAborted();
  // Another call in this worker may have started the same asset during verification.
  for (const plan of plans) plan.pending = cache?.get(plan.url.href);
}

async function withFontProfileLock(name, signal, load) {
  const locks = globalThis.navigator?.locks;
  if (!locks?.request) return load(false);
  let acquired = false;
  try {
    return await locks.request(name, signal ? { signal } : {}, () => {
      acquired = true;
      return load(true);
    });
  } catch (error) {
    if (acquired) throw error;
    signal?.throwIfAborted();
    return load(false);
  }
}

function fontTransfer(downloads, signal, onProgress, name = 'fonts') {
  if (!downloads.length || !onProgress) return;
  const max = downloads.reduce((sum, { asset }) => sum + asset.size, 0);
  let value = 0;
  let reportedValue = 0;
  let reportedAt = performance.now();
  const pending = new Set(downloads);
  let attempt = 1;
  let active = true;
  function report(downloadComplete) {
    if (!active || signal?.aborted) return;
    reportedValue = value;
    reportedAt = performance.now();
    const assetNames = Array.from(pending, plan => plan.asset.source.split('/').at(-1));
    onProgress({ name: attempt === 1 ? name : name + '-' + attempt, value, max, downloadComplete,
      ...(!downloadComplete && { assetNames }) });
  }
  report(false);
  return {
    receive(plan, received) {
      value += received - (plan.received ?? 0);
      plan.received = received;
      if (value < max && value !== reportedValue && performance.now() - reportedAt >= 100) report(false);
    },
    retry(plan) {
      value -= plan.received ?? 0;
      plan.received = 0;
      attempt++;
      report(false);
    },
    verified(plan) {
      pending.delete(plan);
      report(!pending.size);
    },
    stop() { active = false; },
  };
}

async function downloadPinnedFont(plan, signal, transfer) {
  const { asset, url, store, reload } = plan;
  const receive = transfer && (received => transfer.receive(plan, received));
  // The service worker can stream an explicit no-store request without waiting for a cached copy.
  const read = mode => readAsset(url, asset, signal, store ? 'no-store' : mode, { receive });
  let bytes;
  try { bytes = await read(reload ? 'reload' : undefined); }
  catch (error) {
    if (reload || error.code !== 'public-font-integrity') throw error;
    signal?.throwIfAborted();
    transfer?.retry(plan);
    bytes = await read('reload');
  }
  transfer?.verified(plan);
  signal?.throwIfAborted();
  if (store) {
    try { await waitForFont(putPublicFont(store, url, asset, bytes), signal); }
    catch { signal?.throwIfAborted(); }
  }
  return bytes;
}

function pinnedAsset(plan, signal, cache, transfer) {
  if (plan.pending) return plan.pending;
  const { asset, url, bytes } = plan;
  const load = bytes ? Promise.resolve(bytes) : waitForFont(downloadPinnedFont(plan, signal, transfer), signal);
  const pending = load.then(data => asset.text ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data) : data)
    .catch(error => {
      transfer?.stop();
      if (cache?.get(url.href) === pending) cache.delete(url.href);
      throw error;
    });
  cache?.set(url.href, pending);
  return pending;
}

function additionPath(project, path) {
  const key = path.toLowerCase();
  const existing = Object.keys(project.files).find(candidate => candidate.toLowerCase() === key);
  if (existing || Object.keys(project.files).some(candidate => key.startsWith(candidate.toLowerCase() + '/') ||
      candidate.toLowerCase().startsWith(key + '/')) || (project.folders ?? []).some(candidate => {
    const folder = candidate.toLowerCase();
    return folder === key || folder.startsWith(key + '/');
  })) throw fail('public-font-conflict', 'A project entry conflicts with the shared font path ' + path + '. Preserve your file and rename it to use the shared font.');
  return path;
}

export function requireRecoveryPublicFont(project) {
  const { reference, assets } = requirePublicFontVersion(project.publicFont);
  for (const asset of assets) {
    additionPath(project, asset.path);
    additionPath(project, asset.source);
  }
  return reference;
}

export async function materializeRecoveryPublicFont(project, { workbenchOrigin, signal, request = fetch, onProgress } = {}) {
  signal?.throwIfAborted();
  const { assets } = publicFontVersion(requireRecoveryPublicFont(project));
  const origin = accountHttpsOrigin(workbenchOrigin);
  const plans = assets.map(asset => ({ asset, url: new URL(asset.source, origin) }));
  const transfer = fontTransfer(plans, signal, onProgress);
  try {
    const files = await Promise.all(plans.map(async plan => {
      const { url, asset } = plan;
      const receive = transfer && (received => transfer.receive(plan, received));
      const bytes = await readAsset(url, asset, signal, undefined, { request, recovery: true, receive });
      transfer?.verified(plan);
      return [asset.path, bytes];
    }));
    return { ...project, files: { ...project.files, ...Object.fromEntries(files) } };
  } finally { transfer?.stop(); }
}

async function licenseAddition(project, asset, alternateLicensePath) {
  const existing = Object.keys(project.files).find(path => path.toLowerCase() === asset.path.toLowerCase());
  if (!existing) return additionPath(project, asset.path);
  const file = project.files[existing];
  const bytes = typeof file === 'string' ? new TextEncoder().encode(file) : file;
  if (await matchesPublicFontAsset(bytes, asset)) return null;
  return additionPath(project, alternateLicensePath);
}

async function loadFontAdditions(source, reference, additions,
  { signal, cache, onProgress, transferName, store: openedStore } = {}) {
  const plans = additions.map(([path, asset]) => {
    const url = new URL(asset.source, source);
    return { path, asset, url, pending: cache?.get(url.href) };
  });
  const unchecked = plans.filter(plan => !plan.pending);
  let store = openedStore;
  if (unchecked.length) {
    if (store === undefined) store = await waitForFont(openFontCache(source).catch(() => null), signal);
    await readCachedFonts(unchecked, store, signal, cache);
  }
  signal?.throwIfAborted();
  const missing = unchecked.filter(plan => !plan.pending && !plan.bytes);
  if (transferName && store && missing.length) {
    onProgress?.({ name: transferName, max: missing.reduce((bytes, { asset }) => bytes + asset.size, 0) });
  }
  async function load(locked) {
    if (locked) await readCachedFonts(missing, store, signal, cache);
    const downloads = missing.filter(plan => !plan.pending && !plan.bytes);
    const controller = downloads.length > 1 ? new AbortController() : null;
    const active = controller && signal ? AbortSignal.any([signal, controller.signal]) : controller?.signal ?? signal;
    const transfer = fontTransfer(downloads, active, onProgress, transferName);
    try {
      active?.throwIfAborted();
      const pending = Promise.all(plans.map(async plan => [plan.path, await pinnedAsset(plan, active, cache, transfer)]));
      const files = await waitForFont(pending, active);
      active?.throwIfAborted();
      return Object.fromEntries(files);
    } catch (error) {
      controller?.abort(error);
      throw error;
    } finally { transfer?.stop(); }
  }
  // A queued editor can use the verified cache fill from another worker before starting its own transfer.
  return store && missing.length
    ? withFontProfileLock('strata-latex-font:' + new URL('latex/', source).href + ':' + reference, signal, load)
    : load(false);
}

export async function materializePublicFont(project, { root, signal, includeLicense = false, cache, onProgress } = {}) {
  signal?.throwIfAborted();
  if (project.publicFont === undefined) return project;
  const { reference, assets, alternateLicensePath } = requirePublicFontVersion(project.publicFont);
  const fonts = assets.filter(asset => !asset.text && !Object.hasOwn(project.files, asset.path));
  if (!fonts.length) return project;
  const additions = fonts.map(asset => [additionPath(project, asset.path), asset]);
  if (includeLicense) {
    const license = assets.find(asset => asset.text);
    const licensePath = await licenseAddition(project, license, alternateLicensePath);
    if (licensePath) additions.push([licensePath, license]);
  }
  const files = await loadFontAdditions(fontSource(root), reference, additions, { signal, cache, onProgress });
  return { ...project, files: { ...project.files, ...files } };
}

async function hasCachedAcademicFonts(source, store, cache) {
  const faces = academicFontAssets.filter(asset => !asset.text);
  const present = await Promise.all(faces.map(async ({ source: assetPath }) => {
    const key = new URL(assetPath, source).href;
    if (cache?.has(key)) return true;
    const response = await store?.match(key, { ignoreVary: true }).catch(() => null);
    void response?.body?.cancel().catch(() => {});
    return response?.ok;
  }));
  return present.every(Boolean);
}

const subsetAdditions = chineseTemplateFontAssets.filter(asset => !asset.text).map(asset => [asset.path, asset]);

export async function materializeChineseTemplateFontSubset(project, { root, signal, cache, onProgress } = {}) {
  signal?.throwIfAborted();
  if (project.publicFont !== chineseAcademicFontReference) return null;
  const source = fontSource(root);
  const store = await waitForFont(openFontCache(source).catch(() => null), signal);
  // Keep a previously prepared full-font project usable offline after an update.
  if (await waitForFont(hasCachedAcademicFonts(source, store, cache), signal)) return null;
  const additions = subsetAdditions.map(([path, asset]) => [additionPath(project, path), asset]);
  const files = await loadFontAdditions(source, chineseTemplateFontSubsetReference, additions,
    { signal, cache, onProgress, store: store ?? null, transferName: chineseTemplateFontSubsetReference });
  return { ...project, files: { ...project.files, ...files } };
}

export async function prefetchChineseTemplateFonts() {
  if (!globalThis.navigator?.locks?.request || globalThis.navigator.connection?.saveData) return;
  const source = fontSource();
  const store = await openFontCache(source).catch(() => null);
  if (!store || await hasCachedAcademicFonts(source, store)) return;
  await loadFontAdditions(source, chineseTemplateFontSubsetReference, subsetAdditions, { store });
}
