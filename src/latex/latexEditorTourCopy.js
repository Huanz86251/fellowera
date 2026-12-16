import { webLocale } from '../app/web-locales.js';
import { fillMessage } from '../shared/locale.jsx';
import copy from './latex-editor-tour-copy.json' with { type: 'json' };

export function latexEditorTourText(locale, key, values) {
  return fillMessage(copy[webLocale(locale).id]?.[key] ?? copy.en[key], values);
}
