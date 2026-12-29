// A recipient using Poppler must get the right payload even when multiple files
// share a name. With a Python interpreter, run the pypdf /AF checks instead
// of extracting document entries and page pins with pdfdetach.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { attachmentObjectTask } from '../../src/pdf/attachment-objects.js';
import { attachmentFixture, attachmentText } from '../../tests/pdf-attachments-fixture.mjs';

const python = process.argv[2];
const revisions = {};
const folder = python ? null : await mkdtemp(join(tmpdir(), 'pdf-attachments-'));

async function extract(stage, bytes) {
  const file = stage + '.pdf';
  await writeFile(join(folder, file), bytes);
  const run = (...args) => execFileSync('pdfdetach', ['-enc', 'UTF-8', ...args, file], {
    cwd: folder, timeout: 10000, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C.UTF-8' },
  });
  const [header, ...entries] = run('-list').trimEnd().split(/\r?\n/u);
  assert.equal(Number.parseInt(header, 10), entries.length, stage + ' listing count');
  const extracted = [];
  for (const [index, entry] of entries.entries()) {
    const match = /^(\d+): (.+)$/u.exec(entry);
    assert.ok(match, entry);
    assert.equal(Number(match[1]), index + 1);
    // Never use a PDF-supplied filename as a path or let later duplicates overwrite earlier ones.
    const output = stage + '-' + index + '.bin';
    run('-save', match[1], '-o', output);
    extracted.push([match[2], await readFile(join(folder, output))]);
  }
  return extracted;
}

function check(actual, names) {
  const expected = Object.entries(names).map(([id, filename]) => [filename, Buffer.from(attachmentText[id])]);
  const order = ([name, bytes], [other, otherBytes]) =>
    name === other ? Buffer.compare(bytes, otherBytes) : name < other ? -1 : 1;
  assert.deepEqual(actual.toSorted(order), expected.toSorted(order));
}

async function verify(stage, bytes, names) {
  if (python) {
    revisions[stage] = Buffer.from(bytes).toString('base64');
    return;
  }
  const extracted = await extract(stage, bytes);
  check(extracted, names);
  if (stage === 'renamed-pin') {
    // Swapping the names of two same-sized pins must fail even though the file list still matches.
    assert.equal(Buffer.byteLength(attachmentText.pin), Buffer.byteLength(attachmentText.firstPagePin));
    assert.throws(() => check(extracted, { ...names, firstPagePin: names.pin, pin: names.firstPagePin }),
      { code: 'ERR_ASSERTION' });
  }
}

try {
  const duplicateName = 'révision.txt';
  const pdf = await PDFDocument.load(await attachmentFixture({ nested: true, duplicateName }), { updateMetadata: false });
  // Four files share a display name. One page pin stores it in PDF 2.0 UTF-8.
  const pin = pdf.getPage(1).node.Annots().lookup(0).lookup(PDFName.of('FS'));
  pin.set(PDFName.of('UF'), PDFHexString.of(Buffer.from('\ufeff' + duplicateName).toString('hex')));
  const original = await pdf.save({ useObjectStreams: false });
  const pins = { firstPagePin: duplicateName, pin: duplicateName, otherPin: duplicateName };
  const documents = { gauge: duplicateName, workbook: '台账.csv' };
  await verify('original', original, { ...documents, ...pins });

  pins.pin = 'North – 記録.txt';
  const { bytes: pinned } = await attachmentObjectTask('metadata', {
    file: new Blob([original]),
    target: { kind: 'pin', page: 2, annotationName: 'inspection-pin', name: duplicateName },
    changes: { name: pins.pin, description: 'North panel' },
  });
  await verify('renamed-pin', pinned, { ...documents, ...pins });

  documents.gauge = 'Łódź – gauge.txt';
  const { bytes: renamed } = await attachmentObjectTask('metadata', {
    file: new Blob([pinned]),
    target: { kind: 'document', ref: { key: 'gauge-records' }, name: duplicateName },
    changes: { name: documents.gauge, description: 'Instrument checks' },
  });
  await verify('renamed-document', renamed, { ...documents, ...pins });

  const { bytes: removed } = await attachmentObjectTask('remove-nested-embedded-files', {
    file: new Blob([renamed]), target: ['gauge-records', 'table-readings'],
  });
  await verify('remaining-pins', removed, pins);
  if (python) {
    const script = fileURLToPath(new URL('../pdf-nav-checks/associated.py', import.meta.url));
    execFileSync(python, ['-I', script], {
      input: JSON.stringify({ revisions, attachmentText, duplicateName, gauge: documents.gauge, pin: pins.pin }),
      timeout: 15_000, stdio: ['pipe', 'inherit', 'inherit'],
    });
  } else {
    console.log('Poppler extracted 18 files across four PDF revisions. The comparison rejected an equal-size payload swap.');
  }
} finally {
  if (folder) await rm(folder, { recursive: true, force: true });
}
