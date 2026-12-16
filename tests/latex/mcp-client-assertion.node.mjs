import assert from 'node:assert/strict';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { CLIENT_ASSERTION_ALGORITHMS, CLIENT_ASSERTION_TYPE, OAuthClientAssertionError,
  verifyClientAssertion } from '../../scripts/latex-account-mcp-client-assertion.mjs';

const clientId = 'https://chatgpt.example.test/oauth/client.json';
const jwksUri = 'https://chatgpt.example.test/oauth/jwks.json';
const issuer = 'https://latex.example.test';
const tokenEndpoint = `${issuer}/oauth/token`;
const now = Date.parse('2026-12-04T12:00:00.250Z');
const nowSeconds = Math.floor(now / 1000);
const original = await signingKey('original');
const rotated = await signingKey('rotated');
const elliptic = await signingKey('elliptic', 'ES256');

async function signingKey(kid, alg = 'RS256') {
  const { publicKey, privateKey } = await generateKeyPair(alg);
  const jwk = { ...await exportJWK(publicKey), alg, kid, use: 'sig', key_ops: ['verify'] };
  return { privateKey, jwk };
}

function signed(claims = {}, signing = original, header = {}) {
  return new SignJWT({ iss: clientId, sub: clientId, aud: tokenEndpoint, iat: nowSeconds, exp: nowSeconds + 60,
    jti: 'fixture-assertion-01', ...claims })
    .setProtectedHeader({ alg: signing.jwk.alg, kid: signing.jwk.kid, ...header })
    .sign(signing.privateKey);
}

function verify(assertion, overrides = {}) {
  return verifyClientAssertion({ assertion, clientId, issuer, tokenEndpoint, signingAlg: 'RS256',
    jwks: { keys: [original.jwk] }, consumeJti: () => true, now: () => now, ...overrides });
}

test('accepts only the issuer or token endpoint as the sole audience and stores the jti through clock skew', async () => {
  assert.equal(CLIENT_ASSERTION_TYPE, 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
  assert.deepEqual(CLIENT_ASSERTION_ALGORITHMS, ['RS256', 'ES256']);
  const receipt = [];
  for (const aud of [issuer, tokenEndpoint, [issuer], [tokenEndpoint]]) {
    const jti = `assertion-${receipt.length + 1}`;
    const token = await signed({ aud, jti, iat: undefined });
    assert.equal(await verify(token, { consumeJti: entry => { receipt.push(entry); return true; } }), true);
    assert.deepEqual(receipt.at(-1), { clientId, jti, expiresAt: (nowSeconds + 90) * 1000 });
  }
});

test('explicit client authentication type requires the issuer audience and JWT type permits the legacy endpoint', async () => {
  const updated = { typ: 'client-authentication+jwt' };
  assert.equal(await verify(await signed({ aud: issuer }, original, updated)), true);
  assert.equal(await verify(await signed({ aud: [issuer] }, original, { typ: 'application/client-authentication+jwt' })), true);
  for (const aud of [tokenEndpoint, [tokenEndpoint], [issuer, tokenEndpoint]]) {
    await assert.rejects(verify(await signed({ aud }, original, updated)), OAuthClientAssertionError);
  }
  assert.equal(await verify(await signed({ aud: tokenEndpoint }, original, { typ: 'JWT' })), true);
  await assert.rejects(verify(await signed({ aud: issuer }, original, { typ: 'at+jwt' })), OAuthClientAssertionError);
});

test('rejects wrong identity, audience, dates or replay identifier before claiming the jti', async () => {
  const cases = [
    ['issuer', { iss: clientId.toUpperCase() }], ['subject', { sub: `${clientId}/` }],
    ['unrelated audience', { aud: 'https://latex.example.test/mcp' }],
    ['audience variant', { aud: `${tokenEndpoint}/` }], ['multiple audiences', { aud: [issuer, tokenEndpoint] }],
    ['missing expiry', { exp: undefined }], ['expired', { exp: nowSeconds - 30 }],
    ['far-future expiry', { iat: undefined, exp: nowSeconds + 331 }], ['excess lifetime', { exp: nowSeconds + 301 }],
    ['old issuance', { iat: nowSeconds - 331 }], ['future issuance', { iat: nowSeconds + 31 }],
    ['reversed validity', { iat: nowSeconds + 20, exp: nowSeconds + 10 }],
    ['future not-before', { nbf: nowSeconds + 31 }], ['expired before valid', { nbf: nowSeconds + 10, exp: nowSeconds + 10 }],
    ['missing jti', { jti: undefined }], ['blank jti', { jti: '' }], ['oversized jti', { jti: 'a'.repeat(257) }],
    ['non-string jti', { jti: 1 }],
  ];
  for (const [name, claims] of cases) {
    await assert.rejects(verify(await signed(claims), { consumeJti: () => assert.fail(name) }), OAuthClientAssertionError, name);
  }
});

test('rejects a malformed or unsafe protected header before contacting the pinned JWKS', async () => {
  const good = await signed();
  const [, payload, signature] = good.split('.');
  const cases = ['malformed', `${good}\n`, `${good}=`, 'a'.repeat(4097), ...[
    { alg: 'none', kid: original.jwk.kid }, { alg: 'HS256', kid: original.jwk.kid },
    { alg: 'RS256' }, { alg: 'RS256', kid: [] }, { alg: 'RS256', kid: 'a'.repeat(129) },
    { alg: 'RS256', kid: original.jwk.kid, jku: 'https://other.example.test/jwks.json' },
    { alg: 'RS256', kid: original.jwk.kid, jwk: rotated.jwk },
  ].map(header => `${Buffer.from(JSON.stringify(header)).toString('base64url')}.${payload}.${signature}`)];
  const remote = { jwks: undefined, jwksUri, fetchJwks: () => assert.fail('unexpected key lookup') };
  for (const token of cases) await assert.rejects(verify(token, remote), OAuthClientAssertionError);
  await assert.rejects(verify(good, { ...remote, signingAlg: 'PS256' }), OAuthClientAssertionError);
  await assert.rejects(verify(good, { ...remote, jwksUri: 'http://other.example.test/jwks.json' }), OAuthClientAssertionError);
});

test('requires a unique public signing key with strong RSA parameters and verifies the signature', async () => {
  const good = await signed();
  const key = original.jwk;
  const cases = [[], [key, key], Array(33).fill(key), ...[
    { alg: 'PS256' }, { kty: 'oct' }, { d: 'private' }, { use: 'enc' }, { key_ops: ['sign'] },
    { e: 'Ag' }, { n: Buffer.alloc(256, 127).toString('base64url') },
    { n: Buffer.alloc(513, 255).toString('base64url') }, { n: `${key.n}=` },
  ].map(fields => [{ ...key, ...fields }])];
  for (const keys of cases) {
    await assert.rejects(verify(good, { jwks: { keys }, consumeJti: () => assert.fail('invalid key reached replay store') }),
      OAuthClientAssertionError);
  }
  const forged = await signed({}, rotated, { kid: key.kid });
  await assert.rejects(verify(forged, { consumeJti: () => assert.fail('invalid signature reached replay store') }),
    { code: 'mcp-invalid-client', message: 'OAuth client assertion could not be verified.' });
});

test('verifies a confidential client with a public P-256 ES256 key and rejects cross-algorithm and invalid curve keys', async () => {
  const confidentialClientId = 'https://claude.example.test/oauth/mcp-oauth-client-metadata/confidential_client';
  const confidentialJwks = 'https://claude.example.test/v1/mcp/jwks';
  const token = await signed({ iss: confidentialClientId, sub: confidentialClientId, aud: issuer }, elliptic,
    { typ: 'client-authentication+jwt' });
  const { alg, crv, kid, kty, use, x, y } = elliptic.jwk;
  const key = { alg, crv, kid, kty, use, x, y };
  const input = { clientId: confidentialClientId, signingAlg: 'ES256', jwks: undefined, jwksUri: confidentialJwks };
  assert.equal(await verify(token, { ...input,
    fetchJwks(url, { refresh }) {
      assert.equal(url, confidentialJwks);
      assert.equal(refresh, false);
      return { keys: [key] };
    },
  }), true);
  await assert.rejects(verify(token, { ...input, signingAlg: 'RS256', fetchJwks: () => assert.fail('unexpected lookup') }),
    OAuthClientAssertionError);

  const zero = Buffer.alloc(32).toString('base64url');
  const cases = [
    { ...original.jwk, kid: key.kid, alg: 'ES256' }, { ...key, alg: 'RS256' }, { ...key, crv: 'P-384' },
    { ...key, d: 'private' }, { ...key, x: 'AQ' }, { ...key, y: `${key.y}=` }, { ...key, x: zero, y: zero },
  ];
  for (const candidate of cases) {
    await assert.rejects(verify(token, { ...input, fetchJwks: () => ({ keys: [candidate] }),
      consumeJti: () => assert.fail('invalid EC key reached replay store'),
    }), OAuthClientAssertionError);
  }
});

test('refreshes only the pinned JWKS for a new key ID and rejects one missing after refresh', async () => {
  const requests = [];
  const remote = {
    jwks: undefined, jwksUri,
    fetchJwks(url, { refresh }) {
      requests.push({ url, refresh });
      return { keys: refresh ? [original.jwk, rotated.jwk] : [original.jwk] };
    },
  };
  assert.equal(await verify(await signed(), remote), true);
  assert.deepEqual(requests.splice(0), [{ url: jwksUri, refresh: false }]);
  assert.equal(await verify(await signed({}, rotated), remote), true);
  const refreshRequests = [{ url: jwksUri, refresh: false }, { url: jwksUri, refresh: true }];
  assert.deepEqual(requests.splice(0), refreshRequests);
  await assert.rejects(verify(await signed({}, rotated, { kid: 'unknown' }), remote), OAuthClientAssertionError);
  assert.deepEqual(requests, refreshRequests);
});

test('delegates all verified uses of a jti to an atomic claim, including concurrent and re-signed assertions', async () => {
  const claimed = new Set();
  const consumeJti = ({ clientId, jti }) => {
    const key = JSON.stringify([clientId, jti]);
    if (claimed.has(key)) return false;
    claimed.add(key);
    return true;
  };
  const [token, resigned] = await Promise.all([signed(), signed({ exp: nowSeconds + 120 })]);
  const concurrent = await Promise.allSettled([verify(token, { consumeJti }), verify(resigned, { consumeJti })]);
  assert.equal(concurrent.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.ok(concurrent.find(({ status }) => status === 'rejected')?.reason instanceof OAuthClientAssertionError);
  await assert.rejects(verify(token, { consumeJti }), OAuthClientAssertionError);
  assert.equal(await verify(await signed({ jti: 'next-assertion' }), { consumeJti }), true);
});

test('checks expiry after key lookup and preserves infrastructure errors for token endpoint handling', async () => {
  const token = await signed();
  let time = now;
  await assert.rejects(verify(token, { jwks: undefined, jwksUri, now: () => time,
    fetchJwks() { time += 100_000; return { keys: [original.jwk] }; },
    consumeJti: () => assert.fail('expired assertion reached replay store'),
  }), OAuthClientAssertionError);

  const unavailable = new Error('test infrastructure error');
  await assert.rejects(verify(token, { jwks: undefined, jwksUri, fetchJwks: () => { throw unavailable; } }),
    error => error === unavailable);
  await assert.rejects(verify(token, { consumeJti: () => { throw unavailable; } }), error => error === unavailable);
});
