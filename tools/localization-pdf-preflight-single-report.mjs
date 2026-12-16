// Audit the preflight and table-header branches for exactly one item.
import { readFile } from 'node:fs/promises';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';

const keys = [
  '1 header link has no matching cell.',
  '1 table cell changed',
  'Link 1 selected cell',
  '1 edited description',
  '1 field description verified',
  '1 control description verified',
  '1 edited figure',
  '1 figure description verified',
  'Whole document checked · 1 page',
];
let failures = 0;
for (const { id } of webLocales.filter(({ id }) => id !== 'en' && id !== 'zh')) {
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const { messages } = await webCopyWithMessages(id, translation);
  const missing = keys.filter(key => typeof messages[key] !== 'string' || !messages[key].trim());
  failures += missing.length;
  console.log(JSON.stringify({ locale: id, total: keys.length, missing }));
}
if (failures) process.exitCode = 1;
