// Check the filename that actually reaches the filesystem on the Linux runner.
// All workbooks and temporary files here are synthetic.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { documentCopyFilename } from '../../src/shared/io.js';
import { Workbook } from '../../src/spreadsheet/book.js';
import { makeExcel } from '../../src/spreadsheet/ooxml.js';

const directory = await mkdtemp(join(tmpdir(), 'download-names-'));
let written = 0;
async function roundTrip(name, blob) {
  const path = join(directory, name);
  const data = Buffer.from(await blob.arrayBuffer());
  await writeFile(path, data, { flag: 'wx' });
  assert.deepEqual(await readFile(path), data);
  written++;
}

try {
  // A source at the limit saves correctly, but even one extra byte fails.
  const sample = new Blob(['{"name":"North"}\n']);
  const bound = 'a'.repeat(250) + '.json';
  await roundTrip(bound, sample);
  assert.equal(documentCopyFilename(bound, '.json'), bound);
  await assert.rejects(roundTrip(bound + 'l', sample), { code: 'ENAMETOOLONG' });

  const sheetName = 'Detailed figures';
  const { blob } = await makeExcel({ sheetName, width: 1, rows: [[{ type: 's', raw: 'North' }]] });
  for (const stem of ['a'.repeat(248), 'É'.repeat(124), '📈'.repeat(62)]) {
    const source = new File([blob], stem + '.xlsx');
    await roundTrip(source.name, source);
    const { book } = await Workbook.open(source);
    for (const format of ['xlsx', 'csv', 'tsv', 'json', 'jsonl']) {
      const copy = await book.convert({ scope: 'sheet', format });
      assert(copy.name.endsWith('-' + sheetName + '.' + format));
      await roundTrip(copy.name, copy.blob);
    }
    for (const suffix of ['.edited.json', '-matches.json', '.jsonl']) {
      const name = documentCopyFilename(stem + 'abc.txt', suffix);
      assert(name.endsWith(suffix));
      await roundTrip(name, sample);
    }
  }
  console.log('Verified', written, 'local filenames and the oversized control.');
} finally {
  await rm(directory, { recursive: true, force: true });
}
