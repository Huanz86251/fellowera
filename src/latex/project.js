import * as Y from 'yjs';
import { localLanguageFont } from './languageFonts.js';
import { projectPath, storedProjectPath } from './projectPaths.js';
import { fileMapType, projectFilePath, projectFiles } from './projectFiles.js';
export { projectFilePath };
import { literalSource, sourceCommands, sourceLineRange, sourceSpanForLines, texGroup, topLevelCommands } from './sourceSyntax.js';
import { requirePublicFontVersion } from './publicFont.js';
import { isPrivateAssetReference, privateAssetMaxBytes, samePrivateAssetReference } from './privateAssetReference.js';

export { projectPath };

export const engines = ['pdflatex', 'xelatex', 'lualatex'];
export const engineNames = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX · Tectonic', lualatex: 'LuaLaTeX' };
export const usesSiglum = (engine) => engine === 'pdflatex' || engine === 'lualatex';
export const textFile = (path) => /\.(?:tex|lua|bib|sty|cls|bst|cfg|def|clo|ldf|bbx|cbx|lbx|ins|dtx|txt|csv|tsv|tikz|ist|md|dat)$/i.test(path);
export const texFile = (path) => /\.tex$/i.test(path);
export const projectFileLimit = 384;
export const projectByteLimit = 96 * 1024 * 1024;
export const fileByteLimit = privateAssetMaxBytes;
export const textByteLimit = 2 * 1024 * 1024;
export const reviewThreadLimit = 500;
export const visualOrigin = Symbol('latex-source-patch');
const projectUndoOrigin = Symbol('latex-project-history');
const reviewSourceAttribute = 'strata-review-source';
const encoder = new TextEncoder();

export const validLocalId = (id) => typeof id === 'string' && /^[0-9a-f]{48}$/.test(id);

export function projectTitle(value) {
  if (typeof value !== 'string') return null;
  const title = value.trim();
  return title && title.length <= 120 && title.isWellFormed() && !/[\u0000-\u001f\u007f-\u009f]/u.test(title) ? title : null;
}

export function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export const bibliographyFile = (main) => main.replace(/\.tex$/i, '.bbl');

export function compiledPdfFile(build) {
  const name = build.project.main.split('/').at(-1).replace(/\.tex$/iu, '') + '.pdf';
  return new File([build.pdf], name, { type: 'application/pdf' });
}

export function importedBibliography(project) {
  if (!usesSiglum(project.engine) || !project.main) return null;
  const path = bibliographyFile(project.main);
  return Object.hasOwn(project.files, path) ? path : null;
}

export function fileType(data) {
  return typeof data === 'string' ? new Y.Text(data) : data;
}

export function anchorSourceRange(files, { path, from, raw }) {
  const text = files.get(path);
  if (!(text instanceof Y.Text) || !raw || text.toString().slice(from, from + raw.length) !== raw) return null;
  return { path, raw, first: Y.createRelativePositionFromTypeIndex(text, from),
    last: Y.createRelativePositionFromTypeIndex(text, from + raw.length - 1) };
}

export function resolveSourceRange(doc, files, anchor) {
  if (!anchor) return null;
  const text = files.get(anchor.path);
  if (!(text instanceof Y.Text)) return null;
  const first = Y.createAbsolutePositionFromRelativePosition(anchor.first, doc);
  const last = Y.createAbsolutePositionFromRelativePosition(anchor.last, doc);
  if (first?.type !== text || last?.type !== text || last.index - first.index + 1 !== anchor.raw.length) return null;
  const from = first.index;
  const to = last.index + 1;
  if (text.toString().slice(from, to) !== anchor.raw) return null;
  return { path: anchor.path, from, to, raw: anchor.raw };
}

export function fileSize(data) {
  if (isPrivateAssetReference(data)) return data.bytes;
  return typeof data === 'string' ? encoder.encode(data).length : data.byteLength;
}

export function requireRecoveryFontArchiveCapacity(project) {
  requirePublicFontVersion(project.publicFont);
  const files = Object.values(project.files);
  if (files.length > projectFileLimit || files.reduce((sum, file) => sum + fileSize(file), 0) > projectByteLimit) {
    throw Object.assign(new Error('The project files exceed the source ZIP limits.'),
      { code: 'public-font-archive-limit' });
  }
}

export function validateFiles(files, folders = [], bundledFontPaths = null, retained = null) {
  // The file tree can fix one old name at a time. Recheck every new path
  // strictly, and keep the same byte and collision checks for the entire tree.
  const check = name => retained?.has(name) ? storedProjectPath(name) : projectPath(name);
  const paths = Object.keys(files);
  const ownedPaths = bundledFontPaths ? paths.filter(path => !bundledFontPaths.has(path)) : paths;
  if (ownedPaths.length > projectFileLimit) throw new Error('The project has too many files (maximum 384).');
  let size = 0;
  const names = new Set();
  for (const path of paths) {
    check(path);
    const key = path.toLowerCase();
    if (names.has(key)) throw new Error('Project paths must each have a unique name: ' + path);
    names.add(key);
    const data = files[path];
    if (!(typeof data === 'string' || data instanceof Uint8Array || !textFile(path) && isPrivateAssetReference(data))) {
      throw new Error('Unsupported project file: ' + path);
    }
    const bytes = fileSize(data);
    if (bytes > (typeof data === 'string' ? textByteLimit : fileByteLimit)) throw new Error('Project file is too large: ' + path);
    if (!bundledFontPaths?.has(path)) size += bytes;
  }
  for (const path of paths) {
    let folder = path.lastIndexOf('/');
    while (folder !== -1) {
      const folderPath = path.slice(0, folder);
      if (names.has(folderPath.toLowerCase())) throw fileFolderConflict(path, folderPath);
      folder = folder > 0 ? path.lastIndexOf('/', folder - 1) : -1;
    }
  }
  if (size > projectByteLimit) throw new Error('The project exceeds 96 MiB.');
  if (!Array.isArray(folders) || folders.length > projectFileLimit) throw new Error('The project has too many folders.');
  const folderNames = new Set();
  for (const candidate of folders) {
    const path = check(candidate);
    const key = path.toLowerCase();
    if (folderNames.has(key)) throw new Error('Project paths must each have a unique name: ' + path);
    const folderPath = fileAtOrAbove(path, names);
    if (folderPath) throw fileFolderConflict(path, folderPath);
    folderNames.add(key);
  }
}

function fileFolderConflict(path, folderPath) {
  return Object.assign(new Error('A file and a folder share the same path: ' + path),
    { code: 'project-file-folder-conflict', path: folderPath });
}

function fileAtOrAbove(path, filenames) {
  let end = path.length;
  while (end > 0) {
    const candidate = path.slice(0, end);
    if (filenames.has(candidate.toLowerCase())) return candidate;
    end = path.lastIndexOf('/', end - 1);
  }
  return null;
}

function savedProjectFolders(doc, paths) {
  if (!doc.share.has('folders')) return [];
  const names = new Set(paths.map(path => path.toLowerCase()));
  const found = new Map();
  // Prefer the first sorted spelling when peers create a case-insensitive duplicate.
  for (const path of [...doc.getMap('folders').keys()].sort()) {
    if (found.size >= projectFileLimit) break;
    try { storedProjectPath(path); } catch { continue; }
    const key = path.toLowerCase();
    if (!found.has(key) && !fileAtOrAbove(path, names)) found.set(key, path);
  }
  return [...found.values()];
}

export function createProjectFolder(doc, name) {
  const path = projectPath(name);
  const before = snapshot(doc);
  const key = path.toLowerCase();
  const folders = before.folders ?? [];
  if (folders.some(folder => folder.toLowerCase() === key || folder.toLowerCase().startsWith(key + '/')) ||
      Object.keys(before.files).some(file => file.toLowerCase().startsWith(key + '/'))) {
    throw new Error('This folder already exists: ' + path);
  }
  validateFiles(before.files, [...folders, path]);
  doc.transact(() => doc.getMap('folders').set(path, true), visualOrigin);
  return path;
}

const primitiveConditional = /^(?:if|ifcat|ifnum|ifdim|ifodd|ifvmode|ifhmode|ifmmode|ifinner|ifvoid|ifhbox|ifvbox|ifx|ifeof|iftrue|iffalse|ifcase|ifdefined|ifcsname|iffontchar|ifincsname)$/u;
const tokenReference = /^(?:string|meaning|show|noexpand|ifdefined)$/u;

function nextTokenOffset(source, offset) {
  const separators = /[ \t]+|%[^\n]*\n?|\n/y;
  separators.lastIndex = offset;
  let endedLine = false;
  for (let match; (match = separators.exec(source));) {
    if (match[0] === '\n') {
      // A blank line supplies a paragraph token. A comment consumes its line ending.
      if (endedLine) return -1;
      endedLine = true;
    }
    offset = separators.lastIndex;
  }
  return offset;
}

function hasDocumentClass(source) {
  const command = '\\documentclass';
  const lastCandidate = source.lastIndexOf(command);
  if (lastCandidate < 0) return false;
  // Keep one following code unit so a longer command cannot become a declaration.
  const prefix = source.slice(0, lastCandidate + command.length + 1).replace(/\r\n?/g, '\n');
  const code = literalSource(prefix, undefined, { keepFencePrefix: true });
  const braces = code.matchAll(/[{}]/g);
  let brace = braces.next().value;
  let previousEnd = 0;
  let groupDepth = 0;
  let letTarget = -1;
  let comparisonTarget = -1;
  let negated = -1;
  let quoted = -1;
  let skipped = 0;
  for (const { name, from, to } of sourceCommands(code)) {
    // Escaped brace tokens belong to sourceCommands, outside the gaps counted here.
    while (brace && brace.index < from) {
      if (!skipped && brace.index >= previousEnd && brace.index !== quoted && brace.index !== comparisonTarget) {
        groupDepth += brace[0] === '{' ? 1 : -1;
      }
      brace = braces.next().value;
    }
    previousEnd = to;
    if (skipped) {
      // TeX counts primitive conditionals without expanding tokens in a skipped branch.
      if (name === 'fi' || (name === 'else' && skipped === 1)) skipped--;
      else if (primitiveConditional.test(name)) skipped++;
      continue;
    }
    if (from === quoted) continue;
    if (from === comparisonTarget) {
      quoted = nextTokenOffset(prefix, to);
      continue;
    }
    if (from === letTarget) {
      const value = nextTokenOffset(prefix, to);
      quoted = prefix[value] === '=' ? nextTokenOffset(prefix, value + 1) : value;
      continue;
    }
    if (name === 'let') letTarget = nextTokenOffset(prefix, to);
    else if (tokenReference.test(name)) quoted = nextTokenOffset(prefix, to);
    else if (name === 'unless') negated = nextTokenOffset(prefix, to);
    else if (name === 'ifx') {
      comparisonTarget = nextTokenOffset(prefix, to);
      const character = prefix.codePointAt(comparisonTarget);
      if (character !== undefined && prefix[comparisonTarget] !== '\\') {
        quoted = nextTokenOffset(prefix, comparisonTarget + (character > 0xffff ? 2 : 1));
      }
    }
    // A conditional token in a grouped macro definition is not the start of a branch.
    else if (name === 'iffalse' && from !== negated && groupDepth === 0) skipped = 1;
    else if (name === 'documentclass') return true;
  }
  return false;
}

export function projectDocuments(files) {
  const paths = Object.keys(files).filter((name) => texFile(name) && typeof files[name] === 'string');
  const roots = paths.filter((name) => hasDocumentClass(files[name]));
  return { paths, roots };
}

export function standaloneAuxiliarySources(files) {
  return new Map(projectDocuments(files).roots.map((path) => [path.replace(/\.tex$/i, '.aux'), path]));
}

export function mainFile(files) {
  const { paths, roots } = projectDocuments(files);
  return roots.find((name) => name === 'main.tex') || (roots.length === 1 ? roots[0] : undefined)
    || paths.find((name) => name === 'main.tex') || roots.sort((a, b) => a.length - b.length)[0] || paths[0];
}

export function declaredEngine(source, { headerOnly = false } = {}) {
  if (typeof source !== 'string') return;
  const candidates = headerOnly ? /^(?:[ \t\uFEFF]*(?:%[^\r\n]*)?(?:\r\n?|\n))*[ \t\uFEFF]*(?:%[^\r\n]*)?/u.exec(source)[0] : source;
  return /^[ \t\uFEFF]*%[ \t]*![ \t]*TeX[ \t]+(?:program|TS-program)[ \t]*=[ \t]*(pdfLaTeX|XeLaTeX|LuaLaTeX)\b/im.exec(candidates)?.[1]?.toLowerCase();
}

export function sourceEngineRequirements(source, { unconditional = false } = {}) {
  const requirements = { lua: false, xe: false, unicode: false, ctex: false, languageTools: false };
  if (typeof source !== 'string' || !/(?:ctex|xeCJK|XeTeX|fontspec|Noto|IfFontExistsTF|unicode-math|polyglossia|babelprovide|babelfont|directlua|latelua|luacode|luatexja|luamplib)/u.test(source)) {
    return requirements;
  }
  const code = literalSource(source.replace(/\r\n?/gu, '\n'), undefined, { keepFencePrefix: true });
  for (const { name, to } of unconditional ? topLevelCommands(code) : sourceCommands(code)) {
    if (unconditional && (name === 'endinput' || name === 'end' && texGroup(code.slice(to, to + 4_096), 0)?.text.trim() === 'document')) break;
    if (name === 'babelprovide' || name === 'babelfont' || name === 'IfFontExistsTF') requirements.languageTools = true;
    if (/^(?:set(?:main|sans|mono|roman)font|fontspec|newfontfamily)$/u.test(name)) {
      const args = code.slice(to, to + 2048);
      const family = /^\s*(?:(?:\\[a-zA-Z@]+|\{\\[a-zA-Z@]+\})\s*)?(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/u.exec(args)?.[1];
      if (family && localLanguageFont(family)) requirements.languageTools = true;
    }
    if (name.startsWith('XeTeX')) requirements.xe = true;
    if (name === 'directlua' || name === 'latelua') requirements.lua = true;
    if (!/^(?:documentclass|RequirePackage|usepackage)$/u.test(name)) continue;
    const args = code.slice(to, to + 4_096);
    const options = texGroup(args, 0, '[', ']');
    const argument = texGroup(args, options?.to ?? 0)?.text;
    if (!argument) continue;
    if (name === 'documentclass') {
      requirements.ctex ||= /^ctex(?:art|book|rep|beamer)$/u.test(argument.trim());
      continue;
    }
    for (const entry of argument.split(',')) {
      const pkg = entry.trim();
      requirements.lua ||= /^(?:luacode|luatexja(?:-fontspec)?|luamplib)$/u.test(pkg);
      requirements.languageTools ||= pkg === 'polyglossia';
      requirements.xe ||= pkg === 'xeCJK';
      requirements.unicode ||= pkg === 'fontspec' || pkg === 'unicode-math';
      requirements.ctex ||= pkg === 'ctex';
    }
  }
  return requirements;
}

// The local Tectonic bundle cannot supply Polyglossia or the modern Babel
// locale data. Prefer a working compiler even for ZIPs with a desktop hint.
// Never edit that hint or replace an explicit choice in the workbench.
export function languageEngine({ languageTools, xe }) {
  return languageTools && !xe ? 'lualatex' : undefined;
}

export function engineFor(source) {
  const requirements = sourceEngineRequirements(source);
  const directive = languageEngine(requirements) || declaredEngine(source);
  if (directive) return directive;
  const { lua, xe, unicode, ctex } = requirements;
  return lua ? 'lualatex' : xe || unicode || ctex ? 'xelatex' : 'pdflatex';
}

export function projectMaps(doc) {
  return {
    files: projectFiles(doc), settings: doc.getMap('settings'),
    comments: doc.getMap('comments'), commentReplies: doc.getMap('commentReplies'),
  };
}

export function snapshot(doc) {
  const { files, settings } = projectMaps(doc);
  const folders = savedProjectFolders(doc, [...files.keys()]);
  const publicFont = settings.get('publicFont');
  return {
    files: Object.fromEntries([...files].map(([name, content]) => [name, content instanceof Y.Text ? content.toString() : content])),
    ...(folders.length && { folders }),
    ...(typeof publicFont === 'string' && /^[a-z0-9-]{1,80}$/u.test(publicFont) && { publicFont }),
    title: settings.get('title'),
    main: settings.get('main'),
    engine: engines.includes(settings.get('engine')) ? settings.get('engine') : 'pdflatex',
    regenerateBibliography: settings.get('regenerateBibliography') === true,
  };
}

export function putProject(doc, data) {
  validateFiles(data.files, data.folders);
  if (data.publicFont !== undefined) requirePublicFontVersion(data.publicFont);
  if (!texFile(data.main) || typeof data.files[data.main] !== 'string') throw new Error('Choose a .tex file as the main document.');
  const { files, settings, comments } = projectMaps(doc);
  doc.transact(() => {
    settings.set('title', (data.title || 'Untitled project').slice(0, 120));
    settings.set('main', data.main);
    settings.set('engine', engines.includes(data.engine) ? data.engine : engineFor(data.files[data.main]));
    settings.set('regenerateBibliography', data.regenerateBibliography === true);
    if (data.publicFont) settings.set('publicFont', data.publicFont);
    else settings.delete('publicFont');
    if (data.exchange?.kind === 'request') settings.set('reviewExchange', data.exchange);
    files.setMany(Object.entries(data.files).map(([name, value]) => [name, fileType(value)]));
    if (data.folders?.length) {
      const folders = doc.getMap('folders');
      for (const path of data.folders) folders.set(path, true);
    }
    for (const comment of (data.comments ?? []).slice(0, reviewThreadLimit)) {
      let path;
      try { path = projectPath(comment?.path); }
      catch { continue; }
      const { line, body, author, resolved, replies, sourceUnavailable } = comment;
      const location = sourceUnavailable === true ? { path, line } : anchorComment(doc, path, line);
      const id = validLocalId(comment.id) && !comments.has(comment.id) ? comment.id : newId();
      comments.set(id, { ...location, body, author, resolved, replies });
    }
  });
}

export function sameTypesettingOptions(a, b) {
  return Boolean(a && b && a.main === b.main && a.engine === b.engine && a.publicFont === b.publicFont &&
    (a.regenerateBibliography === true) === (b.regenerateBibliography === true));
}

export function sameTypesetting(a, b) {
  if (!sameTypesettingOptions(a, b)) return false;
  const paths = Object.keys(a.files);
  return paths.length === Object.keys(b.files).length && paths.every((path) =>
    a.files[path] === b.files[path] || samePrivateAssetReference(a.files[path], b.files[path]));
}

export function sourceUndoManager(text) {
  const manager = new Y.UndoManager(text, {
    trackedOrigins: new Set([visualOrigin]),
    // A compound edit belongs to the file where the author invoked it.
    captureTransaction: (transaction) => transaction.origin === manager || transaction.origin?.[projectUndoOrigin] === manager
      || transaction.changedParentTypes.has(text),
  });
  return manager;
}

export function withSourceUndo(manager, types, apply, captureProject = false) {
  const origin = captureProject && manager ? { [projectUndoOrigin]: manager } : Symbol('latex-insertion');
  manager?.addToScope(types.map(fileMapType));
  manager?.stopCapturing();
  manager?.addTrackedOrigin(origin);
  try { apply(origin); }
  finally {
    manager?.removeTrackedOrigin(origin);
    manager?.stopCapturing();
  }
}

export function undoSourceBatch(manager, item) {
  const history = manager.undoStack;
  if (!item || history.at(-1) !== item) return false;
  // Yjs can skip a no-op stack item. An explicit batch undo must stop there.
  manager.undoStack = [item];
  manager.stopCapturing();
  try { return manager.undo() === item; }
  finally {
    manager.undoStack = history.slice(0, -1).concat(manager.undoStack);
    manager.stopCapturing();
  }
}

export function addFiles(doc, additions) {
  const { files: before, folders } = snapshot(doc);
  for (const path of Object.keys(additions)) {
    if (Object.hasOwn(before, path)) throw new Error('This path already exists: ' + path);
  }
  validateFiles({ ...before, ...additions }, folders);
  const { files } = projectMaps(doc);
  doc.transact(() => {
    files.setMany(Object.entries(additions).map(([name, value]) => [name, fileType(value)]));
  }, visualOrigin);
}

export function anchorComment(doc, path, line) {
  const text = projectMaps(doc).files.get(path);
  const span = text instanceof Y.Text ? sourceSpanForLines(text.toString(), line, line) : null;
  if (!span) return { path, line };
  const anchor = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, span.from));
  const sourceId = text.getAttribute(reviewSourceAttribute);
  return { path, line, anchor, ...(typeof sourceId === 'string' && { sourceId }) };
}

export function commentLocation(doc, comment) {
  const { path, line, anchor } = comment;
  const text = projectMaps(doc).files.get(path);
  const unavailable = { path, line, sourceUnavailable: true };
  if (!(text instanceof Y.Text) || !anchor) return unavailable;
  const sourceId = text.getAttribute(reviewSourceAttribute);
  if (typeof sourceId === 'string' && commentSourceId(comment) !== sourceId) return unavailable;
  const pos = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(anchor), doc);
  if (pos?.type !== text) return unavailable;
  const { fromLine } = sourceLineRange(text.toString(), pos.index, pos.index + 1);
  return { path, line: fromLine };
}

export function exportReviews(doc, includeIds = false) {
  const { comments, commentReplies } = projectMaps(doc);
  const replies = new Map();
  for (const [id, { thread, body, author }] of commentReplies) {
    if (!replies.has(thread)) replies.set(thread, []);
    replies.get(thread).push({ id, body, author });
  }
  return [...comments].map(([id, item]) => ({
    ...(includeIds && { id }),
    ...commentLocation(doc, item), author: item.author, body: item.body, resolved: item.resolved,
    replies: [...(item.replies || []), ...(replies.get(id) || [])].map(({ id, body, author }) => ({
      ...(includeIds && validLocalId(id) && { id }), body, author,
    })),
  }));
}

export function fileCommentAnchors(doc, paths) {
  return [...projectMaps(doc).comments].flatMap(([id, comment]) => {
    if (paths && !paths.has(comment.path)) return [];
    const { line, sourceUnavailable } = commentLocation(doc, comment);
    return sourceUnavailable ? [] : [{ id, comment, line }];
  });
}

function commentSourceId(comment) {
  if (typeof comment.sourceId === 'string') return comment.sourceId;
  const type = comment.anchor?.type;
  return type && Number.isSafeInteger(type.client) && Number.isSafeInteger(type.clock) ? `${type.client}:${type.clock}` : null;
}

export function textReviewSourceId(text) {
  const id = text.getAttribute(reviewSourceAttribute);
  if (typeof id === 'string' && /^\d{1,16}:\d{1,16}$/u.test(id)) return id;
  return commentSourceId({ anchor: Y.createRelativePositionFromTypeIndex(text, 0) });
}

export function cloudReviewAnchorSourceId({ sourceId, start }) {
  return commentSourceId({ sourceId, anchor: start });
}

// Resolve only the original shared text, even when another file now has its
// former name. This is a location hint for members, never a new file grant.
// Callers still verify both endpoints and the exact text before use.
export function currentReviewPath(doc, anchor) {
  const type = anchor?.start?.type;
  if (!doc || doc.isDestroyed || !Number.isSafeInteger(type?.client) || type.client < 0 ||
      !Number.isSafeInteger(type.clock) || type.clock < 0) return null;
  // Resolving the type alone avoids scanning all preceding characters for
  // every mark belonging to a different file in a large manuscript.
  const position = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON({ type }), doc);
  const file = position?.type;
  if (!(file instanceof Y.Text) || textReviewSourceId(file) !== cloudReviewAnchorSourceId(anchor)) return null;
  return projectFilePath(doc, file);
}

export function locateReviewSelection(doc, anchor) {
  const path = currentReviewPath(doc, anchor);
  const range = path && resolveCloudReviewAnchor(doc, { ...anchor, path });
  return range ? { ...range, path } : null;
}

// Sidebar display only. Use the shared source snapshot and scan line
// breaks once per file. Revalidate the live selection on navigation.
export function indexCloudReviewThreads(doc, threads, sources) {
  const locations = new Map();
  const byPath = new Map();
  for (const thread of threads) {
    const { anchor } = thread;
    const path = currentReviewPath(doc, anchor);
    const source = path && sources[path];
    const range = typeof source === 'string' && typeof anchor.quote === 'string' &&
      resolveCloudReviewAnchorOffsets(doc, { ...anchor, path }, anchor.quote.length);
    const valid = range && source.slice(range.from, range.to) === anchor.quote &&
      ![range.from, range.to].some(offset => source[offset - 1] === '\r' && source[offset] === '\n');
    if (!byPath.has(path)) byPath.set(path, []);
    byPath.get(path).push({ thread, offset: valid ? range.from : Infinity });
    locations.set(thread.id, null);
  }
  const files = [];
  for (const [path, rows] of byPath) {
    rows.sort((a, b) => a.offset - b.offset || a.thread.id - b.thread.id);
    const breaks = /\r\n?|\n/gu;
    let line = 1;
    let next = path && breaks.exec(sources[path]);
    for (const { thread, offset } of rows) {
      if (!Number.isFinite(offset)) break;
      while (next && next.index < offset) {
        line++;
        next = breaks.exec(sources[path]);
      }
      locations.set(thread.id, { path, line });
    }
    files.push({ path, threads: rows.map(row => row.thread) });
  }
  files.sort((a, b) => a.path === null ? 1 : b.path === null ? -1 : a.path.localeCompare(b.path));
  return { files, locations };
}

export function resolveCloudReviewAnchorOffsets(doc, { path, start, end, sourceId }, length) {
  const file = projectMaps(doc).files.get(path);
  if (!(file instanceof Y.Text) || !start || !end) return null;
  const origin = cloudReviewAnchorSourceId({ sourceId, start });
  if (!origin || textReviewSourceId(file) !== origin) return null;
  const from = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(start), doc);
  const to = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(end), doc);
  if (from?.type !== file || to?.type !== file || to.index - from.index !== length) return null;
  return { file, from: from.index, to: to.index };
}

export function resolveCloudReviewAnchorRange(doc, anchor, length) {
  const target = resolveCloudReviewAnchorOffsets(doc, anchor, length);
  return target && { source: target.file.toString(), from: target.from, to: target.to };
}

export function resolveCloudReviewAnchor(doc, { quote, ...anchor }) {
  if (typeof quote !== 'string') return null;
  const range = resolveCloudReviewAnchorRange(doc, anchor, quote.length);
  return range?.source.slice(range.from, range.to) === quote ? range : null;
}

export function captureReviewAnchors(doc, paths) {
  return fileCommentAnchors(doc, paths).slice(0, reviewThreadLimit).flatMap(({ id, comment, line }) => {
    const sourceId = commentSourceId(comment);
    return sourceId ? [{ id, path: comment.path, line, sourceId }] : [];
  });
}

export function restorableReviewAnchors(doc, records, paths) {
  if (!records?.length || !paths.size) return [];
  const { comments } = projectMaps(doc);
  return records.slice(0, reviewThreadLimit).flatMap(({ id, path, line, sourceId }) => {
    if (!sourceId || !paths.has(path)) return [];
    const comment = comments.get(id);
    return comment?.path === path && commentSourceId(comment) === sourceId && commentLocation(doc, comment).sourceUnavailable
      ? [{ id, comment, line }] : [];
  });
}

export function reanchorFileComments(doc, anchors, destination) {
  const { comments, files } = projectMaps(doc);
  for (const { id, comment, line } of anchors) {
    const path = destination ?? comment.path;
    const sourceId = commentSourceId(comment);
    const location = anchorComment(doc, path, line);
    // A confirmed source can be restored through patches in a different Y.Text.
    // Its original identity distinguishes comments on that replacement text.
    if (location.anchor && sourceId && commentSourceId(location) !== sourceId) {
      files.get(path).setAttribute(reviewSourceAttribute, sourceId);
    }
    // Keep the original relative position when the source is removed.
    comments.set(id, { ...comment, ...location, ...(sourceId && { sourceId }) });
  }
}

export function applySourcePatches(files, changes) {
  for (const [path, patches] of Object.entries(changes)) {
    for (const { from, to, insert } of [...patches].sort((a, b) => b.from - a.from)) {
      files[path] = files[path].slice(0, from) + insert + files[path].slice(to);
    }
  }
  return files;
}

export function applySourceEdit(doc, path, before, changes) {
  const text = projectMaps(doc).files.get(path);
  if (!(text instanceof Y.Text) || text.toString() !== before) throw new Error('The source changed. Compile again before editing the preview.');
  doc.transact(() => {
    for (const { from, to, insert } of [...changes].sort((a, b) => b.from - a.from)) {
      if (from !== to) text.delete(from, to - from);
      if (insert) text.insert(from, insert);
    }
  }, visualOrigin);
}
