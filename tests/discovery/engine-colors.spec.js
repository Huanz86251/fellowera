import { expect, test } from '@playwright/test';
import { fourSampleTiff } from '../pdf-copy-fixture.mjs';

test('SVG imports preserve percentages, hue units and the canvas fallback colour', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { readSvgFile } = await import('/src/diagram/svg-file.js');
    const { svgColor } = await import('/src/diagram/svg-style.js');
    const colors = ['rgb(100% 50% 0%)', 'rgb(30% 70% 90%)', 'hsl(120 33% 0.58%)',
      'hsl(210deg 50% 50%)', 'hsl(0.5turn, 100%, 50%)'];
    const shapes = colors.map((color, i) =>
      `<rect x="${i * 40}" y="0" width="32" height="40" fill="${color}"/>`);
    const text = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40">${shapes.join('')}</svg>`;
    const file = new File([text], 'palette.svg', { type: 'image/svg+xml' });
    const imported = await readSvgFile(file, AbortSignal.timeout(5000));
    return {
      fills: imported.project.pages[0].objects.map(shape => shape.fill),
      invalid: ['notacolor', 'hsl(20deg)', 'rgb(30px 30px 40px)'].map(color => svgColor(color) ?? null),
    };
  });
  expect(result).toEqual({
    fills: ['#ff8000', '#4db3e6', '#010201', '#4080bf', '#00ffff'],
    invalid: [null, null, null],
  });
});

test('a worker turns printing inks and padded RGB into opaque PNG pixels', async ({ page }) => {
  await page.goto('/');
  const inputs = [fourSampleTiff(), fourSampleTiff({ extra: 0, samples: [10, 50, 130, 0] })];
  const result = await page.evaluate(async sources => {
    const { readTiff } = await import('/src/pdf/tiff-input.js');
    const colors = [];
    for (const source of sources) {
      const file = new File([new Uint8Array(source)], 'inks.tif', { type: 'image/tiff' });
      const [png] = await readTiff(file, 1, 100_000, AbortSignal.timeout(15000));
      const bitmap = await createImageBitmap(png);
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      colors.push([...ctx.getImageData(47, 31, 1, 1).data]);
    }
    return colors;
  }, inputs.map(input => [...input]));
  expect(result).toEqual([[0, 204, 204, 255], [10, 50, 130, 255]]);
});
