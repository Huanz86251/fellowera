import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { latexPackageReportFilename } from '../src/app/web-locales.js';
import { renderPackageCompatibility, summarizePackageCompatibility } from '../tools/render-latex-package-compatibility.mjs';

const revision = 'ab641242c1f7deabbfd88ed8e8aac5c20968b90c';
const sample = (engine, name, result = 'pdf') => ({ engine, kind: 'package', name, result });
const cases = [sample('pdflatex', 'caption'), sample('pdflatex', 'minted', 'requires-shell-escape'),
  sample('xelatex', 'fontspec'), sample('xelatex', 'unicode-math'),
  { ...sample('xelatex', 'ctexbeamer'), kind: 'class', projectCjkFont: true },
  { ...sample('xelatex', 'xeCJK'), kind: 'regression', projectCjkFont: true }];
const pages = [
  ['en', 'en', 'latex-package-compatibility.html', 'Supported LaTeX packages'],
  ['zh', 'zh-CN', 'latex-package-compatibility-zh.html', '支持的 LaTeX 宏包'],
  ['zh-hant', 'zh-Hant', 'latex-package-compatibility-zh-hant.html', '支援的 LaTeX 巨集套件'],
  ['de', 'de', 'latex-package-compatibility-de.html', 'Unterstützte LaTeX-Pakete'],
  ['fr', 'fr', 'latex-package-compatibility-fr.html', 'Paquets LaTeX pris en charge'],
  ['ja', 'ja', 'latex-package-compatibility-ja.html', '対応 LaTeX パッケージ'],
  ['es-es', 'es-ES', 'latex-package-compatibility-es-es.html', 'Paquetes de LaTeX compatibles'],
  ['pt-br', 'pt-BR', 'latex-package-compatibility-pt-br.html', 'Pacotes LaTeX compatíveis'],
];

function fixture() {
  const outcomes = [
    { outcome: 'rendered-pdf', pdf: { pages: 1, bytes: 4201 } },
    { outcome: 'expected-shell-restriction' },
    { status: 'Compile failed', diagnostics: 'A private-looking trace /home/example.' },
    { outcome: 'rendered-pdf', engine: 'lualatex', pdf: { pages: 1, bytes: 4201 } },
    { outcome: 'rendered-pdf', pdf: { pages: 1, bytes: 3850 } },
    { outcome: 'rendered-pdf', pdf: { pages: 1, bytes: 3972 } },
  ];
  const specs = cases.map(({ engine, kind, name, result }, index) => ({
    title: [engine, kind, name].join(' '),
    tests: [{ status: index === 2 ? 'unexpected' : 'expected', expectedStatus: 'passed', results: [{
      status: index === 2 ? 'failed' : 'passed',
      attachments: [{ name: 'package-compatibility', contentType: 'application/json', body: Buffer.from(JSON.stringify({
        engine, kind, name, expected: result, ...outcomes[index],
      })).toString('base64') }],
    }] }],
  }));
  return { stats: { startTime: '2026-12-06T16:18:59Z' }, suites: [{ suites: [{ specs }] }] };
}

test('publishes only verified evidence from the exact case and records failed compilation', () => {
  const report = summarizePackageCompatibility(fixture(), cases, revision);
  assert.deepEqual(report.rows.map(({ outcome }) => outcome), ['pdf', 'shell', 'failed', 'pending', 'pdf', 'pdf']);
  const english = renderPackageCompatibility(report, 'en');
  assert.match(english, /Sample did not compile/);
  assert.match(english, /Requires an external program/);
  assert.match(english, /Tested build <code>ab641242<\/code>/);
  for (const [locale] of pages) {
    const html = renderPackageCompatibility(report, locale);
    assert.match(html, /<code>ctexbeamer<\/code>[^\n]+class="pdf"[^\n]+Noto[- ]CJK[^\n]+fontset=none/u);
    assert.doesNotMatch(html, /<code>caption<\/code>[^\n]+Noto[- ]CJK/u);
    assert.match(html, /<code>xeCJK<\/code>[^\n]+class="pdf"[^\n]+Noto[- ]CJK/u);
    assert.doesNotMatch(html, /<code>xeCJK<\/code>[^\n]+fontset=none/u);
    assert.doesNotMatch(html, /\/home\/example|Private-looking trace/i);
    if (locale !== 'en') {
      assert.doesNotMatch(html, />\s*(?:PDF verified|Requires an external program|Sample did not compile|Not yet verified|undefined)</u);
    }
  }
  assert.match(renderPackageCompatibility(report, 'zh-hant'), /<html lang="zh-Hant">/);
});

test('rejects partial, skipped and swapped case lists before generating pages', () => {
  const report = fixture();
  assert.throws(() => summarizePackageCompatibility(report, cases.slice(0, 2), revision), /complete compatibility matrix/);
  const specs = report.suites[0].suites[0].specs;
  const originalTitle = specs[0].title;
  specs[0].title = 'pdflatex package absentsample';
  assert.throws(() => summarizePackageCompatibility(report, cases, revision), /Unexpected compatibility case/);
  specs[0].title = originalTitle;
  specs[0].tests[0].results[0].status = 'interrupted';
  assert.throws(() => summarizePackageCompatibility(report, cases, revision), /Finish the browser matrix/);
});

test('publishes reciprocal language links and the exact tested build for each report', () => {
  const report = summarizePackageCompatibility(fixture(), cases, revision);
  const site = 'https://fellowera.com/';
  for (const [locale, language, path, title] of pages) {
    const html = renderPackageCompatibility(report, locale);
    assert.equal(latexPackageReportFilename(language), path);
    assert.ok(html.includes(`<html lang="${language}">`));
    assert.ok(html.includes(`<h1>${title}</h1>`));
    assert.ok(html.includes(`<link rel="canonical" href="${site}${path}">`));
    assert.ok(html.includes(`<meta name="fellowera-tested-build" content="${revision}">`));
    const summary = html.match(/<meta name="description" content="([^"]+)">/u)?.[1];
    assert.ok(summary && html.includes(`<p>${summary}</p>`), path);
    for (const word of ['.sty', '.cls', 'pdfLaTeX', 'XeLaTeX', 'LuaLaTeX']) assert.ok(summary.includes(word), path);
    assert.ok(html.indexOf('id="catalog-name"') < html.indexOf('<details>'), path);
    for (const [, alternateLanguage, alternatePath] of pages) {
      assert.ok(html.includes(`<link rel="alternate" hreflang="${alternateLanguage}" href="${site}${alternatePath}">`));
    }
    assert.ok(html.includes(`<link rel="alternate" hreflang="x-default" href="${site}${pages[0][2]}">`));
  }
  assert.equal(latexPackageReportFilename('es-AR'), pages[0][2]);
  assert.equal(latexPackageReportFilename('pt-PT'), pages[0][2]);
});

test('ships each localized Help destination with the same published engine results', async () => {
  const rendered = await Promise.all(pages.map(([, , path]) =>
    readFile(new URL('../public/' + path, import.meta.url), 'utf8')));
  function results(html) {
    const sections = html.matchAll(/<section aria-labelledby="([^"]+)">([\s\S]*?)<\/section>/gu);
    return Array.from(sections, ([, engine, table]) => {
      const rows = table.matchAll(/<code>([^<]+)<\/code><\/th><td>[^<]+<\/td><td><span class="([^"]+)">/gu);
      return [engine, Array.from(rows, ([, name, outcome]) => [name, outcome])];
    });
  }
  const baseline = results(rendered[0]);
  assert.deepEqual(baseline.map(([engine]) => engine), ['pdflatex', 'xelatex', 'lualatex']);
  assert.ok(baseline.every(([, rows]) => rows.length > 0));
  for (const [index, [locale, tag, path, title]] of pages.entries()) {
    const html = rendered[index];
    assert.deepEqual(results(html), baseline, path);
    for (const pattern of [/<meta name="fellowera-tested-build" content="([0-9a-f]{40})">/u, /<time datetime="([^"]+)">/u]) {
      assert.ok(rendered[0].match(pattern)?.[1]);
      assert.equal(html.match(pattern)?.[1], rendered[0].match(pattern)[1], path);
    }
    assert.ok(html.includes(`<html lang="${tag}">`));
    assert.ok(html.includes(`<h1>${title}</h1>`));
    assert.ok(html.includes(`<a href="./latex/?lang=${locale}">`));
    for (const [other, language, destination] of pages) {
      assert.ok(html.includes(`<link rel="alternate" hreflang="${language}" href="https://fellowera.com/${destination}">`));
      if (other !== locale) assert.ok(html.includes(`<a href="./${destination}" lang="${language}" hreflang="${language}">`));
    }
  }
});
