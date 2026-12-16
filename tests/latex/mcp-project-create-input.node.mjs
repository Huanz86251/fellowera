import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as Y from 'yjs';
import { TextReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { exportProject, openProjectArchive } from '../../src/latex/archive.js';
import { projectMaps, snapshot } from '../../src/latex/project.js';
import { chineseAcademicFontReference, publicFontReference, publicFontVersion } from '../../src/latex/publicFont.js';
import { templateProject, templates } from '../../src/latex/templates.js';
import { listMcpProjectTemplates, prepareMcpProjectCreation } from '../../scripts/latex-account-mcp-project-create.mjs';
import { serveLatexMcpConnection } from '../../scripts/latex-account-mcp.mjs';

const source = '\\documentclass{article}\n\\begin{document}The observed result.\\end{document}\n';
const create = { operationId: 'coastal-survey', title: 'Coastal survey' };

test('advertises staged creation only with matching preparation and creation callbacks', { timeout: 5000 }, async (t) => {
  const sha256 = value => createHash('sha256').update(value).digest('hex');
  const figure = 'figures/observed.png';
  const asset = { path: figure, kind: 'asset', bytes: 20_527_304, sha256: sha256('synthetic attachment metadata') };
  const manifest = { title: create.title, main: 'main.tex', engine: 'pdflatex', folders: ['empty'],
    files: [{ path: 'main.tex', kind: 'text', bytes: Buffer.byteLength(source), sha256: sha256(source) }, asset] };
  const prepare = { operationId: create.operationId, manifest };
  const staged = { operationId: create.operationId, template: { kind: 'staged-files', stageId: 'stage-fixture',
    texts: [{ path: 'main.tex', text: source }] } };
  const inline = { ...create, template: { kind: 'files', main: 'main.tex', engine: 'xelatex',
    files: [{ path: 'main.tex', text: source }], publicFont: chineseAcademicFontReference, folders: ['notes'], regenerateBibliography: true } };
  const reserved = { stageId: staged.template.stageId, status: 'reserved', expiresAt: '2026-12-06T20:00:00.000Z',
    uploads: [{ uploadId: 'create-fixture', path: figure, bytes: asset.bytes, sha256: asset.sha256 }] };
  const commits = [];
  const preparations = [];
  let failure;
  function createProject(input) {
    commits.push(input);
    if (failure) throw Object.assign(new Error('Internal detail'), { code: failure });
    return { projectId: 'project-fixture', revision: 1, operationId: input.operationId };
  }
  function prepareProjectImport(input) {
    preparations.push(input);
    if (failure) throw Object.assign(new Error('Internal detail'), { code: failure });
    return reserved;
  }
  const handlers = new Map([
    ['/plain', { createProject }], ['/staged', { createProject, prepareProjectImport }],
    ['/partial', { prepareProjectImport, listTemplates: () => ({ templates: [] }) }],
  ]);
  const server = createServer((request, response) => {
    if (request.method !== 'POST') { response.writeHead(405).end(); return; }
    void json(request).then(payload => serveLatexMcpConnection(request, response, payload, handlers.get(request.url)))
      .catch(error => response.writeHead(500).end(String(error)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening', { signal: t.signal });
  const clients = [];
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()));
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
  });
  async function connect(path) {
    const client = new Client({ name: 'Native registry fixture', version: '1.0.0' });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + server.address().port + path)));
    const { tools } = await client.listTools();
    return { tools, call: (name, args) => client.callTool({ name, arguments: args }) };
  }

  const plain = await connect('/plain');
  const allowed = await connect('/staged');
  assert.deepEqual(plain.tools.map(({ name }) => name), ['create_project']);
  assert.deepEqual((await connect('/partial')).tools.map(({ name }) => name), ['list_templates']);
  assert.deepEqual(allowed.tools.map(({ name }) => name), ['prepare_project_import', 'create_project']);
  const [oldTool] = plain.tools;
  const [preparationTool, createTool] = allowed.tools;
  assert.deepEqual(oldTool.inputSchema.required, ['operationId', 'title']);
  assert.doesNotMatch(JSON.stringify(oldTool), /staged-files|prepare_project_import/u);
  assert.equal(createTool.inputSchema.type, 'object');
  assert.equal(createTool.inputSchema.additionalProperties, false);
  assert.deepEqual(createTool.inputSchema.required, ['operationId']);
  for (const kind of ['builtin', 'files', 'zip', 'staged-files']) {
    assert.ok(JSON.stringify(createTool.inputSchema.properties.template).includes('"' + kind + '"'));
  }
  assert.deepEqual(preparationTool.inputSchema.required, ['operationId', 'manifest']);
  assert.deepEqual(preparationTool.inputSchema.properties.manifest.properties.publicFont.enum,
    [publicFontReference, chineseAcademicFontReference]);
  assert.equal(preparationTool.annotations.readOnlyHint, false);
  assert.equal(preparationTool.annotations.idempotentHint, true);

  assert.equal((await plain.call('prepare_project_import', prepare)).isError, true);
  assert.equal((await plain.call('create_project', staged)).isError, true);
  assert.equal((await allowed.call('create_project', { ...staged, title: create.title })).isError, true);
  assert.equal((await allowed.call('create_project', { operationId: create.operationId })).isError, true);
  assert.equal((await allowed.call('create_project', { ...staged, template: { ...staged.template, texts: [{ path: figure, base64: 'AA==' }] } })).isError, true);
  for (const wrong of [{ ...asset, bytes: 0 }, { ...asset, bytes: 33 * 1024 * 1024 },
    { ...asset, sha256: asset.sha256.toUpperCase() }, { ...asset, bytes: 1.5 }, { ...asset, extra: 'unplanned' }]) {
    const input = { ...prepare, manifest: { ...manifest, files: [manifest.files[0], wrong] } };
    assert.equal((await allowed.call('prepare_project_import', input)).isError, true);
  }
  assert.equal((await allowed.call('prepare_project_import', { ...prepare,
    manifest: { ...manifest, publicFont: 'unknown-font-v3' } })).isError, true);
  assert.deepEqual(preparations, []);
  assert.deepEqual(commits, []);

  assert.deepEqual((await allowed.call('prepare_project_import', prepare)).structuredContent, reserved);
  const result = await allowed.call('create_project', staged);
  assert.deepEqual(result.structuredContent, { projectId: 'project-fixture', revision: 1, operationId: create.operationId });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.equal((await plain.call('create_project', create)).structuredContent.revision, 1);
  assert.equal((await allowed.call('create_project', create)).structuredContent.revision, 1);
  assert.equal((await plain.call('create_project', inline)).structuredContent.revision, 1);
  assert.equal((await allowed.call('create_project', inline)).structuredContent.revision, 1);
  assert.deepEqual(preparations, [prepare]);
  assert.deepEqual(commits, [staged, create, create, inline, inline]);
  for (const error of ['private-creation-input', 'private-asset-limit', 'private-asset-unavailable', 'operation-conflict']) {
    failure = error;
    const tool = error === 'private-asset-unavailable' || error === 'operation-conflict' ? 'create_project' : 'prepare_project_import';
    const denied = await allowed.call(tool, tool === 'create_project' ? staged : prepare);
    assert.equal(denied.isError, true);
    assert.deepEqual(denied.structuredContent, { error });
    assert.doesNotMatch(denied.content[0].text, /Internal detail/u);
  }
});

function readPrepared({ source, buildSource }) {
  const update = source ?? buildSource();
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, update);
    return { ...snapshot(doc), commentCount: projectMaps(doc).comments.size };
  } finally { doc.destroy(); }
}

async function zip(entries) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const [path, text, options] of entries) await writer.add(path, new TextReader(text), options);
  return Buffer.from(await writer.close());
}

test('uses the existing blank project path and validates the creation input', async () => {
  assert.deepEqual(await prepareMcpProjectCreation({ ...create, title: ' Coastal survey ' }), {
    operationId: create.operationId, input: { title: create.title },
  });
  await assert.rejects(prepareMcpProjectCreation({ ...create, title: 'Coastal\u0000survey' }), { code: 'project-create-input' });
  await assert.rejects(prepareMcpProjectCreation({ ...create, template: { kind: 'zip', url: 'https://example.test/template.zip' } }),
    { code: 'project-create-input' });
});

test('lists the browser catalog and creates each supported built-in with its exact native sources and compiler', async () => {
  const listed = listMcpProjectTemplates().templates;
  assert.deepEqual(listed.map(({ id }) => id), templates.map(({ id }) => id));
  for (const [index, entry] of templates.entries()) {
    const template = { kind: 'builtin', id: entry.id };
    const native = templateProject(entry.id, create.title);
    const info = listed[index];
    assert.deepEqual(info.files, [...Object.keys(native.files), ...(entry.assets ?? []).map(({ path }) => path)].sort());
    assert.equal(info.name, entry.title[1]);
    assert.equal(info.description, entry.detail[1]);
    assert.ok(info.category);
    assert.equal(info.main, native.main);
    assert.equal(info.engine, native.engine);
    assert.equal(info.canCreate, true);
    assert.equal(info.reason, undefined);
    const { buildSource } = await prepareMcpProjectCreation({ ...create, template });
    const update = buildSource();
    assert.deepEqual(readPrepared({ source: update }), {
      ...native, regenerateBibliography: false, commentCount: 0,
    });
    if (['zh', 'zh-indexed-report'].includes(entry.id)) {
      assert.equal(native.publicFont, chineseAcademicFontReference);
      assert.equal(native.engine, 'xelatex');
      assert.ok(update.byteLength < 4096);
      for (const asset of publicFontVersion(native.publicFont).assets) {
        assert.ok(info.files.includes(asset.path));
        assert.equal(Object.hasOwn(native.files, asset.path), false);
      }
    }
  }
  const unknown = await prepareMcpProjectCreation({ ...create, template: { kind: 'builtin', id: 'does-not-exist' } });
  assert.throws(unknown.buildSource, { code: 'invalid-project-template' });
});

test('rejects unrecognized built-in assets without assigning a shared font to ordinary uploads', async () => {
  const entry = templates.find(({ id }) => id === 'zh');
  const original = entry.assets;
  try {
    entry.assets = [...original, { path: 'fonts/extra.otf', filename: 'extra.otf' }];
    assert.equal(listMcpProjectTemplates().templates.find(({ id }) => id === entry.id).canCreate, false);
    const { buildSource } = await prepareMcpProjectCreation({ ...create, template: { kind: 'builtin', id: entry.id } });
    assert.throws(buildSource, { code: 'project-template-too-large' });
  } finally { entry.assets = original; }

  const [{ path }] = publicFontVersion(chineseAcademicFontReference).assets;
  const file = Uint8Array.of(0, 255, 42);
  const prepared = await prepareMcpProjectCreation({ ...create, template: { kind: 'files', main: 'main.tex', engine: 'xelatex',
    files: [{ path: 'main.tex', text: source }, { path, base64: Buffer.from(file).toString('base64') }] } });
  const saved = readPrepared(prepared);
  assert.equal(saved.publicFont, undefined);
  assert.deepEqual(saved.files[path], file);
});

test('keys built-in retries by template ID across edits to the published source', async () => {
  const entry = templates.find(({ id }) => id === 'blank');
  const template = { kind: 'builtin', id: entry.id };
  const before = await prepareMcpProjectCreation({ ...create, template });
  const originalFiles = readPrepared(before).files;
  const original = entry.files;
  try {
    entry.files = original + '\n% Template update\n';
    const after = await prepareMcpProjectCreation({ ...create, template });
    assert.notDeepEqual(originalFiles, readPrepared(after).files);
    assert.equal(before.sourceIdentity, after.sourceIdentity);
  } finally { entry.files = original; }
  const other = await prepareMcpProjectCreation({ ...create, template: { ...template, id: 'lua-lab' } });
  assert.notEqual(before.sourceIdentity, other.sourceIdentity);
});

test('builds a native project with exact editable source and opaque asset bytes', async () => {
  const main = 'manuscript/paper.tex';
  const references = '@misc{measurement,title={Måling}}\r\n';
  const figure = Uint8Array.of(137, 80, 78, 71, 0, 255);
  const files = [
    { path: main, text: source },
    { path: 'library/references.bib', text: references },
    { path: 'figures/测量.png', base64: Buffer.from(figure).toString('base64') },
  ];
  const args = { ...create, template: { kind: 'files', files, main, engine: 'lualatex' } };
  const first = await prepareMcpProjectCreation(args);
  const replay = await prepareMcpProjectCreation({ ...args, template: { ...args.template, files: [...files].reverse() } });
  const changed = await prepareMcpProjectCreation({ ...args, template: { ...args.template, engine: 'xelatex' } });
  assert.equal(first.sourceIdentity, replay.sourceIdentity);
  assert.notEqual(first.sourceIdentity, changed.sourceIdentity);
  assert.deepEqual(readPrepared(first), {
    title: create.title, main, engine: 'lualatex', regenerateBibliography: false, commentCount: 0,
    files: { [main]: source, 'library/references.bib': references, 'figures/测量.png': figure },
  });
});

test('preserves the selected font, source settings, and authored asset in a bounded file import', async () => {
  const main = 'paper.tex';
  const [{ path }] = publicFontVersion(chineseAcademicFontReference).assets;
  const ownedFont = Uint8Array.of(1, 123, 255);
  const files = [{ path: main, text: source }, { path, base64: Buffer.from(ownedFont).toString('base64') }];
  const template = { kind: 'files', main, engine: 'xelatex', folders: ['notes', 'appendix'], regenerateBibliography: true,
    publicFont: chineseAcademicFontReference, files };
  const prepare = (overrides) => prepareMcpProjectCreation({ ...create, template: { ...template, ...overrides } });
  const academic = await prepare();
  const legacy = await prepare({ publicFont: publicFontReference });
  const replay = await prepare({ files: files.toReversed(), folders: template.folders.toReversed() });
  assert.deepEqual(readPrepared(academic), { title: create.title, main, engine: template.engine, folders: ['appendix', 'notes'],
    publicFont: chineseAcademicFontReference, regenerateBibliography: true, commentCount: 0, files: { [main]: source, [path]: ownedFont } });
  assert.equal(readPrepared(legacy).publicFont, publicFontReference);
  assert.equal(replay.sourceIdentity, academic.sourceIdentity);
  assert.notEqual(legacy.sourceIdentity, academic.sourceIdentity);
  await assert.rejects(prepare({ publicFont: 'unknown-font-v3' }), { code: 'project-create-input' });
});

test('rejects unsafe, conflicting, or noncanonical inline files', async () => {
  const main = { path: 'paper.tex', text: source };
  const args = files => ({ ...create, template: { kind: 'files', files: [main, ...files], main: main.path, engine: 'pdflatex' } });
  for (const path of ['../paper.tex', '.strata-review.json', 'paper.tex\uD800']) {
    await assert.rejects(prepareMcpProjectCreation(args([{ path, text: 'test' }])), { code: 'project-file-input' });
  }
  await assert.rejects(prepareMcpProjectCreation(args([{ path: 'plate.png', base64: 'Zh==' }])), /standard Base64/);
  await assert.rejects(prepareMcpProjectCreation(args([{ path: 'PAPER.tex', text: source }])), /unique name/);
  await assert.rejects(prepareMcpProjectCreation(args([{ path: 'figure', base64: '' }, { path: 'figure/plate.png', base64: '' }])),
    /file and a folder share the same path/);
});

test('uses the browser ZIP main choice, source settings, and explicit folders', async () => {
  const archive = await zip([['release/paper.tex', source], ['release/notes.tex', source]]);
  const template = { kind: 'zip', base64: archive.toString('base64') };
  await assert.rejects(prepareMcpProjectCreation({ ...create, template }), {
    code: 'project-template-main-required', mainCandidates: ['notes.tex', 'paper.tex'],
  });
  const explicit = await prepareMcpProjectCreation({ ...create, template: { ...template, main: 'paper.tex', engine: 'xelatex' } });
  assert.equal(readPrepared(explicit).main, 'paper.tex');
  assert.equal(readPrepared(explicit).engine, 'xelatex');

  const main = 'article/paper.tex';
  const project = { title: 'Original name', files: { [main]: source }, folders: ['article/figures'],
    main, engine: 'lualatex', regenerateBibliography: true };
  const exported = await exportProject(project);
  const reopened = await prepareMcpProjectCreation({ ...create, template: { kind: 'zip',
    base64: Buffer.from(await exported.arrayBuffer()).toString('base64') } });
  assert.deepEqual(readPrepared(reopened), { ...project, title: create.title, commentCount: 0 });

  const review = await exportProject(project, [{ path: main, line: 2, body: 'Review note', author: 'Reviewer', replies: [] }]);
  const importedReview = await prepareMcpProjectCreation({ ...create, template: { kind: 'zip',
    base64: Buffer.from(await review.arrayBuffer()).toString('base64') } });
  assert.equal(readPrepared(importedReview).commentCount, 0);
  assert.deepEqual(readPrepared(importedReview).files, project.files);
});

test('rejects invalid ZIP members and limits expanded bytes before reading them', async () => {
  const paths = [
    [['../outside.tex', source]],
    [['PAPER.tex', source]],
    [['paper.tex/notes.txt', 'Conflicting folder']],
    [['assets/link', 'paper.tex', { unixMode: 0o120777 }]],
    [['assets/device', '', { unixMode: 0o010600 }]],
  ];
  for (const entries of paths) {
    const archive = await zip([['paper.tex', source], ...entries]);
    await assert.rejects(prepareMcpProjectCreation({ ...create, template: { kind: 'zip', base64: archive.toString('base64') } }),
      { code: 'project-template-input' });
  }

  const archive = await zip([['paper.tex', source], ['extra.txt', 'b'.repeat(8192)]]);
  const maxExpandedBytes = 1024;
  assert.ok(archive.length < maxExpandedBytes);
  const phases = [];
  await assert.rejects(openProjectArchive(new File([archive], 'template.zip'), {
    maxExpandedBytes, onProgress: ({ phase }) => phases.push(phase),
  }), { code: 'project-archive-expanded-limit' });
  assert.deepEqual(phases, ['scan']);
  await assert.rejects(prepareMcpProjectCreation({ ...create, template: { kind: 'zip', base64: archive.toString('base64') } },
    { maxBytes: maxExpandedBytes }), { code: 'project-template-too-large' });
});
