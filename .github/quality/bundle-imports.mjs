// Verify emitted imports and asset URLs without executing chunks or fetching URLs.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import process from 'node:process';
import { parse } from '@babel/parser';

const origin = new URL(process.env.STRATA_SITE_URL || 'https://fellowera.com/').origin;
const parserChunk = /^\/assets\/pdf\.worker-[\w-]+\.m?js$/u;

function literal(spec) {
  if (!spec) return;
  if (spec.type === 'StringLiteral') return spec.value;
  if (spec.type === 'TemplateLiteral' && !spec.expressions.length) return spec.quasis[0].value.cooked;
}

function isAssetUrl(node) {
  if (node.type !== 'NewExpression' || node.callee.type !== 'Identifier' || node.callee.name !== 'URL') return false;
  const base = node.arguments[1];
  return base?.type === 'MemberExpression' && !base.computed && base.property.name === 'url' &&
    base.object.type === 'MetaProperty' && base.object.meta.name === 'import' && base.object.property.name === 'meta';
}

// Vite prepends a helper that caches lazy JS and CSS paths in a parameter
// default, then calls it with arrays of indices. Match the self-reference
// so generated names can change and ordinary arrays of filenames stay out.
function preloadTable(node) {
  if (node.type !== 'VariableDeclarator' || node.id.type !== 'Identifier' || node.init?.type !== 'ArrowFunctionExpression') return;
  const [, owner, cache] = node.init.params;
  if (owner?.right?.name !== node.id.name || cache?.right?.operator !== '||') return;
  const setup = cache.right.right;
  if (setup.operator === '=' && setup.left.object?.name === owner.left.name && setup.right.type === 'ArrayExpression') {
    return setup.right.elements;
  }
}

function check(source, importer, files) {
  const counts = { static: 0, dynamic: 0, computed: 0, assets: 0, preloads: 0 };
  const tables = new Map();
  // Skip large generated scripts that cannot contain a module request.
  if (!parserChunk.test(importer) && !source.includes('import') && !source.includes('export')) return counts;
  const { program } = parse(source, { sourceType: 'module', sourceFilename: importer,
    createImportExpressions: true, attachComment: false });
  if (parserChunk.test(importer)) {
    // A global installed by PDF.js is insufficient for its import() fallback.
    const handler = 'WorkerMessageHandler';
    assert(program.body.some(node => node.type === 'ExportNamedDeclaration' && (
      node.specifiers.some(spec => spec.exported.name === handler) ||
      node.declaration?.id?.name === handler ||
      node.declaration?.declarations?.some(item => item.id.name === handler)
    )), importer + ' does not export ' + handler);
  }
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    const dynamic = node.type === 'ImportExpression';
    const table = preloadTable(node);
    if (table) {
      tables.set(node.id.name, table);
      for (const item of table) {
        const name = literal(item);
        if (name === undefined) continue;
        const url = new URL(name, origin + importer);
        if (url.origin !== origin || !/\.(?:m?js|css)$/u.test(url.pathname)) continue;
        const path = decodeURIComponent(url.pathname);
        assert(files.has(path), importer + ' preloads missing asset ' + path);
        counts.preloads++;
      }
    } else if (node.type === 'CallExpression' && tables.has(node.callee.name) && node.arguments[0]?.type === 'ArrayExpression') {
      const entries = tables.get(node.callee.name);
      for (const slot of node.arguments[0].elements) {
        assert(slot?.type === 'NumericLiteral' && Number.isInteger(slot.value) && entries[slot.value],
          importer + ' references invalid preload index ' + (slot?.value ?? slot?.type ?? 'empty'));
      }
    } else if (dynamic || node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration' ||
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

const fixture = new Set(['/assets/a.js', '/latex/runtime/workers/b.js', '/assets/example.wasm', '/assets/local font.woff2', '/assets/guide.css']);
const probe = text => check(text, '/assets/entry.js', fixture);
const parserProbe = text => check(text, '/assets/pdf.worker-example.js', fixture);
parserProbe('class H {} export { H as WorkerMessageHandler };');
assert.throws(() => parserProbe('globalThis.pdfjsWorker = { WorkerMessageHandler: class {} };'), /does not export/u);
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
`), { static: 1, dynamic: 1, computed: 1, assets: 3, preloads: 0 });
assert.throws(() => probe("import './missing.js'"), /imports missing chunk/u);
assert.throws(() => probe('import(`/assets/A.js`)'), /imports missing chunk/u);
assert.throws(() => probe('new Worker(new URL("" + new URL("lost.worker.js", import.meta.url).href, import.meta.url))'),
  /references missing asset \/assets\/lost\.worker\.js/u);
assert.throws(() => probe('new URL(`Example.wasm`, import.meta.url)'), /references missing asset/u);
assert.throws(() => probe('new URL("missing.woff2", import.meta.url)'), /references missing asset/u);
const preloads = `
  const deps = (indices, self = deps, files = self.cache || (self.cache = [
    "./a.js", "./guide.css?v=2", "https://example.invalid/remote.css"
  ])) => indices.map(index => files[index]);
  export const styles = deps([0, 1, 2]);
  const unrelated = ["./missing.css"];
`;
assert.equal(probe(preloads).preloads, 2);
assert.throws(() => probe(preloads.replace('guide.css', 'Guide.css')), /preloads missing asset \/assets\/Guide\.css/u);
assert.throws(() => probe(preloads.replace('a.js', 'missing.js')), /preloads missing asset \/assets\/missing\.js/u);
assert.throws(() => probe(preloads.replace('[0, 1, 2]', '[0, 3]')), /invalid preload index 3/u);
assert.throws(() => probe(preloads.replace('"./a.js"', '')), /invalid preload index 0/u);

const files = new Set();
for (const file of await readdir('dist', { recursive: true, withFileTypes: true })) {
  if (file.isFile()) files.add('/' + relative('dist', join(file.parentPath, file.name)).split(sep).join('/'));
}
const chunks = [...files].filter(path => /^\/(?:assets|latex\/runtime\/workers)\/[^/]+\.m?js$/u.test(path));
assert(chunks.some(path => parserChunk.test(path)), 'Expected a PDF parser entry in the Vite build.');
const total = { static: 0, dynamic: 0, computed: 0, assets: 0, preloads: 0 };
for (const path of chunks) {
  const counts = check(await readFile('dist' + path, 'utf8'), path, files);
  for (const key of Object.keys(total)) total[key] += counts[key];
}
assert(total.static && total.dynamic, 'Expected static and lazy imports in the Vite build.');
assert(total.assets, 'Expected local asset URLs in the Vite build.');
assert(total.preloads, 'Expected local preload dependencies in the Vite build.');
console.log('Checked', chunks.length, 'chunks and', total.static, 'static and', total.dynamic,
  'dynamic local imports,', total.assets, 'local asset references and', total.preloads, 'preload entries. Skipped',
  total.computed, 'computed imports.');
