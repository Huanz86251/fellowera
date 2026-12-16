// Audit the two stable one-slide worksheet preview states.
import { readFile } from 'node:fs/promises';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
const keys = ['1 slides · 1 row groups × 1 column groups', '1 slides · 1 saved print area'];
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass one or more locale IDs.');
let missingCount = 0;
for (const id of ids) {
  if (!webLocales.some(locale => locale.id === id) || id === 'en' || id === 'zh') throw new Error(`Expected a translated locale ID: ${id}`);
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const { messages } = await webCopyWithMessages(id, translation);
  const missing = keys.filter(key => !Object.hasOwn(messages, key) || !messages[key].trim());
  missingCount += missing.length;
  console.log(JSON.stringify({ locale: id, total: keys.length, missing }));
}
if (missingCount) process.exitCode = 1;
