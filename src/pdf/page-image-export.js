import { AnnotationMode } from 'pdfjs-dist';
import { comparisonScale } from './comparison-preview.js';
import { pdfBase, writePdfBatchZip } from './compression-archive.js';
import { paintPage } from './engine.js';
import { withPageImageDensity } from './page-image-density.js';

export const pageImageLimits = { pages: 500, minDpi: 36, maxDpi: 600, edge: 8192, pixels: 20_000_000, archive: 256 * 1024 * 1024 };
const formats = { png: 'image/png', jpg: 'image/jpeg' };

export class PageImageSourceLimitError extends Error {
  constructor(page) {
    super('An embedded image exceeds the PDF renderer limit on page ' + page + '.');
    this.page = page;
  }
}

export function pageImageSize(page, dpi) {
  const { width, height } = page.getViewport({ scale: dpi / 72 });
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('The PDF page has invalid dimensions.');
  }
  const pixelsWide = Math.max(1, Math.floor(width));
  const pixelsHigh = Math.max(1, Math.floor(height));
  return { width: pixelsWide, height: pixelsHigh,
    oversized: Math.max(pixelsWide, pixelsHigh) > pageImageLimits.edge || pixelsWide * pixelsHigh > pageImageLimits.pixels };
}

export async function planPageImages(reader, pages, dpi, signal) {
  const plan = [];
  for (const number of pages) {
    signal.throwIfAborted();
    const page = await reader.page(number);
    plan.push({ number, ...pageImageSize(page, dpi) });
  }
  signal.throwIfAborted();
  return plan;
}

function grayscale(canvas, signal, samples) {
  let offset = 0;
  const context = canvas.getContext('2d');
  const stripe = Math.max(1, Math.floor(500_000 / canvas.width));
  for (let y = 0; y < canvas.height; y += stripe) {
    signal.throwIfAborted();
    const pixels = context.getImageData(0, y, canvas.width, Math.min(stripe, canvas.height - y));
    const { data } = pixels;
    for (let index = 0; index < data.length; index += 4) {
      const light = Math.round(0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2]);
      if (samples) { samples[offset++] = light; continue; }
      data[index] = light;
      data[index + 1] = light;
      data[index + 2] = light;
    }
    if (!samples) context.putImageData(pixels, 0, y);
  }
}

async function encodePageImage(canvas, type, quality, signal) {
  signal.throwIfAborted();
  let stop;
  try {
    const blob = await new Promise((resolve, reject) => {
      stop = () => reject(signal.reason);
      signal.addEventListener('abort', stop, { once: true });
      canvas.toBlob(resolve, type, quality / 100);
    });
    signal.throwIfAborted();
    if (blob?.type !== type) throw new Error('The browser could not encode this image.');
    return blob;
  } finally { signal.removeEventListener('abort', stop); }
}

export function pageImageName(filename, number, format, position, count) {
  const prefix = count > 1 ? String(position + 1).padStart(Math.max(2, String(count).length), '0') + ' - ' : '';
  return prefix + pdfBase(filename) + ' - page ' + number + '.' + format;
}

export async function renderPageImage(reader, number, settings, signal, preview = false) {
  signal.throwIfAborted();
  const page = await reader.page(number);
  const { dpi, format, quality, gray, marks, optionalContent } = settings;
  const scale = preview ? Math.min(dpi / 72, comparisonScale(page.getViewport({ scale: 1 }), 1100)) : dpi / 72;
  if (!preview && pageImageSize(page, dpi).oversized) throw new Error('This page exceeds the output image limits.');
  const canvas = document.createElement('canvas');
  try {
    let checkedImageLimit = false;
    let imageOmitted = false;
    const onImageLimit = (omitted) => {
      checkedImageLimit = true;
      imageOmitted ||= omitted;
    };
    await paintPage(page, canvas, scale, 1, signal, undefined, 'display', marks ? AnnotationMode.ENABLE : AnnotationMode.DISABLE,
      optionalContent, undefined, { onImageLimit });
    if (!checkedImageLimit) throw new Error('The PDF renderer could not verify the image limit.');
    if (imageOmitted) throw new PageImageSourceLimitError(number);
    if (format === 'gray-samples') {
      const { width, height } = canvas;
      const data = new Uint8Array(width * height);
      grayscale(canvas, signal, data);
      return { data, width, height, paper: page.getViewport({ scale: 1 }) };
    }
    if (gray) grayscale(canvas, signal);
    const type = formats[format];
    const blob = await encodePageImage(canvas, type, quality, signal);
    return preview ? blob : withPageImageDensity(blob, dpi, signal);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    page.cleanup();
  }
}

export async function makePageImageArchive(reader, filename, plan, settings, signal, progress) {
  let bytes = 0;
  async function* members() {
    for (const [position, { number }] of plan.entries()) {
      signal.throwIfAborted();
      progress(number, position);
      const blob = await renderPageImage(reader, number, settings, signal);
      bytes += blob.size;
      if (bytes > pageImageLimits.archive) throw new Error('These images exceed 256 MiB. Choose fewer pages or a lower resolution.');
      yield { name: pageImageName(filename, number, settings.format, position, plan.length), blob };
    }
  }
  return writePdfBatchZip(members(), signal);
}
