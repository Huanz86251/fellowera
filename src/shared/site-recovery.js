const notice = 'strata:site-recovery';
let requested = false;

export function siteRecoveryWorkbenchSource(accountPreview) {
  return accountPreview ? 'pilot' : 'latex';
}

export function siteRecoveryHref(locale, address = document.baseURI) {
  const current = new URL(address);
  const workbench = /\/(latex(?:-pilot)?)(?:\/(?:index\.html|sample\.offline\.html|editor-[a-z]{2,3}(?:-[a-z]{2,4})?\.html)?)?$/u.exec(current.pathname);
  if (workbench) current.pathname = current.pathname.slice(0, workbench.index + 1);
  const url = new URL('site-recovery.html', current);
  if (typeof locale === 'string' && /^[a-z0-9-]+$/iu.test(locale)) url.searchParams.set('lang', locale);
  if (workbench) {
    const from = siteRecoveryWorkbenchSource(workbench[1] === 'latex-pilot');
    url.searchParams.set('from', from);
  }
  return url.href;
}

export function requestSiteRecovery() {
  if (requested || navigator.onLine === false) return;
  requested = true;
  window.dispatchEvent(new Event(notice));
}

export function watchSiteRecovery(show) {
  window.addEventListener(notice, show);
  if (requested) show();
  return () => window.removeEventListener(notice, show);
}
