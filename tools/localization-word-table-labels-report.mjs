// Run from the repository root. The two computed lookup families have the same per-page limit.
import { readFile } from 'node:fs/promises';
import { sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const repository = pathToFileURL(process.cwd() + sep);
const { webLocales } = await import(new URL('src/app/web-locales.js', repository));
const { webCopyWithMessages } = await import(new URL('src/app/tool-copy.js', repository));
const { tableRegionLimit } = await import(new URL('src/pdf/table-grid.js', repository));
const requested = process.argv.slice(2);
const supported = webLocales.filter(({ id, base }) => id !== base).map(({ id }) => id);
const locales = requested.length ? requested : supported;
const numbers = Array.from({ length: tableRegionLimit }, (_, index) => index + 1);
const families = {
  suggestedTables: numbers.map(number => 'Review suggested table ' + number),
  reviewedTables: numbers.map(number => 'Table ' + number),
};
let missingCount = 0;
for (const locale of locales) {
  if (!supported.includes(locale)) throw new Error('Expected a translated locale ID: ' + locale);
  const raw = JSON.parse(await readFile(new URL('src/app/locales/' + locale + '.json', repository), 'utf8'));
  const { messages } = await webCopyWithMessages(locale, raw);
  const groups = Object.fromEntries(Object.entries(families).map(([group, keys]) => {
    const missing = keys.filter(key => !Object.hasOwn(messages, key) || !messages[key].trim());
    missingCount += missing.length;
    return [group, { total: keys.length, missing }];
  }));
  console.log(JSON.stringify({ locale, tableRegionLimit, groups }));
}
if (missingCount) process.exitCode = 1;
