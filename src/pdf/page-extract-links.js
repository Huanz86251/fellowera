import { PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFString } from 'pdf-lib';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { webLink } from '../data/json.js';
import { effectivePageCrop } from './affine.js';
import { explicitDestinationOperands } from './bookmarks.js';
import { pdfStringBytes, pdfTreePairs, walkPdfObjects } from './pdf-object-graph.js';
import { annotationEntries, matchPageAnnotations, tagText, tagValue } from './tagged-page-objects.js';

const name = PDFName.of;
const viewLengths = new Map(Object.entries(explicitDestinationOperands).map(([view, count]) => [name(view), count + 2]));
const directActionKeys = new Set(['Type', 'S', 'D'].map(name));
const uriActionKeys = new Set(['Type', 'S', 'URI', 'IsMap'].map(name));
function stringKey(value) {
  if (!(value instanceof PDFString || value instanceof PDFHexString)) return undefined;
  let key = '';
  for (const byte of pdfStringBytes(value)) key += String.fromCharCode(byte);
  return key;
}
const isLink = ({ dict }) => tagValue(dict, 'Subtype') === name('Link');
const localAction = (dict) => tagValue(tagValue(dict, 'A'), 'S') === name('GoTo');

function relativeUri(link) {
  const action = tagValue(link, 'A');
  if (tagValue(action, 'S') !== name('URI')) return;
  const operand = tagValue(action, 'URI');
  const literal = operand instanceof PDFName ? '/' + operand.decodeText() : tagText(action, 'URI');
  if (literal?.trim() && !/^[a-z][a-z\d+.-]*:/iu.test(literal.trim())) return literal;
}

function plainUriAction(link) {
  const action = tagValue(link, 'A');
  const operand = tagValue(action, 'URI');
  const type = tagValue(action, 'Type');
  const map = tagValue(action, 'IsMap');
  if (link.has(name('AA')) || link.has(name('Dest')) || !(action instanceof PDFDict) ||
      !(operand instanceof PDFString || operand instanceof PDFHexString) ||
      action.has(name('Type')) && type !== name('Action') ||
      action.has(name('IsMap')) && !(map instanceof PDFBool) ||
      !action.keys().every((key) => uriActionKeys.has(key))) return;
  return action;
}

const uriBase = (pdf) => tagText(tagValue(pdf.catalog, 'URI'), 'Base');
function resolvedUri(literal, base) {
  if (!base) return;
  try { return new URL(literal, base).href; }
  catch { /* An invalid relative reference has no destination. */ }
}

const ordinaryUri = (value) => value && value.length <= 4096 && /^[!-~]+$/u.test(value) &&
  !value.includes('\\') && !/%(?:0[0-9a-f]|1[0-9a-f]|7f)/iu.test(value);

const portableRelativeUri = (value, base) => ordinaryUri(base) && webLink(base) && ordinaryUri(value) &&
  !value.startsWith('//') && !/^www\./iu.test(value);

export function bookmarkWebAddress(pdf, item, literal) {
  if (!literal || /^[a-z][a-z\d+.-]*:/iu.test(literal)) return literal && webLink(literal);
  // Each donor can have a different catalog base. Only resolve a plain web
  // action that can still be represented by a single URL in the new outline.
  const base = uriBase(pdf);
  const action = plainUriAction(item);
  if (!action || tagValue(action, 'IsMap') === PDFBool.True || !portableRelativeUri(literal, base)) return;
  return webLink(resolvedUri(literal, base));
}

// URI actions contain byte strings. A URL can include unpaired parentheses
// that would terminate or extend a PDF literal string.
export const webUriString = url => PDFHexString.of(bytesToHex(utf8ToBytes(url)));

function assertCopiedLinkOwners(pages, edits, conflict) {
  if (!edits.size) return;
  const seen = new Set();
  for (const [index, page] of pages.entries()) {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const target = page.node.context.lookup(ref);
      const edit = edits.get(target);
      if (!edit) continue;
      if (edit.to !== index || seen.has(target)) throw conflict();
      seen.add(target);
    }
  }
  if (seen.size !== edits.size) throw conflict();
}

export function repairCopiedWebLinks(source, output, mapping) {
  const sourceBase = uriBase(source), targetBase = uriBase(output);
  if (sourceBase === targetBase) return;
  const originals = source.getPages(), pages = output.getPages(), edits = new Map();
  const conflict = () => new DOMException('A web link could not be kept with its original address.', 'CopiedWebLinksError');
  for (const { from, to } of mapping) {
    const original = originals[from - 1], copied = pages[to];
    const links = annotationEntries(original).filter(isLink).flatMap(({ dict }) => {
      const literal = relativeUri(dict);
      if (!literal) return [];
      const url = resolvedUri(literal, sourceBase);
      return url === resolvedUri(literal, targetBase) ? [] : [{ dict, literal, url }];
    });
    if (!links.length) continue;
    const matches = matchPageAnnotations(original, copied);
    for (const { dict, literal, url } of links) {
      const target = matches.get(dict)?.object;
      const sourceAction = plainUriAction(dict), targetAction = target && plainUriAction(target);
      if (!url || !webLink(url) || !portableRelativeUri(literal, sourceBase) || !sourceAction || !targetAction ||
          relativeUri(target) !== literal || edits.has(target) ||
          tagValue(sourceAction, 'IsMap') !== tagValue(targetAction, 'IsMap')) throw conflict();
      edits.set(target, { to, action: targetAction, url });
    }
  }
  assertCopiedLinkOwners(pages, edits, conflict);
  for (const [target, { action, url }] of edits) {
    // A native copy can share the URI action with a different annotation.
    const copy = action.clone(output.context);
    copy.set(name('URI'), webUriString(url));
    target.set(name('A'), copy);
  }
}

function namedDestinations(pdf) {
  let names;
  return (reference) => {
    if (reference instanceof PDFName) {
      const legacy = tagValue(pdf.catalog, 'Dests');
      return legacy instanceof PDFDict ? legacy.lookup(reference) : undefined;
    }
    const key = stringKey(reference);
    if (key === undefined) return reference;
    if (!names) {
      names = new Map();
      const root = tagValue(tagValue(pdf.catalog, 'Names'), 'Dests');
      let pairs;
      try { pairs = pdfTreePairs(root, 'Names', 120_000); }
      catch { pairs = []; }
      for (const [raw, value] of pairs) {
        const label = stringKey(raw);
        if (label !== undefined) names.set(label, names.has(label) ? null : pdf.context.lookup(value));
      }
    }
    return names.get(key);
  };
}

function projectDestination(raw, findName, sourcePages, copies) {
  const value = findName(raw);
  const source = value instanceof PDFArray ? value : tagValue(value, 'D');
  if (!(source instanceof PDFArray)) return undefined;
  const first = source.get(0);
  const original = first instanceof PDFNumber ? sourcePages[first.asNumber()]?.ref : first;
  const target = copies.get(original);
  const view = source.lookup(1);
  if (!target || source.size() !== viewLengths.get(view)) return undefined;
  const coordinates = source.asArray().slice(2).map((item) => source.context.lookup(item));
  const allowNull = view !== name('FitR');
  if (!coordinates.every((value) => allowNull && value === PDFNull || value instanceof PDFNumber && Number.isFinite(value.asNumber()))) return undefined;
  return { pageNumber: target.number, view: [target.ref, view, ...coordinates] };
}

export function simpleLocalDestination(node) {
  if (node.has(name('AA'))) return;
  if (!node.has(name('A'))) return node.lookup(name('Dest'));
  const action = node.lookup(name('A'));
  if (!node.has(name('Dest')) && action instanceof PDFDict && action.lookup(name('S')) === name('GoTo') &&
      (!action.has(name('Type')) || action.lookup(name('Type')) === name('Action')) &&
      action.keys().every((key) => directActionKeys.has(key))) return action.lookup(name('D'));
}

export function copiedPageDestinations(source, output, mapping) {
  const sourcePages = source.getPages(), outputPages = output.getPages();
  if (new Set(mapping.map(({ from }) => from)).size !== mapping.length ||
      mapping.some(({ from, to }) => !Number.isInteger(from) || !sourcePages[from - 1] || !Number.isInteger(to) || !outputPages[to])) {
    throw new Error('The source page references could not be verified.');
  }
  const copies = new Map(mapping.map(({ from, to }) => [sourcePages[from - 1].ref, { number: from, ref: outputPages[to].ref }]));
  const findName = namedDestinations(source);
  return (raw) => projectDestination(raw, findName, sourcePages, copies);
}

export function extractedPageDestinations(source, output, indices) {
  return copiedPageDestinations(source, output, indices.map((from, to) => ({ from, to })));
}

export function retargetPageDestinations(pdf, targets, pick) {
  const findName = namedDestinations(pdf);
  const moved = new Map(), named = [];
  function project(item) {
    if (!(item instanceof PDFArray) || item.size() < 2) return;
    const copies = targets.get(item.get(0));
    const view = item.lookup(1);
    if (!copies || item.size() !== viewLengths.get(view)) return;
    const values = item.asArray().slice(2).map((value) => item.context.lookup(value));
    if (!values.every((value) => view !== name('FitR') && value === PDFNull || value instanceof PDFNumber && Number.isFinite(value.asNumber()))) return;
    const { ref, coordinates } = pick(copies, view.decodeText(), values.map((value) => value === PDFNull ? null : value.asNumber()));
    return [ref, view, ...coordinates.map((value) => value === null ? PDFNull : PDFNumber.of(value))];
  }
  walkPdfObjects(pdf.context, (item) => {
    const direct = project(item);
    if (direct) moved.set(item, direct);
    if (!(item instanceof PDFDict)) return;
    const key = item.lookup(name('S')) === name('GoTo') ? name('D') : name('Dest');
    const raw = item.lookup(key);
    if (!(raw instanceof PDFName || raw instanceof PDFString || raw instanceof PDFHexString)) return;
    const resolved = findName(raw);
    const destination = project(resolved instanceof PDFArray ? resolved : tagValue(resolved, 'D'));
    if (destination) named.push({ item, key, destination });
  }, [pdf.catalog]);
  for (const [item, values] of moved) values.forEach((value, index) => item.set(index, value));
  // A legacy name and a name-tree string can have the same spelling with different targets.
  for (const { item, key, destination } of named) item.set(key, pdf.context.obj(destination));
}

export function localOpeningOperand(pdf) {
  const action = tagValue(pdf.catalog, 'OpenAction');
  return action instanceof PDFDict ? (tagValue(action, 'S') === name('GoTo') ? tagValue(action, 'D') : undefined) : action;
}

export function readNativePageDestination(pdf, operand) {
  const pages = pdf.getPages();
  const pageRefs = new Map(pages.map(({ ref }, index) => [ref, { ref, number: index + 1 }]));
  const result = projectDestination(operand, namedDestinations(pdf), pages, pageRefs);
  if (!result) return null;
  const [, view, ...values] = result.view;
  return { page: result.pageNumber, type: view.decodeText(), values: values.map((value) => value === PDFNull ? null : value.asNumber()) };
}

export function remapExtractedLinks(source, output, indices, resolve) {
  return remapCopiedLinks(source, output, indices.map((from, to) => ({ from, to })), resolve);
}

export function remapCopiedLinks(source, output, mapping, resolve) {
  const sourcePages = source.getPages(), outputPages = output.getPages();
  let changed = false, skippedLinks = 0;
  for (const { from, to } of mapping) {
    const original = sourcePages[from - 1], copied = outputPages[to];
    const local = annotationEntries(original).filter(isLink).filter(({ dict }) => dict.has(name('Dest')) || localAction(dict));
    for (const { dict } of annotationEntries(copied).filter(isLink)) {
      if (dict.delete(name('Dest'))) changed = true;
      if (localAction(dict) && dict.delete(name('A'))) changed = true;
    }
    if (!local.length) continue;
    const matches = matchPageAnnotations(original, copied);
    for (const { dict } of local) {
      const target = matches.get(dict)?.object;
      const direct = tagValue(dict, 'Dest');
      const raw = direct ?? tagValue(tagValue(dict, 'A'), 'D');
      const destination = target && !target.has(name('A')) && resolve(raw);
      if (!destination) { skippedLinks++; continue; }
      target.set(name('Dest'), output.context.obj(destination.view));
      changed = true;
    }
  }
  return { changed, skippedLinks };
}

export function repairSameDocumentPageLinks(source, output, mapping) {
  const originals = source.getPages(), pages = output.getPages();
  const copyIndices = new Set(mapping.map(({ to }) => to));
  const remaining = pages.filter((_, index) => !copyIndices.has(index));
  if (remaining.length !== originals.length || originals.some(({ ref }, index) => ref !== remaining[index].ref)) {
    throw new Error('The original page references could not be verified.');
  }
  const targets = new Map(originals.map(({ ref }, index) => [ref, { ref: remaining[index].ref, number: index + 1 }]));
  const originalLinks = new Set(remaining.flatMap((page) => annotationEntries(page).filter(isLink).map(({ dict }) => dict)));
  for (const { from, to } of mapping) targets.set(originals[from - 1].ref, { ref: pages[to].ref, number: from });
  const findName = namedDestinations(source);
  for (const { from, to } of mapping) {
    for (const [original, { object }] of matchPageAnnotations(originals[from - 1], pages[to])) {
      if (!isLink({ dict: original })) continue;
      const action = tagValue(original, 'A');
      const viaAction = localAction(original) && action instanceof PDFDict && !original.has(name('Dest')) &&
        action.keys().every((key) => key === name('Type') || key === name('S') || key === name('D'));
      const raw = viaAction ? tagValue(action, 'D') : !original.has(name('A')) && tagValue(original, 'Dest');
      if (!raw || object.has(name('A')) && !localAction(object)) continue;
      const destination = projectDestination(raw, findName, originals, targets);
      if (!destination) continue;
      if (originalLinks.has(object)) throw new Error('A copied link shares an object with an original page.');
      const value = namedOperand(raw) ? raw.clone(output.context) : output.context.obj(destination.view);
      if (viaAction) {
        object.delete(name('Dest'));
        object.set(name('A'), output.context.obj({ S: 'GoTo', D: value }));
      } else {
        if (localAction(object)) object.delete(name('A'));
        object.set(name('Dest'), value);
      }
    }
  }
}

const namedOperand = (value) => value instanceof PDFName || value instanceof PDFString || value instanceof PDFHexString;
const insertLinkConflict = () => new DOMException('The inserted PDF links could not be matched to their source pages.', 'InsertLinksError');

function insertedLocalOperand(link) {
  const operand = simpleLocalDestination(link);
  return operand instanceof PDFArray || namedOperand(operand) ? operand : undefined;
}

export function hasInsertedPageLinks(pdf, numbers) {
  const pages = pdf.getPages();
  return numbers.some((number) => annotationEntries(pages[number - 1]).some((entry) =>
    isLink(entry) && (insertedLocalOperand(entry.dict) || relativeUri(entry.dict))));
}

export function repairInsertedPageLinks(source, output, mapping) {
  const originals = source.getPages(), pages = output.getPages();
  const resolve = copiedPageDestinations(source, output, mapping);
  const edits = new Map();
  for (const { from, to } of mapping) {
    const original = originals[from - 1], copied = pages[to];
    const matches = matchPageAnnotations(original, copied);
    for (const entry of annotationEntries(original).filter(isLink)) {
      const { dict } = entry;
      const operand = insertedLocalOperand(dict);
      if (!operand) continue;
      const target = matches.get(dict)?.object;
      if (!target || edits.has(target) || target.has(name('AA')) ||
          (target.has(name('A')) || target.has(name('Dest'))) && !insertedLocalOperand(target)) throw insertLinkConflict();
      const action = tagValue(dict, 'A');
      edits.set(target, { to, action, destination: resolve(operand) });
    }
  }
  assertCopiedLinkOwners(pages, edits, insertLinkConflict);
  // Native import can leave a donor name pointing into the receiver's table. Bind the donor's actual page instead.
  for (const [target, { action, destination }] of edits) {
    target.delete(name('Dest'));
    target.delete(name('A'));
    if (!destination) continue;
    if (action) target.set(name('A'), output.context.obj({ S: 'GoTo', D: destination.view,
      ...(action.has(name('Type')) && { Type: 'Action' }) }));
    else target.set(name('Dest'), output.context.obj(destination.view));
  }
}

const identity = ({ rect, nm, contents }) => JSON.stringify([rect, nm ?? null, contents ?? null]);
const extractLinks = (page) => annotationEntries(page).filter(isLink).map(({ dict }) => {
  const rect = tagValue(dict, 'Rect');
  const coordinates = rect instanceof PDFArray ? rect.asArray().map((item) => rect.context.lookup(item)) : [];
  const key = coordinates.length === 4 && coordinates.every((value) => value instanceof PDFNumber) ?
    identity({ rect: coordinates.map((value) => value.asNumber()), nm: tagText(dict, 'NM'), contents: tagText(dict, 'Contents') }) : null;
  return { dict, key };
});

function uniqueLinks(rows, keyOf) {
  const matches = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (key !== null) matches.set(key, matches.has(key) ? null : row);
  }
  return matches;
}

function copiedNamedLink(dict) {
  const action = tagValue(dict, 'A');
  const spelling = localAction(dict) ? 'action' : !dict.has(name('A')) ? 'direct' : null;
  const operand = spelling === 'action' ? tagValue(action, 'D') : spelling === 'direct' ? tagValue(dict, 'Dest') : null;
  if (!namedOperand(operand)) return null;
  const flags = tagValue(dict, 'F');
  const bits = flags instanceof PDFNumber ? flags.asNumber() : flags ? NaN : 0;
  const writable = !dict.has(name('AA')) && !dict.has(name('QuadPoints')) &&
    Number.isSafeInteger(bits) && bits >= 0 && !(bits & (64 | 128 | 512));
  const simple = spelling === 'direct' || action instanceof PDFDict && !dict.has(name('Dest')) &&
    action.keys().every((key) => [name('Type'), name('S'), name('D')].includes(key));
  return { operand, spelling, writable: writable && simple };
}

function sameExtractedGeometry(pdf, navigation) {
  return pdf.getPageCount() === navigation.length && pdf.getPages().every((page, index) => {
    const { box, rotation } = navigation[index];
    // The native snapshot uses the visible crop even when the copy retains reversed corners.
    const { x, y, width, height } = effectivePageCrop(page);
    return box && width > 0 && height > 0 && box.left === x && box.bottom === y &&
      box.right === x + width && box.top === y + height && page.getRotation().angle === rotation;
  });
}

export function remapProtectedExtractLinks(pdf, navigation) {
  if (!sameExtractedGeometry(pdf, navigation)) throw new Error('The extracted page geometry could not be verified.');
  const edits = [];
  let skippedLinks = 0, unverifiedLinks = false;
  for (const [index, page] of pdf.getPages().entries()) {
    const original = uniqueLinks(navigation[index].links, identity);
    const links = extractLinks(page);
    const copied = uniqueLinks(links, ({ key }) => key);
    for (const entry of links) {
      const { dict, key } = entry;
      const source = copied.get(key) === entry ? original.get(key) : null;
      const named = copiedNamedLink(dict);
      if (!named) {
        if (source?.spelling === 'direct' && source.omitted && !dict.has(name('A')) &&
            !dict.has(name('AA')) && !dict.has(name('Dest'))) skippedLinks++;
        continue;
      }
      if (readNativePageDestination(pdf, named.operand)) continue;
      if (!named.writable || named.spelling !== source?.spelling || !source.omitted && !source.destination) {
        unverifiedLinks = true;
        continue;
      }
      const destination = source.destination ?? null;
      dict.delete(name(named.spelling === 'action' ? 'A' : 'Dest'));
      if (destination) {
        const { page, type, values } = destination;
        dict.set(name('Dest'), pdf.context.obj([pdf.getPage(page - 1).ref, name(type), ...values]));
      } else skippedLinks++;
      edits.push({ index, key, destination });
    }
  }
  return { skippedLinks, unverifiedLinks, edits };
}

export function verifyProtectedExtractLinks(pdf, navigation, edits) {
  if (!sameExtractedGeometry(pdf, navigation)) return false;
  const copied = pdf.getPages().map((page) => uniqueLinks(extractLinks(page), ({ key }) => key));
  return edits.every(({ index, key, destination }) => {
    const dict = copied[index].get(key)?.dict;
    if (!dict || dict.has(name('A'))) return false;
    const actual = readNativePageDestination(pdf, tagValue(dict, 'Dest'));
    return destination ? JSON.stringify(actual) === JSON.stringify(destination) : !dict.has(name('Dest'));
  });
}
