// Keep the tutorial's tokens separate from the editor, including its inline
// workbench sheet. A declaration in guide.css cannot style a running editor.
import assert from 'node:assert/strict';
import { glob, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from '@babel/parser';
import stylelint from 'stylelint';
import config from './stylelint.config.mjs';

const properties = new Set();
function record(node) {
  if (node?.type === 'StringLiteral' && /^--[\w-]+$/u.test(node.value)) properties.add(node.value);
}
function visit(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) return node.forEach(visit);
  if (node.type === 'ObjectProperty') record(node.key);
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' &&
      node.callee.property.name === 'setProperty') record(node.arguments[0]);
  for (const key in node) if (key !== 'loc' && key !== 'extra') visit(node[key]);
}
function collect(source) {
  if (/['"]--/u.test(source)) visit(parse(source, { sourceType: 'module', plugins: ['jsx'], attachComment: false }).program);
}
collect(`const style = { '--size': 1 }; element.style.setProperty('--tint', 'red');
  element.style.getPropertyValue('--read-only'); const example = "el.setProperty('--example', 1)";`);
assert.deepEqual([...properties], ['--size', '--tint']);
properties.clear();

for await (const file of glob('src/**/*.{js,jsx,mjs}')) collect(await readFile(file, 'utf8'));
// The PDF text layer receives its font height from the installed PDF.js runtime.
collect(await readFile(new URL(import.meta.resolve('pdfjs-dist')), 'utf8'));
assert(properties.has('--font-height') && properties.has('--reading-font'));

const folder = await mkdtemp(join(tmpdir(), 'stylelint-properties-'));
try {
  const runtime = join(folder, 'runtime.css');
  await writeFile(runtime, ':root {\n' + [...properties].map(name => name + ': initial;').join('\n') + '\n}');
  const app = 'src/**/*.css';
  const scopes = [
    { files: app, config: { ...config, referenceFiles: [app, runtime] } },
    { files: 'public/learn/**/*.css', config },
  ];
  for (const scope of scopes) {
    const result = await stylelint.lint({ ...scope, formatter: 'string' });
    if (result.report) process.stderr.write(result.report);
    if (result.errored) process.exitCode = 1;
    console.log('Stylelint checked', result.results.length, 'files in', scope.files);
  }
} finally {
  await rm(folder, { recursive: true, force: true });
}
