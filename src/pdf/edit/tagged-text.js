import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFObjectParser, PDFString } from 'pdf-lib';
import { contentText, pageContentStreams } from '../content-stream.js';
import { decodePdfTextString } from '../pdf-object-graph.js';
import { contentOperations } from '../layer-content.js';
import { loadRewritablePdf } from '../rewritable-pdf.js';
import { resolvedTagRole, structureParentEntries, tagEntries, tagValue } from '../tagged-page-objects.js';
import { tagLayoutBoxes } from '../tagged-page-layout.js';

const name = PDFName.of;
const identification = name('StructTreeRoot');
const readingTextKeys = ['ActualText', 'Alt', 'E', 'Phoneme', 'PhoneticAlphabet'].map(name);
const specialMarks = new Set(['/Artifact', '/OC', '/ReversedChars']);
const parentDescription = ['S', 'NS', 'T', 'Lang', 'Alt', 'E', 'ActualText', 'Phoneme', 'PhoneticAlphabet', 'C', 'A', 'ID'];
export const readingTagsError = 'The PDF reading tags could not be verified. Try a different selection.';

const integer = (value) => value instanceof PDFNumber && Number.isSafeInteger(value.asNumber()) ? value.asNumber() : null;
const readingOverride = (dict) => readingTextKeys.some((key) => dict?.has(key));

function describe(value, depth = 0) {
  if (value instanceof PDFString || value instanceof PDFHexString) return decodePdfTextString(value);
  if (value instanceof PDFArray && depth < 12) return value.asArray().map((item) => describe(item, depth + 1));
  if (value instanceof PDFDict && depth < 12) return value.keys().map(String).sort().map((key) =>
    [key, describe(value.get(name(key.slice(1))), depth + 1)]);
  return value?.toString();
}

function markedProperties(page, content, operands) {
  const property = operands[1];
  let result;
  if (property?.value.startsWith('/')) {
    const names = tagValue(page.node.Resources(), 'Properties');
    result = tagValue(names, property.value.slice(1));
  } else if (property?.value === '<<' && operands.at(-1).value === '>>' && operands.at(-1).end - property.at <= 64 * 1024) {
    const bytes = Uint8Array.from(content.slice(property.at, operands.at(-1).end), (value) => value.charCodeAt(0));
    result = PDFObjectParser.forBytes(bytes, page.node.context).parseObject();
  }
  if (!(result instanceof PDFDict)) throw new Error(readingTagsError);
  return result;
}

function pageMarks(page) {
  const content = contentText(pageContentStreams(page));
  const stack = [], entries = new Map();
  for (const { value, operands } of contentOperations(content)) {
    if (value === 'EMC') {
      if (!stack.pop()) throw new Error(readingTagsError);
    } else if (value === 'BDC' || value === 'BMC') {
      const raw = operands[0]?.value;
      if (!raw?.startsWith('/') || stack.length >= 96) throw new Error(readingTagsError);
      const role = name(raw.slice(1)).toString();
      const properties = value === 'BDC' ? markedProperties(page, content, operands) : undefined;
      const readable = !readingOverride(properties) && !specialMarks.has(role);
      const id = integer(tagValue(properties, 'MCID'));
      const mark = { id, readable, role, properties };
      if (properties?.has(name('MCID'))) {
        if (id === null || id < 0 || entries.has(id) || entries.size >= 60_000) throw new Error(readingTagsError);
        mark.readable = readable && stack.every((outer) => outer.readable && outer.id === null);
        entries.set(id, mark);
      }
      // A nested replacement description may cover only part of the visible tag.
      if (!readable || id !== null) {
        for (const outer of stack) if (outer.id !== null) outer.readable = false;
      }
      stack.push(mark);
    }
  }
  if (stack.length) throw new Error(readingTagsError);
  return entries;
}

function tagOwner(page, root, owner, id) {
  const { context } = page.node;
  const entry = context.lookup(owner);
  if (!(entry instanceof PDFDict)) throw new Error(readingTagsError);
  const path = [];
  const boxes = [];
  let current = entry, ref = owner, attachedPage;
  let editable = true;
  while (current !== root) {
    if (!(current instanceof PDFDict) || path.length >= 96) throw new Error(readingTagsError);
    const role = resolvedTagRole(current, tagValue(root, 'RoleMap'));
    const parent = tagValue(current, 'P');
    const locations = tagEntries(parent, 'K').flatMap((child, index) => child === ref ? [index] : []);
    if (!(role instanceof PDFName) || locations.length !== 1) throw new Error(readingTagsError);
    attachedPage ??= tagValue(current, 'Pg');
    editable &&= !readingOverride(current);
    boxes.push(...tagLayoutBoxes(current, tagValue(root, 'ClassMap')));
    path.push([locations[0], role.toString(), ...parentDescription.map((key) => describe(current.get(name(key))))]);
    ref = current.get(name('P'));
    current = parent;
  }
  const kids = tagEntries(entry, 'K').map((child) => context.lookup(child));
  const slots = kids.flatMap((item, index) => {
    if (integer(item) === id) return [{ page: attachedPage, index }];
    if (tagValue(item, 'Type') !== name('MCR') || integer(tagValue(item, 'MCID')) !== id) return [];
    return [{ page: tagValue(item, 'Pg') ?? attachedPage, index, stream: tagValue(item, 'Stm') }];
  }).filter(({ page: destination, stream }) => destination === page.node && !stream);
  if (slots.length !== 1) throw new Error(readingTagsError);
  // Content and annotation labels require a coordinated change to both objects.
  return { owner, slot: slots[0].index, path, boxes,
    editable: editable && !kids.some((item) => tagValue(item, 'Type') === name('OBJR')) };
}

function tagPage(reader, index) {
  const { pdf, root } = reader;
  const page = pdf.getPage(index);
  const key = integer(tagValue(page.node, 'StructParents'));
  const parents = pdf.context.lookup((reader.parents ??= structureParentEntries(root)).get(key));
  if (key === null || !(parents instanceof PDFArray)) throw new Error(readingTagsError);
  const bindings = new Map(), order = [];
  for (const [id, mark] of pageMarks(page)) {
    const owner = tagOwner(page, root, parents.get(id), id);
    bindings.set(id, { ...owner, editable: mark.readable && owner.editable });
    order.push([id, mark.role, describe(mark.properties), owner.slot, owner.path, owner.boxes]);
  }
  return { bindings, shape: JSON.stringify([key, describe(pdf.catalog.get(name('MarkInfo'))),
    describe(pdf.catalog.get(name('Lang'))), describe(page.node.get(name('Tabs'))), parents.size(), order]) };
}

export function reviewReplacementTags(pdf) {
  const root = pdf.catalog.lookup(identification);
  if (!(root instanceof PDFDict)) return null;
  const before = { pdf, root };
  const pages = new Map();
  function inspect(index) {
    if (!pages.has(index)) {
      try { pages.set(index, tagPage(before, index)); }
      catch (error) { throw new Error(readingTagsError, { cause: error }); }
    }
    return pages.get(index);
  }
  return {
    forPage: (index) => inspect(index).bindings,
    async verify(bytes, indices) {
      if (!indices.length) return;
      const opened = await loadRewritablePdf(bytes);
      const tree = opened.pdf?.catalog.lookup(identification);
      if (opened.status !== 'ready' || !(tree instanceof PDFDict)) throw new Error(readingTagsError);
      const after = { pdf: opened.pdf, root: tree };
      for (const index of indices) {
        if (inspect(index).shape !== tagPage(after, index).shape) throw new Error(readingTagsError);
      }
    },
  };
}
