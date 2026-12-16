import assert from 'node:assert/strict';
import test from 'node:test';
import { privacyPolicyLabel } from '../../src/app/privacy-policy.js';
import { webLocale, webLocales } from '../../src/app/web-locales.js';
import copy from '../../src/latex/help-menu-copy.json' with { type: 'json' };
import guideCopy from '../../src/latex/latex-editor-tour-copy.json' with { type: 'json' };
import { latexLoadedBuild, latexProblemMetadata, latexProblemReportText } from '../../src/latex/problemReport.js';

const keys = [
  'Command palette', 'Getting started', 'LaTeX quick reference', 'New features',
  'About FellowEra', 'Version {version}', 'Development build', 'Search tools, files, and sections',
  'Project files and folders', 'Find labels and equations', 'Share a project for review',
];

test('every Help locale supplies its menu, search prompt and About labels', () => {
  assert.deepEqual(Object.keys(copy).sort(), webLocales.map(({ id }) => id).sort());
  for (const { id, tag } of webLocales) {
    assert.equal(webLocale(tag).id, id);
    const privacy = privacyPolicyLabel(tag);
    assert.ok(privacy.trim() && privacy.isWellFormed(), id);
    if (id !== 'en') assert.notEqual(privacy, 'Privacy Policy', id);
    assert.deepEqual(Object.keys(copy[id]).sort(), [...keys].sort(), id);
    for (const key of keys) {
      const text = copy[id][key];
      assert.ok(text.trim() && text.isWellFormed(), id + ' ' + key);
      assert.deepEqual(text.match(/\{[a-z]+\}/gu), key.match(/\{[a-z]+\}/gu), id + ' ' + key);
    }
  }
  for (const locale of ['ar', 'fa', 'he', 'ur']) {
    assert.match(copy[locale]['Version {version}'], /\u2066\{version\}\u2069/u);
  }
});

test('About and the issue report identify the loaded immutable asset', () => {
  const url = 'https://fellowera.com/assets/latex-CdYo3gJd.js?retained=1';
  const build = latexLoadedBuild(url);
  assert.equal(build, 'latex-CdYo3gJd');
  assert.equal(latexLoadedBuild('http://localhost:42979/src/latex/problemReport.js'), 'development');
  assert.equal(latexLoadedBuild('https://fellowera.com/version.json'), 'development');
  assert.equal(latexLoadedBuild('https://fellowera.com/latex-pilot/assets/latex-DX68hEPr.js'), 'latex-DX68hEPr');
  const metadata = latexProblemMetadata({ stage: 'workbench', code: 'LTX-000' }, 'Chrome/156.0.0.0', url);
  assert.deepEqual(JSON.parse(latexProblemReportText(metadata)),
    { build, browser: 'Chromium 156', stage: 'workbench', code: 'LTX-000' });
});

test('every editor tour locale has all four steps, actions and narrow fallback copy', () => {
  const steps = ['source', 'compile', 'sync', 'layout'];
  const expected = ['title', 'progress', 'start', 'next', 'finish', 'skip', ...steps.flatMap(step => [step + 'Title', step + 'Body']),
    ...['source', 'sync', 'layout'].map(step => step + 'Compact')].sort();
  assert.deepEqual(Object.keys(guideCopy).sort(), webLocales.map(({ id }) => id).sort());
  for (const { id } of webLocales) {
    const copy = guideCopy[id];
    assert.deepEqual(Object.keys(copy).sort(), expected, id);
    for (const key of expected) {
      assert.ok(copy[key].trim() && copy[key].isWellFormed(), id + ' ' + key);
      assert.deepEqual((copy[key].match(/\{[a-z]+\}/gu) ?? []).sort(), key === 'progress' ? ['{step}', '{total}'] : []);
    }
  }
});
