import { strict as assert } from 'node:assert';
import test from 'node:test';
import { rasterLines } from '../src/pdf/raster-lines.js';
import { alignedTableSuggestions, nextScanCell, scanCellsToCheck, tableGrid, tableRules, trimBlankTableTail } from '../src/pdf/table-grid.js';
import { suggestRuledTableMerges } from '../src/pdf/table-merge-boundaries.js';
import { overlappingScanFragment, rereadScanLabel, scanCellCorrection, scanCellSuggestion, uncertainScanLabel } from '../src/pdf/table-scan-suggestions.js';
import { extractedNumber, suggestedTableNumbers, tableWorkbookPages, tableWorkbookSheets } from '../src/pdf/table-workbook.js';
import { stringCell } from '../src/spreadsheet/cells.js';

test('finds connected table strokes and preserves multiline and empty cells in a ruled layout', () => {
  const horizontal = [10, 30, 70, 95].map((at) => ({ at, start: 20, end: 220 }));
  const vertical = [20, 96, 220].map((at) => ({ at, start: 10, end: 95 }));
  const found = tableRules([...horizontal, { at: 101, start: 2, end: 235 }], vertical, 240, 120, 1);
  assert.deepEqual(found.columns, [20, 96, 220]);
  assert.deepEqual(found.rows, [10, 30, 70, 95]);
  const run = (x, y, text, confidence) => ({ x, y, text, confidence, width: text.length * 5, height: 9 });
  const input = { area: { x: 20, y: 10, width: 200, height: 85 }, rules: { columns: [.38], rows: [20 / 85, 60 / 85] }, runs: [
    run(24, 14, 'Code'), run(100, 14, 'Notes'), run(24, 35, '00041'), run(100, 35, 'Parts'), run(100, 52, 'delivered', 60),
    run(24, 75, '00042'),
  ] };
  const grid = tableGrid(input);
  assert.deepEqual(grid.cells.map((row) => row.map((cell) => cell.text)), [['Code', 'Notes'], ['00041', 'Parts\ndelivered'], ['00042', '']]);
  assert.equal(grid.cells[1][1].low, true);
  assert.equal(tableGrid(input, [.90]).cells[1][0].text, '00041 Parts\ndelivered');
});

test('separates a shaded invoice header and defaults only complete native measure columns to numbers', () => {
  const width = 400, height = 320, top = 21, step = 17;
  const x = [30, 90, 180, 245, 315, 378];
  const stops = Array.from({ length: 17 }, (_, index) => top + step * index);
  const pixels = new Uint8Array(width * height * 4).fill(255);
  const ink = (column, row, shade) => pixels.fill(shade, (row * width + column) * 4, (row * width + column) * 4 + 3);
  for (let row = top; row < stops[1]; row++) for (let column = x[0]; column <= x.at(-1); column++) ink(column, row, 180);
  for (const row of stops) if (row !== stops[1]) for (let column = x[0]; column <= x.at(-1); column++) ink(column, row, 120);
  for (const column of x) for (let row = top; row <= stops.at(-1); row++) ink(column, row, 120);
  const measure = () => {
    const { horizontal, vertical } = rasterLines(pixels, width, height, 1, { shadedRules: true });
    return tableRules(horizontal, vertical, width, height, 1);
  };
  assert.equal(measure().rows.includes(stops[1]), false, 'the edge of a fill alone does not make a separator');
  for (let column = x[0]; column <= x.at(-1); column++) ink(column, stops[1], 120);
  const found = measure();
  assert.deepEqual(found.rows, stops);
  const area = { x: x[0], y: top, width: x.at(-1) - x[0], height: step * 16 };
  const rules = { rows: found.rows.slice(1, -1).map((row) => (row - top) / area.height),
    columns: found.columns.slice(1, -1).map((column) => (column - x[0]) / area.width) };
  const values = [['SKU', 'Description', 'Qty', 'Unit price', 'Amount']];
  for (let row = 1; row <= 15; row++) values.push(['0' + (100 + row), 'Item ' + row, String(row), '12.50', String(row * 12.5)]);
  const runs = values.flatMap((row, rowIndex) => row.map((text, col) => ({
    text, x: x[col] + 7, y: stops[rowIndex] + 3, width: text.length * 4, height: 8,
  })));
  const input = { area, rules, runs };
  const grid = tableGrid(input);
  assert.deepEqual(grid.cells.map((row) => row.map((cell) => cell.text)), values);
  const [table] = tableWorkbookPages([{ number: 1, input, grid }], { header: true });
  const suggested = suggestedTableNumbers(table, '.');
  assert.deepEqual([...suggested], [2, 3, 4]);
  const [sheet] = tableWorkbookSheets([table], { header: true, decimal: '.', stringCell, numericColumns: () => suggested });
  assert.deepEqual([...sheet.rows][1], [
    { type: 's', raw: '0101' }, { type: 's', raw: 'Item 1' }, { type: 'n', raw: '1' },
    { type: 'n', raw: '12.5' }, { type: 'n', raw: '12.5' },
  ]);
  assert.deepEqual([...suggestedTableNumbers({ ...table, nativeRuled: false }, '.')], []);
  assert.deepEqual([...suggestedTableNumbers({ ...table, headerRows: new Set() }, '.')], []);
});

test('rereads only a low-confidence label beside an unchanged, positioned decimal', () => {
  const label = { x: 10, y: 10, width: 17, height: 9, line: 3, confidence: 60, text: 'LOG' };
  const value = { x: 32, y: 10, width: 18, height: 9, line: 3, confidence: 96, text: '12.50' };
  const cellBox = { x: 0, y: 0, width: 60, height: 30 };
  const evidence = (left, right) => ({ sourceRuns: [left, right].map((run) => ({ run })) });
  assert.equal(uncertainScanLabel(evidence({ ...label, confidence: 66 }, value)), undefined);
  const neighbor = (text, confidence = 95) => ({ sourceRuns: [{ run: { text, confidence } }] });
  const above = neighbor('检查'), below = neighbor('保留');
  const ambiguous = { ...label, confidence: 69 };
  const row = evidence(ambiguous, value);
  assert.deepEqual(uncertainScanLabel(row, above, below), { label: ambiguous, value });
  assert.equal(uncertainScanLabel(row, above, undefined), undefined);
  assert.equal(uncertainScanLabel(row, above, neighbor('RPM')), undefined);
  assert.equal(uncertainScanLabel(row, neighbor('检查', 55), below), undefined);
  assert.equal(uncertainScanLabel(row, above, { ...below, crossing: true }), undefined);
  assert.equal(uncertainScanLabel(evidence({ ...label, confidence: 76 }, value), above, below), undefined);
  assert.equal(uncertainScanLabel(evidence(label, { ...value, line: 4 })), undefined);
  const original = uncertainScanLabel(evidence(label, value));
  function read(number, x = 32) {
    const words = [
      { text: '測定', confidence: 95, bbox: { x0: 10, y0: 10, x1: 28, y1: 20 } },
      { text: number, confidence: 95, bbox: { x0: x, y0: 10, x1: x + 18, y1: 19 } },
    ];
    return { text: '測定 ' + number, confidence: 95, origin: { x: 0, y: 0 }, scale: 1,
      blocks: [{ paragraphs: [{ lines: [{ words }] }] }] };
  }
  assert.deepEqual(rereadScanLabel(read('12.50'), cellBox, cellBox, original), { ...label, text: '測定' });
  assert.equal(rereadScanLabel(read('12.80'), cellBox, cellBox, original), undefined);
  assert.equal(rereadScanLabel(read('12.50', 40), cellBox, cellBox, original), undefined);
});

test('changes only a low-confidence Han glyph between matching neighbors', () => {
  const run = (text, x, confidence = 95) => ({ text, x, y: 10, width: 8, height: 9, line: 3, confidence });
  const before = run('等', 10), label = run('竺', 20, 72), after = run('复核', 30);
  const original = uncertainScanLabel({ sourceRuns: [before, label, after].map((run) => ({ run })) });
  const cellBox = { x: 0, y: 0, width: 60, height: 30 };
  function read(left, middle) {
    const words = [run(left, 10), run(middle, 20), after].map(({ text, x, y, width, height, confidence }) => ({
      text, confidence, bbox: { x0: x, y0: y, x1: x + width, y1: y + height },
    }));
    return { text: left + middle + after.text, confidence: 93, origin: { x: 0, y: 0 }, scale: 1,
      blocks: [{ paragraphs: [{ lines: [{ words }] }] }] };
  }
  assert.deepEqual(rereadScanLabel(read('等', '待'), cellBox, cellBox, original), { ...label, text: '待' });
  assert.equal(rereadScanLabel(read('第', '待'), cellBox, cellBox, original), undefined);
  assert.equal(rereadScanLabel(read('等', '竺'), cellBox, cellBox, original), undefined);
});

test('converts only explicitly parseable numbers and keeps identifiers and formula text intact', () => {
  assert.equal(extractedNumber('1,240.50', '.'), '1240.5');
  assert.equal(extractedNumber('−1.234,50', ','), '-1234.5');
  assert.equal(extractedNumber('0,00', ','), '0');
  assert.equal(extractedNumber('1 240,50', ','), '1240.5');
  assert.equal(extractedNumber('2\u00a0345,75', ','), '2345.75');
  assert.equal(extractedNumber('−1\u202f234\u202f567,25', ','), '-1234567.25');
  assert.equal(extractedNumber('1 240.50', '.'), '1240.5');
  for (const input of ['00007', '0001.25', '1234567890123456', '8901234567890000', '1,22.0', '23%', '05/06', '=2+3', '1e17']) {
    assert.equal(extractedNumber(input, '.'), null, input);
  }
  for (const input of ['12 34,50', '1  240,50', '1\t240,50', '000 017,50', '1.240 345,50', '1 240 345 678 912 345,50']) {
    assert.equal(extractedNumber(input, ','), null, input);
  }
});

test('converts Arabic-script numbers in opted-in columns and keeps ambiguous values as text', () => {
  const printed = '١٬٢٣٤٫٥٠';
  for (const decimal of ['.', ',']) assert.equal(extractedNumber(printed, decimal), '1234.5');
  assert.equal(extractedNumber('٣٦', '.'), '36');
  assert.equal(extractedNumber('−۱٬۲۳۴٫۵۰', '.'), '-1234.5');
  assert.equal(extractedNumber('۱۲۳۴,۵۰', ','), '1234.5');
  for (const literal of ['٠٠١٧', '١٬٢٣', '١٬٢٣٤.٥٠', '١,٢٣٤٫٥٠', '١٢٣٤٥٦٧٨٩٠١٢٣٤٥٦', '①']) {
    assert.equal(extractedNumber(literal, '.'), null, literal);
  }
  const cells = [[{ text: printed }, { text: printed }]];
  const options = { header: false, decimal: '.', stringCell, numericColumns: () => new Set([0]) };
  const [sheet] = tableWorkbookSheets([{ width: 2, cells }], options);
  assert.deepEqual([...sheet.rows][0], [{ type: 'n', raw: '1234.5' }, { type: 's', raw: printed }]);
});

test('suggests only positioned OCR additions and retains the first reading of each source line', () => {
  const area = { x: 5, y: 10, width: 190, height: 140 };
  const cellBox = { x: 25, y: 30, width: 110, height: 100 };
  const origin = { x: 20, y: 20 };
  const scale = 2;
  const line = (text, y, confidence = 97) => ({
    text,
    words: [{ symbols: [...text].map((glyph, at) => ({
      text: glyph, confidence, bbox: { x0: 4 + at * 20, y0: y, x1: 21 + at * 20, y1: y + 16 },
    })) }],
  });
  const read = (...lines) => ({
    origin, scale, confidence: 96, text: lines.map(({ text }) => text).join('\n'), blocks: [{ paragraphs: [{ lines }] }],
  });
  const cell = {
    text: '留原件\n003.',
    sourceRuns: [
      { offset: 0, run: { x: 37, y: 40, width: 28.5, height: 8 } },
      { offset: 4, run: { x: 27, y: 69, width: 38.5, height: 9 } },
    ],
  };
  const first = line('保留原件', 20), second = line('003.', 80), third = line('继续', 135);
  const uncovered = (bounds) => bounds.x === 27 && bounds.y === 40 || bounds.y > 90 ? bounds : undefined;
  const suggest = (result, ink = uncovered) => scanCellSuggestion(result, area, cell, cellBox, ink);
  assert.deepEqual(suggest(read(first, second, third)), {
    x: 27, y: 40, width: 18.5, height: 65.5, original: cell.text,
    suggestion: { text: '保留原件\n003.\n继续', additions: [{ start: 0, end: 1 }, { start: 10, end: 11 }, { start: 11, end: 12 }] },
  });
  assert.equal(suggest(read(line('留原件', 20), second)), undefined);
  assert.equal(suggest(read(line('保留文件', 20), second)), undefined);
  assert.equal(suggest(read(first, line('003', 80))), undefined);
  assert.equal(suggest(read(first, line('003.', 97))), undefined);
  assert.equal(suggest(read(line('保留原件', 20, 80), second)), undefined);
  assert.equal(suggest(read(first, second), () => undefined), undefined);
});

test('offers a reviewed correction for a cross-line OCR fragment only when both scoped reads agree', () => {
  const cellBox = { x: 0, y: 0, width: 100, height: 40 };
  const cell = { text: '件\n相\n留待归档', sourceRuns: [
    { offset: 0, run: { x: 35, y: 5, width: 8, height: 8, confidence: 95 } },
    { offset: 2, run: { x: 25, y: 5, width: 10, height: 23, confidence: 0 } },
    { offset: 4, run: { x: 5, y: 20, width: 38, height: 8, confidence: 92 } },
  ] };
  const line = (text, y) => ({ text, words: [{ symbols: [...text].map((glyph, index) => ({
    text: glyph, confidence: 96, bbox: { x0: 5 + index * 10, y0: y, x1: 13 + index * 10, y1: y + 8 },
  })) }] });
  const read = (...lines) => ({ origin: { x: 0, y: 0 }, scale: 1, confidence: 92,
    text: lines.map(({ text }) => text).join('\n'), blocks: [{ paragraphs: [{ lines }] }],
  });
  const repeat = read(line('保留原件', 5), line('留待归档', 20));
  const first = { ...repeat, confidence: 83 };
  const inputs = { first, repeat, area: cellBox, cell, cellBox, fragment: overlappingScanFragment(cell),
    uncoveredInk: (bounds) => bounds.y === 5 && bounds.x < 25 ? bounds : undefined };
  assert.equal(inputs.fragment, 1);
  assert.deepEqual(scanCellCorrection(inputs), { x: 5, y: 5, width: 18, height: 8, original: cell.text,
    suggestion: { text: repeat.text, additions: [{ start: 0, end: 4 }], correction: true } });
  assert.equal(scanCellCorrection({ ...inputs, repeat: { ...repeat, confidence: 85 } }), undefined);
  assert.equal(scanCellCorrection({ ...inputs, first: read(line('保留旧件', 5), line('留待归档', 20)) }), undefined);
  assert.equal(scanCellCorrection({ ...inputs, uncoveredInk: () => undefined }), undefined);
  assert.equal(scanCellCorrection({ ...inputs, uncoveredInk: (bounds) => bounds.y === 5 && bounds.x === 35 ? bounds : undefined }), undefined);
  const lowGlyph = structuredClone(repeat);
  lowGlyph.blocks[0].paragraphs[0].lines[0].words[0].symbols[1].confidence = 17;
  assert.equal(scanCellCorrection({ ...inputs, repeat: lowGlyph }), undefined);
  const spaced = { ...cell, text: '件\n相\n留待 归档' };
  assert.equal(scanCellCorrection({ ...inputs, cell: spaced }).suggestion.text, '保留原件\n留待 归档');
  const moved = read(line('件保留原', 5), line('留待归档', 20));
  assert.equal(scanCellCorrection({ ...inputs, first: moved, repeat: moved }), undefined);
  const changedNeighbor = read(line('保留原件', 5), line('留待处理', 20));
  assert.equal(scanCellCorrection({ ...inputs, first: changedNeighbor, repeat: changedNeighbor }), undefined);
  const short = { ...cell, sourceRuns: cell.sourceRuns.map(({ offset, run }, index) => ({ offset,
    run: index === 1 ? { ...run, height: 8 } : run,
  })) };
  assert.equal(overlappingScanFragment(short), -1);
});

test('checks localized scan marks first and keeps the other uncertain cells in the same review cycle', () => {
  const grid = { cells: [[{ low: true }, {}], [{ unread: {} }, {}], [{}, { low: true }]] };
  const [ink, header, body] = scanCellsToCheck(grid);
  assert.deepEqual([ink, header, body], [{ row: 1, column: 0 }, { row: 0, column: 0 }, { row: 2, column: 1 }]);
  const nextTable = { row: 0, column: 0, tableIndex: 1 };
  const queue = [ink, header, body, nextTable];
  assert.equal(nextScanCell(queue, { row: -1, column: -1 }), ink);
  assert.equal(nextScanCell(queue, ink), header);
  assert.equal(nextScanCell(queue, header), body);
  assert.equal(nextScanCell(queue, body), nextTable);
  assert.equal(nextScanCell(queue, nextTable), ink);
  assert.equal(nextScanCell(queue, { row: -1, column: -1, tableIndex: 1 }), nextTable);
});

test('suggests only separately owned aligned table areas and keeps the final wrapped cell', () => {
  const page = { x: 0, y: 0, width: 560, height: 760 };
  const run = (x, y, text) => ({ x, y, width: text.length * 4.8, height: 10, text });
  const rows = (xs, top, step, cells) => cells.flatMap((row, r) => row.map((text, col) => run(xs[col], top + step * r, text)));
  const left = rows([35, 101], 112, 30, [['Lot', 'State'], ['0007', 'Ready'], ['0023', 'Checked']]);
  left.push(run(101, 183, 'by the depot'));
  const right = rows([313, 441], 117, 23, [['Part', 'Units'], ['0042', '11'], ['0092', '13'], ['0099', '16']]);
  const prose = rows([35, 313], 300, 15, [
    ['The warehouse team checked each box.', 'Everyone returned to their next assignment.'],
    ['The delivery records were in the office.', 'The equipment checks continued after lunch.'],
    ['The shift lead reviewed every document.', 'The maintenance team kept the inventory log.'],
    ['They recorded the results in writing.', 'Each worker received the revised instructions.'],
  ]);
  const entries = [...left, ...right, ...prose];
  const areas = alignedTableSuggestions(entries, page);
  assert.equal(areas.length, 2);
  assert.deepEqual(areas[0].grid.cells[2].map(({ text }) => text), ['0023', 'Checked\nby the depot']);
  assert.deepEqual(areas[1].grid.cells[1].map(({ text }) => text), ['0042', '11']);
  assert.equal(alignedTableSuggestions(entries, page, [areas[0].input.area]).length, 1);
  assert.deepEqual(alignedTableSuggestions(prose, page), []);
});

test('uses consistent ruling endpoints for missing borders without following a single long stroke', () => {
  const horizontal = [10, 30, 70, 95].map((at) => ({ at, start: 20, end: 220 }));
  horizontal[1] = { at: 30, start: 2, end: 236 };
  const vertical = [68, 158].map((at) => ({ at, start: 10, end: 95 }));
  const found = tableRules(horizontal, vertical, 240, 120, 1);
  assert.deepEqual(found.columns, [20, 68, 158, 220]);
  assert.deepEqual(found.rows, [10, 30, 70, 95]);
});

test('trims only an empty manual table band inferred at the crop edge', async (t) => {
  const area = { x: 42, y: 118, width: 529, height: 124 };
  const lines = [8, 38, 88, 118];
  const measure = (closing) => {
    const horizontal = (closing ? [...lines, 124] : lines).map((at) => ({ at, start: 5, end: 521 }));
    const vertical = [5, 89, 255, 319, 404, 521].map((at) => ({ at, start: 8, end: 124 }));
    const result = tableRules(horizontal, vertical, area.width, area.height, 1);
    assert.deepEqual(result.rows, [...lines, 124]);
    return result;
  };
  const runs = [{ y: 149, height: 8 }, { y: 190, height: 8 }, { y: 226, height: 8 }];
  const input = { area, rulings: measure(false), scale: 1, runs };

  await t.test('removes an empty band created by clipping the vertical rules', () => {
    assert.deepEqual(trimBlankTableTail(input), { ...area, height: 118 });
  });
  await t.test('keeps a blank row with a measured closing rule', () => {
    assert.equal(trimBlankTableTail({ ...input, rulings: measure(true) }), area);
  });
  await t.test('keeps a clipped row containing text or pending scan evidence', () => {
    const partialRun = { y: 234, height: 5 };
    const unread = { y: 239, height: 2 };
    assert.equal(trimBlankTableTail({ ...input, runs: [...runs, partialRun] }), area);
    assert.equal(trimBlankTableTail({ ...input, unread: [unread] }), area);
    assert.equal(trimBlankTableTail({ ...input, recognized: true }), area);
    assert.equal(trimBlankTableTail({ ...input, ignored: 1 }), area);
  });
});

test('finds closed ruled spans while retaining incomplete, dotted and pale dividers', () => {
  const width = 300, height = 235;
  const x = [22, 108, 195, 280], y = [24, 70, 117, 163, 211];
  const header = { top: 0, left: 1, bottom: 0, right: 2 };
  const label = { top: 1, left: 0, bottom: 2, right: 0 };

  function suggestions(kind, regions = []) {
    const pixels = new Uint8Array(width * height * 4).fill(242);
    const draw = (vertical, at, start, end, shade = 35) => {
      for (let i = start; i <= end; i++) {
        const offset = (vertical ? i * width + at : at * width + i) * 4;
        pixels.set([shade, shade, shade, 255], offset);
      }
    };
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
    x.forEach((at, col) => draw(true, at, col === 2 ? y[1] : y[0], y.at(-1)));
    y.forEach((at, row) => draw(false, at, row === 2 ? x[1] : x[0], x.at(-1)));
    if (kind === 'dotted') {
      for (let at = y[0] + 1; at < y[1]; at += 5) draw(true, x[2], at, at + 1);
    }
    if (kind === 'partial') {
      draw(true, x[2], y[0], y[0] + 9);
      draw(true, x[2], y[1] - 8, y[1]);
    }
    if (kind === 'pale') draw(true, x[2], y[0], y[1], 223);
    if (kind === 'letter') {
      for (let at = 41; at <= 48; at++) draw(false, at, x[2] - 1, x[2] + 1);
    }
    if (kind === 'open outer edge') {
      for (let at = y[0] + 1; at < y[1]; at++) draw(true, x[3], at, at, 242);
    }
    const { gray, horizontal, vertical } = rasterLines(pixels, width, height, 1);
    const grid = tableRules(horizontal, vertical, width, height, 1);
    return suggestRuledTableMerges(grid, { gray, width, height, scale: 1, regions });
  }

  assert.deepEqual(suggestions('missing'), [header, label]);
  for (const kind of ['dotted', 'partial', 'pale', 'open outer edge', 'letter']) {
    assert.deepEqual(suggestions(kind), [label], kind);
  }
  assert.deepEqual(suggestions('letter', [{ x: 186, y: 40, width: 20, height: 10 }]), [header, label]);
});

test('combines only identical first rows and keeps separately typed worksheet columns', () => {
  const page = (number, rows) => ({ number, grid: { columns: [.5], cells: rows.map((row) => row.map((text) => ({ text }))) } });
  const first = page(4, [['Item', 'Price'], ['0007', '45.00']]);
  const second = page(6, [['Item', 'Price'], ['123456789012345678', '=1+1']]);
  const third = page(7, [['Item', 'Rate'], ['0012', '1.240,55']]);
  const combined = tableWorkbookPages([first, second, third], { byPage: false, header: true, omitHeaders: true });
  assert.equal(combined[0].cells.length, 5);
  assert.equal(combined[0].cells[3][1].text, 'Rate');
  const separate = tableWorkbookPages([first, second, third], { byPage: true, header: true, omitHeaders: true });
  const sheets = tableWorkbookSheets(separate, { header: true, decimal: ',', stringCell, numericColumns: (page) => page === 7 ? new Set([1]) : null,
    pageName: (number) => 'Page ' + number });
  assert.deepEqual(sheets.map((sheet) => sheet.sheetName), ['Page 4', 'Page 6', 'Page 7']);
  assert.deepEqual([...sheets[2].rows][1], [{ type: 's', raw: '0012' }, { type: 'n', raw: '1240.55' }]);
  assert.deepEqual([...sheets[1].rows][1][1], { type: 's', raw: '=1+1' });
});

test('groups several tables per page, keeps each retained header literal and isolates table-specific number choices', () => {
  const record = (number, table, rows, included = true) => ({ number, table, id: number + ':' + table, included,
    grid: { columns: [.45], cells: rows.map((row) => row.map((text) => ({ text }))) } });
  const records = [
    record(4, 1, [['Item', 'Count'], ['0007', '12']]),
    record(4, 2, [['Region', '2025'], ['West', '1.240,55']]),
    record(8, 1, [['Item', 'Count'], ['0008', '11']]),
    record(8, 2, [['Ignore', 'Value'], ['Draft', '2']], false),
  ];
  const settings = { header: true, omitHeaders: true };
  const byTable = tableWorkbookPages(records, { ...settings, layout: 'table' });
  const options = { header: true, decimal: ',', stringCell, numericColumns: (id) => id === '4:2' || id === 4 ? new Set([1]) : null,
    pageName: (number) => 'Page ' + number, tableName: (number, table) => `Page ${number}, table ${table}` };
  const separate = tableWorkbookSheets(byTable, options);
  assert.deepEqual(separate.map((sheet) => sheet.sheetName), ['Page 4, table 1', 'Page 4, table 2', 'Page 8, table 1']);
  assert.equal([...separate[0].rows][1][1].type, 's');
  assert.deepEqual([...separate[1].rows][1][1], { type: 'n', raw: '1240.55' });
  const byPage = tableWorkbookPages(records, { ...settings, layout: 'page' });
  assert.deepEqual(byPage.map(({ number, cells }) => [number, cells.length]), [[4, 4], [8, 2]]);
  assert.equal(byPage[0].mixedColumns, true);
  const mergedPage = [...tableWorkbookSheets(byPage, options)[0].rows];
  assert.deepEqual(mergedPage[2][1], { type: 's', raw: '2025' });
  assert.deepEqual(mergedPage[3][1], { type: 'n', raw: '1240.55' });
  const combined = tableWorkbookPages(records, { ...settings, layout: 'combined' })[0];
  assert.equal(combined.cells.length, 5);
  assert.deepEqual([...combined.headerRows], [0, 2]);
});
