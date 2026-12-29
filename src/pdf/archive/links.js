import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFString } from 'pdf-lib';
import { webLink } from '../../data/json.js';
import { validOpeningTarget } from '../bookmarks.js';
import { decodePdfTextString, pdfStringBytes, pdfTreePairs } from '../pdf-object-graph.js';

const key = PDFName.of;
const string = value => value instanceof PDFString || value instanceof PDFHexString;

function numbers(value, count) {
  if (!(value instanceof PDFArray) || value.size() !== count) return;
  const values = value.asArray().map(item => item instanceof PDFNumber && item.asNumber());
  if (values.every(Number.isFinite)) return values;
}

// Match named destinations by their underlying bytes. Source page references
// must never reach the new archive, including via hyperlink destinations.
function destinations(source) {
  const pages = new Map(source.getPages().map((page, i) => [page.ref, i + 1]));
  function id(value) {
    if (!string(value) || value.asString().length > 4096) return;
    return String.fromCharCode(...pdfStringBytes(value));
  }
  let names;
  return value => {
    if (value instanceof PDFName) {
      value = source.catalog.lookup(key('Dests'))?.lookup(value);
    } else if (string(value)) {
      if (!names) {
        const root = source.catalog.lookup(key('Names'))?.lookup(key('Dests'));
        names = new Map();
        for (const [name, item] of pdfTreePairs(root, 'Names', 20_000)) {
          const label = id(name);
          if (label) names.set(label, names.has(label) ? undefined : item);
        }
      }
      value = source.context.lookup(names.get(id(value)));
    }
    if (value instanceof PDFDict) value = value.lookup(key('D'));
    if (!(value instanceof PDFArray) || value.size() > 6) return;
    const page = pages.get(value.get(0));
    const type = value.get(1);
    if (!(type instanceof PDFName)) return;
    const values = value.asArray().slice(2).map(item => item === PDFNull ? null : item instanceof PDFNumber && item.asNumber());
    const target = { page, type: type.decodeText(), values };
    if (validOpeningTarget(target)) return target;
  };
}

function readLink(link, resolve) {
  if (!(link instanceof PDFDict) || link.get(key('Subtype')) !== key('Link') ||
    ['AP', 'AA', 'OC', 'QuadPoints'].some(name => link.has(key(name)))) return;
  const flags = link.lookup(key('F'))?.asNumber() ?? 0;
  if (!Number.isInteger(flags) || (flags & (1 | 2 | 32))) return;
  const rect = numbers(link.lookup(key('Rect')), 4);
  if (!rect || rect[2] <= rect[0] || rect[3] <= rect[1]) return;
  const color = link.lookup(key('C'));
  const rgb = color ? numbers(color, 3) : [0, 0, 0];
  if (!rgb || !rgb.every(n => n >= 0 && n <= 1)) return;
  const style = link.lookup(key('BS'));
  const border = style instanceof PDFDict && style.lookup(key('W'))?.asNumber() === 0 ?
    [0, 0, 0] : !style && (link.has(key('Border')) ? numbers(link.lookup(key('Border')), 3) : [0, 0, 1]);
  if (!border || !border.every(n => n >= 0)) return;
  const action = link.lookup(key('A'));
  if (action && (!(action instanceof PDFDict) || action.has(key('Next')) || link.has(key('Dest')))) return;
  const kind = action?.get(key('S'));
  if (kind === key('URI')) {
    const operand = action.lookup(key('URI'));
    const uri = decodePdfTextString(operand);
    if (!uri || uri.length > 4096 || !/^[!-~]+$/u.test(uri) || uri.includes('\\') || !webLink(uri)) return;
    return { rect, rgb, border, uri };
  }
  if (action && kind !== key('GoTo')) return;
  const destination = resolve(action ? action.lookup(key('D')) : link.lookup(key('Dest')));
  if (destination) return { rect, rgb, border, destination };
}

// Build fresh printable link annotations. Defer page destinations until the
// writer has produced every page, including pages that had to be rendered.
export function archiveLinks(source, pdf) {
  const resolve = destinations(source);
  const pending = new Map();
  const { context } = pdf;
  let count = 0;
  return {
    plan(page) {
      if (!page.node.has(key('Annots'))) return [];
      const annotations = page.node.lookup(key('Annots'));
      if (!(annotations instanceof PDFArray) || count + annotations.size() > 20_000) return;
      const links = [];
      for (let i = 0; i < annotations.size(); i++) {
        const link = readLink(annotations.lookup(i), resolve);
        if (!link) return;
        links.push(link);
      }
      return links;
    },
    add(page, links) {
      count += links.length;
      if (links.length) pending.set(page, links);
    },
    finish() {
      for (const [page, links] of pending) {
        for (const { border, rect, rgb, uri, destination } of links) {
          const annotation = context.obj({ Type: 'Annot', Subtype: 'Link', F: 4, Rect: rect, Border: border, C: rgb });
          if (uri) {
            const bytes = Array.from(uri, c => c.charCodeAt(0).toString(16)).join('');
            annotation.set(key('A'), context.obj({ S: 'URI', URI: PDFHexString.of(bytes) }));
          } else {
            const target = pdf.getPage(destination.page - 1);
            annotation.set(key('Dest'), context.obj([target.ref, destination.type, ...destination.values]));
          }
          page.node.addAnnot(context.register(annotation));
        }
      }
      pending.clear();
    },
  };
}
