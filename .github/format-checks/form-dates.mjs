// Python supplies each Gregorian month end and the following invalid day.
// ICU supplies the keyboard digits independently of the app's conversion table.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { planBatchFill } from '../../src/pdf/batch-fill.js';
import { reviewFormText } from '../../src/pdf/edit/form-text.js';
import { formDatePattern, formDatePicker, formDatePickerDraft } from '../../src/pdf/form-date.js';

const [months, clocks] = JSON.parse(execFileSync('python3', ['-I', '-c', `
from calendar import monthrange
from datetime import date, time
import json

months = []
for year in range(1800, 2200):
    for month in range(1, 13):
        day = monthrange(year, month)[1]
        last = date(year, month, day)
        months.append([last.isoformat(), last.strftime("%d/%m/%Y"), f"{day + 1:02d}/{month:02d}/{year}"])
clocks = [time(hour, minute, second) for hour in range(24) for minute, second in [(0, 0), (59, 59)]]
print(json.dumps([months, [[t.isoformat(), t.strftime("%I:%M:%S %p")] for t in clocks]]))
`], { encoding: 'utf8', timeout: 10000, env: { ...process.env, LC_ALL: 'C' } }));
assert.equal(months.length, 4800);
assert.equal(clocks.length, 48);
const field = { name: 'Due', kind: 'text', ref: { kind: 'objectNumber', objectNumber: 1 },
  actions: { format: { root: { type: 'javascript', script: 'AFDate_FormatEx("dd/mm/yyyy");' } } } };
const clock = { kind: 'text', dateRule: formDatePattern('hh:MM:ss tt') };
const dayPicker = formDatePicker(field);
const clockPicker = formDatePicker(clock);
const systems = ['latn', 'arab', 'arabext', 'beng', 'deva', 'tamldec', 'thai', 'fullwide'];
for (const numberingSystem of systems) {
  const formatter = new Intl.NumberFormat('en', { numberingSystem });
  assert.equal(formatter.resolvedOptions().numberingSystem, numberingSystem);
  const digits = Array.from({ length: 10 }, (_, n) => formatter.format(n));
  const local = text => text.replace(/\d/gu, n => digits[n]);
  for (const [iso, valid, invalid] of months) {
    const input = local(valid);
    assert.deepEqual(reviewFormText(input, field), { value: valid, issue: null }, input);
    assert.deepEqual(formDatePickerDraft(dayPicker, input), { date: iso, time: '' }, input);
    assert.equal(reviewFormText(local(invalid), field).issue, 'date', local(invalid));
  }
  for (const [time, value] of clocks) {
    const input = local(value);
    assert.deepEqual(reviewFormText(input, clock), { value, issue: null }, input);
    assert.deepEqual(formDatePickerDraft(clockPicker, input), { date: '', time }, input);
  }
  // Batch filling also accepts ISO worksheet text and preserves the original for review.
  const source = local('2000-02-29');
  const table = { rows: ['Due', source, local('1900-02-29')].map((text, row) => ({ row, cells: [{ text, type: 's' }] })) };
  const template = { file: { name: 'Dates.pdf' }, fields: [field], defaults: new Map() };
  const [valid, invalid] = planBatchFill({ template, table, mapping: new Map([['Due', 0]]) });
  assert.equal(valid.issues, 0, source);
  assert.equal(valid.review[0].worksheet, source);
  assert.equal(valid.entries[0].value.value, '29/02/2000');
  assert.equal(invalid.review[0].status, 'date');
  assert.deepEqual(invalid.entries, []);
}
// ICU can add a right-to-left mark to each slash in a copied Arabic date.
const clipboard = new Intl.DateTimeFormat('ar-EG', {
  calendar: 'gregory', numberingSystem: 'arab', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC',
});
for (const [iso, valid] of months.filter(([day]) => day.endsWith('-02-29'))) {
  const input = clipboard.format(new Date(iso));
  assert.deepEqual(reviewFormText(input, field), { value: valid, issue: null }, input);
  assert.deepEqual(formDatePickerDraft(dayPicker, input), { date: iso, time: '' }, input);
}
console.log('Python and ICU checked', months.length * systems.length, 'PDF month ends, their invalid successors,',
  clocks.length * systems.length, 'times and', 2 * systems.length, 'batch-fill rows.');
