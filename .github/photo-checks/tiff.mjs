import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { stdin } from 'node:process';
import { json } from 'node:stream/consumers';
import { tiffPages, tiffPixels } from '../../src/pdf/tiff-pages.js';

const cases = await json(stdin);
const failures = [];
let controls = 0;
for (const [name, hex, expected] of cases) {
  const buffer = Uint8Array.from(Buffer.from(hex, 'hex')).buffer;
  try {
    const [page] = tiffPages(buffer, 1);
    const rgba = await tiffPixels(buffer, page);
    const reference = Buffer.from(expected, 'hex');
    assert.equal(rgba.length, reference.length);
    // JPEG implementations differ slightly in IDCT rounding. Alpha is exact.
    const jpeg = page.compression === 7;
    if (jpeg) {
      assert.equal(page.frame.t266?.[0] ?? 1, name.endsWith('fill=2') ? 2 : 1);
      if (page.frame.t266?.[0] === 2) {
        // Keep the existing decoder path for bit-reversed JPEG streams.
        const reversed = new Uint8Array(buffer.slice(0));
        for (const [i, start] of page.frame.t273.entries()) {
          assert.deepEqual([...reversed.subarray(start, start + 2)], [255, 216]);
          for (let j = start; j < start + page.frame.t279[i]; j++) {
            reversed[j] = Number.parseInt(reversed[j].toString(2).padStart(8, '0').split('').reverse().join(''), 2);
          }
        }
        assert.deepEqual(await tiffPixels(reversed.buffer, page), rgba);
      }
      // A mismatched directory must never rescale a strip or silently pad a page.
      const badRows = { ...page.frame, t278: [1] };
      const badTables = { ...page.frame, t347: Uint8Array.of(255, 216, 0, 0) };
      for (const frame of [badRows, badTables]) {
        await assert.rejects(tiffPixels(buffer, { ...page, frame }), /Unsupported or incomplete TIFF/u);
        controls++;
      }
    }
    const tolerance = jpeg ? (page.frame.t262[0] === 5 ? 2 : 1) : 0;
    const index = rgba.findIndex((v, i) => Math.abs(v - reference[i]) > (i % 4 === 3 ? 0 : tolerance));
    if (index !== -1) failures.push(`${name}: byte ${index} was ${rgba[index]}, expected ${reference[index]}`);
    assert.equal(Buffer.from(buffer).toString('hex'), hex, 'Input was modified');
  } catch (error) {
    failures.push(name + ': ' + error);
  }
}
assert.deepEqual(failures, []);
assert.equal(controls, 24);
console.log(`Checked ${cases.length} TIFF scans against Pillow and six JPEG pairs with ImageIO.`);
