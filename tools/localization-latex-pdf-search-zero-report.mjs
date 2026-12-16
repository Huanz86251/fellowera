// Audit the fixed zero-result state of compiled-PDF search.
import { readFile } from 'node:fs/promises';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';

const key = '0 matching pages';
let failures = 0;
for (const { id } of webLocales.filter(({ id }) => id !== 'en' && id !== 'zh')) {
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const { messages } = await webCopyWithMessages(id, translation);
  const missing = typeof messages[key] !== 'string' || !messages[key].trim();
  failures += Number(missing);
  console.log(JSON.stringify({ locale: id, total: 1, missing: missing ? [key] : [] }));
}
if (failures) process.exitCode = 1;
