// Inkscape's bounds alone cannot distinguish a round dot from a square.
import assert from 'node:assert/strict';
import process from 'node:process';
import { chromium } from '@playwright/test';

export async function verifyPenRaster(source, exported) {
  const browser = await chromium.launch({ executablePath: process.env.STRATA_BROWSER });
  try {
    const page = await browser.newPage({ offline: true });
    for (const [name, markup] of [['input', source], ['editable export', exported]]) {
      const samples = await page.evaluate(async svg => {
        const image = new Image();
        image.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = 240;
        canvas.height = 120;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(image, 0, 0, 240, 120);
        return [[30, 60], [80, 60], [130, 60], [180, 60], [25, 55], [75, 55]].map(([x, y]) =>
          Array.from(ctx.getImageData(x, y, 1, 1).data));
      }, markup);
      const [round, square, butt, line, roundCorner, squareCorner] = samples;
      const ink = [16, 94, 36, 255];
      assert.deepEqual(line, ink, name);
      assert.equal(butt[3], 0, name);
      assert.deepEqual(round, ink, name);
      assert.deepEqual(square, ink, name);
      assert.ok(roundCorner[3] < 230, name);
      assert.deepEqual(squareCorner, ink, name);
    }
    console.log('Chrome verified round, square and butt caps plus a nonzero control before and after an editable round trip.');
  } finally {
    await browser.close();
  }
}
