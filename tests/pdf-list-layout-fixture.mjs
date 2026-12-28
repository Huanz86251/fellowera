import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { degrees, PDFDocument, PDFString, StandardFonts } from 'pdf-lib';

export async function wordVisualListPdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const first = pdf.addPage([612, 792]);
  const second = pdf.addPage([612, 792]);
  const text = (page, value, x, y, size = 12, face = font) => page.drawText(value, { x, y, size, font: face });
  function item(page, label, wording, y, nested = false) {
    text(page, label, nested ? 107 : 56, y);
    text(page, wording, nested ? 139 : 85, y);
  }
  text(first, 'Equipment release checklist', 56, 742, 22, bold);
  text(first, 'The inspection record keeps the identifiers assigned at intake.', 56, 708);
  item(first, '4.', 'Secure the isolation point and attach the completed verification sheet', 678);
  text(first, 'before returning the permit to the site lead.', 85, 661);
  item(first, '(a)', 'Check the locking pin', 638, true);
  item(first, '(b)', 'Retain the permit copy', 615, true);
  const linkText = 'Open the inspection log';
  item(first, '5.', linkText, 592);
  first.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Border: [0, 0, 0],
    Rect: [85, 589, 85 + font.widthOfTextAtSize(linkText, 12), 604], A: { S: 'URI', URI: PDFString.of('https://example.org/inspection-log') } })));
  item(first, '(a)', 'Check the clearance reading', 569, true);
  item(first, '(b)', 'Sign the retained report', 546, true);
  text(first, '6. File the approved sheet', 56, 523);

  item(second, '7.', 'Verify the closeout', 726);
  item(second, '8.', 'Archive the work order', 702);
  item(second, '•', 'Return the spare key', 641);
  item(second, '•', 'Notify the shift lead', 618);

  text(second, '1.', 56, 551, 17, bold);
  text(second, 'Equipment overview', 81, 551, 17, bold);
  text(second, '00047 is the original catalogue identifier.', 81, 529, 11);
  text(second, '2.', 56, 468, 17, bold);
  text(second, 'Safety sign-off', 81, 468, 17, bold);
  text(second, 'A separate paragraph belongs below this title.', 81, 446, 11);

  const edges = [56, 190, 444];
  const top = 378, height = 25;
  for (const x of edges) second.drawLine({ start: { x, y: top }, end: { x, y: top - 3 * height }, thickness: .8 });
  for (let y = top; y >= top - 3 * height; y -= height) {
    second.drawLine({ start: { x: edges[0], y }, end: { x: edges[2], y }, thickness: .8 });
  }
  [['No.', 'Record'], ['1.', 'Installation record'], ['2.', 'Release record']].forEach(([label, value], row) => {
    text(second, label, edges[0] + 10, top - row * height - 17, 11);
    text(second, value, edges[1] + 10, top - row * height - 17, 11);
  });
  return pdf.save();
}

export async function wordVisualListScanPdf() {
  const { AnnotationMode, getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const require = createRequire(import.meta.url);
  const standardFontDataUrl = join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts').replaceAll('\\', '/') + '/';
  const task = getDocument({ data: await wordVisualListPdf(), standardFontDataUrl, disableFontFace: true, useSystemFonts: false });
  const scan = await PDFDocument.create();
  try {
    const original = await task.promise;
    for (let number = 1; number <= original.numPages; number++) {
      const page = await original.getPage(number);
      const viewport = page.getViewport({ scale: 1.65 });
      const surface = original.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
      try {
        await page.render({ canvas: surface.canvas, viewport, annotationMode: AnnotationMode.DISABLE }).promise;
        const image = await scan.embedPng(surface.canvas.toBuffer('image/png'));
        if (number === 1) {
          scan.addPage([612, 792]).drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
        } else {
          const rotated = scan.addPage([824, 655]);
          rotated.setCropBox(11, 14, 792, 612);
          rotated.setRotation(degrees(90));
          rotated.drawImage(image, { x: 803, y: 14, width: 612, height: 792, rotate: degrees(90) });
        }
      } finally { original.canvasFactory.destroy(surface); }
    }
    return await scan.save();
  } finally { await task.destroy(); }
}

export async function wordCjkListScanPdf(page, {
  extendedGrid = false, interruptedDivider = false, nativeCaption = false, missedGlyph = false,
} = {}) {
  const scans = await page.evaluate(async ({ extendedGrid, interruptedDivider, missedGlyph }) => {
    const font = new FontFace('ChecklistFixture', 'url(' + new URL('engines/pdf-edit/NotoSansCJKsc-Regular.otf', document.baseURI) + ')');
    document.fonts.add(await font.load());
    const canvas = document.createElement('canvas');
    canvas.width = 1224;
    canvas.height = 1584;
    const context = canvas.getContext('2d');
    return ['2、', '2.', '2、', null, '2、'].map((second, index) => {
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#121c16';
      context.font = '54px ChecklistFixture';
      context.fillText('设备检查清单', 110, 145);
      context.font = '38px ChecklistFixture';
      if (!second) {
        const values = [['序号', '检查记录'], ['1.', '检查记录 00047'], ['2.', '测量值 12.50'], ['3.', '保留原件']];
        if (extendedGrid) {
          values.push(['', '等待复核'], ['', '空白保留'], ['003', '保持原值']);
          context.fillStyle = '#d7e6df';
          context.fillRect(110, 505, 190, 75);
          context.fillStyle = '#121c16';
          context.fillRect(154, 607, 2, 2);
        }
        const bottom = 205 + values.length * 75;
        context.strokeStyle = '#121c16';
        context.lineWidth = 2;
        context.beginPath();
        for (const x of [110, 300, 980]) {
          context.moveTo(x, 205);
          if (interruptedDivider && x === 300) {
            context.lineTo(x, 294);
            context.moveTo(x, 340);
          }
          context.lineTo(x, bottom);
        }
        for (let y = 205; y <= bottom; y += 75) {
          context.moveTo(110, y);
          context.lineTo(980, y);
        }
        context.stroke();
        values.forEach(([mark, text], row) => {
          context.fillStyle = interruptedDivider && row === 1 ? '#a9adaa' : '#121c16';
          context.fillText(mark, 128, 255 + row * 75);
          context.fillStyle = '#121c16';
          if ((interruptedDivider || missedGlyph) && row === 3) {
            context.font = missedGlyph ? '29px ChecklistFixture' : '32px ChecklistFixture';
            const x = missedGlyph ? 323 : 347;
            context.fillText(text, x, (missedGlyph ? 237 : 238) + row * 75);
            context.fillText('留待归档', x, (missedGlyph ? 266 : 270) + row * 75);
            context.font = '38px ChecklistFixture';
          } else context.fillText(text, 323, 255 + row * 75);
        });
        return canvas.toDataURL('image/png').split(',')[1];
      }
      const quote = index === 2 ? '”' : index === 4 ? '“' : '';
      // Keep the list's stems distinct after PDF.js resamples the scan at 1.5x.
      context.font = '40px ChecklistFixture';
      [['1、', '检查入库数量，确认记录。'], [second, quote + '核对批次编号，保留原件。'],
        ['3、', '填写检查结果，提交报告。']].forEach(([mark, text], row) => {
        context.fillText(mark, 113, 263 + row * 74);
        context.fillText(text, 202, 263 + row * 74);
      });
      if (index === 1) {
        context.font = '38px ChecklistFixture';
        context.fillText('批次 00047。测量值 12.50。', 110, 566);
      }
      return canvas.toDataURL('image/png').split(',')[1];
    });
  }, { extendedGrid, interruptedDivider, missedGlyph });
  const scan = await PDFDocument.create();
  for (const [index, image] of scans.entries()) {
    const png = await scan.embedPng(Buffer.from(image, 'base64'));
    if (index === 2 || index === 3 && extendedGrid) {
      const rotated = scan.addPage([824, 655]);
      rotated.setCropBox(11, 14, 792, 612);
      rotated.setRotation(degrees(90));
      rotated.drawImage(png, { x: 803, y: 14, width: 612, height: 792, rotate: degrees(90) });
      if (index === 3 && nativeCaption) rotated.drawText('Native inspection footer', { x: 440, y: 75, size: 14, rotate: degrees(90) });
    } else scan.addPage([612, 792]).drawImage(png, { x: 0, y: 0, width: 612, height: 792 });
  }
  return scan.save();
}
