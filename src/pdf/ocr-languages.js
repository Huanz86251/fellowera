// The same allowlist drives the Vite assets, all recognition pickers and
// model requests. Never derive a request URL directly from a saved choice.
const models = Object.freeze({
  eng: 'en', chi_sim: 'zh-Hans', chi_tra: 'zh-Hant', fra: 'fr', spa: 'es', jpn: 'ja', kor: 'ko',
  ara: 'ar', hin: 'hi', rus: 'ru', deu: 'de', por: 'pt', vie: 'vi', tha: 'th', ben: 'bn', tam: 'ta',
  ukr: 'uk', ita: 'it', tur: 'tr', pol: 'pl', heb: 'he', fas: 'fa', urd: 'ur', fil: 'fil', msa: 'ms',
  ind: 'id', nld: 'nl', swa: 'sw', khm: 'km', mya: 'my', ell: 'el', kat: 'ka', hye: 'hy', amh: 'am',
  sin: 'si', jpn_vert: 'ja',
});

export const ocrModelCodes = Object.freeze(Object.keys(models));
export const ocrLanguages = Object.freeze([...ocrModelCodes, 'chi_sim+eng', 'chi_tra+eng']);

export function defaultOcrLanguage(locale) {
  const language = locale?.split('-')[0].toLowerCase();
  if (language === 'zh') return /^zh-(hant|tw|hk|mo)\b/iu.test(locale) ? 'chi_tra+eng' : 'chi_sim+eng';
  // Legacy browser subtags can arrive before the interface locale is resolved.
  if (language === 'tl') return 'fil';
  if (language === 'iw') return 'heb';
  if (language === 'in') return 'ind';
  return ocrModelCodes.find((code) => models[code] === language) ?? 'eng';
}

export function ocrSelection(language) {
  const codes = typeof language === 'string' ? language.split('+') : [];
  return codes.length > 0 && codes.length <= 2 && codes.every((code) => Object.hasOwn(models, code)) ?
    [...new Set(codes)] : ['eng'];
}

export function ocrLanguageNames(t, locale) {
  const languageName = new Intl.DisplayNames(locale, { type: 'language' });
  const names = Object.fromEntries(ocrModelCodes.map((code) => [code, languageName.of(models[code])]));
  names.eng = t('英语', 'English');
  names.jpn_vert = t('日语（竖排）', 'Japanese (vertical)');
  names['chi_sim+eng'] = t('简体中文和英语', 'Simplified Chinese + English');
  names['chi_tra+eng'] = names.chi_tra + ' + ' + names.eng;
  return names;
}
