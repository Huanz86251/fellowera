import assert from 'node:assert/strict';
import test from 'node:test';
import { formattedClipboard, formattedPastePlan } from '../src/latex/formattedPaste.js';
import { chineseAcademicFontReference } from '../src/latex/publicFont.js';
import { wordDestinations, wordManuscriptPlan, wordReview, wordSections, wordTrialPackagePlan } from '../src/latex/wordManuscript.js';

const article = (preamble = '', engine = 'pdflatex') => ({
  main: 'main.tex', engine, files: { 'main.tex': '\\documentclass{article}\n' + preamble + '\\begin{document}\n\n\\end{document}\n' },
});

function word(project, text) {
  const rows = [{ t: 'Para', c: [{ t: 'Str', c: text }] }];
  const sections = wordSections(rows);
  return wordManuscriptPlan(project, wordDestinations(project)[0], sections, { media: {} }, false, sections, wordReview(rows));
}

test('stages language settings with Word source and keeps line locations during package repairs', () => {
  const project = article();
  const original = structuredClone(project);
  const plan = word(project, 'Trial ≥ α. 日本語，中文 한국어 50% & $10');
  assert.deepEqual(project, original);
  assert.deepEqual(plan.importSettings, { engine: 'xelatex', publicFont: chineseAcademicFontReference });
  assert.equal(plan.draft.engine, 'xelatex');
  const main = plan.draft.files[project.main];
  assert.match(main, /\\usepackage\{xeCJK\}/);
  assert.match(main, /\\setCJKmainfont/);
  assert.equal(main.split('\n')[plan.line - 1], 'Trial \\ensuremath{\\geq} α. 日本語，中文 한국어 50\\% \\& \\$10');
  const repair = wordTrialPackagePlan(plan, { package: 'graphicx' });
  assert.deepEqual(repair.next.importSettings, plan.importSettings);
  assert.equal(repair.next.draft.files[project.main], main.replace('{xeCJK}', '{xeCJK,graphicx}'));
  assert.equal(word(project, 'No extra packages.').importSettings, undefined);
});

test('retains manuscript-specific font choices, engine directives and existing project files', () => {
  const explicit = article('\\usepackage{xeCJK}\n\\setCJKmainfont{Custom}\n', 'xelatex');
  assert.equal(word(explicit, '日本語').importSettings, undefined);
  const pinned = article();
  pinned.files['main.tex'] = '% !TeX program = pdflatex\n' + pinned.files['main.tex'];
  assert.equal(word(pinned, '中文').importSettings, undefined);
  const custom = article();
  custom.files['fonts/NotoSansCJKsc-Bold.otf'] = new Uint8Array([1, 2]);
  assert.equal(word(custom, '한국어').importSettings, undefined);
  const existing = article('\\usepackage{xeCJK}\n', 'xelatex');
  const configured = word(existing, '中文').draft.files[existing.main];
  assert.equal(configured.match(/\\usepackage\{xeCJK\}/g).length, 1);
  assert.match(configured, /\\setCJKmainfont/);
  const nested = { ...existing, main: 'article/main.tex', files: { 'article/main.tex': existing.files['main.tex'] } };
  assert.ok(word(nested, '中文').draft.files[nested.main].includes('Path=../fonts/'));
});

test('script support follows pasted content independently of the editor language', () => {
  const project = article();
  const target = wordDestinations(project)[0];
  for (const text of ['Αθήνα', 'Москва', 'Tiếng Việt', 'हिन्दी', 'বাংলা', 'العربية', 'עברית', 'ไทย']) {
    const plan = formattedPastePlan(project, target, formattedClipboard({ markdown: '**' + text + '**' }));
    assert.equal(plan.draft.engine, 'lualatex', text);
    assert.ok(plan.draft.files[project.main].includes(text));
    assert.equal(plan.draft.publicFont, undefined);
  }
});
