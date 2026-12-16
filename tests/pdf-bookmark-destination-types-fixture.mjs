import { PDFDocument, PDFName } from 'pdf-lib';
import { outlineObjects } from '../src/pdf/page-extract-outline.js';
import { pageDeletionBookmarksPdf } from './pdf-page-delete-links-fixture.mjs';

const name = PDFName.of;

export async function typedBookmarkDestinationsPdf() {
  const pdf = await PDFDocument.load(await pageDeletionBookmarksPdf(), { updateMetadata: false });
  const { context, catalog } = pdf;
  const items = new Map([...outlineObjects(pdf)].map(({ node }) => [node.lookup(name('Title')).decodeText(), node]));
  const chain = items.get('Chained bookmark');
  const action = context.register(chain.lookup(name('A')));
  chain.set(name('A'), action);
  items.get('Removed action').set(name('A'), action);
  const stamp = new Date('2026-05-15T09:00:00Z');
  await pdf.attach(Uint8Array.from([30, 6, 25, 55]), 'operation-log.bin', { creationDate: stamp, modificationDate: stamp });
  await pdf.flush();

  const names = catalog.lookup(name('Names'));
  names.set(name('Dests'), context.register(names.lookup(name('Dests'))));
  catalog.set(name('Names'), context.register(names));
  catalog.set(name('Dests'), context.register(catalog.lookup(name('Dests'))));
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
