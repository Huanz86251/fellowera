import { previewPrefix } from '../shared/text-segments.js';
import { numberedCitationLimit, numberedCitationParts, numberedCitationPattern } from './citation-marker.js';
import { citationStreamText } from './citation-passages.js';
import { readingLayout, readingProjection } from './layout.js';
import { markedText, readMarkedPageText } from './marked-content.js';

const citationDestination = /^cite\.([^\s]{1,256})$/u;
const numberedMarker = new RegExp(numberedCitationPattern, 'gu');
const hasNumberedMarker = new RegExp(numberedCitationPattern, 'u');
const bibliographyHeading = /^(?:\d+(?:\.\d+)*\.?\s+)?(?:references|bibliography|works cited|\u53c2\u8003\u6587\u732e)[:\uff1a]?$/iu;
const bibliographyBoundary = /^(?:(?:\d+(?:\.\d+)*\.?\s+)?(?:appendix|supplement(?:ary)?|acknowledg(?:e)?ments?)\b|\u9644\u5f55|\u81f4\u8c22)/iu;

function linkCenter(area) {
  if (area?.length !== 4 || !area.every(Number.isFinite) || area[2] <= area[0] || area[3] <= area[1]) return null;
  return [(area[0] + area[2]) / 2, (area[1] + area[3]) / 2];
}

function selectedLink(areas, rectangles) {
  return areas?.some((area) => {
    const point = linkCenter(area);
    return point && rectangles.some(([x0, y0, x1, y1]) => x0 <= point[0] && point[0] <= x1 && y0 <= point[1] && point[1] <= y1);
  });
}

function readingAtDestination({ view, lines, bodySize }, destination) {
  const [, mode, nativeX, nativeY] = destination;
  if (mode?.name !== 'XYZ' || !Number.isFinite(nativeX) || !Number.isFinite(nativeY)) return null;
  const [x, top] = view.convertToViewportPoint(nativeX, nativeY);
  const y = view.height - top;
  if (y < 0 || y > view.height + .5 || x < -.5 || x > view.width) return null;
  const pageEdge = x < 1;
  const nearby = lines.filter((line) => line.y <= y + .5 && y - line.y <= 38 &&
    (pageEdge || Math.abs(line.x - x) <= Math.max(18, line.size * 2)));
  const [first, second] = nearby;
  if (!first || second && first.y - second.y < 2) return null;
  let start = lines.indexOf(first);
  // A block destination can point to the heading of a bibliography.
  // Only the first line below that heading can confirm this destination.
  if (pageEdge && bibliographyHeading.test(first.text)) {
    start++;
    if (!lines[start] || first.y - lines[start].y > first.size * 2.3) return null;
  }
  const entry = lines[start];
  const section = (line) => bibliographyHeading.test(line.text) || bibliographyBoundary.test(line.text) ||
    line.size > bodySize * 1.3 && !line.text.startsWith('[');
  const heading = lines.slice(0, start).findLast((line) =>
    (line.lane === 0 || line.lane === entry.lane) && section(line));
  const next = lines[start + 1];
  if (!heading || !bibliographyHeading.test(heading.text) || heading.y - entry.y < 2 ||
      entry.widestGap > bodySize * 3 || next && entry.y - next.y < 2) return null;
  const number = /^\[\s*(\d{1,6})\s*\]\s*\S/u.exec(entry.text)?.[1];
  if (!number) return null;

  const excerpt = [entry.text];
  for (let index = start + 1; index < Math.min(lines.length, start + 3); index++) {
    const line = lines[index];
    if (line.lane !== entry.lane || line.y >= lines[index - 1].y ||
        lines[index - 1].y - line.y > bodySize * 1.8 ||
        line.x < entry.x - .5 || section(line) || /^\[\s*\d/u.test(line.text)) break;
    excerpt.push(line.text);
  }
  const reference = excerpt.join(' ');
  return { number, reference: reference.length > 320 ? previewPrefix(reference, 319).trimEnd() + '\u2026' : reference };
}

async function readBibliographyPage(pdf, number, signal) {
  const page = await pdf.page(number);
  const content = await readMarkedPageText(page, signal);
  if (content.limited) return null;
  const text = markedText(content.items);
  if (text.limited) return null;
  // Native destinations use unturned PDF coordinates, even on rotated pages.
  const view = page.getViewport({ scale: 1, rotation: 0 });
  const layout = readingLayout(text.visible, view.width, (item) => readingProjection(view, item), { retainGeometry: true });
  if (layout.truncated || !layout.lines) return null;
  const lines = layout.lines.filter((line) => !line.vertical && !line.rtl && line.x >= -.5 &&
    line.y >= 0 && line.y < view.height && line.right <= view.width + .5)
    .sort((a, b) => b.y - a.y || a.x - b.x);
  return { view, lines, bodySize: layout.bodySize };
}

function markerKey(quote) {
  return quote.replace(/\s/gu, '');
}

function ordinaryLink(link, rectangles) {
  const { dest, areas } = link;
  if (typeof dest === 'string' ? citationDestination.test(dest) : !Array.isArray(dest)) return false;
  return areas?.some((area) => linkCenter(area) && rectangles.some(([x0, y0, x1, y1]) =>
    area[0] < x1 && x0 < area[2] && area[1] < y1 && y0 < area[3]));
}

async function numberedCitationLinks(pdf, links, nativeNames, { quote, rectangles }, signal, readNumbers) {
  const desired = new Map([...quote.matchAll(numberedMarker)].map(([marker]) =>
    [markerKey(marker), numberedCitationParts(marker)]));
  if (!desired.size) return null;
  const ordinary = links.filter((link) => ordinaryLink(link, rectangles));
  const grouped = [...desired.values()].some(({ tokens }) => tokens.length > 1);
  if (!ordinary.length && !grouped) return null;

  const layers = await pdf.optionalContent();
  if (layers?.getOrder()) return null;
  const groups = (await readNumbers(numberedCitationPattern)).map(({ quote: marker, numbers, bounds }) => {
    const parts = numberedCitationParts(marker)?.tokens;
    return { key: markerKey(marker), members: parts?.length === 1 ? [{ number: parts[0].number, bounds }] : numbers ?? [] };
  });
  signal.throwIfAborted();
  const destinations = new Map();
  const readings = new Map();
  const members = groups.flatMap((group) => group.members);
  const associated = ({ dest, areas }) => ({
    dest, members: members.filter(({ bounds }) => selectedLink([bounds], areas ?? [])),
  });
  const associations = ordinary.map(associated);
  const native = links.filter(({ dest }) => nativeNames.has(dest)).map(associated);
  const printed = new Map();
  const unconfirmed = new Set();
  let incomplete = false;
  const jobs = [];
  const selected = groups.filter(({ key, members }) => desired.has(key) &&
    members.some(({ bounds }) => selectedLink([bounds], rectangles)));
  const found = new Set(selected.map(({ key }) => key));
  for (const [key, { implied, tokens, incomplete: limited }] of desired) {
    for (const number of implied) unconfirmed.add(number);
    if (!found.has(key)) for (const { number } of tokens) unconfirmed.add(number);
    incomplete ||= limited;
  }
  for (const member of selected.flatMap((group) => group.members)) {
    const { number, bounds } = member;
    const named = native.filter(({ members }) => members.includes(member));
    const matching = new Map(associations.filter(({ members }) => members.includes(member))
      .map((association) => [JSON.stringify(association.dest), association]));
    const linkedName = named.length === 1 && named[0].members.length === 1 ? named[0].dest : null;
    if (!selectedLink([bounds], rectangles)) {
      unconfirmed.add(number);
      continue;
    }
    if (linkedName) {
      if (!printed.has(linkedName)) printed.set(linkedName, new Set());
      printed.get(linkedName).add(number);
    } else if (!matching.size) unconfirmed.add(number);
    for (const [identity, { dest, members: covered }] of matching) {
      if (jobs.length === numberedCitationLimit) {
        unconfirmed.add(number);
        break;
      }
      const unambiguous = matching.size === 1 && covered.length === 1 && !named.length;
      const linked = async () => {
        if (!destinations.has(identity)) destinations.set(identity, pdf.destination(dest));
        const location = await destinations.get(identity);
        if (!Array.isArray(location?.destination)) return null;
        const { page, destination } = location;
        const name = 'printed:' + JSON.stringify([page, destination.slice(1), number]);
        const candidate = { key: '[' + number + ']', name, ...location };
        if (!unambiguous) return candidate;
        if (!readings.has(page)) readings.set(page, readBibliographyPage(pdf, page, signal));
        const reading = await readings.get(page).catch(() => null);
        const found = reading && readingAtDestination(reading, destination);
        return found?.number === number ? { ...candidate, basis: 'printed-number', reference: found.reference } : candidate;
      };
      jobs.push({ number, result: linked() });
    }
  }

  const settled = await Promise.allSettled(jobs.map(({ result }) => result));
  signal.throwIfAborted();
  const entries = new Map();
  const candidates = new Map();
  for (const [index, result] of settled.entries()) {
    const entry = result.status === 'fulfilled' && result.value;
    if (!entry?.basis) unconfirmed.add(jobs[index].number);
    if (entry) (entry.basis ? entries : candidates).set(entry.name, entry);
  }
  return { entries: [...entries.values()], candidates: [...candidates.values()], printed, incomplete,
    unconfirmedNumbers: [...unconfirmed].slice(0, numberedCitationLimit) };
}

export async function readCitationLinks(pdf, target, signal, readNumbers) {
  const { page, quote, rectangles } = target;
  if (!quote || !rectangles.length) return null;
  let links;
  try {
    links = await pdf.links(page);
    signal.throwIfAborted();
  } catch {
    signal.throwIfAborted();
    return { status: 'read-failed', entries: [] };
  }

  const matched = new Map();
  for (const link of links) {
    const key = typeof link.dest === 'string' && citationDestination.exec(link.dest)?.[1];
    if (key && selectedLink(link.areas, rectangles)) matched.set(link.dest, key);
  }
  const linked = await Promise.allSettled([...matched].slice(0, numberedCitationLimit).map(async ([name, key]) => {
    const location = await pdf.destination(name);
    return location && { key, name, ...location };
  }));
  signal.throwIfAborted();
  const entries = linked.flatMap((item) => item.status === 'fulfilled' && item.value ? [item.value] : []);
  const nativeIncomplete = entries.length < matched.size;
  const numbered = readNumbers && await numberedCitationLinks(pdf, links, new Set(entries.map(({ name }) => name)),
    target, signal, readNumbers).catch(() => {
    signal.throwIfAborted();
    return null;
  });
  if (numbered) {
    for (const entry of entries) {
      const numbers = numbered.printed.get(entry.name);
      if (numbers?.size === 1) [entry.printedNumber] = numbers;
    }
    entries.push(...numbered.entries);
  }
  const details = {
    ...(numbered?.candidates.length && { candidates: numbered.candidates }),
    ...(numbered?.unconfirmedNumbers.length && { unconfirmedNumbers: numbered.unconfirmedNumbers }),
  };
  if (entries.length) return { status: nativeIncomplete || numbered?.incomplete || numbered?.unconfirmedNumbers.length ?
    'partial' : 'linked', entries, ...details };
  return matched.size || hasNumberedMarker.test(quote) ? { status: 'unresolved', entries, ...details } : null;
}


function referenceStart(items, x, y) {
  let best = null;
  for (const [index, item] of items.entries()) {
    if (!item.str?.trim() || !item.transform) continue;
    const [left, baseline] = item.transform.slice(4);
    const vertical = y - baseline;
    const horizontal = Math.abs(left - x);
    if (vertical < -.5 || vertical > 38 || horizontal > 36) continue;
    const score = vertical + horizontal;
    if (best === null || score < best.score) best = { index, score };
  }
  return best?.index;
}

async function referenceDestinations(pdf, signal) {
  const names = await pdf.namedDestinations();
  const bibliography = [...names].filter(([name]) => citationDestination.test(name));
  if (!bibliography.length || bibliography.length > 2048) return null;
  const pages = new Map();
  const marks = await Promise.all(bibliography.map(async ([name, native]) => {
    if (!Array.isArray(native) || native[1]?.name !== 'XYZ' || !Number.isFinite(native[2]) || !Number.isFinite(native[3])) return null;
    const ref = native[0];
    const identity = Number.isInteger(ref) ? ref : ref?.num + 'R' + ref?.gen;
    if (!pages.has(identity)) pages.set(identity, pdf.destination(native));
    const location = await pages.get(identity);
    return location && { name, page: location.page, x: native[2], y: native[3] };
  }));
  signal.throwIfAborted();
  return marks.every(Boolean) ? marks : null;
}

export function citationWitnesses(pdf) {
  let destinations;
  const readings = new Map();
  const texts = new Map();
  async function read(number, signal) {
    if (!readings.has(number)) {
      const page = await pdf.page(number);
      const content = await readMarkedPageText(page, signal);
      readings.set(number, content.limited ? null : { items: content.items, view: page.view });
    }
    return readings.get(number);
  }

  return async (key, signal) => {
    const name = 'cite.' + key;
    if (texts.has(name)) return texts.get(name);
    destinations ??= await referenceDestinations(pdf, signal);
    const origin = destinations?.find((entry) => entry.name === name);
    if (!origin) return null;
    const { total } = await pdf.info;
    const excerpts = [];
    for (let number = origin.page; number <= Math.min(total, origin.page + 3); number++) {
      const reading = await read(number, signal);
      if (!reading) return null;
      const { items, view } = reading;
      const anchors = destinations.filter((entry) => entry.page === number).map(({ name, x, y }) =>
        ({ name, index: referenceStart(items, x, y) }));
      const first = number === origin.page ? anchors.find((entry) => entry.name === name)?.index : 0;
      if (first === undefined || anchors.some(({ index }) => index === undefined)) return null;
      const following = anchors.filter((entry) => entry.name !== name && entry.index >= first);
      const end = Math.min(items.length, ...following.map(({ index }) => index));
      if (number === origin.page && end === first) return null;
      const folioLimit = view[1] + (view[3] - view[1]) * .15;
      const body = items.slice(first, end).filter((item) =>
        item.str?.trim() !== String(number) || item.transform?.[5] > folioLimit);
      excerpts.push(citationStreamText(body));
      if (following.length || number === total) {
        const text = excerpts.join(' ').normalize('NFKC').replace(/\s+/gu, ' ').trim()
          .replace(/^\[\s*\d+\s*\]\s*/u, '');
        const proof = text && text.length <= 16_000 ? text : null;
        texts.set(name, proof);
        return proof;
      }
    }
    return null;
  };
}
