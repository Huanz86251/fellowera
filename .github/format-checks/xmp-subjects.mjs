// Compare only the claims on the document subject. This checks metadata
// attribution, not whether a file conforms to a PDF/A or PDF/UA standard.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName } from 'pdf-lib';
import { writePdfPropertiesCopy } from '../../src/pdf/document-properties.js';
import { readPdfXmp } from '../../src/pdf/pdf-xmp.js';
import { openQpdf } from '../../src/pdf/qpdf-engine.js';
import { declaredProfile } from '../../src/pdf/xmp-packet.js';

const root = 'https://example.invalid/paper.pdf';
const archive = 'http://www.aiim.org/pdfa/ns/id/';
const access = 'http://www.aiim.org/pdfua/ns/id/';
const pdfa4 = '<a:part>4</a:part><a:rev>2020</a:rev>';
const pdfua2 = '<u:part>2</u:part><u:rev>2024</u:rev>';
const profiles = 'a:part="2" a:conformance="B" u:part="1"';
const title = 'Fieldwork & results';
const qpdf = await openQpdf(fileURLToPath(new URL('../../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url)));

async function sample(document, other) {
  const xml = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"' +
    ' xmlns:a="' + archive + '" xmlns:u="' + access + '">' + other + document + '</r:RDF></x:xmpmeta>';
  const pdf = await PDFDocument.create();
  pdf.addPage();
  pdf.setTitle('Previous title');
  const metadata = pdf.context.flateStream(new TextEncoder().encode(xml), { Type: 'Metadata', Subtype: 'XML' });
  pdf.catalog.set(PDFName.of('Metadata'), pdf.context.register(metadata));
  return pdf.save();
}

function graph(bytes, edited = false) {
  const xml = execFileSync('pdfinfo', ['-meta', '-'], { input: bytes, timeout: 10000 });
  const output = execFileSync('rapper', [
    '-q', '-i', 'rdfxml', '-f', 'scanForRDF=1', '-f', 'noNet=1', '-f', 'noFile=1', '-o', 'ntriples', '-', root,
  ], { input: xml, timeout: 10000, encoding: 'utf8' });
  const triples = output.trim().split(/\r?\n/u);
  if (edited) {
    const defaults = triples.filter(line => line.endsWith('@x-default .'));
    assert.equal(defaults.length, 1);
    assert.ok(defaults[0].endsWith('"' + title + '"@x-default .'));
  }
  return triples.filter(line => line.includes('<' + archive) || line.includes('<' + access)).sort();
}

const trials = [
  ['<r:Description r:about="" ' + profiles + '/>', '', 'a2b', 'ua1'],
  ['<r:Description r:about="">' + pdfa4 + pdfua2 + '</r:Description>', '', 'a4', 'ua2'],
  ['<r:Description r:about=""/>', '<r:Description r:about="#figure">' + pdfa4 + pdfua2 + '</r:Description>'],
  ['<r:Description r:about="" ' + profiles + '/>', '<r:Description r:ID="chart">' + pdfa4 + pdfua2 + '</r:Description>', 'a2b', 'ua1'],
  ['<r:Description r:about=""/>', '<r:Description r:nodeID="figure" ' + profiles + '/>'],
  ['<r:Description r:about=""/>', '<r:Description xml:base="chart.pdf" r:about="">' + pdfa4 + '</r:Description>'],
  ['<r:Description r:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><r:Alt xml:lang="x-default">' +
    '<r:li>Field report</r:li><r:li xml:lang="fr">Le rapport</r:li></r:Alt></dc:title></r:Description>', ''],
];
for (const [document, other, archival, accessible] of trials) {
  const source = await sample(document, other);
  const expected = graph(source);
  const claims = expected.filter(line => line.startsWith('<' + root + '> '));
  const has = (name, part) => claims.includes('<' + root + '> <' + name + 'part> "' + part + '" .');
  assert.equal(has(archive, '4'), archival === 'a4');
  assert.equal(has(archive, '2'), archival === 'a2b');
  assert.equal(has(access, '2'), accessible === 'ua2');
  assert.equal(has(access, '1'), accessible === 'ua1');
  const copy = await writePdfPropertiesCopy(qpdf, source, { title });
  assert.equal(copy.status, 'ready');
  assert.deepEqual(graph(copy.bytes, true), expected);
  const info = execFileSync('pdfinfo', ['-'], { input: copy.bytes, timeout: 10000, encoding: 'utf8' });
  assert.equal(/^Title:\s*(.*)$/mu.exec(info)?.[1], archival === 'a4' ? undefined : title, other);
  const packet = readPdfXmp((await PDFDocument.load(copy.bytes, { updateMetadata: false })).catalog);
  assert.equal(packet.defaultTitle, title);
  assert.equal(declaredProfile(packet, 'archive')?.id, archival, other);
  assert.equal(declaredProfile(packet, 'access')?.id, accessible, other);
}
console.log('Raptor and Poppler verified XMP subjects, PDF profile claims and title edits in ' + trials.length + ' documents.');
