import assert from 'node:assert/strict';
import test from 'node:test';
import { clientNetworkKey } from '../src/shared/client-network.js';

test('network budgets use one key for IPv4 and its mapped forms, and one per IPv6 /64', () => {
  for (const ip of ['203.0.113.7', '::ffff:203.0.113.7', '0:0:0:0:0:ffff:cb00:7107']) {
    assert.equal(clientNetworkKey(ip), '203.0.113.7', ip);
  }
  for (const ip of ['2001:0DB8::2', '2001:db8::', '2001:db8:0:0:abcd:abcd:abcd:abcd']) {
    assert.equal(clientNetworkKey(ip), '2001:db8::/64', ip);
  }
  assert.equal(clientNetworkKey('::1'), '::/64');
  assert.equal(clientNetworkKey('2001:db8::1:2:3:4:5'), '2001:db8:0:1::/64');
  assert.equal(clientNetworkKey('2001:db8:0:1::ff:1'), '2001:db8:0:1::/64');
  assert.notEqual(clientNetworkKey('2001:db8::1'), clientNetworkKey('2001:db8:0:1::1'));
  for (const ip of [null, undefined, '203.0.113.1,203.0.113.2', '127.1', '127.0.0.01', '0.0.0.256', '::1%lo', 'a:::b', '']) {
    assert.equal(clientNetworkKey(ip), undefined);
  }
});
