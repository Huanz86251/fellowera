import { biffRecords, biffWorksheetRecords } from './biff-workbook.js';
import { indexedWorksheetColor, normalizeWorksheetFormats, tintWorksheetColor, worksheetBorder, worksheetFont, worksheetRgb } from './worksheet-formatting.js';

const horizontal = [undefined, 'left', 'center', 'right', undefined, 'justify', undefined, 'distributed'];
const vertical = ['top', 'center', 'bottom'];
const themeKeys = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
const singleCellRecords = new Set([0x0006, 0x00d6, 0x00fd, 0x0201, 0x0203, 0x0204, 0x0205, 0x027e]);
const lineStyles = [undefined, 'thin', 'medium', 'dashed', 'dotted', 'thick', 'double', 'hair',
  'mediumDashed', 'dashDot', 'mediumDashDot', 'dashDotDot', 'mediumDashDotDot', 'slantDashDot'];
const extendedColors = { 4: 'fill', 7: 'top', 8: 'bottom', 9: 'left', 10: 'right', 11: 'diagonal', 13: 'text' };
const hexByte = (value) => value.toString(16).padStart(2, '0');
const rgbAt = (view, offset) => [0, 1, 2].map((index) => hexByte(view.getUint8(offset + index))).join('');

function checksumXf(view, data, length, checksum) {
  // BIFF8 XFCRC uses MS-OSHARED's non-reflected 0xAF polynomial.
  for (let offset = data; offset < data + length; offset++) {
    checksum ^= view.getUint8(offset) << 24;
    for (let bit = 0; bit < 8; bit++) checksum = (checksum << 1) ^ ((checksum >>> 31) * 0xaf);
  }
  return checksum >>> 0;
}

function fontName(view, data, length) {
  const count = view.getUint8(data + 14);
  const wide = view.getUint8(data + 15) & 1;
  const stride = wide ? 2 : 1;
  if (16 + count * stride > length) return undefined;
  const points = Array.from({ length: count }, (_, index) => wide
    ? view.getUint16(data + 16 + index * 2, true) : view.getUint8(data + 16 + index));
  return String.fromCharCode(...points);
}

function formattingExtension(view, data, length) {
  const word = (offset) => view.getUint16(offset, true);
  if (length < 20 || word(data) !== 0x087d) return null;
  const style = word(data + 14), count = word(data + 18);
  const colors = {};
  let at = data + 20;
  for (let index = 0; index < count; index++) {
    if (at + 4 > data + length) return null;
    const property = word(at), size = word(at + 2);
    if (size < 4 || at + size > data + length) return null;
    const field = extendedColors[property];
    if (field && size === 20) {
      const type = word(at + 4), shade = view.getInt16(at + 6, true) / 32767;
      const value = type === 2 ? rgbAt(view, at + 8) : view.getUint32(at + 8, true);
      colors[field] = { type, shade, value };
    }
    at += size;
  }
  return { style, colors };
}

// The BIFF8 XF keeps LineStyle nibbles and custom palette indexes in two words.
function borderDefinition(edges, details, color) {
  const lines = [
    ['left', edges & 15, edges >>> 16 & 127], ['right', edges >>> 4 & 15, edges >>> 23 & 127],
    ['top', edges >>> 8 & 15, details & 127], ['bottom', edges >>> 12 & 15, details >>> 7 & 127],
  ];
  const borders = {};
  for (const [side, type, index] of lines) {
    const line = worksheetBorder(lineStyles[type], color(side, index));
    if (line) borders[side] = line;
  }
  const diagonals = edges >>> 30;
  if (diagonals) {
    const line = worksheetBorder(lineStyles[details >>> 21 & 15], color('diagonal', details >>> 14 & 127));
    if (line && diagonals & 1) borders.diagonalDown = line;
    if (line && diagonals & 2) borders.diagonalUp = line;
  }
  return Object.keys(borders).length ? borders : undefined;
}

export function readBiffWorksheetFormatting(workbook, theme = []) {
  if (!workbook) return null;
  const { view } = workbook;
  const word = (offset) => view.getUint16(offset, true);
  const palette = [], fonts = [], xfs = [];
  const extensions = new Map();
  let checksum = 0, expectedCount, expectedChecksum;
  for (const { type, data, length } of biffRecords(view, 0)) {
    if (type === 0x0092 && length >= 2 && word(data) <= 56 && 2 + word(data) * 4 <= length) {
      for (let index = 0; index < word(data); index++) {
        const at = data + 2 + index * 4;
        palette[index + 8] = rgbAt(view, at);
      }
    }
    if (type === 0x0031 && length >= 16) {
      if (fonts.length === 4) fonts.push(undefined); // BIFF reserves font index four.
      const flags = word(data + 2), underline = view.getUint8(data + 10);
      fonts.push({
        face: fontName(view, data, length), size: word(data) / 20,
        bold: word(data + 6) > 400, italic: Boolean(flags & 2), strike: Boolean(flags & 8),
        underline: underline ? underline === 2 || underline === 0x22 ? 'double' : 'single' : undefined,
        colorIndex: word(data + 4),
      });
    }
    if (type === 0x00e0 && length >= 20) {
      checksum = checksumXf(view, data, length, checksum);
      const alignment = view.getUint8(data + 6);
      const borderEdges = view.getUint32(data + 10, true), borderDetails = view.getUint32(data + 14, true);
      const pattern = borderDetails >>> 26;
      xfs.push({
        fontId: word(data), fillIndex: pattern === 1 ? word(data + 18) & 0x7f : undefined,
        align: horizontal[alignment & 7], vertical: vertical[alignment >> 4 & 7],
        borderEdges, borderDetails,
      });
    }
    if (type === 0x087c && length === 20 && word(data) === 0x087c) {
      expectedCount = word(data + 14);
      expectedChecksum = view.getUint32(data + 16, true);
    }
    if (type === 0x087d) {
      const extension = formattingExtension(view, data, length);
      if (extension) extensions.set(extension.style, extension.colors);
    }
  }
  // An editor that updates the parent formats can leave older color extensions behind.
  if (expectedCount !== xfs.length || expectedChecksum !== checksum) extensions.clear();
  const color = (index) => index === 64 || index === 0x7fff ? '#000000' : index === 65 ? '#ffffff' : indexedWorksheetColor(index, palette);
  const themeColors = new Map(theme.map(({ name, rgb }) => [name, worksheetRgb(rgb)]));
  function fullColor(ext) {
    if (!ext) return undefined;
    let base;
    if (ext.type === 1) base = color(ext.value);
    if (ext.type === 2) base = worksheetRgb(ext.value);
    if (ext.type === 3) base = themeColors.get(themeKeys[ext.value]);
    return tintWorksheetColor(base, ext.shade);
  }
  const faces = fonts.map((font) => font && worksheetFont({ ...font, color: color(font.colorIndex) ?? '#000000' }));
  const definitions = xfs.map(({ fontId, fillIndex, align, vertical: anchor, borderEdges, borderDetails }, index) => {
    const extension = extensions.get(index);
    const face = faces[fontId] ?? faces[0];
    const text = fullColor(extension?.text);
    return {
      font: face && text ? { ...face, color: text } : face,
      fill: fillIndex === undefined ? undefined : fullColor(extension?.fill) ?? color(fillIndex),
      align, vertical: anchor,
      borders: borderDefinition(borderEdges, borderDetails, (side, index) => fullColor(extension?.[side]) ?? color(index)),
    };
  });
  const styles = normalizeWorksheetFormats(definitions, definitions[0]);
  if (!styles.some(Boolean)) return null;

  return {
    styles,
    styleCells(index, put) {
      for (const { type, length, data } of biffWorksheetRecords(workbook, index)) {
        if (length < 6) continue;
        if (singleCellRecords.has(type)) {
          const style = word(data + 4);
          if (styles[style]) put(word(data), word(data + 2), style);
        } else if (type === 0x00bd || type === 0x00be) {
          const stride = type === 0x00bd ? 6 : 2;
          const first = word(data + 2), last = word(data + length - 2);
          if (first > last || last >= 256 || length !== 6 + (last - first + 1) * stride) continue;
          const row = word(data);
          for (let column = first; column <= last; column++) {
            const style = word(data + 4 + (column - first) * stride);
            if (styles[style]) put(row, column, style);
          }
        }
      }
    },
  };
}
