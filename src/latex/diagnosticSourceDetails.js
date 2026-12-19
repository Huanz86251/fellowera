import { mathBlocks } from './mathEditing.js';
import { scanLiveSourceSyntax } from './liveSourceSyntax.js';
import { literalSource, sourceCommands, sourceLineRange, sourceSpanForLines, stripComment, texGroup } from './sourceSyntax.js';

export const unclosedInlineMath = 'unclosed-inline-math';
const undefinedCommand = /^Undefined control sequence\.?$/iu;
const missingDollar = /^Missing \$ inserted\.?$/iu;
export const mismatchedEnvironment = /^(?:LaTeX Error:\s*)?\\begin\{([\w*.-]+)\} on input line (\d+) ended by \\end\{([\w*.-]+)\}\.?$/u;
const paragraphBoundary = /^\\(?:par|end\s*\{\s*document\s*\})\s*$/u;

function diagnosedSource(files, path) {
  return typeof path === 'string' && /\.tex$/iu.test(path) && Object.hasOwn(files, path) && typeof files[path] === 'string'
    ? files[path] : null;
}

export function precedingInlineMathCause({ severity, message, path, line }, files) {
  if (severity !== 'error' || !missingDollar.test(message) || !Number.isSafeInteger(line) || line < 2) return;
  const source = diagnosedSource(files, path);
  const before = sourceSpanForLines(source, line - 1, line - 1);
  const reported = sourceSpanForLines(source, line, line);
  if (!before || !reported || !stripComment(source.slice(before.from, before.to)).includes('$')) return;
  const reportedText = source.slice(reported.from, reported.to).trim();
  if (reportedText && !paragraphBoundary.test(stripComment(reportedText))) return;

  // A paragraph ends while single-dollar inline math from the previous line is still open.
  const prefix = source.slice(0, reported.from);
  const open = mathBlocks(prefix, { includeUnclosed: true }).at(-1);
  if (open?.bodyTo === prefix.length && open.from >= before.from && open.from < before.to &&
      prefix.slice(open.from, open.bodyFrom) === '$') return { kind: unclosedInlineMath, line: line - 1 };
}

export function compileEnvironmentStart({ severity, message, path, line }, files) {
  const match = severity === 'error' && mismatchedEnvironment.exec(message);
  if (!match || !Number.isSafeInteger(line)) return null;
  const [, opened, location, closed] = match;
  const start = Number(location);
  if (start > line || opened === closed) return null;
  const source = diagnosedSource(files, path);
  const opening = sourceSpanForLines(source, start, start);
  const closing = sourceSpanForLines(source, line, line);
  if (!opening || !closing) return null;
  const code = literalSource(source.slice(0, closing.to));
  const has = (row, verb, name) => [...sourceCommands(code.slice(row.from, row.to))]
    .some(({ name: command, to }) => command === verb && texGroup(code, row.from + to)?.text.trim() === name);
  return has(opening, 'begin', opened) && has(closing, 'end', closed) ? { path, line: start } : null;
}

function runawaySource({ severity, message, path }, files) {
  if (severity !== 'error') return null;
  const command = /^(?:File ended while scanning use of|Paragraph ended before) \\([A-Za-z@]+)(?:\s*\.?|\s+was complete\.?)$/u.exec(message)?.[1];
  if (!command && message !== 'Runaway argument?') return null;
  const sources = Object.keys(files).filter(name => /\.(?:tex|sty|cls)$/iu.test(name) && typeof files[name] === 'string');
  const file = path ?? (sources.length === 1 && sources[0]);
  return sources.includes(file) ? { file, command } : null;
}

// TeX may name an internal macro (e.g. mathaccentV for a bar) that never
// appears in the source. Only promote a single, corroborated opening brace.
export function compileRunawayBrace(issue, files, report) {
  if (!report?.path || runawaySource(issue, files)?.file !== report.path) return null;
  const braces = report.issues.filter(({ kind }) => kind === 'unclosed-brace');
  if (braces.length !== 1) return null;
  const [brace] = braces;
  if ((issue.line != null && brace.line > issue.line) || files[report.path][brace.from] !== '{') return null;
  return brace;
}

// A compiler error may come from a closed source tab or arrive before the
// live checker. Use the same bounded syntax reader on the compiled snapshot.
export function runawayOpening(issue, files, live) {
  const origin = runawaySource(issue, files);
  if (!origin) return null;
  const { file: path, command } = origin;
  const text = files[path];
  const reported = live?.path === path && live.text === text && (live.status !== 'limited' || live.issues.length);
  const report = reported ? live : { path, ...scanLiveSourceSyntax(text) };
  const brace = compileRunawayBrace(issue, files, report);
  if (!brace) return null;
  const line = sourceLineRange(text, brace.from, brace.to).fromLine;
  if (issue.line != null && line > issue.line) return null;
  const row = sourceSpanForLines(text, line, line);
  return { ...brace, path, command, line, column: brace.from - row.from + 1 };
}

export function compileRunawayStart(issue, files) {
  const source = runawaySource(issue, files);
  if (!source?.command) return null;
  const { file, command } = source;
  const code = literalSource(files[file]);
  const starters = [...sourceCommands(code)].filter(({ name, to }) =>
    name === command && /^\s*\{/u.test(code.slice(to)) && !texGroup(code, to));
  return starters.length === 1 ? { path: file, line: sourceLineRange(code, starters[0].from, starters[0].to).fromLine } : null;
}

export function textUnderscoreError({ severity, message, path, line }, files, nativeLine) {
  if (severity !== 'error' || !missingDollar.test(message) || typeof nativeLine !== 'string' || !nativeLine.endsWith('_')) return false;
  const source = diagnosedSource(files, path);
  const row = sourceSpanForLines(source, line, line);
  if (!row) return false;
  const code = literalSource(source.slice(0, row.to));
  const fragment = nativeLine.replace(/^\.\.\./u, '');
  const first = code.indexOf(fragment, row.from);
  if (first < 0 || code.indexOf(fragment, first + 1) >= 0) return false;
  const offset = first + fragment.length - 1;
  if ([...sourceCommands(code.slice(row.from, row.to))].some(({ to }) => row.from + to === offset + 1)) return false;
  return !mathBlocks(code, { includeUnclosed: true }).some(({ from, to }) => offset >= from && offset < to);
}

export function validCompileCommandLocation(location) {
  return location && typeof location === 'object' && !Array.isArray(location) && Object.keys(location).length === 2 &&
    typeof location.command === 'string' && /^\\[A-Za-z@]{1,96}$/u.test(location.command) &&
    Number.isSafeInteger(location.offset) && location.offset >= 0;
}

export function compileCommandMatchesSource({ severity, message, path, line, commandLocation }, files) {
  if (severity !== 'error' || !undefinedCommand.test(message) || !validCompileCommandLocation(commandLocation)) return false;
  const source = diagnosedSource(files, path);
  const row = sourceSpanForLines(source, line, line);
  const { command, offset } = commandLocation;
  if (!row || offset < row.from || offset + command.length > row.to || !source.startsWith(command, offset)) return false;
  const code = literalSource(source.slice(0, row.to)).slice(row.from);
  for (const token of sourceCommands(code)) {
    if (token.from + row.from === offset) return '\\' + token.name === command;
  }
  return false;
}

const recoveryHints = new Set([
  'package', 'lua-assets', 'font', 'fontspec-font', 'bibliography', 'reference', 'shell', 'minted-shell',
]);

function authoredError(project, issue) {
  return issue?.severity === 'error' && !issue.index && !issue.runtime &&
    /\.(?:tex|sty|cls)$/i.test(issue.path) && Number.isSafeInteger(issue.line) && issue.line > 0 &&
    typeof project.files[issue.path] === 'string';
}

export function sourceErrorAnchor(project, outcome, issues) {
  if ((project.engine !== 'pdflatex' && project.engine !== 'lualatex') || outcome.success ||
      !Number.isSafeInteger(outcome.exitCode) || outcome.exitCode <= 0 || !outcome.log || outcome.companionIssues ||
      outcome.indexFailure || outcome.bibliographyRecovery || outcome.bibliographyLog || outcome.biberControl ||
      /^TeX rerun \d+ failed/u.test(outcome.error || '')) return null;
  const first = issues.find(({ severity }) => severity === 'error');
  return authoredError(project, first) && !first.packageRepair && !recoveryHints.has(first.hint) ? first : null;
}

export function savedCompileDiagnosticApplies({ path, line }, files) {
  if (path === undefined) return true;
  return Object.hasOwn(files, path) && typeof files[path] === 'string' &&
    (line === undefined || Boolean(sourceSpanForLines(files[path], line, line)));
}
