import learnLabels from '../src/app/learn-labels.json' with { type: 'json' };
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { decodeHTML, decodeHTMLAttribute } from 'entities';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mcpGuideLabel, mcpGuidePath, privacyPolicyLabel, privacyPolicyPath, publicInfoPaths, publicInfoUpdated, publicInfoLabels } from '../src/app/privacy-policy.js';
import { guideChapters } from '../src/app/guide-links.js';
import { LatexStarter } from './latex-starter.jsx';
import { learningHtml, learningPages } from './latex-learn.mjs';
import { isIndexableTool, packageReportUpdated, toolUpdated } from './search-index.js';
import { guideFor, ReadingGuide } from './reading-guides.jsx';
import pdfStart from '../src/app/guides/pdf-start.js';
import diagramStart from '../src/app/guides/diagram-start.js';
import { StaticToolEntry, ToolWalkthrough } from '../src/app/ToolDiscovery.jsx';
import { baseToolCopy, siteBrand, siteName, toolPageMetadata, validateToolCopy } from '../src/app/tool-copy.js';
import { officeCopy, officePages } from '../src/app/office-pages.js';
import { toolPages } from '../src/app/tool-pages.js';
import { workspaceAccountMessages } from '../src/app/workspace-account-copy.js';
import { canonicalToolHref, defaultWebLocale, latexPackageReportFilename, latexPackageReportLocales, publicLatexPath, toolHref, webLocale, webLocaleRequestCodes, webLocales, webPreferenceKey } from '../src/app/web-locales.js';
import { latexWorkbenchHeading, publicLatexAccountHref, publicLatexAccountLabel, publicLatexCopy } from '../src/latex/public-entry.js';
import entryBrowserCopy from '../latex/entry-browser-copy.json' with { type: 'json' };
import entryFailureCopy from '../latex/entry-failure-copy.json' with { type: 'json' };
import { latexThemeKey } from '../src/latex/themePreference.js';
import { siteRecoveryWorkbenchSource } from '../src/shared/site-recovery.js';

const entries = [null, ...Object.keys(toolPages)].flatMap((id) => webLocales.map((locale) => ({
  id, locale, fileName: canonicalToolHref(id, locale.id).slice(2) || 'index.html',
})));
const homepage = entries.find(({ fileName }) => fileName === 'index.html');
// Only the English editorial pages are separate URLs. All language links
// and uploads still use the same local Office converter.
for (const edition of Object.keys(officePages)) {
  entries.push({ id: 'office-to-pdf', locale: homepage.locale, edition, fileName: canonicalToolHref(edition, 'en').slice(2) });
}
const englishEntry = { ...homepage, fileName: 'en.html' };
const additionalPages = [...entries.filter((entry) => entry !== homepage), englishEntry];
const latexPath = 'latex/';
const latexHtmlFile = (id) => id === defaultWebLocale ? 'latex/index.html' : publicLatexPath(id);
const packageReports = new Map(latexPackageReportLocales.map(({ id }) => [latexPackageReportFilename(id), id]));
const apexSite = 'https://fellowera.com/';
const translations = new URL('../src/app/locales/', import.meta.url);
const latexTemplateUrl = new URL('../latex/index.html', import.meta.url);
const entryWordmark = new URL('../src/shared/brand-wait-wordmark.json', import.meta.url);
const latexEntryBootstrapUrl = new URL('../latex/entry-bootstrap.js', import.meta.url);
const latexEntryBootstrapMarker = '<!-- strata:latex-entry-bootstrap -->';
const infoPages = publicInfoPaths.map(path => ({ path, file: path + 'index.html', route: '/' + path }));
for (const lesson of learningPages) {
  infoPages.push({ lesson, path: lesson.path, file: lesson.path + 'index.html', route: '/' + lesson.path });
}
const infoTitles = { 'privacy/': 'Privacy', 'support/': 'Support', 'terms/': 'Terms' };
const latexGuides = ['latex-templates', 'latex-word-import', 'latex-zip-to-pdf', 'latex-citations', 'latex-pdf-appendix'];
const socialTerritories = {
  zh: 'CN', 'zh-hant': 'TW', en: 'US', fr: 'FR', vi: 'VN', ar: 'SA', de: 'DE', it: 'IT', ja: 'JP',
  ko: 'KR', hi: 'IN', id: 'ID', ru: 'RU', th: 'TH', tr: 'TR', nl: 'NL', pl: 'PL', uk: 'UA',
  bn: 'BD', fa: 'IR', ur: 'PK', he: 'IL', sw: 'KE', ta: 'IN',
};

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeMarkup = (value) => String(value).replace(/[&<>"']/g, (character) => entities[character]);
const jsonLd = (data) => '<script type="application/ld+json">' + JSON.stringify(data).replaceAll('<', '\\u003c') + '</script>';

async function toolCopy(locale) {
  if (locale.id === locale.base) return baseToolCopy(locale.id);
  const source = await readFile(new URL(locale.id + '.json', translations), 'utf8');
  return validateToolCopy(locale.id, JSON.parse(source));
}

export async function createLatexEntryBootstrap(accountPreview) {
  const [script, wordmarkSource, entries] = await Promise.all([
    readFile(latexEntryBootstrapUrl, 'utf8'),
    readFile(entryWordmark, 'utf8'),
    Promise.all(webLocales.map(async (locale) => {
      const { id, tag, dir } = locale;
      const { messages } = await toolCopy(locale);
      return [id, { tag, dir, publicHeading: publicLatexCopy(id).heading,
        workbenchHeading: latexWorkbenchHeading(id, messages),
        loading: messages['Loading…'] ?? (id === 'zh' ? '正在加载…' : 'Loading…'),
        unsupported: entryBrowserCopy[id] ?? entryBrowserCopy.en,
        failed: entryFailureCopy[id] ?? entryFailureCopy.en,
        retry: messages.Retry ?? (id === 'zh' ? '重试' : 'Retry'),
        recovery: messages['Open site recovery'] ?? (id === 'zh' ? '打开站点恢复' : 'Open site recovery'),
      }];
    })),
  ]);
  const codes = Object.fromEntries(webLocaleRequestCodes().map(code => [code, webLocale(code).id]));
  const recoveryFrom = siteRecoveryWorkbenchSource(accountPreview);
  const wordmark = JSON.parse(wordmarkSource);
  const data = JSON.stringify({ locales: Object.fromEntries(entries), codes, siteBrand, recoveryFrom, webPreferenceKey, themeKey: latexThemeKey, wordmark }).replaceAll('<', '\\u003c');
  const body = script.trim().replace(/\r\n?/gu, '\n') + '(' + data + ');';
  return {
    html: '<script id="latex-entry-bootstrap">' + body + '</script>',
    scriptHash: "'sha256-" + createHash('sha256').update(body).digest('base64') + "'",
  };
}

function productionBase(value) {
  if (!value?.trim()) return null;
  const url = new URL(value.trim());
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('STRATA_SITE_URL must be an absolute HTTP(S) site address without credentials, a query or a fragment.');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

function websiteMarkup(site, name) {
  const url = new URL(canonicalToolHref(null, defaultWebLocale), site).href;
  const data = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': url + '#website',
    name: siteBrand,
    alternateName: name,
    url,
    ...(url === apexSite && { publisher: { '@type': 'Organization', '@id': url + '#publisher',
      name: siteBrand, url, logo: new URL('favicon.svg', url).href,
      sameAs: ['https://github.com/Huanz86251/fellowera'] } }),
    inLanguage: webLocales.map(({ tag }) => tag),
  };
  return jsonLd(data);
}

function webApplicationData({ name, description, url, language, directory, category }) {
  return {
    '@context': 'https://schema.org',
    '@graph': [{
      '@type': 'WebApplication',
      '@id': url + '#application',
      name,
      description,
      url,
      inLanguage: language,
      applicationCategory: category,
      operatingSystem: 'Any',
      featureList: [description],
      publisher: { '@type': 'Organization', '@id': apexSite + '#publisher', name: siteBrand, url: apexSite },
      browserRequirements: 'Requires JavaScript',
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: 0 },
    }, {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: siteBrand, item: directory },
        { '@type': 'ListItem', position: 2, name, item: url },
      ],
    }],
  };
}

function languageAlternates(href, locales = webLocales) {
  const alternate = (tag, link) => '<link rel="alternate" hreflang="' + tag + '" href="' + escapeMarkup(link) + '">';
  return [
    ...locales.map(({ id, searchTag }) => alternate(searchTag, href(id))),
    alternate('x-default', href(defaultWebLocale)),
  ];
}

function latexLanguageChooser(locale, label) {
  const links = webLocales.filter(({ id }) => id !== locale.id).map(({ id, tag, searchTag, name, dir }) => {
    return '<a href="../' + publicLatexPath(id) + '" lang="' + tag + '" hreflang="' + searchTag + '" dir="' + dir + '">' +
      escapeMarkup(name) + '</a>';
  });
  return '<details class="latex-entry-languages"><summary>' + escapeMarkup(label) + '</summary>' +
    '<nav aria-label="' + escapeMarkup(label) + '">' + links.join('\n') + '</nav></details>';
}

const socialLocale = ({ id, tag }) => tag.split('-')[0] + '_' + (socialTerritories[id] ?? tag.split('-')[1]);
const metaTag = (attribute, key, content) =>
  '<meta ' + attribute + '="' + key + '" content="' + escapeMarkup(content) + '">';

function socialTags(site, canonical, locale, title, description, locales = webLocales) {
  const image = new URL('social/fellowera-share.jpg', site).href;
  const language = socialLocale(locale);
  return [
    ...[
      ['og:type', 'website'], ['og:url', canonical], ['og:image', image], ['og:image:width', '1200'], ['og:image:height', '630'],
      ['og:locale', language], ...locales.filter((option) => option !== locale).map((option) => ['og:locale:alternate', socialLocale(option)]),
    ].map(([key, content]) => metaTag('property', key, content)),
    ...[
      ['twitter:card', 'summary_large_image'], ['twitter:title', title], ['twitter:description', description], ['twitter:image', image],
    ].map(([key, content]) => metaTag('name', key, content)),
  ];
}

function localizedLatexHtml(html, locale, copy, site, accountEnabled) {
  const { heading, summary, access, scriptsRequired } = publicLatexCopy(locale.id, { accountEnabled });
  const guide = guideFor('latex-editor', locale.id);
  const title = guide ? guide.title : heading + ' | ' + siteBrand;
  const description = guide ? guide.description : summary;
  const href = (id) => new URL(publicLatexPath(id), site).href;
  const canonical = href(locale.id);
  const link = (path, label, rel = '') => '<a href="' + escapeMarkup(path) + '"' +
    (rel ? ' rel="' + rel + '"' : '') + '>' + escapeMarkup(label) + '</a>';
  const guideLinks = latexGuides.map((id) => link('../' + toolHref(id, locale.id).slice(2), copy.tools[id][0]));
  if (latexPackageReportLocales.includes(locale)) {
    const label = locale.id === 'zh' ? '支持的 LaTeX 宏包' : copy.messages['Supported LaTeX packages'] ?? 'Supported LaTeX packages';
    guideLinks.push(link('../' + latexPackageReportFilename(locale.id), label));
  }
  const recovery = locale.id === 'zh' ? '打开站点恢复' : copy.messages['Open site recovery'] ?? 'Open site recovery';
  const localLinks = [
    ...guideLinks,
    '<a href="../learn/latex/" hreflang="en">' + escapeMarkup(learnLabels[locale.id]) + '</a>',
    link('../' + toolHref(null, locale.id).slice(2), copy.directory.heading),
    link(publicLatexAccountHref(locale.id), publicLatexAccountLabel(locale.id, workspaceAccountMessages(locale.id)['Online projects']), 'nofollow'),
    '<a href="../' + mcpGuidePath + '" lang="en" hreflang="en">' + mcpGuideLabel(locale.id) + '</a>',
    '<a href="../' + privacyPolicyPath + '" hreflang="en">' + escapeMarkup(privacyPolicyLabel(locale.id)) + '</a>',
    ...publicInfoLabels(locale.id).map(({ path, label }) =>
      '<a href="../' + path + '" hreflang="en">' + escapeMarkup(label) + '</a>'),
    link('../site-recovery.html?lang=' + locale.id + '&from=latex', recovery).replace('<a ', '<a rel="nofollow" '),
  ];
  const article = renderToStaticMarkup(guide ? createElement(ReadingGuide, { id: 'latex-editor', copy })
    : createElement(LatexStarter, { language: locale.id }));
  const body = '<main class="latex-entry" aria-labelledby="latex-entry-title">' +
    '<h1 id="latex-entry-title">' + escapeMarkup(heading) + '</h1>' +
    [summary, access].map((line) => '<p>' + escapeMarkup(line) + '</p>').join('\n') +
    '<noscript><p>' + escapeMarkup(scriptsRequired) + '</p></noscript>' +
    '<nav aria-label="' + siteBrand + '">' + localLinks.join('\n') + '</nav>' +
    article + '<div data-nosnippet>' + latexLanguageChooser(locale, copy.site.language) + '</div></main>';
  const tags = [
    '<link rel="canonical" href="' + escapeMarkup(canonical) + '">',
    ...languageAlternates(href),
    ...socialTags(site, canonical, locale, title, description),
    jsonLd(webApplicationData({
      name: heading, description: summary, url: canonical, language: locale.tag,
      directory: new URL(canonicalToolHref(null, locale.id), site).href, category: 'UtilitiesApplication',
    })),
  ];
  return html.replace('<html lang="en">', '<html lang="' + locale.tag + '" dir="' + locale.dir + '">')
    .replace(/<title>[^<]*<\/title>/u, () => '<title>' + escapeMarkup(title) + '</title>')
    .replace(/<meta (name="description"|property="og:description") content="[^"]*">/gu,
      (_, attribute) => '<meta ' + attribute + ' content="' + escapeMarkup(description) + '">')
    .replace(/<meta property="og:title" content="[^"]*">/u, () => metaTag('property', 'og:title', title))
    .replace('<div id="root">', '<div id="root" data-latex-public data-language="' + locale.id + '">')
    .replace(/<main class="latex-entry"[\s\S]*?<\/main>/u, () => body)
    .replace('</head>', () => tags.join('\n    ') + '\n</head>');
}

function metadata(id, locale, copy, { site, website, accountPreview, name, apexRelease }, searchLocales, route = id) {
  const { title, description } = (apexRelease && guideFor(route, locale.id)) || toolPageMetadata(id, copy);
  const tags = [
    '<meta name="description" content="' + escapeMarkup(description) + '">',
    '<meta property="og:site_name" content="' + escapeMarkup(name) + '">',
    '<meta property="og:title" content="' + escapeMarkup(title) + '">',
    '<meta property="og:description" content="' + escapeMarkup(description) + '">',
    '<title>' + escapeMarkup(title) + '</title>',
  ];
  if (accountPreview) tags.push('<meta name="robots" content="noindex">');
  if (site) {
    const href = (language) => new URL(canonicalToolHref(route, language), site).href;
    tags.push('<link rel="canonical" href="' + escapeMarkup(href(locale.id)) + '">');
    if (apexRelease) tags.push(...socialTags(site, href(locale.id), locale, title, description));
    if (!id && locale.id === defaultWebLocale && website) tags.push(website);
    if (apexRelease && id) {
      const [application, summary] = copy.tools[id];
      tags.push(jsonLd(webApplicationData({
        name: application, description: summary, url: new URL(canonicalToolHref(route, locale.id), site).href,
        language: locale.tag, directory: new URL(canonicalToolHref(null, locale.id), site).href,
        category: toolPages[id].group === 'pdf' ? 'BusinessApplication' : 'UtilitiesApplication',
      })));
    }
    if (searchLocales.includes(locale)) tags.push(...languageAlternates(href, searchLocales));
    else tags.push('<meta name="robots" content="noindex, follow">');
  }
  return tags.join('\n    ');
}

function toolHtml(template, { id, locale, edition }, commonCopy, options) {
  const copy = officeCopy(commonCopy, edition, locale.id);
  const route = edition ?? id;
  const { accountPreview, publicAccount, latexWorkbench } = options;
  const staticAccountPath = publicAccount ? './latex/?' + new URLSearchParams({ view: 'account', lang: locale.id }) : undefined;
  const walkthrough = { 'pdf-editor': pdfStart, 'diagram-editor': diagramStart }[id];
  // The help page links directly to a sample section. Keep downloadable
  // exercises available in self-hosted builds as well as on the public site.
  const guide = guideFor(route, locale.id);
  const article = walkthrough
    ? createElement(ToolWalkthrough, { id, locale, content: walkthrough[locale.id] })
    : guide && (options.apexRelease || guide.sample) && createElement(ReadingGuide, { id: route, tool: id, copy, language: locale.id });
  const body = renderToStaticMarkup(createElement(StaticToolEntry, { id, locale, copy, accountEnabled: accountPreview || publicAccount,
    latexWorkbench, staticAccountPath, article }));
  const candidates = edition ? [locale] : webLocales;
  const searchLocales = options.apexRelease ? candidates.filter(lang => isIndexableTool(route, lang.id)) : candidates;
  const policy = searchLocales.length < webLocales.length
    ? ' data-index-languages="' + searchLocales.map(lang => lang.id).join(' ') + '"' : '';
  const variant = edition ? ' data-office-edition="' + edition + '"' : '';
  const tool = id ? ' data-tool="' + id + '"' + variant + policy : '';
  return template.replace('<html lang="zh-CN">', '<html lang="' + locale.tag + '" dir="' + locale.dir + '">')
    .replace('<!-- strata:metadata -->', () => metadata(id, locale, copy, options, searchLocales, route))
    .replace('<div id="root"></div>', () => '<div id="root" data-language="' + locale.id + '"' + tool + '>' + body + '</div>');
}

function robots(site, apexRelease) {
  return 'User-agent: *\nAllow: /\n' + (site ? '\nSitemap: ' + new URL('sitemap.xml', site).href + '\n' : '') +
    (apexRelease ? 'Sitemap: ' + new URL('sitemap-index.xml', site).href + '\n' : '');
}

function mcpGuideMetadata(template, site, canonical) {
  // Use the English guide's own search snippet. All editors link to this one page.
  const title = decodeHTML(template.match(/<title>([^<]+)<\/title>/u)?.[1] ?? '');
  const description = decodeHTMLAttribute(template.match(/<meta name="description" content="([^"]+)">/u)?.[1] ?? '');
  if (!title || !description) throw new Error('The LaTeX MCP guide needs a title and description.');
  return [
    metaTag('property', 'og:site_name', siteName),
    metaTag('property', 'og:title', title),
    metaTag('property', 'og:description', description),
    ...socialTags(site, canonical, homepage.locale, title, description, [homepage.locale]),
  ];
}

function manualNavigation(inMcp) {
  const chapters = guideChapters.map(({ id, label, path }) => {
    const href = !inMcp && id !== 'connect' ? '#' + id : '../' + path;
    return '<li><a href="' + href + '">' + escapeMarkup(label) + '</a></li>';
  }).join('');
  const contact = (inMcp ? '../support/' : '') + '#contact';
  return '<nav class="manual-chapters" aria-label="User guide chapters"><ul>' + chapters +
    '<li><a href="../learn/latex/">LaTeX tutorials</a></li><li><a href="' + contact + '">Contact support</a></li></ul></nav>';
}

async function informationHtml(page, site) {
  if (page.lesson) return learningHtml(page.lesson, site);
  const guide = page.path === mcpGuidePath;
  const manual = page.path === 'support/';
  const [template, sharedStyle, manualStyle, guideStyle, tools] = await Promise.all([
    page.file, 'src/app/public-information.css', ...(guide || manual ? ['src/app/user-guide.css'] : []),
    ...(guide ? ['src/app/latex-mcp.css', 'latex-mcp/tools.html'] : []),
  ].map(file => readFile(new URL('../' + file, import.meta.url), 'utf8')));
  const html = guide ? template.replace('<!-- strata:mcp-tools -->', () => tools) : template;
  const style = [sharedStyle, manualStyle, guideStyle].filter(Boolean).join('\n');
  const canonical = new URL(page.path, site ?? apexSite).href;
  const head = [
    '<link rel="canonical" href="' + escapeMarkup(canonical) + '">',
    ...(guide ? mcpGuideMetadata(template, site ?? apexSite, canonical) : []),
    '<style>' + style + '</style>',
  ];
  const links = infoPages.filter(({ path }) => infoTitles[path]).map(({ path }) => '<a href="../' + path + '"' +
    (path === page.path ? ' aria-current="page"' : '') + '>' + infoTitles[path] + '</a>').join('');
  const contents = [...html.matchAll(/<h2 id="([a-z-]+)">([^<]+)<\/h2>/gu)]
    .map(([, id, title]) => '<a href="#' + id + '">' + title + '</a>').join('');
  const index = manual
    ? '<aside class="manual-index" aria-label="User guide"><strong>In this guide</strong>' + manualNavigation(false) + '</aside>'
    : '<nav class="index" aria-label="On this page"><strong>On this page</strong>' + contents + '</nav>';
  return html.replace('<!-- strata:info-head -->', () => head.join('\n  '))
    .replace('<!-- strata:manual-chapters -->', () => manualNavigation(true))
    .replace('<!-- strata:info-header -->', () =>
      '<a class="skip" href="#content">Skip to content</a><header id="top"><div>' +
      '<a class="brand" href="../"><img src="../favicon.svg" width="32" height="32" alt="">FellowEra</a>' +
      '<nav aria-label="Information">' + links + '</nav></div></header>')
    .replace('<!-- strata:info-index -->', () => index)
    .replace('<!-- strata:info-footer -->', () => '<footer><a href="../latex/">Open the LaTeX editor</a><a href="#top">Back to top ↑</a></footer>');
}

// Other hosts only serve the shared workbench with a language query.
async function apexPackageReport(fileName) {
  const id = packageReports.get(fileName);
  const source = await readFile(new URL('../public/' + fileName, import.meta.url), 'utf8');
  const localLink = 'href="./latex/?lang=' + id + '"';
  if (!source.includes(localLink)) throw new Error('Missing localized workbench link in ' + fileName);
  return source.replace(localLink, 'href="./' + publicLatexPath(id) + '"');
}

// Keep the existing Search Console submission stable. Each canonical URL also
// belongs to exactly one reporting cohort, so the cohorts can be compared.
function buildSitemaps(site, apexRelease) {
  const files = new Map();
  if (!site) return files;
  const groups = new Map([['priority', []], ...webLocales.map(({ id }) => [id, []])]);
  const all = [];
  const wrap = (tag, rows) => '<?xml version="1.0" encoding="UTF-8"?>\n<' + tag +
    ' xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + rows.join('\n') + '\n</' + tag + '>\n';
  const loc = path => '<loc>' + escapeMarkup(new URL(path, site)) + '</loc>';
  // These dates refer to reviewed content revisions, never the build time.
  function add(path, language, updated) {
    const row = '  <url>' + loc(path) + (apexRelease && updated ? '<lastmod>' + updated + '</lastmod>' : '') + '</url>';
    all.push(row);
    groups.get(language).push(row);
  }
  for (const { id, locale, edition } of entries) {
    const route = edition ?? id;
    if (apexRelease && !isIndexableTool(route, locale.id)) continue;
    const guide = guideFor(route, locale.id);
    const priority = locale.id === defaultWebLocale && (!id || guide);
    add(canonicalToolHref(route, locale.id), priority ? 'priority' : locale.id, toolUpdated(id, guide, locale.id));
  }
  const editorDate = locale => toolUpdated('latex-editor', guideFor('latex-editor', locale), locale);
  add(latexPath, 'priority', editorDate(defaultWebLocale));
  for (const path of publicInfoPaths) {
    add(path, path === mcpGuidePath ? 'priority' : 'en', publicInfoUpdated[path]);
  }
  for (const { path, updated } of learningPages) add(path, 'priority', updated);
  if (apexRelease) {
    for (const { id } of webLocales) if (id !== defaultWebLocale) add(publicLatexPath(id), id, editorDate(id));
    for (const [file, id] of packageReports) add(file, id, packageReportUpdated);
    const index = [];
    for (const [key, rows] of groups) {
      const file = 'sitemap-' + key + '.xml';
      files.set(file, wrap('urlset', rows));
      index.push('  <sitemap>' + loc(file) + '</sitemap>');
    }
    files.set('sitemap-index.xml', wrap('sitemapindex', index));
  }
  files.set('sitemap.xml', wrap('urlset', all));
  return files;
}

function validateWebLocaleRegistry() {
  const searchTags = new Set(['x-default']);
  for (const { searchTag } of webLocales) {
    const tag = searchTag.toLowerCase();
    if (searchTags.has(tag)) throw new Error('Duplicate or reserved web locale searchTag: ' + searchTag);
    searchTags.add(tag);
  }
  for (const locale of webLocales) {
    for (const code of [locale.id, locale.tag, locale.searchTag]) {
      const resolved = webLocale(code);
      if (resolved !== locale) throw new Error('Web locale code ' + code + ' resolves to ' + resolved.id +
        ' instead of ' + locale.id + '. Check for conflicting locale codes.');
    }
  }

  // Preserve the published alias targets independently of the resolver table.
  const publishedAliases = {
    'zh-hans': 'zh', 'zh-tw': 'zh-hant', 'zh-hk': 'zh-hant', 'zh-mo': 'zh-hant', 'zh-hant-tw': 'zh-hant',
    es: 'es-es', pt: 'pt-pt', fil: 'fil-ph', tl: 'fil-ph', ms: 'ms-my', iw: 'he', in: 'id',
  };
  for (const [alias, target] of Object.entries(publishedAliases)) {
    const resolved = webLocale(alias).id;
    if (resolved !== target) throw new Error('Published web locale alias ' + alias + ' resolves to ' + resolved +
      ' instead of ' + target + '.');
  }
}

export function publicToolPages({ accountPreview, publicAccount, loadLatexEntryBootstrap }) {
  validateWebLocaleRegistry();
  const templateUrl = new URL('../index.html', import.meta.url);
  const configuredSite = productionBase(process.env.STRATA_SITE_URL);
  const site = accountPreview ? null : configuredSite;
  const publicWebsite = !accountPreview && process.env.STRATA_PUBLIC_RELEASE === '1' && site?.pathname === '/';
  const apexRelease = publicWebsite && site.href === apexSite;
  const latexWorkbench = apexRelease ? new URL(latexPath, site).href : undefined;
  const name = apexRelease ? site.hostname : siteName;
  const website = publicWebsite ? websiteMarkup(site, name) : '';
  const maps = buildSitemaps(site, apexRelease);
  const pageOptions = { site, accountPreview, publicAccount, website, latexWorkbench, name, apexRelease };
  const routes = new Map([homepage, ...additionalPages].map((entry) => ['/' + entry.fileName, entry]));
  routes.set('/', homepage);
  const latexRoutes = new Map(webLocales.map((locale) => ['/' + latexHtmlFile(locale.id), locale]));
  latexRoutes.set('/latex/', webLocale(defaultWebLocale));
  return {
    name: 'strata-public-tool-pages',
    config() {
      if (apexRelease) return { define: {
        __STRATA_PUBLIC_LATEX_WORKBENCH__: JSON.stringify(latexWorkbench),
        __STRATA_PUBLIC_SITE_NAME__: JSON.stringify(name),
      } };
    },
    async transformIndexHtml(html, { path }) {
      if (!/\/latex\/(?:index\.html)?$/u.test(path)) return;
      const { html: bootstrap } = await loadLatexEntryBootstrap();
      const tags = accountPreview ? [{ tag: 'meta', attrs: { name: 'robots', content: 'noindex' }, injectTo: 'head' }] :
        site && !apexRelease ? [{
          tag: 'link', attrs: { rel: 'canonical', href: new URL(latexPath, site).href }, injectTo: 'head',
        }] : [];
      return { html: html.replace(latexEntryBootstrapMarker, () => bootstrap), tags };
    },
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        if (request.method !== 'GET' && request.method !== 'HEAD') return next();
        const incoming = request.url?.split('?')[0];
        if (!incoming?.startsWith(server.config.base)) return next();
        const pathname = '/' + incoming.slice(server.config.base.length);
        const entry = routes.get(pathname);
        const latexLocale = apexRelease ? latexRoutes.get(pathname) : undefined;
        const redirectPage = infoPages.find(({ route, file }) => pathname === route.slice(0, -1) || pathname === '/' + file);
        if (redirectPage) {
          response.statusCode = 308;
          response.setHeader('Location', server.config.base + redirectPage.path);
          return response.end();
        }
        if (apexRelease && packageReports.has(pathname.slice(1))) {
          try {
            const report = await apexPackageReport(pathname.slice(1));
            response.setHeader('Content-Type', 'text/html; charset=utf-8');
            return response.end(request.method === 'HEAD' ? undefined : report);
          } catch (error) { return next(error); }
        }
        const infoPage = infoPages.find(({ route }) => pathname === route);
        if (!infoPage && !latexLocale && !entry && pathname !== '/robots.txt' && !maps.has(pathname.slice(1))) return next();
        try {
          const body = infoPage ? await informationHtml(infoPage, site) : latexLocale ? localizedLatexHtml(
            await server.transformIndexHtml('/latex/index.html', await readFile(latexTemplateUrl, 'utf8')),
            latexLocale, await toolCopy(latexLocale), site, publicAccount) : entry ? await server.transformIndexHtml('/index.html',
            toolHtml(await readFile(templateUrl, 'utf8'), entry, await toolCopy(entry.locale), pageOptions)) :
            pathname === '/robots.txt' ? robots(site, apexRelease) : maps.get(pathname.slice(1));
          const mime = entry || latexLocale || infoPage ? 'text/html' : pathname === '/robots.txt' ? 'text/plain' : 'application/xml';
          response.setHeader('Content-Type', mime + '; charset=utf-8');
          response.end(request.method === 'HEAD' ? undefined : body);
        } catch (error) { next(error); }
      });
    },
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const root = bundle['index.html'];
        if (!root || typeof root.source !== 'string' || !root.source.includes('<!-- strata:metadata -->')) {
          throw new Error('The compiled FellowEra HTML entry is missing its tool page template.');
        }
        const template = root.source;
        const copies = new Map(await Promise.all(webLocales.map(async (locale) => [locale.id, await toolCopy(locale)])));
        root.source = toolHtml(template, homepage, copies.get(homepage.locale.id), pageOptions);
        for (const entry of additionalPages) {
          this.emitFile({ type: 'asset', fileName: entry.fileName, source: toolHtml(template, entry, copies.get(entry.locale.id), pageOptions) });
        }
        for (const page of infoPages) {
          this.emitFile({ type: 'asset', fileName: page.file, source: await informationHtml(page, site) });
        }
        this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robots(site, apexRelease) });
        for (const [fileName, source] of maps) this.emitFile({ type: 'asset', fileName, source });
        if (apexRelease) {
          const latexEntry = bundle[latexHtmlFile(defaultWebLocale)];
          const latexTemplate = latexEntry?.source;
          if (typeof latexTemplate !== 'string' || !latexTemplate.includes('id="latex-entry-title"')) {
            throw new Error('The compiled LaTeX editor is missing its public entry template.');
          }
          for (const locale of webLocales) {
            const source = localizedLatexHtml(latexTemplate, locale, copies.get(locale.id), site, publicAccount);
            if (locale.id === defaultWebLocale) latexEntry.source = source;
            else this.emitFile({ type: 'asset', fileName: latexHtmlFile(locale.id), source });
          }
          for (const fileName of packageReports.keys()) {
            this.emitFile({ type: 'asset', fileName, source: await apexPackageReport(fileName) });
          }
          // IndexNow checks the published key on this exact host.
          const key = '7886758b52d970cd82229184580774d1';
          this.emitFile({ type: 'asset', fileName: key + '.txt', source: key });
        }
      },
    },
  };
}
