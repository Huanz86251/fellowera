import assert from 'node:assert/strict';
import test from 'node:test';
import { sourceImageRenamePlan } from '../../src/latex/sourceImageRename.js';

const main = 'paper/main.tex';
const sourcePath = 'paper/chapters/results.tex';
const assetDirectory = 'paper/figures/';
const companionSource = 'paper/chapters/supplement.tex';
const conflict = { code: 'source-image-history-conflict' };
const invalid = { code: 'source-image-rename-invalid' };
const taken = { code: 'source-image-rename-taken' };

function fixture({ name = 'survey.png', companion, extensionless = false, extra = '', command = 'includegraphics', files = {}, folders = [] } = {}) {
  const path = assetDirectory + name;
  const reference = companion ? assetDirectory + companion : path;
  const members = companion ? [path, reference] : [path];
  const compilerPath = reference.slice('paper/'.length);
  const relative = extensionless ? compilerPath.replace(/\.[^.]+$/u, '') : compilerPath;
  const label = 'fig:' + name.slice(0, name.lastIndexOf('.'));
  const source = ['\u4e0a\u4e00\u6bb5\u3002', '\\begin{figure}[h]', '  \\centering',
    `  \\${command}[width=0.8\\linewidth]{${relative}}`, '  \\caption{Keep this text.}', `  \\label{${label}}`,
    '\\end{figure}', `See \\ref{${label}}.`, ''].join('\r\n') + extra;
  const from = source.indexOf('{' + relative + '}') + 1;
  const argument = { from, to: from + relative.length };
  const assets = Object.fromEntries(members.map((member, index) => [member, Uint8Array.of(index, 19, 231)]));
  const baseline = Object.fromEntries(Object.entries(assets).map(([member, bytes]) => [member, Uint8Array.from(bytes)]));
  const project = { main, folders, files: { [main]: '\\documentclass{article}\n', [sourcePath]: source, ...assets, ...files } };
  const asset = { path, reference, relative, members, label, argument };
  const rename = (newName, options = {}) => sourceImageRenamePlan(project, sourcePath, asset, options.baseline ?? baseline,
    options.argument ?? argument, newName);
  return { project, asset, argument, source, baseline, rename };
}

test('renames only the tracked CRLF argument and preserves the figure label, caption and bytes', () => {
  const f = fixture({ extra: '% \\includegraphics{figures/survey.png}\r\n' });
  const plan = f.rename('renamed_map.png', { baseline: new Map(Object.entries(f.baseline)) });
  const destination = assetDirectory + 'renamed_map.png';
  assert.deepEqual(plan.removals, [f.asset.path]);
  assert.deepEqual(plan.additions, { [destination]: f.baseline[f.asset.path] });
  assert.deepEqual(plan.patch, { ...f.argument, insert: 'figures/renamed_map.png' });
  assert.deepEqual(plan.asset, { ...f.asset, path: destination, reference: destination, members: [destination],
    relative: plan.patch.insert, argument: { from: f.argument.from, to: f.argument.from + plan.patch.insert.length } });
  const edited = f.source.slice(0, plan.patch.from) + plan.patch.insert + f.source.slice(plan.patch.to);
  assert.equal(edited, f.source.replace('figures/survey.png', 'figures/renamed_map.png'));
  assert.ok(edited.includes('\\caption{Keep this text.}\r\n  \\label{fig:survey}'));
  assert.ok(edited.includes('See \\ref{fig:survey}.'));
  assert.ok(Object.hasOwn(f.project.files, f.asset.path));
  assert.ok(!Object.hasOwn(f.project.files, destination));
  assert.equal(f.rename('survey.png'), null);
});

test('renames SVG originals and same-stem or rendered PNG companions atomically', async t => {
  for (const [companion, next] of [
    ['survey.png', 'bounded.png'], ['survey-render.png', 'bounded-render.png'], ['survey-render-2.png', 'bounded-render-2.png'],
    ['survey.a-render-2.png', 'bounded-render-2.png'],
  ]) {
    await t.test(companion, () => {
      const f = fixture({ name: (companion.startsWith('survey.a') ? 'survey.a' : 'survey') + '.SVG', companion });
      const plan = f.rename('bounded.SVG');
      const [original, rendered] = [assetDirectory + 'bounded.SVG', assetDirectory + next];
      assert.deepEqual(plan.removals, f.asset.members);
      assert.deepEqual(plan.additions, { [original]: f.baseline[f.asset.path], [rendered]: f.baseline[f.asset.reference] });
      assert.deepEqual(plan.asset.members, [original, rendered]);
      assert.equal(plan.asset.path, original);
      assert.equal(plan.asset.reference, rendered);
      assert.equal(plan.asset.label, f.asset.label);
      assert.equal(plan.patch.insert, 'figures/' + next);
    });
  }
});

test('checks rename names, casefolded paths, explicit or implicit folders and the companion destination', () => {
  const f = fixture();
  for (const name of ['../outside.png', 'nested/file', 'different.jpg', 'bad\\path', 'bad%name', 'bad.name', 'bad name', '\u212a']) {
    assert.throws(() => f.rename(name), invalid);
  }
  assert.throws(() => fixture({ files: { [assetDirectory + 'NEW.PNG']: Uint8Array.of(4) } }).rename('new'), taken);
  assert.throws(() => fixture({ folders: [assetDirectory + 'New.png'] }).rename('new.png'), taken);
  assert.throws(() => fixture({ files: { [assetDirectory + 'New.png/keep.tex']: 'keep' } }).rename('new'), taken);
  const pair = fixture({ name: 'survey.svg', companion: 'survey-render-2.png',
    files: { [assetDirectory + 'NEW-RENDER-2.PNG']: Uint8Array.of(4) } });
  assert.throws(() => pair.rename('new.svg'), taken);
  assert.ok(pair.asset.members.every(path => Object.hasOwn(pair.project.files, path)));
});

test('refuses a stale argument, changed companion bytes or replacement of the graphics command', () => {
  const f = fixture({ name: 'survey.svg', companion: 'survey-render.png' });
  assert.throws(() => f.rename('new.svg', { argument: { from: f.argument.from + 1, to: f.argument.to + 1 } }), conflict);
  f.project.files[f.asset.reference] = Uint8Array.of(1, 19, 230);
  assert.throws(() => f.rename('new.svg'), conflict);
  assert.throws(() => fixture({ command: 'caption' }).rename('new.png'), conflict);
});

test('refuses literal aliases in this source or another source without rejecting unrelated qualified paths', () => {
  for (const code of [
    '\\includegraphics{figures/survey.png}', '\\includegraphics{figures/survey}',
    '\\includegraphics*[angle={90}]\r\n{./figures/survey}', '\\includegraphics{../figures/survey.png}',
    '\\graphicspath{{figures/}}\n\\includegraphics{survey}', '\\includegraphics{\\detokenize{survey}}',
    '\\def\\figurePath{figures/survey.png}',
  ]) {
    assert.throws(() => fixture({ files: { [companionSource]: code } }).rename('new'), conflict);
  }
  assert.throws(() => fixture({ extra: '\\includegraphics{figures/survey.png}' }).rename('new'), conflict);
  assert.throws(() => fixture({ name: 'survey.svg', companion: 'survey-render.png',
    files: { [companionSource]: '\\includesvg{figures/survey}' } }).rename('new'), conflict);
  assert.throws(() => fixture({ name: 'survey.svg', companion: 'survey-render.png',
    files: { [companionSource]: '\\includegraphics{figures/survey-render}' } }).rename('new'), conflict);
  assert.ok(fixture({ files: { [companionSource]: '\\includegraphics{archive/survey.png}' } }).rename('new'));
});

test('keeps an extensionless argument only when both the old and new compiler target are unambiguous', () => {
  assert.equal(fixture({ extensionless: true }).rename('new.png').patch.insert, 'figures/new');
  assert.throws(() => fixture({ extensionless: true, files: { [assetDirectory + 'survey.pdf']: Uint8Array.of(4) } }).rename('new'), conflict);
  assert.throws(() => fixture({ extensionless: true, files: { [assetDirectory + 'new.pdf']: Uint8Array.of(4) } }).rename('new'), taken);
  assert.ok(fixture({ files: { [assetDirectory + 'new.pdf']: Uint8Array.of(4) } }).rename('new'));
});
