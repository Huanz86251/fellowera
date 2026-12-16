import { cellText, numeric } from './cells.js';

const wideCharacter = /[\u3000-\u9fff\uac00-\ud7af\u{1f000}-\u{3ffff}]/u;
const wideLatin = /[MW@%&]/u;

export function gridText(cell, excel) {
  if (excel && cell?.type === 'n' && cell.display === undefined && numeric.test(cell.raw)) {
    const number = Number(cell.raw);
    if (Number.isFinite(number)) return String(Number(number.toPrecision(15)));
  }
  return cellText(cell);
}

export function gridWidthUnits(text) {
  let units = 0;
  for (const character of text.slice(0, 64)) {
    if (character === '\r' || character === '\n') break;
    units += wideCharacter.test(character) ? 2 : wideLatin.test(character) ? 1.5 : 1;
  }
  return units;
}
