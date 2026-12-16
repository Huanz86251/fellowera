import { crc32, deflateSync } from 'node:zlib';
import { PDFDocument, rgb } from 'pdf-lib';

export const chapter = 'chapters/calibration.tex';
export const sourceLead = 'The first calibration stays in the manuscript.';
export const sourceAfter = 'This subsequent observation stays in the manuscript.';

function pngChunk(name, data) {
  const tag = Buffer.from(name);
  const length = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(Buffer.concat([tag, data])));
  return Buffer.concat([length, tag, data, checksum]);
}

export function png(width, height, hue = 0) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const scanline = 1 + width * 3;
  const pixels = Buffer.alloc(height * scanline);
  for (let y = 0; y < height; ++y) {
    for (let x = 0; x < width; ++x) {
      const at = y * scanline + 1 + x * 3;
      pixels[at] = (hue + x * 7) % 256;
      pixels[at + 1] = (125 + y * 5) % 256;
      pixels[at + 2] = (180 + (x % 3) * 12) % 256;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(pixels)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function study({ packages = '', files = {} } = {}) {
  const main = [
    String.raw`\documentclass{article}`,
    packages || String.raw`% \usepackage{graphicx} is a comment here.`,
    String.raw`\begin{document}`,
    'The independent source image experiment.',
    String.raw`\input{chapters/calibration}`,
    String.raw`\end{document}`,
    '',
  ].join('\n');
  const part = [String.raw`\section{Calibration}`, '% Offset marker 🧪', sourceLead, '', sourceAfter, ''].join('\r\n');
  return { main: 'main.tex', engine: 'pdflatex', files: {
    'main.tex': main, [chapter]: part, 'figures/keep.txt': 'This folder already exists.\n', ...files,
  } };
}

export const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="23" height="13" viewBox="0 0 23 13"><rect width="23" height="13" fill="#25795e"/><circle r="4" cx="12" cy="7" fill="#ffe8ad"/></svg>');
export const csv = Buffer.from('sample,reading\nA,4\n');

export async function vectorPdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([38, 24]);
  page.drawRectangle({ x: 3, y: 4, width: 32, height: 15, color: rgb(0.2, 0.55, 0.4) });
  return pdf.save();
}
