import assert from 'node:assert/strict';
import { pageRangeFromCells, pageSelection, pastePageRange } from '../../src/pdf/delivery.js';
import { normalizeDecimal, normalizeDecimalText, normalizeDigits } from '../../src/shared/locale-number.js';

// Include every supported decimal digit, not just the first character of a field.
for (const zero of ['0', '０', '٠', '۰', '०', '০', '௦', '๐']) {
  const digits = Array.from({ length: 10 }, (_, i) => String.fromCodePoint(zero.codePointAt(0) + i)).join('');
  assert.equal(normalizeDigits('A' + digits + 'B'), 'A0123456789B');
}
assert.equal(normalizeDecimal(' −１２,３ ', 'fr'), '-12.3');
assert.equal(normalizeDecimal('−٢٫٣', 'en'), '-2.3');
assert.equal(normalizeDecimal('4.50', 'en'), '4.50');
assert.equal(normalizeDecimalText(' 4,50 ', ','), '4.50');
assert.equal(normalizeDecimalText('\u200e-2', '.'), '\u200e-2');
assert.equal(normalizeDecimal('\u200e-\u200e-1', 'he'), '\u200e-\u200e-1');
assert.equal(normalizeDecimal('٠٫٧', 'ar'), '0.7');
assert.equal(normalizeDecimal('  \u200e−۱۲٫۵ ', 'fa'), '-12.5');
assert.equal(normalizeDecimal('\u061c-٩٫٥', 'ar-EG'), '-9.5');
assert.equal(normalizeDecimal('\u200e-1', 'he'), '-1');
assert.equal(normalizeDecimal('\u200e-1', 'en'), '\u200e-1');
assert.equal(normalizeDecimal('\u200e-1', 'fa'), '\u200e-1');
assert.equal(normalizeDecimal('\u200e-.5', 'he'), '\u200e-.5');
assert.equal(normalizeDecimal('\u200e-\u200e1', 'he'), '\u200e-\u200e1');
assert.equal(normalizeDecimal('\u200e\u200e-1', 'he'), '\u200e\u200e-1');
assert.equal(normalizeDecimal('1\u200e2', 'he'), '1\u200e2');
assert.equal(normalizeDecimal('\u202e-1', 'he'), '\u202e-1');

assert.deepEqual(pageSelection(' ۴ ، １– ３、2, 6- ', 7), [4, 1, 2, 3, 6, 7]);
assert.deepEqual(pageSelection('3, 2—4,2− 4', 4, 3), [3, 2, 4]);
assert.deepEqual(pageSelection('12−14, 20—21', 21), [12, 13, 14, 20, 21]);
assert.equal(pageSelection('3, 4-2', 5), null);
assert.deepEqual(pageSelection('1-1', 1, 1), [1]);
for (const input of ['', ',2', '0', '0-3', '1-', '4,5,6', '2-4', '2,4,5', '4-2', '1,,2', '2.5', '−1', '1−', 'A1', '2x']) {
  assert.equal(pageSelection(input, 5, 2), null, input);
}
assert.equal(pageSelection('6', 5), null);
assert.equal(pageSelection('1,2,1', 5, 1), null);
assert.equal(pageRangeFromCells(' １－\r\n \t 2\n3，\t4\r、５ '), '１－ 2,3，4、５');
assert.equal(pageRangeFromCells('5\n  \n6'), '5,6');
assert.equal(pageRangeFromCells('3,4\t7\n8-9\r11'), '3,4,7,8-9,11');
assert.equal(pageRangeFromCells('3\n\t4,5'), '3,4,5');
assert.equal(pageRangeFromCells('1،\n2\n،3\n4'), '1،2،3,4');

function paste(text, native) {
  const calls = [];
  const execCommand = native === undefined ? undefined : (...args) => { calls.push(args); return native; };
  const input = {
    ownerDocument: { execCommand }, selectionStart: 2, selectionEnd: 5,
    setRangeText: (...args) => calls.push(args),
    dispatchEvent: event => calls.push([event.type, event.bubbles]),
  };
  const clipboardData = text === undefined ? undefined : { getData: type => type === 'text/plain' ? text : '' };
  pastePageRange({ currentTarget: input, clipboardData, preventDefault: () => calls.push('prevent') });
  return calls;
}
for (const input of [undefined, '', '4,5', ' \t ']) assert.deepEqual(paste(input, true), []);
const fallback = [['4,5', 2, 5, 'end'], ['input', true]];
const native = ['insertText', false, '4,5'];
assert.deepEqual(paste('4\n5', true), ['prevent', native]);
assert.deepEqual(paste('4\t5', false), ['prevent', native, ...fallback]);
assert.deepEqual(paste('4\r5'), ['prevent', ...fallback]);
assert.equal(pageRangeFromCells('4\t5\n  '), '4,5');
