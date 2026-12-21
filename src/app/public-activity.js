import { officeRoute } from './office-pages.js';
import { latexWorkbenchHref, publicLatexPath, toolHref } from './web-locales.js';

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

function sourceGroup(referrer) {
  if (!referrer) return 'direct';
  try {
    const url = new URL(referrer);
    if (url.origin === origin) return 'internal';
    if (/^(?:www\.)?google\.(?:com|[a-z]{2}|(?:com|co)\.[a-z]{2})$/u.test(url.hostname)) return 'google';
    if (/^(?:www\.)?bing\.com$/u.test(url.hostname)) return 'bing';
  } catch { /* Only a fixed category can be sent. */ }
  return 'other';
}

export function watchPublicStarts(root, editorLocale) {
  try { watchPublicPage(root, editorLocale); }
  catch { /* Restricted cookies or performance entries must never block startup. */ }
}

function watchPublicPage(root, editorLocale) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const { navigator, location } = win;
  const optedOut = () => navigator.doNotTrack === '1' || win.doNotTrack === '1' || navigator.globalPrivacyControl;
  if (location.origin !== origin || location.search || location.hash || navigator.webdriver || optedOut()) return;
  const navigation = win.performance?.getEntriesByType?.('navigation')?.[0];
  if (!navigation || (navigation.responseStatus && navigation.responseStatus !== 200)) return;
  const timing = navigation.serverTiming ?? [];
  if (timing.some(({ name }) => name === 'fellowera-offline-document')) return;
  const path = location.pathname;
  const tool = editorLocale ? 'latex-editor' : root.dataset?.tool;
  const language = editorLocale || root.dataset?.language;
  const marker = timing.find(({ name }) => name === 'fellowera-public')?.description;
  // Public tool pages are static assets. Only a matching, unparameterized
  // canonical path qualifies. Home pages still use their Worker-issued marker.
  const route = tool === 'office-to-pdf' ? officeRoute(root.dataset.officeEdition, language) : tool;
  const canonical = editorLocale ? '/' + publicLatexPath(language) : route && toolHref(route, language).slice(1);
  const page = marker ?? (canonical === path ? tool + ':' + language : null);
  if (!/^[a-z0-9-]+:[a-z-]+$/u.test(page ?? '')) return;
  const locale = page.split(':')[1];
  const signal = (event, extra = {}) => {
    void win.fetch('/_activity/start', {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
      mode: 'same-origin', redirect: 'error', keepalive: true,
      headers: { 'X-FellowEra-Page': page, 'X-FellowEra-Start': event, ...extra },
    }).catch(() => {});
  };
  if (!marker) {
    if (!navigator.onLine || doc.visibilityState !== 'visible' || doc.cookie) return;
    signal('view', { 'X-FellowEra-Source': sourceGroup(doc.referrer) });
  }
  if (editorLocale) return;
  const start = event => {
    if (!event.isTrusted || event.defaultPrevented || doc.visibilityState !== 'visible' || !navigator.onLine || optedOut() ||
        location.pathname !== path || location.search || location.hash || doc.querySelector('dialog[open]') ||
        !root.querySelector('.public-discovery .workspace-account-trigger[data-guest="true"]')) return;
    const action = publicAction(event, locale);
    if (!action) return;
    // At most one start per measured page. No storage, retries, file metadata, referrer or cookies.
    root.removeEventListener('change', start, true);
    root.removeEventListener('click', start);
    signal(action);
  };
  // Capture before the picker clears its selection. Clicks wait for the app's cancellation check.
  root.addEventListener('change', start, true);
  root.addEventListener('click', start);
}
