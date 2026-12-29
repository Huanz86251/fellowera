const section = (name, groups) => [[0, 'SECTION'], [2, name], ...groups, [0, 'ENDSEC']];
const layer = (name, color, flags = 0, pattern = 'CONTINUOUS') =>
  [[0, 'LAYER'], [2, name], [70, flags], [62, color], [6, pattern]];
const line = (layer, x, y, endX, endY) =>
  [[0, 'LINE'], [8, layer], [10, x], [20, y], [30, 0], [11, endX], [21, endY], [31, 0]];
const insert = (name, x, y, extra = []) => [[0, 'INSERT'], [8, 'Profile'], [2, name], [10, x], [20, y], ...extra];
const block = (name, entities) => [[0, 'BLOCK'], [2, name], [10, 0], [20, 0], ...entities, [0, 'ENDBLK']];
const format = (sections) => sections.flat().join('\r\n') + '\r\n';

const model = [
  [0, 'LWPOLYLINE'], [8, 'Profile'], [90, 4], [70, 1],
  [10, 0], [20, 0], [10, 80], [20, 0], [10, 80], [20, 48], [42, .25], [10, 0], [20, 48],
  [0, 'CIRCLE'], [8, 'Bores'], [10, 16], [20, 18], [40, 5],
  [0, 'CIRCLE'], [8, 'Bores'], [10, 64], [20, 18], [40, 5],
  [0, 'ARC'], [8, 'Profile'], [10, 40], [20, 22], [40, 15], [50, 25], [51, 150],
  ...line('Centre', 0, 18, 80, 18),
  ...line('Construction', 0, 0, 80, 48),
  [0, 'DIMENSION'], [8, 'Notes'], [2, '*D1'], [3, 'Standard'], [70, 32],
  [10, 80], [20, -12], [13, 0], [23, 0], [14, 80], [24, 0], [50, 0],
  [0, 'TEXT'], [8, 'Notes'], [10, 0], [20, 59], [40, 3], [1, 'Mounting plate'],
  [0, 'MTEXT'], [8, 'Notes'], [10, 0], [20, 53], [40, 3], [1, '安装板 / Plaque'],
];

function drawing({ legacy = false, complex = false } = {}) {
  const layers = [
    ...layer('Profile', 7), ...layer('Bores', 5), ...layer('Centre', 1, 4, 'CENTER'),
    ...layer('Construction', -8), ...layer('Notes', 7),
  ];
  const symbols = [[0, 'DIMSTYLE'], [2, 'Standard'], [3, '<> mm'], [140, 2.5], [144, 1], [277, 2]];
  const extra = complex ? [
    ...insert('PAIR', 8, 5, [[41, -2], [42, 1], [50, 90], [70, 2], [44, 6]]),
    ...insert('LOOP', 0, 0),
    [0, 'LINE'], [8, 'Profile'], [10, 0], [20, 0], [30, 0], [11, 4], [21, 0], [31, 5],
    ...line('Notes', 10, 10, 20, 20), [67, 1], [410, 'Paper'],
  ] : [];
  const entities = complex ? model.flatMap((tag) => tag[0] === 50 && tag[1] === 0 ? [
    tag, [1001, 'ACAD'], [1000, 'DSTYLE'], [1002, '{'], [1070, 144], [1040, 2], [1002, '}'],
  ] : [tag]) : model;
  return [
    ...section('HEADER', [
      [9, '$ACADVER'], [1, legacy ? 'AC1015' : 'AC1024'], [9, '$DWGCODEPAGE'], [3, 'ANSI_936'],
      [9, '$INSUNITS'], [70, 4], [9, '$LUPREC'], [70, 2],
    ]),
    ...section('TABLES', [[0, 'TABLE'], [2, 'LAYER'], ...layers, [0, 'ENDTAB'], [0, 'TABLE'], [2, 'DIMSTYLE'], ...symbols, [0, 'ENDTAB']]),
    ...(complex ? section('BLOCKS', [
      ...block('*D1', [...line('0', 0, -12, 80, -12), [0, 'TEXT'], [8, '0'], [10, 36], [20, -11], [40, 3], [1, '160 mm']]),
      ...block('PAIR', [...insert('PIN', 3, 1)]),
      ...block('PIN', [[0, 'CIRCLE'], [8, '0'], [10, 2], [20, 1], [40, 1]]),
      ...block('LOOP', insert('LOOP', 0, 0)),
    ]) : []),
    ...section('ENTITIES', [...entities, ...extra]),
    [0, 'EOF'],
  ];
}

export const plateDxf = format(drawing());
export const complexDxf = format(drawing({ complex: true }));

export function visibilityDxf(allHidden = false) {
  return format([
    ...section('ENTITIES', [
      [0, 'TEXT'], [60, 1], [1, 'DRAFT'], [10, 0], [20, 15], [40, 5],
      ...line('0', 0, 0, 90, 10), [60, 1],
      [0, 'MTEXT'], [60, 1], [1, 'NOTE'], [10, 20], [20, 30], [40, 5],
      [0, 'TEXT'], [60, Number(allHidden)], [1, 'TITLE'], [10, 0], [20, 40], [40, 5],
      [0, 'LWPOLYLINE'], [60, Number(allHidden)], [90, 3], [70, 1], [10, 0], [20, 0], [10, 80], [20, 0], [10, 80], [20, 30],
    ]),
    [0, 'EOF'],
  ]);
}

const attribute = (tag, flags = 0, name = 'Notes') =>
  [[0, 'ATTRIB'], [8, name], [1, tag], [2, tag], [70, flags], [10, 10], [20, 20], [40, 5]];

export const attributeDxf = format([
  ...section('TABLES', [[0, 'TABLE'], [2, 'LAYER'], ...layer('Notes', 7), ...layer('Archive', -1), [0, 'ENDTAB']]),
  ...section('BLOCKS', [
    ...block('PART', [[0, 'TEXT'], [8, '0'], [1, 'PART'], [10, 0], [20, 0], [40, 5]]),
    ...block('ASSEMBLY', [
      ...insert('PART', 10, 5, [[66, 1]]), ...attribute('INNER'), [0, 'SEQEND'],
      ...insert('PART', 20, 5, [[60, 1], [66, 1]]), ...attribute('HIDDEN'), [0, 'SEQEND'],
    ]),
  ]),
  ...section('ENTITIES', [
    ...insert('ASSEMBLY', 0, 0, [[60, 1], [66, 1]]), ...attribute('FIRST'), ...attribute('SECOND', 2, '0'), [0, 'SEQEND'],
    ...attribute('AFTER'),
    ...insert('ASSEMBLY', 50, 0, [[66, 1]]), ...attribute('ON'), ...attribute('OFF', 1), ...attribute('CONST', 2),
    ...attribute('BOTH', 3), ...attribute('MASKED'), [60, 1], [0, 'SEQEND'],
    [0, 'INSERT'], [8, 'Archive'], [2, 'PART'], [10, 70], [20, 0], [66, 1], ...attribute('ARCHIVED'),
    // A missing SEQEND must not extend the attachment to a later record.
    [0, 'TEXT'], [1, 'NEXT'], [10, 110], [20, 5], [40, 5], ...attribute('DETACHED'),
    ...insert('PART', 100, 0, [[66, 1], [67, 1]]), ...attribute('PAPER'), [0, 'SEQEND'],
    ...insert('PART', 110, 0, [[66, 1], [210, 1]]), ...attribute('TILTED'), [0, 'SEQEND'],
    ...insert('PART', 120, 0, [[60, 1]]), ...attribute('FREE'),
  ]),
  [0, 'EOF'],
]);

function hatchPath(points, { flags = 2, closed = 1, bulges = 0 } = {}) {
  return [[92, flags], [72, bulges], [73, closed], [93, points.length],
    ...points.flatMap(([x, y, bulge]) => [[10, x], [20, y], ...(bulge ? [[42, bulge]] : [])]), [97, 0]];
}

function hatch(paths, { count = paths.length, pattern = 'SOLID', solid = 1, color = 0x2760cd, invisible = 0, extra = [] } = {}) {
  return [[0, 'HATCH'], [8, '0'], [420, color], [60, invisible], [100, 'AcDbHatch'], [10, 0], [20, 0], [30, 0],
    [2, pattern], [70, solid], [71, 0], [91, count], ...paths.flat(), [75, 0], [76, 1], [98, 0], ...extra];
}

const ring = (count) => Array.from({ length: count }, (_, i) =>
  [16 + 14 * Math.cos(i * 2 * Math.PI / count), 16 + 14 * Math.sin(i * 2 * Math.PI / count)]);
const outside = hatchPath([[0, 0], [32, 0], [32, 32], [0, 32]], { flags: 3 });
const inside = hatchPath([[8, 8], [24, 8], [24, 24], [8, 24]]);
export const solidHatchLimitsDxf = format([
  ...section('HEADER', [[9, '$ACADVER'], [1, 'AC1024'], [9, '$INSUNITS'], [70, 4]]),
  ...section('ENTITIES', [
    ...line('0', -2, -2, 34, -2),
    ...hatch([hatchPath(ring(96), { flags: 18 })], { color: 0x208863 }),
    ...hatch([outside, inside]),
    ...hatch([outside, inside], { count: 1 }),
    ...hatch([hatchPath(ring(97))]),
    ...hatch([hatchPath([[0, 0], [32, 32], [0, 32], [24, 0]])]),
    ...hatch([hatchPath([[0, 0], [32, 0], [16, 0]])]),
    ...hatch([hatchPath([[0, 0, 0.2], [32, 0], [32, 32], [0, 32]], { bulges: 1 })]),
    ...hatch([hatchPath([[0, 0], [32, 0], [32, 32]], { closed: 0 })]),
    ...hatch([outside], { pattern: 'ANSI31', solid: 0 }),
    ...hatch([outside], { extra: [[450, 1]] }),
    ...hatch([outside], { invisible: 1 }),
    ...hatch([outside], { extra: [[210, 0], [220, 0.6], [230, 0.8]] }),
    ...hatch([outside], { extra: [[210, 0], [220, 0], [230, -1]] }),
  ]),
  [0, 'EOF'],
]);

export function legacyPlateDxf() {
  const [prefix, suffix] = format(drawing({ legacy: true })).split('安装板');
  return Buffer.concat([Buffer.from(prefix, 'ascii'), Buffer.from([0xb0, 0xb2, 0xd7, 0xb0, 0xb0, 0xe5]), Buffer.from(suffix, 'ascii')]);
}

export function binaryPlateDxf() {
  const groups = drawing().map(([code, value]) => {
    const key = Buffer.alloc(2);
    key.writeUInt16LE(code);
    if (typeof value === 'string') return Buffer.concat([key, Buffer.from(value + '\0')]);
    if ([62, 70, 90, 277].includes(code)) {
      const cell = Buffer.alloc(code === 90 ? 4 : 2);
      if (code === 90) cell.writeInt32LE(value);
      else cell.writeInt16LE(value);
      return Buffer.concat([key, cell]);
    }
    const cell = Buffer.alloc(8);
    cell.writeDoubleLE(value);
    return Buffer.concat([key, cell]);
  });
  return Buffer.concat([Buffer.from('AutoCAD Binary DXF\r\n\x1a\0'), ...groups]);
}
