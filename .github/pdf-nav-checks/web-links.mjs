import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { localEngine } from '@embedpdf/engine';
import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { preparePdfAssembly } from '../../src/pdf/tagged-pages.js';

// Break between nibbles as well as between bytes. Encoded spaces are part of the label.
const wrapped = text => PDFHexString.of(Buffer.from(text, 'ascii').toString('hex').replace(/.{7}/gu, '$& \t\r\n'));

async function source(host) {
  const pdf = await PDFDocument.create();
  const { catalog, context } = pdf;
  const page = pdf.addPage([300, 400]);
  const base = 'https://' + host + '.example.invalid/project/notes/';
  const field = (key, text) => argv[3] === key ? wrapped(text) : PDFString.of(text);
  catalog.set(PDFName.of('URI'), context.obj({ Base: field('Base', base) }));
  const paths = ['../maps/east%20wing.pdf#page=3', '?sheet=21', '#part-3', 'https://reference.example.invalid/index?q=sample(4'];
  const root = context.nextRef();
  const entries = paths.map(() => context.nextRef());
  paths.forEach((path, index) => context.assign(entries[index], context.obj({
    Title: field('labels', host + ' guide ' + index), Parent: root, Prev: entries[index - 1], Next: entries[index + 1],
    A: { S: 'URI', URI: path.includes('(') ? wrapped(path) : field('URI', path) },
  })));
  context.assign(root, context.obj({ Type: 'Outlines', First: entries[0], Last: entries.at(-1), Count: entries.length }));
  catalog.set(PDFName.of('Outlines'), root);
  for (const [label, path, y] of [
    ['Route map', '../maps/east%20wing.pdf#page=3', 300],
    ['Site index', 'https://reference.example.invalid/index', 240],
  ]) {
    page.drawText(label, { x: 30, y, size: 14 });
    page.node.addAnnot(context.register(context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [28, y - 4, 162, y + 16], Border: [0, 0, 0],
      NM: field('labels', host + '-' + y), Contents: field('labels', label), A: { S: 'URI', URI: field('URI', path) },
    })));
  }
  const bytes = await pdf.save({ useObjectStreams: false });
  await writeFile(join(argv[2], host + '.pdf'), bytes);
  return new File([bytes], host + '.pdf', { type: 'application/pdf' });
}

const files = await Promise.all(['north', 'south'].map(source));
const seed = await PDFDocument.create();
seed.addPage();
const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
try {
  const doc = await engine.open({ kind: 'bytes', bytes: await seed.save() });
  try {
    const { pages } = await doc.pages.list();
    const ops = await Promise.all(files.map(async file => ({
      type: 'pages.insert', source: new Uint8Array(await file.arrayBuffer()), position: 'end',
    })));
    await doc.apply({ ops });
    await doc.pages.delete([pages[0].ref]);
    const native = await doc.download({ mode: 'rewrite' });
    const definitions = files.map((file, to) => ({ file, mapping: [{ from: 1, to }], keepTags: false }));
    const result = await preparePdfAssembly(native, definitions, { bookmarkMode: 'group', keepOpening: false });
    assert.equal(result.skippedLinks, 0);
    await writeFile(join(argv[2], 'combined.pdf'), result.bytes);
  } finally { await doc.close(); }
} finally { await engine.destroy(); }
