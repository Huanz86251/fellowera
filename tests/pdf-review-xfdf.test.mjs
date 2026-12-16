import assert from 'node:assert/strict';
import test from 'node:test';
import { planReviewImport, reviewBundle, sameReviewPlacement, selectedReviewImports } from '../src/pdf/review-exchange.js';
import { createReviewXfdf, parseReviewXfdf, readReviewXfdf, reviewDate, reviewSourceDiffers } from '../src/pdf/review-xfdf.js';
import { externalXfdf } from './pdf-review-exchange-fixture.mjs';

const layout = [{
  ref: { kind: 'objectNumber', objectNumber: 3 }, index: 0, size: { width: 410, height: 540 },
  pdfCropBox: { left: 39, bottom: 75, right: 449, top: 615 }, rotation: 90,
}];

test('reads portable XML notes and timestamps without treating rich text or references as executable', async () => {
  const text = externalXfdf('<text page="0" rect="61,90,81,110" name="北区" title="赵&amp;陈" creationdate="D:20240423152213+05\'00\'">' +
    '<contents-richtext><body xmlns="http://www.w3.org/1999/xhtml"><p>旧站</p><p>下一行<script>skipped()</script></p></body></contents-richtext></text>');
  const source = Uint8Array.from([255, 254, ...Buffer.from(text, 'utf16le')]);
  const file = await readReviewXfdf(new Blob([source]));
  assert.equal(file.file, 'Shift report.pdf');
  assert.equal(file.rows[0].properties.title, '赵&陈');
  assert.equal(file.rows[0].rich, '旧站\n下一行');
  assert.equal(reviewDate(file.rows[0].properties.creationdate), '2024-04-23T10:22:13.000Z');
  assert.throws(() => parseReviewXfdf('<!DOCTYPE xfdf SYSTEM "https://example.invalid/notes.dtd">' + text), /document type/);
});

test('derives native unrotated crop geometry and groups selected dependencies with existing reply targets', () => {
  const notes = parseReviewXfdf(externalXfdf(
    '<highlight page="0" rect="125,198,215,215" coords="125,215,215,215,125,198,215,198" name="new"><contents>核对</contents></highlight>' +
    '<text page="0" rect="125,198,145,218" name="child" inreplyto="new"><contents>New child</contents></text>' +
    '<text page="0" rect="125,198,145,218" name="existing-reply" inreplyto="existing"><contents>Continue</contents></text>')).rows;
  const page = layout[0].ref;
  const existing = [{ ref: { kind: 'objectNumber', page, objectNumber: 45 }, page, nm: 'existing', subtype: 'text' }];
  const planned = planReviewImport(notes, layout, existing);
  assert.deepEqual(planned[0].native.quadPoints[0].upperLeft, { x: 86, y: 400 });
  assert.deepEqual(planned[0].box, { x: 86, y: 400, width: 90, height: 17 });
  assert.deepEqual(selectedReviewImports(planned, new Set([0])).map(({ name }) => name), ['existing-reply']);
  const { bundle, links } = reviewBundle(planned, layout);
  assert.deepEqual(bundle.items[1].data.reply.to, bundle.items[0].data.ref);
  assert.deepEqual(links[0].to, existing[0].ref);
  assert.equal(bundle.items[2].data.noView, true);
});

test('keeps unsupported, out-of-view and ambiguous identities out of the selected batch', () => {
  const items = parseReviewXfdf(externalXfdf(
    '<text page="0" rect="50,90,70,110" name="same"><contents>First</contents></text>' +
    '<text page="0" rect="50,90,70,110" name="same"><contents>Second</contents></text>' +
    '<text page="0" rect="50,90,70,110" inreplyto="same"/>' +
    '<text page="0" rect="50,90,70,110" name="a" inreplyto="b"/><text page="0" rect="50,90,70,110" name="b" inreplyto="a"/>' +
    '<text page="0" rect="2,3,9,12"/><text page="5" rect="56,95,73,118"/>' +
    '<link page="0" rect="50,90,70,110"/><foreign:text xmlns:foreign="urn:example" page="0" rect="50,90,70,110"/>')).rows;
  const plan = planReviewImport(items, layout, []);
  assert.deepEqual(plan.map(({ status }) => status),
    ['conflict', 'repeated', 'parent', 'parent', 'parent', 'outside', 'page', 'unsupported', 'unsupported']);
  assert.deepEqual(selectedReviewImports(plan, new Set()), []);
});

test('keeps replies off a same-name drawing mark with a different explicit fill', () => {
  const page = layout[0].ref;
  const draw = (name, contents, fill, x) => '<square page="0" name="' + name + '" ' +
    'rect="' + x + ',250,' + (x + 50) + ',300" ' + (fill ? 'interiorcolor="' + fill + '"' : '') +
    '><contents>' + contents + '</contents></square>';
  const reply = (name, parent) => '<text page="0" rect="82,265,100,283" name="' + name + '" inreplyto="' + parent + '"/>';
  const existing = [
    { ...planReviewImport(parseReviewXfdf(externalXfdf(draw('flange', 'Upper flange', '#e52619', 68))).rows, layout, [])[0].native,
      ref: { kind: 'objectNumber', page, objectNumber: 20 } },
    { ...planReviewImport(parseReviewXfdf(externalXfdf(draw('gauge', 'Second gauge', '#1933e5', 156))).rows, layout, [])[0].native,
      ref: { kind: 'objectNumber', page, objectNumber: 21 } },
  ];
  const rows = parseReviewXfdf(externalXfdf(
    draw('flange', 'Upper flange', '#26cc33', 68) + reply('green-reply', 'flange') +
    draw('gauge', 'Second gauge', '#1933E5', 156) + reply('gauge-reply', 'gauge'))).rows;
  const plan = planReviewImport(rows, layout, existing);
  assert.deepEqual(plan.map(({ status }) => status), ['conflict', 'parent', 'duplicate', 'ready']);
  const selected = selectedReviewImports(plan, new Set());
  assert.deepEqual(selected.map(({ name }) => name), ['gauge-reply']);
  assert.deepEqual(reviewBundle(selected, layout).links.map(({ to }) => to), [existing[1].ref]);

  const legacy = parseReviewXfdf(externalXfdf(draw('flange', 'Upper flange', '', 68) + reply('legacy-reply', 'flange'))).rows;
  assert.deepEqual(planReviewImport(legacy, layout, existing).map(({ status }) => status), ['duplicate', 'ready']);
});

test('exports only portable author text, local name, numeric positions and thread IDs', async () => {
  const documentId = 'c16624c71685bb023ffda548658cb516';
  const revisionId = '684b343f4641b7462cccee59bdaff1b5';
  const blob = createReviewXfdf({ filename: 'D:\\private\\示例.pdf', documentId, revisionId: revisionId.toUpperCase(), rows: [
    { page: 0, rect: '61,92,81,112', kind: 'text', name: 'root', title: '"张 & 李"', contents: 'Line 1\n2 < 3 & 4',
      createdAt: '2024-04-23T10:22:13Z' },
    { page: 0, rect: '61,92,81,112', kind: 'text', name: 'reply', inreplyto: 'root', contents: '完成' },
  ] });
  const text = await blob.text();
  assert.ok(!text.includes('private'));
  const decoded = parseReviewXfdf(text);
  assert.equal(decoded.documentId, documentId);
  assert.equal(decoded.revisionId, revisionId);
  assert.equal(decoded.placementNeedsReview, false);
  assert.equal(decoded.file, '示例.pdf');
  assert.equal(decoded.rows[0].contents, 'Line 1\n2 < 3 & 4');
  assert.equal(decoded.rows[1].properties.inreplyto, 'root');
  assert.equal(decoded.rows[0].properties.creationdate, 'D:20240423102213Z');
});

test('requires placement confirmation for known PDF identifier differences and preserves legacy XFDF without a revision', () => {
  const first = 'c16624c71685bb023ffda548658cb516';
  const changed = '684b343f4641b7462cccee59bdaff1b5';
  const mark = '<text page="0" rect="61,92,81,112"><contents>Review method</contents></text>';
  const original = parseReviewXfdf(externalXfdf(mark, first.toUpperCase(), first.toUpperCase()));
  assert.equal(original.documentId, first);
  assert.equal(original.revisionId, first);
  assert.equal(reviewSourceDiffers(original, first, null), false);
  assert.equal(reviewSourceDiffers(original, first, changed), true);
  const revised = parseReviewXfdf(externalXfdf(mark, first, changed));
  assert.equal(reviewSourceDiffers(revised, first, null), true);
  assert.equal(reviewSourceDiffers(revised, first.toUpperCase(), changed.toUpperCase()), false);
  assert.equal(reviewSourceDiffers(revised, changed, changed), true);
  for (const [known, revision] of [[first, ''], [first, 'not a PDF ID'], ['', '']]) {
    const legacy = parseReviewXfdf(externalXfdf(mark, known, revision));
    assert.equal(legacy.revisionId, null);
    assert.equal(legacy.placementNeedsReview, false);
    assert.equal(reviewSourceDiffers(legacy, first, changed), false);
  }
});

test('marks an XFDF exported from unverified placement without writing a stale PDF identifier', async () => {
  const filename = 'Edited report.pdf';
  const documentId = 'c16624c71685bb023ffda548658cb516';
  const rows = [{ page: 0, kind: 'text', rect: '61,92,81,112', contents: 'Check the result' }];
  const exported = await createReviewXfdf({ filename, documentId, placementNeedsReview: true, rows }).text();
  const marker = '<?fellowera-review-placement check?>';
  assert.match(exported, /^<\?xml[^>]+>\n<\?fellowera-review-placement check\?>\n<xfdf /u);
  assert.doesNotMatch(exported, /<ids/u);
  const actual = await readReviewXfdf(new Blob([exported]));
  assert.equal(actual.placementNeedsReview, true);
  assert.equal(actual.documentId, null);
  assert.equal(actual.revisionId, null);
  assert.equal(actual.rows[0].contents, 'Check the result');
  assert.equal(parseReviewXfdf(exported.replace(marker, '')).placementNeedsReview, false);
  assert.equal(parseReviewXfdf(exported.replace(marker, '').replace('<annots>', '<annots>' + marker)).placementNeedsReview, false);
});

test('compares native page references and full placement geometry at a physical index', () => {
  const page = { ...layout[0], userUnit: 1 };
  assert.equal(sameReviewPlacement(page, { ...page, label: 'Different label', tabOrder: 'structure' }), true);
  for (const change of [{ index: 1 }, { ref: { kind: 'objectNumber', objectNumber: 10 } }, { rotation: 0 },
    { userUnit: 2 }, { size: { ...page.size, width: 409 } }, { pdfCropBox: { ...page.pdfCropBox, left: 40 } },
    { pdfCropBox: { ...page.pdfCropBox, right: 450 } }, { pdfCropBox: null }]) {
    assert.equal(sameReviewPlacement(page, { ...page, ...change }), false);
  }
  assert.equal(sameReviewPlacement(null, page), false);
});

test('keeps replacement intents, rotated caret geometry and the native group through XFDF', async () => {
  const blob = createReviewXfdf({ filename: 'Review.pdf', rows: [
    { page: 0, kind: 'caret', rect: '215,198,228,211', name: 'suggestion', IT: 'Replace', rotation: 270, contents: '更新后的文字' },
    { page: 0, kind: 'strikeout', rect: '125,198,215,215', coords: '125,215,215,215,125,198,215,198',
      name: 'original', inreplyto: 'suggestion', replytype: 'Group', IT: 'StrikeOutTextEdit', contents: '原文' },
  ] });
  const plan = planReviewImport(parseReviewXfdf(await blob.text()).rows, layout, []);
  assert.deepEqual(plan.map(({ status }) => status), ['ready', 'ready']);
  assert.equal(plan[0].native.intent, 'replace');
  assert.equal(plan[0].native.rotation, 270);
  assert.equal(plan[1].native.intent, 'strikeout-text-edit');
  const { bundle } = reviewBundle(plan, layout);
  assert.deepEqual(bundle.items[1].data.reply, { to: bundle.items[0].data.ref, type: 'group' });
  assert.equal(bundle.items[1].data.contents, '原文');
});
