import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNull, PDFRef, PDFStream, PDFString } from 'pdf-lib';

const name = PDFName.of;
const utf8PdfText = new TextDecoder('utf-8', { fatal: true });

export function pdfHexString(text) {
  return PDFHexString.of(text.replace(/[\0\t\n\f\r ]/gu, ''));
}

// Normalize only lexical whitespace. A literal space or an encoded 20 byte
// is part of the value, including in opaque identifiers and destinations.
function normalizedString(value) {
  return value instanceof PDFHexString ? pdfHexString(value.asString()) : value;
}

export function pdfStringBytes(value) {
  return normalizedString(value).asBytes();
}

export function decodePdfTextString(value, utf8Allowed = false) {
  if (!(value instanceof PDFString || value instanceof PDFHexString)) return undefined;
  const text = normalizedString(value);
  if (utf8Allowed) {
    const bytes = text.asBytes();
    if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
      try { return utf8PdfText.decode(bytes); }
      catch { /* Preserve the legacy readback for malformed text. */ }
    }
  }
  return text.decodeText();
}

export function pdfTreePairs(root, key, limit) {
  const pairs = [], seen = new Set();
  const stack = root ? [root] : [];
  while (stack.length) {
    const node = stack.pop();
    if (!(node instanceof PDFDict) || seen.has(node) || seen.size >= limit) throw new Error('The PDF has an unreadable object index.');
    seen.add(node);
    const values = node.lookup(name(key));
    if (values instanceof PDFArray) {
      if (values.size() % 2 || pairs.length + values.size() / 2 > limit) throw new Error('The PDF has an unreadable object index.');
      for (let index = 0; index < values.size(); index += 2) pairs.push([values.lookup(index), values.get(index + 1)]);
    }
    const kids = node.lookup(name('Kids'));
    if (kids instanceof PDFArray) {
      for (const child of kids.asArray()) stack.push(node.context.lookup(child));
    } else if (kids) stack.push(kids);
  }
  return pairs;
}

export function buildPdfTree(key, pairs, register) {
  const children = (nodes) => ({ Kids: nodes.map(({ ref }) => ref) });
  const values = (nodes) => ({ [key]: nodes.flat() });
  const keyOf = (first, last) => [first.limits?.[0] ?? first[0], last.limits?.[1] ?? last[0]];
  function create(nodes, body) {
    const groups = [];
    for (let start = 0; start < nodes.length; start += 64) {
      const batch = nodes.slice(start, start + 64);
      const limits = keyOf(batch[0], batch.at(-1));
      const ref = register({ ...body(batch), Limits: limits });
      groups.push({ ref, limits });
    }
    return groups;
  }
  if (pairs.length <= 64) return register(values(pairs));
  let nodes = create(pairs, values);
  while (nodes.length > 64) nodes = create(nodes, children);
  return register(children(nodes));
}

export function writePdfTree(context, key, pairs) {
  return buildPdfTree(key, pairs, (value) => context.register(context.obj(value)));
}

export function walkPdfObjects(context, visit, roots = Object.values(context.trailerInfo)) {
  const reached = new Set();
  const pending = [...roots];
  while (pending.length) {
    const object = pending.pop();
    if (!object || reached.has(object)) continue;
    reached.add(object);
    visit(object);
    if (object instanceof PDFRef) pending.push(context.lookup(object));
    else if (object instanceof PDFArray) {
      for (const item of object.asArray()) pending.push(item);
    } else if (object instanceof PDFStream) pending.push(object.dict);
    else if (object instanceof PDFDict) {
      for (const value of object.values()) pending.push(value);
    }
  }
  return reached;
}

export function detachPdfObjects(context, objects) {
  if (!objects.size) return;
  walkPdfObjects(context, (object) => {
    if (object instanceof PDFArray) {
      for (let index = 0; index < object.size(); index += 1) {
        if (objects.has(context.lookup(object.get(index)))) object.set(index, PDFNull);
      }
    } else if (object instanceof PDFDict) {
      for (const [key, value] of object.entries()) {
        if (objects.has(context.lookup(value))) object.delete(key);
      }
    }
  });
}

export function prunePdfObjects(context) {
  const reached = walkPdfObjects(context, () => {});
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!reached.has(ref)) context.delete(ref);
  }
}

export function removePageAnnotations(pdf, selects) {
  const { context } = pdf;
  const lists = pdf.getPages().map((page) => page.node.Annots()).filter(Boolean);
  const removed = new Set();
  for (const annotations of lists) {
    for (const ref of annotations.asArray()) {
      const definition = context.lookup(ref);
      if (definition instanceof PDFDict && selects(definition)) removed.add(definition);
    }
  }
  for (const annotations of lists) {
    for (let index = annotations.size() - 1; index >= 0; index -= 1) {
      const annotation = context.lookup(annotations.get(index));
      if (!(annotation instanceof PDFDict)) continue;
      const parent = context.lookup(annotation.get(name('Parent')));
      if (removed.has(annotation) || annotation.get(name('Subtype')) === name('Popup') && removed.has(parent)) {
        removed.add(annotation);
        annotations.remove(index);
      }
    }
  }
  detachPdfObjects(context, removed);
}
