import assert from 'node:assert/strict';
import { HyperFormula } from 'hyperformula';
import { evaluateWorksheetCondition, parseWorksheetCondition, worksheetError }
  from '../../src/spreadsheet/worksheet-condition-formula.js';

const data = [[null, 'text', true, false, 0, 2, '=1/0', '="TRUE"', '="FALSE"', '=""'], [2, 3], [11, 13]];
const typed = [[null, 'text', true, false, 0, 2, worksheetError, 'TRUE', 'FALSE', ''], ...data.slice(1)];
const engine = HyperFormula.buildFromArray(data, { licenseKey: 'gpl-v3' });
const start = { sheet: 0, row: 5, col: 4 };
const moved = { sheet: 0, row: 6, col: 5 };
const failures = [];
let checked = 0;

function check(expr, expected, target = start) {
  const parsed = parseWorksheetCondition(expr);
  assert.ok(parsed, expr);
  const result = evaluateWorksheetCondition(parsed, { top: start.row, left: start.col }, target.row, target.col,
    (r, c) => typed[r]?.[c] ?? null);
  const actual = result === worksheetError ? '#ERROR' : result;
  checked++;
  if (actual !== expected) failures.push({ expr, actual, expected });
}

function compare(expr, target = start) {
  engine.setCellContents(start, '=' + expr);
  if (target !== start) {
    engine.copy({ start, end: start });
    engine.paste(target);
  }
  const expected = engine.getCellValue(target);
  assert.ok(expected !== null && typeof expected !== 'object', expr + ' needs a scalar reference result');
  check(expr, expected, target);
}

try {
  for (const expr of [
    'ISBLANK(A1)', 'ISBLANK(J1)', 'ISTEXT(J1)', 'ISERROR(G1)', 'ISLOGICAL(C1)', 'MOD(-5,3)',
    'AND(C1,F1)', 'OR(E1,F1)', 'IF(C1,20,G1)', 'IF(D1,G1,20)', 'IFERROR(G1,17)',
    'IFERROR(AND(G1,FALSE()),33)', 'IFERROR(OR(TRUE(),G1),34)', 'IFERROR(MOD(2,0),23)',
    'NOT(A1)', 'IF(A1,1,2)', 'NOT(H1)', 'IF(H1,1,2)', 'NOT(I1)', 'IF(I1,1,2)',
    'IFERROR(NOT(B1),31)', 'IFERROR(IF(B1,1,2),32)', 'IFERROR(NOT("text"),97)',
    'IFERROR(IF("text",1,2),98)', 'IFERROR(AND("text",TRUE()),99)', 'IFERROR(OR("text",TRUE()),100)',
  ]) compare(expr);
  for (const expr of ['A2', '$A2', 'A$2', '$A$2', 'A2+$A2+A$2+$A$2', 'AND(A2>$A2,A$2>$A$2)',
    'ROW(A2)', 'COLUMN(A2)', 'ROW($A$2)', 'COLUMN($A$2)', 'ROW()', 'COLUMN()']) compare(expr, moved);
  const comparisons = checked;
  // Excel and Calc ignore text and blanks in cell references. HyperFormula differs here.
  for (const ref of ['A1', 'B1', 'H1', 'I1', 'J1']) {
    check('AND(' + ref + ')', '#ERROR');
    check('OR(' + ref + ')', '#ERROR');
    check('AND(' + ref + ',TRUE())', true);
    check('OR(' + ref + ',FALSE())', false);
  }
  assert.deepEqual(failures, []);
  console.log(`HyperFormula matched ${comparisons} expressions and copies. Checked ${checked - comparisons} Excel reference cases.`);
} finally {
  engine.destroy();
}
