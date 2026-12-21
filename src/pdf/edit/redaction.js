import { createWorkerClient } from '../../data/client.js';
import { overprintedClusters, usesScriptSpacing } from '../script-spacing.js';
import { redactionMatcher } from './redaction-match.js';
import { retainedGlyphsEqual, usesRtlText } from './visual-text.js';
import { cancellable, erasePageAreas, pageKey, textWithoutRanges, withoutTextSpacing } from './session.js';

export function redactionTerms(input, { regex, matchCase, wholeWord, ignoreWhitespace, ignoreAccents = true }) {
  const terms = new Set(input.split(/\r?\n/u).map((term) => term.trim()).filter(Boolean));
  return [...terms].map((text) => ({
    text, regex, matchCase, wholeWord,
    ...(!regex && {
      ignoreWhitespace: ignoreWhitespace || /\p{Script=Han}/u.test(text),
      matchDiacritics: !ignoreAccents,
    }),
  }));
}

// Use snippet boundaries only to flag possible partial IDs. Never infer PDF
// character offsets or redaction geometry from the displayed context.
export function partialIdentifier({ before = '', match = '', after = '' } = {}) {
  if (!/^[A-Za-z0-9_-]+$/u.test(match)) return false;
  const prefix = /[A-Za-z0-9_-]+$/u.exec(before)?.[0] ?? '';
  const suffix = /^[A-Za-z0-9_-]+/u.exec(after)?.[0] ?? '';
  return (/[A-Za-z0-9_]/u.test(prefix + suffix) && /[0-9]/u.test(prefix + match + suffix));
}

export function identifierQuery(query) {
  // Expand only simple literal codes. Names, CJK phrases, custom expressions
  // and OCR queries keep their own matching rules. Bound the surrounding run.
  if (query.regex || query.ignoreWhitespace || !/^[A-Za-z0-9_-]{1,96}$/u.test(query.text) || !/\d/u.test(query.text)) return query;
  const edge = '[A-Za-z0-9_-]{0,96}';
  return { text: '\\b' + edge + query.text + edge + '\\b', regex: true, matchCase: query.matchCase, wholeWord: query.wholeWord };
}

export function redactionMatches(matches, pages) {
  const indices = new Map(pages.map((page) => [pageKey(page.ref), page.index]));
  const unique = new Map();
  for (const match of matches) {
    const page = indices.get(pageKey(match.page));
    if (page == null || !match.segments.length) continue;
    const id = 'text:' + page + ':' + match.start + ':' + match.count;
    unique.set(id, { id, page, match, margin: 0, partial: partialIdentifier(match.snippet) });
  }
  return [...unique.values()].sort((a, b) => a.page - b.page || a.match.start - b.match.start);
}

export function redactionZones(mark, page) {
  if (mark.box) return [{ box: mark.box }];
  if (!mark.margin) return mark.match.segments.map(({ rect, quad }) => ({ box: rect, quad }));
  const { width, height } = page.size;
  return mark.match.segments.map(({ rect }) => {
    const x = Math.max(0, rect.x - mark.margin);
    const y = Math.max(0, rect.y - mark.margin);
    const right = Math.min(width, rect.x + rect.width + mark.margin);
    const bottom = Math.min(height, rect.y + rect.height + mark.margin);
    return { box: { x, y, width: right - x, height: bottom - y } };
  });
}

// PDFium can merge two /ActualText spans of an untouched Khmer cluster,
// or expose a previously grouped Arabic dot as a second copy of its letter.
// Only accept that explanation with identical original ink outside the edit.
async function unchangedInk(editor, copy, index, original, rects, masks, signal) {
  if (!rects.length || rects.length > 16) return false;
  const current = editor.document;
  const page = (await cancellable(current.pages.list(), signal)).pages[index];
  const before = current.page(page.ref);
  if ((await cancellable(before.text.get(), signal)).text !== original.text) return false;
  for (const rect of rects) {
    if (masks.some((mask) => rect.x < mask.x + mask.width && rect.x + rect.width > mask.x &&
        rect.y < mask.y + mask.height && rect.y + rect.height > mask.y)) return false;
    const options = { target: { kind: 'rect', rect }, viewport: { kind: 'scale', scale: 6 },
      maxOutputPixels: 256_000, includeAnnotations: false };
    const a = await cancellable(before.render.raw(options), signal);
    const b = await cancellable(copy.render.raw(options), signal);
    if (a.width !== b.width || a.height !== b.height || a.data.byteLength !== b.data.byteLength) return false;
    const pixels = new Uint8Array(a.data), after = new Uint8Array(b.data);
    if (!pixels.some((v, i) => v !== pixels[i % 4]) || !pixels.every((v, i) => v === after[i])) return false;
  }
  return true;
}

function coalescedClusters(original, layout, ranges, retained) {
  const untouched = overprintedClusters(original, layout).filter(({ first, second }) => {
    if (first.start >= second.start) return false;
    const middle = ranges.some(({ start }) => start > first.start && start < second.start);
    return middle && !ranges.some(({ start, count }) => [first, second].some((part) =>
      start < part.start + part.count && start + count > part.start));
  });
  const expected = textWithoutRanges(original, [...ranges, ...untouched.map(({ second }) => second)]);
  if (withoutTextSpacing(expected) !== retained) return [];
  return untouched.flatMap(({ first, second }) => [first, second].flatMap((part) => layout.segments(part).map(({ rect }) => rect)));
}

export function outsideSearch(file, terms, signal) {
  const worker = createWorkerClient(new Worker(new URL('./redaction.worker.js', import.meta.url), { type: 'module' }));
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  return worker.call('inspect', { file, terms }).finally(() => {
    signal.removeEventListener('abort', stop);
    worker.close();
  });
}

export async function prepareRedaction({ file, editor, marks, settings, signal, report, prepareCopy }) {
  signal.throwIfAborted();
  const worker = createWorkerClient(new Worker(new URL('./redaction.worker.js', import.meta.url), { type: 'module' }));
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const { status, hasXfa } = await worker.call('inspect', { file });
    if (status !== 'ready') return { status };
    const terms = [...new Set([...(settings.extraTerms ?? []),
      ...marks.map(({ match }) => match?.snippet?.match ?? match?.term)].filter(Boolean))];
    const grouped = new Map();
    for (const mark of marks) {
      if (!grouped.has(mark.page)) grouped.set(mark.page, []);
      grouped.get(mark.page).push(mark);
    }
    const changedPages = [...grouped.keys()].sort((a, b) => a - b);
    const verifySaved = new Map();
    const outcome = await editor.withWorkingCopy(async (copy) => {
      await prepareCopy?.(copy);
      const { pages } = await cancellable(copy.pages.list(), signal);
      const changedRegions = {};
      for (const [index, pageNumber] of changedPages.entries()) {
        const page = pages[pageNumber];
        const marked = grouped.get(pageNumber);
        const matches = marked.filter(({ match }) => match);
        const areas = marked.filter(({ box }) => box);
        changedRegions[pageNumber] = marked.flatMap((mark) => redactionZones(mark, page).map(({ box }) => box));
        const options = { color: settings.color, signal };
        if (matches.length) {
          const access = copy.page(page.ref).text;
          const original = await cancellable(access.get(), signal);
          const ranges = matches.flatMap(({ match }) => match.ranges ?? [match]);
          const checkClusters = matches.some(({ match }) => match.term && usesScriptSpacing(match.term));
          const checkBidi = usesRtlText(original.text);
          const layout = (checkClusters || checkBidi) && await cancellable(access.layout(), signal);
          if (checkClusters) {
            // Count separately emitted overprints only when the selected
            // text includes the complete corresponding original cluster.
            for (const { first, second } of overprintedClusters(original, layout)) {
              if (ranges.some(({ start, count }) => start <= first.start && start + count >= first.start + first.count)) {
                ranges.push(second);
              }
            }
          }
          const expected = textWithoutRanges(original, ranges);
          await erasePageAreas(copy, page, matches.flatMap((mark) => redactionZones(mark, page)), options);
          const result = await cancellable(access.get(), signal);
          const retained = withoutTextSpacing(result.text);
          if (retained !== withoutTextSpacing(expected)) {
            const pendingInk = [];
            const reordered = checkBidi && retainedGlyphsEqual(original, layout, ranges, result,
              await cancellable(access.layout(), signal), pendingInk);
            if (!reordered || pendingInk.length) {
              const rects = reordered ? pendingInk : checkClusters && coalescedClusters(original, layout, ranges, retained);
              if (!rects || !await unchangedInk(editor, copy.page(page.ref), pageNumber, original, rects,
                changedRegions[pageNumber], signal)) return { status: 'text', page: pageNumber + 1 };
            }
          }
          verifySaved.set(pageNumber, retained);
        }
        if (areas.length) {
          await erasePageAreas(copy, page, areas, options);
          if (verifySaved.has(pageNumber)) {
            const final = await cancellable(copy.page(page.ref).text.get(), signal);
            verifySaved.set(pageNumber, withoutTextSpacing(final.text));
          }
        }
        report(index + 1, changedPages.length);
      }
      return { bytes: await cancellable(copy.download({ mode: 'rewrite' }), signal), changedRegions };
    }, signal);
    if (!outcome.bytes) return outcome;
    signal.throwIfAborted();
    const result = await worker.call('finish', { bytes: outcome.bytes, options: { ...settings, terms, changedPages, changedRegions: outcome.changedRegions } },
      undefined, [outcome.bytes.buffer]);
    signal.throwIfAborted();
    if (!result.bytes) return result;
    const fileCopy = new Blob([result.bytes], { type: 'application/pdf' });
    // Reopen the serialized copy before making a text redaction available.
    // A rewrite can change how a reader interprets the remaining /ActualText.
    const retainedPages = [];
    if (terms.length || verifySaved.size) {
      const matches = redactionMatcher(terms);
      const mismatch = await editor.withDocument(result.bytes, async (copy, { pages }) => {
        for (const [index] of pages.entries()) {
          const expected = verifySaved.get(index);
          const saved = await cancellable(copy.page(pages[index].ref).text.get(), signal);
          if (expected !== undefined && withoutTextSpacing(saved.text) !== expected) return index + 1;
          if (matches(saved.text)) retainedPages.push(index + 1);
        }
      }, signal);
      if (mismatch) return { status: 'text', page: mismatch };
    }
    // A raw string that the reader cannot see may be clipped or hidden.
    // Permit a deliberate partial redaction only if page text confirms it.
    const hiddenPage = result.rawPages.find((page) => !retainedPages.includes(page));
    if (hiddenPage) return { status: 'text', page: hiddenPage };
    const preview = [...new Set([...changedPages, ...result.additionalPages])].sort((a, b) => a - b);
    return {
      status: result.status, remaining: result.remaining, checked: terms.length > 0, retainedPages,
      changedPages: preview.length ? preview : [0],
      removedXfa: hasXfa || result.removedXfa,
      privacy: result.privacy, file: fileCopy,
    };
  } finally {
    signal.removeEventListener('abort', stop);
    worker.close();
  }
}
