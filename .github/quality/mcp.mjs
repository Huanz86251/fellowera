// Exercise the application transport on loopback. No accounts, tokens or project store.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { env } from 'node:process';
import { json } from 'node:stream/consumers';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { serveLatexMcpConnection } from '../../scripts/latex-account-mcp.mjs';
import { verifyProfiles } from './mcp-profiles.mjs';
import * as Y from 'yjs';
import { putProject } from '../../src/latex/project.js';
import { manuscriptPage, manuscriptSearch } from '../../scripts/latex-account-mcp-file-context.mjs';
import { listMcpWorkspaceDocumentFiles, parseMcpWorkspaceFileList } from '../../scripts/latex-account-mcp-project-file-edits.mjs';

const protocol = '2025-11-25';
const features = [
  'listVersions', 'getChanges', 'getDiff', 'listTasks', 'listReviewUpdates', 'readTask', 'readSource',
  'readCitation', 'overview', 'listFiles', 'outline', 'readFile', 'lookupLabel', 'search', 'readManuscript',
  'readCompile', 'readEvidence', 'submitEvidence', 'readWorkingDraft', 'readFocus', 'submitProposal',
  'suggest', 'addReference', 'listComments', 'readComment', 'createComment', 'replyToComment', 'listTemplates',
  'createProject', 'prepareProjectImport', 'editProjectFiles', 'listWorkspaceFiles', 'readWorkspaceFile',
  'getConnectionInfo', 'postReviewReply', 'requestCompile', 'readPdfPage',
];
const calls = [];
const handlers = Object.fromEntries(features.map(name => [name, () => {
  calls.push(name);
  throw new Error('Unexpected fixture operation ' + name);
}]));
handlers.search = { source: true, comments: true, read: handlers.search };
handlers.listProjects = () => {
  calls.push('listProjects');
  return { projects: [] };
};

const routes = new Map([['/mcp', handlers], ['/templates', { listTemplates: handlers.listTemplates }]]);
const app = createServer((req, res) => {
  const allowed = routes.get(req.url);
  if (!allowed) return res.writeHead(404).end();
  if (req.method !== 'POST') return res.writeHead(405).end();
  void json(req).then(body => serveLatexMcpConnection(req, res, body, allowed))
    .catch(() => res.writeHead(500).end());
});
const clients = [];
async function connect(url) {
  const client = new Client({ name: 'FellowEra local fixture', version: '1.0.0' });
  clients.push(client);
  await client.connect(new StreamableHTTPClientTransport(url));
  return client;
}

async function conformance(url, scenario) {
  const { stdout } = await promisify(execFile)('.github/quality/node_modules/.bin/conformance', [
    'server', '--url', url.href, '--spec-version', protocol, '--scenario', scenario,
  ], { timeout: 45000, env: { ...env, NO_COLOR: '1' } });
  // A skipped scenario can exit successfully with zero checks.
  const counts = /Passed: (\d+)\/(\d+), (\d+) failed/.exec(stdout);
  assert(counts && Number(counts[1]) > 0 && counts[1] === counts[2] && counts[3] === '0', stdout);
  console.log('MCP ' + scenario + ' passed ' + counts[1] + ' checks.');
}

async function verifyPages(client) {
  const examples = ['', 'x\r\n\r\ny\nb\rc\r', '\r\n🚀⏱ language Ελληνικά 日本語\r\nآزمون\r\n',
    'a🧪b\rC\n\r\nD', '0123456789\r\n99 999\r\n', 'e\u0301x\u2028Y\u2029z\r\n\n'];
  const cases = examples.flatMap(source => [2, 3, 4, 5, 7, 16, 48, 16384].map(limit => ({ source, limit })));
  cases.push({ source: 'X\r\n'.repeat(804), limit: 16384 }, { source: 'A'.repeat(16383) + '🚀\r\nB', limit: 16384 });
  const identity = { projectId: 'sample', path: 'main.tex' };
  let reads = 0;
  for (const sample of cases) {
    handlers.readFile = ({ path, projectId, offset, maxUnits }) => {
      reads++;
      return { path, projectId, revision: 12, ...manuscriptPage(sample.source, { offset }, { units: maxUnits, lines: 400 }) };
    };
    sample.pages = [];
    let args = { ...identity, maxUnits: sample.limit };
    for (;;) {
      assert(sample.pages.length < 200, 'Continuation did not finish');
      const result = await client.callTool({ name: 'read', arguments: args });
      assert(!result.isError);
      const { nextOffset, offset, fromLine, toLine, projectId, path, revision } = result.structuredContent;
      assert.deepEqual({ projectId, path, revision }, { ...identity, revision: 12 });
      const response = result.content[0].text;
      const marker = '\n\n[More saved source. Continue with read: ';
      const at = nextOffset === null ? response.length : response.lastIndexOf(marker);
      assert(at >= 0);
      sample.pages.push({ text: response.slice(0, at), offset, fromLine, toLine, nextOffset });
      if (nextOffset === null) break;
      // Replay the actual printed arguments, including the saved revision.
      assert(nextOffset > offset && response.endsWith(']'));
      args = JSON.parse(response.slice(at + marker.length, -1));
      assert.deepEqual(args, { ...identity, maxUnits: sample.limit, offset: nextOffset, expectedRevision: 12 });
    }
  }
  const before = reads;
  const invalid = await client.callTool({ name: 'read', arguments: { ...identity, maxUnits: 1 } });
  assert.equal(invalid.isError, true);
  assert.equal(reads, before);
  const output = execFileSync('python3', ['-I', '.github/quality/mcp-pages.py'], {
    input: JSON.stringify(cases), timeout: 10000, encoding: 'utf8',
  });
  console.log(output.trim());
}

async function verifyWorkspace(client, validators) {
  const doc = new Y.Doc();
  const list = 'list_workspace_files';
  const original = handlers.listWorkspaceFiles;
  const identity = { projectId: 'sample', includeFolders: true, limit: 1 };
  try {
    putProject(doc, { title: 'Orchard', main: 'index.tex', files: { 'index.tex': 'Study' }, folders: ['Appendix', 'Résumé'] });
    doc.getMap('folders').set('AUX', true);
    handlers.listWorkspaceFiles = ({ projectId, ...page }) => {
      const selection = parseMcpWorkspaceFileList(page);
      return { projectId, revision: 7, ...listMcpWorkspaceDocumentFiles(doc, selection) };
    };
    let args = identity;
    const seen = [];
    for (;;) {
      assert(seen.length < 4, 'File list did not finish');
      assert(validators.get(list)(args));
      const result = await client.callTool({ name: list, arguments: args });
      assert(!result.isError, JSON.stringify(args));
      const { folders, files, nextAfter, revision } = result.structuredContent;
      const paths = [...folders, ...files.map(file => file.path)];
      assert.equal(paths.length, 1);
      seen.push(paths[0]);
      if (nextAfter === null) break;
      assert.equal(nextAfter, paths[0]);
      args = { ...identity, after: nextAfter, expectedRevision: revision };
    }
    assert.deepEqual(seen, ['Appendix', 'Résumé', 'index.tex']);
  } finally {
    handlers.listWorkspaceFiles = original;
    doc.destroy();
  }
  const missing = { ...identity, after: 'Appendix' };
  assert.equal(validators.get(list)(missing), false, 'Workspace continuation requires a revision');
  assert.equal((await client.callTool({ name: list, arguments: missing })).isError, true);
}

async function verifySearch(url) {
  const doc = new Y.Doc();
  try {
    const files = { 'math.tex': 'Study\r\n' + '𝛼'.repeat(256), 'tree.tex': 'Study\r\n' + '🌳'.repeat(256) };
    putProject(doc, { title: 'Orchard', main: 'math.tex', files });
    routes.set('/unicode', { ...routes.get('/profiles/source'), search: {
      source: true, comments: false,
      read(selection) {
        const { matches, next } = manuscriptSearch(doc, selection);
        return { projectId: 'sample', revision: 7, matches, nextCursor: next };
      },
    } });
    const client = await connect(new URL('/unicode', url));
    for (const count of [128, 129, 255, 256, 257]) {
      const args = { query: '𝛼'.repeat(count) };
      const reply = await client.callTool({ name: 'search', arguments: args });
      assert.equal(!reply.isError, count <= 256);
      if (!reply.isError) {
        const [{ path, from, to }] = reply.structuredContent.matches;
        assert.equal(files[path].slice(from, to), args.query);
      }
    }
    if (env.STRATA_MCP_PYTHON) {
      const { stdout } = await promisify(execFile)(env.STRATA_MCP_PYTHON,
        ['-I', '.github/mcp-checks/client.py', url.port], { timeout: 60000 });
      console.log(stdout.trim());
    }
  } finally {
    doc.destroy();
  }
}

app.listen(0, '127.0.0.1');
await once(app, 'listening');
try {
  const url = new URL('http://127.0.0.1:' + app.address().port + '/mcp');
  for (const scenario of ['server-initialize', 'ping', 'tools-list']) await conformance(url, scenario);

  const client = await connect(url);
  const { tools } = await client.listTools();
  const validators = new Map();
  const ajv = addFormats(new Ajv({ strict: true, allowUnionTypes: true }));
  for (const tool of tools) {
    assert(!validators.has(tool.name), 'Duplicate name ' + tool.name);
    assert(tool.description?.trim(), 'Missing description for ' + tool.name);
    assert.equal(typeof tool.annotations?.readOnlyHint, 'boolean', tool.name);
    validators.set(tool.name, ajv.compile(tool.inputSchema));
  }
  assert(validators.size >= 38, 'The full fixture lost a tool');
  assert(validators.get('read')({ path: 'main.tex', fromLine: 1 }));
  assert(!validators.get('read')({ path: 'main.tex', fromLine: 0 }));
  assert(!validators.get('edit_project_files')({}));
  assert(!validators.get('list_projects')({ after: 9 }));
  for (const [name, cursor] of [
    ['list_files', { after: 'main.tex', key: 'a'.repeat(64) }],
    ['search', 'abc'],
    ['get_manuscript', { path: 'main.tex', offset: 1 }],
  ]) {
    const args = { cursor, ...(name === 'search' && { query: 'draft' }) };
    assert(validators.get(name)({ ...args, expectedRevision: 1 }), name);
    assert.equal(validators.get(name)(args), false, name + ' needs a revision for a cursor');
    assert.equal((await client.callTool({ name, arguments: args })).isError, true);
  }
  await verifyWorkspace(client, validators);
  for (const name of ['read', 'read_working_draft', 'read_workspace_file']) {
    const selection = { projectId: 'sample', path: 'main.tex', expectedRevision: 7 };
    assert(validators.get(name)({ ...selection, fromLine: 1 }));
    assert(validators.get(name)({ ...selection, offset: 0 }));
    const args = { ...selection, offset: 0, fromLine: 1 };
    assert.equal(validators.get(name)(args), false, name + ' needs one starting position');
    assert.equal((await client.callTool({ name, arguments: args })).isError, true);
  }
  const response = await client.callTool({ name: 'list_projects', arguments: {} });
  assert.deepEqual(response.structuredContent, { projects: [] });
  assert.deepEqual(JSON.parse(response.content[0].text), response.structuredContent);
  const invalid = await client.callTool({ name: 'list_projects', arguments: { after: 9 } });
  assert.equal(invalid.isError, true);

  const limited = await connect(new URL('/templates', url));
  assert.deepEqual((await limited.listTools()).tools.map(tool => tool.name), ['list_templates']);
  await verifyProfiles((profile, operations) => {
    const path = '/profiles/' + profile;
    routes.set(path, operations);
    return connect(new URL(path, url));
  }, ajv);
  await verifySearch(url);
  await verifyPages(client);
  assert.deepEqual(calls, ['listProjects']);
  console.log('Validated ' + validators.size + ' input schemas, a restricted catalogue and a project listing.');
} finally {
  await Promise.allSettled(clients.map(client => client.close()));
  app.close();
  app.closeAllConnections();
}
