// Audit the two bounded single-item worksheet refresh notices.
import { readFile } from 'node:fs/promises';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';

const keys = ['Kept 1 manual edit.', '1 existing steps move with lane or phase changes.'];
let failures = 0;
for (const { id } of webLocales.filter(({ id }) => id !== 'en' && id !== 'zh')) {
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const { messages } = await webCopyWithMessages(id, translation);
  const missing = keys.filter(key => typeof messages[key] !== 'string' || !messages[key].trim());
  failures += missing.length;
  console.log(JSON.stringify({ locale: id, total: keys.length, missing }));
}
if (failures) process.exitCode = 1;
