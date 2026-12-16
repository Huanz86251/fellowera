import { literalSource, referenceDefinitions, sourceCommands, sourceLines, sourcePoint, withPreamblePackages } from './authoring.js';
import { linkedBibliographies } from './bibtexLink.js';
import { documentFiles } from './structure.js';
import { labelReferenceDetails } from './labelReferences.js';
import { applySourcePatches, sameTypesetting, validateFiles } from './project.js';
import { validReferenceKey } from './citationSyntax.js';

export { validReferenceKey };
export const referenceSearchForm = (value) => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
export const searchableReference = (name, data, path) => referenceSearchForm(
  [name, data?.title, data?.author, data?.year, data?.journal, data?.date, data?.doi, path].filter(Boolean).join(' '));

const counterTypes = new Map([['figure', 'figure'], ['table', 'table'], ['equation', 'equation'],
  ...['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'].map((name) => [name, 'section'])]);
const visibleValue = (value) => typeof value === 'string' && /^[\p{L}\p{N}\s.,:()/+−-]{1,80}$/u.test(value) ? value : '';

function referenceProof(project, build) {
  return build?.references?.complete && sameTypesetting(build.project, project)
    && !/Label\(s\) may have changed|Rerun to get cross-references right/i.test(build.log || '') ? build.references : null;
}

export function referenceVerification(project, build) {
  if (!build) return 'not-built';
  if (!sameTypesetting(build.project, project)) return 'stale';
  const proof = referenceProof(project, build);
  if (!proof) return 'incomplete';
  return proof.duplicateKeys?.length || proof.rows.some((row) => row.duplicate) ? 'conflict' : 'verified';
}

export function referenceTargetInDocument(project, path, build) {
  return path === project.main || Boolean(referenceProof(project, build) && build.map?.lines?.has(path))
    || documentFiles(project).includes(path);
}

const labelReferenceCommands = new Set(['ref', 'pageref', 'eqref', 'autoref', 'nameref', 'cref', 'Cref']);
const labelReferencePrefix = /\\(?:ref|pageref|eqref|autoref|nameref|[cC]ref)\*?[ \t]*\{/u;

export const hasLabelReferencePrefix = (source) => labelReferencePrefix.test(source);

export function referenceKeySlot(source, code, position) {
  const line = code.lastIndexOf('\n', position - 1) + 1, nextLine = code.indexOf('\n', position);
  const end = nextLine < 0 ? code.length : nextLine;
  const prefix = code.slice(line, position);
  const command = [...sourceCommands(prefix)].at(-1);
  if (!command || !labelReferenceCommands.has(command.name)) return null;
  const opening = /^\*?[ \t]*\{/.exec(prefix.slice(command.to));
  if (!opening) return null;
  const start = line + command.to + opening[0].length, closing = code.indexOf('}', position);
  const closed = closing >= 0 && closing < end;
  const stop = closed ? closing : end;
  const commandFrom = line + command.from, commandTo = stop + Number(closed);
  if (source.slice(commandFrom, commandTo) !== code.slice(commandFrom, commandTo)) return null;
  const argument = source.slice(start, stop);
  if (!['cref', 'Cref'].includes(command.name)) {
    if (argument && !validReferenceKey(argument)) return null;
    return { from: start, to: stop, commandFrom, commandTo, command: command.name, siblings: [] };
  }
  const offset = position - start;
  const previous = offset > 0 ? argument.lastIndexOf(',', offset - 1) : -1;
  const next = argument.indexOf(',', offset);
  const selection = argument.slice(previous + 1, next < 0 ? argument.length : next);
  const key = selection.trim();
  const siblings = [...argument.slice(0, previous + 1).split(','), ...argument.slice(next < 0 ? argument.length : next).split(',')]
    .map(value => value.trim()).filter(Boolean);
  if ((key && !validReferenceKey(key)) || siblings.some(value => !validReferenceKey(value))) return null;
  const from = start + previous + 1 + (key ? selection.indexOf(key) : selection.length);
  if (from > position || from + key.length < position) return null;
  return { from, to: from + key.length, commandFrom, commandTo, command: command.name, siblings };
}

export function compiledExternalOptions(project, build, path, slot) {
  const verified = build?.project;
  const proof = referenceProof(verified, build);
  const before = verified?.files[path], current = project.files[path];
  if (!proof || typeof before !== 'string' || typeof current !== 'string' || !referenceTargetInDocument(verified, path, build)) return [];
  if (current !== before) {
    if (!before.startsWith(current.slice(0, slot.commandFrom))) return [];
    const tail = current.slice(slot.commandTo);
    if (before.slice(slot.commandFrom) !== tail) {
      const previous = referenceKeySlot(before, before, slot.from);
      if (previous?.from !== slot.from || previous.commandFrom !== slot.commandFrom || previous.command !== slot.command
          || before.slice(previous.commandTo) !== tail) return [];
    }
  }
  // Key entry may be the only difference from the last verified compilation.
  // A change elsewhere can change the active imports or their numbering.
  if (!sameTypesetting(verified, { ...project, files: { ...project.files, [path]: before } })) return [];
  return proof.rows.filter((row) => row.origin).map((row) => ({ ...row, number: visibleValue(row.number), page: visibleValue(row.page) }));
}

export function referenceRows(project, details = new Map(), build = null) {
  const definitions = referenceDefinitions(project.files, { positions: true });
  const linked = linkedBibliographies(project);
  const included = new Set(documentFiles(project, (path) => literalSource(project.files[path])));
  const labels = new Map([...new Set(definitions.filter(({ kind }) => kind === 'ref').map(({ path }) => path))]
    .map((path) => [path, labelReferenceDetails(project.files[path])]));
  const counts = new Map();
  for (const { kind, name, path } of definitions) {
    if (kind === 'ref' && !included.has(path)) continue;
    const id = kind + ':' + name;
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  const sourceRows = definitions.map(({ path, line, name, kind, from, to }, index) => {
    const data = kind === 'cite' ? details.get(path)?.get(name) : labels.get(path)?.get(from);
    const reachable = kind === 'cite' || included.has(path);
    return {
      id: kind + ':' + name + ':' + path + ':' + line + ':' + index, kind, name, path, line, title: data?.title || '', author: data?.author || '',
      titleParts: data?.titleParts,
      from, to, type: kind === 'ref' ? data?.type || 'label' : 'cite', reachable,
      sourceUncertain: Boolean(data?.candidateOnly),
      confirmed: kind === 'cite', verification: kind === 'cite' ? 'citation' : reachable ? 'source' : 'unlinked',
      year: data?.year || '', duplicate: kind === 'cite' && counts.get(kind + ':' + name) > 1,
      potentialDuplicate: kind === 'ref' && reachable && counts.get(kind + ':' + name) > 1, unusable: !validReferenceKey(name),
      linked: kind !== 'cite' || linked.has(path),
      searchable: searchableReference(name, data, path),
    };
  });
  const proof = referenceProof(project, build);
  if (!proof) return sourceRows;
  const conflictOrigins = new Map((proof.conflicts || []).map(({ name, definitions: origins }) => [name,
    origins.map((origin) => ({ ...origin, number: visibleValue(origin.number), page: visibleValue(origin.page) }))]));
  const duplicateKeys = new Set(proof.duplicateKeys || []);
  const byKey = new Map(), actualCounts = new Map();
  for (const row of sourceRows) if (row.kind === 'ref') {
    if (!byKey.has(row.name)) byKey.set(row.name, []);
    byKey.get(row.name).push(row);
  }
  for (const row of proof.rows) actualCounts.set(row.name, (actualCounts.get(row.name) || 0) + 1);
  const used = new Set(), confirmed = [];
  for (const [index, record] of proof.rows.entries()) {
    const external = Boolean(record.origin);
    const candidates = (byKey.get(record.sourceName ?? record.name) || []).filter((row) => external || !used.has(row.id));
    // A nearby same-key definition may belong to an inactive branch. Only an
    // exact recorded line can supply a source context; never select the nearest.
    const local = candidates.filter((row) => row.path === record.path && row.line === record.line);
    const exact = local.length === 1 && !local[0].sourceUncertain ? local[0] : null;
    if (exact) used.add(exact.id);
    const path = exact?.path || record.path;
    const text = typeof project.files[path] === 'string' ? project.files[path] : null;
    const line = exact?.line || (text && record.line > 0 && record.line <= sourceLines(text).length ? record.line : null);
    const actualType = counterTypes.get(record.counter) || 'label';
    const bindingChanged = Boolean(exact && exact.type !== 'label' && exact.type !== actualType);
    const type = exact ? bindingChanged ? 'label' : exact.type : actualType;
    const title = record.title || exact?.title || '';
    const duplicate = Boolean(record.duplicate || actualCounts.get(record.name) > 1);
    const id = external ? 'ref:external:' + record.origin : exact?.id || 'ref:' + record.name + ':compiled:' + index;
    confirmed.push({ ...exact, id,
      kind: 'ref', name: record.name, path: text && line ? path : null, line, type, title, counter: record.counter, bindingChanged,
      equation: record.counter === 'equation' || external && Boolean(record.anchor?.startsWith('equation.')), namedType: record.namedType,
      sourceMatch: exact ? 'literal-line' : 'execution', titleOrigin: record.title ? 'compiled' : exact?.title ? 'source' : 'key',
      confirmed: true, verification: 'compiled', reachable: true, linked: true,
      number: duplicate ? '' : visibleValue(record.number), page: duplicate ? '' : visibleValue(record.page),
      duplicate, carriedDuplicate: Boolean(record.duplicate && actualCounts.get(record.name) === 1), unusable: !validReferenceKey(record.name),
      conflictOrigins: duplicate ? conflictOrigins.get(record.name) || [] : [],
      external, origin: record.origin, document: record.document, auxiliary: external ? record.auxiliary : undefined,
      searchable: referenceSearchForm([record.name, record.sourceName, title, path, record.document, external && record.auxiliary].filter(Boolean).join(' ')),
    });
  }
  return [...sourceRows.filter(({ kind }) => kind === 'cite'), ...confirmed,
    ...sourceRows.filter((row) => row.kind === 'ref' && !used.has(row.id)).map((row) => ({ ...row,
      duplicate: duplicateKeys.has(row.name), conflictOrigins: conflictOrigins.get(row.name) || [],
      verification: row.reachable ? 'not-compiled' : 'unlinked' }))];
}

export function searchReferences(rows, value, filter, type = '') {
  const query = referenceSearchForm(value).trim();
  const words = query.split(/\s+/).filter(Boolean);
  const matches = rows.filter((row) => (!filter || row.kind === filter) && (!type || row.type === type) && words.every((word) => row.searchable.includes(word)));
  if (!query) return matches;
  return matches.sort((left, right) => Number(referenceSearchForm(right.name) === query) - Number(referenceSearchForm(left.name) === query));
}

export function citationMatches(keys, details, linked, query, siblings) {
  const used = new Set(siblings.map((key) => key.toLowerCase()));
  const needle = referenceSearchForm(query).trim();
  const rows = keys.filter(({ name }) => validReferenceKey(name) && !used.has(name.toLowerCase())).map(({ name, path }) => {
    const data = details.get(path)?.get(name);
    return { name, path, data, linked: linked.has(path), searchable: searchableReference(name, data, path) };
  });
  const rank = ({ name }) => {
    const key = referenceSearchForm(name);
    return !needle ? 0 : key === needle ? 2 : key.startsWith(needle) ? 1 : 0;
  };
  return searchReferences(rows, query).sort((a, b) => rank(b) - rank(a) || Number(b.linked) - Number(a.linked)).slice(0, 30);
}

const referenceCommands = new Map([['number', 'ref'], ['page', 'pageref'], ['equation', 'eqref'],
  ['named', 'cref'], ['capitalized', 'Cref']]);

export function referenceStyles(entries, project, build, path) {
  const styles = [{ id: 'number' }, { id: 'page' }];
  const formats = referenceProof(project, build)?.formats;
  if (!formats || entries[0]?.kind !== 'ref' || !referenceTargetInDocument(project, path, build)) return styles;
  if (entries.every(({ equation }) => equation)) {
    styles.push({ id: 'equation', package: formats.equation ? null : 'amsmath' });
  }
  if (entries.every(({ namedType, external }) => typeof namedType === 'string' || !formats.named && !external)) {
    const needed = formats.named ? null : 'cleveref';
    styles.push({ id: 'named', package: needed }, { id: 'capitalized', package: needed });
  }
  return styles;
}

export function referenceCommand(entries, mode = 'number') {
  const kind = entries[0]?.kind;
  if (!['cite', 'ref'].includes(kind) ||
    entries.some(({ kind: entryKind, name, duplicate, reachable, confirmed }) => entryKind !== kind || duplicate || reachable === false || kind === 'ref' && confirmed !== true || !validReferenceKey(name))) {
    throw new Error('Choose confirmed, unambiguous entries of the same type.');
  }
  if (!referenceCommands.has(mode)) throw new Error('Choose a number or page reference, or a supported formatted style.');
  const keys = entries.map(({ name }) => name);
  const command = '\\' + (kind === 'cite' ? 'cite' : referenceCommands.get(mode));
  return kind === 'cite' || ['named', 'capitalized'].includes(mode)
    ? command + '{' + keys.join(',') + '}'
    : keys.map((name) => command + '{' + name + '}').join(', ');
}

export function referenceAtCaret(source, offset, command) {
  const prefix = offset > 0 && /[\p{L}\p{N})]/u.test(source.slice(Math.max(0, offset - 2), offset).match(/.$/u)?.[0] ?? '') ? '~' : '';
  const suffix = /[\p{L}\p{N}]/u.test(source.slice(offset, offset + 2).match(/^./u)?.[0] ?? '') ? ' ' : '';
  return prefix + command + suffix;
}

export function formattedReferencePlan(project, target, entries, style) {
  const { path, from, to, line } = target;
  const source = project.files[path];
  let masked = false;
  literalSource(source, (start, end) => { if (from >= start && from < end) masked = true; });
  if (masked) throw new Error('Choose a source position outside comments and literal text blocks.');
  const command = referenceCommand(entries, style.id);
  const edit = { from, to, insert: referenceAtCaret(source, from, command) };
  const plan = withPreamblePackages(project, { path, line, changes: { [path]: [edit] } }, style.package,
    { afterPackages: style.package === 'cleveref', verifiedMissing: true });
  const files = applySourcePatches({ ...project.files }, plan.changes);
  validateFiles(files);
  const packageChange = plan.changes[project.main]?.find((patch) => patch !== edit);
  const shift = path === project.main && packageChange?.to <= from ? packageChange.insert.length : 0;
  const focus = { path, ...sourcePoint(files[path], from + shift + edit.insert.length) };
  return { ...plan, focus, current: project, draft: { ...project, files }, mode: style.id, command,
    keys: entries.map(({ name }) => name), package: style.package, packageChange };
}
