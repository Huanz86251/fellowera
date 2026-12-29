import assert from 'node:assert/strict';
import test from 'node:test';
import { localEngine } from '@embedpdf/engine';
import { drawObject, PDFDocument, PDFHexString, PDFName, PDFNull, PDFString } from 'pdf-lib';
import { contentText, pageContentStreams } from '../src/pdf/content-stream.js';
import { readNativePageDestination } from '../src/pdf/page-extract-links.js';
import { readNativePageBookmarks } from '../src/pdf/page-extract-outline.js';
import { replacePdfPages } from '../src/pdf/page-replacement.js';
import { decodePdfTextString, pdfTreePairs } from '../src/pdf/pdf-object-graph.js';
import { annotationEntries, structureParentEntries, tagEntries, tagValue } from '../src/pdf/tagged-page-objects.js';
import { replacementArtworkPdf, replacementLinkLabel, replacementLinkValue, replacementTaggedLinkFixture,
  replacementTargetPdf } from './pdf-page-replacement-fixture.mjs';
import { taggedPagesPdf } from './pdf-tagged-pages-fixture.mjs';

const name = PDFName.of;
const donor = (bytes, total, numbers, keepTags = false) => ({ file: new File([bytes], 'Revision.pdf'), total, numbers, keepTags });
const forms = (page) => tagValue(page.node.Resources(), 'XObject');
const artwork = (page) => tagValue(forms(page), 'Replacement');

test('replaces page artwork in place across a reverse source range and retains native navigation', async () => {
  const target = await replacementTargetPdf();
  const source = await replacementArtworkPdf();
  const original = await PDFDocument.load(target);
  const { bytes } = await replacePdfPages(target, { targets: [1, 4], sources: [donor(source, 2, [2, 1])] });
  const output = await PDFDocument.load(bytes);
  const before = original.getPages(), after = output.getPages();
  assert.deepEqual(after.map(({ ref }) => ref.tag), before.map(({ ref }) => ref.tag));
  for (const index of [1, 4]) {
    assert.deepEqual(after[index].getMediaBox(), before[index].getMediaBox());
    assert.deepEqual(after[index].getCropBox(), before[index].getCropBox());
    assert.deepEqual(after[index].getRotation(), before[index].getRotation());
    assert.deepEqual(annotationEntries(after[index]).map(({ ref, key }) => [ref.tag, key]),
      annotationEntries(before[index]).map(({ ref, key }) => [ref.tag, key]));
    assert.match(contentText(pageContentStreams(after[index])), / cm[\s\S]+ re\s+W\s+n/);
  }
  assert.match(contentText(pageContentStreams(after[4])), /-20 24 370 240 re/);
  assert.match(contentText(pageContentStreams(after[1])), /417070726F766564/i);
  assert.equal(output.getForm().getTextField('Customer number').getText(), 'REF-000034');
  assert.equal(output.getForm().getFields().length, original.getForm().getFields().length);
  assert.equal(output.catalog.get(name('Outlines')).tag, original.catalog.get(name('Outlines')).tag);
  assert.equal(output.catalog.lookup(name('Dests')).lookup(name('project-checks')).get(0), after[4].ref);
  assert.equal(annotationEntries(after[0]).at(-1).dict.lookup(name('Dest')).get(0), after[1].ref);
  assert.equal(contentText(pageContentStreams(after[2])), contentText(pageContentStreams(before[2])));
});

test('retains destination annotation tags and rebinds donor text and nested figure tags', async () => {
  const input = await taggedPagesPdf('Original');
  const approved = await taggedPagesPdf('Approved', { language: 'fr-CA' });
  const { bytes, taggedPages } = await replacePdfPages(input, { targets: [1], sources: [donor(approved, 2, [2], true)] });
  const output = await PDFDocument.load(bytes);
  const [first, second] = output.getPages();
  const root = tagValue(output.catalog, 'StructTreeRoot');
  const tree = output.context.lookup(tagEntries(root, 'K')[0]);
  const sections = tagEntries(tree, 'K').map((ref) => output.context.lookup(ref));
  assert.equal(sections.length, 3);
  assert.equal(tagValue(first.node, 'StructParents').asNumber(), 0);
  const records = new Map(pdfTreePairs(tagValue(root, 'ParentTree'), 'Nums', 100).map(([key, value]) => [key.asNumber(), output.context.lookup(value)]));
  const key = (object, field) => tagValue(object, field).asNumber();
  const link = records.get(key(annotationEntries(second)[0].dict, 'StructParent'));
  assert.equal(tagValue(tagEntries(link, 'K').map((ref) => output.context.lookup(ref))[0], 'Type'), name('OBJR'));
  const heading = records.get(key(second.node, 'StructParents')).lookup(0);
  const span = tagValue(heading, 'K').lookup(0);
  assert.equal(span.get(name('Pg')), second.ref);
  assert.equal(tagValue(span, 'Stm'), undefined);
  const differentForm = forms(second).values().map((ref) => output.context.lookup(ref))[0];
  const figure = records.get(key(differentForm.dict, 'StructParents')).lookup(0);
  assert.equal(tagValue(figure, 'Alt').decodeText(), '图形说明');
  assert.equal(tagValue(figure, 'Ref').lookup(0), heading);
  assert.equal(records.has(1), false);
  assert.equal(records.has(3), false);
  assert.equal(annotationEntries(second).length, 1);
});

function referenceStructure(pdf) {
  const structure = tagValue(pdf.catalog, 'StructTreeRoot');
  const sections = tagValue(tagValue(structure, 'K'), 'K');
  const section = sections.lookup(1), link = tagValue(section, 'K').lookup(1);
  return { structure, sections, section, link, children: tagValue(link, 'K') };
}

test('retains a matching accessible host Link label through real working-copy and delivery rewrites', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  async function rewrite(bytes) {
    const pdf = await engine.open({ kind: 'bytes', bytes });
    try { return await pdf.download({ mode: 'rewrite' }); }
    finally { await pdf.close(); }
  }
  try {
    const { host, donor: source } = await replacementTaggedLinkFixture();
    const before = await PDFDocument.load(host);
    const [originalFirst, originalSecond] = before.getPages();
    const working = await rewrite(await rewrite(host));
    const { bytes } = await replacePdfPages(working, { targets: [1], sources: [donor(source, 3, [1])] });
    const after = await PDFDocument.load(await rewrite(bytes));
    const [first, second] = after.getPages();
    assert.deepEqual(after.getPages().map(({ ref }) => ref.tag), before.getPages().map(({ ref }) => ref.tag));
    assert.equal(contentText(pageContentStreams(first)), contentText(pageContentStreams(originalFirst)));
    assert.equal(after.getForm().getFields().length, 1);
    assert.equal(after.getForm().getTextField('Host reference ID').getText(), replacementLinkValue);
    assert.deepEqual(annotationEntries(second).map(({ ref, key }) => [ref.tag, key]),
      annotationEntries(originalSecond).map(({ ref, key }) => [ref.tag, key]));
    const annotation = annotationEntries(second)[0];
    const bindings = structureParentEntries(tagValue(after.catalog, 'StructTreeRoot'));
    const link = after.context.lookup(bindings.get(tagValue(annotation.dict, 'StructParent').asNumber()));
    assert.deepEqual([...bindings.keys()], [0, 2]);
    assert.equal(tagValue(link, 'S'), name('Link'));
    assert.equal(tagValue(link, 'Alt').decodeText(), replacementLinkLabel);
    assert.equal(link.get(name('Pg')), second.ref);
    const [object] = tagEntries(link, 'K');
    assert.equal(tagEntries(link, 'K').length, 1);
    assert.equal(after.context.lookup(object).get(name('Obj')), annotation.ref);
    const expected = { page: 2, type: 'XYZ', values: [32, 414, 1.2] };
    assert.deepEqual(readNativePageDestination(after, tagValue(tagValue(annotation.dict, 'A'), 'D')), expected);
    const targets = annotationEntries(first).map(({ dict }) => readNativePageDestination(after, tagValue(dict, 'Dest')));
    assert.deepEqual(targets, [expected, expected, { page: 1, type: 'Fit', values: [] }]);
    assert.deepEqual(readNativePageBookmarks(after).map(({ title, pageNumber }) => [title, pageNumber]), [['Host reference bookmark', 2]]);
    assert.match(contentText(pageContentStreams(second)), /446F6E6F7220696E646578/i);
  } finally { await engine.destroy(); }
});

test('accepts a same-page direct MCR with a matching Link description and retains source artwork tags', async () => {
  const { host } = await replacementTaggedLinkFixture();
  const before = await PDFDocument.load(host);
  const { link, children } = referenceStructure(before);
  children.set(0, before.context.obj({ Type: 'MCR', Pg: before.getPage(1).ref, MCID: 1 }));
  link.set(name('Alt'), PDFHexString.fromText(replacementLinkLabel));
  annotationEntries(before.getPage(1))[0].dict.set(name('Contents'), PDFHexString.fromText(replacementLinkLabel));
  const source = await taggedPagesPdf('Revised');
  const { bytes, taggedPages } = await replacePdfPages(await before.save({ updateFieldAppearances: false }),
    { targets: [1], sources: [donor(source, 2, [1], true)] });
  assert.equal(taggedPages, 1);
  const after = await PDFDocument.load(bytes);
  const page = after.getPage(1), [annotation] = annotationEntries(page);
  const records = structureParentEntries(tagValue(after.catalog, 'StructTreeRoot'));
  const retained = after.context.lookup(records.get(tagValue(annotation.dict, 'StructParent').asNumber()));
  assert.equal(tagValue(retained, 'Alt').decodeText(), replacementLinkLabel);
  assert.equal(retained.get(name('Pg')), page.ref);
  assert.equal(annotationEntries(page).length, 2);
  const heading = after.context.lookup(records.get(tagValue(page.node, 'StructParents').asNumber())).lookup(0);
  assert.equal(tagValue(heading, 'S'), name('H1'));
});

test('retains a tagged link when only the hexadecimal spelling of its description differs', async () => {
  const { host, donor: source } = await replacementTaggedLinkFixture();
  for (const attribute of ['Alt', 'Contents']) {
    const pdf = await PDFDocument.load(host);
    const { link } = referenceStructure(pdf);
    const owner = attribute === 'Alt' ? link : annotationEntries(pdf.getPage(1))[0].dict;
    owner.set(name(attribute), PDFHexString.of('52 65 66\t65 72 65 6e 63 65\r\n20 70 61 67 65'));
    const { bytes } = await replacePdfPages(await pdf.save({ updateFieldAppearances: false }),
      { targets: [1], sources: [donor(source, 3, [1])] });
    const output = await PDFDocument.load(bytes);
    const [annotation] = annotationEntries(output.getPage(1));
    const parents = structureParentEntries(tagValue(output.catalog, 'StructTreeRoot'));
    const retained = output.context.lookup(parents.get(tagValue(annotation.dict, 'StructParent').asNumber()));
    assert.equal(decodePdfTextString(tagValue(retained, 'Alt')), replacementLinkLabel);
    assert.equal(decodePdfTextString(tagValue(annotation.dict, 'Contents')), replacementLinkLabel);
  }
});

test('continues to refuse ambiguous or shared tagged link descriptions', async (t) => {
  const { host, donor: source } = await replacementTaggedLinkFixture();
  const cases = {
    differentLabel(pdf, { link }) { link.set(name('Alt'), PDFString.of('Description of the replaced words')); },
    extraSpace(pdf, { link }) { link.set(name('Alt'), PDFHexString.of('52 65 66 65 72 65 6e 63 65 20 20 70 61 67 65')); },
    alternateText(pdf, { link }) { link.set(name('ActualText'), PDFString.of(replacementLinkLabel)); },
    expandedText(pdf, { link }) { link.set(name('E'), PDFString.of(replacementLinkLabel)); },
    describedAncestor(pdf, { structure }) {
      tagValue(structure, 'K').set(name('Alt'), PDFString.of('Description shared with other pages'));
    },
    sharedStructure(pdf, { sections }) {
      tagValue(sections.lookup(0), 'K').push(sections.get(1));
    },
    differentPage(pdf, { structure, children }) {
      const [first, second] = pdf.getPages();
      const bindings = structureParentEntries(structure);
      const newContent = pdf.context.register(pdf.context.flateStream('/Link <</MCID 1>> BDC 32 339 4 4 re f EMC'));
      first.node.addContentStream(newContent);
      pdf.context.lookup(bindings.get(0)).push(bindings.get(2));
      pdf.context.lookup(bindings.get(1)).set(1, PDFNull);
      children.set(0, pdf.context.obj({ Type: 'MCR', Pg: first.ref, MCID: 1 }));
      children.lookup(1).set(name('Pg'), second.ref);
      return { targets: [0, 1], numbers: [1, 2] };
    },
    twoObjectReferences(pdf, { structure, children }) {
      const page = pdf.getPage(1);
      const annotation = pdf.context.obj({ Type: 'Annot', Subtype: 'Link', P: page.ref, Rect: [40, 100, 70, 116],
        StructParent: 4, Dest: [page.ref, 'Fit'], Contents: PDFString.of(replacementLinkLabel) });
      const ref = pdf.context.register(annotation);
      page.node.addAnnot(ref);
      children.push(pdf.context.obj({ Type: 'OBJR', Obj: ref }));
      const entries = tagValue(tagValue(structure, 'ParentTree'), 'Nums');
      const link = structureParentEntries(structure).get(2);
      entries.push(pdf.context.obj(4));
      entries.push(link);
      structure.set(name('ParentTreeNextKey'), pdf.context.obj(5));
    },
    duplicateLinkTag(pdf, { section, children }) {
      tagValue(section, 'K').push(pdf.context.register(pdf.context.obj({ Type: 'StructElem', S: 'Link',
        Pg: pdf.getPage(1).ref, K: children.get(1) })));
    },
    multiplePageOwners(pdf) { pdf.getPage(0).node.addAnnot(pdf.getPage(1).node.Annots().get(0)); },
    otherAnnotationClaimsKey(pdf) {
      const [first, second] = pdf.getPages();
      annotationEntries(first)[0].dict.set(name('StructParent'), tagValue(annotationEntries(second)[0].dict, 'StructParent'));
    },
    otherPageClaimsKey(pdf) {
      const [first, second] = pdf.getPages();
      first.node.set(name('StructParents'), tagValue(annotationEntries(second)[0].dict, 'StructParent'));
    },
    otherFormClaimsKey(pdf) {
      const [first, second] = pdf.getPages();
      const key = tagValue(annotationEntries(second)[0].dict, 'StructParent');
      const stream = pdf.context.register(pdf.context.flateStream('0 g 0 0 5 5 re f', {
        Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 5, 5], Resources: {}, StructParents: key,
      }));
      first.pushOperators(drawObject(first.node.newXObject('SharedKey', stream)));
    },
    incorrectStructureOwner(pdf, { structure, link }) { link.set(name('P'), structure.get(name('K'))); },
    extraStructureKey(pdf, { structure }) {
      const raw = structureParentEntries(structure).get(2);
      const parents = tagValue(tagValue(structure, 'ParentTree'), 'Nums');
      parents.push(pdf.context.obj(4));
      parents.push(raw);
      structure.set(name('ParentTreeNextKey'), pdf.context.obj(5));
    },
    liveMarkedContentBinding(pdf, { structure }) {
      const parents = structureParentEntries(structure);
      pdf.context.lookup(parents.get(0)).push(parents.get(2));
    },
  };
  for (const [description, change] of Object.entries(cases)) await t.test(description, async () => {
    const pdf = await PDFDocument.load(host);
    const { targets, numbers } = change(pdf, referenceStructure(pdf)) ?? { targets: [1], numbers: [1] };
    await assert.rejects(replacePdfPages(await pdf.save({ updateFieldAppearances: false }), { targets, sources: [donor(source, 3, numbers)] }),
      /description shared|incomplete structure tree/);
  });
});

test('clears content tags for an untagged replacement while retaining all surviving references', async () => {
  const input = await taggedPagesPdf('Original', { interactive: false });
  const approved = await replacementArtworkPdf();
  const { bytes } = await replacePdfPages(input, { targets: [1], sources: [donor(approved, 2, [2])] });
  const output = await PDFDocument.load(bytes), root = tagValue(output.catalog, 'StructTreeRoot');
  assert.deepEqual(pdfTreePairs(tagValue(root, 'ParentTree'), 'Nums', 100).map(([key]) => key.asNumber()), [0]);
  assert.equal(tagValue(output.getPage(1).node, 'StructParents'), undefined);
  const all = await replacePdfPages(input, { targets: [0, 1], sources: [donor(approved, 2, [1, 2])] });
  assert.equal(tagValue((await PDFDocument.load(all.bytes)).catalog, 'StructTreeRoot'), undefined);
});

test('moves reading layout boxes and separates shared structure classes at different page scales', async () => {
  const input = await taggedPagesPdf('Original', { interactive: false });
  const approved = await PDFDocument.load(await taggedPagesPdf('Approved'));
  approved.getPage(1).setSize(700, 960);
  approved.getPage(1).node.set(name('Group'), approved.context.obj({ S: 'Transparency', CS: 'DeviceRGB', I: true }));
  const root = tagValue(approved.catalog, 'StructTreeRoot');
  const headingClass = tagValue(tagValue(root, 'ClassMap'), 'PageHeading');
  headingClass.set(name('BBox'), approved.context.obj([32, 400, 168, 434]));
  const lastSection = tagValue(tagValue(root, 'K'), 'K').lookup(1);
  const figure = tagValue(lastSection, 'K').lookup(2);
  figure.set(name('A'), approved.context.obj({ O: 'Layout', BBox: [20, 200, 170, 260] }));
  const { bytes } = await replacePdfPages(input, { targets: [0, 1], sources: [donor(await approved.save(), 2, [1, 2], true)] });
  const output = await PDFDocument.load(bytes);
  assert.equal(tagValue(tagValue(output.getPage(1).node, 'Group'), 'S'), name('Transparency'));
  const structure = tagValue(output.catalog, 'StructTreeRoot');
  const classMap = tagValue(structure, 'ClassMap');
  const parents = new Map(pdfTreePairs(tagValue(structure, 'ParentTree'), 'Nums', 100).map(([key, value]) => [key.asNumber(), output.context.lookup(value)]));
  const headings = output.getPages().map((page) => parents.get(tagValue(page.node, 'StructParents').asNumber()).lookup(0));
  const classes = headings.map((heading) => tagValue(heading, 'C'));
  assert.notEqual(classes[0], classes[1]);
  const bounds = (owner) => tagValue(owner, 'BBox').asArray().map((value) => value.asNumber());
  assert.deepEqual(classes.map((key) => bounds(classMap.lookup(key))), [[32, 400, 168, 434], [16, 200, 84, 217]]);
  const nested = forms(output.getPage(1)).values().map((ref) => output.context.lookup(ref))[0];
  const restoredFigure = parents.get(tagValue(nested.dict, 'StructParents').asNumber()).lookup(0);
  assert.deepEqual(bounds(tagValue(restoredFigure, 'A')), [10, 100, 85, 130]);
});

test('isolates new artwork when an original annotation appearance inherits page resources', async () => {
  const input = await PDFDocument.load(await replacementTargetPdf());
  const page = input.getPage(1), { context } = input;
  const annotation = annotationEntries(page).at(-1).dict;
  annotation.set(name('AP'), context.obj({ N: context.register(context.flateStream('0.2 g 0 0 8 8 re f', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 21, 23],
  })) }));
  const original = tagValue(tagValue(annotation, 'AP'), 'N');
  const source = await replacementArtworkPdf();
  const { bytes } = await replacePdfPages(await input.save(), { targets: [1], sources: [donor(source, 2, [1])] });
  const output = await PDFDocument.load(bytes);
  const result = output.getPage(1);
  assert.match(contentText(pageContentStreams(result)), /\/Replacement Do/);
  assert.deepEqual(artwork(result).dict.lookup(name('BBox')).asArray().map((value) => value.asNumber()), [-20, 24, 350, 264]);
  assert.equal(contentText([tagValue(tagValue(annotationEntries(result).at(-1).dict, 'AP'), 'N')]), contentText([original]));
  assert.equal(output.getForm().getTextField('Customer number').getText(), 'REF-000034');
});

test('keeps nested stamp resource names when new page artwork uses the same name', async () => {
  const input = await PDFDocument.create();
  const source = await PDFDocument.create();
  const { context } = input;
  const form = (owner, program, resources) => owner.register(owner.flateStream(program, {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 40, 25], ...(resources !== undefined && { Resources: resources }),
  }));
  const swatch = (owner, rgb) => form(owner, `${rgb} rg 0 0 40 25 re f`, owner.obj({}));
  const inherited = swatch(context, '0 1 0');
  const local = swatch(context, '0 0 1');
  const privateResources = context.obj({ XObject: { Badge: local } });
  const emptyResources = context.obj({});
  const appearanceBytes = [];

  for (const resources of [undefined, PDFNull, privateResources, emptyResources]) {
    const target = input.addPage([220, 150]);
    target.node.set(name('Resources'), context.obj({ XObject: { Badge: inherited } }));
    target.drawText('Earlier artwork', { x: 20, y: 125 });
    const program = resources === emptyResources ? '0 0 1 rg 0 0 40 25 re f' : '/Badge Do';
    const leaf = form(context, program, resources);
    const middle = form(context, '/Leaf Do', context.obj({ XObject: { Leaf: leaf } }));
    const normal = form(context, '/Middle Do', context.obj({ XObject: { Middle: middle } }));
    target.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Stamp', F: 4,
      Rect: [20, 45, 60, 70], AP: { N: normal }, Name: name('Approved') })));
    appearanceBytes.push([normal, middle, leaf].map((ref) => context.lookup(ref).getContents()));

    const donor = source.addPage([220, 150]);
    donor.node.set(name('Resources'), source.context.obj({ XObject: { Badge: swatch(source.context, '1 0 0') } }));
    donor.pushOperators(drawObject(name('Badge')));
  }
  const targets = [0, 1, 2, 3];
  const { bytes } = await replacePdfPages(await input.save(), { targets, sources: [donor(await source.save(), 4, [1, 2, 3, 4])] });
  const output = await PDFDocument.load(bytes);
  assert.deepEqual(output.getPages().map(({ ref }) => ref.tag), input.getPages().map(({ ref }) => ref.tag));
  for (const [index, page] of output.getPages().entries()) {
    const { dict } = annotationEntries(page)[0];
    const normal = tagValue(tagValue(dict, 'AP'), 'N');
    const xobject = (stream, key) => tagValue(tagValue(tagValue(stream.dict, 'Resources'), 'XObject'), key);
    const middle = xobject(normal, 'Middle');
    const leaf = xobject(middle, 'Leaf');
    assert.deepEqual([normal, middle, leaf].map((stream) => stream.getContents()), appearanceBytes[index]);
    assert.equal(tagValue(dict, 'F').asNumber(), 4);
    const content = contentText(pageContentStreams(page));
    if (index < 2) {
      assert.match(content, /\/Replacement Do/u);
      assert.match(contentText([tagValue(forms(page), 'Badge')]), /0 1 0 rg/u);
      assert.match(contentText([xobject(artwork(page), 'Badge')]), /1 0 0 rg/u);
    } else {
      assert.doesNotMatch(content, /\/Replacement Do/u);
      assert.match(content, /\/Badge Do/u);
      assert.match(contentText([tagValue(forms(page), 'Badge')]), /1 0 0 rg/u);
    }
  }
});

test('rejects mismatched counts, invalid source geometry, and protected destinations before adoption', async () => {
  const input = await replacementTargetPdf(), source = await replacementArtworkPdf();
  await assert.rejects(replacePdfPages(input, { targets: [1, 4], sources: [donor(source, 2, [1])] }), /exactly one replacement/);
  const malformed = await PDFDocument.load(source);
  malformed.getPage(0).setCropBox(10, 10, 0, 4);
  await assert.rejects(replacePdfPages(input, { targets: [0], sources: [donor(await malformed.save(), 2, [1])] }), /unreadable crop box/);
  const signed = await PDFDocument.load(input);
  signed.context.register(signed.context.obj({ Type: 'Sig', ByteRange: [0, 1, 2, 3] }));
  await assert.rejects(replacePdfPages(await signed.save(), { targets: [0], sources: [donor(source, 2, [1])] }), /unsigned, unencrypted/);
});
