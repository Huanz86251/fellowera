import { linkedBibliographies } from './bibtexLink.js';
import { bibtexBlocks, bibtexKeyList } from './bibtexEntries.js';
import { hasComputedCitations, validReferenceKey } from './citationSyntax.js';
import { applySourcePatches } from './project.js';
import { literalSource, sourceLineRange, texGroup } from './sourceSyntax.js';

const dependentFields = new Set(['crossref', 'xref', 'xdata', 'related', 'entryset']);

// A TeX comment suppresses the line break and the next line's indentation.
// Search both forms so a continued key is protected without losing raw matches.
function searchText(source) {
  const citations = /\\[A-Za-z]*cite/iu.test(source);
  if (!citations && (!source.includes('%') || !/[\r\n]/u.test(source))) return source;
  const pieces = [];
  let cursor = 0;
  const code = literalSource(source, (from, to) => {
    if (from < cursor || source[from] !== '%' || !/[\r\n]/u.test(source[to - 1])) return;
    pieces.push(source.slice(cursor, from));
    cursor = to;
    while (source[cursor] === ' ' || source[cursor] === '\t') cursor++;
  });
  if (citations && hasComputedCitations(code)) return null;
  return pieces.length ? source + '\n' + pieces.join('') + source.slice(cursor) : source;
}

function citesAll(source) {
  if (!source.includes('*')) return false;
  // TeX also accepts one unbraced token. Keep the conservative check for
  // intervening options, but allow arbitrary whitespace before the argument.
  for (const match of source.matchAll(/\\nocite\b(?:\s*|[^{}]{0,100})[{*]/gu)) {
    const start = match.index + match[0].length - 1;
    if (source[start] === '*') return true;
    const keys = texGroup(source, start);
    if (!keys || keys.text.includes('*')) return true;
  }
  return false;
}

export function bibliographyCleanupCandidates(project) {
  const active = linkedBibliographies(project);
  const files = Object.entries(project.files).filter(([, value]) => typeof value === 'string');
  const authored = files.filter(([path]) => !/\.bib$/iu.test(path)).map(([, value]) => searchText(value));
  if (authored.some(source => source === null || citesAll(source))) return [];
  const records = files.filter(([path]) => /\.bib$/iu.test(path)).flatMap(([path, value]) =>
    bibtexBlocks(value).filter(({ key }) => key).map((record) => ({ ...record, path })));
  const referenced = new Set();
  const counts = new Map();
  for (const { key, fields } of records) {
    const form = key.toLowerCase();
    counts.set(form, (counts.get(form) ?? 0) + 1);
    for (const field of fields) {
      if (!dependentFields.has(field.name)) continue;
      const keys = bibtexKeyList(field);
      if (!keys) return [];
      for (const used of keys) referenced.add(used.toLowerCase());
    }
  }
  const words = authored.join('\n').toLowerCase();
  return records.filter(({ key, type, path, fields }) => {
    const form = key.toLowerCase();
    return active.has(path) && type !== 'xdata' && key.length <= 160 && validReferenceKey(key) &&
      counts.get(form) === 1 && !referenced.has(form) && !fields.some(({ name }) => name === 'ids') && !words.includes(form);
  });
}

export function unusedBibliographyFiles(project, entries) {
  const identity = ({ path, key }) => JSON.stringify([path, key]);
  const candidates = new Map(bibliographyCleanupCandidates(project).map((entry) => [identity(entry), entry]));
  const patches = Object.create(null);
  const removals = entries.map(({ path, key }) => {
    const id = identity({ path, key });
    const entry = candidates.get(id);
    if (!entry) throw new Error('Choose unique unused entries from the current bibliography audit.');
    candidates.delete(id);
    (patches[path] ??= []).push({ from: entry.from, to: entry.to, insert: '' });
    return { path, key, line: sourceLineRange(project.files[path], entry.from, entry.to).fromLine };
  });
  return { files: applySourcePatches({ ...project.files }, patches), removals };
}
