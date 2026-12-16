// The fixed-call report excludes these identical-source formatting keys.
// Most locales conventionally retain IEC symbols; these locales use the
// corresponding established binary-unit abbreviations in their UI.
import { readFile } from 'node:fs/promises';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';

const keys = ['{size} KiB', '{size} MiB'];
const expectedUnits = {
  fr: ['Kio', 'Mio'], he: ['קי״ב', 'מבי״ב'], ru: ['КиБ', 'МиБ'], uk: ['КіБ', 'МіБ'],
};
const locales = webLocales.filter(({ id }) => id !== 'en' && id !== 'zh');
const requested = process.argv.slice(2);
if (requested.some((id) => !locales.some((locale) => locale.id === id))) {
  throw new Error('Pass translated locale IDs only.');
}
for (const { id } of locales.filter(({ id }) => !requested.length || requested.includes(id))) {
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const { messages } = await webCopyWithMessages(id, translation);
  const entries = keys.map((key, index) => {
    const value = messages[key] ?? key;
    const placeholders = value.match(/\{[a-z][a-z0-9_]*\}/giu) ?? [];
    const expected = expectedUnits[id]?.[index];
    const valid = placeholders.length === 1 && placeholders[0] === '{size}' &&
      (!expected || (Object.hasOwn(messages, key) && value.includes(expected)));
    if (!valid) process.exitCode = 1;
    return { key, value, source: Object.hasOwn(messages, key) ? 'catalog' : 'source', valid };
  });
  console.log(JSON.stringify({ locale: id, entries }));
}
