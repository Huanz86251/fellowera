// Audit the sample menu labels looked up dynamically in App.jsx.
import { readFile } from 'node:fs/promises';
import { samples } from '../src/shared/samples.js';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass one or more locale IDs.');
for (const id of ids) {
  if (!webLocales.some(item => item.id === id) || id === 'en' || id === 'zh') throw new Error(`Expected a translated locale ID: ${id}`);
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const copy = await webCopyWithMessages(id, translation);
  const keys = [...new Set(samples.map(sample => sample.en))];
  console.log(JSON.stringify({ locale: id, total: keys.length, missing: keys.filter(key => !Object.hasOwn(copy.messages, key)) }));
}
