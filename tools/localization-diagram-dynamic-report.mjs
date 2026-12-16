// Audit diagram catalog and import labels that use dynamic translation lookups.
import { readFile } from 'node:fs/promises';
import { parse } from '@babel/parser';
import { shapeCatalog, shapeGroups } from '../src/diagram/catalog.js';
import { diagramTemplates, templateCategories } from '../src/diagram/templates.js';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';

async function pairs(path) {
  const ast = parse(await readFile(new URL(path, import.meta.url), 'utf8'), { sourceType: 'module', plugins: ['jsx'] });
  const keys = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'ArrayExpression' && node.elements.length === 2 &&
        node.elements.every(item => item?.type === 'StringLiteral') &&
        /[\u3400-\u9fff]/u.test(node.elements[0].value) && /[A-Za-z]/u.test(node.elements[1].value)) keys.push(node.elements[1].value);
    for (const [key, value] of Object.entries(node)) {
      if (['loc', 'start', 'end', 'extra', 'comments', 'tokens'].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(visit); else visit(value);
    }
  }
  visit(ast.program);
  return keys;
}
const sources = ['FlowDialog.jsx', 'DrawingImportDialog.jsx', 'GraphImportDialog.jsx', 'dbml-messages.js', 'postgres-messages.js', 'd2-messages.js', 'graphviz-messages.js', 'sequence-messages.js'];
const candidates = {
  shapeGroups: shapeGroups.map(item => item[2]),
  shapes: shapeCatalog.map(item => item.en),
  templateCategories: templateCategories.map(item => item[2]),
  templates: diagramTemplates.flatMap(item => [item.name[1], item.description[1]]),
  importMessages: (await Promise.all(sources.map(name => pairs(`../src/diagram/${name}`)))).flat(),
};
// Additional data-driven controls observed in Diagram.jsx, StudioPanels.jsx, styles.js,
// appearance.js, ExportDialog.jsx and WorksheetDialog.jsx. These sampled keys are
// maintained separately because their array shapes vary.
Object.assign(candidates, JSON.parse(await readFile(new URL('./localization-diagram-extra-keys.json', import.meta.url), 'utf8')));
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass one or more locale IDs.');
for (const id of ids) {
  if (!webLocales.some(item => item.id === id) || id === 'en' || id === 'zh') throw new Error(`Expected a translated locale ID: ${id}`);
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const copy = await webCopyWithMessages(id, translation);
  const groups = Object.fromEntries(Object.entries(candidates).map(([name, keys]) => {
    const unique = [...new Set(keys)];
    return [name, { total: unique.length, missing: unique.filter(key => !Object.hasOwn(copy.messages, key)) }];
  }));
  console.log(JSON.stringify({ locale: id, groups }));
}
