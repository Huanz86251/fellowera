import { savedCompileDiagnosticApplies } from './diagnosticSourceDetails.js';

export const automaticCompilationLimit = 20;
export const maxAutomaticCompileSummaryBytes = 4_096;
const engines = new Set(['pdflatex', 'xelatex', 'lualatex']);
const encoder = new TextEncoder();
const byteLength = value => encoder.encode(JSON.stringify(value)).byteLength;
const positive = value => Number.isSafeInteger(value) && value > 0;
const fieldsAre = (value, fields) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === fields.length && fields.every(name => Object.hasOwn(value, name));

const nativeMessages = new Map([
  ['Undefined control sequence.', 'Undefined LaTeX command.'],
  ['Missing $ inserted.', 'A math delimiter is missing.'],
  ['Extra }, or forgotten $.', 'Check the closing brace or math delimiter.'],
  ['Runaway argument?', 'An argument has no matching end.'],
  ['Missing } inserted.', 'A closing brace is missing.'],
  ['Missing { inserted.', 'An opening brace is missing.'],
]);

export function automaticCompileDiagnostics(issues, files) {
  const diagnostics = [];
  for (const issue of issues) {
    const { message, path, line, severity, runtime } = issue;
    const description = nativeMessages.get(message);
    if (!description || severity !== 'error' || runtime || !positive(line) || typeof path !== 'string' ||
        !savedCompileDiagnosticApplies(issue, files)) continue;
    const entry = { code: 'LTX-101', path, line, message: description, english: message };
    if (byteLength([...diagnostics, entry]) > maxAutomaticCompileSummaryBytes - 256) break;
    diagnostics.push(entry);
    if (diagnostics.length === 5) break;
  }
  return diagnostics;
}

export function validAutomaticCompileSummary(summary) {
  const fields = ['outcome', 'engine', 'durationMs', 'pageCount', 'diagnostics'];
  if (summary?.warningCount !== undefined) {
    if (summary.outcome !== 'compiled' || !Number.isSafeInteger(summary.warningCount) || summary.warningCount < 0) return false;
    fields.push('warningCount');
  }
  if (!fieldsAre(summary, fields)) return false;
  const { outcome, engine, durationMs, pageCount, diagnostics } = summary;
  return engines.has(engine) && Number.isSafeInteger(durationMs) && durationMs >= 0 &&
    (outcome === 'compiled' ? positive(pageCount) && pageCount <= 10_000 : outcome === 'failed' && pageCount === 0) &&
    Array.isArray(diagnostics) && diagnostics.length <= 5 && diagnostics.every(issue =>
      fieldsAre(issue, ['code', 'path', 'line', 'message', 'english']) && issue.code === 'LTX-101' &&
      typeof issue.path === 'string' && issue.path.length > 0 && issue.path.length <= 240 &&
      issue.path.isWellFormed() && positive(issue.line) && typeof issue.message === 'string' &&
      nativeMessages.get(issue.english) === issue.message) && byteLength(summary) <= maxAutomaticCompileSummaryBytes;
}
