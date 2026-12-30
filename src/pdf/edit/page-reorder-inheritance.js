import { PDFArray, PDFName, PDFRef } from 'pdf-lib';
import { qpdfObjectEdits, qpdfObjectKey } from '../qpdf-json.js';
import { loadRewritablePdf, saveRewritablePdf } from '../rewritable-pdf.js';
import { appendPdfRevision } from './incremental-revision.js';

const name = PDFName.of;
const parentKey = name('Parent');
const mediaKey = name('MediaBox');
const cropKey = name('CropBox');
const resourcesKey = name('Resources');
const rotationKey = name('Rotate');
const unreadable = 'The PDF page tree could not be prepared.';

export async function hasMultiplePageParents(bytes) {
  const { pdf } = await loadRewritablePdf(bytes);
  if (!pdf) return false;
  const pages = pdf.getPages();
  const first = pages[0]?.node.get(parentKey);
  return pages.some(({ node }) => node.get(parentKey) !== first);
}

export async function preparePageReorder(bytes, moving) {
  let source;
  let pages;
  try {
    source = await loadRewritablePdf(bytes);
    pages = source.pdf?.getPages();
  } catch { throw new DOMException(unreadable, 'DataError'); }
  if (source.status !== 'ready') throw new DOMException(unreadable, 'NotAllowedError');
  const { pdf } = source;
  const root = pdf.catalog.get(name('Pages'));
  if (root instanceof PDFRef && pdf.catalog.Pages().Kids().size() === pages.length &&
      pages.every(({ node }) => node.get(parentKey) === root)) return null;

  const updates = materializePageDefaults(pdf.context, pages, moving);
  if (!updates.length) return null;
  try { return appendPdfRevision(bytes, pdf.context, updates); }
  catch { throw new DOMException(unreadable, 'DataError'); }
}

// Even a flat donor changes parents on insertion. Pin its effective values on the temporary
// page leaves before PDFium can pick up a different crop, orientation or resource dictionary.
export async function preparePageInsertion(bytes) {
  const source = await loadRewritablePdf(bytes);
  if (source.status !== 'ready') return bytes;
  const { pdf } = source;
  const updates = materializePageDefaults(pdf.context, pdf.getPages());
  if (!updates.length) return bytes;
  try { return appendPdfRevision(bytes, pdf.context, updates); }
  catch {
    // Some readable trailers cannot be appended to. Only the temporary donor is rebuilt.
    return saveRewritablePdf(pdf);
  }
}

function materializePageDefaults(context, pages, moving) {
  const updates = [];
  const selection = moving && new Set(moving);
  for (const { ref, node } of pages) {
    if (selection && !selection.delete(ref.objectNumber)) continue;
    const media = node.getInheritableAttribute(mediaKey);
    if (!(context.lookup(media) instanceof PDFArray)) throw new DOMException(unreadable, 'DataError');
    // PDFium can reparent these leaves. Capture their effective values before it moves them.
    const entries = [[mediaKey, media], [cropKey, node.getInheritableAttribute(cropKey) ?? media],
      [resourcesKey, node.getInheritableAttribute(resourcesKey) ?? context.obj({})],
      [rotationKey, node.getInheritableAttribute(rotationKey) ?? context.obj(0)]];
    const inherited = entries.filter(([key]) => !node.get(key));
    for (const [key, value] of inherited) node.set(key, value);
    if (inherited.length) updates.push([ref, node]);
  }
  if (selection?.size) throw new Error('The pages selected for the move have changed.');
  return updates;
}

const inheritedKeys = ['/MediaBox', '/CropBox', '/Resources', '/Rotate'];

function requireVerifiedMove(condition) {
  if (!condition) throw new Error(unreadable);
}

function protectedPageTree(qpdf, bytes, password, expected) {
  const edits = qpdfObjectEdits(qpdf, bytes, { password, strictRead: true });
  const { pages, encrypt } = edits.readPageAudit();
  requireVerifiedMove(encrypt?.encrypted && (encrypt.userpasswordmatched || encrypt.ownerpasswordmatched) &&
    encrypt.capabilities?.modifyassembly && pages.length === expected.length);
  const refs = pages.map(({ object, pageposfrom1 }, index) => {
    requireVerifiedMove(pageposfrom1 === index + 1 && Number(object?.split(' ')[0]) === expected[index]);
    return object;
  });
  const entries = new Map();
  function object(ref) {
    const key = qpdfObjectKey(ref);
    if (!entries.has(ref)) entries.set(ref, edits.read(ref)[1][key]?.value);
    return entries.get(ref);
  }
  const trailer = edits.read('trailer')[1].trailer.value;
  const catalogRef = trailer['/Root'];
  const catalog = object(catalogRef);
  const encryption = object(trailer['/Encrypt']);
  const identity = trailer['/ID']?.[0];
  requireVerifiedMove(catalog?.['/Type'] === '/Catalog' && catalog['/Perms'] === undefined &&
    encryption?.['/Filter'] === '/Standard' && typeof identity === 'string');
  const security = JSON.stringify([identity, encryption, encrypt.capabilities]);

  function inherited(ref) {
    const leaf = object(ref);
    requireVerifiedMove(leaf?.['/Type'] === '/Page');
    const values = {};
    const visited = new Set([ref]);
    let current = leaf;
    while (current) {
      for (const key of inheritedKeys) if (current[key] !== undefined) values[key] ??= current[key];
      const parent = current['/Parent'];
      if (parent === undefined) break;
      requireVerifiedMove(!visited.has(parent) && visited.size < 128);
      visited.add(parent);
      current = object(parent);
      requireVerifiedMove(current?.['/Type'] === '/Pages');
    }
    requireVerifiedMove(visited.has(catalog['/Pages']) && values['/MediaBox'] !== undefined);
    values['/CropBox'] ??= values['/MediaBox'];
    values['/Resources'] ??= {};
    values['/Rotate'] ??= 0;
    return { leaf, values };
  }
  return { refs, edits, security, catalog, inherited };
}

function verifiedProtectedTree(qpdf, bytes, prepared, expected) {
  const tree = protectedPageTree(qpdf, bytes, prepared.password, expected);
  requireVerifiedMove(tree.security === prepared.security && tree.refs.every((ref, index) => ref === prepared.refs.get(expected[index])));
  for (const [ref, original] of prepared.original) {
    const { leaf, values } = tree.inherited(ref);
    requireVerifiedMove(inheritedKeys.every((key) => JSON.stringify(values[key]) === JSON.stringify(original.values[key])) &&
      JSON.stringify(leaf['/Contents']) === JSON.stringify(original.contents));
  }
}

export function prepareProtectedPageReorder(qpdf, bytes, { password, pageOrder, moving }) {
  requireVerifiedMove(typeof password === 'string' && moving.length > 0 && moving.every((number) => pageOrder.includes(number)) &&
    new Set(pageOrder).size === pageOrder.length && new Set(moving).size === moving.length);
  const source = protectedPageTree(qpdf, bytes, password, pageOrder);
  const original = new Map();
  const patch = {};
  for (const number of moving) {
    const ref = source.refs[pageOrder.indexOf(number)];
    const { leaf, values } = source.inherited(ref);
    original.set(ref, { values, contents: leaf['/Contents'] });
    if (leaf['/Parent'] !== source.catalog['/Pages'] && inheritedKeys.some((key) => leaf[key] === undefined)) {
      patch[qpdfObjectKey(ref)] = { value: { ...leaf, ...values } };
    }
  }
  const refs = new Map(pageOrder.map((number, index) => [number, source.refs[index]]));
  const prepared = { security: source.security, refs, original, password };
  if (!Object.keys(patch).length) return { bytes, prepared };
  // The native move still uses the original page references on this temporary copy.
  const stamped = source.edits.apply(patch, { preserveUnreferenced: true });
  verifiedProtectedTree(qpdf, stamped, prepared, pageOrder);
  return { bytes: stamped, prepared };
}

export function verifyProtectedPageReorder(qpdf, bytes, prepared, pageOrder) {
  verifiedProtectedTree(qpdf, bytes, prepared, pageOrder);
}
