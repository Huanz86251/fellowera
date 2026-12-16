// Compare adjacent text segments in the first segment's reading frame.
// A real line wrap may return an entire column width to the left.
export function crossesFindColumn(segments) {
  for (let i = 1; i < segments.length; i++) {
    const a = segments[i - 1].quad, b = segments[i].quad;
    const origin = a.upperLeft;
    const dx = a.upperRight.x - origin.x, dy = a.upperRight.y - origin.y;
    const width = Math.hypot(dx, dy);
    if (!width) continue;
    const along = (p) => ((p.x - origin.x) * dx + (p.y - origin.y) * dy) / width;
    const normal = (p) => ((p.y - origin.y) * dx - (p.x - origin.x) * dy) / width;
    const top = normal(b.upperLeft), bottom = normal(b.lowerLeft);
    const height = Math.max(Math.abs(normal(a.lowerLeft)), Math.abs(bottom - top));
    if (!height || Math.abs(top - normal(b.upperRight)) > .25 * height ||
        Math.abs(top + bottom - normal(a.lowerLeft)) > height) continue;
    const left = along(b.upperLeft), right = along(b.upperRight);
    if (Math.max(Math.min(left, right) - width, -Math.max(left, right)) > 3 * height) return true;
  }
  return false;
}

// Both the page and batch indices use ascending, zero-based match offsets.
function containingRange(starts, index) {
  let left = 0, right = starts.length;
  while (left + 1 < right) {
    const middle = Math.floor((left + right) / 2);
    if (starts[middle].start <= index) left = middle;
    else right = middle;
  }
  return left;
}

// Keep only two batches of geometry. Older matches can be read again using
// their original query cursor while the document revision is unchanged.
export function createFindNavigation(read, samePage) {
  const ranges = [];
  const recent = new Map();
  const pageStarts = [];
  let cursor, lastPage, scanned = 0, count = 0;

  function remember(range, matches) {
    recent.set(range, matches);
    if (recent.size > 2) recent.delete(recent.keys().next().value);
  }

  async function extend(signal) {
    const { matches, nextCursor, pagesSearched } = await read(cursor, signal);
    signal.throwIfAborted();
    if (nextCursor !== null && pagesSearched <= scanned) throw new Error('PDF search did not advance.');
    if (matches.length) {
      const range = { cursor, start: count, end: count + matches.length };
      ranges.push(range);
      remember(range, matches);
      for (const match of matches) {
        if (!lastPage || !samePage(lastPage, match.page)) pageStarts.push({ start: count });
        lastPage = match.page;
        count++;
      }
    }
    cursor = nextCursor;
    scanned = pagesSearched;
  }

  async function find({ current, direction, byPage, resume }, signal) {
    signal.throwIfAborted();
    let next = current == null ? resume ?? (direction > 0 ? 0 : -1) : current + direction;
    // Give short documents a complete count. In longer files stop after a
    // useful first window, then continue only when the user needs more.
    if (current == null && next >= 0) {
      while (cursor !== null && count < 500 && scanned < 96) await extend(signal);
    }
    if (byPage && current != null) {
      const page = containingRange(pageStarts, current);
      if (direction < 0) next = pageStarts[page].start - 1;
      else {
        while (cursor !== null && page + 1 === pageStarts.length) await extend(signal);
        next = pageStarts[page + 1]?.start ?? count;
      }
    }
    // Going back from the first match needs the actual end of the PDF.
    // An empty batch can have a continuation, even between adjacent hits.
    while (cursor !== null && (next < 0 || next >= count)) await extend(signal);
    if (!count) return { count: 0 };
    const index = (next + count) % count;
    const range = ranges[containingRange(ranges, index)];
    let matches = recent.get(range);
    if (!matches) {
      ({ matches } = await read(range.cursor, signal));
      signal.throwIfAborted();
      if (matches.length !== range.end - range.start) throw new Error('PDF search results changed.');
      remember(range, matches);
    }
    return { index, count, partial: cursor !== null, morePages: pageStarts.length > 1 || cursor !== null,
      match: matches[index - range.start] };
  }

  return find;
}
