// Fail invalid hook calls everywhere. Report existing dependency warnings and
// block newly introduced ones without forcing a remount of stateful editors.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { relative } from 'node:path';
import process from 'node:process';
import { ESLint } from 'eslint';
import hooks from 'eslint-plugin-react-hooks';

const paths = ['src/**/*.jsx', 'src/**/use[A-Z]*.js'];
const lint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: [{
    files: paths,
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { 'react-hooks': hooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'warn' },
  }],
});

const [probe] = await lint.lintText(`
  function Picker({ locale, enabled }) {
    if (enabled) useState(null);
    useEffect(() => { document.title = locale; }, []);
  }
`, { filePath: 'src/Picker.jsx' });
assert.deepEqual(probe.messages.map(item => item.ruleId), ['react-hooks/rules-of-hooks', 'react-hooks/exhaustive-deps']);

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
function comparisonBase() {
  if (process.env.GITHUB_ACTIONS !== 'true') return 'HEAD';
  const before = process.env.STRATA_HOOK_BASE;
  if (!before || /^0{40}$/u.test(before)) {
    // A pull request runs on a merge commit whose first parent is the base.
    // A new repository can have only a root commit.
    return git('rev-list', '--parents', '-1', 'HEAD').trim().split(' ')[1] ?? 'HEAD';
  }
  assert.match(before, /^[a-f0-9]{40}$/u);
  // A multi-commit push can begin outside the two-commit checkout. Fetch
  // just the previous tip, never silently move the comparison forward.
  if (spawnSync('git', ['cat-file', '-e', before + '^{commit}']).status !== 0) {
    git('fetch', '--no-tags', '--no-write-fetch-head', '--depth=1', 'origin', before);
  }
  return before;
}
const base = comparisonBase();
console.log('React hook comparison base', base);
const changed = new Set(git('diff', '--name-only', '--no-renames', '-z', base, '--', 'src').split('\0'));
const previous = new Set(git('ls-tree', '-r', '--name-only', '-z', base, '--', 'src').split('\0'));

// A shorter list after a fix changes the diagnostic wording. Compare individual
// names so fixing one dependency cannot hide a different missing one.
function warningKeys({ message }) {
  const hook = /^React Hook (\w+) has (?:a )?missing dependenc(?:y|ies): (.+?)\. /u.exec(message);
  // A moved useMemo/useEffect changes the reported line even when the dependency is unchanged.
  if (!hook) return [message.replace(/ Hook \(at line \d+\) change on every render/u, ' Hook change on every render')];
  const names = [...hook[2].matchAll(/'([^']+)'/gu)].map(match => hook[1] + ':' + match[1]);
  return names.length ? names : [message];
}

function newWarnings(messages, prior) {
  const remaining = prior.filter(item => item.severity === 1).flatMap(warningKeys);
  return messages.filter(item => {
    if (item.severity !== 1) return false;
    let added = false;
    for (const key of warningKeys(item)) {
      const match = remaining.indexOf(key);
      if (match < 0) added = true;
      else remaining.splice(match, 1);
    }
    return added;
  });
}

assert.deepEqual(newWarnings([...probe.messages, ...probe.messages], probe.messages), [probe.messages[1]]);
const prior = [{ severity: 1, message: "React Hook useEffect has missing dependencies: 'uiLocale' and 'locale'. Either include them." }];
assert.deepEqual(newWarnings(probe.messages, prior), []);
const unstable = (line, hook = 'useMemo') => ({
  severity: 1,
  message: "The 'items' logical expression could make the dependencies of " + hook +
    ' Hook (at line ' + line + ') change on every render.',
});
assert.deepEqual(newWarnings([unstable(12)], [unstable(10)]), []);
assert.deepEqual(newWarnings([unstable(12), unstable(13)], [unstable(10)]), [unstable(13)]);
assert.deepEqual(newWarnings([unstable(12, 'useLayoutEffect')], [unstable(10)]), [unstable(12, 'useLayoutEffect')]);
const results = await lint.lintFiles(paths);
let added = 0;
let errors = 0;
let warnings = 0;
for (const result of results) {
  const file = relative(process.cwd(), result.filePath);
  errors += result.errorCount;
  warnings += result.warningCount;
  if (!result.warningCount || (previous.has(file) && !changed.has(file))) continue;
  const old = previous.has(file)
    ? (await lint.lintText(git('cat-file', 'blob', base + ':' + file), { filePath: file }))[0].messages
    : [];
  for (const item of newWarnings(result.messages, old)) {
    added++;
    if (process.env.GITHUB_ACTIONS && /^src\/[a-zA-Z0-9_./-]+\.jsx?$/.test(file) && Number.isInteger(item.line)) {
      console.error(`::warning file=${file},line=${item.line},title=FellowEra quality::New hook dependency warning`);
    }
    console.error('New hook dependency warning', file, item.line, item.message);
  }
}
console.log((await lint.loadFormatter('stylish')).format(results));
console.log('React hooks', { files: results.length, errors, warnings, added });
if (errors || added) process.exitCode = 1;
