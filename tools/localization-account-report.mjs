// Audit effective catalog values for the supplemental account and sharing copy.
// Four historical project-copy entries have no remaining source consumers and
// are reported separately instead of being counted as visible UI gaps.
import { readFile } from 'node:fs/promises';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
import { workspaceAccountMessages, workspaceAccountProjectMessages } from '../src/app/workspace-account-copy.js';

const retired = new Set(['Binary snapshot', 'Saved', 'No saved snapshot yet.',
  'Opening a local copy requires a Yjs snapshot.']);
const locales = webLocales.filter(({ id }) => id !== 'en' && id !== 'zh');
const keys = [...new Set(locales.flatMap(({ id }) => Object.keys({
  ...workspaceAccountMessages(id), ...workspaceAccountProjectMessages(id),
})))].filter((key) => !retired.has(key));
const requested = process.argv.slice(2);
if (requested.some((id) => !locales.some((locale) => locale.id === id))) {
  throw new Error('Pass translated locale IDs only.');
}
const placeholders = (value) => (value.match(/\{[a-z][a-z0-9_]*\}/giu) ?? []).sort().join('|');
for (const { id } of locales.filter(({ id }) => !requested.length || requested.includes(id))) {
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const { messages } = await webCopyWithMessages(id, translation);
  const missing = keys.filter((key) => typeof messages[key] !== 'string');
  const mismatched = keys.filter((key) => typeof messages[key] === 'string' &&
    placeholders(key) !== placeholders(messages[key]));
  const inconsistent = id === 'de' ? [...new Set([...keys, 'This name identifies you in shared projects.'])]
    .filter(key => /\b(?:du|dich|dir|dein(?:e|en|em|er|es)?)\b|kennw[oö]rt/iu.test(messages[key] || '')) : [];
  console.log(JSON.stringify({ locale: id, total: keys.length, missing, mismatched, inconsistent, retired: [...retired] }));
  if (missing.length || mismatched.length || inconsistent.length) process.exitCode = 1;
}
