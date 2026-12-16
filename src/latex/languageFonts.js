// These unmodified OFL faces already ship with the editor. Use the internal
// family names understood by fontconfig and fetch only faces the document names.
const scriptNames = [
  'Arabic', 'Armenian', 'Bengali', 'Devanagari', 'Ethiopic', 'Georgian', 'Gujarati', 'Gurmukhi', 'Hebrew',
  'Kannada', 'Khmer', 'Lao', 'Malayalam', 'Myanmar', 'Oriya', 'Sinhala', 'Tamil', 'Telugu', 'Thai',
];
const fontKey = name => name.toLowerCase().replace(/[ -]/gu, '');
const faces = new Map(['Noto Sans', 'Noto Serif', ...scriptNames.map(script => 'Noto Sans ' + script)]
  .map(name => [fontKey(name), name.replaceAll(' ', '') + '-Regular.ttf']));

export function localLanguageFont(name) {
  return faces.get(fontKey(name));
}

export function scriptForFont(file) {
  return scriptNames.find(script => 'NotoSans' + script + '-Regular.ttf' === file);
}
