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
