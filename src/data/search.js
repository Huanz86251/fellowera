import { anyIndex, atPath, canonicalPath, compareScalar, kindOf, parseJson, readPath, summarize, walk } from './json.js';
import { StructuredIssue } from './diagnostics.js';
import { caseFold, sourceLowercaseOffset } from '../shared/case-offset.js';
import { normalizeDecimal } from '../shared/locale-number.js';
import { graphemeExcerpt } from '../shared/text-segments.js';

const hasText = (value) => ['string', 'number', 'boolean', 'null'].includes(kindOf(value));
const numericComparisons = new Set(['gt', 'lt', 'gte', 'lte']);
// Keep compatibility folding limited to decimal digits and number punctuation.
// normalizeDecimal only removes a leading mark paired with the locale's minus.
const numericInput = /^\p{Bidi_Control}?[\p{Decimal_Number}eEｅＥ.,．，٫+＋−－-]+$/u;
export const hasQuery = (query) => Boolean(query.term.trim() || query.path.trim() || query.rules?.length || query.issue !== 'any');

function normalizeComparison(comparison, locale) {
  if (!numericComparisons.has(comparison.op) || typeof comparison.value !== 'string') return comparison;
  const input = comparison.value.trim();
  if (!numericInput.test(input)) return comparison;
  return { ...comparison, value: normalizeDecimal(input, locale) };
}

export function normalizeSearchNumbers(query, locale) {
  const next = normalizeComparison(query, locale);
  return query.rules?.length ? { ...next, rules: query.rules.map((rule) => normalizeComparison(rule, locale)) } : next;
}

function* valuesAt(root, path, depth = 0) {
  if (depth === path.length) { yield root; return; }
  if (path[depth] === anyIndex) {
    if (Array.isArray(root)) for (const item of root) yield* valuesAt(item, path, depth + 1);
    return;
  }
  const value = atPath(root, [path[depth]]);
  if (value !== undefined) yield* valuesAt(value, path, depth + 1);
}

function filterDetails(field, ruleIndex) {
  return ruleIndex === undefined ? { field } : { field, ruleIndex };
}

function filterPath(path, ruleIndex) {
  try {
    return readPath(path, { wildcard: ruleIndex !== undefined });
  } catch (error) {
    if (error instanceof StructuredIssue) error.details = { ...error.details, ...filterDetails('path', ruleIndex) };
    throw error;
  }
}

function predicate({ op, value = '' }, caseSensitive, ruleIndex) {
  const fold = (text) => caseSensitive ? text : caseFold(text);
  const numeric = numericComparisons.has(op);
  let expected;
  if (numeric || op === 'equals' || op === 'notEquals') {
    try { expected = parseJson(value.trim()); } catch { expected = value; }
    if (numeric && kindOf(expected) !== 'number') {
      throw new StructuredIssue('filter-number', 'Enter a valid JSON number for this comparison.', filterDetails('value', ruleIndex));
    }
  }
  return (actual) => {
    if (op === 'missing') return actual === undefined;
    if (actual === undefined) return false;
    if (op === 'exists') return true;
    if (!hasText(actual)) return false;
    if (op === 'contains') return fold(String(actual)).includes(fold(value));
    if (op === 'starts') return fold(String(actual)).startsWith(fold(value));
    if (op === 'ends') return fold(String(actual)).endsWith(fold(value));
    if (op === 'equals' || op === 'notEquals') {
      let equal = false;
      if (kindOf(actual) === kindOf(expected)) {
        equal = kindOf(actual) === 'number' ? compareScalar(actual, expected) === 0 :
          typeof actual === 'string' ? fold(actual) === fold(expected) : actual === expected;
      }
      return op === 'equals' ? equal : !equal;
    }
    if (kindOf(actual) !== 'number') return false;
    const comparison = compareScalar(actual, expected);
    return op === 'gt' && comparison > 0 || op === 'lt' && comparison < 0 || op === 'gte' && comparison >= 0 || op === 'lte' && comparison <= 0;
  };
}

export function prepareSearch(query) {
  const path = filterPath(query.path);
  const term = query.term.trim();
  const fold = (text) => query.caseSensitive ? text : caseFold(text);
  const needle = fold(term);
  function matchingExcerpt(text, fullLength = 0) {
    const folded = fold(text);
    const index = folded.indexOf(needle);
    if (index < 0) return null;
    if (text.length <= fullLength) return text;
    const hitStart = sourceLowercaseOffset(text, folded, index, true, caseFold);
    const hitEnd = sourceLowercaseOffset(text, folded, index + needle.length, false, caseFold);
    return graphemeExcerpt(text, hitStart - 22, hitEnd + 36, hitStart, hitEnd);
  }
  const qualifies = predicate(query, query.caseSensitive);
  if ((query.rules?.length ?? 0) > 5) throw new StructuredIssue('filter-count', 'Use at most five filter conditions.');
  const rules = (query.rules ?? []).map((rule, ruleIndex) => {
    const segments = filterPath(rule.path, ruleIndex);
    if (segments.length > 40) {
      throw new StructuredIssue('filter-depth', 'Filter paths support up to 40 levels.', filterDetails('path', ruleIndex));
    }
    const test = predicate(rule, query.caseSensitive, ruleIndex);
    return (root) => {
      const candidates = valuesAt(root, segments);
      if (rule.op === 'missing') return candidates.next().done;
      for (const value of candidates) if (test(value)) return true;
      return false;
    };
  });
  const meetsRules = (root) => !rules.length ||
    (query.combine === 'any' ? rules.some((test) => test(root)) : rules.every((test) => test(root)));
  function match(value, key, pointer) {
    if (!term) return { path: pointer, ...summarize(value) };
    if (typeof key === 'string' && query.scope !== 'values') {
      const hit = matchingExcerpt(key, 180);
      if (hit !== null) return { path: pointer, ...summarize(value), hit };
    }
    if (query.scope === 'keys' || !hasText(value)) return null;
    const hit = matchingExcerpt(String(value));
    return hit === null ? null : { path: pointer, ...summarize(value), hit };
  }
  function* matches(root) {
    if (!meetsRules(root)) return;
    const subtree = query.path ? atPath(root, path) : root;
    if (query.path && !qualifies(subtree)) return;
    if (subtree === undefined) {
      if (!term) yield { path: [], kind: 'object', hit: 'Field is missing' };
      return;
    }
    const prefix = query.path ? canonicalPath(root, path) : [];
    if (!term) { yield match(subtree, prefix.at(-1), prefix); return; }
    for (const node of walk(subtree)) {
      yield match(node.value, node.key ?? prefix.at(-1), prefix.concat(node.path));
    }
  }
  function matchLine(line) {
    const isIssue = line.state !== 'valid';
    if (query.issue === 'issues' ? !isIssue : query.issue !== 'any' && line.state !== query.issue) return null;
    if (isIssue) {
      if (query.path || rules.length || (term && (query.scope === 'keys' || !fold(line.text ?? '').includes(needle)))) return null;
      return { path: [], kind: line.state, hit: line.message };
    }
    for (const result of matches(line.value)) {
      if (result) return result;
    }
    return null;
  }
  return { matches, matchLine };
}
