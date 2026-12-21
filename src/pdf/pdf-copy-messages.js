import { webLocale } from '../app/web-locales.js';
import copy from './pdf-copy-messages.json' with { type: 'json' };

export function pdfCopyMessages(locale) {
  return copy[webLocale(locale).id] ?? copy.en;
}
