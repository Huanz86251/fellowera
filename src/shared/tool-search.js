const normalize = (value) => value.normalize('NFKD').toLowerCase()
  .replace(/(\p{Script=Latin})\p{M}+/gu, '$1').replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
const compact = (value) => value.replaceAll(' ', '');

export function prepareToolQuery(input, stopWords) {
  const text = normalize(input);
  return { text, compact: compact(text), tokens: text.split(' ').filter((part) => part && !stopWords.has(part)) };
}

export function findToolNameInPhrase(input, names) {
  const text = normalize(input);
  const words = (value) => (value.match(/[a-z0-9]+/g) ?? []).join(' ');
  const sentence = ' ' + words(text) + ' ';
  return names.filter((name) => {
    const term = normalize(name);
    return /\p{Script=Han}/u.test(term) ? text.includes(term) : sentence.includes(' ' + words(term) + ' ');
  }).sort((first, second) => second.length - first.length)[0];
}

export function scoreToolNames(query, names, synonyms) {
  const titles = names.map(normalize);
  const aliases = synonyms.split('|').map(normalize);
  const terms = [...titles, ...aliases];
  if (titles.includes(query.text)) return 0;
  if (aliases.includes(query.text)) return 1;
  if (terms.some((term) => compact(term).startsWith(query.compact))) return 2;
  if (query.tokens.length && query.tokens.every((part) => terms.some((term) => term.includes(part)))) return 3;
  if (terms.some((term) => compact(term).includes(query.compact))) return 4;
  if (/\p{Script=Han}/u.test(query.text)) {
    const embedded = terms.map(compact).filter((term) => term.length > 1 &&
      /\p{Script=Han}/u.test(term) && query.compact.includes(term));
    if (embedded.length) return 5 + 1 / Math.max(...embedded.map((term) => term.length));
  }
}
