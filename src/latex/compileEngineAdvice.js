import { declaredEngine, engines, languageEngine, projectMaps, sameTypesetting, snapshot, sourceEngineRequirements } from './project.js';

const engineHints = new Set(['ctex-engine', 'cjk-engine', 'fontspec-engine', 'xecjk-engine']);
const cjkCharacter = /[\p{Script=Han}\u3000-\u303f\ufe10-\ufe19\ufe30-\ufe4f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff60]/u;

export function compileEngineIssueHint(message, engine) {
  if (engine !== 'pdflatex') return;
  if (/^(?:(?:Critical|Fatal)\s+)?(?:Class ctex(?:art|book|rep|beamer)|Package ctex) Error:\s*CTeX fontset\s+.+?\s+is unavailable in\b/iu.test(message)) {
    return 'ctex-engine';
  }
  if (/^(?:Fatal\s+)?Package fontspec Error:\s*(?:The\s+)?fontspec(?: package)? requires\b/iu.test(message)) return 'fontspec-engine';
  if (/^(?:Fatal\s+)?Package xeCJK Error:\s*(?:The\s+)?xeCJK(?: package)? requires\b/iu.test(message)) return 'xecjk-engine';
  const unicode = /^(?:LaTeX Error:\s*)?Unicode character\s+.+?\s+\(U\+([\da-f]{4,6})\)/iu.exec(message);
  if (!unicode) return;
  const point = Number.parseInt(unicode[1], 16);
  if (point <= 0x10ffff && cjkCharacter.test(String.fromCodePoint(point))) return 'cjk-engine';
}

export function isCompileEngineIssue(issue) {
  return issue?.severity === 'error' && engineHints.has(issue.hint);
}

function recommendation(project, failure) {
  const { main, engine: from, files } = project;
  const source = files[main];
  if (typeof source !== 'string' || !engines.includes(from)) return null;
  const suggestion = (engine, reason) => engine !== from ? { main, from, engine, reason, failure } : null;
  const requirements = sourceEngineRequirements(source, { unconditional: true });
  const language = languageEngine(requirements);
  if (language && failure !== 'xecjk-engine') return suggestion(language, 'required');
  const directive = declaredEngine(source, { headerOnly: true });
  if (directive) return suggestion(directive, 'directive');
  const { lua, xe, unicode, ctex } = requirements;
  if (lua && (xe || failure === 'xecjk-engine')) return null;
  if (lua) return suggestion('lualatex', 'required');
  if (xe || failure === 'xecjk-engine') return suggestion('xelatex', 'required');
  return from === 'pdflatex' && (unicode || ctex || failure) ? suggestion('xelatex', 'unicode') : null;
}

export function compileEngineSuggestion(project) {
  return recommendation(project);
}

export function compileEngineIssueSuggestion(issue, project) {
  return isCompileEngineIssue(issue) && project?.engine === 'pdflatex' ? recommendation(project, issue.hint) : null;
}

export function applyCompileEngineSuggestion(doc, suggestion, failedProject) {
  if (!suggestion || doc.isDestroyed) return false;
  const draft = snapshot(doc);
  if (suggestion.failure && (!engineHints.has(suggestion.failure) || !sameTypesetting(draft, failedProject))) return false;
  const current = recommendation(draft, suggestion.failure);
  if (!current || current.main !== suggestion.main || current.from !== suggestion.from || current.engine !== suggestion.engine ||
      current.reason !== suggestion.reason) return false;
  projectMaps(doc).settings.set('engine', suggestion.engine);
  return true;
}
