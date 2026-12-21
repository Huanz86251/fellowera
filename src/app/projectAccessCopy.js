import { webLocale } from './web-locales.js';
import messages from '../shared/project-access-copy.json' with { type: 'json' };

export function projectAccessCopy(locale) {
  return messages[webLocale(locale).id] ?? messages.en;
}
