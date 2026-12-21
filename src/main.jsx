import { maintainTemporaryCopies } from './shared/temporary-copies.js';
import './shared/browser-compat.js';
import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { watchPublicStarts } from './app/public-activity.js';
import { App } from './app/App.jsx';
import { cachedWebCopy, loadEntryCopy } from './app/web-locale-loader.js';
import { isPublicPageAnchor } from './app/tool-pages.js';
import { defaultWebLocale, preferredWebLocale, toolHref, webLocale } from './app/web-locales.js';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import './app/styles.css';
import './app/reader.css';
import './app/tool-discovery.css';
import './app/reading-guide.css';
import './app/home-discovery.css';
import './app/workspace-account-trigger.css';

maintainTemporaryCopies(window);
const root = document.getElementById('root');
watchPublicStarts(root);
const url = new URL(window.location.href);
const requested = url.searchParams.get('lang');
const locale = webLocale(requested, root.dataset.language);
const browserLocale = requested === null && locale.id === defaultWebLocale && !root.dataset.tool &&
  !url.searchParams.has('tool') && url.pathname.endsWith('/')
  ? preferredWebLocale(navigator.languages?.length ? navigator.languages : [navigator.language]) : null;
const languageSuggestion = browserLocale?.id !== locale.id ? browserLocale : null;
const render = (copy) => {
  if (requested !== null && locale.id !== root.dataset.language) {
    const current = new URL(window.location.href);
    current.pathname = new URL(toolHref(root.dataset.tool, locale.id), current).pathname;
    current.searchParams.delete('lang');
    window.history.replaceState(window.history.state, '', current);
  }
  const mount = () => createRoot(root).render(<App toolId={root.dataset.tool} initialLocale={locale} initialCopy={copy}
    languageSuggestion={languageSuggestion} />);
  const active = document.activeElement;
  const menuSelector = 'details.discovery-tool-menu, details.language-picker, details.home-more-pdf';
  const expandedPdfTools = root.querySelector('details.home-more-pdf[open]');
  const menu = active?.closest(menuSelector);
  const original = root.querySelector('.discovery-scroll');
  const focusedLink = original?.contains(active) && active.closest('a[href]');
  // A tool can occur in the header, shortcuts, file group and converters. Keep the exact occurrence.
  const linkSelector = '.discovery-scroll a[href]:not(.home-language-suggestion a)';
  const linkIndex = focusedLink && [...root.querySelectorAll(linkSelector)].indexOf(focusedLink);
  const linkRect = focusedLink && focusedLink.getBoundingClientRect();
  const originalRect = focusedLink && original.getBoundingClientRect();
  const visibleLink = focusedLink && linkRect.top < originalRect.bottom && linkRect.bottom > originalRect.top;
  const scrollTop = original?.scrollTop;
  if (!expandedPdfTools && !focusedLink && !scrollTop && (!menu || !root.contains(menu))) return mount();
  // Keep a reader's position when the static instructions give way to live controls.
  const itemSelector = 'summary, a[href], button';
  const menuIndex = menu && [...root.querySelectorAll(menuSelector)].indexOf(menu);
  const itemIndex = menu && [...menu.querySelectorAll(itemSelector)].indexOf(active);
  const wasOpen = menu?.open;
  flushSync(mount);
  // The reader may have expanded the PDF directory while the language loaded.
  if (expandedPdfTools) root.querySelector('details.home-more-pdf')?.setAttribute('open', '');
  const scroll = root.querySelector('.discovery-scroll');
  if (scroll && scrollTop) scroll.scrollTop = scrollTop;
  if (document.activeElement !== document.body) return;
  if (focusedLink) {
    const link = root.querySelectorAll(linkSelector)[linkIndex];
    if (link?.href === focusedLink.href) {
      link.focus({ preventScroll: true });
      // The live status bar can shorten the viewport. Leave deliberate scrolling away from the link alone.
      if (visibleLink) link.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  if (!menu) return;
  // The static and live menus share the same groups and link order.
  const liveMenu = root.querySelectorAll(menuSelector)[menuIndex];
  if (liveMenu) {
    liveMenu.open = wasOpen;
    liveMenu.querySelectorAll(itemSelector)[itemIndex]?.focus();
  }
};
const cached = cachedWebCopy(locale);
if (cached) render(cached);
else {
  // A visitor can switch languages from the static menu before the locale finishes loading.
  const preserveSection = () => {
    const hash = window.location.hash;
    const section = isPublicPageAnchor(root.dataset.tool, hash.slice(1)) ? hash : '';
    for (const link of root.querySelectorAll('.static-tool-shell .language-menu a[href]')) link.hash = section;
  };
  // Only announce a wait if we actually need the locale chunk. Static pages
  // remain readable when JavaScript is disabled or a request never starts.
  for (const status of root.querySelectorAll('.tool-starting [role="status"]')) {
    status.textContent = status.dataset.message;
    status.parentElement.removeAttribute('aria-busy');
  }
  preserveSection();
  window.addEventListener('hashchange', preserveSection);
  loadEntryCopy(locale).then(render).catch(() => {
    const notice = root.querySelector('[data-translation-error]');
    if (!notice) return;
    for (const item of notice.querySelectorAll('[data-message]')) item.textContent = item.dataset.message;
    notice.hidden = false;
    notice.querySelector('button').addEventListener('click', () => window.location.reload());
  }).finally(() => window.removeEventListener('hashchange', preserveSection));
}
