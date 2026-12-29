import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import SSF from 'ssf';
import { pageRangeFromCells, pageSelection } from '../../src/pdf/delivery.js';
import { delimitedCell, delimitedReader, delimitedRecord } from '../../src/shared/tabular.js';
import { csvExcelCell } from '../../src/spreadsheet/conversion-types.js';

test('CSV and TSV preserve every cell when a chunk splits a quote, newline or Unicode character', () => {
  const cell = fc.array(fc.oneof(
    fc.string({ unit: 'binary', maxLength: 5 }),
    fc.constantFrom('"', ',', ';', '\t', '\n', '\r', '\r\n', '\uFEFF', '📝', '٣', 'e\u0301'),
  ), { maxLength: 5 }).map(parts => parts.join(''));
  const row = fc.array(cell, { minLength: 1, maxLength: 6 });
  fc.assert(fc.property(fc.array(row, { minLength: 1, maxLength: 6 }), fc.constantFrom(',', ';', '\t'),
    fc.integer({ min: 1, max: 17 }), fc.boolean(), (rows, separator, size, finalNewline) => {
      const records = rows.map(fields => delimitedRecord(fields.map(text => delimitedCell(text, separator)), separator)).join('');
      const text = '\uFEFF' + (finalNewline ? records : records.slice(0, -2));
      const actual = [];
      const reader = delimitedReader(separator, fields => actual.push(fields));
      for (let i = 0; i < text.length; i += size) reader.write(text.slice(i, i + size));
      reader.close();
      assert.deepEqual(actual, rows);
    }));
});

test('CSV dates display the same day in Excel and impossible dates stay unconverted', () => {
  const year = fc.oneof(fc.constantFrom(1900, 2000, 2100), fc.integer({ min: 1900, max: 9999 }));
  // Excel reserves a serial number for 1900-02-29, which is not a calendar date.
  const month = fc.oneof(fc.constantFrom(2, 3), fc.integer({ min: 1, max: 12 }));
  const day = fc.oneof(fc.constantFrom(1, 28, 29, 30, 31), fc.integer({ min: 1, max: 31 }));
  fc.assert(fc.property(year, month, day, fc.constantFrom('dmy', 'mdy'), (y, m, d, order) => {
    const raw = order === 'dmy' ? `${d}/${m}/${y}` : `${m}/${d}/${y}`;
    const cell = csvExcelCell({ type: 's', raw }, '.', order);
    if (d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return assert.equal(cell, null);
    const iso = new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
    assert.equal(cell?.type, 'd');
    assert.equal(cell.raw, iso);
    assert.equal(SSF.format('yyyy-mm-dd', Number(cell.dateSerial)), iso);
  }));
});

test('pasted PDF ranges preserve first appearance and count overlapping pages only once', () => {
  const page = fc.integer({ min: 1, max: 120 });
  const range = fc.tuple(page, page, fc.constantFrom('-', '–', '−', '－'), fc.constantFrom('', '\r\n', '\t'));
  fc.assert(fc.property(fc.array(range, { minLength: 1, maxLength: 9 }),
    fc.constantFrom('0', '０', '٠', '۰', '०', '০', '௦', '๐'), (ranges, zero) => {
      const expected = [];
      const cells = ranges.map(([a, b, dash, wrap]) => {
        const first = Math.min(a, b), last = Math.max(a, b);
        for (let i = first; i <= last; i++) if (!expected.includes(i)) expected.push(i);
        return first === last ? String(first) : first + dash + wrap + last;
      });
      const text = cells.join('\t').replace(/\d/gu, digit => String.fromCharCode(zero.charCodeAt(0) + Number(digit)));
      const input = pageRangeFromCells(text);
      assert.deepEqual(pageSelection(input, 120, expected.length), expected);
      assert.equal(pageSelection(input, 120, expected.length - 1), null);
    }));
});
