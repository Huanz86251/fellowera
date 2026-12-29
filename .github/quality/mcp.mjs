// Exercise the application transport on loopback. No accounts, tokens or project store.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { serveLatexMcpConnection } from '../../scripts/latex-account-mcp.mjs';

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
handlers.listProjects = () => {
  calls.push('listProjects');
  return { projects: [] };
};

const app = createServer((req, res) => {
  if (!['/mcp', '/templates'].includes(req.url)) return res.writeHead(404).end();
  if (req.method !== 'POST') return res.writeHead(405).end();
  const allowed = req.url === '/templates' ? { listTemplates: handlers.listTemplates } : handlers;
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
  ], { timeout: 45000, env: { ...process.env, NO_COLOR: '1' } });
  // A skipped scenario can exit successfully with zero checks.
  const counts = /Passed: (\d+)\/(\d+), (\d+) failed/.exec(stdout);
  assert(counts && Number(counts[1]) > 0 && counts[1] === counts[2] && counts[3] === '0', stdout);
  console.log('MCP ' + scenario + ' passed ' + counts[1] + ' checks.');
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
  const response = await client.callTool({ name: 'list_projects', arguments: {} });
  assert.deepEqual(response.structuredContent, { projects: [] });
  assert.deepEqual(JSON.parse(response.content[0].text), response.structuredContent);
  const invalid = await client.callTool({ name: 'list_projects', arguments: { after: 9 } });
  assert.equal(invalid.isError, true);

  const limited = await connect(new URL('/templates', url));
  assert.deepEqual((await limited.listTools()).tools.map(tool => tool.name), ['list_templates']);
  assert.deepEqual(calls, ['listProjects']);
  console.log('Validated ' + validators.size + ' input schemas, one restricted catalogue and one synthetic read.');
} finally {
  await Promise.allSettled(clients.map(client => client.close()));
  app.close();
  app.closeAllConnections();
}
