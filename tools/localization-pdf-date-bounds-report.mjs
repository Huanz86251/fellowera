// Audit the two fixed bounds used by the native PDF date picker.
import { readFile } from 'node:fs/promises';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';

const keys = [
  'Choose a date between 0001-01-01 and 9999-12-31.',
  'Choose a date between 1950-01-01 and 2049-12-31.',
];
let failures = 0;
for (const { id } of webLocales.filter(({ id }) => id !== 'en' && id !== 'zh')) {
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const { messages } = await webCopyWithMessages(id, translation);
  const issues = [];
  for (const key of keys) {
    const value = messages[key];
    const dates = text => text.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
    if (typeof value !== 'string' || !value.trim()) issues.push({ key, reason: 'missing' });
    else if (JSON.stringify(dates(value)) !== JSON.stringify(dates(key))) issues.push({ key, reason: 'date mismatch' });
  }
  failures += issues.length;
  console.log(JSON.stringify({ locale: id, total: keys.length, issues }));
}
if (failures) process.exitCode = 1;
