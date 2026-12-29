import { PDFArray, PDFDict, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFString } from 'pdf-lib';
import { isOptionalLayer } from './layer-state.js';
import { decodePdfTextString, walkPdfObjects } from './pdf-object-graph.js';
import { qpdfObjectEdits, qpdfObjectKey } from './qpdf-json.js';

const name = PDFName.of;
const sourceLimit = 16 * 1024 * 1024;
const pageLimit = 128;
const streamLimit = 256 * 1024;
const streamsLimit = 4 * 1024 * 1024;
const indirect = /^[1-9]\d* 0 R$/u;
const resourceKeys = new Set(['/Font', '/Properties', '/XObject', '/ExtGState']);
const fontKeys = ['/Type', '/Subtype', '/BaseFont', '/Encoding'];
const standardFont = /^\/(?:Courier(?:-Bold|-Oblique|-BoldOblique)?|Helvetica(?:-Bold|-Oblique|-BoldOblique)?|Times-(?:Roman|Bold|Italic|BoldItalic)|Symbol|ZapfDingbats)$/u;
const snapshotError = 'The protected layer bindings do not match the original pages.';

function verify(condition) {
  if (!condition) throw new Error(snapshotError);
}

function dict(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function equal(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function layoutBox(value) {
  verify(Array.isArray(value) && value.length === 4 && value.every(Number.isFinite));
  // Preserve the original corner order for the exact geometry check after extraction.
  const width = value[2] - value[0], height = value[3] - value[1];
  verify(Number.isFinite(width) && Number.isFinite(height) && width !== 0 && height !== 0);
  return [value[0], value[1], width, height];
}

function resourceBindings(resources) {
  verify(dict(resources) && Object.keys(resources).every((key) => resourceKeys.has(key)));
  for (const key of ['/XObject', '/ExtGState']) verify(resources[key] === undefined || dict(resources[key]) && !Object.keys(resources[key]).length);
  const layers = resources['/Properties'] ?? {}, fonts = resources['/Font'] ?? {};
  verify(dict(layers) && dict(fonts) && [...Object.values(layers), ...Object.values(fonts)].every((ref) => indirect.test(ref)));
  return { layers, fonts };
}

function layerInventory(catalog, inventory) {
  const root = catalog['/OCProperties'];
  const config = root?.['/D'];
  verify(dict(root) && dict(config) && Object.keys(root).every((key) => ['/OCGs', '/D'].includes(key)) &&
    Object.keys(config).every((key) => ['/BaseState', '/ON', '/OFF', '/Order'].includes(key)));
  const groups = root['/OCGs'], order = config['/Order'] ?? groups;
  const base = config['/BaseState'] ?? '/ON', on = config['/ON'] ?? [], off = config['/OFF'] ?? [];
  verify(Array.isArray(groups) && groups.length > 0 && groups.length <= pageLimit && groups.every((ref) => indirect.test(ref)) &&
    new Set(groups).size === groups.length && ['/ON', '/OFF'].includes(base));
  for (const items of [order, on, off]) verify(Array.isArray(items) && new Set(items).size === items.length && items.every((ref) => groups.includes(ref)));
  verify(order.length === groups.length && !on.some((ref) => off.includes(ref)) && inventory.length === groups.length);
  const observed = new Map(inventory);
  return new Map(order.map((ref) => {
    const visible = !off.includes(ref) && (base === '/ON' || on.includes(ref));
    verify(observed.get(ref.replace(' 0 R', 'R')) === visible);
    return [ref, { visible }];
  }));
}

export async function prepareProtectedLayerSource(qpdf, { file, password, inventory, pageRefs, indices }) {
  verify(file.size > 0 && file.size <= sourceLimit && pageRefs.length > 0 && pageRefs.length <= pageLimit && indices.length > 0 &&
    indices.length <= pageRefs.length && new Set(pageRefs).size === pageRefs.length && new Set(indices).size === indices.length &&
    pageRefs.every((ref) => Number.isSafeInteger(ref) && ref > 0) &&
    indices.every((index) => Number.isSafeInteger(index) && pageRefs[index - 1]) && typeof password === 'string');
  const source = qpdfObjectEdits(qpdf, await file.arrayBuffer(), { password, strictRead: true });
  const { pages, encrypt } = source.readPageAudit();
  verify(encrypt?.encrypted && (encrypt.userpasswordmatched || encrypt.ownerpasswordmatched) &&
    encrypt.capabilities?.extract && encrypt.capabilities?.modifyassembly && pages.length === pageRefs.length &&
    pages.every(({ object, pageposfrom1 }, index) => object === `${pageRefs[index]} 0 R` && pageposfrom1 === index + 1));
  const selected = indices.map((index) => pages[index - 1]);
  const [, records] = source.read('trailer', ...selected.map(({ object }) => object));
  const [, roots] = source.read(records.trailer.value['/Root']);
  const catalog = roots[qpdfObjectKey(records.trailer.value['/Root'])].value;
  verify(!catalog['/OpenAction'] && !catalog['/AA'] && !catalog['/AcroForm'] && !catalog['/Perms'] && indirect.test(catalog['/Pages']));
  const parentRef = catalog['/Pages'];
  const groups = layerInventory(catalog, inventory);
  const namedFonts = new Set(), streamRefs = new Set();
  const members = new Map(selected.map(({ object, contents, pageposfrom1 }) => {
    const page = records[qpdfObjectKey(object)].value;
    verify(page['/Type'] === '/Page' && page['/Parent'] === parentRef && page['/OC'] === undefined && page['/AA'] === undefined && page['/Group'] === undefined &&
      (page['/Annots'] === undefined || Array.isArray(page['/Annots']) && !page['/Annots'].length) &&
      contents.length === 1 && indirect.test(contents[0]) && equal([page['/Contents']].flat(), contents));
    const rotation = page['/Rotate'] ?? 0, unit = page['/UserUnit'] ?? 1;
    verify([0, 90, 180, 270].includes(rotation) && Number.isFinite(unit) && unit > 0);
    const { layers, fonts } = resourceBindings(page['/Resources']);
    verify(Object.values(layers).every((ref) => groups.has(ref)));
    for (const ref of Object.values(fonts)) namedFonts.add(ref);
    streamRefs.add(contents[0]);
    const media = layoutBox(page['/MediaBox']), crop = layoutBox(page['/CropBox'] ?? page['/MediaBox']);
    return [pageposfrom1, { media, crop, rotation, unit, layers, fonts, stream: contents[0] }];
  }));
  verify(namedFonts.size <= pageLimit);
  const [, objects] = source.read(parentRef, ...groups.keys(), ...namedFonts, ...streamRefs);
  const parent = objects[qpdfObjectKey(parentRef)].value;
  verify(parent['/Type'] === '/Pages' && equal(parent['/Kids'], pages.map(({ object }) => object)) &&
    ['/Parent', '/MediaBox', '/CropBox', '/Rotate', '/Resources'].every((key) => parent[key] === undefined));
  for (const [ref, group] of groups) {
    const value = objects[qpdfObjectKey(ref)].value;
    verify(value['/Type'] === '/OCG' && typeof value['/Name'] === 'string' && value['/Name'].startsWith('u:') &&
      Object.keys(value).every((key) => ['/Name', '/Type'].includes(key)));
    group.label = value['/Name'].slice(2);
  }
  const fonts = new Map([...namedFonts].map((ref) => {
    const value = objects[qpdfObjectKey(ref)].value;
    verify(value['/Type'] === '/Font' && value['/Subtype'] === '/Type1' && standardFont.test(value['/BaseFont']) &&
      Object.keys(value).every((key) => fontKeys.includes(key)) &&
      (value['/Encoding'] === undefined || typeof value['/Encoding'] === 'string' && value['/Encoding'].startsWith('/')));
    return [ref, value];
  }));
  let total = 0;
  for (const ref of streamRefs) {
    const stream = objects[qpdfObjectKey(ref)].stream.dict;
    const size = stream['/Length'];
    verify(Number.isSafeInteger(size) && size > 0 && size <= streamLimit);
    total += size;
  }
  verify(total <= streamsLimit);
  const [, raw] = source.readEncodedStreams([...streamRefs]);
  const streams = new Map([...streamRefs].map((ref) => {
    const { dict: stream, data } = raw[qpdfObjectKey(ref)].stream;
    const filter = stream['/Filter'];
    verify((filter === undefined || filter === '/FlateDecode') && Object.keys(stream).every((key) => key === '/Filter') &&
      typeof data === 'string' && data.length <= Math.ceil(streamLimit / 3) * 4);
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    verify(bytes.length > 0 && bytes.length <= objects[qpdfObjectKey(ref)].stream.dict['/Length']);
    return [ref, { filter, bytes }];
  }));
  return { members, groups, fonts, streams };
}

export function verifyProtectedLayerGraph(pdf, registered = new Set()) {
  verify(!pdf.catalog.has(name('OCProperties')));
  let visited = 0;
  walkPdfObjects(pdf.context, (object) => {
    // An optional-content membership dictionary may omit /Type.
    verify(++visited <= 500_000 && (!(object instanceof PDFDict) || registered.has(object) ||
      !(isOptionalLayer(object) || object.has(name('OC')) || object.has(name('OCGs')) || object.get(name('S')) === name('SetOCGState'))));
  }, [pdf.catalog]);
}

function pageBox(box) { return [box.x, box.y, box.width, box.height]; }
function namesEqual(dictionary, expected) {
  return dictionary instanceof PDFDict && equal(dictionary.keys().map(String).sort(), Object.keys(expected).sort());
}

export function installProtectedLayerCatalog(pdf, source, indices) {
  const pages = pdf.getPages();
  verify(indices.length === pages.length && new Set(indices).size === indices.length);
  const mapped = new Map(), reverse = new Map();
  for (const [index, page] of pages.entries()) {
    const original = source.members.get(indices[index]);
    const unit = page.node.lookup(name('UserUnit'));
    const annotations = page.node.lookup(name('Annots'));
    verify(original && equal(pageBox(page.getMediaBox()), original.media) && equal(pageBox(page.getCropBox()), original.crop) &&
      page.getRotation().angle === original.rotation && (unit === undefined ? 1 : unit.asNumber?.()) === original.unit &&
      (!annotations || annotations instanceof PDFArray && !annotations.size()) && !page.node.has(name('AA')) && !page.node.has(name('Group')));
    const contents = page.node.Contents();
    const stream = contents instanceof PDFArray && contents.size() === 1 ? contents.lookup(0) : contents;
    const { bytes, filter } = source.streams.get(original.stream);
    verify(stream instanceof PDFRawStream && stream.dict.keys().every((key) => [name('Filter'), name('Length')].includes(key)) &&
      stream.dict.get(name('Filter'))?.toString() === filter && equal(stream.getContents(), bytes));
    const resources = page.node.Resources();
    verify(resources instanceof PDFDict && resources.keys().every((key) => resourceKeys.has(String(key))));
    for (const key of ['XObject', 'ExtGState']) {
      const lookup = resources.lookup(name(key));
      verify(!lookup || lookup instanceof PDFDict && !lookup.keys().length);
    }
    for (const [kind, expected] of [['Font', original.fonts], ['Properties', original.layers]]) {
      const actual = resources.lookup(name(kind));
      verify(!actual && !Object.keys(expected).length || namesEqual(actual, expected));
      for (const [key, originalRef] of Object.entries(expected)) {
        const ref = actual.get(name(key.slice(1))), value = pdf.context.lookup(ref);
        verify(ref instanceof PDFRef && value instanceof PDFDict);
        if (kind === 'Font') {
          const font = source.fonts.get(originalRef);
          verify(namesEqual(value, font) && fontKeys.every((key) => value.get(name(key.slice(1)))?.toString() === font[key]));
          continue;
        }
        const label = value.lookup(name('Name'));
        verify(value.get(name('Type')) === name('OCG') && value.keys().length === 2 &&
          (label instanceof PDFString || label instanceof PDFHexString) && decodePdfTextString(label) === source.groups.get(originalRef).label &&
          (!mapped.has(originalRef) || mapped.get(originalRef) === ref) && (!reverse.has(ref) || reverse.get(ref) === originalRef));
        mapped.set(originalRef, ref);
        reverse.set(ref, originalRef);
      }
    }
  }
  verifyProtectedLayerGraph(pdf, new Set([...reverse.keys()].map((ref) => pdf.context.lookup(ref))));
  if (!mapped.size) return false;
  const kept = [...source.groups].filter(([ref]) => mapped.has(ref));
  const order = kept.map(([ref]) => mapped.get(ref));
  pdf.catalog.set(name('OCProperties'), pdf.context.obj({ OCGs: order, D: {
    BaseState: 'ON', Order: order, OFF: kept.filter(([, { visible }]) => !visible).map(([ref]) => mapped.get(ref)),
  } }));
  return true;
}
