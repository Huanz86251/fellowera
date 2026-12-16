import { qpdfObjectEdits, qpdfObjectKey } from './qpdf-json.js';

export const protectedLayerCopyByteLimit = 16 * 1024 * 1024;
const pageLimit = 128;
const streamLimit = 256 * 1024;
const reference = /^[1-9]\d* \d+ R$/u;
const resourceKeys = new Set(['/Properties', '/Font', '/XObject', '/ExtGState']);
const pageKeys = new Set(['/Type', '/Parent', '/Resources', '/Contents', '/Annots', '/MediaBox', '/CropBox',
  '/BleedBox', '/TrimBox', '/ArtBox', '/Rotate', '/UserUnit']);
const annotationKeys = new Set(['/Type', '/Subtype', '/A', '/P', '/Rect', '/Contents', '/NM', '/M', '/F',
  '/Border', '/BS', '/C', '/H', '/QuadPoints']);
const actionKeys = new Set(['/S', '/Type', '/State', '/PreserveRB']);
const commands = new Set(['/ON', '/OFF', '/Toggle']);
const fontNames = /^\/(?:Courier(?:-Bold|-Oblique|-BoldOblique)?|Helvetica(?:-Bold|-Oblique|-BoldOblique)?|Times-(?:Roman|Bold|Italic|BoldItalic)|Symbol|ZapfDingbats)$/u;

export const protectedLayerCopyError = () => new DOMException('The protected PDF layer copy could not be verified.', 'PageCopyLayerError');
const isRef = (value) => typeof value === 'string' && reference.test(value);
const isDict = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function requireVerified(condition) {
  if (!condition) throw protectedLayerCopyError();
}

function inspect(qpdf, bytes, password) {
  requireVerified(typeof password === 'string' && bytes.byteLength > 0 && bytes.byteLength <= protectedLayerCopyByteLimit);
  const edits = qpdfObjectEdits(qpdf, bytes, { password, strictRead: true });
  const { pages, encrypt } = edits.readPageAudit();
  if (!encrypt?.encrypted || !(encrypt.ownerpasswordmatched || encrypt.userpasswordmatched && encrypt.capabilities?.modifyassembly)) {
    throw new DOMException('The PDF does not permit page assembly.', 'NotAllowedError');
  }
  requireVerified(pages.length > 0);
  const [header, records] = edits.read();
  const trailer = records.trailer?.value;
  const resolve = (value) => isRef(value) ? records[qpdfObjectKey(value)]?.value : value;
  const catalog = resolve(trailer?.['/Root']);
  const encryption = resolve(trailer?.['/Encrypt']);
  const id = trailer?.['/ID']?.[0];
  requireVerified(catalog?.['/Type'] === '/Catalog' && encryption?.['/Filter'] === '/Standard' && typeof id === 'string' &&
    Object.keys(records).length <= 100000);
  const refs = pages.map(({ object, pageposfrom1 }, index) => {
    requireVerified(isRef(object) && pageposfrom1 === index + 1);
    return object;
  });
  requireVerified(new Set(refs).size === refs.length);
  return { edits, pages, records, refs, resolve, catalog, encrypt, root: trailer['/Root'], version: header.pdfversion,
    security: JSON.stringify([id, encryption, encrypt.capabilities]) };
}

function optionalResources(model, page) {
  const visited = new Set();
  for (let owner = page; isDict(owner); owner = model.resolve(owner['/Parent'])) {
    requireVerified(!visited.has(owner) && visited.size < pageLimit);
    visited.add(owner);
    const resources = owner['/Resources'];
    if (resources != null) return resources;
  }
}

function hasOptionalContent(model, page) {
  const seen = new Set();
  const pending = [optionalResources(model, page), page['/Annots'], page['/OC'], page['/AA'], page['/A']];
  if (page['/OC'] != null) return true;
  while (pending.length) {
    const entry = pending.pop();
    if (!entry || seen.has(entry)) continue;
    requireVerified(seen.size < 100000 && pending.length < 100000);
    seen.add(entry);
    const record = isRef(entry) && model.records[qpdfObjectKey(entry)];
    const value = record ? record.value ?? record.stream?.dict : entry;
    if (Array.isArray(value)) {
      requireVerified(value.length + pending.length < 100000);
      for (const item of value) pending.push(item);
    } else if (isDict(value)) {
      if (['/OCG', '/OCMD'].includes(model.resolve(value['/Type'])) || value['/OCGs'] != null || value['/OC'] != null ||
          model.resolve(value['/S']) === '/SetOCGState') return true;
      const destinationAction = ['/GoTo', '/GoToR', '/GoToE'].includes(model.resolve(value['/S']));
      for (const [key, child] of Object.entries(value)) {
        // Destinations and annotation page pointers belong to other pages in this same document.
        if (!['/P', '/Pg', '/Dest'].includes(key) && !(key === '/D' && destinationAction) &&
            !(key === '/Parent' && model.resolve(value['/Type']) === '/Page')) pending.push(child);
      }
    }
  }
  return false;
}

function registeredGroups(model) {
  const configuration = model.resolve(model.catalog['/OCProperties']);
  const groups = model.resolve(configuration?.['/OCGs']);
  requireVerified(Array.isArray(groups) && groups.length > 0 && groups.length <= pageLimit &&
    new Set(groups).size === groups.length && groups.every(isRef));
  return new Set(groups);
}

function groupDefinition(model, ref) {
  const value = model.resolve(ref);
  requireVerified(isRef(ref) && isDict(value) && model.resolve(value['/Type']) === '/OCG' &&
    typeof model.resolve(value['/Name']) === 'string' && Object.keys(value).every((key) => ['/Type', '/Name'].includes(key)));
  return { type: model.resolve(value['/Type']), name: model.resolve(value['/Name']) };
}

function linkOnPage(model, ref, page) {
  const annotations = model.resolve(page['/Annots']) ?? [];
  requireVerified(Array.isArray(annotations) && annotations.length <= 1);
  if (!annotations.length) return null;
  const id = annotations[0], value = model.resolve(id);
  const action = model.resolve(value?.['/A']);
  const state = model.resolve(action?.['/State']);
  const preserve = model.resolve(action?.['/PreserveRB']);
  requireVerified(isRef(id) && isDict(value) && model.resolve(value['/Subtype']) === '/Link' &&
    (value['/P'] == null || value['/P'] === ref) &&
    Object.keys(value).every((key) => annotationKeys.has(key)) && isDict(action) && model.resolve(action['/S']) === '/SetOCGState' &&
    Object.keys(action).every((key) => actionKeys.has(key)) && (action['/Type'] == null || model.resolve(action['/Type']) === '/Action') &&
    (preserve === undefined || typeof preserve === 'boolean') && Array.isArray(state) && state.length >= 2 && state.length <= 4096);
  const sequence = state.map((ref) => commands.has(model.resolve(ref)) ? model.resolve(ref) : ref);
  requireVerified(commands.has(sequence[0]) && sequence.every((operand, index) =>
    commands.has(operand) ? isRef(sequence[index + 1]) : isRef(operand)));
  const occurrences = model.pages.reduce((count, { object }) => {
    const items = model.resolve(model.resolve(object)?.['/Annots']) ?? [];
    requireVerified(Array.isArray(items));
    return count + items.filter((item) => item === id).length;
  }, 0);
  requireVerified(occurrences === 1);
  const { '/A': ignoredAction, '/P': ignoredPage, ...appearance } = value;
  return { id, value, action, sequence, preserve: preserve ?? true, appearance };
}

function artwork(model, pageInfo, page, resources) {
  const media = model.resolve(page['/MediaBox']), crop = model.resolve(page['/CropBox']) ?? media;
  const box = (value) => Array.isArray(value) && value.length === 4 && value.every(Number.isFinite) && value[2] > value[0] && value[3] > value[1];
  requireVerified(box(media) && box(crop) && [0, 90, 180, 270].includes(model.resolve(page['/Rotate']) ?? 0) &&
    (model.resolve(page['/UserUnit']) ?? 1) === 1 && isDict(resources) && Object.keys(resources).every((key) => resourceKeys.has(key)) &&
    ['/XObject', '/ExtGState'].every((key) => resources[key] == null || isDict(model.resolve(resources[key])) && !Object.keys(model.resolve(resources[key])).length));
  const fonts = model.resolve(resources['/Font']) ?? {};
  requireVerified(isDict(fonts));
  const fontDefinitions = Object.fromEntries(Object.entries(fonts).map(([key, ref]) => {
    const font = model.resolve(ref);
    requireVerified(isRef(ref) && font?.['/Type'] === '/Font' && font['/Subtype'] === '/Type1' && fontNames.test(font['/BaseFont']) &&
      Object.keys(font).every((name) => ['/Type', '/Subtype', '/BaseFont', '/Encoding'].includes(name)));
    return [key, font];
  }));
  const contents = pageInfo.contents;
  requireVerified(Array.isArray(contents) && contents.length <= pageLimit && contents.every(isRef));
  let total = 0;
  for (const ref of contents) {
    const length = model.records[qpdfObjectKey(ref)]?.stream?.dict?.['/Length'];
    requireVerified(Number.isSafeInteger(length) && length > 0);
    total += length;
    requireVerified(total <= streamLimit);
  }
  const streams = contents.length ? model.edits.readEncodedStreams([...new Set(contents)])[1] : {};
  const encoded = contents.map((ref) => {
    const { data, dict } = streams[qpdfObjectKey(ref)]?.stream ?? {};
    requireVerified(typeof data === 'string' && data.length <= Math.ceil(streamLimit / 3) * 4 &&
      isDict(dict) && Object.keys(dict).every((item) => item === '/Filter') && [undefined, '/FlateDecode'].includes(dict['/Filter']));
    return { data, dict };
  });
  const frame = Object.fromEntries(['/MediaBox', '/CropBox', '/TrimBox', '/BleedBox', '/ArtBox', '/Rotate', '/UserUnit']
    .map((key) => [key, model.resolve(page[key])]));
  return { frame, fontDefinitions, encoded };
}

function simplePage(model, index) {
  const entry = model.pages[index], ref = entry.object;
  const page = model.resolve(ref), resources = model.resolve(page?.['/Resources']);
  const tree = model.resolve(model.catalog['/Pages']);
  requireVerified(isDict(page) && page['/Type'] === '/Page' && Object.keys(page).every((key) => pageKeys.has(key)) &&
    page['/Parent'] === model.catalog['/Pages'] && tree?.['/Type'] === '/Pages' && tree['/Parent'] == null && tree['/Resources'] == null &&
    equal(tree['/Kids'], model.refs) && tree['/Count'] === model.refs.length);
  const art = artwork(model, entry, page, resources);
  const properties = model.resolve(resources['/Properties']) ?? {};
  requireVerified(isDict(properties) && Object.values(properties).every(isRef));
  const link = linkOnPage(model, ref, page);
  return { ref, page, resources, properties, link, art };
}

function verifyRetained(before, after, order) {
  requireVerified(before.security === after.security && before.root === after.root && before.version === after.version &&
    equal(before.catalog, after.catalog) && equal(after.refs, order));
  const root = before.catalog['/Pages'];
  requireVerified(equal(after.resolve(root), { ...before.resolve(root), '/Count': order.length, '/Kids': order }));
  for (const [key, entry] of Object.entries(before.records)) {
    if (key === 'trailer' || key === qpdfObjectKey(root) || ['/XRef', '/ObjStm'].includes(entry.stream?.dict?.['/Type'])) continue;
    requireVerified(equal(after.records[key], entry));
  }
}

export function openProtectedLayerCopy(qpdf, bytes, { password, pageOrder, selected }) {
  const model = inspect(qpdf, bytes, password);
  requireVerified(equal(model.refs, pageOrder.map((number) => `${number} 0 R`)) && selected.length > 0 &&
    new Set(selected).size === selected.length && selected.every((index) => model.pages[index]));
  if (!selected.some((index) => hasOptionalContent(model, model.resolve(model.refs[index])))) return null;
  const { parameters } = model.encrypt;
  requireVerified(model.pages.length <= pageLimit && selected.length === 1 && parameters.R === 6 && parameters.V === 5 && parameters.bits === 256 && parameters.method === 'AESv3' &&
    model.catalog['/Perms'] == null && !Object.values(model.records).some(({ value }) => value?.['/ByteRange'] != null));
  const original = simplePage(model, selected[0]);
  const groups = registeredGroups(model);
  const referenced = [...Object.values(original.properties), ...(original.link?.sequence.filter(isRef) ?? [])];
  requireVerified(referenced.length > 0 && referenced.every((ref) => groups.has(ref)));
  const definitions = new Map(referenced.map((ref) => [ref, groupDefinition(model, ref)]));
  return { model, original, groups, definitions, password };
}

export function repairProtectedLayerCopy(qpdf, prepared, { bytes, index, copied }) {
  requireVerified(prepared && Number.isSafeInteger(index) && index >= 0 && index <= prepared.model.refs.length &&
    Number.isSafeInteger(copied) && copied > 0);
  const { model, original, groups, definitions, password } = prepared;
  const expectedOrder = (ref) => [...model.refs.slice(0, index), ref, ...model.refs.slice(index)];
  const staged = inspect(qpdf, bytes, password);
  const nativeRef = `${copied} 0 R`;
  requireVerified(!model.records[qpdfObjectKey(nativeRef)]);
  verifyRetained(model, staged, expectedOrder(nativeRef));
  const patch = {}, rebound = new Map();
  function bind(view, source, target) {
    requireVerified(definitions.has(source) && equal(groupDefinition(view, target), definitions.get(source)) &&
      (source === target || !groups.has(target) && (!rebound.has(target) || rebound.get(target) === source)));
    rebound.set(target, source);
    return source;
  }
  function verifyAndBind(view, repair) {
    const copy = simplePage(view, index);
    requireVerified(equal(original.art, copy.art) && equal(Object.keys(original.properties), Object.keys(copy.properties)) &&
      Boolean(original.link) === Boolean(copy.link));
    const properties = Object.fromEntries(Object.entries(original.properties).map(([key, value]) => [key, bind(view, value, copy.properties[key])]));
    if (!equal(copy.properties, properties)) {
      requireVerified(repair);
      patch[qpdfObjectKey(copy.ref)] = { value: { ...copy.page, '/Resources': { ...copy.resources, '/Properties': properties } } };
    }
    if (original.link) {
      const { link } = copy;
      requireVerified(!model.records[qpdfObjectKey(link.id)] && original.link.preserve === link.preserve &&
        equal(original.link.appearance, link.appearance) && original.link.sequence.length === link.sequence.length);
      const sequence = original.link.sequence.map((source, offset) => {
        const target = link.sequence[offset];
        if (isRef(source)) return bind(view, source, target);
        requireVerified(target === source);
        return source;
      });
      if (!equal(sequence, link.sequence)) {
        requireVerified(repair);
        patch[qpdfObjectKey(link.id)] = { value: { ...link.value, '/A': { ...link.action, '/State': sequence } } };
      }
    }
  }
  verifyAndBind(staged, true);
  if (!Object.keys(patch).length) return { bytes, order: staged.refs.map((ref) => Number(ref.split(' ')[0])) };
  const output = staged.edits.apply(patch, { preserveUnreferenced: true });
  const final = inspect(qpdf, output, password);
  const copiedRef = final.refs[index];
  requireVerified(copiedRef && !model.records[qpdfObjectKey(copiedRef)]);
  verifyRetained(model, final, expectedOrder(copiedRef));
  rebound.clear();
  verifyAndBind(final, false);
  return { bytes: output, order: final.refs.map((ref) => Number(ref.split(' ')[0])) };
}
