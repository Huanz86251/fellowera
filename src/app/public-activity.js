import { latexWorkbenchHref, publicLatexPath } from './web-locales.js';

const origin = 'https://fellowera.com';

// Only the discovery page's picker and public LaTeX launch links qualify.
function publicAction(event, locale) {
  if (event.type === 'change') {
    if (event.target.matches('.public-discovery > input[type=file]') && event.target.files?.length) return 'file_select';
    return;
  }
  const link = event.target.closest('.public-discovery a[href]');
  if (!link || link.hasAttribute('download')) return;
  if (link.href === origin + '/' + publicLatexPath(locale) ||
      [undefined, 'templates', 'projects'].some(view => link.href === latexWorkbenchHref(locale, view, origin + '/latex/'))) {
    return 'workbench_open';
  }
}

export function watchPublicStarts(root) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const { navigator, location } = win;
  const optedOut = () => navigator.doNotTrack === '1' || win.doNotTrack === '1' || navigator.globalPrivacyControl;
  if (location.origin !== origin || location.search || location.hash || navigator.webdriver || optedOut()) return;
  const navigation = win.performance?.getEntriesByType?.('navigation')?.[0];
  if (!navigation || (navigation.responseStatus && navigation.responseStatus !== 200)) return;
  const timing = navigation.serverTiming;
  const page = timing?.find(({ name }) => name === 'fellowera-public')?.description;
  if (!/^[a-z0-9-]+:[a-z-]+$/u.test(page ?? '') || timing.some(({ name }) => name === 'fellowera-offline-document')) return;
  const path = location.pathname;
  const locale = page.split(':')[1];
  const start = event => {
    if (!event.isTrusted || event.defaultPrevented || doc.visibilityState !== 'visible' || !navigator.onLine || optedOut() ||
        location.pathname !== path || location.search || location.hash || doc.querySelector('dialog[open]') ||
        !root.querySelector('.public-discovery .workspace-account-trigger[data-guest="true"]')) return;
    const action = publicAction(event, locale);
    if (!action) return;
    // At most one start per measured page. No storage, retries, file metadata, referrer or cookies.
    root.removeEventListener('change', start, true);
    root.removeEventListener('click', start);
    void win.fetch('/_activity/start', {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
      mode: 'same-origin', redirect: 'error', keepalive: true,
      headers: { 'X-FellowEra-Page': page, 'X-FellowEra-Start': action },
    }).catch(() => {});
  };
  // Capture before the picker clears its selection. Clicks wait for the app's cancellation check.
  root.addEventListener('change', start, true);
  root.addEventListener('click', start);
}
