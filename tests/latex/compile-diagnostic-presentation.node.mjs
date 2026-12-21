import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { transformSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { webCopyWithMessages } from '../../src/app/tool-copy.js';
import { webLocales } from '../../src/app/web-locales.js';
import { compileDiagnosticQuestion, compileDiagnosticTranslator, describeCompileDiagnostic } from '../../src/latex/diagnosticPresentation.js';
import { diagnostics, missingCompilePackage } from '../../src/latex/diagnostics.js';
import { diagnosticGuidance, diagnosticSubject, missingGraphicRepair } from '../../src/latex/diagnosticRepairs.js';
import { compileEnvironmentStart, compileRunawayBrace, compileRunawayStart, runawayOpening, textUnderscoreError } from '../../src/latex/diagnosticSourceDetails.js';
import copy from '../../src/latex/compile-diagnostic-copy.json' with { type: 'json' };

function english(chinese, label, values) {
  return label.replace(/\{([a-z]+)\}/gu, (token, key) => values?.[key] ?? token);
}

async function workbenchMessages(locale) {
  const path = new URL('../../src/app/locales/' + locale + '.json', import.meta.url);
  const { messages } = await webCopyWithMessages(locale, JSON.parse(await readFile(path, 'utf8')));
  return messages;
}

test('the external question includes only the displayed diagnostic context', () => {
  const issue = {
    severity: 'error', path: 'appendices/part.tex', line: 3, hint: 'command',
    message: 'NATIVE_PRIVATE_LOG', compileExcerpt: 'PRIVATE_SOURCE_EXCERPT',
  };
  const context = describeCompileDiagnostic(issue, '\\pvalue', 'pdfLaTeX', english);
  const question = compileDiagnosticQuestion(context, english);
  assert.match(question, /^What caused this LaTeX diagnostic, and how can I fix it\?/u);
  for (const detail of ['Undefined command', '\\pvalue', 'appendices/part.tex', 'Line 3', 'pdfLaTeX']) {
    assert.ok(question.includes(detail), detail);
  }
  assert.doesNotMatch(question, /NATIVE_PRIVATE_LOG|PRIVATE_SOURCE_EXCERPT/u);
});

test('localized cards compose numeric labels, generic diagnostics and the bounded question', () => {
  const ar = compileDiagnosticTranslator('ar', (_zh, en, values) => en === 'Line {line}' ? 'السطر ' + values.line : en);
  const warning = describeCompileDiagnostic({ severity: 'warning', path: 'main.tex', line: 4 }, null, 'LuaLaTeX', ar, () => '٤');
  assert.equal(warning.title, copy.ar['Compile warning']);
  assert.equal(warning.line, 'السطر ٤');
  assert.equal(warning.guidance, copy.ar['Open the original compile log for details.']);
  assert.ok(compileDiagnosticQuestion(warning, ar).startsWith(copy.ar['What caused this LaTeX diagnostic, and how can I fix it?']));
});

test('all workbench locales supply every additional diagnostic key', () => {
  const keys = Object.keys(copy.en).sort();
  assert.deepEqual(Object.keys(copy).sort(), webLocales.map(({ id }) => id).sort());
  assert.equal(keys.length, 34);
  for (const { id, tag } of webLocales) {
    assert.deepEqual(Object.keys(copy[id]).sort(), keys);
    const translated = compileDiagnosticTranslator(tag, () => assert.fail('Unexpected untranslated diagnostic'));
    for (const key of keys) assert.equal(translated('', key), copy[id][key]);
  }
});


test('derives actionable syntax explanations and corroborates both authored environment locations', () => {
  const project = { main: 'main.tex', engine: 'pdflatex', files: {
    'main.tex': String.raw`\begin{document}
\begin{itemize}
  \item An example.
\end{document}
`,
  } };
  const log = String.raw`./main.tex:4: LaTeX Error: \begin{itemize} on input line 2 ended by \end{docume
nt}.

See the LaTeX manual or LaTeX Companion for explanation.
l.4 \end{document}`;
  const [issue] = diagnostics({ success: false, log }, project);
  assert.equal(issue.hint, 'environment-mismatch');
  assert.equal(issue.line, 4);
  assert.deepEqual(compileEnvironmentStart(issue, project.files), { path: 'main.tex', line: 2 });
  assert.equal(compileEnvironmentStart(issue, { 'main.tex': '% current source\n' + project.files['main.tex'] }), null);
  for (const [locale, summary] of [['zh', '环境的开始和结束不配对'], ['ja', '環境の開始と終了が一致しません']]) {
    const description = describeCompileDiagnostic(issue, null, 'pdfLaTeX', compileDiagnosticTranslator(locale, english));
    assert.equal(description.title, summary);
    assert.match(description.guidance, /\\begin.*\\end/u);
  }
});

test('underscores require a real native context and an authored token outside math', () => {
  const project = { main: 'main.tex', engine: 'pdflatex', files: { 'main.tex': 'The file my_data.csv' } };
  const result = { success: false, log: './main.tex:1: Missing $ inserted.\n<inserted text>\n                $\nl.1 The file my_\n                    data.csv' };
  const [hinted] = diagnostics(result, project);
  assert.equal(hinted.hint, 'text-underscore');
  const [generic] = diagnostics({ success: false, log: './main.tex:1: Missing $ inserted.' }, project);
  assert.equal(generic.hint, null);
  assert.equal(textUnderscoreError(hinted, { 'main.tex': 'Math $x_i$.' }, 'Math $x_'), false);
  assert.equal(textUnderscoreError(hinted, { 'main.tex': String.raw`Escaped \_` }, String.raw`Escaped \_`), false);
});

test('preserves native text and only links corroborated source and package clues', () => {
  const messages = [
    ['text-ampersand', 'Misplaced alignment tab character &.'],
    ['extra-brace', "Too many }'s."],
  ];
  const project = { main: 'main.tex', engine: 'pdflatex', files: { 'main.tex': String.raw`Broken \textbf{argument` } };
  for (const [hint, message] of messages) {
    const [issue] = diagnostics({ success: false, log: './main.tex:1: ' + message }, project);
    assert.equal(issue.hint, hint);
    assert.equal(issue.message, message);
  }
  const unclosed = { severity: 'error', message: String.raw`File ended while scanning use of \textbf .` };
  assert.deepEqual(compileRunawayStart(unclosed, project.files), { path: 'main.tex', line: 1 });
  assert.equal(compileRunawayStart(unclosed, { ...project.files, 'other.tex': 'Other source' }), null);
  assert.equal(compileRunawayStart(unclosed, { 'main.tex': 'Plain text' }), null);
  assert.equal(missingCompilePackage({ severity: 'error', message: "File 'amsmaht.sty' not found." }), 'amsmaht.sty');
  assert.equal(missingCompilePackage({ severity: 'error', message: "File 'picture.png' not found." }), null);
});

test('previews only a corroborated list ending or a missing top-level environment terminator', () => {
  const path = 'main.tex';
  function subject(body, closed = 'document', opened = 'itemize', start = 3, row = 5, main = path) {
    const source = ['\\documentclass{article}', '\\begin{document}', ...body].join('\r\n');
    const project = { main, files: { [path]: source } };
    const issue = { severity: 'error', path, line: row, hint: 'environment-mismatch',
      message: '\\begin{' + opened + '} on input line ' + start + ' ended by \\end{' + closed + '}.' };
    const topic = diagnosticSubject(issue, project);
    if (!topic) return null;
    const [fix] = diagnosticGuidance(project, topic).fixes;
    assert.equal(fix.line, row);
    assert.equal(source.slice(fix.from, fix.to), fix.expected);
    return source.slice(0, fix.from) + fix.insert + source.slice(fix.to);
  }
  const list = ['\\begin{itemize}', '\\item One item'];
  assert.ok(subject([...list, '  \\end{document} % done']).endsWith('  \\end{itemize}\r\n  \\end{document} % done'));
  assert.ok(subject([...list, '\\end{enumerate}', '\\end{document}'], 'enumerate').endsWith('\\end{itemize}\r\n\\end{document}'));
  assert.equal(subject([...list, '\\end{document}'], 'document', 'itemize', 4), null);
  assert.equal(subject([...list, '\\end{document}'], 'document', 'itemize', 3, 5, 'other.tex'), null);
  assert.equal(subject([...list, '\\end{align}'], 'align'), null);
  assert.equal(subject([...list, 'old \\end{document}']), null);
  assert.equal(subject(['\\begin{quote}', ...list, '\\end{document}'], 'document', 'itemize', 4, 6), null);
  assert.equal(subject(['\\begin{itemize}', '\\iftrue', '\\end{document}']), null);
  assert.equal(subject(['\\begin{unknown}', 'text', '\\end{document}'], 'document', 'unknown'), null);
  assert.equal(subject(['% \\begin{itemize}', 'text', '\\end{document}']), null);
});

test('suggests a literal underscore or ampersand only in unambiguous plain text', () => {
  function repair(raw, symbol = '_', options = {}) {
    const path = 'main.tex';
    const source = ['\\documentclass{article}', '\\begin{document}', raw, '\\end{document}'].join('\n');
    const issue = { severity: 'error', path, line: 3, hint: symbol === '_' ? 'text-underscore' : 'text-ampersand',
      message: symbol === '_' ? 'Missing $ inserted.' : 'Misplaced alignment tab character &.', ...options };
    const topic = diagnosticSubject(issue, { main: path, files: { [path]: source } });
    if (!topic) return null;
    const { from, to, expected, insert } = topic.fix;
    assert.equal(source.slice(from, to), expected);
    assert.equal(expected, symbol);
    return insert;
  }
  assert.equal(repair('The sample_id is shown.'), '\\_');
  assert.equal(repair('Smith & Jones', '&'), '\\&');
  for (const value of ['Math $x_i$', '\\texttt{my_file}', 'two_ids_here', 'plain % a_b', 'already\\_escaped', '\\[x_i\\]']) {
    assert.equal(repair(value), null, value);
  }
  assert.equal(repair('a_b', '_', { hint: null }), null);
  assert.equal(repair('alpha & beta & gamma', '&'), null);
  assert.equal(repair('\\begin{tabular}{cc}\nA & B', '&', { line: 4 }), null);
  assert.equal(repair('$$\nA & B\n$$', '&', { line: 4 }), null);
  assert.equal(repair('A & B', '&', { message: 'Unrelated error.' }), null);
});

test('offers one exact command spelling change from a native authored token', () => {
  const path = 'main.tex';
  const source = ['\\documentclass{article}', '\\begin{document}', '\\sectoin{Introduction}', '\\end{document}'].join('\r\n');
  const project = { main: path, engine: 'pdflatex', files: { [path]: source } };
  const log = './main.tex:3: Undefined control sequence.\r\nl.3 \\sectoin\r\n            {Introduction}';
  const [issue] = diagnostics({ success: false, log }, project);
  const topic = diagnosticSubject(issue, project);
  const [fix] = diagnosticGuidance(project, topic).fixes;
  assert.deepEqual(fix, { kind: 'replace', path, line: 3, from: source.indexOf('\\sectoin'),
    to: source.indexOf('{Introduction}'), expected: '\\sectoin', insert: '\\section' });
  assert.equal(source.slice(fix.from, fix.to), fix.expected);
  assert.equal(diagnosticSubject({ ...issue, commandLocation: undefined }, project), null);
  assert.equal(diagnosticSubject({ ...issue, hint: 'command-expansion' }, project), null);
  assert.equal(diagnosticSubject(issue, { ...project, files: { [path]: source.replace('sectoin', 'section') } }), null);
  for (const command of ['textt', 'textbf', 'nonsensical']) {
    const candidate = { ...project, files: { [path]: source.replace('sectoin', command) } };
    const [error] = diagnostics({ success: false, log: log.replace('sectoin', command) }, candidate);
    assert.equal(error.commandLocation.command, '\\' + command);
    assert.equal(diagnosticSubject(error, candidate), null, command);
  }
});

test('locates a uniquely misspelled package at its declaration and preserves package options', () => {
  const path = 'main.tex';
  const lines = ['\\documentclass{article}', '\\usepackage[fleqn]{amsmaht, graphicx}', '\\begin{document}', 'Test'];
  const source = lines.join('\r\n');
  const project = { main: path, engine: 'pdflatex', files: { [path]: source } };
  const log = "./main.tex:3: LaTeX Error: File `amsmaht.sty' not found.\nl.3 \\begin{document}";
  const [issue] = diagnostics({ success: false, log }, project);
  assert.equal(issue.line, 2);
  const topic = diagnosticSubject(issue, project);
  const [fix] = diagnosticGuidance(project, topic).fixes;
  assert.equal(fix.line, 2);
  assert.equal(source.slice(fix.from, fix.to), 'amsmaht');
  const repaired = source.slice(0, fix.from) + fix.insert + source.slice(fix.to);
  assert.equal(repaired, source.replace('{amsmaht,', '{amsmath,'));
  for (const declaration of [
    '% ' + lines[1], '\\iffalse' + lines[1] + '\\fi', lines[1].replace('graphicx', 'amsmath'),
    lines[1].replace('graphicx', 'amsmaht'),
    '\\input{amsmaht.sty}', '\\begin{verbatim}\n' + lines[1] + '\n\\end{verbatim}',
  ]) {
    assert.equal(diagnosticSubject(issue, { ...project, files: { [path]: source.replace(lines[1], declaration) } }), null, declaration);
  }
  assert.equal(diagnosticSubject(issue, { ...project, files: { ...project.files, 'amsmaht.sty': '% local style' } }), null);
  assert.equal(diagnosticSubject({ ...issue, message: "File 'amsmaht.cls' not found." }, project), null);
});

test('locates the reported missing graphic and ranks usable project images relative to the main file', () => {
  const source = ['\\documentclass{article}', '\\begin{document}',
    String.raw`\includegraphics[width=0.35\linewidth]{images/expected.png}`, '\\end{document}'].join('\r\n');
  const privateImage = { kind: 'private-asset-v1', assetId: 'asset-1', bytes: 4, sha256: 'a'.repeat(64) };
  const project = { main: 'main.tex', engine: 'pdflatex', files: {
    'main.tex': source, 'images/actual.png': Uint8Array.of(1),
    'other/expected.png': privateImage, 'images/notes.txt': 'Not an image',
  } };
  const issue = { severity: 'error', path: 'main.tex', line: 3,
    message: "Package pdftex.def Error: File `images/expected.png' not found: using draft setting." };
  const from = source.indexOf('images/expected.png');
  assert.deepEqual(missingGraphicRepair(issue, project), {
    fix: { path: 'main.tex', line: 3, from, to: from + 'images/expected.png'.length,
      kind: 'replace', expected: 'images/expected.png' },
    paths: ['other/expected.png', 'images/actual.png'],
  });
  assert.equal(missingGraphicRepair({ ...issue, line: 2 }, project), null);
  assert.equal(missingGraphicRepair({ ...issue, message: issue.message.replace('images/expected.png', 'expected.png') }, project), null);
  assert.equal(missingGraphicRepair({ ...issue, severity: 'warning' }, project), null);
  assert.equal(missingGraphicRepair({ ...issue, message: 'Undefined control sequence.' }, project), null);
  assert.equal(missingGraphicRepair(issue, { ...project, files: { ...project.files, 'images/expected.png': Uint8Array.of(1) } }), null);
});

test('uses the main directory for graphics in a chapter and accepts the starred options form', () => {
  const source = String.raw`Text
\includegraphics*[height=2cm,keepaspectratio]{images/missing.png}
End`;
  const project = { main: 'paper/main.tex', engine: 'pdflatex', files: {
    'paper/main.tex': String.raw`\input{chapters/results}`,
    'paper/chapters/results.tex': source,
    'paper/images/figure.png': Uint8Array.of(1),
  } };
  const issue = { severity: 'error', path: 'paper/chapters/results.tex', line: 2,
    message: "Package pdftex.def Error: File `images/missing.png' not found: using draft setting." };
  const from = source.indexOf('images/missing.png');
  assert.deepEqual(missingGraphicRepair(issue, project), {
    fix: { path: issue.path, line: 2, from, to: from + 'images/missing.png'.length,
      kind: 'replace', expected: 'images/missing.png' },
    paths: ['images/figure.png'],
  });
});

test('does not suggest a graphic replacement for unsafe or ambiguous source', () => {
  const missing = 'images/missing.png';
  const issue = { severity: 'error', path: 'main.tex', line: 1,
    message: "Package pdftex.def Error: File `images/missing.png' not found: using draft setting." };
  const candidate = { 'images/actual.png': Uint8Array.of(1) };
  for (const source of [
    String.raw`% \includegraphics{images/missing.png}`,
    String.raw`\begin{verbatim}\includegraphics{images/missing.png}\end{verbatim}`,
    String.raw`\includegraphics{\imagepath}`,
    String.raw`\includegraphics{images/missing.png} \includegraphics{images/missing.png}`,
  ]) {
    assert.equal(missingGraphicRepair(issue, { main: 'main.tex', files: { 'main.tex': source, ...candidate } }), null, source);
  }
  for (const path of ['../secret.png', '/absolute.png', 'images/../../secret.png']) {
    const source = String.raw`\includegraphics{` + path + '}';
    const message = issue.message.replace(missing, path);
    assert.equal(missingGraphicRepair({ ...issue, message }, { main: 'main.tex', files: { 'main.tex': source, ...candidate } }), null, path);
  }
});

test('guided package repair composes localized explanations, trial controls and source recovery', async () => {
  const keys = [
    '{command} is provided by {package}.',
    'Preamble change',
    'Running a local trial…',
    'The trial was interrupted. Try it again.',
    'The trial did not pass.',
    'See trial errors and log',
    'Opening PDF…',
    'Download trial PDF',
    'Affected source line',
    'Locate repaired text',
    'Several places match in the trial PDF.',
    'The location of the repaired content could not be verified in the trial PDF.',
    'Open source line',
    'Back to package trial',
    'The draft changed. Recompile to check the current source.',
    'The draft changed. Recompile to open the current source line.',
    'The trial is out of date. Try the repair on the current draft.',
    'Recompile current source',
  ];
  const locales = ['de', 'es-es', 'fr', 'ja', 'pt-br', 'zh-hant'];
  const catalogs = await Promise.all(locales.map(workbenchMessages));
  const missing = catalogs.flatMap((messages, index) => keys
    .filter((key) => !messages[key]?.trim() || messages[key] === key)
    .map((key) => locales[index] + ' / ' + key));
  assert.deepEqual(missing, []);
  for (const messages of catalogs) {
    const cause = messages['{command} is provided by {package}.'];
    assert.deepEqual(cause.match(/\{[^}]+\}/gu)?.sort(), ['{command}', '{package}']);
    assert.deepEqual(messages['Page {page}']?.match(/\{[^}]+\}/gu), ['{page}']);
  }
});


test('review impact localizes author-facing warning, reference and comparison counts', async () => {
  const loader = registerHooks({
    load(url, context, next) {
      if (!url.endsWith('.jsx')) return next(url, context);
      const { code } = transformSync(readFileSync(new URL(url), 'utf8'), { loader: 'jsx', jsx: 'automatic' });
      return { format: 'module', source: code, shortCircuit: true };
    },
  });
  let ReviewImpactPanel;
  let LanguageProvider;
  try {
    ({ ReviewImpactPanel } = await import('../../src/latex/ReviewImpactPanel.jsx'));
    ({ LanguageProvider } = await import('../../src/shared/locale.jsx'));
  } finally {
    loader.deregister();
  }

  const path = 'parts/نتائج.tex';
  const key = 'sec:résultat';
  const warning = { id: 'added', key, type: 'citation', count: 1, locations: [1, 2, 3, 4].map(line => ({ path, line })) };
  const native = { id: 'native', message: 'Native compiler warning unchanged', type: 'box', count: 1, locations: [] };
  const retained = { before: native, after: native };
  const moved = { before: warning, after: { ...warning, count: 2 } };
  const reference = { id: 'reference', key, kind: 'reference', before: [], after: [{ path, line: 4 }] };
  const comparison = {
    warnings: { added: [warning, native], cleared: [warning], frequency: [moved], retained: [retained], engineChanged: true },
    references: [reference, { ...reference, id: 'another-reference', kind: 'bibliography', key: '*', after: [] }],
  };
  const singular = {
    warnings: { added: [{ ...warning, locations: [...warning.locations, { path, line: 5 }] }],
      cleared: [warning, native], frequency: [moved, retained], retained: [retained, moved] },
    references: [reference],
  };
  const currentProject = { files: { [path]: 'Citation.' } };
  function render(impact, locale, messages, direction = 'ltr') {
    return renderToStaticMarkup(createElement('main', { dir: direction }, createElement(LanguageProvider,
      { language: locale.split('-')[0], locale, direction, messages },
      createElement(ReviewImpactPanel, { impact, currentProject, candidate: { project: currentProject } }))));
  }
  const exactEnglish = render(comparison, 'en-US');
  assert.ok(exactEnglish.includes('2 new warnings · 1 cleared warning · 1 warning count changed · 2 reference keys changed'));
  assert.ok(exactEnglish.includes('1 warning remains'));
  assert.ok(exactEnglish.includes('Show 1 more line'));
  const singularEnglish = render(singular, 'en-US');
  assert.ok(singularEnglish.includes('1 new warning · 2 cleared warnings · 2 warning counts changed · 1 reference key changed'));
  assert.ok(singularEnglish.includes('2 warnings remain'));

  const staticLabels = [
    'Show fewer lines', 'Unresolved citation', 'Unresolved cross-reference', 'Duplicate label',
    'Citation', 'Cross-reference', 'Bibliography inclusion', 'New warnings', 'Cleared warnings',
    'Warning frequency changed', 'Source reference keys', 'Warnings unchanged', 'Trial draft',
    'Compile and reference changes', 'Search warnings and reference keys', 'No matching warnings or reference keys.',
    'A build reached the diagnostic limit, so its warnings cannot be compared reliably.',
    'The current draft needs a successful build to compare warnings.',
    'The builds use different engines, which may report warnings differently.', 'Existing warnings', 'Uses in source',
  ];
  const countedLabels = [
    'Show {count} more', 'Show {count} more line', 'Show {count} more lines',
    '{count} new warning', '{count} new warnings', '{count} cleared warning', '{count} cleared warnings',
    '{count} warning count changed', '{count} warning counts changed',
    '{count} reference key changed', '{count} reference keys changed', '{count} warning remains', '{count} warnings remain',
  ];
  const languages = ['de', 'es-es', 'fr', 'ja', 'pt-br', 'zh-hant'];
  const catalogs = await Promise.all(languages.map(workbenchMessages));
  const missing = catalogs.flatMap((messages, index) => [...staticLabels, ...countedLabels]
    .filter(label => !messages[label]?.trim())
    .map(label => languages[index] + ' / ' + label));
  assert.deepEqual(missing, []);
  for (const [index, language] of languages.entries()) {
    const messages = catalogs[index];
    const locale = webLocales.find(({ id }) => id === language).tag;
    const number = new Intl.NumberFormat(locale);
    const label = (text, count) => messages[text].replace('{count}', number.format(count));
    for (const text of countedLabels) assert.deepEqual(messages[text].match(/\{[^}]+\}/gu), ['{count}'], locale + ' / ' + text);
    const plural = render(comparison, locale, messages);
    for (const text of [
      messages['Compile and reference changes'], messages['Search warnings and reference keys'],
      messages['Unresolved citation'], messages['The builds use different engines, which may report warnings differently.'],
      label('{count} new warnings', 2), label('{count} cleared warning', 1), label('{count} warning count changed', 1),
      label('{count} reference keys changed', 2), label('{count} warning remains', 1), label('Show {count} more line', 1),
      key, path + ':1', native.message,
    ]) assert.ok(plural.includes(text), locale + ' / ' + text);
    const single = render(singular, locale, messages);
    for (const text of [label('{count} new warning', 1), label('{count} cleared warnings', 2),
      label('{count} warning counts changed', 2), label('{count} reference key changed', 1), label('{count} warnings remain', 2),
      label('Show {count} more lines', 2)]) {
      assert.ok(single.includes(text), locale + ' / ' + text);
    }
    const limited = render({ warnings: null, references: [reference], limited: true }, locale, messages);
    assert.ok(limited.includes(messages['A build reached the diagnostic limit, so its warnings cannot be compared reliably.']), locale);
    const many = { ...comparison, warnings: { ...comparison.warnings, added: Array.from({ length: 22 }, (_, index) =>
      ({ ...warning, id: 'warning-' + index, locations: [] })) } };
    assert.ok(render(many, locale, messages).includes(label('Show {count} more', 2)), locale);
  }

  const rtl = render(comparison, 'ar-EG', undefined, 'rtl');
  assert.match(rtl, /<bdi>٢ new warnings · ١ cleared warning/u);
  assert.ok(rtl.includes('<bdi dir="ltr">١ → ٢</bdi>'));
  assert.ok(rtl.includes('<bdi>' + path + ':1</bdi>'));
});


test('author review renders translated decision buttons and PDF controls with exact document titles and counts', async () => {
  const engine = new URL('../../src/pdf/engine.js', import.meta.url).href;
  const proposal = new URL('../../src/latex/ReviewProposalDialog.jsx', import.meta.url).href;
  const loader = registerHooks({
    load(url, context, next) {
      if (url.endsWith('.css')) return { format: 'module', source: 'export {};', shortCircuit: true };
      if (url.endsWith('?worker&url')) {
        return { format: 'module', source: 'export default "unused-review-worker";', shortCircuit: true };
      }
      if (url.endsWith('.json') && !context.importAttributes?.type) {
        return { format: 'module', source: 'export default ' + readFileSync(new URL(url), 'utf8'), shortCircuit: true };
      }
      if (url === engine) return { format: 'module', shortCircuit: true, source: [
        'export const pdfWorkerUrl = "/assets/pdf.worker-test.js";',
        'function painting() { throw new Error("The native label test does not paint PDFs."); }',
        'export { painting as destinationPage, painting as paintPage, painting as paintText, painting as startPdf };',
      ].join('\n') };
      if (!url.endsWith('.jsx')) return next(url, context);
      const source = readFileSync(new URL(url), 'utf8') +
        (url === proposal ? '\nexport { Confirmation, ProposalCard, ReviewChoiceActions, ReviewChoiceCounts };' : '');
      const { code } = transformSync(source, { loader: 'jsx', jsx: 'automatic' });
      return { format: 'module', source: code, shortCircuit: true };
    },
  });
  let ui;
  try {
    ui = Object.assign({}, ...await Promise.all([
      import('../../src/latex/AccountSavedVersions.jsx'),
      import('../../src/latex/ReviewProposalDialog.jsx'),
      import('../../src/latex/ReviewTrial.jsx'),
      import('../../src/latex/ReviewTrialComparison.jsx'),
      import('../../src/latex/TrialSource.jsx'),
      import('../../src/shared/locale.jsx'),
    ]));
  } finally {
    loader.deregister();
  }

  const primary = [
    'Select all safe', 'Review choices', 'Compile selected changes', 'Trial compile complete',
    'Show this line in PDF', 'PDF comparison before applying', 'Back to change comparison',
    'Select change to compare', 'Trial draft log', 'Confirm apply',
  ];
  const adjacent = [
    'Review choices ({count})', 'Select safe changes in every file and discussion',
    '{count} change', '{count} changes', '{count} conflict', '{count} conflicts',
    'Confirm reviewed changes', 'Back to choices', 'Changes to apply',
    'Trial compile selected changes', 'Cancel trial compile', 'Retry trial compile', 'Trial compile failed', 'Current draft log',
    'Previous change', 'Next change', 'Choose draft to preview',
    '{title} previous page', '{title} page number', '{title} next page', 'of {total}',
    'Current line {line}', 'Includes {count} reply', 'Includes {count} replies',
    'Attaches to line {line}', '{count} already in your draft',
    'Loading the selected version…', 'This version is unavailable. Refresh saved versions and try again.',
    'Could not read or download saved versions. Check your project access and try again.',
    'Downloaded the source ZIP for version {version}.',
  ];
  const path = 'paper/نتائج.tex';
  const before = { main: path, engine: 'pdflatex', title: 'Calibration review', files: { [path]: 'Original measurement.' } };
  const after = { ...before, files: { [path]: 'Reviewed measurement.' } };
  const baseline = { project: before, issues: [], log: 'Original native log' };
  const candidate = { project: after, issues: [], log: 'Trial native log' };
  const chosen = { row: { id: 'selected', kind: 'text', path, line: 1, proposed: after.files[path] }, choice: { mode: 'accept' } };
  const plan = { current: before, draft: after, chosen: [chosen], reviewActions: [] };
  const selected = { row: chosen.row, current: { first: 1, pages: [{ page: 1 }] }, trial: { first: 1, pages: [{ page: 2 }] } };
  const navigation = { selected, locations: [selected, { row: { ...chosen.row, id: 'another' } }] };
  const trial = { typesetting: true, focus: { current: null }, pending: '' };
  const ready = { ...trial, review: { baseline, trial: { result: candidate, log: candidate.log } } };

  function render(Component, props, locale, messages, direction = 'ltr') {
    return renderToStaticMarkup(createElement('main', { dir: direction }, createElement(ui.LanguageProvider,
      { language: locale.split('-')[0], locale, direction, messages }, createElement(Component, props))));
  }
  const english = (Component, props) => render(Component, props, 'en-US');
  const visible = html => html.replace(/<[^>]*>/gu, '');
  assert.ok(visible(english(ui.ReviewChoiceCounts, { changes: 1, conflicts: 0 })).includes('1 change · 0 conflicts'));
  assert.ok(visible(english(ui.ReviewChoiceCounts, { changes: 3, conflicts: 1 })).includes('3 changes · 1 conflict'));
  assert.ok(visible(english(ui.ReviewChoiceActions, { count: 3, canSelectSafe: true })).includes('Review choices (3)'));
  const defaultPdf = english(ui.TrialPdf, { data: { pdf: {}, total: 12 }, title: 'Trial draft', active: true, zoom: 100 });
  assert.ok(defaultPdf.includes('aria-label="Trial draft page number"'));
  assert.ok(defaultPdf.includes('aria-label="Trial draft previous page"') && visible(defaultPdf).includes('of 12'));

  for (const id of ['de', 'es-es', 'fr', 'ja', 'pt-br', 'zh-hant']) {
    const { tag } = webLocales.find(locale => locale.id === id);
    const messages = await workbenchMessages(id);
    const missing = [...primary, ...adjacent].filter(label => !messages[label]?.trim());
    assert.deepEqual(missing, [], id);
    for (const label of [...primary, ...adjacent]) {
      assert.deepEqual(messages[label].match(/\{[^}]+\}/gu), label.match(/\{[^}]+\}/gu), id + ' / ' + label);
    }
    const localized = (Component, props) => render(Component, props, tag, messages);
    const check = (markup, labels) => {
      for (const label of labels) assert.ok(markup.includes(messages[label]), id + ' / ' + label);
    };

    const unselected = localized(ui.ReviewChoiceActions, { count: 0, canSelectSafe: true });
    check(unselected, ['Select all safe', 'Review choices', 'Select safe changes in every file and discussion']);
    assert.match(unselected, /<button[^>]+disabled=""[^>]*>[^<]+<\/button>/u);
    const formatter = new Intl.NumberFormat(tag);
    for (const count of [1, 3]) {
      const selectedMarkup = localized(ui.ReviewChoiceActions, { count, canSelectSafe: true });
      assert.ok(selectedMarkup.includes(messages['Review choices ({count})'].replace('{count}', formatter.format(count))), id);
    }
    const countText = (changes, conflicts) => visible(localized(ui.ReviewChoiceCounts, { changes, conflicts }));
    assert.ok(countText(1, 1).includes(messages['{count} change'].replace('{count}', '1')), id);
    assert.equal(countText(2, 3), messages['{count} changes'].replace('{count}', '2') + ' · ' +
      messages['{count} conflicts'].replace('{count}', '3'), id);
    if (id === 'fr') assert.equal(countText(1, 0), '1 modification · 0 conflit');
    const already = localized(ui.ReviewChoiceCounts, { changes: 2, conflicts: 0, already: 1250 });
    assert.ok(already.includes(messages['{count} already in your draft'].replace('{count}', formatter.format(1250))), id);

    const textCard = localized(ui.ProposalCard, { row: { ...chosen.row, line: 1250, current: before.files[path] }, labels: {} });
    assert.ok(textCard.includes(messages['Current line {line}'].replace('{line}', formatter.format(1250))), id);
    for (const replies of [1, 2]) {
      const thread = { id: 'thread', kind: 'thread', path, line: 1, note: { body: 'Synthetic comment', replies: Array(replies).fill({}) } };
      const card = localized(ui.ProposalCard, { row: thread, labels: {} });
      const label = replies === 1 ? 'Includes {count} reply' : 'Includes {count} replies';
      assert.ok(card.includes(messages[label].replace('{count}', formatter.format(replies))), id);
      const withThread = { ...plan, chosen: [{ row: thread, choice: { mode: 'accept' } }],
        reviewActions: [{ id: thread.id, position: 1250 }] };
      const confirmation = localized(ui.Confirmation, { plan: withThread, labels: {} });
      assert.ok(confirmation.includes(messages['Attaches to line {line}'].replace('{line}', formatter.format(1250))), id);
    }

    check(localized(ui.SavedVersionActivity, { working: { phase: 'snapshot', format: 'zip' } }), ['Loading the selected version…']);
    const released = localized(ui.SavedVersionActivity, { problem: { format: 'zip', error: { code: 'saved-version-unavailable' } } });
    check(released, ['This version is unavailable. Refresh saved versions and try again.']);
    const denied = localized(ui.SavedVersionActivity, { problem: { format: 'zip', error: { code: 'saved-versions-access' } } });
    check(denied, ['Could not read or download saved versions. Check your project access and try again.']);
    const downloaded = localized(ui.SavedVersionActivity, { downloaded: { format: 'zip', revision: 1250 } });
    assert.ok(downloaded.includes(messages['Downloaded the source ZIP for version {version}.'].replace('{version}', formatter.format(1250))), id);

    check(localized(ui.Confirmation, { plan, labels: {} }), ['Confirm reviewed changes', 'Changes to apply', 'Back to choices', 'Confirm apply']);
    check(localized(ui.ReviewTrial, { trial, plan, navigation }), ['Trial compile selected changes', 'Compile selected changes']);
    check(localized(ui.ReviewTrial, { trial: { ...trial, pending: 'candidate' }, plan, navigation }), ['Cancel trial compile']);
    check(localized(ui.ReviewTrial, { trial: { ...trial, review: { trial: { project: after, issues: [] } } }, plan, navigation }),
      ['Retry trial compile', 'Trial compile failed']);
    check(localized(ui.ReviewTrial, { trial: ready, plan, navigation }), ['Trial compile complete', 'Trial draft log', 'Current draft log']);
    const compare = localized(ui.ReviewTrialComparison, { current: baseline, candidate, navigation,
      inspect: { issue: { path, line: 1 }, side: 'candidate', position: { pages: [{ page: 2 }, { page: 3 }] } } });
    check(compare, ['PDF comparison before applying', 'Select change to compare', 'Previous change', 'Next change',
      'Back to change comparison', 'Choose draft to preview']);
    assert.ok(compare.includes(path + ':1'), id);
    const pages = new Intl.ListFormat(tag, { type: 'unit', style: 'short' }).format(['2', '3']);
    assert.ok(compare.includes(messages['Pages {pages}'].replace('{pages}', pages)), id);
    const source = localized(ui.TrialSource, { issue: { path, line: 1 }, project: after, preview() {} });
    check(source, ['Show this line in PDF']);
    assert.ok(source.includes('Reviewed measurement.'), id);

    for (const title of [messages['Trial draft'], messages['Current draft']]) {
      const pdf = localized(ui.TrialPdf, { data: { pdf: {}, total: 12 }, title, active: true, zoom: 100 });
      for (const control of ['{title} previous page', '{title} page number', '{title} next page']) {
        assert.ok(pdf.includes('aria-label="' + messages[control].replace('{title}', title) + '"'), id + ' / ' + control);
      }
      assert.ok(visible(pdf).includes(messages['of {total}'].replace('{total}', '12')), id);
    }
  }

  const rtl = render(ui.ReviewChoiceCounts, { changes: 2, conflicts: 1 }, 'ar-EG', undefined, 'rtl');
  assert.match(rtl, /<bdi>٢ changes<\/bdi> · <bdi>١ conflict<\/bdi>/u);
});

test('only exact optional shell status warnings become compiler notices', () => {
  const shell = 'Package shellesc Warning: Shell escape disabled on input line 73.';
  const eps = 'Package epstopdf Warning: Shell escape feature is not enabled.';
  const required = 'Package epstopdf Warning: Shell escape feature is not enabled. EPS conversion was skipped.';
  const other = 'Package makeindex Warning: Shell escape disabled.';
  const error = 'Package minted Error: You must invoke LaTeX with the -shell-escape flag.';
  const project = { main: 'main.tex', files: { 'main.tex': 'Known source.\n' }, engine: 'pdflatex' };
  const log = [shell, '', eps, '', eps, '(epstopdf) EPS conversion was skipped.', '', other, '', '! ' + error, 'l.1 Known source.'].join('\n');
  const issues = diagnostics({ success: false, log }, project);
  const severity = new Map(issues.map(({ message, severity }) => [message, severity]));
  assert.deepEqual([...severity.entries()], [[error, 'error'], [shell, 'info'], [eps, 'info'], [required, 'warning'], [other, 'warning']]);
  assert.equal(issues[0].hint, 'minted-shell');

  const structured = diagnostics({ success: true, diagnostics: [
    { severity: 'warning', package: 'shellesc', message: 'Shell escape disabled', line: 73 },
    { severity: 'warning', package: 'epstopdf', message: 'Shell escape feature is not enabled.' },
  ] }, project);
  assert.deepEqual(structured.map(({ severity }) => severity), ['info', 'info']);
});


test('an epstopdf timestamp cannot be the first compile error or hide an external package failure', () => {
  const timestamp = '(epstopdf)                    date: 2026-12-08 21:03:20';
  const error = '(epstopdf)                    date: 2026-12-08 21:03: 20';
  const packageFailure = "File `chart-eps-converted-to.pdf' not found.";
  const project = { main: 'main.tex', files: { 'main.tex': 'Known source.\n' }, engine: 'pdflatex' };
  const log = [timestamp, '(custom package) helper.sty:7: ' + packageFailure, ''].join('\n');
  const native = diagnostics({ success: false, log, error }, project);
  assert.deepEqual(native.map(({ severity, message }) => [severity, message]), [['error', packageFailure]]);
  const unlocated = diagnostics({ success: false, log: timestamp, error }, project);
  assert.deepEqual(unlocated.map(({ severity, message }) => [severity, message]), [['error', 'The compiler did not produce a PDF.']]);
});

test('promotes one matching opening brace even if TeX reports a different macro name', () => {
  const issue = { severity: 'error', message: String.raw`File ended while scanning use of \mathaccentV.` };
  const files = { 'main.tex': String.raw`\bar{x`, 'refs.bib': '' };
  const brace = { kind: 'unclosed-brace', from: 4, to: 5, line: 1, column: 5 };
  const report = { path: 'main.tex', issues: [{ kind: 'unclosed-environment' }, brace] };
  assert.equal(compileRunawayBrace(issue, files, report), brace);
  const multiple = { ...files, 'other.tex': 'other' };
  assert.equal(compileRunawayBrace(issue, multiple, report), null);
  assert.equal(compileRunawayBrace({ ...issue, path: 'other.tex' }, multiple, report), null);
  assert.equal(compileRunawayBrace({ ...issue, path: 'main.tex' }, multiple, report), brace);
  assert.equal(compileRunawayBrace({ ...issue, severity: 'warning' }, files, report), null);
  assert.equal(compileRunawayBrace({ ...issue, message: 'Undefined control sequence.' }, files, report), null);
  assert.equal(compileRunawayBrace(issue, files, { ...report, issues: [brace, { ...brace, from: 8 }] }), null);
  assert.equal(compileRunawayBrace(issue, { 'main.tex': 'Other source' }, report), null);
  assert.equal(compileRunawayBrace(issue, files, null), null);
});

test('locates and repairs a simple runaway heading even without an active live checker', () => {
  const path = 'paper.tex';
  const source = ['\\begin{document}', '\\section{Results   % keep this }', 'Counts rose.', '\\end{document}'].join('\r\n');
  const project = { main: path, files: { [path]: source, 'refs.bib': '' } };
  const from = source.indexOf('   %');
  for (const message of ['File ended while scanning use of \\@xdblarg.', 'Runaway argument?', 'Paragraph ended before \\@sect was complete.']) {
    const issue = { severity: 'error', hint: 'brace', message };
    for (const live of [undefined, { path, text: source, status: 'limited', issues: [] }, { path: 'other.tex', text: '', issues: [] }]) {
      const opening = runawayOpening(issue, project.files, live);
      assert.equal(opening.path, path);
      assert.equal(opening.line, 2);
      assert.equal(opening.column, 9);
      assert.equal(source.slice(opening.from, opening.to), '{');
    }
    const { fix } = diagnosticSubject(issue, project);
    assert.deepEqual(fix, { path, line: 2, from, to: from, kind: 'insert', expected: '', insert: '}' });
    assert.equal(source.slice(0, fix.from) + fix.insert + source.slice(fix.to), source.replace('Results', 'Results}'));
    const multiple = { ...project.files, 'other.tex': '\\chapter{Discussion' };
    assert.equal(runawayOpening(issue, multiple), null);
    assert.equal(runawayOpening({ ...issue, path }, multiple).path, path);
    assert.equal(diagnosticSubject({ ...issue, line: 1 }, project), null);
  }
});

test('does not offer a closing brace for ambiguous, literal, nested or unrelated syntax', () => {
  const path = 'paper.tex';
  const issue = { severity: 'error', hint: 'brace', message: 'File ended while scanning use of \\@xdblarg.' };
  const project = body => ({ main: path, files: { [path]: '\\begin{document}\n' + body + '\n\\end{document}' } });
  for (const body of [
    '\\section{', '\\section{Results%', '\\section{Results {and', '\\section{Results \\emph{and}',
    '\\section{Results $x$', '\\custom{Results', '\\textbf{Results', '% \\section{Results',
    '\\begin{verbatim}\n\\section{Results\n\\end{verbatim}',
    '\\begin{center}\n\\section{Results\n\\end{center}',
    '\\begingroup\n\\section{Results\n\\endgroup', '\\iftrue\n\\section{Results\n\\fi',
    '\\section{Results\n\\begin{quote}', '\\section{Results}',
  ]) assert.equal(diagnosticSubject(issue, project(body)), null, body);
  const heading = project('\\section{Results');
  assert.equal(diagnosticSubject({ ...issue, message: 'File ended while scanning use of \\textbf.' }, heading), null);
  assert.equal(diagnosticSubject(issue, heading, null), null);
});

test('uses the only literal broken heading when TeX lost its file stack, even beside an input', () => {
  const main = 'main.tex';
  const title = '\\section{Third   trial   % keep this }';
  for (const message of ['File ended while scanning use of \\@xdblarg.', 'Runaway argument?', 'Paragraph ended before \\@sect was complete.']) {
    const issue = { severity: 'error', hint: 'brace', message };
    for (const body of [[title, '\\input{notes}'], ['\\include{notes}', title]]) {
      const source = ['\\begin{document}', ...body, '\\end{document}'].join('\n');
      const files = { [main]: source, 'notes.tex': '% \\section{Ignored\nRecords.' };
      const opening = runawayOpening(issue, files);
      assert.equal(opening.path, main);
      assert.equal(opening.line, body.indexOf(title) + 2);
      assert.equal(opening.column, 9);
      const { fix } = diagnosticSubject(issue, { main, files });
      assert.equal(source.slice(0, fix.from) + fix.insert + source.slice(fix.to), source.replace('trial', 'trial}'));
      assert.equal(runawayOpening({ ...issue, path: 'unknown.tex' }, files), null);
      assert.equal(runawayOpening({ ...issue, path: 'notes.tex' }, files), null);
      assert.equal(runawayOpening({ ...issue, severity: 'warning' }, files), null);
      assert.equal(runawayOpening(issue, { ...files, 'second.tex': title }), null);
    }
  }
});

test('attributes a TeX end-of-input heading error to the closed chapter only when its excerpt agrees', () => {
  const main = 'main.tex', path = 'chapters/results.tex';
  const files = {
    [main]: '\\documentclass{article}\n\\begin{document}\n\\input{chapters/results}\n\\end{document}',
    [path]: '% Chapter\n\\section{Discussion\nNotes.',
    'unused/results.tex': '\\section{Discussion',
  };
  const project = { main, files };
  const log = [
    '(./main.tex', '(./main.aux) (./chapters/results.tex)', 'Runaway argument?', '{Discussion Notes.',
    './main.tex:3: File ended while scanning use of \\@xdblarg.', '<inserted text>', '                \\par',
    'l.3 \\input{chapters/results}',
  ].join('\n');
  const [issue] = diagnostics({ success: false, log }, project);
  assert.equal(issue.path, path);
  assert.equal(issue.line, 2);
  assert.equal(issue.compilerContext, 'Runaway argument?');
  assert.equal(diagnosticSubject(issue, project).fix.from, files[path].indexOf('\nNotes'));
  const longTitle = 'A very long title involving the reliability of measurements repeated by a team on several occasions';
  const truncated = log.replace('{Discussion Notes.', '{' + longTitle.slice(0, 66) + '\\ETC.');
  const long = { main, files: { ...files, [path]: files[path].replace('Discussion', longTitle) } };
  const [cropped] = diagnostics({ success: false, log: truncated }, long);
  assert.equal(cropped.path, path);
  assert.equal(diagnosticSubject(cropped, long).fix.from, long.files[path].indexOf('\nNotes'));
  for (const altered of [log.replace('Discussion', 'Discussions'), log.replace('Discussion', 'Other'),
    log.replace('(./chapters/results.tex)', '')]) {
    const [unconfirmed] = diagnostics({ success: false, log: altered }, project);
    assert.equal(unconfirmed.path, main);
    assert.equal(diagnosticSubject(unconfirmed, project), null);
  }
  assert.equal(diagnosticSubject({ ...issue, path: 'unused/results.tex' }, project), null);
});

test('maps missing classes and multiline package lists to the declaration without moving indirect failures', () => {
  function locate(missing, declaration, line) {
    const source = [declaration, '\\begin{document}', 'Example.', '\\end{document}'].join('\r\n');
    const project = { main: 'main.tex', files: { 'main.tex': source }, engine: 'pdflatex' };
    return diagnostics({ success: false, log: './main.tex:' + line + ": LaTeX Error: File '" + missing + "' not found." }, project)[0].line;
  }
  assert.equal(locate('custom.cls', '\\documentclass[twocolumn]{custom}', 2), 1);
  assert.equal(locate('first.sty', '% \\usepackage{first}\n\\documentclass{article}\n\\RequirePackage[opt]{other,\nfirst}', 5), 3);
  assert.equal(locate('custom.sty', '% \\usepackage{custom}\n\\documentclass{article}\n\\usepackage{other}', 4), 4);
});
