import { projectPath, textByteLimit } from './project.js';
import { validReferenceKey } from './referenceTools.js';
import { sourceCommands } from './authoring.js';

const fold = (value) => value.toLowerCase();
const safeKey = (key) => key.length <= 128 && validReferenceKey(key);

export function doiValue(value) {
  const source = typeof value === 'string' ? value.trim() : '';
  if (/^https?:\/\/(?:dx\.)?doi\.org\//i.test(source)) {
    const path = new URL(source).pathname.slice(1);
    try { return decodeURIComponent(path); } catch { return path; }
  }
  return source.replace(/^doi:\s*/i, '');
}

export function normalizeDoi(value) {
  const doi = doiValue(value).toLowerCase();
  return /^10\.\d{4,}\/\S+$/.test(doi) ? doi : '';
}

function appendTo(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

export function intakeRows(parsed, inventory) {
  const byKey = new Map(), byDoi = new Map(), reserved = new Set();
  for (const item of inventory.entries) {
    appendTo(byKey, fold(item.key), item);
    reserved.add(fold(item.key));
    if (item.doi) appendTo(byDoi, item.doi, item);
  }
  // Keep later supplied keys available before proposing names for keyless records.
  const supplied = new Set(parsed.entries.flatMap(({ key, links }) =>
    [key, ...(links?.filter(({ name }) => name === 'ids').flatMap(({ keys }) => keys || []) || [])].filter(Boolean).map(fold)));
  const preambleCommands = new Set(parsed.blocks.filter(({ directive }) => directive === 'preamble')
    .flatMap(({ raw }) => Array.from(sourceCommands(raw), ({ name }) => name)));
  return parsed.entries.map((entry) => {
    const { key, details } = entry;
    const keyMatch = byKey.get(fold(key))?.[0];
    const doi = normalizeDoi(details.doi);
    const doiMatch = byDoi.get(doi)?.[0];
    const projectMatches = doi ? byDoi.get(doi)?.filter((item) => item.path) ?? [] : [];
    const reusable = projectMatches.filter((item) => item.type && item.type !== 'xdata' && item.type !== 'set'
      && safeKey(item.key) && byKey.get(fold(item.key))?.filter(({ path }) => path).length === 1 && !inventory.damaged.includes(item.path));
    let proposed = key;
    if (!safeKey(proposed) || reserved.has(fold(proposed))) {
      const base = (entry.suggestedKey || key).normalize('NFKD').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 70) || 'ref';
      proposed = base;
      for (let suffix = 2; reserved.has(fold(proposed)) || supplied.has(fold(proposed)); ++suffix) proposed = base + '-' + suffix;
    }
    reserved.add(fold(proposed));
    const identity = { key: proposed, title: details.title, doi, incoming: true };
    if (key) appendTo(byKey, fold(key), identity);
    if (doi) appendTo(byDoi, doi, identity);
    return { ...entry, proposed, keyMatch, doiMatch, reusable, projectMatches, preambleCommands, accepted: !doiMatch };
  });
}

export function intakePath(filename, project) {
  const stem = filename.replace(/\.[^.]+$/, '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^A-Za-z0-9_.-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '').slice(0, 70) || 'references';
  const folder = project.main.slice(0, project.main.lastIndexOf('/') + 1);
  const names = new Set(Object.keys(project.files).map(fold));
  let path = folder + stem + '.bib';
  for (let suffix = 2; names.has(fold(path)) || [...names].some((name) => name.startsWith(fold(path) + '/')); ++suffix) {
    path = folder + stem + '-' + suffix + '.bib';
  }
  return path;
}

export function intakeDestination(project, inventory, path, append) {
  const rule = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.bib$/i;
  const paths = Object.keys(project.files);
  if (append) {
    if (!/\.bib$/i.test(path) || !Object.hasOwn(project.files, path) || typeof project.files[path] !== 'string') return 'choose';
    if (inventory.damaged.includes(path)) return 'damaged';
    return '';
  }
  const folder = project.main.slice(0, project.main.lastIndexOf('/') + 1);
  const relative = path.startsWith(folder) ? path.slice(folder.length) : path;
  try { projectPath(path); } catch { return 'path'; }
  if (!rule.test(relative)) return 'path';
  const key = fold(path);
  if (paths.some((name) => key === fold(name) || key.startsWith(fold(name) + '/') || fold(name).startsWith(key + '/'))) return 'exists';
  return '';
}

export function intakeSelection(rows, inventory, choices, usablePaths) {
  const selected = rows.filter((entry) => choices[entry.index]?.accepted ?? entry.accepted)
    .map((entry) => ({ ...entry, outputKey: choices[entry.index]?.key ?? entry.proposed }));
  const keys = new Map(), sourceKeys = new Map(), outputKeys = new Map();
  const selectedByIndex = new Map(selected.map((entry) => [entry.index, entry]));
  const issues = new Map();
  for (const entry of inventory.entries) appendTo(keys, fold(entry.key), entry);
  for (const entry of rows) if (entry.key) appendTo(sourceKeys, entry.key, entry);
  for (const entry of selected) appendTo(outputKeys, fold(entry.outputKey), entry);
  for (const entry of selected) {
    const { index, outputKey, links = [] } = entry;
    const key = fold(outputKey);
    if (!safeKey(outputKey)) issues.set(index, { type: 'key' });
    else if (keys.has(key) || outputKeys.get(key).length > 1) issues.set(index, { type: 'collision', key: outputKey });
    for (const { name, keys: references } of links) {
      if (!references?.length) {
        if (!issues.has(index)) issues.set(index, { type: 'expression', key: name });
        continue;
      }
      for (const reference of references) {
        if (name === 'ids') {
          const alias = fold(reference);
          if ((!safeKey(reference) || keys.has(alias) || outputKeys.has(alias)) && !issues.has(index)) {
            issues.set(index, { type: 'alias', key: reference });
          }
          appendTo(outputKeys, alias, entry);
          continue;
        }
        const matching = sourceKeys.get(reference);
        const local = keys.get(fold(reference));
        const current = selectedByIndex.get(matching?.[0].index);
        const stored = local?.length === 1 && local[0].key === reference && (!usablePaths || usablePaths.has(local[0].path));
        const skippedDuplicate = matching?.length === 1 && !current && local?.[0].doi &&
          local[0].doi === normalizeDoi(matching[0].details.doi);
        const available = matching ? matching.length === 1 && (current?.outputKey === reference || stored && skippedDuplicate)
          : stored;
        if (!available && !issues.has(index)) issues.set(index, { type: 'dependency', key: reference });
      }
    }
  }
  return { selected, issues };
}

export function bibliographyImportChange({ parsed, project, path, append, selected }) {
  const accepted = new Map(selected.map(({ index, outputKey }) => [index, outputKey]));
  const blocks = parsed.blocks.flatMap(({ raw, index, prefix, suffix }) => {
    if (raw) return [raw];
    return accepted.has(index) ? [prefix + accepted.get(index) + suffix] : [];
  });
  const before = append ? project.files[path] : '';
  const addition = (before ? (before.endsWith('\n') ? '\n' : '\n\n') : '') + blocks.join('\n\n') + '\n';
  if (new TextEncoder().encode(before + addition).length > textByteLimit) {
    throw new Error('The resulting .bib file exceeds 2 MiB. Use a new file or import fewer entries.');
  }
  return { path, before, addition, append, project, count: accepted.size, keys: [...accepted.values()] };
}
