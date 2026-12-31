import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, mkdir, open, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { PDFDocument, PDFName } from 'pdf-lib';
import { officeFormat } from '../src/app/office/convert-office.js';
import { archives, officeRoot, officeVersion, parts, partSize } from '../src/app/office/runtime.js';
import { balanceSlideTags } from '../src/app/office/slide-tags.js';
import { contentText } from '../src/pdf/content-stream.js';
import { prepareCloudflareRelease } from '../tools/cloudflare-release.mjs';
import { officeRuntime } from '../tools/office-runtime.mjs';
import { officeScript, officeWorker } from '../tools/office-bindings.mjs';

async function office(names, filename) {
  const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  for (const path of ['[Content_Types].xml', ...names]) await zip.add(path, new TextReader('<sample/>'));
  return new File([await zip.close()], filename);
}

test('checks Office formats and active content locally before downloading the converter', async () => {
  assert.equal(await officeFormat(await office(['word/document.xml'], 'Minutes.DOCX')), 'docx');
  await assert.rejects(officeFormat(await office(['xl/workbook.xml'], 'Minutes.docx')), { code: 'unsupported' });
  await assert.rejects(officeFormat(await office(['xl/workbook.xml', 'xl/vbaProject.bin'], 'Sheet.xlsx')), { code: 'unsupported' });
  await assert.rejects(officeFormat(new File([Uint8Array.of(208, 207, 17, 224)], 'Private.pptx')), { code: 'protected' });
  await assert.rejects(officeFormat({ name: 'Photo.jpg' }), { code: 'format' });
  await assert.rejects(officeFormat({ name: 'Slides.pptx', size: 97 * 1024 ** 2 }), { code: 'large' });
});

test('splits the pinned LibreOffice build into complete parts and keeps script evaluation disabled', async () => {
  const require = createRequire(import.meta.url);
  const manifest = '@matbee/libreoffice-converter/package.json';
  const root = dirname(require.resolve(manifest));
  assert.equal(require(manifest).version, officeVersion);
  assert.equal(archives.flatMap(parts).length, 15);
  for (const archive of archives) {
    let size = 0;
    const file = await open(join(root, 'wasm', archive.name));
    try {
      const buffer = Buffer.alloc(partSize);
      for (const part of parts(archive)) {
        assert.equal(part.start, size);
        assert.ok(part.length > 0 && part.length <= partSize && part.length < 25 * 1024 ** 2);
        const { bytesRead } = await file.read(buffer, 0, part.length, part.start);
        assert.equal(bytesRead, part.length);
        assert.equal(createHash('sha256').update(buffer.subarray(0, bytesRead)).digest('hex'), part.sha256, part.file);
        size += part.length;
      }
      assert.equal(size, (await file.stat()).size);
    } finally { await file.close(); }
    assert.equal(size, archive.bytes);
  }
  const script = officeScript(await readFile(join(root, 'wasm/soffice.js'), 'utf8'));
  assert.doesNotMatch(script, /newFunc\(Function,/);
  assert.match(script, /var pthreadPoolSize=8;/);
  const worker = officeWorker(await readFile(join(root, 'dist/browser.worker.global.js'), 'utf8'));
  assert.match(worker, /self\.Module=\{noInitialRun:true,/);
});

test('isolates the dev PDF worker imports in WebKit without isolating ordinary pages', () => {
  const runtime = officeRuntime();
  function responseFor(configure) {
    const handlers = [];
    configure({ middlewares: { use: (...args) => handlers.push(args) } });
    const [[headers]] = handlers;
    return url => {
      const result = {};
      headers({ url }, { setHeader(name, value) { result[name] = value; } }, () => {});
      return result;
    };
  }
  const dev = responseFor(runtime.configureServer);
  const preview = responseFor(runtime.configurePreviewServer);
  const isolated = { 'Cross-Origin-Embedder-Policy': 'require-corp' };
  for (const url of ['/node_modules/vite/dist/client/env.mjs', '/src/pdf/tagged-pages.js?t=45', '/node_modules/.vite/deps/pdf-lib.js?v=7']) {
    assert.deepEqual(dev(url), isolated, url);
    assert.deepEqual(preview(url), {}, url);
  }
  assert.deepEqual(dev('/src/pdf/tagged-pages.worker.js?worker_file&type=module'), isolated);
  assert.deepEqual(dev('/src/pdf/privacy.worker.js?worker_file&type=module'), {});
  assert.deepEqual(dev('/copy-pages-within-one-pdf-en.html'), {});
  assert.deepEqual(dev('/office-to-pdf-en.html'), { ...isolated, 'Cross-Origin-Opener-Policy': 'same-origin' });
});

test('the static release isolates only Office pages and restricts worker connections to memory blobs', async context => {
  const root = await mkdtemp(join(tmpdir(), 'office-release-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const dist = join(root, 'dist');
  const stage = join(root, 'stage');
  await mkdir(join(dist, 'latex'), { recursive: true });
  await writeFile(join(dist, 'latex/index.html'), '<meta name="strata-collaboration" content="local-only">editor');
  const focusedPages = ['word-to-pdf-en.html', 'excel-to-pdf-en.html', 'powerpoint-to-pdf-en.html'];
  for (const file of ['index.html', 'office-to-pdf-en.html', ...focusedPages, 'robots.txt']) await writeFile(join(dist, file), file);
  await prepareCloudflareRelease(dist, stage, 'public-tex-runtime');
  const headers = await readFile(join(stage, 'assets/_headers'), 'utf8');
  assert.equal(headers.match(/Cross-Origin-Opener-Policy/g)?.length, 4);
  for (const route of ['office-to-pdf*.html', ...focusedPages]) {
    assert.ok(headers.includes('/' + route + '\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n'), route);
  }
  assert.ok(headers.includes(officeRoot + '*\n  Cross-Origin-Embedder-Policy: require-corp'));
  assert.ok(headers.includes('/assets/tagged-pages.worker-*\n  Cross-Origin-Embedder-Policy: require-corp'));
  assert.ok(headers.includes("worker-src 'self'; connect-src blob:\n"));
  assert.doesNotMatch(headers, /'unsafe-eval'/);
});

async function slide(formText, pageText) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.catalog.set(PDFName.of('StructTreeRoot'), doc.context.obj({}));
  const page = doc.addPage();
  const form = doc.context.flateStream(formText, { Subtype: 'Form', Type: 'XObject', BBox: [0, 0, 1, 1] });
  const ref = doc.context.register(form);
  page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Tr6: ref } }));
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(pageText)));
  return { bytes: await doc.save(), ref };
}

test('moves split Impress figure tags to their slide without changing the drawing', async () => {
  const figure = '/Figure<</MCID 0>>BDC\n0 0 m 1 1 l S\n';
  const { bytes, ref } = await slide(figure, 'q /Tr6 Do Q\nEMC\n');
  const output = await balanceSlideTags(bytes);
  const doc = await PDFDocument.load(output, { updateMetadata: false });
  const text = contentText([doc.getPage(0).node.Contents()]);
  assert.match(text, /q\s+\/Figure<<\/MCID 0>>BDC\s+\/Tr6 Do Q\s+EMC/);
  const form = doc.context.lookup(ref);
  assert.equal(contentText([form]).trim(), '0 0 m 1 1 l S');
  assert.equal(form.dict.get(PDFName.of('Subtype')), PDFName.of('Form'));
  assert.ok(form.dict.has(PDFName.of('BBox')));
  assert.equal(await balanceSlideTags(output), output);
  for (const fixture of [await slide(figure + 'EMC', '/Tr6 Do'), await slide(figure, '/Tr6 Do'),
    await slide(figure, '/Tr6 Do EMC /Tr6 Do EMC')]) {
    assert.equal(await balanceSlideTags(fixture.bytes), fixture.bytes);
  }
});
