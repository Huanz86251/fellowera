import { kindOf } from './json.js';

// Give equal values the same integer on both sides. Object fields are
// unordered, arrays are ordered, and numbers arrive as exact decimal tokens.
// Child IDs avoid copying a whole subtree into every ancestor's key.
export function sequenceIndex(numberToken) {
  const ids = new Map();
  const known = new WeakMap();
  function intern(token) {
    if (!ids.has(token)) ids.set(token, ids.size);
    return ids.get(token);
  }
  return async (values, state) => {
    const result = [];
    const stack = [{ value: values, parts: result, index: 0 }];
    while (stack.length) {
      const { value, keys, parts, index } = stack.at(-1);
      if (index === (keys ?? value).length) {
        stack.pop();
        if (stack.length) {
          const id = intern((keys ? 'object:' : 'array:') + parts.join(','));
          known.set(value, id);
          stack.at(-1).parts.push(id);
        }
        continue;
      }
      stack.at(-1).index++;
      if (keys) parts.push(intern('s:' + keys[index]));
      const child = value[keys ? keys[index] : index];
      const kind = kindOf(child);
      if (kind === 'array' || kind === 'object') {
        if (known.has(child)) parts.push(known.get(child));
        else stack.push({ value: child, keys: kind === 'object' ? Object.keys(child).sort() : null, parts: [], index: 0 });
      } else if (kind === 'number') parts.push(intern(numberToken(String(child))));
      else parts.push(intern(kind === 'string' ? 's:' + child : child));
      if (state.step()) await state.pause();
    }
    return result;
  };
}

// A pure insertion or removal should never be reported as a move, even
// when one value occurs thousands of times on both sides.
function subsequence(short, long) {
  const gaps = [];
  for (let i = 0, j = 0; j < long.length; j++) {
    if (short[i] === long[j]) i++;
    else if (gaps.length === long.length - short.length) return null;
    else gaps.push(j);
  }
  return gaps;
}

async function commonSequence(left, positions, state) {
  // Hunt–Szymanski: search the shortest right-hand prefix for each
  // achievable length. Bound the number of candidate pairs for repeated
  // values. On dense inputs match occurrences in order instead.
  let count = 0;
  for (const id of left) count += positions.get(id)?.indices.length ?? 0;
  const dense = count > 250_000;
  const tails = [];
  for (const [i, id] of left.entries()) {
    const group = positions.get(id);
    if (!group) continue;
    const { indices } = group;
    const start = dense ? group.next++ : 0;
    const end = dense ? Math.min(indices.length, start + 1) : indices.length;
    for (let j = end - 1; j >= start; j--) {
      const key = indices[j];
      let lo = 0, hi = tails.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (tails[mid].rightKey < key) lo = mid + 1;
        else hi = mid;
      }
      if (tails[lo]?.rightKey !== key) tails[lo] = { leftKey: i, rightKey: key, previous: tails[lo - 1] };
      if (state.step()) await state.pause();
    }
  }
  const anchors = [];
  for (let item = tails.at(-1); item; item = item.previous) anchors.push(item);
  return anchors.reverse();
}

export async function sequencePairs(left, right, state) {
  const added = left.length <= right.length;
  const gaps = added ? subsequence(left, right) : subsequence(right, left);
  if (gaps) return gaps.map(key => added ? { rightKey: key } : { leftKey: key });

  const positions = new Map();
  for (const [i, id] of right.entries()) {
    if (!positions.has(id)) positions.set(id, { indices: [], next: 0 });
    positions.get(id).indices.push(i);
  }
  const anchors = await commonSequence(left, positions, state);
  const usedLeft = new Uint8Array(left.length);
  const usedRight = new Uint8Array(right.length);
  for (const { leftKey, rightKey } of anchors) usedLeft[leftKey] = usedRight[rightKey] = 1;

  // Match remaining identical items once each. As with keyed arrays, report
  // one reorder per array and show a moved item's actual source and destination.
  for (const group of positions.values()) group.next = 0;
  let moved;
  for (const [i, id] of left.entries()) {
    if (usedLeft[i]) continue;
    const group = positions.get(id);
    if (!group) continue;
    while (group.next < group.indices.length && usedRight[group.indices[group.next]]) group.next++;
    if (group.next === group.indices.length) continue;
    const j = group.indices[group.next++];
    usedLeft[i] = usedRight[j] = 1;
    if (!moved || moved.leftKey === moved.rightKey) moved = { leftKey: i, rightKey: j };
  }
  const pairs = [];
  if (moved) {
    // An item can keep its index while its neighbours cross it.
    const example = moved.leftKey !== moved.rightKey ? moved : anchors.find(pair => pair.leftKey !== pair.rightKey);
    if (example) pairs.push({ leftKey: example.leftKey, rightKey: example.rightKey, reordered: true });
    // When the neighbours trade places around an edit, the edited item
    // would otherwise fall on opposite sides of an anchor.
    if (left.length === right.length) {
      for (let key = 0; key < left.length; key++) {
        if (usedLeft[key] || usedRight[key]) continue;
        usedLeft[key] = usedRight[key] = 1;
        pairs.push({ leftKey: key, rightKey: key });
      }
    }
  }

  // Only pair edits within the same gap. An insertion on one side of
  // an unchanged item cannot consume a deletion on its other side.
  let i = 0, j = 0;
  anchors.push({ leftKey: left.length, rightKey: right.length });
  for (const { leftKey, rightKey } of anchors) {
    while (i < leftKey || j < rightKey) {
      while (i < leftKey && usedLeft[i]) i++;
      while (j < rightKey && usedRight[j]) j++;
      if (i < leftKey || j < rightKey) pairs.push({
        leftKey: i < leftKey ? i++ : undefined, rightKey: j < rightKey ? j++ : undefined,
      });
    }
    i = leftKey + 1;
    j = rightKey + 1;
  }
  return pairs;
}
