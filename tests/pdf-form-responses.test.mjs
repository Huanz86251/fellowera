import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseFormData } from '../src/pdf/form-data-io.js';
import { maxText, stringCell } from '../src/spreadsheet/cells.js';
import { responseCell, responseColumns, responseData, responseLimits, responseWorkbookSheets } from '../src/pdf/form-responses.js';

const copyNames = { source: 'Source file', responses: 'Responses', status: 'Field status',
  states: { filled: 'Filled', blank: 'Blank', unavailable: 'Unavailable', missing: 'Missing', oversized: 'Too long' } };

test('collects exact response names and distinguishes blank, missing, withheld and oversized values', () => {
  const result = responseData([['Account.reference', '000081', 'Case reference'], ['Notes', null], ['Choices', ['South', 'West']],
    ['Follow-up', false], ['Long note', 'x'.repeat(32_768)], ['Unsupported', undefined]], maxText, new Set(['Secret', 'Signed']));
  const other = responseData([['Account.reference', '000082'], ['Secret', 'Shared only here']], maxText);
  const columns = responseColumns([{ result }, { result: other }]);
  assert.deepEqual(columns[0], { name: 'Account.reference', label: 'Case reference' });
  assert(!columns.some(({ name }) => name === 'Signed'));
  assert.equal(responseCell(result, 'Follow-up').content, false);
  assert.deepEqual(responseCell(result, 'Choices').content, ['South','West']);
  assert.equal(result.answered, 3);
  assert.equal(result.unavailable, 2);
  assert.equal(responseCell(result, 'Secret').state, 'unavailable');
  assert.equal(responseCell(result, 'Long note').state, 'oversized');
  assert.equal(responseCell(result, 'Notes').state, 'blank');
  assert.equal(responseCell(other, 'Notes').state, 'missing');
  assert.equal(responseData(Array.from({ length: responseLimits.fields + 1 }, (_, index) => [String(index), '']), maxText).issue, 'file-limit');
});

test('writes exact string and Boolean cells in order with a distinct source header', () => {
  const result = responseData(parseFormData('{"Reference":90071992547409931,"Source file":"=1+1","Control":false,"Notes":""}').entries, maxText);
  const rows = [{ name: '=report.pdf', result }];
  const cols = responseColumns(rows);
  const sheets = responseWorkbookSheets(rows, cols, { names: copyNames, stringCell, includeStatus: true });
  assert.deepEqual([...sheets[0].rows], [
    ['Source file (2)', 'Reference', 'Source file', 'Control', 'Notes'].map((raw) => ({ type: 's', raw })),
    [{ type: 's', raw: '=report.pdf' }, { type: 's', raw: '90071992547409931' }, { type: 's', raw: '=1+1' }, { type: 'b', raw: '0' }, null],
  ]);
  assert.deepEqual([...sheets[1].rows][1].map(({ raw }) => raw), ['=report.pdf', 'Filled', 'Filled', 'Filled', 'Blank']);
  assert.equal(responseWorkbookSheets(rows, cols, { names: copyNames, stringCell, includeStatus: false }).length, 1);
});
