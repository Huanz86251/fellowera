import { orientPaper, standardPaper } from './paper-size.js';

export const bookletPageLimit = 256;
const margin = 18;

export function bookletPlan(indices, { paper = 'a4', binding = 'left' } = {}) {
  if ((paper !== 'a4' && paper !== 'letter') || (binding !== 'left' && binding !== 'right')) {
    throw new Error('Choose a valid booklet paper size and binding.');
  }
  if (!Array.isArray(indices) || !indices.length || indices.length > bookletPageLimit ||
      ![...indices].every((page) => Number.isSafeInteger(page) && page > 0) || new Set(indices).size !== indices.length) {
    throw new Error('Choose valid PDF pages for the booklet.');
  }
  const [width, height] = orientPaper(standardPaper[paper], 'landscape');
  const sheetCount = Math.ceil(indices.length / 4);
  const padded = sheetCount * 4;
  const slotWidth = width / 2 - margin;
  const sides = [];
  for (let index = 0; index < sheetCount; index++) {
    const first = index * 2;
    const last = padded - 1 - first;
    const front = [indices[last], indices[first]];
    const back = [indices[first + 1], indices[last - 1]];
    for (const [side, pair] of [['front', front], ['back', back]]) {
      if (binding === 'right') pair.reverse();
      const slots = pair.map((page, column) => ({
        page: page ?? null,
        x: column === 0 ? margin : width / 2,
        y: margin,
        width: slotWidth,
        height: height - 2 * margin,
      }));
      sides.push({ sheet: index + 1, side, slots });
    }
  }
  return { width, height, sheetCount, blankPages: padded - indices.length, sides };
}
