import { watchPublicStarts } from '../app/public-activity.js';
import { maintainTemporaryCopies } from '../shared/temporary-copies.js';
import '../shared/browser-compat.js';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { cachedWebCopy, loadWebCopy } from '../app/web-locale-loader.js';
import { AccountBackupLoader } from '../app/WorkspaceAccount.jsx';
import { publicAccountEnabled } from '../app/workspaceAccount.js';
import { publicLatexLocale, rememberedWebLanguage, rememberWebLanguageChoice, webLocale } from '../app/web-locales.js';
import { ActionTooltipProvider } from '../shared/ActionTooltip.jsx';
import { AssetActivity } from '../shared/AssetActivity.jsx';
import { LanguageProvider } from '../shared/locale.jsx';
import { SiteRecoveryNotice } from '../shared/SiteRecoveryNotice.jsx';
import { siteBrand } from '../shared/site-name.js';
import { LatexApp } from './LatexApp.jsx';
import { SourceEditorDarkMode } from './SourceEditor.jsx';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '../app/styles.css';
import '../app/reading-guide.css';
import '../app/workspace-account.css';
import '../shared/action-tooltip.css';
import '../pdf/pdf.css';
import '../pdf/page-view.css';
import workbenchCss from './latex.css?inline';
import { resumeProjectInvitationLocale } from './accountInvitations.js';
import { LatexLanguageFailure } from './LatexLanguageMenu.jsx';
import { accountProjectsEnabled } from './library.js';
import { enableOffline } from './offline.js';
import { latexWorkbenchHeading, publicLatexCopy } from './public-entry.js';
import { applyLatexTheme, latexThemeKey, latexThemeOptions, readLatexTheme, saveLatexTheme } from './themePreference.js';

const loadBackup = accountProjectsEnabled ? () => import('./accountBackup.js') : null;
maintainTemporaryCopies(window);
const root = document.getElementById('root');
// Reuse the article for this route after React replaces the entry page.
// Do not show it under a different language override.
const editorGuide = root.querySelector('.latex-entry article#latex-quick-guide.reading-guide')?.cloneNode(true);
// A language override may already have changed the tab title during startup.
const entryTitle = document.documentElement.lang === 'en' ? document.title
  : document.querySelector('meta[property="og:title"]')?.content || document.title;
const entry = new URL(location.href);
const routeLanguage = publicLatexLocale(entry.pathname);
const publicEntry = (!accountProjectsEnabled || publicAccountEnabled) && (root.hasAttribute('data-latex-public') || Boolean(routeLanguage));
if (publicEntry) watchPublicStarts(root, routeLanguage || 'en');
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');

function subscribeSystemTheme(update) {
  systemTheme.addEventListener('change', update);
  return () => systemTheme.removeEventListener('change', update);
}

function useLatexTheme() {
  const [choice, setChoice] = useState(readLatexTheme);
  const systemDark = useSyncExternalStore(subscribeSystemTheme, () => systemTheme.matches);
  useLayoutEffect(() => applyLatexTheme(choice), [choice]);
  useEffect(() => {
    function syncPreference(event) {
      if (event.key === latexThemeKey || event.key === null) {
        setChoice(readLatexTheme());
      }
    }
    window.addEventListener('storage', syncPreference);
    return () => window.removeEventListener('storage', syncPreference);
  }, []);
  return {
    choice,
    dark: choice === 'system' ? systemDark : choice === 'dark',
    change(next) {
      if (!latexThemeOptions.includes(next)) return;
      saveLatexTheme(next);
      setChoice(next);
    },
  };
}

function App({ initialLocale, initialCopy, initialFailure }) {
  const [{ locale, copy }, setLocale] = useState({ locale: initialLocale, copy: initialCopy });
  const [failedLanguage, setFailedLanguage] = useState(initialFailure);
  const theme = useLatexTheme();
  const latestSwitch = useRef(0);
  const entryCopy = publicEntry ? publicLatexCopy(locale.id, { accountEnabled: publicAccountEnabled }) : undefined;
  const guide = locale.id === editorGuide?.dataset.language ? editorGuide : null;
  useLayoutEffect(() => {
    document.documentElement.lang = locale.tag;
    document.documentElement.dir = locale.dir;
    document.title = guide ? entryTitle : (entryCopy?.heading ?? latexWorkbenchHeading(locale.id, copy.messages)) + ' | ' + siteBrand;
  }, [copy, entryCopy?.heading, guide, locale]);

  async function switchLanguage(nextLocale) {
    const attempt = ++latestSwitch.current;
    const next = webLocale(nextLocale);
    setFailedLanguage(null);
    try {
      const nextCopy = await loadWebCopy(next);
      if (attempt !== latestSwitch.current) return;
      const url = new URL(location.href);
      url.searchParams.set('lang', next.id);
      history.replaceState(history.state, '', url);
      rememberWebLanguageChoice(next.id);
      setLocale({ locale: next, copy: nextCopy });
    } catch {
      if (attempt === latestSwitch.current) setFailedLanguage(next);
    }
  }

  const failure = failedLanguage && {
    retry: () => switchLanguage(failedLanguage.id),
    dismiss: () => setFailedLanguage(null),
  };
  return <LanguageProvider language={locale.base} locale={locale.tag} direction={locale.dir} messages={copy.messages}>
    <ActionTooltipProvider>
      <LatexLanguageFailure.Provider value={failure}>
        <SourceEditorDarkMode.Provider value={theme.dark}>
          <AccountBackupLoader.Provider value={loadBackup}>
            <LatexApp onLanguage={switchLanguage} entryCopy={entryCopy} editorGuide={guide} theme={theme} />
          </AccountBackupLoader.Provider>
        </SourceEditorDarkMode.Provider>
      </LatexLanguageFailure.Provider>
    </ActionTooltipProvider>
    <AssetActivity />
    <SiteRecoveryNotice />
  </LanguageProvider>;
}

const workbenchStyle = document.getElementById('latex-workbench-style') || document.createElement('style');
applyLatexTheme(readLatexTheme());
workbenchStyle.id = 'latex-workbench-style';
workbenchStyle.textContent = workbenchCss;
document.head.append(workbenchStyle);

const requested = entry.searchParams.get('lang');
const resumedLocale = accountProjectsEnabled ? resumeProjectInvitationLocale(entry) : null;
if (resumedLocale) {
  entry.searchParams.set('lang', resumedLocale.id);
  try { history.replaceState(history.state, '', entry); }
  catch { /* The invitation can still open in its retained language. */ }
}
const preference = /\/latex\/(?:index\.html)?$/u.test(entry.pathname) ? rememberedWebLanguage() : undefined;
const initialLocale = resumedLocale ?? webLocale(requested ?? routeLanguage ?? preference ?? root.dataset.language);
const render = (locale, copy, failure = null) => createRoot(root).render(
  <App initialLocale={locale} initialCopy={copy} initialFailure={failure} />);
const cached = cachedWebCopy(initialLocale);
if (cached) render(initialLocale, cached);
else void loadWebCopy(initialLocale).then((copy) => render(initialLocale, copy), () => {
  // A missing offline translation must not prevent the local draft from opening.
  const fallback = webLocale('en');
  render(fallback, cachedWebCopy(fallback), initialLocale);
});
void enableOffline();
