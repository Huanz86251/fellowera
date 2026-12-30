export const defaultWebLocale = 'en';
const unsuffixedToolLocale = 'zh';
const webLanguageChoice = 'strata.web.language-choice.v1';
export const webPreferenceKey = 'strata.web.preferred-language.v1';

export const webLocales = [
  { id: 'zh', tag: 'zh-CN', searchTag: 'zh-CN', name: '简体中文', base: 'zh', dir: 'ltr' },
  { id: 'en', tag: 'en', searchTag: 'en', name: 'English', base: 'en', dir: 'ltr' },
  { id: 'zh-hant', tag: 'zh-Hant', searchTag: 'zh-Hant', name: '繁體中文', base: 'zh', dir: 'ltr' },
  { id: 'fr', tag: 'fr', searchTag: 'fr', name: 'Français', base: 'en', dir: 'ltr' },
  { id: 'es-es', tag: 'es-ES', searchTag: 'es-ES', name: 'Español (España)', base: 'en', dir: 'ltr' },
  { id: 'es-ar', tag: 'es-AR', searchTag: 'es-AR', name: 'Español (Argentina)', base: 'en', dir: 'ltr' },
  { id: 'pt-pt', tag: 'pt-PT', searchTag: 'pt-PT', name: 'Português (Portugal)', base: 'en', dir: 'ltr' },
  { id: 'pt-br', tag: 'pt-BR', searchTag: 'pt-BR', name: 'Português (Brasil)', base: 'en', dir: 'ltr' },
  { id: 'vi', tag: 'vi', searchTag: 'vi', name: 'Tiếng Việt', base: 'en', dir: 'ltr' },
  { id: 'fil-ph', tag: 'fil-PH', searchTag: 'tl-PH', name: 'Filipino (Pilipinas)', base: 'en', dir: 'ltr' },
  { id: 'ms-my', tag: 'ms-MY', searchTag: 'ms-MY', name: 'Bahasa Melayu (Malaysia)', base: 'en', dir: 'ltr' },
  { id: 'ar', tag: 'ar', searchTag: 'ar', name: 'العربية', base: 'en', dir: 'rtl' },
  { id: 'de', tag: 'de', searchTag: 'de', name: 'Deutsch', base: 'en', dir: 'ltr' },
  { id: 'it', tag: 'it', searchTag: 'it', name: 'Italiano', base: 'en', dir: 'ltr' },
  { id: 'ja', tag: 'ja', searchTag: 'ja', name: '日本語', base: 'en', dir: 'ltr' },
  { id: 'ko', tag: 'ko', searchTag: 'ko', name: '한국어', base: 'en', dir: 'ltr' },
  { id: 'hi', tag: 'hi', searchTag: 'hi', name: 'हिन्दी', base: 'en', dir: 'ltr' },
  { id: 'id', tag: 'id', searchTag: 'id', name: 'Bahasa Indonesia', base: 'en', dir: 'ltr' },
  { id: 'ru', tag: 'ru', searchTag: 'ru', name: 'Русский', base: 'en', dir: 'ltr' },
  { id: 'th', tag: 'th', searchTag: 'th', name: 'ไทย', base: 'en', dir: 'ltr' },
  { id: 'tr', tag: 'tr', searchTag: 'tr', name: 'Türkçe', base: 'en', dir: 'ltr' },
  { id: 'nl', tag: 'nl', searchTag: 'nl', name: 'Nederlands', base: 'en', dir: 'ltr' },
  { id: 'pl', tag: 'pl', searchTag: 'pl', name: 'Polski', base: 'en', dir: 'ltr' },
  { id: 'uk', tag: 'uk', searchTag: 'uk', name: 'Українська', base: 'en', dir: 'ltr' },
  { id: 'bn', tag: 'bn', searchTag: 'bn', name: 'বাংলা', base: 'en', dir: 'ltr' },
  { id: 'fa', tag: 'fa', searchTag: 'fa', name: 'فارسی', base: 'en', dir: 'rtl' },
  { id: 'ur', tag: 'ur', searchTag: 'ur', name: 'اردو', base: 'en', dir: 'rtl' },
  { id: 'he', tag: 'he', searchTag: 'he', name: 'עברית', base: 'en', dir: 'rtl' },
  { id: 'sw', tag: 'sw', searchTag: 'sw', name: 'Kiswahili', base: 'en', dir: 'ltr' },
  { id: 'ta', tag: 'ta', searchTag: 'ta', name: 'தமிழ்', base: 'en', dir: 'ltr' },
];

const aliases = {
  'zh-hans': 'zh', 'zh-tw': 'zh-hant', 'zh-hk': 'zh-hant', 'zh-mo': 'zh-hant', 'zh-hant-tw': 'zh-hant',
  es: 'es-es', pt: 'pt-pt', fil: 'fil-ph', tl: 'fil-ph', ms: 'ms-my', iw: 'he', in: 'id',
};
const byCode = new Map(webLocales.flatMap((locale) =>
  [locale.id, locale.tag.toLowerCase(), locale.searchTag.toLowerCase()].map((code) => [code, locale])));

function matchWebLocale(value) {
  const subtags = typeof value === 'string' ? value.trim().toLowerCase().split('-') : [];
  while (subtags.length) {
    const code = subtags.join('-');
    const locale = byCode.get(code) ?? byCode.get(aliases[code]);
    if (locale) return locale;
    subtags.pop();
  }
}

export function webLocale(value, fallback = defaultWebLocale) {
  return matchWebLocale(value) ?? byCode.get(fallback) ?? byCode.get(defaultWebLocale);
}

export function webLocaleRequestCodes() {
  return [...byCode.keys(), ...Object.keys(aliases)];
}

export function preferredWebLocale(languages) {
  for (const language of languages) {
    const locale = matchWebLocale(language);
    if (locale) return locale;
  }
  return byCode.get(defaultWebLocale);
}

export function requestWebLocale(header = '', preferred) {
  const languages = header.split(',').map(entry => {
    const [tag, weight] = entry.trim().split(';');
    return { tag, quality: weight === undefined ? 1 : Number(weight.trim().replace(/^q=/iu, '')) };
  }).filter(({ quality }) => quality > 0 && quality <= 1).sort((a, b) => b.quality - a.quality).map(({ tag }) => tag);
  if (typeof preferred === 'string' && preferred.length <= 64) languages.unshift(preferred);
  return preferredWebLocale(languages);
}

export function hasWebLanguageChoice() {
  try { return localStorage.getItem(webLanguageChoice) === '1'; }
  catch { return false; }
}

export function rememberWebLanguageChoice(id) {
  // Dismissing the language suggestion is not a preference for English.
  try {
    localStorage.setItem(webLanguageChoice, '1');
    if (byCode.has(id)) localStorage.setItem(webPreferenceKey, byCode.get(id).id);
  } catch { /* Language selection also works without browser storage. */ }
}

export function rememberedWebLanguage() {
  try { return byCode.get(localStorage.getItem(webPreferenceKey))?.id; }
  catch { return undefined; }
}

export function toolHref(id, language) {
  const { id: locale } = webLocale(language);
  if (!id) return locale === defaultWebLocale ? './' : './' + locale + '.html';
  return './' + id + (locale === unsuffixedToolLocale ? '' : '-' + locale) + '.html';
}

export const canonicalToolHref = toolHref;
export const mcpGuidePath = 'latex-mcp/';

export function searchResultHref(id, language, workbench) {
  if (id === 'latex-mcp') return './' + mcpGuidePath;
  return id === 'latex-workbench' ? latexWorkbenchHref(language, undefined, workbench) : toolHref(id, language);
}

export function publicLatexPath(id) {
  return id === defaultWebLocale ? 'latex/' : 'latex/editor-' + id + '.html';
}

export function publicLatexLocale(pathname) {
  return /\/latex\/editor-([a-z]{2,3}(?:-[a-z]{2,4})?)\.html$/u.exec(pathname)?.[1];
}

export const latexPackageReportLocales = ['en', 'zh', 'zh-hant', 'de', 'fr', 'ja', 'es-es', 'pt-br']
  .map((id) => webLocale(id));

export function latexPackageReportFilename(language) {
  const { id } = webLocale(language);
  const localized = latexPackageReportLocales.some((locale) => locale.id === id);
  const suffix = localized && id !== defaultWebLocale ? '-' + id : '';
  return 'latex-package-compatibility' + suffix + '.html';
}

const publicLatexWorkbench = typeof __STRATA_PUBLIC_LATEX_WORKBENCH__ === 'undefined'
  ? './latex/' : __STRATA_PUBLIC_LATEX_WORKBENCH__;

export function latexWorkbenchHref(language, view, base = publicLatexWorkbench) {
  const { id } = webLocale(language);
  if (base === 'https://fellowera.com/latex/') {
    const url = new URL('/' + publicLatexPath(id), base);
    if (view) url.searchParams.set('view', view);
    return url.href;
  }
  const query = new URLSearchParams({ lang: id });
  if (view) query.set('view', view);
  return base + '?' + query;
}
