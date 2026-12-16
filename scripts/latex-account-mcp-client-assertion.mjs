import { decodeProtectedHeader, importJWK, jwtVerify } from 'jose';

export const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
export const CLIENT_ASSERTION_ALGORITHMS = Object.freeze(['RS256', 'ES256']);

const explicitAssertionType = 'client-authentication+jwt';
const maxAssertionLength = 4096;
const maxJwksKeys = 32;
const maxLifetimeSeconds = 300;
const clockSkewSeconds = 30;
const externalHeaderParameters = ['jku', 'jwk', 'x5u', 'x5c', 'crit', 'b64'];
const privateKeyParameters = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'];

export class OAuthClientAssertionError extends Error {
  constructor(stage = 'assertion-format') {
    super('OAuth client assertion could not be verified.');
    this.name = 'OAuthClientAssertionError';
    this.code = 'mcp-invalid-client';
    this.oauthStage = stage;
  }
}

function invalidAssertion(stage) {
  throw new OAuthClientAssertionError(stage);
}

function identifier(value, maxLength) {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength && !/[^\x21-\x7e]/u.test(value);
}

function httpsUrl(value) {
  const url = typeof value === 'string' && URL.parse(value);
  return url?.protocol === 'https:' && !url.username && !url.password && !value.includes('#');
}

function base64UrlBytes(value, maxBytes) {
  if (typeof value !== 'string' || !value.length || value.length > Math.ceil(maxBytes * 4 / 3)) return null;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.toString('base64url') === value ? bytes : null;
}

function assertionHeader(assertion, signingAlg) {
  if (typeof assertion !== 'string' || assertion.length > maxAssertionLength) invalidAssertion();
  const parts = assertion.split('.');
  if (parts.length !== 3 || parts.some(part => !base64UrlBytes(part, maxAssertionLength))) invalidAssertion();

  let header;
  try { header = decodeProtectedHeader(assertion); }
  catch { invalidAssertion(); }
  const { alg, kid, typ } = header;
  const type = typeof typ === 'string' ? typ.toLowerCase().replace(/^application\//u, '') : typ;
  if (!CLIENT_ASSERTION_ALGORITHMS.includes(alg) || (signingAlg != null && signingAlg !== alg) || !identifier(kid, 128) ||
      (type !== undefined && type !== 'jwt' && type !== explicitAssertionType) ||
      externalHeaderParameters.some(parameter => Object.hasOwn(header, parameter))) invalidAssertion();
  return { alg, kid, issuerOnly: type === explicitAssertionType };
}

function findKey(jwks, kid) {
  if (!Array.isArray(jwks?.keys) || jwks.keys.length > maxJwksKeys) invalidAssertion('assertion-key');
  const matches = jwks.keys.filter(key => key?.kid === kid);
  if (matches.length > 1) invalidAssertion('assertion-key');
  return matches[0];
}

function publicRsaJwk(key) {
  const modulus = base64UrlBytes(key.n, 512);
  const exponent = base64UrlBytes(key.e, 4);
  if (key.kty !== 'RSA' || !modulus?.[0] || modulus.length < 256 || (modulus.length === 256 && modulus[0] < 128) ||
      !(modulus.at(-1) & 1) || !exponent?.[0] || (exponent.length === 1 && exponent[0] < 3) || !(exponent.at(-1) & 1)) {
    invalidAssertion('assertion-key');
  }
  return { kty: 'RSA', n: key.n, e: key.e };
}

function publicP256Jwk(key) {
  const { kty, crv, x, y } = key;
  if (kty !== 'EC' || crv !== 'P-256' || base64UrlBytes(x, 32)?.length !== 32 || base64UrlBytes(y, 32)?.length !== 32) {
    invalidAssertion('assertion-key');
  }
  return { kty, crv, x, y };
}

function publicSigningJwk(key, alg) {
  if (!key || (key.alg !== undefined && key.alg !== alg) ||
      (key.use !== undefined && key.use !== 'sig') || privateKeyParameters.some(parameter => Object.hasOwn(key, parameter)) ||
      (key.key_ops !== undefined && (!Array.isArray(key.key_ops) || key.key_ops.length !== 1 || key.key_ops[0] !== 'verify'))) {
    invalidAssertion('assertion-key');
  }
  return alg === 'ES256' ? publicP256Jwk(key) : publicRsaJwk(key);
}

function replayExpiry({ aud, exp, iat, nbf, jti }, nowMs) {
  const now = nowMs / 1000;
  const latest = now + clockSkewSeconds;
  const earliest = now - maxLifetimeSeconds - clockSkewSeconds;
  const expiresAt = Math.ceil((exp + clockSkewSeconds) * 1000);
  if (Array.isArray(aud) && aud.length !== 1) invalidAssertion('assertion-audience');
  if (!identifier(jti, 256)) invalidAssertion('assertion-id');
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= nowMs || exp > latest + maxLifetimeSeconds ||
      (iat !== undefined && (!Number.isFinite(iat) || iat < earliest || iat > latest || exp <= iat || exp - iat > maxLifetimeSeconds)) ||
      (nbf !== undefined && (!Number.isFinite(nbf) || nbf >= exp))) invalidAssertion('assertion-lifetime');
  return expiresAt;
}

// The caller supplies the pinned CIMD key source and atomically claims each verified jti in durable storage.
export async function verifyClientAssertion({ assertion, clientId, issuer, tokenEndpoint, signingAlg,
  jwksUri, jwks, fetchJwks, consumeJti, now = Date.now }) {
  if (typeof consumeJti !== 'function' || typeof now !== 'function') {
    throw new TypeError('OAuth client assertion verification requires a replay store and clock.');
  }
  const { alg, kid, issuerOnly } = assertionHeader(assertion, signingAlg);
  const inline = jwks != null;
  const remote = jwksUri != null;
  if (!identifier(clientId, 512) || !httpsUrl(tokenEndpoint) || (issuer != null && !httpsUrl(issuer)) ||
      (issuerOnly && issuer == null) || inline === remote ||
      (remote && (!httpsUrl(jwksUri) || typeof fetchJwks !== 'function'))) invalidAssertion();

  let jwk = findKey(inline ? jwks : await fetchJwks(jwksUri, { refresh: false }), kid);
  if (!jwk && remote) jwk = findKey(await fetchJwks(jwksUri, { refresh: true }), kid);
  const publicJwk = publicSigningJwk(jwk, alg);
  const audience = [];
  if (issuer != null) audience.push(issuer);
  // Explicitly typed assertions use RFC 10070. Legacy clients may use the RFC 7523 token endpoint audience.
  if (!issuerOnly) audience.push(tokenEndpoint);
  const currentDate = new Date(now());
  let payload;
  try {
    const key = await importJWK(publicJwk, alg);
    ({ payload } = await jwtVerify(assertion, key, {
      algorithms: [alg], issuer: clientId, subject: clientId, audience,
      requiredClaims: ['exp', 'jti'], currentDate, clockTolerance: clockSkewSeconds,
    }));
  } catch (error) {
    // Never pass through the JOSE exception. It can include the JWT payload.
    switch (error.claim) {
      case 'aud': return invalidAssertion('assertion-audience');
      case 'iss': case 'sub': return invalidAssertion('assertion-identity');
      case 'jti': return invalidAssertion('assertion-id');
      case 'exp': case 'iat': case 'nbf': return invalidAssertion('assertion-time');
      default: invalidAssertion('assertion-signature');
    }
  }

  const expiresAt = replayExpiry(payload, now());
  if (await consumeJti({ clientId, jti: payload.jti, expiresAt }) !== true) invalidAssertion('assertion-reuse');
  return true;
}
