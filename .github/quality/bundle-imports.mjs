// Verify Vite's emitted import targets without executing chunks or fetching URLs.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { parse } from '@babel/parser';

const origin = new URL(process.env.STRATA_SITE_URL || 'https://fellowera.com/').origin;

function check(source, importer, files) {
  const counts = { static: 0, dynamic: 0, computed: 0 };
  // Skip large generated scripts that cannot contain a module request.
  if (!source.includes('import') && !source.includes('export')) return counts;
  const { program } = parse(source, { sourceType: 'module', sourceFilename: importer,
    createImportExpressions: true, attachComment: false });
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    const dynamic = node.type === 'ImportExpression';
    if (dynamic || node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration' ||
        (node.type === 'ExportNamedDeclaration' && node.source)) {
      const spec = node.source;
      const name = spec.type === 'StringLiteral' ? spec.value :
        spec.type === 'TemplateLiteral' && !spec.expressions.length ? spec.quasis[0].value.cooked : undefined;
      if (name === undefined) counts.computed++;
      else if (/^(?:\.\.?\/|\/|https?:\/\/)/iu.test(name)) {
        const url = new URL(name, origin + importer);
        if (url.origin === origin && /\.m?js$/u.test(url.pathname)) {
          assert(files.has(url.pathname), importer + ' imports missing chunk ' + url.pathname);
          counts[dynamic ? 'dynamic' : 'static']++;
        }
      }
    }
    for (const key in node) if (key !== 'loc' && key !== 'extra') visit(node[key]);
  }
  visit(program);
  return counts;
}

const fixture = new Set(['/assets/a.js', '/latex/runtime/workers/b.js']);
const probe = text => check(text, '/assets/entry.js', fixture);
assert.deepEqual(probe(`
  export * from './a.js';
  import('../latex/runtime/workers/b.js?version=1#worker');
  import(name);
  import('https://example.invalid/remote.js');
  const sample = "import('./missing.js')";
`), { static: 1, dynamic: 1, computed: 1 });
assert.throws(() => probe("import './missing.js'"), /imports missing chunk/u);
assert.throws(() => probe('import(`/assets/A.js`)'), /imports missing chunk/u);

const files = new Set();
for (const file of await readdir('dist', { recursive: true, withFileTypes: true })) {
  if (file.isFile()) files.add('/' + relative('dist', join(file.parentPath, file.name)).split(sep).join('/'));
}
const chunks = [...files].filter(path => /^\/(?:assets|latex\/runtime\/workers)\/[^/]+\.m?js$/u.test(path));
const total = { static: 0, dynamic: 0, computed: 0 };
for (const path of chunks) {
  const counts = check(await readFile('dist' + path, 'utf8'), path, files);
  for (const key of Object.keys(total)) total[key] += counts[key];
}
assert(total.static && total.dynamic, 'Expected static and lazy imports in the Vite build.');
console.log('Checked', chunks.length, 'chunks and', total.static, 'static and', total.dynamic,
  'dynamic local imports. Skipped', total.computed, 'computed requests.');
