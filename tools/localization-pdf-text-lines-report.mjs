// Audit the three bounded text-field line-break warnings using runtime subjects.
import { readFile } from 'node:fs/promises';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';

const subjects = ['The saved answer', 'The unsubmitted answer', 'The reset default'];
const suffix = ' contains a line break. Choose multiple lines or edit that text first.';
let failures = 0;
for (const { id } of webLocales.filter(({ id }) => id !== 'en' && id !== 'zh')) {
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const { messages } = await webCopyWithMessages(id, translation);
  const missing = [];
  for (const subject of subjects) {
    const localSubject = messages[subject];
    if (typeof localSubject !== 'string' || !localSubject.trim()) {
      missing.push(subject);
      continue;
    }
    const key = localSubject + suffix;
    if (typeof messages[key] !== 'string' || !messages[key].trim()) missing.push(key);
  }
  failures += missing.length;
  console.log(JSON.stringify({ locale: id, total: subjects.length, missing }));
}
if (failures) process.exitCode = 1;
