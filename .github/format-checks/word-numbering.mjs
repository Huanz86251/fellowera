import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createConverter } from '@matbee/libreoffice-converter';
import { inspectOffice } from '../../src/app/office/office-input.js';
import { readingLayout } from '../../src/pdf/layout.js';
import { createPdfWordDocument } from '../../src/pdf/pdf-word-docx.js';
import { recoverLayoutWordLists } from '../../src/pdf/pdf-word-list-layout.js';

function pandoc(input, from, to) {
  return execFileSync('pandoc', ['-f', from, '-t', to, '-o', '-'], { input, timeout: 15000 });
}

async function recovered(start) {
  const run = (str, x, y, width) => ({ str, width, transform: [12, 0, 0, 12, x, y] });
  const rows = [start, start + 1].flatMap((n, i) => {
    const y = 720 - i * 21;
    return [run(n + '.', 50, y, String(n).length * 6.4 + 3), run('Entry ' + n, 99, y, 80)];
  });
  const { blocks } = readingLayout(rows, 612, undefined, {
    retainRuns: true, transformLines: (lines, size) => recoverLayoutWordLists(lines, size, 1),
  });
  return new Uint8Array(await createPdfWordDocument({
    pages: [{ number: 1, mode: 'native', blocks }], filename: 'Survey.pdf', language: 'en', keepPageBreaks: false,
  }));
}

function check(bytes, name = 'survey.docx') {
  return inspectOffice(new File([bytes], name), AbortSignal.timeout(10000));
}

function starts(bytes) {
  const doc = JSON.parse(pandoc(bytes, 'docx', 'json').toString());
  return doc.blocks.filter(block => block.t === 'OrderedList').map(block => block.c[0][0]);
}

function fromText(source) {
  return pandoc(source, 'markdown+startnum', 'docx');
}

// Check both sources independently. The editable DOCX must still retain
// the large counter even if the pinned Writer cannot print it faithfully.
for (const n of [65535, 65536, 654321]) {
  for (const bytes of [fromText(n + '. First\n' + (n + 1) + '. Second\n'), await recovered(n)]) {
    assert.deepEqual(starts(bytes), [n], 'The document must contain a real numbered list');
    if (n === 65535) assert.equal((await check(bytes)).ext, 'docx');
    else await assert.rejects(check(bytes), { code: 'list-start' });
  }
}

// The OpenDocument importer has a different limit for a starting value.
for (const n of [32767, 32768, 65535]) {
  const bytes = pandoc(n + '. First\n' + (n + 1) + '. Second\n', 'markdown+startnum', 'odt');
  if (n === 32767) assert.equal((await check(bytes, 'survey.odt')).ext, 'odt');
  else await assert.rejects(check(bytes, 'survey.odt'), { code: 'odt-list-start' });
}

// A list may safely cross 65535. A larger literal label is ordinary text.
const safe = fromText('65535. First\n65536. Second\n\n654321\\. Literal\n');
assert.deepEqual(starts(safe), [65535]);
assert.equal((await check(safe)).ext, 'docx');
globalThis.fetch = () => { throw new Error('Use only the installed Office runtime'); };
// Match tools/office-bindings.mjs. The default Node subprocess also starts
// the desktop, which can race LibreOfficeKit during initialization.
const loader = createRequire(import.meta.url)('@matbee/libreoffice-converter/wasm/loader');
const converter = await createConverter({
  wasmLoader: { createModule: config => loader.createModule({ ...config, noInitialRun: true }) },
});
try {
  const pdf = await converter.convert(safe, { inputFormat: 'docx', outputFormat: 'pdf', filterOptions: '{}' });
  const page = execFileSync('pdftotext', ['-layout', '-', '-'], { input: pdf.data, encoding: 'utf8', timeout: 15000 });
  assert.equal(page.trim().replace(/\s+/gu, ' '), '65535. First 65536. Second 654321. Literal',
    'Unexpected Writer text in a ' + pdf.data.length + '-byte PDF ' + JSON.stringify(page));
} finally {
  await converter.destroy();
}
console.log('Checked six DOCX list starts and three ODT lists from Pandoc. Poppler read the continuing counter and the literal label in the local Writer PDF.');
