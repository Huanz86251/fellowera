// Rebuild the three fixed repair-button keys from the current translated labels.
import { readFile } from 'node:fs/promises';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
import { preflightLabel } from '../src/pdf/preflight-copy.js';
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass one or more locale IDs.');
let missingCount = 0;
for (const id of ids) {
  if (!webLocales.some(locale => locale.id === id) || id === 'en' || id === 'zh') throw new Error(`Expected a translated locale ID: ${id}`);
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const { messages } = await webCopyWithMessages(id, translation);
  const t = (zh, en) => Object.hasOwn(messages, en) ? messages[en] : en;
  const keys = ['title', 'language', 'display-title'].map(name => `Fix ${preflightLabel(name, t).toLowerCase()}`);
  const missing = keys.filter(key => !Object.hasOwn(messages, key) || !messages[key].trim());
  missingCount += missing.length;
  console.log(JSON.stringify({ locale: id, total: keys.length, missing }));
}
if (missingCount) process.exitCode = 1;
