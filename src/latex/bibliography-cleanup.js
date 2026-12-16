import { linkedBibliographies } from './bibtexLink.js';
import { bibtexBlocks, bibtexKeyList } from './bibtexEntries.js';
import { validReferenceKey } from './citationSyntax.js';
import { applySourcePatches } from './project.js';

const dependentFields = new Set(['crossref', 'xref', 'xdata', 'related', 'entryset']);

export function bibliographyCleanupCandidates(project) {
  const active = linkedBibliographies(project);
  const files = Object.entries(project.files).filter(([, value]) => typeof value === 'string');
  const authored = files.filter(([path]) => !/\.bib$/iu.test(path)).map(([, value]) => value);
  if (authored.some((source) => /\\nocite\b[^{}]{0,100}\{[^{}]*\*/u.test(source))) return [];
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
    return { path, key, line: project.files[path].slice(0, entry.from).split('\n').length };
  });
  return { files: applySourcePatches({ ...project.files }, patches), removals };
}
