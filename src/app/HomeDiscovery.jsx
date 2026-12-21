import learnLabels from './learn-labels.json' with { type: 'json' };
import workbenchLabels from './home-workbench-copy.json' with { type: 'json' };
import ratingLabels from './ratings-copy.json' with { type: 'json' };
import { validRating } from '../../tools/rating-policy.mjs';
import React, { useState } from 'react';
import { Archive, ArrowDown, ArrowRight, BookOpen, Braces, FileCode2, FileSpreadsheet, FileText, MessagesSquare, Presentation, Sheet, Users, Workflow, X } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { IconButton } from '../shared/ui.jsx';
import { mcpGuideLabel, mcpGuidePath, privacyPolicyLabel, privacyPolicyPath, publicInfoLabels } from './privacy-policy.js';
import { useLocationHash } from './LanguagePicker.jsx';
import { isDirectoryAnchor, toolGroupHeadingId } from './tool-pages.js';
import { officeHref, officePages } from './office-pages.js';
import { hasWebLanguageChoice, latexWorkbenchHref, publicLatexPath, rememberWebLanguageChoice, toolHref, webLocale } from './web-locales.js';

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

function HomeWorkbenches({ language, latexWorkbench }) {
  const { t } = useLanguage();
  const labels = workbenchLabels[language];
  const entries = [
    ['pdf', toolHref('pdf-editor', language), t('PDF 编辑器', 'PDF Editor'), FileText],
    ['latex', latexWorkbenchHref(language, undefined, latexWorkbench), t('打开 LaTeX 工作台', 'Open LaTeX workbench'), BookOpen],
    ['json', toolHref('json-viewer', language), labels.json, Braces],
    ['excel', toolHref('excel-viewer', language), labels.excel, FileSpreadsheet],
    ['diagram', toolHref('diagram-editor', language) + '?tool=diagram&view=projects', t('绘制示意图', 'Draw a diagram'), Workflow],
  ];
  return <ul className="home-task-actions">
    {entries.map(([id, href, label, Icon]) => <li key={id}>
      <a href={href} data-workbench={id} aria-label={id === 'diagram' ? label : undefined}
        aria-describedby={id === 'diagram' ? 'home-diagram-formats' : undefined} rel={id === 'diagram' ? 'nofollow' : undefined}>
        <Icon size={22} aria-hidden="true" /><span>{label}
          {id === 'diagram' && <small id="home-diagram-formats"><bdi dir="ltr">Visio · draw.io · XMind</bdi></small>}
        </span>
      </a>
    </li>)}
  </ul>;
}

function LatexShortcuts({ language, latexWorkbench }) {
  const { t } = useLanguage();
  const href = view => latexWorkbenchHref(language, view, latexWorkbench);
  return <nav className="home-latex-shortcuts" aria-label={t('LaTeX 工作台', 'LaTeX workbench')}>
    <strong>LaTeX</strong>
    <a rel="nofollow" href={href('review')}><MessagesSquare size={17} aria-hidden="true" />{workbenchLabels[language].review}</a>
    <a rel="nofollow" href={href('collaboration')}><Users size={17} aria-hidden="true" />{t('实时协作', 'Live collaboration')}</a>
    <a rel="nofollow" href={href('overleaf')}><Archive size={17} aria-hidden="true" />{t('从 Overleaf 导入', 'Import from Overleaf')}</a>
    <a href={'./' + mcpGuidePath} hrefLang="en" lang="en"><BookOpen size={17} aria-hidden="true" />{mcpGuideLabel(language)}</a>
    <a href="./learn/latex/" hrefLang="en"><BookOpen size={17} aria-hidden="true" />{learnLabels[language]}</a>
  </nav>;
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

export function HomeHero({ copy, actions, search, languageSuggestion, latexWorkbench }) {
  const { locale } = useLanguage();
  const language = webLocale(locale).id;
  const labels = ratingLabels[language];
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
    </div>
    <div className="home-previews">
      <a className="home-preview home-preview-data" href={toolHref('jsonl-viewer', language)}>
        <span className="home-preview-title"><FileCode2 size={20} aria-hidden="true" /><bdi>inventory.jsonl</bdi>
          <ArrowRight size={18} aria-hidden="true" /></span>
        <img src="./home/inventory-sample.webp" alt={copy.tools['jsonl-viewer'][0]} width={1280} height={486} loading="lazy" />
      </a>
      <a className="home-preview home-preview-pdf" href={toolHref('pdf-viewer', language)}>
        <span className="home-preview-title"><FileText size={20} aria-hidden="true" /><bdi>reading-field-notes.pdf</bdi>
          <ArrowRight size={18} aria-hidden="true" /></span>
        <img src="./home/pdf-sample.webp" alt={copy.tools['pdf-viewer'][0]} width={860} height={492} loading="lazy" />
      </a>
    </div>
    <HomeWorkbenches language={language} latexWorkbench={latexWorkbench} />
    <ConversionShortcuts copy={copy} />
    <LatexShortcuts language={language} latexWorkbench={latexWorkbench} />
    <div className="home-hero-links">
      {language !== 'en' && <span className="home-local-notice">{workbenchLabels[language].local}</span>}
      <a className="home-privacy-link" href={'./' + privacyPolicyPath} hrefLang="en">{privacyPolicyLabel(locale)}</a>
      {publicInfoLabels(locale).map(({ path, label }) =>
        <a className="home-privacy-link" key={path} href={'./' + path} hrefLang="en">{label}</a>)}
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
