(function startLatexEntry({ locales, codes, siteBrand, recoveryFrom, webPreferenceKey, themeKey, wordmark }) {
  try {
    const choice = localStorage.getItem(themeKey);
    if (choice === 'light' || choice === 'dark') document.documentElement.dataset.latexTheme = choice;
  } catch { /* The entry stylesheet follows the system color scheme. */ }
  const script = document.currentScript;
  const root = script.parentElement;
  const authored = root.dataset.language || 'en';
  let requested = new URLSearchParams(location.search).get('lang');
  if (requested === null && /\/latex\/(?:index\.html)?$/.test(location.pathname)) {
    try {
      const preferred = localStorage.getItem(webPreferenceKey);
      if (preferred && Object.prototype.hasOwnProperty.call(codes, preferred)) requested = preferred;
    } catch { /* Use the authored language when storage is unavailable. */ }
  }
  let code = (requested ?? authored).trim().toLowerCase();
  const known = value => Object.prototype.hasOwnProperty.call(codes, value);
  while (!known(code) && code.includes('-')) code = code.slice(0, code.lastIndexOf('-'));
  const id = known(code) ? codes[code] : 'en';
  const { tag, dir, publicHeading, workbenchHeading, loading, failed, retry, recovery } = locales[id];
  const heading = root.hasAttribute('data-latex-public') ? publicHeading : workbenchHeading;
  const changedLanguage = id !== authored;
  let waiting;

  function showWaiting() {
    if (waiting) return waiting;
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.textContent = loading;
    status.setAttribute('data-nosnippet', '');
    const namespace = 'http://www.w3.org/2000/svg';
    const mark = document.createElementNS(namespace, 'svg');
    mark.classList.add('latex-entry-wordmark');
    mark.setAttribute('viewBox', wordmark.viewBox);
    mark.setAttribute('aria-hidden', 'true');
    mark.setAttribute('focusable', 'false');
    for (const [index, data] of wordmark.paths.entries()) {
      const path = document.createElementNS(namespace, 'path');
      path.setAttribute('d', data);
      path.setAttribute('pathLength', '1');
      path.style.animationDelay = index * 60 + 'ms';
      mark.append(path);
    }
    if (!changedLanguage) {
      waiting = document.createElement('div');
      waiting.className = 'latex-entry-retry';
      waiting.append(mark, status);
      const fallback = root.querySelector('.latex-entry');
      if (fallback) fallback.prepend(waiting);
      else script.before(waiting);
      return waiting;
    }
    const title = document.createElement('h1');
    title.id = 'latex-entry-startup-title';
    title.textContent = heading;
    waiting = document.createElement('main');
    waiting.className = 'latex-entry latex-entry-startup';
    waiting.setAttribute('aria-labelledby', title.id);
    waiting.append(title, mark, status);
    script.before(waiting);
    return waiting;
  }

  if (changedLanguage) {
    document.documentElement.lang = tag;
    document.documentElement.dir = dir;
    document.title = heading + ' | ' + siteBrand;
  }

  // Some engines cannot even parse the editor modules. Explain the upgrade
  // before that happens, without offering to clear drafts or retry the download.
  try {
    new RegExp('(?<!a)b', 'u');
  } catch {
    script.dataset.active = '';
    const notice = showWaiting();
    notice.querySelector('.latex-entry-wordmark').remove();
    notice.querySelector('[role=status]').textContent = locales[id].unsupported;
    return;
  }

  if (changedLanguage) showWaiting();
  else {
    setTimeout(() => { if (script.isConnected) showWaiting(); }, 400);
  }

  // A slow module download is not a failed startup. The static recovery links
  // remain available when JavaScript is disabled or bootstrap itself is blocked.
  script.dataset.active = '';
  function offerRetry() {
    const notice = showWaiting();
    if (notice.querySelector('button')) return notice;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = retry;
    button.addEventListener('click', () => location.reload());
    notice.append(button);
    return notice;
  }

  const slow = setTimeout(() => {
    if (script.isConnected) offerRetry();
  }, 20_000);

  function entryError(event) {
    const target = event.target;
    if (!script.isConnected || !(target instanceof HTMLScriptElement) || target.type !== 'module' || !target.src) return;
    const url = new URL(target.src);
    if (url.origin !== location.origin || !/\/(?:src\/latex\/main\.jsx|assets\/latex-[\w-]+\.js)$/u.test(url.pathname)) return;
    document.removeEventListener('error', entryError, true);
    clearTimeout(slow);
    const notice = offerRetry();
    notice.querySelector('[role=status]').textContent = failed;
    const link = document.createElement('a');
    const address = new URL('../site-recovery.html', document.baseURI);
    address.search = new URLSearchParams({ lang: id, from: recoveryFrom });
    link.href = address.href;
    link.textContent = recovery;
    notice.append(link);
  }

  // A module's load error does not bubble. Stop observing once deferred scripts finish.
  document.addEventListener('error', entryError, true);
  document.addEventListener('DOMContentLoaded', () => document.removeEventListener('error', entryError, true), { once: true });
})
