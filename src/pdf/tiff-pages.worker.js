import { rgbColor } from '../shared/rgb-color.js';
import { tiffPages, tiffPixels } from './tiff-pages.js';
import { photoInputBytes } from './edit/photo-input.js';

async function encode(buffer, page) {
  const { width, height, frame } = page;
  const orientation = frame.t274?.[0] ?? 1;
  const pixels = await tiffPixels(buffer, page);
  const correct = page.profile && await rgbColor(page.profile);
  correct?.(pixels, width, height);
  const raw = new OffscreenCanvas(width, height);
  let target;
  try {
    raw.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
    if (orientation === 1) return await raw.convertToBlob();
    target = orientation >= 5 ? new OffscreenCanvas(height, width) : new OffscreenCanvas(width, height);
    const transforms = [null, null, [-1, 0, 0, 1, width, 0], [-1, 0, 0, -1, width, height], [1, 0, 0, -1, 0, height],
      [0, 1, 1, 0, 0, 0], [0, 1, -1, 0, height, 0], [0, -1, -1, 0, height, width], [0, -1, 1, 0, 0, width]];
    const context = target.getContext('2d');
    context.setTransform(...transforms[orientation]);
    context.drawImage(raw, 0, 0);
    return await target.convertToBlob();
  } finally {
    raw.width = raw.height = 0;
    if (target) target.width = target.height = 0;
  }
}

self.onmessage = async ({ data: { id, payload: { file, remaining, budget } } }) => {
  try {
    const buffer = await file.arrayBuffer();
    const pages = tiffPages(buffer, remaining);
    const files = [];
    let bytes = 0;
    for (const [index, page] of pages.entries()) {
      self.postMessage({ id, progress: { name: file.name, done: index, total: pages.length } });
      const blob = await encode(buffer, page);
      bytes += blob.size;
      if (blob.size > photoInputBytes || bytes > budget) throw new Error('The decoded images exceed the photo limit.');
      const name = file.name.replace(/\.tiff?$/iu, '') + (pages.length > 1 ? '-' + (index + 1) : '') + '.png';
      files.push(new File([blob], name, { type: 'image/png' }));
    }
    self.postMessage({ id, value: files });
  } catch (issue) { self.postMessage({ id, error: { message: issue.message, name: 'DataError' } }); }
};
