import { PDFName, PDFRawStream } from 'pdf-lib';
import { contentText } from './content-stream.js';
import { dc, parseXmpPacket, rdf } from './xmp-packet.js';

export { readXmpSummary as readPreflightXmp } from './xmp-packet.js';

const xmpLimit = 2 * 1024 * 1024;
const name = PDFName.of;

export function readPdfXmp(catalog) {
  const stream = catalog.lookup(name('Metadata'));
  if (!stream) return { state: catalog.has(name('Metadata')) ? 'invalid' : 'missing' };
  if (!(stream instanceof PDFRawStream) || stream.dict.lookup(name('Type')) !== name('Metadata') ||
      stream.dict.lookup(name('Subtype')) !== name('XML')) return { state: 'invalid' };

  let xml, encoding, bom;
  try {
    const bytes = Uint8Array.from(contentText([stream], xmpLimit), (char) => char.charCodeAt(0));
    encoding = bytes[0] === 0xFF && bytes[1] === 0xFE ? 'utf-16le' :
      bytes[0] === 0xFE && bytes[1] === 0xFF ? 'utf-16be' : 'utf-8';
    bom = encoding !== 'utf-8' ? 2 : bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF ? 3 : 0;
    xml = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch { return { state: 'unreadable' }; }
  try { return { state: 'read', ...parseXmpPacket(xml), xml, encoding, bom }; }
  catch { return { state: 'invalid' }; }
}

function xmlText(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function replaceSpan(xml, start, end, replacement) {
  return xml.slice(0, start) + replacement + xml.slice(end);
}

function insertContents(xml, entry, contents) {
  return entry.tag.isSelfClosing ?
    replaceSpan(xml, entry.end - 2, entry.end, '>' + contents + '</' + entry.tag.name + '>') :
    replaceSpan(xml, entry.content, entry.content, contents);
}

function titlePacket(packet, value) {
  const text = xmlText(value);
  const item = '<rdf:li xmlns:rdf="' + rdf + '" xml:lang="x-default">' + text + '</rdf:li>';
  const field = '<dc:title xmlns:dc="' + dc + '"><rdf:Alt xmlns:rdf="' + rdf + '">' + item + '</rdf:Alt></dc:title>';
  const description = '<rdf:Description xmlns:rdf="' + rdf + '" rdf:about="">' + field + '</rdf:Description>';
  if (packet.state === 'missing') {
    return '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="' + rdf + '">' + description + '</rdf:RDF></x:xmpmeta>';
  }
  if (!packet.editable) throw new Error('The existing XMP title could not be updated safely.');
  const { xml, primary, alt, property } = packet;
  if (primary) return primary.tag.isSelfClosing ? insertContents(xml, primary, text) :
    replaceSpan(xml, primary.content, primary.close, text);
  if (alt) return insertContents(xml, alt, item);
  if (property) return replaceSpan(xml, property.start, property.end, field);
  if (packet.description) return insertContents(xml, packet.description, field);
  return insertContents(xml, packet.root, description);
}

export function writePdfXmpTitle(packet, value) {
  const xml = titlePacket(packet, value);
  if (!packet.encoding || packet.encoding === 'utf-8') {
    const bytes = new TextEncoder().encode((packet.bom ? '\uFEFF' : '') + xml);
    if (bytes.length > xmpLimit) throw new Error('The updated XMP packet exceeds the local limit.');
    return bytes;
  }
  const characters = '\uFEFF' + xml;
  if (characters.length * 2 > xmpLimit) throw new Error('The updated XMP packet exceeds the local limit.');
  const bytes = new Uint8Array(characters.length * 2);
  const view = new DataView(bytes.buffer);
  const littleEndian = packet.encoding === 'utf-16le';
  for (let i = 0; i < characters.length; i++) view.setUint16(i * 2, characters.charCodeAt(i), littleEndian);
  return bytes;
}
