import { literalSource, sourceCommands, sourceLines } from './authoring.js';
import { resolvedIndexReminder } from './indexing.js';
import { projectIndexProblems } from './indexDiagnostics.js';
import { mapProjectPath } from './synctex.js';
import { compilerSourcePath, glyphtexInputPath, resolveProjectPath } from './projectPaths.js';
import { compileCommandMatchesSource, mismatchedEnvironment, precedingInlineMathCause, runawayHeading, runawayOpening, savedCompileDiagnosticApplies, textUnderscoreError } from './diagnosticSourceDetails.js';
import { sourceLineRange, stripComment, texGroup, topLevelCommands } from './sourceSyntax.js';
import { compileEngineIssueHint } from './compileEngineAdvice.js';

const fileError = /^(.+?):(\d+):\s*(.+)$/;
const terminalInputError = /^File ended while scanning\b/i;
const pdfOutputRecord = /^Output written on (?:"[^"]+\.pdf"|[^"]+\.pdf)[ \t]+\([1-9]\d* pages?(?:,\s+\d+ bytes)?\)\.?\s*$/i;
const runawayInputError = /^(?:File ended while scanning\b|Paragraph ended before\b)/i;
const undefinedCommand = /^Undefined control sequence\.?$/i;
const nativeInputLine = /^l\.(\d+)(?:[ \t]|$)/;
const nativeMacroFrame = /^\\(?:.*->|[A-Za-z@]+[ \t]+\.\.\.)/;
const nativeContextFrame = /^(?:[ \t]+\S|<[^<>]+>(?:[ \t]|$)|\.\.\.$)/;
const luaChunkError = /^([()].*?)?\[\\(?:directlua|latelua)\]:\d+:\s*(.+)$/;
const commandPackages = new Map(Object.entries({
  toprule: 'booktabs', bottomrule: 'booktabs', midrule: 'booktabs', cmidrule: 'booktabs', addlinespace: 'booktabs',
  num: 'siunitx', numlist: 'siunitx', numrange: 'siunitx', qty: 'siunitx', qtylist: 'siunitx', qtyrange: 'siunitx', unit: 'siunitx',
  multirow: 'multirow', dfrac: 'amsmath', tfrac: 'amsmath', overset: 'amsmath', underset: 'amsmath', substack: 'amsmath',
}));
const warningHeader = /^(LaTeX(?: Font)?|Package ([\w.-]+)|Class ([\w.-]+)) Warning:\s*/i;
const boxWarning = /^(?:Overfull|Underfull) \\[hv]box\b/;
const optionalShellNotice = /^Package (?:shellesc Warning: Shell escape disabled|epstopdf Warning: Shell escape feature is not enabled)(?: on input line \d+)?\.?$/iu;
const epstopdfTimestamp = /^\(epstopdf\)[ \t]+date:[ \t]+\d{4}-\d{2}-\d{2}[ \t]+\d{2}:\d{2}:[ \t]*\d{2}[ \t]*$/u;
const fileLogToken = /^(?:\((?:"([^"\r\n]+\.[\w-]+)"|([^\s()<>\[\]]+\.[\w-]+))(?=$|[\s()<>\[\]])|(\)+)|\[\d+(?=$|[\s\]])|\]|<[^<>]+>)/;
const logStart = /^(?:[!()[\]\\]|(?:Package|Class|LaTeX(?: Font)?) .+?(?:Info|Warning|Error):|Missing character:|File:|Output written on|Here is how much|No file |See the )/i;
const shellRestriction = /\b(?:shell[- ]escape(?: flag)? (?:is )?(?:disabled|not enabled|required)|requires (?:unrestricted )?shell[- ]escape|must invoke .+?-shell-escape|runsystem\(.+\)\.\.\.disabled)\b/i;
const mintedExecutable = /\b(?:minted executable is unavailable or disabled|minted v3\+ executable is not installed|you must have .*?pygmentize.*? installed)\b/i;
const missingStyle = /^(?:LaTeX Error:\s*)?(?:file|package)\s+[^\r\n]+?\.(?:sty|cls)['’"]?\s+(?:was\s+)?not found\b/i;
export function missingCompilePackage(issue) {
  if (issue.severity !== 'error' || !missingStyle.test(issue.message)) return null;
  return /(?:file|package)\s+[`'‘“"]?([A-Za-z0-9_.-]{1,180}\.(?:sty|cls))(?=[`'’”"\s])/iu.exec(issue.message)?.[1] ?? null;
}

const missingMintedStyle = /^(?:LaTeX Error:\s*)?File [\x60'‘“"]minted\.sty['’”"] (?:was )?not found\.?$/iu;
export const compileIssueLimit = 200;
const compileLogLimit = 600_000;

export function compileTranscript(text) {
  const cutoff = Math.max(0, text.length - compileLogLimit);
  if (!cutoff) return { log: text, logTruncated: false };
  let from = cutoff;
  if (text[cutoff - 1] !== '\n') {
    const boundary = text.indexOf('\n', cutoff) + 1;
    // TeX normally wraps its log lines. Keep the suffix of an exceptionally long line.
    if (boundary > cutoff && boundary - cutoff <= 512) from = boundary;
  }
  const first = text.charCodeAt(from);
  if (first >= 0xdc00 && first <= 0xdfff) from++;
  return { log: text.slice(from), logTruncated: true };
}

// Some engine transcripts omit blank lines between warnings and errors.
// Only count a file-style prefix here, not a citation key such as doi:10:abc.
const startsFileReport = row => /\.[\w-]+$/u.test(fileError.exec(row)?.[1] ?? '');

function inputLine(message) {
  const source = /\bon input line (\d+)\.?\s*$/.exec(message);
  const box = boxWarning.test(message) && /(?:detected at line|at lines?) (\d+)(?:--\d+)?\s*$/.exec(message);
  return Number((source || box)?.[1]) || undefined;
}

function warningBody(message) {
  return message.replace(warningHeader, '');
}

export function compileWarningTopic(message) {
  const missingEntry = /^(?:BibTeX|Biber) Warning: I didn.t find a database entry for ["']([^"']+)["']/i.exec(message);
  if (missingEntry) return { type: 'citation', key: missingEntry[1] };
  const body = warningBody(message);
  const undefinedKey = /^(Citation|Reference) [\u0027\u0060\u2018]([^\u0027\u0060\u2019\r\n]+)[\u0027\u2019]\s+(?:on (?:page|input line) \S+\s+)*undefined\b/i.exec(body);
  if (undefinedKey) return { type: undefinedKey[1].toLowerCase(), key: undefinedKey[2] };
  const missingFormat = /^cref reference format for label type [\u0027\u0060\u2018]([^\u0027\u0060\u2019\r\n]+)[\u0027\u2019]\s+undefined\b/i.exec(body);
  if (missingFormat) return { type: 'reference-format', key: missingFormat[1] };
  const duplicate = /^Label [\u0027\u0060\u2018]([^\u0027\u0060\u2019\r\n]+)[\u0027\u2019]\s+multiply defined\b/i.exec(body);
  if (duplicate) return { type: 'duplicate', key: duplicate[1] };
  const summary = /^There were (undefined references|undefined citations|multiply-defined labels)\.?$/i.exec(body);
  if (summary) return { type: 'summary', key: summary[1].toLowerCase() };
  return { type: boxWarning.test(body) ? 'box' : 'warning' };
}

function readLogFiles(entry, files, logFilePath) {
  let closed;
  let row = entry.trimStart();
  for (let token = fileLogToken.exec(row); token; token = fileLogToken.exec(row)) {
    const [, quoted, name, closes] = token;
    if (quoted || name) files.push(logFilePath(quoted || name));
    closed = closes ? files.at(-closes.length) : undefined;
    if (closes) files.length = Math.max(0, files.length - closes.length);
    row = row.slice(token[0].length).trimStart();
  }
  // A path broken by TeX's print width still starts a new input. Until it
  // closes, its warnings must not borrow the enclosing manuscript's name.
  if (/^\((?:"|(?:[a-z]:)?[\\/]|\.{1,2}[\\/])/i.test(row)) files.push(undefined);
  return row ? undefined : closed;
}

function boxSample(message, row = '') {
  if (!message.startsWith('Overfull \\hbox ')) return undefined;
  // TeX can show the entire overflowing line as a single literal font run.
  // Leave wrapped traces, ligature notation and mixed fonts to the source-row location.
  return /^[ \t]*\[\][ \t]*\|?[ \t]*\\[^\s\\/]+(?:\/[^\s\\]+){2,}[ \t]+([^\\[\]|\r\n]{1,120})\|[ \t]*$/u.exec(row)?.[1]?.trim();
}

function atLogLineWidth(line) {
  const width = /[^\x00-\x7F]/.test(line) ? new TextEncoder().encode(line).length : line.length;
  return width === 79 || width === 1024;
}

function logWarnings(entries, logFilePath) {
  const warnings = [];
  const files = [];
  let boxDetails = false;
  for (let index = 0; index < entries.length; ++index) {
    const entry = entries[index];
    const head = warningHeader.exec(entry);
    const box = boxWarning.test(entry);
    if (!head && !box) {
      if (logFilePath && !boxDetails) readLogFiles(entry, files, logFilePath);
      if (!entry.trim()) boxDetails = false;
      continue;
    }
    boxDetails = box;
    const owner = head?.[2] || head?.[3] || head?.[1];
    let message = entry.trim();
    if (head) {
      let last = entry;
      for (let end = index + 1; end < entries.length && end <= index + 6; ++end) {
        const row = entries[end].trim();
        if (!row || warningHeader.test(row) || boxWarning.test(row)) break;
        const prefix = /^\(([^)]+)\)\s*/.exec(row);
        if (prefix && prefix[1] === owner) message += ' ' + row.slice(prefix[0].length);
        else if (inputLine(message) || startsFileReport(row)) break;
        else if (!logStart.test(row) && (last.trimEnd().length >= 65 || /on input line \d+\.$/.test(row))) {
          // TeX can break a word at the engine's print width.
          const splitWord = atLogLineWidth(last) && !/\s$/.test(last) && !/^\s/.test(entries[end]);
          message += (splitWord ? '' : ' ') + row;
        }
        else break;
        last = entries[end];
      }
    }
    const line = inputLine(message);
    const path = box && line ? files.at(-1) : undefined;
    warnings.push({ first: warningBody(entry.trim()), message, owner, line, path, sample: path && boxSample(message, entries[index + 1]) });
  }
  return warnings;
}

function fallbackWarning(item) {
  const box = boxWarning.test(item.message);
  return item.package && !box && !warningHeader.test(item.message)
    ? 'Package ' + item.package + ' Warning: ' + item.message : item.message;
}

function matchedWarning(item, entry) {
  if (entry.claimed || item.package && entry.owner !== item.package || item.line && entry.line && item.line !== entry.line) return false;
  const structured = warningBody(item.message).trim();
  const logged = warningBody(entry.message);
  return structured && (logged === structured || entry.first === structured || logged.startsWith(structured + ' '));
}

function packageErrorDetails(entries, index, headline) {
  if (!mismatchedEnvironment.test(headline) && headline.includes(' on input line ') && atLogLineWidth(entries[index])) {
    const joined = headline + (entries[index + 1] ?? '');
    if (mismatchedEnvironment.test(joined)) return joined;
  }
  const owner = /^Package ([\w.-]+) Error:/i.exec(headline)?.[1] ??
    /^(?:(?:Critical|Fatal) )?(?:Package|Class) (ctex(?:art|book|rep|beamer)?|fontspec|xeCJK) Error:/i.exec(headline)?.[1];
  if (!owner) return headline;
  const parts = [headline.trimEnd()];
  for (const row of entries.slice(index + 1, index + 7)) {
    const prefix = /^\s*\(([^)]+)\)\s*/.exec(row);
    if (prefix?.[1] !== owner) break;
    parts.push(row.slice(prefix[0].length).trim());
  }
  const message = parts.join(' ');
  if (owner !== 'minted') return message;

  // Minted v3 can hard-wrap its executable failure without the package prefix.
  let continued = message;
  for (let next = index + parts.length; next <= index + 6; next++) {
    const row = entries[next];
    if (!row?.trim() || !atLogLineWidth(entries[next - 1]) || logStart.test(row.trimStart()) || startsFileReport(row.trimStart()) ||
        /^(?:l\.\d+|Type |For immediate help|\s*<)/.test(row)) break;
    continued += row;
  }
  return mintedExecutable.test(continued) || shellRestriction.test(continued) ? continued.trimEnd() : message;
}

function writtenPdfRecord(entries, index) {
  let record = entries[index];
  if (!record.startsWith('Output written on ')) return false;
  // TeX can wrap the filename, page count or byte count inside one output record.
  for (const continuation of entries.slice(index + 1, index + 8)) {
    if (pdfOutputRecord.test(record)) return true;
    if (!continuation || /^(?:!|Output written on |Transcript written on |Here is how much )/u.test(continuation)) break;
    record += continuation;
  }
  return pdfOutputRecord.test(record);
}

function runawayInputReports(entries, pathFor, logFilePath, success) {
  const reports = [];
  const files = [];
  let scanned = 0;
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index].trimEnd();
    const located = fileError.exec(entry);
    const message = located?.[3] ?? /^!\s+(.*)$/.exec(entry)?.[1];
    if (!message || !runawayInputError.test(message)) continue;
    const start = Math.max(0, index - 4);
    let context = index - 1;
    while (context >= start && !/^Runaway (?:argument|definition|text)\?\s*$/i.test(entries[context])) context--;
    const compilerContext = context >= start ? entries[context].trim() : undefined;
    const sourceFrame = located && nativeErrorContext(entries, index)
      .some((row) => nativeInputLine.exec(row)?.[1] === located[2]);
    const inputFrame = /^<(?:inserted text|to be read again)>(?:[ \t]|$)/u.test(entries[index + 1]?.trimStart() ?? '');
    const recoveryFrame = !success && inputFrame && (compilerContext ||
      entries.slice(index + 1, index + 12).some((row) => /^!\s*Emergency stop\./u.test(row)));
    // Plain TeX output can contain an error-shaped heading even in a failed run.
    if (!sourceFrame && !recoveryFrame) continue;
    // At EOF TeX closes the failing input *before* it prints the runaway
    // argument. The file:line header can therefore point at the parent's
    // \input command. Paragraph errors still belong to the current frame.
    let input, excerpt;
    if (compilerContext === 'Runaway argument?') {
      let closed;
      while (scanned < context) closed = readLogFiles(entries[scanned++], files, logFilePath);
      input = terminalInputError.test(message) ? closed : files.at(-1);
      if (context + 1 < index) excerpt = entries[context + 1].trim();
    }
    reports.push({ message, path: pathFor(located?.[1]), line: located && Number(located[2]), compilerContext, input, excerpt });
  }
  return reports;
}

function nativeErrorContext(entries, index) {
  const start = index + 1;
  let input = start;
  while (input < entries.length && (nativeContextFrame.test(entries[input]) || nativeMacroFrame.test(entries[input]))) input++;
  return nativeInputLine.test(entries[input] ?? '') ? entries.slice(start, input + 2) : [];
}

function nativeSourceErrors(result, sourcePath, entries, project) {
  const primaryStem = /\.tex$/i.test(project.main) && project.main.replace(/\.tex$/i, '');
  const generated = new Set(result.generatedTexInputs?.map(sourcePath));
  const errors = (result.nativeErrors || []).flatMap((text) => {
    const context = text.split(/\r?\n/);
    const report = fileError.exec(context[0]);
    if (!report) return [];
    let path = sourcePath(report[1]);
    // The native callback can use the primary job stem. A real file at that
    // extensionless path makes the callback name ambiguous.
    if (primaryStem && resolveProjectPath(project.main, report[1]) === primaryStem) {
      path = Object.hasOwn(project.files, primaryStem) ? undefined : project.main;
    }
    const message = packageErrorDetails(context, 0, report[3]);
    return [{ message, line: report[2], path: generated.has(path) ? undefined : path }];
  });
  const undefinedErrors = errors.filter(({ message }) => undefinedCommand.test(message));
  if (undefinedErrors.length === 1) {
    // The callback identifies the real file and line. XeTeX prints the failing
    // token only in the transcript. The one native error must have one header.
    const contexts = entries.flatMap((row, index) => /^!\s+Undefined control sequence\.?\s*$/i.test(row)
      ? [{ header: row, context: nativeErrorContext(entries, index) }] : []);
    const error = undefinedErrors[0];
    error.message = 'Undefined control sequence.';
    if (contexts.length === 1) {
      const { context: [first, ...context] } = contexts[0];
      Object.assign(error, contexts[0]);
      error.sourceExpansion = Boolean(error.path && nativeMacroFrame.test(first || '')
        && context.some((row) => nativeInputLine.exec(row)?.[1] === error.line));
    }
  }
  return errors;
}

function directFileErrors(entries, exactPath) {
  return entries.flatMap((entry, index) => {
    const report = fileError.exec(entry);
    return report && undefinedCommand.test(report[3])
      ? [{ message: report[3], path: exactPath(report[1]), line: report[2], header: entry, context: nativeErrorContext(entries, index) }] : [];
  });
}

function undefinedCommandExcerpt({ header, context = [], line }) {
  const end = context.findIndex((entry) => nativeInputLine.test(entry));
  if (!header || end < 0 || nativeInputLine.exec(context[end])[1] !== line) return undefined;
  const continuation = context[end + 1];
  const through = end + (/^[ \t]+\S/.test(continuation || '') ? 2 : 1);
  return [header, ...context.slice(0, through)].join('\n');
}

function locatedUndefinedCommand(context = [], row, line) {
  const inputLine = /^l\.(\d+)[ \t]+(.+?)[ \t]*$/;
  const inputAt = context.findIndex((entry) => inputLine.test(entry));
  if (inputAt < 0) return null;
  const [, printedLine, shown] = inputLine.exec(context[inputAt]);
  if (printedLine !== line) return null;
  const direct = inputAt === 0;
  const argument = !direct && /^<argument>[ \t]+(.+?)[ \t]*$/.exec(context[0])?.[1];
  const command = /\\([A-Za-z@]+)$/.exec(direct ? shown : argument || '')?.[1];
  if (!command) return null;

  const matches = [...sourceCommands(row.raw)].filter(({ name }) => name === command);
  let located;
  if (direct) {
    located = matches.filter(({ to }) => {
      const prefix = row.raw.slice(0, to).trimStart();
      return shown.startsWith('...') ? prefix.endsWith(shown.slice(3)) : prefix === shown;
    });
  } else {
    const continuation = context.slice(1, inputAt);
    if (continuation.some((entry) => !/^[ \t]/.test(entry))) return null;
    const literal = shown.startsWith('...') ? shown.slice(3) : shown;
    const displayedAt = shown.startsWith('...') ? row.raw.indexOf(literal) : row.raw.length - row.raw.trimStart().length;
    if (displayedAt < 0 || !row.raw.startsWith(literal, displayedAt) ||
        row.raw.indexOf(literal, displayedAt + 1) !== -1) return null;
    const tokens = (value) => value.replace(/\s+/g, '');
    const before = tokens(argument);
    const after = tokens(continuation.join(''));
    located = matches.filter(({ to }) =>
      tokens(row.raw.slice(0, to)).endsWith(before) && tokens(row.raw.slice(to)).startsWith(after));
    if (located.length === 1) {
      const [{ from, to }] = located;
      if (from < displayedAt || to > displayedAt + literal.length) return null;
    }
  }
  if (located.length !== 1) return null;
  return { name: command, offset: row.start + located[0].from, direct };
}

function undefinedCommandDetails(entries, reports, project) {
  const loaded = new Set(entries.flatMap((entry) => /^Package: ([\w.-]+)\s/.exec(entry)?.[1] ?? []));
  const details = new Map();
  for (const report of reports) {
    const { path, line, context } = report;
    const source = path && /\.tex$/i.test(path) && Object.hasOwn(project.files, path) && project.files[path];
    if (typeof source !== 'string') continue;
    const key = path + ':' + line;
    if (details.has(key)) {
      details.set(key, null);
      continue;
    }
    const row = sourceLines(literalSource(source))[Number(line) - 1];
    const compileExcerpt = row && undefinedCommandExcerpt(report);
    const match = row && locatedUndefinedCommand(context, row, line);
    if (!match) {
      details.set(key, compileExcerpt ? { compileExcerpt } : null);
      continue;
    }
    const commandLocation = { command: '\\' + match.name, offset: match.offset };
    const needed = match.direct && commandPackages.get(match.name);
    const packageRepair = needed && !loaded.has(needed) && { ...commandLocation, package: needed };
    details.set(key, { commandLocation, ...(packageRepair ? { packageRepair } : {}), ...(compileExcerpt ? { compileExcerpt } : {}) });
  }
  return details;
}

function matchesLuaInput(frame, line, source) {
  if (typeof source !== 'string') return false;
  const excerpt = frame.slice(line[0].length).trim();
  const row = sourceLines(source)[Number(line[1]) - 1]?.raw.trim();
  if (!row || !excerpt || excerpt === '...') return false;
  return excerpt.startsWith('...') ? row.includes(excerpt.slice(3)) : row.startsWith(excerpt);
}

function luaRuntimeError(entries, index, inputPath, logFilePath, files) {
  if (entries[index + 1]?.trim() !== 'stack traceback:') return null;
  const headline = entries[index].trimStart();
  const chunk = luaChunkError.exec(headline);
  const script = !chunk && fileError.exec(headline);
  if (!chunk && !script?.[1].endsWith('.lua')) return null;

  const start = index + 2;
  let end = start;
  while (/^[ \t]+\S/.test(entries[end] ?? '')) end++;
  const through = end - 1;
  if (chunk) {
    // Lua reports a position inside its chunk. Only this trace's following TeX input row identifies a physical line.
    const [, opening, message] = chunk;
    const frame = entries[end] ?? '';
    const line = nativeInputLine.exec(frame);
    const opened = [];
    if (opening) readLogFiles(opening, opened, logFilePath);
    if (line && inputPath && (opened.at(-1) === inputPath || matchesLuaInput(frame, line, files[inputPath]))) {
      return { message, path: inputPath, line: line[1], through };
    }
    return { message, through };
  }

  const [, name, line, message] = script;
  const path = logFilePath(name);
  if (path) return { message, path, line, through };
  // LuaTeX can append a script error to a newly opened TeX file marker without adding a space.
  for (let row = start; row < end; row++) {
    const frame = fileError.exec(entries[row].trimStart());
    if (!frame?.[1].endsWith('.lua') || frame[2] !== line || !name.endsWith(frame[1])) continue;
    const marker = name.slice(0, -frame[1].length);
    const opening = fileLogToken.exec(marker);
    const scriptPath = (opening?.[1] || opening?.[2]) && opening[0] === marker && logFilePath(frame[1]);
    if (scriptPath) return { message, path: scriptPath, line, through };
  }
  return { message, through };
}

function atTopLevel(source, end) {
  let depth = 0;
  for (const [token] of source.slice(0, end).matchAll(/\\[\\{}]|[{}]/gu)) {
    if (token === '{') depth++;
    if (token === '}') {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

// TeX reads ahead to the next token before reporting a missing package.
// Correct the source link only for an unambiguous literal declaration in the
// reported file. Preserve the compiler transcript and indirect dependencies.
function missingDeclarationLine(issue, source) {
  const filename = missingCompilePackage(issue);
  if (!filename || typeof source !== 'string' || !issue.line) return;
  const commands = filename.endsWith('.cls') ? ['documentclass', 'LoadClass', 'LoadClassWithOptions'] :
    ['usepackage', 'RequirePackage', 'RequirePackageWithOptions'];
  const code = literalSource(source);
  let found;
  for (const command of topLevelCommands(code)) {
    if (command.name === 'endinput' || command.name === 'begin' && texGroup(code, command.to)?.text.trim() === 'document') break;
    if (!commands.includes(command.name)) continue;
    const options = texGroup(code, command.to, '[', ']');
    const group = texGroup(code, options?.to ?? command.to);
    if (!group || !group.text.split(',').some(value => value.trim() === filename.slice(0, -4))) continue;
    if (found) return;
    const { fromLine, toLine } = sourceLineRange(code, command.from, group.to);
    if (fromLine <= issue.line && issue.line <= toLine + 1) found = fromLine;
  }
  return found;
}

function standardMintedDeclarationLine(source) {
  if (typeof source !== 'string' || source.length > 128 * 1024) return null;
  let opening;
  const code = literalSource(source, undefined, { onFenceStart(name, offset) {
    if (name === 'minted') opening ??= offset;
  } });
  const declaration = /^[ \t]*\\usepackage[ \t]*\{minted\}[ \t]*\r?$/mu.exec(code);
  const begin = /^[ \t]*\\begin[ \t]*\{document\}[ \t]*\r?$/mu.exec(code);
  const end = /^[ \t]*\\end[ \t]*\{document\}[ \t]*\r?$/mu.exec(code);
  if (!declaration || !begin || !end || opening === undefined ||
      declaration.index >= begin.index || opening <= begin.index || opening >= end.index) return null;

  // Match only normal, literal minted use. A possible altered cache or a
  // dynamically loaded preamble leaves the compiler's generic hint intact.
  const beforeBlock = code.slice(0, opening);
  const packageLoads = [...beforeBlock.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]\r\n]*\]\s*)?\{[^}\r\n]*\bminted\b[^}\r\n]*\}/gu)];
  if (packageLoads.length !== 1 ||
      /\\(?:if[A-Za-z@]*|PassOptionsToPackage|setminted(?:inline)?|input|include|endinput|csname|catcode)\b/u.test(beforeBlock) ||
      /\b(?:frozencache|finalizecache)\b|\\documentclass\s*\[[^\]\r\n]*\bdraft\b/u.test(beforeBlock) ||
      !atTopLevel(beforeBlock, declaration.index) || !atTopLevel(beforeBlock, opening)) return null;
  const lineStart = source.lastIndexOf('\n', opening) + 1;
  const block = source.slice(lineStart, end.index);
  if (!/^[ \t]*\\begin[ \t]*\{minted\}[ \t]*\{[A-Za-z][\w+-]*\}[ \t]*(?:%[^\r\n]*)?\r?\n/u.test(block) ||
      !/^[ \t]*\\end[ \t]*\{minted\}[ \t]*\r?$/mu.test(block)) return null;
  return sourceLineRange(source, declaration.index, declaration.index + 1).fromLine;
}

function hint(message, engine, severity) {
  if (/-eps-converted-to\.pdf\b|Unknown graphics extension:\s*\.eps\b|epstopdf.*(?:not found|failed|conversion was skipped)/iu.test(message)) return 'figure-eps';
  if (/Unknown graphics extension:\s*\.(?:gif|webp|svg|tiff?)\b/iu.test(message)) return 'figure-raster';
  if (/^biber:|requires biber|please \(re\)run biber|did not produce a bibliography/i.test(message)) return 'bibliography';
  if (severity === 'error') {
    const shell = shellRestriction.test(message);
    if (/^Package minted Error:/i.test(message) && (shell || mintedExecutable.test(message))) return 'minted-shell';
    if (shell) return 'shell';
    if (/^(?:LaTeX Error:\s*)?Misplaced alignment tab character &\.?$/iu.test(message)) return 'text-ampersand';
    if (/^(?:Too many \}'s|Extra \}, or forgotten \\endgroup)\.?$/iu.test(message)) return 'extra-brace';
    if (/^(?:LaTeX Error:\s*)?\\begin\{[^}]+\} on input line \d+ ended by \\end\{/u.test(message)) return 'environment-mismatch';
  }
  if (/unicode character|fontspec requires|requires (?:either )?XeTeX/i.test(message)) return 'unicode';
  if (/undefined control sequence/i.test(message)) return 'command';
  if (engine === 'lualatex' && (/^LuaLaTeX could not load the fmt-lualatex runtime bundle\./.test(message)
    || /^module 'pdftexcmds' not found\b/.test(message)
    || /\(type 1\): cannot open file for reading 'cm(?:ex|mi|sy)\d+\.pfb'/.test(message))) return 'lua-assets';
  if (severity === 'error' && /^Package fontspec Error:\s+The font\b.*\bcannot be found\b/is.test(message)) return 'fontspec-font';
  if (/metric \(TFM\) file/i.test(message)) return engine === 'xelatex' ? 'xe-font-metrics' : 'font';
  if (/file .+ not found|package .+ not found|cannot find/i.test(message)) {
    if (engine !== 'xelatex') return 'package';
    return missingStyle.test(message) ? 'xe-package' : 'xe-file';
  }
  if (/undefined (?:references|citations)|reference .+ undefined|citation .+ undefined/i.test(message)) return 'reference';
  if (runawayInputError.test(message) || /runaway argument|missing \}|extra }/i.test(message)) return 'brace';
  return null;
}

function dottedMainOutputMismatch(message, { engine, main }) {
  if (engine !== 'xelatex' || typeof main !== 'string') return false;
  const filename = main.split('/').at(-1);
  const stem = filename.replace(/\.tex$/i, '');
  return filename !== stem && stem.includes('.') && [stem, filename].some((name) =>
    message === 'XeTeX produced no `' + name + '.xdv`, so there is nothing to convert to PDF');
}

export function importedBibliographyIssue(result, path) {
  const log = result.log || '';
  const filename = path.split('/').at(-1);
  const mismatches = /Package biblatex (?:Warning|Error): File [\u0027\u0060\u2018]([^\u0027\u0060\u2019\r\n]+\.bbl)[\u0027\u2019]\s+(?:is wrong format version|not created by biblatex)\b/gi;
  for (const [, reported] of ((result.error || '') + '\n' + log).matchAll(mismatches)) {
    const file = reported.replace(/^(?:\.\/|\/)/, '');
    if (file === path || file === filename) return { path, kind: 'format' };
  }
  if (!result.bibliographyContext?.control || !/Please \(re\)run Biber\b/i.test(log)) return null;
  const keys = [...new Set(logWarnings(log.split(/\r?\n/)).filter(({ owner }) => owner === 'LaTeX' || owner === 'biblatex')
    .map(({ message }) => compileWarningTopic(message)).filter(({ type }) => type === 'citation').map(({ key }) => key))];
  return keys.length ? { path, kind: 'citations', keys } : null;
}

function compilerDiagnosticPaths(project) {
  const paths = Object.keys(project.files);
  function sourcePath(name) {
    if (!name) return undefined;
    if (project.engine !== 'xelatex') return mapProjectPath(name, paths, project.main, project.engine);
    // GlyphTeX logs the file key from the main document's virtual working directory.
    const path = resolveProjectPath(project.main, name);
    return compilerSourcePath(path, paths);
  }
  function logFilePath(name) {
    if (!name) return undefined;
    const virtual = glyphtexInputPath(project.main, name);
    const path = virtual ?? (name.startsWith('/') ? name.slice(1) : resolveProjectPath(project.main, name));
    if (project.engine !== 'xelatex' || virtual || !name.startsWith('/')) return compilerSourcePath(path, paths);
    // Log scopes can name runtime files with the same basename as a project input.
    return paths.includes(path) ? path : undefined;
  }
  // BusyTeX prints native file errors relative to the entry's working directory.
  const plainErrorPath = project.engine === 'xelatex' ? sourcePath : logFilePath;
  return { paths, sourcePath, logFilePath, plainErrorPath };
}

// Coordinates address the retained raw transcript, including its original line endings.
export function compileLogRange(log, issue, project) {
  if (!log || typeof log !== 'string' || !project?.main || !project.files || issue?.severity !== 'error' ||
      issue.runtime || issue.index || !issue.path || !Number.isSafeInteger(issue.line) ||
      !savedCompileDiagnosticApplies(issue, project.files) ||
      (issue.commandLocation && !compileCommandMatchesSource(issue, project.files))) return null;
  const { plainErrorPath } = compilerDiagnosticPaths(project);
  const entries = log.split(/\r?\n/);
  const excerpt = typeof issue.compileExcerpt === 'string' && issue.compileExcerpt ? issue.compileExcerpt.split(/\r?\n/) : null;
  let range = null;
  let next = 0;
  for (const [index, entry] of entries.entries()) {
    const from = next;
    let to = from + entry.length;
    next = to + (log[to] === '\r' ? 2 : 1);
    const report = fileError.exec(entry);
    let message;
    if (report) {
      if (Number(report[2]) !== issue.line || plainErrorPath(report[1]) !== issue.path) continue;
      message = packageErrorDetails(entries, index, report[3]).trim();
    } else if (project.engine === 'xelatex' && excerpt?.[0] === entry &&
        excerpt.some(row => Number(nativeInputLine.exec(row)?.[1]) === issue.line)) {
      // The native callback owns the source path, while this exact excerpt identifies the raw block.
      message = /^!\s+(.+)$/u.exec(entry)?.[1].trim();
    }
    if (!message || (message !== issue.message && !(undefinedCommand.test(message) && undefinedCommand.test(issue.message)))) continue;
    if (excerpt && !excerpt.every((row, offset) => entries[index + offset] === row)) continue;
    if (range) return null;
    for (let offset = 1; offset < (excerpt?.length ?? 1); offset++) {
      to += (log[to] === '\r' ? 2 : 1) + excerpt[offset].length;
    }
    range = { from, to, line: index + 1 };
  }
  return range;
}

export function diagnostics(result, project, { directSourceErrors = false, packageMirrorOff = false } = {}) {
  if (result.companionIssues) return result.companionIssues.slice(0, compileIssueLimit);
  const parsed = [];
  const seen = new Set();
  const { paths, sourcePath, logFilePath, plainErrorPath } = compilerDiagnosticPaths(project);
  const log = result.log || '';
  const entries = log.split(/\r?\n/);
  const writtenPdf = entries.findLastIndex((_line, index) => writtenPdfRecord(entries, index));
  const stoppedWithoutPdf = entries.findLastIndex((line) => /==>\s*Fatal error occurred, no output PDF file produced[!.]?\s*$/i.test(line));
  const producedPdf = Boolean(result.pdf?.byteLength) || writtenPdf > stoppedWithoutPdf;
  const fatalErrors = [];
  // The XeTeX callback has the native input path. The log parser alone can
  // mistake document-generated text for a file scope.
  const nativeErrors = project.engine === 'xelatex' ? nativeSourceErrors(result, sourcePath, entries, project) : [];
  let commands;
  let mintedDeclaration;
  if (!result.success && /Undefined control sequence/i.test(log)) {
    const reports = project.engine === 'xelatex' ? nativeErrors : directFileErrors(entries, logFilePath);
    commands = undefinedCommandDetails(entries, reports, project);
  }
  function add(severity, message, path, line, index, boxText) {
    message = message.trim();
    const fatal = severity === 'error' && !result.success && !producedPdf && terminalInputError.test(message);
    const target = fatal ? fatalErrors : parsed;
    if (!message || target.length >= compileIssueLimit) return;
    const engineHint = severity === 'error' && !result.success && !index && compileEngineIssueHint(message, project.engine);
    // Retain the first original source diagnostic for a character run. The transcript still contains every error.
    const key = engineHint === 'cjk-engine' ? engineHint : [severity, message, path, line, index?.line].join(':');
    if (seen.has(key)) return;
    seen.add(key);
    const commandError = severity === 'error' && undefinedCommand.test(message);
    const command = commandError && commands?.get(path + ':' + line);
    const expansion = commandError && nativeErrors.some((report) => report.sourceExpansion && report.path === path && report.line === line);
    let hintCode = engineHint || (expansion ? 'command-expansion' : hint(message, project.engine, severity));
    if (hintCode === 'package' && packageMirrorOff && missingStyle.test(message)) hintCode = 'package-mirror-off';
    // GlyphTeX can report a missing style before it has a native input location.
    const unlocatedXe = project.engine === 'xelatex' && !path && !line;
    if (!result.success && severity === 'error' && missingMintedStyle.test(message) &&
        (unlocatedXe || (path === project.main && line))) {
      if (mintedDeclaration === undefined) mintedDeclaration = standardMintedDeclarationLine(project.files[project.main]);
      if (mintedDeclaration !== null &&
          (unlocatedXe || Number(line) === mintedDeclaration || Number(line) === mintedDeclaration + 1)) hintCode = 'minted-shell';
    }
    const issue = { severity, message, path, line: line ? Number(line) : undefined,
      hint: hintCode,
      ...(fatal && { fatal }), ...(index ? { index } : {}), ...(boxText ? { boxText } : {}), ...(command || {}) };
    const declaration = missingDeclarationLine(issue, project.files[path]);
    if (declaration) issue.line = declaration;
    const possibleCause = precedingInlineMathCause(issue, project.files);
    if (possibleCause) issue.possibleCause = possibleCause;
    else if (/^Missing \$ inserted\.?$/iu.test(message) && issue.line) {
      const raw = entries.findIndex((entry) => {
        const report = fileError.exec(entry);
        return report && Number(report[2]) === issue.line && plainErrorPath(report[1]) === path && report[3].trim() === message;
      });
      const context = raw < 0 ? [] : nativeErrorContext(entries, raw);
      const needle = context.find((row) => nativeInputLine.exec(row)?.[1] === String(issue.line));
      if (needle && textUnderscoreError(issue, project.files, needle.replace(/^l\.\d+\s*/u, ''))) issue.hint = 'text-underscore';
    }
    target.push(issue);
    return issue;
  }
  const hasError = () => fatalErrors.length || parsed.some((item) => item.severity === 'error');
  const structured = result.diagnostics || [];
  const indexFailure = !result.success && result.indexFailure;
  const handledIndexes = [...(result.indexContext?.inputs || [])];
  if (indexFailure) {
    handledIndexes.push(indexFailure.input);
    for (const { message, location, guide } of projectIndexProblems(indexFailure, project)) {
      add('error', message, location?.path, location?.line, guide);
    }
  }
  if (nativeErrors.length) {
    for (const { message, path, line } of nativeErrors) add('error', message, path, line);
  } else {
    for (const item of structured) {
      if (item.severity !== 'error') continue;
      add('error', item.message, sourcePath(item.file), item.line);
    }
  }
  const luaFiles = !result.success && !indexFailure && project.engine === 'lualatex' ? [] : null;
  const readPlainErrors = !nativeErrors.length && !structured.length && !indexFailure;
  const errorLines = readPlainErrors || luaFiles ? entries : [];
  let pending;
  const lineCounts = directSourceErrors ? new Map() : null;
  for (let index = 0; index < errorLines.length; ++index) {
    const entry = errorLines[index];
    if (luaFiles) {
      readLogFiles(entry, luaFiles, logFilePath);
      const failure = luaRuntimeError(errorLines, index, luaFiles.at(-1), logFilePath, project.files);
      if (failure) {
        add('error', failure.message, failure.path, failure.line);
        index = failure.through;
        pending = null;
        continue;
      }
      // A chunk index without a traceback is not a file diagnostic. The runtime can log these while recovering.
      if (luaChunkError.test(entry.trimStart())) continue;
    }
    if (!readPlainErrors || warningHeader.test(entry) || boxWarning.test(entry)) continue;
    // epstopdf logs a date whose minutes and seconds resemble TeX file:line output.
    const match = epstopdfTimestamp.test(entry) ? null : fileError.exec(entry);
    if (match) {
      if (/^==>\s*Fatal error occur/i.test(match[3]) && hasError()) continue;
      const path = plainErrorPath(match[1]);
      if (directSourceErrors) {
        if (!path || !/\.(?:tex|sty|cls)$/iu.test(path) || typeof project.files[path] !== 'string') continue;
        const line = Number(match[2]);
        if (!Number.isSafeInteger(line) || line < 1) continue;
        if (!lineCounts.has(path)) {
          const source = project.files[path];
          lineCounts.set(path, sourceLineRange(source, source.length + 1, source.length + 1).toLine);
        }
        if (line > lineCounts.get(path)) continue;
      }
      const message = pending && /^Emergency stop\./i.test(match[3]) ? pending : packageErrorDetails(errorLines, index, match[3]);
      add('error', message, path, match[2]);
      pending = null;
      if (directSourceErrors && parsed.length + fatalErrors.length >= compileIssueLimit) break;
    } else if (directSourceErrors) {
      continue;
    } else if (/^!\s+/.test(entry)) {
      pending = packageErrorDetails(errorLines, index, entry.replace(/^!\s+(?:LaTeX Error:\s*)?/, ''));
    } else if (pending && /^l\.\d+/.test(entry)) {
      add('error', pending, project.main, /^l\.(\d+)/.exec(entry)[1]);
      pending = null;
    }
  }
  if (directSourceErrors) return [...fatalErrors, ...parsed].slice(0, compileIssueLimit);
  if (!indexFailure) {
    // The engine can omit these messages when its callback has already reported a source error.
    for (const { message, path, line, compilerContext, input, excerpt } of runawayInputReports(entries, plainErrorPath, logFilePath, result.success)) {
      const previous = [...fatalErrors, ...parsed].find((issue) => issue.severity === 'error' && issue.message === message &&
        (!path || issue.path === path) && (!line || issue.line === line));
      const issue = previous ?? add('error', message, path, line);
      if (issue && compilerContext) issue.compilerContext = compilerContext;
      if (!issue || !input || !excerpt?.startsWith('{') || !/\.tex$/iu.test(input)) continue;
      const opening = runawayOpening({ ...issue, path: input, line: undefined }, project.files);
      const source = project.files[input];
      const row = opening && runawayHeading(source, opening);
      if (!row) continue;
      const title = stripComment(source.slice(opening.to, row.to)).trimEnd().replace(/[ \t]+/gu, ' ');
      // TeX truncates long arguments with a literal \ETC. A shorter
      // unrelated title must not match the beginning of a different word.
      const token = excerpt.slice(1).replace(/\\ETC\.$/u, '');
      if (title && (token === title || token.startsWith(title + ' ') ||
          (token.length >= 12 && excerpt.endsWith('\\ETC.') && title.startsWith(token)))) {
        issue.path = input;
        issue.line = opening.line;
      }
    }
  }
  if (!result.success && !hasError()) {
    const engineError = result.error?.trim();
    const error = engineError && !epstopdfTimestamp.test(engineError) ? engineError : pending || 'The compiler did not produce a PDF.';
    if (dottedMainOutputMismatch(error, project)) {
      parsed.push({ severity: 'error', message: error, path: project.main, line: undefined, hint: 'dotted-main-filename' });
    } else {
      const match = fileError.exec(error);
      add('error', match?.[3] || error, plainErrorPath(match?.[1]), match?.[2]);
    }
  }
  const warnings = logWarnings(entries, logFilePath);
  const boxKey = (message, path, line) => JSON.stringify([message, path, Number(line)]);
  const samples = new Map();
  for (const { message, path, line, sample } of warnings) {
    if (!path || !message.startsWith('Overfull \\hbox ')) continue;
    const key = boxKey(message, path, line);
    samples.set(key, samples.has(key) ? null : sample);
  }
  function addWarning(message, path, line) {
    if (!resolvedIndexReminder(message, project.main, handledIndexes)) {
      const severity = optionalShellNotice.test(message) ? 'info' : 'warning';
      add(severity, message, path, line, undefined, samples.get(boxKey(message, path, line)));
    }
  }
  for (const item of structured) {
    if (parsed.length >= compileIssueLimit) break;
    if (item.severity !== 'warning' && !(item.severity === 'info' && boxWarning.test(item.message))) continue;
    const path = sourcePath(item.file);
    const entry = warnings.find((warning) => (!warning.path || !path || warning.path === path) && matchedWarning(item, warning));
    if (entry) entry.claimed = true;
    const message = entry?.message || fallbackWarning(item);
    addWarning(message, path || entry?.path, item.line || entry?.line || inputLine(item.message));
  }
  for (const { claimed, message, path, line } of warnings) {
    if (!claimed) addWarning(message, path, line);
  }
  for (const { file, line, message } of result.indexContext?.warnings || []) {
    const path = file.startsWith('/') && paths.includes(file.slice(1)) ? file.slice(1) : sourcePath(file);
    add('warning', message, path, line);
  }
  const reportedCitations = new Set(parsed.filter(({ severity }) => severity === 'warning')
    .map(({ message }) => compileWarningTopic(message)).filter(({ type }) => type === 'citation').map(({ key }) => key));
  for (const entry of (result.bibliographyLog || '').split(/\r?\n/)) {
    const bibtex = /^Warning--\s*(.+)$/.exec(entry);
    const biber = /^(?:\[\d+\]\s+\S+>\s+)?WARN - (.+)$/.exec(entry);
    if (!bibtex && !biber) continue;
    const message = bibtex ? 'BibTeX Warning: ' + bibtex[1] : 'Biber Warning: ' + biber[1];
    if (!reportedCitations.has(compileWarningTopic(message).key)) add('warning', message);
  }
  return [...fatalErrors, ...parsed].slice(0, compileIssueLimit);
}

function sourceErrorIdentity({ path, line, message }) {
  return JSON.stringify([path, line, message]);
}

export function collectedCompileDiagnostics({ project, anchor, issues }, { exitCode, log, logTruncated, projection }) {
  if (exitCode === 0) return { status: 'none', limited: logTruncated };
  const reported = diagnostics({ success: false, log }, project);
  const first = sourceErrorIdentity(anchor);
  const matchesFirst = (issue) => issue.severity === 'error' && sourceErrorIdentity(issue) === first;
  const projected = project.engine === 'pdflatex' && projection
    ? diagnostics({ success: false, log: projection.log }, project, { directSourceErrors: true }) : [];
  const projectionVerified = projected.some(matchesFirst);
  // Font map warnings can fill the raw prefix before the first source error.
  const prefixVerified = reported.some(matchesFirst);
  if (!prefixVerified && !(logTruncated && projectionVerified)) return { status: 'unavailable', limited: logTruncated };
  const identity = (issue) => issue.hint === 'cjk-engine' ? issue.hint : issue.severity + sourceErrorIdentity(issue);
  const known = new Set(issues.map(identity));
  // Keep diagnostics already visible in the raw prefix. The projection can only add verified source locations.
  const confirmed = prefixVerified ? reported : [];
  const additions = (projectionVerified ? [...confirmed, ...projected] : confirmed).filter((issue) => {
    const key = identity(issue);
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
  const errors = [...additions.filter(({ fatal }) => fatal), ...issues.filter(({ severity }) => severity === 'error'),
    ...additions.filter(({ severity, fatal }) => severity === 'error' && !fatal)];
  const warnings = [...issues, ...additions].filter(({ severity }) => severity !== 'error');
  const collectedErrorLimit = 100;
  const limited = (projectionVerified ? projection.truncated : logTruncated) ||
    errors.length > collectedErrorLimit || errors.length + warnings.length > compileIssueLimit;
  return { status: additions.length ? 'complete' : 'none', log, logTruncated, limited,
    issues: [...errors.slice(0, collectedErrorLimit), ...warnings].slice(0, compileIssueLimit) };
}
