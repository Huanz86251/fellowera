import * as Y from 'yjs';
import { headingSpans, literalSource, referenceDefinitions } from '../src/latex/authoring.js';
import { literalCrossReferences } from '../src/latex/manuscript.js';
import { projectMaps, projectPath, texFile, textFile } from '../src/latex/project.js';
import { escapeProjectSearchQuery } from '../src/latex/projectSearch.js';
import { savedManuscriptReadLimits } from '../src/latex/savedManuscriptReadLimits.js';
import { sourceLineRange, sourceSpanForLines, splitsSurrogatePair } from '../src/latex/sourceSyntax.js';
import { documentFiles } from '../src/latex/structure.js';

const sourceFile = /\.(?:tex|bib)$/iu;
export const mcpWorkspaceTextIdentityPrefix = 'workspace-text:';
export const manuscriptFileListPageSize = 20;
const manuscriptFileListPageBytes = 4_000;
const outlineLevels = new Set(['chapter', 'section', 'subsection', 'subsubsection']);
const shortReadLimits = { units: 2_048, lines: 64 };
const titleUnits = 240;
const bundleFiles = 16;
const searchScanUnits = 256 * 1024;
const searchFiles = 16;
const searchExcerptUnits = 768;
const labelLookupLocations = 20;
const labelLookupLocationBytes = 4_500;
export const mcpSearchResponseBytes = 16_000;

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function sourceFileEntry(path, file, mcpFileVisibility) {
  if (!(file instanceof Y.Text)) return null;
  try { projectPath(path); } catch { return null; }
  const { type } = Y.createRelativePositionFromTypeIndex(file, 0);
  if (!type) return null;
  const identity = `${type.client}:${type.clock}`;
  if (mcpFileVisibility !== undefined) {
    const { epoch, sources } = mcpFileVisibility ?? {};
    if (!Number.isSafeInteger(epoch) || epoch <= 0 || !(sources instanceof Map) || sources.get(path) !== identity) return null;
  }
  return { path, identity };
}

function fileEntry(path, file, mcpFileVisibility) {
  return typeof path === 'string' && sourceFile.test(path) ? sourceFileEntry(path, file, mcpFileVisibility) : null;
}

export function savedManuscriptFileEntries(doc, mcpFileVisibility) {
  const entries = [];
  for (const [path, file] of projectMaps(doc).files) {
    const entry = fileEntry(path, file, mcpFileVisibility);
    if (entry) entries.push(entry);
  }
  return entries.sort((left, right) => left.path.localeCompare(right.path, 'en'));
}

export function savedWorkspaceCompanionFileEntries(doc) {
  const entries = [];
  for (const [path, file] of projectMaps(doc).files) {
    const entry = workspaceCompanionFileEntry(path, file);
    if (entry) entries.push(entry);
  }
  return entries;
}

function workspaceCompanionFileEntry(path, file) {
  if (typeof path !== 'string' || sourceFile.test(path) || !textFile(path)) return null;
  const entry = sourceFileEntry(path, file);
  return entry && { path, identity: mcpWorkspaceTextIdentityPrefix + entry.identity };
}

export function openGrantedManuscriptFile(doc, selection, mcpFileVisibility) {
  const file = projectMaps(doc).files.get(selection.path);
  const entry = fileEntry(selection.path, file, mcpFileVisibility);
  return entry && entry.identity === selection.identity ? file : null;
}

export function openProjectManuscriptFile(doc, path, mcpFileVisibility) {
  const file = projectMaps(doc).files.get(path);
  return fileEntry(path, file, mcpFileVisibility) ? file : null;
}

export function locateUniqueSavedQuote(file, quote) {
  const source = file.toString();
  const from = source.indexOf(quote);
  if (from < 0) return { problem: 'missing' };
  if (source.includes(quote, from + 1)) return { problem: 'ambiguous' };
  const to = from + quote.length;
  if (splitsSurrogatePair(source, from) || splitsSurrogatePair(source, to)) return { problem: 'invalid' };
  return { from, to, partialLineBreak: splitsLineBreak(source, from) || splitsLineBreak(source, to) };
}

export function projectManuscriptFileIdentity(doc, path) {
  return fileEntry(path, projectMaps(doc).files.get(path))?.identity;
}

export function projectWorkspaceTextIdentity(doc, path) {
  const file = projectMaps(doc).files.get(path);
  return (fileEntry(path, file) ?? workspaceCompanionFileEntry(path, file))?.identity;
}

export function manuscriptOverview(doc, selectedFiles, wholeProject = false, mcpFileVisibility) {
  const paths = wholeProject ? savedManuscriptFileEntries(doc, mcpFileVisibility).map(({ path }) => path)
    : selectedFiles.filter(selection => openGrantedManuscriptFile(doc, selection, mcpFileVisibility)).map(({ path }) => path);
  const main = projectMaps(doc).settings.get('main');
  return { files: paths, ...(paths.includes(main) && { main }) };
}

export function manuscriptFileList(doc, selectedFiles, wholeProject, visibility, { prefix, after, limit }) {
  const { files: approved } = manuscriptOverview(doc, selectedFiles, wholeProject, visibility);
  const paths = approved.filter(path => path.startsWith(prefix)).sort();
  const start = after === undefined ? 0 : paths.indexOf(after) + 1;
  if (after !== undefined && start === 0) fail('manuscript-files-cursor');
  const sources = projectMaps(doc).files;
  const files = [];
  let pageBytes = 2;
  for (const path of paths.slice(start, start + limit)) {
    const source = sources.get(path).toString();
    const file = { path, lines: sourceLineRange(source, 0, source.length).toLine, bytes: Buffer.byteLength(source) };
    pageBytes += Buffer.byteLength(JSON.stringify(file)) + Number(files.length > 0);
    if (pageBytes > manuscriptFileListPageBytes) break;
    files.push(file);
  }
  const nextPath = start + files.length < paths.length ? files.at(-1).path : null;
  return { files, nextPath };
}

// The TeX parsers split on LF. Keep every UTF-16 position aligned with the
// saved text, including CRLF pairs and imported files with lone CR breaks.
function parserSource(source) {
  return source.replace(/\r(?!\n)/gu, '\n');
}

export function manuscriptLabelLookup(doc, selectedFiles, wholeProject, visibility, { key, path }) {
  const { files: approved } = manuscriptOverview(doc, selectedFiles, wholeProject, visibility);
  if (path !== undefined && (!texFile(path) || !approved.includes(path))) fail('manuscript-file-unavailable');
  const paths = path === undefined ? approved.filter(texFile) : [path];
  const sources = projectMaps(doc).files;
  const inspected = new Map();
  let scanUnits = 0;
  let scanned = 0;
  for (const candidate of paths.slice(0, searchFiles)) {
    const file = sources.get(candidate);
    if (scanUnits + file.length > searchScanUnits) break;
    scanUnits += file.length;
    scanned++;
    const text = parserSource(file.toString());
    if (text.includes(key)) inspected.set(candidate, text);
  }
  const files = Object.fromEntries(inspected);
  let usedBytes = 0;
  let usedLocations = 0;
  let resultsTruncated = false;
  function locations(matches) {
    const selected = [];
    for (const { path, from, to } of matches) {
      const location = { path, from, to, ...sourceLineRange(files[path], from, to) };
      usedBytes += mcpSearchMatchBytes(location);
      if (usedBytes > labelLookupLocationBytes || usedLocations === labelLookupLocations) {
        resultsTruncated = true;
        break;
      }
      usedLocations++;
      selected.push(location);
    }
    return selected;
  }
  const definitions = locations(referenceDefinitions(files, { positions: true }).filter(({ name }) => name === key));
  const uses = locations(literalCrossReferences(files).filter(reference => reference.key === key));
  return { definitions, uses, scanComplete: scanned === paths.length, resultsTruncated };
}

const outlineSpaces = ' '.repeat(256);

function outlineLiteralSource(source) {
  // Inline verbatim and literal environments need the shared, line-aware parser.
  if (/\\verb|\\(?:begin|end)\s*\{(?:verbatim\*?|lstlisting|minted|comment)\}/u.test(source)) return literalSource(source);
  if (!source.includes('%')) return source;
  // Skip ordinary commands entirely. Only an odd run of backslashes escapes
  // a percent sign. Keep UTF-16 offsets and line breaks intact for pagination.
  const pieces = [];
  let masked = '';
  let start = 0;
  for (let from = source.indexOf('%'); from >= 0; from = source.indexOf('%', from + 1)) {
    let slash = from;
    while (slash && source[slash - 1] === '\\') slash--;
    if ((from - slash) % 2) continue;
    const newline = source.indexOf('\n', from);
    const end = newline < 0 ? source.length : newline;
    const length = end - from;
    pieces.push(source.slice(start, from), length <= outlineSpaces.length ? outlineSpaces.slice(0, length) : ' '.repeat(length));
    // Bound the list of slices even on exports with a comment on every line.
    if (pieces.length >= 1024) {
      masked += pieces.join('');
      pieces.length = 0;
    }
    start = end;
    if (newline < 0) break;
    from = newline;
  }
  return start ? masked + pieces.join('') + source.slice(start) : source;
}

export function manuscriptOutline(source, offset) {
  if (offset > source.length) fail('manuscript-range-unavailable');
  const text = parserSource(source);
  const headings = [];
  for (const { from, line, title, type } of headingSpans(text, outlineLiteralSource(text))) {
    if (from < offset || !outlineLevels.has(type)) continue;
    if (headings.length === shortReadLimits.lines) return { headings, nextOffset: from };
    headings.push({ line, title: title.slice(0, titleUnits).toWellFormed(), type });
  }
  return { headings, nextOffset: null };
}

function splitsLineBreak(source, offset) {
  return source[offset - 1] === '\r' && source[offset] === '\n';
}

function sourcePageOffset(source, offset) {
  if (offset > source.length || splitsSurrogatePair(source, offset) || splitsLineBreak(source, offset)) {
    fail('manuscript-range-unavailable');
  }
}

function sourcePageEnd(source, from, units) {
  const to = Math.min(source.length, from + units);
  return splitsSurrogatePair(source, to) || splitsLineBreak(source, to) ? to - 1 : to;
}

function bundleInputCode(source) {
  const code = literalSource(parserSource(source), undefined, { keepFencePrefix: true });
  // TeX also permits a whitespace-delimited filename after \input. Adapt
  // only complete literal tokens for the shared braced dependency walker.
  // Never use this projection for page offsets or the returned manuscript.
  return code.replace(/(?<!\\)\\input[ \t]+([\p{L}\p{M}\p{N}._/-]+)(?=\s|$)/gu, '\\input{$1}');
}

export function manuscriptBundle(doc, cursor, mcpFileVisibility) {
  const { files, settings } = projectMaps(doc);
  const main = settings.get('main');
  const tex = Object.fromEntries(savedManuscriptFileEntries(doc, mcpFileVisibility).filter(({ path }) => /\.tex$/iu.test(path))
    .map(({ path }) => [path, files.get(path).toString()]));
  if (!Object.hasOwn(tex, main)) fail('manuscript-file-unavailable');
  const paths = documentFiles({ main, files: tex }, path => bundleInputCode(tex[path]));
  let index = cursor ? paths.indexOf(cursor.path) : 0;
  let from = cursor?.offset ?? 0;
  if (index < 0) fail('manuscript-file-unavailable');
  sourcePageOffset(tex[paths[index]], from);

  let remaining = savedManuscriptReadLimits.units;
  const sections = [];
  while (index < paths.length && sections.length < bundleFiles && remaining > 1) {
    const path = paths[index];
    const source = tex[path];
    let end = sourcePageEnd(source, from, remaining);
    if (end < source.length) {
      const breakAt = Math.max(source.lastIndexOf('\n', end - 1), source.lastIndexOf('\r', end - 1));
      if (breakAt >= from) end = breakAt + 1;
    }
    const text = source.slice(from, end);
    sections.push({ path, offset: from, text });
    remaining -= text.length;
    if (end < source.length) return { main, sections, next: { path, offset: end } };
    index++;
    from = 0;
  }
  return { main, sections, next: index < paths.length ? { path: paths[index], offset: 0 } : null };
}

export function manuscriptPage(source, { offset = 0, fromLine }, { units, lines } = shortReadLimits) {
  if (fromLine !== undefined) {
    const span = sourceSpanForLines(source, fromLine, fromLine);
    if (!span) fail('manuscript-range-unavailable');
    offset = span.from;
  }
  sourcePageOffset(source, offset);
  let to = sourcePageEnd(source, offset, units);
  let breaks = 0;
  let completeLine = offset;
  for (const lineBreak of source.slice(offset, to).matchAll(/\r\n?|\n/gu)) {
    completeLine = offset + lineBreak.index + lineBreak[0].length;
    if (++breaks === lines) {
      to = completeLine;
      break;
    }
  }
  if (to < source.length && completeLine > offset) to = completeLine;
  // A requested line is already verified. An offset only needs line breaks in the preceding source.
  const first = fromLine ?? (offset === 0 ? 1
    : sourceLineRange(source.slice(0, offset), offset, offset + 1).fromLine);
  const excerpt = source.slice(offset, to);
  let last = first;
  const text = excerpt.length ? first + ' ' + excerpt.replace(/\r\n?|\n/gu, (lineBreak, index) =>
    index + lineBreak.length < excerpt.length ? lineBreak + (++last) + ' ' : lineBreak) : '';
  return { text, fromLine: first, toLine: last, offset, nextOffset: to < source.length ? to : null };
}

function searchLineReader(source) {
  let offset = 0;
  let line = 1;
  return end => {
    while (offset < end) {
      const character = source.charCodeAt(offset++);
      if (character === 10 || (character === 13 && source.charCodeAt(offset) !== 10)) line++;
    }
    return line;
  };
}

function searchSlice(source, offset, through, lookahead, multiline) {
  const raw = source.slice(offset, sourcePageEnd(source, through, lookahead));
  if (!multiline || !raw.includes('\r')) return { text: raw, sourceOffset: index => offset + index };

  // Normalize only the search window. Each CRLF removes one unit from the comparison text.
  const removed = new Uint32Array(Math.floor(raw.length / 2));
  let pairs = 0;
  const text = raw.replace(/\r\n?/gu, (lineBreak, index) => {
    if (lineBreak.length === 2) {
      removed[pairs] = index - pairs;
      pairs++;
    }
    return '\n';
  });
  let skipped = 0;
  return { text, sourceOffset(index) {
    while (skipped < pairs && removed[skipped] < index) skipped++;
    return offset + index + skipped;
  } };
}

function searchExcerpt(source, from, to, context) {
  const padding = searchExcerptUnits - (to - from);
  const left = Math.floor(padding / 2);
  let start = Math.max(0, from - left);
  if (splitsSurrogatePair(source, start) || splitsLineBreak(source, start)) start++;
  const preceding = [...source.slice(start, from).matchAll(/\r\n?|\n/gu)].at(-context - 1);
  if (preceding) start += preceding.index + preceding[0].length;

  let breaks = context + (/\r|\n/u.test(source[to - 1]) ? 0 : 1);
  let end = breaks === 0 ? to : sourcePageEnd(source, to, padding - left);
  for (const following of source.slice(to, end).matchAll(/\r\n?|\n/gu)) {
    if (--breaks !== 0) continue;
    end = to + following.index;
    break;
  }
  return { excerpt: source.slice(start, end), excerptOffset: start,
    ...(start > 0 && !/[\r\n]/u.test(source[start - 1]) && { startsMidLine: true }),
    ...(end < source.length && !/[\r\n]/u.test(source[end - 1]) && !/[\r\n]/u.test(source[end]) && { endsMidLine: true }) };
}

export function validMcpSearchOptions({ query, caseSensitive, limit, context }) {
  return typeof query === 'string' && query.length >= 1 && query.length <= 256 && query.isWellFormed() &&
    typeof caseSensitive === 'boolean' && Number.isInteger(limit) && limit >= 1 && limit <= 100 &&
    Number.isInteger(context) && context >= 0 && context <= 5;
}

export function validMcpSearchOffset(source, offset) {
  return Number.isSafeInteger(offset) && offset >= 0 && offset <= source.length &&
    !splitsSurrogatePair(source, offset) && !splitsLineBreak(source, offset);
}

export function mcpLiteralMatches(query, caseSensitive) {
  const normalized = query.replace(/\r\n?/gu, '\n');
  const multiline = normalized.includes('\n');
  const pattern = new RegExp(escapeProjectSearchQuery(normalized), caseSensitive ? 'gu' : 'giu');
  const lookahead = query.length * 2 + 2;
  return function* matches(source, offset, through = source.length) {
    const scan = searchSlice(source, offset, through, lookahead, multiline);
    for (const found of scan.text.matchAll(pattern)) {
      const from = scan.sourceOffset(found.index);
      if (from >= through) break;
      yield { from, to: scan.sourceOffset(found.index + found[0].length) };
    }
  };
}

export function mcpSearchDetails(source, context) {
  const lineAt = searchLineReader(source);
  return ({ from, to }) => ({ from, to, fromLine: lineAt(from), toLine: lineAt(to - 1), ...searchExcerpt(source, from, to, context) });
}

export function mcpSearchMatchBytes(match) {
  // The MCP result carries structured matches and a JSON text copy.
  const serialized = JSON.stringify(match);
  return Buffer.byteLength(serialized) + Buffer.byteLength(JSON.stringify(serialized)) + 2;
}

export function manuscriptSearch(doc, {
  query, path, caseSensitive = false, limit = 30, context = 1, cursor, kind, mcpFileVisibility,
} = {}) {
  if (!validMcpSearchOptions({ query, caseSensitive, limit, context }) || (path !== undefined && typeof path !== 'string')) {
    fail('manuscript-search-input');
  }
  if (path !== undefined && !openProjectManuscriptFile(doc, path, mcpFileVisibility)) fail('manuscript-file-unavailable');
  const paths = path === undefined ? savedManuscriptFileEntries(doc, mcpFileVisibility).map(entry => entry.path) : [path];
  const first = cursor === undefined ? 0 : paths.indexOf(cursor?.path);
  if (first < 0 || (cursor !== undefined && (!Number.isSafeInteger(cursor?.offset) || cursor.offset < 0))) {
    fail('manuscript-search-cursor');
  }

  const ranges = mcpLiteralMatches(query, caseSensitive);
  const matches = [];
  let remaining = searchScanUnits;
  let bytes = mcpSearchResponseBytes;
  for (let index = first; index < paths.length; index++) {
    const path = paths[index];
    const offset = index === first ? cursor?.offset ?? 0 : 0;
    if (remaining <= 0 || index - first === searchFiles) return { matches, next: { path, offset } };
    const source = openProjectManuscriptFile(doc, path, mcpFileVisibility).toString();
    if (!validMcpSearchOffset(source, offset)) fail('manuscript-search-cursor');

    const through = sourcePageEnd(source, offset, remaining);
    let searched = through;
    let details;
    for (const range of ranges(source, offset, through)) {
      if (matches.length === limit) return { matches, next: { path, offset: range.from } };
      details ??= mcpSearchDetails(source, context);
      const match = { ...(kind === 'source' && { kind }), path, ...details(range) };
      const cost = mcpSearchMatchBytes(match);
      if (cost > bytes) return { matches, next: { path, offset: range.from } };
      matches.push(match);
      bytes -= cost;
      searched = Math.max(searched, range.to);
    }
    if (searched < source.length) return { matches, next: { path, offset: searched } };
    remaining -= searched - offset;
  }
  return { matches, next: null };
}
