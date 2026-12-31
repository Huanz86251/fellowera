import test from 'node:test';
import assert from 'node:assert/strict';
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { PDFDocument, PDFName } from 'pdf-lib';
import { slideRange, validSlides } from '../src/app/office/formats.js';
import { withinOfficeBatch } from '../src/app/office/batch.js';
import { combinedOfficeName, combineOfficeResults, officeNames, packOfficeResults } from '../src/app/office-results.js';
import { readNativePageBookmarks, writePdfBookmarks } from '../src/pdf/page-extract-outline.js';
import { tagEntries, tagValue } from '../src/pdf/tagged-page-objects.js';
import { joinConvertedPdfs } from '../src/pdf/tagged-pages.js';
import { taggedPagesPdf } from './pdf-tagged-pages-fixture.mjs';

test('caps Office batches at 20 files and 200 decimal MB before packaging', async () => {
  const full = Array.from({ length: 20 }, () => ({ size: 10_000_000 }));
  assert.equal(withinOfficeBatch(full), true);
  for (const files of [[...full.slice(1), { size: 10_000_001 }], [...full, { size: 0 }]]) {
    assert.equal(withinOfficeBatch(files), false);
    for (const action of [combineOfficeResults, packOfficeResults]) {
      await assert.rejects(action(files.map(blob => ({ blob })), new AbortController().signal), RangeError);
    }
  }
});

test('Office retries keep finished filenames and reserve case-equivalent names in the ZIP', () => {
  const pending = name => ({ file: { name } });
  const ready = name => ({ blob: new Blob(), name });
  const rows = [pending('STRASSE.rtf'), ready('Straße.pdf'), pending('Σ.docx'), pending('ς.xlsx')];
  assert.deepEqual(officeNames(rows, false, false), ['STRASSE (2).pdf', 'Straße.pdf', 'Σ.pdf', 'ς (2).pdf']);
});

test('a merged download never reuses a completed document name', () => {
  const ready = name => ({ blob: new Blob(), name });
  assert.equal(combinedOfficeName([ready('plan.pdf'), ready('notes.pdf')]), 'combined.pdf');
  assert.equal(combinedOfficeName([ready('Combined (2).pdf'), ready('COMBINED.pdf')]), 'combined (3).pdf');
});

async function report(label, language) {
  const pdf = await PDFDocument.load(await taggedPagesPdf(label, { language }));
  const target = [pdf.getPage(1).ref, PDFName.of('Fit')];
  writePdfBookmarks(pdf, [
    { id: 1, parentId: null, title: label, destination: [pdf.getPage(0).ref, PDFName.of('Fit')], open: true },
    { id: 2, parentId: 1, title: 'Results', destination: target },
  ]);
  pdf.getPage(0).node.addAnnot(pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [32, 333, 180, 358], Dest: target,
  })));
  return pdf.save();
}

test('a one-pass Office merge retargets bookmarks, internal links and multilingual reading order', async () => {
  const progress = [];
  const reports = [await report('Budget', 'en'), await report('Forecast', 'fr')];
  const files = reports.map((bytes, index) => ({
    arrayBuffer: async () => {
      assert.equal(progress.length, index);
      return bytes;
    },
  }));
  const merged = await PDFDocument.load(await joinConvertedPdfs(files, done => progress.push(done)));
  assert.deepEqual(progress, [1, 2]);
  assert.equal(merged.getPageCount(), 4);
  assert.deepEqual(readNativePageBookmarks(merged).map(({ title, pageNumber, depth }) => [title, pageNumber, depth]), [
    ['Budget', 1, 0], ['Results', 2, 1], ['Forecast', 3, 0], ['Results', 4, 1],
  ]);
  const pages = merged.getPages();
  assert.equal(tagValue(pages[2].node.Annots().lookup(0), 'Dest').get(0), pages[3].ref);
  const root = tagValue(merged.catalog, 'StructTreeRoot');
  const parts = tagEntries(tagValue(root, 'K'), 'K').map(ref => merged.context.lookup(ref));
  assert.deepEqual(parts.map(part => tagValue(part, 'Lang').decodeText()), ['en', 'fr']);
  assert.equal(new Set(pages.map(page => tagValue(page.node, 'StructParents').asNumber())).size, 4);
  assert.equal(tagValue(merged.catalog, 'Lang').decodeText(), 'en');
});

test('the ZIP keeps converted bytes intact and cancellation stops packaging', async () => {
  const bytes = await report('Survey', 'nl');
  const files = [{ name: 'Survey.pdf', blob: new Blob([bytes]) }];
  const zip = await packOfficeResults(files, new AbortController().signal);
  const reader = new ZipReader(new BlobReader(zip));
  try {
    const [file] = await reader.getEntries();
    assert.equal(file.filename, files[0].name);
    assert.deepEqual(await file.getData(new Uint8ArrayWriter()), bytes);
  } finally { await reader.close(); }
  for (const action of [packOfficeResults, combineOfficeResults]) {
    await assert.rejects(action(files, AbortSignal.abort()), { name: 'AbortError' });
  }
});

test('the slide picker and file check agree on order and enforce the actual slide count', () => {
  assert.equal(slideRange('١ ، ２ – ３'), '1,2-3');
  for (const [input, allowed, inDeck] of [
    ['', true, true], ['١،٢', true, true], ['2-1', false, false], ['1,2-3', true, false],
    ['01', false, false], ['２—２', true, true], ['1,,2', false, false],
  ]) {
    assert.equal(validSlides(slideRange(input)), allowed);
    assert.equal(validSlides(slideRange(input), 2), inDeck);
  }
});
