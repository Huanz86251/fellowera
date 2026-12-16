// Audit selected data-driven LaTeX labels that cannot be counted by localization-report.mjs.
import { readFile } from 'node:fs/promises';
import { parse } from '@babel/parser';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
import { mathCatalogue, mathGroups, matrixFences, matrixMathChoice } from '../src/latex/mathPalette.js';
import { templates } from '../src/latex/templates.js';

const bibliography = [
  'Choose an existing project .bib file.',
  'Enter a .bib path with letters, digits, periods, hyphens or underscores.',
  'This path conflicts with a project file or folder. Choose another path.',
  'This library has syntax errors. Import into a new library or repair it first.',
];
const tableSections = ['Body rows', 'First-page header', 'Repeated header', 'Page footer', 'Final footer'];
async function bilingualPairs(path) {
  const ast = parse(await readFile(new URL(path, import.meta.url), 'utf8'), { sourceType: 'module', plugins: ['jsx'] });
  const keys = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'ArrayExpression' && node.elements.length === 2 &&
        node.elements.every(item => item?.type === 'StringLiteral') &&
        /[\u3400-\u9fff]/u.test(node.elements[0].value) && /[A-Za-z]/u.test(node.elements[1].value)) {
      keys.push(node.elements[1].value);
    }
    for (const [key, value] of Object.entries(node)) {
      if (['loc', 'start', 'end', 'extra', 'comments', 'tokens'].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(visit); else visit(value);
    }
  }
  visit(ast.program);
  return keys;
}
const commandLabels = [
  ...await bilingualPairs('../src/latex/toolCatalog.js'),
  ...await bilingualPairs('../src/latex/sourceCompletion.js'),
];
const candidates = {
  template: templates.flatMap(item => [item.title[1], item.detail[1]]),
  mathNames: [...mathGroups.map(item => item[2]), ...matrixFences.map(item => item[2]), ...mathCatalogue.map(item => item.en)],
  mathFields: [...mathCatalogue, matrixMathChoice(6, 6, 'pmatrix')].flatMap(item => item.slots.map(slot => slot.field?.[1]).filter(Boolean)),
  tableSections, bibliography, commandLabels,
};
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass one or more locale IDs.');
for (const id of ids) {
  const locale = webLocales.find(item => item.id === id);
  if (!locale || id === 'en' || id === 'zh') throw new Error(`Expected a translated locale ID: ${id}`);
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const copy = await webCopyWithMessages(id, translation);
  const groups = Object.fromEntries(Object.entries(candidates).map(([name, keys]) => {
    const unique = [...new Set(keys)];
    const missing = unique.filter(key => !Object.hasOwn(copy.messages, key));
    return [name, { total: unique.length, missing }];
  }));
  console.log(JSON.stringify({ locale: id, groups }));
}
