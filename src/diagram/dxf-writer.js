import { dxfIndexedColor, dxfUnitCodes, maxDxfBytes, packDxfUnicode } from './dxf-conventions.js';

const versionCodes = { r2000: 'AC1015', r2010: 'AC1024' };
const standardLineweights = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];
const indexedColors = Array.from({ length: 255 }, (_, i) => Number.parseInt(dxfIndexedColor(i + 1).slice(1), 16));
// The portable canvas displays AutoCAD's foreground index against white.
indexedColors[6] = 0x000000;

const rgbDistance = (left, right) => [16, 8, 0].reduce((sum, shift) => {
  const a = (left >> shift) & 255, b = (right >> shift) & 255;
  return sum + (a - b) ** 2;
}, 0);
const dimensionStyleName = 'FellowEra';
const pair = (code, [x, y]) => [[code, x], [code + 10, y]];
export const dxfPosition = (code, point) => [...pair(code, point), [code + 20, 0]];

function pairs(values) {
  return values.map(([code, value]) => {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('A DXF coordinate is outside the supported range.');
    return code + '\r\n' + value + '\r\n';
  }).join('');
}

function section(name, contents) {
  return pairs([[0, 'SECTION'], [2, name]]) + contents + pairs([[0, 'ENDSEC']]);
}

export function createDxfDrawing({ layers, coordinate, precision, unit, version, viewport, signal, allowEmpty = false }) {
  const modern = version === 'r2010';
  const encode = modern ? (value) => value : packDxfUnicode;
  const text = new TextEncoder();
  let charBytes = 0, serial = 16;
  const handle = () => (serial++).toString(16).toUpperCase();
  const knownLayers = new Map(layers.map((layer) => [layer.id, layer]));
  const layersByName = new Map(layers.map((layer) => [layer.name, layer]));
  if (!layersByName.has('0')) layersByName.set('0', { name: '0' });
  const lineTypes = new Map([['ByBlock', []], ['ByLayer', []], ['Continuous', []]]);
  const fonts = new Map([['Standard', 'arial.ttf']]);
  const colorCache = new Map();
  const blocks = [];
  function layoutBlock(name, title, tab) {
    const block = { name, owner: handle(), layout: handle(), title, tab, rows: [] };
    blocks.push(block);
    return block;
  }
  const model = layoutBlock('*Model_Space', 'Model', 0);
  const paper = layoutBlock('*Paper_Space', 'Layout1', 1);
  const entities = [];
  const groups = [];
  const reactorSlots = new Map();

  function serialize(record) {
    const serialized = pairs(record);
    charBytes += modern ? text.encode(serialized).byteLength : serialized.length;
    if (charBytes > maxDxfBytes) throw new Error('This DXF exceeds 8 MiB. Export a smaller drawing or omit hidden layers.');
    return serialized;
  }

  function paint(color) {
    if (!/^#[\da-f]{6}$/iu.test(color ?? '')) return [];
    if (!colorCache.has(color)) {
      const rgb = Number.parseInt(color.slice(1), 16);
      let index = 7, closest = rgbDistance(rgb, indexedColors[index - 1]);
      for (let i = 0; i < indexedColors.length; i++) {
        const score = rgbDistance(rgb, indexedColors[i]);
        if (score < closest) { closest = score; index = i + 1; }
      }
      colorCache.set(color, modern ? [[62, index], [420, rgb]] : [[62, index]]);
    }
    return colorCache.get(color);
  }

  function pen({ color, width, dash }) {
    const attributes = [...paint(color)];
    if (width > 0) {
      const requested = width * 2540 / 96;
      const weight = standardLineweights.reduce((best, value) =>
        Math.abs(requested - value) < Math.abs(requested - best) ? value : best, 0);
      attributes.push([370, weight]);
    }
    if (dash?.length) {
      const pattern = dash.map((length, i) => (i % 2 ? -length : length) * coordinate.factor);
      const base = pattern.length > 2 ? 'DashDot-' : pattern[0] < -pattern[1] * .45 ? 'Dot-' : 'Dash-';
      const match = [...lineTypes].find(([, stored]) => stored.length === pattern.length && stored.every((value, i) => value === pattern[i]));
      const name = match?.[0] ?? base + lineTypes.size;
      if (!match) lineTypes.set(name, pattern);
      attributes.push([6, name]);
    }
    return attributes;
  }

  function entity(type, layer, style, record, block) {
    const entry = handle();
    const rows = block?.rows ?? entities;
    rows.push(serialize([[0, type], [5, entry]]));
    // Group membership is known only after all pieces of the shape are drawn.
    if (!block) {
      reactorSlots.set(entry, rows.length);
      rows.push('');
    }
    rows.push(serialize([[330, block?.owner ?? model.owner], [100, 'AcDbEntity'],
      [8, encode(knownLayers.get(layer)?.name ?? '0')], ...pen(style), ...record]));
    return entry;
  }

  function dimensionBlock() {
    const block = { name: '*D' + (blocks.length - 1), owner: handle(), rows: [] };
    blocks.push(block);
    return block;
  }

  function dimensionStyle(height) {
    const arrow = Math.max(height * .28, Number.EPSILON);
    return { name: dimensionStyleName, overrides: [
      [1001, 'ACAD'], [1000, 'DSTYLE'], [1002, '{'],
      [1070, 140], [1040, height], [1070, 41], [1040, arrow],
      [1002, '}'],
    ] };
  }

  function font(value, emphasis, face) {
    const cjk = /[\u2e80-\u9fff\uf900-\ufaff\uac00-\ud7af]/u.test(value);
    const family = cjk ? 'CJK' : face === 'mono' ? 'Mono' : face === 'serif' ? 'Serif' : 'Standard';
    const weight = emphasis?.bold ? 'Bold' : '';
    const slant = emphasis?.italic ? 'Italic' : '';
    const name = [family, weight, slant].filter(Boolean).join('-');
    if (!fonts.has(name)) {
      const files = family === 'Mono' ? ['consola', 'consolab', 'consolai', 'consolaz'] :
        family === 'Serif' ? ['times', 'timesbd', 'timesi', 'timesbi'] : ['arial', 'arialbd', 'ariali', 'arialbi'];
      fonts.set(name, cjk ? 'simhei.ttf' : files[(weight ? 1 : 0) + (slant ? 2 : 0)] + '.ttf');
    }
    return name;
  }

  function group(members) {
    if (members.length < 2) return;
    const id = handle();
    groups.push({ id, members });
    for (const member of members) {
      entities[reactorSlots.get(member)] = serialize([[102, '{ACAD_REACTORS'], [330, id], [102, '}']]);
    }
  }

  function finish() {
    signal.throwIfAborted();
    if (!entities.length && !allowEmpty) throw new Error('This drawing has no CAD geometry to export.');
    const layoutDictionary = handle(), groupDictionary = handle(), root = handle();
    const lower = [viewport.left, viewport.bottom], upper = [viewport.right, viewport.top];
    const center = lower.map((value, i) => value + (upper[i] - value) / 2);
    const height = Math.max((viewport.top - viewport.bottom) * 1.15, (viewport.right - viewport.left) * .74, coordinate.factor);
    const tableParts = [];
    function table(type, rows, banner = []) {
      const owner = handle();
      const records = rows.map(({ name, id, kind, codes }) => pairs([[0, type], [type === 'DIMSTYLE' ? 105 : 5, id ?? handle()],
        [330, owner], [100, 'AcDbSymbolTableRecord'], [100, 'AcDb' + kind + 'TableRecord'], [2, encode(name)], ...codes]));
      tableParts.push(pairs([[0, 'TABLE'], [2, type], [5, owner], [330, '0'],
        [100, 'AcDbSymbolTable'], [70, records.length], ...banner]) + records.join('') + pairs([[0, 'ENDTAB']]));
    }
    table('VPORT', [{ name: '*Active', kind: 'Viewport', codes: [[70, 0], ...pair(10, [0, 0]), ...pair(11, [1, 1]),
      ...pair(12, center), ...pair(16, [0, 0]), [36, 1], ...dxfPosition(17, [0, 0]), [40, height],
      [41, 1.5], [42, 50], [51, 0], [68, 0], [71, 0], [72, 100], [73, 1], [74, 1], [75, 0], [76, 0]] }]);
    table('LTYPE', [...lineTypes].map(([name, pattern]) => ({ name, kind: 'Linetype',
      codes: [[70, 0], [3, ''], [72, 65], [73, pattern.length], [40, pattern.reduce((sum, step) => sum + Math.abs(step), 0)],
        ...pattern.flatMap((step) => [[49, step], [74, 0]])] })));
    table('LAYER', [...layersByName.values()].map(({ name, locked, hidden }) => ({ name, kind: 'Layer',
      codes: [[70, locked ? 4 : 0], [62, hidden ? -7 : 7], [6, 'Continuous'], [370, -3]] })));
    const standard = handle();
    table('STYLE', [...fonts].map(([name, file]) => ({ name, id: name === 'Standard' ? standard : undefined, kind: 'TextStyle',
      codes: [[70, 0], [40, 0], [41, 1], [50, 0], [71, 0], [42, 2.5], [3, file], [4, '']] })));
    table('APPID', [{ name: 'ACAD', kind: 'RegApp', codes: [[70, 0]] }]);
    table('DIMSTYLE', [{ name: 'Standard', kind: 'DimStyle', codes: [[70, 0], [40, 1], [140, 2.5], [144, 1],
      [271, precision], [277, 2], [278, 46], [340, standard]] },
    { name: dimensionStyleName, kind: 'DimStyle', codes: [[70, 0], [3, unit !== 'px' ? '<> ' + unit : '<>'],
      [40, 1], [140, 2.5], [144, 1], [78, 8], [271, precision], [277, 2], [278, 46], [340, standard]] }],
    [[100, 'AcDbDimStyleTable'], [71, 2]]);
    table('BLOCK_RECORD', blocks.map(({ name, owner, layout }) => ({ name, id: owner, kind: 'Block',
      codes: layout ? [[340, layout]] : [] })));

    const blockParts = blocks.map(({ name, owner, rows, layout }) =>
      pairs([[0, 'BLOCK'], [5, handle()], [330, owner], [100, 'AcDbEntity'], [8, '0'], [100, 'AcDbBlockBegin'],
        [2, name], [70, layout ? 0 : 1], ...dxfPosition(10, [0, 0]), [3, name], [1, '']]) +
      rows.join('') + pairs([[0, 'ENDBLK'], [5, handle()], [330, owner], [100, 'AcDbEntity'], [8, '0'], [100, 'AcDbBlockEnd']]));
    function dictionary(id, owner, entries) {
      return pairs([[0, 'DICTIONARY'], [5, id], [330, owner], [100, 'AcDbDictionary'], [281, 1],
        ...entries.flatMap(([name, target]) => [[3, name], [350, target]])]);
    }
    const objects = [
      dictionary(root, '0', [['ACAD_GROUP', groupDictionary], ['ACAD_LAYOUT', layoutDictionary]]),
      dictionary(groupDictionary, root, groups.map(({ id }, i) => ['FellowEra-' + (i + 1), id])),
      dictionary(layoutDictionary, root, [[model.title, model.layout], [paper.title, paper.layout]]),
      ...[model, paper].map(({ title, owner, layout, tab }) => pairs([[0, 'LAYOUT'], [5, layout], [330, layoutDictionary],
        [100, 'AcDbPlotSettings'], [1, ''], [4, 'A4'], [44, 297], [45, 210], [70, tab ? 0 : 1024], [72, 1], [142, 1], [143, 1],
        [100, 'AcDbLayout'], [1, title], [70, 1], [71, tab], ...pair(10, [0, 0]), ...pair(11, [297, 210]),
        ...dxfPosition(12, [0, 0]), ...dxfPosition(14, lower), ...dxfPosition(15, upper), ...dxfPosition(13, [0, 0]),
        ...dxfPosition(16, [1, 0]), ...dxfPosition(17, [0, 1]), [76, 1], [330, owner]])),
      ...groups.map(({ id, members }) => pairs([[0, 'GROUP'], [5, id], [330, groupDictionary],
        [100, 'AcDbGroup'], [300, 'FellowEra drawing group'], [70, 0], [71, 1], ...members.map((member) => [340, member])])),
    ];
    const header = pairs([[9, '$ACADVER'], [1, versionCodes[version] ?? versionCodes.r2000], [9, '$DWGCODEPAGE'], [3, 'ANSI_1252'],
      [9, '$HANDSEED'], [5, handle()], [9, '$INSUNITS'], [70, dxfUnitCodes[unit] ?? 0],
      [9, '$MEASUREMENT'], [70, ['mm', 'cm', 'm'].includes(unit) ? 1 : 0], [9, '$LUNITS'], [70, 2], [9, '$LUPREC'], [70, precision],
      [9, '$DIMASSOC'], [280, 1], [9, '$DIMSTYLE'], [2, dimensionStyleName], [9, '$EXTMIN'], ...dxfPosition(10, lower),
      [9, '$EXTMAX'], ...dxfPosition(10, upper), [9, '$TILEMODE'], [70, 1]]);
    const output = new Blob([
      section('HEADER', header), section('TABLES', tableParts.join('')), section('BLOCKS', blockParts.join('')),
      section('ENTITIES', entities.join('')), section('OBJECTS', objects.join('')), pairs([[0, 'EOF']]),
    ], { type: 'application/dxf' });
    if (output.size > maxDxfBytes) throw new Error('This DXF exceeds 8 MiB. Export a smaller drawing or omit hidden layers.');
    return output;
  }

  return { entity, dimensionBlock, dimensionStyle, font, encode, group, finish };
}
