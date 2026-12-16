import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { normalizeInvitationEmail } from './latex-account-invitations.mjs';

const issuer = 'https://accounts.google.com';
const authorizationEndpoint = `${issuer}/o/oauth2/v2/auth`;
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const keysEndpoint = 'https://www.googleapis.com/oauth2/v3/certs';
const issuerAliases = [issuer, 'accounts.google.com'];
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

function nonblank(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function identityError(code, message) {
  return Object.assign(new Error(message), { code });
}

function allowedRedirectUri(value) {
  if (!nonblank(value)) return false;
  const url = URL.parse(value);
  if (!url || url.username || url.password || value.includes('#')) return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && loopbackHosts.has(url.hostname));
}

// The caller binds and consumes the state, PKCE verifier and nonce in its login session.
export function createLatexGoogleIdentity({ clientId, clientSecret, redirectUri, fetch: request = globalThis.fetch } = {}) {
  if (!nonblank(clientId) || !nonblank(clientSecret) || !allowedRedirectUri(redirectUri) || typeof request !== 'function') {
    throw new TypeError('Google sign-in requires a client ID, secret, and explicit HTTPS or loopback callback URL.');
  }
  const keys = createRemoteJWKSet(new URL(keysEndpoint), { [customFetch]: request });

  return {
    authorizationUrl({ state, nonce, codeChallenge, selectAccount }) {
      if (!nonblank(state) || !nonblank(nonce) || typeof codeChallenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(codeChallenge)) {
        throw new TypeError('Google authorization requires state, nonce, and a PKCE S256 challenge.');
      }
      const url = new URL(authorizationEndpoint);
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid profile email',
        ...(selectAccount === true && { prompt: 'select_account' }),
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      return url.href;
    },

    async exchangeCode({ code, codeVerifier, nonce }) {
      if (!nonblank(code) || !nonblank(nonce) || typeof codeVerifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/u.test(codeVerifier)) {
        throw new TypeError('Google code exchange requires a code, PKCE verifier, and nonce.');
      }
      let token;
      try {
        const response = await request(tokenEndpoint, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: redirectUri,
            code,
            code_verifier: codeVerifier,
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error('Google token endpoint returned an error.');
        token = (await response.json())?.id_token;
      } catch {
        throw identityError('google-token-exchange', 'Google authorization code exchange failed.');
      }

      try {
        const { payload } = await jwtVerify(token, keys, {
          algorithms: ['RS256'],
          issuer: issuerAliases,
          audience: clientId,
          requiredClaims: ['exp', 'iat', 'nonce', 'sub'],
        });
        const singleAudience = Array.isArray(payload.aud)
          ? payload.aud.length === 1 && payload.aud[0] === clientId
          : payload.aud === clientId;
        if (!singleAudience || (payload.azp !== undefined && payload.azp !== clientId) || payload.nonce !== nonce
            || !Number.isFinite(payload.exp) || !Number.isFinite(payload.iat) || !nonblank(payload.sub)) {
          throw new Error('Google ID token claims are invalid.');
        }
        const verifiedEmail = payload.email_verified === true && normalizeInvitationEmail(payload.email);
        const domain = verifiedEmail && verifiedEmail.split('@').at(-1);
        const authoritativeEmail = domain &&
          (domain === 'gmail.com' || (typeof payload.hd === 'string' && payload.hd.toLowerCase() === domain));
        return { issuer, subject: payload.sub, ...(typeof payload.name === 'string' && { displayName: payload.name }),
          ...(verifiedEmail && { verifiedEmail }), ...(authoritativeEmail && { authoritativeEmail: true }) };
      } catch {
        throw identityError('google-id-token-invalid', 'Google identity could not be verified.');
      }
    },
  };
}
