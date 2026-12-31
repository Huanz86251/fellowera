// Discover the requested specs once per configuration. Never run a command from the registry.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { RegExpParser } from '@eslint-community/regexpp';

const parser = new RegExpParser();

function inspect({ id, files, pattern, inverted, minimum }, catalog) {
  const problems = [];
  for (const file of files) {
    if (!catalog.has(file)) problems.push(id + ' did not discover ' + file);
  }
  const titles = files.flatMap(file => catalog.get(file) ?? []);
  // Playwright applies plain --grep arguments case-insensitively. Splitting on
  // every pipe would break nested expressions such as (?:RGB|grayscale).
  const alternatives = parser.parsePattern(pattern).alternatives;
  for (const { raw } of alternatives) {
    const part = new RegExp(raw, 'i');
    if (!raw || !titles.some(title => part.test(title))) problems.push(id + ' has no match for "' + raw + '"');
  }
  const entire = new RegExp(pattern, 'i');
  const count = titles.filter(title => entire.test(title) !== inverted).length;
  if (count < minimum) problems.push(id + ' selects ' + count + ' tests, requires ' + minimum);
  return problems;
}

const example = { id: 'sample', files: ['a'], pattern: 'open (?:small|large)|save', inverted: false, minimum: 2 };
const fixtures = new Map([['a', ['Open small', 'Open large', 'Save', 'Close']], ['b', ['Removed']]]);
assert.deepEqual(inspect(example, fixtures), []);
assert.deepEqual(inspect({ ...example, inverted: true, minimum: 1 }, fixtures), []);
assert.deepEqual(inspect({ ...example, pattern: 'open|removed' }, fixtures), ['sample has no match for "removed"']);
assert.deepEqual(inspect({ ...example, inverted: true }, fixtures), ['sample selects 1 tests, requires 2']);
assert(inspect({ ...example, files: ['a', 'missing'] }, fixtures).length);

const configs = new Map([
  ['playwright.config.js', 'tests/browser/'],
  ['tests/latex/playwright.config.js', 'tests/latex/'],
]);
const { checks } = JSON.parse(readFileSync('harness/checks.json', 'utf8'));
const groups = new Map();
for (const { id, command, minimum_tests } of checks) {
  const index = command.findIndex(arg => arg === '--grep' || arg === '--grep-invert');
  if (index < 0) continue;
  assert.deepEqual(command.slice(0, 3), ['node', 'node_modules/@playwright/test/cli.js', 'test'], id);
  const config = command.includes('--config') ? command[command.indexOf('--config') + 1] : 'playwright.config.js';
  assert(configs.has(config), 'Unsupported Playwright configuration in ' + id);
  const root = configs.get(config);
  const paths = command.filter(arg => arg.endsWith('.spec.js'));
  const files = paths.map(path => path.startsWith(root) ? path.slice(root.length) : path);
  assert(files.length && files.every(file => /^[\w][\w-]*\.spec\.js$/u.test(file)), 'Expected named specs in ' + id);
  const pattern = command[index + 1];
  assert(pattern && !pattern.startsWith('/'), 'Expected a plain grep pattern in ' + id);
  if (!groups.has(config)) groups.set(config, []);
  groups.get(config).push({ id, files, pattern, inverted: command[index] === '--grep-invert', minimum: minimum_tests ?? 1 });
}

function titles(suite, parents = []) {
  const path = [...parents, suite.title];
  return [
    // --list reports every result as skipped. Only expectedStatus identifies
    // a skip declared at discovery time.
    ...suite.specs.filter(spec => spec.tests.some(test => test.expectedStatus !== 'skipped'))
      .map(spec => [...path, spec.title, ...spec.tags].join(' ')),
    ...(suite.suites ?? []).flatMap(child => titles(child, path)),
  ];
}

const sampleSpec = (title, expectedStatus) => ({ title, tags: [], tests: [{ status: 'skipped', expectedStatus }] });
assert.deepEqual(titles({ title: 'Demo', specs: [sampleSpec('run', 'passed'), sampleSpec('omit', 'skipped')] }), ['Demo run']);

const errors = [];
assert(groups.size, 'No Playwright filters discovered');
for (const [config, filters] of groups) {
  const specs = new Set(filters.flatMap(filter => filter.files));
  const paths = Array.from(specs, file => configs.get(config) + file);
  const report = JSON.parse(execFileSync(process.execPath, [
    'node_modules/@playwright/test/cli.js', 'test', '--list', '--reporter=json', '--config', config, ...paths,
  ], {
    env: { ...process.env, STRATA_LATEX_ACCOUNT_PREVIEW: '1', STRATA_PUBLIC_RELEASE: '0' },
    encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 120_000,
  }));
  assert.deepEqual(report.errors, []);
  const catalog = new Map(report.suites.map(suite => [suite.file, titles(suite)]));
  for (const filter of filters) errors.push(...inspect(filter, catalog));
  console.log(config, filters.length, 'harness filters checked across', specs.size, 'specs');
}
if (errors.length) throw new Error(errors.join('\n'));
