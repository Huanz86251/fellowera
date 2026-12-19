// Audit the stable one-page managed batch-number removal state.
import { readFile } from 'node:fs/promises';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass one or more locale IDs.');
let missingCount = 0;
for (const id of ids) {
  if (!webLocales.some(locale => locale.id === id) || id === 'en' || id === 'zh') throw new Error(`Expected a translated locale ID: ${id}`);
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const { messages } = await webCopyWithMessages(id, translation);
  const key = '1 pages have FellowEra batch numbers.';
  const missing = !Object.hasOwn(messages, key) || !messages[key].trim();
  if (missing) missingCount++;
  console.log(JSON.stringify({ locale: id, total: 1, missing: missing ? [key] : [] }));
}
if (missingCount) process.exitCode = 1;
