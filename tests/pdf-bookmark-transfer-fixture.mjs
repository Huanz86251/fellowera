import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts, degrees } from 'pdf-lib';

export const startupTitle = '1 Startup procedure';
export const rotatedTitle = '1.1 Rotated meter checks';
export const ledgerTitle = 'Data ledger';
export const duplicateTitle = 'Continued inspection';
export const unresolvedTitle = 'Filed but unprinted';
export const retainedTitle = 'Review cover retained';

function addOutline(pdf, entries) {
  if (!entries.length) return;
  const { context, catalog } = pdf;
  const root = context.nextRef();
  function fill(list, parent) {
    const refs = list.map(() => context.nextRef());
    let count = refs.length;
    for (const [index, entry] of list.entries()) {
      const children = entry.children?.length ? fill(entry.children, refs[index]) : null;
      const { title, dest, action, style } = entry;
      context.assign(refs[index], context.obj({ Title: PDFHexString.fromText(title), Parent: parent,
        ...(index > 0 && { Prev: refs[index - 1] }), ...(index + 1 < list.length && { Next: refs[index + 1] }),
        ...(children && { First: children.refs[0], Last: children.refs.at(-1), Count: children.count }),
        ...(action && { A: action }), ...(dest && { Dest: dest }), ...style,
      }));
      count += children?.count ?? 0;
    }
    return { refs, count };
  }
  const list = fill(entries, root);
  context.assign(root, context.obj({ Type: 'Outlines', First: list.refs[0], Last: list.refs.at(-1), Count: list.count }));
  catalog.set(PDFName.of('Outlines'), root);
}

export async function bookmarkTransferFixture({ revised = false, externalActions = true } = {}) {
  const pdf = await PDFDocument.create();
  const { context, catalog } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  function writing(title, body) {
    const page = pdf.addPage([600, 760]);
    page.drawText(title, { x: 62, y: 654, size: 17, font: bold });
    page.drawText(body, { x: 62, y: 612, size: 11, font });
    return page;
  }
  function rotated() {
    const page = pdf.addPage([600, 760]);
    page.setCropBox(26, 42, 550, 670);
    page.setRotation(degrees(90));
    const x = revised ? 196 : 158, y = revised ? 128 : 99;
    page.drawText(rotatedTitle, { x, y, size: 11, font, rotate: degrees(90) });
    page.drawText(revised ? 'Record the voltage after fitting the new meter on this revision.' :
      'The previous meter must be disconnected before testing either circuit.', { x: x + 32, y, size: 11, font, rotate: degrees(90) });
    return page;
  }
  const cover = () => writing('Field operations', 'Reference notes for calibrating equipment before each shift.');
  const chapter = () => writing(startupTitle, 'Follow the sequence on the installation checklist before starting the system.');
  const ledger = () => writing(ledgerTitle, 'Record each instrument, the unit identifier and the service interval here.');
  const repeat = (variant) => writing(duplicateTitle, 'The ' + variant + ' inspection sheet records the operator and test date.');
  let labels;
  if (revised) {
    const receiver = writing('New cover', 'This edition includes a separate review record and a new approval sheet.');
    rotated(); cover(); chapter(); repeat('first revised'); ledger(); repeat('second revised');
    const record = writing('Review signoff', 'Use this form to record the result for the current intake.');
    const field = pdf.getForm().createTextField('Current registration');
    field.setText('P-701');
    field.addToPage(record, { x: 62, y: 508, width: 145, height: 22, font });
    addOutline(pdf, [{ title: retainedTitle, dest: [receiver.ref, 'Fit'] }]);
    labels = ['Cover', '2', 'i', '1', 'B-1', 'R', 'B-1', 'Z'];
  } else {
    const intro = cover(), start = chapter(), meter = rotated(), data = ledger(), ambiguous = repeat('previous');
    const missing = writing('Undated old notes', 'These notes belonged to the previous edition of the reference.');
    const named = PDFString.of('old-startup-section');
    catalog.set(PDFName.of('Names'), context.obj({ Dests: { Names: [named, { D: [start.ref, 'XYZ', 61, 668, 1.25] }] } }));
    addOutline(pdf, [
      { title: 'Field operations', dest: [intro.ref, 'Fit'] },
      { title: startupTitle, dest: named, style: { F: 2, C: [.16, .38, .29] }, children: [
        { title: rotatedTitle, dest: [meter.ref, 'XYZ', 142, 98, 1.5] },
      ] },
      { title: ledgerTitle, dest: [data.ref, 'FitR', 58, 401, 527, 685] },
      { title: duplicateTitle, dest: [ambiguous.ref, 'Fit'] },
      { title: unresolvedTitle, dest: [missing.ref, 'Fit'] },
      { title: 'Manual reference', action: { S: 'URI', URI: PDFString.of('https://example.com/guide') } },
      ...(externalActions ? [{ title: 'Ignored document action', action: { S: 'JavaScript', JS: PDFString.of('0') } }] : []),
    ]);
    labels = ['i', '1', '2', 'R', 'B-1', 'Z'];
  }
  catalog.set(PDFName.of('PageLabels'), context.obj({ Nums: labels.flatMap((label, index) => [index, { P: PDFString.of(label) }]) }));
  return pdf.save({ useObjectStreams: false });
}
