import { drawObject, PDFDocument, PDFName, PDFString, popGraphicsState, pushGraphicsState, scale, StandardFonts, translate } from 'pdf-lib';

export const sharedFreeTextOriginal = 'REFERENCE SET A';
export const sharedFreeTextUpdate = 'STATION ACCEPTED B';

export async function freeTextAppearancePdf({ mode = 'shared-dictionary', noteCount = 2, repeatOwner = false } = {}) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { context } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const notes = Array.from({ length: noteCount }, (_, index) => `Inspection page ${index + 1}`);
  const pages = [...notes, 'Routing sheet'].map((title) => {
    const page = pdf.addPage([480, 340]);
    page.drawText(title, { x: 48, y: 278, size: 18, font });
    return page;
  });
  const appearance = () => context.register(context.flateStream(`0 g BT /Helv 16 Tf 4 23 Td (${sharedFreeTextOriginal}) Tj ET`, {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 228, 48], Resources: { Font: { Helv: font.ref } },
  }));
  const normal = appearance();
  const direct = mode === 'direct' || mode === 'inline-direct';
  const alternate = mode === 'alternate' || mode === 'inline-alternate';
  const shared = direct || ['distinct', 'private'].includes(mode) ? null :
    context.register(context.obj({ N: normal, ...(alternate && { R: appearance() }) }));
  for (const [index, page] of pages.slice(0, noteCount).entries()) {
    let AP = shared;
    if (direct) AP = { N: normal };
    else if (mode === 'absent') AP = undefined;
    else if (mode === 'distinct' || mode === 'private') {
      AP = context.register(context.obj({ N: mode === 'private' && index ? appearance() : normal }));
    }
    const note = context.obj({ Type: 'Annot', Subtype: 'FreeText', P: repeatOwner ? undefined : page.ref, AP, F: 4,
      Rect: [56, 158, 284, 206], Contents: PDFString.of(sharedFreeTextOriginal), DA: PDFString.of('0 g /Helv 16 Tf'),
      NM: PDFString.of(`Inspection note ${index + 1}`),
    });
    const inline = mode.startsWith('inline') && !index;
    if (inline && mode === 'inline-link') {
      page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', P: page.ref,
        Rect: [48, 257, 186, 276], Border: [0, 0, 0], Dest: [pages.at(-1).ref, 'Fit'],
      })));
    }
    page.node.addAnnot(inline ? note : context.register(note));
    if (inline && mode === 'inline-ambiguous') page.node.addAnnot(note.clone(context));
  }
  if (repeatOwner) {
    const annots = PDFName.of('Annots');
    const entries = pages[0].node.Annots();
    if (mode.startsWith('inline')) {
      const sharedEntries = context.register(entries);
      pages[0].node.set(annots, sharedEntries);
      pages[1].node.set(annots, sharedEntries);
    } else pages[1].node.Annots().set(0, entries.get(0));
  }
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}

export async function freeTextAppearancePhotoPdf({ mode = 'shared-dictionary', width = 950, height = 810, noteCount, repeatOwner } = {}) {
  const source = await freeTextAppearancePdf({ mode, noteCount, repeatOwner });
  const pdf = await PDFDocument.load(source, { updateMetadata: false });
  const pixels = new Uint8Array(width * height * 3);
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const index = (row * width + column) * 3;
      pixels[index] = (row + (column >> 2)) % 256;
      pixels[index + 1] = (column + (row >> 2)) % 256;
      pixels[index + 2] = ((column ^ row) + 80) % 256;
    }
  }
  const image = pdf.context.register(pdf.context.stream(pixels, {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 8, ColorSpace: 'DeviceRGB',
  }));
  const page = pdf.getPages().at(-1);
  const resource = page.node.newXObject('Image', image);
  page.pushOperators(pushGraphicsState(), translate(52, 18), scale(278, 244), drawObject(resource), popGraphicsState());
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}
