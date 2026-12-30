import { caseFold } from './case-offset.js';

const normalize = (value) => caseFold(value.normalize('NFKD'))
  .replace(/(\p{Script=Latin})\p{M}+/gu, '$1').replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
// The Turkish dotless ı becomes I in uppercase, then i under default case
// folding. Accept either spelling in tool lookup, keeping document search
// and literal name matching distinct.
const labelKey = value => normalize(value).replaceAll('ı', 'i');
const compact = (value) => value.replaceAll(' ', '');

export function prepareToolQuery(input, stopWords) {
  const text = labelKey(input);
  return { text, compact: compact(text), tokens: text.split(' ').filter((part) => part && !stopWords.has(part)) };
}

export function findToolNameInPhrase(input, names) {
  const text = normalize(input);
  // A Latin abbreviation can touch a word in another script (e.g. IEEE模板).
  // Keep non-Latin names intact so unrelated scripts cannot match as empty strings.
  const sentence = ' ' + (text.match(/[a-z0-9]+/g) ?? []).join(' ') + ' ';
  return names.filter((name) => {
    const term = normalize(name);
    if (!term) return false;
    return /[^a-z0-9 ]/u.test(term) ? text.includes(term) : sentence.includes(' ' + term + ' ');
  }).sort((first, second) => second.length - first.length)[0];
}

// Reuse the normalised names for fixed catalogues. Queries are never cached.
export function toolNameScorer(names, synonyms, { wordPrefixes = false } = {}) {
  const titles = names.map(labelKey);
  const aliases = synonyms.split('|').map(labelKey);
  const terms = [...titles, ...aliases];
  const compressed = terms.map(compact);
  // Public task titles can be searched as the visitor types. A prefix
  // starts a word ("comp" → "compress"), not a suffix inside "password".
  const words = wordPrefixes && terms.flatMap(term => term.match(/[a-z0-9]+/gu) ?? []);
  const contains = part => words && /^[a-z0-9]+$/u.test(part)
    ? words.some(word => word.startsWith(part))
    : terms.some(term => term.includes(part));
  return (query, matchedAlias = false, exactOnly = false) => {
    if (titles.includes(query.text)) return 0;
    if (matchedAlias || aliases.includes(query.text)) return 1;
    if (exactOnly) return;
    if (compressed.some(term => term.startsWith(query.compact))) return 2;
    if (query.tokens.length && query.tokens.every(contains)) return 3;
    if (words && /^[a-z0-9]+$/u.test(query.compact)) return;
    if (compressed.some(term => term.includes(query.compact))) return 4;
    if (/\p{Script=Han}/u.test(query.text)) {
      const embedded = compressed.filter(term => term.length > 1 &&
        /\p{Script=Han}/u.test(term) && query.compact.includes(term));
      if (embedded.length) return 5 + 1 / Math.max(...embedded.map(term => term.length));
    }
  };
}

export function scoreToolNames(query, names, synonyms) {
  return toolNameScorer(names, synonyms)(query);
}
