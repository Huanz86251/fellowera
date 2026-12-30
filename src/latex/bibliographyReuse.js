import { bibtexBlocks, bibtexFieldLiteral } from './bibtexEntries.js';
import { sourceCommands } from './authoring.js';

// Related spellings can coexist in source, but several styles read only one.
const fieldFamilies = [
  ['title'], ['subtitle'], ['author'], ['editor'], ['journal', 'journaltitle'], ['booktitle'],
  ['publisher'], ['school', 'institution'], ['address', 'location'], ['edition'], ['volume'],
  ['number', 'issue'], ['chapter'], ['pages'], ['year', 'date'], ['month'], ['url'], ['isbn'], ['issn'],
  ['abstract'], ['keywords'], ['note'], ['howpublished'], ['series'],
];

const standardTextCommands = new Set([
  'emph', 'textbf', 'textit', 'textsl', 'textsc', 'texttt', 'textnormal', 'textrm', 'textsf', 'textup',
  'textsuperscript', 'textsubscript', 'textbraceleft', 'textbraceright', 'textbackslash', 'textless', 'textgreater',
  'textasciitilde', 'textasciicircum', 'textendash', 'textemdash', 'LaTeX', 'TeX', 'LaTeXe',
  'aa', 'AA', 'ae', 'AE', 'oe', 'OE', 'o', 'O', 'ss', 'i', 'j', 'l', 'L', 'H', 'c', 'r', 'u', 'v', 'd', 'b', 'k', 't',
  '{', '}', "'", '\x60', '"', '^', '~', '=', '.', '%', '#', '$', '&', '_', ' ',
]);

function contextualText(literal, preamble) {
  if (!literal) return false;
  for (const { name } of sourceCommands(literal.contents)) {
    if (!standardTextCommands.has(name) || preamble?.has(name)) return true;
  }
  return false;
}

export function bibliographyFieldComparison(project, incoming, match) {
  const source = project.files[match.path];
  const stored = bibtexBlocks(source.slice(match.from, match.to))[0];
  const imported = bibtexBlocks(incoming.prefix + incoming.proposed + incoming.suffix)[0];
  if (stored?.key !== match.key || !imported?.fields) throw new Error('Reopen the comparison for this reference.');
  const bookSeries = ['book', 'inbook', 'incollection', 'inproceedings', 'conference', 'proceedings'].includes(stored.type);
  const rows = [];
  for (const family of fieldFamilies) {
    const replacements = imported.fields.filter(({ name }) => family.includes(name));
    if (!replacements.length) continue;
    const existing = stored.fields.filter(({ name }) => family.includes(name));
    const before = existing[0];
    const after = replacements[0];
    const oldLiteral = bibtexFieldLiteral(before);
    const newLiteral = bibtexFieldLiteral(after);
    const localCommands = contextualText(oldLiteral) || contextualText(newLiteral, incoming.preambleCommands);
    const explicit = existing.length < 2 && replacements.length === 1 && (!before || before.name === after.name)
      && (!before || oldLiteral) && newLiteral?.contents.trim() && !localCommands
      // Plain BibTeX styles suppress a series number when a volume is also
      // present. Leave conflicts for manual review, but allow journal issues.
      && !(bookSeries && !before && after.name === 'number' &&
        (stored.fields.some(field => field.name === 'volume') || imported.fields.some(field => field.name === 'volume')))
      && !(bookSeries && !before && after.name === 'volume' && stored.fields.some(field => field.name === 'number'))
      // Retain the original date precision and container spelling when another spelling is present.
      && !(after.name === 'date' && !before && stored.fields.some(({ name }) => name === 'month'))
      && !(after.name === 'month' && !before && stored.fields.some(({ name }) => name === 'date'));
    if (explicit && oldLiteral?.contents === newLiteral.contents) continue;
    rows.push({
      name: after.name, previousName: before?.name, before: oldLiteral?.expression ?? before?.value,
      incoming: newLiteral?.expression ?? after.value,
      available: Boolean(explicit), fills: explicit && !oldLiteral?.contents.trim(), localCommands,
      ...(explicit && before ? { from: match.from + before.valueFrom, current: oldLiteral.expression } : {}),
    });
  }
  return { path: match.path, source, key: match.key, fields: rows,
    insertAt: match.from + (stored.fields[0]?.from ?? stored.to - 1) };
}

export function bibliographyFieldGroups(comparison, names) {
  const { fields, source, insertAt } = comparison;
  const wanted = new Set(names);
  const groups = [], added = [];
  for (const field of fields) {
    if (!field.available || !wanted.has(field.name)) continue;
    const { from, current, incoming, name } = field;
    if (from === undefined) added.push(name + ' = ' + incoming);
    else groups.push({ from, to: from + current.length, current, saved: incoming });
  }
  if (added.length) {
    const indent = source.slice(source.lastIndexOf('\n', insertAt - 1) + 1, insertAt);
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    const separator = /^[ \t]*$/.test(indent) ? newline + indent : ' ';
    groups.push({ from: insertAt, to: insertAt, current: '', saved: added.join(',' + separator) + ',' + separator });
  }
  return groups;
}
