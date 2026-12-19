import ratingLabels from './ratings-copy.json' with { type: 'json' };
import { validRating } from '../../tools/rating-policy.mjs';
import React, { useState } from 'react';
import { Archive, ArrowDown, Braces, FileCode2, FileSpreadsheet, FileText, Presentation, Sheet, X } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { IconButton } from '../shared/ui.jsx';
import { privacyPolicyLabel, privacyPolicyPath, publicInfoLabels } from './privacy-policy.js';
import { useLocationHash } from './LanguagePicker.jsx';
import { isDirectoryAnchor, toolGroupHeadingId } from './tool-pages.js';
import { officeHref, officePages } from './office-pages.js';
import { hasWebLanguageChoice, publicLatexPath, rememberWebLanguageChoice, toolHref, webLocale } from './web-locales.js';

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

const conversionShortcuts = [
  ['word-to-pdf', 'Word', 'PDF', FileText],
  ['excel-to-pdf', 'Excel', 'PDF', Sheet],
  ['powerpoint-to-pdf', 'PowerPoint', 'PDF', Presentation],
  ['pdf-to-pdfa', 'PDF', 'PDF/A', Archive],
  ['pdf-to-word', 'PDF', 'Word', FileText],
  ['csv-to-excel', 'CSV', 'Excel', FileSpreadsheet],
  ['yaml-json', 'YAML', 'JSON', Braces],
];

function ConversionShortcuts({ copy }) {
  const { t, locale } = useLanguage();
  const language = webLocale(locale).id;
  const label = t('转换文件', 'Convert files');
  return <nav className="home-conversion-shortcuts" aria-label={label}>
    {conversionShortcuts.map(([id, from, to, Icon]) => {
      // Each translated Office title names the source application in the same position.
      const edition = Object.hasOwn(officePages, id);
      const title = edition ? copy.tools['office-to-pdf'][0].replace('Office', from) : copy.tools[id][0];
      const href = edition ? officeHref(id, language) : toolHref(id, language);
      return <a key={id} href={href} aria-label={title} title={title}>
        <Icon aria-hidden="true" size={18} data-format={from} />
        <bdi dir="ltr">{from} <span>{id === 'yaml-json' ? '↔' : '→'}</span> {to}</bdi>
      </a>;
    })}
    <a className="home-convert-link" href={'#' + toolGroupHeadingId('converters')}>
      <span>{label}</span><ArrowDown size={17} aria-hidden="true" />
    </a>
  </nav>;
}

// The Worker renders these numbers for the whole application. Keep them
// when React replaces the static home page, without a second request.
const score = typeof document !== 'undefined' && document.querySelector('#root [data-app-rating]')?.dataset;
const appRating = score && { count: Number(score.count), value: Number(score.value) };

export function HomeHero({ copy, actions, search, languageSuggestion }) {
  const { locale } = useLanguage();
  const labels = ratingLabels[webLocale(locale).id];
  return <section className="home-hero">
    <div className="home-hero-copy">
      <h1>{copy.directory.heading}</h1>
      {validRating(appRating) && <div className="app-rating" data-app-rating="" data-count={appRating.count} data-value={appRating.value}>
        <span>{labels.summary}</span>
        <bdi dir="ltr"><span aria-hidden="true">★ </span>{appRating.value.toFixed(1)} / 5</bdi>
        <span>{labels.count} <bdi>{appRating.count}</bdi></span>
      </div>}
      <p>{copy.directory.description}</p>
      <div className="home-search-row">
        {search}
        {languageSuggestion && <HomeLanguageSuggestion locale={languageSuggestion} />}
      </div>
      {actions && <div className="home-hero-actions">{actions}</div>}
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
    <ConversionShortcuts copy={copy} />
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
