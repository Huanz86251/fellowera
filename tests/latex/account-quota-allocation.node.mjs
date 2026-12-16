import assert from 'node:assert/strict';
import test from 'node:test';
import { accountQuotaBytes, allowsAccountQuotaChange, keptProjectBytes, planProjectAllocation } from '../../scripts/latex-account-quota-allocation.mjs';

const day = 86_400_000;
const initial = Date.parse('2026-03-07T19:00:00Z');
const expires = initial + 30 * day;
const mb = 1_000_000;
const project = (id, headBytes, lastEditedOrdinal, fields) => ({ id, headBytes, lastEditedOrdinal, ...fields });
const plan = (projects, fields) => planProjectAllocation({ projects, now: initial, ...fields });
const savedCycle = (temporarySince = initial, recoveryDays = 7) => ({
  temporarySince, expiresAt: temporarySince + 30 * day, recoveryDays, recoveryUntil: temporarySince + (30 + recoveryDays) * day,
});
const states = result => Object.fromEntries(result.projects.map(entry => [entry.id, entry.state]));
const cycleOf = (result, id) => result.projects.find(entry => entry.id === id).temporaryCycle;

test('an older project with a newer confirmed edit keeps 40 MB while the 11 MB newer creation becomes temporary', () => {
  const firstCreated = Object.freeze(project('first-created', 40 * mb, 10));
  const secondCreated = Object.freeze(project('second-created', 11 * mb, 9));
  const result = plan(Object.freeze([secondCreated, firstCreated]));
  assert.equal(allowsAccountQuotaChange(11 * mb, 51 * mb), true);
  assert.equal(result.keptBytes, 40 * mb);
  assert.deepEqual(states(result), { 'first-created': 'kept', 'second-created': 'temporary' });
  assert.deepEqual(cycleOf(result, 'second-created'), savedCycle());
  assert.deepEqual(plan([firstCreated, secondCreated]), result);
});

test('ordinary allocation includes 50,000,000 exactly and continues past a project that does not fit', () => {
  const chapters = project('chapters', 40 * mb, 8);
  const journal = project('journal', 11 * mb, 7);
  const figures = project('figures', 10 * mb, 6);
  const result = plan([chapters, journal, figures]);
  assert.deepEqual(states(result), { chapters: 'kept', figures: 'kept', journal: 'temporary' });
  assert.equal(result.keptBytes, keptProjectBytes);
  assert.deepEqual(states(plan([chapters, { ...figures, headBytes: 10 * mb + 1 }])), { chapters: 'kept', figures: 'temporary' });
});

test('explicit owner order wins, followed by saved edit order and a deterministic ID tie break', () => {
  const projects = [project('z-no-priority', 50 * mb, 600), project('b', 20 * mb, 101, { ownerPriority: 2 }),
    project('a', 20 * mb, 101, { ownerPriority: 2 }), project('c', 10 * mb, 102, { ownerPriority: 2 }),
    project('d', 20 * mb, 0, { ownerPriority: 1 })];
  const result = plan(projects);
  assert.equal(result.keptBytes, 50 * mb);
  assert.deepEqual(states(result), { a: 'kept', b: 'temporary', c: 'kept', d: 'kept', 'z-no-priority': 'temporary' });
  assert.deepEqual(plan(projects.toReversed()), result);
});

test('an established 70 MB nomination remains the sole kept project when smaller newer projects arrive', () => {
  const large = project('large', 70 * mb, 1);
  const medium = project('medium', 20 * mb, 2);
  const small = project('small', 5 * mb, 3, { ownerPriority: 0 });
  const beforeNomination = plan([large, medium]);
  assert.deepEqual(states(beforeNomination), { large: 'temporary', medium: 'kept' });
  const named = { nominatedProjectId: 'large' };
  const nominated = plan([{ ...large, temporaryCycle: cycleOf(beforeNomination, 'large') }, medium],
    { nominateProjectId: 'large', now: initial + day });
  assert.deepEqual(states(nominated), { large: 'kept', medium: 'temporary' });
  assert.equal(nominated.nominatedProjectId, 'large');
  assert.equal(cycleOf(nominated, 'large'), null);
  const result = plan([large, { ...medium, temporaryCycle: cycleOf(nominated, 'medium') }, small], { ...named, now: initial + 2 * day });
  assert.equal(allowsAccountQuotaChange(90 * mb, 95 * mb), true);
  assert.equal(result.keptBytes, 70 * mb);
  assert.deepEqual(states(result), { large: 'kept', medium: 'temporary', small: 'temporary' });
  assert.deepEqual(cycleOf(result, 'medium'), savedCycle(initial + day));
  assert.deepEqual(cycleOf(result, 'small'), savedCycle(initial + 2 * day));
});

test('a nominated project remains prioritized after shrinking into the ordinary kept budget', () => {
  const smallerHead = project('nominated', 30 * mb, 1);
  const filled = project('second', 20 * mb, 3, { ownerPriority: 0 });
  const another = project('third', 20 * mb, 4);
  const result = plan([another, filled, smallerHead], { nominatedProjectId: 'nominated' });
  assert.equal(result.keptBytes, 50 * mb);
  assert.deepEqual(states(result), { nominated: 'kept', second: 'kept', third: 'temporary' });
});

test('a new nomination must be strictly above 50,000,000 and may replace the established nominee explicitly', () => {
  const old = project('old', 51 * mb, 1);
  const exact = project('candidate', 50 * mb, 2);
  const fields = { nominatedProjectId: 'old', nominateProjectId: 'candidate' };
  assert.deepEqual(plan([exact, old], fields), { ok: false, reason: 'nomination-unavailable' });
  const result = plan([{ ...exact, headBytes: exact.headBytes + 1 }, old], fields);
  assert.deepEqual(states(result), { candidate: 'kept', old: 'temporary' });
  assert.equal(result.nominatedProjectId, 'candidate');
  const retry = plan([{ ...old, headBytes: 49 * mb }], { nominatedProjectId: 'old', nominateProjectId: 'old' });
  assert.deepEqual(states(retry), { old: 'kept' });
});

test('a retry and repeated confirmed edits in the same temporary state do not extend either deadline', () => {
  const nominated = project('nominated', 70 * mb, 1);
  const temporary = project('temporary', 20 * mb, 2, { temporaryCycle: Object.freeze(savedCycle()) });
  const opts = { nominatedProjectId: 'nominated', now: initial + 3 * day };
  const again = plan([nominated, temporary], opts);
  const edited = plan([nominated, { ...temporary, lastEditedOrdinal: 90, headBytes: 19 * mb }], { ...opts, recoveryDays: 11 });
  assert.deepEqual(again, edited);
  assert.deepEqual(cycleOf(edited, 'temporary'), savedCycle());
});

test('a true promotion clears the deadline and a later actual demotion is a fresh cycle', () => {
  const first = project('first', 40 * mb, 4);
  const second = project('second', 11 * mb, 3, { temporaryCycle: savedCycle() });
  const restoredAllocation = plan([{ ...first, headBytes: 39 * mb }, second], { now: expires - 1 });
  assert.deepEqual(states(restoredAllocation), { first: 'kept', second: 'kept' });
  assert.equal(cycleOf(restoredAllocation, 'second'), null);
  const demotedAt = expires + 2 * day;
  const demoted = plan([first, { ...second, temporaryCycle: cycleOf(restoredAllocation, 'second') }], { now: demotedAt, recoveryDays: 9 });
  assert.deepEqual(cycleOf(demoted, 'second'), savedCycle(demotedAt, 9));
});

test('UTC boundaries are inclusive at 30 days and at the saved default or configured recovery cutoff', () => {
  assert.equal(new Date(expires).toISOString(), '2026-04-06T19:00:00.000Z');
  const occupying = project('occupying', 50 * mb, 5);
  for (const days of [7, 12]) {
    const candidate = project('candidate', mb, 4, { temporaryCycle: savedCycle(initial, days) });
    assert.equal(states(plan([occupying, candidate], { now: expires - 1 })).candidate, 'temporary');
    const cutoff = expires + days * day;
    const then = plan([occupying, candidate], { now: expires, recoveryDays: 3 });
    assert.equal(states(then).candidate, 'recovery');
    assert.equal(cycleOf(then, 'candidate').recoveryUntil, cutoff);
    assert.equal(states(plan([candidate], { now: cutoff - 1 })).candidate, 'recovery');
    const overdue = plan([candidate], { now: cutoff });
    assert.equal(states(overdue).candidate, 'purge-due');
    assert.deepEqual(cycleOf(overdue, 'candidate'), savedCycle(initial, days));
  }
});

test('a committed recovery remains read-only after a 1 ms rollback even with more space or higher priority', () => {
  const occupied = project('occupied', 40 * mb, 5);
  const temporary = project('candidate', 11 * mb, 4, { temporaryCycle: savedCycle() });
  const expired = plan([occupied, temporary], { now: expires });
  const observed = expired.projects.find(row => row.id === 'candidate');
  assert.equal(observed.state, 'recovery');
  const candidate = { ...temporary, ...observed, ownerPriority: 0 };
  const afterRollback = plan([{ ...occupied, headBytes: 39 * mb }, candidate], { now: expires - 1 });
  assert.deepEqual(states(afterRollback), { candidate: 'recovery', occupied: 'kept' });
  assert.deepEqual(cycleOf(afterRollback, 'candidate'), savedCycle());
  const restore = { restoreProjectId: 'candidate' };
  assert.deepEqual(plan([occupied, candidate], { ...restore, now: expires - 1 }), { ok: false, reason: 'restore-unavailable' });
  const recovered = plan([occupied, candidate], { ...restore, now: expires });
  assert.deepEqual(states(recovered), { candidate: 'kept', occupied: 'temporary' });
  const kept = recovered.projects.find(row => row.id === 'candidate');
  assert.equal(kept.temporaryCycle, null);
  const later = plan([occupied, { ...temporary, ...kept }], { now: expires + day });
  assert.deepEqual(cycleOf(later, 'candidate'), savedCycle(expires + day));
});

test('committed purge eligibility cannot return to recovery or explicit restore after a 1 ms rollback', () => {
  const temporary = project('candidate', 11 * mb, 4, { temporaryCycle: savedCycle() });
  const cutoff = temporary.temporaryCycle.recoveryUntil;
  const elapsed = plan([temporary], { now: cutoff });
  const persisted = { ...temporary, ...elapsed.projects[0], ownerPriority: 0 };
  assert.deepEqual(plan([persisted], { now: cutoff - 1 }), elapsed);
  assert.deepEqual(plan([persisted], { now: cutoff - 1, restoreProjectId: 'candidate' }), { ok: false, reason: 'restore-unavailable' });
});

test('explicit restoration can be capacity-neutral at 100 MB and must land in kept storage', () => {
  const occupied = project('occupied', 50 * mb, 5, { ownerPriority: 1 });
  const candidate = project('candidate', 6 * mb, 4, { temporaryCycle: savedCycle() });
  const fields = { now: expires, restoreProjectId: 'candidate' };
  assert.deepEqual(plan([occupied, candidate], fields), { ok: false, reason: 'restore-needs-kept-space' });
  const chargedUnion = occupied.headBytes + candidate.headBytes + 44 * mb; // Other retained history.
  assert.equal(chargedUnion, accountQuotaBytes);
  assert.equal(allowsAccountQuotaChange(chargedUnion, chargedUnion), true);
  const planned = plan([occupied, { ...candidate, ownerPriority: 0 }], fields);
  assert.deepEqual(states(planned), { candidate: 'kept', occupied: 'temporary' });
  assert.equal(cycleOf(planned, 'candidate'), null);
  assert.deepEqual(cycleOf(planned, 'occupied'), savedCycle(expires));
  assert.deepEqual(plan([candidate], { ...fields, now: expires - 1 }), { ok: false, reason: 'restore-unavailable' });
  assert.deepEqual(plan([candidate], { ...fields, now: expires + 7 * day }), { ok: false, reason: 'restore-unavailable' });
});

test('restoring a recovered 70 MB manuscript requires explicitly nominating it', () => {
  const occupied = project('occupied', 30 * mb, 5);
  const candidate = project('candidate', 70 * mb, 4, { temporaryCycle: savedCycle(), ownerPriority: 0 });
  const fields = { now: expires, restoreProjectId: 'candidate' };
  assert.deepEqual(plan([occupied, candidate], fields), { ok: false, reason: 'restore-needs-kept-space' });
  const planned = plan([occupied, candidate], { ...fields, nominateProjectId: 'candidate' });
  assert.deepEqual(states(planned), { candidate: 'kept', occupied: 'temporary' });
  assert.equal(planned.keptBytes, 70 * mb);
  assert.equal(cycleOf(planned, 'candidate'), null);
  assert.deepEqual(cycleOf(planned, 'occupied'), savedCycle(expires));
});

test('hard union charge admits the exact cap, refuses the first extra byte, and permits legacy reductions', () => {
  const nominated = plan([project('large', 70 * mb, 1), project('other', 30 * mb, 2)], { nominatedProjectId: 'large' });
  assert.deepEqual(states(nominated), { large: 'kept', other: 'temporary' });
  assert.equal(allowsAccountQuotaChange(70 * mb, accountQuotaBytes), true);
  assert.equal(allowsAccountQuotaChange(accountQuotaBytes, accountQuotaBytes + 1), false);
  assert.equal(allowsAccountQuotaChange(accountQuotaBytes + 2, accountQuotaBytes + 1), true);
  assert.equal(allowsAccountQuotaChange(accountQuotaBytes + 2, accountQuotaBytes + 2), true);
  assert.equal(allowsAccountQuotaChange(accountQuotaBytes + 1, accountQuotaBytes + 2), false);
});

test('rejects ambiguous rows, invalid stored cycles and unverified byte arithmetic', () => {
  assert.throws(() => plan([project('repeat', 10, 1), project('repeat', 20, 2)]), /project head/u);
  assert.throws(() => plan([project('missing', 10)]), /project head/u);
  assert.throws(() => plan([project('bad-ordinal', 10, -1)]), /project head/u);
  assert.throws(() => plan([project('corrupt', 10, 1, { temporaryCycle: { temporarySince: initial } })]), /recovery duration/u);
  assert.throws(() => plan([project('unset-cycle', 10, 1, { state: 'recovery' })]), /phase/u);
  assert.throws(() => plan([project('wrong-cycle', 10, 1, { state: 'kept', temporaryCycle: savedCycle() })]), /phase/u);
  assert.throws(() => plan([], { now: Infinity }), /timestamp/u);
  assert.throws(() => allowsAccountQuotaChange(0, Number.MAX_SAFE_INTEGER + 1), /exact nonnegative/u);
  assert.throws(() => allowsAccountQuotaChange(1.5, 1), /exact nonnegative/u);
});
