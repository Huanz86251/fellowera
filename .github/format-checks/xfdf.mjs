import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFormDataCopy, parseFormData } from '../../src/pdf/form-data-io.js';
import { exportableFormData, makeFormDataPlan } from '../../src/pdf/form-data-plan.js';
import { createReviewXfdf } from '../../src/pdf/review-xfdf.js';

const path = (file) => join(process.argv[2], file);
const field = (objectNumber, name, properties) => ({
  ref: { kind: 'objectNumber', objectNumber }, name, kind: 'text', widgets: [], ...properties,
});

if (process.argv[3] === 'reopen') {
  const { entries } = parseFormData(await readFile(path('edited.xfdf'), 'utf8'));
  assert.deepEqual(entries, [['Account.reference', '000072'], ['Demonstration', 'Line 1\n東京 & café'],
    ['Terms', 'Approved'], ['Blank', '']]);
  console.log('FellowEra read the edited PDFBox XFDF with all four fields intact.');
} else {
  const fields = [
    field(1, 'Account.reference', { value: '000071' }),
    field(2, 'Demonstration', { value: 'Line 1\n東京 & café', multiline: true }),
    field(3, 'Terms', { kind: 'checkbox', checked: true, exportValue: 'Approved', widgets: [{ exportValue: 'Approved' }] }),
    field(4, 'Blank', { value: '' }),
    field(5, 'Secret', { password: true, value: 'excluded' }),
    field(6, 'Local', { noExport: true, value: 'excluded' }),
  ];
  const exportFields = (items) => createFormDataCopy(exportableFormData(items, new Map()).offered, 'xfdf').text();
  await writeFile(path('fields.xfdf'), await exportFields(fields));
  const list = field(7, 'Berths', { kind: 'listbox', multiSelect: true, selectedValues: ['B', 'B', 'N'],
    options: ['B', 'S', 'B', 'N'].map((value, index) => ({ value, label: 'Row ' + index })) });
  const choices = await exportFields([list]);
  await writeFile(path('choices.xfdf'), choices);
  const [change] = makeFormDataPlan([{ ...list, selectedValues: [] }], parseFormData(choices).entries, new Map());
  assert.deepEqual(change.entry.value, { selectedIndices: [0, 2, 3] });

  const annotations = [
    ['text', {}],
    ['highlight', { coords: '10,40,30,40,10,20,30,20' }],
    ['ink', { strokes: ['10,21;12,22;13,24', '21,33;28,24'] }],
    ['line', { start: '10,20', end: '30,40', head: 'None', tail: 'OpenArrow' }],
    ['square', { interiorcolor: '#ffffff' }],
  ];
  const rows = annotations.map(([kind, properties], page) => ({
    kind, page, name: 'C' + page, rect: '10,20,30,40', title: 'Müller & Co', contents: 'Bölüm 東京 & Αθήνα', ...properties,
  }));
  await writeFile(path('notes.xfdf'), await createReviewXfdf({ filename: 'Notes.pdf', rows }).text());
}
