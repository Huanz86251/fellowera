export function* tableBands(sizes, capacity, { repeat = 0, breaks = [] } = {}) {
  if (!Number.isInteger(repeat) || repeat < 0 || repeat > sizes.length || breaks.some((cut, index) =>
    !Number.isInteger(cut) || cut < Math.max(1, repeat) || cut >= sizes.length || cut <= breaks[index - 1])) {
    throw new RangeError('Page breaks must be increasing positions inside the body of the table.');
  }
  const heading = sizes.slice(0, repeat).reduce((sum, size) => sum + size, 0);
  let next = repeat;
  let first = 0;
  let boundary = 0;
  let manual = false;
  do {
    const start = next;
    const end = breaks[boundary] ?? sizes.length;
    let extent = heading;
    while (next < end && (next === start || extent + sizes[next] <= capacity)) extent += sizes[next++];
    yield { first, end: next, repeated: first ? repeat : 0, extent, manual };
    first = next;
    manual = next === breaks[boundary];
    if (manual) boundary++;
  } while (next < sizes.length);
}

export function bandIndices({ first, end, repeated }) {
  const indices = Array.from({ length: repeated }, (_, index) => index);
  for (let index = first; index < end; index++) indices.push(index);
  return indices;
}
