import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { linkGeometryTask, nativeQuadLinks } from '../src/pdf/link-geometry.js';
import { authoredLinkHref, pdfLinkHref } from '../src/pdf/pdf-link-url.js';
import { canChangePdfLink, createPageLink, linkDestinationPage, matchPdfLinks, previewLinkKind,
  projectPdfLinks, textLinkAreas } from '../src/pdf/pdf-links.js';
import { linkRectangles } from '../src/pdf/viewport.js';
import { linkFixture } from './pdf-links-fixture.mjs';

const ref = (objectNumber) => ({ kind: 'objectNumber', objectNumber });
const paper = (id, index, label) => ({ ref: ref(id), index, label, size: { width: 500, height: 600 } });

test('validates authored website, email and phone targets and keeps ordinary imported URL encoding', () => {
  assert.equal(authoredLinkHref('website', '  示例.测试/维护  '), 'https://xn--fsq092h.xn--0zwm56d/%E7%BB%B4%E6%8A%A4');
  assert.equal(authoredLinkHref('website', 'http://localhost:8080/path?q=a#section'), 'http://localhost:8080/path?q=a#section');
  assert.equal(authoredLinkHref('website', 'https://user:pass@example.test/'), undefined);
  assert.equal(authoredLinkHref('email', 'reader+case@example.test'), 'mailto:reader+case@example.test');
  assert.equal(authoredLinkHref('email', 'reader@example.test?bcc=someone'), undefined);
  assert.equal(authoredLinkHref('phone', '+86 (10) 5555-0100'), 'tel:+861055550100');
  assert.equal(pdfLinkHref('mailto:reader@example.test?subject=Inspect%20valve'), 'mailto:reader@example.test?subject=Inspect%20valve');
  assert.equal(pdfLinkHref('mailto:reader@example.test?subject=%0d%0a'), undefined);
  assert.equal(pdfLinkHref('https://example.test/?q=%0A'), 'https://example.test/?q=%0A');
  assert.equal(pdfLinkHref('file:///inspection.pdf'), undefined);
  assert.equal(pdfLinkHref('https://'), undefined);
  assert.equal(previewLinkKind({ kind: 'uri', uri: 'tel:+861055550100' }), 'phone');
  assert.equal(previewLinkKind({ kind: 'named', name: 'NextPage' }), '');
});

test('uses durable page references and bounds native destination anchors', () => {
  const original = paper(14, 1, 'Plan A');
  const pages = [paper(14, 0, 'Overview'), paper(11, 1, 'Plan A')];
  const fit = createPageLink(original);
  assert.deepEqual(fit.destination, { kind: 'fit', page: original.ref });
  assert.equal(linkDestinationPage(fit, pages), pages[0]);
  const point = createPageLink(original, { x: -25, y: 610 }, 1.25);
  assert.deepEqual(point.destination, { kind: 'xyz', page: original.ref, x: 0, y: 600, zoom: 1.25 });
  assert.equal(createPageLink(original, { x: Infinity, y: 20 }, 1), undefined);
  assert.equal(createPageLink(original, { x: 201, y: 84 }, 0).destination.zoom, null);
});

test('indexes project links with source and target labels across reordered pages', () => {
  const source = paper(10, 1, 'Brief');
  const destination = paper(11, 0, 'Project 甲');
  const annex = paper(12, 2, 'Appendix');
  const first = { subtype: 'link', page: source.ref, ref: { ...ref(20), page: source.ref }, contents: '安全 Valve',
    target: createPageLink(destination), readOnly: false };
  const second = { subtype: 'link', page: annex.ref, ref: { ...ref(21), page: annex.ref }, locked: true,
    target: { kind: 'uri', uri: 'https://example.test/' } };
  const rows = projectPdfLinks([second, { subtype: 'text' }, first], [destination, source, annex]);
  assert.deepEqual(rows.map(({ source }) => source.label), ['Brief', 'Appendix']);
  assert.deepEqual(matchPdfLinks(rows, 'Ｖａｌｖｅ project 甲'), [rows[0]]);
  assert.deepEqual(matchPdfLinks(rows, 'example.test appendix'), [rows[1]]);
  assert.equal(canChangePdfLink(first), true);
  assert.equal(canChangePdfLink(second), false);
});

test('keeps separate text lines and clips imported geometry to the visible page', () => {
  const rect = { x: -6, y: 44, width: 50, height: 12 };
  const segments = [{ rect }, { rect: { ...rect } }, { rect: { x: 26, y: 86, width: 60, height: 17 } },
    { rect: { x: 494, y: 584, width: 50, height: 50 } }, { rect: { x: -60, y: 400, width: 10, height: 14 } }];
  assert.deepEqual(textLinkAreas(segments, paper(15, 0)), [
    { x: 0, y: 44, width: 44, height: 12 }, { x: 26, y: 86, width: 60, height: 17 },
    { x: 494, y: 584, width: 6, height: 16 },
  ]);
});

test('moves both native quads with the outline without changing the named target', async () => {
  const file = new Blob([await linkFixture()]);
  const release = await linkGeometryTask('inspect', { file });
  assert.equal(release.keys.length, 1);
  const previous = [170, 220, 410, 255];
  const next = [190, 260, 430, 330];
  const change = { file, key: release.keys[0], index: 1, previous, next };
  const { bytes } = await linkGeometryTask('move', change);
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const name = PDFName.of;
  assert.deepEqual(nativeQuadLinks(pdf), release.keys);
  const link = pdf.getPage(1).node.Annots().lookup(0, PDFDict);
  const rect = link.lookup(name('Rect'), PDFArray).asArray().map((value) => value.asNumber());
  const points = link.lookup(name('QuadPoints'), PDFArray).asArray().map((value) => value.asNumber());
  assert.deepEqual(rect, next);
  assert.deepEqual(linkRectangles(rect, new Float32Array(points)), [[190, 308, 370, 330], [200, 260, 430, 284]]);
  assert.equal(link.lookup(name('Dest')).decodeText(), 'maintenance-appendix');
  await assert.rejects(linkGeometryTask('move', { ...change, previous: [180, 220, 410, 255] }), /unsupported coordinates/);
});
