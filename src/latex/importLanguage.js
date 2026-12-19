import { compileEngineSuggestion } from './compileEngineAdvice.js';
import { declaredEngine, sourceEngineRequirements } from './project.js';
import { relativeProjectPath } from './projectPaths.js';
import { chineseAcademicFontReference, publicFontVersion } from './publicFont.js';
import { chineseFontStyle } from './sample.js';
import { literalSource } from './sourceSyntax.js';

const eastAsian = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const extended = /[\p{Script=Greek}\p{Script=Cyrillic}\u1ea0-\u1ef9]/u;
const scriptFonts = [
  [/\p{Script=Arabic}/u, 'arabic', 'Amiri'],
  [/\p{Script=Hebrew}/u, 'hebrew', 'Noto Sans Hebrew'],
  [/\p{Script=Devanagari}/u, 'hindi', 'Noto Sans Devanagari'],
  [/\p{Script=Bengali}/u, 'bengali', 'Noto Sans Bengali'],
  [/\p{Script=Thai}/u, 'thai', 'Norasi'],
];

// Consider only the chosen material, independently of the UI language.
// Prepare the language setup as part of the trial, never as a live edit.
export function importLanguage(project, source) {
  const text = literalSource(source);
  const cjk = eastAsian.test(text);
  const needsSerif = extended.test(text);
  const scripts = scriptFonts.filter(([pattern]) => pattern.test(text));
  if (!cjk && !needsSerif && !scripts.length) return;
  const main = project.files[project.main];
  const { ctex, xe, lua, languageTools } = sourceEngineRequirements(main, { unconditional: true });
  const preamble = literalSource(main).split(/\\begin\s*\{document\}/u, 1)[0];
  // Respect the manuscript's own engine, class and font choices.
  const engine = cjk ? 'xelatex' : 'lualatex';
  const directive = declaredEngine(main, { headerOnly: true });
  if (directive && directive !== engine || project.engine !== 'pdflatex' && project.engine !== engine) return;
  if (cjk) {
    if (ctex || lua || languageTools || /\\setCJKmainfont\b/u.test(preamble)) return;
    const publicFont = chineseAcademicFontReference;
    if (project.publicFont && project.publicFont !== publicFont ||
        publicFontVersion(publicFont).assets.some(({ path }) => !path.endsWith('.txt') && Object.hasOwn(project.files, path))) return;
    const ranges = /[\p{Script=Greek}\p{Script=Cyrillic}]/u.test(text)
      ? '\\xeCJKDeclareCharClass{CJK}{"0370 -> "03FF, "0400 -> "04FF}\n' : '';
    const directory = relativeProjectPath(project.main, 'fonts/');
    const faces = chineseFontStyle.replaceAll('Path=fonts/', 'Path=' + directory);
    return { packages: 'xeCJK', configuration: faces + ranges, publicFont };
  }
  if (ctex || xe || languageTools || /\\(?:setmainfont|setromanfont)\b/u.test(preamble)) return;
  let configuration = needsSerif ? '\\setmainfont{Noto Serif}\n' : '';
  for (const [, language, font] of scripts) {
    configuration += '\\babelprovide[import,onchar=ids fonts]{' + language + '}\n' +
      '\\babelfont[' + language + ']{rm}{' + font + '}\n';
  }
  return { packages: scripts.length ? 'fontspec,babel' : 'fontspec', configuration };
}

export function importSettings(project, files, language) {
  if (!language) return;
  const suggestion = compileEngineSuggestion({ ...project, files });
  return { engine: suggestion?.engine ?? project.engine, ...(language.publicFont && { publicFont: language.publicFont }) };
}
