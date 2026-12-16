import { baseToolCopy } from './tool-copy.js';

const entries = import.meta.glob('./locales/*.json', { query: '?entry', import: 'default' });
const translations = import.meta.glob('./locales/*.json', { query: '?workspace', import: 'default' });
const copies = new Map(['zh', 'en'].map((id) => [id, baseToolCopy(id)]));

export function cachedWebCopy(locale) {
  return copies.get(locale.id);
}

export async function loadEntryCopy(locale) {
  return cachedWebCopy(locale) ?? entries['./locales/' + locale.id + '.json']();
}

export async function loadWebCopy(locale) {
  const cached = cachedWebCopy(locale);
  if (cached) return cached;
  const load = translations['./locales/' + locale.id + '.json'];
  if (!load) throw new Error('Missing translation for ' + locale.id);
  const copy = await load();
  copies.set(locale.id, copy);
  return copy;
}
