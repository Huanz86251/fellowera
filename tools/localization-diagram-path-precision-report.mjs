// Audit the bounded micro-gap and detached connector notices.
import { readFile } from 'node:fs/promises';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';

let failures = 0;
for (const { id } of webLocales.filter(({ id }) => id !== 'en' && id !== 'zh')) {
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const { messages } = await webCopyWithMessages(id, translation);
  const threshold = messages['under 0.01'];
  const keys = [
    `Preview of the straight bridge, ${threshold} drawing units long.`,
    '1 connector endpoint will stay in place as a free endpoint.',
    '{count} connector endpoints will stay in place as free endpoints.',
  ];
  const missing = keys.filter(key => typeof messages[key] !== 'string' || !messages[key].trim());
  if (typeof threshold !== 'string' || !threshold.trim()) missing.unshift('under 0.01');
  failures += missing.length;
  console.log(JSON.stringify({ locale: id, total: 3, missing }));
}
if (failures) process.exitCode = 1;
