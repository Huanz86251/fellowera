import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { PDFDocument, setTextRenderingMode, StandardFonts, TextRenderingMode } from 'pdf-lib';
import { projectSavedPdfExcerpt } from '../../scripts/latex-saved-pdf-excerpt.mjs';
import { trustedPdfAppFiles } from '../../scripts/latex-trusted-pdf-runner.mjs';
import { pagePins } from '../../scripts/latex-trusted-pdf-contract.mjs';

const quote = 'Harbor observation 17';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const rejection = code => ({ code: 'pdf-excerpt-' + code });

// Load from the runner's application tree without a checkout or a compiler installation.
// Preserve package links so transitive imports also resolve against the staged tree.
async function stageApp(t, kind) {
  const directory = await mkdtemp(join(tmpdir(), 'fellowera-' + kind + '-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [source, path] of trustedPdfAppFiles(kind)) {
    const destination = join(directory, path);
    await mkdir(dirname(destination), { recursive: true });
    if (path.startsWith('node_modules/')) await symlink(source, destination, 'dir');
    else await copyFile(source, destination);
  }
  return directory;
}

async function checkApp(directory, script) {
  await writeFile(join(directory, 'check.mjs'), script);
  execFileSync(process.execPath, ['--preserve-symlinks', '--no-global-search-paths', 'check.mjs'], {
    cwd: directory, env: { DISABLE_SYSTEM_FONTS_LOAD: '1' }, stdio: 'pipe', timeout: 20_000,
  });
}

test('the compiler profile can prepare approved source with only its packaged files', async t => {
  const directory = await stageApp(t, 'compile');
  await checkApp(directory, `
    import assert from 'node:assert/strict';
    import { prepareEvidenceCompile } from './scripts/latex-evidence-compile-profile.mjs';
    import { digest } from './scripts/latex-trusted-pdf-contract.mjs';
    const bytes = Buffer.from('Hello.');
    const main = 'main.tex';
    const file = { path: main, approved: true, bytes, sha256: digest(bytes) };
    const prepare = () => prepareEvidenceCompile({ engine: 'pdflatex', main, files: [file] });
    assert.deepEqual(prepare().inputs, [{ path: main, sha256: file.sha256, bytes: bytes.length }]);
    file.approved = false;
    assert.throws(prepare, { code: 'evidence-source-approval' });
  `);
});

test('the trusted page reader can inspect and render a native PDF using only its packaged files', {
  skip: process.platform !== 'linux' || process.arch !== 'x64',
}, async t => {
  const directory = await stageApp(t, 'page');
  for (const [name, pin] of Object.entries(pagePins)) {
    assert.equal(sha256(await readFile(join(directory, 'node_modules', name))), pin, name);
  }
  await copyFile(new URL('./fixtures/saved-pdf-cmr10.pdf', import.meta.url), join(directory, 'paper.pdf'));
  await checkApp(directory, `
    import assert from 'node:assert/strict';
    import { readFile } from 'node:fs/promises';
    import { inspectTrustedPdf, projectTrustedPage } from './scripts/latex-trusted-pdf-page.mjs';
    const paper = await readFile('paper.pdf');
    assert.equal(await inspectTrustedPdf(paper), 1);
    const page = await projectTrustedPage(paper, 1);
    assert.deepEqual(page.runs.map(run => run.text), ['Saved native manuscript line is visible.']);
    assert.ok(page.runs[0].box.width > 0 && page.runs[0].box.height > 0);
    assert.equal(Buffer.from(page.png).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    await assert.rejects(async () => projectTrustedPage(paper, 2), /outside the supported evidence profile/);
  `);
});

async function document() {
  const pdf = await PDFDocument.create();
  const stamp = new Date('2026-12-04T00:00:00.000Z');
  pdf.setCreationDate(stamp);
  pdf.setModificationDate(stamp);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const add = () => pdf.addPage([300, 280]);
  const draw = (page, text, row = 0) => page.drawText(text, { x: 20, y: 250 - 24 * row, font, size: 12 });
  return { pdf, add, draw };
}

async function exactBaseline() {
  const { pdf, add, draw } = await document();
  const first = add();
  [quote, 'SAME PAGE PRIVATE MARKER', 'cross-page start'].forEach((text, row) => draw(first, text, row));
  const second = add();
  ['cross-page end', quote, 'ADJACENT PAGE PRIVATE MARKER', quote].forEach((text, row) => draw(second, text, row));
  return pdf.save();
}

test('projects an exact quote only from the selected physical page of the sealed two-page PDF', async () => {
  const bytes = await exactBaseline();
  assert.equal(bytes.length, 1306);
  assert.equal(sha256(bytes), '93bfa6f68f5371351feb8a7616e36dc7c6fd4b5dc03f4009b7883b0d2da33628');
  const result = await projectSavedPdfExcerpt(bytes, { page: 1, quote });
  assert.deepEqual(result, { sha256: sha256(bytes), page: 1, quote, source: 'pdf-text-layer' });
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 2, quote }), rejection('unavailable'));
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 1, quote: 'ADJACENT PAGE PRIVATE MARKER' }), rejection('unavailable'));
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 2, quote: 'cross-page start cross-page end' }), rejection('unavailable'));
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 3, quote }), rejection('unavailable'));
  const damaged = new Uint8Array(Buffer.from(Buffer.from(bytes).toString('latin1').replace('startxref\n1092', 'startxref\n0080'), 'latin1'));
  assert.notEqual(sha256(damaged), result.sha256);
  await assert.rejects(projectSavedPdfExcerpt(damaged, { page: 1, quote }), rejection('unavailable'));
  assert.equal(sha256(bytes), result.sha256);
});

test('supports a classic table, exact accented text and no implicit literal normalization', async () => {
  const { pdf, add, draw } = await document();
  draw(add(), 'Café — exact note.');
  const bytes = await pdf.save({ useObjectStreams: false });
  assert.equal((await projectSavedPdfExcerpt(bytes, { page: 1, quote: 'Café — exact note.' })).quote, 'Café — exact note.');
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 1, quote: 'Cafe\u0301 — exact note.' }), rejection('unavailable'));
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 1, quote: ' Café' }), rejection('input'));
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 1, quote: 'é'.repeat(257) }), rejection('input'));
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 1, quote: 'exact \ud800 note' }), rejection('input'));
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 1, quote: '\u200eexact note' }), rejection('input'));
});

test('verifies bounded word gaps in a native pdfTeX embedded Computer Modern citation', async () => {
  // Generated with pdfLaTeX 1.40.26 from the paired .tex file. The classic
  // uncompressed fixture lets each control keep the same stream offsets.
  const bytes = await readFile(new URL('./fixtures/saved-pdf-cmr10.pdf', import.meta.url));
  const quote = 'Saved native manuscript line is visible.';
  assert.deepEqual(await projectSavedPdfExcerpt(bytes, { page: 1, quote }), {
    sha256: sha256(bytes), page: 1, quote, source: 'pdf-text-layer',
  });
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 1, quote: 'Savednative manuscript' }), rejection('unavailable'));
  const source = bytes.toString('latin1');
  assert.ok(source.includes('(ed)-334(nativ)'));
  for (const adjustment of ['-111', '+334', '-900']) {
    const changed = Buffer.from(source.replace('(ed)-334(nativ)', `(ed)${adjustment}(nativ)`), 'latin1');
    await assert.rejects(projectSavedPdfExcerpt(changed, { page: 1, quote }), rejection('unavailable'));
  }
  assert.ok(source.includes('<00> <0393>'));
  const differentMap = Buffer.from(source.replace('<00> <0393>', '<00> <0041>'), 'latin1');
  await assert.rejects(projectSavedPdfExcerpt(differentMap, { page: 1, quote }), rejection('unavailable'));
});

test('verifies literal regular, bold and math runs on a mixed-font native pdfTeX page', async () => {
  const bytes = await readFile(new URL('./fixtures/saved-pdf-cm-mixed.pdf', import.meta.url));
  const ordinary = 'The harbor note remains from the saved draft.';
  const bold = 'The qualified samples support the revised estimate.';
  const math = 'xqvz';
  for (const quote of [ordinary, bold, math, 'A closing line returns to the regular face.']) {
    assert.deepEqual(await projectSavedPdfExcerpt(bytes, { page: 1, quote }), {
      sha256: sha256(bytes), page: 1, quote, source: 'pdf-text-layer',
    });
  }
  assert.equal((await projectSavedPdfExcerpt(bytes, { page: 2, quote: ordinary })).page, 2);
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 2, quote: bold }), rejection('unavailable'));
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 1, quote: 'The selected variable is ' + math }), rejection('unavailable'));
  const source = bytes.toString('latin1');
  const unknownFace = source.replace(/(\/BaseFont \/[A-Z]{6}\+)CMBX10/u, '$1CMXX10');
  assert.notEqual(unknownFace, source);
  await assert.rejects(projectSavedPdfExcerpt(Buffer.from(unknownFace, 'latin1'), { page: 1, quote: ordinary }), rejection('unavailable'));
});

test('verifies an uninterrupted font switch on one native workbench PDF line', async () => {
  // The browser workbench compiled this synthetic methods paragraph with
  // pdfTeX 1.40.29. It draws the italic n with Tf and a leading TJ word gap.
  const bytes = await readFile(new URL('./fixtures/saved-pdf-inline-font.pdf', import.meta.url));
  const digest = 'ddcfc3d42e8c3e6e7974bc5e477b55f3015efd9b1b5dd86d1cfa6736305d5d3a';
  assert.equal(sha256(bytes), digest);
  for (const quote of ['The number of retained tide samples is n', 'samples is n', 'Harbor adjustment starts at 17 units.']) {
    assert.deepEqual(await projectSavedPdfExcerpt(bytes, { page: 1, quote }), {
      sha256: digest, page: 1, quote, source: 'pdf-text-layer',
    });
  }
  for (const quote of ['samples isn', 'samples is  n', 'n The estuary']) {
    await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 1, quote }), rejection('unavailable'));
  }
});

test('refuses a quote supported by glyphs and text extraction at different locations', async () => {
  const { pdf, add, draw } = await document();
  const first = add();
  const second = add();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  first.node.setFontDictionary(pdf.context.obj('F1'), font.ref);
  const operators = [
    'BT /F1 12 Tf 1 0 0 1 40 200 Tm [(AB )250(CD)] TJ',
    '1 0 0 1 40 150 Tm (AB) Tj [-333(CD)] TJ ET',
  ].join('\n');
  first.node.addContentStream(pdf.context.register(pdf.context.flateStream(operators)));
  draw(second, 'AB CD');
  const bytes = await pdf.save();
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 1, quote: 'AB CD' }), rejection('unavailable'));
  assert.equal((await projectSavedPdfExcerpt(bytes, { page: 2, quote: 'AB CD' })).quote, 'AB CD');
});

test('refuses explicit invisible text, text crossing the crop and image-only pages', async () => {
  const { pdf, add, draw } = await document();
  const invisible = add();
  draw(invisible, quote);
  invisible.pushOperators(setTextRenderingMode(TextRenderingMode.Invisible));
  draw(invisible, 'Invisible OCR sample', 1);
  const cropped = add();
  cropped.setCropBox(40, 40, 250, 225);
  draw(cropped, 'Starts before crop');
  const scan = add();
  const pixel = await pdf.embedPng('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==');
  scan.drawImage(pixel, { x: 20, y: 20, width: 220, height: 220 });
  const bytes = await pdf.save();
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 1, quote }), rejection('unavailable'));
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 1, quote: 'Invisible OCR sample' }), rejection('unavailable'));
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 2, quote: 'Starts before crop' }), rejection('unavailable'));
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 3, quote }), rejection('unavailable'));
});

test('bounds original bytes, physical page count, selected operators and already-compressed streams', async () => {
  await assert.rejects(projectSavedPdfExcerpt(new Uint8Array(1_048_577), { page: 1, quote }), rejection('size'));
  const many = await document();
  for (let page = 0; page < 40; page++) many.add();
  many.draw(many.pdf.getPage(0), quote);
  const allowed = await many.pdf.save();
  assert.equal((await projectSavedPdfExcerpt(allowed, { page: 1, quote })).page, 1);
  many.add();
  await assert.rejects(projectSavedPdfExcerpt(await many.pdf.save(), { page: 1, quote }), rejection('size'));

  const dense = await document();
  const page = dense.add();
  const operators = 'BT /Helvetica 12 Tf 1 0 0 1 20 220 Tm (s) Tj ET\n'.repeat(1040);
  const denseFont = await dense.pdf.embedFont(StandardFonts.Helvetica);
  page.node.setFontDictionary(dense.pdf.context.obj('Helvetica'), denseFont.ref);
  page.node.addContentStream(dense.pdf.context.register(dense.pdf.context.flateStream(operators)));
  await assert.rejects(projectSavedPdfExcerpt(await dense.pdf.save(), { page: 1, quote }), rejection('size'));

  const packed = await document();
  packed.draw(packed.add(), quote);
  const big = packed.pdf.context.flateStream(new Uint8Array(1_048_577).fill(32));
  packed.add().node.addContentStream(packed.pdf.context.register(big));
  const packedBytes = await packed.pdf.save();
  assert.ok(packedBytes.length < 3_000);
  await assert.rejects(projectSavedPdfExcerpt(packedBytes, { page: 1, quote }), rejection('size'));

  const aggregate = await document();
  aggregate.draw(aggregate.add(), quote);
  for (let index = 0; index < 5; index++) {
    const plain = new Uint8Array(900_000).fill(32);
    aggregate.add().node.addContentStream(aggregate.pdf.context.register(aggregate.pdf.context.flateStream(plain)));
  }
  const aggregateBytes = await aggregate.pdf.save();
  assert.ok(aggregateBytes.length < 9_000);
  await assert.rejects(projectSavedPdfExcerpt(aggregateBytes, { page: 1, quote }), rejection('size'));

  const objectStream = await document();
  objectStream.draw(objectStream.add(), quote);
  objectStream.pdf.setSubject('A'.repeat(530_000));
  const objectStreamBytes = await objectStream.pdf.save();
  assert.ok(objectStreamBytes.length < 4_000);
  await assert.rejects(projectSavedPdfExcerpt(objectStreamBytes, { page: 1, quote }), rejection('size'));
});

test('limits in-flight work and releases a canceled slot without retaining or changing the source', async () => {
  const bytes = await exactBaseline();
  const abort = new AbortController();
  const cancelled = projectSavedPdfExcerpt(bytes, { page: 1, quote }, { signal: abort.signal });
  const accepted = projectSavedPdfExcerpt(bytes, { page: 1, quote });
  abort.abort(new Error('reader test canceled'));
  await assert.rejects(projectSavedPdfExcerpt(bytes, { page: 1, quote }), rejection('busy'));
  await assert.rejects(cancelled, { message: 'reader test canceled' });
  assert.equal((await accepted).sha256, sha256(bytes));
  assert.equal((await projectSavedPdfExcerpt(bytes, { page: 1, quote })).sha256, sha256(bytes));
});
