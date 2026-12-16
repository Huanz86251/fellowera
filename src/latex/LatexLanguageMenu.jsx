import { createContext, useContext, useRef } from 'react';
import { Check, ChevronDown, Languages } from 'lucide-react';
import { cachedWebCopy } from '../app/web-locale-loader.js';
import { webLocale, webLocales } from '../app/web-locales.js';
import { useActionTooltip } from '../shared/ActionTooltip.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { StartupNotice } from '../shared/ui.jsx';

export const LatexLanguageFailure = createContext(null);

export function LatexLanguageNotice({ floating, restoreFocus }) {
  const { locale, t } = useLanguage();
  const failure = useContext(LatexLanguageFailure);
  if (!failure) return null;
  const current = webLocale(locale);
  const site = (cachedWebCopy(current) ?? cachedWebCopy(webLocale(current.base))).site;
  return <StartupNotice floating={floating} label={site.language} message={site.loadError}
    retry={{ label: site.retry, run: () => { restoreFocus(); failure.retry(); } }}
    dismiss={{ label: t('关闭', 'Close'), run: () => { restoreFocus(); failure.dismiss(); } }} />;
}

export function LatexLanguageMenu({ onLanguage, inHelp = false }) {
  const { locale } = useLanguage();
  const actionTooltip = useActionTooltip();
  const current = webLocale(locale);
  const menu = useRef(null);
  const trigger = useRef(null);
  const site = (cachedWebCopy(current) ?? cachedWebCopy(webLocale(current.base))).site;

  function close() {
    menu.current.open = false;
    trigger.current.focus({ preventScroll: true });
  }

  return <>
    <details className={'latex-menu latex-language-menu' + (inHelp ? ' latex-help-language' : '')} ref={menu} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }} onKeyDown={(event) => {
      if (event.key !== 'Escape' || !menu.current.open) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
      <summary ref={trigger} className={inHelp ? undefined : 'button'} data-latex-help-item={inHelp ? 'language' : undefined}
        aria-label={site.language} title={site.language} {...actionTooltip(site.language)}>
        <Languages size={17} aria-hidden="true" />{inHelp && <span>{site.language}</span>}<ChevronDown size={13} aria-hidden="true" />
      </summary>
      <nav className="latex-menu-pop" aria-label={site.language}>
        {webLocales.map((option) => <button key={option.id} type="button" aria-current={option.id === current.id ? 'true' : undefined}
          onClick={() => { close(); onLanguage?.(option.id); }}>
          <bdi lang={option.tag} dir={option.dir}>{option.name}</bdi>
          {option.id === current.id && <Check size={15} aria-hidden="true" />}
        </button>)}
      </nav>
    </details>
    {!inHelp && <LatexLanguageNotice restoreFocus={close} />}
  </>;
}
