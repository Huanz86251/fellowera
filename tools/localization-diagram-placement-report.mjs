// Audit fixed common-shape placement lookups derived from current translated names.
import { readFile } from 'node:fs/promises';
import { shapeCatalog } from '../src/diagram/catalog.js';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';

const ids = ['rectangle', 'rounded', 'diamond', 'triangle', 'terminator', 'parallelogram', 'document', 'database', 'cloud', 'hexagon', 'speech', 'block-right', 'folder', 'note'];
const requested = process.argv.slice(2);
if (!requested.length) throw new Error('Pass one or more locale IDs.');
let missingCount = 0;
for (const id of requested) {
  if (!webLocales.some(locale => locale.id === id) || id === 'en' || id === 'zh') throw new Error(`Expected a translated locale ID: ${id}`);
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const { messages } = await webCopyWithMessages(id, translation);
  const missing = ids.filter(shapeId => {
    const shape = shapeCatalog.find(item => item.id === shapeId);
    if (!shape) throw new Error(`Missing shape: ${shapeId}`);
    const name = Object.hasOwn(messages, shape.en) ? messages[shape.en] : shape.en;
    return !Object.hasOwn(messages, `${name} · Click or drag to place`);
  });
  missingCount += missing.length;
  console.log(JSON.stringify({ locale: id, total: ids.length, missing }));
}
if (missingCount) process.exitCode = 1;
