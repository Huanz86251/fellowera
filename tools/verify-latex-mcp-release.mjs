import assert from 'node:assert/strict';

const endpoint = new URL(process.argv[2] ?? 'https://api.fellowera.com');
assert.ok(endpoint.protocol === 'https:' && endpoint.href === endpoint.origin + '/', 'Supply an explicit HTTPS API origin.');
const api = endpoint.origin;
const resource = api + '/mcp';
const protectedPath = '/.well-known/oauth-protected-resource';
const issuerPath = '/.well-known/oauth-authorization-server';
const evidence = [];

async function check(path, expected, options = {}) {
  const response = await fetch(api + path, {
    redirect: 'manual', signal: AbortSignal.timeout(12_000), ...options,
  });
  assert.equal(response.status, expected, `${options.method ?? 'GET'} ${path}`);
  evidence.push({ method: options.method ?? 'GET', path, status: response.status });
  return response;
}

async function metadata(path) {
  const response = await check(path, 200);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json(?:;|$)/iu, path);
  return response.json();
}

const [scoped, root, issuer] = await Promise.all([
  metadata(protectedPath + '/mcp'), metadata(protectedPath), metadata(issuerPath),
]);
assert.deepEqual(root, scoped, 'Both discovery paths must describe the same protected resource.');
assert.equal(scoped.resource, resource);
assert.deepEqual(scoped.authorization_servers, [api]);
assert.ok(scoped.bearer_methods_supported.includes('header'));
assert.ok(scoped.scopes_supported.length);
assert.equal(issuer.issuer, api);
assert.equal(issuer.authorization_endpoint, api + '/oauth/authorize');
assert.equal(issuer.token_endpoint, api + '/oauth/token');
assert.equal(issuer.client_id_metadata_document_supported, true);
assert.equal(issuer.authorization_response_iss_parameter_supported, true);
assert.ok(issuer.response_types_supported.includes('code'));
assert.ok(issuer.code_challenge_methods_supported.includes('S256'));
assert.ok(issuer.grant_types_supported.includes('authorization_code'));
assert.ok(issuer.grant_types_supported.includes('refresh_token'));
assert.ok(issuer.token_endpoint_auth_methods_supported.includes('none'));
assert.ok(issuer.token_endpoint_auth_methods_supported.includes('private_key_jwt'));
assert.ok(issuer.token_endpoint_auth_signing_alg_values_supported.includes('RS256'));
assert.ok(issuer.token_endpoint_auth_signing_alg_values_supported.includes('ES256'));
assert.deepEqual(issuer.scopes_supported, scoped.scopes_supported);

const initialize = {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
  body: JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: {
      protocolVersion: '2025-11-25', capabilities: {},
      clientInfo: { name: 'FellowEra public availability check', version: '1.0.0' },
    },
  }),
};
const anonymous = await check('/mcp', 401, initialize);
assert.ok(anonymous.headers.get('www-authenticate')?.startsWith('Bearer '));
assert.ok(anonymous.headers.get('www-authenticate')?.includes(`resource_metadata="${api}${protectedPath}/mcp"`));
assert.equal(anonymous.headers.has('set-cookie'), false);
const legacy = await check('/api/latex/mcp', 404, initialize);
assert.equal(legacy.headers.has('www-authenticate'), false);
assert.equal(legacy.headers.has('set-cookie'), false);
const connections = await check('/oauth/connections', 401);
assert.match(connections.headers.get('cache-control') ?? '', /\bno-store\b/iu);
assert.equal(connections.headers.has('set-cookie'), false);

console.log(JSON.stringify({ resource, issuer: issuer.issuer, cimd: true, evidence }, null, 2));
