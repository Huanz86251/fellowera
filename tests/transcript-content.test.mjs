import assert from 'node:assert/strict';
import test from 'node:test';
import { readingSummary, transcriptPage } from '../src/data/reading.js';

test('decides whether a message part carries text before clipping its type label', () => {
  const cluster = 'e' + '\u0301'.repeat(180);
  const feed = [{ role: 'user', content: [
    { type: 'image' + cluster, text: 'Design' },
    { type: 'refusal' + cluster, content: 'Details', refusal: 'Wrong' },
    { type: 'input_image', text: 'Binary data' },
    { type: 'refusal', refusal: 'Declined', text: 'Wrong' },
    { type: 'audio_url' + cluster },
  ] }];
  const [row] = transcriptPage(feed, 0, 1).rows;
  assert.equal(row.text, 'Design\nDetails\nDeclined');
  assert.equal(readingSummary(feed).title, 'Design Details Declined');
  assert.deepEqual(row.parts, [
    { text: 'Design\nDetails' }, { type: 'input_image' }, { text: 'Declined' }, { type: 'audio_url…' },
  ]);
});

test('links a tool result by full ID even if the first grapheme will not fit', () => {
  const cluster = 'e' + '\u0301'.repeat(180);
  const feed = [
    { role: 'assistant', tool_calls: [
      { id: cluster + 'A', function: { name: 'first' } },
      { id: cluster + 'B', function: { name: 'second' } },
    ] },
    { role: 'tool', tool_call_id: cluster + 'B', content: 'B' },
    { role: 'tool', tool_call_id: cluster + 'A', content: 'A' },
    { role: 'tool', tool_call_id: cluster + 'C', content: 'Unlinked' },
  ];
  const page = transcriptPage(feed, 0, 3, 'tool');
  assert.deepEqual(page.rows.map(row => row.result.name), ['second', 'first', undefined]);
  assert.equal(transcriptPage(feed, 1, 1, 'tool').rows[0].result.name, 'first');
});

test('keeps complete type labels, ignores non-string types and preserves explicit tool names', () => {
  const exact = 'a'.repeat(160);
  const large = 'a' + '\u0301'.repeat(180);
  const feed = [
    { role: 'user', content: [{ type: exact }, { type: { toString: false }, text: 'Readable' }] },
    { role: 'assistant', tool_calls: [{ id: exact, function: { name: 'linked' } }] },
    { role: 'tool', tool_call_id: exact, name: 'explicit' },
    { role: 'tool', tool_call_id: exact, name: large },
    { role: 'tool', name: large },
  ];
  const { rows } = transcriptPage(feed, 0, feed.length);
  assert.deepEqual(rows[0].parts, [{ type: exact }, { text: 'Readable' }]);
  assert.deepEqual(rows[2].result, { id: exact, name: 'explicit' });
  assert.equal(rows[3].result.name, '…');
  assert.equal(rows[4].result.name, '…');
});
