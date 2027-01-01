import { previewPrefix } from '../shared/text-segments.js';
import { maxLayerName } from './layers.js';
import { clamp, importedCaption } from './model.js';
import { booleanCell, cellValue, numberCell, visioNumber, visioPixels } from './visio-geometry.js';

export const parts = (node, name) => node?.children.filter((entry) => entry.name === name) ?? [];
export const part = (node, name) => node?.children.find((entry) => entry.name === name);
export const sheets = (node) => parts(part(node, 'Shapes'), 'Shape');
export const sheetCells = (node) => new Map(parts(node, 'Cell').map((entry) => [entry.attrs.n?.toLowerCase(), entry]));

export function sheetSections(base, local, name) {
  const found = new Map();
  for (const [node, own] of [[base, false], [local, true]]) {
    for (const entry of parts(node, 'Section').filter((item) => item.attrs.n?.toLowerCase() === name)) {
      const index = entry.attrs.ix ?? '0';
      if (entry.attrs.del === '1') { found.delete(index); continue; }
      const current = found.get(index) ?? { cells: new Map(), rows: new Map() };
      for (const [key, value] of sheetCells(entry)) current.cells.set(key, value);
      for (const [at, child] of parts(entry, 'Row').entries()) {
        const id = child.attrs.ix ?? child.attrs.nu ?? child.attrs.n ?? String(at);
        if (child.attrs.del === '1') { current.rows.delete(id); continue; }
        const row = current.rows.get(id) ?? { cells: new Map(), own: new Set() };
        row.kind = child.attrs.t ?? row.kind;
        for (const [key, value] of sheetCells(child)) {
          row.cells.set(key, value);
          if (own) row.own.add(key);
        }
        current.rows.set(id, row);
      }
      found.set(index, current);
    }
  }
  return [...found.values()].map((section) => ({ ...section, rows: new Map([...section.rows].sort(([a], [b]) => Number(a) - Number(b))) }));
}

const lineKeys = /^(?:line|beginarrow|endarrow|quickstyleline)/;
const fillKeys = /^(?:fill|shdw|quickstylefill)/;
const colorDefaults = ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff'];
const themeNames = ['dk1', 'lt1', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'bkgnd'];

export function visioStyles(document, theme) {
  const styles = new Map(parts(part(document, 'StyleSheets'), 'StyleSheet').map((entry) => [entry.attrs.id, entry]));
  const palette = new Map(parts(part(document, 'Colors'), 'ColorEntry').map((entry) => [entry.attrs.ix, entry.attrs.rgb]));
  const colors = part(part(theme, 'themeElements'), 'clrScheme');
  const colorValue = (node) => {
    const raw = part(node, 'srgbClr')?.attrs.val ?? part(node, 'sysClr')?.attrs.lastclr;
    return /^[\da-f]{6}$/i.test(raw ?? '') ? '#' + raw.toLowerCase() : undefined;
  };
  const extensions = parts(part(colors, 'extLst'), 'ext');
  const background = extensions.map((entry) => part(entry, 'bkgnd')).find(Boolean);
  const themed = themeNames.map((name) => colorValue(name === 'bkgnd' ? background : part(colors, name)));
  const variants = extensions.flatMap((entry) => parts(part(entry, 'variationClrSchemeLst'), 'variationClrScheme'));

  function styleChain(id, category) {
    const visited = new Set();
    const nodes = [];
    let next = styles.get(id);
    while (next && !visited.has(next)) {
      visited.add(next);
      nodes.unshift(next);
      next = styles.get(next.attrs[category]);
    }
    return nodes;
  }

  function resolve(base, local) {
    const sheets = new Map();
    const chain = (kind) => styleChain(local?.attrs[kind] ?? base?.attrs[kind], kind);
    for (const kind of ['linestyle', 'fillstyle', 'textstyle']) {
      for (const source of chain(kind)) {
        for (const [key, value] of sheetCells(source)) {
          const category = lineKeys.test(key ?? '') ? 'linestyle' : fillKeys.test(key ?? '') ? 'fillstyle' : 'textstyle';
          if (category === kind) sheets.set(key, value);
        }
      }
    }
    return new Map([...sheets, ...sheetCells(base), ...sheetCells(local)]);
  }

  function color(value, quick, variant, fallback) {
    const raw = value?.trim().toLowerCase();
    if (/^#[\da-f]{6}$/.test(raw ?? '')) return raw;
    const indexed = palette.get(raw);
    if (/^#[\da-f]{6}$/i.test(indexed ?? '')) return indexed.toLowerCase();
    if (raw !== undefined && /^\d+$/.test(raw) && colorDefaults[Number(raw)]) return colorDefaults[Number(raw)];
    const index = visioNumber(quick, -1);
    if (index >= 100 && index <= 106) {
      const scheme = variants[variant] ?? variants[0];
      return colorValue(part(scheme, 'varColor' + (index - 99))) ?? fallback;
    }
    return themed[index] ?? fallback;
  }

  function characterStyles(base, local, index) {
    const chain = styleChain(local?.attrs.textstyle ?? base?.attrs.textstyle, 'textstyle');
    const get = (entry) => sheetSections(null, entry, 'character')[0]?.rows;
    const collected = new Map();
    for (const node of [...chain, base, local]) {
      const rows = get(node);
      const row = rows?.get(index) ?? rows?.get('0');
      if (row) for (const [key, value] of row.cells) collected.set(key, value);
    }
    return collected;
  }
  return { resolve, color, characterStyles };
}

const baseArrows = new Map([[0, 'none'], [1, 'open'], [2, 'open'], [3, 'open'], [4, 'triangle'], [5, 'triangle'],
  [6, 'triangle'], [7, 'hollow'], [8, 'hollow'], [9, 'hollow'], [10, 'classic'], [11, 'classic'], [12, 'classic']]);
const lineStyles = new Map([[0, 'solid'], [1, 'solid'], [2, 'dash'], [3, 'dot'], [4, 'dash-dot'], [9, 'dash'], [10, 'dot'],
  [11, 'dash-dot'], [16, 'dash'], [17, 'dot'], [23, 'dash']]);

export function visioPaint(cells, text, styles, warn) {
  const weight = numberCell(cells, 'lineweight', 1 / visioPixels) * visioPixels;
  const font = numberCell(text, 'size', 13 / visioPixels) * visioPixels;
  if (weight > 16 || font > 72 || font < 10) warn('sizes');
  const fillPattern = numberCell(cells, 'fillpattern', 1);
  const linePattern = numberCell(cells, 'linepattern', 1);
  const variant = numberCell(cells, 'variationcolorindex');
  const color = styles.color(cellValue(cells, 'linecolor'), cellValue(cells, 'quickstylelinecolor'), variant, '#253b45');
  const fill = fillPattern ? styles.color(cellValue(cells, 'fillforegnd'), cellValue(cells, 'quickstylefillcolor'), variant, '#ffffff') : 'none';
  const textColor = styles.color(cellValue(text, 'color'), cellValue(cells, 'quickstylefontcolor'), variant, '#17202a');
  if (fillPattern > 1 || !lineStyles.has(linePattern) || numberCell(cells, 'linecolortrans') || numberCell(cells, 'fillforegndtrans') ||
      numberCell(cells, 'txtangle')) warn('appearance');
  const flags = numberCell(text, 'style');
  return { visibleLine: linePattern !== 0, style: { color, fill, textColor, weight: clamp(weight, 1, 16), fontSize: clamp(font, 10, 72),
    strokeStyle: lineStyles.get(linePattern) ?? 'dash', bold: Boolean(flags & 1), italic: Boolean(flags & 2), underline: Boolean(flags & 4) } };
}

export function visioArrow(cells, key, warn) {
  const index = numberCell(cells, key);
  if (!baseArrows.has(index)) warn('markers');
  return baseArrows.get(index) ?? 'open';
}

function textData(entry) {
  if (!entry) return '';
  // Cached field results sit between the ordinary text runs. Keep their
  // position without evaluating a formula or copying formatting metadata.
  const text = entry.content?.map(run => typeof run === 'string' ? run :
    run.name === 'fld' && run.namespace === entry.namespace ? run.body : '').join('') ?? entry.body;
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
}

export function shapeText(base, local, info, styles, warn) {
  // HideText applies to the label alone, including text inherited from a master.
  // Use the cached result of formulas without evaluating the source expression.
  const field = part(local, 'Text') ?? part(base, 'Text');
  const runs = parts(field, 'cp');
  const first = runs[0]?.attrs.ix ?? '0';
  const cells = styles.characterStyles(base, local, first);
  if (booleanCell(info, 'hidetext')) return { label: '', cells };
  const label = textData(field);
  if (runs.some(({ attrs }) => attrs.ix !== first) || label.length > 160) warn('labels');
  return { label: importedCaption(label), cells };
}

export function visioLayers(pageSheet, warn) {
  const rows = sheetSections(null, pageSheet, 'layer').flatMap(({ rows }) => [...rows]);
  const byIndex = new Map(rows.map(([index, { cells }], i) => [index, { id: i + 1, name: previewPrefix(cellValue(cells, 'name')?.trim() ?? '', maxLayerName) || null,
    ...(!booleanCell(cells, 'visible', true) && { hidden: true }), ...(booleanCell(cells, 'lock') && { locked: true }) }]));
  function layer(cells) {
    const membership = cellValue(cells, 'layermember')?.split(';').map((id) => id.trim()) ?? [];
    const options = membership.flatMap((id) => byIndex.has(id) ? [byIndex.get(id)] : []);
    if (options.length > 1) warn('layers');
    return (options.find((entry) => !entry.hidden && !entry.locked) ?? options.find((entry) => !entry.hidden) ?? options[0])?.id ?? 0;
  }
  return { layer, layers: [{ id: 0, name: null }, ...byIndex.values()] };
}
