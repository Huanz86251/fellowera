// Verify emitted imports and asset URLs without executing chunks or fetching URLs.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { parse } from '@babel/parser';

const origin = new URL(process.env.STRATA_SITE_URL || 'https://fellowera.com/').origin;

function literal(spec) {
  if (spec.type === 'StringLiteral') return spec.value;
  if (spec.type === 'TemplateLiteral' && !spec.expressions.length) return spec.quasis[0].value.cooked;
}

function isAssetUrl(node) {
  if (node.type !== 'NewExpression' || node.callee.type !== 'Identifier' || node.callee.name !== 'URL') return false;
  const base = node.arguments[1];
  return base?.type === 'MemberExpression' && !base.computed && base.property.name === 'url' &&
    base.object.type === 'MetaProperty' && base.object.meta.name === 'import' && base.object.property.name === 'meta';
}

function check(source, importer, files) {
  const counts = { static: 0, dynamic: 0, computed: 0, assets: 0 };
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
      const name = literal(node.source);
      if (name === undefined) counts.computed++;
      else if (/^(?:\.\.?\/|\/|https?:\/\/)/iu.test(name)) {
        const url = new URL(name, origin + importer);
        if (url.origin === origin && /\.m?js$/u.test(url.pathname)) {
          assert(files.has(url.pathname), importer + ' imports missing chunk ' + url.pathname);
          counts[dynamic ? 'dynamic' : 'static']++;
        }
      }
    } else if (isAssetUrl(node)) {
      // Vite nests the worker URL inside another new URL(). The inner literal
      // can be a bare filename, resolved relative to the importing chunk.
      const name = literal(node.arguments[0]);
      if (name !== undefined) {
        const url = new URL(name, origin + importer);
        if (url.origin === origin && /^https?:$/u.test(url.protocol) && /\.(?:m?js|wasm|woff2)$/u.test(url.pathname)) {
          const path = decodeURIComponent(url.pathname);
          assert(files.has(path), importer + ' references missing asset ' + path);
          counts.assets++;
        }
      }
    }
    for (const key in node) if (key !== 'loc' && key !== 'extra') visit(node[key]);
  }
  visit(program);
  return counts;
}

const fixture = new Set(['/assets/a.js', '/latex/runtime/workers/b.js', '/assets/example.wasm', '/assets/local font.woff2']);
const probe = text => check(text, '/assets/entry.js', fixture);
assert.deepEqual(probe(`
  export * from './a.js';
  import('../latex/runtime/workers/b.js?version=1#worker');
  import(name);
  import('https://example.invalid/remote.js');
  const sample = "import('./missing.js')";
  new Worker(new URL("" + new URL("../latex/runtime/workers/b.js", import.meta.url).href, import.meta.url));
  new URL("example.wasm?build=1", import.meta.url);
  new URL("local%20font.woff2#first", import.meta.url);
  new URL("https://example.invalid/remote.wasm", import.meta.url);
  new URL("data:text/plain,missing.js", import.meta.url);
  new URL("./", import.meta.url);
  new URL("unknown.js", runtimeBase);
  new URL(selectedFile, import.meta.url);
`), { static: 1, dynamic: 1, computed: 1, assets: 3 });
assert.throws(() => probe("import './missing.js'"), /imports missing chunk/u);
assert.throws(() => probe('import(`/assets/A.js`)'), /imports missing chunk/u);
assert.throws(() => probe('new Worker(new URL("" + new URL("lost.worker.js", import.meta.url).href, import.meta.url))'),
  /references missing asset \/assets\/lost\.worker\.js/u);
assert.throws(() => probe('new URL(`Example.wasm`, import.meta.url)'), /references missing asset/u);
assert.throws(() => probe('new URL("missing.woff2", import.meta.url)'), /references missing asset/u);

const files = new Set();
for (const file of await readdir('dist', { recursive: true, withFileTypes: true })) {
  if (file.isFile()) files.add('/' + relative('dist', join(file.parentPath, file.name)).split(sep).join('/'));
}
const chunks = [...files].filter(path => /^\/(?:assets|latex\/runtime\/workers)\/[^/]+\.m?js$/u.test(path));
const total = { static: 0, dynamic: 0, computed: 0, assets: 0 };
for (const path of chunks) {
  const counts = check(await readFile('dist' + path, 'utf8'), path, files);
  for (const key of Object.keys(total)) total[key] += counts[key];
}
assert(total.static && total.dynamic, 'Expected static and lazy imports in the Vite build.');
assert(total.assets, 'Expected local asset URLs in the Vite build.');
console.log('Checked', chunks.length, 'chunks and', total.static, 'static and', total.dynamic,
  'dynamic local imports and', total.assets, 'local asset references. Skipped', total.computed, 'computed imports.');
