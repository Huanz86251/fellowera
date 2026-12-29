import { expect, test } from '@playwright/test';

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
