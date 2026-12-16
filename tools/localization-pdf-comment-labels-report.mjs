// Audit fixed empty-comment selection labels from the effective type names.
import { readFile } from 'node:fs/promises';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';

const types = ['Sticky note', 'Suggested replacement', 'Highlight text', 'Underline',
  'Strike through', 'Squiggly underline', 'Ink stroke', 'Rectangle', 'Ellipse', 'Line', 'Comment'];
let failures = 0;
for (const { id } of webLocales.filter(({ id }) => id !== 'en' && id !== 'zh')) {
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const { messages } = await webCopyWithMessages(id, translation);
  const missing = [];
  for (const type of types) {
    const localType = messages[type];
    if (typeof localType !== 'string' || !localType.trim()) {
      missing.push(type);
      continue;
    }
    const key = 'Select ' + localType;
    if (typeof messages[key] !== 'string' || !messages[key].trim()) missing.push(key);
  }
  failures += missing.length;
  console.log(JSON.stringify({ locale: id, total: types.length, missing }));
}
if (failures) process.exitCode = 1;
