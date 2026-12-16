import { StructuredIssue } from '../data/diagnostics.js';

export function xmlPreview(source) {
  if (/<!DOCTYPE/i.test(source)) throw new StructuredIssue('xml-doctype', 'XML with a document type declaration stays available as JSON text.');
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (!doc.documentElement ||
      doc.getElementsByTagNameNS('http://www.mozilla.org/newlayout/xml/parsererror.xml', 'parsererror').length ||
      doc.getElementsByTagNameNS('http://www.w3.org/1999/xhtml', 'parsererror').length) {
    throw new StructuredIssue('xml-syntax', 'This string is not well-formed XML. Check its tags and attributes.');
  }
  // Leave mixed content, significant whitespace, and xml:space branches intact.
  const serializer = new XMLSerializer();
  const eligible = (node) => node.nodeType === 1 && node.children.length &&
    node.getAttribute('xml:space') !== 'preserve' &&
    Array.from(node.childNodes).every((child) => child.nodeType === 1 || child.nodeType === 8 ||
      child.nodeType === 7 || (child.nodeType === 3 && /^[\x20\t\r\n]*$/.test(child.data)));
  function format(node, depth) {
    const prefix = '  '.repeat(depth);
    if (depth >= 50 || !eligible(node)) return prefix + serializer.serializeToString(node);
    const opening = serializer.serializeToString(node.cloneNode(false)).replace(/\/>$/, '>');
    const children = Array.from(node.childNodes).filter((child) => child.nodeType !== 3);
    return [prefix + opening, ...children.map((child) => format(child, depth + 1)),
      prefix + '</' + node.nodeName + '>'].join('\n');
  }
  const declaration = /^\s*<\?xml\s+[^?]+\?>/.exec(source)?.[0]?.trim();
  return (declaration ? declaration + '\n' : '') + Array.from(doc.childNodes).map((node) => format(node, 0)).join('\n');
}
