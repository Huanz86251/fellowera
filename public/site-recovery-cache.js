const offlineCache = /^strata-latex-offline-v\d+:/u;
const compilerCache = /^siglum-wasm-tl\d{4}-v\d+$/u;

export async function clearSiteRuntimeCaches() {
  const site = new URL('./', location.href);
  const scopes = new Set(['latex/', 'latex-pilot/'].map((path) => new URL(path, site).href));
  const service = navigator.serviceWorker;
  const registrations = await service?.getRegistrations() ?? [];
  let workersRemoved = 0;
  for (const registration of registrations) {
    if (!scopes.has(registration.scope)) continue;
    const script = new URL('sw.js', registration.scope);
    const forSite = [registration.installing, registration.waiting, registration.active].some((worker) => {
      if (!worker) return false;
      const address = new URL(worker.scriptURL);
      return address.origin === script.origin && address.pathname === script.pathname;
    });
    if (forSite && await registration.unregister()) workersRemoved++;
  }

  const storage = globalThis.caches;
  let cachesCleared = 0;
  for (const name of await storage?.keys() ?? []) {
    const prefix = offlineCache.exec(name)?.[0];
    if (compilerCache.test(name) || prefix && scopes.has(name.slice(prefix.length))) {
      if (await storage.delete(name)) cachesCleared++;
    }
  }

  const reply = await fetch(new URL('site-recovery-clear.txt', site), {
    cache: 'no-store', signal: AbortSignal.timeout(5_000),
  });
  if (!reply.ok) throw new Error('The HTTP cache cleanup request did not succeed.');
  return { cachesCleared, workersRemoved,
    httpCacheRequested: reply.headers.get('Clear-Site-Data') === '"cache"' };
}
