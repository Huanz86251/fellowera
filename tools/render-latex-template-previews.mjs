// Run on reviewed, built-in starter PDFs exported by the browser workbench.
// node tools/render-latex-template-previews.mjs <directory containing <template-id>.pdf>
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { templates } from '../src/latex/templates.js';

const input = process.argv[2];
if (!input) throw new Error('Provide the directory of compiled starter PDFs.');
const browser = await chromium.launch({ executablePath: process.env.STRATA_BROWSER || undefined });
try {
  const page = await browser.newPage({ offline: true });
  const outputs = [];
  for (const { id } of templates) {
    const png = execFileSync('pdftoppm', [
      '-f', '1', '-l', '1', '-singlefile', '-scale-to', '480', '-png', resolve(input, id + '.pdf'),
    ]);
    const webp = await page.evaluate(async source => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + source;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext('2d').drawImage(image, 0, 0);
      return canvas.toDataURL('image/webp', 0.82);
    }, png.toString('base64'));
    if (!webp.startsWith('data:image/webp;base64,')) throw new Error('WebP encoding failed for ' + id);
    outputs.push([id, Buffer.from(webp.split(',')[1], 'base64')]);
  }
  for (const [id, bytes] of outputs) {
    await writeFile(new URL('../public/images/latex-templates/' + id + '.webp', import.meta.url), bytes);
    console.log(id, bytes.length);
  }
} finally {
  await browser.close();
}
