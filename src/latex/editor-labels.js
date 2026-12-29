import { webLocale } from '../app/web-locales.js';
import compileControls from './compile-controls-copy.json' with { type: 'json' };
export { default as definitionCopy } from './definition-navigation-copy.json' with { type: 'json' };

export function compileLabels(locale) {
  return compileControls[webLocale(locale).id] ?? compileControls.en;
}
