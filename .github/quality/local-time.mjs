// Compare the form against Temporal's explicit gap and fold policies.
import assert from 'node:assert/strict';
import process from 'node:process';
import { Temporal } from '@js-temporal/polyfill';
import { captureInstant, localCaptureTime } from '../../src/evidence/web-evidence.js';
import { readCalendarText } from '../../src/spreadsheet/calendar.js';

const opened = new Date('2026-01-01T00:00:00.000Z');
for (const [zone, missing, repeated] of [
  ['America/Toronto', '2026-03-08T02:30', '2026-11-01T01:30'],
  ['Europe/Berlin', '2026-03-29T02:09:42', '2026-10-25T02:12:34'],
  ['Australia/Lord_Howe', '2026-10-04T02:15', '2026-04-05T01:45'],
  ['Pacific/Apia', '2011-12-30T12:00', '2011-04-02T03:15'],
]) {
  process.env.TZ = zone;
  const at = (time, disambiguation) =>
    Temporal.PlainDateTime.from(time).toZonedDateTime(zone, { disambiguation });
  assert.throws(() => at(missing, 'reject'), RangeError);
  assert.throws(() => captureInstant(missing, opened), /local access time/u, zone);
  const earlier = at(repeated, 'earlier');
  const later = at(repeated, 'later');
  assert.ok(later.epochMilliseconds > earlier.epochMilliseconds);
  for (const instant of [earlier, later]) {
    const initial = new Date(instant.epochMilliseconds + 753);
    assert.equal(localCaptureTime(initial), instant.toPlainDateTime().toString());
    assert.equal(Date.parse(captureInstant(repeated, initial)), instant.epochMilliseconds);
  }
  assert.equal(Date.parse(captureInstant(repeated, opened)), earlier.epochMilliseconds);
}

for (const zone of ['UTC', 'Asia/Kathmandu', 'America/Toronto', 'Pacific/Chatham']) {
  process.env.TZ = zone;
  for (const local of ['2024-02-29T08:09:10', '2026-01-31T00:00', '2026-12-31T23:59:59']) {
    const date = Temporal.PlainDateTime.from(local);
    const expected = date.toZonedDateTime(zone, { disambiguation: 'reject' });
    assert.equal(Date.parse(captureInstant(local, opened)), expected.epochMilliseconds);
    // Spreadsheet dates remain independent of the host zone.
    assert.equal(readCalendarText(local), date.toZonedDateTime('UTC').epochMilliseconds);
    assert.equal(readCalendarText(local + expected.offset), expected.epochMilliseconds);
  }
  assert.throws(() => captureInstant('2026-02-29T12:00', opened), /local access time/u);
}
console.log('Temporal checked skipped and repeated times, ordinary edits and spreadsheet offsets.');
