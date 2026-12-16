import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { inheritedPageTreePdf } from './pdf-page-reorder-fixture.mjs';
import { taggedPagesPdf } from './pdf-tagged-pages-fixture.mjs';

const name = PDFName.of;

export async function pageDeletionLinksPdf() {
  const pdf = await PDFDocument.load(await inheritedPageTreePdf(), { updateMetadata: false });
  const [source, , target, retained] = pdf.getPages();
  const { context, catalog } = pdf;
  const existing = source.node.Annots().lookup(0);
  existing.set(name('Contents'), PDFString.of('Default border GoTo'));
  const appearance = context.register(context.flateStream('1 0 0 RG 2 2 115 12 re S', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 119, 16], Resources: {},
  }));
  catalog.set(name('Dests'), context.obj({ removedChapter: [target.ref, 'Fit'] }));
  const links = [
    ['Direct GoTo', { A: { S: 'GoTo', D: [target.ref, 'Fit'] } }],
    ['Direct destination', { Dest: [target.ref, 'FitH', 245] }],
    ['Surviving page', { Dest: [retained.ref, 'FitH', 318] }],
    ['Named destination', { Dest: name('removedChapter') }],
    ['Named GoTo', { A: { S: 'GoTo', D: name('removedChapter') } }],
    ['Chained action', { A: { S: 'GoTo', D: [target.ref, 'Fit'], Next: { S: 'URI', URI: PDFString.of('https://example.org/next') } } }],
    ['Locked link', { Dest: [target.ref, 'Fit'], F: 128 }],
    ['Custom appearance', { Dest: [target.ref, 'Fit'], AP: { N: appearance } }],
    ['External link', { A: { S: 'URI', URI: PDFString.of('https://example.org/guide') } }],
  ];
  for (const [index, [label, action]] of links.entries()) {
    const y = 175 - index * 19;
    source.node.addAnnot(context.register(context.obj({
      Type: 'Annot', Subtype: 'Link', Contents: PDFString.of(label), Rect: [25, y, 188, y + 16], Border: [0, 0, 0], ...action,
    })));
  }
  const outlineRef = context.nextRef();
  const item = context.register(context.obj({ Title: PDFString.of('Still in the document'), Parent: outlineRef, Dest: [retained.ref, 'Fit'] }));
  context.assign(outlineRef, context.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  catalog.set(name('Outlines'), outlineRef);
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}

export async function pageDeletionBookmarksPdf() {
  const pdf = await PDFDocument.load(await taggedPagesPdf('Navigation sheet', { pageCount: 4 }), { updateMetadata: false });
  const { context, catalog } = pdf;
  const [source, removed, twinLabel, appendix] = pdf.getPages();
  pdf.setCreationDate(new Date('2026-05-15T09:00:00Z'));
  pdf.setModificationDate(new Date('2026-05-15T09:00:00Z'));
  const string = PDFString.of;
  const titleText = PDFHexString.fromText;
  catalog.set(name('PageLabels'), context.obj({ Nums: [
    0, { P: string('Front') }, 1, { P: string('Report') }, 2, { P: string('Report') }, 3, { P: string('Annex') },
  ] }));
  const destA = [source.ref, 'Fit'], destB = [removed.ref, 'XYZ', 42, 330, 1.25];
  const destC = [twinLabel.ref, 'FitH', 337], destD = [appendix.ref, 'Fit'];
  const keptName = 'modern-kept', twinName = 'twin-dest', removedName = 'legacy-removed';
  const leaf = context.register(context.obj({ Limits: [string(keptName), string(twinName)],
    Names: [string(keptName), { D: destD }, string(twinName), destB] }));
  catalog.set(name('Names'), context.obj({ Dests: { Kids: [leaf] } }));
  catalog.set(name('Dests'), context.obj({ [removedName]: destB, [twinName]: destC }));
  const uri = (suffix) => ({ S: 'URI', URI: string('https://example.invalid/' + suffix) });
  const goto = (destination) => ({ S: 'GoTo', D: destination });

  const links = [
    ['Direct B', { Dest: destB }],
    ['Action B', { A: goto(destB) }],
    ['Modern B', { Dest: string(twinName) }],
    ['Legacy B', { A: goto(name(removedName)) }],
    ['Legacy C same spelling', { Dest: name(twinName) }],
    ['Modern D', { A: goto(string(keptName)) }],
    ['Direct C same label', { Dest: destC }],
    ['External URI', { A: uri('reference') }],
    ['Chained B', { A: { ...goto(destB), Next: uri('after') } }],
  ];
  for (const [index, [description, data]] of links.entries()) {
    const y = 360 - index * 26;
    source.node.addAnnot(context.register(context.obj({
      Type: 'Annot', Subtype: 'Link', Contents: titleText(description), Rect: [34, y, 180, y + 14], Border: [0, 0, 0],
      ...data,
    })));
  }
  const outlines = [
    { title: 'Removed direct parent', Dest: destB, F: 2, C: [0, .2, .6], children: [
      { title: 'Kept child', Dest: destD },
      { title: 'Removed modern child', A: goto(string(twinName)) },
    ] },
    { title: 'Removed action', A: goto(destB), F: 1 },
    { title: 'Removed legacy', Dest: name(removedName) },
    { title: 'Kept legacy same spelling', A: goto(name(twinName)) },
    { title: 'Kept modern', Dest: string(keptName) },
    { title: 'Duplicate title', Dest: destB },
    { title: 'Duplicate title', Dest: destC },
    { title: 'External bookmark', A: uri('outline') },
    { title: 'Chained bookmark', A: { ...goto(destB), Next: uri('outline-after') } },
    { title: 'Front', Dest: destA },
  ];
  function addOutlines(items, parent) {
    const refs = items.map(() => context.nextRef());
    let count = items.length;
    for (const [index, { title, children, ...definition }] of items.entries()) {
      const branch = children ? addOutlines(children, refs[index]) : undefined;
      if (branch) count += branch.Count;
      context.assign(refs[index], context.obj({ Title: titleText(title), Parent: parent,
        ...(index ? { Prev: refs[index - 1] } : {}),
        ...(index < refs.length - 1 ? { Next: refs[index + 1] } : {}),
        ...branch, ...definition,
      }));
    }
    return { First: refs[0], Last: refs.at(-1), Count: count };
  }
  const root = context.nextRef();
  context.assign(root, context.obj({ Type: 'Outlines', ...addOutlines(outlines, root) }));
  catalog.set(name('Outlines'), root);
  const field = pdf.getForm().createTextField('Retained field');
  field.setText('00072');
  field.addToPage(appendix, { x: 64, y: 70, width: 120, height: 20 });
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: true });
}
