import { PDFArray, PDFDict, PDFHexString, PDFName, PDFStream } from 'pdf-lib';
import { decodePdfTextString, detachPdfObjects, removePageAnnotations, walkPdfObjects } from './pdf-object-graph.js';

const name = PDFName.of;
const list = (value) => value instanceof PDFArray ? value.asArray() : [];
const fieldKeys = ['T', 'TU', 'TM', 'V', 'DV', 'RV', 'Opt', 'AS', 'DS', 'Contents', 'MK'];
const noteKeys = ['T', 'Contents', 'Subj', 'RC', 'NM', 'OverlayText', 'DS', 'Alt'];
const external = new Set(['GoToR', 'Launch', 'SubmitForm', 'ImportData'].map(name));

function children(root, keys) {
  const pending = [root], seen = new Set();
  while (pending.length) {
    const object = pending.pop();
    if (!(object instanceof PDFDict) || seen.has(object)) continue;
    seen.add(object);
    for (const key of keys) pending.push(object.lookup(name(key)));
  }
  return seen;
}

// Only follow the field tree. Following /P or /Parent as a general object
// graph would treat the whole page as part of a single field's appearance.
function fieldTree(pdf, widgets) {
  const form = pdf.catalog.lookupMaybe(name('AcroForm'), PDFDict);
  const fields = new Set();
  const pending = [...list(form?.lookup(name('Fields'))), ...widgets];
  while (pending.length) {
    const field = pdf.context.lookup(pending.pop());
    if (!(field instanceof PDFDict) || fields.has(field)) continue;
    fields.add(field);
    for (const child of list(field.lookup(name('Kids')))) pending.push(child);
    if (field.has(name('Parent'))) pending.push(field.get(name('Parent')));
  }
  return { form, fields };
}

export function inspectDocumentText(pdf, check) {
  const { context, catalog } = pdf;
  const items = [];
  const annotations = new Set(), widgets = new Set();
  for (const { node } of pdf.getPages()) {
    for (const ref of list(node.Annots())) annotations.add(context.lookup(ref));
  }
  const add = (category, owner, key, sample = owner.lookup(name(key))) => {
    if (!check || check.value(sample)) items.push({ category, owner, key, sample: decodePdfTextString(sample, true) });
  };
  const outlines = children(catalog.lookup(name('Outlines')), ['First', 'Next', 'Last', 'Prev']);
  for (const entry of outlines) if (entry.has(name('Title'))) add('bookmarks', entry, 'Title');
  const uri = catalog.lookup(name('URI'));
  if (uri instanceof PDFDict && uri.has(name('Base'))) add('links', uri, 'Base');
  walkPdfObjects(context, (object) => {
    if (!(object instanceof PDFDict)) return;
    const type = object.get(name('Type')), kind = object.get(name('Subtype'));
    if (kind === name('Widget')) widgets.add(object);
    else if (type === name('Annot') || annotations.has(object) || kind === name('Popup') || object.has(name('IRT'))) {
      if (check && check.annotation(object, noteKeys)) items.push({ category: 'notes', owner: object });
    }
    if (object.has(name('URI')) && object !== catalog) add('links', object, 'URI');
    if (external.has(object.lookup(name('S'))) && object.has(name('F'))) add('links', object, 'F');
    if (!check) return;
    if (type === name('OCG') && object.has(name('Name'))) add('layers', object, 'Name');
    for (const key of ['Alt', 'ActualText', ...(type === name('StructElem') ? ['T', 'E'] : [])]) {
      if (object.has(name(key))) add('tags', object, key);
    }
  });

  const { form, fields } = fieldTree(pdf, widgets);
  for (const field of fields) {
    const nestedWidget = widgets.has(field) && fields.has(field.lookup(name('Parent')));
    if (check ? check.annotation(field, fieldKeys) : !nestedWidget) {
      items.push({ category: 'forms', owner: field, sample: decodePdfTextString(field.lookup(name('T')), true) });
    }
  }
  return { items, form, fields };
}

export function removeDocumentText(pdf, inventory, selected) {
  const { items, fields, form } = inventory;
  const removed = new Set();
  const erase = [];
  for (const { category, owner, key } of items) {
    if (selected && !selected.has(category)) continue;
    if (category === 'forms') {
      // Widgets without a field of their own share a value and can regenerate
      // their siblings' appearances. Remove the owning field as one unit.
      const parent = owner.lookup(name('Parent'));
      erase.push(fields.has(parent) && !owner.has(name('T')) ? parent : owner);
    } else if (category === 'notes') removed.add(owner);
    else if (category === 'links') {
      if (key === 'Base') owner.delete(name(key));
      else removed.add(owner);
    } else if (category === 'tags') owner.delete(name(key));
    else owner.set(name(key), PDFHexString.fromText('—'));
  }
  if (selected?.has('bookmarks')) pdf.catalog.delete(name('Outlines'));
  while (erase.length) {
    const field = erase.pop();
    if (!fields.has(field) || removed.has(field)) continue;
    removed.add(field);
    for (const child of list(field.lookup(name('Kids')))) erase.push(pdf.context.lookup(child));
  }
  if (!removed.size) return;
  // Empty grouping nodes have no /FT. A reader would try to interpret
  // such a node as a terminal field after its last child disappears.
  for (const field of removed) {
    if (!fields.has(field)) continue;
    const parent = field.lookup(name('Parent'));
    if (!fields.has(parent) || parent.has(name('FT'))) continue;
    if (list(parent.lookup(name('Kids'))).every((kid) => removed.has(pdf.context.lookup(kid)))) removed.add(parent);
  }
  const strip = (values) => {
    if (values instanceof PDFArray) {
      for (let i = values.size() - 1; i >= 0; i--) {
        if (removed.has(values.lookup(i))) values.remove(i);
      }
    }
  };
  strip(form?.lookup(name('Fields')));
  strip(form?.lookup(name('CO')));
  for (const field of fields) strip(field.lookup(name('Kids')));
  removePageAnnotations(pdf, (annotation) => removed.has(annotation) ||
    annotation.get(name('Subtype')) === name('Link') && removed.has(annotation.lookup(name('A'))));
  detachPdfObjects(pdf.context, removed);
}

// Traverse appearance states and nested Form XObjects, excluding images,
// fonts, shared page dictionaries and arbitrary references from resources.
export function appearanceStreams(annotation) {
  const stack = [annotation.lookup(name('AP'))], visited = new Set(), streams = [];
  while (stack.length) {
    const entry = stack.pop();
    if (visited.has(entry)) continue;
    visited.add(entry);
    if (entry instanceof PDFStream) {
      if (entry.dict.get(name('Subtype')) === name('Image')) continue;
      streams.push(entry);
      const resources = entry.dict.lookup(name('Resources'));
      if (resources instanceof PDFDict) stack.push(resources.lookup(name('XObject')));
    } else if (entry instanceof PDFDict) {
      for (const child of entry.values()) stack.push(entry.context.lookup(child));
    }
  }
  return streams;
}
