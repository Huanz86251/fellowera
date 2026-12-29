import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoBatchMapping, batchFillIndex, batchFormFields, planBatchFill, reviewedTemplateDefaults, worksheetColumns } from '../src/pdf/batch-fill.js';
import { Workbook } from '../src/spreadsheet/book.js';
import { columnName } from '../src/spreadsheet/cells.js';
import { batchFillWorkbook, numericBatchWorkbook } from './pdf-batch-fill-fixture.mjs';

const field = (objectNumber, name, props = {}) => ({ name, kind: 'text', value: '', ref: { kind: 'objectNumber', objectNumber }, widgets: [], ...props });
const cell = (text, type = 's', issue = false) => ({ text, type, issue });

test('uses exact table ranges, native displayed identifiers and uncropped cells', async () => {
  const data = new File([await batchFillWorkbook()], 'Dispatch.xlsx');
  const { book } = await Workbook.open(data);
  await book.select({ index: 1 });
  const table = book.readTable({ range: 'B3:J7' });
  assert.equal(table.left, 1);
  assert.equal(table.rows.length, 5);
  assert.equal(table.rows[1].cells[1].text, '000081');
  assert.equal(table.rows[2].cells[1].text, '000082');
  assert.equal(worksheetColumns(table, columnName)[7].address, 'I');
  const { book: long } = await Workbook.open(new File(['Notes\r\n' + 'x'.repeat(1800)], 'Long.csv'));
  assert.equal(long.readTable({ range: 'A1:A2' }).rows[1].cells[0].text.length, 1800);
  assert.throws(() => long.readTable({ range: 'A1:A1' }), /header/);
  assert.throws(() => long.readTable({ range: 'A1:A3' }), /within/);
});

test('reads both the workbook display and the exact number behind a formatted cell', async () => {
  const { book } = await Workbook.open(new File([await numericBatchWorkbook()], 'Supply orders.xlsx'));
  const { rows } = book.readTable({ range: 'A1:C4' });
  assert.deepEqual(rows[1].cells.map(({ text, raw }) => [text, raw]),
    [['-$1,234.56', '-1234.555'], ['7.5%', '0.07495'], ['000089', '89']]);
  assert.deepEqual(rows[2].cells[0], { text: '$5,000.00', type: 'n', issue: false, raw: '5000.001' });
});

test('reviews typed values, safe names and blank policy over pending form defaults', async () => {
  const fields = [field(1, 'Applicant', { value: 'Original' }), field(2, 'Ref'), field(3, 'Checkbox', { kind: 'checkbox', checked: true }),
    field(4, 'Protected', { readOnly: true, value: 'keep' }), field(5, 'Choices', { kind: 'listbox', multiSelect: true,
      options: [{ value: 'S', label: 'South' }, { value: 'W', label: 'West' }] })];
  const template = { file: { name: 'source.pdf' }, fields, defaults: reviewedTemplateDefaults(fields, [['Applicant', 'Pending']]) };
  const table = { left: 0, rows: [
    { row: 6, cells: ['Applicant', 'Ref', 'Checkbox', 'Protected', 'Choices', 'File'].map((text) => cell(text)) },
    { row: 7, cells: [null, cell('000078'), null, cell('change'), cell('["West","South"]'), cell('CON')] },
    { row: 8, cells: [cell('次のコピー'), cell('000079'), cell('FALSE', 'b'), null, cell('unknown choice'), cell('con')] },
    { row: 9, cells: [null, cell('#REF!', 'e', true), null, null, null, cell('=input')] },
  ] };
  const mapping = autoBatchMapping(batchFormFields(fields), worksheetColumns(table, columnName));
  assert(!mapping.has('Protected'));
  assert(!autoBatchMapping(batchFormFields(fields), [{ index: 0, label: 'Ref' }, { index: 1, label: 'Ref' }]).has('Ref'));
  const rows = planBatchFill({ template, table, mapping, filenameColumn: 5, clearEmpty: false });
  assert.deepEqual(rows.map(({ row, name, issues }) => [row, name, issues]), [[8, '_CON.pdf', 0], [9, '_con (2).pdf', 1], [10, '=input.pdf', 1]]);
  assert.equal(rows[0].entries.find(({ ref }) => ref.objectNumber === 1).display, 'Pending');
  assert.deepEqual(rows[0].entries.find(({ ref }) => ref.objectNumber === 5).display, ['S', 'W']);
  assert(!rows[0].entries.some(({ ref }) => [3, 4].includes(ref.objectNumber)));
  const cleared = planBatchFill({ template, table, mapping, filenameColumn: 5, clearEmpty: true });
  assert.equal(cleared[0].entries.find(({ ref }) => ref.objectNumber === 3).value.checked, false);
  assert.match(await batchFillIndex([{ row: 10, name: '=input.pdf', status: 'Ready' }]).text(), /10,'=input\.pdf,Ready/u);
});

test('matches list rows by worksheet label even when two rows share an export code', async () => {
  const options = [{ value: 'A', label: 'North', selected: true }, { value: 'A', label: 'South' }, { value: 'B', label: 'East' }];
  const fields = [field(6, 'Region', { kind: 'listbox', multiSelect: true, selectedValues: ['A'], options })];
  const csv = ['ID,Region', '1,South', '2,North', '3,"[""East"",""South""]"', '4,"[""South"",""North""]"',
    '5,A', '6,', '7,"[""South"",""Missing""]"'].join('\r\n');
  const { book } = await Workbook.open(new File([csv], 'Regions.csv'));
  const table = book.readTable({ range: 'A1:B8' });
  const mapping = autoBatchMapping(batchFormFields(fields), worksheetColumns(table, columnName));
  function fill(pending = []) {
    const template = { file: { name: 'Regions.pdf' }, fields, defaults: reviewedTemplateDefaults(fields, pending) };
    return planBatchFill({ template, table, mapping, clearEmpty: false });
  }
  const rows = fill();
  assert.equal(rows[0].review[0].status, 'change');
  assert.deepEqual(rows[0].entries[0].value, { selectedIndices: [1] });
  assert.equal(rows[0].entries[0].appearance, 'South');
  assert.equal(rows[1].review[0].status, 'same');
  assert.deepEqual(rows[2].entries[0].value, { selectedIndices: [1, 2] });
  assert.deepEqual(rows[2].entries[0].display, ['A', 'B']);
  assert.deepEqual(rows[3].entries[0].value, { selectedIndices: [0, 1] });
  assert.equal(rows[6].issues, 1);
  const drafts = fill([['Region', ['A'], [1]]]);
  assert.equal(drafts[0].review[0].status, 'same');
  assert.deepEqual(drafts[1].entries[0].value, { selectedIndices: [0] });
  // A raw export code does not identify a different row. Blanks retain the draft too.
  for (const row of [drafts[4], drafts[5]]) assert.deepEqual(row.entries[0].value, { selectedIndices: [1] });
});

test('keeps named list rows when a worksheet cell also contains shared export codes', () => {
  const options = ['North', 'South', 'East', 'West'].map((label, i) => ({ value: i < 2 ? 'A' : 'B', label }));
  const fields = [field(6, 'Region', { kind: 'listbox', multiSelect: true, selectedValues: [], options })];
  const mapping = new Map([['Region', 0]]);
  const table = { rows: ['Region', '["South","B","B"]', '["A","West"]', '["A","North"]', '["South","B"]',
    '["South","B","B","B"]', '["South","Missing"]'].map((text, row) => ({ row, cells: [cell(text)] })) };
  const template = { file: { name: 'Regions.pdf' }, fields, defaults: new Map() };
  const rows = planBatchFill({ template, table, mapping });
  assert.deepEqual(rows.slice(0, 4).map(({ entries }) => entries[0].value.selectedIndices),
    [[1, 2, 3], [0, 3], [0, 1], [1, 2]]);
  assert.equal(rows[0].entries[0].appearance, 'SouthEastWest');
  for (const invalid of rows.slice(4)) assert.equal(invalid.review[0].status, 'choice');
  template.defaults = reviewedTemplateDefaults(fields, [['Region', ['A', 'B'], [0, 3]]]);
  const mixed = planBatchFill({ template, table, mapping })[3];
  assert.deepEqual(mixed.entries[0].value.selectedIndices, [1, 3]);
});
