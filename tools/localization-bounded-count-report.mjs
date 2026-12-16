// Audit observed formula counts, bounded worksheet mapping counts and a PDF heading count.
// Key groups were checked against their source call sites and effective dictionaries;
// interpolated runtime strings, independent selectors and other UI are not exhaustive.
import { readFile } from 'node:fs/promises';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
const groups = JSON.parse(await readFile(new URL('./localization-bounded-count-keys.json', import.meta.url), 'utf8'));
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass one or more locale IDs.');
for (const id of ids) {
  if (!webLocales.some(item => item.id === id) || id === 'en' || id === 'zh') throw new Error(`Expected a translated locale ID: ${id}`);
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const copy = await webCopyWithMessages(id, translation);
  console.log(JSON.stringify({ locale: id, groups: Object.fromEntries(Object.entries(groups).map(([name, keys]) => [name, { total: keys.length, missing: keys.filter(key => !Object.hasOwn(copy.messages, key)) }])) }));
}
