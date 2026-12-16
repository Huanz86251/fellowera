import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createLatexGoogleIdentity } from '../../scripts/latex-google-identity.mjs';

const issuer = 'https://accounts.google.com';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const keysEndpoint = 'https://www.googleapis.com/oauth2/v3/certs';
const clientId = 'synthetic-client.apps.googleusercontent.com';
const clientSecret = 'synthetic-test-client-secret';
const redirectUri = 'https://latex.example.test/api/latex/auth/callback?registered=a%2Fb';
const codeVerifier = 'synthetic-pkce-verifier-' + 'v'.repeat(32);
const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
const login = { code: 'synthetic/code+one-time', codeVerifier, nonce: 'synthetic-nonce' };
const subject = '001AbC-opaque-account';

const signingKeys = await generateKeyPair('RS256');
const kid = 'synthetic-provider-key';
const jwk = { ...await exportJWK(signingKeys.publicKey), kid, alg: 'RS256', use: 'sig' };

function signedToken(claims = {}, privateKey = signingKeys.privateKey) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    iss: issuer, aud: clientId, sub: subject, iat: now, exp: now + 3600,
    nonce: login.nonce, email: 'fixture@example.test', ...claims,
  }).setProtectedHeader({ alg: 'RS256', kid }).sign(privateKey);
}

function provider({ token, tokenResponse, keyResponse } = {}) {
  const requests = [];
  const identity = createLatexGoogleIdentity({
    clientId, clientSecret, redirectUri,
    async fetch(url, options) {
      requests.push({ url: String(url), options });
      if (String(url) === tokenEndpoint) {
        return tokenResponse?.() ?? Response.json({
          id_token: token, access_token: 'fixture-access-token', refresh_token: 'fixture-refresh-token',
        });
      }
      if (String(url) === keysEndpoint) return keyResponse?.() ?? Response.json({ keys: [jwk] });
      assert.fail('Unexpected provider endpoint');
    },
  });
  return { identity, requests };
}

test('Google authorization uses the documented identity scopes, explicit callback and PKCE S256', () => {
  const { identity, requests } = provider();
  const state = 'opaque state/+';
  const input = { state, nonce: login.nonce, codeChallenge };
  const expected = {
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid profile email',
    state,
    nonce: login.nonce,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  };
  for (const selectAccount of [undefined, false, 'true', true]) {
    const url = new URL(identity.authorizationUrl({ ...input, selectAccount }));
    assert.equal(url.origin + url.pathname, `${issuer}/o/oauth2/v2/auth`);
    assert.deepEqual(Object.fromEntries(url.searchParams), { ...expected, ...(selectAccount === true && { prompt: 'select_account' }) });
  }
  assert.throws(() => identity.authorizationUrl({ ...input, codeChallenge: 'not-S256' }), TypeError);
  assert.deepEqual(requests, []);
});

test('the registered callback is explicit and permits HTTP on loopback only', () => {
  for (const value of [undefined, '/api/latex/auth/callback', 'http://latex.example.test/callback',
    'https://user@latex.example.test/callback', 'https://latex.example.test/callback#fragment']) {
    assert.throws(() => createLatexGoogleIdentity({ clientId, clientSecret, redirectUri: value }), TypeError);
  }
  const loopback = 'http://127.0.0.1:9810/api/latex/auth/callback';
  const identity = createLatexGoogleIdentity({ clientId, clientSecret, redirectUri: loopback });
  assert.equal(new URL(identity.authorizationUrl({ state: 'state', nonce: 'nonce', codeChallenge }))
    .searchParams.get('redirect_uri'), loopback);
});

test('the code exchange posts the bound verifier and returns only the canonical issuer and original subject', async () => {
  const tokens = [await signedToken(), await signedToken({ iss: 'accounts.google.com', aud: [clientId], azp: clientId })];
  const { identity, requests } = provider({ tokenResponse: () => Response.json({
    id_token: tokens.shift(), access_token: 'fixture-access', refresh_token: 'fixture-refresh',
  }) });
  assert.deepEqual(await identity.exchangeCode(login), { issuer, subject });
  assert.deepEqual(await identity.exchangeCode(login), { issuer, subject });
  assert.deepEqual(requests.map(({ url, options }) => [url, options.method]), [
    [tokenEndpoint, 'POST'], [keysEndpoint, 'GET'], [tokenEndpoint, 'POST'],
  ]);
  const { options } = requests[0];
  assert.equal(options.redirect, 'error');
  assert.equal(new Headers(options.headers).get('content-type'), 'application/x-www-form-urlencoded');
  assert.deepEqual(Object.fromEntries(options.body), {
    grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret,
    redirect_uri: redirectUri, code: login.code, code_verifier: codeVerifier,
  });
  await assert.rejects(identity.exchangeCode({ ...login, codeVerifier: 'too-short' }), TypeError);
  assert.equal(requests.length, 3);
});

test('a verified ID token can supply a display name without exposing its other profile claims', async () => {
  const displayName = 'Núria Chen';
  const { identity } = provider({ token: await signedToken({ name: displayName, picture: 'https://example.test/profile' }) });
  assert.deepEqual(await identity.exchangeCode(login), { issuer, subject, displayName });
});

test('signed ID tokens require Google issuer, client audience, valid times, nonce and subject', async () => {
  const cases = [
    ['issuer', { iss: 'https://provider.example.test' }],
    ['audience', { aud: 'a-different-client' }],
    ['untrusted co-audience', { aud: [clientId, 'a-different-client'], azp: clientId }],
    ['authorized party', { azp: 'a-different-client' }],
    ['expiry', { exp: 1 }],
    ['missing expiry', { exp: undefined }],
    ['missing issuance time', { iat: undefined }],
    ['nonce', { nonce: 'another-login' }],
    ['missing nonce', { nonce: undefined }],
    ['blank subject', { sub: '' }],
    ['missing subject', { sub: undefined }],
  ];
  for (const [name, claims] of cases) {
    const { identity } = provider({ token: await signedToken(claims) });
    await assert.rejects(identity.exchangeCode(login), { code: 'google-id-token-invalid' }, name);
  }
});

test('Google claims still require a signature from the configured JWKS', async () => {
  const otherKeys = await generateKeyPair('RS256');
  const { identity } = provider({ token: await signedToken({}, otherKeys.privateKey) });
  await assert.rejects(identity.exchangeCode(login), { code: 'google-id-token-invalid' });
});

test('token and key endpoint failures do not follow redirects or expose provider diagnostics', async () => {
  const failed = provider({ tokenResponse: () => Response.json({ error_description: `${clientSecret} ${login.code}` }, { status: 400 }) });
  await assert.rejects(failed.identity.exchangeCode(login), {
    code: 'google-token-exchange', message: 'Google authorization code exchange failed.',
  });
  assert.deepEqual(failed.requests.map(({ url }) => url), [tokenEndpoint]);

  const redirectedToken = provider({ tokenResponse: () => Response.redirect('https://another.example.test/token') });
  await assert.rejects(redirectedToken.identity.exchangeCode(login), { code: 'google-token-exchange' });
  assert.deepEqual(redirectedToken.requests.map(({ url }) => url), [tokenEndpoint]);
  assert.equal(redirectedToken.requests[0].options.redirect, 'error');

  const missing = provider();
  await assert.rejects(missing.identity.exchangeCode(login), { code: 'google-id-token-invalid' });
  assert.deepEqual(missing.requests.map(({ url }) => url), [tokenEndpoint]);

  const redirected = provider({
    token: await signedToken(),
    keyResponse: () => Response.redirect('https://another.example.test/keys'),
  });
  await assert.rejects(redirected.identity.exchangeCode(login), {
    code: 'google-id-token-invalid', message: 'Google identity could not be verified.',
  });
  assert.deepEqual(redirected.requests.map(({ url }) => url), [tokenEndpoint, keysEndpoint]);
  assert.equal(redirected.requests[1].options.redirect, 'manual');
});
