import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createLatexMcpClientMetadata } from '../../scripts/latex-account-mcp-client-metadata.mjs';

// Advance past negative cache lifetime between independent malformed response fixtures.
function independentClock() {
  let time = 0;
  return () => time += 6000;
}

const clientId = 'https://publisher.test/oauth/client.json';
const otherId = 'https://publisher.test:443/oauth/client.json';
const callback = 'https://separate-callback.test:443/oauth/finish?mode=review?';
const jwks = 'https://publisher.test/oauth/jwks.json';
const invalid = { code: 'mcp-client-metadata-invalid' };
const unavailable = { code: 'mcp-client-metadata-unavailable' };
const globalIPv4 = '93.184.216.34';
const globalIPv6 = '2606:4700:4700::1111';

function response(value, statusCode = 200, headers = {}) {
  const bytes = typeof value === 'string' ? Buffer.from(value) : Buffer.from(JSON.stringify(value));
  return { statusCode, headers: { 'content-type': 'application/json', ...headers }, body: Readable.from([bytes]) };
}

function document(extra = {}) {
  return { client_id: clientId, client_name: 'Published fixture', redirect_uris: [callback],
    grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
    response_types: ['code'], ...extra };
}

function keySet(kid) {
  return { keys: [{ kty: 'RSA', kid, alg: 'RS256', n: 'local-key-fixture', e: 'AQAB' }] };
}

test('metadata uses exact identifier strings, HTTPS callbacks, safe JSON and supported authentication declarations', async () => {
  let next = response(document({ client_id: otherId, redirect_uris: [callback, 'http://127.0.0.1:3000/callback'],
    token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], token_endpoint_auth_method: 'none',
    jwks_uri: jwks, token_endpoint_auth_signing_alg: 'ES256' }), 200, { 'cache-control': 'no-store' });
  const attempts = [];
  const resolver = createLatexMcpClientMetadata({ now: independentClock(),
    resolve: async () => [globalIPv4],
    dial: async (target, address) => { attempts.push({ target, address }); return next; },
  });
  const profile = await resolver.client(otherId);
  assert.equal(profile.clientId, otherId);
  assert.deepEqual([...profile.redirectUris], [callback]);
  assert.equal(profile.authMethod, 'private_key_jwt');
  assert.deepEqual(profile.authMethods, ['private_key_jwt', 'none']);
  assert.equal(profile.canRefresh, true);
  assert.equal(profile.signingAlg, 'ES256');
  assert.equal(attempts[0].target.hostname, 'publisher.test');
  assert.equal(attempts[0].target.port, 443);
  assert.equal(attempts[0].target.path, '/oauth/client.json');
  assert.equal(attempts[0].address, globalIPv4);

  next = response(document());
  await assert.rejects(resolver.client(otherId), { code: 'mcp-client-metadata-id-mismatch' });
  for (const unsupported of [
    document({ client_secret: 'unused fixture' }), document({ client_secret_expires_at: 0 }),
    document({ token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'] }),
    document({ token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['none'] }),
    document({ token_endpoint_auth_method: 'private_key_jwt' }),
    document({ token_endpoint_auth_method: 'private_key_jwt', jwks_uri: jwks, token_endpoint_auth_signing_alg: 'HS256' }),
    document({ token_endpoint_auth_method: 'private_key_jwt', jwks: { keys: [{ kty: 'RSA', kid: 'sample', d: 'private fixture field' }] } }),
    document({ jwks: keySet('sample'), jwks_uri: jwks }),
    document({ grant_types: ['refresh_token'] }), document({ response_types: ['token'] }),
    document({ redirect_uris: ['https://redirect.test/callback?%73tate=a'] }),
    document({ redirect_uris: [callback, callback] }), document({ redirect_uris: ['http://127.0.0.1:3118/callback'] }),
    document({ redirect_uris: ['https://reader.test/callback#fragment'] }), document({ client_name: 'Mixed direction\u202e' }),
  ]) {
    next = response(unsupported);
    await assert.rejects(resolver.client(clientId), invalid);
  }
  next = response(JSON.stringify(document()).replace('"client_name":', '"client_name":"Other","client_name":'));
  await assert.rejects(resolver.client(clientId), invalid);
});

test('metadata will not dial malformed targets or public-looking DNS names with a special-use result', async () => {
  let answer = [globalIPv4, '127.0.0.1'];
  let lookups = 0;
  let dials = 0;
  const resolver = createLatexMcpClientMetadata({ now: independentClock(),
    resolve: async () => { lookups++; return answer; },
    dial: async () => { dials++; return response(document()); },
  });
  for (const target of ['http://publisher.test/client.json', 'https://publisher.test', 'https://publisher.test/',
    'https://publisher.test:0/client', 'https://member@publisher.test/path', 'https://@publisher.test/path',
    'https://publisher.test/client#fragment', 'https://publisher.test/a/../client', 'https://publisher.test/a/%2E./client',
    'https://publisher.test\\private/client', 'https://127.0.0.1/client', 'https://[::1]/client', 'https://[::ffff:127.0.0.1]/client']) {
    await assert.rejects(resolver.client(target), invalid);
  }
  assert.equal(lookups, 0);
  for (const special of ['0.0.0.1', '10.0.0.1', '100.64.0.2', '169.254.169.10', '192.31.196.1', '192.52.193.1',
    '192.175.48.1', '198.18.0.1', '224.2.3.4', '::', 'fc00::1', 'fe80::1', '64:ff9b::1234', '2001:db8::2', '2002:0101:0101::1',
    '2620:4f:8000::5', '3fff::5', '::ffff:93.184.216.34']) {
    answer = [globalIPv4, special];
    await assert.rejects(resolver.client(clientId), invalid);
  }
  assert.equal(dials, 0);
  answer = [globalIPv6];
  assert.equal((await resolver.client(clientId)).authMethod, 'none');
  assert.equal(dials, 1);
});

test('a network failure may try one more vetted address inside the same deadline', async () => {
  const attempted = [];
  let sameSignal;
  const resolver = createLatexMcpClientMetadata({ now: independentClock(),
    resolve: async (_, signal) => { sameSignal = signal; return [globalIPv4, globalIPv6]; },
    dial: async (_, address, signal) => {
      assert.equal(signal, sameSignal);
      attempted.push(address);
      if (address === globalIPv4) throw Object.assign(new Error('Fixture connect failed'), { code: 'ECONNREFUSED' });
      return response(document());
    },
  });
  assert.equal((await resolver.client(clientId)).name, 'Published fixture');
  assert.deepEqual(attempted, [globalIPv4, globalIPv6]);
});

test('the Node HTTPS adapter uses a literal peer and validates the publisher certificate identity', async () => {
  const original = https.request;
  let peer = globalIPv4;
  let certName = 'publisher.test';
  let literalDials = 0;
  https.request = (options, callback) => {
    assert.equal(options.hostname, globalIPv4);
    assert.equal(options.servername, 'publisher.test');
    assert.equal(options.headers.Host, 'publisher.test');
    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.method, 'GET');
    assert.equal(options.agent, false);
    assert.deepEqual(Object.keys(options.headers).sort(), ['Accept', 'Accept-Encoding', 'Host']);
    literalDials++;
    const outgoing = new EventEmitter();
    let destroyed = false;
    outgoing.destroy = error => { destroyed = true; outgoing.emit('error', error); };
    outgoing.end = () => queueMicrotask(() => {
      const socket = Object.assign(new EventEmitter(), { remoteAddress: peer });
      outgoing.emit('socket', socket);
      socket.emit('connect');
      if (destroyed) return;
      const certificateError = options.checkServerIdentity('ignored.peer.test', { subjectaltname: 'DNS:' + certName });
      if (certificateError) return outgoing.destroy(certificateError);
      const received = response(document(), 200, { 'cache-control': 'no-store' });
      Object.assign(received.body, { statusCode: received.statusCode, headers: received.headers });
      callback(received.body);
    });
    return outgoing;
  };
  syncBuiltinESMExports();
  try {
    const resolver = createLatexMcpClientMetadata({ now: independentClock(), resolve: async () => [globalIPv4] });
    await resolver.client(clientId);
    peer = globalIPv6;
    await assert.rejects(resolver.client(clientId), invalid);
    peer = '127.0.0.1';
    await assert.rejects(resolver.client(clientId), invalid);
    peer = globalIPv4;
    certName = 'different.test';
    await assert.rejects(resolver.client(clientId), invalid);
    assert.equal(literalDials, 4);
  } finally {
    https.request = original;
    syncBuiltinESMExports();
  }
});

test('metadata rejects HTTP redirects, non-JSON and oversize payloads and separates temporary failures', async () => {
  let next;
  let dials = 0;
  const resolver = createLatexMcpClientMetadata({ now: independentClock(),
    resolve: async () => [globalIPv4], dial: async () => { dials++; return next; },
  });
  for (const reply of [response(document(), 302, { location: 'https://elsewhere.test/client.json' }),
    response(document(), 404), response(document(), 200, { 'content-type': 'text/html' }),
    response(document(), 200, { 'content-encoding': 'gzip' }), response(document(), 200, { 'content-length': '99999' }),
    response(document(), 200, { 'content-length': '1' }), response('x'.repeat(32 * 1024 + 1)), response('not JSON')]) {
    next = reply;
    await assert.rejects(resolver.client(clientId), invalid);
  }
  for (const status of [429, 503]) {
    next = response(document(), status);
    await assert.rejects(resolver.client(clientId), unavailable);
  }
  next = response(document(), 200, { 'content-type': 'application/oauth-client+json' });
  assert.equal((await resolver.client(clientId)).name, 'Published fixture');
  assert.equal(dials, 11);
});

test('metadata bounds coalesced work, total admission, timeouts and document cache age', async () => {
  let now = 0;
  let dials = 0;
  const gate = Promise.withResolvers();
  const resolver = createLatexMcpClientMetadata({
    now: () => now, resolve: async () => [globalIPv4],
    dial: async target => {
      dials++;
      await gate.promise;
      return response(document({ client_id: 'https://' + target.host + target.path }), 200, { 'cache-control': 'max-age=9999999' });
    },
  });
  const endpoint = i => 'https://service' + i + '.test/client.json';
  const lookup = i => resolver.client(endpoint(i), { source: String(i) });
  const parallel = [0, 1, 2, 3].map(lookup);
  const coalesced = lookup(0);
  await assert.rejects(lookup(4), unavailable);
  gate.resolve();
  assert.equal((await Promise.all(parallel)).length, 4);
  assert.equal((await coalesced).clientId, endpoint(0));
  await lookup(0);
  assert.equal(dials, 4);
  for (let i = 4; i < 90; i++) await lookup(i);
  await assert.rejects(lookup(90), unavailable);
  assert.equal(dials, 90);
  now = 5 * 60_000 + 1;
  await lookup(0);
  assert.equal(dials, 91);

  const delayed = createLatexMcpClientMetadata({ resolve: async () => new Promise(() => {}) });
  const keepAlive = setInterval(() => {}, 1000);
  try { await assert.rejects(delayed.client(clientId), unavailable); }
  finally { clearInterval(keepAlive); }
});

test('a transient forced JWKS refresh retains warm keys and blocks a burst of refresh attempts', async () => {
  let now = 0;
  let dials = 0;
  let output = keySet('first');
  let status = 200;
  const resolver = createLatexMcpClientMetadata({
    now: () => now, resolve: async () => [globalIPv4],
    dial: async () => { dials++; return response(output, status, { 'cache-control': 'max-age=120' }); },
  });
  assert.equal((await resolver.jwks(jwks)).keys[0].kid, 'first');
  status = 503;
  await assert.rejects(resolver.jwks(jwks, { refresh: true }), unavailable);
  assert.equal((await resolver.jwks(jwks)).keys[0].kid, 'first');
  for (let i = 0; i < 5; i++) assert.equal((await resolver.jwks(jwks, { refresh: true })).keys[0].kid, 'first');
  assert.equal(dials, 2);
  now = 30_001;
  status = 200;
  output = keySet('rotated');
  assert.equal((await resolver.jwks(jwks, { refresh: true })).keys[0].kid, 'rotated');
  assert.equal((await resolver.jwks(jwks)).keys[0].kid, 'rotated');
  assert.equal(dials, 3);
});

test('metadata shares limits across client IDs and keys but leaves capacity for another network and host', async () => {
  const gate = Promise.withResolvers();
  let lookups = 0;
  let now = 0;
  const resolver = createLatexMcpClientMetadata({
    now: () => now,
    resolve: async () => { lookups++; await gate.promise; return [globalIPv4]; },
    dial: async target => response(document({ client_id: 'https://' + target.host + target.path })),
  });
  const source = { source: 'first' };
  const second = { source: 'second' };
  const alternate = 'https://another.test/client.json';
  const parallel = [resolver.client(clientId, source), resolver.client(clientId + '?second', source)];
  await assert.rejects(resolver.jwks(jwks, second), unavailable);
  await assert.rejects(resolver.client(alternate, source), unavailable);
  parallel.push(resolver.client(alternate, second));
  assert.equal(lookups, 3);
  gate.resolve();
  await Promise.all(parallel);
  for (let i = 2; i < 18; i++) await resolver.client(clientId + '?i=' + i, source);
  await assert.rejects(resolver.client(alternate + '?other', source), unavailable);
  for (let i = 18; i < 30; i++) await resolver.client(clientId + '?i=' + i, second);
  await assert.rejects(resolver.client(clientId + '?extra', second), unavailable);
  assert.equal((await resolver.client(clientId, source)).clientId, clientId);
  assert.equal(lookups, 31);
  now = 60_000;
  assert.equal((await resolver.client(clientId, source)).clientId, clientId);
  assert.equal(lookups, 32);
});

test('failed lookups back off briefly without storing documents or blocking unrelated clients', async () => {
  let now = 0;
  let calls = 0;
  const resolver = createLatexMcpClientMetadata({
    now: () => now, resolve: async () => [globalIPv4],
    dial: async () => response(document(), ++calls === 1 ? 503 : 200),
  });
  await assert.rejects(resolver.client(clientId), unavailable);
  await assert.rejects(resolver.client(clientId, { source: 'another' }), unavailable);
  assert.equal(calls, 1);
  now = 5_000;
  assert.equal((await resolver.client(clientId)).clientId, clientId);
  assert.equal(calls, 2);
});
