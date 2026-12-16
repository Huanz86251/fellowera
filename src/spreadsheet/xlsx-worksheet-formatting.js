import { indexedWorksheetColor, normalizeWorksheetFormats, tintWorksheetColor, worksheetBorder, worksheetFont, worksheetRgb, worksheetVisualFormat } from './worksheet-formatting.js';

const themeKeys = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
const horizontal = new Set(['left', 'center', 'right', 'justify', 'distributed']);
const vertical = new Set(['top', 'center', 'bottom']);
const borderElements = new Set(['left', 'right', 'top', 'bottom', 'start', 'end', 'diagonal']);
const enabled = (value) => value === undefined || value === '1' || value === 'true';
const disabled = (value) => value === '0' || value === 'false';

function fontProperty(font, kind, attributes) {
  if (kind === 'name') font.face = attributes.val;
  if (kind === 'sz') font.size = attributes.val;
  if (kind === 'scheme') font.scheme = attributes.val;
  if (kind === 'color') font.color = attributes;
  if (kind === 'b') font.bold = enabled(attributes.val);
  if (kind === 'i') font.italic = enabled(attributes.val);
  if (kind === 'strike') font.strike = enabled(attributes.val);
  if (kind === 'u') font.underline = attributes.val === 'none' ? null : attributes.val?.startsWith('double') ? 'double' : 'single';
}

function borderRecord(attributes) {
  return { sides: {}, diagonalDown: attributes.diagonalDown && enabled(attributes.diagonalDown),
    diagonalUp: attributes.diagonalUp && enabled(attributes.diagonalUp) };
}

function borderProperty({ sides }, kind, attributes, parent) {
  if (kind === 'color' && sides[parent]) sides[parent].color = attributes;
  if (borderElements.has(kind) && attributes.style) sides[kind] = { style: attributes.style };
}

function borderDefinition({ sides, diagonalDown, diagonalUp }, color) {
  const diagonal = sides.diagonal;
  const lines = Object.entries({ top: sides.top, right: sides.right ?? sides.end, bottom: sides.bottom, left: sides.left ?? sides.start,
    diagonalDown: diagonalDown && diagonal, diagonalUp: diagonalUp && diagonal });
  const rendered = {};
  for (const [side, entry] of lines) {
    const line = entry && worksheetBorder(entry.style, color(entry.color));
    if (line) rendered[side] = line;
  }
  return Object.keys(rendered).length ? rendered : undefined;
}

export function readXlsxWorksheetFormatting(xml, themeXml, scan) {
  const themeColors = { lt1: 'FFFFFF', dk1: '000000' };
  const themeFonts = {};
  if (themeXml) scan(themeXml, { open({ kind, tag: { attributes } }, stack) {
    if (stack.length !== 4 || stack[1].kind !== 'themeElements') return;
    const parent = stack[3].kind;
    if (stack[2].kind === 'clrScheme' && (kind === 'srgbClr' || kind === 'sysClr')) {
      themeColors[parent] = kind === 'srgbClr' ? attributes.val : attributes.lastClr;
    }
    if (stack[2].kind === 'fontScheme' && kind === 'latin') themeFonts[parent] = attributes.typeface;
  } });
  const fonts = [], fills = [], borders = [], cells = [], bases = [], palette = [], differentials = [];
  const color = (attributes) => {
    if (!attributes) return undefined;
    const base = worksheetRgb(attributes.rgb ?? themeColors[themeKeys[attributes.theme]]) ??
      indexedWorksheetColor(attributes.indexed, palette) ?? (Number(attributes.indexed) === 65 ? '#ffffff' :
        Number(attributes.indexed) === 64 || (enabled(attributes.auto) && attributes.auto !== undefined) ? '#000000' : undefined);
    return tintWorksheetColor(base, Number(attributes.tint));
  };
  scan(xml, { open({ kind, tag: { attributes } }, stack) {
    const group = stack[1]?.kind;
    if (stack.length === 2) {
      if (group === 'fonts' && kind === 'font') fonts.push({});
      if (group === 'fills' && kind === 'fill') fills.push({});
      if (group === 'borders' && kind === 'border') borders.push(borderRecord(attributes));
      if (group === 'cellXfs' && kind === 'xf') cells.push({ ...attributes });
      if (group === 'cellStyleXfs' && kind === 'xf') bases.push({ ...attributes });
      if (group === 'dxfs' && kind === 'dxf') differentials.push({});
    }
    if (group === 'fonts' && stack.length === 3 && stack[2].kind === 'font') {
      fontProperty(fonts.at(-1), kind, attributes);
    }
    if (group === 'fills' && stack[2]?.kind === 'fill') {
      if (stack.length === 3 && kind === 'patternFill') fills.at(-1).solid = attributes.patternType === 'solid';
      if (stack.length === 4 && stack[3].kind === 'patternFill' && kind === 'fgColor') fills.at(-1).color = attributes;
    }
    if (group === 'borders' && stack[2]?.kind === 'border') {
      if (stack.length === 3 || stack.length === 4 && kind === 'color') borderProperty(borders.at(-1), kind, attributes, stack[3]?.kind);
    }
    if (group === 'colors' && stack.length === 3 && stack[2].kind === 'indexedColors' && kind === 'rgbColor') palette.push(attributes.rgb);
    if (kind === 'alignment' && stack.length === 3 && stack[2].kind === 'xf') {
      if (group === 'cellXfs') cells.at(-1).alignment = attributes;
      if (group === 'cellStyleXfs') bases.at(-1).alignment = attributes;
    }
    if (group === 'dxfs' && stack[2]?.kind === 'dxf') {
      const dxf = differentials.at(-1);
      const parent = stack[3]?.kind;
      if (stack.length === 3) {
        if (kind === 'font') dxf.font = {};
        if (kind === 'fill') dxf.fill = {};
        if (kind === 'border') dxf.border = borderRecord(attributes);
        if (kind === 'numFmt') dxf.numberFormat = attributes.formatCode ?? Number(attributes.numFmtId);
      }
      if (parent === 'font' && stack.length === 4) fontProperty(dxf.font, kind, attributes);
      if (parent === 'fill' && stack.length === 4) dxf.fill.pattern = kind === 'patternFill' ? attributes.patternType : 'gradient';
      if (parent === 'fill' && stack.length === 5 && stack[4].kind === 'patternFill' && (kind === 'bgColor' || kind === 'fgColor')) {
        dxf.fill[kind] = attributes;
      }
      if (parent === 'border' && (stack.length === 4 || stack.length === 5 && kind === 'color')) {
        borderProperty(dxf.border, kind, attributes, stack[4]?.kind);
      }
    }
  } });
  const face = (font) => worksheetFont({ ...font, face: font.face || themeFonts[font.scheme + 'Font'], color: color(font.color) });
  const faces = fonts.map((font) => ({ ...face(font), color: color(font.color) ?? '#000000', underline: font.underline ?? undefined }));
  const backgrounds = fills.map((fill) => fill.solid ? color(fill.color) : undefined);
  const outlines = borders.map((border) => borderDefinition(border, color));
  const formats = cells.map((cell) => {
    const inherited = bases[cell.xfId];
    const fontId = disabled(cell.applyFont) ? inherited?.fontId : cell.fontId ?? inherited?.fontId;
    const fillId = disabled(cell.applyFill) ? inherited?.fillId : cell.fillId ?? inherited?.fillId;
    // Excel displays the stored cell border even when applyBorder is false.
    const borderId = cell.borderId ?? inherited?.borderId;
    const alignment = disabled(cell.applyAlignment) ? inherited?.alignment : cell.alignment ?? inherited?.alignment;
    return {
      font: faces[fontId ?? 0], fill: backgrounds[fillId ?? 0], borders: outlines[borderId ?? 0],
      align: horizontal.has(alignment?.horizontal) ? alignment.horizontal : undefined,
      vertical: vertical.has(alignment?.vertical) ? alignment.vertical : 'bottom',
    };
  });
  function differential({ font, fill, border, numberFormat }) {
    const patch = {};
    if (font) {
      const typography = face(font);
      const descriptors = { face: 'fontFace', scheme: 'fontFace', size: 'fontSize', color: 'color',
        bold: 'bold', italic: 'italic', underline: 'underline', strike: 'strike' };
      for (const [field, property] of Object.entries(descriptors)) {
        if (Object.hasOwn(font, field) && typography[property] !== undefined) patch[property] = typography[property];
      }
    }
    if (fill && (!fill.pattern || fill.pattern === 'solid' || fill.pattern === 'none')) {
      // Excel writes a differential solid fill with bgColor and no pattern type.
      const background = color(fill.pattern === 'solid' ? fill.fgColor ?? fill.bgColor : fill.bgColor ?? fill.fgColor);
      if (background) patch.fill = background;
      else if (fill.pattern === 'none') patch.fill = '#ffffff';
    }
    if (border) patch.borders = borderDefinition(border, color);
    if (typeof numberFormat === 'string' || Number.isSafeInteger(numberFormat)) patch.numberFormat = numberFormat;
    return patch;
  }
  return {
    styles: normalizeWorksheetFormats(formats, formats[0]),
    base: formats.map((format) => worksheetVisualFormat(format)),
    differentials: differentials.map(differential),
    color,
  };
}
