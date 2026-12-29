import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fieldKey, formValueDraft } from '../src/pdf/edit/form-values.js';
import { createFormDataCopy, parseFormData, readFormData } from '../src/pdf/form-data-io.js';
import { exportableFormData, makeFormDataPlan } from '../src/pdf/form-data-plan.js';

const field = (object, name, type = {}) => ({
  name, ref: { kind: 'objectNumber', objectNumber: object }, kind: 'text', widgets: [], value: '', ...type,
});
const options = (...names) => names.map((value) => ({ value, label: value }));

test('keeps qualified field names, numeric lexemes and nested groups in JSON intake', () => {
  const result = parseFormData('{"billing":{"ref":"000043","balance":90071992547409931},"enabled":true,"zones":["N","W"],"empty":null,"__proto__":"literal"}');
  assert.deepEqual(result, { format: 'json', entries: [
    ['billing.ref', '000043'], ['billing.balance', '90071992547409931'], ['enabled', true],
    ['zones', ['N', 'W']], ['empty', null], ['__proto__', 'literal'],
  ] });
  assert.throws(() => parseFormData('{"bill.ref":"a","bill":{"ref":"b"}}'), /More than one entry/u);
  assert.throws(() => parseFormData('[{"name":"Alice"}]'), /JSON object/u);
});

test('reads XFDF namespaces, literal whitespace, field hierarchies, arrays and blank entries', async () => {
  const value = '<?xml version="1.0" encoding="UTF-16"?><p:xfdf xmlns:p="http://ns.adobe.com/xfdf/">' +
    '<p:f href="https://example.org/template.pdf"/><p:annots><p:field name="fake"><p:value>annotation</p:value></p:field></p:annots>' +
    '<p:fields><p:field name="project"><p:field name="code"><p:value>0017&amp;附</p:value></p:field>' +
    '<p:field name="areas"><p:value>East</p:value><p:value>North</p:value></p:field></p:field>' +
    '<p:field name="note"><p:value>  First&#13;&#10;Last </p:value></p:field><p:field name="blank"><p:value/></p:field></p:fields></p:xfdf>';
  const bytes = new Uint8Array(value.length * 2 + 2);
  bytes.set([0xff, 0xfe]);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < value.length; index++) view.setUint16(2 + index * 2, value.charCodeAt(index), true);
  const parsed = await readFormData(new Blob([bytes]));
  assert.deepEqual(parsed, { format: 'xfdf', entries: [
    ['project.code', '0017&附'], ['project.areas', ['East', 'North']], ['note', '  First\r\nLast '], ['blank', ''],
  ] });
  assert.throws(() => parseFormData('<!DOCTYPE xfdf SYSTEM "external.dtd"><xfdf xmlns="http://ns.adobe.com/xfdf/"><fields/></xfdf>'), /document type/u);
  assert.throws(() => parseFormData('<invoice><fields><field name="x"/></fields></invoice>'), /XFDF root/u);
  const rich = parseFormData('<xfdf xmlns="http://ns.adobe.com/xfdf/"><fields><field name="v"><value-richtext/></field></fields></xfdf>');
  assert.deepEqual(rich.entries, [['v', undefined]]);
});

test('reads an explicit UTF-16 XFDF declaration without a byte-order mark', async (t) => {
  const body = '<xfdf xmlns="http://ns.adobe.com/xfdf/"><fields><field name="dispatch">' +
    '<field name="code"><value>00017</value></field>' +
    '<field name="remarks"><value>  港口&#13;&#10;Nord  </value></field></field></fields></xfdf>';
  const entries = [['dispatch.code', '00017'], ['dispatch.remarks', '  港口\r\nNord  ']];
  for (const encoding of ['UTF-16LE', 'UTF-16BE']) await t.test(encoding, async () => {
    const text = '<?xml\tversion="1.0" encoding="' + encoding + '"?>' + body;
    const bytes = Buffer.from(text, 'utf16le');
    if (encoding === 'UTF-16BE') bytes.swap16();
    const parsed = await readFormData(new Blob([bytes]));
    assert.deepEqual(parsed, { format: 'xfdf', entries });
    const rows = parsed.entries.map(([name, value]) => ({ name, json: value, xfdf: value }));
    assert.deepEqual(await readFormData(createFormDataCopy(rows, 'xfdf')), parsed);
  });
  const json = '{"dispatch":{"code":"00017","remarks":"港口"}}';
  await assert.rejects(readFormData(new Blob([Buffer.from(json, 'utf16le')])), /UTF-8/iu);
});

test('reviews actual field choices and keeps duplicate, invalid, or locked values out of the plan', () => {
  const fields = [
    field(1, 'ref', { value: '00001', maxLength: 5 }),
    field(2, 'terms', { kind: 'checkbox', checked: true, exportValue: 'Confirmed', widgets: [{ exportValue: 'Confirmed' }, { exportValue: 'Accepted' }] }),
    field(3, 'zone', { kind: 'listbox', selectedValues: ['N'], options: options('N', 'S', 'W'), multiSelect: true }),
    field(4, 'direction', { kind: 'radio', value: 'North', noToggleToOff: true, widgets: [{ exportValue: 'North' }, { exportValue: 'South' }] }),
    field(5, 'special', { kind: 'combobox', value: 'X2', edit: true, options: options('X2') }),
    field(6, 'locked', { signatureLocked: true, readOnly: true }),
    field(7, 'protected', { readOnly: true }),
    field(8, 'twice'),
    field(9, 'twice'),
    field(10, 'password', { password: true, value: 'hidden' }),
  ];
  const entries = [
    ['ref', '123456'], ['terms', 'Accepted'], ['zone', ['W', 'N', 'W']], ['direction', 'Off'],
    ['special', null], ['locked', 'denied'], ['protected', 'denied'], ['twice', 'denied'],
    ['password', 'hidden2'], ['missing', 'declined'],
  ];
  const plan = makeFormDataPlan(fields, entries, new Map());
  assert.deepEqual(plan.map(({ status }) => status), ['length', 'change', 'change', 'choice', 'blank', 'locked', 'readonly', 'ambiguous', 'password', 'missing']);
  assert.deepEqual(plan[1].entry.value, { value: 'Accepted' });
  assert.deepEqual(plan[2].entry.value, { selectedValues: ['N', 'W'] });
  assert.deepEqual(plan[4].entry.value, { value: null });
  assert.equal(plan[8].before, undefined);
  assert.equal(plan[8].incoming, undefined);
});

test('exports current drafts, field flag exclusions, exact checkbox tokens and reversible empty values', async () => {
  const billing = field(11, 'Company and billing.reference', { value: '001800', multiline: true });
  const fields = [
    billing, field(12, 'Company and billing.notes', { value: '  A&B <北>\nC\r\nLast ' }),
    field(13, 'Checklist', { kind: 'checkbox', exportValue: 'Approved', checked: true, widgets: [{ exportValue: 'Approved' }] }),
    field(14, 'Regions', { kind: 'listbox', selectedValues: [], options: options('N', 'W'), multiSelect: true }),
    field(15, 'Hidden export', { noExport: true, value: 'private' }),
    field(16, 'Password', { password: true, value: 'private' }),
    field(17, 'Certificate', { kind: 'signature' }),
  ];
  const draft = new Map([[fieldKey(billing), formValueDraft(billing, '000045')]]);
  const { offered, excluded } = exportableFormData(fields, draft);
  assert.equal(excluded, 2);
  assert.deepEqual(parseFormData(await createFormDataCopy(offered, 'json').text()).entries, [
    ['Company and billing.reference', '000045'], ['Company and billing.notes', '  A&B <北>\nC\r\nLast '], ['Checklist', true], ['Regions', []],
  ]);
  assert.deepEqual(parseFormData(await createFormDataCopy(offered, 'xfdf').text()).entries, [
    ['Company and billing.reference', '000045'], ['Company and billing.notes', '  A&B <北>\nC\r\nLast '], ['Checklist', 'Approved'], ['Regions', ''],
  ]);
  assert.throws(() => createFormDataCopy([{ name: 'invalid', xfdf: '\u0001' }], 'xfdf'), /cannot represent/u);
  await assert.rejects(readFormData({ size: 10_000_000 }), /8 MiB/u);
});

test('keeps the same repeated list values on JSON and XFDF import', async () => {
  const name = 'survey.brackets';
  const list = field(18, name, { kind: 'listbox', multiSelect: true, selectedValues: ['A-02', 'A-02'], options: options('A-02', 'A-02', 'B-03') });
  const drafts = new Map();
  const { offered } = exportableFormData([list], drafts);
  for (const format of ['json', 'xfdf']) {
    const { entries } = parseFormData(await createFormDataCopy(offered, format).text());
    assert.deepEqual(entries, [[name, ['A-02', 'A-02']]]);
    const [same] = makeFormDataPlan([list], entries, drafts);
    assert.equal(same.status, 'same');
    assert.equal(same.entry, undefined);
    assert.equal(makeFormDataPlan([{ ...list, readOnly: true }], entries, drafts)[0].status, 'readonly');
    assert.equal(makeFormDataPlan([{ ...list, signatureLocked: true }], entries, drafts)[0].status, 'locked');
  }
  const [changed] = makeFormDataPlan([list], [[name, ['A-02']]], drafts);
  assert.equal(changed.status, 'change');
  assert.deepEqual(changed.entry.value, { selectedValues: ['A-02'] });
  const [invalid] = makeFormDataPlan([{ ...list, selectedValues: ['missing', 'missing'] }], [[name, ['missing', 'missing']]], drafts);
  assert.equal(invalid.status, 'choice');
});

test('restores distinct list rows sharing an export code into a blank form or a cleared draft', async () => {
  const name = 'survey.berths';
  const list = field(19, name, { kind: 'listbox', multiSelect: true, selectedValues: ['B', 'B'],
    options: [{ value: 'B', label: 'Morning' }, { value: 'A', label: 'Other' }, { value: 'B', label: 'Evening' }] });
  const blank = { ...list, selectedValues: [] };
  const cleared = new Map([[fieldKey(list), formValueDraft(list, [], { selectedIndices: [] })]]);
  const { offered } = exportableFormData([list], new Map());
  for (const format of ['json', 'xfdf']) {
    const { entries } = await readFormData(createFormDataCopy(offered, format));
    for (const [target, drafts] of [[blank, new Map()], [list, cleared]]) {
      const [row] = makeFormDataPlan([target], entries, drafts);
      assert.equal(row.status, 'change');
      assert.deepEqual(row.entry.display, ['B', 'B']);
      assert.deepEqual(row.entry.value, { selectedIndices: [0, 2] });
      assert.equal(row.entry.appearance, 'MorningEvening');
      const restored = new Map([[row.key, row.entry]]);
      assert.equal(makeFormDataPlan([target], entries, restored)[0].status, 'same');
      assert.deepEqual(exportableFormData([target], restored).offered[0][format], ['B', 'B']);
    }
  }
  const plan = (target, values) => makeFormDataPlan([target], [[name, values]], new Map())[0];
  assert.deepEqual(plan(blank, ['A', 'B', 'B']).display, ['B', 'A', 'B']);
  assert.equal(plan(blank, ['B', 'B', 'missing']).status, 'choice');
  assert.equal(plan(blank, ['B', 'B', 'B']).status, 'choice');
  assert.deepEqual(plan(blank, ['A', 'A']).display, ['A']);
  assert.equal(plan({ ...blank, multiSelect: false }, ['B', 'B']).status, 'choice');
});

test('accepts only exact row references from a template and distinguishes equal export codes', () => {
  const list = field(20, 'shift', { kind: 'listbox', multiSelect: true, selectedValues: ['B'],
    options: [{ value: 'B', label: 'Morning', selected: true }, { value: 'B', label: 'Evening' }] });
  const plan = (indices, values = ['B']) => makeFormDataPlan([list], [['shift', values, indices]], new Map())[0];
  assert.equal(plan([0]).status, 'same');
  assert.equal(plan([1]).status, 'change');
  assert.deepEqual(plan([1]).entry.value, { selectedIndices: [1] });
  assert.deepEqual(plan([1, 0], ['B', 'B']).entry.value, { selectedIndices: [0, 1] });
  for (const indices of [[2], [0, 1], ['0'], [-1], [1.5], null]) assert.equal(plan(indices).status, 'choice');
  assert.equal(plan([0], ['A']).status, 'choice');
  assert.equal(plan([0, 0], ['B', 'B']).status, 'choice');
});
