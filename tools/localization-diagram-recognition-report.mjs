// Audit the bounded shape-name-dependent keys used by the Diagram smart pen.
// Derive keys from current shape names so changing a translation exposes stale keys.
import { readFile } from 'node:fs/promises';
import { shapeCatalog } from '../src/diagram/catalog.js';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass one or more locale IDs.');
for (const id of ids) {
  if (!webLocales.some(item => item.id === id) || id === 'en' || id === 'zh') throw new Error(`Expected a translated locale ID: ${id}`);
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const copy = await webCopyWithMessages(id, translation);
  const lookup = en => Object.hasOwn(copy.messages, en) ? copy.messages[en] : en;
  const names = Object.fromEntries(shapeCatalog.map(({ id: name, en }) => [name, lookup(en)]));
  Object.assign(names, { ellipse: lookup('Ellipse'), curve: lookup('Curve'), line: lookup('Line'),
    arrow: lookup('Arrow'), elbow: lookup('Elbow connector'), check: lookup('Check mark') });
  const shared = ['rectangle', 'ellipse', 'diamond', 'triangle', 'line', 'arrow', 'elbow'];
  const groups = {
    recognized: [...shared, 'check'].map(name => `Recognized as ${names[name].toLowerCase()}`),
    autoFit: [...shared, 'curve'].map(name => `Auto-fit · ${names[name]}`),
  };
  console.log(JSON.stringify({ locale: id, groups: Object.fromEntries(Object.entries(groups).map(([name, keys]) => [name,
    { total: keys.length, missing: keys.filter(key => !Object.hasOwn(copy.messages, key)) }])) }));
}
