import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { parse } from '@babel/parser';
import { validateToolCopy, webCopyWithMessages } from '../src/app/tool-copy.js';
import { webLocales } from '../src/app/web-locales.js';

const root = fileURLToPath(new URL('../src/', import.meta.url));

function emptySection() {
  return { messages: new Map(), unresolved: [], identicalSourceCalls: 0, nonHanSourceCalls: 0 };
}

async function collectSources(folder) {
  const files = await Promise.all((await readdir(folder, { withFileTypes: true })).map((entry) => {
    const file = join(folder, entry.name);
    return entry.isDirectory() ? collectSources(file) : entry.isFile() && /\.jsx?$/u.test(entry.name) ? [file] : [];
  }));
  return files.flat();
}

function collectCalls(node, file, section) {
  if (!node?.type) return;
  if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 't') {
    const [chinese, english] = node.arguments;
    const location = file + ':' + node.loc.start.line;
    if (chinese?.type === 'StringLiteral' && english?.type === 'StringLiteral') {
      if (chinese.value === english.value) section.identicalSourceCalls++;
      else if (!/\p{Script=Han}/u.test(chinese.value)) section.nonHanSourceCalls++;
      else {
        let uses = section.messages.get(english.value);
        if (!uses) section.messages.set(english.value, uses = []);
        uses.push({ file: location, chinese: chinese.value });
      }
    } else if (chinese?.type === 'SpreadElement' || node.arguments.length >= 2) {
      section.unresolved.push({ file: location, kind: node.arguments.some((arg) => arg.type === 'SpreadElement') ? 'spread' : 'computed' });
    }
  }
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((child) => collectCalls(child, file, section));
    else collectCalls(value, file, section);
  }
}

function combineSections(sections) {
  const total = emptySection();
  for (const section of sections.values()) {
    total.unresolved.push(...section.unresolved);
    total.identicalSourceCalls += section.identicalSourceCalls;
    total.nonHanSourceCalls += section.nonHanSourceCalls;
    for (const [key, uses] of section.messages) {
      let combined = total.messages.get(key);
      if (!combined) total.messages.set(key, combined = []);
      combined.push(...uses);
    }
  }
  return total;
}

function summarize(section, effective, catalog, details) {
  const resolvedFrom = { inline: 0, catalog: 0, supplemental: 0, fallback: 0 };
  let sameAsEnglish = 0;
  const missing = [];
  const sameAsEnglishKeys = [];
  for (const [key, uses] of section.messages) {
    if (!effective) resolvedFrom.inline++;
    else if (!Object.hasOwn(effective, key)) {
      resolvedFrom.fallback++;
      if (details) missing.push({ key, file: uses[0].file, uses });
    } else {
      const owner = Object.hasOwn(catalog, key) ? 'catalog' : 'supplemental';
      resolvedFrom[owner]++;
      if (effective[key] === key) {
        sameAsEnglish++;
        if (details) sameAsEnglishKeys.push({ key, from: owner, uses });
      }
    }
  }
  return {
    literalKeys: section.messages.size,
    translated: section.messages.size - resolvedFrom.fallback,
    unresolvedCalls: section.unresolved.length,
    identicalSourceCalls: section.identicalSourceCalls,
    nonHanSourceCalls: section.nonHanSourceCalls,
    resolvedFrom,
    sameAsEnglish,
    ...(details && { missing, sameAsEnglishKeys, unresolved: section.unresolved }),
  };
}

export async function localizationReport(localeId, scope, { details = Boolean(localeId && scope) } = {}) {
  const sections = new Map();
  scope = scope?.replaceAll('\\', '/');
  const fileScope = scope?.startsWith('src/');
  const files = (await collectSources(root)).sort();
  for (const file of files) {
    const path = relative(root, file).split(sep).join('/');
    const group = fileScope ? 'src/' + path : path.includes('/') ? path.split('/')[0] : 'app';
    if (scope && group !== scope) continue;
    if (!sections.has(group)) sections.set(group, emptySection());
    const source = await readFile(file, 'utf8');
    collectCalls(parse(source, { sourceType: 'unambiguous', plugins: ['jsx'], attachComment: false }).program,
      'src/' + path, sections.get(group));
  }
  if (scope && !sections.size) throw new Error('Unknown source area or file: ' + scope);
  const locales = webLocales.filter((locale) => !localeId || locale.id === localeId);
  if (!locales.length) throw new Error('Unknown locale: ' + localeId);
  const combined = combineSections(sections);
  const result = {};
  const totals = {};
  for (const locale of locales) {
    const inline = locale.id === locale.base;
    let copy;
    let catalog;
    if (!inline) {
      const translation = JSON.parse(await readFile(new URL('../src/app/locales/' + locale.id + '.json', import.meta.url), 'utf8'));
      catalog = translation.messages;
      copy = validateToolCopy(locale.id, await webCopyWithMessages(locale.id, translation));
    }
    result[locale.id] = Object.fromEntries([...sections].map(([group, section]) =>
      [group, summarize(section, copy?.messages, catalog, details && Boolean(scope))]));
    totals[locale.id] = summarize(combined, copy?.messages, catalog, details && !scope);
  }
  return {
    scope: 'Distinct inline bilingual t() keys with Han text in the Chinese source. Totals deduplicate keys across selected source areas. Coverage uses the effective runtime dictionaries. Identical dictionary values count as resolved. Dynamic calls, other literal calls, hardcoded UI and layout require separate review.',
    totals,
    locales: result,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { positionals: [locale, area], values: { details } } = parseArgs({
    options: { details: { type: 'boolean' } }, allowPositionals: true,
  });
  process.stdout.write(JSON.stringify(await localizationReport(locale, area, { details }), null, 2) + '\n');
}
