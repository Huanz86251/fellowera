import { graphemeClipper, previewPointPrefix } from '../shared/text-segments.js';
import { boundedText, compareScalar, kindOf, members, pathLabel, summarize } from './json.js';
import { sequenceIndex, sequencePairs } from './array-alignment.js';

const snippetLimit = 150;
const maxPreviewRows = 1000;
const keyedRecordLimit = 50_000;
const identityFields = ['id', 'key', 'name'];
const blank = Symbol('blank record');

function* children(left, right) {
  const first = members(left);
  const second = members(right);
  for (let index = 0; index < first.count; index++) yield first.key(index);
  for (let index = 0; index < second.count; index++) {
    const key = second.key(index);
    if (!Object.hasOwn(left, key)) yield key;
  }
}

function snippet(value) {
  if (value === undefined) return null;
  if (value === blank) return { kind: 'blank' };
  const summary = summarize(value, snippetLimit);
  if (summary.kind === 'array' || summary.kind === 'object') return { kind: summary.kind, count: summary.count };
  return { kind: summary.kind, text: summary.preview + (summary.truncated ? '…' : '') };
}

function numberExcerpt(text, difference) {
  const head = 12;
  const tail = 20;
  // Leave room for the exponent marker, its sign and up to three gaps.
  const width = snippetLimit - head - tail - 5;
  const start = Math.max(0, difference - Math.floor(width / 2));
  const ranges = [[0, head], [start, start + width], [text.length - tail, text.length]];
  const exponent = text.search(/[eE]/u);
  if (exponent >= 0) ranges.push([exponent, exponent + 2]);
  let end = 0;
  let excerpt = '';
  for (const [first, last] of ranges.sort((a, b) => a[0] - b[0])) {
    const from = Math.max(first, end);
    const to = Math.min(last, text.length);
    if (from >= to) continue;
    excerpt += (from > end ? '…' : '') + text.slice(from, to);
    end = to;
  }
  return excerpt;
}

function quoteVisibleString(text) {
  return JSON.stringify(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) => {
    const point = character.codePointAt(0);
    const hex = point.toString(16);
    return point > 0xffff ? '\\u{' + hex + '}' : '\\u' + hex.padStart(4, '0');
  });
}

function stringExcerpt(text, difference) {
  // Reserve space for quotes, two gaps and up to six escaped characters per code unit.
  const radius = Math.floor((snippetLimit - 4) / 12);
  const cut = graphemeClipper();
  const start = cut(text, difference - radius, 'right');
  const end = cut(text, difference + radius, 'left');
  if (start > difference || (end <= difference && difference < text.length)) {
    // A single cluster can span thousands of marks. Identify the change
    // without copying an unbounded cluster or showing a detached mark.
    const offset = text.codePointAt(difference - 1) > 0xffff ? difference - 1 : difference;
    const point = text.codePointAt(offset);
    return '…U+' + point.toString(16).toUpperCase().padStart(4, '0') + '…';
  }
  return (start ? '…' : '') + quoteVisibleString(text.slice(start, end)) + (end < text.length ? '…' : '');
}

function comparedSnippets(left, right) {
  const before = snippet(left);
  const after = snippet(right);
  if (before && after && before.kind === after.kind && before.text === after.text &&
      (before.kind === 'number' || before.kind === 'string')) {
    const first = String(left);
    const second = String(right);
    const end = Math.min(first.length, second.length);
    // Both previews can stop before the nominal limit, even when the
    // first differing code units fall inside that limit.
    let difference = 0;
    while (difference < end && first[difference] === second[difference]) difference++;
    const excerpt = before.kind === 'number' ? numberExcerpt : stringExcerpt;
    before.text = excerpt(first, difference);
    after.text = excerpt(second, difference);
  }
  return { before, after };
}

function identityToken(value) {
  const kind = kindOf(value);
  if (kind === 'string') return value.length && value.length <= 256 ? 's:' + value : undefined;
  if (kind !== 'number') return undefined;
  const text = String(value);
  return text.length <= 256 ? numberToken(text) : undefined;
}

function numberToken(text) {
  // Keep lossless numeric identity consistent across equivalent spellings without converting through Number.
  const [significand, exponent = '0'] = text.toLowerCase().split('e');
  const negative = significand.startsWith('-');
  const [whole, fraction = ''] = (negative ? significand.slice(1) : significand).split('.');
  const digits = whole + fraction;
  const first = digits.search(/[1-9]/u);
  if (first < 0) return 'n:0';
  const power = exponent.replace(/^([+-]?)0+/u, '$1');
  if (power.length > 4096) return 'literal:' + text;
  let end = digits.length;
  while (digits[end - 1] === '0') end--;
  return 'n:' + (negative ? '-' : '') + digits.slice(first, end) +
    'e' + (BigInt(power === '+' || power === '-' ? '0' : power) + BigInt(whole.length - first - 1));
}

function identityCandidates() {
  return new Map(identityFields.map((field) => [field, new Map()]));
}

function recordIdentity(candidates, value, entry) {
  if (kindOf(value) !== 'object') { candidates.clear(); return; }
  for (const [field, entries] of candidates) {
    const identity = Object.hasOwn(value, field) ? value[field] : undefined;
    const token = identityToken(identity);
    if (token === undefined || entries.has(token)) candidates.delete(field);
    else entries.set(token, { ...entry, identity });
  }
}

function alignedRecords(left, right) {
  for (const [field, before] of left) {
    const after = right.get(field);
    if (after?.size && before.size) return { field, before, after };
  }
  return null;
}

function shortIdentity(value) {
  if (typeof value !== 'string') {
    const text = String(value);
    return text.length > 48 ? numberExcerpt(text, 12) : text;
  }
  const prefix = previewPointPrefix(value, 42);
  return quoteVisibleString(prefix) + (prefix.length < value.length ? '…' : '');
}

function comparedOrder({ before, after }) {
  const left = [...before.keys()].filter((key) => after.has(key));
  const right = [...after.keys()].filter((key) => before.has(key));
  const changed = left.findIndex((key, index) => key !== right[index]);
  if (changed < 0) return null;
  const start = Math.max(0, changed - 1);
  const end = Math.min(changed + 2, left.length);
  const examples = left.slice(start, end).map((key, index) => {
    const other = right[start + index];
    const first = before.get(key).identity;
    const second = after.get(other).identity;
    const a = shortIdentity(first), b = shortIdentity(second);
    if (a !== b || key === other) return [a, b];
    const { before: old, after: revised } = comparedSnippets(first, second);
    return [old.text, revised.text];
  });
  const example = (side) => ({ kind: 'order', text: [
    ...(start ? ['…'] : []), ...examples.map((pair) => pair[side]), ...(end < left.length ? ['…'] : []),
  ].join(', ') });
  return { before: example(0), after: example(1) };
}

function* indexedPairs(left, right) {
  for (const key of children(left, right)) yield { leftKey: key, rightKey: key };
}

function* keyedPairs({ field, before, after }) {
  for (const [token, a] of before) {
    const b = after.get(token);
    yield { leftKey: a.key, rightKey: b?.key, match: { field, identity: a.identity } };
  }
  for (const [token, b] of after) {
    if (!before.has(token)) yield { rightKey: b.key, match: { field, identity: b.identity } };
  }
}

function comparisonState(check, yieldStep, progress, alignment) {
  const totals = { added: 0, removed: 0, changed: 0 };
  const differences = [];
  const byType = { added: [], removed: [], changed: [] };
  let visited = 0;
  return {
    result: { totals, differences, byType }, alignment,
    async pause() { progress({ scanned: visited }); await yieldStep(); check(); },
    step() { return ++visited % 2000 === 0; },
    record(type, context) {
      totals[type] = (totals[type] ?? 0) + 1;
      const preview = byType[type] ??= [];
      if (preview.length >= maxPreviewRows) return;
      const difference = { type, ...context() };
      preview.push(difference);
      if (differences.length < maxPreviewRows) differences.push(difference);
    },
  };
}

async function keyedAlignment(left, right, state) {
  const indexes = [identityCandidates(), identityCandidates()];
  for (const [side, values] of [left, right].entries()) {
    const candidates = indexes[side];
    for (let key = 0; key < values.length && candidates.size; key++) {
      recordIdentity(candidates, values[key], { key });
      if (state.step()) await state.pause();
    }
    if (!candidates.size) return null;
  }
  return alignedRecords(...indexes);
}

function differenceLocation(stack, pair, side) {
  const path = stack.slice(1).map((branch) => branch[side]);
  if (pair[side] !== undefined) path.push(pair[side]);
  return path;
}

function differenceRow(stack, pair, before, after) {
  const path = differenceLocation(stack, pair, before ? 'leftKey' : 'rightKey');
  const rightPath = before && after ? differenceLocation(stack, pair, 'rightKey') : undefined;
  const rightLabel = rightPath && pathLabel(rightPath);
  const label = pathLabel(path);
  return { path, label, ...(rightLabel && rightLabel !== label && { rightLabel }),
    ...(pair.match && { match: { field: pair.match.field, text: shortIdentity(pair.match.identity) } }), before, after };
}

function movedExample(value) {
  const text = boundedText(value, snippetLimit);
  return text === null ? snippet(value) : { kind: 'order', text };
}

async function compareInto(left, right, state, record = {}) {
  const stack = [];
  let indexSequence;
  async function arrayKeys(pair) {
    const { left, right } = pair;
    if (!left.length || !right.length) return indexedPairs(left, right);
    if (Math.max(left.length, right.length) > keyedRecordLimit) {
      const fallback = state.result.arrayPositionFallback ??= { count: 0, limit: keyedRecordLimit };
      fallback.count++;
      return indexedPairs(left, right);
    }
    const plan = await keyedAlignment(left, right, state);
    if (plan) {
      const order = comparedOrder(plan);
      if (order) state.record('reordered', () => ({ ...record,
        ...differenceRow(stack, pair, order.before, order.after), field: plan.field }));
      return keyedPairs(plan);
    }
    if (left.length === 1 && right.length === 1) return indexedPairs(left, right);
    indexSequence ??= sequenceIndex(numberToken);
    const before = await indexSequence(left, state);
    const after = await indexSequence(right, state);
    return (await sequencePairs(before, after, state)).values();
  }

  let pair = { left, right, match: record.match };
  while (pair || stack.length) {
    if (pair) {
      const leftKind = kindOf(pair.left);
      const rightKind = kindOf(pair.right);
      if (pair.reordered) {
        state.record('reordered', () => ({ ...record,
          ...differenceRow(stack, pair, movedExample(pair.left), movedExample(pair.right)) }));
      } else if (leftKind === rightKind && (leftKind === 'object' || leftKind === 'array')) {
        const keys = leftKind === 'array' && state.alignment !== 'position'
          ? await arrayKeys(pair) : indexedPairs(pair.left, pair.right);
        stack.push({ ...pair, keys });
      } else if (pair.left !== pair.right &&
        !(leftKind === 'number' && rightKind === 'number' && compareScalar(pair.left, pair.right) === 0)) {
        const type = pair.left === undefined ? 'added' : pair.right === undefined ? 'removed' : 'changed';
        state.record(type, () => {
          const { before, after } = comparedSnippets(pair.left, pair.right);
          return { ...record, ...differenceRow(stack, pair, before, after) };
        });
      }
      pair = null;
      if (state.step()) await state.pause();
    }
    const branch = stack.at(-1);
    if (!branch) break;
    const next = branch.keys.next();
    if (next.done) stack.pop();
    else {
      const { leftKey, rightKey, match = branch.match, reordered } = next.value;
      pair = { leftKey, rightKey, match, reordered,
        left: leftKey !== undefined && Object.hasOwn(branch.left, leftKey) ? branch.left[leftKey] : undefined,
        right: rightKey !== undefined && Object.hasOwn(branch.right, rightKey) ? branch.right[rightKey] : undefined };
    }
  }
}

export async function compareValues(left, right, guard, yieldStep, progress = () => {}, { alignment = 'auto' } = {}) {
  const state = comparisonState(guard, yieldStep, progress, alignment);
  await compareInto(left, right, state);
  guard();
  return state.result;
}

async function* sourceRecords(source, guard) {
  let line = 0;
  for await (const batch of source.batches(guard)) {
    for (const row of batch) yield { ...row, line: ++line };
  }
  guard();
}

async function lineIndex(source, guard) {
  const candidates = identityCandidates();
  for await (const { id, line, state, value } of sourceRecords(source, guard)) {
    if (state !== 'valid') return null;
    recordIdentity(candidates, value, { key: id, line });
    if (!candidates.size) return null;
  }
  return candidates;
}

async function* linePairs(left, right, guard) {
  const before = sourceRecords(left, guard);
  const after = sourceRecords(right, guard);
  try {
    for (;;) {
      const [a, b] = await Promise.all([before.next(), after.next()]);
      if (a.done && b.done) return;
      yield [a.value, b.value];
    }
  } finally {
    await Promise.all([before.return(), after.return()]);
  }
}

async function* alignedLinePairs(left, right, plan, guard) {
  for (const [token, a] of plan.before) {
    guard();
    const b = plan.after.get(token);
    const [before, after] = await Promise.all([left.row(a.key), b && right.row(b.key)]);
    yield [{ ...before, id: a.key, line: a.line }, b && { ...after, id: b.key, line: b.line },
      { field: plan.field, identity: a.identity }];
  }
  for (const [token, b] of plan.after) {
    if (plan.before.has(token)) continue;
    guard();
    yield [undefined, { ...await right.row(b.key), id: b.key, line: b.line },
      { field: plan.field, identity: b.identity }];
  }
}

export async function compareLineDocuments(left, right, guard, yieldStep, progress = () => {}, { alignment = 'position' } = {}) {
  const state = comparisonState(guard, yieldStep, progress, alignment);
  let plan, fallback;
  if (alignment === 'auto') {
    if (Math.max(left.count, right.count) > keyedRecordLimit) fallback = 'size';
    else {
      progress({ phase: 'compare-keys' });
      const before = await lineIndex(left, guard);
      const after = before && await lineIndex(right, guard);
      plan = after && alignedRecords(before, after);
      if (!plan) fallback = 'keys';
    }
  }
  const order = plan && comparedOrder(plan);
  if (order) state.record('reordered', () => ({ path: [], label: '$', field: plan.field, ...order }));
  const unchecked = { before: 0, after: 0 };
  const compared = Math.max(left.count, right.count);
  let scanned = 0;
  const pairs = plan ? alignedLinePairs(left, right, plan, guard) : linePairs(left, right, guard);
  progress({ phase: 'compare-lines', read: 0, total: plan ? undefined : compared });
  for await (const [a, b, match] of pairs) {
    const unknownBefore = a && !['valid', 'blank'].includes(a.state);
    const unknownAfter = b && !['valid', 'blank'].includes(b.state);
    if (unknownBefore || unknownAfter) {
      unchecked.before += Number(Boolean(unknownBefore));
      unchecked.after += Number(Boolean(unknownAfter));
    } else {
      await compareInto(a?.state === 'blank' ? blank : a?.value, b?.state === 'blank' ? blank : b?.value, state,
        { leftRow: a?.id, rightRow: b?.id, leftLine: a?.line, rightLine: b?.line, match });
    }
    if (++scanned % 512 === 0) {
      guard();
      progress({ phase: 'compare-lines', read: scanned, total: plan ? undefined : compared });
    }
  }
  guard();
  return { ...state.result, alignment: plan?.field ?? 'position', fallback, unchecked, records: { before: left.count, after: right.count } };
}
