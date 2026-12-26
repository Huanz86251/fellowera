import { requestSiteRecovery } from './site-recovery.js';

const stylesheets = 'link[rel="stylesheet"]';
const assetDirectory = new URL(/* @vite-ignore */ './', import.meta.url);
let retryNumber = 0;

export class FeatureLoadError extends Error {
  constructor(cause) { super('The browser could not load the workspace tools.', { cause }); }
}

function waitForStartup(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function builtAsset(address, extension) {
  if (!address) return null;
  try {
    const url = new URL(address, assetDirectory);
    const file = url.pathname.slice(assetDirectory.pathname.length);
    if (url.origin !== assetDirectory.origin || !url.pathname.startsWith(assetDirectory.pathname) ||
      !/^[\w-]+(?:\.[\w-]+)*-[\w-]{8}\.(css|js)$/.test(file) || !file.endsWith('.' + extension)) return null;
    return { url: new URL(file, assetDirectory), file };
  } catch { return null; }
}

function retryAddress(url) {
  const retry = new URL(url);
  retry.searchParams.set('strata-retry', ++retryNumber);
  return retry.href;
}

async function repairStylesheet(link, url) {
  const replacement = link.cloneNode();
  replacement.nonce = link.nonce;
  replacement.href = retryAddress(url);
  const loaded = new Promise((resolve, reject) => {
    replacement.addEventListener('load', resolve, { once: true });
    replacement.addEventListener('error', () => reject(new Error('The workspace stylesheet did not load.')), { once: true });
  });
  link.after(replacement);
  try {
    await loaded;
    link.remove();
  } catch (error) {
    replacement.remove();
    throw error;
  }
}

// Retry the built assets owned by this import. Browsers cache failed module fetches by URL,
// and Vite remembers preload links even when their requests fail.
export function createFeatureLoader(entryName, exports, importModule) {
  const failedStyles = new Map();
  const hasExports = (value) => exports.every((name) => typeof value?.[name] === 'function');
  let module;
  let pending;
  let failedEntry;

  async function load() {
    const repairs = await Promise.allSettled([...failedStyles].map(async ([link, url]) => {
      if (link.isConnected) await repairStylesheet(link, url);
      failedStyles.delete(link);
    }));
    const unsuccessful = repairs.find(({ status }) => status === 'rejected');
    if (unsuccessful) {
      requestSiteRecovery();
      throw unsuccessful.reason;
    }
    const present = new Set(document.head.querySelectorAll(stylesheets));
    const imported = failedEntry ? import(/* @vite-ignore */ retryAddress(failedEntry)) : importModule();
    const awaitingStyles = new Map();
    const styleLoaded = (event) => awaitingStyles.delete(event.currentTarget);
    const added = [...document.head.querySelectorAll(stylesheets)].filter((link) => !present.has(link));
    for (const link of added) {
      const asset = builtAsset(link.href, 'css');
      if (!asset) continue;
      awaitingStyles.set(link, asset.url);
      link.addEventListener('load', styleLoaded, { capture: true, once: true });
    }
    try {
      const result = await imported;
      // Rollup can expose a dynamic entry as a namespace export of a shared chunk.
      const feature = hasExports(result) ? result : Object.values(result).find(hasExports);
      if (!feature) {
        requestSiteRecovery();
        throw new Error('The workspace module did not expose the expected tools.');
      }
      return feature;
    } catch (error) {
      for (const [link, url] of awaitingStyles) failedStyles.set(link, url);
      const address = error instanceof TypeError && /(?:Failed to fetch dynamically imported module|error loading dynamically imported module):\s*(\S+)$/i.exec(error.message)?.[1];
      const entry = builtAsset(address, 'js');
      if (entry?.file.startsWith(entryName + '-')) failedEntry = entry.url;
      const stylesheet = builtAsset(/Unable to preload CSS for\s+(\S+)$/iu.exec(error?.message)?.[1], 'css');
      if (entry || stylesheet) requestSiteRecovery();
      throw error;
    } finally { for (const link of added) link.removeEventListener('load', styleLoaded, true); }
  }

  return async (signal) => {
    signal.throwIfAborted();
    if (module) return module;
    if (!pending) {
      // A caller can stop waiting without restarting an import or its CSS.
      pending = load()
        .then((result) => { module = result; return result; })
        .catch((error) => { throw new FeatureLoadError(error); })
        .finally(() => { pending = null; });
    }
    return waitForStartup(pending, signal);
  };
}
