import React, { useState } from 'react';
import { ArrowDown, FileCode2, FileText, X } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { IconButton } from '../shared/ui.jsx';
import { privacyPolicyLabel, privacyPolicyPath, publicInfoLabels } from './privacy-policy.js';
import { useLocationHash } from './LanguagePicker.jsx';
import { isDirectoryAnchor, toolGroupHeadingId } from './tool-pages.js';
import { hasWebLanguageChoice, publicLatexPath, rememberWebLanguageChoice, toolHref } from './web-locales.js';

function HomeLanguageSuggestion({ locale }) {
  const [visible, setVisible] = useState(() => !hasWebLanguageChoice());
  const locationHash = useLocationHash();
  if (!visible) return null;
  const hash = isDirectoryAnchor(locationHash.slice(1)) ? locationHash : '';
  return <div className="home-language-suggestion" role="region" aria-label="Language suggestion">
    <a href={toolHref(null, locale.id) + window.location.search + hash} lang={locale.tag} hrefLang={locale.searchTag}
      onClick={() => rememberWebLanguageChoice(locale.id)}><bdi dir={locale.dir}>{locale.name}</bdi></a>
    <IconButton icon={X} label="Dismiss language suggestion" onClick={(event) => {
      rememberWebLanguageChoice();
      setVisible(false);
      if (event.currentTarget === document.activeElement) {
        document.querySelector('.language-trigger')?.focus({ preventScroll: true });
      }
    }} />
  </div>;
}

const conversionShortcuts = [['pdf-to-word', 'PDF → Word'], ['csv-to-excel', 'CSV → Excel']];

export function HomeHero({ copy, actions, search, languageSuggestion }) {
  const { t, locale } = useLanguage();
  return <section className="home-hero">
    <div className="home-hero-copy">
      <h1>{copy.directory.heading}</h1>
      <p>{copy.directory.description}</p>
      <div className="home-search-row">
        {search}
        {languageSuggestion && <HomeLanguageSuggestion locale={languageSuggestion} />}
      </div>
      {actions && <div className="home-hero-actions">{actions}</div>}
      <div className="home-conversion-shortcuts">
        <a className="home-convert-link" href={'#' + toolGroupHeadingId('converters')}>
          <span>{t('转换文件', 'Convert files')}</span><ArrowDown size={17} aria-hidden="true" />
        </a>
        <span>{conversionShortcuts.map(([id, formats]) => <a key={id} href={toolHref(id, locale)}
          aria-label={copy.tools[id][0]} title={copy.tools[id][0]}><bdi dir="ltr">{formats}</bdi></a>)}</span>
      </div>
      <div className="home-hero-links">
        <a className="home-privacy-link" href={'./' + privacyPolicyPath} hrefLang="en">{privacyPolicyLabel(locale)}</a>
        {publicInfoLabels(locale).map(({ path, label }) =>
          <a className="home-privacy-link" key={path} href={'./' + path} hrefLang="en">{label}</a>)}
      </div>
    </div>
    <div className="home-previews">
      <div className="home-preview home-preview-data">
        <span className="home-preview-title"><FileCode2 size={20} /><bdi>inventory.jsonl</bdi></span>
        <img src="./home/inventory-sample.webp" alt={copy.tools['jsonl-viewer'][0]} width={1280} height={486} loading="lazy" />
      </div>
      <div className="home-preview home-preview-pdf">
        <span className="home-preview-title"><FileText size={20} /><bdi>reading-field-notes.pdf</bdi></span>
        <img src="./home/pdf-sample.webp" alt={copy.tools['pdf-viewer'][0]} width={860} height={492} loading="lazy" />
      </div>
    </div>
    {locale === 'en' && <section className="home-local-work">
      <h2>What stays on your device?</h2>
      <p>Your browser can search a PDF or convert a spreadsheet without sending a copy to a server.
        The <a href={'./' + publicLatexPath(locale)}>LaTeX editor</a> can compile a paper the same way.{' '}
        <a href="./learn/latex/">Learn LaTeX with seven practice projects</a>.</p>
      <p>Your browser may keep local drafts on this device. If you choose an online project,
        FellowEra stores the project files so you can share them.</p>
      <p><a href="./support/#local-processing">Check what leaves your browser</a> ·{' '}
        <a href="https://github.com/Huanz86251/fellowera">Explore the source on GitHub</a></p>
    </section>}
  </section>;
}
