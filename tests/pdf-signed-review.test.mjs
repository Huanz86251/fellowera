import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { matchSignedRevisions } from '../src/pdf/signature-ranges.js';
import { signatureRevisionReview } from '../src/pdf/signed-review.js';

const text = (v) => ({ t: 'string', v });
const name = (v) => ({ t: 'name', v });
const number = (v) => ({ t: 'number', v });
const value = (entries) => ({ t: 'dict', entries });
const change = (objectNumber, old, latest) => ({
  objectNumber, change: 'modified', value: { old: value(old), new: value(latest) },
});
const analysis = (steps, verdict = 'permitted') => ({ mode: 'authoritative', current: { complete: true }, verdict, steps });
const context = {
  pageNumbers: new Map([[14, 1]]),
  fields: new Map([
    [5, { name: 'Site', alternateName: 'Inspection site', kind: 'text' }],
    [19, { name: 'Approver', kind: 'signature' }],
  ]),
  widgetPlaces: new Map([[5, [{ page: 1, id: 8, subtype: 'Widget' }]], [19, [{ page: 2, id: 19, subtype: 'Widget' }]]]),
  signers: new Map([[19, '林薇']]),
};

test('correlates native revisions and verified signature ranges without ambiguous matches', () => {
  const byteRange = [0, 50, 150, 30];
  const native = { signed: true, coverage: 'whole-revision', byteRange, revisionIndex: 0 };
  const snapshot = { chainValid: true, revisions: [{ end: 180 }], signatures: [native] };
  const verified = { signature: { id: 'test', byteRange }, integrity: 'verified', signedEnd: 180 };
  assert.equal(matchSignedRevisions(snapshot, [verified]).get('test'), native);
  assert.equal(matchSignedRevisions(snapshot, [{ ...verified, signedEnd: 181 }]).size, 0);
  assert.equal(matchSignedRevisions(snapshot, [{ ...verified, integrity: 'invalid' }]).size, 0);
  assert.equal(matchSignedRevisions({ ...snapshot, chainValid: false }, [verified]).size, 0);
  assert.equal(matchSignedRevisions({ ...snapshot, signatures: [native, { ...native }] }, [verified]).size, 0);
  assert.equal(matchSignedRevisions(snapshot, [verified, { ...verified, signature: { ...verified.signature, id: 'duplicate' } }]).size, 0);
});

test('keeps each form update in order and decodes the original PDF text string bytes', () => {
  const first = { newer: 1, verdict: 'permitted', changes: [change(5, { V: text('Bay 4') }, { V: text('Bay 17') })],
    findings: [{ objectNumber: 5, rule: 'form-fill', verdict: 'permitted' }] };
  const second = { ...first, newer: 2, changes: [change(5, { V: text('Bay 17') }, { V: text('\xfe\xff\x53\x17\x4f\xa7\x67\x3a\x62\x3f') })] };
  const { revisions } = signatureRevisionReview(analysis([first, second]), context);
  assert.deepEqual(revisions.map(({ number, rows }) => [number, rows[0].values]), [[2, ['Bay 4','Bay 17']], [3, ['Bay 17','北侧机房']]]);
  assert.equal(revisions[1].rows[0].title, 'Inspection site');
  assert.deepEqual(revisions[1].rows[0].places, context.widgetPlaces.get(5));
});

test('keeps a formerly masked form value out of the revision summary', () => {
  const before = { V: text('private before'), Ff: number(8192) };
  const latest = { V: text('private after') };
  const step = { newer: 1, verdict: 'permitted', changes: [change(5, before, latest)],
    findings: [{ objectNumber: 5, rule: 'form-fill', verdict: 'permitted' }] };
  const { revisions } = signatureRevisionReview(analysis([step]), context);
  assert.equal(revisions[0].rows[0].values, null);
  assert.equal(JSON.stringify(revisions).includes('private'), false);
});

test('keeps a prohibited page rotation separate from an allowed later signature', () => {
  const step = { newer: 2, verdict: 'forbidden', changes: [
    change(19, { FT: name('Sig') }, { FT: name('Sig') }),
    change(14, { Type: name('Page'), Rotate: number(0) }, { Type: name('Page'), Rotate: number(90) }),
  ], findings: [
    { objectNumber: 19, verdict: 'permitted', rule: 'signature-added' },
    { objectNumber: 14, verdict: 'forbidden', rule: 'unexplained' },
    { objectNumber: 14, verdict: 'forbidden', rule: 'unexplained' },
  ] };
  const { verdict, revisions } = signatureRevisionReview(analysis([step], 'forbidden'), context);
  assert.equal(verdict, 'forbidden');
  assert.deepEqual(revisions[0].rows.map(({ kind, verdict }) => [kind, verdict]), [['rotation','forbidden'], ['signature','permitted']]);
  assert.deepEqual(revisions[0].rows[0].values, [0,90]);
  assert.equal(revisions[0].rows[1].signer, '林薇');
});

test('withholds a permission conclusion when revision analysis is incomplete', () => {
  const input = { ...analysis([]), current: { complete: false } };
  assert.deepEqual(signatureRevisionReview(input, context), { verdict: 'unknown', revisions: [] });
  assert.deepEqual(signatureRevisionReview({ ...analysis([]), mode: 'advisory' }, context), { verdict: 'unknown', revisions: [] });
});
