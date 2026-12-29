import { literalSource, sourceCommands, sourceTitle, texGroup } from './authoring.js';
import { mapProjectPath } from './synctex.js';
import { projectPath, resolveProjectPath } from './projectPaths.js';
import { compileWarningTopic } from './diagnostics.js';
import { cleverefLabelType, externalReferenceHook } from './externalReferenceProof.js';

const auxLimit = 8 * 1024 * 1024;
const recordBase = 'StrataCompileReference';

export function instrumentReferenceProject(project) {
  const contents = Object.values(project.files).filter((source) => typeof source === 'string');
  const reserved = new Set(contents.flatMap((source) => [...source.matchAll(/StrataCompileReference[A-Za-z]*/g)].map(([name]) => name)));
  let suffix = '', record = recordBase;
  while (reserved.has(record) || reserved.has(record + 'Formats')) { suffix += 'X'; record = recordBase + suffix; }
  const epoch = crypto.randomUUID().replaceAll('-', '');
  const formats = record + 'Formats';
  // Use the kernel's label hook rather than replacing a package's label command.
  // Its protected write freezes the counter and source location now, and the
  // page at shipout, exactly as the native label's own auxiliary write does.
  const hook = '\\makeatletter\\providecommand\\' + record + '[8]{}'
    + '\\AddToHook{begindocument/end}[' + record + ']{\\AddToHookWithArguments{label}[' + record + ']{\\protected@write\\@auxout{\\let\\label\\@gobble@om\\let\\index\\@gobble@som\\let\\glossary\\@gobble@om}{\\string\\' + record
    + '{#1}{\\@currentcounter}{\\@currentlabel}{\\thepage}'
    + '{\\ifdefined\\CurrentFilePathUsed\\ifx\\CurrentFilePathUsed\\@empty\\else\\CurrentFilePathUsed/\\fi\\fi\\ifdefined\\CurrentFileUsed\\CurrentFileUsed\\fi}'
    + '{\\the\\inputlineno}{\\ifdefined\\@currentlabelname\\@currentlabelname\\fi}{' + epoch + '}}}}'
    + '\\providecommand\\' + formats + '[3]{}'
    + '\\AddToHook{begindocument/end}[' + formats + ']{\\if@filesw\\immediate\\write\\@mainaux{\\string\\' + formats
    + '{\\@ifpackageloaded{amsmath}{\\ifdefined\\eqref1\\else0\\fi}{0}}'
    + '{\\@ifpackageloaded{cleveref}{\\ifdefined\\cref\\ifdefined\\Cref1\\else0\\fi\\else0\\fi}{0}}{' + epoch + '}}\\fi}'
    + externalReferenceHook(record, epoch) + '\\makeatother';
  const source = project.files[project.main], bom = source.startsWith('\ufeff') ? '\ufeff' : '';
  return { files: { ...project.files, [project.main]: bom + hook + source.slice(bom.length) }, record, epoch, prefixLength: hook.length };
}

function auxiliaryPath(value) {
  const pieces = value.replaceAll('\\', '/').replace(/^\/+/, '').split('/');
  const result = [];
  for (const piece of pieces) {
    if (piece === '.' || !piece) continue;
    if (piece === '..') { if (!result.length) return null; result.pop(); }
    else result.push(piece);
  }
  return result.join('/');
}

function auxiliaryCommands(source) {
  const code = literalSource(source);
  const commands = [];
  let depth = 0, cursor = 0;
  function advance(to) {
    let escaped = false;
    for (let i = cursor; i < to; i++) {
      if (!escaped && code[i] === '{') depth++;
      if (!escaped && code[i] === '}') depth--;
      escaped = code[i] === '\\' && !escaped;
    }
    cursor = to;
  }
  for (const command of sourceCommands(code)) {
    advance(command.from);
    if (depth === 0) commands.push(command);
    cursor = command.to;
  }
  advance(code.length);
  return { code, commands, balanced: depth === 0 };
}

function capturedAuxiliary(context) {
  if (!context || context.truncated || typeof context.main !== 'string'
    || context.directory !== undefined && typeof context.directory !== 'string'
    || !context.files || typeof context.files !== 'object') return null;
  const files = new Map();
  let bytes = 0;
  for (const [path, text] of Object.entries(context.files || {})) {
    if (typeof text !== 'string') return null;
    bytes += text.length;
    if (bytes > auxLimit) return null;
    const normalized = auxiliaryPath(path.startsWith('/') ? path : (context.directory || '') + path);
    if (normalized) files.set(normalized, text);
  }
  const main = auxiliaryPath(context.main?.startsWith('/') ? context.main : (context.directory || '') + (context.main || ''));
  return main && files.has(main) ? { main, files } : null;
}

export function companionAuxiliaryFiles(context, expectedMain) {
  const captured = capturedAuxiliary(context);
  if (!captured || captured.main !== expectedMain) return null;
  const { main, files } = captured;
  const capturedFiles = new Map(), ancestors = new Set();
  function visit(path) {
    if (!path || !files.has(path) || ancestors.has(path) || ancestors.size >= 64) return false;
    if (capturedFiles.has(path)) return true;
    if (!path.endsWith('.aux')) return false;
    projectPath(path);
    const source = files.get(path);
    const { code, commands, balanced } = auxiliaryCommands(source);
    if (!balanced) return false;
    ancestors.add(path);
    for (const command of commands) {
      if (command.name !== '@input') continue;
      const group = texGroup(code, command.to);
      const name = group?.text.trim().replace(/^"(.*)"$/, '$1');
      // The xr package prefixes every included auxiliary path with the
      // external document's directory, including recursive includes.
      if (!visit(name && resolveProjectPath(main, name))) return false;
    }
    ancestors.delete(path);
    capturedFiles.set(path, source);
    return true;
  }
  try { return visit(main) ? capturedFiles : null; }
  catch { return null; }
}

export function compiledReferences(context, record, project, issues = [], externalReferences) {
  if (typeof record !== 'string' || !/^[A-Za-z]+$/.test(record)
    || typeof context?.epoch !== 'string' || !/^[A-Za-z0-9]{1,80}$/.test(context.epoch)) return null;
  const captured = capturedAuxiliary(context);
  if (!captured) return null;
  const { main, files } = captured;
  const stack = new Set(), rows = [], recorded = new Map(), native = new Map(), pairCounts = new Map(), formats = [];
  const formatsRecord = record + 'Formats';
  const pairKey = (visitId, name, number, page) => JSON.stringify([visitId, name, number, page]);
  let visitNumber = 0;
  let visitedBytes = 0;
  let complete = true;
  function visit(path) {
    if (stack.has(path) || stack.size >= 64) { complete = false; return; }
    const source = files.get(path);
    if (source === undefined) { complete = false; return; }
    visitedBytes += source.length;
    if (visitedBytes > auxLimit || rows.length > 50000) { complete = false; return; }
    stack.add(path);
    const visitId = ++visitNumber;
    let auxiliaryLine = 1, nextLine = source.indexOf('\n');
    const { code, commands, balanced } = auxiliaryCommands(source);
    if (!balanced) complete = false;
    for (const command of commands) {
      if (!['@input', 'newlabel', record, formatsRecord].includes(command.name)) continue;
      while (nextLine >= 0 && nextLine < command.from) { auxiliaryLine++; nextLine = source.indexOf('\n', nextLine + 1); }
      const first = texGroup(code, command.to);
      if (!first) { complete = false; continue; }
      if (command.name === '@input') {
        const input = first.text.trim().replace(/^"(.*)"$/, '$1');
        const base = main.slice(0, main.lastIndexOf('/') + 1);
        const candidates = input.startsWith('/') ? [auxiliaryPath(input)] : [auxiliaryPath(base + input), auxiliaryPath(input)];
        const name = candidates.find((candidate) => candidate && files.has(candidate));
        if (name) visit(name); else complete = false;
        continue;
      }
      if (command.name === 'newlabel') {
        const value = texGroup(code, first.to);
        if (!value) { complete = false; continue; }
        const number = texGroup(value.text, 0), page = number && texGroup(value.text, number.to);
        if (number && page) {
          const title = texGroup(value.text, page.to), anchor = title && texGroup(value.text, title.to);
          if (!native.has(first.text)) native.set(first.text, []);
          native.get(first.text).push({ number: number.text, page: page.text, auxiliary: path,
            anchor: anchor?.text, auxiliaryLine, visitId, formatType: cleverefLabelType(first.text, number.text, page.text) });
          const key = pairKey(visitId, first.text, number.text, page.text);
          pairCounts.set(key, (pairCounts.get(key) || 0) + 1);
        }
        continue;
      }
      if (command.name === formatsRecord) {
        const named = texGroup(code, first.to), epoch = named && texGroup(code, named.to);
        if (path === main && epoch?.text === context.epoch && /^[01]$/.test(first.text) && /^[01]$/.test(named.text)) {
          formats.push({ equation: first.text === '1', named: named.text === '1' });
        }
        continue;
      }
      const fields = [first];
      while (fields.length < 8) {
        const next = texGroup(code, fields.at(-1).to);
        if (!next) break;
        fields.push(next);
      }
      if (fields.length !== 8) { complete = false; continue; }
      // includeonly may legally reuse an old chapter auxiliary file. Its label
      // values are native, but its source location was not executed this run.
      const [name, counter, number, page, input, line, title] = fields.map((group) => group.text);
      const relative = input && resolveProjectPath(project.main, input);
      const file = input ? relative && Object.hasOwn(project.files, relative) ? relative : mapProjectPath(input, Object.keys(project.files), project.main, project.engine) : project.main;
      const row = { name, counter, number, page, path: file || null,
        line: /^\d+$/.test(line) ? Number(line) : null, title: sourceTitle(title), auxiliary: path, auxiliaryLine };
      const key = pairKey(visitId, name, number, page);
      if (!recorded.has(key)) recorded.set(key, []);
      recorded.get(key).push({ ...row, epoch: fields[7].text });
      if (fields[7].text === context.epoch) rows.push({ ...row, visitId });
    }
    stack.delete(path);
  }
  visit(main);
  // A hook record only confirms a native label if the same auxiliary graph
  // contains its native number/page pair. This also counts actual duplicates.
  const valid = rows.filter(({ visitId, name, number, page }) => pairCounts.has(pairKey(visitId, name, number, page)));
  const externalRows = externalReferences?.rows || [];
  const imported = new Map();
  for (const row of externalRows) {
    if (!imported.has(row.name)) imported.set(row.name, []);
    imported.get(row.name).push(row);
  }
  const names = new Set([...native.keys(), ...imported.keys()]);
  const duplicate = new Set([...names].filter((name) => (native.get(name)?.length || 0) + (imported.get(name)?.length || 0) > 1));
  function localOrigin(name, entry) {
    const key = pairKey(entry.visitId, name, entry.number, entry.page);
    const matches = recorded.get(key) || [];
    // A retained hook is historical evidence, never a current source anchor.
    // Identical pairs inside one auxiliary visit cannot be associated uniquely.
    const origin = matches.length === 1 && pairCounts.get(key) === 1 ? matches[0] : null;
    return { auxiliary: entry.auxiliary, auxiliaryLine: entry.auxiliaryLine, number: entry.number, page: entry.page,
      provenance: origin ? origin.epoch === context.epoch ? 'current' : 'retained' : 'unknown',
      sourcePath: origin?.path || null, sourceLine: origin?.line || null, title: origin?.title || '' };
  }
  const conflicts = [...duplicate].map((name) => ({ name, definitions: [
    ...(native.get(name) || []).map((entry) => localOrigin(name, entry)),
    ...(imported.get(name) || []).map(({ auxiliary, auxiliaryLine, number, page, path, line, title, destination }) => ({
      auxiliary, auxiliaryLine, number, page, title, destination,
      provenance: path && line ? 'current' : 'unknown', sourcePath: path, sourceLine: line,
    })),
  ] }));
  const reported = issues.map(({ message }) => compileWarningTopic(message));
  const unexplained = reported.some(({ type, key }) => type === 'duplicate' && !duplicate.has(key)
    || type === 'summary' && key === 'multiply-defined labels' && !duplicate.size);
  const local = valid.map(({ visitId, ...row }) => {
    const label = native.get(row.name)?.find((entry) => entry.visitId === visitId && entry.number === row.number && entry.page === row.page);
    const metadata = native.get(row.name + '@cref');
    const bound = metadata?.length === 1 && !duplicate.has(row.name + '@cref') && metadata[0].visitId === visitId;
    return { ...row, anchor: label?.anchor, namedType: bound ? metadata[0].formatType : null };
  });
  const external = externalRows.filter(({ packageMetadata }) => !packageMetadata).map((row) => {
    const metadata = imported.get(row.name + '@cref');
    const match = metadata?.[0];
    const bound = metadata?.length === 1 && !duplicate.has(row.name + '@cref') && match.packageMetadata
      && match.auxiliary === row.auxiliary && match.destination === row.destination && match.sourceName === row.sourceName + '@cref';
    return { ...row, namedType: bound ? match.formatType : null };
  });
  return { complete: complete && valid.length === rows.length && !unexplained && externalReferences?.complete !== false,
    formats: formats.length === 1 ? formats[0] : null, duplicateKeys: [...duplicate], conflicts,
    rows: [...local, ...external].map((row) => ({ ...row, duplicate: duplicate.has(row.name) })) };
}
