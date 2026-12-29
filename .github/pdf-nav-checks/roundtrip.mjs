import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { argv, stdout } from 'node:process';
import { PDFDocument } from 'pdf-lib';
import { inspectPageLabelFile, preparePageLabelFile } from '../../src/pdf/page-label-file.js';
import { editPageLabelRange, formatPageLabel, pageLabelAt } from '../../src/pdf/pdf-page-labels.js';
import { preparePageExtraction } from '../../src/pdf/tagged-pages.js';

const file = new File([readFileSync(0)], 'navigation.pdf', { type: 'application/pdf' });
const original = await inspectPageLabelFile(file);
assert.equal(original.status, 'ready');
const preview = Array.from({ length: original.total }, (_, i) =>
  formatPageLabel(pageLabelAt(original.sections, i + 1), i + 1));
const edit = editPageLabelRange(original.sections, original.total, {
  first: 8, last: 9, style: 'lowerLetters', prefix: 'Bölüm ', start: 52,
});
assert.equal(edit.error, undefined);
const edited = await preparePageLabelFile({ file, sections: edit.sections, signal: AbortSignal.timeout(10000) });
assert.equal(edited.status, 'ready');

// Supply detached physical pages, as the native copy stage does before navigation is restored.
const indices = argv.slice(2).map(Number);
const input = await PDFDocument.load(edited.bytes, { updateMetadata: false });
const copy = await PDFDocument.create();
for (const page of await copy.copyPages(input, indices.map((index) => index - 1))) copy.addPage(page);
const detached = await copy.save();
const options = { source: new Blob([edited.bytes]), indices, keepTags: false };
const selected = await preparePageExtraction(detached, { ...options, keepBookmarks: true });
const plain = await preparePageExtraction(detached, { ...options, keepBookmarks: false });
assert.equal(selected.bookmarks, 3);
assert.equal(plain.bookmarks, 0);

const encode = ({ bytes }) => Buffer.from(bytes).toString('base64');
stdout.write(JSON.stringify({ preview, edited: encode(edited), selected: encode(selected), plain: encode(plain) }));
