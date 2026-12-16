import { OBJECT_NUMBER_CEILING } from '@embedpdf/engine-core';
import { qpdfObjectEdits, qpdfObjectKey } from '../qpdf-json.js';

const reference = /^([1-9]\d*) \d+ R$/u;
const types = new Set(['/Tx', '/Ch']);
const dictionary = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const objectNumber = (ref) => ref?.kind === 'objectNumber' && Number.isSafeInteger(ref.objectNumber) && ref.objectNumber > 0 ?
  ref.objectNumber : null;

function requireVerified(condition) {
  if (!condition) throw new Error('The protected PDF widget appearance could not be verified.');
}

function entryAt(records, value) {
  return typeof value === 'string' && reference.test(value) ? records[qpdfObjectKey(value)] : undefined;
}

function resolve(records, value) {
  return typeof value === 'string' && reference.test(value) ? entryAt(records, value)?.value : value;
}

function isSingleReference(values, ref) {
  return Array.isArray(values) && values.filter((value) => value === ref).length === 1;
}

function logicalField(records, form, field) {
  const seen = new Set(), names = [];
  let type, flags, ref = field;
  while (ref) {
    requireVerified(!seen.has(ref) && seen.size < 128);
    seen.add(ref);
    const owner = entryAt(records, ref)?.value;
    requireVerified(dictionary(owner));
    type ??= resolve(records, owner['/FT']);
    flags ??= resolve(records, owner['/Ff']);
    const name = resolve(records, owner['/T']);
    if (name != null) {
      requireVerified(typeof name === 'string' && /^(?:u:|b:)/u.test(name));
      names.unshift(name);
    }
    const parent = owner['/Parent'];
    const entries = parent ? entryAt(records, parent)?.value?.['/Kids'] : form['/Fields'];
    requireVerified(isSingleReference(resolve(records, entries), ref));
    ref = parent;
  }
  requireVerified(types.has(type));
  return names.length ? JSON.stringify([type, type === '/Ch' && Boolean(flags & 0x20000), names]) : null;
}

function readEncryption(records, audit) {
  const trailer = records.trailer?.value;
  const encryption = entryAt(records, trailer?.['/Encrypt'])?.value;
  const id = trailer?.['/ID']?.[0];
  requireVerified(audit.encrypt?.encrypted && encryption?.['/Filter'] === '/Standard' && typeof id === 'string');
  return JSON.stringify([id, encryption, audit.encrypt.capabilities]);
}

function addedAesDeclaration(before, after, parameters) {
  const original = before === undefined ? {} : before;
  if (parameters.V !== 5 || parameters.R !== 6 || parameters.bits !== 256 || parameters.method !== 'AESv3' ||
      !dictionary(original) || Object.hasOwn(original, '/ADBE') || !dictionary(after)) return false;
  const { '/ADBE': adobe, ...retained } = after;
  return dictionary(adobe) && Object.keys(adobe).length === 2 &&
    adobe['/BaseVersion'] === '/1.7' && adobe['/ExtensionLevel'] === 8 &&
    JSON.stringify(original) === JSON.stringify(retained);
}

function catalogWithAesDeclaration(before, after, records, parameters) {
  if (!dictionary(before?.value) || !dictionary(after?.value)) return false;
  const { '/Extensions': older, ...source } = before.value;
  const { '/Extensions': newer, ...prepared } = after.value;
  return JSON.stringify({ ...before, value: source }) === JSON.stringify({ ...after, value: prepared }) &&
    addedAesDeclaration(resolve(records, older), newer, parameters);
}

function referenceCounts(records, refs) {
  const counts = new Map([...refs].map((ref) => [ref, 0]));
  const pending = Object.values(records);
  while (pending.length) {
    const value = pending.pop();
    if (counts.has(value)) counts.set(value, counts.get(value) + 1);
    else if (value !== null && typeof value === 'object') {
      for (const entry of Object.values(value)) pending.push(entry);
    }
  }
  return counts;
}

export function prepareProtectedFormWidgetAppearances(qpdf, bytes, password, selected) {
  if (!Array.isArray(selected) || !selected.length) return bytes;
  requireVerified(typeof password === 'string');
  const edits = qpdfObjectEdits(qpdf, bytes, { password, strictRead: true });
  const audit = edits.readPageAudit();
  const { encrypt } = audit;
  const permitted = encrypt?.ownerpasswordmatched || encrypt?.userpasswordmatched &&
    encrypt.capabilities?.modifyannotations && encrypt.capabilities?.modifyother;
  if (!permitted) throw new DOMException('The PDF permissions do not allow styling form fields.', 'NotAllowedError');
  const [header, records] = edits.read();
  const security = readEncryption(records, audit);
  const catalogRef = records.trailer.value['/Root'];
  const catalog = entryAt(records, catalogRef)?.value;
  const form = resolve(records, catalog?.['/AcroForm']);
  requireVerified(dictionary(form) && !form['/XFA']);
  const refs = new Map();
  for (const key of Object.keys(records)) {
    if (!key.startsWith('obj:')) continue;
    const ref = key.slice(4);
    const number = Number(reference.exec(ref)?.[1]);
    requireVerified(Number.isSafeInteger(number) && !refs.has(number));
    refs.set(number, ref);
  }
  const occurrences = new Map();
  const selectedWidgets = new Set(selected.map(({ widget }) => refs.get(objectNumber(widget))));
  requireVerified(!selectedWidgets.has(undefined) && selectedWidgets.size === selected.length);
  for (const { object } of audit.pages) {
    const annots = resolve(records, entryAt(records, object)?.value?.['/Annots']) ?? [];
    requireVerified(Array.isArray(annots));
    for (const ref of annots) {
      if (!selectedWidgets.has(ref)) continue;
      requireVerified(!occurrences.has(ref));
      occurrences.set(ref, object);
    }
  }

  const inspected = selected.flatMap(({ field, widget }) => {
    const fieldRef = refs.get(objectNumber(field)), widgetRef = refs.get(objectNumber(widget));
    const pageRef = refs.get(objectNumber(widget.page));
    const widgetValue = entryAt(records, widgetRef)?.value;
    requireVerified(fieldRef && pageRef && occurrences.get(widgetRef) === pageRef &&
      widgetValue?.['/Subtype'] === '/Widget' && (!widgetValue['/P'] || widgetValue['/P'] === pageRef));
    const parent = widgetValue['/Parent'];
    const physicalField = widgetValue['/T'] != null || !parent ? widgetRef : parent;
    requireVerified(physicalField === widgetRef ||
      isSingleReference(resolve(records, entryAt(records, physicalField)?.value?.['/Kids']), widgetRef));
    const canonical = logicalField(records, form, fieldRef);
    requireVerified(physicalField === fieldRef || canonical && logicalField(records, form, physicalField) === canonical);
    const appearance = resolve(records, widgetValue['/AP']);
    if (widgetValue['/AP'] === undefined || widgetValue['/AP'] === null) return [];
    requireVerified(dictionary(appearance));
    const normal = appearance['/N'];
    const stream = entryAt(records, normal)?.stream?.dict;
    const resources = resolve(records, stream?.['/Resources']);
    const fonts = resolve(records, resources?.['/Font']);
    const states = stream ? [] : Object.values(resolve(records, normal) ?? {});
    const owners = [widgetValue['/AP'], normal, stream?.['/Resources'], resources?.['/Font'], ...states]
      .filter((ref) => typeof ref === 'string' && reference.test(ref));
    return [{ widgetRef, widgetValue, appearance, normal, stream, resources, fonts, owners }];
  });
  const stable = new Set(inspected.flatMap(({ owners }) => owners));
  const counts = referenceCounts(records, stable);
  const shared = inspected.filter(({ owners }) => owners.some((ref) => counts.get(ref) > 1));
  if (!shared.length) return bytes;

  // The editor already excludes signed redesigns. Preserve the same restriction across protected rewrites.
  requireVerified(resolve(records, catalog['/Perms'])?.['/DocMDP'] == null &&
    !Object.values(records).some(({ value }) => dictionary(value) && value['/ByteRange'] != null));
  requireVerified(Number.isSafeInteger(header.maxobjectid) && header.maxobjectid + shared.length <= OBJECT_NUMBER_CEILING);
  for (const { stream, resources, fonts } of shared) {
    requireVerified(dictionary(stream) && (stream['/Resources'] === undefined || dictionary(resources)) &&
      (resources?.['/Font'] === undefined || dictionary(fonts)));
  }
  const [, encoded] = edits.readEncodedStreams([...new Set(shared.map(({ normal }) => normal))]);
  let next = header.maxobjectid;
  const patch = {}, newRefs = [];
  for (const { widgetRef, widgetValue, appearance, normal, resources, fonts } of shared) {
    const { dict, data } = encoded[qpdfObjectKey(normal)]?.stream ?? {};
    requireVerified(dictionary(dict) && typeof data === 'string');
    const ref = `${++next} 0 R`;
    newRefs.push(ref);
    const privateResources = resources && { ...resources, ...(fonts && { '/Font': { ...fonts } }) };
    patch[qpdfObjectKey(widgetRef)] = { value: { ...widgetValue, '/AP': { ...appearance, '/N': ref } } };
    patch[qpdfObjectKey(ref)] = { stream: { dict: { ...dict, ...(privateResources && { '/Resources': privateResources }) }, data } };
  }
  const prepared = edits.apply(patch, { preserveUnreferenced: true });
  const output = qpdfObjectEdits(qpdf, prepared, { password, strictRead: true });
  const after = output.readPageAudit();
  const checkRefs = new Set([...stable, ...selectedWidgets]);
  checkRefs.add(catalogRef);
  if (entryAt(records, catalog['/Perms'])) checkRefs.add(catalog['/Perms']);
  const extensionRef = catalog['/Extensions'];
  if (entryAt(records, extensionRef)) checkRefs.add(extensionRef);
  const extensions = resolve(records, extensionRef);
  if (dictionary(extensions)) {
    for (const declaration of Object.values(extensions)) {
      if (entryAt(records, declaration)) checkRefs.add(declaration);
    }
  }
  const encryptionRef = output.read('trailer')[1].trailer.value['/Encrypt'];
  const [, verified] = output.read('trailer', encryptionRef, ...checkRefs, ...newRefs);
  requireVerified(readEncryption(verified, after) === security &&
    (after.encrypt.userpasswordmatched || after.encrypt.ownerpasswordmatched) && after.pages.length === audit.pages.length &&
    after.pages.every(({ object }, index) => object === audit.pages[index].object) &&
    newRefs.every((ref) => dictionary(entryAt(verified, ref)?.stream?.dict)));
  for (const ref of checkRefs) {
    const key = qpdfObjectKey(ref);
    const expected = patch[key] ?? records[key];
    const actual = verified[key];
    if (JSON.stringify(expected) === JSON.stringify(actual)) continue;
    // QPDF adds the standard Adobe declaration for AES-256 Revision 6.
    requireVerified(ref === catalogRef && catalogWithAesDeclaration(expected, actual, records, encrypt.parameters) ||
      ref === extensionRef && addedAesDeclaration(expected?.value, actual?.value, encrypt.parameters));
  }
  return prepared;
}
