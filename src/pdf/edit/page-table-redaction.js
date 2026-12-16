import { PDFArray, PDFName, PDFNull, PDFRawStream, PDFRef } from 'pdf-lib';
import { contentText, contentTokens, isContentOperator } from '../content-stream.js';
import { taggedPageObjects, tagEntries, tagValue, writeStructureParents } from '../tagged-page-objects.js';
import { placedTableTags, placedTableTree, removePlacedTableTags } from './page-table-tags.js';
import { tableMarker } from './table-data.js';

const name = PDFName.of;
const formTag = (form) => form instanceof PDFRawStream && form.dict.lookup(tableMarker) === name('Artwork1');
const drawsText = new Set(['Tj', 'TJ', "'", '"']);

function check(condition) {
  if (!condition) throw new Error('The erased table’s reading tags could not be verified. No redacted copy was saved.');
}

function readCellMarks(form, slots) {
  const valid = new Map(slots.flatMap(({ mcid, role }) => mcid === undefined ? [] : [[mcid, '/' + role]]));
  const used = new Set();
  const operands = [];
  let opened = null;
  for (const { value } of contentTokens(contentText([form], 512 * 1024))) {
    if (!isContentOperator(value)) { operands.push(value); continue; }
    if (value === 'BDC') {
      const [role, start, key, raw, end] = operands;
      const mcid = Number(raw);
      check(opened === null && operands.length === 5 && start === '<<' && end === '>>' && key === '/MCID' &&
        valid.get(mcid) === role && !used.has(mcid));
      opened = mcid;
      used.add(mcid);
    } else if (value === 'BMC') {
      check(opened === null && operands.length === 1 && operands[0] === '/Artifact');
      opened = 'artifact';
    } else if (value === 'EMC') {
      check(opened !== null);
      opened = null;
    } else if (drawsText.has(value)) check(Number.isSafeInteger(opened));
    operands.length = 0;
  }
  check(opened === null);
  return used;
}

export function reconnectRedactedTableTags(pdf, pages) {
  const tree = placedTableTree(pdf);
  if (!tree) return [];
  const { context } = pdf;
  const byPage = new Map(pages.map((page) => [page.ref, page]));
  const available = new Map();
  const forms = context.enumerateIndirectObjects().filter(([, value]) => formTag(value));
  const obsolete = [];
  for (const [key, value] of tree.parents) {
    const entries = context.lookup(value);
    if (!(entries instanceof PDFArray)) continue;
    const cell = entries.asArray().find((raw) => raw instanceof PDFRef);
    const ref = tagEntries(context.lookup(cell), 'K')[0];
    const mark = context.lookup(ref);
    const page = byPage.get(mark?.get?.(name('Pg')));
    const formerRef = mark?.get?.(name('Stm'));
    const former = context.lookup(formerRef);
    if (!page || !formTag(former)) continue;
    if (!available.has(page)) {
      const resources = taggedPageObjects(page);
      const byKey = new Map();
      for (const entry of forms) {
        const { dict } = entry[1];
        if (!resources.has(dict)) continue;
        const scope = tagValue(dict, 'StructParents')?.asNumber?.();
        if (!byKey.has(scope)) byKey.set(scope, []);
        byKey.get(scope).push(entry);
      }
      available.set(page, byKey);
    }
    const candidates = available.get(page).get(key) ?? [];
    check(candidates.length <= 1);
    const [next] = candidates;
    const native = placedTableTags(tree, page, formerRef, former.dict);
    check(native);
    const cells = native.rows.flatMap(({ cells }) => cells);
    const retained = next && readCellMarks(next[1], cells);
    const replaced = next?.[0] !== formerRef;
    if (!replaced && retained.size === cells.filter(({ mcid }) => mcid !== undefined).length) continue;
    if (replaced) obsolete.push(formerRef);
    if (!retained?.size) {
      removePlacedTableTags(native);
      next?.[1].dict.delete(name('StructParents'));
      continue;
    }
    for (const tag of native.entries) {
      for (const label of ['ActualText', 'E', 'Alt', 'T']) tag.delete(name(label));
    }
    const slots = entries.clone(context);
    for (const { tag, mcid } of cells) {
      if (mcid === undefined) continue;
      if (retained.has(mcid)) tag.set(name('K'), context.obj({ Type: 'MCR', Pg: page.ref, Stm: next[0], MCID: mcid }));
      else {
        slots.set(mcid, PDFNull);
        tag.delete(name('K'));
      }
    }
    tree.parents.set(key, slots);
    if (replaced) former.dict.delete(name('StructParents'));
    writeStructureParents(tree.root, tree.parents);
  }
  return obsolete;
}
