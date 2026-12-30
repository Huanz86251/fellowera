import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { request as requestHttp } from 'node:http';
import { createServer as createHttpsServer, request as requestHttps } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { json as readHttpJson } from 'node:stream/consumers';
import test from 'node:test';
import { requestWebLocale, webLocales } from '../../src/app/web-locales.js';
import projectAppCopy from '../../src/latex/project-app-copy.json' with { type: 'json' };
import { setTimeout as wait } from 'node:timers/promises';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import forge from 'node-forge';
import { WebSocket } from 'ws';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import { latexMcpOAuthApprovalReference } from '../../scripts/latex-account-mcp-authorization.mjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountProjectMemberId } from '../../scripts/latex-account-sessions.mjs';
import { mcpActivityApprovalAccept } from '../../src/latex/accountEndpoint.js';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { readAccountReviewFeed, readMcpActivity as readVerifiedMcpActivity, readMcpReadActivity } from '../../src/latex/accountReview.js';
import { readBrowserCompileDevice, runNextBrowserCompileRequest, setBrowserCompileDevice } from '../../src/latex/browserCompileRequests.js';
import { currentSummaryCapture, currentManualCompilationProof } from '../../src/latex/savedCompilationPreview.js';
import { readAutomaticCompilationActivity, readAutomaticCompilationSettings, reportAutomaticCompilation,
  setAutomaticCompilationSettings } from '../../src/latex/accountAutomaticCompilation.js';
import { mcpWorkspaceTextVisibilityAccept } from '../../src/latex/mcpWorkspaceTextVisibility.js';
import { projectMaps, snapshot } from '../../src/latex/project.js';
import { chineseAcademicFontReference, publicFontVersion } from '../../src/latex/publicFont.js';
import { templateProject, templates as browserTemplates } from '../../src/latex/templates.js';

const siteOrigin = 'https://workbench.project-write.invalid';
const identityOrigin = 'https://identity.project-write.invalid';
const redirectUri = 'https://mcp-client.project-write.invalid/oauth/callback';
const projectPath = '/api/latex/projects';
const sessionCookie = '__Host-strata-latex-session';
const loginCookie = '__Host-strata-latex-login';
const editTool = 'edit_project_files';
const createTool = 'create_project';
const replyTool = 'post_review_reply';
const connectionTool = 'get_connection_info';
const replyScope = 'review:reply';
const createCommentScope = 'review:create-comment';
const permissions = new Map([
  ['review:propose', 'allow_proposals'], ['review:propose-evidence', 'allow_evidence_proposals'],
  ['project:create', 'allow_project_create'], ['project:write', 'allow_project_write'], [replyScope, 'allow_review_replies'],
  [createCommentScope, 'allow_create_comment'], ['review:read-comments', 'allow_comments'], ['history:read', 'allow_history'],
]);
const names = { owner: 'Avery Estuary', editor: 'Robin Channel', viewer: 'Casey Bank' };
const applications = {
  owner: { clientId: 'fixture-codex', name: 'Codex fixture' },
  editor: { clientId: 'fixture-claude', name: 'Claude fixture' },
  viewer: { clientId: 'fixture-observer', name: 'Observer fixture' },
};

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function close(server) {
  if (!server?.listening) return;
  await new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

function tlsFixture() {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = keys.publicKey;
  certificate.serialNumber = '01';
  certificate.setSubject([{ name: 'commonName', value: 'FellowEra project write fixture' }]);
  certificate.setIssuer(certificate.subject.attributes);
  certificate.validity.notBefore = new Date(Date.now() - 60_000);
  certificate.validity.notAfter = new Date(Date.now() + 60 * 60_000);
  certificate.setExtensions([
    { name: 'basicConstraints', cA: true },
    { name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] },
  ]);
  certificate.sign(keys.privateKey, forge.md.sha256.create());
  return { cert: forge.pki.certificateToPem(certificate), key: forge.pki.privateKeyToPem(keys.privateKey) };
}

function issuedCookie(response, name) {
  const header = response.headers.getSetCookie().find(line => line.startsWith(name + '='));
  assert.ok(header, 'The account service should issue ' + name);
  assert.match(header, /; Secure(?:;|$)/u);
  return header.split(';', 1)[0];
}

function hiddenFields(form) {
  return new URLSearchParams([...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/gu)]
    .map(([, name, value]) => [name, value]));
}

const signedHeaders = actor => ({ Cookie: actor.cookie, Origin: siteOrigin, 'X-Strata-Checkpoint-Owner': actor.checkpointOwner });

async function fixture(t, { fileVisibility = false, compileRequestsEnabled = false, readActivityEnabled = false, projectExclusionsEnabled = false,
  inspectGrants = false, trustedPdfRunner, mcpReferenceFetch, maxAutoSaves, maxStoredBytes, now = Date.now } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'fellowera-mcp-project-write-'));
  const databasePath = join(directory, 'accounts.sqlite');
  const clients = [];
  const rooms = [];
  const defaultRoots = getCACertificates('default');
  let accountServer;
  let gateway;
  let db;
  let grantStore;
  t.after(async () => {
    await Promise.allSettled(clients.map(client => client.close()));
    for (const { provider, doc } of rooms) { provider.destroy(); doc.destroy(); }
    accountServer?.closeRooms();
    await close(gateway);
    await close(accountServer);
    grantStore?.close();
    db?.close();
    setDefaultCACertificates(defaultRoots);
    await rm(directory, { recursive: true, force: true });
  });

  const tls = tlsFixture();
  setDefaultCACertificates([...defaultRoots, tls.cert]);
  gateway = createHttpsServer(tls, (request, response) => {
    const upstream = requestHttp({ hostname: '127.0.0.1', port: accountServer.address().port, path: request.url,
      method: request.method, headers: request.headers }, reply => {
      response.writeHead(reply.statusCode, reply.headers);
      reply.pipe(response);
    });
    upstream.on('error', () => response.writeHead(502).end());
    request.pipe(upstream);
  });
  const api = 'https://127.0.0.1:' + await listen(gateway);
  const resource = api + '/mcp';
  const email = subject => `${subject}@project-write.invalid`;
  const openAccount = async (enableProjectExclusions = projectExclusionsEnabled) => {
    accountServer = createLatexAccountServer({ siteOrigin, apiOrigin: api, databasePath, now, maxAutoSaves, maxStoredBytes, enableMcp: true, enableMcpFileVisibility: fileVisibility,
      enableMcpCompileRequests: compileRequestsEnabled, enableMcpReadActivity: readActivityEnabled,
      enableMcpProjectExclusions: enableProjectExclusions, trustedPdfRunner, mcpReferenceFetch,
      mcpOAuthClients: Object.values(applications).map(application => ({ ...application, redirectUris: [redirectUri] })),
      identity: {
        authorizationUrl({ state }) {
          return identityOrigin + '/authorize?' + new URLSearchParams({ state });
        },
        exchangeCode({ code, nonce, codeVerifier }) {
          assert.ok(Object.hasOwn(names, code) && nonce && codeVerifier);
          return { issuer: identityOrigin, subject: code, displayName: names[code], verifiedEmail: email(code) };
        },
      },
    });
    await listen(accountServer);
    db = new DatabaseSync(databasePath, { readOnly: true });
  };
  gateway.on('upgrade', (request, socket, head) => accountServer.emit('upgrade', request, socket, head));
  await openAccount();
  if (compileRequestsEnabled || inspectGrants) {
    const clientIds = Object.values(applications).map(({ clientId }) => clientId);
    grantStore = openLatexCloudStore(databasePath, { now, mcpCompileRequestsEnabled: compileRequestsEnabled, mcpOAuthGrants: {
      resource, clientIds, clientRedirects: clientIds.map(clientId => ({ clientId, redirectUris: [redirectUri] })),
    } });
  }

  function request(path, options = {}) {
    const url = new URL(path, api);
    assert.equal(url.origin, api);
    return fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(6_000), ...options });
  }

  function workspaceAdmission(token, contentLength) {
    return new Promise((resolve, reject) => {
      const request = requestHttps(resource, { method: 'POST', signal: AbortSignal.timeout(6_000), headers: {
        Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Content-Length': contentLength, Expect: '100-continue',
      } }, response => {
        readHttpJson(response).then(body => resolve({ status: response.statusCode, body }), reject);
      });
      request.on('error', reject);
      request.flushHeaders();
    });
  }

  async function login(subject) {
    const begin = await request('/api/latex/auth/login?lang=en');
    assert.equal(begin.status, 303);
    const authorize = new URL(begin.headers.get('location'));
    assert.equal(authorize.origin, identityOrigin);
    const state = authorize.searchParams.get('state');
    assert.ok(state);
    const session = await request('/api/latex/auth/callback?' + new URLSearchParams({ state, code: subject }), {
      headers: { Cookie: issuedCookie(begin, loginCookie) },
    });
    assert.equal(session.status, 303);
    const cookie = issuedCookie(session, sessionCookie);
    const response = await request('/api/latex/auth/session?include=checkpoint-owner', { headers: { Cookie: cookie } });
    assert.equal(response.status, 200);
    const { signedIn, checkpointOwner } = await response.json();
    assert.equal(signedIn, true);
    assert.match(checkpointOwner, /^[A-Za-z0-9_-]{43}$/u);
    const { account_id: accountId } = db.prepare('SELECT account_id FROM latex_account_identities WHERE issuer = ? AND subject = ?')
      .get(identityOrigin, subject);
    return { cookie, checkpointOwner, accountId, displayName: names[subject], email: email(subject), application: applications[subject] };
  }

  async function browserPost(path, actor, fields, status, operationId) {
    const response = await request(path, {
      method: 'POST', body: JSON.stringify(fields), headers: {
        ...signedHeaders(actor), 'Content-Type': 'application/json',
        ...(operationId && { 'Idempotency-Key': operationId }),
      },
    });
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  }

  async function invite(projectId, owner, recipient, role) {
    const { invitation } = await browserPost(`${projectPath}/${projectId}/invitations`, owner,
      { role, email: recipient.email }, 201, 'invite-' + role);
    const accepted = await browserPost('/api/latex/invitations/accept', recipient, { token: invitation.token }, 200);
    assert.equal(accepted.projectId, projectId);
    assert.equal(accepted.role, role);
  }

  async function connect(accessToken, endpoint = resource, transportOptions = {}) {
    const sdk = new Client({ name: 'FellowEra write acceptance', version: '1.0.0' });
    clients.push(sdk);
    await sdk.connect(new StreamableHTTPClientTransport(new URL(endpoint, api), {
      requestInit: { headers: { Authorization: 'Bearer ' + accessToken } }, ...transportOptions,
    }));
    return sdk;
  }

  async function approve(actor, projectId, scopes, replaceGrantId) {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(24).toString('base64url');
    const baseScopes = ['review:read', 'offline_access'];
    const binding = { client_id: actor.application.clientId, resource, redirect_uri: redirectUri };
    const start = await request('/oauth/authorize?' + new URLSearchParams({ ...binding, state, response_type: 'code',
      scope: baseScopes.join(' '), code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }));
    assert.equal(start.status, 303);
    const offer = await request(start.headers.get('location'), { headers: { Cookie: actor.cookie } });
    assert.equal(offer.status, 200);
    const form = (await offer.text()).match(/<form id="mcp-project-consent"[\s\S]*?<\/form>/u)?.[0];
    assert.ok(form);
    const fields = hiddenFields(form);
    assert.ok(fields.get('confirmation'));
    fields.set('decision', 'approve');
    fields.set('project_scope', projectId ? 'selected' : 'all');
    if (projectId) fields.append('project_id', projectId);
    if (replaceGrantId) {
      const picker = form.match(/<select name="replace_grant_id"[\s\S]*?<\/select>/u)?.[0];
      assert.ok(picker?.includes(`value="${replaceGrantId}"`), 'The same app should offer the selected existing approval');
      fields.set('replace_grant_id', replaceGrantId);
    }
    for (const scope of scopes) {
      const name = permissions.get(scope);
      const checkbox = [...form.matchAll(/<input\b[^>]*>/gu)].map(([tag]) => tag)
        .find(tag => tag.includes(`name="${name}"`));
      assert.ok(checkbox, 'Consent should offer ' + scope);
      assert.match(checkbox, /type="checkbox"/u);
      if (scope === 'history:read') assert.doesNotMatch(checkbox, /\bchecked\b/u);
      else assert.match(checkbox, /\bchecked\b/u, scope + ' should be enabled on the fresh consent offer');
      fields.set(name, '1');
    }
    const approved = await request('/oauth/authorize', { method: 'POST', headers: { Cookie: actor.cookie, Origin: api }, body: fields });
    assert.equal(approved.status, 303, await approved.text());
    const target = new URL(approved.headers.get('location'));
    assert.equal(target.origin + target.pathname, redirectUri);
    assert.equal(target.searchParams.get('iss'), api);
    assert.equal(target.searchParams.get('state'), state);
    const code = target.searchParams.get('code');
    assert.ok(code);
    const exchange = (codeVerifier = verifier) => request('/oauth/token', { method: 'POST', body: new URLSearchParams({ ...binding,
      grant_type: 'authorization_code', code, code_verifier: codeVerifier }) });
    return { exchange, async connect() {
      const exchanged = await exchange();
      assert.equal(exchanged.status, 200);
      const tokens = await exchanged.json();
      assert.deepEqual(tokens.scope.split(' ').sort(), [...baseScopes, ...scopes].sort());
      return { sdk: await connect(tokens.access_token), tokens };
    } };
  }

  async function authorize(actor, projectId, ...scopes) {
    return (await approve(actor, projectId, scopes)).connect();
  }

  async function personalToken(actor, projectId, label, ...scopes) {
    const opened = await request('/oauth/connections?view=tokens&locale=en', { headers: { Cookie: actor.cookie } });
    assert.equal(opened.status, 200);
    const forms = [...(await opened.text()).matchAll(/<form\b[\s\S]*?<\/form>/gu)].map(([form]) => hiddenFields(form));
    const fields = forms.find(values => values.get('action') === 'create-token');
    assert.ok(fields);
    fields.set('name', label);
    fields.set('days', '7');
    fields.set('project_scope', projectId ? 'selected' : 'all');
    if (projectId) fields.append('project_id', projectId);
    for (const scope of scopes) fields.append('permission', scope);
    const issued = await request('/oauth/connections', { method: 'POST', headers: { Cookie: actor.cookie, Origin: api }, body: fields });
    assert.equal(issued.status, 201);
    const token = (await issued.text()).match(/id="issued-token"[^>]+ value="([^"]+)"/u)?.[1];
    assert.ok(token);
    return connect(token);
  }

  async function revoke(actor) {
    const settings = await request('/oauth/connections?locale=en', { headers: { Cookie: actor.cookie } });
    assert.equal(settings.status, 200);
    const forms = [...(await settings.text()).matchAll(/<form\b[\s\S]*?<\/form>/gu)].map(([form]) => hiddenFields(form));
    const matching = forms.filter(fields => fields.get('action') === 'revoke-connection');
    assert.equal(matching.length, 1);
    const [fields] = matching;
    const revoked = await request('/oauth/connections', { method: 'POST', headers: { Cookie: actor.cookie, Origin: api }, body: fields });
    assert.equal(revoked.status, 303);
  }

  async function readSaved(actor, projectId, revision) {
    const response = await request(`${projectPath}/${projectId}/snapshot`, { headers: { Cookie: actor.cookie,
      Origin: siteOrigin, 'X-Strata-Expected-Revision': String(revision) } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-strata-project-revision'), String(revision));
    assert.equal(response.headers.get('content-type'), 'application/vnd.strata.yjs-update');
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, new Uint8Array(await response.arrayBuffer()));
      return snapshot(doc);
    } finally { doc.destroy(); }
  }

  async function openRoom(actor, projectId) {
    const control = new EventEmitter();
    const receive = async type => (await once(control, type, { signal: AbortSignal.timeout(6_000) }))[0];
    class SignedSocket extends WebSocket {
      constructor(url, protocols) {
        super(url, protocols, { ca: tls.cert, headers: { Origin: siteOrigin, Cookie: actor.cookie } });
      }
      get onmessage() { return super.onmessage; }
      set onmessage(listener) {
        super.onmessage = listener && (event => {
          if (typeof event.data !== 'string') { listener(event); return; }
          const message = JSON.parse(event.data);
          const name = message.type === 'proposal-saved' ? `${message.type}:${message.revision}` : message.type;
          control.emit(name, message);
        });
      }
    }
    const doc = new Y.Doc();
    const provider = new WebsocketProvider(api.replace(/^https:/u, 'wss:') + '/api/latex/rooms', projectId, doc,
      { connect: false, disableBc: true, WebSocketPolyfill: SignedSocket });
    rooms.push({ provider, doc });
    provider.once('sync', synced => control.emit('synced', synced));
    const synced = receive('synced');
    provider.connect();
    assert.equal(await synced, true);
    const ready = receive('checkpoint-ready');
    provider.ws.send(Buffer.from('Strata/checkpoint-v1'));
    return { doc, ready: await ready, nextSave: revision => receive('proposal-saved:' + revision),
      nextReview: () => receive('review-updated') };
  }

  async function reopenAccount({ projectExclusionsEnabled: enabled } = {}) {
    accountServer.closeRooms();
    await close(accountServer);
    db.close();
    await openAccount(enabled);
  }

  return { get db() { return db; }, databasePath, resource, request, login, browserPost, invite, connect, authorize, approve, personalToken,
    revoke, readSaved, openRoom, workspaceAdmission, reopenAccount,
    mcpGrants: grantStore?.mcpOAuthGrants, compileQueue: grantStore?.mcpCompileRequests,
    compileGrantId: token => grantStore.mcpOAuthGrants.authorization.authenticate(token, resource)?.grantId };
}

const call = (sdk, name, args = {}) => sdk.callTool({ name, arguments: args });
const toolNames = async sdk => (await sdk.listTools()).tools.map(({ name }) => name);

function success(result) {
  assert.equal(result.isError === true, false, result.content[0]?.text);
  assert.ok(result.structuredContent);
  return result.structuredContent;
}

function failure(result, error) {
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent?.error, error, result.content[0]?.text);
  return result.structuredContent;
}

test('serves a separately approved trusted PDF page and discards work across withdrawal', { timeout: 40_000 }, async t => {
  const runtimeDirectory = process.env.STRATA_TEST_TRUSTED_PDF_RUNTIME;
  const compilerWorkerPath = process.env.STRATA_TEST_TRUSTED_PDF_WORKER;
  assert.equal(Boolean(runtimeDirectory), Boolean(compilerWorkerPath));
  const source = runtimeDirectory ? String.raw`\documentclass{article}
\pagestyle{empty}
\setlength{\textwidth}{225pt}
\begin{document}
\raggedright
\noindent The first section describes the quiet shore and the sandy inlet. The field team counted birds and wrote each count beside its local time. The record preserves all three notes.
\par\medskip\noindent End of the first visible section.
\newpage
\noindent The second section describes the clear water and the wind. Each person read the meter and checked the mark before walking inland. The group kept the new record.
\par\medskip\noindent End of the second visible section.
\end{document}
` : '\\documentclass{article}\n\\pagestyle{empty}\n\\begin{document}\n' +
    '\\noindent Page one.\n\\newpage\n\\noindent Page two.\n\\end{document}\n';
  const nativeRunner = runtimeDirectory && (await import('../../scripts/latex-trusted-pdf-runner.mjs')).createTrustedPdfRunner({
    runtimeDirectory, compilerWorkerPath, dependencyDirectory: fileURLToPath(new URL('../../node_modules', import.meta.url)),
    fixtureOnlyAllowMissingCgroup: true,
  });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNUyotgYGBgYmBgYGBgAAAK1ADs7+jV5AAAAABJRU5ErkJggg==', 'base64');
  const digest = input => createHash('sha256').update(input).digest('hex');
  const pdfSha256 = digest('Synthetic PDF digest for the isolated authorization fixture');
  const box = { x: 0.1, y: 0.2, width: 0.3, height: 0.2 };
  const builds = new EventEmitter();
  const firstBuild = Promise.withResolvers();
  const secondBuild = Promise.withResolvers();
  const lastProjection = Promise.withResolvers();
  t.after(() => {
    firstBuild.resolve();
    secondBuild.resolve();
    lastProjection.resolve();
  });
  let compileCount = 0;
  let projectionCount = 0;
  const artifactAttempts = new WeakMap();
  const runner = {
    async compile(input, options) {
      const attempt = ++compileCount;
      const { files, ...attestation } = input;
      assert.deepEqual(files, [{ path: 'main.tex', bytes: Buffer.from(source), sha256: digest(source), approved: true }]);
      const manifestSha256 = digest(JSON.stringify([{ path: 'main.tex', sha256: digest(source), bytes: Buffer.byteLength(source) }]));
      const gate = attempt === 1 ? firstBuild : secondBuild;
      builds.emit('compile', { attempt, attestation });
      const artifact = nativeRunner ? await nativeRunner.compile(input, options) :
        { pageCount: 2, byteLength: 800, pdfSha256, attestation: { ...attestation, manifestSha256, pdfSha256 } };
      artifactAttempts.set(artifact, attempt);
      await gate.promise;
      return artifact;
    },
    async projectPage(artifact, options) {
      assert.equal(artifactAttempts.get(artifact), 2, 'The first build crossed a withdrawal');
      assert.equal(options.page, 2);
      const projected = nativeRunner ? await nativeRunner.projectPage(artifact, options) : {
        page: 2, pageCount: 2, width: 2, height: 2, png, pngSha256: digest(png), pdfSha256, source: 'pdf-text-layer',
        runs: [{ text: 'Page two.', box }],
      };
      if (++projectionCount === 2) {
        builds.emit('project');
        await lastProjection.promise;
      }
      return projected;
    },
  };
  const f = await fixture(t, { compileRequestsEnabled: true, trustedPdfRunner: runner });
  const [owner, editor] = await Promise.all(['owner', 'editor'].map(f.login));
  const broad = await f.authorize(owner, null, 'project:create');
  const { projectId } = success(await call(broad.sdk, createTool, { title: 'Trusted page fixture', operationId: 'create-trusted-page',
    template: { kind: 'files', main: 'main.tex', engine: 'pdflatex', files: [{ path: 'main.tex', text: source }] } }));
  await f.invite(projectId, owner, editor, 'editor');
  const [selected, sibling, invited] = await Promise.all([
    f.authorize(owner, projectId), f.authorize(owner, projectId), f.authorize(editor, projectId),
  ]);
  const grantId = f.compileGrantId(selected.tokens.access_token);
  const tool = 'get_pdf_page';
  const selection = { projectId, revision: 1, page: 2 };
  const page = () => call(selected.sdk, tool, selection);
  const hasPageTool = async sdk => (await toolNames(sdk)).includes(tool);
  assert.equal(await hasPageTool(selected.sdk), false);
  const browserPath = `${projectPath}/${projectId}/browser-compilations`;
  await f.browserPost(browserPath + '/approval', owner, { grantId, enabled: true }, 200);
  assert.equal(await hasPageTool(selected.sdk), false, 'Browser compilation alone does not authorize PDF pages');

  async function approvalForm(action, actor = owner) {
    const response = await f.request('/oauth/connections?' + new URLSearchParams({ project_id: projectId, locale: 'en' }),
      { headers: { Cookie: actor.cookie } });
    const html = await response.text();
    const form = [...html.matchAll(/<form\b[\s\S]*?<\/form>/gu)].map(([value]) => hiddenFields(value))
      .find(value => value.get('action') === action && value.get('grant_id') === grantId);
    return { form, origin: new URL(response.url).origin, html };
  }
  async function changeApproval(action, actor = owner, status = 303) {
    const { form, origin, html } = await approvalForm(action);
    assert.ok(form);
    assert.match(html, /PDF pages for this AI connection/u);
    const body = new URLSearchParams(form);
    body.set('confirmation', actor.checkpointOwner);
    const response = await submitApproval(actor, { body, origin });
    assert.equal(response.status, status);
    return { body, origin };
  }
  function submitApproval(actor, { body, origin }) {
    return f.request('/oauth/connections', { method: 'POST', headers: { Cookie: actor.cookie, Origin: origin }, body });
  }
  await changeApproval('approve-trusted-pdf', editor, 403);
  const originalForm = await changeApproval('approve-trusted-pdf');
  assert.equal(await hasPageTool(selected.sdk), true);
  for (const connection of [broad, sibling, invited]) assert.equal(await hasPageTool(connection.sdk), false);
  assert.equal(failure(await call(selected.sdk, tool, { ...selection, revision: 2 }), 'revision-conflict').currentRevision, 1);
  assert.deepEqual(success(await page()), { projectId, revision: 1, status: 'compile-required',
    next: { tool: 'request_compile', arguments: { projectId, expectedRevision: 1 } } });

  const request = success(await call(selected.sdk, 'request_compile', { projectId, expectedRevision: 1 }));
  assert.equal(success(await page()).status, 'compile-required');
  const { ready } = await f.openRoom(owner, projectId);
  const proof = { roomEpoch: ready.roomEpoch, revision: ready.revision, savedDigest: ready.savedDigest, leaseNonce: 'w'.repeat(43) };
  await f.browserPost(browserPath + '/device', owner, { roomEpoch: ready.roomEpoch, enabled: true }, 200);
  assert.equal((await f.browserPost(browserPath + '/claim', owner, proof, 200)).compilation.requestId, request.requestId);
  const result = (await f.browserPost(browserPath + '/result', owner, { ...proof, requestId: request.requestId,
    outcome: 'compiled', pageCount: 2 }, 200)).compilation;
  assert.equal(result.pageCount, 2);
  assert.equal(compileCount, 0, 'No native rebuild starts until an approved reader requests a page');

  const first = once(builds, 'compile', { signal: AbortSignal.timeout(5000) });
  assert.equal(success(await page()).status, 'pending');
  const [build] = await first;
  assert.equal(build.attempt, 1);
  assert.equal(build.attestation.snapshotSha256, ready.savedDigest);
  assert.equal(build.attestation.requestId, request.requestId);
  assert.equal(success(await page()).status, 'pending');
  assert.equal(compileCount, 1);
  await changeApproval('withdraw-trusted-pdf');
  const staleForm = await submitApproval(owner, originalForm);
  assert.equal(staleForm.status, 409);
  assert.match(await staleForm.text(), /PDF page access changed while this page was open/u);
  assert.equal(await hasPageTool(selected.sdk), false);
  await changeApproval('approve-trusted-pdf');
  assert.equal(success(await call(selected.sdk, 'request_compile', { projectId, expectedRevision: 1 })).requestId, request.requestId);
  firstBuild.resolve();
  const second = once(builds, 'compile', { signal: AbortSignal.timeout(5000) });
  for (let retries = 0; retries < 100 && compileCount < 2; retries += 1) {
    assert.equal(success(await page()).status, 'pending');
    if (compileCount < 2) await wait(40);
  }
  assert.equal((await second)[0].attempt, 2);
  secondBuild.resolve();

  let readyPage = await page();
  for (let retries = 0; retries < 100 && success(readyPage).status === 'pending'; retries += 1) {
    await wait(40);
    readyPage = await page();
  }
  const { width, height, text, ...receipt } = success(readyPage);
  assert.deepEqual(receipt, { projectId, revision: 1, status: 'ready', provenance: 'trusted-saved-compile',
    page: 2, pageCount: 2, source: 'pdf-text-layer' });
  if (nativeRunner) {
    assert.deepEqual(text.map(run => run.text), [
      'The second section describes the clear water and',
      'the wind. Each person read the meter and checked',
      'the mark before walking inland. The group kept',
      'the new record.',
      'End of the second visible section.',
    ]);
    for (let index = 1; index < text.length; index++) {
      const previous = text[index - 1].box;
      assert.ok(previous.y + previous.height < text[index].box.y);
    }
    assert.equal(Math.max(width, height), 1200);
    assert.equal(readyPage.content.length, 1);
    assert.equal(readyPage.content[0].mimeType, 'image/png');
    assert.ok(Buffer.from(readyPage.content[0].data, 'base64').length > 100);
    t.diagnostic(`Native page ${width}×${height}, PNG SHA-256 ${digest(Buffer.from(readyPage.content[0].data, 'base64'))}`);
  } else {
    assert.deepEqual({ width, height, text }, { width: 2, height: 2, text: [{ text: 'Page two.', box }] });
    assert.deepEqual(readyPage.content, [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }]);
  }
  assert.deepEqual(success(await call(selected.sdk, 'get_compile', { projectId })), result);
  assert.doesNotMatch(JSON.stringify(readyPage), /main\.tex|Page one|The first section|snapshot|manifest|browserEpoch|pdfEpoch/u);

  const projecting = once(builds, 'project', { signal: AbortSignal.timeout(5000) });
  const pending = page();
  await projecting;
  await changeApproval('withdraw-trusted-pdf');
  await changeApproval('approve-trusted-pdf');
  lastProjection.resolve();
  const denied = await pending;
  failure(denied, 'access-denied');
  assert.equal(denied.content.some(item => item.type === 'image'), false);
  assert.doesNotMatch(JSON.stringify(denied), /Page two\.|The second section/u);
  await f.browserPost(browserPath + '/approval', owner, { grantId, enabled: false }, 200);
  await f.browserPost(browserPath + '/approval', owner, { grantId, enabled: true }, 200);
  assert.equal((await submitApproval(owner, originalForm)).status, 409, 'The old form cannot replace an earlier browser approval');
  assert.equal(await hasPageTool(selected.sdk), false);
});

test('binds a browser reply to the audience chosen before writing', { timeout: 25_000 }, async t => {
  const f = await fixture(t);
  const owner = await f.login('owner');
  const editor = await f.login('editor');
  const { sdk } = await f.authorize(owner, null, 'project:create');
  const main = 'main.tex';
  const quote = 'Verify the field measurements.';
  const text = '\\documentclass{article}\n\\begin{document}\n' + quote + '\n\\end{document}\n';
  const { projectId } = success(await call(sdk, createTool, { title: 'Field measurements', operationId: 'audience-project',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text }] } }));
  await f.invite(projectId, owner, editor, 'editor');
  const path = `${projectPath}/${projectId}/review`;
  const legacyFeed = await f.request(path + '?after=0', { headers: signedHeaders(editor) });
  assert.equal(legacyFeed.status, 200);
  assert.equal((await legacyFeed.json()).aiCompileActivity, undefined);
  const activityDisabled = await f.request(path + '?view=ai-activity', { headers: signedHeaders(editor) });
  assert.equal(activityDisabled.status, 404);
  const from = text.indexOf(quote);
  const thread = await f.browserPost(path, editor, { type: 'thread', revision: 1,
    anchor: { path: main, from, to: from + quote.length, quote }, body: 'Check against the latest worksheet.' }, 201, 'private-thread');
  const reply = body => ({ type: 'reply', threadId: thread.id, body });
  const legacyReply = reply('The new worksheet is ready.');
  const earlier = await f.browserPost(path, editor, legacyReply, 201, 'reply-before-allowing-ai');
  const toggle = (aiAccess, expectedAiAccessEventId, operationId) => f.browserPost(path, owner,
    { type: 'ai-access', threadId: thread.id, aiAccess, expectedAiAccessEventId }, 201, operationId);

  const enabled = await toggle(true, thread.id, 'allow-ai');
  const draft = reply('These measurements still need review.');
  assert.deepEqual(await f.browserPost(path, editor, { ...draft, expectedAiAccessEventId: thread.id }, 409, 'reply-with-stale-audience'),
    { error: 'review-ai-access-conflict', aiAccess: true, aiAccessEventId: enabled.id });
  assert.deepEqual(await f.browserPost(path, editor, draft, 409, 'legacy-reply-with-ai-audience'), { error: 'review-client-update-required' });
  assert.deepEqual(await f.browserPost(path, editor, legacyReply, 200, 'reply-before-allowing-ai'), earlier);
  const confirmedDraft = { ...draft, expectedAiAccessEventId: enabled.id };
  const confirmed = await f.browserPost(path, editor, confirmedDraft, 201, 'reply-with-confirmed-audience');
  assert.equal(confirmed.id, enabled.id + 1);

  const disabled = await toggle(false, enabled.id, 'disable-ai');
  assert.deepEqual(await f.browserPost(path, editor, confirmedDraft, 200, 'reply-with-confirmed-audience'), confirmed);
  assert.deepEqual(await f.browserPost(path, editor, { ...legacyReply, expectedAiAccessEventId: enabled.id }, 409, 'reply-with-earlier-audience'),
    { error: 'review-ai-access-conflict', aiAccess: false, aiAccessEventId: disabled.id });
  const privateReply = await f.browserPost(path, editor, legacyReply, 201, 'legacy-reply-with-private-audience');
  assert.equal(privateReply.id, disabled.id + 1);
});

test('lists built-in templates and saves one exact cloud project through the authorized HTTPS SDK', { timeout: 25_000 }, async t => {
  const f = await fixture(t);
  const owner = await f.login('owner');
  const anonymous = await f.request('/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  assert.equal(anonymous.status, 401);

  const { sdk: reader } = await f.authorize(owner, null);
  const { sdk: creator } = await f.authorize(owner, null, 'project:create');
  const { tools } = await reader.listTools();
  const listing = tools.find(({ name }) => name === 'list_templates');
  assert.equal(listing?.annotations?.readOnlyHint, true);
  assert.equal(listing.annotations.destructiveHint, false);
  assert.ok(!tools.some(({ name }) => name === createTool));
  assert.ok((await toolNames(creator)).includes(createTool));
  assert.ok(!(await toolNames(creator)).includes(editTool));
  const catalog = success(await call(reader, 'list_templates'));
  assert.deepEqual(success(await call(creator, 'list_templates')), catalog);
  const { templates } = catalog;
  assert.equal(templates.length, browserTemplates.length);
  for (const id of ['elsarticle', 'llncs', 'acmart', 'article-ar', 'article-fa', 'article-he', 'article-hi', 'article-bn', 'article-th', 'article-vi']) {
    assert.ok(templates.some(entry => entry.id === id), id);
  }
  assert.equal(new Set(templates.map(({ id }) => id)).size, templates.length);
  assert.deepEqual(templates.map(({ id }) => id).toSorted(), browserTemplates.map(({ id }) => id).toSorted());
  for (const entry of templates) {
    assert.ok(entry.name && entry.category && entry.description);
    assert.ok(['pdflatex', 'lualatex', 'xelatex'].includes(entry.engine));
    assert.ok(entry.files.includes(entry.main));
    assert.equal(typeof entry.canCreate, 'boolean');
  }
  const lua = templates.find(({ id }) => id === 'lua-lab');
  assert.equal(lua?.name, 'Reproducible lab report');
  assert.equal(lua.engine, 'lualatex');
  assert.equal(lua.main, 'main.tex');
  assert.equal(lua.canCreate, true);
  assert.deepEqual(lua.files.toSorted(), ['analysis/mean.lua', 'main.tex']);
  assert.ok(templates.every(({ canCreate, reason }) => canCreate && reason === undefined));
  assert.deepEqual(success(await call(creator, 'list_projects')).projects, []);

  const title = 'Reproducible field measurements';
  const create = { title, operationId: 'native-lua-starter', template: { kind: 'builtin', id: lua.id } };
  assert.equal((await call(reader, createTool, create)).isError, true);
  const saved = success(await call(creator, createTool, create));
  const { projectId } = saved;
  assert.deepEqual({ title: saved.title, role: saved.role, revision: saved.revision }, { title, role: 'owner', revision: 1 });
  assert.equal(saved.replayed, false);
  const projectUrl = new URL(saved.url);
  assert.equal(projectUrl.origin, siteOrigin);
  assert.equal(projectUrl.searchParams.get('project'), projectId);
  assert.deepEqual(success(await call(creator, createTool, create)), { ...saved, replayed: true });
  failure(await call(creator, createTool, { ...create, template: { kind: 'builtin', id: 'paper' } }), 'operation-conflict');
  const expected = templateProject(lua.id, title);
  const catalogIndex = browserTemplates.findIndex(({ id }) => id === lua.id);
  const [retired] = browserTemplates.splice(catalogIndex, 1);
  try {
    assert.deepEqual(success(await call(creator, createTool, create)), { ...saved, replayed: true });
    failure(await call(creator, createTool, { ...create, operationId: 'retired-lua-starter' }), 'invalid-project-template');
  } finally { browserTemplates.splice(catalogIndex, 0, retired); }
  const initial = await f.readSaved(owner, projectId, 1);
  assert.deepEqual(initial, { ...expected, regenerateBibliography: false });
  assert.match(initial.files['main.tex'], /\\directlua\{tex\.sprint\(dofile\("analysis\/mean\.lua"\)\)\}/u);
  assert.match(initial.files['analysis/mean.lua'], /return sum \/ #readings\n$/u);
  const room = await f.openRoom(owner, projectId);
  assert.equal(room.ready.revision, 1);
  assert.equal(room.ready.savedDigest, saved.receipt.digest);
  assert.deepEqual(snapshot(room.doc), initial);

  const { sdk: selected } = await f.authorize(owner, projectId);
  assert.ok(!(await toolNames(selected)).includes(createTool));
  assert.deepEqual(success(await call(selected, 'list_templates')), catalog);
  const created = [saved];
  const { assets } = publicFontVersion(chineseAcademicFontReference);
  for (const id of ['zh', 'zh-indexed-report']) {
    const { engine, files } = templates.find(entry => entry.id === id);
    assert.equal(engine, 'xelatex');
    for (const { path } of assets) assert.ok(files.includes(path));
    const args = { ...create, title: '共享字体 ' + id, operationId: 'create-' + id, template: { kind: 'builtin', id } };
    const project = success(await call(creator, createTool, args));
    assert.equal(project.revision, 1);
    assert.equal(project.replayed, false);
    assert.deepEqual(success(await call(creator, createTool, args)), { ...project, replayed: true });
    const expected = { ...templateProject(id, args.title), regenerateBibliography: false };
    assert.equal(expected.publicFont, chineseAcademicFontReference);
    assert.deepEqual(await f.readSaved(owner, project.projectId, 1), expected);
    const signedRoom = await f.openRoom(owner, project.projectId);
    assert.equal(signedRoom.ready.savedDigest, project.receipt.digest);
    assert.deepEqual(snapshot(signedRoom.doc), expected);
    assert.ok(Y.encodeStateAsUpdate(signedRoom.doc).byteLength < 4096);
    for (const { path } of assets) assert.equal(Object.hasOwn(expected.files, path), false);
    created.push(project);
  }
  failure(await call(creator, createTool, { ...create, operationId: 'create-unknown',
    template: { kind: 'builtin', id: 'no-such-native-template' } }), 'invalid-project-template');
  const projectIds = created.map(project => project.projectId).sort();
  assert.deepEqual(success(await call(creator, 'list_projects')).projects.map(({ id }) => id).sort(), projectIds);
  assert.deepEqual(f.db.prepare('SELECT id FROM latex_projects ORDER BY id').all().map(({ id }) => id), projectIds);
  const receipts = new Map(created.map(project => [project.projectId, project.receipt.digest]));
  assert.deepEqual(f.db.prepare('SELECT project_id, revision, digest FROM latex_snapshots ORDER BY project_id').all()
    .map(row => [row.project_id, row.revision, row.digest]), projectIds.map(id => [id, 1, receipts.get(id)]));
});

test('consented MCP accounts create, share, edit and save one manuscript over HTTPS', { timeout: 25_000 }, async t => {
  const f = await fixture(t);
  const owner = await f.login('owner');
  const editor = await f.login('editor');
  const viewer = await f.login('viewer');
  assert.equal(new Set([owner.accountId, editor.accountId, viewer.accountId]).size, 3);
  const metadata = await f.request('/.well-known/oauth-authorization-server');
  assert.equal(metadata.status, 200);
  const supported = (await metadata.json()).scopes_supported;
  for (const scope of permissions.keys()) assert.ok(supported.includes(scope));

  const { sdk: writer, tokens: ownerTokens } = await f.authorize(owner, null, 'project:create', 'project:write');
  assert.deepEqual(success(await call(writer, 'list_projects')).projects, []);
  const { sdk: readOnly } = await f.authorize(owner, null);
  const readOnlyTools = await toolNames(readOnly);
  assert.ok(readOnlyTools.includes('read'));
  assert.ok(!readOnlyTools.includes(createTool) && !readOnlyTools.includes(editTool));

  const title = 'Estuary observations';
  const main = 'main.tex';
  const chapter = 'sections/sampling.tex';
  const bibliography = 'sources.bib';
  const figure = 'figures/calibration.pdf';
  const pdf = await readFile(new URL('./fixtures/saved-pdf-cm-mixed.pdf', import.meta.url));
  assert.ok(pdf.byteLength > 16_384);
  const baseline = ['\\documentclass{article}', '\\begin{document}', 'The channel 🌊 had twelve preliminary readings.',
    '\\input{sections/sampling}', '\\end{document}', ''].join('\r\n');
  const section = '\\section{Sampling}\nThe team collected samples at three sites.\n';
  const bib = '@article{field, title = {Field methods}, year = {2024}}\n';
  const create = { title, operationId: 'create-estuary', template: { kind: 'files', main, engine: 'lualatex', files: [
    { path: main, text: baseline }, { path: chapter, text: section }, { path: bibliography, text: bib },
  ] } };
  assert.equal((await call(readOnly, createTool, create)).isError, true);
  const created = success(await call(writer, createTool, create));
  const { projectId } = created;
  assert.ok(projectId);
  assert.deepEqual({ title: created.title, role: created.role, revision: created.revision }, { title, role: 'owner', revision: 1 });
  assert.equal(created.replayed, false);
  assert.ok(created.receipt.digest);
  const workbench = new URL(created.url);
  assert.equal(workbench.origin, siteOrigin);
  assert.equal(workbench.searchParams.get('project'), projectId);
  assert.deepEqual(success(await call(writer, createTool, create)), { ...created, replayed: true });
  failure(await call(writer, createTool, { ...create, title: 'Different manuscript' }), 'operation-conflict');
  assert.deepEqual(success(await call(writer, 'list_projects')).projects.map(({ id, role }) => ({ id, role })),
    [{ id: projectId, role: 'owner' }]);

  await f.invite(projectId, owner, editor, 'editor');
  await f.invite(projectId, owner, viewer, 'viewer');
  const { projectId: unrelated } = await f.browserPost(projectPath, viewer, { title: 'Viewer’s separate research' }, 201, 'viewer-own-project');
  const { sdk: collaborator, tokens: editorTokens } = await f.authorize(editor, projectId, 'project:write');
  const { sdk: observer, tokens: viewerTokens } = await f.authorize(viewer, null, 'project:write');
  assert.equal(new Set([ownerTokens, editorTokens, viewerTokens].map(tokens => tokens.access_token)).size, 3);
  assert.deepEqual(success(await call(collaborator, 'list_projects')).projects.map(({ id, role }) => ({ id, role })),
    [{ id: projectId, role: 'editor' }]);
  assert.ok(!(await toolNames(collaborator)).includes(createTool));
  assert.ok((await toolNames(observer)).includes(editTool));
  assert.deepEqual(new Map(success(await call(observer, 'list_projects')).projects.map(({ id, role }) => [id, role])),
    new Map([[projectId, 'viewer'], [unrelated, 'owner']]));
  const initial = await f.readSaved(editor, projectId, 1);
  assert.equal(initial.title, title);
  assert.equal(initial.main, main);
  assert.equal(initial.engine, 'lualatex');
  assert.deepEqual(initial.files, { [main]: baseline, [chapter]: section, [bibliography]: bib });
  const editorRoom = await f.openRoom(editor, projectId);
  assert.equal(editorRoom.ready.revision, 1);
  assert.equal(editorRoom.ready.savedDigest, created.receipt.digest);
  assert.deepEqual(editorRoom.ready.actor, created.actor);

  const replace = (path, oldText, newText) => ({ kind: 'replaceText', path, oldText, newText });
  const upload = {
    projectId, expectedRevision: 1, operationId: 'attach-figure', operations: [
      replace(main, 'twelve preliminary readings', 'twelve retained readings'),
      { kind: 'putFile', path: figure, expectedDigest: null, base64: pdf.toString('base64') },
    ],
  };
  const deniedEdit = { ...upload, operations: [upload.operations[0]] };
  const cached = await readOnly.callTool({ name: editTool, arguments: deniedEdit, _meta: { locale: 'fr-FR' } });
  const missing = failure(cached, 'access-denied');
  assert.equal(missing.limitedBy, 'approval');
  assert.equal(missing.message, projectAppCopy.fr.fixConsent);
  assert.ok(!(await toolNames(readOnly)).includes(editTool));
  const byRole = failure(await call(observer, editTool, deniedEdit), 'access-denied');
  assert.equal(byRole.limitedBy, 'role');
  assert.ok(byRole.message.includes(projectAppCopy.en.personLimit));
  failure(await call(observer, 'list_workspace_files', { projectId }), 'access-denied');
  failure(await call(collaborator, editTool, { ...deniedEdit, projectId: unrelated }), 'access-denied');
  const [savedNotice, attachedResult] = await Promise.all([editorRoom.nextSave(2), call(writer, editTool, upload)]);
  const attached = success(attachedResult);
  assert.equal(attached.currentRevision, 2);
  assert.equal(attached.replayed, false);
  assert.equal(savedNotice.revision, 2);
  assert.equal(savedNotice.digest, attached.receipt.digest);
  assert.deepEqual(savedNotice.actor, attached.actor);
  assert.deepEqual(Buffer.from(snapshot(editorRoom.doc).files[figure]), pdf);
  const repeated = success(await call(writer, editTool, upload));
  assert.equal(repeated.replayed, true);
  assert.deepEqual(repeated.receipt, attached.receipt);
  failure(await call(writer, editTool, { ...upload, operations: upload.operations.slice(0, 1) }), 'operation-conflict');
  const { files: inventory } = success(await call(collaborator, 'list_workspace_files', { projectId, expectedRevision: 2 }));
  assert.deepEqual(inventory.find(({ path }) => path === figure), {
    path: figure, kind: 'binary', byteLength: pdf.byteLength, sha256: createHash('sha256').update(pdf).digest('hex'),
  });
  const rejectedBatch = await call(writer, editTool, { projectId, operationId: 'mismatched-attachment', expectedRevision: 2, operations: [
    replace(main, 'twelve retained readings', 'unconfirmed readings'),
    { ...upload.operations[1], expectedDigest: '0'.repeat(64) },
  ] });
  failure(rejectedBatch, 'project-file-edit-target');
  const uploaded = await f.readSaved(editor, projectId, 2);
  assert.equal(uploaded.files[main], baseline.replace('preliminary', 'retained'));
  assert.ok(uploaded.files[figure] instanceof Uint8Array);
  assert.deepEqual(Buffer.from(uploaded.files[figure]), pdf);

  const ownerRace = { projectId, expectedRevision: 2, operationId: 'specify-channel',
    operations: [replace(main, 'The channel', 'The east channel')] };
  const editorRace = { projectId, expectedRevision: 2, operationId: 'check-sampling',
    operations: [replace(chapter, 'three sites', 'three sites during low tide')] };
  assert.equal(failure(await call(collaborator, editTool, { ...editorRace, expectedRevision: 1 }), 'revision-conflict').currentRevision, 2);
  const concurrent = [{ sdk: writer, request: ownerRace, actor: owner }, { sdk: collaborator, request: editorRace, actor: editor }];
  const [raceNotice, results] = await Promise.all([editorRoom.nextSave(3),
    Promise.all(concurrent.map(({ sdk, request }) => call(sdk, editTool, request)))]);
  const committedIndex = results.findIndex(result => result.isError !== true);
  assert.ok(committedIndex >= 0);
  const committed = concurrent[committedIndex];
  const competing = concurrent[1 - committedIndex];
  const winner = success(results[committedIndex]);
  assert.equal(winner.currentRevision, 3);
  assert.deepEqual(raceNotice.actor, winner.actor);
  assert.equal(raceNotice.digest, winner.receipt.digest);
  assert.equal(failure(results[1 - committedIndex], 'revision-conflict').currentRevision, 3);
  const [resumedNotice, resumedResult] = await Promise.all([editorRoom.nextSave(4),
    call(competing.sdk, editTool, { ...competing.request, expectedRevision: 3 })]);
  const resumed = success(resumedResult);
  assert.equal(resumed.currentRevision, 4);
  assert.deepEqual(resumedNotice.actor, resumed.actor);
  assert.equal(resumedNotice.digest, resumed.receipt.digest);
  const replayAfterCompetingSave = success(await call(committed.sdk, editTool, committed.request));
  assert.equal(replayAfterCompetingSave.currentRevision, 4);
  assert.equal(replayAfterCompetingSave.replayed, true);
  assert.deepEqual(replayAfterCompetingSave.receipt, results[committedIndex].structuredContent.receipt);

  const finish = { projectId, expectedRevision: 4, operationId: 'finish-reading',
    operations: [replace(main, 'twelve retained readings', 'twelve verified readings')] };
  await f.revoke(editor);
  await assert.rejects(call(collaborator, editTool, finish), { code: 401 });
  const [finalNotice, finalResult] = await Promise.all([editorRoom.nextSave(5), call(writer, editTool, finish)]);
  const final = success(finalResult);
  assert.equal(final.currentRevision, 5);
  assert.equal(finalNotice.revision, 5);
  assert.deepEqual(finalNotice.actor, final.actor);
  assert.deepEqual(success(await call(writer, createTool, create)), { ...created, replayed: true });
  function application(actor, person, role) {
    assert.match(actor.mcpClient.id, /^[A-Za-z0-9_-]{43}$/u);
    assert.deepEqual(actor, { id: accountProjectMemberId(projectId, person.accountId), role, displayName: person.displayName,
      kind: 'ai', mcpClient: { id: actor.mcpClient.id, kind: 'oauth', name: person.application.name } });
    return actor.mcpClient.id;
  }
  const ownerApp = application(created.actor, owner, 'owner');
  for (const result of [attached, final]) assert.equal(application(result.actor, owner, 'owner'), ownerApp);
  const editorEdit = committed.actor === editor ? winner : resumed;
  assert.notEqual(application(editorEdit.actor, editor, 'editor'), ownerApp);

  const saved = await Promise.all([owner, editor, viewer].map(actor => f.readSaved(actor, projectId, 5)));
  const expectedMain = baseline.replace('The channel', 'The east channel').replace('preliminary', 'verified');
  const expectedChapter = section.replace('three sites', 'three sites during low tide');
  for (const { files } of saved) {
    assert.equal(files[main], expectedMain);
    assert.equal(files[chapter], expectedChapter);
    assert.equal(files[bibliography], bib);
    assert.deepEqual(Buffer.from(files[figure]), pdf);
  }
  assert.match((await call(readOnly, 'read', { projectId, path: main, expectedRevision: 5 })).content[0].text, /twelve verified readings/u);
  const ownerRoom = await f.openRoom(owner, projectId);
  assert.equal(ownerRoom.ready.revision, 5);
  assert.deepEqual(ownerRoom.ready.actor, final.actor);
  assert.equal(snapshot(ownerRoom.doc).files[chapter], expectedChapter);
  const workingNote = '% Unconfirmed field note.\n';
  const peerUpdate = new Promise(resolve => ownerRoom.doc.once('update', resolve));
  projectMaps(editorRoom.doc).files.get(chapter).insert(0, workingNote);
  await peerUpdate;
  assert.equal(snapshot(ownerRoom.doc).files[chapter], workingNote + expectedChapter);
  const refusal = failure(await call(writer, editTool, { ...finish, operationId: 'save-while-author-works', expectedRevision: 5,
    operations: [replace(main, 'twelve verified readings', 'twelve final readings')] }), 'project-file-edit-working-draft');
  assert.equal(refusal.writeStatus, 'not-saved');
  assert.equal(refusal.currentRevision, 5);
  assert.match(refusal.message, /working draft.*editor/u);
  assert.deepEqual(refusal.nextCall, { name: 'list_workspace_files', arguments: { projectId, limit: 1 } });
  assert.equal(success(await writer.callTool(refusal.nextCall)).revision, 5);
  assert.equal(snapshot(ownerRoom.doc).files[chapter], workingNote + expectedChapter);
  assert.equal((await f.readSaved(owner, projectId, 5)).files[chapter], expectedChapter);
  const audit = f.db.prepare(`SELECT snapshot.revision, snapshot.actor_id AS accountId, write.kind, write.actor
    FROM latex_snapshots AS snapshot JOIN latex_mcp_project_writes AS write ON snapshot.id = write.snapshot_id
    WHERE snapshot.project_id = ? ORDER BY snapshot.revision`).all(projectId);
  assert.deepEqual(audit.map(({ revision, accountId, kind }) => [revision, accountId, kind]), [
    [1, owner.accountId, 'create'], [2, owner.accountId, 'edit'], [3, committed.actor.accountId, 'edit'],
    [4, competing.actor.accountId, 'edit'], [5, owner.accountId, 'edit'],
  ]);
  assert.deepEqual(audit.map(({ actor }) => JSON.parse(actor)), [created, attached, winner, resumed, final].map(({ actor }) => actor));
});

test('verifies only the grant whose authorized MCP connection check succeeds', { timeout: 25_000 }, async t => {
  let time = Date.now();
  const f = await fixture(t, { inspectGrants: true, now: () => time });
  const [owner, editor] = await Promise.all(['owner', 'editor'].map(f.login));
  const creator = await f.authorize(owner, null, 'project:create');
  const { projectId } = success(await call(creator.sdk, createTool, { title: 'Connection checks', operationId: 'connection-project' }));
  await f.invite(projectId, owner, editor, 'editor');
  const target = await f.authorize(owner, projectId);
  const sibling = await f.authorize(owner, projectId);
  const other = await f.authorize(editor, projectId);
  const grantId = link => f.mcpGrants.authorization.authenticate(link.tokens.access_token, f.resource).grantId;
  const [targetId, siblingId, otherId] = [target, sibling, other].map(grantId);
  const signed = actor => () => ({ accountId: actor.accountId, checkpointOwner: actor.checkpointOwner });
  const listed = actor => f.mcpGrants.listOwned(actor.checkpointOwner, signed(actor), '', projectId).grants;
  const verification = (actor, id) => listed(actor).find(grant => grant.grantId === id)?.lastVerifiedAt;
  const readStorage = () => f.db.prepare('SELECT * FROM latex_mcp_oauth_project_verifications ORDER BY grant_id').all();
  const check = (sdk, selection = {}) => call(sdk, connectionTool, selection);
  assert.notEqual(targetId, siblingId);
  assert.equal(verification(owner, targetId), undefined);
  assert.deepEqual(readStorage(), []);
  assert.ok((await toolNames(target.sdk)).includes(connectionTool));
  const settings = await f.request('/oauth/connections?locale=en', { headers: { Cookie: owner.cookie } });
  assert.equal(settings.status, 200);
  const settingsMarkup = await settings.text();
  assert.equal((await check(target.sdk, { projectId: 'different-paper' })).isError, true);
  const unsignedRPC = await f.request('/mcp', { method: 'POST', headers: { Cookie: owner.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: connectionTool, arguments: {} } }) });
  assert.equal(unsignedRPC.status, 401);
  const notification = await f.request('/mcp', { method: 'POST',
    headers: { Authorization: 'Bearer ' + target.tokens.access_token, 'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', params: { name: connectionTool, arguments: {} } }) });
  assert.equal(notification.status, 202);
  const personal = await f.personalToken(editor, projectId, 'Readonly test token', 'review');
  const personalConnection = success(await check(personal, { projectId })).connection;
  assert.equal(personalConnection.kind, 'personal');
  assert.equal(personalConnection.approvalReference, undefined);
  assert.deepEqual(readStorage(), []);

  const checked = success(await check(target.sdk, { projectId }));
  assert.equal(checked.project.role, 'owner');
  const targetReference = checked.connection.approvalReference;
  assert.equal(targetReference, latexMcpOAuthApprovalReference(targetId));
  assert.match(targetReference, /^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/u);
  assert.ok(settingsMarkup.includes(`<bdi dir="ltr">${targetReference}</bdi>`));
  assert.ok(!JSON.stringify(checked).includes(targetId));
  assert.ok(!JSON.stringify(checked).includes(target.tokens.access_token));
  assert.equal(checked.connection.lastVerifiedAt, undefined);
  const firstTime = new Date(time).toISOString();
  assert.equal(verification(owner, targetId), firstTime);
  assert.equal(verification(owner, siblingId), undefined);
  assert.equal(verification(editor, otherId), undefined);
  assert.equal(listed(editor).some(grant => grant.grantId === targetId), false);
  assert.throws(() => f.mcpGrants.listOwned(owner.checkpointOwner, signed(editor)), { code: 'review-session-changed' });
  assert.deepEqual(readStorage().map(row => ({ ...row })), [{ grant_id: targetId, verified_ms: time }]);

  time += 59_999;
  success(await check(target.sdk));
  assert.equal(verification(owner, targetId), firstTime);
  const rotation = await f.request('/oauth/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token',
    client_id: owner.application.clientId, resource: f.resource, refresh_token: target.tokens.refresh_token }) });
  assert.equal(rotation.status, 200);
  const renewed = await f.connect((await rotation.json()).access_token);
  time++;
  assert.equal(verification(owner, targetId), firstTime);
  assert.equal((await check(renewed, { projectId: 'different-paper' })).isError, true);
  assert.equal(verification(owner, targetId), firstTime);
  assert.equal(success(await check(renewed, { projectId })).connection.approvalReference, targetReference);
  assert.equal(verification(owner, targetId), new Date(time).toISOString());

  const maintenance = new DatabaseSync(f.databasePath);
  try {
    maintenance.exec(`CREATE TRIGGER fixture_observation_failure BEFORE INSERT ON latex_mcp_oauth_project_verifications
      BEGIN SELECT RAISE(ABORT, 'synthetic verification write failure'); END;`);
    const siblingConnection = success(await check(sibling.sdk)).connection;
    assert.equal(siblingConnection.name, owner.application.name);
    assert.equal(siblingConnection.approvalReference, latexMcpOAuthApprovalReference(siblingId));
    assert.notEqual(siblingConnection.approvalReference, targetReference);
    assert.ok(settingsMarkup.includes(`<bdi dir="ltr">${siblingConnection.approvalReference}</bdi>`));
    assert.equal(verification(owner, siblingId), undefined);
    maintenance.exec('DROP TRIGGER fixture_observation_failure');
  } finally { maintenance.close(); }
  const otherApproval = success(await check(other.sdk, { projectId })).connection.approvalReference;
  assert.equal(otherApproval, latexMcpOAuthApprovalReference(otherId));
  assert.ok(!settingsMarkup.includes(`<bdi dir="ltr">${otherApproval}</bdi>`));
  assert.equal(verification(editor, otherId), new Date(time).toISOString());
  assert.equal(verification(owner, siblingId), undefined);
  const replacement = await (await f.approve(owner, projectId, [], targetId)).connect();
  const replacementId = grantId(replacement);
  assert.notEqual(replacementId, targetId);
  assert.equal(verification(owner, replacementId), undefined);
  assert.equal(listed(owner).some(grant => grant.grantId === targetId), false);
  assert.equal(readStorage().some(row => row.grant_id === targetId), false);
  await assert.rejects(() => check(renewed), { code: 401 });
  await f.revoke(editor);
  assert.equal(listed(editor).length, 0);
  assert.deepEqual(readStorage(), []);
  await assert.rejects(() => check(other.sdk), { code: 401 });
  const replacementApproval = success(await check(replacement.sdk)).connection.approvalReference;
  assert.equal(replacementApproval, latexMcpOAuthApprovalReference(replacementId));
  assert.notEqual(replacementApproval, targetReference);
  assert.equal(verification(owner, replacementId), new Date(time).toISOString());
  time += 31 * 24 * 60 * 60_000;
  const returningOwner = await f.login('owner');
  assert.deepEqual(listed(returningOwner), []);
  await f.authorize(returningOwner, projectId);
  assert.deepEqual(readStorage(), []);
});

test('keeps one signed MCP client and project grant through an hour of bearer rotation', { timeout: 25_000 }, async t => {
  const minute = 60_000;
  const startTime = Date.now();
  let time = startTime;
  const f = await fixture(t, { inspectGrants: true, now: () => time });
  const owner = await f.login('owner');
  const { projectId } = await f.browserPost(projectPath, owner, { title: 'Long session fixture' }, 201, 'rotation-project');
  const { projectId: unrelated } = await f.browserPost(projectPath, owner, { title: 'Outside the approval' }, 201, 'rotation-unrelated');
  const offer = await f.approve(owner, projectId, ['project:write']);
  const issued = await offer.exchange();
  assert.equal(issued.status, 200);
  let tokens = await issued.json();
  const initialScope = tokens.scope;
  assert.equal(tokens.expires_in, 15 * 60);
  assert.ok(initialScope.split(' ').includes('project:write') && initialScope.split(' ').includes('offline_access'));
  const grant = f.mcpGrants.authorization.authenticate(tokens.access_token, f.resource);
  assert.ok(grant?.grantId);
  const reference = latexMcpOAuthApprovalReference(grant.grantId);

  let initializeCalls = 0;
  const sdk = await f.connect(tokens.access_token, f.resource, { fetch(url, init) {
    const request = typeof init?.body === 'string' && JSON.parse(init.body);
    if (request?.method === 'initialize') initializeCalls++;
    const headers = new Headers(init?.headers);
    headers.set('Authorization', 'Bearer ' + tokens.access_token);
    return fetch(url, { ...init, headers });
  } });
  async function verifyApproval() {
    const checked = success(await call(sdk, connectionTool, { projectId }));
    assert.equal(checked.connection.approvalReference, reference);
    assert.equal(checked.project.role, 'owner');
    assert.deepEqual(success(await call(sdk, 'list_projects')).projects.map(({ id }) => id), [projectId]);
  }
  async function tokenStatus(accessToken) {
    const response = await f.request('/mcp', { method: 'POST', headers: {
      Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    await response.arrayBuffer();
    return response.status;
  }
  await verifyApproval();
  const initial = await f.readSaved(owner, projectId, 1);
  const main = initial.main;
  let text = initial.files[main];
  let revision = 1;
  let issuedAt = startTime;
  let lastSave;
  const rotations = [];
  for (const offset of [13, 26, 39, 52]) {
    time = startTime + offset * minute;
    await verifyApproval();
    const previous = tokens;
    const refreshed = await f.request('/oauth/token', { method: 'POST', body: new URLSearchParams({
      grant_type: 'refresh_token', client_id: owner.application.clientId, resource: f.resource, refresh_token: previous.refresh_token,
    }) });
    assert.equal(refreshed.status, 200);
    tokens = await refreshed.json();
    assert.equal(tokens.expires_in, 15 * 60);
    assert.equal(tokens.scope, initialScope);
    assert.ok(tokens.access_token !== previous.access_token && tokens.refresh_token !== previous.refresh_token);
    assert.equal(f.mcpGrants.authorization.authenticate(tokens.access_token, f.resource)?.grantId, grant.grantId);
    assert.equal(await tokenStatus(previous.access_token), 200);

    const nextIssue = time;
    time = issuedAt + 15 * minute;
    issuedAt = nextIssue;
    assert.equal(await tokenStatus(previous.access_token), 401);
    await verifyApproval();
    if (lastSave) {
      const replayed = success(await call(sdk, editTool, lastSave.input));
      assert.equal(replayed.replayed, true);
      assert.deepEqual(replayed.receipt, lastSave.receipt);
      assert.equal(replayed.currentRevision, revision);
    }
    const next = `% Confirmed through rotation ${offset}.\n` + text;
    const edit = { projectId, expectedRevision: revision, operationId: 'rotation-' + offset,
      operations: [{ kind: 'replaceText', path: main, oldText: text, newText: next }] };
    failure(await call(sdk, editTool, { ...edit, projectId: unrelated }), 'access-denied');
    const committed = success(await call(sdk, editTool, edit));
    assert.equal(committed.currentRevision, ++revision);
    assert.equal(committed.replayed, false);
    lastSave = { input: edit, receipt: committed.receipt };
    text = next;
    const readback = await call(sdk, 'read', { projectId, path: main, expectedRevision: revision });
    assert.equal(success(readback).revision, revision);
    assert.ok(readback.content[0].text.includes(`Confirmed through rotation ${offset}.`));
    assert.equal((await f.readSaved(owner, projectId, revision)).files[main], text);
    rotations.push({ minute: offset, oldExpiry: (time - startTime) / minute, revision });
  }

  time = startTime + 60 * minute;
  await verifyApproval();
  assert.equal(initializeCalls, 1);
  assert.equal((await f.readSaved(owner, projectId, revision)).files[main], text);
  t.diagnostic(JSON.stringify({ simulatedMinutes: 60, initializeCalls, rotations, finalRevision: revision }));
});

test('honours each author-selected review mode, reports responses only to authorised readers and separates authors', { timeout: 25_000 }, async t => {
  const f = await fixture(t);
  const owner = await f.login('owner');
  const { sdk: creator } = await f.authorize(owner, null, 'project:create');
  const path = 'main.tex';
  const quote = 'Three samples were collected.';
  const template = { kind: 'files', main: path, engine: 'lualatex', files: [{ path, text: quote }] };
  const { projectId } = success(await call(creator, createTool, { title: 'Spring survey', operationId: 'survey', template }));
  const root = projectPath + '/' + projectId;
  const thread = await f.browserPost(root + '/review', owner, { type: 'thread', aiAccess: true, revision: 1,
    anchor: { path, quote, from: 0, to: quote.length }, body: 'How many samples?' }, 201, 'survey-count');
  const create = async mode => (await f.browserPost(root + '/ai-tasks', owner, { type: 'create', threadIds: [thread.id],
    revision: 1, mode, instructions: 'Check this sample count.' }, 201, 'review-' + mode)).task;
  const comments = await create('comments');
  const proposal = await create('propose');
  const direct = await create('edit');
  const { sdk } = await f.authorize(owner, projectId, 'project:write', 'review:read-comments', replyScope, 'review:propose');
  const { sdk: observer } = await f.authorize(owner, projectId, 'review:read-comments');
  const taskId = comments.id;
  const getTask = async (client, more = {}) => success(await call(client, 'get_task', { projectId, taskId, ...more }));
  assert.equal((await getTask(sdk)).mode, 'comments');
  const edit = { taskId, projectId, expectedRevision: 1, operationId: 'edit-count',
    operations: [{ kind: 'replaceText', path, oldText: quote, newText: 'Four samples were collected.' }] };
  failure(await call(sdk, editTool, edit), 'ai-task-comments-only');
  failure(await call(sdk, editTool, { ...edit, taskId: proposal.id }), 'ai-task-proposal-only');
  failure(await call(sdk, 'suggest', { taskId, projectId, expectedRevision: 1, operationId: 'suggest-count', path, quote,
    replacement: 'Four samples.', rationale: 'Verify the count.' }), 'ai-task-comments-only');
  failure(await call(sdk, 'submit_review_proposal', { projectId, taskId, baseRevision: 1, operationId: 'submit-count',
    changes: [], rationale: 'Verify the count.' }), 'ai-task-comments-only');
  const reply = { taskId, projectId, threadId: thread.id, expectedRevision: 1, operationId: 'answer', body: 'The field notebook says four.' };
  const receipt = success(await call(sdk, replyTool, reply));
  assert.equal(success(await call(sdk, replyTool, reply)).replayed, true);
  const comment = success(await call(sdk, 'list_comments', { projectId })).comments[0];
  const answered = await getTask(sdk);
  assert.equal(answered.discussion.at(-1).actor.id, receipt.event.actor.id);
  assert.notEqual(receipt.event.actor.id, comment.actor.id);
  assert.equal(answered.status, 'replied');
  assert.equal(answered.replyCount, 1);
  assert.equal((await getTask(observer)).replyCount, undefined);
  assert.equal((await getTask(sdk, { includeAssistantReplies: false })).status, 'waiting');
  const list = async client => success(await call(client, 'list_review_tasks', { projectId })).tasks;
  assert.deepEqual((await list(sdk)).map(task => [task.mode, task.status, task.replyCount]), [
    ['comments', 'replied', 1], ['propose', 'waiting', undefined], ['edit', 'waiting', undefined],
  ]);
  assert.equal((await list(observer))[0].replyCount, undefined);
  const browser = await f.request(root + '/ai-tasks?after=0', { headers: signedHeaders(owner) });
  assert.equal(browser.status, 200);
  assert.equal((await browser.json()).tasks.find(task => task.id === taskId).replyCount, 1);
  success(await call(sdk, editTool, { ...edit, taskId: direct.id }));
});

test('reports connection permissions and keeps attributed review replies separate from saved source', { timeout: 25_000 }, async t => {
  const f = await fixture(t, { fileVisibility: true });
  const owner = await f.login('owner');
  const editor = await f.login('editor');
  const viewer = await f.login('viewer');
  const { sdk: writer } = await f.authorize(owner, null, 'project:create', 'project:write', replyScope);
  const { sdk: readOnly, tokens: original } = await f.authorize(owner, null);
  const main = 'main.tex';
  const privatePath = 'sections/embargoed.tex';
  const quote = 'The calibration excludes field markers.';
  const privateQuote = 'The embargoed appendix records a second method.';
  const mainText = '\\documentclass{article}\r\n\\begin{document}\r\n' + quote + '\r\n\\end{document}\r\n';
  const privateText = '\\section{Appendix}\n' + privateQuote + '\n';
  const { projectId } = success(await call(writer, createTool, { title: 'Calibration review', operationId: 'review-manuscript',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text: mainText }, { path: privatePath, text: privateText }] } }));
  const path = `${projectPath}/${projectId}`;
  const reviewPath = path + '/review';
  await f.invite(projectId, owner, editor, 'editor');
  await f.invite(projectId, owner, viewer, 'viewer');
  const { projectId: separate } = await f.browserPost(projectPath, viewer, { title: 'Separate field notes' }, 201, 'separate-project');
  const { sdk: collaborator } = await f.authorize(editor, projectId, replyScope);
  const { sdk: observer } = await f.authorize(viewer, null, 'project:write', replyScope);
  const personalLabel = 'Calibration review token';
  const personal = await f.personalToken(editor, projectId, personalLabel, 'review', replyScope);

  const info = async (sdk, id = projectId) => success(await call(sdk, connectionTool, id === null ? {} : { projectId: id }));
  function checkInfo(info, actor, kind, mode, expected) {
    assert.equal(info.connection.kind, kind);
    assert.equal(info.connection.name, kind === 'personal' ? personalLabel : actor.application.name);
    assert.ok(Date.parse(info.connection.expiresAt) > Date.now());
    assert.deepEqual(info.account, { displayName: actor.displayName });
    assert.deepEqual(info.projectSelection, { mode, ...(mode === 'selected' && { projectIds: [projectId] }) });
    assert.deepEqual(info.project, { id: projectId, canSubmitProposal: false, canReadWorkingDraft: false, canReadSavedHistory: false, ...expected });
  }
  const replyDefinition = (await writer.listTools()).tools.find(tool => tool.name === replyTool);
  const { properties, required } = replyDefinition.inputSchema;
  const optional = Object.keys(properties).filter(key => !required.includes(key));
  assert.deepEqual(optional, ['body', 'structuredReply', 'conclusion', 'position', 'agreesWithReplyId', 'disagreesWithReplyId']);
  assert.match(replyDefinition.description, /get_task\.discussion.*numeric id as agreesWithReplyId.*author records the decision/u);
  const optionalToolInputs = { [replyTool]: optional };
  const ownerInfo = await info(writer);
  assert.deepEqual(ownerInfo.optionalToolInputs, optionalToolInputs);
  checkInfo(ownerInfo, owner, 'oauth', 'all', { role: 'owner', canEditFiles: true, canReplyToReview: true });
  assert.ok(ownerInfo.permissions.includes('project:create') && ownerInfo.permissions.includes('project:write'));
  assert.ok(ownerInfo.permissions.includes(replyScope));
  const connectionOnly = await info(writer, null);
  assert.equal(connectionOnly.project, undefined);
  assert.deepEqual(connectionOnly.optionalToolInputs, optionalToolInputs);
  const editorInfo = await info(collaborator);
  checkInfo(editorInfo, editor, 'oauth', 'selected', { role: 'editor', canEditFiles: false, canReplyToReview: true });
  assert.ok(editorInfo.permissions.includes(replyScope) && !editorInfo.permissions.includes('project:write'));
  const viewerInfo = await info(observer);
  checkInfo(viewerInfo, viewer, 'oauth', 'all', { role: 'viewer', canEditFiles: false, canReplyToReview: false });
  assert.ok(viewerInfo.permissions.includes(replyScope) && viewerInfo.permissions.includes('project:write'));
  assert.ok((await toolNames(observer)).includes(replyTool));
  assert.deepEqual((await info(observer, null)).optionalToolInputs, optionalToolInputs);
  assert.equal(viewerInfo.optionalToolInputs, undefined);
  const readOnlyInfo = await info(readOnly);
  checkInfo(readOnlyInfo, owner, 'oauth', 'all', { role: 'owner', canEditFiles: false, canReplyToReview: false });
  assert.ok(!readOnlyInfo.permissions.includes(replyScope));
  assert.equal(readOnlyInfo.optionalToolInputs, undefined);
  assert.equal((await info(readOnly, null)).optionalToolInputs, undefined);
  const personalInfo = await info(personal);
  checkInfo(personalInfo, editor, 'personal', 'selected', { role: 'editor', canEditFiles: false, canReplyToReview: true });
  assert.deepEqual(new Set(personalInfo.permissions), new Set(['review', replyScope]));
  assert.deepEqual(personalInfo.optionalToolInputs, optionalToolInputs);
  failure(await call(collaborator, connectionTool, { projectId: separate }), 'access-denied');

  const makeThread = (operationId, path, content, quote, body, aiAccess) => {
    const from = content.indexOf(quote);
    assert.ok(from >= 0);
    return f.browserPost(reviewPath, owner, { type: 'thread', aiAccess, revision: 1,
      anchor: { path, from, to: from + quote.length, quote }, body }, 201, operationId);
  };
  const open = await makeThread('calibration-review', main, mainText, quote, 'Explain why these markers were excluded.', true);
  const unrelated = await makeThread('unlinked-review', main, mainText, quote, 'Unrelated copy of this note.');
  const hidden = await makeThread('embargoed-review', privatePath, privateText, privateQuote, 'Do not share these preliminary methods.', true);
  const makeTask = async (operationId, thread) => (await f.browserPost(path + '/ai-tasks', owner,
    { type: 'create', threadIds: [thread.id], revision: 1, instructions: 'Review this methods question.' }, 201, operationId)).task;
  const task = await makeTask('start-calibration-review', open);
  const hiddenTask = await makeTask('start-embargoed-review', hidden);
  const otherTask = await makeTask('start-separate-calibration-review', open);
  const humanReply = await f.browserPost(reviewPath, owner, { type: 'reply', threadId: open.id,
    expectedAiAccessEventId: open.id, body: 'Use the field notebook as a cross-check.' }, 201, 'human-clarification');
  const { token: taskToken } = await f.browserPost(`${path}/ai-tasks/${task.id}/host-access`, owner,
    { type: 'issue' }, 201, 'manual-task-credential');
  const legacy = await f.connect(taskToken, '/api/latex/mcp');
  success(await call(legacy, 'claim_review_task'));
  const { event: privateReply } = success(await call(legacy, replyTool, { threadId: open.id,
    operationId: 'private-task-answer', body: 'This reply belongs to the manual task connection.' }));

  const head = f.db.prepare(`SELECT project.revision, project.head_snapshot_id AS snapshotId, snapshot.digest
    FROM latex_projects AS project JOIN latex_snapshots AS snapshot ON snapshot.id = project.head_snapshot_id WHERE project.id = ?`);
  const before = head.get(projectId);
  const originalDraft = await f.readSaved(owner, projectId, 1);
  const room = await f.openRoom(editor, projectId);
  const request = { projectId, taskId: task.id, threadId: open.id, expectedRevision: 1, operationId: 'answer-review',
    body: 'The survey instrument ignores those markers.' };
  assert.ok(!(await toolNames(readOnly)).includes(replyTool));
  assert.equal((await call(readOnly, replyTool, request)).isError, true);
  failure(await call(observer, replyTool, request), 'access-denied');
  assert.equal(failure(await call(writer, replyTool, { ...request, expectedRevision: 2 }), 'revision-conflict').currentRevision, 1);
  failure(await call(collaborator, replyTool, { ...request, threadId: unrelated.id }), 'review-thread-not-authorized');
  await f.browserPost(path + '/mcp-file-visibility', owner, { path: privatePath, visible: false, revision: 1, epoch: 0 }, 200);
  const hiddenReply = failure(await call(writer, replyTool, { ...request, taskId: hiddenTask.id, threadId: hidden.id }), 'access-denied');
  assert.ok(!JSON.stringify(hiddenReply).includes(privatePath));

  const replies = [
    { sdk: writer, actor: owner, role: 'owner', kind: 'oauth', body: request.body },
    { sdk: collaborator, actor: editor, role: 'editor', kind: 'oauth', body: 'The exclusions were checked against the field notebook.' },
    { sdk: personal, actor: editor, role: 'editor', kind: 'personal', body: 'I can add the instrument settings to the methods.' },
  ];
  const recorded = [];
  for (const { sdk, actor, role, kind, body } of replies) {
    const input = { ...request, body };
    const [notice, result] = await Promise.all([room.nextReview(), call(sdk, replyTool, input)]);
    const reply = success(result);
    assert.deepEqual({ projectId: reply.projectId, taskId: reply.taskId, operationId: reply.operationId, replayed: reply.replayed },
      { projectId, taskId: task.id, operationId: request.operationId, replayed: false });
    assert.equal(reply.event.threadId, open.id);
    assert.equal(reply.event.revision, 1);
    assert.equal(reply.event.body, body);
    assert.equal(notice.eventId, reply.event.id);
    assert.notEqual(reply.event.actor.id, accountProjectMemberId(projectId, actor.accountId));
    assert.deepEqual(reply.event.actor, { id: reply.event.replyAuthorId, role, displayName: actor.displayName,
      kind: 'ai', mcpClient: { kind, name: kind === 'personal' ? personalLabel : actor.application.name } });
    assert.deepEqual(success(await call(sdk, replyTool, input)), { ...reply, replayed: true });
    recorded.push(reply);
  }
  assert.equal(new Set(recorded.map(reply => reply.event.id)).size, replies.length);
  const { event: otherReply } = success(await call(writer, replyTool, { ...request, taskId: otherTask.id,
    body: 'This answer belongs to the separate task on the same thread.' }));
  // A shared anchor can have more than one task. Project comments omit both tasks' private reply streams.
  for (const repliesAllowed of [true, false]) {
    const reader = await f.personalToken(owner, projectId, repliesAllowed ? 'Task reader' : 'Comment reader',
      'source', 'review', 'review:read-comments', ...(repliesAllowed ? [replyScope] : []));
    const catalog = new Map((await reader.listTools()).tools.map(tool => [tool.name, tool.description]));
    assert.match(catalog.get('list_comments'), /replyCount excludes task replies/u);
    assert.match(catalog.get('get_comment'), /Task replies are separate/u);
    for (const name of ['list_comments', 'get_comment']) {
      assert.equal(/list_review_tasks.*threadIds.*get_task.*taskId.*threadId/u.test(catalog.get(name)), repliesAllowed);
    }
    assert.match(catalog.get('get_task'), repliesAllowed ? /approved apps on this task by default/u : /human discussion only/u);
    const comment = success(await call(reader, 'list_comments', { projectId })).comments.find(item => item.id === open.id);
    assert.equal(comment.replyCount, 1);
    const detail = success(await call(reader, 'get_comment', { projectId, id: comment.id }));
    assert.deepEqual(detail.discussion.map(item => item.id), [open.id, humanReply.id]);
    const matches = [];
    let after = 0;
    do {
      const page = success(await call(reader, 'list_review_tasks', { projectId, after, limit: 1 }));
      for (const linked of page.tasks.filter(item => item.threadIds.includes(comment.id))) {
        const selection = { projectId, taskId: linked.id, threadId: comment.id, expectedRevision: page.revision };
        const result = success(await call(reader, 'get_task', selection));
        const replyIds = linked.id === task.id ? recorded.map(reply => reply.event.id) : [otherReply.id];
        assert.deepEqual(result.discussion.map(item => item.id), [open.id, humanReply.id, ...(repliesAllowed ? replyIds : [])]);
        matches.push(linked.id);
      }
      if (page.nextAfter !== undefined) assert.ok(page.nextAfter > after);
      after = page.nextAfter;
    } while (after !== undefined);
    assert.deepEqual(matches, [task.id, otherTask.id]);
  }
  const getTask = { projectId, taskId: task.id, expectedRevision: 1 };
  for (const sdk of [writer, collaborator, personal, readOnly]) {
    const existing = success(await call(sdk, 'get_task', { ...getTask, includeAssistantReplies: false }));
    assert.deepEqual(existing.discussion.map(({ id }) => id), [open.id, humanReply.id]);
  }
  assert.deepEqual(success(await call(readOnly, 'get_task', getTask)).discussion.map(({ id }) => id), [open.id, humanReply.id]);
  assert.equal((await call(readOnly, 'get_task', { ...getTask, includeAssistantReplies: true })).isError, true);
  for (const sdk of [writer, collaborator, personal]) {
    const publicDiscussion = success(await call(sdk, 'get_task', getTask)).discussion;
    assert.deepEqual(publicDiscussion.map(({ id }) => id), [open.id, humanReply.id, ...recorded.map(({ event }) => event.id)]);
    assert.deepEqual(publicDiscussion.slice(2).map(({ body, actor, revision }) => ({ body, actor, revision })),
      recorded.map(({ event }) => ({ body: event.body, revision: 1, actor: { id: event.replyAuthorId, role: event.actor.role, displayName: event.actor.displayName,
        kind: 'ai', mcpClient: event.actor.mcpClient } })));
  }
  const separateDiscussion = success(await call(writer, 'get_task', { ...getTask, taskId: otherTask.id, includeAssistantReplies: true })).discussion;
  assert.deepEqual(separateDiscussion.map(({ id }) => id), [open.id, humanReply.id, otherReply.id]);
  failure(await call(writer, replyTool, { ...request, body: 'Different input with the same operation ID.' }), 'operation-conflict');
  await f.browserPost(reviewPath, owner, { type: 'resolve', threadId: open.id }, 201, 'close-calibration-review');
  const afterResolution = failure(await collaborator.callTool({ name: replyTool,
    arguments: { ...request, operationId: 'reply-after-resolution' }, _meta: { locale: 'fr' } }), 'review-state-conflict');
  assert.equal(afterResolution.nextAction, 'ask-editor-to-reopen');
  assert.equal(afterResolution.message, projectAppCopy.fr.reopenReview);
  assert.deepEqual(success(await call(writer, replyTool, request)), { ...recorded[0], replayed: true });

  const readBack = await f.request(reviewPath + '?after=0', { headers: signedHeaders(editor) });
  assert.equal(readBack.status, 200);
  const { events } = await readBack.json();
  const savedReplies = events.filter(event => event.type === 'reply');
  assert.deepEqual(savedReplies.map(({ id }) => id), [humanReply.id, privateReply.id, ...recorded.map(({ event }) => event.id), otherReply.id]);
  assert.deepEqual(savedReplies.slice(2, -1).map(({ actor, body, assistantTaskId }) => ({ actor, body, assistantTaskId })),
    recorded.map(({ event }, index) => ({ actor: { ...event.actor, id: accountProjectMemberId(projectId, replies[index].actor.accountId) },
      body: event.body, assistantTaskId: task.id })));
  assert.deepEqual(head.get(projectId), before);
  assert.deepEqual(await f.readSaved(editor, projectId, 1), originalDraft);
  assert.deepEqual(snapshot(room.doc).files, { [main]: mainText, [privatePath]: privateText });

  const originalHash = createHash('sha256').update(original.access_token).digest('base64url');
  const { grant_id: oldGrant } = f.db.prepare('SELECT grant_id FROM latex_mcp_oauth_project_tokens WHERE digest = ?').get(originalHash);
  const replacement = await f.approve(owner, projectId, [replyScope], oldGrant);
  assert.deepEqual(await info(readOnly), readOnlyInfo);
  const badProof = await replacement.exchange(randomBytes(32).toString('base64url'));
  assert.equal(badProof.status, 400);
  assert.equal((await badProof.json()).error, 'invalid_grant');
  assert.deepEqual(await info(readOnly), readOnlyInfo);
  const { sdk: upgraded } = await replacement.connect();
  await assert.rejects(call(readOnly, connectionTool, { projectId }), { code: 401 });
  checkInfo(await info(upgraded), owner, 'oauth', 'selected', { role: 'owner', canEditFiles: false, canReplyToReview: true });
  assert.deepEqual(await info(writer), ownerInfo);
  assert.deepEqual(await info(collaborator), editorInfo);
});

test('stores bounded structured replies, keeps their summary compatible, and pages only authorized task evidence', { timeout: 25_000 }, async t => {
  const f = await fixture(t, { fileVisibility: true });
  const owner = await f.login('owner');
  const editor = await f.login('editor');
  const { sdk: creator } = await f.authorize(owner, null, 'project:create');
  const main = 'main.tex';
  const appendix = 'appendix.tex';
  const quote = 'The instrument reading varies.';
  const source = '\\documentclass{article}\r\n\\begin{document}\r\n' + quote + '\r\n\\end{document}\r\n';
  const { projectId } = success(await call(creator, createTool, { title: 'Structured instrument review', operationId: 'structured-paper',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text: source }, { path: appendix, text: 'Independent calibration.\n' }] } }));
  await f.invite(projectId, owner, editor, 'editor');
  const { sdk: writer } = await f.authorize(owner, projectId, replyScope);
  const peer = await f.personalToken(editor, projectId, 'Peer review', 'review', replyScope);
  const path = `${projectPath}/${projectId}`;
  const reviewPath = path + '/review';
  const from = source.indexOf(quote);
  const root = await f.browserPost(reviewPath, owner, { type: 'thread', aiAccess: true, revision: 1,
    anchor: { path: main, from, to: from + quote.length, quote }, body: 'Check the variation and calibration.' }, 201, 'structured-thread');
  const { task } = await f.browserPost(path + '/ai-tasks', owner,
    { type: 'create', revision: 1, threadIds: [root.id], instructions: 'Review both reported measurements.' }, 201, 'structured-task');
  const { task: other } = await f.browserPost(path + '/ai-tasks', owner,
    { type: 'create', revision: 1, threadIds: [root.id], instructions: 'Keep this task separate.' }, 201, 'structured-other-task');
  const request = { projectId, taskId: task.id, threadId: root.id, expectedRevision: 1, operationId: 'structured-answer' };
  const structuredReply = {
    summary: '保留測量結果並核對校準。',
    points: [{ stance: 'disagree', topic: 'Calibration', option: 'Keep the original measurement and mark calibration pending.',
      text: 'The methods excerpt alone does not settle the calibration question.',
      evidence: [{ path: main, fromLine: 3, toLine: 3 }],
      sections: [{ title: '原稿依據', text: '測'.repeat(2_750) }] }],
    sections: [{ title: '附錄依據', text: '據'.repeat(2_750), evidence: [{ path: appendix, fromLine: 1, toLine: 1 }] }],
  };
  assert.ok(Buffer.byteLength(JSON.stringify(structuredReply)) > 16_384);
  const typed = { ...request, structuredReply };
  const original = success(await call(writer, replyTool, typed));
  assert.equal(original.event.body, structuredReply.summary);
  assert.deepEqual(original.event.structuredReply, structuredReply);
  assert.match(original.event.replyAuthorId, /^[A-Za-z0-9_-]{43}$/u);
  assert.deepEqual(success(await call(writer, replyTool, typed)), { ...original, replayed: true });
  failure(await call(writer, replyTool, { ...typed, structuredReply: { ...structuredReply, summary: 'A changed summary.' } }), 'operation-conflict');
  failure(await call(writer, replyTool, { ...typed, operationId: 'oversized-reply', structuredReply: {
    ...structuredReply, sections: [...structuredReply.sections, { title: 'More', text: 'x'.repeat(480) }],
  } }), 'review-reply-input');
  assert.equal((await call(writer, replyTool, { ...typed, body: 'Both forms.' })).isError, true);
  const invalidLocator = ({ path, line }) => ({ summary: 'An unavailable source location.',
    sections: [{ title: 'Unverified locator', text: 'Cannot substantiate this locator yet.', evidence: [{ path, fromLine: line, toLine: line }] }] });
  for (const [operationId, path, line] of [['absent-file', 'missing.tex', 1], ['absent-line', main, 999]]) {
    failure(await call(writer, replyTool, { ...request, operationId, structuredReply: invalidLocator({ path, line }) }),
      'review-reply-evidence-unavailable');
  }
  failure(await call(peer, replyTool, { ...request, operationId: 'outside-review-token-scope',
    structuredReply: invalidLocator({ path: appendix, line: 1 }) }), 'review-reply-evidence-unavailable');
  const plainBody = 'a'.repeat(4_000);
  const plain = success(await call(peer, replyTool, { ...request, operationId: 'long-plain-answer', body: plainBody })).event;
  assert.equal(plain.body, plainBody);
  assert.equal(plain.structuredReply, undefined);
  assert.notEqual(plain.replyAuthorId, original.event.replyAuthorId);

  const getTask = (sdk, options = {}) => call(sdk, 'get_task', { projectId, taskId: task.id, expectedRevision: 1, ...options });
  const first = success(await getTask(writer, { limit: 1 }));
  assert.deepEqual(first.discussion.map(({ id }) => id), [root.id]);
  assert.equal(first.nextAfter, root.id);
  const second = success(await getTask(writer, { limit: 1, after: first.nextAfter }));
  assert.equal(second.discussion[0].replyAuthorId, original.event.replyAuthorId);
  assert.equal(second.discussion[0].revision, 1);
  assert.deepEqual(second.discussion[0].structuredReply, structuredReply);
  assert.equal(second.nextAfter, original.event.id);
  assert.deepEqual(success(await getTask(writer, { after: second.nextAfter })).discussion.map(({ id }) => id), [plain.id]);
  assert.deepEqual(success(await getTask(writer, { includeAssistantReplies: false })).discussion.map(({ id }) => id), [root.id]);
  assert.deepEqual(success(await getTask(writer, { taskId: other.id })).discussion.map(({ id }) => id), [root.id]);
  let rootReads = 0;
  for (const method of ['get', 'all']) {
    const execute = StatementSync.prototype[method];
    t.mock.method(StatementSync.prototype, method, function (...args) {
      if (this.sourceSQL.startsWith('SELECT event FROM temp.fellowera_review_event_rows WHERE') ||
          this.sourceSQL.startsWith("SELECT json_extract(event, '$.anchor.path') AS path FROM temp.fellowera_review_event_rows")) rootReads++;
      return execute.apply(this, args);
    });
  }
  assert.deepEqual(success(await getTask(peer, { after: plain.id })).discussion, []);
  assert.deepEqual(success(await getTask(peer, { after: original.event.id })).discussion.map(({ id }) => id), [plain.id]);
  assert.equal(rootReads, 0);
  const peerRead = success(await getTask(peer, { after: root.id })).discussion[0].structuredReply;
  assert.equal(rootReads, 1);
  t.mock.restoreAll();
  assert.deepEqual(peerRead.points[0].evidence, structuredReply.points[0].evidence);
  assert.equal(peerRead.sections[0].evidence, undefined);

  await f.browserPost(path + '/mcp-file-visibility', owner, { path: appendix, visible: false, revision: 1, epoch: 0 }, 200);
  const hidden = success(await getTask(writer, { after: root.id })).discussion[0].structuredReply;
  assert.equal(hidden.sections[0].evidence, undefined);
  const replayed = success(await call(writer, replyTool, typed));
  assert.equal(replayed.replayed, true);
  assert.deepEqual(replayed.event.structuredReply, hidden);
  const feed = await f.request(reviewPath + '?after=' + root.id, { headers: signedHeaders(owner) });
  assert.equal(feed.status, 200);
  const { events } = await feed.json();
  assert.deepEqual(events[0].structuredReply, structuredReply);
  assert.equal(events[0].replyAuthorId, original.event.replyAuthorId);
  const fallback = await f.request(reviewPath + '?after=' + root.id, { headers: { Cookie: owner.cookie } });
  assert.equal(fallback.status, 200);
  const { events: fallbackEvents } = await fallback.json();
  assert.equal(fallbackEvents[0].body, structuredReply.summary);
  assert.equal(fallbackEvents[0].structuredReply, undefined);
  assert.equal(fallbackEvents[0].replyAuthorId, undefined);
  assert.deepEqual((await f.readSaved(owner, projectId, 1)).files, { [main]: source, [appendix]: 'Independent calibration.\n' });
});

test('supports a hundred asynchronous review items across apps without consuming another member’s turn', { timeout: 45_000 }, async t => {
  const f = await fixture(t);
  const owner = await f.login('owner');
  const editor = await f.login('editor');
  const { sdk: author } = await f.authorize(owner, null, 'project:create', replyScope);
  const main = 'main.tex';
  const quote = 'Station coordinates are listed in the appendix.';
  const text = '\\documentclass{article}\n\\begin{document}\n' + quote + '\n\\end{document}\n';
  const { projectId } = success(await call(author, createTool, { title: 'Station list', operationId: 'station-list',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text }] } }));
  await f.invite(projectId, owner, editor, 'editor');
  const { sdk: peer } = await f.authorize(editor, projectId, replyScope);
  const path = projectPath + '/' + projectId;
  const from = text.indexOf(quote);
  const thread = await f.browserPost(path + '/review', owner, { type: 'thread', aiAccess: true, revision: 1,
    anchor: { path: main, quote, from, to: from + quote.length }, body: 'Check the sites.' }, 201, 'ask-stations');
  const { task } = await f.browserPost(path + '/ai-tasks', owner, { type: 'create', threadIds: [thread.id],
    revision: 1, instructions: 'Review the listed sites.' }, 201, 'review-stations');
  const scope = { projectId, taskId: task.id, threadId: thread.id, expectedRevision: 1 };
  async function read(sdk) {
    const replies = [];
    for (let after = 0; ; ) {
      const page = success(await call(sdk, 'get_task', { ...scope, after, limit: 20 }));
      replies.push(...page.discussion.filter(event => event.actor?.kind === 'ai'));
      if (!page.nextAfter) return replies;
      assert.ok(page.nextAfter > after);
      after = page.nextAfter;
    }
  }
  const ids = [];
  for (let index = 1; index <= 100; index++) {
    const entry = { ...scope, operationId: 'station-' + index, conclusion: 'Check station ' + index + '.' };
    ids.push(success(await call(author, replyTool, entry)).event.id);
  }
  const originals = await read(peer);
  assert.deepEqual(originals.map(event => event.id), ids);
  for (const entry of originals) {
    const response = { ...scope, operationId: 'confirm-' + entry.id, position: 'agree', agreesWithReplyId: entry.id,
      conclusion: 'I verified the listed coordinates.' };
    const receipt = success(await call(peer, replyTool, response));
    if (entry === originals.at(-1)) assert.deepEqual(success(await call(peer, replyTool, response)), { ...receipt, replayed: true });
  }
  const combined = await read(author);
  assert.equal(combined.length, 200);
  assert.deepEqual(combined.slice(100).map(event => event.agreesWithReplyId), ids);
  await f.browserPost(path + '/review', owner, { type: 'resolve', threadId: thread.id }, 201, 'finish-stations');
  assert.equal((await f.readSaved(owner, projectId, 1)).files[main], text);
});

test('normalizes explicit dissent without an agreement reference', async () => {
  const { normalizeReviewReplyConclusion } = await import('../../src/latex/structuredReviewReply.js');
  const { buildReviewOverview } = await import('../../src/latex/cloudReviewDecision.js');
  assert.deepEqual(normalizeReviewReplyConclusion({ conclusion: ' Different evidence. ', position: 'disagree', disagreesWithReplyId: 6 }),
    { conclusion: 'Different evidence.', position: 'disagree', disagreesWithReplyId: 6 });
  for (const input of [
    { position: 'disagree', disagreesWithReplyId: 6 },
    { conclusion: 'No.', disagreesWithReplyId: 6 },
    ...['agree', 'partial'].map(position => ({ conclusion: 'No.', position, disagreesWithReplyId: 6 })),
    ...[0, -1, 1.5, 1501, '6', null].map(disagreesWithReplyId => ({ conclusion: 'No.', position: 'disagree', disagreesWithReplyId })),
    { conclusion: 'No.', position: 'disagree', agreesWithReplyId: 6, disagreesWithReplyId: 6 },
  ]) assert.equal(normalizeReviewReplyConclusion(input), null);
  const actor = name => ({ id: name, kind: 'ai', mcpClient: { kind: 'oauth', name } });
  const target = { id: 6, threadId: 5, assistantTaskId: 1, revision: 1, actor: actor('A'), body: 'Original', conclusion: 'Original' };
  const dissent = { ...target, id: 7, actor: actor('B'), body: 'Different', conclusion: 'Different', position: 'disagree', disagreesWithReplyId: 6 };
  assert.deepEqual(buildReviewOverview({ replies: [target, dissent] }, 1).shared, []);
});

test('pins explicit reply conclusions and agreement to a prior peer on both authorized MCP routes', { timeout: 25_000 }, async t => {
  const f = await fixture(t);
  const owner = await f.login('owner');
  const editor = await f.login('editor');
  const { sdk: creator } = await f.authorize(owner, null, 'project:create');
  const main = 'main.tex';
  const quote = 'The measured value remains stable.';
  const text = '\\documentclass{article}\n\\begin{document}\n' + quote + '\n\\end{document}\n';
  const { projectId } = success(await call(creator, createTool, { title: 'Conclusion scope proof', operationId: 'conclusion-paper',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text }] } }));
  const path = projectPath + '/' + projectId;
  const reviewPath = path + '/review';
  await f.invite(projectId, owner, editor, 'editor');
  const { sdk: writer } = await f.authorize(owner, projectId, replyScope, 'project:write');
  const { sdk: peer } = await f.authorize(editor, projectId, replyScope);
  const from = text.indexOf(quote);
  const thread = (body, operation) => f.browserPost(reviewPath, owner, { type: 'thread', aiAccess: true, revision: 1,
    anchor: { path: main, from, to: from + quote.length, quote }, body }, 201, operation);
  const original = await thread('Check the stability claim.', 'conclusion-thread');
  const separate = await thread('Check the reported units.', 'conclusion-other-thread');
  const task = async (threadIds, operation) => (await f.browserPost(path + '/ai-tasks', owner,
    { type: 'create', revision: 1, threadIds, instructions: 'Review the supplied text.' }, 201, operation)).task.id;
  const taskId = await task([original.id, separate.id], 'conclusion-task');
  const otherTaskId = await task([original.id], 'conclusion-other-task');
  const scope = { projectId, taskId, threadId: original.id, expectedRevision: 1 };
  const proposed = { ...scope, operationId: 'conclusion-proposal', conclusion: 'Retain the measured value.', body: 'The saved results support retaining it.' };
  const first = success(await call(writer, replyTool, proposed));
  assert.equal(first.event.body, proposed.body);
  assert.equal(first.event.conclusion, proposed.conclusion);
  assert.equal(first.event.position, undefined);
  assert.deepEqual(success(await call(writer, replyTool, proposed)), { ...first, replayed: true });
  failure(await call(writer, replyTool, { ...proposed, conclusion: 'A different conclusion.' }), 'operation-conflict');

  const agreement = { ...scope, conclusion: 'Retain the value with units.', position: 'partial', agreesWithReplyId: first.event.id };
  for (const [client, request] of [
    [writer, agreement],
    [(await f.authorize(owner, projectId, replyScope)).sdk, agreement],
    [peer, { ...agreement, threadId: separate.id }],
    [peer, { ...agreement, taskId: otherTaskId }],
    [peer, { ...agreement, agreesWithReplyId: original.id }],
    [peer, { ...agreement, agreesWithReplyId: 1500 }],
  ]) failure(await call(client, replyTool, { ...request, operationId: 'invalid-conclusion-reference' }), 'review-reply-reference-unavailable');
  for (const request of [
    { ...agreement, conclusion: undefined }, { ...agreement, conclusion: 'x'.repeat(121) },
    { ...agreement, position: 'disagree' }, { ...agreement, actor: { kind: 'ai' } },
  ]) assert.equal((await call(peer, replyTool, { ...request, operationId: 'invalid-conclusion-input' })).isError, true);
  const partial = success(await call(peer, replyTool, { ...agreement, operationId: 'partial-conclusion' })).event;
  assert.equal(partial.body, agreement.conclusion);
  assert.equal(partial.position, 'partial');
  assert.equal(partial.agreesWithReplyId, first.event.id);

  const dissent = { ...scope, conclusion: 'The evidence does not support retaining it.', position: 'disagree',
    disagreesWithReplyId: first.event.id, operationId: 'explicit-dissent' };
  for (const request of [
    { ...dissent, position: 'agree' }, { ...dissent, position: 'partial' }, { ...dissent, position: undefined },
    { ...dissent, disagreesWithReplyId: 0 }, { ...dissent, agreesWithReplyId: first.event.id },
    { ...dissent, conclusion: undefined },
  ]) assert.equal((await call(peer, replyTool, { ...request, operationId: 'invalid-dissent-input' })).isError, true);
  for (const [client, request] of [
    [writer, dissent], [peer, { ...dissent, threadId: separate.id }], [peer, { ...dissent, taskId: otherTaskId }],
    [peer, { ...dissent, disagreesWithReplyId: original.id }], [peer, { ...dissent, disagreesWithReplyId: 1500 }],
  ]) failure(await call(client, replyTool, { ...request, operationId: 'invalid-dissent-reference' }), 'review-reply-reference-unavailable');
  const dissented = success(await call(peer, replyTool, dissent));
  assert.equal(dissented.event.position, 'disagree');
  assert.equal(dissented.event.disagreesWithReplyId, first.event.id);
  assert.equal(dissented.event.agreesWithReplyId, undefined);
  assert.deepEqual(success(await call(peer, replyTool, dissent)), { ...dissented, replayed: true });
  failure(await call(peer, replyTool, { ...dissent, disagreesWithReplyId: partial.id }), 'operation-conflict');
  const peerReadback = success(await call(writer, 'get_task', { projectId, taskId, expectedRevision: 1 })).discussion;
  assert.equal(peerReadback.find(({ id }) => id === dissented.event.id).disagreesWithReplyId, first.event.id);

  async function taskHost(id, operation) {
    const { token } = await f.browserPost(path + '/ai-tasks/' + id + '/host-access', owner, { type: 'issue' }, 201, operation);
    const sdk = await f.connect(token, '/api/latex/mcp');
    success(await call(sdk, 'claim_review_task'));
    return sdk;
  }
  const legacy = await taskHost(taskId, 'conclusion-task-host');
  const legacyOnly = success(await call(legacy, replyTool, { threadId: original.id, body: 'Plain reply.', operationId: 'legacy-reply' })).event;
  assert.equal(legacyOnly.conclusion, undefined);
  const manual = { threadId: original.id, expectedRevision: 1, conclusion: 'The evidence supports keeping the value.',
    position: 'agree', agreesWithReplyId: first.event.id, operationId: 'manual-conclusion' };
  assert.equal((await call(legacy, replyTool, { ...manual, expectedRevision: undefined })).isError, true);
  failure(await call(legacy, replyTool, { ...manual, operationId: 'legacy-reply' }), 'operation-conflict');
  const posted = success(await call(legacy, replyTool, manual));
  assert.equal(posted.event.conclusion, manual.conclusion);
  assert.equal(posted.event.agreesWithReplyId, first.event.id);
  const projectWriter = f.db.prepare('SELECT actor FROM latex_mcp_review_reply_writers WHERE project_id = ? AND event_id = ?');
  assert.equal(JSON.parse(projectWriter.get(projectId, first.event.id).actor).mcpClient.name, owner.application.name);
  assert.equal(projectWriter.get(projectId, posted.event.id), undefined);
  assert.deepEqual(success(await call(legacy, replyTool, manual)), posted);
  const legacyDissent = { threadId: original.id, expectedRevision: 1, conclusion: 'The value needs another check.',
    position: 'disagree', disagreesWithReplyId: first.event.id, operationId: 'legacy-dissent' };
  const legacyPosted = success(await call(legacy, replyTool, legacyDissent));
  assert.equal(legacyPosted.event.disagreesWithReplyId, first.event.id);
  assert.equal(legacyPosted.event.agreesWithReplyId, undefined);
  assert.deepEqual(success(await call(legacy, replyTool, legacyDissent)), legacyPosted);
  failure(await call(legacy, replyTool, { ...legacyDissent, operationId: 'legacy-dissent-self', disagreesWithReplyId: legacyPosted.event.id }),
    'review-reply-reference-unavailable');
  failure(await call(legacy, replyTool, { threadId: original.id, operationId: manual.operationId, body: 'Plain reply.' }), 'operation-conflict');
  failure(await call(legacy, replyTool, { ...manual, operationId: 'self-link', agreesWithReplyId: posted.event.id }),
    'review-reply-reference-unavailable');

  const discussion = async (sdk) => success(await call(sdk, 'read_review_discussion', { threadId: original.id, limit: 10 })).recentDiscussion;
  assert.equal((await discussion(legacy)).find(({ id }) => id === first.event.id).conclusion, proposed.conclusion);
  assert.equal((await discussion(legacy)).find(({ id }) => id === legacyPosted.event.id).disagreesWithReplyId, first.event.id);
  const otherHost = await taskHost(otherTaskId, 'other-conclusion-task-host');
  assert.equal((await discussion(otherHost)).find(({ id }) => id === first.event.id).conclusion, undefined);
  const current = success(await call(peer, 'get_task', { projectId, taskId, expectedRevision: 1 })).discussion;
  assert.ok(!current.some(({ id }) => id === posted.event.id || id === legacyOnly.id));
  assert.equal(current.find(({ id }) => id === first.event.id).conclusion, proposed.conclusion);
  failure(await call(peer, replyTool, { ...agreement, operationId: 'private-conclusion-reference', agreesWithReplyId: posted.event.id }),
    'review-reply-reference-unavailable');
  failure(await call(peer, replyTool, { ...dissent, operationId: 'private-dissent-reference', disagreesWithReplyId: legacyPosted.event.id }),
    'review-reply-reference-unavailable');
  assert.deepEqual(success(await call(peer, 'get_task', { projectId, taskId: otherTaskId, expectedRevision: 1 }))
    .discussion.map(({ id }) => id), [original.id]);

  const feed = async (headers) => (await (await f.request(reviewPath + '?after=' + original.id, { headers })).json()).events;
  assert.equal((await feed(signedHeaders(owner))).find(({ id }) => id === partial.id).agreesWithReplyId, first.event.id);
  assert.equal((await feed(signedHeaders(owner))).find(({ id }) => id === dissented.event.id).disagreesWithReplyId, first.event.id);
  const validatedFeed = await readAccountReviewFeed(projectId, original.id, { checkpointOwner: owner.checkpointOwner,
    request: (url, options) => f.request(url, { ...options, headers: { ...signedHeaders(owner), ...options.headers } }) });
  const validatedDissent = validatedFeed.events.find(({ id }) => id === dissented.event.id);
  assert.equal(validatedDissent.disagreesWithReplyId, first.event.id);
  for (const invalid of [{ disagreesWithReplyId: original.id }, { disagreesWithReplyId: dissented.event.id },
    { position: 'agree' }, { agreesWithReplyId: first.event.id }]) {
    await assert.rejects(readAccountReviewFeed(projectId, original.id, { checkpointOwner: owner.checkpointOwner,
      request: async () => new Response(JSON.stringify({ events: [{ ...validatedDissent, ...invalid }], hasMore: false }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }) }));
  }
  assert.equal((await feed({ Cookie: owner.cookie })).find(({ id }) => id === partial.id).conclusion, undefined);
  assert.equal((await f.readSaved(owner, projectId, 1)).files[main], text);

  success(await call(writer, editTool, { projectId, expectedRevision: 1, operationId: 'advance-conclusion-version',
    operations: [{ kind: 'replaceText', path: main, oldText: '\\end{document}', newText: 'A new sentence.\n\\end{document}' }] }));
  failure(await call(peer, replyTool, { ...agreement, expectedRevision: 2, operationId: 'stale-conclusion-reference' }),
    'review-reply-reference-unavailable');
  assert.deepEqual(success(await call(legacy, replyTool, manual)), posted);
  failure(await call(peer, replyTool, { ...dissent, expectedRevision: 2, operationId: 'stale-dissent-reference' }),
    'review-reply-reference-unavailable');
  assert.deepEqual(success(await call(legacy, replyTool, legacyDissent)), legacyPosted);
  const latest = { threadId: original.id, expectedRevision: 2, conclusion: 'Check the newly saved version.', operationId: 'revised-conclusion' };
  const beforeRotation = success(await call(legacy, replyTool, latest)).event;
  const rotated = await taskHost(taskId, 'rotate-conclusion-task-host');
  failure(await call(rotated, replyTool, latest), 'operation-conflict');
  failure(await call(rotated, replyTool, { ...latest, operationId: 'rotated-self-reference', position: 'agree',
    agreesWithReplyId: beforeRotation.id }), 'review-reply-reference-unavailable');
});

test('reads 400 saved manuscript lines through an approved project connection', { timeout: 25_000 }, async t => {
  const f = await fixture(t, { fileVisibility: true, readActivityEnabled: true });
  const owner = await f.login('owner');
  const { sdk: creator } = await f.authorize(owner, null, 'project:create');
  const path = 'main.tex';
  const rows = Array.from({ length: 405 }, (_, index) => `% Checkpoint ${index + 1}`);
  const source = rows.join('\r\n') + '\r\n';
  const { projectId } = success(await call(creator, createTool, { title: 'Reading checkpoints', operationId: 'create-reading-checkpoints',
    template: { kind: 'files', main: path, engine: 'pdflatex', files: [{ path, text: source }] } }));
  const { sdk: reader } = await f.authorize(owner, projectId);
  const read = selection => call(reader, 'read', { projectId, path, expectedRevision: 1, ...selection });
  const firstResult = await read({ fromLine: 1 });
  const first = success(firstResult);
  assert.equal(first.fromLine, 1);
  assert.equal(first.toLine, 400);
  assert.equal(first.nextOffset, rows.slice(0, 400).join('\r\n').length + 2);
  const activityRequest = { checkpointOwner: owner.checkpointOwner,
    request: (url, options) => f.request(url, { ...options, headers: { ...signedHeaders(owner), ...options.headers } }) };
  for (const readActivity of [readMcpReadActivity, readVerifiedMcpActivity]) {
    const activity = await readActivity(projectId, activityRequest);
    assert.equal(activity.length, 1);
    assert.deepEqual([activity[0].path, activity[0].fromLine, activity[0].toLine], [path, 1, 400]);
    assert.equal(activity[0].manageApproval, readActivity === readVerifiedMcpActivity ? true : undefined);
  }
  for (const view of ['mcp-read-activity', 'mcp-activity']) {
    const response = await f.request(`${projectPath}/${projectId}/review?view=${view}`, { headers: signedHeaders(owner) });
    assert.equal(response.status, 200);
    const { activity } = await response.json();
    assert.equal(activity.length, 1);
    const [legacy] = activity;
    assert.equal(legacy.path, path);
    assert.equal(legacy.revision, 1);
    assert.equal(Object.hasOwn(legacy, 'fromLine'), false);
    assert.equal(Object.hasOwn(legacy, 'toLine'), false);
    assert.equal(Object.hasOwn(legacy, 'manageApproval'), false);
  }
  const second = await read({ offset: first.nextOffset });
  assert.deepEqual(success(second), { projectId, revision: 1, path, fromLine: 401, toLine: 405,
    offset: first.nextOffset, nextOffset: null });
  const [firstText, secondText] = [firstResult, second].map(result => result.content[0].text.split('\n\n[More saved source.', 1)[0]);
  assert.equal((firstText + secondText).replace(/^\d+ /gmu, ''), source);

  const lineEnd = rows[0].length;
  const beforeBreak = success(await read({ offset: lineEnd - 1, maxUnits: 2 }));
  assert.equal(beforeBreak.nextOffset, lineEnd);
  const throughBreak = success(await read({ offset: beforeBreak.nextOffset, maxUnits: 2 }));
  assert.equal(throughBreak.nextOffset, lineEnd + 2);
  assert.equal(throughBreak.toLine, 1);
});

test('reads a saved companion file and commits file, folder and compiler changes through MCP', { timeout: 25_000 }, async t => {
  const f = await fixture(t, { fileVisibility: true });
  const owner = await f.login('owner');
  const { sdk: writer, tokens } = await f.authorize(owner, null, 'project:create', 'project:write');
  const main = 'main.tex';
  const original = 'estuary.sty';
  const moved = 'packages/estuary.sty';
  const mainText = '\\documentclass{article}\n\\begin{document}\nEstuary instrument calibration.\n\\end{document}\n';
  const style = ['\\ProvidesPackage{estuary}', ...Array.from({ length: 55 }, (_, index) =>
    '% Calibration checkpoint ' + (index + 1) + ' is recorded as sample 🧪.'), '\\newcommand{\\surveySite}{East Channel}', ''].join('\r\n');
  const styleInfo = { kind: 'text', byteLength: Buffer.byteLength(style), sha256: createHash('sha256').update(style).digest('hex') };
  const created = success(await call(writer, createTool, { title: 'Instrument package', operationId: 'create-style-project',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text: mainText }, { path: original, text: style }] } }));
  const { projectId } = created;
  const list = async (expectedRevision, options = {}) => success(await call(writer, 'list_workspace_files', {
    projectId, expectedRevision, includeFolders: true, ...options,
  }));
  const read = (path, expectedRevision, options = {}) => call(writer, 'read_workspace_file', { projectId, path, expectedRevision, ...options });
  const initial = await list(1);
  assert.deepEqual(initial.folders, []);
  assert.deepEqual(initial.settings, { main, engine: 'pdflatex' });
  assert.deepEqual(initial.files.find(({ path }) => path === original), { path: original, ...styleInfo });
  const prefix = success(await read(original, 1));
  assert.equal(prefix.offset, 0);
  assert.ok(prefix.nextOffset > 0);
  const suffix = success(await read(original, 1, { offset: prefix.nextOffset }));
  assert.equal(suffix.nextOffset, null);
  assert.equal(prefix.text + suffix.text, style);
  assert.equal(prefix.sha256, styleInfo.sha256);
  assert.equal(suffix.sha256, styleInfo.sha256);

  const changes = [
    { kind: 'createFolder', path: 'draft-notes' },
    { kind: 'moveFile', path: original, destination: moved, expectedDigest: styleInfo.sha256 },
    { kind: 'setSettings', engine: 'xelatex' },
  ];
  const reorganized = success(await call(writer, editTool, { projectId, expectedRevision: 1, operationId: 'reorganize-package', operations: changes }));
  assert.equal(reorganized.currentRevision, 2);
  assert.deepEqual(reorganized.changes, [
    { path: 'draft-notes', kind: 'folder', status: 'created' },
    { path: moved, ...styleInfo, from: original, status: 'moved' },
    { kind: 'settings', status: 'updated', engine: 'xelatex' },
  ]);
  failure(await read(original, 2), 'workspace-file-unavailable');
  assert.equal(failure(await read(moved, 1), 'revision-conflict').currentRevision, 2);
  const page = await list(2, { limit: 2 });
  assert.deepEqual(page.folders, ['draft-notes']);
  assert.deepEqual(page.files.map(({ path }) => path), [main]);
  const continued = await list(2, { limit: 2, after: page.nextAfter });
  assert.deepEqual(continued.files, [{ path: moved, ...styleInfo }]);
  assert.deepEqual(continued.settings, { main, engine: 'xelatex' });

  const moveFolder = { projectId, expectedRevision: 2, operationId: 'keep-empty-folder',
    operations: [{ kind: 'moveFolder', path: 'draft-notes', destination: 'field-notes' }] };
  const movedFolder = success(await call(writer, editTool, moveFolder));
  assert.equal(movedFolder.currentRevision, 3);
  assert.deepEqual(movedFolder.changes, [{ path: 'field-notes', from: 'draft-notes', kind: 'folder', status: 'moved' }]);
  const retry = success(await call(writer, editTool, moveFolder));
  assert.equal(retry.replayed, true);
  assert.deepEqual(retry.receipt, movedFolder.receipt);

  const visibilityPath = `${projectPath}/${projectId}/mcp-file-visibility`;
  const preflight = await f.request(visibilityPath, { method: 'OPTIONS', headers: { Origin: siteOrigin,
    'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'accept, x-strata-checkpoint-owner' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'accept, x-strata-checkpoint-owner');
  const oldVisibility = await f.request(visibilityPath, { headers: signedHeaders(owner) });
  assert.equal(oldVisibility.status, 200);
  assert.deepEqual((await oldVisibility.json()).files, [{ path: main, visible: true }]);
  const modernHeaders = { ...signedHeaders(owner), Accept: mcpWorkspaceTextVisibilityAccept };
  const modernVisibility = await f.request(visibilityPath, { headers: modernHeaders });
  assert.equal(modernVisibility.status, 200);
  const { epoch, files } = await modernVisibility.json();
  assert.deepEqual(files.find(({ path }) => path === moved), { path: moved, visible: true });
  const hide = { path: moved, visible: false, revision: 3, epoch };
  const legacyWrite = await f.browserPost(visibilityPath, owner, hide, 400);
  assert.deepEqual(legacyWrite, { error: 'mcp-file-visibility-input' });
  const modernWrite = await f.request(visibilityPath, { method: 'POST', headers: { ...modernHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify(hide) });
  assert.equal(modernWrite.status, 200);
  const restricted = await modernWrite.json();
  assert.equal(restricted.epoch, epoch + 1);
  assert.deepEqual(restricted.files.find(({ path }) => path === moved), { path: moved, visible: false });
  failure(await read(moved, 3), 'workspace-file-unavailable');

  assert.deepEqual(await f.workspaceAdmission(tokens.access_token, 6 * 1024 * 1024), {
    status: 413, body: { error: 'mcp-payload-too-large' },
  });
  const final = await f.readSaved(owner, projectId, 3);
  assert.deepEqual(final.files, { [main]: mainText, [moved]: style });
  assert.deepEqual(final.folders, ['field-notes']);
  assert.equal(final.main, main);
  assert.equal(final.engine, 'xelatex');
  const revisions = f.db.prepare('SELECT revision, digest FROM latex_snapshots WHERE project_id = ? ORDER BY revision').all(projectId);
  assert.deepEqual(revisions.map(({ revision, digest }) => [revision, digest]), [created, reorganized, movedFolder]
    .map(({ receipt }) => [receipt.headRevision, receipt.digest]));
});

test('records the author’s choice between attributed reviews without saving manuscript source', { timeout: 25_000 }, async t => {
  const f = await fixture(t);
  const owner = await f.login('owner');
  const editor = await f.login('editor');
  const viewer = await f.login('viewer');
  const { sdk: codex } = await f.authorize(owner, null, 'project:create', 'project:write', replyScope);
  const main = 'main.tex';
  const topic = 'instrument reporting';
  const earlierText = 'The instruments were sampled daily.';
  const quote = 'The instruments were sampled each morning.';
  const initial = '\\documentclass{article}\n\\begin{document}\n' + earlierText + '\n\\end{document}\n';
  const { projectId } = success(await call(codex, createTool, { title: 'Field Instrument Review', operationId: 'new-instrument-project',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text: initial }] } }));
  const { receipt: saved } = success(await call(codex, editTool, { projectId, expectedRevision: 1, operationId: 'confirm-instrument-schedule',
    operations: [{ kind: 'replaceText', path: main, oldText: earlierText, newText: quote }] }));
  const revision = saved.headRevision;
  assert.equal(revision, 2);
  const path = projectPath + '/' + projectId;
  const review = path + '/review';
  await f.invite(projectId, owner, editor, 'editor');
  await f.invite(projectId, owner, viewer, 'viewer');
  const { sdk: claude } = await f.authorize(editor, projectId, replyScope);
  const from = initial.indexOf(earlierText);
  const thread = await f.browserPost(review, owner, { type: 'thread', aiAccess: true, revision,
    anchor: { path: main, from, to: from + quote.length, quote },
    body: 'How should the methods identify the instruments?' }, 201, 'ask-about-instrument-reporting');
  const makeTask = async (author, instructions, operationId) =>
    (await f.browserPost(path + '/ai-tasks', author, { type: 'create', revision, threadIds: [thread.id], instructions }, 201, operationId)).task;
  const task = await makeTask(owner, 'Compare ways to describe the instrument settings.', 'instrument-reporting-task');
  const editorTask = await makeTask(editor, 'Review the instructions for the field crew.', 'field-crew-task');
  const human = await f.browserPost(review, owner, { type: 'reply', threadId: thread.id,
    expectedAiAccessEventId: thread.id, body: 'The field log is available.' }, 201, 'human-context');
  const postReview = async (sdk, taskId, operationId, summary, point) =>
    success(await call(sdk, replyTool, { projectId, taskId, threadId: thread.id, expectedRevision: revision, operationId,
      structuredReply: { summary, points: [point] } })).event;
  const readDiscussion = async (sdk, taskId) =>
    success(await call(sdk, 'get_task', { projectId, taskId, threadId: thread.id, expectedRevision: revision })).discussion;
  const peerReply = await postReview(codex, editorTask.id, 'field-crew-note', 'Use the field log for training.',
    { topic, stance: 'agree', text: 'The field log describes how the instrument is checked.', option: 'Link the field log in the instructions.' });
  const overview = { topic, stance: 'agree', text: 'The methods can briefly state how observations were sampled.',
    option: 'Summarize the settings in the methods.' };
  const first = await postReview(codex, task.id, 'methods-overview', 'Summarize the settings.', overview);
  const autoRead = (await readDiscussion(claude, task.id)).find(({ id }) => id === first.id);
  assert.ok(autoRead, 'The default task read should include the other AI’s structured reply.');
  assert.equal(autoRead.actor.mcpClient.name, owner.application.name);
  assert.deepEqual(autoRead.structuredReply, { summary: 'Summarize the settings.', points: [overview] });
  const appendix = { topic, stance: 'disagree', text: 'Separate the full settings log from the main method.',
    option: 'Link the dated calibration log in an appendix.' };
  const second = await postReview(claude, task.id, 'methods-counterpoint', 'Link the calibration log.', appendix);
  const current = await readDiscussion(codex, task.id);
  assert.deepEqual(current.filter(({ structuredReply }) => structuredReply).map(({ id, actor, structuredReply }) =>
    ({ id, app: actor.mcpClient.name, points: structuredReply.points })), [
    { id: first.id, app: owner.application.name, points: [overview] },
    { id: second.id, app: editor.application.name, points: [appendix] },
  ]);

  const action = { type: 'decide', taskId: task.id, threadId: thread.id, expectedRevision: revision, topic,
    throughEventId: second.id, previousDecisionId: 0, outcome: 'select', selectedReplyId: second.id, pointIndex: 0 };
  const decide = (actor, input, status, operationId) => f.browserPost(review, actor, input, status, operationId);
  async function refuse(actor, input, operationId, status, error) {
    assert.deepEqual(await decide(actor, input, status, operationId), { error });
  }
  await refuse(viewer, action, 'viewer-verdict', 403, 'edit-access-required');
  await refuse(editor, action, 'unrelated-editor-verdict', 403, 'edit-access-required');
  await refuse({ ...owner, checkpointOwner: editor.checkpointOwner }, action, 'foreign-checkpoint', 409, 'review-session-changed');
  await refuse(owner, { ...action, expectedRevision: revision - 1 }, 'earlier-source', 409, 'revision-conflict');
  await refuse(owner, { ...action, selectedReplyId: human.id }, 'human-reply-as-option', 409, 'review-state-conflict');
  await refuse(owner, { ...action, selectedReplyId: peerReply.id }, 'other-task-reply-as-option', 409, 'review-state-conflict');
  await refuse(owner, { ...action, selectedReplyId: first.id, throughEventId: first.id }, 'earlier-discussion', 409, 'review-state-conflict');
  await refuse(owner, { ...action, previousDecisionId: human.id }, 'incorrect-prior-decision', 409, 'review-state-conflict');
  await refuse(owner, { ...action, pointIndex: 1 }, 'invented-review-point', 409, 'review-state-conflict');
  await refuse(owner, { ...action, topic: 'a'.repeat(121) }, 'overlong-review-topic', 400, 'review-input');

  const room = await f.openRoom(editor, projectId);
  const [notice, decision] = await Promise.all([room.nextReview(), decide(owner, action, 201, 'owner-verdict')]);
  assert.equal(notice.eventId, decision.id);
  assert.deepEqual({ type: decision.type, threadId: decision.threadId, revision: decision.revision, body: decision.body, actor: decision.actor },
    { type: 'reply', threadId: thread.id, revision, body: appendix.option,
      actor: { id: accountProjectMemberId(projectId, owner.accountId), role: 'owner', displayName: owner.displayName } });
  assert.deepEqual(decision.reviewDecision, { taskId: task.id, topic, throughEventId: second.id, previousDecisionId: 0,
    outcome: 'select', selectedReplyId: second.id, pointIndex: 0 });
  assert.deepEqual(decision.unselectedOptions, [{ replyId: first.id, pointIndex: 0 }]);
  async function decideAsTaskCreator() {
    assert.deepEqual(await decide(owner, action, 200, 'owner-verdict'), decision);
    await refuse(owner, { ...action, selectedReplyId: first.id }, 'owner-verdict', 409, 'operation-conflict');
    await refuse(owner, action, 'superseded-choice', 409, 'review-state-conflict');
    return decide(editor, { ...action, taskId: editorTask.id, throughEventId: peerReply.id, selectedReplyId: peerReply.id },
      201, 'editor-verdict');
  }
  const [nextNotice, editorDecision] = await Promise.all([room.nextReview(), decideAsTaskCreator()]);
  assert.equal(nextNotice.eventId, editorDecision.id);
  assert.equal(editorDecision.actor.role, 'editor');
  assert.equal(editorDecision.actor.displayName, editor.displayName);
  const revisionNote = 'Describe the instrument in the methods and link the dated log.';
  const custom = await decide(owner, { type: 'decide', taskId: task.id, threadId: thread.id, expectedRevision: revision, topic,
    throughEventId: second.id, previousDecisionId: decision.id, outcome: 'custom', reason: revisionNote }, 201, 'refine-owner-verdict');
  assert.equal(custom.body, revisionNote);
  assert.deepEqual(custom.reviewDecision, { taskId: task.id, topic, throughEventId: second.id,
    previousDecisionId: decision.id, outcome: 'custom', reason: revisionNote });
  const discussion = await readDiscussion(claude, task.id);
  assert.equal(custom.unselectedOptions, undefined);
  assert.equal(editorDecision.unselectedOptions, undefined);
  assert.deepEqual(discussion.find(item => item.id === decision.id).unselectedOptions, decision.unselectedOptions);
  assert.deepEqual(discussion.filter(({ reviewDecision }) => reviewDecision).map(({ id, reviewDecision }) => ({ id, reviewDecision })),
    [decision, custom].map(({ id, reviewDecision }) => ({ id, reviewDecision })));

  const feed = await f.request(review + '?after=0', { headers: signedHeaders(viewer) });
  assert.equal(feed.status, 200);
  const { events } = await feed.json();
  assert.deepEqual(events.filter(({ reviewDecision }) => reviewDecision), [decision, editorDecision, custom]);
  assert.deepEqual(events.filter(({ type }) => type === 'resolve'), []);
  const currentHead = f.db.prepare('SELECT project.revision, snapshot.id AS snapshotId, snapshot.digest ' +
    'FROM latex_projects AS project JOIN latex_snapshots AS snapshot ON snapshot.id = project.head_snapshot_id WHERE project.id = ?').get(projectId);
  assert.deepEqual({ ...currentHead }, { revision, snapshotId: saved.snapshotId, digest: saved.digest });
  const files = { [main]: initial.replace(earlierText, quote) };
  assert.deepEqual((await f.readSaved(viewer, projectId, revision)).files, files);
  assert.deepEqual(snapshot(room.doc).files, files);
});

test('selects only a reviewer’s current option and preserves earlier human decisions in both task reads', { timeout: 25_000 }, async t => {
  const f = await fixture(t);
  const owner = await f.login('owner');
  const editor = await f.login('editor');
  const { sdk: firstApp } = await f.authorize(owner, null, 'project:create', replyScope);
  const main = 'estuary.tex';
  const quote = 'Le capteur est vérifié à marée basse.';
  const text = '\\documentclass{article}\n\\begin{document}\n' + quote + '\n\\end{document}\n';
  const { projectId } = success(await call(firstApp, createTool, { title: 'Les capteurs de marée', operationId: 'start-estuary',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text }] } }));
  await f.invite(projectId, owner, editor, 'editor');
  const { sdk: secondApp } = await f.authorize(editor, projectId, replyScope);
  const { sdk: sameReviewer } = await f.authorize(owner, projectId, replyScope);
  const { sdk: otherAppForOwner } = await f.authorize({ ...owner, application: editor.application }, projectId, replyScope);
  const review = projectPath + '/' + projectId + '/review';
  const from = text.indexOf(quote);
  const open = (body, key) => f.browserPost(review, owner, { type: 'thread', aiAccess: true, revision: 1,
    anchor: { path: main, from, to: from + quote.length, quote }, body }, 201, key);
  const thread = await open('Quand vérifier le capteur ?', 'check-transducer');
  const otherThread = await open('Comment citer le carnet ?', 'cite-log');
  const taskInput = { type: 'create', revision: 1, threadIds: [thread.id, otherThread.id] };
  const tasks = projectPath + '/' + projectId + '/ai-tasks';
  const { task } = await f.browserPost(tasks, editor, { ...taskInput, instructions: 'Comparer les calendriers.' }, 201, 'compare');
  const { task: otherTask } = await f.browserPost(tasks, owner, { ...taskInput, instructions: 'Vérifier les dates du carnet.' }, 201, 'dates');
  const scope = { projectId, taskId: task.id, threadId: thread.id, expectedRevision: 1 };
  const reply = async (sdk, key, fields, overrides) => success(await call(sdk, replyTool,
    { ...scope, ...overrides, operationId: key, ...fields })).event;
  const point = (topic, option) => ({ topic, stance: 'agree', text: option, option });
  const note = (summary, points) => ({ structuredReply: { summary, points } });
  const topic = 'calibration';
  const first = await reply(firstApp, 'initial-option', note('Vérifier tous les mois.', [point(topic, 'Contrôle mensuel.')]));
  const second = await reply(secondApp, 'alternative', note('建议保留两次核查。', [point(topic, '每两周核查。')]));
  await f.browserPost(review, editor, { type: 'reply', threadId: thread.id, expectedAiAccessEventId: thread.id,
    body: 'Le carnet de terrain vient d’arriver.' }, 201, 'field-log-arrived');
  const choose = (selection, through, previous = 0, pointIndex = 0) => ({ type: 'decide', threadId: thread.id, taskId: task.id,
    expectedRevision: 1, topic, throughEventId: through.id, previousDecisionId: previous, outcome: 'select',
    selectedReplyId: selection.id, pointIndex });
  const decide = (key, action, status) => f.browserPost(review, owner, action, status, key);
  const conflict = async (key, action) => assert.deepEqual(await decide(key, action, 409), { error: 'review-state-conflict' });
  const original = choose(first, second);
  const saved = await decide('initial-ruling', original, 201);
  const addition = await reply(sameReviewer, 'new-units', note('Préciser les unités.', [point('units', 'Employer des mètres.')]));
  await reply(sameReviewer, 'other-thread', { body: 'Je retire cet avis sur la citation.' }, { threadId: otherThread.id });
  await reply(sameReviewer, 'other-task', { body: 'Je retire cet avis sur les dates.' }, { taskId: otherTask.id });
  const retained = await decide('after-units', choose(first, addition, saved.id), 201);
  assert.equal(retained.body, first.structuredReply.points[0].option);

  const corrected = await reply(sameReviewer, 'correct-calibration', note('Utiliser le contrôle hebdomadaire.', [
    point('CALIBRATION', 'Contrôle de printemps.'), point('Ｃａｌｉｂｒａｔｉｏｎ', 'Contrôle hebdomadaire.'),
  ]));
  await conflict('old-discussion', choose(first, addition, retained.id));
  await conflict('superseded-suggestion', choose(first, corrected, retained.id));
  await conflict('earlier-duplicate-topic', choose(corrected, corrected, retained.id));
  const independent = await reply(otherAppForOwner, 'independent-app', { body: 'Je retire mon propre avis.' });
  const peer = await decide('other-reviewer', choose(second, independent, retained.id), 201);
  assert.equal(peer.body, second.structuredReply.points[0].option);
  const current = await decide('corrected-option', choose(corrected, independent, peer.id, 1), 201);
  assert.equal(current.body, corrected.structuredReply.points[1].option);
  assert.deepEqual(await decide('initial-ruling', original, 200), saved);

  const question = await reply(firstApp, 'no-current-option', note('Données à confirmer.',
    [{ topic, stance: 'disagree', text: 'Attendre les mesures.' }]));
  await conflict('option-removed', choose(corrected, question, current.id, 1));
  const withdrawn = [];
  for (const [key, fields] of [
    ['plain', { body: 'Je retire ma proposition.' }],
    ['summary', { structuredReply: { summary: 'Je retire mes recommandations.' } }],
    ['empty', note('Je retire ces recommandations.', [])],
  ]) {
    const offer = await reply(firstApp, 'offer-' + key, note('Proposition provisoire.', [point(topic, 'Recalibrer en juin.')]));
    const withdrawal = await reply(sameReviewer, 'withdraw-' + key, fields);
    await conflict('discard-' + key, choose(offer, withdrawal, current.id));
    withdrawn.push(withdrawal.id);
  }
  const decisions = [saved, retained, peer, current];
  for (const sdk of [firstApp, secondApp]) {
    const history = [];
    let after = 0;
    do {
      const page = success(await call(sdk, 'get_task', { ...scope, after, limit: 6 }));
      history.push(...page.discussion);
      if (page.nextAfter !== undefined) assert.ok(page.nextAfter > after);
      after = page.nextAfter;
    } while (after !== undefined);
    assert.deepEqual(history.filter(event => event.reviewDecision).map(({ id, body, reviewDecision }) => ({ id, body, reviewDecision })),
      decisions.map(({ id, body, reviewDecision }) => ({ id, body, reviewDecision })));
    assert.deepEqual(history.filter(event => withdrawn.includes(event.id)).map(event => event.id), withdrawn);
  }
  assert.deepEqual((await f.readSaved(owner, projectId, 1)).files, { [main]: text });
});

test('starts an attributed standalone MCP comment on an exact saved passage', { timeout: 25_000 }, async t => {
  const f = await fixture(t, { fileVisibility: true });
  const [owner, editor, viewer] = [await f.login('owner'), await f.login('editor'), await f.login('viewer')];
  const { sdk: creator } = await f.authorize(owner, null, 'project:create');
  const path = 'main.tex';
  const hidden = 'unshared.tex';
  const quote = '独立复核，检查这个截图。🧪\r\n' + '校'.repeat(1_600);
  const source = ['% Repeated', quote, '% Repeated'].join('\r\n');
  const { projectId } = success(await call(creator, createTool, { title: 'Independent source comments', operationId: 'create-standalone-comment',
    template: { kind: 'files', main: path, engine: 'pdflatex', files: [{ path, text: source }, { path: hidden, text: 'Owner notes.' }] } }));
  await f.invite(projectId, owner, editor, 'editor');
  await f.invite(projectId, owner, viewer, 'viewer');
  const prefix = `${projectPath}/${projectId}`;
  const from = source.indexOf(quote);
  const human = await f.browserPost(prefix + '/review', owner, {
    type: 'thread', revision: 1, anchor: { path, from, to: from + quote.length, quote }, body: 'Researchers only.',
  }, 201, 'people-only-comment-neighbor');
  assert.equal(human.aiAccess, false);
  await f.browserPost(prefix + '/mcp-file-visibility', owner, { path: hidden, visible: false, revision: 1, epoch: 0 }, 200);
  const noWrite = (await f.authorize(editor, projectId, replyScope)).sdk;
  const writer = (await f.authorize(editor, projectId, createCommentScope)).sdk;
  const observer = (await f.authorize(viewer, projectId, createCommentScope)).sdk;
  const reader = await f.personalToken(owner, projectId, 'Independent read-only reviewer', 'source', 'review', 'review:read-comments');
  const toolName = 'create_comment';
  const tools = async sdk => (await sdk.listTools()).tools.map(tool => tool.name);
  assert.ok(!(await tools(noWrite)).includes(toolName));
  assert.ok(!(await tools(reader)).includes(toolName));
  assert.ok((await tools(writer)).includes(toolName));
  assert.equal(success(await call(writer, connectionTool, { projectId })).project.canCreateComment, true);
  assert.equal(success(await call(observer, connectionTool, { projectId })).project.canCreateComment, false);
  const body = '请核对这条证据再决定是否需要改稿。' + '证'.repeat(3_983);
  assert.ok(body.length <= 4_000 && Buffer.byteLength(JSON.stringify({ quote, body })) > 16_384);
  const input = { projectId, path, revision: 1, quote, body, operationId: 'open-attributed-comment' };
  const create = fields => call(writer, toolName, { ...input, ...fields });
  failure(await call(observer, toolName, input), 'access-denied');
  failure(await create({ revision: 2 }), 'revision-conflict');
  failure(await create({ quote: '% Repeated' }), 'review-comment-quote-ambiguous');
  failure(await create({ quote: 'Nothing here.' }), 'review-comment-quote-missing');
  failure(await create({ quote: '🧪\r' }), 'review-comment-create-input');
  failure(await create({ path: hidden, quote: 'Owner notes.' }), 'manuscript-file-unavailable');

  const before = await f.readSaved(owner, projectId, 1);
  const room = await f.openRoom(owner, projectId);
  const notice = room.nextReview();
  const receipts = (await Promise.all([create({}), create({}), create({})])).map(success);
  assert.equal(receipts.filter(result => result.replayed).length, 2);
  assert.equal(new Set(receipts.map(result => result.commentId)).size, 1);
  const { commentId, replayed, ...receipt } = receipts.find(result => !result.replayed);
  assert.equal(replayed, false);
  assert.deepEqual(receipts.find(result => result.replayed), { ...receipt, commentId, replayed: true });
  assert.equal((await notice).eventId, commentId);
  failure(await create({ body: 'Different comment for the same retry key.' }), 'operation-conflict');
  assert.deepEqual(await f.readSaved(owner, projectId, 1), before);
  assert.deepEqual(success(await call(writer, 'list_review_tasks', { projectId })).tasks, []);
  const feed = await readAccountReviewFeed(projectId, 0, { checkpointOwner: owner.checkpointOwner,
    request: (url, options) => f.request(url, { ...options, headers: { ...signedHeaders(owner), ...options.headers } }) });
  assert.deepEqual(feed.events.map(event => event.id), [human.id, commentId]);
  const event = feed.events.find(entry => entry.id === commentId);
  assert.deepEqual(event.actor, { id: accountProjectMemberId(projectId, editor.accountId), role: 'editor', kind: 'ai',
    displayName: editor.displayName, mcpClient: { kind: 'oauth', name: editor.application.name } });
  assert.deepEqual([event.anchor.path, event.anchor.from, event.anchor.to, event.anchor.quote], [path, from, from + quote.length, quote]);
  assert.equal(event.assistantSuggestion, undefined);
  const legacy = await f.request(prefix + '/review?after=0', { headers: { Cookie: owner.cookie } });
  assert.equal(legacy.status, 200);
  assert.equal((await legacy.json()).events.at(-1).actor.mcpClient, undefined);
  const readComment = id => call(reader, 'get_comment', { projectId, id, expectedRevision: 1 });
  const verifyAuthor = async ({ id, actor: member }) => {
    const actor = success(await readComment(id)).comment.actor;
    assert.notEqual(actor.id, member.id);
    assert.deepEqual(actor, { ...member, id: actor.id });
    const { comments } = success(await call(reader, 'list_comments', { projectId, author: actor.id }));
    assert.deepEqual(comments.map(row => [row.id, row.actor]), [[id, actor]]);
    const { comment, discussion } = success(await readComment(id));
    assert.deepEqual(comment.actor, actor);
    assert.deepEqual(discussion[0].actor, actor);
    return discussion;
  };
  const discussion = await verifyAuthor(event);
  assert.deepEqual(discussion.map(entry => [entry.body, entry.actor.kind]), [[body, 'ai']]);
  failure(await readComment(human.id), 'review-comment-missing');

  await f.browserPost(prefix + '/review', editor, { type: 'ai-access', threadId: commentId, aiAccess: false,
    expectedAiAccessEventId: commentId }, 201, 'close-ai-access-standalone-comment');
  failure(await create({}), 'review-comment-missing');
  failure(await readComment(commentId), 'review-comment-missing');
  assert.equal(f.db.prepare('SELECT count(*) AS total FROM latex_mcp_review_comment_writers WHERE project_id = ?').get(projectId).total, 1);

  const tokenName = 'Scoped markup assistant';
  const personal = await f.personalToken(editor, projectId, tokenName, 'source', 'review', createCommentScope);
  const personalTools = await tools(personal);
  assert.ok(personalTools.includes(toolName) && !personalTools.includes('get_comment') && !personalTools.includes(replyTool));
  const connection = success(await call(personal, connectionTool, { projectId }));
  assert.ok(connection.permissions.includes(createCommentScope));
  assert.equal(connection.project.canCreateComment, true);
  const tokenReceipt = success(await call(personal, toolName, input));
  assert.equal(tokenReceipt.replayed, false);
  assert.notEqual(tokenReceipt.commentId, commentId);
  assert.deepEqual(success(await call(personal, toolName, input)), { ...tokenReceipt, replayed: true });
  const refreshed = await readAccountReviewFeed(projectId, 0, { checkpointOwner: owner.checkpointOwner,
    request: (url, options) => f.request(url, { ...options, headers: { ...signedHeaders(owner), ...options.headers } }) });
  const tokenEvent = refreshed.events.find(entry => entry.id === tokenReceipt.commentId);
  assert.deepEqual(tokenEvent.actor, { id: accountProjectMemberId(projectId, editor.accountId), role: 'editor', kind: 'ai',
    displayName: editor.displayName, mcpClient: { kind: 'personal', name: tokenName } });
  assert.deepEqual(tokenEvent.anchor, event.anchor);
  assert.equal(tokenEvent.assistantSuggestion, undefined);
  assert.deepEqual((await verifyAuthor(tokenEvent)).map(entry => entry.body), [body]);
  await f.browserPost(prefix + '/review', editor, { type: 'ai-access', threadId: tokenReceipt.commentId, aiAccess: false,
    expectedAiAccessEventId: tokenReceipt.commentId }, 201, 'close-personal-ai-access-standalone-comment');
  failure(await call(personal, toolName, input), 'review-comment-missing');
  failure(await readComment(tokenReceipt.commentId), 'review-comment-missing');
  assert.equal(f.db.prepare('SELECT count(*) AS total FROM latex_mcp_review_comment_writers WHERE project_id = ?').get(projectId).total, 2);
  assert.deepEqual(await f.readSaved(owner, projectId, 1), before);
});

test('keeps People only comments and their tasks out of existing MCP connections', { timeout: 25_000 }, async t => {
  const f = await fixture(t);
  const owner = await f.login('owner');
  const editor = await f.login('editor');
  const viewer = await f.login('viewer');
  const { sdk: first } = await f.authorize(owner, null, 'project:create', replyScope);
  const main = 'main.tex';
  const quote = 'The field protocol follows \\cite{estuary2025}.';
  const alternate = 'Confirm the serial-number log.';
  const manuscript = ['\\documentclass{article}', '\\begin{document}', quote, alternate,
    '\\bibliography{refs}', '\\end{document}', ''].join('\n');
  const bibliography = '@article{estuary2025, title={Estuary Instrument Protocol}, year={2025}}\n';
  const { projectId } = success(await call(first, createTool, { title: 'Private Field Discussion', operationId: 'new-private-discussion',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text: manuscript }, { path: 'refs.bib', text: bibliography }] } }));
  const project = projectPath + '/' + projectId;
  const review = project + '/review';
  const tasks = project + '/ai-tasks';
  await f.invite(projectId, owner, editor, 'editor');
  await f.invite(projectId, owner, viewer, 'viewer');
  const { sdk: second } = await f.authorize(editor, projectId, replyScope);
  const read = await f.personalToken(owner, projectId, 'Instrument discussion permission check',
    'source', 'review', 'review:read-comments', 'evidence', 'propose-evidence');
  const expectedRevision = 1;
  const selection = { projectId, expectedRevision };
  const privateBody = 'Review marker: private calibration notes for the authors.';
  const publicBody = 'Review marker: public calibration checklist for the reviewers.';
  const makeThread = (author, text, body, operationId, aiAccess) => {
    const from = manuscript.indexOf(text);
    assert.ok(from >= 0);
    return f.browserPost(review, author, { type: 'thread', revision: expectedRevision,
      anchor: { path: main, from, to: from + text.length, quote: text }, body, ...(aiAccess === undefined ? {} : { aiAccess }) },
      201, operationId);
  };
  const publicThread = await makeThread(owner, alternate, publicBody, 'explicit-ai-discussion', true);
  const privateThread = await makeThread(editor, quote, privateBody, 'default-private-discussion');
  assert.equal(privateThread.aiAccess, false);
  const makeTask = (threadIds, instructions, operationId, status = 201) =>
    f.browserPost(tasks, owner, { type: 'create', revision: expectedRevision, threadIds, instructions }, status, operationId);
  const toggle = (author, threadId, aiAccess, expectedAiAccessEventId, operationId, status = 201) =>
    f.browserPost(review, author, { type: 'ai-access', threadId, aiAccess, expectedAiAccessEventId }, status, operationId);
  const comment = input => call(read, 'get_comment', { ...selection, id: privateThread.id, ...input });
  const listComments = input => call(read, 'list_comments', { ...selection, ...input });
  const search = input => call(read, 'search', { ...selection, query: 'Review marker', ...input });
  const listedTasks = async () => success(await call(first, 'list_review_tasks', { projectId })).tasks.map(({ id }) => id);
  assert.deepEqual(success(await listComments()).comments.map(({ id }) => id), [publicThread.id]);
  failure(await comment(), 'review-comment-missing');
  assert.deepEqual(success(await search({ in: 'comments' })).matches.map(({ threadId }) => threadId), [publicThread.id]);
  assert.equal((await makeTask([privateThread.id], 'Attempted unapproved review', 'blocked-private-task', 409)).error,
    'review-ai-access-required');
  assert.equal((await toggle(editor, publicThread.id, false, publicThread.id, 'not-the-author', 403)).error,
    'review-ai-access-manager-required');
  assert.equal((await toggle(viewer, privateThread.id, true, privateThread.id, 'viewer-toggle', 403)).error, 'edit-access-required');

  const enabled = await toggle(editor, privateThread.id, true, privateThread.id, 'author-allows-ai');
  assert.equal(enabled.threadId, privateThread.id);
  assert.equal(enabled.aiAccess, true);
  assert.deepEqual(await listedTasks(), []);
  assert.equal(f.db.prepare('SELECT count(*) AS tasks FROM latex_ai_tasks WHERE project_id = ?').get(projectId).tasks, 0);
  assert.deepEqual(success(await comment()).discussion.map(({ id, body }) => ({ id, body })),
    [{ id: privateThread.id, body: privateBody }]);
  const { task } = await makeTask([privateThread.id, publicThread.id], 'Check both parts of the field protocol.', 'explicit-mixed-review');
  const { task: publicTask } = await makeTask([publicThread.id], 'Check the serial-number log only.', 'explicit-public-review');
  const scoped = { ...selection, taskId: task.id, threadId: privateThread.id };
  const firstReply = { ...scoped, operationId: 'reviewer-one-reads', body: 'I checked the dated field protocol.' };
  const { event: one } = success(await call(first, replyTool, firstReply));
  const humanReply = (person, body, id, expectedAiAccessEventId = enabled.id) => f.browserPost(review, person,
    { type: 'reply', threadId: privateThread.id, body, expectedAiAccessEventId }, 201, id);
  const ownerTurn = await humanReply(owner, 'Please keep the exact dates with the recommendation.', 'owner-comments-mid-review');
  const editorTurn = await humanReply(editor, 'I also verified the paper copy of the log.', 'editor-comments-mid-review');
  assert.ok(success(await call(second, 'get_task', scoped)).discussion.some(({ id, body }) => id === one.id && body === firstReply.body));
  const secondReply = { ...scoped, operationId: 'reviewer-two-reads', body: 'I checked the checklist independently.' };
  const { event: two } = success(await call(second, replyTool, secondReply));
  const writers = [
    { client: first, actor: owner, role: 'owner', previous: firstReply },
    { client: second, actor: editor, role: 'editor', previous: secondReply },
  ];
  const expectedTurns = [
    { id: privateThread.id, body: privateBody, name: editor.displayName, role: 'editor' },
    { id: one.id, body: one.body, name: owner.displayName, role: 'owner', kind: 'ai', client: owner.application.name },
    { id: ownerTurn.id, body: ownerTurn.body, name: owner.displayName, role: 'owner' },
    { id: editorTurn.id, body: editorTurn.body, name: editor.displayName, role: 'editor' },
    { id: two.id, body: two.body, name: editor.displayName, role: 'editor', kind: 'ai', client: editor.application.name },
  ];
  for (const client of [first, second]) {
    const { discussion } = success(await call(client, 'get_task', scoped));
    assert.deepEqual(discussion.map(({ id, body, actor }) => ({ id, body, name: actor.displayName, role: actor.role,
      ...(actor.kind === undefined ? {} : { kind: actor.kind, client: actor.mcpClient?.name }) })), expectedTurns);
  }
  assert.equal(success(await call(first, 'read_review_source', scoped)).path, main);
  const citation = { ...scoped, key: 'estuary2025' };
  assert.equal(success(await call(first, 'read_review_citation', citation)).key, 'estuary2025');
  const evidence = { projectId, taskId: task.id };
  assert.equal(success(await call(read, 'get_evidence', evidence)).taskId, task.id);
  const evidenceInput = { ...scoped, operationId: 'calibration-evidence', title: 'Serial numbers recorded',
    why: 'Confirm the instrument numbers in the field log.', kind: 'note', data: { text: 'The serial numbers appear in the dated log.' } };
  assert.equal(success(await call(read, 'attach_evidence', evidenceInput)).taskId, task.id);

  const { token: taskToken } = await f.browserPost(tasks + '/' + task.id + '/host-access', owner, { type: 'issue' }, 201, 'manual-task-token');
  const { token: projectToken } = await f.browserPost(project + '/ai-host-access', owner,
    { type: 'issue', grantId: null, scopeVersion: 0, taskIds: [task.id, publicTask.id] }, 201, 'manual-project-token');
  const legacy = await f.connect(taskToken, '/api/latex/mcp');
  const legacyProject = await f.connect(projectToken, '/api/latex/mcp');
  for (const scoped of [legacy, legacyProject]) assert.ok(!(await toolNames(scoped)).includes('list_templates'));
  const claim = success(await call(legacy, 'claim_review_task'));
  assert.ok(claim.threads.some(({ thread }) => thread.id === privateThread.id && thread.body === privateBody));
  assert.deepEqual(success(await call(legacyProject, 'list_review_tasks')).taskIds, [task.id, publicTask.id]);
  success(await call(legacyProject, 'claim_review_task', { taskId: task.id }));
  const commentPage = success(await listComments({ limit: 1 }));
  assert.equal(commentPage.comments[0].id, publicThread.id);
  assert.ok(commentPage.nextCursor);
  const searchPage = success(await search({ in: 'comments', limit: 1 }));
  assert.ok(searchPage.nextCursor);
  const allStart = success(await search({ in: 'all' }));
  assert.ok(allStart.nextCursor);
  const taskPage = success(await call(first, 'get_task', { ...scoped, limit: 1 }));
  assert.ok(taskPage.nextAfter);
  const wait = 'wait_for_review_updates';
  const previous = success(await call(legacy, wait, { after: claim.reviewCursor }));
  await makeThread(owner, alternate, 'This private note is unrelated to the task.', 'private-sibling-discussion');
  assert.equal(success(await call(legacy, 'claim_review_task')).reviewCursor, claim.reviewCursor);
  assert.deepEqual(success(await call(legacy, wait, { after: previous.nextAfter, statusCursor: previous.statusCursor })), previous);
  assert.deepEqual(success(await listComments({ limit: 1, cursor: commentPage.nextCursor })).comments.map(({ id }) => id), [privateThread.id]);
  assert.deepEqual(success(await search({ in: 'comments', limit: 1, cursor: searchPage.nextCursor })).matches.map(({ threadId }) => threadId),
    [privateThread.id]);
  const pending = call(legacy, wait, { after: previous.nextAfter, statusCursor: previous.statusCursor, timeoutMs: 2000 })
    .then(result => ({ result }), error => ({ error }));
  await new Promise(resolve => setTimeout(resolve, 70));
  const disabled = await toggle(owner, privateThread.id, false, enabled.id, 'owner-pauses-ai');
  assert.equal(disabled.aiAccess, false);
  assert.deepEqual(await toggle(editor, privateThread.id, true, enabled.id, 'stale-author-choice', 409), {
    error: 'review-ai-access-conflict', aiAccess: false, aiAccessEventId: disabled.id,
  });
  async function requireLegacyDenial(settled) {
    const { result, error } = await settled;
    if (error) assert.equal(error.code, 401);
    else failure(result, 'access-denied');
  }
  const legacyOutcome = request => request.then(result => ({ result }), error => ({ error }));
  await requireLegacyDenial(pending);
  await requireLegacyDenial(legacyOutcome(call(legacy, 'read_review_discussion', { threadId: privateThread.id })));
  await requireLegacyDenial(legacyOutcome(call(legacy, 'list_review_evidence')));
  await requireLegacyDenial(legacyOutcome(call(legacyProject, 'read_review_task_status', { taskId: task.id })));
  assert.deepEqual(success(await call(legacyProject, 'list_review_tasks')).taskIds, [publicTask.id]);

  assert.deepEqual(await listedTasks(), [publicTask.id]);
  failure(await comment(), 'review-comment-missing');
  failure(await listComments({ limit: 1, cursor: commentPage.nextCursor }), 'review-comments-cursor');
  failure(await search({ in: 'comments', limit: 1, cursor: searchPage.nextCursor }), 'review-comments-cursor');
  failure(await search({ in: 'all', cursor: allStart.nextCursor }), 'review-comments-cursor');
  assert.deepEqual(success(await search({ in: 'comments' })).matches.map(({ threadId }) => threadId), [publicThread.id]);
  failure(await call(second, 'get_task', { ...scoped, after: taskPage.nextAfter }), 'access-denied');
  failure(await call(first, 'read_review_source', { ...scoped, threadId: publicThread.id }), 'access-denied');
  failure(await call(first, 'read_review_citation', citation), 'access-denied');
  failure(await call(read, 'get_evidence', evidence), 'access-denied');
  failure(await call(read, 'attach_evidence', evidenceInput), 'access-denied');
  const resumedReply = { ...scoped, operationId: 'reply-after-restoring-ai', body: 'I reviewed the dated protocol again.' };
  for (const { client, previous } of writers) {
    failure(await call(client, 'get_task', scoped), 'access-denied');
    failure(await call(client, replyTool, previous), 'access-denied');
    failure(await call(client, replyTool, resumedReply), 'access-denied');
  }
  const ownerFollowup = await humanReply(owner, 'Keep this correction for the human coauthors.', 'private-owner-followup', disabled.id);
  const editorFollowup = await humanReply(editor, 'I will update the notes during our meeting.', 'private-editor-followup', disabled.id);
  const feed = await f.request(review + '?after=0', { headers: signedHeaders(viewer) });
  assert.equal(feed.status, 200);
  const { events, aiAccessSupported, viewerMemberId } = await feed.json();
  assert.equal(aiAccessSupported, true);
  assert.equal(viewerMemberId, accountProjectMemberId(projectId, viewer.accountId));
  assert.ok(events.find(({ id, body }) => id === privateThread.id && body === privateBody));
  assert.deepEqual(events.filter(({ id }) => id === ownerFollowup.id || id === editorFollowup.id).map(({ actor }) => [actor.displayName, actor.role]),
    [[owner.displayName, 'owner'], [editor.displayName, 'editor']]);
  assert.equal(events.find(({ id }) => id === disabled.id).aiAccess, false);
  assert.deepEqual(success(await search({ in: 'comments', query: 'human coauthors' })).matches, []);
  assert.equal(success(await call(read, 'read', { ...selection, path: main })).path, main);
  assert.deepEqual((await f.readSaved(viewer, projectId, expectedRevision)).files, { [main]: manuscript, 'refs.bib': bibliography });

  const restored = await toggle(editor, privateThread.id, true, disabled.id, 'author-restores-ai');
  assert.equal(restored.aiAccess, true);
  assert.deepEqual(await listedTasks(), [task.id, publicTask.id]);
  const resumedIds = [];
  for (const { client, actor, role, previous } of writers) {
    const discussion = success(await call(client, 'get_task', scoped)).discussion;
    assert.ok(discussion.some(({ id, body }) => id === one.id && body === firstReply.body));
    assert.ok(discussion.some(({ id, body }) => id === two.id && body === secondReply.body));
    // Restoring the thread's audience also restores access to its existing human discussion.
    for (const { id, body } of [ownerFollowup, editorFollowup]) {
      assert.ok(discussion.some(turn => turn.id === id && turn.body === body));
    }
    assert.equal(success(await call(client, replyTool, previous)).replayed, true);
    const resumed = success(await call(client, replyTool, resumedReply));
    assert.equal(resumed.replayed, false);
    assert.notEqual(resumed.event.actor.id, accountProjectMemberId(projectId, actor.accountId));
    assert.deepEqual(resumed.event.actor, {
      id: resumed.event.replyAuthorId, role, displayName: actor.displayName,
      kind: 'ai', mcpClient: { kind: 'oauth', name: actor.application.name },
    });
    resumedIds.push(resumed.event.id);
  }
  assert.equal(new Set(resumedIds).size, writers.length);
  for (const client of [first, second]) {
    const discussion = success(await call(client, 'get_task', scoped)).discussion;
    assert.deepEqual(discussion.filter(({ id }) => resumedIds.includes(id)).map(({ id }) => id), resumedIds);
  }

  await f.revoke(editor);
  const afterRevoke = { ...scoped, operationId: 'reply-after-editor-revocation', body: 'The signed owner continues the review.' };
  await assert.rejects(call(second, 'get_task', scoped), { code: 401 });
  await assert.rejects(call(second, replyTool, resumedReply), { code: 401 });
  await assert.rejects(call(second, replyTool, afterRevoke), { code: 401 });
  const continued = success(await call(first, replyTool, afterRevoke));
  assert.equal(continued.replayed, false);
  const discussion = success(await call(first, 'get_task', scoped)).discussion;
  assert.deepEqual(discussion.filter(({ id }) => resumedIds.includes(id)).map(({ id }) => id), resumedIds);
  assert.ok(discussion.some(({ id, body }) => id === continued.event.id && body === afterRevoke.body));
  assert.deepEqual((await f.readSaved(editor, projectId, expectedRevision)).files, { [main]: manuscript, 'refs.bib': bibliography });
  await toggle(owner, privateThread.id, false, restored.id, 'owner-closes-restored-ai-access');

  // Reproduce the stored root shape from before comments had an AI access setting.
  const database = new DatabaseSync(f.db.location());
  try {
    const legacyRoot = database.prepare('SELECT event FROM latex_review_events WHERE project_id = ? AND event_id = ?')
      .get(projectId, publicThread.id);
    const { aiAccess: _setting, ...oldEvent } = JSON.parse(legacyRoot.event);
    const event = JSON.stringify(oldEvent);
    database.prepare('UPDATE latex_review_events SET event = ?, byte_length = ? WHERE project_id = ? AND event_id = ?')
      .run(event, Buffer.byteLength(event), projectId, publicThread.id);
  } finally { database.close(); }
  assert.deepEqual(success(await listComments()).comments.map(({ id }) => id), [publicThread.id]);
  assert.deepEqual(await listedTasks(), [publicTask.id]);
  assert.deepEqual(success(await call(legacyProject, 'list_review_tasks')).taskIds, [publicTask.id]);
  const oldSettingChanged = await toggle(owner, publicThread.id, false, publicThread.id, 'restrict-historical-thread');
  assert.equal(oldSettingChanged.aiAccess, false);
  assert.deepEqual(success(await listComments()).comments, []);
  assert.deepEqual(await listedTasks(), []);
});

test('checks saved source and binary inputs before a synced room without a checkpoint digest shares a summary', { timeout: 25_000 }, async t => {
  const f = await fixture(t, { fileVisibility: true });
  const owner = await f.login('owner');
  const { sdk } = await f.authorize(owner, null, 'project:create', 'project:write');
  const main = 'sample.tex';
  const image = 'image.pdf';
  const source = 'Six samples from the estuary.';
  const { projectId } = success(await call(sdk, createTool, { title: 'Review without a saved proof', operationId: 'create-snapshot',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text: source }] } }));
  success(await call(sdk, editTool, { projectId, expectedRevision: 1, operationId: 'add-figure',
    operations: [{ kind: 'putFile', path: image, expectedDigest: null, base64: Buffer.from('%PDF-1.4').toString('base64') }] }));
  const { doc, ready } = await f.openRoom(owner, projectId);
  const subscribe = () => () => {};
  const room = {
    project: { id: projectId, role: 'owner' },
    connection: { subscribe, getStatus: () => 'synced', checkpoint: {
      subscribe, getCapability: () => ready, hasSessionChanged: () => false,
    } },
    saver: { subscribe, getState: () => ({ status: 'changed', revision: ready.revision }), hasMatchingSavedContent: () => true },
  };
  const requests = [];
  const request = (url, options) => {
    requests.push({ url, body: options.body });
    return f.request(url, { ...options, headers: { ...signedHeaders(owner), ...options.headers } });
  };
  const getCompile = () => call(sdk, 'get_compile', { projectId });
  assert.match((await getCompile()).content[1].text, /No shared compile report/u);
  assert.equal(currentManualCompilationProof(room), null);
  const proof = currentSummaryCapture(room);
  assert.equal(proof.summaryOnly, true);
  const report = draft => reportAutomaticCompilation(room, draft, { proof, build: { project: snapshot(draft),
    result: { pdf: new Blob(['PDF']) }, duration: 123.1, issues: [{ severity: 'warning', message: 'Private text' }] } },
  { request, countPages: () => 3 });
  for (const path of [image, main]) {
    const different = new Y.Doc();
    Y.applyUpdate(different, Y.encodeStateAsUpdate(doc));
    if (path === image) projectMaps(different).files.set(image, new Uint8Array(Buffer.from('%PDF-1.7')));
    else projectMaps(different).files.get(main).insert(0, 'Unsaved');
    assert.equal(await report(different), false);
    different.destroy();
  }
  assert.equal(requests.some(row => row.body), false);
  assert.equal(await report(doc), true);
  assert.deepEqual(success(await getCompile()), { projectId, revision: 2, outcome: 'compiled', reportedBy: 'browser',
    engine: 'pdflatex', pageCount: 3, warningCount: 1, durationMs: 123, diagnostics: [] });
  assert.doesNotMatch(requests.at(-1).body, /Private text|estuary|%PDF/u);
  requests.length = 0;
  assert.equal(await report(doc), true);
  assert.equal(requests.length, 2, 'only settings and summary are needed for unchanged inputs');
  room.saver.hasMatchingSavedContent = () => false;
  assert.equal(currentSummaryCapture(room), null);
  assert.equal(await report(doc), false);
  room.saver.getState = () => ({ status: 'idle' });
  assert.equal(currentSummaryCapture(room).revision, ready.revision);
  room.project.role = 'viewer';
  assert.equal(currentSummaryCapture(room), null);
});

test('reports only the automatic summary of an exact saved compile to approved MCP readers', { timeout: 30_000 }, async t => {
  const f = await fixture(t, { fileVisibility: true, maxAutoSaves: 30 });
  const [owner, editor, viewer] = await Promise.all(['owner', 'editor', 'viewer'].map(f.login));
  const { sdk: creator } = await f.authorize(owner, null, 'project:create', 'project:write');
  const main = 'main.tex';
  const secret = 'SYNTHETIC_SECRET_FROM_A_MANUSCRIPT';
  const source = '\\documentclass{article}\n\\begin{document}\n\\unknowncommand\nExact saved manuscript.\n\\end{document}\n';
  const { projectId } = success(await call(creator, createTool, { title: 'Ordinary compile summary', operationId: 'create-summary-witness',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text: source }, { path: 'notes.tex', text: secret }] } }));
  await f.invite(projectId, owner, editor, 'editor');
  await f.invite(projectId, owner, viewer, 'viewer');
  const { sdk } = await f.authorize(owner, projectId);
  const { sdk: history } = await f.authorize(owner, projectId, 'history:read');
  const personal = await f.personalToken(editor, projectId, 'Saved source', 'source');
  const path = `${projectPath}/${projectId}/compilation`;
  const getCompile = (connection = sdk, selection = {}) => call(connection, 'get_compile', { projectId, ...selection });
  assert.deepEqual(success(await getCompile()), { projectId, revision: 1, outcome: 'unreported' });

  const { ready: ownerProof } = await f.openRoom(owner, projectId);
  const { doc, ready } = await f.openRoom(editor, projectId);
  assert.equal(ready.automaticCompilation, true);
  const subscribe = () => () => {};
  const room = {
    project: { id: projectId, role: 'editor' },
    connection: { subscribe, getStatus: () => 'synced', checkpoint: {
      subscribe, getCapability: () => ready, hasSessionChanged: () => false,
    } },
    saver: { subscribe, getState: () => ({ status: 'saved', revision: ready.revision }), getConfirmedSavedDigest: () => ready.savedDigest },
  };
  const proof = { projectId, revision: ready.revision, savedDigest: ready.savedDigest, capability: ready };
  const diagnostic = { severity: 'error', message: 'Undefined control sequence.', path: main, line: 3,
    compilerContext: secret, commandLocation: { command: '\\unknowncommand', offset: source.indexOf('\\unknowncommand') } };
  const build = { project: snapshot(doc), result: null, duration: 77.4, log: secret, bibliographyLog: secret,
    issues: [diagnostic, { ...diagnostic, message: 'LaTeX Error: ' + secret }] };
  const requests = [];
  const request = (route, options) => {
    requests.push({ route, body: options.body });
    return f.request(route, { ...options, headers: { ...signedHeaders(editor), ...options.headers } });
  };
  const built = { proof, build };
  assert.equal(await reportAutomaticCompilation(room, doc, built, { request }), true);
  assert.equal(requests.length, 2);
  const posted = JSON.parse(requests[1].body);
  const summary = { outcome: 'failed', engine: 'pdflatex', durationMs: 77, pageCount: 0,
    diagnostics: [{ code: 'LTX-101', path: main, line: 3, message: 'Undefined LaTeX command.', english: 'Undefined control sequence.' }] };
  assert.deepEqual(posted.summary, summary);
  assert.doesNotMatch(requests[1].body, /SYNTHETIC_SECRET|unknowncommand|compilerContext|bibliographyLog/u);
  const writer = new DatabaseSync(f.databasePath, { timeout: 0 });
  try {
    writer.exec('BEGIN IMMEDIATE');
    failure(await getCompile(), 'mcp-read-activity-busy');
    assert.equal(f.db.prepare('SELECT count(*) AS total FROM latex_mcp_compile_summary_reads').get().total, 0);
  } finally {
    if (writer.isTransaction) writer.exec('ROLLBACK');
    writer.close();
  }
  assert.deepEqual(success(await getCompile()), { projectId, revision: 1, ...summary, reportedBy: 'browser' });
  assert.deepEqual(success(await getCompile(personal)), { projectId, revision: 1, ...summary, reportedBy: 'browser' });
  const ownerRequest = (route, options) => f.request(route, { ...options, headers: { ...signedHeaders(owner), ...options.headers } });
  const activityOptions = { checkpointOwner: owner.checkpointOwner, request: ownerRequest };
  const activity = await readAutomaticCompilationActivity(projectId, activityOptions);
  assert.equal(activity.length, 1);
  assert.equal(activity[0].revision, 1);
  assert.deepEqual(await readAutomaticCompilationActivity(projectId, activityOptions), activity);

  assert.deepEqual(await f.browserPost(path, editor, { ...posted, rawLog: secret }, 400, 'extra-summary-field'), { error: 'saved-compilation-input' });
  assert.deepEqual(await f.browserPost(path, editor, { ...posted, summary: { ...summary,
    diagnostics: [{ ...summary.diagnostics[0], english: secret }] } }, 400, 'bad-summary-text'), { error: 'saved-compilation-input' });
  assert.deepEqual(await f.browserPost(path, editor, { ...posted, summary: { ...summary,
    diagnostics: [{ ...summary.diagnostics[0], line: 600 }] } }, 400, 'bad-summary-line'), { error: 'saved-compilation-input' });
  assert.deepEqual(await f.browserPost(path, editor, { ...posted, savedDigest: 'f'.repeat(64) }, 409, 'bad-summary-proof'), { error: 'saved-compilation-version' });
  assert.deepEqual(await f.browserPost(path, viewer, posted, 403, 'viewer-summary'), { error: 'edit-access-required' });
  assert.deepEqual(await f.browserPost(path, editor, { type: 'automatic-settings', enabled: false, generation: 0,
    roomEpoch: ready.roomEpoch }, 403, 'editor-setting'), { error: 'compilation-report-access' });

  // Unrelated delivery failures remain actionable. A denial alone
  // does not prove the owner has changed the project's sharing policy.
  for (const [status, error] of [[403, 'compilation-report-access'], [409, 'saved-compilation-version'], [503, 'busy']]) {
    const methods = [];
    const blocked = (route, options) => {
      methods.push(options.method ?? 'GET');
      if (options.method === 'POST') return Response.json({ error }, { status });
      return request(route, options);
    };
    await assert.rejects(reportAutomaticCompilation(room, doc, built, { request: blocked }), { status, code: error });
    assert.deepEqual(methods, status === 503 ? ['GET', 'POST'] : ['GET', 'POST', 'GET']);
  }

  // The editor already read the setting when the owner disabled sharing.
  // Read it back once without sending the summary a second time.
  let changed;
  const attempts = [];
  const optOutDuringReport = async (route, options) => {
    attempts.push(options.method ?? 'GET');
    if (options.method === 'POST') changed = await setAutomaticCompilationSettings(projectId, ownerProof, false, 0, activityOptions);
    return request(route, options);
  };
  assert.equal(await reportAutomaticCompilation(room, doc, built, { request: optOutDuringReport }), false);
  assert.deepEqual(attempts, ['GET', 'POST', 'GET']);
  assert.deepEqual(changed, { enabled: false, generation: 1, available: true });
  assert.deepEqual(success(await getCompile()), { projectId, revision: 1, outcome: 'withheld' });
  requests.length = 0;
  assert.equal(await reportAutomaticCompilation(room, doc, built, { request }), false);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body, undefined);
  assert.deepEqual(await f.browserPost(path, editor, posted, 403, 'in-flight-opt-out'), { error: 'compilation-report-access' });
  assert.deepEqual(await readAutomaticCompilationActivity(projectId, activityOptions), activity);

  const manual = await f.browserPost(path, editor, { revision: 1, savedDigest: ready.savedDigest, roomEpoch: ready.roomEpoch,
    diagnostics: [{ severity: 'error', message: 'Manually selected diagnosis.', path: main, line: 3 }] }, 200, 'manual-with-opt-out');
  assert.deepEqual(success(await getCompile()), manual.compilation);
  assert.deepEqual(await setAutomaticCompilationSettings(projectId, ownerProof, true, 1, activityOptions),
    { enabled: true, generation: 2, available: true });
  assert.deepEqual(await f.browserPost(path, editor, posted, 409, 'retired-policy-generation'), { error: 'saved-compilation-version' });
  assert.equal(await reportAutomaticCompilation(room, doc, built, { request }), true);
  assert.deepEqual(success(await getCompile()), manual.compilation);

  const saved = success(await call(creator, editTool, { projectId, expectedRevision: 1, operationId: 'advance-ordinary-compile',
    operations: [{ kind: 'replaceText', path: main, oldText: '\\unknowncommand', newText: 'Repaired source.' }] }));
  assert.equal(saved.currentRevision, 2);
  assert.deepEqual(success(await getCompile()), { projectId, revision: 2, outcome: 'unreported' });
  failure(await getCompile(sdk, { revision: 1 }), 'access-denied');
  assert.deepEqual(success(await getCompile(history, { revision: 1 })), { projectId, revision: 1, stale: true, ...summary, reportedBy: 'browser' });
  assert.equal(failure(await getCompile(sdk, { expectedRevision: 1 }), 'revision-conflict').currentRevision, 2);
  await f.browserPost(`${projectPath}/${projectId}/mcp-file-visibility`, owner,
    { path: 'notes.tex', visible: false, revision: 2, epoch: 0 }, 200);
  assert.deepEqual(await readAutomaticCompilationSettings(projectId, owner.checkpointOwner, activityOptions),
    { enabled: true, generation: 2, available: false });
  assert.deepEqual(success(await getCompile(history, { revision: 1 })), { projectId, revision: 1, stale: true, outcome: 'withheld' });
  const retained = f.db.prepare('SELECT summary FROM latex_mcp_compile_summaries WHERE project_id = ?').all(projectId);
  assert.deepEqual(retained.map(({ summary: value }) => JSON.parse(value)), [summary]);
  for (let revision = 2; revision <= 20; revision++) {
    const previous = revision === 2 ? 'Repaired source.' : 'Manuscript revision ' + revision + '.';
    const saved = success(await call(creator, editTool, { projectId, expectedRevision: revision, operationId: 'advance-summary-' + revision,
      operations: [{ kind: 'replaceText', path: main, oldText: previous, newText: 'Manuscript revision ' + (revision + 1) + '.' }] }));
    assert.equal(saved.currentRevision, revision + 1);
    if (revision === 19) assert.equal(f.db.prepare('SELECT count(*) AS total FROM latex_mcp_compile_summaries').get().total, 1);
  }
  assert.equal(f.db.prepare('SELECT count(*) AS total FROM latex_mcp_compile_summaries').get().total, 0);
  assert.deepEqual(await readAutomaticCompilationActivity(projectId, activityOptions), activity);
});

test('routes an exact saved compile through an opted-in signed browser room over HTTPS', { timeout: 25_000 }, async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let observedAt = Date.now();
  const f = await fixture(t, { compileRequestsEnabled: true, fileVisibility: true, now: () => observedAt });
  const [owner, editor, viewer] = await Promise.all(['owner', 'editor', 'viewer'].map(f.login));
  const { sdk: creator, tokens: broadTokens } = await f.authorize(owner, null, 'project:create', 'project:write');
  const main = 'main.tex';
  const source = '\\documentclass{article}\n\\begin{document}\nExact saved input.\n\\end{document}\n';
  const { projectId } = success(await call(creator, createTool, { title: 'Exact saved compile', operationId: 'create-compile-witness',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text: source }] } }));
  await f.invite(projectId, owner, editor, 'editor');
  await f.invite(projectId, owner, viewer, 'viewer');
  const before = await f.readSaved(owner, projectId, 1);
  const selected = await f.authorize(owner, projectId);
  const token = selected.tokens.access_token;
  const catalog = await toolNames(selected.sdk);
  assert.ok(catalog.includes('get_compile'));
  assert.ok(!catalog.includes('request_compile'));
  assert.ok(!(await toolNames(creator)).includes('request_compile'));
  assert.equal(success(await call(selected.sdk, 'get_compile', { projectId })).outcome, 'unreported');

  const path = `${projectPath}/${projectId}/browser-compilations`;
  const approval = { grantId: f.compileGrantId(token), enabled: true };
  assert.throws(() => f.compileQueue.request(token, { projectId, expectedRevision: 1 }), { code: 'access-denied' });
  assert.deepEqual(await f.browserPost(path + '/approval', editor, approval, 404), { error: 'not-found' });
  const settings = '/oauth/connections?project_id=' + projectId + '&locale=en';
  const ownerSettings = await f.request(settings, { headers: { Cookie: owner.cookie } });
  assert.equal(ownerSettings.status, 200);
  const controls = (await ownerSettings.text()).split('id="browser-compile-' + approval.grantId + '"')[1]?.split('</details>')[0];
  assert.ok(controls?.includes('Allow compile requests'));
  const form = hiddenFields(controls);
  assert.equal(form.get('action'), 'approve-browser-compile');
  assert.equal(form.get('project_id'), projectId);
  assert.equal(form.get('grant_id'), approval.grantId);
  assert.ok(!/<input[^>]+checked/u.test(controls));
  const appOrigin = new URL(ownerSettings.url).origin;
  function submitApproval(actor, body) {
    return f.request('/oauth/connections', { method: 'POST', headers: { Cookie: actor.cookie, Origin: appOrigin }, body });
  }
  const forged = new URLSearchParams(form);
  forged.set('confirmation', editor.checkpointOwner);
  assert.equal((await submitApproval(editor, forged)).status, 403);
  forged.set('confirmation', owner.checkpointOwner);
  forged.set('grant_id', f.compileGrantId(broadTokens.access_token));
  assert.equal((await submitApproval(owner, forged)).status, 403);
  const accepted = await submitApproval(owner, form);
  assert.equal(accepted.status, 303);
  assert.match(accepted.headers.get('location'), /#browser-compile-/u);
  const enabled = await f.request(accepted.headers.get('location'), { headers: { Cookie: owner.cookie } });
  assert.match(await enabled.text(), /Stop compile requests/u);
  assert.ok((await toolNames(selected.sdk)).includes('request_compile'));
  const requestCompile = expectedRevision => call(selected.sdk, 'request_compile', { projectId, expectedRevision });
  const getCompile = (args = {}) => call(selected.sdk, 'get_compile', { projectId, ...args });
  assert.equal(failure(await requestCompile(2), 'revision-conflict').currentRevision, 1);
  const requested = success(await requestCompile(1));
  assert.equal(requested.status, 'queued');
  assert.equal(requested.waitingFor, 'opted-in-browser');
  assert.equal(requested.retryAfterSeconds, 10);
  assert.equal(requested.pageCount, undefined);
  assert.deepEqual(success(await requestCompile(1)), requested);
  assert.deepEqual(success(await getCompile()), requested);
  assert.deepEqual(success(await getCompile({ requestId: requested.requestId })), requested);

  const { ready } = await f.openRoom(editor, projectId);
  const device = { roomEpoch: ready.roomEpoch, enabled: true };
  const proof = { roomEpoch: ready.roomEpoch, revision: ready.revision, savedDigest: ready.savedDigest, leaseNonce: 'n'.repeat(43) };
  assert.equal(ready.checkpointOwner, editor.checkpointOwner);
  assert.equal(ready.browserCompileRequests, true);
  const preflight = await f.request(path + '/claim', { method: 'OPTIONS', headers: { Origin: siteOrigin,
    'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type, x-strata-checkpoint-owner' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), siteOrigin);
  const otherOrigin = await f.request(path + '/device', { method: 'POST', headers: {
    ...signedHeaders(editor), Origin: 'https://untrusted.project-write.invalid', 'Content-Type': 'application/json',
  }, body: JSON.stringify(device) });
  assert.equal(otherOrigin.status, 403);
  assert.deepEqual(await f.browserPost(path + '/device', viewer, device, 404), { error: 'not-found' });
  assert.deepEqual(await f.browserPost(path + '/device', owner, device, 404), { error: 'not-found' });
  assert.deepEqual(await f.browserPost(path + '/device', { ...editor, checkpointOwner: owner.checkpointOwner }, device, 409),
    { error: 'review-session-changed' });
  assert.deepEqual(await f.browserPost(path + '/claim', editor, proof, 404), { error: 'not-found' });

  const subscribe = () => () => {};
  const room = {
    project: { id: projectId, format: 'yjs-v1', role: 'editor' },
    connection: { subscribe, getStatus: () => 'synced', checkpoint: {
      subscribe, getCapability: () => ready, hasSessionChanged: () => false,
    } },
    saver: { subscribe, getState: () => ({ status: 'saved', revision: ready.revision }), getConfirmedSavedDigest: () => ready.savedDigest },
  };
  const request = (route, options) => f.request(route, { ...options, headers: { ...signedHeaders(editor), ...options.headers } });
  assert.equal(await readBrowserCompileDevice(room, { request }), false);
  assert.equal(await setBrowserCompileDevice(room, true, { request }), true);
  assert.equal(await readBrowserCompileDevice(room, { request }), true);
  const wrongSave = await f.request(path + '/claim', { method: 'POST', headers: {
    ...signedHeaders(editor), 'Content-Type': 'application/json',
  }, body: JSON.stringify({ ...proof, savedDigest: 'd'.repeat(64) }) });
  assert.equal(wrongSave.status, 409);
  assert.equal(wrongSave.headers.get('x-strata-project-revision'), '1');
  assert.deepEqual(await wrongSave.json(), { error: 'compile-request-version' });

  // The transport uses actual saved bytes. The compiler and PDF reader are injected for a browser-free check.
  let compiled = 0;
  let released = 0;
  const pdf = new Blob(['Local PDF stays in the browser.'], { type: 'application/pdf' });
  const observed = new Map();
  const lost = new Set(['claim', 'renew', 'result']);
  const renewed = Promise.withResolvers();
  const legacyDeadline = new AbortController();
  const signalTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeoutMock = t.mock.method(AbortSignal, 'timeout', ms => ms === 115_000 ? legacyDeadline.signal : signalTimeout(ms));
  const schedule = setTimeout;
  let tickRenewal;
  const scheduled = t.mock.method(globalThis, 'setTimeout', (run, wait, ...args) => {
    const timer = schedule(run, wait, ...args);
    if (run.name === 'renewCurrentLease') {
      tickRenewal = () => {
        clearTimeout(timer);
        run(...args);
      };
    }
    return timer;
  });
  const withLostReceipts = async (route, options) => {
    const response = await request(route, options);
    const action = route.slice(path.length + 1);
    if (!['claim', 'renew', 'result'].includes(action)) return response;
    const raw = await response.text();
    if (!response.ok) {
      if (action === 'renew') renewed.reject(new Error('Unexpected renewal response ' + response.status + ' ' + raw));
      return new Response(raw, { status: response.status, headers: response.headers });
    }
    const entry = { body: JSON.parse(options.body), reply: JSON.parse(raw) };
    observed.set(action, [...(observed.get(action) ?? []), entry]);
    if (lost.delete(action)) {
      const interrupted = new TypeError('Simulated lost response after Account write');
      if (action === 'renew') {
        return new Response(new ReadableStream({
          start(controller) { controller.error(interrupted); },
        }), { status: response.status, headers: response.headers });
      }
      throw interrupted;
    }
    if (action === 'renew') renewed.resolve();
    return new Response(raw, { status: response.status, headers: response.headers });
  };
  let result;
  try {
    result = await runNextBrowserCompileRequest({
      room, request: withLostReceipts, async compileLocalTrial(draft, signal) {
        signal.throwIfAborted();
        assert.deepEqual(draft, before);
        assert.equal(draft.files[main], source);
        const inProgress = success(await getCompile({ requestId: requested.requestId }));
        assert.equal(inProgress.status, 'running');
        assert.equal(inProgress.retryAfterSeconds, 5);
        assert.equal(typeof tickRenewal, 'function');
        observedAt += 60_001;
        tickRenewal();
        await Promise.race([renewed.promise, once(signal, 'abort', { signal: t.signal }).then(() => signal.throwIfAborted())]);
        observedAt += 65_000;
        legacyDeadline.abort(new DOMException('Previous browser deadline reached', 'TimeoutError'));
        signal.throwIfAborted();
        assert.equal(success(await getCompile({ requestId: requested.requestId })).status, 'running');
        compiled++;
        return { project: draft, result: { project: draft, pdf } };
      },
      openPdf(blob, signal) {
        signal.throwIfAborted();
        assert.equal(blob, pdf);
        return { info: Promise.resolve({ total: 2 }), close: () => released++ };
      },
    });
  } finally {
    scheduled.mock.restore();
    timeoutMock.mock.restore();
  }
  for (const action of ['claim', 'renew', 'result']) {
    const [firstPost, retry] = observed.get(action);
    assert.deepEqual(firstPost, retry);
    assert.equal(observed.get(action).length, 2);
  }
  const claimReceipt = observed.get('claim')[0].reply;
  const renewReceipt = observed.get('renew')[0];
  assert.equal(renewReceipt.body.leaseDeadline, claimReceipt.lease.deadline);
  assert.equal(renewReceipt.reply.lease.deadline, claimReceipt.lease.deadline + 60_001);
  assert.equal(renewReceipt.body.leaseNonce, observed.get('claim')[0].body.leaseNonce);
  assert.equal(compiled, 1);
  assert.equal(released, 1);
  assert.equal(result.status, 'compiled');
  assert.equal(result.pageCount, 2);
  assert.equal(result.requestId, requested.requestId);
  assert.deepEqual(Object.keys(result).sort(), ['completedAt', 'expiresAt', 'pageCount', 'projectId', 'requestId', 'revision', 'status']);
  assert.deepEqual(f.compileQueue.read(token, { projectId, requestId: requested.requestId }), result);
  assert.deepEqual(success(await getCompile()), result);
  assert.equal(await runNextBrowserCompileRequest({ room, request, compileLocalTrial: () => assert.fail('No queued compile') }), null);

  const other = await f.authorize({ ...owner, application: applications.editor }, projectId);
  const otherToken = other.tokens.access_token;
  const otherApproval = { grantId: f.compileGrantId(otherToken), enabled: true };
  failure(await call(other.sdk, 'get_compile', { projectId, requestId: requested.requestId }), 'compile-permission-required');
  await f.browserPost(path + '/approval', owner, otherApproval, 200);
  failure(await call(other.sdk, 'get_compile', { projectId, requestId: requested.requestId }), 'compile-request-unavailable');
  const revoked = success(await call(other.sdk, 'request_compile', { projectId, expectedRevision: 1 }));
  await assert.rejects(runNextBrowserCompileRequest({
    room, request, async compileLocalTrial(draft) {
      assert.deepEqual(draft, before);
      await f.browserPost(path + '/approval', owner, { ...otherApproval, enabled: false }, 200);
      return { project: draft, result: { project: draft, pdf } };
    },
    openPdf: () => ({ info: Promise.resolve({ total: 1 }), close() {} }),
  }), { code: 'not-found' });
  assert.throws(() => f.compileQueue.read(otherToken, { projectId, requestId: revoked.requestId }), { code: 'access-denied' });
  failure(await call(other.sdk, 'get_compile', { projectId, requestId: revoked.requestId }), 'compile-permission-required');
  assert.deepEqual(f.compileQueue.read(token, { projectId, requestId: requested.requestId }), result);

  assert.equal(await setBrowserCompileDevice(room, false, { request }), false);
  assert.equal(await readBrowserCompileDevice(room, { request }), false);
  assert.deepEqual(await f.browserPost(path + '/claim', editor, proof, 404), { error: 'not-found' });
  assert.deepEqual(await f.readSaved(owner, projectId, 1), before);
  const newer = success(await call(creator, editTool, { projectId, expectedRevision: 1, operationId: 'advance-compile-head',
    operations: [{ kind: 'replaceText', path: main, oldText: 'Exact saved input.', newText: 'The current saved input.' }] }));
  assert.equal(newer.currentRevision, 2);
  assert.equal(failure(await getCompile({ requestId: requested.requestId }), 'revision-conflict').currentRevision, 2);
  assert.equal(success(await getCompile()).outcome, 'unreported');
  await f.browserPost(`${projectPath}/${projectId}/mcp-file-visibility`, owner,
    { path: main, visible: false, revision: 2, epoch: 0 }, 200);
  assert.ok(!(await toolNames(selected.sdk)).includes('request_compile'));
  failure(await getCompile({ requestId: requested.requestId }), 'compile-permission-required');

  const queueRow = f.db.prepare('SELECT id FROM latex_mcp_compile_requests WHERE id = ?');
  const activity = f.db.prepare('SELECT outcome FROM latex_mcp_compile_activity WHERE request_id = ?');
  observedAt = Date.parse(requested.expiresAt) - 1;
  t.mock.timers.tick(5 * 60_000);
  assert.ok(queueRow.get(requested.requestId));
  observedAt++;
  t.mock.timers.tick(5 * 60_000);
  assert.equal(queueRow.get(requested.requestId), undefined);
  assert.equal(activity.get(requested.requestId).outcome, 'compiled');
  assert.match((await f.readSaved(owner, projectId, 2)).files[main], /The current saved input\./u);
});

test('requires separate owner, editor and device approvals for an invited editor’s compile', { timeout: 25_000 }, async t => {
  const f = await fixture(t, { compileRequestsEnabled: true, fileVisibility: true });
  const [owner, editor, viewer] = await Promise.all(['owner', 'editor', 'viewer'].map(f.login));
  const { sdk: creator } = await f.authorize(owner, null, 'project:create');
  const { projectId } = success(await call(creator, createTool, { title: 'Shared compile fixture', operationId: 'create-team-compile' }));
  await f.invite(projectId, owner, editor, 'editor');
  await f.invite(projectId, owner, viewer, 'viewer');
  const before = await f.readSaved(owner, projectId, 1);
  const base = `${projectPath}/${projectId}`;
  const review = base + '/review';
  const activityPath = review + '?view=ai-activity';
  async function activity(actor) {
    const response = await f.request(activityPath, { headers: signedHeaders(actor) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const { activity, ...envelope } = await response.json();
    assert.deepEqual(envelope, { version: 1, projectId });
    return activity;
  }
  const quote = before.files[before.main].split('\n', 1)[0];
  const thread = await f.browserPost(review, owner, { type: 'thread', revision: 1, body: 'Check this compile before circulation.',
    anchor: { path: before.main, quote, from: 0, to: quote.length } }, 201, 'compile-review-thread');
  const feedBefore = await (await f.request(review + '?after=0', { headers: signedHeaders(viewer) })).json();
  assert.equal(feedBefore.aiCompileActivity, true);
  assert.deepEqual(feedBefore.events.map(({ id }) => id), [thread.id]);
  const unsignedFeed = await (await f.request(review + '?after=0', { headers: { Cookie: viewer.cookie } })).json();
  assert.equal(unsignedFeed.aiCompileActivity, undefined);
  assert.deepEqual(await activity(owner), []);
  const settingsPath = '/oauth/connections?locale=en&project_id=' + projectId;
  async function settings(actor) {
    const response = await f.request(settingsPath, { headers: { Cookie: actor.cookie } });
    assert.equal(response.status, 200);
    return { origin: new URL(response.url).origin, html: await response.text() };
  }
  function formFor(html, action, grantId) {
    const forms = [...html.matchAll(/<form\b[\s\S]*?<\/form>/gu)].map(([markup]) => hiddenFields(markup));
    return forms.find(form => form.get('action') === action && (grantId === undefined || form.get('grant_id') === grantId));
  }
  const projectSettings = await settings(owner);
  const grantTeam = formFor(projectSettings.html, 'approve-team-browser-compile');
  assert.ok(grantTeam, 'The owner can allow editor requests before selecting any of their own apps');
  assert.equal(grantTeam.get('grant_id'), null);
  assert.equal(grantTeam.get('project_id'), projectId);
  const submit = (actor, fields, overrides = {}) => f.request('/oauth/connections', { method: 'POST', headers: {
    Cookie: actor.cookie, Origin: projectSettings.origin,
  }, body: new URLSearchParams({ ...Object.fromEntries(fields), confirmation: actor.checkpointOwner, ...overrides }) });

  const own = await f.authorize(owner, projectId);
  const guest = await f.authorize(editor, projectId);
  const reader = await f.authorize(viewer, projectId);
  const broad = await f.authorize({ ...editor, application: applications.viewer }, null);
  const ownerGrantId = f.compileGrantId(own.tokens.access_token);
  const editorGrantId = f.compileGrantId(guest.tokens.access_token);
  const viewerGrantId = f.compileGrantId(reader.tokens.access_token);
  const approveApp = 'approve-browser-compile';
  const withdrawApp = 'withdraw-browser-compile';
  const withdrawTeam = 'withdraw-team-browser-compile';
  const request = sdk => call(sdk, 'request_compile', { projectId, expectedRevision: 1 });
  const compile = (sdk, requestId) => call(sdk, 'get_compile', { projectId, ...(requestId && { requestId }) });
  const seesRequest = async sdk => (await toolNames(sdk)).includes('request_compile');

  const editorSettings = await settings(editor);
  assert.equal(formFor(editorSettings.html, 'approve-team-browser-compile'), undefined);
  assert.equal(formFor(editorSettings.html, approveApp, editorGrantId), undefined);
  assert.match(editorSettings.html, /Ask the project owner to allow editor compile requests/u);
  assert.equal((await submit(editor, grantTeam)).status, 403);
  assert.equal(await seesRequest(guest.sdk), false);
  assert.equal((await submit(owner, grantTeam)).status, 303);
  assert.equal(await seesRequest(guest.sdk), false, 'Team policy does not approve the editor’s connection');
  assert.equal(await seesRequest(reader.sdk), false);
  assert.equal(await seesRequest(broad.sdk), false);

  const editorApp = formFor((await settings(editor)).html, approveApp, editorGrantId);
  assert.ok(editorApp);
  assert.equal((await submit(owner, editorApp)).status, 403, 'The owner cannot approve an editor’s app');
  assert.equal((await submit(editor, editorApp, { grant_id: ownerGrantId })).status, 403);
  assert.equal((await submit(viewer, editorApp, { grant_id: viewerGrantId })).status, 403);
  assert.equal((await submit(editor, editorApp, { grant_id: f.compileGrantId(broad.tokens.access_token) })).status, 403);
  assert.equal((await submit(editor, editorApp)).status, 303);
  assert.equal(await seesRequest(guest.sdk), true);
  assert.equal(await seesRequest(own.sdk), false);
  const editorJob = success(await request(guest.sdk));
  assert.equal(editorJob.status, 'queued');
  const [firstActivity] = await activity(editor);
  assert.deepEqual(firstActivity.actor, { id: accountProjectMemberId(projectId, editor.accountId), role: 'editor', kind: 'ai',
    displayName: editor.displayName, mcpClient: { kind: 'oauth', name: editor.application.name } });
  assert.notEqual(firstActivity.id, editorJob.requestId);
  assert.equal(firstActivity.revision, 1);
  assert.equal(firstActivity.status, 'queued');
  assert.ok(Number.isFinite(Date.parse(firstActivity.requestedAt)));
  assert.deepEqual(success(await request(guest.sdk)), editorJob);
  assert.deepEqual(await activity(viewer), [firstActivity]);
  const ownerApp = formFor((await settings(owner)).html, approveApp, ownerGrantId);
  assert.ok(ownerApp);
  assert.equal((await submit(owner, ownerApp)).status, 303);
  const ownerJob = success(await request(own.sdk));
  const ownerActivity = (await activity(owner))[0];
  assert.deepEqual(ownerActivity.actor, { id: accountProjectMemberId(projectId, owner.accountId), role: 'owner', kind: 'ai',
    displayName: owner.displayName, mcpClient: { kind: 'oauth', name: owner.application.name } });
  const second = success(await call(creator, createTool, { title: 'Separate compile fixture', operationId: 'create-separate-compile' }));
  assert.equal((await f.request(`${projectPath}/${second.projectId}/review?view=ai-activity`, { headers: signedHeaders(viewer) })).status, 404);
  assert.equal((await f.request(activityPath, { headers: { Cookie: viewer.cookie } })).status, 409);
  assert.equal((await f.request(activityPath, { headers: signedHeaders({ ...viewer, checkpointOwner: owner.checkpointOwner }) })).status, 409);
  assert.equal((await f.request(activityPath + '&after=0', { headers: signedHeaders(viewer) })).status, 400);
  for (const role of ['editor', 'viewer']) {
    const { link } = await f.browserPost(base + '/sharing', owner, { role, duration: '1h', password: '' }, 201, 'activity-link-' + role);
    const access = await f.request('/api/latex/project-access/redeem', { method: 'POST', body: JSON.stringify({ token: link.token, password: '' }),
      headers: { Origin: siteOrigin, 'Content-Type': 'application/json' } });
    assert.equal(access.status, 200);
    const cookie = issuedCookie(access, '__Host-fellowera-project');
    const session = '/api/latex/auth/session?include=checkpoint-owner&project=' + projectId;
    const guest = await (await f.request(session, { headers: { Cookie: cookie } })).json();
    assert.equal(guest.signedIn, true);
    assert.match(guest.checkpointOwner, /^[A-Za-z0-9_-]{43}$/u);
    assert.equal((await f.request(activityPath, { headers: signedHeaders({ cookie, checkpointOwner: guest.checkpointOwner }) })).status, 401);
    if (role === 'editor') {
      const cookies = viewer.cookie + '; ' + cookie;
      const combined = await (await f.request(session, { headers: { Cookie: cookies } })).json();
      assert.equal(combined.checkpointOwner, guest.checkpointOwner);
      const effectiveLink = signedHeaders({ cookie: cookies, checkpointOwner: combined.checkpointOwner });
      assert.equal((await f.request(activityPath, { headers: effectiveLink })).status, 409);
    }
  }
  failure(await compile(own.sdk, editorJob.requestId), 'compile-request-unavailable');
  failure(await compile(guest.sdk, ownerJob.requestId), 'compile-request-unavailable');

  const { ready } = await f.openRoom(editor, projectId);
  const proof = { roomEpoch: ready.roomEpoch, revision: 1, savedDigest: ready.savedDigest, leaseNonce: 't'.repeat(43) };
  const path = projectPath + '/' + projectId + '/browser-compilations';
  const claim = (leaseNonce, status) => f.browserPost(path + '/claim', editor, { ...proof, leaseNonce }, status);
  const publish = (job, leaseNonce, pageCount, status) => f.browserPost(path + '/result', editor, {
    ...proof, leaseNonce, requestId: job.requestId, outcome: 'compiled', pageCount,
  }, status);
  assert.deepEqual(await claim(proof.leaseNonce, 404), { error: 'not-found' });
  await f.browserPost(path + '/device', editor, { roomEpoch: ready.roomEpoch, enabled: true }, 200);
  const activated = (await claim(proof.leaseNonce, 200)).compilation;
  assert.equal(activated.requestId, editorJob.requestId);
  assert.deepEqual(await activity(viewer), [ownerActivity, { ...firstActivity, status: 'running' }]);
  assert.equal(success(await compile(guest.sdk, editorJob.requestId)).status, 'running');
  const { compilation: editorResult } = await publish(editorJob, proof.leaseNonce, 2, 200);
  assert.equal(editorResult.pageCount, 2);
  assert.deepEqual(success(await compile(guest.sdk)), editorResult);

  const stopTeam = formFor((await settings(owner)).html, withdrawTeam);
  assert.ok(stopTeam);
  assert.equal((await submit(owner, stopTeam)).status, 303);
  assert.equal(await seesRequest(guest.sdk), false);
  failure(await compile(guest.sdk, editorJob.requestId), 'compile-permission-required');
  assert.equal(await seesRequest(own.sdk), true);
  assert.equal((await claim('o'.repeat(43), 200)).compilation.requestId, ownerJob.requestId);
  const { compilation: ownerResult } = await publish(ownerJob, 'o'.repeat(43), 1, 200);
  assert.equal(ownerResult.pageCount, 1);
  const compiled = [
    { ...ownerActivity, status: 'compiled', completedAt: ownerResult.completedAt },
    { ...firstActivity, status: 'compiled', completedAt: editorResult.completedAt },
  ];
  assert.deepEqual(await activity(owner), compiled);
  assert.equal((await submit(owner, grantTeam)).status, 303);
  assert.equal(await seesRequest(guest.sdk), true);
  failure(await compile(guest.sdk, editorJob.requestId), 'compile-request-unavailable');
  const secondEditorJob = success(await request(guest.sdk));
  assert.notEqual(secondEditorJob.requestId, editorJob.requestId);
  assert.equal((await claim('e'.repeat(43), 200)).compilation.requestId, secondEditorJob.requestId);
  assert.equal((await submit(owner, stopTeam)).status, 303);
  assert.deepEqual(await publish(secondEditorJob, 'e'.repeat(43), 2, 404), { error: 'not-found' });
  failure(await compile(guest.sdk, secondEditorJob.requestId), 'compile-permission-required');
  assert.equal((await activity(viewer))[0].status, 'access-ended');
  assert.equal((await submit(owner, grantTeam)).status, 303);
  failure(await compile(guest.sdk, secondEditorJob.requestId), 'compile-request-unavailable');
  const thirdEditorJob = success(await request(guest.sdk));
  assert.equal((await claim('c'.repeat(43), 200)).compilation.requestId, thirdEditorJob.requestId);

  const stopEditorApp = formFor((await settings(editor)).html, withdrawApp, editorGrantId);
  assert.ok(stopEditorApp);
  assert.equal((await submit(editor, stopEditorApp)).status, 303);
  assert.deepEqual(await publish(thirdEditorJob, 'c'.repeat(43), 2, 404), { error: 'not-found' });
  failure(await compile(guest.sdk, thirdEditorJob.requestId), 'compile-permission-required');
  assert.deepEqual(success(await compile(own.sdk)), ownerResult);
  assert.equal((await submit(editor, editorApp)).status, 303);
  failure(await compile(guest.sdk, thirdEditorJob.requestId), 'compile-request-unavailable');

  const memberId = accountProjectMemberId(projectId, editor.accountId);
  async function changeRole(role) {
    const sharing = projectPath + '/' + projectId + '/sharing';
    const listing = await f.request(sharing, { headers: signedHeaders(owner) });
    assert.equal(listing.status, 200);
    const target = (await listing.json()).members.find(member => member.id === memberId);
    assert.ok(target?.removalId);
    const reply = await f.request(sharing + '/members/' + target.removalId, { method: 'PATCH', headers: {
      ...signedHeaders(owner), 'Content-Type': 'application/json',
    }, body: JSON.stringify({ role }) });
    assert.equal(reply.status, 204, await reply.text());
  }
  await changeRole('viewer');
  assert.equal(await seesRequest(guest.sdk), false);
  assert.deepEqual((await activity(editor)).slice(-2), compiled);
  await changeRole('editor');
  assert.equal(await seesRequest(guest.sdk), false, 'Restoring the editor role requires a fresh connection approval');
  const restoredRoom = await f.openRoom(editor, projectId);
  const device = await f.request(path + '/device?roomEpoch=' + restoredRoom.ready.roomEpoch, { headers: signedHeaders(editor) });
  assert.equal(device.status, 200);
  assert.deepEqual(await device.json(), { enabled: false });
  assert.equal((await submit(editor, editorApp)).status, 303);
  assert.equal(await seesRequest(guest.sdk), true);
  const revoke = formFor((await settings(editor)).html, 'revoke-connection', editorGrantId);
  assert.ok(revoke);
  assert.equal((await submit(editor, revoke)).status, 303);
  await assert.rejects(() => toolNames(guest.sdk), { code: 401 });
  const replacement = await f.authorize(editor, projectId);
  assert.equal(await seesRequest(replacement.sdk), false);
  const replacementApp = formFor((await settings(editor)).html, approveApp, f.compileGrantId(replacement.tokens.access_token));
  assert.ok(replacementApp);
  assert.equal((await submit(editor, replacementApp)).status, 303);
  assert.equal(await seesRequest(replacement.sdk), true);
  await f.browserPost(projectPath + '/' + projectId + '/mcp-file-visibility', owner,
    { path: before.main, visible: false, revision: 1, epoch: 0 }, 200);
  assert.equal(await seesRequest(replacement.sdk), false);
  assert.equal(await seesRequest(own.sdk), false);
  failure(await compile(own.sdk, ownerJob.requestId), 'compile-permission-required');
  assert.equal((await submit(owner, stopTeam)).status, 303);
  assert.equal((await submit(owner, grantTeam)).status, 403);
  assert.deepEqual(await f.readSaved(owner, projectId, 1), before);
  assert.deepEqual(await (await f.request(review + '?after=0', { headers: signedHeaders(viewer) })).json(), feedBefore);
});

const readActivityView = '/review?view=mcp-read-activity';

async function readMcpActivity(f, actor, projectId) {
  const response = await f.request(`${projectPath}/${projectId}${readActivityView}`, { headers: signedHeaders(actor) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const { activity, ...envelope } = await response.json();
  assert.deepEqual(envelope, { version: 1, projectId });
  assert.ok(Array.isArray(activity) && activity.length <= 20);
  return activity;
}

test('records exact standard OAuth read activity and exposes only verified project metadata', { timeout: 25_000 }, async t => {
  let now = Date.now();
  const f = await fixture(t, { fileVisibility: true, readActivityEnabled: true, now: () => now });
  const [owner, editor, viewer] = await Promise.all(['owner', 'editor', 'viewer'].map(f.login));
  const { sdk: creator } = await f.authorize(owner, null, 'project:create');
  const main = 'main.tex';
  const hiddenPath = 'annex/field-observations.tex';
  const hiddenText = 'Exact confidential field observations for the synthetic project.';
  const visibleLine = 'Signed range fixture with two complete CRLF-delimited lines.';
  const longTail = 'Not disclosed from the end of the long line.';
  const lines = ['\\documentclass{article}', '\\begin{document}', visibleLine, '% A' + '🧪'.repeat(2_100) + longTail, '\\end{document}'];
  const source = lines.join('\r\n');
  const created = success(await call(creator, createTool, { title: 'Scoped read activity fixture', operationId: 'open-read-activity',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text: source }, { path: hiddenPath, text: hiddenText }] } }));
  const { projectId } = created;
  const unrelated = success(await call(creator, createTool, { title: 'Unrelated read activity fixture', operationId: 'separate-read-activity' }));
  await f.invite(projectId, owner, editor, 'editor');
  await f.invite(projectId, owner, viewer, 'viewer');
  const first = await f.authorize(owner, projectId);
  const second = await f.authorize(owner, projectId);
  assert.ok(first.tokens.access_token !== second.tokens.access_token);
  const base = `${projectPath}/${projectId}`;
  const activityPath = base + readActivityView;
  const list = actor => readMcpActivity(f, actor, projectId);
  const count = () => f.db.prepare('SELECT count(*) AS n FROM latex_mcp_read_activity').get().n;
  const read = (sdk, extra) => call(sdk, 'read', { projectId, path: main, expectedRevision: 1, maxUnits: 2048, ...extra });
  const countImmediately = () => {
    const committed = new DatabaseSync(f.databasePath, { readOnly: true });
    try { return committed.prepare('SELECT count(*) AS n FROM latex_mcp_read_activity WHERE project_id=?').get(projectId).n; }
    finally { committed.close(); }
  };
  function observed(row, page, when) {
    const { id, connectionId, connectionReference, actor, ...metadata } = row;
    assert.match(id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u);
    assert.match(connectionId, /^[A-Za-z0-9_-]{43}$/u);
    assert.match(connectionReference, /^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/u);
    assert.deepEqual(actor, { id: accountProjectMemberId(projectId, owner.accountId), role: 'owner', kind: 'ai',
      displayName: owner.displayName, mcpClient: { kind: 'oauth', name: owner.application.name } });
    assert.deepEqual(metadata, { status: 'read', occurredAt: new Date(when).toISOString(),
      revision: page.revision, path: page.path, fromLine: page.fromLine, toLine: page.toLine,
    });
  }
  assert.equal((await f.readSaved(owner, projectId, 1)).files[main], source);
  assert.deepEqual(await list(viewer), []);
  assert.equal(count(), 0);
  const review = async () => (await f.request(base + '/review?after=0', { headers: signedHeaders(viewer) })).json();
  const feedBefore = await review();
  assert.equal(feedBefore.aiReadActivity, true);
  assert.equal(feedBefore.aiCompileActivity, undefined);
  assert.equal((await f.request(base + '/review?view=ai-activity', { headers: signedHeaders(viewer) })).status, 404);

  // A failed append must not return the successful excerpt.
  const writable = new DatabaseSync(f.databasePath);
  try {
    writable.exec('BEGIN IMMEDIATE');
    try {
      const started = performance.now();
      const busy = await read(first.sdk, { fromLine: 2 });
      assert.ok(performance.now() - started < 1_000);
      assert.deepEqual(failure(busy, 'mcp-read-activity-busy'), { error: 'mcp-read-activity-busy' });
      assert.doesNotMatch(JSON.stringify(busy), /Signed range fixture/u);
      assert.equal(countImmediately(), 0);
    } finally { writable.exec('ROLLBACK'); }
    writable.exec(`CREATE TRIGGER interrupted_mcp_read_activity BEFORE INSERT ON latex_mcp_read_activity
      BEGIN SELECT RAISE(ABORT, 'synthetic read activity append interruption'); END;`);
    const [unavailable] = await Promise.allSettled([read(first.sdk, { fromLine: 2 })]);
    assert.ok(unavailable.status === 'rejected' || unavailable.value.isError === true);
    if (unavailable.status === 'fulfilled') {
      assert.doesNotMatch(JSON.stringify(unavailable.value), /Signed range fixture/u);
      assert.equal(unavailable.value.structuredContent?.fromLine, undefined);
    }
    assert.equal(countImmediately(), 0);
  } finally {
    writable.exec('DROP TRIGGER IF EXISTS interrupted_mcp_read_activity');
    writable.close();
  }

  now += 10;
  const firstResult = await read(first.sdk, { fromLine: 2 });
  const firstPage = success(firstResult);
  const startOfFourth = lines.slice(0, 3).join('\r\n').length + 2;
  assert.deepEqual(firstPage, { projectId, revision: 1, path: main, fromLine: 2, toLine: 3,
    offset: lines[0].length + 2, nextOffset: startOfFourth });
  assert.equal(firstResult.content[0].text.split('\n\n[More saved source.', 1)[0], `2 ${lines[1]}\r\n3 ${visibleLine}\r\n`);
  assert.equal(countImmediately(), 1);
  const [firstRow] = await list(viewer);
  observed(firstRow, firstPage, now);

  now += 10;
  const clippedResult = await read(second.sdk, { offset: startOfFourth });
  const clipped = success(clippedResult);
  assert.equal(clipped.fromLine, 4);
  assert.equal(clipped.toLine, 4);
  assert.ok(clipped.nextOffset > startOfFourth && clipped.nextOffset < startOfFourth + lines[3].length);
  assert.equal(clippedResult.content[0].text.split('\n\n[More saved source.', 1)[0], `4 ${source.slice(startOfFourth, clipped.nextOffset)}`);
  assert.ok(!clippedResult.content[0].text.includes(longTail));
  assert.equal(countImmediately(), 2);
  const [secondRow, reloadedFirst] = await list(editor);
  observed(secondRow, clipped, now);
  assert.deepEqual(reloadedFirst, firstRow);
  assert.deepEqual(secondRow.actor, firstRow.actor);
  assert.notEqual(secondRow.connectionId, firstRow.connectionId);
  assert.notEqual(secondRow.connectionReference, firstRow.connectionReference);

  now += 10;
  success(await read(first.sdk, { path: hiddenPath, fromLine: 1 }));
  assert.equal(countImmediately(), 3);
  assert.equal((await list(viewer))[0].path, hiddenPath);
  await f.browserPost(base + '/mcp-file-visibility', owner, { path: hiddenPath, visible: false, revision: 1, epoch: 0 }, 200);
  assert.deepEqual(await list(viewer), [secondRow, firstRow]);
  now += 10;
  const denied = await read(first.sdk, { path: hiddenPath, fromLine: 23 });
  const missing = await read(first.sdk, { path: 'annex/missing.tex', fromLine: 23 });
  assert.deepEqual(failure(denied, 'manuscript-file-unavailable'), failure(missing, 'manuscript-file-unavailable'));
  assert.deepEqual(denied.content, missing.content);
  assert.ok(!JSON.stringify(denied).includes(hiddenPath) && !JSON.stringify(denied).includes(hiddenText));
  assert.equal(countImmediately(), 4);
  const visibleRows = await list(viewer);
  const [blocked] = visibleRows;
  assert.match(blocked.id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u);
  assert.deepEqual(blocked, { id: blocked.id, connectionId: firstRow.connectionId, connectionReference: firstRow.connectionReference,
    actor: firstRow.actor, occurredAt: new Date(now).toISOString(), status: 'blocked' });
  assert.deepEqual(visibleRows, [blocked, secondRow, firstRow]);
  assert.ok(!JSON.stringify(visibleRows).includes(hiddenPath) && !JSON.stringify(visibleRows).includes(hiddenText));
  assert.ok(!JSON.stringify(visibleRows).includes(visibleLine));

  failure(await read(first.sdk, { projectId: unrelated.projectId }), 'access-denied');
  failure(await read(first.sdk, { expectedRevision: 2 }), 'revision-conflict');
  success(await call(first.sdk, 'get_outline', { projectId, path: main, expectedRevision: 1 }));
  const invalidToken = await f.request('/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + randomBytes(32).toString('base64url'),
    'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read', arguments: { projectId, path: main } } }) });
  assert.equal(invalidToken.status, 401);
  assert.equal(count(), 4);
  assert.deepEqual(await readMcpActivity(f, owner, unrelated.projectId), []);
  assert.equal((await f.request(`${projectPath}/${unrelated.projectId}${readActivityView}`, { headers: signedHeaders(viewer) })).status, 404);

  const mismatch = await f.request(activityPath, { headers: signedHeaders({ ...viewer, checkpointOwner: owner.checkpointOwner }) });
  assert.equal(mismatch.status, 409);
  assert.deepEqual(await mismatch.json(), { error: 'review-session-changed' });
  const { link } = await f.browserPost(base + '/sharing', owner, { role: 'viewer', duration: '1h', password: '' }, 201, 'read-activity-guest-link');
  const redeemed = await f.request('/api/latex/project-access/redeem', { method: 'POST', body: JSON.stringify({ token: link.token, password: '' }),
    headers: { Origin: siteOrigin, 'Content-Type': 'application/json' } });
  assert.equal(redeemed.status, 200);
  const cookie = issuedCookie(redeemed, '__Host-fellowera-project');
  const guestSession = await f.request('/api/latex/auth/session?include=checkpoint-owner&project=' + projectId, { headers: { Cookie: cookie } });
  const guest = await guestSession.json();
  assert.equal(guest.signedIn, true);
  assert.match(guest.checkpointOwner, /^[A-Za-z0-9_-]{43}$/u);
  const direct = await f.request(activityPath, { headers: signedHeaders({ cookie, checkpointOwner: guest.checkpointOwner }) });
  assert.equal(direct.status, 401);
  assert.equal(Object.hasOwn(await direct.json(), 'activity'), false);

  assert.ok(first.tokens.expires_in > 0);
  now += first.tokens.expires_in * 1_000 + 1;
  await assert.rejects(() => read(first.sdk, { fromLine: 2 }), { code: 401 });
  assert.equal(count(), 4);
  assert.deepEqual(await list(owner), visibleRows);
  await f.reopenAccount();
  assert.equal(countImmediately(), 4);
  assert.deepEqual(await list(viewer), visibleRows);
  assert.deepEqual(await review(), feedBefore);
  assert.equal((await f.readSaved(owner, projectId, 1)).files[hiddenPath], hiddenText);
});

test('keeps the legacy compile activity envelope unchanged alongside standard OAuth read activity', { timeout: 25_000 }, async t => {
  const f = await fixture(t, { compileRequestsEnabled: true, readActivityEnabled: true });
  const [owner, viewer] = await Promise.all(['owner', 'viewer'].map(f.login));
  const { sdk: creator } = await f.authorize(owner, null, 'project:create');
  const { projectId } = success(await call(creator, createTool, { title: 'Coexisting compile and read activity', operationId: 'coexisting-activity' }));
  await f.invite(projectId, owner, viewer, 'viewer');
  const { sdk, tokens } = await f.authorize(owner, projectId);
  const base = `${projectPath}/${projectId}`;
  const grantId = f.compileGrantId(tokens.access_token);
  await f.browserPost(base + '/browser-compilations/approval', owner, { grantId, enabled: true }, 200);
  const request = success(await call(sdk, 'request_compile', { projectId, expectedRevision: 1 }));
  assert.equal(request.status, 'queued');
  const legacy = async () => {
    const response = await f.request(base + '/review?view=ai-activity', { headers: signedHeaders(viewer) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    return response.text();
  };
  const prior = await legacy();
  const body = JSON.parse(prior);
  assert.equal(body.activity.length, 1);
  const [{ id, requestedAt }] = body.activity;
  assert.match(id, /^[a-f0-9-]{36}$/u);
  assert.notEqual(id, request.requestId);
  assert.ok(Number.isFinite(Date.parse(requestedAt)));
  assert.deepEqual(body, { version: 1, projectId, activity: [{ id, requestedAt, revision: 1, status: 'queued', actor: {
    id: accountProjectMemberId(projectId, owner.accountId), role: 'owner', kind: 'ai', displayName: owner.displayName,
    mcpClient: { kind: 'oauth', name: owner.application.name },
  } }] });
  assert.deepEqual(await readMcpActivity(f, viewer, projectId), []);
  const saved = await f.readSaved(owner, projectId, 1);
  const page = success(await call(sdk, 'read', { projectId, path: saved.main, expectedRevision: 1 }));
  const readActivity = await readMcpActivity(f, viewer, projectId);
  assert.equal(readActivity.length, 1);
  assert.deepEqual(readActivity.map(({ status, revision, path, fromLine, toLine }) => ({ status, revision, path, fromLine, toLine })),
    [{ status: 'read', revision: 1, path: saved.main, fromLine: page.fromLine, toLine: page.toLine }]);
  assert.equal(await legacy(), prior);
  const feed = await (await f.request(base + '/review?after=0', { headers: signedHeaders(viewer) })).json();
  assert.equal(feed.aiCompileActivity, true);
  assert.equal(feed.aiReadActivity, true);
  assert.deepEqual(await f.readSaved(owner, projectId, 1), saved);
});

test('records standard OAuth write activity at the committed postimage ranges', { timeout: 25_000 }, async t => {
  let now = Date.now();
  const f = await fixture(t, { fileVisibility: true, compileRequestsEnabled: true, readActivityEnabled: true, now: () => now });
  const [owner, editor, viewer] = await Promise.all(['owner', 'editor', 'viewer'].map(f.login));
  const { sdk: creator } = await f.authorize(owner, null, 'project:create');
  const main = 'main.tex';
  const annex = 'chapters/annex.tex';
  const source = ['\\documentclass{article}', '\\begin{document}', '🧪 Early anchor.', 'Retained line.', 'Late anchor.', '\\end{document}'].join('\r\n');
  const appendix = '% Private introduction.\r\nPrivate anchor.\r\nUnchanged annex text.';
  const { projectId } = success(await call(creator, createTool, { title: 'Write activity fixture', operationId: 'create-activity-paper',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text: source }, { path: annex, text: appendix }] } }));
  const unrelated = success(await call(creator, createTool, { title: 'Separate project', operationId: 'write-activity-other-project' }));
  await f.invite(projectId, owner, editor, 'editor');
  await f.invite(projectId, owner, viewer, 'viewer');
  const { sdk } = await f.authorize(editor, projectId, 'project:write');
  const base = `${projectPath}/${projectId}`;
  const activityPath = base + '/review?view=mcp-activity';
  const activity = async (actor = viewer, manageApproval = false) => {
    const headers = { ...signedHeaders(actor), ...(manageApproval && { Accept: mcpActivityApprovalAccept }) };
    const response = await f.request(activityPath, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const { activity, ...envelope } = await response.json();
    assert.deepEqual(envelope, { version: 2, projectId });
    assert.ok(Array.isArray(activity) && activity.length <= 20);
    return activity;
  };
  const legacy = async view => {
    const response = await f.request(`${base}/review?view=${view}`, { headers: signedHeaders(viewer) });
    assert.equal(response.status, 200);
    return response.text();
  };
  const feed = await (await f.request(base + '/review?after=0', { headers: signedHeaders(viewer) })).json();
  assert.equal(feed.aiActivity, true);
  assert.equal(feed.aiReadActivity, true);
  assert.equal(feed.aiCompileActivity, true);
  assert.deepEqual(await activity(), []);
  const before = await f.readSaved(editor, projectId, 1);
  assert.deepEqual(before.files, { [main]: source, [annex]: appendix });
  const room = await f.openRoom(editor, projectId);
  const { ready } = room;
  assert.equal(ready.revision, 1);

  // Keep a completed compile row in the old feed when later edits advance the saved head.
  const compile = await f.authorize(owner, projectId);
  const compilePath = base + '/browser-compilations';
  await f.browserPost(compilePath + '/approval', owner, { grantId: f.compileGrantId(compile.tokens.access_token), enabled: true }, 200);
  const job = success(await call(compile.sdk, 'request_compile', { projectId, expectedRevision: 1 }));
  const proof = { roomEpoch: ready.roomEpoch, revision: 1, savedDigest: ready.savedDigest, leaseNonce: 'w'.repeat(43) };
  await f.browserPost(compilePath + '/device', editor, { roomEpoch: ready.roomEpoch, enabled: true }, 200);
  assert.equal((await f.browserPost(compilePath + '/claim', editor, proof, 200)).compilation.requestId, job.requestId);
  await f.browserPost(compilePath + '/result', editor, { ...proof, requestId: job.requestId, outcome: 'compiled', pageCount: 1 }, 200);
  const compileV1 = await legacy('ai-activity');
  assert.equal(JSON.parse(compileV1).activity[0].status, 'compiled');

  success(await call(sdk, 'read', { projectId, path: main, expectedRevision: 1, fromLine: 2 }));
  const readV1 = await legacy('mcp-read-activity');
  const [read] = JSON.parse(readV1).activity;
  assert.ok(read && !Object.hasOwn(read, 'kind'));
  const readRow = { ...read, kind: 'read' };
  assert.deepEqual(await activity(), [readRow]);

  const replace = (path, oldText, newText) => ({ kind: 'replaceText', path, oldText, newText });
  const change = { projectId, expectedRevision: 1, operationId: 'record-exact-postimage', operations: [
    replace(main, 'Late anchor.', 'Late revised 🦉.'),
    replace(main, 'Early anchor.', 'Early revised.\r\nContinuation with 🛰️.'),
    replace(annex, 'Private anchor.', 'Private revised.\r\nPrivate supporting text.'),
  ] };
  const write = (selection = change, client = sdk) => call(client, editTool, selection);
  const storage = () => ({
    head: { ...f.db.prepare('SELECT revision, head_snapshot_id FROM latex_projects WHERE id=?').get(projectId) },
    snapshots: f.db.prepare('SELECT count(*) AS n FROM latex_snapshots WHERE project_id=?').get(projectId).n,
    edits: f.db.prepare(`SELECT count(*) AS n FROM latex_mcp_project_writes AS w
      JOIN latex_snapshots AS s ON s.id=w.snapshot_id WHERE s.project_id=? AND w.kind='edit'`).get(projectId).n,
    logged: f.db.prepare('SELECT count(*) AS n FROM latex_mcp_write_activity WHERE project_id=?').get(projectId).n,
  });
  const originalStorage = storage();
  assert.deepEqual([originalStorage.snapshots, originalStorage.edits, originalStorage.logged], [1, 0, 0]);
  const writable = new DatabaseSync(f.databasePath);
  try {
    writable.exec(`CREATE TRIGGER interrupted_mcp_write_activity BEFORE INSERT ON latex_mcp_write_activity
      BEGIN SELECT RAISE(ABORT, 'synthetic write activity append interruption'); END;`);
    const [failed] = await Promise.allSettled([write()]);
    assert.ok(failed.status === 'rejected' || failed.value.isError === true);
    if (failed.status === 'fulfilled') assert.equal(failed.value.structuredContent?.receipt, undefined);
    assert.deepEqual(storage(), originalStorage);
    assert.deepEqual(await f.readSaved(viewer, projectId, 1), before);
    assert.deepEqual(snapshot(room.doc).files, before.files);
    assert.deepEqual(await activity(), [readRow]);
  } finally {
    writable.exec('DROP TRIGGER IF EXISTS interrupted_mcp_write_activity');
    writable.close();
  }

  now += 10;
  const [notice, committedResult] = await Promise.all([room.nextSave(2), write()]);
  const committed = success(committedResult);
  assert.deepEqual([committed.currentRevision, committed.receipt.headRevision, committed.replayed], [2, 2, false]);
  assert.equal(notice.digest, committed.receipt.digest);
  assert.deepEqual(storage(), { head: { revision: 2, head_snapshot_id: committed.receipt.snapshotId }, snapshots: 2, edits: 1, logged: 1 });
  const exactFiles = {
    [main]: ['\\documentclass{article}', '\\begin{document}', '🧪 Early revised.', 'Continuation with 🛰️.', 'Retained line.',
      'Late revised 🦉.', '\\end{document}'].join('\r\n'),
    [annex]: '% Private introduction.\r\nPrivate revised.\r\nPrivate supporting text.\r\nUnchanged annex text.',
  };
  assert.deepEqual((await f.readSaved(viewer, projectId, 2)).files, exactFiles);
  assert.deepEqual(snapshot(room.doc).files, exactFiles);
  const [writeRow, repeatedRead] = await activity();
  const byLocation = (a, b) => a.path.localeCompare(b.path) || a.fromLine - b.fromLine;
  assert.match(writeRow.id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u);
  assert.notEqual(writeRow.id, read.id);
  assert.deepEqual({ ...writeRow, locations: writeRow.locations.toSorted(byLocation) }, {
    kind: 'write', id: writeRow.id, connectionId: read.connectionId, connectionReference: read.connectionReference,
    actor: { id: accountProjectMemberId(projectId, editor.accountId), role: 'editor', kind: 'ai', displayName: editor.displayName,
      mcpClient: { kind: 'oauth', name: editor.application.name } },
    occurredAt: new Date(now).toISOString(), revision: 2, locations: [
      { path: annex, fromLine: 2, toLine: 3 }, { path: main, fromLine: 3, toLine: 4 }, { path: main, fromLine: 6, toLine: 6 },
    ],
  });
  assert.deepEqual(repeatedRead, readRow);
  assert.deepEqual(await activity(editor, true), [writeRow, readRow].map(row => ({ ...row, manageApproval: true })));
  assert.deepEqual(await activity(editor), [writeRow, readRow]);
  assert.deepEqual(await activity(viewer, true), [writeRow, readRow]);
  assert.deepEqual(await activity(owner, true), [writeRow, readRow]);

  assert.deepEqual(success(await write()), { ...committed, replayed: true });
  failure(await write({ ...change, operationId: 'stale-activity-edit' }), 'revision-conflict');
  failure(await write({ ...change, operationId: 'unchanged-activity-edit', expectedRevision: 2,
    operations: [replace(main, 'Retained line.', 'Retained line.')] }), 'project-file-edit-unchanged');
  assert.deepEqual(storage(), { head: { revision: 2, head_snapshot_id: committed.receipt.snapshotId }, snapshots: 2, edits: 1, logged: 1 });

  now += 10;
  const personal = await f.personalToken(editor, projectId, 'Scoped personal edit', 'source', 'project:write');
  const advanced = success(await write({ ...change, operationId: 'personal-activity-control', expectedRevision: 2,
    operations: [replace(main, '\\begin{document}', '\\begin{document}\r\nA separately saved later line.')] }, personal));
  assert.equal(advanced.currentRevision, 3);
  assert.equal(advanced.actor.mcpClient.kind, 'personal');
  assert.deepEqual(success(await write()), { ...committed, currentRevision: 3, replayed: true });
  assert.deepEqual(storage(), { head: { revision: 3, head_snapshot_id: advanced.receipt.snapshotId }, snapshots: 3, edits: 2, logged: 1 });
  assert.deepEqual(await activity(), [writeRow, readRow]);

  await f.browserPost(base + '/mcp-file-visibility', owner, { path: annex, visible: false, revision: 3, epoch: 0 }, 200);
  const [redacted, allowedRead] = await activity();
  assert.deepEqual(redacted, { ...writeRow, locations: writeRow.locations.filter(({ path }) => path === main) });
  assert.deepEqual(allowedRead, readRow);
  assert.doesNotMatch(JSON.stringify(redacted), /annex|Private revised|Early revised/u);
  assert.deepEqual(await activity(owner), [redacted, readRow]);
  assert.equal(await legacy('mcp-read-activity'), readV1);
  assert.equal(await legacy('ai-activity'), compileV1);
  assert.equal((await f.request(`${projectPath}/${unrelated.projectId}/review?view=mcp-activity`, { headers: signedHeaders(viewer) })).status, 404);
  const mismatch = await f.request(activityPath, { headers: signedHeaders({ ...viewer, checkpointOwner: owner.checkpointOwner }) });
  assert.equal(mismatch.status, 409);
  assert.deepEqual(await mismatch.json(), { error: 'review-session-changed' });
  const { link } = await f.browserPost(base + '/sharing', owner, { role: 'viewer', duration: '1h', password: '' }, 201, 'write-activity-guest');
  const redeemed = await f.request('/api/latex/project-access/redeem', { method: 'POST', body: JSON.stringify({ token: link.token, password: '' }),
    headers: { Origin: siteOrigin, 'Content-Type': 'application/json' } });
  assert.equal(redeemed.status, 200);
  const cookie = issuedCookie(redeemed, '__Host-fellowera-project');
  const session = await f.request('/api/latex/auth/session?include=checkpoint-owner&project=' + projectId, { headers: { Cookie: cookie } });
  const { signedIn, checkpointOwner } = await session.json();
  assert.equal(signedIn, true);
  assert.match(checkpointOwner, /^[A-Za-z0-9_-]{43}$/u);
  const guest = await f.request(activityPath, { headers: signedHeaders({ cookie, checkpointOwner }) });
  assert.equal(guest.status, 401);
  assert.equal(Object.hasOwn(await guest.json(), 'activity'), false);
  await f.browserPost(base + '/mcp-file-visibility', owner, { path: main, visible: false, revision: 3, epoch: 1 }, 200);
  assert.deepEqual(await activity(), [{ ...redacted, locations: [] }]);
  assert.equal(storage().logged, 1);
});

test('pauses and restores a single project on an All projects approval', { timeout: 25_000 }, async t => {
  const f = await fixture(t, { fileVisibility: true, projectExclusionsEnabled: true });
  const [owner, editor] = await Promise.all(['owner', 'editor'].map(f.login));
  const primary = await f.authorize(owner, null, 'project:create');
  const sibling = await f.authorize(owner, null);
  const projectOwner = await f.authorize(editor, null, 'project:create');
  const main = 'main.tex';
  const annex = 'sections/private-notes.tex';
  const scopeNote = 'Source visible to the selected project only.';
  const privateNote = 'Restricted appendix evidence.';
  const create = async (sdk, title, operationId, text, includeAnnex = false) => success(await call(sdk, createTool, { title, operationId,
    template: { kind: 'files', main, engine: 'pdflatex', files: [
      { path: main, text: ['\\documentclass{article}', '\\begin{document}', text, '\\end{document}'].join('\n') },
      ...(includeAnnex ? [{ path: annex, text: privateNote }] : []),
    ] },
  }));
  const { projectId: paused } = await create(projectOwner.sdk, 'Pause scope fixture', 'scope-pause-existing', scopeNote, true);
  const { projectId: kept } = await create(primary.sdk, 'Keep scope fixture', 'scope-keep-existing', 'A different project remains available.');
  await f.invite(paused, editor, owner, 'editor');
  const check = async (sdk, projectId) => success(await call(sdk, connectionTool, { projectId }));
  const list = async (sdk, ...ids) => {
    const { projects } = success(await call(sdk, 'list_projects'));
    assert.deepEqual(projects.map(({ id }) => id).sort(), ids.sort());
  };
  const read = (sdk, projectId, path = main) => call(sdk, 'read', { ...(projectId ? { projectId } : {}), path, expectedRevision: 1 });
  const approval = await check(primary.sdk, paused);
  const independent = await check(sibling.sdk, paused);
  const { approvalReference: reference, name } = approval.connection;
  const siblingReference = independent.connection.approvalReference;
  assert.equal(name, independent.connection.name);
  assert.notEqual(reference, siblingReference);
  assert.equal(approval.project.role, 'editor');
  assert.deepEqual(approval.projectSelection, { mode: 'all' });
  assert.ok(approval.permissions.includes('project:create'));
  await list(primary.sdk, paused, kept);
  assert.ok((await read(primary.sdk, paused)).content[0].text.includes(scopeNote));
  assert.ok((await read(primary.sdk, paused, annex)).content[0].text.includes(privateNote));

  const settingsPath = '/oauth/connections';
  const settings = async projectId => {
    const query = new URLSearchParams({ locale: 'en', ...(projectId && { project_id: projectId }) });
    const response = await f.request(`${settingsPath}?${query}`, { headers: { Cookie: owner.cookie } });
    assert.equal(response.status, 200);
    const html = await response.text();
    if (projectId) {
      assert.ok(html.includes('<select id="project" name="project_id">'));
      assert.ok(html.includes(`<option value="${projectId}" selected>`));
    }
    return html;
  };
  const forms = html => [...html.matchAll(/<form\b[\s\S]*?<\/form>/gu)].map(([markup]) => ({ markup, fields: hiddenFields(markup) }));
  const exactForm = (html, action, approvalReference = reference) => forms(html).find(({ fields }) => {
    const grantId = fields.get('grant_id');
    return fields.get('action') === action && grantId && latexMcpOAuthApprovalReference(grantId) === approvalReference;
  });
  const pauseAction = 'remove-project-connection';
  const restoreAction = 'restore-project-connection';
  const projectForm = (html, action, projectId, approvalReference) => {
    const form = exactForm(html, action, approvalReference);
    assert.ok(form, 'The selected grant should offer its current project access action');
    assert.match(form.markup, /^<form method="post" action="\/oauth\/connections">/u);
    assert.deepEqual([...form.fields.keys()].sort(), ['action', 'confirmation', 'grant_id', 'locale', 'project_id']);
    assert.equal(form.fields.get('project_id'), projectId);
    assert.equal(form.fields.get('confirmation'), owner.checkpointOwner);
    assert.equal(form.fields.get('locale'), 'en');
    return form.fields;
  };
  const origin = new URL(f.resource).origin;
  const submit = (fields, actor = owner, submittingOrigin = origin) => f.request(settingsPath, { method: 'POST',
    headers: { Cookie: actor.cookie, Origin: submittingOrigin }, body: new URLSearchParams(fields) });
  const assertProjectRedirect = (response, projectId) => {
    assert.equal(response.status, 303);
    const target = new URL(response.headers.get('location'), origin);
    assert.equal(target.origin, origin);
    assert.equal(target.pathname, settingsPath);
    assert.equal(target.searchParams.get('project_id'), projectId);
    assert.equal(target.searchParams.get('locale'), 'en');
  };

  assert.equal(exactForm(await settings(), pauseAction), undefined);
  const offered = await settings(paused);
  const pause = projectForm(offered, pauseAction, paused);
  assert.notEqual(projectForm(offered, pauseAction, paused, siblingReference).get('grant_id'), pause.get('grant_id'));
  const foreign = new URLSearchParams(pause);
  foreign.set('confirmation', editor.checkpointOwner);
  assert.equal((await submit(foreign, editor)).status, 404);
  assert.equal((await submit(pause, owner, siteOrigin)).status, 403);
  assert.equal(success(await read(primary.sdk, paused)).projectId, paused);
  assertProjectRedirect(await submit(pause), paused);
  assertProjectRedirect(await submit(pause), paused);
  await list(primary.sdk, kept);
  assert.equal(success(await read(primary.sdk)).projectId, kept);
  const denied = await read(primary.sdk, paused);
  failure(denied, 'access-denied');
  assert.ok(!JSON.stringify(denied).includes(scopeNote));
  await list(sibling.sdk, paused, kept);
  assert.equal(success(await read(sibling.sdk, paused)).projectId, paused);
  assert.ok((await f.readSaved(owner, paused, 1)).files[main].includes(scopeNote));

  const pausedSettings = await settings(paused);
  assert.equal(exactForm(pausedSettings, pauseAction), undefined);
  const restore = projectForm(pausedSettings, restoreAction, paused);
  assert.equal(restore.get('grant_id'), pause.get('grant_id'));
  projectForm(pausedSettings, pauseAction, paused, siblingReference);
  projectForm(await settings(kept), pauseAction, kept);
  const edit = exactForm(pausedSettings, 'update-connection');
  assert.match(edit?.markup ?? '', /name="project_scope" value="all" checked/u);
  assert.match(edit.markup, /name="allow_project_create" value="1"[^>]*\bchecked\b/u);
  edit.fields.set('project_scope', 'all');
  edit.fields.set('allow_project_create', '1');
  assert.equal((await submit(edit.fields)).status, 303);
  assert.equal(projectForm(await settings(paused), restoreAction, paused).get('grant_id'), pause.get('grant_id'));

  await f.reopenAccount({ projectExclusionsEnabled: false });
  await list(primary.sdk, kept);
  assert.equal(success(await read(primary.sdk)).projectId, kept);
  failure(await read(primary.sdk, paused), 'access-denied');
  await list(sibling.sdk, paused, kept);
  const disabledSettings = await settings(paused);
  assert.ok(forms(disabledSettings).every(({ fields }) => ![pauseAction, restoreAction].includes(fields.get('action'))));
  assert.equal((await submit(restore)).status, 404);
  assert.equal((await submit(pause)).status, 404);
  failure(await read(primary.sdk, paused), 'access-denied');

  await f.reopenAccount();
  assert.equal(projectForm(await settings(paused), restoreAction, paused).get('grant_id'), pause.get('grant_id'));
  const rotation = await f.request('/oauth/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token',
    client_id: owner.application.clientId, resource: f.resource, refresh_token: primary.tokens.refresh_token }) });
  assert.equal(rotation.status, 200);
  const refreshed = await f.connect((await rotation.json()).access_token);
  await list(refreshed, kept);
  failure(await read(refreshed, paused), 'access-denied');
  const afterRefresh = await check(refreshed, kept);
  assert.equal(afterRefresh.connection.approvalReference, reference);
  assert.deepEqual(afterRefresh.projectSelection, approval.projectSelection);
  assert.deepEqual(afterRefresh.permissions, approval.permissions);
  const { projectId: future } = await create(refreshed, 'Future scope fixture', 'scope-future-project', 'Newly eligible source is included.');
  await list(refreshed, kept, future);
  await list(sibling.sdk, paused, kept, future);
  assert.equal(success(await read(refreshed, future)).projectId, future);
  failure(await read(refreshed, paused), 'access-denied');

  await f.browserPost(`${projectPath}/${paused}/mcp-file-visibility`, editor, { path: annex, visible: false, revision: 1, epoch: 0 }, 200);
  const currentRestore = projectForm(await settings(paused), restoreAction, paused);
  assertProjectRedirect(await submit(currentRestore), paused);
  assertProjectRedirect(await submit(currentRestore), paused);
  await list(refreshed, paused, kept, future);
  await list(sibling.sdk, paused, kept, future);
  assert.equal(success(await read(refreshed, paused)).projectId, paused);
  failure(await read(refreshed, paused, annex), 'manuscript-file-unavailable');
  const restored = await settings(paused);
  assert.equal(exactForm(restored, restoreAction), undefined);
  assert.equal(projectForm(restored, pauseAction, paused).get('grant_id'), pause.get('grant_id'));
  assert.equal((await check(refreshed, paused)).connection.approvalReference, reference);

  // The first ID must be removed before the shared candidate query takes two rows.
  const [first, ...remaining] = [paused, kept, future].sort();
  assertProjectRedirect(await submit(projectForm(await settings(first), pauseAction, first)), first);
  await list(refreshed, ...remaining);
  failure(await read(refreshed), 'mcp-project-required');
  assertProjectRedirect(await submit(projectForm(await settings(first), restoreAction, first)), first);
  await list(refreshed, paused, kept, future);
});

test('reviews saved MCP text edits individually, with authenticated room conflicts and restart-safe receipts', { timeout: 30_000 }, async t => {
  const f = await fixture(t);
  const owner = await f.login('owner');
  const editor = await f.login('editor');
  const viewer = await f.login('viewer');
  const { sdk: writer, tokens } = await f.authorize(owner, null, 'project:create', 'project:write');
  const path = 'main.tex';
  const chapter = 'chapter.tex';
  const text = '🧪 alpha | beta | remove | tail';
  const { projectId } = success(await call(writer, createTool, { title: 'Laboratory notes', operationId: 'lab',
    template: { kind: 'files', main: path, engine: 'lualatex', files: [{ path, text }, { path: chapter, text: 'ABC' }] } }));
  await f.invite(projectId, owner, editor, 'editor');
  await f.invite(projectId, owner, viewer, 'viewer');
  const route = projectPath + '/' + projectId + '/direct-edits';
  const read = async actor => {
    const response = await f.request(route, { headers: signedHeaders(actor) });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/u);
    return response.json();
  };
  assert.deepEqual(await read(owner), { projectId, revision: 1, changes: [] });
  const replace = (oldText, newText) => ({ kind: 'replaceText', path, oldText, newText });
  const action = { projectId, expectedRevision: 1, operationId: 'four-changes',
    operations: [replace('alpha', 'omega'), replace('beta', 'beta+'), replace('remove', ''),
      { kind: 'putFile', path: chapter, text: 'AXC', expectedDigest: createHash('sha256').update('ABC').digest('hex') }] };
  const committed = success(await call(writer, editTool, action));
  assert.equal(success(await call(writer, editTool, action)).replayed, true);
  const { changes, revision } = await read(editor);
  assert.equal(revision, 2);
  assert.deepEqual(changes.map(({ before, after }) => [before, after]), [['alpha', 'omega'], ['', '+'], ['remove', ''], ['ABC', 'AXC']]);
  const saved = await f.readSaved(editor, projectId, 2);
  for (const change of changes) {
    assert.deepEqual(change.actor, committed.actor);
    assert.equal(change.revision, 2);
    assert.equal(change.conflict, false);
    assert.equal(saved.files[change.path].slice(change.from, change.to), change.after);
    assert.equal(change.createdAt, Date.parse(committed.receipt.committedAt));
  }
  const [first, insertion, deletion, whole] = changes;
  const decide = (actor, { id }, decision, status = 200) => f.browserPost(route, actor, { id, decision }, status);
  assert.equal((await f.request(route)).status, 401);
  assert.equal((await f.request(route, { headers: { Cookie: owner.cookie } })).status, 409);
  assert.equal((await f.request(route, { headers: signedHeaders(viewer) })).status, 404);
  assert.equal((await f.request(route, { headers: { ...signedHeaders(owner), Authorization: 'Bearer ' + tokens.access_token } })).status, 404);
  await decide(viewer, insertion, 'reject', 403);
  assert.equal((await f.request(route, { method: 'POST', headers: { ...signedHeaders(owner), Origin: identityOrigin,
    'Content-Type': 'application/json' }, body: JSON.stringify({ id: insertion.id, decision: 'reject' }) })).status, 403);
  await f.browserPost(route, owner, { id: insertion.id, decision: 'keep', after: 'forged' }, 400);
  await f.reopenAccount();
  assert.deepEqual((await read(owner)).changes, changes);
  const result = await decide(editor, deletion, 'reject');
  assert.deepEqual(result, { projectId, id: deletion.id, decision: 'reject', revision: 3, replayed: false });
  assert.equal((await f.readSaved(owner, projectId, 3)).files[path], '🧪 omega | beta+ | remove | tail');
  assert.deepEqual(await decide(editor, deletion, 'reject'), { ...result, replayed: true });
  await decide(owner, deletion, 'keep', 409);
  assert.equal((await decide(editor, whole, 'keep')).revision, 3);

  const left = await f.openRoom(owner, projectId);
  const right = await f.openRoom(editor, projectId);
  const source = projectMaps(right.doc).files.get(path);
  async function insert(at, value) {
    const changed = new Promise(resolve => left.doc.once('update', resolve));
    source.insert(at, value);
    await changed;
  }
  await insert(0, 'peer ');
  const [notice] = await Promise.all([left.nextSave(4), decide(owner, insertion, 'reject')]);
  assert.equal(notice.revision, 4);
  assert.equal((await f.readSaved(owner, projectId, 4)).files[path], '🧪 omega | beta | remove | tail');
  assert.equal(snapshot(left.doc).files[path], 'peer 🧪 omega | beta | remove | tail');
  await insert(source.toString().indexOf('omega') + 2, 'X');
  assert.deepEqual(await decide(owner, first, 'reject', 409), { error: 'direct-edit-conflict' });
  assert.equal(snapshot(left.doc).files[path], 'peer 🧪 omXega | beta | remove | tail');
  assert.deepEqual((await read(editor)).changes.map(({ id }) => id), [first.id]);
  assert.equal((await decide(editor, first, 'keep')).revision, 4);
  assert.deepEqual((await read(owner)).changes, []);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM latex_direct_edits WHERE detail IS NOT NULL').get().n, 0);
});

test('keeps pending text across snapshot retention and refuses an unreviewable MCP write atomically', { timeout: 45_000 }, async t => {
  const f = await fixture(t, { maxAutoSaves: 70 });
  const owner = await f.login('owner');
  const { sdk } = await f.authorize(owner, null, 'project:create', 'project:write');
  const path = 'main.tex';
  const labels = Array.from({ length: 1025 }, (_, index) => 'entry' + String(index).padStart(4, '0'));
  const { projectId } = success(await call(sdk, createTool, { title: 'Field records', operationId: 'field-records',
    template: { kind: 'files', main: path, engine: 'lualatex', files: [{ path, text: labels.join(' ') }] } }));
  const root = projectPath + '/' + projectId;
  const route = root + '/direct-edits';
  const retention = await f.request(root + '/storage', { method: 'PATCH', headers: { ...signedHeaders(owner),
    'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
  assert.equal(retention.status, 200);
  const read = () => f.request(route, { headers: signedHeaders(owner) }).then(response => response.json());
  const operation = oldText => ({ kind: 'replaceText', path, oldText, newText: 'record' + oldText.slice(5) });
  for (let batch = 0; batch < 64; batch++) {
    success(await call(sdk, editTool, { projectId, expectedRevision: batch + 1, operationId: 'update-' + batch,
      operations: labels.slice(batch * 16, batch * 16 + 16).map(operation) }));
  }
  const last = { projectId, expectedRevision: 65, operationId: 'after-review', operations: [operation(labels.at(-1))] };
  failure(await call(sdk, editTool, last), 'project-file-edit-review-limit');
  const pending = await read();
  assert.equal(pending.revision, 65);
  assert.equal(pending.changes.length, 1024);
  const first = pending.changes.find(change => change.before === labels[0]);
  assert.equal(first.conflict, false);
  assert.equal(f.db.prepare('SELECT payload FROM latex_snapshots WHERE project_id = ? AND revision = 2').get(projectId).payload, null);
  await f.browserPost(route, owner, { id: first.id, decision: 'reject' }, 200);
  const expected = labels.map((value, index) => index === 0 || index === 1024 ? value : operation(value).newText);
  assert.equal((await f.readSaved(owner, projectId, 66)).files[path], expected.join(' '));
  success(await call(sdk, editTool, { ...last, expectedRevision: 66 }));
  assert.equal((await read()).changes.length, 1024);
});

test('continues one anchored project discussion across independent MCP apps without a task or file edit', { timeout: 25_000 }, async t => {
  const f = await fixture(t, { fileVisibility: true });
  const owner = await f.login('owner');
  const viewer = await f.login('viewer');
  const editor = await f.login('editor');
  const { sdk: creator } = await f.authorize(owner, null, 'project:create');
  const path = 'main.tex';
  const quote = 'Mean loss is the sum of the observed losses.';
  const { projectId } = success(await call(creator, createTool, { title: 'Loss estimates', operationId: 'start-discussion-study',
    template: { kind: 'files', main: path, engine: 'pdflatex', files: [{ path, text: quote }] } }));
  const prefix = projectPath + '/' + projectId;
  await f.invite(projectId, owner, editor, 'editor');
  await f.invite(projectId, owner, viewer, 'viewer');
  const original = await f.readSaved(owner, projectId, 1);
  const commentRead = 'review:read-comments';
  const tool = 'reply_to_comment';
  const scopes = [commentRead, createCommentScope];
  // The owner authorizes two distinct registered apps. The third reviewer uses a named editor token.
  const { sdk: claude } = await f.authorize({ ...owner, application: applications.editor }, projectId, ...scopes);
  const { sdk: codex } = await f.authorize(owner, projectId, ...scopes);
  const peer = await f.personalToken(editor, projectId, 'Statistics reviewer', 'source', 'review', ...scopes);
  const { sdk: observer } = await f.authorize(viewer, projectId, ...scopes);
  const { sdk: taskOnly } = await f.authorize(editor, projectId, replyScope);
  const { sdk: writeOnly } = await f.authorize(editor, projectId, createCommentScope);
  const reader = await f.personalToken(owner, projectId, 'Discussion reader', 'review', commentRead);
  for (const sdk of [taskOnly, writeOnly, reader]) assert.ok(!(await toolNames(sdk)).includes(tool));
  for (const sdk of [claude, codex, peer]) {
    const names = await toolNames(sdk);
    assert.ok(names.includes(tool) && !names.includes(replyTool));
    const info = success(await call(sdk, connectionTool, { projectId }));
    assert.equal(info.project.canReplyToComment, true);
    assert.equal(info.project.canReplyToReview, false);
  }
  assert.equal(success(await call(observer, connectionTool, { projectId })).project.canReplyToComment, false);
  const suggestion = '计算平均值时请核对分母。';
  const { commentId: id } = success(await call(claude, 'create_comment', {
    projectId, path, quote, body: suggestion, revision: 1, operationId: 'question',
  }));
  const read = async sdk => success(await call(sdk, 'get_comment', { projectId, id }));
  const first = await read(codex);
  assert.equal(first.comment.actor.mcpClient.name, applications.editor.name);
  assert.equal(first.comment.anchor.quote, quote);
  const input = { projectId, id, revision: first.revision, body: 'Should n count only valid observations?', operationId: 'followup' };
  const answer = (sdk, fields) => call(sdk, tool, { ...input, ...fields });
  failure(await answer(observer), 'access-denied');
  failure(await answer(codex, { projectId: 'other-project' }), 'access-denied');
  failure(await answer(codex, { revision: 2 }), 'revision-conflict');
  failure(await answer(codex, { body: ' ' }), 'review-input');
  for (const invalid of [{ projectId: undefined }, { revision: undefined }, { taskId: 1 }, { actor: first.comment.actor }]) {
    assert.equal((await answer(codex, invalid)).isError, true);
  }
  const room = await f.openRoom(owner, projectId);
  const notice = room.nextReview();
  const receipts = (await Promise.all([answer(codex), answer(codex)])).map(success);
  const written = receipts.find(result => !result.replayed);
  assert.equal(written.commentId, id);
  assert.equal((await notice).eventId, written.replyId);
  assert.deepEqual(receipts.find(result => result.replayed), { ...written, replayed: true });
  failure(await answer(codex, { body: 'Another question.' }), 'operation-conflict');
  const followup = await read(peer);
  assert.deepEqual(followup.discussion.map(entry => entry.body), [suggestion, input.body]);
  assert.equal(followup.discussion[1].actor.mcpClient.name, applications.owner.name);
  assert.equal(followup.discussion[1].actor.id, first.comment.actor.id);
  const response = 'Count valid observations and document exclusions.';
  const second = success(await answer(peer, { body: response }));
  assert.notEqual(second.replyId, written.replyId);
  const human = await f.browserPost(prefix + '/review', owner,
    { type: 'reply', threadId: id, body: 'I will verify the exclusions.', expectedAiAccessEventId: id }, 201, 'human-followup');
  const expected = [[id, applications.editor.name, suggestion], [written.replyId, applications.owner.name, input.body],
    [second.replyId, 'Statistics reviewer', response], [human.id, undefined, human.body]];
  const messages = events => events.map(event => [event.id, event.actor.mcpClient?.name, event.body]);
  assert.deepEqual(messages((await read(claude)).discussion), expected);
  assert.deepEqual(messages((await read(reader)).discussion), expected);
  assert.equal(success(await call(codex, 'list_comments', { projectId })).comments[0].replyCount, 3);
  const feed = await readAccountReviewFeed(projectId, 0, { checkpointOwner: owner.checkpointOwner,
    request: (url, options) => f.request(url, { ...options, headers: { ...signedHeaders(owner), ...options.headers } }) });
  assert.deepEqual(messages(feed.events), expected);
  assert.ok(feed.events.every(event => event.threadId === id && !event.assistantTaskId && !event.assistantSuggestion));
  assert.deepEqual(success(await call(peer, 'list_review_tasks', { projectId })).tasks, []);
  assert.deepEqual(await f.readSaved(owner, projectId, 1), original);
  const next = { operationId: 'followup-2' };
  await f.browserPost(prefix + '/review', owner, { type: 'resolve', threadId: id }, 201, 'resolve-discussion');
  assert.equal(failure(await answer(codex, next), 'review-state-conflict').nextAction, 'ask-editor-to-reopen');
  await f.browserPost(prefix + '/review', owner, { type: 'reopen', threadId: id }, 201, 'reopen-discussion');
  await f.browserPost(prefix + '/mcp-file-visibility', owner, { path, visible: false, revision: 1, epoch: 0 }, 200);
  failure(await answer(codex, next), 'review-comment-missing');
  failure(await answer(codex), 'review-comment-missing');
  await f.browserPost(prefix + '/mcp-file-visibility', owner, { path, visible: true, revision: 1, epoch: 1 }, 200);
  assert.deepEqual(success(await answer(codex)), { ...written, replayed: true });
  await f.browserPost(prefix + '/review', owner,
    { type: 'ai-access', threadId: id, aiAccess: false, expectedAiAccessEventId: id }, 201, 'close-discussion-access');
  failure(await answer(codex, next), 'review-comment-missing');
  failure(await answer(codex), 'review-comment-missing');
  assert.deepEqual(await f.readSaved(owner, projectId, 1), original);
});

test('omits cancelling adjacent MCP edits and restores a genuine double deletion as one gap', { timeout: 25_000 }, async t => {
  const f = await fixture(t);
  const owner = await f.login('owner');
  const { sdk } = await f.authorize(owner, null, 'project:create', 'project:write');
  const path = 'main.tex';
  const text = 'AB | tail';
  const { projectId } = success(await call(sdk, createTool, { title: 'Adjacent notes', operationId: 'adjacent',
    template: { kind: 'files', main: path, engine: 'lualatex', files: [{ path, text }] } }));
  const route = projectPath + '/' + projectId + '/direct-edits';
  const read = async () => {
    const response = await f.request(route, { headers: signedHeaders(owner) });
    assert.equal(response.status, 200);
    return (await response.json()).changes;
  };
  const replace = (oldText, newText) => ({ kind: 'replaceText', path, oldText, newText });
  success(await call(sdk, editTool, { projectId, operationId: 'cancel-prefix', expectedRevision: 1,
    operations: [replace('A', ''), replace('B', 'AB'), replace('tail', 'ending')] }));
  assert.equal((await f.readSaved(owner, projectId, 2)).files[path], 'AB | ending');
  const changes = await read();
  assert.deepEqual(changes.map(({ before, after }) => [before, after]), [['tail', 'ending']]);
  success(await call(sdk, editTool, { projectId, operationId: 'delete-prefix', expectedRevision: 2,
    operations: [replace('B', ''), replace('A', '')] }));
  const [gap, tail] = await read();
  assert.deepEqual([gap.before, gap.after, gap.from, gap.to, gap.conflict], ['AB', '', 0, 0, false]);
  assert.equal(tail.id, changes[0].id);
  await f.browserPost(route, owner, { id: gap.id, decision: 'reject' }, 200);
  assert.equal((await f.readSaved(owner, projectId, 4)).files[path], 'AB | ending');
  assert.deepEqual(await read(), changes);
});

test('applies independent project comment limits to existing OAuth and personal clients in both project selections', { timeout: 40_000 }, async t => {
  const doi = '10.5555/fellowera.limits';
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  let lookups = 0;
  const f = await fixture(t, { async mcpReferenceFetch() {
    lookups++;
    started.resolve();
    await resume.promise;
    return Response.json({ status: 'ok', message: { DOI: doi, type: 'journal-article', title: ['Rivers in spring'],
      author: [{ family: 'Pier', given: 'Eve' }], published: { 'date-parts': [[2025]] },
      'container-title': ['Water Science'] } });
  } });
  const owner = await f.login('owner');
  const editor = await f.login('editor');
  const { sdk: creator } = await f.authorize(owner, null, 'project:create');
  const path = 'main.tex';
  const quote = 'Three samples were collected.';
  const template = { kind: 'files', main: path, engine: 'lualatex',
    files: [{ path, text: quote }, { path: 'sources.bib', text: '' }] };
  const { projectId } = success(await call(creator, createTool, { title: 'Spring survey', operationId: 'spring', template }));
  await f.invite(projectId, owner, editor, 'editor');
  const root = projectPath + '/' + projectId;
  const route = root + '/mcp-connections';
  const thread = await f.browserPost(root + '/review', owner, { type: 'thread', aiAccess: true, revision: 1,
    anchor: { path, quote, from: 0, to: quote.length }, body: 'How many samples?' }, 201, 'survey-count');
  const { task } = await f.browserPost(root + '/ai-tasks', owner, { type: 'create', threadIds: [thread.id],
    revision: 1, instructions: 'Check this sample count.' }, 201, 'review-count');
  const common = ['project:write', 'review:read-comments', replyScope, createCommentScope];
  const oauth = [...common, 'review:propose', 'review:propose-evidence'];
  const personal = [...common, 'source', 'review', 'propose', 'propose-evidence'];
  const selected = await f.authorize(editor, projectId, ...oauth);
  const clients = new Map([
    [editor.application.name, selected.sdk],
    [applications.viewer.name, (await f.authorize({ ...editor, application: applications.viewer }, null, ...oauth)).sdk],
    ['Single paper', await f.personalToken(editor, projectId, 'Single paper', ...personal)],
    ['All papers', await f.personalToken(editor, null, 'All papers', ...personal)],
  ]);
  const response = await f.request(route, { headers: signedHeaders(owner) });
  assert.equal(response.status, 200);
  const { apps } = await response.json();
  const limit = (actor, id, mode = 'comment') => f.browserPost(route, actor,
    { id, mode, expectedMode: mode === 'comment' ? 'edit' : 'comment' }, 200);
  const info = async (sdk, target = projectId) => success(await call(sdk, connectionTool, { projectId: target })).project;
  // Removing a limit cannot confer file or proposal access on a create-only approval.
  const own = apps.find(entry => entry.mine && entry.name === owner.application.name);
  await limit(owner, own.id);
  await limit(owner, own.id, 'edit');
  const unchanged = await info(creator);
  assert.equal(unchanged.canEditFiles, false);
  assert.equal(unchanged.canSubmitProposal, false);
  const edit = { projectId, operationId: 'save-survey', expectedRevision: 1,
    operations: [{ kind: 'replaceText', path, oldText: quote, newText: 'Four samples were collected.' }] };
  const reference = { operationId: 'reference', expectedRevision: 1, bibPath: 'sources.bib', doi };
  const suggestion = { expectedRevision: 1, operationId: 'suggest-count', path, quote,
    replacement: 'Count the samples again.', rationale: 'Verify the count.' };
  const scoped = { taskId: task.id, threadId: thread.id, expectedRevision: 1 };
  function blocked(result, limitedBy = 'owner') {
    const details = failure(result, 'project-app-comment-only');
    assert.equal(details.mode, 'comment');
    assert.equal(details.requiredMode, 'edit');
    assert.equal(details.limitedBy, limitedBy);
    return details.message;
  }
  let index = 0;
  for (const [name, sdk] of clients) {
    const app = apps.find(entry => entry.name === name);
    assert.ok(app, name);
    const before = await info(sdk);
    assert.ok(before.canEditFiles && before.canSubmitProposal);
    if (index === 0) {
      // The owner changes the ceiling while a permitted lookup is in flight.
      const inFlight = call(sdk, 'add_reference', reference);
      await Promise.race([started.promise, inFlight.then(result => assert.fail(JSON.stringify(result.structuredContent)))]);
      try { await limit(owner, app.id); }
      finally { resume.resolve(); }
      blocked(await inFlight);
      const machine = await f.request(route, { method: 'POST', headers: { Origin: siteOrigin, 'Content-Type': 'application/json',
        Authorization: 'Bearer ' + selected.tokens.access_token },
        body: JSON.stringify({ id: app.id, mode: 'edit', expectedMode: 'comment' }) });
      assert.ok([401, 403, 404].includes(machine.status));
    } else await limit(owner, app.id);
    const limited = await info(sdk);
    assert.equal(limited.mode, 'comment');
    assert.equal(limited.canEditFiles, false);
    assert.equal(limited.canSubmitProposal, false);
    assert.ok(limited.canCreateComment && limited.canReplyToComment && limited.canReplyToReview);
    if (index === 0) {
      assert.deepEqual(Object.keys(projectAppCopy).sort(), webLocales.map(locale => locale.id).sort());
      assert.equal(requestWebLocale('it;q=0, zh-TW;q=0.6, fr;q=0.4').id, 'zh-hant');
      assert.equal(requestWebLocale('fr-CA', 'not-supported').id, 'fr');
      assert.equal(requestWebLocale('und').id, 'en');
      for (const { id, tag } of webLocales) {
        const copy = projectAppCopy[id];
        assert.ok(Object.keys(projectAppCopy.en).every(key => copy[key]?.trim()));
        const reason = blocked(await sdk.callTool({ name: editTool, arguments: edit, _meta: { locale: tag } }));
        assert.ok(reason.includes(copy.ownerLimit) && reason.includes(copy.fixLimit), tag);
      }
    }
    blocked(await call(sdk, editTool, edit));
    blocked(await call(sdk, 'suggest', suggestion));
    blocked(await call(sdk, 'add_reference', reference));
    blocked(await call(sdk, 'submit_review_proposal', { taskId: task.id, operationId: 'submit', baseRevision: 1,
      rationale: 'Check the numbers.', changes: [] }));
    blocked(await call(sdk, 'attach_evidence', { ...scoped, operationId: 'attach', title: 'Survey counts',
      why: 'Compare the sample count.', kind: 'note', data: { text: 'Three samples.' } }));
    assert.equal(success(await call(sdk, 'read_workspace_file', { projectId, path, expectedRevision: 1 })).text, quote);
    const comment = success(await call(sdk, 'create_comment', { projectId, revision: 1, operationId: 'comment-' + index,
      path, quote, body: 'Please check the count.' }));
    success(await call(sdk, 'reply_to_comment', { projectId, revision: 1, id: comment.commentId,
      operationId: 'follow-' + index, body: 'The report lists three.' }));
    success(await call(sdk, replyTool, { ...scoped, projectId, operationId: 'answer-' + index, body: 'The count is three.' }));
    await limit(editor, app.id);
    const message = blocked(await sdk.callTool({ name: editTool, arguments: edit, _meta: { 'openai/locale': 'zh-CN' } }), 'both');
    assert.match(message, /分享.*MCP 连接/u);
    await limit(owner, app.id, 'edit');
    blocked(await call(sdk, editTool, edit), 'member');
    index++;
  }
  assert.equal(lookups, 1);
  assert.equal((await f.readSaved(owner, projectId, 1)).files[path], quote);
  await f.reopenAccount();
  const { projectId: neighbor } = success(await call(creator, createTool, { title: 'Summer survey', operationId: 'summer', template }));
  await f.invite(neighbor, owner, editor, 'editor');
  const all = clients.get('All papers');
  assert.equal((await info(all, neighbor)).canEditFiles, true);
  blocked(await call(all, editTool, edit), 'member');
  await limit(editor, apps.find(entry => entry.name === 'All papers').id, 'edit');
  assert.equal((await info(all)).canEditFiles, true);
  success(await call(all, editTool, edit));
  blocked(await call(clients.get('Single paper'), editTool, edit), 'member');
  assert.equal((await f.readSaved(owner, projectId, 2)).files[path], edit.operations[0].newText);
});

test('finds attributed review updates across tasks and resumes only within the current authorization', { timeout: 35_000 }, async t => {
  const f = await fixture(t, { fileVisibility: true });
  const owner = await f.login('owner');
  const editor = await f.login('editor');
  const viewer = await f.login('viewer');
  const { sdk: writer } = await f.authorize(owner, null, 'project:create', 'project:write', replyScope);
  const main = 'article.tex';
  const appendix = 'notes.tex';
  const quote = 'Le capteur reste stable.';
  const privateQuote = '未公开的附录。';
  const { projectId } = success(await call(writer, createTool, { title: 'Relecture des capteurs', operationId: 'new-feed-paper',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text: quote }, { path: appendix, text: privateQuote }] } }));
  const path = projectPath + '/' + projectId;
  await f.invite(projectId, owner, editor, 'editor');
  await f.invite(projectId, owner, viewer, 'viewer');
  const { sdk: peer } = await f.authorize(editor, projectId, replyScope);
  const { sdk: reader } = await f.authorize(viewer, projectId);
  const tool = 'list_review_updates';
  const updates = (sdk, args = {}) => call(sdk, tool, { projectId, ...args }).then(success);
  const definition = (await peer.listTools()).tools.find(({ name }) => name === tool);
  assert.ok(definition, 'project review connection offers task-free update discovery');
  assert.equal(definition.annotations.readOnlyHint, true);
  assert.match(definition.description, /checking its explicit disagreesWithReplyId in get_task/u);
  assert.equal(definition.inputSchema.properties.taskId, undefined);
  assert.deepEqual((await updates(peer)).updates, []);
  assert.equal((await call(peer, tool, { projectId, limit: 21 })).isError, true);
  const other = await f.browserPost(projectPath, viewer, { title: '另一份稿件' }, 201, 'unrelated-paper');
  failure(await call(peer, tool, { projectId: other.projectId }), 'access-denied');

  const thread = (file, selection, operationId) => f.browserPost(path + '/review', owner, { type: 'thread', aiAccess: true, revision: 1,
    anchor: { path: file, from: 0, to: selection.length, quote: selection }, body: 'Vérifier ce passage.' }, 201, operationId);
  const root = await thread(main, quote, 'instrument-thread');
  const privateRoot = await thread(appendix, privateQuote, 'private-instrument-thread');
  const makeTask = async (threadIds, operationId) => (await f.browserPost(path + '/ai-tasks', owner,
    { type: 'create', revision: 1, threadIds, instructions: 'Comparer les avis.' }, 201, operationId)).task.id;
  const taskId = await makeTask([root.id], 'first-instrument-task');
  const sibling = await makeTask([root.id], 'second-instrument-task');
  const restricted = await makeTask([root.id, privateRoot.id], 'appendix-instrument-task');
  const post = async (sdk, id, operationId, fields) => success(await call(sdk, replyTool, { projectId, taskId: id,
    threadId: root.id, expectedRevision: 1, operationId, ...fields })).event;
  let routeReads = 0;
  const readRows = StatementSync.prototype.all;
  t.mock.method(StatementSync.prototype, 'all', function (...args) {
    if (this.sourceSQL.includes('WITH task_links AS MATERIALIZED')) routeReads++;
    return readRows.apply(this, args);
  });
  const quiet = await updates(peer);
  assert.deepEqual([quiet.updates, quiet.newestReplyId, quiet.nextBefore], [[], 0, undefined]);
  assert.equal(routeReads, 0, 'threads without replies do not need task routing');
  const topic = 'capteur';
  const first = await post(writer, taskId, 'first-feed-conclusion', { conclusion: 'Conserver la mesure.',
    structuredReply: { summary: 'Conserver la mesure initiale.', points: [{ topic, stance: 'agree', text: 'Mesure stable.', option: 'Conserver.' }] } });
  const dissent = await post(peer, taskId, 'named-feed-dissent', { position: 'disagree', disagreesWithReplyId: first.id,
    conclusion: '校正温度。', structuredReply: { summary: '校正前不能保留原值。', points: [{ topic, stance: 'disagree', text: '受温度影响。', option: '重新校正。' }] } });
  const decision = await f.browserPost(path + '/review', owner, { type: 'decide', threadId: root.id, taskId,
    expectedRevision: 1, topic, throughEventId: dissent.id, previousDecisionId: 0, outcome: 'select',
    selectedReplyId: dissent.id, pointIndex: 0 }, 201, 'human-instrument-choice');
  const otherReply = await post(writer, sibling, 'sibling-feed-reply', { structuredReply: { summary: 'Revoir le protocole.',
    points: [{ stance: 'disagree', text: 'Le calendrier reste incomplet.' }] } });
  const hiddenReply = await post(writer, restricted, 'restricted-feed-reply', { body: 'Private appendix result.' });
  const partial = await post(peer, taskId, 'partial-feed-reply', { position: 'partial', agreesWithReplyId: first.id,
    conclusion: '保留数值，标明条件。', body: '同意保留数值，但需要列出温度条件。' });
  const { token } = await f.browserPost(path + '/ai-tasks/' + taskId + '/host-access', owner, { type: 'issue' }, 201, 'feed-manual-grant');
  const manual = await f.connect(token, '/api/latex/mcp');
  assert.ok(!(await toolNames(manual)).includes(tool));
  success(await call(manual, 'claim_review_task'));
  const manualReply = success(await call(manual, replyTool, { threadId: root.id, operationId: 'private-manual-reply',
    body: 'Manual task reply only.' })).event;
  await f.browserPost(path + '/mcp-file-visibility', owner, { path: appendix, visible: false, revision: 1, epoch: 0 }, 200);
  const page = await updates(peer, { limit: 2 });
  assert.deepEqual(page.updates.map(update => update.replyId), [partial.id, otherReply.id]);
  assert.equal(page.newestReplyId, partial.id);
  assert.equal(page.includesAssistantReplies, true);
  assert.equal(page.nextBefore, otherReply.id);
  const previewPrefix = '我来复核。' + '🌱'.repeat(153);
  const human = await f.browserPost(path + '/review', editor, { type: 'reply', threadId: root.id,
    expectedAiAccessEventId: root.id, body: previewPrefix + 'e\u0301tude' }, 201, 'human-after-feed-page');
  const older = await updates(peer, { before: page.nextBefore, limit: 2 });
  const oldest = await updates(peer, { before: older.nextBefore, limit: 2 });
  assert.deepEqual([...older.updates, ...oldest.updates].map(update => update.replyId), [decision.id, dissent.id, first.id]);
  assert.equal(oldest.nextBefore, undefined);
  const news = await updates(peer, { after: page.newestReplyId });
  assert.deepEqual(news.updates.map(update => update.replyId), [human.id]);
  assert.ok(routeReads > 0, 'a candidate reply must still pass the complete visibility checks');
  const priorReads = routeReads;
  const current = await updates(peer, { after: human.id });
  assert.deepEqual([current.updates, current.newestReplyId, current.nextBefore], [[], human.id, undefined]);
  assert.deepEqual((await updates(peer, { after: manualReply.id, before: human.id })).updates, []);
  assert.equal(routeReads, priorReads, 'both ends of the poll window are exclusive');
  assert.deepEqual((await updates(peer, { after: page.newestReplyId, before: human.id })).updates, []);
  assert.equal(routeReads, priorReads + 1, 'a private task reply is a candidate but must stay hidden');
  const [humanSummary] = news.updates;
  assert.equal(humanSummary.kind, 'thread-reply');
  assert.equal(humanSummary.taskId, taskId);
  assert.deepEqual(humanSummary.actor, { role: 'editor', displayName: editor.displayName });
  assert.equal(humanSummary.preview, previewPrefix + '…');
  assert.ok(humanSummary.preview.endsWith('…') && humanSummary.preview.isWellFormed());
  assert.equal(humanSummary.committedAt, human.committedAt);
  const disagreements = (await updates(peer, { filter: 'disagree' })).updates;
  assert.deepEqual(disagreements.map(u => [u.replyId, u.taskId]), [[otherReply.id, sibling], [dissent.id, taskId]]);
  assert.equal(disagreements[0].disagreesWithReplyId, undefined);
  assert.deepEqual(disagreements[0].pointStances, ['disagree']);
  assert.equal(disagreements[1].position, 'disagree');
  assert.equal(disagreements[1].disagreesWithReplyId, first.id);
  assert.equal(disagreements[1].actor.mcpClient.name, editor.application.name);
  assert.equal(disagreements[1].actor.displayName, editor.displayName);
  const [part] = (await updates(peer, { filter: 'partial' })).updates;
  assert.equal(part.agreesWithReplyId, first.id);
  const [verdict] = (await updates(peer, { filter: 'decision' })).updates;
  assert.deepEqual([verdict.kind, verdict.outcome, verdict.selectedReplyId, verdict.pointIndex], ['author-decision', 'select', dissent.id, 0]);
  assert.equal(verdict.unselectedOptions, undefined);
  const visible = (await updates(peer)).updates;
  assert.equal(visible.some(u => u.replyId === manualReply.id || u.replyId === hiddenReply.id), false);
  for (const summary of visible) {
    const detail = success(await call(peer, 'get_task', { projectId, taskId: summary.taskId, threadId: summary.threadId,
      after: summary.replyId - 1, limit: 1 })).discussion[0];
    assert.equal(detail.id, summary.replyId);
    assert.deepEqual(detail.actor, summary.actor);
    assert.equal(detail.replyAuthorId, summary.replyAuthorId);
  }
  const humanOnly = (await updates(reader)).updates;
  assert.deepEqual(humanOnly.map(u => u.replyId), [human.id, decision.id]);
  assert.equal(humanOnly[1].selectedReplyId, undefined);
  const humanScope = await updates(reader, { filter: 'disagree' });
  assert.deepEqual(humanScope.updates, []);
  assert.equal(humanScope.includesAssistantReplies, false);
  const selectedOptions = async (sdk, id, options) => success(await call(sdk, 'get_task', { projectId, taskId: id, threadId: root.id,
    after: decision.id - 1, limit: 1, ...options })).discussion[0];
  assert.deepEqual((await selectedOptions(peer, taskId)).unselectedOptions, [{ replyId: first.id, pointIndex: 0 }]);
  assert.equal((await selectedOptions(peer, taskId, { includeAssistantReplies: false })).unselectedOptions, undefined);
  assert.equal((await selectedOptions(reader, taskId)).unselectedOptions, undefined);
  assert.equal((await selectedOptions(peer, sibling)).unselectedOptions, undefined);
  const { sdk: expanded } = await f.authorize(viewer, projectId, replyScope);
  assert.deepEqual((await updates(expanded, { after: humanSummary.replyId, filter: 'disagree' })).updates, []);
  const refreshed = await updates(expanded, { filter: 'disagree' });
  assert.equal(refreshed.includesAssistantReplies, true);
  // A busy project may have a page of new threads but no newer replies.
  for (let i = 0; i < 21; i++) await thread(main, quote, 'newer-instrument-thread-' + i);
  assert.deepEqual((await updates(peer, { after: page.newestReplyId })).updates, news.updates);
  assert.deepEqual(refreshed.updates.map(u => u.replyId), disagreements.map(u => u.replyId));
  const change = success(await call(writer, editTool, { projectId, expectedRevision: 1, operationId: 'save-feed-paper-v2',
    operations: [{ kind: 'replaceText', path: main, oldText: quote, newText: quote + ' Nouvelle mesure.' }] }));
  assert.equal(change.receipt.headRevision, 2);
  const later = await f.browserPost(path + '/review', editor, { type: 'reply', threadId: root.id,
    expectedAiAccessEventId: root.id, body: 'La deuxième version est prête.' }, 201, 'human-feed-v2');
  const sinceFirstPage = await updates(peer, { after: page.newestReplyId, limit: 1 });
  assert.deepEqual([sinceFirstPage.revision, sinceFirstPage.updates[0].revision, sinceFirstPage.updates[0].replyId], [2, 2, later.id]);
  const end = await updates(peer, { after: page.newestReplyId, before: sinceFirstPage.nextBefore, limit: 1 });
  assert.deepEqual(end.updates.map(u => [u.replyId, u.revision]), [[human.id, 1]]);
  assert.equal(end.nextBefore, undefined);
  const { sdk: comments } = await f.authorize(owner, projectId, 'review:read-comments', createCommentScope);
  const direct = success(await call(comments, 'reply_to_comment', { projectId, revision: 2, id: root.id,
    operationId: 'project-comment-outside-task-feed', body: 'Une réponse dans les commentaires du projet.' }));
  const projectDiscussion = success(await call(comments, 'get_comment', { projectId, id: root.id, expectedRevision: 2 }));
  assert.ok(projectDiscussion.discussion.some(entry => entry.id === direct.replyId));
  assert.deepEqual((await updates(peer, { after: later.id })).updates, []);
  await f.browserPost(path + '/ai-tasks', owner, { type: 'cancel', taskId }, 200, 'cancel-instrument-task');
  const historical = (await updates(peer)).updates;
  assert.equal(historical.find(u => u.replyId === first.id).taskCanceled, true);
  assert.equal(historical.find(u => u.replyId === later.id).taskId, sibling);
  assert.equal(success(await call(peer, 'get_task', { projectId, taskId })).status, 'canceled');
  await f.browserPost(path + '/review', owner, { type: 'ai-access', threadId: root.id, aiAccess: false,
    expectedAiAccessEventId: root.id }, 201, 'withdraw-feed-thread');
  const withdrawn = await updates(peer, { before: page.nextBefore });
  assert.deepEqual(withdrawn.updates, []);
  assert.equal(withdrawn.newestReplyId, 0);
  failure(await call(peer, 'get_task', { projectId, taskId }), 'access-denied');
  await f.revoke(editor);
  await assert.rejects(() => call(peer, tool, { projectId }), { code: 401 });
});

test('distinguishes a single oversized direct edit from retained storage and confirms the saved version after recovery', { timeout: 25_000 }, async t => {
  const limit = 2_600;
  const f = await fixture(t, { maxStoredBytes: limit });
  const owner = await f.login('owner');
  const { sdk } = await f.authorize(owner, null, 'project:create', 'project:write');
  const main = 'article.tex';
  const original = 'Mesures maritimes.\n' + 'm'.repeat(850) + '\nPhase A.';
  const { projectId, receipt: first } = success(await call(sdk, createTool, { title: 'Mesures', operationId: 'start-measures',
    template: { kind: 'files', main, engine: 'pdflatex', files: [{ path: main, text: original }] } }));
  const edit = (expectedRevision, operationId, oldText, newText) => ({ projectId, expectedRevision, operationId,
    operations: [{ kind: 'replaceText', path: main, oldText, newText }] });
  const tooLarge = edit(1, 'extended-appendix', 'Phase A.', 'Note.'.repeat(700));
  async function refused(change, locale, singleDraft) {
    const result = await sdk.callTool({ name: editTool, arguments: change, _meta: { locale: locale.tag } });
    const details = failure(result, 'storage-limit');
    const copy = projectAppCopy[locale.id];
    const message = copy.editNotSaved.replace('{revision}', String(change.expectedRevision)) + ' ' +
      (singleDraft ? copy.editSizeRecovery : copy.editStorageRecovery);
    assert.deepEqual(details, { error: 'storage-limit', writeStatus: 'not-saved', currentRevision: change.expectedRevision,
      draftExceedsLimit: singleDraft, nextCall: { name: 'list_workspace_files', arguments: { projectId, limit: 1 } }, message });
    assert.deepEqual(JSON.parse(result.content[0].text), details);
    return details;
  }
  for (const locale of webLocales) await refused(tooLarge, locale, true);
  assert.equal((await f.readSaved(owner, projectId, 1)).files[main], original);
  const phaseB = edit(1, 'phase-b', 'Phase A.', 'Phase B.');
  const phaseC = edit(2, 'phase-c', 'Phase B.', 'Phase C.');
  assert.equal(success(await call(sdk, editTool, phaseB)).receipt.headRevision, 2);
  const french = webLocales.find(locale => locale.id === 'fr');
  const noRoom = await refused(phaseC, french, false);
  assert.equal(success(await sdk.callTool(noRoom.nextCall)).revision, 2);
  assert.equal((await f.readSaved(owner, projectId, 2)).files[main], original.replace('Phase A.', 'Phase B.'));
  const stale = failure(await call(sdk, editTool, { ...phaseC, expectedRevision: 1 }), 'revision-conflict');
  assert.equal(stale.currentRevision, 2);
  assert.equal(stale.writeStatus, undefined);
  const { sdk: reader } = await f.authorize(owner, projectId);
  const unapproved = failure(await call(reader, editTool, phaseC), 'access-denied');
  assert.equal(unapproved.currentRevision, undefined);
  assert.equal(unapproved.nextCall, undefined);
  const released = await f.request(projectPath + '/' + projectId + '/snapshots/' + first.snapshotId,
    { method: 'DELETE', headers: signedHeaders(owner) });
  assert.equal(released.status, 200);
  const saved = success(await call(sdk, editTool, phaseC));
  assert.equal(saved.receipt.headRevision, 3);
  assert.ok(saved.receipt.byteLength < limit);
  assert.equal(saved.replayed, false);
  const replay = success(await call(sdk, editTool, phaseC));
  assert.equal(replay.replayed, true);
  assert.equal(replay.receipt.snapshotId, saved.receipt.snapshotId);
  assert.equal((await f.readSaved(owner, projectId, 3)).files[main], original.replace('Phase A.', 'Phase C.'));
});
