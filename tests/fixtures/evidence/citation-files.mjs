import { degrees, PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';

export const claim = 'Both sides inform the model [1]';
export const literal = 'An unrelated label [1]';
export const quote = 'The encoder jointly conditions on left and right context.';
export const texWithCite = String.raw`\documentclass{article}
\usepackage{hyperref}
\begin{document}
Both sides inform the model \cite{encoder2019}.

An unrelated label [1].
\newpage
\begin{thebibliography}{9}
\bibitem{encoder2019} Encoder authors. Language representations. 2019.
\end{thebibliography}
\end{document}`;

export const groupedTexCommand = String.raw`\cite{calibration,encoder2019,controls}`;
export const groupedTexClaim = 'The account draws on three works ' + groupedTexCommand + '.\n\nA separate figure has label [2, 3, 4].\n';
export const groupedTexMain = String.raw`\documentclass{article}
\usepackage{hyperref}
\begin{document}
\input{chapters/claim}
\newpage
\begin{thebibliography}{9}
\bibitem{calibration} Silva et al. Calibration protocol. 2017.
\bibitem{encoder2019} Encoder authors. Language representations. 2019.
\bibitem{controls} Okafor et al. Measurement controls. 2023.
\end{thebibliography}
\end{document}`;

export async function citationManuscript({ repeatedClaim = false } = {}) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const first = document.addPage([480, 470]);
  const second = document.addPage([480, 470]);
  first.drawText(claim, { font, x: 66, y: 350, size: 17 });
  first.drawText(literal, { font, x: 66, y: 308, size: 17 });
  if (repeatedClaim) second.drawText(claim, { font, x: 66, y: 350, size: 17 });
  second.drawText('Encoder authors. Language representations. 2019.', { font, x: 60, y: 250, size: 15 });
  const left = 66 + font.widthOfTextAtSize(claim.slice(0, -3), 17);
  const right = 66 + font.widthOfTextAtSize(claim, 17);
  const dest = PDFString.of('cite.encoder2019');
  const { context } = document;
  first.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link',
    Rect: [left, 347, right, 363], Border: [0, 0, 0], A: { S: 'GoTo', D: dest } })));
  document.catalog.set(PDFName.of('Names'), context.obj({ Dests: { Names: [dest, [second.ref, 'XYZ', 60, 258, null]] } }));
  return { name: 'Manuscript.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await document.save()) };
}

export const numberedClaim = 'The article uses both contexts [7]';
export const numberedAppendix = 'A checklist points to item [7]';
export const numberedMismatch = 'A different article is cited as [8]';
export const numberedReference = '[7] Encoder authors. Language representations. 2019.';

export async function numberedCitationManuscript() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const first = document.addPage([480, 470]);
  const references = document.addPage([480, 470]);
  references.setCropBox(24, 28, 420, 400);
  references.setRotation(degrees(90));
  references.drawText('References', { font, x: 60, y: 340, size: 20 });
  references.drawText(numberedReference, { font, x: 60, y: 302, size: 14 });
  references.drawText('[8] A different work. 2022.', { font, x: 60, y: 274, size: 14 });
  const appendix = document.addPage([480, 470]);
  appendix.drawText('Appendix A. Inspection checklist', { font, x: 60, y: 340, size: 20 });
  appendix.drawText('[7] Verify the page labels.', { font, x: 60, y: 302, size: 14 });

  const { context } = document;
  const reference = [references.ref, 'XYZ', 59, 311, null];
  const appendixName = PDFString.of('inspection-item');
  document.catalog.set(PDFName.of('Names'), context.obj({
    Dests: { Names: [appendixName, [appendix.ref, 'XYZ', 59, 311, null]] },
  }));
  for (const { text, y, dest } of [{ text: numberedClaim, y: 350, dest: reference },
    { text: numberedAppendix, y: 308, dest: appendixName },
    { text: numberedMismatch, y: 266, dest: reference }]) {
    const x = 60;
    const size = 16;
    first.drawText(text, { font, x, y, size });
    const left = x + font.widthOfTextAtSize(text.slice(0, -3), size);
    const right = x + font.widthOfTextAtSize(text, size);
    first.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link',
      Rect: [left, y - 3, right, y + 12], Border: [0, 0, 0], A: { S: 'GoTo', D: dest } })));
  }
  return { name: 'Numbered manuscript.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await document.save()) };
}

export const groupedMarker = '[2, 7–9]';
export const groupedReferences = {
  2: '[2] Silva et al. Calibration protocol. 2017.',
  7: '[7] Chen et al. Repeat observations. 2021.',
  8: '[8] Ray et al. Intermediate reference. 2022.',
  9: '[9] Okafor et al. Measurement controls. 2023.',
};

export async function groupedCitationManuscript() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const first = document.addPage([540, 470]);
  const references = document.addPage([540, 470]);
  references.setCropBox(24, 28, 470, 400);
  references.setRotation(degrees(90));
  references.drawText('References', { font, x: 62, y: 358, size: 20 });
  const dests = new Map();
  for (const [index, [number, text]] of Object.entries(groupedReferences).entries()) {
    const y = 320 - index * 26;
    references.drawText(text, { font, x: 62, y, size: 14 });
    dests.set(number, [references.ref, 'XYZ', 61, y + 9, null]);
  }
  const x = 62;
  const size = 16;
  function linked(text, y, marks) {
    first.drawText(text, { font, x, y, size });
    for (const [marker, number] of marks) {
      const from = text.indexOf(marker, text.indexOf('['));
      const left = x + font.widthOfTextAtSize(text.slice(0, from), size);
      const right = x + font.widthOfTextAtSize(text.slice(0, from + marker.length), size);
      first.node.addAnnot(document.context.register(document.context.obj({
        Type: 'Annot', Subtype: 'Link', Rect: [left, y - 3, right, y + 12],
        Border: [0, 0, 0], A: { S: 'GoTo', D: dests.get(number) },
      })));
    }
  }
  linked('The review cites these studies ' + groupedMarker, 350, [['2', '2'], ['7', '7'], ['9', '9']]);
  linked('A repeated label ' + groupedMarker, 310, []);
  linked('A single link covers both numbers [7, 9]', 270, [['[7, 9]', '7']]);
  return { name: 'Grouped citations.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await document.save()) };
}

export async function citationSource() {
  const document = await PDFDocument.create();
  document.addPage([500, 420]).drawText('Unrelated cover.', { x: 54, y: 315, size: 16 });
  document.addPage([500, 420]).drawText(quote, { x: 54, y: 315, size: 15 });
  return { name: 'Language representations.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await document.save()) };
}

export const repeatedSourcePassage = 'The effect was measured in both groups.';

export async function candidateCitationSources({ outsideMatch = false } = {}) {
  const study = await PDFDocument.create();
  const cover = outsideMatch ? 'PRIVATE-COVER. ' + repeatedSourcePassage : 'Methods and observations';
  study.addPage([520, 560]).drawText(cover, { x: 54, y: 440, size: 16 });
  const results = study.addPage([520, 560]);
  results.setCropBox(24, 34, 454, 500);
  results.setRotation(degrees(90));
  results.drawText('First entry. ' + repeatedSourcePassage, { x: 65, y: 412, size: 15 });
  results.drawText('Second entry. ' + repeatedSourcePassage, { x: 65, y: 252, size: 15 });
  study.addPage([520, 560]).drawText('The effect was measured\nin both groups.', { x: 63, y: 401, size: 15, lineHeight: 22 });
  study.addPage([520, 560]).drawRectangle({ x: 100, y: 270, width: 320, height: 60 });
  const prior = await PDFDocument.create();
  prior.addPage([520, 560]).drawText('Prior report. ' + repeatedSourcePassage, { x: 60, y: 408, size: 15 });
  return [
    { name: 'Prior report.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await prior.save()) },
    { name: 'Current study.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await study.save()) },
  ];
}
