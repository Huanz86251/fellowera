import { drawObject, endMarkedContent, PDFDocument, PDFHexString, PDFName, PDFOperator, PDFOperatorNames, PDFString,
  StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readTaggedPage } from '../src/pdf/preflight-reading.js';

const name = PDFName.of;

export const taggedParagraphLines = ['Read the revised permit notes.', 'Check the shipping labels.'];

export async function taggedPagesPdf(label, { language = 'en', broken = false, interactive = true, pageCount = 2,
  paragraph } = {}) {
  const pdf = await PDFDocument.create();
  const { context, catalog } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const root = context.nextRef(), document = context.nextRef();
  const sections = [], parents = [], ids = [];

  const marked = (page, role, id, text, y) => {
    page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [name(role), context.obj({ MCID: id })]));
    page.drawText(text, { x: 32, y, size: 16, font });
    page.pushOperators(endMarkedContent());
  };

  for (let index = 0; index < pageCount; index++) {
    const page = pdf.addPage([350, 480]);
    const span = context.nextRef();
    const headingId = PDFString.of(`heading-${index + 1}`);
    const heading = context.register(context.obj({ Type: 'StructElem', S: 'ReportHeading', P: span,
      Pg: page.ref, K: 0, ID: headingId, C: name('PageHeading') }));
    ids.push([headingId, heading]);
    marked(page, 'H1', 0, `${label} page ${index + 1}`, 414);
    page.node.set(name('StructParents'), context.obj(index));
    const pageParents = [heading], children = [heading];
    parents.push(index, pageParents);

    if (index === 0 && paragraph) {
      const visible = taggedParagraphLines.map((line, row) => {
        marked(page, 'P', row + 1, line, 360 - row * 22);
        return row + 1;
      });
      if (paragraph === 'separate') {
        for (const id of visible) {
          const part = context.register(context.obj({ Type: 'StructElem', S: 'P', P: span, Pg: page.ref, K: id }));
          pageParents.push(part);
          children.push(part);
        }
      } else {
        const part = context.register(context.obj({ Type: 'StructElem', S: 'P', P: span, Pg: page.ref, K: visible,
          ...(paragraph === 'bounded' && { A: { O: 'Layout', BBox: [30, 330, 327, 378] } }),
          ...(paragraph === 'alternate' && { ActualText: PDFString.of('Inspect the local dispatch notice.') }) }));
        pageParents.push(...visible.map(() => part));
        children.push(part);
      }
      const next = context.register(context.obj({ Type: 'StructElem', S: 'P', P: span, Pg: page.ref, K: 3 }));
      pageParents.push(next);
      children.push(next);
      marked(page, 'P', 3, 'Keep the archive unchanged.', 230);
    }

    if (index === pageCount - 1 && interactive) {
      const link = context.nextRef();
      const annotation = context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [32, 333, 180, 358],
        Border: [0, 0, 0], StructParent: pageCount, Contents: PDFString.of('Reference page'),
        A: { S: 'URI', URI: PDFString.of('https://example.com/handbook') },
      }));
      page.node.addAnnot(annotation);
      page.node.set(name('Tabs'), name('S'));
      const linkText = pageParents.length;
      marked(page, 'Link', linkText, 'Reference page', 340);
      context.assign(link, context.obj({ Type: 'StructElem', S: 'Link', P: span, Pg: page.ref, K: [linkText, { Type: 'OBJR', Obj: annotation }] }));
      pageParents.push(link);
      parents.push(pageCount, link);
      children.push(link);

      const stream = context.register(context.flateStream('/P <</MCID 0>> BDC BT /Label 13 Tf 1 0 0 1 32 240 Tm (Nested chart label) Tj ET EMC', {
        Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 350, 480], StructParents: pageCount + 1, Resources: { Font: { Label: font.ref } },
      }));
      page.pushOperators(drawObject(page.node.newXObject('Chart', stream)));
      const figure = context.register(context.obj({ Type: 'StructElem', S: 'Figure', P: span, Pg: page.ref, Ref: [heading],
        Alt: PDFHexString.fromText('图形说明'), K: { Type: 'MCR', Stm: stream, MCID: 0 },
      }));
      parents.push(pageCount + 1, [figure]);
      children.push(figure);
    }
    context.assign(span, context.obj({ Type: 'StructElem', S: 'Sect', P: document, K: children }));
    sections.push(span);
  }
  if (broken) parents[1] = [];
  context.assign(document, context.obj({ Type: 'StructElem', S: 'Document', P: root, K: sections }));
  context.assign(root, context.obj({ Type: 'StructTreeRoot', K: document, ParentTree: context.register(context.obj({ Nums: parents })),
    ParentTreeNextKey: pageCount + (interactive ? 2 : 0), IDTree: context.register(context.obj({
      Names: ids.sort(([a], [b]) => a.decodeText().localeCompare(b.decodeText())).flat(),
    })),
    RoleMap: { ReportHeading: 'H1' }, ClassMap: { PageHeading: { O: 'Layout', SpaceAfter: 12 } },
  }));
  catalog.set(name('StructTreeRoot'), root);
  catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  catalog.set(name('Lang'), PDFString.of(language));
  return pdf.save();
}

export async function permitWithWrappedTags() {
  const pdf = await PDFDocument.load(await taggedPagesPdf('Tagged permit'), { updateMetadata: false });
  pdf.catalog.set(PDFName.of('Lang'), PDFHexString.of('656\nE2D5\t553')); // en-US
  const document = pdf.catalog.lookup(PDFName.of('StructTreeRoot')).lookup(PDFName.of('K'));
  const title = PDFHexString.fromText('Safety permit').asString();
  document.set(PDFName.of('T'), PDFHexString.of(title.replace(/.{7}/gu, '$& \r\n')));
  return pdf.save({ useObjectStreams: false });
}

export async function fixtureReadingTags(bytes, number = 1) {
  const loading = getDocument({ data: bytes.slice(), disableFontFace: true, verbosity: 0 });
  try {
    const page = await (await loading.promise).getPage(number);
    return (await readTaggedPage(page, true, new AbortController().signal)).entries;
  } finally { await loading.destroy(); }
}
