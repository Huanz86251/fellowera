import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { locks as workerLocks } from 'node:worker_threads';
import * as Y from 'yjs';
import { exportLocalDraft, exportProject, makeReviewRequest, makeReviewResponse, openProjectArchive, verifiedReviewReturn, verifyReviewBase } from '../../src/latex/archive.js';
import { putProject, sameTypesetting, snapshot } from '../../src/latex/project.js';
import { cacheArchivedPublicFonts, chineseAcademicFontReference, chineseTemplateFontAssets, matchesPublicFontAsset, materializeChineseTemplateFontSubset, materializePublicFont, materializeRecoveryPublicFont, parsePublicFontRecoveryProfile, publicFontAssets, publicFontReference, publicFontVersion, requireRecoveryPublicFont } from '../../src/latex/publicFont.js';
import { typesettingFingerprint } from '../../src/latex/reviewExchange.js';
import { fileURLToPath } from 'node:url';
import { chineseTemplateCoverage } from '../../tools/latex-public-fonts.mjs';
import { canTypesetWithTemplateFonts, isChineseTemplateStarter, templateProject } from '../../src/latex/templates.js';
import { buildReviewProposal } from '../../src/latex/reviewProposal.js';
import { restorationPlan, restoreRevision, sameRevision } from '../../src/latex/versionRecovery.js';

const site = new URL('https://local-font.test.invalid/workspace/');
const [font, license] = publicFontAssets;
const fontBytes = new Uint8Array(await readFile(new URL('../../public/' + font.source, import.meta.url)));
const licenseBytes = new Uint8Array(await readFile(new URL('../../public/' + license.source, import.meta.url)));
const sha = (contents) => createHash('sha256').update(contents).digest('hex');
const academicFont = publicFontVersion(chineseAcademicFontReference);

function legacyProject(title = 'Legacy Chinese article') {
  return { title, main: 'main.tex', engine: 'xelatex', publicFont: publicFontReference, files: {
    'main.tex': String.raw`\PassOptionsToClass{fontset=none}{ctexart}
\documentclass[UTF8,11pt,zihao=false]{ctexart}
\setCJKmainfont[Path=fonts/]{NotoSansCJKsc-Regular.otf}
\begin{document}
中文样稿。
\end{document}
`,
  } };
}

function assetResponse(bytes, suffix) {
  return new Response(new ReadableStream({ start(controller) {
    controller.enqueue(bytes);
    if (suffix) controller.enqueue(Uint8Array.of(1));
    controller.close();
  } }));
}

function servePins(t, provideFont = () => assetResponse(fontBytes)) {
  const loadBlob = globalThis.fetch;
  return t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url) === new URL(font.source, site).href) return provideFont();
    if (String(url) === new URL(license.source, site).href) return assetResponse(licenseBytes);
    if (String(url).startsWith('blob:')) return loadBlob(url, options);
    assert.fail('Unexpected shared asset URL ' + url);
  });
}

function useFontCache(t, store) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open: async () => store } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'caches', previous) : delete globalThis.caches);
}

function useFontLocks(t, request) {
  const previous = Object.getOwnPropertyDescriptor(navigator, 'locks');
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
  t.after(() => previous ? Object.defineProperty(navigator, 'locks', previous) : delete navigator.locks);
}

function timedFontStream(bytes, tick) {
  let offset = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      tick();
      const next = Math.min(offset + Math.ceil(bytes.length / 3), bytes.length);
      controller.enqueue(bytes.subarray(offset, next));
      offset = next;
      if (offset === bytes.length) controller.close();
    },
  }, { highWaterMark: 0 }));
}

async function openZip(data) {
  return openProjectArchive(new File([data], 'shared-font.zip'));
}

test('stores only a pinned font reference in both template snapshots and binds it to compile identity', async () => {
  assert.equal(sha(fontBytes), font.sha256);
  assert.equal(sha(licenseBytes), license.sha256);
  for (const id of ['zh', 'zh-indexed-report']) {
    const data = templateProject(id);
    const doc = new Y.Doc();
    const reopened = new Y.Doc();
    try {
      putProject(doc, data);
      const roomBytes = Y.encodeStateAsUpdate(doc);
      assert.ok(roomBytes.byteLength < 4 * 1024);
      Y.applyUpdate(reopened, roomBytes);
      const saved = snapshot(reopened);
      assert.equal(saved.publicFont, chineseAcademicFontReference);
      assert.equal(saved.engine, 'xelatex');
      assert.deepEqual(saved.files, data.files);
      assert.ok(isChineseTemplateStarter(saved));
      for (const asset of academicFont.assets) assert.equal(saved.files[asset.path], undefined);
      const legacy = { ...saved };
      delete legacy.publicFont;
      assert.equal(sameTypesetting(legacy, saved), false);
      const items = Object.keys(legacy.files).sort().map(path => [path, 'text', sha(legacy.files[path])]);
      const expectedLegacy = sha(JSON.stringify([legacy.main, legacy.engine, false, items]));
      assert.equal(await typesettingFingerprint(legacy), expectedLegacy);
      assert.notEqual(await typesettingFingerprint(saved), expectedLegacy);
    } finally { doc.destroy(); reopened.destroy(); }
  }
});

test('reuse both Chinese faces for covered edits without guessing about new glyphs or TeX commands', () => {
  const coverage = atob(chineseTemplateCoverage(fileURLToPath(new URL('../../public/', import.meta.url))));
  for (const kind of ['zh', 'zh-indexed-report']) {
    const project = templateProject(kind, '校准记录');
    const source = project.files[project.main];
    const supports = (text, files = {}) => canTypesetWithTemplateFonts({
      ...project, files: { ...project.files, [project.main]: text, ...files },
    }, coverage);
    assert.ok(supports(source));
    const edited = source.replace('校准记录', '新标题').replace('320', '298').replace('本例', '测量 A。\n本例');
    assert.ok(supports(edited));
    assert.ok(!isChineseTemplateStarter({ ...project, files: { ...project.files, [project.main]: edited } }));
    assert.ok(!supports(edited.replace('新标题', '龘')));
    assert.ok(!supports(edited.replace('新标题', '𠀀')));
    assert.ok(!supports(edited.replace('本例', '\\char"9F98 本例')));
    assert.ok(!supports(edited.replace('本例', '^^^^9f98本例')));
    assert.ok(!supports(edited.replace('equation', 'verbatim')));
    assert.ok(!supports(edited.replace('fontset=none', 'fontset=fandol')));
    assert.ok(!supports(edited, { 'extra.tex': 'More' }));
    assert.ok(!supports(edited, { 'fellowera-zh.sty': '' }));
    if (kind === 'zh-indexed-report') {
      assert.ok(!supports(edited, { 'terms.tex': '\\relax' }));
      assert.ok(!supports(edited.replace('glossaries}', 'fontspec}')));
    }
  }
});

test('prepares pinned starter faces only for the compile projection', async t => {
  const project = templateProject('zh-indexed-report', '共享字体索引报告');
  const edited = { ...project, files: { ...project.files, 'terms.tex': project.files['terms.tex'] + '\\relax\n' } };
  assert.ok(isChineseTemplateStarter(project));
  assert.ok(!isChineseTemplateStarter(edited));
  const style = project.files['fellowera-zh.sty'];
  const changed = { ...project.files, 'fellowera-zh.sty': style + '\\relax\n' };
  assert.ok(!isChineseTemplateStarter({ ...project, files: changed }));
  delete changed['fellowera-zh.sty'];
  assert.ok(!isChineseTemplateStarter({ ...project, files: changed }));
  assert.ok(!isChineseTemplateStarter(legacyProject()));
  const bundled = new Map();
  for (const asset of chineseTemplateFontAssets) {
    const bytes = new Uint8Array(await readFile(new URL('../../public/' + asset.source, import.meta.url)));
    assert.ok(await matchesPublicFontAsset(bytes, asset));
    if (!asset.text) bundled.set(new URL(asset.source, site).href, bytes);
  }
  const saved = new Map();
  useFontCache(t, { match: async key => saved.get(key)?.clone(), put: async (key, response) => saved.set(key, response) });
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.ok(bundled.has(url.href), url.href);
    return assetResponse(bundled.get(url.href));
  });
  const root = site;
  const prepared = await materializeChineseTemplateFontSubset(project, { root });
  assert.deepEqual(Object.keys(project.files), ['main.tex', 'fellowera-zh.sty', 'terms.tex']);
  for (const asset of chineseTemplateFontAssets.filter(asset => !asset.text)) {
    assert.equal(sha(prepared.files[asset.path]), asset.sha256);
    assert.notEqual(academicFont.assets.find(({ path }) => path === asset.path).sha256, asset.sha256);
  }
  const warm = await materializeChineseTemplateFontSubset(project, { root });
  assert.deepEqual(warm, prepared);
  assert.equal(fetch.mock.callCount(), 2);
  const conflict = { ...project, folders: [chineseTemplateFontAssets[0].path] };
  await assert.rejects(materializeChineseTemplateFontSubset(conflict, { root }), { code: 'public-font-conflict' });
});

test('shares the chosen Chinese template title as literal TeX and gives both starters a mixed sample', () => {
  const title = String.raw`测试 A&B 50% {R} \notACommand #1`;
  const expected = String.raw`\title{\sffamily\bfseries 测试 A\&B 50\% \{R\} \textbackslash{}notACommand \#1}`;
  for (const entry of ['zh', 'zh-indexed-report']) {
    const project = templateProject(entry, title);
    assert.equal(project.title, title);
    const text = project.files[project.main];
    assert.ok(text.includes(expected));
    assert.ok(text.split('\n').slice(0, 4).includes(expected));
    assert.ok(text.includes('\\usepackage{fellowera-zh}'));
    assert.doesNotMatch(text, /\\setCJK/u);
    const style = project.files['fellowera-zh.sty'];
    for (const declaration of ['setCJKmainfont', 'setCJKsansfont', 'setCJKmonofont']) {
      assert.ok(style.includes('\\' + declaration));
    }
    assert.doesNotMatch(style, /AutoFake(?:Bold|Slant)/u);
    assert.ok(style.includes('BoldFont=NotoSansCJKsc-Bold.otf'));
    assert.ok(style.includes('{NotoSerifCJKsc-Regular.otf}'));
    assert.match(text, /\\begin\{equation\}/u);
    assert.match(text, /\\begin\{tabular\}/u);
    assert.ok((text.match(/[\u3400-\u9fff]/gu)?.length ?? 0) > 300);
  }
});

test('checks the trailing size, evicts failed reads and reuses only a verified compiler font', async t => {
  let oversized = true;
  const fetch = servePins(t, () => assetResponse(fontBytes, oversized));
  const input = legacyProject();
  const cache = new Map();
  await assert.rejects(() => materializePublicFont(input, { root: site, cache }), { code: 'public-font-integrity' });
  assert.equal(cache.size, 0);
  oversized = false;
  const first = await materializePublicFont(input, { root: site, cache });
  const warm = await materializePublicFont(legacyProject('Legacy Chinese indexed report'), { root: site, cache });
  assert.equal(first.files[font.path], warm.files[font.path]);
  assert.equal(sha(first.files[font.path]), font.sha256);
  assert.equal(first.files[license.path], undefined);
  assert.equal(input.files[font.path], undefined);
  assert.equal(fetch.mock.callCount(), 3);
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [, options] }) => options.cache), [undefined, 'reload', undefined]);
});

test('reports one aggregate of streamed pinned bytes before requests and excludes warm assets', async t => {
  const addresses = new Map([
    [new URL(font.source, site).href, { asset: font, bytes: fontBytes }],
    [new URL(license.source, site).href, { asset: license, bytes: licenseBytes }],
  ]);
  const stored = new Map();
  const writes = [];
  useFontCache(t, {
    match: async url => stored.has(url) ? assetResponse(stored.get(url)) : undefined,
    put: async (url, response) => {
      const bytes = new Uint8Array(await response.arrayBuffer());
      assert.equal(sha(bytes), addresses.get(url).asset.sha256);
      writes.push(url);
      stored.set(url, bytes);
    },
  });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const progress = [];
  const events = total => ({ name: 'fonts', value: 0, max: total, downloadComplete: false,
    assetNames: total === font.size ? ['NotoSansCJKsc-Regular.otf'] : ['NotoSansCJKsc-Regular.otf', 'Noto-Sans-CJK-OFL.txt'] });
  let expected = font.size + license.size;
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.cache, 'no-store');
    assert.deepEqual(progress[0], events(expected));
    return timedFontStream(addresses.get(url.href).bytes, () => { now += 110; });
  });
  const input = legacyProject();
  const memory = new Map();
  const open = cache => materializePublicFont(input, { root: site, includeLicense: true, cache, onProgress: event => progress.push(event) });
  const cold = await open(memory);
  assert.equal(sha(cold.files[font.path]), font.sha256);
  assert.equal(sha(cold.files[license.path]), license.sha256);
  assert.ok(progress.some(({ value }) => value > 0 && value < expected));
  assert.ok(progress.every(({ max }) => max === expected));
  assert.deepEqual(progress.filter(({ downloadComplete }) => downloadComplete), [
    { name: 'fonts', value: expected, max: expected, downloadComplete: true },
  ]);
  assert.deepEqual(writes.sort(), [...addresses.keys()].sort());

  progress.length = 0;
  await open(memory);
  await open();
  assert.deepEqual(progress, []);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(writes.length, 2);

  stored.delete(new URL(font.source, site).href);
  expected = font.size;
  await open();
  assert.deepEqual(progress[0], events(expected));
  assert.deepEqual(progress.at(-1), { name: 'fonts', value: expected, max: expected, downloadComplete: true });
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(writes.length, 3);
});

test('shares a cold font fill across workers, cancels a queued caller and downloads only the missing ZIP license', { timeout: 4000 }, async t => {
  const held = Promise.withResolvers();
  const started = Promise.withResolvers();
  const queued = Promise.withResolvers();
  const stored = new Map();
  useFontCache(t, {
    match: async url => stored.has(url) ? assetResponse(stored.get(url)) : undefined,
    put: async (url, response) => stored.set(url, new Uint8Array(await response.arrayBuffer())),
  });
  const lockNames = [];
  useFontLocks(t, (name, options, callback) => {
    const result = workerLocks.request(name, options, callback);
    lockNames.push(name);
    if (lockNames.length === 3) queued.resolve();
    return result;
  });
  const fetch = servePins(t, async () => {
    started.resolve();
    await held.promise;
    return assetResponse(fontBytes);
  });
  const abort = new AbortController();
  const reason = new Error('Stopped while waiting for the shared font');
  const waitingProgress = [];
  const exportProgress = [];
  const compile = materializePublicFont(legacyProject(), { root: site, cache: new Map() });
  await started.promise;
  const waiting = materializePublicFont(legacyProject('Second editor'), {
    root: site, cache: new Map(), signal: abort.signal, onProgress: event => waitingProgress.push(event),
  });
  const portable = materializePublicFont(legacyProject('Source ZIP'), {
    root: site, includeLicense: true, onProgress: event => exportProgress.push(event),
  });
  const settled = Promise.allSettled([compile, waiting, portable]);
  try {
    await queued.promise;
    assert.equal(new Set(lockNames).size, 1);
    assert.equal(fetch.mock.callCount(), 1);
    assert.deepEqual(waitingProgress, []);
    assert.deepEqual(exportProgress, []);
    abort.abort(reason);
    await assert.rejects(waiting, error => error === reason);
    held.resolve();
    assert.equal(sha((await compile).files[font.path]), font.sha256);
    const exported = await portable;
    assert.equal(sha(exported.files[font.path]), font.sha256);
    assert.equal(sha(exported.files[license.path]), license.sha256);
    assert.deepEqual(fetch.mock.calls.map(({ arguments: [url] }) => url.href),
      [new URL(font.source, site).href, new URL(license.source, site).href]);
    assert.deepEqual(waitingProgress, []);
    assert.deepEqual(exportProgress.map(({ max }) => max), [license.size, license.size]);
    await materializePublicFont(legacyProject('Warm editor'), { root: site, cache: new Map() });
    assert.equal(lockNames.length, 3);
    assert.equal(fetch.mock.callCount(), 2);
  } finally {
    abort.abort(reason);
    held.resolve();
    await settled;
  }
});

test('falls back on an unavailable font lock or store and preserves an acquired fetch failure', async t => {
  let lockAllowed = false;
  let fetchAllowed = true;
  useFontCache(t, { match: async () => undefined, put: async () => {} });
  const requests = [];
  useFontLocks(t, (_name, _options, callback) => {
    requests.push(lockAllowed);
    if (!lockAllowed) throw new DOMException('Locks are unavailable', 'SecurityError');
    return callback();
  });
  const fetch = servePins(t, () => fetchAllowed ? assetResponse(fontBytes) : new Response(null, { status: 503 }));
  const original = legacyProject();
  assert.equal(sha((await materializePublicFont(original, { root: site })).files[font.path]), font.sha256);
  lockAllowed = true;
  fetchAllowed = false;
  await assert.rejects(materializePublicFont(original, { root: site }), { code: 'public-font-unavailable' });
  fetchAllowed = true;
  t.mock.method(globalThis.caches, 'open', async () => { throw new DOMException('Storage disabled', 'SecurityError'); });
  assert.equal(sha((await materializePublicFont(original, { root: site })).files[font.path]), font.sha256);
  assert.deepEqual(requests, [false, true]);
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [, options] }) => options.cache), ['no-store', 'no-store', undefined]);
});

test('resets only the rejected transfer and persists the single successful no-store retry', async t => {
  const changed = fontBytes.slice();
  changed[0] ^= 1;
  const writes = [];
  useFontCache(t, { match: async () => undefined, put: async (url, response) => writes.push(sha(new Uint8Array(await response.arrayBuffer()))) });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const modes = [];
  let fontRequests = 0;
  t.mock.method(globalThis, 'fetch', async (url, { cache }) => {
    modes.push(cache);
    if (url.href === new URL(license.source, site).href) return assetResponse(licenseBytes);
    return timedFontStream(++fontRequests === 1 ? changed : fontBytes, () => { now += 110; });
  });
  const progress = [];
  const max = font.size + license.size;
  const loaded = await materializePublicFont(legacyProject(), { root: site, includeLicense: true, onProgress: event => progress.push(event) });
  assert.equal(sha(loaded.files[font.path]), font.sha256);
  assert.deepEqual(modes, ['no-store', 'no-store', 'no-store']);
  assert.equal(fontRequests, 2);
  assert.deepEqual(writes.sort(), [font.sha256, license.sha256].sort());
  assert.ok(progress.some(({ name, value }) => name === 'fonts' && value > license.size));
  assert.deepEqual(progress.find(({ name }) => name === 'fonts-2'), { name: 'fonts-2', value: license.size, max, downloadComplete: false,
    assetNames: ['NotoSansCJKsc-Regular.otf'] });
  assert.deepEqual(progress.filter(({ downloadComplete }) => downloadComplete), [
    { name: 'fonts-2', value: max, max, downloadComplete: true },
  ]);
});

test('stops a pending font stream and worker cache entry even when stream cancellation never finishes', { timeout: 3000 }, async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const abort = new AbortController();
  const waiting = Promise.withResolvers();
  const reason = new Error('Stopped by the reader');
  const progress = [];
  const canceled = [];
  let reads = 0;
  useFontCache(t, { match: async () => undefined, put: async () => assert.fail('Aborted font entered Cache Storage.') });
  t.mock.method(globalThis, 'fetch', async (url, { cache, signal }) => {
    assert.equal(cache, 'no-store');
    assert.equal(signal, abort.signal);
    return new Response(new ReadableStream({
      pull(controller) {
        if (reads++ > 0) { waiting.resolve(); return; }
        now += 110;
        controller.enqueue(fontBytes.subarray(0, 1024));
      },
      cancel(error) { canceled.push(error); return new Promise(() => {}); },
    }, { highWaterMark: 0 }));
  });
  const cache = new Map();
  const load = materializePublicFont(legacyProject(), { root: site, cache, signal: abort.signal,
    onProgress: event => progress.push(event) });
  await waiting.promise;
  const saved = cache.get(new URL(font.source, site).href);
  abort.abort(reason);
  await assert.rejects(load, error => error === reason);
  await assert.rejects(saved, error => error === reason);
  assert.deepEqual(canceled, [reason]);
  assert.equal(cache.size, 0);
  assert.deepEqual(progress.map(({ value }) => value), [0, 1024]);
  assert.ok(progress.every(({ downloadComplete }) => !downloadComplete));
});

test('keeps ordinary same-path inputs and private licenses while projecting the public artifact only when needed', async t => {
  const fetch = servePins(t);
  const project = legacyProject();
  const privateFont = { ...project, files: { ...project.files, [font.path]: new Uint8Array(6), [license.path]: 'Private license' } };
  assert.equal(await materializePublicFont(privateFont, { root: site, includeLicense: true }), privateFont);
  assert.equal(fetch.mock.callCount(), 0);
  const noRef = { ...project };
  delete noRef.publicFont;
  assert.equal(await materializePublicFont(noRef, { root: site, includeLicense: true }), noRef);
  await assert.rejects(materializePublicFont({ ...project, publicFont: 'a-newer-version' }, { root: site }), { code: 'public-font-version' });
  assert.equal(fetch.mock.callCount(), 0);

  const privateLicense = { ...project, files: { ...project.files, [license.path]: 'Private license' } };
  const materialized = await materializePublicFont(privateLicense, { root: site, includeLicense: true });
  assert.equal(materialized.files[license.path], 'Private license');
  assert.equal(sha(materialized.files['fonts/FellowEra-Noto-Sans-CJK-OFL-v1.txt']), license.sha256);
  assert.equal(sha(materialized.files[font.path]), font.sha256);
  assert.equal(fetch.mock.callCount(), 2);
});

test('writes exact native source and review ZIP members without adding binary bytes to the saved review base', async t => {
  const priorDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { baseURI: new URL('latex/', site).href } });
  t.after(() => {
    if (priorDocument) Object.defineProperty(globalThis, 'document', priorDocument);
    else delete globalThis.document;
  });
  const fetch = servePins(t);
  const project = legacyProject('Legacy Chinese indexed report');
  const original = await openZip(await exportProject(project));
  assert.equal(original.engine, 'xelatex');
  assert.equal(original.files['main.tex'], project.files['main.tex']);
  assert.deepEqual(original.files[font.path], fontBytes);
  assert.equal(sha(original.files[license.path]), license.sha256);
  assert.equal(original.publicFont, undefined);
  const { zip, base } = await makeReviewRequest(project, []);
  assert.equal(base.publicFont, publicFontReference);
  assert.equal(base.files[font.path], undefined);
  assert.equal(base.files[license.path], undefined);
  const request = await openZip(zip);
  assert.equal(sha(request.files[font.path]), font.sha256);
  assert.equal(sha(request.files[license.path]), license.sha256);
  const response = await openZip(await makeReviewResponse(request, [], request.exchange, 'Synthetic reviewer'));
  assert.equal(await verifyReviewBase(request, response), true);
  assert.equal(await verifyReviewBase(base, response), true);
  const pinned = await verifiedReviewReturn(base, response);
  assert.equal(pinned.publicFont, publicFontReference);
  assert.equal(pinned.files[font.path], undefined);
  assert.equal(pinned.files[license.path], undefined);
  assert.deepEqual(buildReviewProposal(base, pinned, project, []).rows, []);
  const pinReads = fetch.mock.calls.map(({ arguments: [url] }) => String(url))
    .filter(url => url === new URL(font.source, site).href || url === new URL(license.source, site).href);
  assert.deepEqual(pinReads, Array.from({ length: 4 }, () => [font, license].map(asset => new URL(asset.source, site).href)).flat());
});


test('restores both pinned profiles as ordinary undoable version settings', () => {
  const shared = templateProject('zh');
  const legacy = legacyProject();
  const doc = new Y.Doc();
  try {
    putProject(doc, legacy);
    const manager = new Y.UndoManager(doc.getMap('settings'));
    assert.equal(sameRevision(snapshot(doc), shared), false);
    assert.equal(restoreRevision(doc, restorationPlan(shared, snapshot(doc), [{ setting: 'publicFont' }]), manager), true);
    assert.equal(snapshot(doc).publicFont, chineseAcademicFontReference);
    for (const asset of academicFont.assets) assert.equal(doc.getMap('files').has(asset.path), false);
    manager.undo();
    assert.equal(snapshot(doc).publicFont, publicFontReference);
    manager.destroy();
  } finally { doc.destroy(); }
});

test('validates strict recovery pins and fetches only the missing face of a newer profile', async t => {
  const starter = templateProject('zh');
  const [regular, bold, ofl] = academicFont.assets;
  assert.equal(requireRecoveryPublicFont(starter), chineseAcademicFontReference);
  assert.deepEqual(parsePublicFontRecoveryProfile(chineseAcademicFontReference + '; private'),
    { reference: chineseAcademicFontReference, privateAssets: true });
  assert.equal(parsePublicFontRecoveryProfile(chineseAcademicFontReference + '; private '), undefined);
  const privateRegular = { ...starter, files: { ...starter.files, [regular.path]: Uint8Array.of(1) } };
  assert.throws(() => requireRecoveryPublicFont(privateRegular), { code: 'public-font-conflict' });
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.pathname.endsWith(ofl.source)) return assetResponse(licenseBytes);
    assert.ok(url.pathname.endsWith(bold.source));
    return new Response('missing', { status: 404 });
  });
  await assert.rejects(materializePublicFont(privateRegular, { root: site, includeLicense: true }), { code: 'public-font-unavailable' });
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url] }) => url.href),
    [bold, ofl].map(asset => new URL(asset.source, site).href));
  assert.deepEqual(privateRegular.files[regular.path], Uint8Array.of(1));
  const authored = { ...privateRegular, files: { ...privateRegular.files, [bold.path]: Uint8Array.of(2) } };
  assert.equal(await materializePublicFont(authored, { root: site, includeLicense: true }), authored);
  assert.equal(fetch.mock.callCount(), 2);
});

test('bypasses corrupted cached public font assets once, then reuses verified bytes offline', async t => {
  const home = new URL('latex/', site).href;
  const pairs = [[new URL(font.source, site).href, fontBytes], [new URL(license.source, site).href, licenseBytes]];
  const pinned = new Map(pairs);
  const ordinary = new URL('engines/pdf-edit/ordinary.ttf', site).href;
  const cached = new Map([...pairs.map(([address]) => [address, new Response('Cached wrong bytes')]),
    [ordinary, new Response('Cached ordinary font')]]);
  const network = [];
  let handle;
  let connected = true;
  runInNewContext(await readFile(new URL('../../public/latex/sw.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: home }, addEventListener(name, listener) { if (name === 'fetch') handle = listener; } },
    caches: { open: async () => ({
      match: async address => cached.get(address)?.clone(),
      put: async (address, response) => { cached.set(address, new Response(new Uint8Array(await response.arrayBuffer()))); },
    }) },
    URL, Response, AbortSignal,
    fetch: async request => {
      assert.ok(connected, 'Verified offline pin reached the network.');
      network.push([request.url, request.cache]);
      assert.ok(pinned.has(request.url));
      return assetResponse(pinned.get(request.url));
    },
  });
  const serve = (url, options) => new Promise(resolve => {
    handle({ request: new Request(url, options), respondWith: resolve });
  });
  t.mock.method(globalThis, 'fetch', serve);
  const input = legacyProject();
  const repaired = await materializePublicFont(input, { root: site, includeLicense: true });
  assert.equal(sha(repaired.files[font.path]), font.sha256);
  assert.equal(sha(repaired.files[license.path]), license.sha256);
  assert.deepEqual(network.sort(), pairs.map(([address]) => [address, 'reload']).sort());
  connected = false;
  const offline = await materializePublicFont(input, { root: site, includeLicense: true });
  assert.equal(sha(offline.files[font.path]), font.sha256);
  assert.equal(sha(offline.files[license.path]), license.sha256);
  assert.equal(await (await serve(ordinary, { cache: 'reload' })).text(), 'Cached ordinary font');
  assert.equal(network.length, 2);
});

test('seeds the public cache from a nested pilot archive and reads verified fonts without a service worker', async t => {
  const academicLicense = academicFont.assets.find(asset => asset.text);
  const address = asset => new URL(asset.source, site).href;
  const seed = [{ asset: font, bytes: fontBytes }, { asset: license, bytes: licenseBytes },
    { asset: academicLicense, bytes: licenseBytes }];
  const cached = new Map([[address(license), assetResponse(licenseBytes)],
    [address(font), new Response('<html/>', { headers: { 'Content-Type': 'text/html' } })]]);
  const writes = [];
  const cacheNames = [];
  for (const [name, value] of Object.entries({
    document: { baseURI: new URL('latex-pilot/editor-zh.html', site).href },
    caches: { open: async name => {
      cacheNames.push(name);
      return {
        match: async url => cached.get(url)?.clone(),
        put: async (url, response) => {
          writes.push([url, response.headers.get('Content-Type')]);
          cached.set(url, response);
        },
      };
    } },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  for (const { asset, bytes } of seed) assert.equal(await matchesPublicFontAsset(bytes, asset), true);
  assert.equal(await matchesPublicFontAsset(licenseBytes.subarray(1), license), false);
  const changed = licenseBytes.slice();
  changed[0] ^= 1;
  assert.equal(await matchesPublicFontAsset(changed, license), false);
  await cacheArchivedPublicFonts(seed);
  await cacheArchivedPublicFonts(seed, { root: site });
  assert.deepEqual(writes, [[address(font), 'font/otf'], [address(academicLicense), 'text/plain; charset=utf-8']]);

  let mayRepair = false;
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(mayRepair, 'An archive font reached ordinary fetch.');
    assert.equal(url.href, address(font));
    assert.equal(options.cache, 'no-store');
    return assetResponse(fontBytes);
  });
  const restored = await materializePublicFont(legacyProject(), { includeLicense: true });
  assert.equal(sha(restored.files[font.path]), font.sha256);
  assert.equal(sha(restored.files[license.path]), license.sha256);
  assert.ok(cacheNames.length > 1);
  assert.deepEqual([...new Set(cacheNames)], ['strata-latex-offline-v2:' + new URL('latex/', site).href]);

  const recoveryRequests = [];
  const recoveryProgress = [];
  await materializeRecoveryPublicFont(legacyProject(), { workbenchOrigin: site.origin, onProgress: event => recoveryProgress.push(event), request: async (url, options) => {
    assert.equal(Object.hasOwn(options, 'cache'), false);
    recoveryRequests.push([url.href, options.method, options.mode, options.credentials, options.redirect]);
    return assetResponse(url.pathname.endsWith('.otf') ? fontBytes : licenseBytes);
  } });
  assert.deepEqual(recoveryRequests, publicFontAssets.map(asset => [new URL(asset.source, site.origin).href, 'GET', 'same-origin', 'omit', 'error']));
  assert.deepEqual(recoveryProgress[0], { name: 'fonts', value: 0, max: font.size + license.size, downloadComplete: false,
    assetNames: ['NotoSansCJKsc-Regular.otf', 'Noto-Sans-CJK-OFL.txt'] });
  assert.deepEqual(recoveryProgress.at(-1), { name: 'fonts', value: font.size + license.size, max: font.size + license.size, downloadComplete: true });

  cached.set(address(font), new Response('Damaged cached font'));
  mayRepair = true;
  const repaired = await materializePublicFont(legacyProject(), { root: site, includeLicense: true });
  assert.equal(sha(repaired.files[font.path]), font.sha256);
  assert.equal(fetch.mock.callCount(), 1);
});

test('reports unavailable archive font storage and keeps ordinary static loading available', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  t.after(() => previous ? Object.defineProperty(globalThis, 'caches', previous) : delete globalThis.caches);
  const input = [{ asset: license, bytes: licenseBytes }];
  const cacheError = { code: 'public-font-cache', message: /Keep the ZIP/ };
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: undefined });
  await assert.rejects(cacheArchivedPublicFonts(input, { root: site }), cacheError);
  const firstAddress = new URL(license.source, site).href;
  const reached = [];
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open: async () => ({
    match: async () => undefined,
    put: async url => {
      reached.push(url);
      if (url !== firstAddress) throw new DOMException('Full cache', 'QuotaExceededError');
    },
  }) } });
  const academicLicense = academicFont.assets.find(asset => asset.text);
  await assert.rejects(cacheArchivedPublicFonts([...input, { asset: academicLicense, bytes: licenseBytes }], { root: site }), cacheError);
  assert.deepEqual(reached, [firstAddress, new URL(academicLicense.source, site).href]);
  await assert.rejects(cacheArchivedPublicFonts([{ asset: { ...license }, bytes: licenseBytes }], { root: site }),
    { code: 'public-font-integrity' });
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open: async () => {
    throw new DOMException('Storage disabled', 'SecurityError');
  } } });
  const fetch = servePins(t);
  const restored = await materializePublicFont(legacyProject(), { root: site, includeLicense: true });
  assert.equal(sha(restored.files[font.path]), font.sha256);
  assert.equal(sha(restored.files[license.path]), license.sha256);
  assert.equal(fetch.mock.callCount(), 2);
});


test('cancels other font bodies when one materialization fails', { timeout: 2000 }, async t => {
  const [first, second] = publicFontVersion(chineseAcademicFontReference).assets;
  const read = Promise.withResolvers();
  const canceled = Promise.withResolvers();
  const events = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.href === new URL(first.source, site).href) {
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(Uint8Array.of(1, 2, 3));
          read.resolve();
        },
        cancel() { canceled.resolve(); },
      }));
    }
    assert.equal(url.href, new URL(second.source, site).href);
    await read.promise;
    return new Response('Service unavailable', { status: 503 });
  });
  await assert.rejects(materializePublicFont(templateProject('zh'), { root: site, onProgress: event => events.push(event) }),
    { code: 'public-font-unavailable' });
  await canceled.promise;
  assert.ok(events.every(event => !event.downloadComplete));
});

test('rescues both starters with local files but never packages a private reference or unpins a full export', async () => {
  for (const id of ['zh', 'zh-indexed-report']) {
    const project = templateProject(id);
    const asset = { kind: 'private-asset-v1', assetId: 'unavailable-photo', sha256: sha('test'), bytes: 4 };
    const offline = { ...project, files: { ...project.files, 'private.png': asset, 'notes.csv': 'a,b\n1,2\n',
      'local.bin': new Uint8Array([0, 255, 17]), 'measurements.log': Uint8Array.of(13, 10),
      'observations/record.fls': Uint8Array.of(0, 4, 255), 'local.xlsx': Uint8Array.of(80, 75, 3, 4) } };
    const expected = { ...offline.files };
    delete expected['private.png'];
    const restored = await openZip(await exportLocalDraft(offline, []));
    assert.deepEqual({ ...restored.files }, expected);
    assert.equal(restored.main, project.main);
    assert.equal(restored.engine, project.engine);
    assert.equal(offline.publicFont, chineseAcademicFontReference);
    assert.equal(offline.files['private.png'], asset);
    await assert.rejects(exportProject(offline), /private attachments/u);
  }
});
