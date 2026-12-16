import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef, PDFString } from 'pdf-lib';
import { affineBounds, affinePoint, composeAffine, inverseAffine } from '../src/pdf/affine.js';
import { nativeScanControl as source, taggedScanControl } from './pdf-scan-fixture.mjs';
import { contentText, pageContentStreams } from '../src/pdf/content-stream.js';
import { collectPreflightFigures } from '../src/pdf/preflight-figures.js';
import { inspectScanCorrection, scanCorrectionMatrix, straightenPdf } from '../src/pdf/scan-correction.js';

const name = PDFName.of;
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, a + ' != ' + b);

test('straightening keeps every original corner inside the paper at portrait and landscape crops', () => {
  for (const crop of [{ x: 17, y: 23, width: 610, height: 450 }, { x: -12, y: 31, width: 450, height: 610 }]) {
    for (const angle of [-15, -3.2, 0, 2.4, 15]) {
      const matrix = scanCorrectionMatrix(crop, angle);
      const center = [crop.x + crop.width / 2, crop.y + crop.height / 2];
      affinePoint(matrix, center).forEach((value, i) => close(value, center[i]));
      const transformed = affineBounds(matrix, [crop.x, crop.y, crop.x + crop.width, crop.y + crop.height]);
      assert.ok(transformed[0] >= crop.x - 1e-7 && transformed[1] >= crop.y - 1e-7);
      assert.ok(transformed[2] <= crop.x + crop.width + 1e-7 && transformed[3] <= crop.y + crop.height + 1e-7);
      composeAffine(matrix, inverseAffine(matrix)).forEach((value, i) => close(value, [1, 0, 0, 1, 0, 0][i]));
    }
    const clipped = scanCorrectionMatrix(crop, 12, false);
    close(Math.hypot(clipped[0], clipped[1]), 1);
  }
  assert.throws(() => scanCorrectionMatrix({ x: 0, y: 0, width: 10, height: 20 }, 15.1));
});


test('straightening rotates original content, link geometry, mark appearances and destinations while retaining a live field elsewhere', async () => {
  const bytes = await source();
  const before = await PDFDocument.load(bytes);
  const scan = await inspectScanCorrection(bytes);
  assert.equal(scan.pages[0].issue, null);
  assert.equal(scan.pages[1].issue, 'fillable-fields');
  const progress = [];
  const result = await straightenPdf(bytes, { angles: [[1, -3.2]] }, (update) => progress.push(update));
  assert.deepEqual(progress, [{ phase: 'apply', done: 0, total: 1 }, { phase: 'apply', done: 1, total: 1 }, { phase: 'write' }]);
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.changed, [1]);
  const after = await PDFDocument.load(result.bytes);
  assert.equal(after.getTitle(), before.getTitle());
  assert.equal(after.getForm().getTextField('Tracking ID').getText(), 'KEEP-041');
  const page = after.getPage(0), control = before.getPage(0);
  assert.deepEqual(page.getCropBox(), control.getCropBox());
  assert.equal(page.getRotation().angle, 90);
  assert.equal(page.node.lookup(name('UserUnit')).asNumber(), 1.2);
  assert.ok(contentText(pageContentStreams(page)).includes(contentText(pageContentStreams(control))));
  assert.equal(contentText(pageContentStreams(after.getPage(1))), contentText(pageContentStreams(before.getPage(1))));
  const matrix = scanCorrectionMatrix(control.getCropBox(), -3.2);
  const annots = page.node.Annots().asArray().map((ref) => after.context.lookup(ref));
  assert.ok(annots[0].lookup(name('AP')).lookup(name('N')).dict.lookup(name('Resources')) instanceof PDFDict);
  assert.equal(annots[0].lookup(name('Contents')).decodeText(), 'Keep the review discussion');
  const quad = annots[1].lookup(name('QuadPoints')).asArray().map((value) => value.asNumber());
  assert.equal(quad.length, 8);
  affinePoint(matrix, [50, 80]).forEach((value, i) => close(quad[i], value));
  assert.ok((quad[2] - quad[0]) * (quad[5] - quad[1]) - (quad[3] - quad[1]) * (quad[4] - quad[0]) > 0);
  assert.equal(annots[1].lookup(name('A')).lookup(name('URI')).decodeText(), 'https://example.com/scan');
  assert.ok(annots[2].lookup(name('AP')).lookup(name('N')));
  const destination = after.catalog.lookup(name('Dests')).lookup(name('Reference'));
  affinePoint(matrix, [100, 200]).forEach((value, i) => close(destination.lookup(i + 2).asNumber(), value));
  assert.ok(after.catalog.lookup(name('Names')).lookup(name('EmbeddedFiles')));
});

test('straightening keeps zero-angle bytes and refuses changing widgets, shared marks and signed files', async () => {
  const bytes = await source();
  const unchanged = await straightenPdf(bytes, { angles: [[1, 0], [2, 0]] });
  assert.equal(unchanged.status, 'same');
  assert.deepEqual(unchanged.bytes, bytes);
  await assert.rejects(() => straightenPdf(bytes, { angles: [[2, 1]] }), /fillable-fields/);
  await assert.rejects(() => straightenPdf(bytes, { angles: [[1, 1], [1, 2]] }), /range/);
  await assert.rejects(() => straightenPdf(bytes, { angles: [[1, NaN]] }), /valid page/);
  const shared = await PDFDocument.load(bytes);
  shared.getPage(1).node.set(name('Annots'), shared.context.obj([shared.getPage(0).node.Annots().get(0)]));
  const duplicated = await shared.save({ updateFieldAppearances: false });
  assert.equal((await inspectScanCorrection(duplicated)).pages[0].issue, 'shared-annotation');
  await assert.rejects(() => straightenPdf(duplicated, { angles: [[1, 1]] }), /shared-annotation/);
  shared.catalog.set(name('Perms'), shared.context.obj({ DocMDP: shared.context.obj({ ByteRange: [0, 1, 2, 3] }) }));
  assert.equal((await straightenPdf(await shared.save(), { angles: [[1, 1]] })).status, 'signed');
});

test('straightening preserves indirect stream references for single and shared array page contents', async () => {
  for (const storage of ['single', 'array', 'indirect-array']) {
    const pdf = await PDFDocument.create();
    const first = pdf.addPage([612, 792]), second = pdf.addPage([612, 792]);
    first.drawText('Visible in strict PDF readers', { x: 60, y: 700 });
    const stream = first.node.Contents().get(0);
    const contents = storage === 'single' ? stream : pdf.context.obj([stream]);
    const original = storage === 'indirect-array' ? pdf.context.register(contents) : contents;
    first.node.set(name('Contents'), original);
    second.node.set(name('Contents'), original);
    const bytes = await pdf.save();
    const result = await straightenPdf(bytes, { angles: [[1, 2]] });
    const after = await PDFDocument.load(result.bytes);
    const entries = after.getPage(0).node.Contents();
    assert.ok(entries instanceof PDFArray);
    assert.ok(entries.asArray().every((entry) => entry instanceof PDFRef));
    assert.equal(entries.size(), 3);
    const before = await PDFDocument.load(bytes);
    assert.equal(contentText(pageContentStreams(after.getPage(1))), contentText(pageContentStreams(before.getPage(1))));
    assert.ok(contentText(pageContentStreams(after.getPage(0))).includes('BT'));
  }
});

test('straightening projects the selected figure layout and retains the original reading associations', async () => {
  const bytes = await taggedScanControl();
  const before = await PDFDocument.load(bytes, { updateMetadata: false });
  const angle = -12;
  const result = await straightenPdf(bytes, { angles: [[1, angle]] });
  assert.deepEqual([result.status, result.changed], ['ready', [1]]);
  const after = await PDFDocument.load(result.bytes, { updateMetadata: false });
  const pages = after.getPages();
  assert.deepEqual(pages.map(({ ref }) => ref.tag), before.getPages().map(({ ref }) => ref.tag));
  assert.equal(after.getForm().getTextField('Tracking ID').getText(), 'S-0072');
  const get = (dict, key) => dict.lookup(name(key));
  const oldRoot = get(before.catalog, 'StructTreeRoot');
  const root = get(after.catalog, 'StructTreeRoot');
  const document = get(root, 'K').lookup(0);
  const figures = get(document, 'K');
  const oldFigures = get(get(oldRoot, 'K').lookup(0), 'K');
  const classes = get(root, 'ClassMap');
  const originalBox = [40, 482, 64, 508];
  const matrix = scanCorrectionMatrix(before.getPage(0).getCropBox(), angle);
  const projected = affineBounds(matrix, originalBox);
  const geometry = (layout) => get(layout, 'BBox').asArray().map((point) => point.asNumber());
  const first = figures.lookup(0), second = figures.lookup(1);
  assert.notEqual(first.get(name('C')), second.get(name('C')));
  assert.equal(second.get(name('C')), name('MarkerBound'));
  geometry(get(first, 'A')).forEach((value, index) => close(value, projected[index]));
  geometry(classes.lookup(first.get(name('C')))).forEach((value, index) => close(value, projected[index]));
  assert.deepEqual(geometry(get(second, 'A')), originalBox);
  assert.deepEqual(geometry(get(classes, 'MarkerBound')), originalBox);
  assert.equal(root.get(name('ParentTree')).tag, oldRoot.get(name('ParentTree')).tag);
  const parents = get(get(root, 'ParentTree'), 'Nums');
  for (let index = 0; index < 2; index++) {
    const figure = figures.lookup(index);
    assert.equal(figures.get(index).tag, oldFigures.get(index).tag);
    assert.equal(figure.get(name('Pg')).tag, pages[index].ref.tag);
    assert.equal(figure.get(name('P')).tag, get(root, 'K').get(0).tag);
    assert.equal(get(figure, 'K').asNumber(), 0);
    assert.equal(get(pages[index].node, 'StructParents').asNumber(), index);
    assert.equal(parents.lookup(index * 2 + 1).get(0).tag, figures.get(index).tag);
  }
  const review = collectPreflightFigures(after, pages, { reviewPages: new Set([1, 2]) });
  assert.equal(review.records[0].editable, true);
  review.records[0].bounds.forEach((value, index) => close(value, projected[index]));
  assert.deepEqual(review.records[1].bounds, originalBox);
  assert.equal(review.records[1].description, 'Control pressure indicator');
});
