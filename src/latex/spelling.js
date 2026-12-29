import { literalSource, sourceCommands, sourceLines, texGroup } from './authoring.js';
import { mathBlocks } from './mathEditing.js';
import { bareInput, documentFiles } from './structure.js';

const latin = '[\\p{Script=Latin}\\p{M}]';
const latinWord = '\\p{Script=Latin}' + latin + '*(?:[’\\x27]\\p{Script=Latin}' + latin + '*)*';
const cyrillicWord = '\\p{Script=Cyrillic}[\\p{Script=Cyrillic}\\p{M}]*';
const wordPart = '(?:' + latinWord + '|' + cyrillicWord + ')';
const identifier = '[\\p{Script=Latin}\\p{Script=Cyrillic}\\p{M}\\p{N}_]';
function proseWords(pattern) {
  return new RegExp('(?<!' + identifier + ')' + pattern + '(?!' + identifier + ')', 'gu');
}
const latinWords = proseWords(latinWord);
const cyrillicWords = proseWords(cyrillicWord);
const oneWord = new RegExp('^' + wordPart + '(?:-' + wordPart + ')*$', 'u');
const replacement = new RegExp('^' + wordPart + '(?:[ -]' + wordPart + ')*$', 'u');
const wordLimit = 50_000;
const occurrenceLimit = 1000;
const groupLimit = 200;
export const vocabularyLimit = 500;

const visible = new Set([
  'title', 'subtitle', 'part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph',
  'caption', 'subcaption', 'footnote', 'footnotetext', 'endnote', 'emph', 'textbf', 'textit', 'textsl', 'textsc', 'textup',
  'textmd', 'textrm', 'textsf', 'underline', 'mbox', 'textnormal', 'enquote', 'MakeUppercase', 'MakeLowercase',
  'shortstack', 'thanks', 'marginpar', 'fbox',
]);
const sourceDeclarations = new Set(['def', 'gdef', 'xdef', 'edef']);
const withoutArguments = new Set([
  'maketitle', 'tableofcontents', 'indent', 'noindent', 'par', 'newline', 'newpage', 'clearpage', 'centering',
  'raggedright', 'raggedleft', 'bfseries', 'itshape', 'sffamily', 'ttfamily', 'normalfont',
  'tiny', 'scriptsize', 'footnotesize', 'small', 'normalsize', 'large', 'Large', 'LARGE', 'huge', 'Huge',
  'hline', 'toprule', 'midrule', 'bottomrule', 'displaystyle', 'relax', 'item',
]);
const skipEnvironments = /^(?:Verbatim\*?|BVerbatim|LVerbatim|alltt|fancyvrb|filecontents\*?|tikzpicture|tikzcd|pgfpicture|thebibliography)$/;
const proseEnvironments = new Set([
  'document', 'abstract', 'center', 'flushleft', 'flushright', 'itemize', 'enumerate', 'description',
  'figure', 'figure*', 'table', 'table*', 'quote', 'quotation', 'verse', 'frame', 'proof',
]);
const accentCommands = new Set(["'", '"', '^', '~', '\x60', '=', '.', 'u', 'v', 'H', 't', 'c', 'd', 'b', 'r', 'k']);
const latinCharacter = new RegExp(latin, 'u');
const languageNames = {
  'en-US': /^(?:english|american|usenglish|en(?:[-_]US)?)$/i,
  'en-GB': /^(?:english|british|ukenglish|en(?:[-_]GB)?)$/i,
  fr: /^(?:french|frenchb|francais|français|fr(?:[-_]FR)?)$/i,
  nl: /^(?:dutch|nederlands|nl(?:[-_]NL)?)$/i,
  pl: /^(?:polish|polski|pl(?:[-_]PL)?)$/i,
  de: /^(?:n?german|n?austrian|nswissgerman|swissgerman|de(?:[-_](?:DE|AT|CH))?)$/i,
  es: /^(?:spanish|espanol|español|mexican|es(?:[-_][a-z]{2})?)$/i,
  it: /^(?:italian|italiano|it(?:[-_]IT)?)$/i,
  ru: /^(?:russian|ru(?:[-_]RU)?)$/i,
  'pt-BR': /^(?:brazil|brazilian|brazilianportuguese|pt(?:[-_]BR)?)$/i,
  'pt-PT': /^(?:portuguese|portuges|pt(?:[-_]PT)?)$/i,
};
const namedLanguage = /^(?:english|british|american|ukenglish|usenglish|french|dutch|polish|portuguese|brazilian|brazil|german|ngerman|spanish|italian|russian)$/;

// A literal language switch ends with its TeX group. Parse the boundaries
// once, including escaped braces and switches in nested environments.
function switchEnds(code) {
  const ends = new Map();
  if (!code.includes('\\selectlanguage')) return ends;
  const groups = [];
  for (const { 0: token, index } of code.matchAll(/\\(?:[a-zA-Z@]+|[^\n])|[{}]/g)) {
    if (token === '{' || token === '\\begingroup' || token === '\\begin') groups.push([]);
    else if (token === '}' || token === '\\endgroup' || token === '\\end') {
      for (const from of groups.pop() ?? []) ends.set(from, index);
    } else if (token === '\\selectlanguage') groups.at(-1)?.push(index);
  }
  return ends;
}

export function normalizeSpellingWord(word) {
  return word.normalize('NFC').replaceAll('’', "'").toLowerCase();
}

export function vocabularyWord(word) {
  const term = typeof word === 'string' ? normalizeSpellingWord(word.trim()) : '';
  return term.length <= 48 && oneWord.test(term) ? term : '';
}

export function validSpellingCorrection(word) {
  return typeof word === 'string' && word.length <= 80 && replacement.test(word);
}

function argument(code, cursor, opening = '{') {
  while (cursor < code.length && /\s/.test(code[cursor])) cursor++;
  if (code[cursor] !== opening) return null;
  return texGroup(code, cursor, opening, opening === '[' ? ']' : '}') ??
    { from: cursor, start: cursor + 1, end: code.length, to: code.length, text: '', incomplete: true };
}

function skipOptions(code, cursor) {
  let option;
  while ((option = argument(code, cursor, '['))) cursor = option.to;
  return cursor;
}

function skipArguments(code, cursor) {
  let group;
  while ((group = argument(code, cursor, '[') ?? argument(code, cursor))) cursor = group.to;
  return cursor;
}

function inlineCodeEnd(code, cursor, needsLanguage) {
  if (needsLanguage) cursor = argument(code, cursor)?.to ?? cursor;
  while (/[ \t]/.test(code[cursor] ?? '')) cursor++;
  if (code[cursor] === '{') return argument(code, cursor).to;
  const marker = code[cursor];
  if (!marker || marker === '\n' || marker === '\r') return cursor;
  const next = code.indexOf(marker, cursor + 1);
  const newline = code.indexOf('\n', cursor);
  return next !== -1 && (newline === -1 || next < newline) ? next + 1 : (newline === -1 ? code.length : newline);
}

function accentRange(code, from, to) {
  let start = from, end = to;
  while (start > 0 && latinCharacter.test(code[start - 1])) start--;
  const group = argument(code, to);
  if (group) end = group.to;
  else {
    while (/[ \t]/.test(code[end] ?? '')) end++;
    if (!latinCharacter.test(code[end] ?? '')) return { from, to };
  }
  while (end < code.length && latinCharacter.test(code[end])) end++;
  return { from: start, to: end };
}

function documentBounds(code) {
  let start = null;
  for (const command of sourceCommands(code)) {
    if (command.name !== 'begin' && command.name !== 'end') continue;
    const environment = argument(code, command.to);
    if (environment?.text.trim() !== 'document') continue;
    if (command.name === 'begin' && start === null) start = environment.to;
    if (command.name === 'end' && start !== null) return { start, end: command.from };
  }
  return { start: start ?? 0, end: code.length };
}

function spellingRegions(code, matches, source) {
  const { start, end } = documentBounds(code);
  const allowed = [];
  const excluded = mathBlocks(code, { includeUnclosed: true }).map(({ from, to }) => ({ from, to }));
  let hiddenUntil = 0;
  // The most specific language wins, e.g. a French phrase inside an English
  // chapter. Capture intervals once rather than parsing commands per word.
  const languages = [];
  const boundaries = switchEnds(code);
  const languageEnvironments = [];
  const hiddenEnvironments = [];
  for (const command of sourceCommands(code)) {
    const { name, from, to } = command;
    if (from < hiddenUntil || from >= end) continue;
    const next = to + Number(code[to] === '*');
    const following = skipOptions(code, next);
    if (hiddenEnvironments.length) {
      if (name !== 'begin' && name !== 'end') continue;
      const environment = argument(code, following)?.text.trim();
      const outer = hiddenEnvironments.at(-1);
      if (name === 'begin' && environment === outer.name) hiddenEnvironments.push({ name: environment, from });
      if (name === 'end' && environment === outer.name) {
        hiddenEnvironments.pop();
        if (!hiddenEnvironments.length) excluded.push({ from: outer.from, to: argument(code, following).to });
      }
      continue;
    }
    if (name === 'begin' || name === 'end') {
      const environment = argument(code, following);
      const type = environment?.text.trim() ?? '';
      const tag = name === 'begin' && /^otherlanguage\*?$/.test(type) ? argument(code, environment.to) : null;
      const language = tag?.text.trim() ?? (namedLanguage.test(type) ? type : null);
      if (name === 'begin' && language) {
        const scope = { type, from, to: end, check: matches.test(language) };
        languageEnvironments.push(scope);
        languages.push(scope);
      } else if (name === 'end' && languageEnvironments.at(-1)?.type === type) {
        languageEnvironments.pop().to = from;
      }
      if (name === 'begin' && skipEnvironments.test(type)) {
        hiddenEnvironments.push({ name: type, from });
      }
      hiddenUntil = tag?.to ?? (environment
        ? name === 'end' ? environment.to
          : language || proseEnvironments.has(type) ? skipOptions(code, environment.to) : skipArguments(code, environment.to)
        : following);
    } else if (name === 'input') {
      hiddenUntil = bareInput(code, command, source)?.to ?? skipArguments(code, following);
    } else if (visible.has(name)) {
      hiddenUntil = following;
      if (from < start && (name === 'title' || name === 'subtitle')) {
        const title = argument(code, following);
        if (title && !title.incomplete && title.to <= start) allowed.push({ from: title.start, to: title.end });
      }
    } else if (name === 'foreignlanguage' || name.startsWith('text') && namedLanguage.test(name.slice(4))) {
      const tag = name === 'foreignlanguage' ? argument(code, following) : null;
      hiddenUntil = tag?.to ?? following;
      const phrase = argument(code, hiddenUntil);
      if (phrase) languages.push({ from: phrase.start, to: phrase.end,
        check: matches.test(tag?.text.trim() ?? name.slice(4)) });
    } else if (name === 'selectlanguage') {
      const language = argument(code, following);
      if (language && !language.incomplete) {
        hiddenUntil = language.to;
        languages.push({ from, to: boundaries.get(from) ?? end, check: matches.test(language.text.trim()) });
      } else hiddenUntil = skipArguments(code, following);
    } else if (name === 'href' || name === 'textcolor' || name === 'captionof') {
      hiddenUntil = skipOptions(code, argument(code, following)?.to ?? following);
    } else if (name === 'hyperref') {
      hiddenUntil = following;
    } else if (name === 'lstinline' || name === 'mintinline') {
      hiddenUntil = inlineCodeEnd(code, following, name === 'mintinline');
    } else if (sourceDeclarations.has(name)) {
      const body = /(?<!\\)\{/.exec(code.slice(following));
      hiddenUntil = body ? argument(code, following + body.index).to : code.length;
    } else if (accentCommands.has(name)) {
      const range = accentRange(code, from, to);
      hiddenUntil = range.to;
      excluded.push(range);
      continue;
    } else {
      hiddenUntil = withoutArguments.has(name) || !/[a-zA-Z@]/.test(name) ? following : skipArguments(code, following);
    }
    excluded.push({ from, to: hiddenUntil });
  }
  if (hiddenEnvironments.length) excluded.push({ from: hiddenEnvironments[0].from, to: end });
  const runs = [];
  const stack = [];
  let cursor = 0;
  for (const scope of [...languages, { from: end, to: end }]) {
    while (stack.length && stack.at(-1).to <= scope.from) {
      const previous = stack.pop();
      if (cursor < previous.to) runs.push({ from: cursor, to: previous.to, check: previous.check });
      cursor = previous.to;
    }
    if (stack.length) {
      if (cursor < scope.from) runs.push({ from: cursor, to: scope.from, check: stack.at(-1).check });
      scope.to = Math.min(scope.to, stack.at(-1).to);
      if (scope.to === stack.at(-1).to) stack.pop();
    }
    stack.push(scope);
    cursor = scope.from;
  }
  for (const match of code.matchAll(/\b(?:https?:\/\/|www\.)[^\s{}<>]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/giu)) {
    excluded.push({ from: match.index, to: match.index + match[0].length });
  }
  allowed.push({ from: start, to: end });
  return { allowed, runs, excluded: excluded.sort((a, b) => a.from - b.from) };
}

// Both the source words and literal input locations arrive in source order.
function languageAt(runs) {
  let index = 0;
  return (from) => {
    while (runs[index]?.to <= from) index++;
    return runs[index]?.from <= from ? runs[index].check : undefined;
  };
}

// A chapter can be included by several parents and can itself include other
// chapters. Propagate the matching context through unqualified inputs once,
// even if a later occurrence was the first one in this language.
function manuscriptSpelling(project, matches) {
  const inputs = new Map();
  const paths = documentFiles(project, undefined, (path, child, from) => {
    if (!inputs.has(path)) inputs.set(path, []);
    inputs.get(path).push({ child, from });
  });
  const enabled = new Set([project.main]);
  for (const [path, locations] of inputs) {
    const check = languageAt(spellingRegions(literalSource(project.files[path]), matches, project.files[path]).runs);
    const inherit = [];
    for (const { child, from } of locations) {
      const explicit = check(from);
      if (explicit === undefined) inherit.push(child);
      else if (explicit) enabled.add(child);
    }
    inputs.set(path, inherit);
  }
  for (const path of enabled) {
    for (const child of inputs.get(path) ?? []) enabled.add(child);
  }
  return { paths, enabled };
}

function dictionaryLanguage(language) {
  return languageNames[language] ?? languageNames[language.split('-')[0]] ?? languageNames['en-US'];
}

export function* spellingOccurrences(source, language = 'en-US', inherited = true) {
  const code = literalSource(source);
  const words = language.split('-')[0] === 'ru' ? cyrillicWords : latinWords;
  const { allowed, excluded, runs } = spellingRegions(code, dictionaryLanguage(language), source);
  const check = languageAt(runs);
  const lines = sourceLines(source);
  let region = 0, hidden = 0, row = 0;
  for (const match of code.matchAll(words)) {
    const word = match[0];
    if (word.length < 2 || word.length > 48 || word === word.toUpperCase()) continue;
    const from = match.index;
    const to = from + word.length;
    while (allowed[region]?.to <= from) region++;
    if (!allowed[region] || from < allowed[region].from || to > allowed[region].to) continue;
    while (excluded[hidden]?.to <= from) hidden++;
    if (excluded[hidden]?.from < to || !(check(from) ?? inherited)) continue;
    while (lines[row + 1]?.start <= from) row++;
    yield { word, from, to, line: row + 1, column: from - lines[row].start + 1 };
  }
}

// One immutable dictionary per spelling worker. Keep only lexical verdicts
// between drafts. Locations, language scopes and learned words are per scan.
export function cachedSpellingDictionary(dictionary, capacity = 8192) {
  const answers = new Map();
  return {
    correct(word) {
      if (answers.has(word)) return answers.get(word);
      const correct = dictionary.correct(word);
      if (answers.size >= capacity) answers.delete(answers.keys().next().value);
      answers.set(word, correct);
      return correct;
    },
    suggest: word => dictionary.suggest(word),
  };
}

export function checkSpelling(project, currentFile, vocabulary, dictionary, language = 'en-US') {
  const { paths, enabled } = currentFile
    ? { paths: [currentFile], enabled: new Set([currentFile]) }
    : manuscriptSpelling(project, dictionaryLanguage(language));
  const remembered = new Set(vocabulary.map(vocabularyWord).filter(Boolean));
  const verified = new Map();
  const groups = new Map();
  let checked = 0, count = 0, scanned = 0;
  const result = (capped) => ({ groups: [...groups.values()], checked, scanned, count, capped });
  for (const path of paths) {
    if (!/\.tex$/i.test(path) || typeof project.files[path] !== 'string') continue;
    scanned++;
    for (const occurrence of spellingOccurrences(project.files[path], language, enabled.has(path))) {
      if (checked === wordLimit) return result(true);
      checked++;
      const { word } = occurrence;
      if (remembered.has(normalizeSpellingWord(word))) continue;
      if (!verified.has(word)) verified.set(word, dictionary.correct(word.normalize('NFC').replaceAll('’', "'")));
      if (verified.get(word)) continue;
      if (count === occurrenceLimit || !groups.has(word) && groups.size === groupLimit) return result(true);
      if (!groups.has(word)) groups.set(word, { word, occurrences: [] });
      groups.get(word).occurrences.push({ ...occurrence, path });
      count++;
    }
  }
  return result(false);
}

export function spellingCorrection(occurrences, input) {
  const next = input.trim();
  if (!validSpellingCorrection(next)) return null;
  const changes = Object.create(null);
  let first = null;
  let count = 0;
  for (const { path, from, to, word, line } of occurrences) {
    const insert = word.includes('’') ? next.replaceAll("'", '’') : next;
    if (word === insert) continue;
    (changes[path] ??= []).push({ from, to, insert });
    first ??= { path, line };
    count++;
  }
  return first ? { changes, first, count } : null;
}
