import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMagnetLink } from '../src/app/magnet-link.js';

const v1 = '0123456789ABCDEF0123456789ABCDEF01234567';
const v2 = '1220' + 'A2'.repeat(32);
const base32 = 'QHQXPYWMACKDWKP47RRVIV7VOURXFE5Q';

test('preserves the original magnet address and extracts v1, v2 and encoded source fields', () => {
  const tracker = 'udp://tracker.example.invalid:6969/announce';
  const source = 'https://seed.example.invalid/archive%20copy.zip?key=a%2Bb&part=1';
  const address = 'magnet:?xt=urn:btih:' + v1 + '&xt=urn:btmh:' + v2 + '&dn=Field+notes' +
    '&tr=' + encodeURIComponent(tracker) + '&tr=' + encodeURIComponent(tracker) +
    '&ws=' + encodeURIComponent(source) + '&as=javascript%3Aalert(1)' +
    '&xs=https%3A%2F%2Fmeta.example.invalid%2Fcollection.torrent';
  assert.deepEqual(parseMagnetLink('  ' + address + '\n'), {
    address, name: 'Field notes', topics: ['urn:btih:' + v1.toLowerCase(), 'urn:btmh:' + v2.toLowerCase()],
    trackers: [tracker], sources: [{ kind: 'ws', url: source }, { kind: 'xs', url: 'https://meta.example.invalid/collection.torrent' }],
  });
  assert.deepEqual(parseMagnetLink('magnet:?xt=urn:btih:' + base32.toLowerCase()).topics, ['urn:btih:' + base32]);
  assert.deepEqual(parseMagnetLink('magnet:?xt=urn:btmh:' + v2).sources, []);
});

test('rejects unsupported hashes, invalid escape sequences, oversized input and multiple links', () => {
  const valid = 'magnet:?xt=urn:btih:' + v1;
  for (const address of ['https://example.invalid', 'magnet:?dn=No%20hash', 'magnet:?xt=urn:btih:abc',
    'magnet:?xt=urn:btmh:1220abc', valid + '&dn=%zz', valid + '&dn=' + 'x'.repeat(32_768), valid + '\n' + valid]) {
    assert.equal(parseMagnetLink(address), null, address.slice(0, 100));
  }
});
