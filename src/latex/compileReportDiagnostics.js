import { projectPath } from './projectPaths.js';
import { sourceSpanForLines } from './sourceSyntax.js';
import { compileCommandMatchesSource, precedingInlineMathCause, savedCompileDiagnosticApplies, unclosedInlineMath,
  validCompileCommandLocation } from './diagnosticSourceDetails.js';

export { savedCompileDiagnosticApplies };

export const maxCompileReportDiagnosticBytes = 4_096;
export const compileReportDiagnosticsAccept = 'application/json; profile=compilation-diagnostics';
const maxDiagnostics = 8;
const maxMessageLength = 240;
const encoder = new TextEncoder();
const controls = /[\u0000-\u001f\u007f]/u;
const positiveLine = (line) => Number.isSafeInteger(line) && line > 0;
const diagnosticFields = new Set(['severity', 'message', 'path', 'line', 'fatal']);

function validPath(path) {
  try { return projectPath(path).isWellFormed(); }
  catch { return false; }
}

function validDiagnostic(diagnostic) {
  if (!diagnostic || typeof diagnostic !== 'object' || Array.isArray(diagnostic) ||
      Object.keys(diagnostic).some((name) => !diagnosticFields.has(name))) return false;
  const { severity, message, path, line, fatal } = diagnostic;
  if ((severity !== 'error' && severity !== 'warning') || typeof message !== 'string' ||
      !message.trim() || message.length > maxMessageLength || !message.isWellFormed() || controls.test(message) ||
      (fatal !== undefined && (fatal !== true || severity !== 'error'))) return false;
  if (path === undefined) return fatal === true && line === undefined;
  return validPath(path) && (line === undefined || positiveLine(line));
}

const byteLength = (diagnostics) => encoder.encode(JSON.stringify(diagnostics)).byteLength;

export function validCompileReportDiagnostics(diagnostics) {
  return Array.isArray(diagnostics) && diagnostics.length > 0 && diagnostics.length <= maxDiagnostics &&
    diagnostics.every(validDiagnostic) && byteLength(diagnostics) <= maxCompileReportDiagnosticBytes;
}

export function acceptedCompileReportPaths(proposal, decision) {
  return new Set(proposal.changes.filter(({ id }) => decision.acceptedChangeIds.includes(id)).map(({ path }) => path));
}

function compactDiagnostics(issues, paths, addDetails) {
  const diagnostics = [];
  for (const input of issues) {
    const { severity, message, path, line, fatal, runtime } = input;
    if (runtime || typeof message !== 'string' || (path === undefined ? !fatal : !paths.has(path))) continue;
    const clean = message.replace(/\s+/gu, ' ').trim();
    const compact = clean.length > maxMessageLength ? clean.slice(0, maxMessageLength - 1).toWellFormed() + '…' : clean;
    const issue = { severity, message: compact, ...(path !== undefined && { path }),
      ...(path !== undefined && positiveLine(line) && { line }), ...(fatal === true && { fatal }) };
    if (!validDiagnostic(issue)) continue;
    const visible = addDetails ? addDetails(issue, input) : issue;
    if (byteLength([...diagnostics, visible]) > maxCompileReportDiagnosticBytes) break;
    diagnostics.push(visible);
    if (diagnostics.length === maxDiagnostics) break;
  }
  return diagnostics;
}

export function selectCompileReportDiagnostics(issues, paths) {
  return compactDiagnostics(issues, paths);
}

export function isolatedProposalCompileOutcome(build, draft) {
  if (!build || build.project !== draft) return null;
  if (build.result?.project === draft && build.result.pdf?.size > 0) return 'compiled';
  return build.result === null && build.reportableSourceFailure === true && !build.runtimeDownload ? 'failed' : null;
}

export function validSavedCompileReportDiagnostics(diagnostics) {
  if (!Array.isArray(diagnostics) || !diagnostics.length || diagnostics.length > maxDiagnostics) return false;
  for (const issue of diagnostics) {
    if (!issue || typeof issue !== 'object' || Array.isArray(issue)) return false;
    const { commandLocation, possibleCause, ...basic } = issue;
    if (!validDiagnostic(basic) || (commandLocation !== undefined && !validCompileCommandLocation(commandLocation)) ||
        (possibleCause !== undefined && (!possibleCause || Object.keys(possibleCause).length !== 2 ||
          possibleCause.kind !== unclosedInlineMath || !positiveLine(possibleCause.line)))) return false;
  }
  return byteLength(diagnostics) <= maxCompileReportDiagnosticBytes;
}

export function compileDiagnosticCommentRange(issue, compiledProject) {
  const { severity, path, line, commandLocation, runtime, index } = issue;
  const files = compiledProject?.files;
  if (severity !== 'error' || runtime || index || !files || typeof path !== 'string' || !/\.tex$/iu.test(path) ||
      !validPath(path) || !positiveLine(line) || !Object.hasOwn(files, path)) return null;
  const source = files[path];
  const row = sourceSpanForLines(source, line, line);
  if (!row || commandLocation && !compileCommandMatchesSource(issue, files)) return null;
  const from = commandLocation?.offset ?? row.from;
  const to = commandLocation ? from + commandLocation.command.length : row.to;
  const quote = source.slice(from, to);
  return quote.length <= 2_048 && quote.trim() && quote.isWellFormed() ? { path, from, to, source } : null;
}

export function savedCompileDiagnosticDetailsApply(issue, files) {
  return (!issue.commandLocation || compileCommandMatchesSource(issue, files)) &&
    (!issue.possibleCause || precedingInlineMathCause(issue, files)?.line === issue.possibleCause.line);
}

export function selectSavedCompileReportDiagnostics(issues, project) {
  const { files } = project;
  const local = issues.filter(issue => savedCompileDiagnosticApplies(issue, files));
  const ordered = [...local.filter(({ severity }) => severity === 'error'), ...local.filter(({ severity }) => severity === 'warning')];
  const diagnostics = compactDiagnostics(ordered, new Set(local.map(({ path }) => path)), (issue, input) => {
    const commandLocation = compileCommandMatchesSource(input, files) ? input.commandLocation : undefined;
    const possibleCause = precedingInlineMathCause(issue, files);
    return { ...issue, ...(commandLocation && { commandLocation }), ...(possibleCause && { possibleCause }) };
  });
  return diagnostics.some(({ severity }) => severity === 'error') ? diagnostics : [];
}
