// The standard spreadsheet palette is shared by SpreadsheetML and BIFF8.
const indexedColors = (
  '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF ' +
  '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF ' +
  '800000 008000 000080 808000 800080 008080 C0C0C0 808080 ' +
  '9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF ' +
  '000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF ' +
  '00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 ' +
  '3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 ' +
  '003366 339966 003300 333300 993300 993366 333399 333333'
).split(' ');

const borderStyles = new Set(['thin', 'medium', 'thick', 'hair', 'double', 'dashed', 'dotted',
  'mediumDashed', 'dashDot', 'mediumDashDot', 'dashDotDot', 'mediumDashDotDot', 'slantDashDot']);

export function worksheetRgb(hex) {
  const match = /^(?:[\da-f]{2})?([\da-f]{6})$/iu.exec(hex ?? '');
  return match ? '#' + match[1].toLowerCase() : undefined;
}

export function indexedWorksheetColor(index, palette) {
  return worksheetRgb(palette?.[index] ?? indexedColors[index]);
}

export function tintWorksheetColor(color, amount) {
  if (!color || !amount || !Number.isFinite(amount) || Math.abs(amount) > 1) return color;
  const rgb = [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16));
  const light = (Math.max(...rgb) + Math.min(...rgb)) / 2;
  const next = amount < 0 ? light * (1 + amount) : light + (255 - light) * amount;
  const chroma = 255 - Math.abs(2 * light - 255);
  const factor = chroma ? (255 - Math.abs(2 * next - 255)) / chroma : 0;
  return '#' + rgb.map((channel) => Math.round(next + (channel - light) * factor).toString(16).padStart(2, '0')).join('');
}

export function worksheetFont({ face, size, color, bold, italic, underline, strike }) {
  const fontFace = /^[\p{L}\p{N} ._()/-]{1,96}$/u.test(face ?? '') ? face : undefined;
  const fontSize = Number(size);
  return {
    fontFace, fontSize: fontSize >= 1 && fontSize <= 409 ? fontSize : undefined,
    color, bold: Boolean(bold), italic: Boolean(italic), underline, strike: Boolean(strike),
  };
}

export function worksheetBorder(style, color = '#000000') {
  return borderStyles.has(style) ? { style, color } : undefined;
}

export function worksheetVisualFormat({ font, fill, align, vertical, borders }, defaultVertical = 'bottom') {
  return { ...font, fill, align, vertical: vertical ?? defaultVertical, ...(borders && { borders }) };
}

export function normalizeWorksheetFormats(styles, normal = {}) {
  const normalFont = JSON.stringify(normal.font);
  return styles.map((style) => {
    if (!style) return undefined;
    const { font, fill, align, vertical, borders } = style;
    if (borders || fill || align && align !== normal.align || vertical && vertical !== (normal.vertical ?? 'bottom') ||
        font && JSON.stringify(font) !== normalFont) {
      return worksheetVisualFormat(style, normal.vertical);
    }
    return undefined;
  });
}

export function worksheetFormatGrid(styles, rows, columns) {
  let indices;
  return {
    add(row, column, index) {
      if (styles?.[index]) {
        indices ??= new Uint32Array(rows * columns);
        indices[row * columns + column] = index + 1;
      }
    },
    snapshot() { return indices ? { indices, columns, styles } : undefined; },
  };
}

export function worksheetFormatAt(formats, row, column) {
  return formats?.styles[formats.indices[row * formats.columns + column] - 1];
}
