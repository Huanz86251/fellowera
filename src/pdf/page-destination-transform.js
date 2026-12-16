import { PDFArray, PDFName, PDFNumber, PDFRef } from 'pdf-lib';
import { affineBounds, affinePoint } from './affine.js';
import { walkPdfObjects } from './pdf-object-graph.js';

const name = PDFName.of;

export function transformPageDestinations(pdf, matrices) {
  walkPdfObjects(pdf.context, (object) => {
    if (!(object instanceof PDFArray) || object.size() < 2) return;
    const page = object.get(0), type = object.lookup(1);
    const matrix = page instanceof PDFRef && matrices.get(page.tag);
    if (!matrix || !(type instanceof PDFName)) return;
    const coordinate = (at) => {
      const value = object.lookup(at);
      return value instanceof PDFNumber && Number.isFinite(value.asNumber()) ? value.asNumber() : null;
    };
    const set = (at, value) => object.set(at, PDFNumber.of(value));
    const x = coordinate(2), y = coordinate(3);
    const [a, b, c, d, e, f] = matrix;
    const axisAligned = b === 0 && c === 0;
    if (type === name('XYZ') && object.size() >= 5) {
      if (x !== null && y !== null) affinePoint(matrix, [x, y]).forEach((value, i) => set(2 + i, value));
      else if (axisAligned) {
        if (x !== null) set(2, a * x + e);
        if (y !== null) set(3, d * y + f);
      }
    } else if (type === name('FitR') && object.size() >= 6) {
      const bounds = [x, y, coordinate(4), coordinate(5)];
      if (bounds.every(Number.isFinite)) affineBounds(matrix, bounds).forEach((value, i) => set(2 + i, value));
    } else if (axisAligned && x !== null && object.size() === 3) {
      if (type === name('FitH') || type === name('FitBH')) set(2, d * x + f);
      if (type === name('FitV') || type === name('FitBV')) set(2, a * x + e);
    }
  }, [pdf.catalog]);
}
