// A clean run is useful only if the configured rules see the mistakes we care about.
import assert from 'node:assert/strict';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ESLint } from 'eslint';
import stylelint from 'stylelint';

const quality = '.github/quality';
const lint = new ESLint({ overrideConfigFile: join(quality, 'eslint.config.mjs') });
const [picker] = await lint.lintText(`
  <input type="file" onCancel={reset} />;
  <input type="file" onCancelCapture={reset} />;
  <dialog onCancel={dismiss} />;
  <button onClik={save} />;
`, { filePath: 'src/app/check.jsx' });
assert.deepEqual(picker.messages.map(({ line, ruleId }) => [line, ruleId]), [
  [2, 'dom/no-unknown-property'], [5, 'dom/no-unknown-property'],
]);
const [pipe] = await lint.lintText(`
  import { readFileSync } from 'node:fs';
  import fs from 'node:fs';
  readFileSync(0, 'utf8');
  fs.readFileSync(0);
  readFileSync('fixture.txt');
`, { filePath: '.github/data-checks/fixture.mjs' });
assert.deepEqual(pipe.messages.filter(m => m.ruleId === 'no-restricted-syntax').map(m => m.line), [4, 5]);
const [result] = await lint.lintText(`
  import { test } from '@playwright/test';
  test.only('example', async ({ page }) => {
    page.click('button');
    page.waitForEvent('dialog');
    await page.evaluate(() => document.querySelector('button').click());
  });
`, { filePath: 'tests/browser/example.spec.js' });
assert.deepEqual(result.messages.map(message => message.ruleId), [
  'playwright/no-focused-test', 'no-restricted-syntax', 'playwright/missing-playwright-await',
]);

const [browser] = await lint.lintText(`
  import { test, expect } from '@playwright/test';
  test('transfers', async ({ page }) => {
    const outside = 'Title';
    await page.evaluate(() => outside);
    await page.evaluate(title => document.title === title, outside);
    expect(true).toBe;
    await expect(true).toEqual(true);
    test.slow();
    test.slow();
    expect(true).toBe(true);
    await expect(page.locator('button')).toBeVisible();
  });
`, { filePath: 'tests/browser/transfers.spec.js' });
assert.deepEqual(browser.messages.map(m => [m.line, m.ruleId]), [
  [5, 'playwright/no-unsafe-references'], [7, 'playwright/valid-expect'],
  [8, 'playwright/no-useless-await'], [10, 'playwright/no-duplicate-slow'],
]);

const [nodeTests] = await lint.lintText(`
  import test from 'node:test';
  test.only('one', run);
  test('two', { only: true }, run);
  test('three', { 'only': true }, run);
  test('four', { only: false }, run);
  test('five', run);
  save({ only: true });
`, { filePath: 'tests/fixture.test.mjs' });
assert.deepEqual(nodeTests.messages.map(m => [m.line, m.ruleId]), [
  [3, 'no-restricted-syntax'], [4, 'no-restricted-syntax'], [5, 'no-restricted-syntax'],
]);

const [ime] = await lint.lintText(`
  const unguarded = <input onKeyDown={e => { if (e.key === 'Enter') submit(); }} />;
  const partial = <input onKeyDown={e => { if (e.nativeEvent.isComposing) return; if (e.key === 'Enter') submit(); }} />;
  const cancel = <input onKeyDown={e => { if (e.key === 'Escape') dismiss(); }} />;
  const obsolete = <input onKeyPress={e => { log(e); }} />;
  const guarded = <input onKeyDown={e => {
    if (isCompositionKey(e)) return;
    if (e.key === 'Enter') submit();
    if (e.key === 'Escape') dismiss();
  }} />;
`, { filePath: 'src/example.jsx' });
assert.deepEqual(ime.messages.map(({ line, ruleId, messageId }) => [line, ruleId, messageId]), [
  [2, 'ime-safe-form/require-ime-safe-submit', 'requireImeSafeSubmit'],
  [3, 'ime-safe-form/require-ime-safe-submit', 'requireKeyCode229'],
  [4, 'ime-safe-form/require-ime-safe-key-events', 'requireImeSafeSubmit'],
  [5, 'ime-safe-form/no-keypress-event', 'keypressDeprecated'],
]);

const [effects] = await lint.lintText(`
import { useEffect } from 'react';
export function Demo({ node }) {
  useEffect(() => {
    const timer = setInterval(refresh, 1000);
    const resize = new ResizeObserver(refresh);
    resize.observe(node);
    const visible = new IntersectionObserver(refresh);
    visible.observe(node);
    fetch('/synthetic');
  }, [node]);
  useEffect(() => {
    const timer = setInterval(refresh, 1000);
    const resize = new ResizeObserver(refresh);
    resize.observe(node);
    const visible = new IntersectionObserver(refresh);
    visible.observe(node);
    const controller = new AbortController();
    fetch('/synthetic', { signal: controller.signal });
    return () => { clearInterval(timer); resize.disconnect(); visible.disconnect(); controller.abort(); };
  }, [node]);
}`, { filePath: 'src/Demo.jsx' });
assert.deepEqual(effects.messages.map(({ line, ruleId }) => [line, ruleId]), [
  [5, 'web/no-leaked-interval'],
  [7, 'web/no-leaked-resize-observer'],
  [9, 'web/no-leaked-intersection-observer'],
  [10, 'web/no-leaked-fetch'],
]);

const [logic] = await lint.lintText(`
  import './missing-module-for-fixture.mjs';
  if (ready) start(); else if (ready) retry();
  const list = [2, 1].sort((a, b) => a > b);
  await Promise.all([await request()]);
`, { filePath: 'tools/fixture.mjs' });
assert.deepEqual(logic.messages.map(message => message.ruleId), [
  'n/no-missing-import', 'sonarjs/no-identical-conditions',
  'unicorn/no-boolean-sort-comparator', 'unicorn/no-await-in-promise-methods',
]);

const { results: [css] } = await stylelint.lint({
  configFile: join(process.cwd(), quality, 'stylelint.config.mjs'),
  code: `.a { --ink: red; color: var(--ink); display: grid; }
.b { color: --ink; }
.c { display: grdi; }
.d { color: rbg(1 2 3); }
.e { grid-template-areas: "one one" "two"; }
@media (width > 600px < 400px) { .f { display: grid; } }
//.g { color: red; }
.h { color: var(--unknown); background-color: var(--optional, red); }`,
});
assert.deepEqual(css.warnings.map(({ line, rule }) => [line, rule]).sort(), [
  [2, 'custom-property-no-missing-var-function'],
  [2, 'declaration-property-value-no-unknown'],
  [3, 'declaration-property-value-no-unknown'],
  [4, 'declaration-property-value-no-unknown'],
  [4, 'function-no-unknown'],
  [5, 'named-grid-areas-no-invalid'],
  [6, 'media-query-no-invalid'],
  [7, 'no-invalid-double-slash-comments'],
  [8, 'no-unknown-custom-properties'],
]);

// Keep relative paths so the probe uses the same path matching as project imports.
const dir = await mkdtemp('import-probe-');
try {
  await writeFile(join(dir, 'a.js'), 'import "./b.js"; import "./missing.js";');
  await writeFile(join(dir, 'b.js'), 'import "./a.js";');
  const check = spawnSync(join(quality, 'node_modules/.bin/depcruise'), [
    '-c', join(quality, 'dependency-cruiser.cjs'), '--ignore-known', join(quality, 'existing-cycles.json'),
    '--output-type', 'json', dir,
  ], { encoding: 'utf8', timeout: 30000 });
  if (check.error) throw check.error;
  assert.equal(check.status, 0, check.stderr);
  const { summary } = JSON.parse(check.stdout);
  assert.deepEqual(summary.violations.map(item => item.rule.name).sort(), ['module-cycles', 'resolve-local-imports']);
  const fixture = join(dir, 'controls.jsx');
  await writeFile(fixture, `const good = <><a href="/docs">Guide</a><button type="button">Close</button><th scope="col">Tool</th></>;
const bad = <>
  <button>Close</button>
  <a href="/docs" />
  <a href="#">Guide</a>
  <html lang="zzzzzz" />
  <div aria-activedescendant="item" />
  <video src="demo.mp4" />
  <marquee>Old</marquee>
  <td scope="row">Name</td>
</>;`);
  const controls = spawnSync('node_modules/.bin/oxlint', [
    '-c', join(quality, 'aria.json'), '-f', 'json', fixture,
  ], { encoding: 'utf8', timeout: 30000 });
  if (controls.error) throw controls.error;
  assert.equal(controls.status, 1, controls.stderr);
  const { diagnostics } = JSON.parse(controls.stdout);
  assert.deepEqual(diagnostics.map(({ labels, code }) => [labels[0].span.line, code]).sort(([a], [b]) => a - b), [
    [3, 'react(button-has-type)'],
    [4, 'jsx-a11y(anchor-has-content)'],
    [5, 'jsx-a11y(anchor-is-valid)'],
    [6, 'jsx-a11y(lang)'],
    [7, 'jsx-a11y(aria-activedescendant-has-tabindex)'],
    [8, 'jsx-a11y(media-has-caption)'],
    [9, 'jsx-a11y(no-distracting-elements)'],
    [10, 'jsx-a11y(scope)'],
  ]);
} finally {
  await rm(dir, { recursive: true, force: true });
}
console.log('Confirmed detection of ignored DOM handlers, missing effect cleanup, CSS errors, inaccessible controls, implicit button types, synchronous pipe reads, unsafe IME handlers, unawaited browser actions, focused tests, missing imports and new cycles.');
